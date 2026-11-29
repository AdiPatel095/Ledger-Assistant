// What the laptop Budget draws that the budget's own model (`app/budget/table.ts`) doesn't hand over ready:
// a year's sums from the table's columns, a column of the table cell by cell, a month's bills laid end to
// end. Everything here reads that model and the core; nothing works money out a second way.

import {
  eventNames, eventsAdded, type BudgetModel, type ColumnFigures, type Line, type Period,
} from '../../app/budget/table.ts';
import { catColor } from '../../app/month.ts';
import {
  BudgetMath, Cadence, MonthKey, Plan, Recurrence, type Account, type Category, type LedgerData, type LocalDate, type Occurrence, type Recurring,
} from '../../core/index.ts';

const sum = (list: number[]): number => list.reduce((n, v) => n + v, 0);

/** The column the table opens on: this month. */
export const nowIndex = (model: BudgetModel): number => Math.max(0, model.periods.findIndex((p) => p.id === model.nowMonth));

/** "Nov", or "2027" for a year's column. */
export const periodShort = (p: Period): string => (p.kind === 'year' ? String(p.year) : MONTHS[p.month.month - 1]);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The first month that has a column: a month's key, or a year's own key when its months have none. */
export function columnOf(model: BudgetModel, id: string): number {
  return Math.max(0, model.periods.findIndex((p) => p.id === id));
}

/** A year in sums, from the table's columns: its months where they have columns, twelve of its average month otherwise. */
export interface YearSums {
  year: number;
  /** One per budget group, in the groups' order. */
  values: number[];
  total: number;
  takeHome: number;
}

export function yearSums(model: BudgetModel, year: number): YearSums {
  const months = model.figures.filter((_, i) => model.periods[i].kind === 'month' && model.periods[i].year === year);
  const whole = model.figures[model.periods.findIndex((p) => p.kind === 'year' && p.year === year)];
  const columns: { f: ColumnFigures; times: number }[] = months.length ? months.map((f) => ({ f, times: 1 })) : whole ? [{ f: whole, times: 12 }] : [];
  return {
    year,
    values: model.groups.map((_, i) => sum(columns.map(({ f, times }) => f.values[i] * times))),
    total: sum(columns.map(({ f, times }) => f.total * times)),
    takeHome: sum(columns.map(({ f, times }) => f.takeHome * times)),
  };
}

// A budget group's own amount in a column (without what life events add) is the shared table model's.
export { ownBudget } from '../../app/budget/table.ts';

/** What life events add to each budget group in each column, worked out once and kept. */
export function eventShare(model: BudgetModel): (group: string, column: number) => { added: number; names: string[] } {
  const kept = new Map<string, { added: number; names: string[] }>();
  return (group, column) => {
    const key = `${group}/${column}`;
    let hit = kept.get(key);
    if (!hit) {
      const p = model.periods[column];
      const added = model.figures[column].actual ? 0 : eventsAdded(model.events, group, p);
      hit = { added, names: added >= 0.5 ? eventNames(model.events, group, p) : [] };
      kept.set(key, hit);
    }
    return hit;
  };
}

/** What each budget group has spent so far this month, by group. */
export function spentNow(model: BudgetModel): Map<string, number> {
  const s = BudgetMath.summary(model.data, model.today.monthKey, model.today);
  return new Map(s.categories.map((r) => [r.id, r.spent]));
}

/** The line of the table a row edits, by the row's key. */
export const lineOf = (model: BudgetModel, key: string): Line | undefined => model.lines.get(key);

/** The record a line stands for. */
export const recordOf = (line: Line): Category | Account => (line.kind === 'group' ? line.category : line.account);

/* ------------------------------------------------------------------------------------------- bills */

/** One recurring record with what it comes to in a month and what falls due in the month shown. */
export interface BillRow {
  r: Recurring;
  monthly: number;
  color: string;
  next: LocalDate | undefined;
  due: Occurrence[];
}

export interface BillsModel {
  /** This month's occurrences in date order: the bills, then the income. */
  out: Occurrence[];
  in: Occurrence[];
  bills: BillRow[];
  income: BillRow[];
  /** Bills this month that aren't paid yet. */
  unpaid: number;
  /** What the bills, and the regular income, come to in an average month. */
  billsMonthly: number;
  incomeMonthly: number;
}

export function billsModel(data: LedgerData, today: LocalDate): BillsModel {
  const month = today.monthKey;
  const due = Recurrence.occurrences(data, month.first, month.last);
  const row = (r: Recurring): BillRow => {
    const group = data.group(r.categoryId);
    return {
      r, monthly: r.amount * Cadence.perMonth(r.cadence),
      color: r.kind === 'income' ? 'var(--accent)' : group ? catColor(group.color) : 'var(--c9)',
      next: Recurrence.dates(r, today, today.adding({ months: 13 }))[0],
      due: due.filter((o) => o.recurring.id === r.id),
    };
  };
  const byMonthly = (a: BillRow, b: BillRow) => b.monthly - a.monthly || a.r.name.localeCompare(b.r.name);
  const bills = data.recurring.filter((r) => r.kind === 'expense').map(row).sort(byMonthly);
  const income = data.recurring.filter((r) => r.kind === 'income').map(row).sort(byMonthly);
  const out = due.filter((o) => o.recurring.kind === 'expense'), came = due.filter((o) => o.recurring.kind === 'income');
  return {
    out, in: came, bills, income,
    unpaid: sum(out.filter((o) => !o.paid).map((o) => o.recurring.amount)),
    billsMonthly: sum(bills.map((b) => b.monthly)),
    incomeMonthly: sum(income.map((b) => b.monthly)),
  };
}
