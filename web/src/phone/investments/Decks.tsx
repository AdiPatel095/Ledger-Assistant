// The decks under the field: every holding with what research says to pay for it, how concentrated the
// account is (and what's inside SPYG), the daily research run, the Robinhood connection, and orders.

import { useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import {
  BETA_BANDS, beta2, betaBands, byOutcome, day, entryAside, entryAt, entryCagr, entryLabel, entryValue, hasEntryMove, laneOf, localTimes, outlookOf, perYear,
  planAccount, rate, reviewDay, runHeading, securityRows, stamp, standing,
  type Book, type Group, type Holding,
} from '../../app/investments/model.ts';
import { OrderReceipt } from '../../app/investments/Order.tsx';
import { LaneLegend, Outcome, ReviewDetail, ReviewFacts, ReviewLane } from '../../app/investments/Review.tsx';
import { useBusy, useInvestments } from '../../app/investments/workspace.ts';
import type { InvestmentChange, InvestmentDigest, InvestmentPortfolioAnalytics, InvestmentReport, InvestmentState, InvestmentTicket } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural, share } from '../../ui/format.ts';
import { Toggle } from '../../ui/forms.tsx';
import { cx, Icon } from '../../ui/kit.tsx';
import { AreaKey, Deck, Line, Press, Seg } from '../kit.tsx';
import { price } from './Curve.tsx';
import type { Ask } from './Sheets.tsx';

type Sort = 'size' | 'room' | 'name';
type Opens = (symbol: string, from?: DOMRect) => void;

/** A company in the list: one you hold, or one research follows. */
interface Row {
  symbol: string;
  name: string;
  /** What's held of it, directly and inside SPYG (the server's look-through); undefined when it isn't held directly. */
  value: number | undefined;
  direct?: number;
  fund?: number;
  /** Not held directly, but inside SPYG. */
  inFund?: boolean;
  color: string;
  bet?: string;
  report?: InvestmentReport;
}

const FIRST = 8;

/**
 * Every position and every company research follows, each with where today's price sits against the prices
 * that would buy 15% and 20% a year to its 2030 base target: the band is that range on a lane with today's
 * price down the middle (half of it at the left, double at the right). A touch opens the company's
 * research; a press and hold opens more about it.
 */
