import { AnimatePresence, motion } from '@ledger/motion';
import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { book, change, itemLine, MEMBERS_SHOWN, perYear, useHoldings, worth, type Line, type View } from '../../app/overview/model.ts';
import { compact, dollars, money, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Heading, Key, Ledger, Readout, Row, Scene, Tabs, Tape, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';
import { reach } from './model.ts';

/** How many of a sector's or a bet's holdings are listed before the rest are summed up. */
const MEMBERS_LISTED = 24;

/**
 * What you hold and where research puts it in 2030. The channel is the whole portfolio twice on one scale:
 * what it is, solid, and what it would be at the base targets, hatched. Under it every holding in dollars on
 * one scale: what you have (held directly, then inside SPYG), and beneath it the 2030 range from the cautious
 * case to the hopeful one, with the base target as the mark. Beside them the same holdings cut by sector or
 * by bet (both look through SPYG, so a company owned directly and through the fund counts once, in full):
 * resting on a cut lights what's in it, pressing it lists what's in it.
 */
export function HoldingsScene() {
  const { on } = useScene();
  const { state, problem } = useHoldings();
  const [cut, setCut] = useState<Exclude<View, 'security'>>('sector');
  const [order, setOrder] = useState<'size' | 'room'>('size');
  const [hot, setHot] = useState<Line | null>(null);
  /** The sector or bet the pointer is on, and the one that's been pressed. */
  const [over, setOver] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  // The holdings security by security, with their totals, and the same holdings cut by sector or by bet.
  const totals = useMemo(() => book(state, 'security', order), [state, order]);
  const { items, lines } = totals;
  const cuts = useMemo(() => book(state, cut, order).lines, [state, cut, order]);
  const focused = picked ? cuts.find((c) => c.key === picked) : undefined;
  const lit = useMemo(() => {
    const group = cuts.find((c) => c.key === (over ?? picked));
    return group ? new Set(group.members.map((i) => i.symbol)) : undefined;
  }, [cuts, over, picked]);
  // The rows: every security, or what's in the sector or bet that's been pressed.
  const rows = useMemo(() => (focused ? focused.members.slice(0, MEMBERS_LISTED).map(itemLine) : lines), [focused, lines]);
  const rest = focused ? focused.members.slice(MEMBERS_LISTED) : [];

  const widest = Math.max(1, totals.now, totals.then) * 1.03;
  // Every row on one dollar scale: the largest position, or the furthest any 2030 range reaches.
  const scale = Math.max(1, ...rows.map((l) => Math.max(l.direct + l.fund, reach(l)?.hi ?? 0))) * 1.04;
  const most = Math.max(1, ...cuts.map((c) => c.direct + c.fund)) * 1.04;
  const asOf = totals.asOf;
  const tone = (i: number) => (i % 2 ? 'color-mix(in oklch, var(--accent) 68%, transparent)' : 'var(--accent)');
  const inCut = (l: Line) => !lit || l.members.some((i) => lit.has(i.symbol));
  const nowPieces = useMemo<Piece[]>(() => lines.map((l, i) => ({ id: l.key, amount: l.direct + l.fund, color: tone(i), label: l.title, off: !inCut(l) })), [lines, lit]); // eslint-disable-line react-hooks/exhaustive-deps
  const thenPieces = useMemo<Piece[]>(() => lines.map((l) => ({ id: l.key, amount: l.base + (l.direct + l.fund - l.covered), color: 'var(--accent)', kind: 'hatch', off: !inCut(l) })), [lines, lit]); // eslint-disable-line react-hooks/exhaustive-deps
  const hotKey = hot ? lines.find((l) => l.key === hot.key)?.key ?? null : null;
  const pickHot = (key: string | null) => setHot(key ? lines.find((l) => l.key === key) ?? null : null);
  // The cut a security under the pointer belongs to lights up beside it.
  const hotCut = hot?.one ? (cut === 'sector' ? hot.one.sector : hot.one.bet) : undefined;
  const empty = !state ? (problem ?? 'Loading') : items.length === 0 ? (state.connected ? 'No holdings yet. Refresh positions in Investments.' : 'Connect Robinhood in Investments.') : undefined;

  useKeys({ Escape: () => setPicked(null) }, on && picked != null);

  return (
    <Scene id="holdings" name="Holdings" figure={empty ? '–' : <Rolling value={totals.now} format={dollars} />} caption={empty ?? 'held now'}
      aside={(
        <>
          {!empty && (
            <div className="lt-facts">
              <Fact label="At the 2030 base targets" tone={totals.growth != null && totals.growth < 0 ? 'neg' : undefined}>
                <strong>{dollars(totals.then)}</strong>{totals.growth != null ? `, ${totals.growth >= 0 ? '+' : ''}${share(totals.growth, 1)} a year` : ''}
              </Fact>
              <Fact label="Research covers" tone={totals.stale ? 'warn' : undefined}>
                <strong>{dollars(totals.covered)}</strong>{totals.stale ? ', some older than 8 days' : ` of ${dollars(totals.now)}`}
              </Fact>
            </div>
          )}
          <Tabs label="Order" value={order} onChange={setOrder} options={[{ value: 'size', label: 'Largest' }, { value: 'room', label: 'Most room' }]} />
          <button type="button" className="iconbtn" onClick={() => visit('investments')} aria-label="Open Investments" title="Open Investments"><Icon name="arrow_outward" /></button>
        </>
      )}>
      <Channel className="lt-ov-hold">
        <Gutter title="Now" label={asOf && `as of ${asOf}`} />
        <Tape size="line" scale={widest} pieces={nowPieces} labels="name" hot={hotKey} dim onHot={pickHot} />
        <Values figure={empty ? '–' : compact(totals.now)} />

        <Gutter title="2030" label="at the base targets" />
        <Tape size="line" scale={widest} pieces={thenPieces} hot={hotKey} dim onHot={pickHot} />
        <Values figure={empty ? '–' : compact(totals.then)} />

        <span /><Axis scale={widest} count={8} /><span />
      </Channel>

      <Ledger aside={!empty && (
        <section aria-label="By sector or bet" onPointerLeave={() => setOver(null)}>
          <Heading title={cut === 'sector' ? 'By sector' : 'By bet'} detail={plural(cuts.length, cut)}>
            <Tabs label="Cut holdings by" value={cut} onChange={(next) => { setCut(next); setPicked(null); setOver(null); }}
              options={[{ value: 'sector', label: 'Sector' }, { value: 'bet', label: 'Bet' }]} />
          </Heading>
          {cuts.map((c) => {
            const r = reach(c);
            const rate = perYear(r ? c.base / c.covered : undefined);
            return (
              <button key={c.key} type="button" className={cx('lt-ov-cut', (over === c.key || hotCut === c.key) && 'lt-ov-cut--hot', picked === c.key && 'lt-ov-cut--on')}
                aria-pressed={picked === c.key} onPointerEnter={() => setOver(c.key)} onClick={() => { setPicked(picked === c.key ? null : c.key); setOpen(null); }}>
                <span className="lt-ov-cut__text">
                  <span className="lt-ov-cut__name truncate">{c.title}</span>
                  <span className="tiny muted truncate">{c.sub}</span>
                </span>
                <Tape size="row" bare scale={most} pieces={[
                  { id: 'direct', amount: c.direct, color: 'var(--accent)' },
                  { id: 'fund', amount: c.fund, color: 'color-mix(in oklch, var(--accent) 42%, transparent)' },
                ]} />
                <strong className="num">{dollars(c.direct + c.fund)}</strong>
                <span className={cx('num lt-ov-hold__rate', rate == null ? 'muted' : rate < 0 ? 'neg' : rate >= 0.15 ? 'pos' : undefined)}>{rate != null ? `${rate >= 0 ? '+' : ''}${share(rate)}` : '–'}</span>
              </button>
            );
          })}
        </section>
      )}>
        <Row head name={focused
          ? <button type="button" className="lt-ov-hold__back" onClick={() => setPicked(null)}><Icon name="close" />{focused.title}<Key>esc</Key></button>
          : 'Holding'}
          values={<><span>Value</span><span className="lt-ov-hold__rate">A year</span></>}>
          <Axis scale={scale} count={8} />
        </Row>
        {rows.map((l) => {
          const grouped = !l.one;
          const expanded = grouped && open === l.key;
          return (
            <div key={l.key} className="lt-ov-hold__group">
              <HoldingRow l={l} scale={scale} hot={hot?.key === l.key} dim={!focused && !inCut(l)} expandable={grouped} expanded={expanded}
                onHot={(is) => setHot(is ? l : null)} onClick={() => (grouped ? setOpen(expanded ? null : l.key) : visit('investments'))} />
              <AnimatePresence initial={false}>
                {expanded && (
                  <motion.div className="lt-ov-hold__members" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
                    {l.members.slice(0, MEMBERS_SHOWN).map((i) => {
                      const member = itemLine(i);
                      const key = `${l.key}/${i.symbol}`;
                      return <HoldingRow key={key} l={member} scale={scale} member hot={hot?.key === key} onHot={(is) => setHot(is ? { ...member, key } : null)} onClick={() => visit('investments')} />;
                    })}
                    {l.members.length > MEMBERS_SHOWN && (
                      <p className="lt-ov-hold__more tiny muted">
                        and {plural(l.members.length - MEMBERS_SHOWN, 'smaller holding')} worth {dollars(l.members.slice(MEMBERS_SHOWN).reduce((n, i) => n + worth(i), 0))} together
                      </p>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
        {rest.length > 0 && <p className="lt-ov-hold__more tiny muted">and {plural(rest.length, 'smaller holding')} worth {dollars(rest.reduce((n, i) => n + worth(i), 0))} together</p>}
        {!empty && (
          <div className="lt-legend lt-ov-hold__legend">
            <span><span className="lt-legend__solid" />Held directly</span>
            <span><span className="lt-legend__solid" style={{ '--c': 'color-mix(in oklch, var(--accent) 42%, transparent)' } as CSSProperties} />Inside SPYG</span>
            <span><span className="lt-legend__hatch lt-hatch" />2030 range</span>
            <span><span className="lt-legend__mark" />Base target</span>
          </div>
        )}
      </Ledger>

      <Readout show={!!hot && on}>{hot && <HoldingRead l={hot} />}</Readout>
    </Scene>
  );
}

/** One row: a security, or the rest of the fund, which opens to show what's in it. */
function HoldingRow({ l, scale, hot, dim, member, expandable, expanded, onHot, onClick }: {
  l: Line;
  /** The dollars the full width of the line stands for. */
  scale: number;
  hot: boolean;
  dim?: boolean;
  /** A row inside the opened rest of the fund. */
  member?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  onHot: (on: boolean) => void;
  onClick: () => void;
}) {
  const value = l.direct + l.fund;
  const r = reach(l);
  const rate = perYear(r ? l.base / l.covered : undefined);
  const pieces: Piece[] = [
    { id: 'direct', amount: l.direct, color: 'var(--accent)' },
    { id: 'fund', amount: l.fund, color: 'color-mix(in oklch, var(--accent) 42%, transparent)' },
  ];
  const at = (v: number) => `${(Math.min(scale, Math.max(0, v)) / scale) * 100}%`;
  return (
    <Row name={<>{l.title}{expandable && <Icon name="expand_more" className={cx('lt-ov-hold__caret', expanded && 'lt-ov-hold__caret--open')} />}</>} sub={l.sub || undefined}
      onClick={onClick} hot={hot} dim={dim} onHot={onHot} className={cx('lt-ov-hold__row', member && 'lt-ov-hold__row--member')}
      values={(
        <>
          <strong>{dollars(value)}</strong>
          <span className={cx('lt-ov-hold__rate', rate == null ? 'muted' : rate < 0 ? 'neg' : rate >= 0.15 ? 'pos' : undefined)}>{rate != null ? `${rate >= 0 ? '+' : ''}${share(rate)}` : '–'}</span>
        </>
      )}>
      <Tape scale={scale} pieces={pieces} bare className="lt-ov-hold__tape">
        {r && (
          <>
            <span className={cx('lt-ov-range lt-hatch', hot && 'lt-hatch--live')} style={{ left: at(r.lo), width: `calc(${at(r.hi)} - ${at(r.lo)})` }} />
            <span className={cx('lt-ov-base', r.base < r.value && 'lt-ov-base--down')} style={{ left: at(r.base) }} />
          </>
        )}
      </Tape>
    </Row>
  );
}

/** What the pointer is on: a holding's prices now and in 2030, or the rest of the fund's range. */
function HoldingRead({ l }: { l: Line }) {
  const r = reach(l);
  const one = l.one;
  const value = l.direct + l.fund;
  return (
    <>
      <span className="lt-readout__line"><strong>{l.title}</strong>{one && l.sub && <span className="truncate">{l.sub}</span>}<span className="num">{dollars(value)}</span></span>
      {one ? (
        one.price != null && one.base != null
          ? <span className="tiny num">{money(one.price)} now, {money(one.base)} in 2030{one.bear != null && one.bull != null ? `; range ${compact(one.bear)} to ${compact(one.bull)}` : ''}</span>
          : <span className="tiny num">{one.price != null ? `${money(one.price)} now, no research yet` : 'No research yet'}</span>
      ) : r ? (
        <span className="tiny num">
          {change(l.base / l.covered)} by 2030, range {change(Math.min(l.bear, l.bull) / l.covered)} to {change(Math.max(l.bear, l.bull) / l.covered)}, on the {share(l.covered / Math.max(value, 0.01))} with research
        </span>
      ) : <span className="tiny">No research yet</span>}
      {one && <span className="tiny">{one.sector}; {one.bet}</span>}
      <span className="tiny num">{dollars(l.direct)} held directly, {dollars(l.fund)} inside SPYG</span>
    </>
  );
}
