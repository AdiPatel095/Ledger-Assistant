import { AnimatePresence, motion } from '@ledger/motion';
import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { compact, dollars, money, plural, share } from '../../ui/format.ts';
import { cx, Icon, Panel, Rolling, Segmented } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { at, book, change, line, MEMBERS_SHOWN, perYear, TICKS, useHoldings, worth, type Line, type Order, type View } from './model.ts';

// The laptop design still imports these from here; they live in the model now.
export { at, change, FUND, line, MEMBERS_SHOWN, names, perYear, TICKS, titled, worth, type Investments, type Item, type Line, type View } from './model.ts';

/**
 * What you hold and where research puts it in 2030, in the app's own terms: solid is what you have, hatching
 * is the forecast. Three ways to cut the same holdings: security by security, by sector, or by bet (the
 * theme each security is a wager on). Sector and bet look through SPYG, so a company you own directly and
 * through the fund counts once, in full. Each row is a block to scale (direct, then inside SPYG) and a track
 * that measures the 2030 range, cautious to hopeful, against today's price.
 */
export function Holdings() {
  const go = useRoute((s) => s.go);
  const { state, problem } = useHoldings();
  const [view, setView] = useState<View>('security');
  const [order, setOrder] = useState<Order>('size');
  const [hot, setHot] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Every security you own (SPYG opened up into what it holds), cut the way the tabs ask, with the totals.
  const { items, lines, now, then, covered, growth, widest, most, stale, asOf } = useMemo(() => book(state, view, order), [state, view, order]);
  const head = view === 'security' ? 'Holding' : view === 'sector' ? 'Sector' : 'Bet';

  return (
    <Panel title="Holdings and 2030 targets" detail={asOf && `as of ${asOf}`} scroll
      action={(
        <>
          <Segmented label="Group holdings by" value={view} onChange={(v) => { setView(v); setOpen(null); }}
            options={[{ value: 'security', label: 'Security' }, { value: 'sector', label: 'Sector' }, { value: 'bet', label: 'Bet' }]} />
          <Segmented label="Order" value={order} onChange={setOrder} options={[{ value: 'size', label: 'Largest' }, { value: 'room', label: 'Most room' }]} />
          <button type="button" className="iconbtn" onClick={() => go('investments')} aria-label="Open Investments" title="Open Investments"><Icon name="arrow_outward" /></button>
        </>
      )}>
      {!state ? (problem ? <p className="empty warn">{problem}</p> : <div className="spinner" />)
        : items.length === 0 ? <p className="empty">{state.connected ? 'No holdings yet. Refresh positions in Investments.' : 'Connect Robinhood in Investments.'}</p>
        : (
          <>
            {/* The whole portfolio twice, on one scale: what it is, and what it would be at the base targets. */}
            <div className="pf">
              <div className="pf__line">
                <span className="pf__what"><span className="figure pf__figure"><Rolling value={now} format={dollars} /></span><span className="label">held now</span></span>
                <span className="pf__bar" style={{ width: `${(now / widest) * 100}%` }}>
                  {lines.map((l) => (
                    <span key={l.key} className={cx('pf__seg', hot === l.key && 'pf__seg--hot')} style={{ flexGrow: l.direct + l.fund }}
                      onPointerEnter={() => setHot(l.key)} onPointerLeave={() => setHot(null)} title={`${l.title}: ${dollars(l.direct + l.fund)}`} />
                  ))}
                </span>
              </div>
              <div className="pf__line">
                <span className="pf__what">
                  <span className="figure pf__figure"><Rolling value={then} format={dollars} /></span>
                  <span className="label">at the 2030 base targets{growth != null ? `, ${growth >= 0 ? '+' : ''}${share(growth, 1)} a year` : ''}</span>
                </span>
                <span className="pf__bar pf__bar--then" style={{ width: `${(then / widest) * 100}%` }}>
                  {lines.map((l) => (
                    <span key={l.key} className={cx('pf__seg', hot === l.key && 'pf__seg--hot')} style={{ flexGrow: l.base + (l.direct + l.fund - l.covered) }}
                      onPointerEnter={() => setHot(l.key)} onPointerLeave={() => setHot(null)} />
                  ))}
                </span>
              </div>
            </div>

            <div className={cx('hold', view !== 'security' && 'hold--groups')}>
              <div className="hold__head label" aria-hidden="true">
                <span>{head}</span>
                <span>Position</span>
                <span className="hold__num" />
                <span className="hold__axis">
                  {TICKS.map((t) => <span key={t.m} style={{ left: `${at(t.m) * 100}%` }}>{t.label}</span>)}
                </span>
                <span className="hold__num">A year</span>
              </div>
              {lines.map((l) => {
                const grouped = !l.one;
                const expanded = grouped && open === l.key;
                return (
                  <div key={l.key} className="hold__group">
                    <HoldingRow l={l} most={most} hot={hot === l.key} expandable={grouped} expanded={expanded}
                      onHot={(on) => setHot(on ? l.key : null)}
                      onClick={() => (grouped ? setOpen(expanded ? null : l.key) : go('investments'))} />
                    <AnimatePresence initial={false}>
                      {expanded && (
                        <motion.div className="hold__members" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
                          {l.members.slice(0, MEMBERS_SHOWN).map((i) => (
                            <HoldingRow key={i.symbol} member l={line(i.symbol, i.symbol, i.name.toLowerCase() === i.symbol.toLowerCase() ? '' : i.name, [i], i)} most={most}
                              hot={hot === `${l.key}/${i.symbol}`} onHot={(on) => setHot(on ? `${l.key}/${i.symbol}` : null)} onClick={() => go('investments')} />
                          ))}
                          {l.members.length > MEMBERS_SHOWN && (
                            <p className="hold__more tiny muted">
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
            <div className="legend">
              <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />Held directly</span>
              <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'color-mix(in oklch, var(--accent) 42%, transparent)' } as CSSProperties} />Inside SPYG</span>
              <span className="legend__item"><span className="legend__hatch" />2030 range</span>
              <span className="legend__item"><span className="legend__mark" />Base target</span>
            </div>
            <p className={cx('tiny', stale ? 'warn' : 'muted')}>
              {stale && 'Some research is older than 8 days; refresh it before relying on a target. '}
              Research covers {dollars(covered)} of the {dollars(now)} you hold.
            </p>
          </>
        )}
    </Panel>
  );
}

/** One row: a security, or a sector or bet that opens to show what's in it. */
function HoldingRow({ l, most, hot, member, expandable, expanded, onHot, onClick }: {
  l: Line;
  /** The largest position in view: blocks are drawn to this scale. */
  most: number;
  hot: boolean;
  /** A row inside an opened sector or bet. */
  member?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  onHot: (on: boolean) => void;
  onClick: () => void;
}) {
  const value = l.direct + l.fund;
  const known = l.covered > 0.005;
  const base = known ? l.base / l.covered : undefined;
  const lo = known ? Math.min(l.bear, l.bull) / l.covered : undefined, hi = known ? Math.max(l.bear, l.bull) / l.covered : undefined;
  const rate = perYear(base);
  const one = l.one;
  return (
    <button type="button" className={cx('hrow', hot && 'hrow--hot', member && 'hrow--member')} aria-expanded={expandable ? !!expanded : undefined}
      onPointerEnter={() => onHot(true)} onPointerLeave={() => onHot(false)} onClick={onClick}>
      <span className="hrow__name">
        <span className="hrow__title">
          <strong className="truncate">{l.title}</strong>
          {expandable && <Icon name="expand_more" className={cx('hrow__caret', expanded && 'hrow__caret--open')} />}
        </span>
        <span className="tiny muted truncate">{l.sub}</span>
      </span>
      <span className="hrow__block" title={`${dollars(l.direct)} held directly, ${dollars(l.fund)} inside SPYG`}>
        <span className="hrow__direct" style={{ width: `${(l.direct / most) * 100}%` }} />
        <span className="hrow__fund" style={{ width: `${(l.fund / most) * 100}%` }} />
      </span>
      <span className="hold__num hrow__value num">{dollars(value)}</span>
      <span className="hrow__track">
        {known && base != null && lo != null && hi != null ? (
          <>
            <span className="hrow__range" style={{ left: `${at(lo) * 100}%`, width: `${(at(hi) - at(lo)) * 100}%` }} />
            <span className={cx('hrow__base', base < 1 && 'hrow__base--down')} style={{ left: `${at(base) * 100}%` }} />
            <span className="hrow__prices tiny num">
              {one
                ? hot && one.bear != null && one.bull != null
                  ? <>2030 range <strong>{compact(one.bear)}</strong> to <strong>{compact(one.bull)}</strong></>
                  : <>{money(one.price!)} now, <strong>{money(one.base!)}</strong> in 2030</>
                : hot
                  ? <>2030 range <strong>{change(lo)}</strong> to <strong>{change(hi)}</strong></>
                  : <><strong>{change(base)}</strong> by 2030, on the {share(l.covered / Math.max(value, 0.01))} with research</>}
            </span>
          </>
        ) : <span className="hrow__prices tiny muted">{one?.price != null ? `${money(one.price)} now, no research yet` : 'No research yet'}</span>}
      </span>
      <span className={cx('hold__num hrow__rate num', rate == null ? 'muted' : rate < 0 ? 'neg' : rate >= 0.15 ? 'pos' : undefined)}>
        {rate != null ? `${rate >= 0 ? '+' : ''}${share(rate)}` : '–'}
      </span>
    </button>
  );
}