export function HoldingsDeck({ state, book, focus, onFocus, onOpen, onPeek }: {
  state: InvestmentState;
  book: Book;
  /** One bet picked out: the list keeps to it. */
  focus: string | null;
  onFocus: (bet: string) => void;
  onOpen: Opens;
  onPeek: (ask: Ask) => void;
}) {
  const [sort, setSort] = useState<Sort>('size');
  const [all, setAll] = useState(false);
  const { held, others } = useMemo(() => {
    const reports = new Map(state.reports.map((r) => [r.symbol, r]));
    // The same rows as the 4K table and the laptop book: each company at its whole value, then the rest of SPYG.
    const { own, rest: inFund } = securityRows(book, focus);
    const fund = book.fund?.symbol ?? 'SPYG';
    const mine: Row[] = own.map((h) => {
      const report = reports.get(h.symbol);
      return { symbol: h.symbol, name: report?.name ?? h.name, value: h.value, direct: h.direct, fund: h.fund, color: h.color, bet: h.bet, report };
    });
    const rest: Row[] = state.reports.filter((r) => !book.positions.has(r.symbol)).map((r) => ({
      symbol: r.symbol, name: r.name, value: undefined, color: 'var(--inv-neutral)', report: r, inFund: (book.bySymbol.get(r.symbol)?.fund ?? 0) > 0.005,
    }));
    const room = (r: Row) => entryCagr(r.report) ?? -9;
    const order = (a: Row, b: Row) => (sort === 'size' ? (b.value ?? 0) - (a.value ?? 0) : sort === 'room' ? room(b) - room(a) : 0) || a.symbol.localeCompare(b.symbol);
    const sorted = mine.sort(order);
    if (inFund.length) {
      const value = inFund.reduce((n, h) => n + h.value, 0);
      sorted.push({ symbol: fund, name: `The rest of ${fund}: ${inFund.slice(0, 3).map((h) => h.symbol).join(', ')}${inFund.length > 3 ? ` and ${inFund.length - 3} more` : ''}`, value, fund: value, color: 'var(--inv-neutral)', report: reports.get(fund) });
    }
    return { held: sorted, others: focus ? [] : rest.sort(order) };
  }, [state.reports, book, sort, focus]);
  // Tracked tickers the run hasn't reached yet have no report to show.
  const waiting = focus ? [] : state.schedule.watchlist.filter((s) => !state.reports.some((r) => r.symbol === s));
  const shown = all ? held : held.slice(0, FIRST);
  const tracked = new Set(state.schedule.watchlist);

  return (
    <Deck title="Holdings" detail={plural(book.positions.size, 'position')} className="ph-invd"
      action={focus ? <button type="button" className="ph-chip ph-invd__only" onClick={() => onFocus(focus)}><Icon name="close" /><span className="truncate">{focus}</span></button> : undefined}>
      {held.length + others.length === 0 ? (
        <p className="ph-inv-none">{state.connected ? 'Nothing held yet.' : 'Connect Robinhood.'}</p>
      ) : (
        <>
          <Seg label="Order holdings by" value={sort} onChange={setSort} options={[{ value: 'size', label: 'Largest' }, { value: 'room', label: 'Most room' }, { value: 'name', label: 'A to Z' }]} />
          <div className="ph-rrows">
            <div className="ph-rrows__axis label" aria-hidden="true"><span>half</span><span>today's price</span><span>double</span></div>
            {shown.map((r) => <ResearchRow key={r.symbol} r={r} onOpen={onOpen} onPeek={onPeek} />)}
          </div>
          {held.length > FIRST && (
            <button type="button" className="ph-btn ph-btn--wide" onClick={() => setAll(!all)}>
              <Icon name={all ? 'unfold_less' : 'unfold_more'} />{all ? 'Show fewer' : `Show all ${held.length}`}
            </button>
          )}
          {(others.length > 0 || waiting.length > 0) && (
            <div className="ph-rrows">
              <h3 className="ph-rrows__section title">Not held directly</h3>
              {others.map((r) => <ResearchRow key={r.symbol} r={r} tag={r.inFund ? `In ${book.fund?.symbol ?? 'SPYG'}` : tracked.has(r.symbol) ? 'Tracked' : r.report ? standing(r.report) : undefined} onOpen={onOpen} onPeek={onPeek} />)}
              {waiting.map((s) => (
                <div key={s} className="ph-rrow ph-rrow--waiting">
                  <span className="ph-rrow__top"><strong className="ph-rrow__symbol">{s}</strong><span className="ph-rrow__name small muted">Tracked</span></span>
                </div>
              ))}
            </div>
          )}
          <div className="legend">
            <span className="legend__item"><span className="ph-lane__key" />Buys 15 to 20% a year</span>
            <span className="legend__item"><span className="ph-lane__keynow" />Today's price</span>
          </div>
          {book.stale && <p className="small warn">Some research is older than 8 days.</p>}
        </>
      )}
    </Deck>
  );
}

