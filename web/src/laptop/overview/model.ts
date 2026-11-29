// What only the laptop Overview draws. The holdings and the long view are worked out once for every design
// in `app/overview/model.ts`; the month's numbers come from `app/month.ts`. What is here lines those up for
// this design's scenes: the month's plan as pieces of a tape, the twelve months by group, a row's 2030 reach
// in dollars, and the long view with the month-by-month record its two tapes are cut from.

import { catColor, trackRecord, type MonthModel, type TrackMonth } from '../../app/month.ts';
import { longView, type Line } from '../../app/overview/model.ts';
import { BudgetMath, LocalDate, type LedgerData, type MonthKey, type MonthSummary, type ProjectionResult, type Scenario } from '../../core/index.ts';

/* ------------------------------------------------------------------------------------------- monthly plan */

/** One thing a month's take-home is assigned to: a budget group, or debt payments, goals or contributions. */
export interface PlanPart {
  id: string;
  /** The budget group it is, when it is one. */
  group?: string;
  label: string;
  amount: number;
  color: string;
}

export interface MonthPlan {
  /** Take-home for the month, less what's paid straight from pay (the month leaves that out; so does its plan). */
  takeHome: number;
  assigned: number;
  /** Take-home not assigned to anything; negative when more is assigned than comes home. */
  unassigned: number;
  parts: PlanPart[];
}

/** Where a month's take-home goes under the plan: every budget group's budget, then debts, goals and contributions. */
export function monthPlan(m: MonthModel): MonthPlan {
  const whole = BudgetMath.cashFlowPlan(m.data, m.month, m.today);
  const takeHome = Math.max(0, whole.takeHome - m.fixed.total), budget = m.summary.budgeted;
  const unassigned = takeHome - budget - whole.debts - whole.goals - whole.contributions;
  const groups: PlanPart[] = m.rows.filter((r) => r.budget > 0.5).map((r) => ({ id: r.id, group: r.id, label: r.category.name, amount: r.budget, color: catColor(r.category.color) }));
  const rest = budget - groups.reduce((n, g) => n + g.amount, 0);
  return {
    takeHome, unassigned, assigned: takeHome - unassigned,
    parts: [
      ...groups,
      { id: 'plan:budget', label: 'Other budget', amount: rest, color: 'var(--c5)' },
      { id: 'plan:debts', label: 'Debt payments', amount: whole.debts, color: 'var(--c7)' },
      { id: 'plan:goals', label: 'Goals', amount: whole.goals, color: 'var(--c4)' },
      { id: 'plan:contributions', label: 'Contributions', amount: whole.contributions, color: 'var(--c0)' },
    ].filter((p) => p.amount > 0.5),
  };
}

/* ------------------------------------------------------------------------------------------ twelve months */

export interface YearRow {
  id: string;
  name: string;
  color: string;
  cells: { spent: number; budget: number }[];
  total: number;
  /** The average of the finished months. */
  average: number;
  most: number;
}

export interface YearModel {
  months: MonthSummary[];
  /** Budget groups with a budget or spending in the twelve months, biggest first. */
  rows: YearRow[];
  /** Each month's spending that no row holds (no category, or an archived one). */
  other: number[];
  /** The average finished month. */
  average: number;
  spent: number;
  budgeted: number;
  /** Finished months that went over their budget, and how many finished months there are. */
  over: number;
  finished: number;
  highest: MonthSummary | undefined;
}

/** The twelve months ending with the model's month, by budget group. */
export function yearModel(m: MonthModel): YearModel {
  const months = m.year;
  const current = m.today.monthKey;
  const complete = months.filter((s) => !s.month.equals(current));
  const rows = m.data.categories.filter((c) => !c.archived).map((c) => {
    const cells = months.map((s) => {
      const row = s.categories.find((r) => r.id === c.id);
      return { spent: row?.spent ?? 0, budget: row?.budget ?? 0 };
    });
    const total = cells.reduce((n, cell) => n + cell.spent, 0);
    const past = cells.filter((_, i) => !months[i].month.equals(current));
    return {
      id: c.id, name: c.name, color: catColor(c.color), cells, total,
      average: past.length ? past.reduce((n, cell) => n + cell.spent, 0) / past.length : 0,
      most: Math.max(1, ...cells.map((cell) => cell.spent)),
      shown: cells.some((cell) => cell.budget > 0.5 || Math.abs(cell.spent) > 0.5),
    };
  }).filter((r) => r.shown).sort((a, b) => b.total - a.total);
  return {
    months, rows,
    other: months.map((s, i) => Math.max(0, s.spent - rows.reduce((n, r) => n + r.cells[i].spent, 0))),
    average: complete.length ? complete.reduce((n, s) => n + s.spent, 0) / complete.length : 0,
    spent: months.reduce((n, s) => n + s.spent, 0),
    budgeted: months.reduce((n, s) => n + s.budgeted, 0),
    over: complete.filter((s) => s.budgeted > 0.5 && s.spent > s.budgeted + 0.5).length,
    finished: complete.length,
    highest: complete.reduce<MonthSummary | undefined>((best, s) => (!best || s.spent > best.spent ? s : best), undefined),
  };
}

/* ------------------------------------------------------------------------------------------------ holdings */

/** A row's 2030 values in dollars of the position: what it's worth now, and in the cautious, base and hopeful cases. */
export function reach(l: Line): { value: number; lo: number; base: number; hi: number } | undefined {
  if (!(l.covered > 0.005)) return undefined;
  const value = l.direct + l.fund, rest = value - l.covered;
  return { value, lo: Math.min(l.bear, l.bull) + rest, base: l.base + rest, hi: Math.max(l.bear, l.bull) + rest };
}

/* ----------------------------------------------------------------------------------------------- long view */

/**
 * The long view (the shared model's), with how each of the last months went against what the plan expected,
 * oldest first: the laptop lays those months end to end as what came in and what went out.
 */
export function longModel(data: LedgerData, current: LedgerData, projection: (scenario: Scenario | undefined) => ProjectionResult, active: Scenario | undefined) {
  const record: TrackMonth[] = trackRecord(current, LocalDate.today());
  return { ...longView(data, current, projection, active), record };
}

/** The month a month scene should open on when a key steps it: never past the current one. */
export function stepped(month: MonthKey, by: -1 | 1, today: MonthKey): MonthKey {
  const next = month.adding({ months: by });
  return today.isBefore(next) ? today : next;
}
