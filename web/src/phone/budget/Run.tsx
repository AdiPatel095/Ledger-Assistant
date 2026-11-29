import { memo, useMemo, useRef, type CSSProperties, type PointerEvent } from '@ledger/view';
import { periodTitle, type BudgetModel } from '../../app/budget/table.ts';
import { catColor, monthName } from '../../app/month.ts';
import { cx } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import type { Stop } from './Amounts.tsx';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/**
 * How the periods share a strip, and what each one's dollars are worth. A month is twice as wide as a year
 * (the months are what's read most); `edges` are where each column starts and ends, 0…1. The plan runs for
 * decades and prices rise all the way, so drawn as planned the last years would dwarf the months: `real`
 * turns a period's amounts into today's dollars.
 */
export function runScale(model: BudgetModel, stops: Stop[]): { edges: number[]; real: number[] } {
  const base = model.today.year, rise = 1 + model.data.resolvedSettings.inflationPct / 100;
  const widths = stops.map((s) => (s.period.kind === 'month' ? 1 : 0.5));
  const span = widths.reduce((n, w) => n + w, 0);
  const edges = [0];
  for (const w of widths) edges.push(edges[edges.length - 1] + w / span);
  return { edges, real: stops.map((s) => 1 / Math.pow(rise, Math.max(0, s.period.year - base))) };
}

/** The column a share of the strip's width falls in. */
export function stopAt(edges: number[], fx: number): number {
  let i = 0;
  while (i < edges.length - 2 && edges[i + 1] <= fx) i++;
  return i;
}

/**
 * Every period of the budget side by side, edge to edge: a column each, as tall as its total and banded
 * with the budget groups' colors, under the line of take-home. What's past is solid (it was spent), what's
 * planned is lighter, and what stands over take-home is red. There are too many columns to press one, so
 * the thumb reads across them: the head and the pour below follow, and the period the thumb leaves stays.
 */
export const Run = memo(function Run({ model, stops, at, live, onRead, onPick }: {
  model: BudgetModel;
  stops: Stop[];
  /** The stop the screen stands on (or the thumb is passing over). */
  at: number;
  /** The thumb is on the strip: the mark keeps up with it instead of gliding. */
  live: boolean;
  onRead: (id: string | null) => void;
  onPick: (id: string) => void;
}) {
  const last = useRef<number | null>(null);
  // A lift keeps the period; the page taking the gesture to scroll does not.
  const lifted = useRef(false);

  const g = useMemo(() => {
    const { edges, real } = runScale(model, stops);
    const figures = stops.map((s) => model.figures[s.index]);
    const top = Math.max(1, ...figures.map((f, i) => Math.max(f.total, f.takeHome) * real[i])) * 1.06;
    const colors = [...model.groups.map((c) => catColor(c.color)), 'var(--ink-3)', 'var(--ink-2)'];
    const columns = figures.map((f, i) => {
      // The column's own height is its total; its bands are shares of that.
      const parts = [...f.values.map((v) => Math.max(0, v)), f.loose + f.events, f.bank];
      const whole = parts.reduce((n, v) => n + v, 0) || 1;
      const bands: string[] = [];
      let acc = 0;
      parts.forEach((v, n) => {
        if (v < whole * 0.004) return;
        bands.push(`${colors[n]} ${((acc / whole) * 100).toFixed(2)}% ${(((acc + v) / whole) * 100).toFixed(2)}%`);
        acc += v;
      });
      const over = f.takeHome > 0.5 && whole > f.takeHome + 0.5 ? f.takeHome / whole : 1;
      return {
        height: (whole * real[i]) / top, actual: f.actual,
        fill: `${over < 1 ? `linear-gradient(to top, transparent ${(over * 100).toFixed(2)}%, var(--flare) ${(over * 100).toFixed(2)}%), ` : ''}linear-gradient(to top, ${bands.join(', ')})`,
      };
    });
    const y = (i: number) => ((1 - (figures[i].takeHome * real[i]) / top) * 100).toFixed(2);
    const line = figures.map((_, i) => `${i === 0 ? 'M' : 'L'}${(edges[i] * 100).toFixed(3)},${y(i)} L${(edges[i + 1] * 100).toFixed(3)},${y(i)}`).join(' ');
    // Where the months end and the years begin, and what the axis names.
    const firstYear = stops.findIndex((s) => s.period.kind === 'year');
    const ticks: { i: number; text: string }[] = [];
    stops.forEach((s, i) => {
      const p = s.period;
      if (p.kind === 'month' ? p.month.month === 1 : i === firstYear || p.year % 10 === 0) ticks.push({ i, text: String(p.year) });
    });
    // A name needs about a fourteenth of the strip to itself.
    const named: typeof ticks = [];
    for (const t of ticks) {
      if (edges[t.i] > 0.94) continue;
      if (!named.length || edges[t.i] - edges[named[named.length - 1].i] >= 0.072) named.push(t);
    }
    return { columns, line, firstYear, named, edges, now: stops.findIndex((s) => s.period.id === model.nowMonth) };
  }, [model, stops]);

  const scrub = useScrub({
    onRead: ({ fx }) => {
      const i = stopAt(g.edges, fx);
      if (i === last.current) return;
      last.current = i;
      onRead(stops[i].period.id);
    },
    onEnd: () => {
      const i = last.current;
      last.current = null;
      if (lifted.current && i !== null) onPick(stops[i].period.id);
      lifted.current = false;
      onRead(null);
    },
  });
  const up = (e: PointerEvent<HTMLElement>) => {
    lifted.current = true;
    scrub.onPointerUp(e);
  };

  const p = stops[at].period;
  const middle = (i: number) => (g.edges[i] + g.edges[i + 1]) / 2;
  return (
    <div className={cx('ph-run', live && 'ph-run--live')} role="img" aria-label={`Every period of the budget against take-home, in today's dollars; showing ${periodTitle(p)}`}>
      <div className="ph-run__plot" {...scrub} onPointerUp={up}>
        {g.columns.map((c, i) => (
          <span key={stops[i].period.id} className={cx('ph-run__col', !c.actual && 'ph-run__col--plan', i === at && 'ph-run__col--at')}
            style={{ left: pct(g.edges[i]), width: `calc(${pct(g.edges[i + 1] - g.edges[i])} - 1px)`, height: pct(c.height), background: c.fill }} />
        ))}
        {g.firstYear > 0 && <span className="ph-run__years" style={{ left: pct(g.edges[g.firstYear]) }} />}
        <svg className="ph-run__line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={g.line} /></svg>
        {g.now >= 0 && <span className="ph-run__now" style={{ left: pct(middle(g.now)) }} />}
        <span className={cx('ph-run__unit label', middle(at) > 0.5 && 'ph-run__unit--left')}>today's dollars</span>
        <span className="ph-run__cursor" style={{ left: pct(middle(at)) } as CSSProperties}>
          <span className={cx('ph-run__flag label', middle(at) > 0.62 && 'ph-run__flag--left')}>{p.kind === 'month' ? `${monthName(p.month).slice(0, 3)} ${p.year}` : p.year}</span>
        </span>
      </div>
      <div className="ph-run__axis" aria-hidden="true">
        {g.named.map((t) => <span key={t.i} style={{ left: pct(g.edges[t.i]) }}>{t.text}</span>)}
      </div>
    </div>
  );
});