function ResearchRow({ r, tag, onOpen, onPeek }: { r: Row; tag?: string; onOpen: Opens; onPeek: (ask: Ask) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const report = r.report;
  const target = entryValue(report);
  const otherValue = entryAside(report, price);
  const now = report?.currentPrice;
  const targetReading = target != null && now != null && otherValue
    ? `, ${entryLabel(report?.entryBasis)} ${price(target)}, ${otherValue}` : '';
  const targetDate = report?.targetStatus === 'standing' ? reviewDay(report.acceptedAsOf ?? report.accepted?.asOf ?? report.asOf) : undefined;
  const standingStatus = targetDate ? `Target of ${targetDate}, no purchase price` : undefined;
  const buyAt15 = report?.targetStatus === 'standing' ? undefined : report?.buyAt15;
  const buyAt20 = report?.targetStatus === 'standing' ? undefined : report?.buyAt20;
  const entry = now != null && now > 0 && buyAt15 != null && buyAt20 != null ? { lo: buyAt20 / now, hi: buyAt15 / now } : undefined;
  // 2: today's price is under the 20% price; 1: inside the range; 0: above it.
  const within = entry ? (entry.lo >= 1 ? 2 : entry.hi >= 1 ? 1 : 0) : 0;
  const yearly = entryCagr(report);
  const split = r.direct != null && r.direct > 0.005 && r.fund != null && r.fund > 0.005 ? `${dollars(r.direct)} directly, ${dollars(r.fund)} inside SPYG` : undefined;
  const status = standingStatus ?? (report?.isStale ? 'Research older than 8 days'
    : report && report.baseTarget == null ? (report.kind === 'stock' ? 'Needs evidence, no purchase price' : 'Benchmark research, no target')
    : !report ? 'No research yet' : undefined);
  return (
    <div ref={el} className="ph-rrow" style={{ '--c': r.color } as CSSProperties}>
      <Press className="ph-rrow__press" onTap={() => onOpen(r.symbol, el.current?.getBoundingClientRect())} onHold={() => onPeek({ symbol: r.symbol })}
        label={`${r.symbol}, ${r.name}${r.value != null ? `, ${dollars(r.value)} held` : ''}${split ? `, ${split}` : ''}${yearly != null ? `, ${rate(yearly)} a year to 2030` : ''}${standingStatus ? `, ${standingStatus}` : ''}${targetReading}`}>
        <span className="ph-rrow__top">
          <i className="ph-rrow__dot" />
          <strong className="ph-rrow__symbol">{r.symbol}</strong>
          <span className={cx('ph-rrow__name small', !standingStatus && 'truncate', report?.isStale || standingStatus ? 'warn' : 'muted')}>{status ?? r.name}</span>
          {r.value != null ? <span className="ph-rrow__value num">{dollars(r.value)}</span> : tag ? <span className="ph-rrow__tag">{tag}</span> : null}
          <span className={cx('ph-rrow__rate num', yearly == null ? 'muted' : yearly < 0 ? 'neg' : yearly >= 0.15 ? 'pos' : undefined)}>{yearly != null ? rate(yearly) : '–'}</span>
        </span>
        {split && <span className="ph-rrow__split tiny muted num">{split}</span>}
        {entry && (
          <span className="ph-lane">
            <span className={cx('ph-lane__band', within > 0 && 'ph-lane__band--in')} style={{ left: `${entryAt(entry.lo) * 100}%`, width: `${Math.max(0.8, (entryAt(entry.hi) - entryAt(entry.lo)) * 100)}%` }} />
          </span>
        )}
        {target != null && now != null && (
          <span className="ph-rrow__facts">
            <span><span className="label">Now</span><span className="num">{price(now)}</span></span>
            <span><span className="label">Buys 20%</span><span className={cx('num', within === 2 && 'pos')}>{buyAt20 != null ? price(buyAt20) : '–'}</span></span>
            <span><span className="label">Buys 15%</span><span className={cx('num', within >= 1 && 'pos')}>{buyAt15 != null ? price(buyAt15) : '–'}</span></span>
            <span><span className="label">{entryLabel(report?.entryBasis)}</span><span className="num">{price(target)}</span></span>
          </span>
        )}
        {target != null && now != null && otherValue && <span className="ph-rrow__split tiny muted num">{otherValue}</span>}
      </Press>
    </div>
  );
}

/**
 * How concentrated the account is: the largest security, sector and bet against the lines worth a second
 * look (10% for a security, 25% for a sector or a bet), then the whole account by sector or by bet with
 * SPYG looked through (a group opens to what's in it), and how far it moves with the market.
 */
export function ConcentrationDeck({ book, analytics, onOpen, onPeek }: { book: Book; analytics: InvestmentPortfolioAnalytics | undefined; onOpen: Opens; onPeek: (ask: Ask) => void }) {
  const [cut, setCut] = useState<'bet' | 'sector'>('bet');
  const [open, setOpen] = useState<string | null>(null);
  if (!analytics) {
    return <Deck title="Concentration" className="ph-invd"><p className="ph-inv-none">Refresh positions.</p></Deck>;
  }
  const a = analytics, fund = book.fund;
  const groups = cut === 'bet' ? book.bets : book.sectors;
  const most = Math.max(1, ...groups.map((g) => g.value));
  const beta = a.accountBeta ?? a.coveredHoldingsBeta;
  const bands = betaBands(a);
  return (
    <Deck title="Concentration" detail={`as of ${stamp(a.asOf)}`} className="ph-invd">
      <div className="ph-conc">
        {a.largestHolding && <Weight label="Largest security" name={a.largestHolding.symbol} weight={a.largestHolding.weight} line={0.1} />}
        <Weight label="Five largest securities" name="" weight={a.topFiveWeight} />
        {a.largestSector && <Weight label="Largest sector" name={a.largestSector.label} weight={a.largestSector.weight} line={0.25} />}
        {a.largestBet && <Weight label="Largest bet" name={a.largestBet.label} weight={a.largestBet.weight} line={0.25} />}
      </div>

      <Seg label="Look through by" value={cut} onChange={(v) => { setCut(v); setOpen(null); }} options={[{ value: 'bet', label: 'By bet' }, { value: 'sector', label: 'By sector' }]} />
      <div className="ph-grps">
        {groups.map((g) => (
          <GroupRow key={g.key} g={g} most={most} color={cut === 'bet' ? g.color : 'var(--accent)'} expanded={open === g.key}
            onTap={() => setOpen(open === g.key ? null : g.key)} onHold={cut === 'bet' ? () => onPeek({ bet: g.label }) : undefined} onOpen={onOpen} />
        ))}
      </div>
      <div className="legend">
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />Held directly</span>
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'color-mix(in oklch, var(--accent) 42%, transparent)' } as CSSProperties} />Inside SPYG</span>
      </div>

      <div className="ph-sens">
        <p className="ph-sens__head">
          <span className="figure ph-sens__figure num">{beta != null ? beta2(beta) : 'None'}</span>
          <span className="small muted">{a.accountBeta != null ? 'account beta' : a.coveredHoldingsBeta != null ? 'beta of the covered holdings' : 'no verified price history'}, against {a.benchmark}; {share(a.betaCoverage, 1)} covered</span>
        </p>
        <div className="ph-sens__bar" aria-hidden="true">
          {bands.map((b) => <span key={b.id} style={{ flex: `${b.weight} 0 0`, background: BETA_BANDS[b.id]?.tone ?? 'var(--fill-2)' }} />)}
        </div>
        <div>
          {bands.filter((b) => BETA_BANDS[b.id]).map((b) => <Line key={b.id} dot={BETA_BANDS[b.id].tone} label={BETA_BANDS[b.id].label} sub={b.symbols.join(', ')} value={share(b.weight, 1)} />)}
        </div>
      </div>

      {fund && (
        <div className="ph-look">
          <h3 className="ph-rrows__section title">{fund.symbol}, looked through</h3>
          {fund.status === 'unavailable' ? <p className="small warn">{fund.symbol}'s holdings couldn't be read.</p> : (
            <div>
              <Line label="Fund entries" value={fund.holdingCount} sub={fund.asOf ? `State Street holdings of ${day(fund.asOf)}` : undefined} />
              <Line label="Of the fund disclosed" value={share(fund.holdingsCoverage, 2)} sub={fund.status === 'cached' ? 'cached issuer holdings' : undefined} />
              <Line label="Of your account" value={share(fund.fundWeight, 1)} />
            </div>
          )}
          {fund.source && <a className="ph-btn ph-btn--wide" href={fund.source} target="_blank" rel="noreferrer noopener"><Icon name="open_in_new" />State Street full holdings</a>}
        </div>
      )}
      <div>
        <Line label="Weights measured on" value={money(a.denominator)} sub={a.basis === 'account' ? 'broker account value' : 'priced holdings plus cash'} />
        {a.basis === 'account' && a.reconciliation > 0.01 && <Line label="Not matched to a position" value={dollars(a.reconciliation)} />}
      </div>
      {a.warnings.map((w) => <p key={w} className="small warn">{w}</p>)}
    </Deck>
  );
}

