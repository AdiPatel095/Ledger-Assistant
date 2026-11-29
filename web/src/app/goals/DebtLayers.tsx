import { scaleLinear } from '@ledger/scale';
import { useMemo, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import type { Debt, LocalDate } from '../../core/index.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { monthYear, shortMonth, type DebtPlan } from './model.ts';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const SPANS = [1, 3, 6, 12, 24, 60, 120];

/**
 * The payoff, to scale. At the left, what's owed today as solid blocks. From there each debt is a hatched
 * layer (it hasn't happened yet) that comes down month by month to the day it's paid off; the first to go
 * is on top. The flag is the debt-free date; the dotted line is the same debts on minimums only. Move
 * across it, or use the arrow keys, to read any month.
 *
 * `domain` is how many months the plot spans. It stays put while the extra payment is being tried out, so
 * the flag is seen to move.
 */
export function DebtLayers({ plan, domain, today, at, onAt, hot, onHot, live, onEdit }: {
  plan: DebtPlan;
  domain: number;
  today: LocalDate;
  /** The month being read (0 is today), or null. */
  at: number | null;
  onAt: (month: number | null) => void;
  hot: string | null;
  onHot: (id: string | null) => void;
  /** The extra payment is being dragged: shapes follow at once. */
  live: boolean;
  onEdit: (debt: Debt) => void;
}) {
  const [plot, { width: plotW, height: plotH }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const cursor = useRef<HTMLDivElement>(null);
  const months = Math.max(1, Math.round(domain));

  const g = useMemo(() => {
    // Bottom layer first: the last to be paid off.
    const stack = [...plan.layers].reverse();
    const unset = plan.unset.reduce((n, d) => n + d.balance, 0);
    const value = (balances: number[], m: number) => (m < balances.length ? balances[m] : 0);
    let most = plan.owed;
    for (let m = 0; m <= months; m++) most = Math.max(most, stack.reduce((n, l) => n + value(l.balances, m), 0) + unset);
    const top = Math.max(1, most) * 1.14;
    const x = (m: number) => (m / months) * 100, y = (v: number) => (1 - v / top) * 100;
    // Fills keep two pixels of ground between them.
    const gap = plotH > 0 ? (2 / plotH) * 100 : 0;
    const lower = new Array<number>(months + 1).fill(0);
    const shapes = stack.map((layer) => {
      const up: string[] = [], down: string[] = [], flatUp: string[] = [], flatDown: string[] = [];
      const base0 = lower[0], own0 = value(layer.balances, 0);
      for (let m = 1; m <= months; m++) {
        const own = value(layer.balances, m);
        const edge = Math.min(y(lower[m]), y(lower[m] + own) + (own > 0.005 ? gap : 0));
        up.push(`${x(m - 1)}% ${edge}%`, `${x(m)}% ${edge}%`);
        down.unshift(`${x(m)}% ${y(lower[m])}%`, `${x(m - 1)}% ${y(lower[m])}%`);
        flatUp.push(`${x(m - 1)}% ${y(base0 + own0) + gap}%`, `${x(m)}% ${y(base0 + own0) + gap}%`);
        flatDown.unshift(`${x(m)}% ${y(base0)}%`, `${x(m - 1)}% ${y(base0)}%`);
      }
      for (let m = 0; m <= months; m++) lower[m] += value(layer.balances, m);
      return { layer, from: base0, shape: `polygon(${[...up, ...down].join(', ')})`, flat: `polygon(${[...flatUp, ...flatDown].join(', ')})` };
    });
    // The same debts on minimums only, as a line.
    let line = '';
    if (plan.minimumsOnly.balances.length > 1) {
      const parts: string[] = [];
      for (let m = 1; m <= months; m++) {
        const v = value(plan.minimumsOnly.balances, m);
        parts.push(`${m === 1 ? 'M' : 'L'}${x(m - 1)},${y(v)} L${x(m)},${y(v)}`);
        if (v <= 0.005) break;
      }
      line = parts.join(' ');
    }
    // Drawn in a fixed order (they never overlap), so a change of payoff order reshapes them instead of restarting them.
    const drawn = shapes.map((shape, i) => ({ ...shape, i })).sort((a, b) => a.layer.debt.id.localeCompare(b.layer.debt.id));
    return {
      top, shapes, drawn, line,
      ticks: scaleLinear().domain([0, top]).ticks(4).filter((t) => t > 0 && t < top * 0.97),
    };
  }, [plan, months, plotH]);

  // Labels along the time axis: as close together as reads, on calendar boundaries.
  const axis = useMemo(() => {
    const span = SPANS.find((s) => plotW > 0 && (s / months) * plotW >= 5.5 * rem) ?? SPANS[SPANS.length - 1];
    const start = today.year * 12 + today.month - 1;
    const out: { m: number; label: string }[] = [];
    for (let m = 1; m <= months; m++) {
      const index = start + m;
      if (index % span !== 0) continue;
      const year = Math.floor(index / 12), month = (index % 12) + 1;
      if ((m / months) * plotW < 3 * rem) continue;
      out.push({ m, label: span >= 12 || month === 1 ? String(year) : shortMonth(month) });
    }
    return out;
  }, [months, plotW, rem, today]);

  const free = g.shapes.length ? plan.payoff.months : undefined;
  const freeX = free !== undefined && free <= months ? (free / months) * plotW : undefined;
  const dotted = plan.monthly - plan.minimums > 0.005 && !!g.line;

  function read(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = Math.min(box.width, Math.max(0, e.clientX - box.left));
    const month = Math.round((px / box.width) * months);
    if (cursor.current) cursor.current.style.transform = `translateX(${(month / months) * box.width}px)`;
    if (month !== at) onAt(month);
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const now = at ?? 0;
    const next = e.key === 'ArrowRight' ? now + 1 : e.key === 'ArrowLeft' ? now - 1 : e.key === 'PageDown' ? now + 12 : e.key === 'PageUp' ? now - 12
      : e.key === 'Home' ? 0 : e.key === 'End' ? Math.min(months, free ?? months) : undefined;
    if (e.key === 'Escape') onAt(null);
    if (next === undefined) return;
    e.preventDefault();
    const month = Math.min(months, Math.max(0, next));
    if (cursor.current) cursor.current.style.transform = `translateX(${(month / months) * plotW}px)`;
    onAt(month);
  }

  const reading = at !== null;
  const when = reading ? today.adding({ months: at }) : undefined;
  const owedThen = reading ? (at < plan.payoff.balances.length ? plan.payoff.balances[at] : 0) : 0;
  const onlyThen = reading && dotted ? (at < plan.minimumsOnly.balances.length ? plan.minimumsOnly.balances[at] : 0) : undefined;
  const flip = reading && at / months > 0.62;

  // What's owed today, bottom to top in the order the layers stack; debts without terms sit on top.
  let acc = 0;
  const blocks = [
    ...g.shapes.map((s) => ({ debt: s.layer.debt, color: s.layer.color, planned: true })),
    ...plan.unset.map((debt) => ({ debt, color: plan.colors.get(debt.id) ?? 'var(--ink-3)', planned: false })),
  ].map((b) => {
    const from = acc;
    acc += b.debt.balance;
    return { ...b, from };
  }).sort((a, b) => a.debt.id.localeCompare(b.debt.id));

  return (
    <div className={cx('gl-layers', live && 'gl-layers--live', reading && 'gl-layers--reading')}>
      <div className="gl-layers__ticks" aria-hidden="true">
        {g.ticks.map((t) => <span key={t} className="gl-layers__tick" style={{ bottom: pct(t / g.top) }}>{compact(t)}</span>)}
      </div>
      <div className="gl-layers__now">
        {blocks.map((b) => {
          const tall = (b.debt.balance / g.top) * plotH;
          return (
            <button key={b.debt.id} type="button" className={cx('gl-block', !b.planned && 'gl-block--unset', hot === b.debt.id && 'gl-block--hot', !!hot && hot !== b.debt.id && 'gl-block--dim')}
              style={{ bottom: pct(b.from / g.top), height: `max(2px, calc(${pct(b.debt.balance / g.top)} - 2px))`, '--c': b.color } as CSSProperties}
              onPointerEnter={() => onHot(b.debt.id)} onPointerLeave={() => onHot(null)} onClick={() => onEdit(b.debt)}
              title={`${b.debt.name}: ${dollars(b.debt.balance)} owed today${b.planned ? '' : ', no rate or minimum set'}`}>
              {tall >= 1.3 * rem && (
                <span className="gl-block__label">
                  <span className="truncate">{b.debt.name}</span>
                  {tall >= 2.5 * rem && <span className="num">{dollars(b.debt.balance)}</span>}
                </span>
              )}
            </button>
          );
        })}
        <span className="gl-layers__today label">Today</span>
      </div>
      <div ref={plot} className="gl-layers__plot" tabIndex={g.shapes.length ? 0 : -1} role="slider" aria-label="The payoff month by month. Arrow keys step through it."
        aria-valuemin={0} aria-valuemax={months} aria-valuenow={at ?? 0}
        aria-valuetext={reading ? `${monthYear(when!)}: ${dollars(owedThen)} still owed` : 'Today'}
        onPointerMove={g.shapes.length ? read : undefined} onPointerLeave={() => onAt(null)} onKeyDown={key} onBlur={() => onAt(null)}>
        {g.ticks.map((t) => <span key={t} className="gl-layers__rule" style={{ bottom: pct(t / g.top) }} />)}
        {g.drawn.map((s) => (
          <div key={s.layer.debt.id} className={cx('gl-layer', hot === s.layer.debt.id && 'gl-layer--hot', !!hot && hot !== s.layer.debt.id && 'gl-layer--dim')}
            style={{ clipPath: s.shape, '--flat': s.flat, '--c': s.layer.color, '--i': s.i } as CSSProperties}
            onPointerEnter={() => onHot(s.layer.debt.id)} onPointerLeave={() => onHot(null)} />
        ))}
        {dotted && (
          <svg className="gl-layers__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="gl-layers__only" d={g.line} />
          </svg>
        )}
        {freeX !== undefined && (
          <div className="gl-layers__free" style={{ transform: `translateX(${freeX.toFixed(1)}px)` }}>
            <span className={cx('gl-layers__flag label', free! / months > 0.8 && 'gl-layers__flag--left')}>Debt-free {monthYear(today.adding({ months: free! }))}</span>
          </div>
        )}
        <div ref={cursor} className="gl-layers__cursor" hidden={!reading}>
          {reading && (
            <div className={cx('gl-layers__tag', flip && 'gl-layers__tag--flip')}>
              <strong>{at === 0 ? 'Today' : monthYear(when!)}</strong>
              <span className="num">{owedThen > 0.005 ? `${dollars(owedThen)} still owed` : 'Nothing owed'}</span>
              {g.shapes.slice().reverse().map((s) => {
                const left = at < s.layer.balances.length ? s.layer.balances[at] : 0;
                return (
                  <span key={s.layer.debt.id} className="gl-layers__tagline tiny">
                    <span className="gl-layers__swatch" style={{ background: s.layer.color }} />
                    <span className="truncate">{s.layer.debt.name}</span>
                    <span className="num">{left > 0.005 ? dollars(left) : 'paid off'}</span>
                  </span>
                );
              })}
              {onlyThen !== undefined && <span className="tiny num">On minimums only: {dollars(onlyThen)}</span>}
            </div>
          )}
        </div>
      </div>
      <div className="gl-layers__axis" aria-hidden="true">
        {g.shapes.length > 0 && axis.map((t) => <span key={t.m} style={{ left: pct(t.m / months) }}>{t.label}</span>)}
      </div>
    </div>
  );
}
