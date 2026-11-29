import { memo, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { monthYear, shortMonth, type DebtPlan } from '../../app/goals/model.ts';
import type { Debt, LocalDate } from '../../core/index.ts';
import { dollars } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import { Press } from '../kit.tsx';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const SPANS = [1, 3, 6, 12, 24, 60, 120];

/**
 * The payoff, to scale and edge to edge. At the left, what's owed today as solid blocks, stacked in the
 * order they're paid (the first to go on top). From there each debt is a hatched layer (it hasn't happened)
 * that steps down month by month to the day it's paid off; the flag stands on the debt-free month and the
 * dotted line is the same debts on minimums alone.
 *
 * It arrives by weight: the blocks drop onto the stack, then the layers drain down from them in the order
 * they're paid. Whenever the extra payment moves, the layers are redrawn where they stand.
 *
 * The thumb reads a month by moving across the layers (`onRead`: the head's figure is the readout); a press
 * and hold on a month asks for every balance in it; a block is its debt (a touch edits it, a hold says more).
 *
 * `domain` is how many months the plot spans. It stays put while an extra payment is tried, so the flag is
 * seen to move.
 */
export const Payoff = memo(function Payoff({ plan, domain, today, live, onRead, onHold, onEdit, onPeek }: {
  plan: DebtPlan;
  domain: number;
  today: LocalDate;
  /** The extra payment is under the thumb: shapes follow at once. */
  live: boolean;
  onRead: (month: number | null) => void;
  onHold: (month: number) => void;
  onEdit: (debt: Debt) => void;
  onPeek: (id: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [plot, { width: plotW, height: plotH }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const months = Math.max(1, Math.round(domain));
  const [read, setRead] = useState<number | null>(null);
  const last = useRef<number | null>(null);

  const g = useMemo(() => {
    // Bottom layer first: the last to be paid off.
    const stack = [...plan.layers].reverse();
    const unset = plan.unset.reduce((n, d) => n + d.balance, 0);
    const value = (balances: number[], m: number) => (m < balances.length ? balances[m] : 0);
    let most = plan.owed;
    for (let m = 0; m <= months; m++) most = Math.max(most, stack.reduce((n, l) => n + value(l.balances, m), 0) + unset);
    const top = Math.max(1, most) * 1.2;
    const x = (m: number) => (m / months) * 100, y = (v: number) => (1 - v / top) * 100;
    // Fills keep two pixels of ground between them.
    const gap = plotH > 0 ? (2 / plotH) * 100 : 0;
    const lower = new Array<number>(months + 1).fill(0);
    const shapes = stack.map((layer, i) => {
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
      // `turn` is its place in the order paid: the first to go drains first.
      return { layer, from: base0, turn: stack.length - 1 - i, rise: i, shape: `polygon(${[...up, ...down].join(', ')})`, flat: `polygon(${[...flatUp, ...flatDown].join(', ')})` };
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
    // What's owed today, bottom to top in the order the layers stack; debts without terms sit on top.
    let acc = 0;
    const blocks = [
      ...shapes.map((s) => ({ debt: s.layer.debt, color: s.layer.color, planned: true })),
      ...plan.unset.map((debt) => ({ debt, color: plan.colors.get(debt.id) ?? 'var(--ink-3)', planned: false })),
    ].map((b, i) => {
      const from = acc;
      acc += b.debt.balance;
      return { ...b, from, rise: i };
    });
    // Drawn in a fixed order (they never overlap), so a change of payoff order reshapes them instead of restarting them.
    return {
      top, line, count: shapes.length,
      drawn: [...shapes].sort((a, b) => a.layer.debt.id.localeCompare(b.layer.debt.id)),
      blocks: blocks.sort((a, b) => a.debt.id.localeCompare(b.debt.id)),
    };
  }, [plan, months, plotH]);

  // Labels along the time axis: as close together as reads, on calendar boundaries.
  const axis = useMemo(() => {
    const span = SPANS.find((s) => plotW > 0 && (s / months) * plotW >= 3.5 * rem) ?? SPANS[SPANS.length - 1];
    const start = today.year * 12 + today.month - 1;
    const out: { m: number; label: string }[] = [];
    for (let m = 1; m <= months; m++) {
      const index = start + m;
      if (index % span !== 0) continue;
      const year = Math.floor(index / 12), month = (index % 12) + 1;
      if ((m / months) * plotW < 2 * rem || (1 - m / months) * plotW < 1.5 * rem) continue;
      out.push({ m, label: span >= 12 || month === 1 ? String(year) : shortMonth(month) });
    }
    return out;
  }, [months, plotW, rem, today]);

  const scrub = useScrub({
    onRead: ({ fx }) => {
      const month = Math.round(fx * months);
      root.current?.style.setProperty('--read', (month / months).toFixed(4));
      if (month === last.current) return;
      last.current = month;
      setRead(month);
      onRead(month);
    },
    onEnd: () => {
      last.current = null;
      setRead(null);
      onRead(null);
    },
    onHold: ({ fx }) => onHold(Math.round(fx * months)),
  });

  const free = g.count ? plan.payoff.months : undefined;
  const flag = free !== undefined && free <= months ? free / months : undefined;
  const dotted = plan.monthly - plan.minimums > 0.005 && !!g.line;
  const reading = read !== null && g.count > 0;

  return (
    <div ref={root} className={cx('ph-payoff', live && 'ph-payoff--live', reading && 'ph-payoff--reading')} style={{ '--n': g.blocks.length } as CSSProperties}>
      <div className="ph-payoff__now">
        {g.blocks.map((b) => {
          const tall = (b.debt.balance / g.top) * plotH;
          return (
            <Press key={b.debt.id} className={cx('ph-owed', !b.planned && 'ph-owed--unset')} onTap={() => onEdit(b.debt)} onHold={() => onPeek(b.debt.id)}
              label={`${b.debt.name}: ${dollars(b.debt.balance)} owed today${b.planned ? '' : ', no rate or minimum set'}`}
              style={{ bottom: pct(b.from / g.top), height: `max(2px, calc(${pct(b.debt.balance / g.top)} - 2px))`, '--c': b.color, '--i': b.rise } as CSSProperties}>
              {tall >= 1.25 * rem && (
                <span className="ph-owed__label">
                  <span className="truncate">{b.debt.name}</span>
                  {tall >= 2.375 * rem && <span className="num">{dollars(b.debt.balance)}</span>}
                </span>
              )}
            </Press>
          );
        })}
      </div>
      <div ref={plot} className="ph-payoff__plot" {...(g.count ? scrub : {})} role="img"
        aria-label={free !== undefined ? `The payoff month by month: debt-free ${monthYear(today.adding({ months: free }))}` : 'The payoff month by month'}>
        {g.drawn.map((s) => (
          <div key={s.layer.debt.id} className="ph-payoff__layer" style={{ clipPath: s.shape, '--flat': s.flat, '--c': s.layer.color, '--turn': s.turn } as CSSProperties} />
        ))}
        {dotted && (
          <svg className="ph-payoff__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="ph-payoff__only" d={g.line} />
          </svg>
        )}
        {flag !== undefined && (
          <div className={cx('ph-payoff__free', flag > 0.6 && 'ph-payoff__free--left')} style={{ left: pct(flag) }}>
            <span className="ph-payoff__flag label">Debt-free <strong>{monthYear(today.adding({ months: free! }))}</strong></span>
          </div>
        )}
        {reading && (
          <div className="ph-payoff__cursor">
            <span className={cx('ph-payoff__date label', read / months > 0.66 && 'ph-payoff__date--left')}>{read === 0 ? 'Today' : monthYear(today.adding({ months: read }))}</span>
          </div>
        )}
      </div>
      <span className="ph-payoff__today label" aria-hidden="true">Today</span>
      <div className="ph-payoff__axis" aria-hidden="true">
        {g.count > 0 && axis.map((t) => <span key={t.m} className="ph-payoff__year" style={{ left: pct(t.m / months) }}>{t.label}</span>)}
        {g.drawn.map((s) => s.layer.paidOff !== undefined && s.layer.paidOff <= months && (
          <i key={s.layer.debt.id} className="ph-payoff__paid" style={{ left: pct(s.layer.paidOff / months), background: s.layer.color }} />
        ))}
      </div>
    </div>
  );
});