/** A share of the account as a bar on a 0 to 50% lane, with the line worth a second look marked on it. */
function Weight({ label, name, weight, line }: { label: string; name: string; weight: number; line?: number }) {
  const over = line != null && weight > line;
  return (
    <div className={cx('ph-conc__row', over && 'ph-conc__row--over')}>
      <span className="ph-conc__what">
        <span className="label">{label}</span>
        <span className="truncate">{name}</span>
      </span>
      <span className="ph-conc__n figure num">{share(weight, 1)}</span>
      <span className="ph-conc__lane" aria-hidden="true">
        <span className="ph-conc__fill" style={{ width: `${Math.min(1, weight / 0.5) * 100}%` }} />
        {line != null && <span className="ph-conc__line" style={{ left: `${(line / 0.5) * 100}%` }} />}
      </span>
      {over && <span className="ph-conc__flag small warn"><Icon name="warning" fill />Over {share(line)} of the account</span>}
    </div>
  );
}

const MEMBERS = 6;

/** A sector or a bet: its share, drawn to the scale of the largest (direct, then inside SPYG); it opens to what's in it. */
function GroupRow({ g, most, color, expanded, onTap, onHold, onOpen }: { g: Group; most: number; color: string; expanded: boolean; onTap: () => void; onHold?: () => void; onOpen: Opens }) {
  const securities = g.members.filter((h) => h.security);
  const o = outlookOf(securities);
  return (
    <div className="ph-grp" style={{ '--c': color } as CSSProperties}>
      <Press className="ph-grp__press" onTap={onTap} onHold={onHold ?? onTap} label={`${g.label}, ${share(g.weight, 1)} of the account`}>
        <span className="ph-grp__top">
          <span className="ph-grp__name truncate">{g.label}</span>
          {securities.length > 0 && <Icon name="expand_more" className={cx('ph-grp__caret', expanded && 'ph-grp__caret--open')} />}
          <span className="spacer" />
          <span className="num muted small">{dollars(g.value)}</span>
          <span className="ph-grp__share figure num">{share(g.weight, 1)}</span>
        </span>
        <span className="ph-grp__bar">
          <span className="ph-grp__direct" style={{ width: `${(g.direct / most) * 100}%` }} />
          <span className="ph-grp__fund" style={{ width: `${(g.fund / most) * 100}%` }} />
        </span>
      </Press>
      {expanded && securities.length > 0 && (
        <div className="ph-grp__members">
          {securities.slice(0, MEMBERS).map((h) => <Member key={h.symbol} h={h} onOpen={onOpen} />)}
          {securities.length > MEMBERS && (
            <p className="tiny muted ph-inv-more">and {plural(securities.length - MEMBERS, 'smaller holding')} worth {dollars(securities.slice(MEMBERS).reduce((n, h) => n + h.value, 0))} together</p>
          )}
          {o.covered > 0.005 && g.beta != null && <p className="tiny muted ph-inv-more">Beta {beta2(g.beta)}</p>}
        </div>
      )}
    </div>
  );
}

