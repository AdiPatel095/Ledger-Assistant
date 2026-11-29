import { AnimatePresence, motion } from '@ledger/motion';
import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { at, book, change, FUND, itemLine, MEMBERS_SHOWN, perYear, TICKS, useHoldings, worth, type Line as Row, type Order, type View } from '../../app/overview/model.ts';
import { compact, dollars, money, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { SPRING } from '../frame.ts';
import { AreaKey, Deck, Line, Press, Seg, Sheet, SheetBody } from '../kit.tsx';

const FIRST = 8;

/**
 * What you hold and where research puts it in 2030: solid is what you have, hatching is the forecast. The
 * whole portfolio twice on one scale (now, and at the base targets), then each holding as a block to scale
 * over a track that measures its 2030 range against today's price. Three cuts of the same holdings:
 * security by security, by sector, or by bet (sector and bet look through SPYG). A sector or bet opens to
 * what's in it; a press on a security, or a press and hold on anything, opens the prices behind the track.
 */
export function HoldingsDeck() {
  const { state, problem } = useHoldings();
  const [view, setView] = useState<View>('security');
  const [order, setOrder] = useState<Order>('size');
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [peek, setPeek] = useState<Row | null>(null);
  const [shown, setShown] = useState<Row | null>(null);
  if (peek && peek !== shown) setShown(peek);
  const b = useMemo(() => book(state, view, order), [state, view, order]);
  const lines = all ? b.lines : b.lines.slice(0, FIRST);

  return (
    <Deck title="Holdings and 2030 targets" className="ph-holdings">
      {!state ? (problem ? <p className="ph-empty warn">{problem}</p> : <div className="spinner" />)
        : b.items.length === 0 ? <p className="ph-empty">{state.connected ? 'No holdings yet. Refresh positions in Investments.' : 'Connect Robinhood in Investments.'}</p>
        : (
          <>
            {/* The whole portfolio twice, on one scale: what it is, and what it would be at the base targets. */}
            <div className="ph-pf">
              <p className="ph-pf__what"><span className="figure ph-pf__figure"><Rolling value={b.now} format={dollars} /></span><span className="label">held now</span></p>
              <span className="ph-pf__bar" style={{ width: `${(b.now / b.widest) * 100}%` }}>
                {b.lines.map((l) => <span key={l.key} className="ph-pf__seg" style={{ flexGrow: l.direct + l.fund }} />)}
              </span>
              <p className="ph-pf__what">
                <span className="figure ph-pf__figure"><Rolling value={b.then} format={dollars} /></span>
                <span className="label">at the 2030 base targets{b.growth != null ? `, ${b.growth >= 0 ? '+' : ''}${share(b.growth, 1)} a year` : ''}</span>
              </p>
              <span className="ph-pf__bar ph-pf__bar--then" style={{ width: `${(b.then / b.widest) * 100}%` }}>
                {b.lines.map((l) => <span key={l.key} className="ph-pf__seg" style={{ flexGrow: l.base + (l.direct + l.fund - l.covered) }} />)}
              </span>
            </div>

            <div className="ph-hold__cuts">
              <Seg label="Group holdings by" value={view} onChange={(v) => { setView(v); setOpen(null); setAll(false); }}
                options={[{ value: 'security', label: 'Security' }, { value: 'sector', label: 'Sector' }, { value: 'bet', label: 'Bet' }]} />
              <Seg label="Order" value={order} onChange={setOrder} options={[{ value: 'size', label: 'Largest' }, { value: 'room', label: 'Most room' }]} />
            </div>

            <div className="ph-hold">
              <div className="ph-hold__axis label" aria-hidden="true">
                <span />
                <span className="ph-hold__ticks">{TICKS.map((t) => <span key={t.m} style={{ left: `${at(t.m) * 100}%` }}>{t.label}</span>)}</span>
              </div>
              {lines.map((l) => {
                const grouped = !l.one;
                const expanded = grouped && open === l.key;
                return (
                  <div key={l.key} className="ph-hold__group">
                    <HoldingRow l={l} most={b.most} expandable={grouped} expanded={expanded}
                      onTap={() => (grouped ? setOpen(expanded ? null : l.key) : setPeek(l))} onHold={() => setPeek(l)} />
                    <AnimatePresence initial={false}>
                      {expanded && (
                        <motion.div className="ph-hold__members" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={SPRING.settle}>
                          {l.members.slice(0, MEMBERS_SHOWN).map((i) => {
                            const one = itemLine(i);
                            return <HoldingRow key={i.symbol} member l={one} most={b.most} onTap={() => setPeek(one)} onHold={() => setPeek(one)} />;
                          })}
                          {l.members.length > MEMBERS_SHOWN && (
                            <p className="ph-hold__more tiny muted">
                              and {plural(l.members.length - MEMBERS_SHOWN, 'smaller holding')} worth {dollars(l.members.slice(MEMBERS_SHOWN).reduce((n, i) => n + worth(i), 0))} together
                            </p>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
            {b.lines.length > FIRST && (
              <button type="button" className="ph-btn ph-btn--wide" onClick={() => setAll(!all)}>
                <Icon name={all ? 'unfold_less' : 'unfold_more'} />{all ? 'Show fewer' : `Show all ${b.lines.length}`}
              </button>
            )}
            <div className="legend">
              <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />Held directly</span>
              <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'color-mix(in oklch, var(--accent) 42%, transparent)' } as CSSProperties} />Inside SPYG</span>
              <span className="legend__item"><span className="ph-legend__hatch" />2030 range</span>
              <span className="legend__item"><span className="ph-legend__mark" />Base target</span>
            </div>
            <p className={cx('tiny', b.stale ? 'warn' : 'muted')}>
              {b.stale && 'Some research is older than 8 days; refresh it before relying on a target. '}
              Research covers {dollars(b.covered)} of the {dollars(b.now)} you hold{b.asOf ? `, as of ${b.asOf}` : ''}.
            </p>
          </>
        )}
      <AreaKey to="investments" />
      <HoldingPeek l={shown} open={peek !== null} onClose={() => setPeek(null)} />
    </Deck>
  );
}

/** One row: a security, or a sector or bet that opens to show what's in it. */
function HoldingRow({ l, most, member, expandable, expanded, onTap, onHold }: {
  l: Row;
  /** The largest position in view: blocks are drawn to this scale. */
  most: number;
  /** A row inside an opened sector or bet. */
  member?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  onTap: () => void;
  onHold: () => void;
}) {
  const value = l.direct + l.fund;
  const known = l.covered > 0.005;
  const base = known ? l.base / l.covered : undefined;
  const lo = known ? Math.min(l.bear, l.bull) / l.covered : undefined, hi = known ? Math.max(l.bear, l.bull) / l.covered : undefined;
  const rate = perYear(base);
  return (
    <Press className={cx('ph-hrow', member && 'ph-hrow--member')} onTap={onTap} onHold={onHold}
      label={`${l.title}, ${dollars(value)}${rate != null ? `, ${share(rate)} a year to 2030` : ''}`}>
      <span className="ph-hrow__top">
        <strong className="ph-hrow__title truncate">{l.title}</strong>
        {expandable && <Icon name="expand_more" className={cx('ph-hrow__caret', expanded && 'ph-hrow__caret--open')} />}
        <span className="ph-hrow__sub tiny muted truncate">{l.sub}</span>
        <span className="ph-hrow__value num">{dollars(value)}</span>
        <span className={cx('ph-hrow__rate num', rate == null ? 'muted' : rate < 0 ? 'neg' : rate >= 0.15 ? 'pos' : undefined)}>
          {rate != null ? `${rate >= 0 ? '+' : ''}${share(rate)}` : '–'}
        </span>
      </span>
      <span className="ph-hrow__bars">
        <span className="ph-hrow__block">
          <span className="ph-hrow__direct" style={{ width: `${(l.direct / most) * 100}%` }} />
          <span className="ph-hrow__fund" style={{ width: `${(l.fund / most) * 100}%` }} />
        </span>
        <span className="ph-hrow__track">
          {known && base != null && lo != null && hi != null && (
            <>
              <span className="ph-hrow__range" style={{ left: `${at(lo) * 100}%`, width: `${(at(hi) - at(lo)) * 100}%` }} />
              <span className={cx('ph-hrow__base', base < 1 && 'ph-hrow__base--down')} style={{ left: `${at(base) * 100}%` }} />
            </>
          )}
        </span>
      </span>
    </Press>
  );
}

/** The prices behind a row's track, in a sheet: what the pointer shows on the wall. */
function HoldingPeek({ l, open, onClose }: { l: Row | null; open: boolean; onClose: () => void }) {
  if (!l) return null;
  const value = l.direct + l.fund;
  const known = l.covered > 0.005;
  const base = known ? l.base / l.covered : undefined;
  const lo = known ? Math.min(l.bear, l.bull) / l.covered : undefined, hi = known ? Math.max(l.bear, l.bull) / l.covered : undefined;
  const rate = perYear(base);
  const one = l.one;
  return (
    <Sheet open={open} onClose={onClose} title={one && l.sub ? l.sub : l.title} detail={dollars(value)}>
      <SheetBody>
        <div>
          <Line dot="var(--accent)" label="Held directly" value={dollars(l.direct)} />
          <Line dot="color-mix(in oklch, var(--accent) 42%, transparent)" label={`Inside ${FUND}`} value={dollars(l.fund)} />
          {one?.price != null && <Line label="Price now" value={money(one.price)} />}
          {one && one.base != null && (
            <Line label="2030 base target" value={money(one.base)} tone={rate == null ? undefined : rate < 0 ? 'neg' : 'pos'}
              sub={rate != null ? `${rate >= 0 ? '+' : ''}${share(rate, 1)} a year from here` : undefined} />
          )}
          {one && one.bear != null && one.bull != null && <Line label="2030 range" value={`${compact(one.bear)} to ${compact(one.bull)}`} sub={one.stale ? 'research older than 8 days' : undefined} />}
          {!one && known && base != null && lo != null && hi != null && (
            <>
              <Line label="By 2030, at the base targets" value={change(base)} tone={base < 1 ? 'neg' : 'pos'}
                sub={`on the ${share(l.covered / Math.max(value, 0.01))} with research${rate != null ? `, ${rate >= 0 ? '+' : ''}${share(rate, 1)} a year` : ''}`} />
              <Line label="2030 range" value={`${change(lo)} to ${change(hi)}`} />
            </>
          )}
          {!known && <Line label="Research" value="None yet" />}
        </div>
        <AreaKey to="investments" rest={one ? [one.symbol] : []} label={one ? `${one.symbol} in Investments` : undefined} onGo={onClose} />
      </SheetBody>
    </Sheet>
  );
}
