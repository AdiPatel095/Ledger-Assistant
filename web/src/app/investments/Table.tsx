import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import type { InvestmentPortfolioAnalytics, InvestmentPosition } from '../../core/index.ts';
import { compact, dollars, money, plural, share } from '../../ui/format.ts';
import { cx, Icon, Panel, Segmented } from '../../ui/kit.tsx';
import { beta2, change, day, outlookOf, perYear, rate, securityRows, shares, type Book, type Holding } from './model.ts';
import { useBusy, useLens } from './workspace.ts';

/** A row of the table: one security, or everything in a sector, a bet, or the rest of SPYG. */
interface Line {
  key: string;
  title: string;
  sub: string;
  color: string;
  direct: number;
  fund: number;
  weight: number;
  sector: ReactNode;
  bet: ReactNode;
  beta?: number;
  betaNote?: string;
  /** The 2030 cases as multiples of today, and how much of the row they're measured on. */
  bear?: number;
  base?: number;
  bull?: number;
  covered: number;
  stale: boolean;
  one?: Holding;
  members?: Holding[];
}

/** Where a multiple of today's price sits on the range track: a quarter at the left, four times at the right, today in the middle. */
const at = (multiple: number): number => (Math.log2(Math.min(4, Math.max(0.25, multiple))) + 2) / 4;
const TICKS = [{ m: 0.5, label: 'half' }, { m: 1, label: 'today' }, { m: 2, label: 'double' }];
/** Where a beta sits on its lane: nothing at the left, 2.5 times the market's moves at the right. */
const lane = (beta: number): number => Math.min(1, Math.max(0, beta / 2.5));

const names = (members: Holding[], shown = 4): string =>
  members.slice(0, shown).map((h) => h.symbol).join(', ') + (members.length > shown ? ` and ${members.length - shown} more` : '');

function ofHolding(h: Holding): Line {
  const p = h.position;
  const plain = h.name.toLowerCase() === h.symbol.toLowerCase() ? '' : h.name;
  return {
    key: h.symbol, title: h.security ? h.symbol : h.name, color: h.color, direct: h.direct, fund: h.fund, weight: h.weight,
    sub: !h.security ? (h.symbol === '~unreconciled' ? '' : 'Not invested')
      : [plain, p ? `${shares(p.quantity)} ${p.quantity === 1 ? 'share' : 'shares'}` : h.direct < 0.005 ? 'inside SPYG only' : ''].filter(Boolean).join(', '),
    sector: h.security ? h.sector : '', bet: h.security ? h.bet : '',
    beta: h.beta?.value,
    betaNote: h.beta ? `Beta ${beta2(h.beta.value)} against SPY, yearly volatility ${share(h.beta.annualizedVolatility, 1)}. ${h.beta.observations} weekly returns, ${day(h.beta.startDate)} to ${day(h.beta.endDate)}, R² ${h.beta.rSquared.toFixed(2)}.` : undefined,
    bear: h.bear, base: h.base, bull: h.bull, covered: h.base != null ? h.value : 0, stale: h.stale && h.base != null, one: h,
  };
}

function ofGroup(key: string, title: string, sub: string, color: string, members: Holding[], extra: Partial<Line> = {}): Line {
  const o = outlookOf(members);
  const known = o.covered > 0.005;
  return {
    key, title, sub, color, members, covered: o.covered,
    direct: members.reduce((n, h) => n + h.direct, 0), fund: members.reduce((n, h) => n + h.fund, 0), weight: members.reduce((n, h) => n + h.weight, 0),
    sector: '', bet: '',
    bear: known ? Math.min(o.bear, o.bull) / o.covered : undefined, base: known ? o.base / o.covered : undefined, bull: known ? Math.max(o.bear, o.bull) / o.covered : undefined,
    stale: members.some((h) => h.stale && h.base != null),
    ...extra,
  };
}

/**
 * Everything the account holds, as a table with all its columns: what each security is, its sector and bet,
 * the position to scale (direct, then inside SPYG), how much it moves with the market, and its 2030 range
 * against today's price. The stage's Security, Sector and Bet choice arranges this table too.
 */