function Member({ h, onOpen }: { h: Holding; onOpen: Opens }) {
  const el = useRef<HTMLButtonElement>(null);
  return (
    <button ref={el} type="button" className="ph-line" onClick={() => onOpen(h.symbol, el.current?.getBoundingClientRect())}>
      <span className="ph-line__label">
        <span className="truncate"><strong>{h.symbol}</strong> {h.name === h.symbol ? '' : h.name}</span>
        <span className="ph-line__sub tiny muted truncate">{h.direct > 0.005 ? `${dollars(h.direct)} directly${h.fund > 0.005 ? `, ${dollars(h.fund)} inside SPYG` : ''}` : 'inside SPYG only'}</span>
      </span>
      <span className="ph-line__value num">{dollars(h.value)}</span>
    </button>
  );
}

/** The daily research run: when it last ran and when it's due, running it now, what each run found, and the companies it follows beyond what you hold. */
export function ResearchDeck({ state, book, onOpen }: { state: InvestmentState; book: Book; onOpen: Opens }) {
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  const [symbol, setSymbol] = useState('');
  const typed = symbol.trim().toUpperCase();
  const job = state.job, last = state.history[0], list = state.schedule.watchlist;
  const research = job?.kind === 'research';
  const latest = useMemo(() => new Map(state.reports.map((r) => [r.symbol, r])), [state.reports]);
  const track = async () => {
    if (!(await action('settings', { addSymbol: typed }))) setSymbol('');
  };
  return (
    <Deck title="Daily research" detail="through 2030" className="ph-invd">
      {research && job.isRunning && <p className="ph-inv-now"><span className="spinner" /><span>{job.progress.replace(' · ', ', ')}</span></p>}
      {research && job.status === 'failed' && <p className="ph-inv-now neg"><Icon name="error" fill /><span>The last research run failed {stamp(job.finishedAt ?? job.startedAt)}. {job.progress}</span></p>}
      {research && job.status === 'partial' && <p className="ph-inv-now warn"><Icon name="warning" fill /><span>{job.progress}</span></p>}
      {research && job.errors.length > 0 && <Gaps errors={job.errors} />}
      <div>
        <Line label="Last ran" value={last ? stamp(last.asOf, { weekday: true }) : 'Not yet'} sub={last ? (last.changes.length ? `${plural(last.changes.length, 'company', 'companies')} reviewed` : 'no company could be reviewed') : undefined} />
        <Line label="Next run" value={state.schedule.weeklyEnabled ? stamp(state.schedule.nextRunAt, { weekday: true }) : 'Paused'} />
      </div>
      <div className="ph-inv-toggle">
        <Toggle label="Research every market day at 8:30 a.m. & 5 p.m. Eastern" value={state.schedule.weeklyEnabled}
          onChange={(value) => { if (!busy) void action('settings', { weeklyEnabled: String(value) }); }} />
      </div>
      <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" disabled={!state.connected || busy} onClick={() => void action('research')}><Icon name="refresh" />Run research now</button>

      {state.history.length > 0 && (
        <div className="ph-digests">
          <h3 className="ph-rrows__section title">Digests</h3>
          {state.history.map((d) => <DigestRun key={d.id} digest={d} latest={latest} onOpen={onOpen} />)}
        </div>
      )}

      <div className="ph-tracking">
        <h3 className="ph-rrows__section title">Tracked candidates</h3>
        {list.length === 0 && <p className="ph-inv-none">None yet.</p>}
        {list.map((s) => (
          <div key={s} className="ph-tracking__item">
            <span className="ph-tracking__text">
              <strong>{s}</strong>
              <span className="small muted truncate">{book.bySymbol.get(s)?.name ?? state.reports.find((r) => r.symbol === s)?.name ?? ''}</span>
            </span>
            <button type="button" className="ph-btn" disabled={busy} onClick={() => void action('settings', { removeSymbol: s })}>Remove</button>
          </div>
        ))}
        <form className="ph-tracking__add" onSubmit={(e) => { e.preventDefault(); if (typed && !busy) void track(); }}>
          <input className="input" type="text" value={symbol} placeholder="Ticker" aria-label="Track a company by ticker" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())} />
          <button type="submit" className="ph-btn" disabled={!typed || busy}>Track</button>
        </form>
      </div>
    </Deck>
  );
}

