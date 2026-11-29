// A month as one line, for every laptop scene that lays a month out as a tape (Overview's month, Spending's
// month): every purchase end to end in the order it happened, and what that comes to by each day. The
// numbers are `app/month.ts`'s; this only lines them up along the tape.

import type { Deposit } from '../../charts/strata.tsx';
import { deposits, forecastByDay, groupPace, paceSeries, type MonthModel } from '../../app/month.ts';
import type { CategoryMonth } from '../../core/index.ts';

export interface MonthTape {
  /** The purchases on the line, in order: the month's, or one budget group's. */
  pieces: Deposit[];
  /** Every purchase of the month, whatever the line is laid around. */
  all: Deposit[];
  /** Where each purchase on the line starts, by its id, and where each ends, in order. */
  from: Map<string, number>;
  ends: number[];
  /** Spent by the end of each day (index 0 is before the 1st). */
  byDay: number[];
  total: number;
  /** Where spending is headed by the end of each day still ahead; only while the month is running. */
  coming: number[] | undefined;
  /** What the budget expects by the end of each day, at the usual timing. */
  expected: number[] | undefined;
  /** The budget the line is measured against: the month's, or the group's. */
  budget: number;
  /** Where the month is headed to end. */
  end: number | undefined;
  /** The amount at the right end of the line. */
  scale: number;
  days: number;
  /** The last day with data: today, or the month's last day once it's over. */
  last: number;
}

/** The month's tape; with `group`, the tape laid around that budget group alone (its purchases, its budget, its pace). */
export function monthTape(m: MonthModel, group?: CategoryMonth): MonthTape {
  const series = paceSeries(m);
  const all = deposits(m);
  const pieces = group ? all.filter((d) => d.group === group.id) : all;
  const days = series.days, last = series.last;
  const byDay = new Array<number>(days + 1).fill(0);
  const from = new Map<string, number>();
  const ends: number[] = [];
  let total = 0;
  for (const d of pieces) {
    from.set(d.id, total);
    byDay[Math.min(days, Math.max(1, d.day))] += d.amount;
    total += d.amount;
    ends.push(total);
  }
  for (let d = 1; d <= days; d++) byDay[d] += byDay[d - 1];
  const own = group ? groupPace(m, group) : undefined;
  const ahead = group ? own?.forecast : forecastByDay(m, series);
  const coming = ahead && last < days ? ahead.map((v) => Math.max(total, v)) : undefined;
  const expected = group ? own?.expected : series.plan.length === days + 1 ? series.plan : undefined;
  const budget = group ? group.budget : m.summary.budgeted;
  const end = coming?.[days];
  return { pieces, all, from, ends, byDay, total, coming, expected, budget, end, days, last, scale: Math.max(1, budget, total, end ?? 0, expected?.[days] ?? 0) * 1.05 };
}

/** The day whose purchases cover an amount along the line; past its end, the last day anything was spent. */
export function dayAt(t: MonthTape, amount: number): number {
  for (let d = 1; d <= t.days; d++) if (t.byDay[d] > amount) return d;
  for (let d = t.days; d >= 1; d--) if (t.byDay[d] - t.byDay[d - 1] > 0.005) return d;
  return Math.max(1, t.last);
}