export function HoldingsTable({ book, analytics, picked, onPick, onEditBet }: {
  book: Book;
  /** The server's allocation, for how much of it has a sector and a bet. */
  analytics: InvestmentPortfolioAnalytics | undefined;
  picked: string | null;
  onPick: (symbol: string) => void;
  onEditBet: (position: InvestmentPosition) => void;
}) {
  const view = useLens((s) => s.view);
  const order = useLens((s) => s.order);
  const setOrder = useLens((s) => s.setOrder);
  const focus = useLens((s) => s.focus);
  const toggleFocus = useLens((s) => s.toggleFocus);
  const [open, setOpen] = useState<string | null>(null);
  const fund = book.fund;

  const lines = useMemo(() => {
    const room = (l: Line) => (l.base != null ? l.base : -1);
    const sorted = (list: Line[]) => list.sort((a, b) => (order === 'room' ? room(b) - room(a) : b.direct + b.fund - a.direct - a.fund));
    if (view !== 'security') {
      const groups = view === 'sector' ? book.sectors : book.bets;
      return sorted(groups.map((g) => {
        const members = focus ? g.members.filter((h) => h.bet === focus) : g.members;
        const securities = members.filter((h) => h.security);
        return ofGroup(g.key, g.label, securities.length ? names(securities, 6) : '', view === 'bet' ? g.color : 'var(--accent)', members, {
          weight: focus ? members.reduce((n, h) => n + h.weight, 0) : g.weight, beta: g.beta,
          betaNote: g.beta != null && g.betaCoverage != null ? `Beta ${beta2(g.beta)}, value-weighted over the ${share(g.betaCoverage)} of this group that has a price history.` : securities.length ? 'No market-risk history for this group.' : undefined,
        });
      }).filter((l) => l.members!.length > 0));
    }
    const rows = securityRows(book, focus);
    const own = sorted(rows.own.map(ofHolding)), rest = rows.rest, other = rows.other.map(ofHolding);
    if (!rest.length) return [...own, ...other];
    const etf = fund ? book.positions.get(fund.symbol) : undefined;
    const held = etf ? `${shares(etf.quantity)} shares${etf.price != null ? ` at ${money(etf.price)}` : ''}. ` : '';
    return [...own, ofGroup(fund?.symbol ?? 'SPYG', fund?.symbol ?? 'SPYG', `${held}The rest of the fund: ${names(rest)}`, 'var(--inv-neutral)', rest, { beta: etf?.beta?.value,
      betaNote: etf?.beta ? `Beta ${beta2(etf.beta.value)} against SPY, from the fund's own price history.` : undefined }), ...other];
  }, [book, view, order, focus, fund]);

  const most = Math.max(1, ...lines.map((l) => l.direct + l.fund));
  const head = view === 'security' ? 'Security' : view === 'sector' ? 'Sector' : 'Bet';
  const count = book.holdings.filter((h) => h.security).length, direct = book.holdings.filter((h) => h.security && h.direct > 0.005).length;

  return (
    <Panel title="Holdings" scroll className="tbl-panel"
      detail={`${plural(direct, 'company', 'companies')} held directly${count > direct ? `, ${count} with SPYG looked through` : ''}`}
      action={(
        <>
          {focus && <button type="button" className="btn btn--small" onClick={() => toggleFocus(focus)}><Icon name="close" />Only {focus}</button>}
          <Segmented label="Order holdings by" value={order} onChange={setOrder} options={[{ value: 'size', label: 'Largest' }, { value: 'room', label: 'Most room' }]} />
        </>
      )}>
      <div className={cx('tbl', view !== 'security' && 'tbl--groups')} role="table">
        <div className="tbl__head label" role="row">
          <span>{head}</span>
          <span>{view === 'security' ? 'Sector' : ''}</span>
          <span>{view === 'security' ? 'Bet' : ''}</span>
          <span>Position</span>
          <span className="tbl__num" />
          <span className="tbl__num">Share</span>
          <span>Moves with the market</span>
          <span className="tbl__axis">{TICKS.map((t) => <span key={t.m} style={{ left: `${at(t.m) * 100}%` }}>{t.label}</span>)}</span>
          <span className="tbl__num">A year</span>
        </div>
        {lines.map((l) => {
          const expanded = !!l.members && open === l.key;
          return (
            <div key={l.key} className="tbl__group">
              <TableRow l={l} most={most} years={book.years} on={picked === l.key} expanded={l.members ? expanded : undefined}
                onClick={() => (l.members ? setOpen(expanded ? null : l.key) : l.one?.security && onPick(l.key))} onEditBet={onEditBet} />
              {expanded && (
                <div className="tbl__members">
                  {l.members!.map((h, i) => (
                    <TableRow key={h.symbol} member index={i} l={ofHolding(h)} most={most} years={book.years} on={picked === h.symbol}
                      onClick={() => h.security && onPick(h.symbol)} onEditBet={onEditBet} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="legend">
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />Held directly</span>
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'color-mix(in oklch, var(--accent) 42%, transparent)' } as CSSProperties} />Inside SPYG</span>
        <span className="legend__item"><span className="trk__key" />2030 range</span>
        <span className="legend__item"><span className="trk__keymark" />Base target</span>
        <span className="legend__item"><span className="beta__key" />The market itself (1.00)</span>
      </div>
      {(book.stale || (analytics && view !== 'security')) && (
        <p className={cx('tiny', book.stale ? 'warn' : 'muted')}>
          {book.stale && 'Some research is older than 8 days; refresh it before relying on a target. '}
          {analytics && view === 'sector' ? `${share(analytics.sectorCoverage, 1)} of the allocation has a company sector.`
            : analytics && view === 'bet' ? `${share(analytics.betCoverage, 1)} of the allocation has a primary bet.` : ''}
        </p>
      )}
    </Panel>
  );
}

/** One row. Resting on it lights the same security on the stage and in the research list. */
const TableRow = memo(function TableRow({ l, most, years, on, member, index = 0, expanded, onClick, onEditBet }: {
  l: Line;
  /** The largest position in view: blocks are drawn to this scale. */
  most: number;
  years: number;
  /** Its research is open beside the portfolio. */
  on: boolean;
  /** A row inside an opened group. */
  member?: boolean;
  index?: number;
  expanded?: boolean;
  onClick: () => void;
  onEditBet: (position: InvestmentPosition) => void;
}) {
  const symbol = l.one?.security ? l.key : null;
  const hot = useLens((s) => symbol != null && s.hot === symbol);
  const fromElsewhere = useLens((s) => symbol != null && s.hot === symbol && s.hotFrom !== 'table');
  const setHot = useLens((s) => s.setHot);
  const busy = useBusy();
  const ref = useRef<HTMLDivElement>(null);
  // Lit from the stage: bring the row into view inside its panel, once the pointer has settled.
  useEffect(() => {
    if (!fromElsewhere) return;
    const timer = window.setTimeout(() => {
      const row = ref.current, scroller = row?.closest('.panel__body');
      if (!row || !scroller) return;
      const box = row.getBoundingClientRect(), frame = scroller.getBoundingClientRect();
      if (box.top < frame.top + 40 || box.bottom > frame.bottom) scroller.scrollBy({ top: box.top - frame.top - frame.height / 2 + box.height / 2, behavior: 'smooth' });
    }, 320);
    return () => clearTimeout(timer);
  }, [fromElsewhere]);

  const value = l.direct + l.fund;
  const known = l.base != null && l.bear != null && l.bull != null;
  const yearly = perYear(l.base, years);
  const one = l.one;
  // Cash and other balances have no market history and no research to wait for.
  const balance = one ? !one.security : !!l.members && l.members.every((h) => !h.security);
  const position = one?.position;
  const custom = position?.bet?.source === 'custom';
  // The range opens from today's line: these are its two ends measured from there.
  const lo = known ? at(l.bear!) : 0.5, hi = known ? at(l.bull!) : 0.5;
  const t = hi > lo ? Math.min(1, Math.max(0, (0.5 - lo) / (hi - lo))) : 0;

  return (
    <div ref={ref} role="row" tabIndex={0}
      className={cx('trow', hot && 'trow--hot', on && 'trow--on', member && 'trow--member', expanded != null && 'trow--group')}
      style={member ? ({ '--i': Math.min(index, 24) } as CSSProperties) : undefined}
      aria-expanded={expanded} aria-current={on ? 'true' : undefined}
      onPointerEnter={() => symbol && setHot(symbol, 'table')} onPointerLeave={() => symbol && setHot(null)}
      onClick={onClick} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(); } }}>
      <span className="trow__name">
        <span className="trow__title">
          <span className="row__dot" style={{ background: l.color }} />
          <strong className="truncate">{l.title}</strong>
          {expanded != null && <Icon name="expand_more" className={cx('trow__caret', expanded && 'trow__caret--open')} />}
        </span>
        <span className="tiny muted truncate">{l.sub}</span>
      </span>
      {expanded != null ? (
        <span className="tiny muted truncate">{l.members!.length > 1 ? plural(l.members!.filter((h) => h.security).length, 'security', 'securities') : ''}</span>
      ) : (
        <>
          <span className="small truncate" title={position?.profile ? `${position.profile.sector}, ${position.profile.industry}. Sector as of ${day(position.profile.asOf)}.` : undefined}>{l.sector}</span>
          <span className="trow__bet">
            <span className="trow__betname">
              <span className="small truncate">{l.bet}</span>
              {position?.bet && <span className="tiny muted truncate">{custom ? 'Your assignment' : 'Suggested'}</span>}
            </span>
            {position && position.symbol !== 'SPYG' && (
              <button type="button" className="iconbtn trow__edit" disabled={busy} aria-label={`Change ${position.symbol}'s bet`} title={`Change ${position.symbol}'s bet`}
                onClick={(e) => { e.stopPropagation(); onEditBet(position); }}>
                <Icon name="sell" />
              </button>
            )}
          </span>
        </>
      )}
      <span className="trow__block" title={`${dollars(l.direct)} held directly, ${dollars(l.fund)} inside SPYG`}>
        <span className="trow__direct" style={{ transform: `scaleX(${l.direct / most})` }} />
        <span className="trow__fund" style={{ transform: `translateX(${(l.direct / most) * 100}%) scaleX(${l.fund / most})` }} />
      </span>
      <span className="tbl__num trow__strong num">{dollars(value)}</span>
      <span className="tbl__num num">{share(l.weight, 1)}</span>
      <span className="beta" title={l.betaNote ?? 'No verified price history, so no beta.'}>
        {l.beta != null ? (
          <>
            <span className="beta__lane"><span className="beta__mark" style={{ left: `${lane(l.beta) * 100}%` }} /></span>
            <span className="beta__n num">{beta2(l.beta)}</span>
          </>
        ) : <span className="tiny faint">{balance ? '' : 'no history'}</span>}
      </span>
      <span className="trk">
        {known ? (
          <>
            <span className="trk__range" style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%`, '--l': `${t * 100}%`, '--r': `${(1 - t) * 100}%` } as CSSProperties} />
            <span className={cx('trk__base', l.base! < 1 && 'trk__base--down')} style={{ left: `${at(l.base!) * 100}%` }} />
            <span className="trk__text tiny num">
              {one
                ? hot && one.report?.bearTarget != null && one.report.bullTarget != null
                  ? <>2030 range <strong>{compact(one.report.bearTarget)}</strong> to <strong>{compact(one.report.bullTarget)}</strong></>
                  : <>{money(one.price!)} now, <strong>{money(one.price! * l.base!)}</strong> in 2030</>
                : <><strong>{change(l.base!)}</strong> by 2030, on the {share(l.covered / Math.max(value, 0.01))} with research</>}
            </span>
          </>
        ) : <span className="trk__text tiny muted">{balance ? '' : one?.price != null ? `${money(one.price)} now, no 2030 target yet` : 'No 2030 target yet'}</span>}
      </span>
      <span className={cx('tbl__num trow__strong num', yearly == null ? 'muted' : yearly < 0 ? 'neg' : yearly >= 0.15 ? 'pos' : undefined)}>
        {yearly != null ? rate(yearly) : balance ? '' : '–'}
      </span>
    </div>
  );
});