function DigestRun({ digest: d, latest, onOpen }: { digest: InvestmentDigest; latest: Map<string, InvestmentReport>; onOpen: Opens }) {
  const reviewed = d.changes.some((c) => c.outcome);
  const heading = reviewed || d.kind === 'methodBreak' || d.kind === 'rates' ? runHeading(d)
    : d.changes.length ? `${plural(d.changes.length, 'company', 'companies')} reviewed` : 'No company could be reviewed';
  const rows = reviewed ? byOutcome(d.changes) : byMove(d.changes);
  return (
    <details className={cx('ph-fold', reviewed && 'ph-fold--review')}>
      <summary>
        <span className="ph-fold__text">
          <strong>{stamp(d.asOf, { weekday: true })}</strong>
          <span className="small muted">{heading}{d.errors.length ? `, ${plural(d.errors.length, 'gap')}` : ''}</span>
        </span>
      </summary>
      {d.errors.length > 0 && <Gaps errors={d.errors} />}
      {rows.map((c, index) => (
        <details key={c.symbol} className={cx('ph-change', c.outcome && 'ph-change--review')}
          style={c.outcome ? { '--rv-i': index } as CSSProperties : undefined}>
          <summary className="ph-change__head">
            {c.outcome ? <ReviewSummary change={c} on={d.asOf} /> : (
              <>
                <strong className="ph-change__symbol">{c.symbol}</strong>
                <Move c={c} />
                <Prices c={c} latest={latest.get(c.symbol)} />
                <span className="ph-change__gist tiny muted">{gist(c, d.asOf)}</span>
              </>
            )}
          </summary>
          <div className="ph-change__more">
            {c.outcome && <ReviewDetail change={c} on={d.asOf} />}
            <p className="tiny">{plain(c.changed, d.asOf)}</p>
            <p className="tiny muted">{plain(c.why, d.asOf)}</p>
            <button type="button" className="ph-btn" onClick={(e) => onOpen(c.symbol, e.currentTarget.getBoundingClientRect())}><Icon name="article" />Read {c.symbol}</button>
          </div>
        </details>
      ))}
      {reviewed && <LaneLegend />}
    </details>
  );
}

function ReviewSummary({ change: c, on }: { change: InvestmentChange; on: string }) {
  const value = entryValue(c);
  const previous = c.previousEntryValue ?? c.previousTarget;
  const pct = c.entryChangePct ?? c.targetChangePct;
  const moved = hasEntryMove(c.outcome) && pct != null && Math.abs(pct) >= 0.05;
  return (
    <>
      <span className="ph-change__outcome tiny"><strong className="ph-change__symbol">{c.symbol}</strong><Outcome change={c} /></span>
      {moved && <span className={cx('ph-change__move tiny num', pct > 0 ? 'pos' : 'neg')}>{rate(pct / 100, 1)}</span>}
      <ReviewLane lane={laneOf(c, 'row')} form="row" draw />
      <ReviewFacts change={c} form="row" />
      {c.outcome !== 'notReexamined' && <>
        {value != null && <span className="ph-change__target tiny num"><span className="muted">{entryLabel(c.entryBasis)}</span> {(moved || c.outcome === 'methodBreak' || c.outcome === 'rates') && previous != null && `${price(previous)} → `}{price(value)}</span>}
        <span className="ph-change__gist tiny muted">{gist(c, on)}</span>
      </>}
    </>
  );
}

/** A run's companies, the biggest move in the 2030 base target first, up or down; those without a move last. */
function byMove(changes: InvestmentChange[]): InvestmentChange[] {
  const size = (c: InvestmentChange) => (c.targetChangePct == null ? -1 : Math.abs(c.targetChangePct));
  return [...changes].sort((a, b) => size(b) - size(a) || a.symbol.localeCompare(b.symbol));
}

/** How far a run moved the company's 2030 base target. */
function Move({ c }: { c: InvestmentChange }) {
  if (c.baseTarget == null) return <span className="ph-change__move tiny muted">No target</span>;
  if (c.previousTarget == null || c.targetChangePct == null) return <span className="ph-change__move tiny muted">New</span>;
  const pct = c.targetChangePct;
  if (Math.abs(pct) < 0.05) return <span className="ph-change__move tiny muted num">0%</span>;
  return <span className={cx('ph-change__move tiny num', pct > 0 ? 'pos' : 'neg')}>{rate(pct / 100, 1)}</span>;
}

/**
 * Today's price and the 2030 base target as research has it now; when the run moved the target, from what to
 * what (and, on an older run since overtaken, where it stands now).
 */
function Prices({ c, latest }: { c: InvestmentChange; latest: InvestmentReport | undefined }) {
  const now = latest?.currentPrice;
  const target = latest?.baseTarget ?? c.baseTarget;
  const moved = c.baseTarget != null && c.previousTarget != null && c.targetChangePct != null && Math.abs(c.targetChangePct) >= 0.05;
  const since = moved && target != null && Math.abs(target - c.baseTarget!) >= 0.005 ? target : undefined;
  if (now == null && target == null) return null;
  return (
    <span className="ph-change__prices tiny num">
      {now != null && <span><span className="muted">Now </span>{price(now)}</span>}
      {moved ? (
        <span><span className="muted">Target </span>{price(c.previousTarget!)} → <strong>{price(c.baseTarget!)}</strong>{since != null && <span className="muted">, now {price(since)}</span>}</span>
      ) : target != null && <span><span className="muted">Target </span>{price(target)}</span>}
    </span>
  );
}

/** The research's text in local times, without its source marks. */
const plain = (text: string, on: string) => localTimes(text.replace(/\s*\[S\d+\](?:\s*\[S\d+\])*/g, '').trim(), on);

/** The first sentence of what the run found new: its line for the company. */
function gist(c: InvestmentChange, on: string): string {
  const text = plain(c.changed || c.why, on);
  return /^.+?(?<!\b[A-Z])[.!?](?=\s+["“(A-Z0-9]|$)/s.exec(text)?.[0] ?? text;
}

function Gaps({ errors }: { errors: string[] }) {
  return (
    <details className="ph-fold ph-fold--gaps">
      <summary><span className="small warn">{plural(errors.length, 'research gap')}</span></summary>
      <ul className="ph-fold__list">{errors.map((e) => <li key={e} className="tiny warn">{e}</li>)}</ul>
    </details>
  );
}

/**
 * The Robinhood connection: whether Ledger is connected, reading the positions again, disconnecting, and
 * connecting when it isn't (in Chrome on the Mac, which returns by itself, or from this phone, by pasting
 * the address the sign-in comes back to); and which of the plan's accounts this one is counted as.
 */
export function BrokerDeck({ state }: { state: InvestmentState }) {
  const action = useInvestments((s) => s.action);
  const accounts = useLedger((s) => s.data.accounts);
  const save = useLedger((s) => s.save);
  const busy = useBusy();
  const [armed, setArmed] = useState(false);
  const job = state.job;
  const positions = job && job.kind !== 'research' ? job : undefined;
  const { follower, candidate } = planAccount(accounts);

  return (
    <Deck title="Robinhood Agentic" className="ph-invd"
      action={<span className={cx('ph-inv-link', state.connected && 'ph-inv-link--on')}><Icon name={state.connected ? 'link' : 'link_off'} />{state.connected ? 'Connected' : 'Not connected'}</span>}>
      {positions?.isRunning && <p className="ph-inv-now"><span className="spinner" /><span>{positions.progress.replace(' · ', ', ')}</span></p>}
      {positions?.status === 'failed' && <p className="ph-inv-now neg"><Icon name="error" fill /><span>The last refresh failed {stamp(positions.finishedAt ?? positions.startedAt)}. {positions.progress}</span></p>}
      {positions && positions.errors.length > 0 && <Gaps errors={positions.errors} />}

      {state.portfolio && (
        <div>
          <Line label="Counted in your plan as" value={follower ? follower.name : 'Not yet'} tone={follower ? undefined : 'warn'} sub={follower ? 'its balance follows this account' : undefined} />
          <Line label="Companies held" value={`${state.companyCount} of ${state.companyLimit}`} />
        </div>
      )}
      {state.portfolio && !follower && candidate && (
        <button type="button" className="ph-btn ph-btn--wide" onClick={() => save(candidate.copy({ follows: 'robinhood' }))}><Icon name="link" />Use it as {candidate.name}</button>
      )}

      {state.connected ? (
        <div className="ph-inv-actions">
          {armed ? (
            <button type="button" className="ph-btn ph-inv-armed" disabled={busy} onClick={() => { setArmed(false); void action('disconnect'); }}>Disconnect Robinhood?</button>
          ) : (
            <button type="button" className="ph-btn" disabled={busy} onClick={() => { setArmed(true); window.setTimeout(() => setArmed(false), 4000); }}><Icon name="link_off" />Disconnect</button>
          )}
          <button type="button" className="ph-btn ph-btn--primary" disabled={busy} onClick={() => void action('positions/refresh')}><Icon name="refresh" />Refresh positions</button>
        </div>
      ) : <Connect />}
      {state.portfolio?.warnings.map((w) => <p key={w} className="small muted">{w}</p>)}
      <AreaKey to="plan" rest={['accounts']} label="Accounts in Plan" />
    </Deck>
  );
}

/**
 * Connecting Robinhood: in Chrome on the Mac (which returns by itself), or from this phone, by opening the
 * sign-in and pasting the address it comes back to. Shown where the account would be while there is none.
 */
export function Connect() {
  const { working, connection, connect, finish, cancelConnection } = useInvestments();
  const busy = useBusy();
  const [address, setAddress] = useState('');
  if (!connection) {
    return (
      <div className="ph-signin">
        <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" disabled={busy} onClick={() => void connect(true)}><Icon name="desktop_mac" />Connect in Chrome on the Mac</button>
        <button type="button" className="ph-btn ph-btn--wide" disabled={busy} onClick={() => void connect(false)}><Icon name="smartphone" />Sign in from this phone</button>
      </div>
    );
  }
  return (
    <div className="ph-signin">
      {connection.browser === 'mac' ? (
        <p className="ph-inv-now"><Icon name="desktop_mac" /><span><strong>Finish in Chrome on your Mac.</strong> Choose Allow in Robinhood.</span></p>
      ) : (
        <>
          <a className="ph-btn ph-btn--primary ph-btn--wide" href={connection.authorizationURL} target="_blank" rel="noreferrer noopener"><Icon name="open_in_new" />Open Robinhood sign-in</a>
          <label className="ph-signin__field">
            <span className="label">Return address, after choosing Allow</span>
            <input className="input" type="password" autoComplete="off" spellCheck={false} value={address} placeholder="http://127.0.0.1…" onChange={(e) => setAddress(e.target.value)} />
          </label>
          <button type="button" className="ph-btn ph-btn--wide" disabled={working || !connection.acceptsReturnAddress(address)}
            onClick={() => { const pasted = address; setAddress(''); void finish(pasted); }}>Finish connection</button>
        </>
      )}
      <div><Line label="Sign-in expires" value={stamp(connection.expiresAt)} /></div>
      <button type="button" className="ph-btn ph-btn--wide" disabled={working} onClick={() => { setAddress(''); void cancelConnection(); }}>Cancel sign-in</button>
    </div>
  );
}

/** Trading: a limit order to review with Robinhood, and what became of the ones that went past the review. */
export function OrdersDeck({ state, busy, onTrade, onTicket }: { state: InvestmentState; busy: boolean; onTrade: () => void; onTicket: (ticket: InvestmentTicket) => void }) {
  const placed = state.tickets.filter((t) => t.status !== 'preview');
  const waiting = state.tickets.filter((t) => t.status === 'preview' && t.canConfirm);
  return (
    <Deck title="Orders" detail={placed.length ? plural(placed.length, 'order') : undefined} className="ph-invd">
      <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" disabled={!state.connected || busy} onClick={onTrade}><Icon name="swap_horiz" />Trade</button>
      {waiting.map((t) => (
        <button key={t.id} type="button" className="ph-btn ph-btn--wide ph-inv-waiting" onClick={() => onTicket(t)}>
          <Icon name="timer" />Reviewed, not sent: {t.side} {t.quantity} {t.symbol}
        </button>
      ))}
      {placed.length === 0 ? <p className="ph-inv-none">No orders yet.</p> : (
        <div className="receipts">{placed.map((t) => <OrderReceipt key={t.id} ticket={t} onOpen={() => onTicket(t)} />)}</div>
      )}
    </Deck>
  );
}
