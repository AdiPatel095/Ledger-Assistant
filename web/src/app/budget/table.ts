// The budget worked out once for the whole area: the periods across the table, a line per contribution and
// budget group, the totals against take-home, and the figures the stage draws to scale.

import {
  Account, BudgetMath, LocalDate, MonthKey, Plan,
  type BudgetSuggestion, type Category, type EventPlan, type LedgerData, type MonthSummary,
} from '../../core/index.ts';
import { dollars, percent } from '../../ui/format.ts';
import type { GridCell, GridColumn } from '../../ui/grid.tsx';
import { catColor, monthName } from '../month.ts';

/** How many years, from this one, get a column per month; later years get one column each. */
export const MONTHLY_YEARS = 3;

/** A column of the table. `key` is the key a change for it is stored under ("2028" or "2027-03"). */
export type Period =
  | { kind: 'year'; id: string; key: string; year: number; /** Its months have columns of their own. */ monthly: boolean }
  | { kind: 'month'; id: string; key: string; year: number; month: MonthKey };

/** What a row of the table edits: a budget group's budget, or an account's contribution. */
export type Line = { kind: 'group'; category: Category } | { kind: 'account'; account: Account };

export interface TableRow {
  key: string;
  label: string;
  detail?: string;
  dot?: string;
  kind?: 'section' | 'total' | 'sub';
  cells?: GridCell[];
}

/** A column in numbers: a month's amounts, or a year's average month. */
export interface ColumnFigures {
  /** One per budget group, in the groups' order: what was spent (a past column) or the budget. */
  values: number[];
  /** Contributions paid from the bank, which the after-tax total includes. */
  bank: number;
  /** Spending with no category, in a past column. */
  loose: number;
  /** What life events add that lands on no budget group, in a plan column. The groups' values include their own share. */
  events: number;
  total: number;
  takeHome: number;
  /** A past column: what was actually spent. */
  actual: boolean;
}

/** A part of a column's total, drawn to scale against take-home on the stage. */
export interface StagePart {
  id: string;
  name: string;
  color: string;
  value: number;
}

export interface StageColumn {
  period: Period;
  title: string;
  actual: boolean;
  takeHome: number;
  total: number;
  parts: StagePart[];
}

/** One month of this year, for the year's bar on the stage. */
export interface StageMonth {
  month: MonthKey;
  /** The table column it belongs to. */
  id: string;
  /** What was spent: the whole month once it's over, so far for the one in progress, nothing ahead. */
  spent: number;
  /** What the budget still expects: nothing for a finished month. */
  ahead: number;
  takeHome: number;
  when: 'past' | 'now' | 'ahead';
}

export interface BudgetModel {
  data: LedgerData;
  /** The life events worked out: what each adds to a budget group, month by month. */
  events: EventPlan;
  today: LocalDate;
  /** Live budget groups in their order. */
  groups: Category[];
  /** Accounts with a contribution line: 401k and HSA first. */
  accounts: Account[];
  periods: Period[];
  columns: GridColumn[];
  figures: ColumnFigures[];
  rows: TableRow[];
  lines: Map<string, Line>;
  /** The columns the table can jump to: this year, this month, the first year without months. */
  nowYear: string;
  nowMonth: string;
  firstYearOnly: string | undefined;
  year: { takeHome: number; total: number; months: StageMonth[] };
  /** Each year as a whole: what was spent in a past one, twelve months of the plan otherwise, against its take-home. */
  years: Map<number, { total: number; takeHome: number }>;
}

/** Table cell text: whole dollars, a dash for nothing. */
export const cellText = (n: number): string => (Math.abs(n) < 0.5 ? '–' : dollars(n));

export const byOrder = (a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }): number =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);

/** "March 2027" or "2027". */
export function periodTitle(p: Period): string {
  return p.kind === 'year' ? String(p.year) : `${monthName(p.month)} ${p.year}`;
}

/** The months of `year` that carry their own change, in order. */
export function monthChanges(overrides: Record<string, number> | undefined, year: number): { month: MonthKey; value: number }[] {
  const out: { month: MonthKey; value: number }[] = [];
  for (let m = 1; m <= 12; m++) {
    const month = new MonthKey(year, m);
    const value = overrides?.[month.key];
    if (typeof value === 'number') out.push({ month, value });
  }
  return out;
}

const sum = (list: number[]) => list.reduce((n, v) => n + v, 0);
const months = (year: number): MonthKey[] => Array.from({ length: 12 }, (_, i) => new MonthKey(year, i + 1));

/** How a budget group grows: "grows with inflation", or its own "grows 2% a year". */
export const growsText = (c: Category): string =>
  `${c.ownGrowth ? `grows ${c.growthPct}% a year` : 'grows with inflation'}${c.endsAtRetirement ? ', stops at retirement' : ''}`;

/** What life events add to a budget group in a column of the plan: the month's, or a year's average month. */
export function eventsAdded(events: EventPlan, id: string, p: Period): number {
  return p.kind === 'month' ? events.added(id, p.month) : sum(months(p.year).map((m) => events.added(id, m))) / 12;
}

/** The life events that add to a budget group in a column of the plan, by name. */
export function eventNames(events: EventPlan, id: string, p: Period): string[] {
  const month = p.kind === 'month' ? p.month : new MonthKey(p.year, 12);
  return [...new Set(events.lines(month).filter((l) => l.categoryId === id).map((l) => l.event.name))];
}

/** A budget group's amount in a column of the plan: the month's, the year's own, or a year's average month, with what life events add to it. */
function groupValue(c: Category, p: Period, base: number, events: EventPlan, data: LedgerData): number {
  return ownBudget(c, p, base, data) + eventsAdded(events, c.id, p);
}

/** A budget group's own amount in a column of the plan, without what life events add: the month's, the year's own, or a year's average month. */
export function ownBudget(c: Category, p: Period, base: number, data: LedgerData): number {
  return p.kind === 'month' ? data.categoryBudget(c, p.month, base)
    : p.monthly ? data.categoryBudget(c, p.year, base) : sum(months(p.year).map((m) => data.categoryBudget(c, m, base))) / 12;
}

/** A column of the plan in numbers. */
function planFigures(data: LedgerData, groups: Category[], accounts: Account[], p: Period, base: number, events: EventPlan): ColumnFigures {
  const values = groups.map((c) => groupValue(c, p, base, events, data));
  // Event costs filed under no live group still count.
  const ids = new Set(groups.map((c) => c.id));
  const stray = (m: MonthKey): number => sum(events.lines(m).filter((l) => l.categoryId === undefined || !ids.has(l.categoryId)).map((l) => l.amount));
  const loose = p.kind === 'month' ? stray(p.month) : sum(months(p.year).map(stray)) / 12;
  const bank = sum(accounts.filter((a) => !a.isPayroll).map((a) => (p.kind === 'month' ? data.contribution(a, p.month, base) : data.contribution(a, p.year, base) / 12)));
  const takeHome = p.kind === 'month' ? data.takeHome(p.month, base) : sum(months(p.year).map((m) => data.takeHome(m, base))) / 12;
  return { values, bank, loose: 0, events: loose, total: sum(values) + loose + bank, takeHome, actual: false };
}

export function budgetModel(data: LedgerData, today: LocalDate = LocalDate.today()): BudgetModel {
  const base = today.year, thisMonth = today.monthKey;
  const events = data.eventPlan(thisMonth);
  const groups = data.categories.filter((c) => !c.archived).sort(byOrder);
  // Contributions are budget lines too: 401k and HSA leave the paycheck before the bank sees it; the rest
  // (brokerage, savings) are paid from the bank.
  const accounts = data.liveAccounts
    .filter((a) => a.kind !== 'property' && (a.isPayroll || a.annualContribution > 0 || (a.payPct ?? 0) > 0 || Object.keys(a.contributionOverrides ?? {}).length > 0))
    .sort((a, b) => (a.isPayroll ? 0 : 1) - (b.isPayroll ? 0 : 1) || byOrder(a, b));

  // Months before this one show what was actually spent, back to the first bank transaction.
  let first: MonthKey | undefined;
  for (const t of data.transactions) {
    if (!t.isBank) continue;
    if (!first || t.date.year < first.year || (t.date.year === first.year && t.date.month < first.month)) first = t.date.monthKey;
  }
  const periods: Period[] = [];
  const addYear = (y: number, monthly: boolean, from?: MonthKey) => {
    periods.push({ kind: 'year', id: `y${y}`, key: Plan.yearKey(y), year: y, monthly });
    if (!monthly) return;
    for (const month of months(y)) {
      if (!from || !month.isBefore(from)) periods.push({ kind: 'month', id: `m${month.key}`, key: month.key, year: y, month });
    }
  };
  if (first) for (let y = first.year; y < base; y++) addYear(y, true, first);
  const end = Math.max(base, data.resolvedSettings.projectionEndYear);
  for (let y = base; y <= end; y++) addYear(y, y < base + MONTHLY_YEARS);

  const actual = new Map<string, MonthSummary>();
  if (first) {
    for (const p of periods) {
      if (p.kind === 'month' && !p.month.isBefore(first) && p.month.isBefore(thisMonth)) actual.set(p.key, BudgetMath.summary(data, p.month, today));
    }
  }
  const spentIn = (s: MonthSummary, id: string) => s.categories.find((r) => r.id === id)?.spent ?? 0;
  const actualIn = (year: number) => [...actual.values()].filter((s) => s.month.year === year);
  const bankIn = (m: MonthKey) => sum(accounts.filter((a) => !a.isPayroll).map((a) => data.contribution(a, m, base)));

  const figures = periods.map((p): ColumnFigures => {
    const spent = p.kind === 'month' ? actual.get(p.key) : undefined;
    if (p.kind === 'month' && spent) {
      const bank = bankIn(p.month);
      return { values: groups.map((c) => spentIn(spent, c.id)), bank, loose: spent.uncategorized, events: 0, total: spent.spent + bank, takeHome: data.takeHome(p.month, base), actual: true };
    }
    if (p.kind === 'year' && p.year < base) {
      // A past year is its average month, over the months there is spending for.
      const all = actualIn(p.year), count = Math.max(1, all.length);
      const bank = sum(all.map((s) => bankIn(s.month))) / count;
      return {
        values: groups.map((c) => sum(all.map((s) => spentIn(s, c.id))) / count), bank, loose: sum(all.map((s) => s.uncategorized)) / count, events: 0,
        total: sum(all.map((s) => s.spent)) / count + bank, takeHome: sum(all.map((s) => data.takeHome(s.month, base))) / count, actual: true,
      };
    }
    return planFigures(data, groups, accounts, p, base, events);
  });

  /** A year's total: what was spent in a past one, twelve months of the plan otherwise. */
  const yearTotal = (p: Period, f: ColumnFigures): number | undefined => {
    if (p.kind !== 'year') return undefined;
    if (f.actual) return f.total * actualIn(p.year).length;
    return sum(months(p.year).map((m) => {
      const added = events.totals(m);
      return sum(groups.map((c) => data.categoryBudget(c, m, base))) + added.loans + added.costs + bankIn(m);
    }));
  };

  const columns = periods.map((p, i): GridColumn => {
    if (p.kind === 'year') {
      const count = actualIn(p.year).length;
      const sub = p.year < base ? (count < 12 ? `spent, ${count} mo` : 'spent a month') : p.monthly ? 'budget a month' : 'a month';
      // Years without months are ruled off by decade, so a long horizon stays readable.
      return { key: p.id, label: String(p.year), sub, tone: p.year < base ? 'past' : undefined, divide: p.monthly || i === 0 || periods[i - 1].kind === 'month' || p.year % 10 === 0 };
    }
    const past = figures[i].actual, now = p.month.equals(thisMonth);
    return { key: p.id, label: monthName(p.month).slice(0, 3), sub: past ? `${p.year} spent` : now ? `${p.year}, now` : String(p.year), tone: past ? 'past' : now ? 'now' : undefined };
  });

  // The life events that add to a group in a column, for the cell's note: "First home adds $9,200".
  const eventNote = (c: Category, p: Period): string | undefined => {
    const added = eventsAdded(events, c.id, p);
    if (added < 0.5) return undefined;
    const names = eventNames(events, c.id, p);
    return `${names.length ? names.join(', ') : 'Life events'} ${names.length > 1 ? 'add' : 'adds'} ${dollars(added)} of this`;
  };
  const groupCell = (c: Category, p: Period, f: ColumnFigures, i: number): GridCell => {
    const text = cellText(f.values[i]);
    if (f.actual) return { text };
    const fromEvents = eventNote(c, p);
    if (fromEvents) {
      const changed = p.kind === 'year' && !p.monthly ? Plan.hasChange(c.overrides, p.key) : c.overrides?.[p.key] !== undefined;
      return { text, editable: true, changed, title: fromEvents };
    }
    if (p.kind === 'year') {
      // A year without month columns shows its average month, so a single month set by hand still counts.
      const inside = !p.monthly && monthChanges(c.overrides, p.year).length > 0;
      return {
        text, editable: true, changed: p.monthly ? c.overrides?.[p.key] !== undefined : Plan.hasChange(c.overrides, p.key),
        title: inside ? `The average month of ${p.year}: a month in it has its own amount` : undefined,
      };
    }
    const changed = c.overrides?.[p.key] !== undefined;
    let carried: MonthKey | undefined;
    for (let m = p.month.month - 1; m >= 1 && !changed && !carried; m--) {
      if (c.overrides?.[new MonthKey(p.year, m).key] !== undefined) carried = new MonthKey(p.year, m);
    }
    return { text, changed, editable: true, title: carried ? `Carried on from ${monthName(carried)}` : undefined };
  };
  const accountCell = (a: Account, p: Period, f: ColumnFigures): GridCell => {
    const value = p.kind === 'month' ? data.contribution(a, p.month, base) : data.contribution(a, p.year, base) / 12;
    const changed = p.kind === 'year' && !p.monthly ? Plan.hasChange(a.contributionOverrides, p.key) : a.contributionOverrides?.[p.key] !== undefined;
    // Worked out like a life event's loan payment: say where it comes from.
    const rule = f.actual || changed ? undefined
      : a.kind === 'hsa' && a.maxOut ? (data.resolvedSettings.filesJointly(p.year) ? 'The IRS family HSA limit, shared by pay' : 'The IRS self-only HSA limit')
      : (a.payPct ?? 0) > 0 ? `${percent(a.payPct!)} of ${a.resolvedOwner === 'partner' ? "your partner's" : 'your'} pay${a.kind === 'retirement' && (a.matchPct ?? 0) > 0 ? `; the employer adds ${percent(a.matchPct!)} of it` : ''}`
      : undefined;
    return { text: cellText(value), changed: !f.actual && changed, editable: !f.actual, title: rule };
  };

  const lines = new Map<string, Line>();
  const rows: TableRow[] = [];
  if (accounts.length) rows.push({ key: 'section:contributions', label: 'Contributions', kind: 'section' });
  for (const a of accounts) {
    lines.set(`pay:${a.id}`, { kind: 'account', account: a });
    rows.push({ key: `pay:${a.id}`, label: a.name, detail: a.isPayroll ? 'before tax' : 'from the bank', cells: periods.map((p, j) => accountCell(a, p, figures[j])) });
  }
  rows.push({ key: 'section:groups', label: 'Budget groups', kind: 'section' });
  groups.forEach((c, i) => {
    lines.set(c.id, { kind: 'group', category: c });
    rows.push({ key: c.id, label: c.name, dot: catColor(c.color), cells: periods.map((p, j) => groupCell(c, p, figures[j], i)) });
  });
  if (figures.some((f) => f.events >= 0.5)) {
    rows.push({ key: 'events', label: 'Life events', detail: 'costs filed under no group', cells: figures.map((f) => ({ text: f.actual ? '' : cellText(f.events), tone: 'muted' })) });
  }
  if (figures.some((f) => Math.abs(f.loose) >= 0.5)) {
    rows.push({ key: 'loose', label: 'No category', detail: 'or an archived one', cells: figures.map((f) => ({ text: f.actual ? cellText(f.loose) : '', tone: 'muted' })) });
  }
  rows.push({ key: 'total', label: 'Total a month', detail: 'after tax', kind: 'total', cells: figures.map((f) => ({ text: cellText(f.total), strong: true })) });
  rows.push({
    key: 'year', label: 'Total for the year', kind: 'sub',
    cells: periods.map((p, j) => {
      const total = yearTotal(p, figures[j]);
      return { text: total === undefined ? '' : cellText(total), tone: 'muted' };
    }),
  });
  rows.push({
    key: 'takehome', label: 'Take-home a month', kind: 'total',
    cells: figures.map((f) => ({ text: cellText(f.takeHome), title: f.actual ? 'What the plan expected to reach the bank' : undefined })),
  });
  rows.push({
    key: 'left', label: 'Left after the total', kind: 'sub',
    cells: figures.map((f): GridCell => {
      // A past month the plan has no income for has nothing to measure against.
      if (f.actual && f.takeHome < 0.5) return { text: '–', tone: 'muted' };
      const left = f.takeHome - f.total;
      return { text: Math.abs(left) < 0.5 ? '–' : dollars(left), tone: left < -0.5 ? 'neg' : 'pos', strong: true, title: f.actual ? 'Planned take-home less what was spent' : undefined };
    }),
  });

  // This year month by month, for the year's bar on the stage.
  const nowIndex = periods.findIndex((p) => p.kind === 'month' && p.month.equals(thisMonth));
  const spentNow = BudgetMath.summary(data, thisMonth, today).spent;
  const year = months(base).map((m): StageMonth => {
    const index = periods.findIndex((p) => p.kind === 'month' && p.month.equals(m));
    const f = figures[index];
    const when = m.equals(thisMonth) ? 'now' : m.isBefore(thisMonth) ? 'past' : 'ahead';
    const spent = f.actual ? f.total : when === 'now' ? spentNow : 0;
    return { month: m, id: periods[index].id, spent, ahead: f.actual ? 0 : when === 'now' ? Math.max(0, f.total - spentNow) : f.total, takeHome: f.takeHome, when };
  });

  const thisYear = { takeHome: sum(year.map((m) => m.takeHome)), total: sum(year.map((m) => m.spent + m.ahead)), months: year };
  // Every year as a whole. This year is what was spent so far and what's still budgeted.
  const years = new Map<number, { total: number; takeHome: number }>();
  periods.forEach((p, j) => {
    if (p.kind !== 'year') return;
    const f = figures[j];
    years.set(p.year, p.year === base ? { total: thisYear.total, takeHome: thisYear.takeHome }
      : { total: yearTotal(p, f) ?? 0, takeHome: f.takeHome * (f.actual ? actualIn(p.year).length : 12) });
  });

  return {
    data, today, events, groups, accounts, periods, columns, figures, rows, lines,
    nowYear: `y${base}`, nowMonth: periods[nowIndex].id,
    firstYearOnly: periods.find((p) => p.kind === 'year' && !p.monthly)?.id,
    year: thisYear, years,
  };
}

/**
 * One column as the stage draws it: its parts in the table's order, against its take-home. `draft` is a
 * budget group or an account with a change that isn't saved yet (the amount being typed or dragged), so the
 * stage can follow it.
 */
export function stageColumn(model: BudgetModel, id: string, draft?: Category | Account): StageColumn {
  const index = Math.max(0, model.periods.findIndex((p) => p.id === id));
  const period = model.periods[index];
  let f = model.figures[index];
  if (draft && !f.actual) {
    const data = model.data.copy();
    if (draft instanceof Account) data.accounts = data.accounts.map((a) => (a.id === draft.id ? draft : a));
    const swap = <T extends { id: string }>(list: T[]) => list.map((r) => (r.id === draft.id ? (draft as unknown as T) : r));
    f = planFigures(data, swap(model.groups), swap(model.accounts), period, model.today.year, model.events);
  }
  const parts: StagePart[] = model.groups.map((c, i) => ({ id: c.id, name: c.name, color: catColor(c.color), value: Math.max(0, f.values[i]) }));
  if (f.loose > 0.5) parts.push({ id: 'loose', name: 'No category', color: 'var(--ink-3)', value: f.loose });
  if (f.events > 0.5) parts.push({ id: 'events', name: 'Life events', color: 'var(--ink-3)', value: f.events });
  if (model.accounts.some((a) => !a.isPayroll)) parts.push({ id: 'bank', name: 'Contributions from the bank', color: 'var(--ink-2)', value: f.bank });
  return { period, title: periodTitle(period), actual: f.actual, takeHome: f.takeHome, total: sum(parts.map((p) => p.value)), parts };
}

/** Where a column stands against its take-home, in a figure and in words: what the stage leads with. */
export function stageReading(column: StageColumn, today: LocalDate): { measured: boolean; free: number; caption: string } {
  const p = column.period;
  const free = column.takeHome - column.total;
  const measured = column.takeHome > 0.5;
  const where = p.kind === 'year' ? `an average month of ${p.year}` : `${monthName(p.month)}${p.year === today.year ? '' : ` ${p.year}`}`;
  const caption = !measured
    ? `${column.actual ? 'spent' : 'budgeted'} in ${where}, with no take-home planned`
    : column.actual
      ? (free < -0.5 ? `more spent than the take-home planned for ${where}` : `of the take-home planned for ${where} wasn't spent`)
      : (free < -0.5 ? `more budgeted than take-home in ${where}` : `of take-home in ${where} isn't budgeted`);
  return { measured, free, caption };
}

/* ------------------------------------------------------------------------------------------------------ */
/* Changing one amount of the plan: the logic of the cell editor, whatever form the editor takes.           */

/** An amount as it's typed: dollars, zero or more; undefined when it isn't one. */
export function parseAmount(raw: string): number | undefined {
  const cleaned = raw.replace(/[$,\s]/g, '');
  if (cleaned === '' || cleaned === '.') return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** An amount as the editor shows it, to the cent. */
export const amountText = (n: number): string => String(Math.round(n * 100) / 100);

/** Dollars a pixel of dragging is worth, so small budgets move by ones and large ones by hundreds. */
export function stepFor(amount: number): number {
  return amount < 300 ? 1 : amount < 3000 ? 5 : amount < 30000 ? 25 : 100;
}

/** One amount of the plan being edited: a line of the table in a period, for that month or for its whole year. */
export interface CellEdit {
  /** The period the amount is for: the cell's own, or its year when the whole year is being set. */
  editing: Period;
  /** The key the change is stored under. */
  key: string;
  name: string;
  overrides: Record<string, number> | undefined;
  /** What the plan uses now: a group's monthly budget, an account's contribution (a year's worth for a year). */
  value: number;
  /** What it would use with no change here. */
  planned: number;
  /** An amount is set here by hand. */
  changed: boolean;
  /** "a month", "a year", "that month". */
  unit: string;
  /** The line with the amount under `at` set, or cleared with undefined. */
  set: (at: string, value: number | undefined) => Category | Account;
  /** What saving `amount` stores: nothing new when it is the plan's own amount and nothing was set here. */
  saved: (amount: number) => Category | Account;
  /** The months of the year being edited that carry their own amount. */
  inside: { month: MonthKey; value: number }[];
  /** What life events add to the group on top of the amount typed here. */
  fromEvents: number;
  /** The account is set as a percent of pay, which a yearly amount doesn't replace. */
  percentOfPay: boolean;
}

export function cellEdit(model: BudgetModel, line: Line, period: Period, scope: 'month' | 'year'): CellEdit {
  const base = model.today.year;
  const yearPeriod = model.periods.find((p) => p.kind === 'year' && p.year === period.year) ?? period;
  const editing = scope === 'year' ? yearPeriod : period;
  const key = editing.key;
  const overrides = line.kind === 'group' ? line.category.overrides : line.account.contributionOverrides;
  const record = line.kind === 'group' ? line.category : line.account;
  const set = (at: string, value: number | undefined): Category | Account =>
    line.kind === 'group'
      ? line.category.copy({ overrides: Plan.set(overrides, at, value) })
      : line.account.copy({ contributionOverrides: Plan.set(overrides, at, value) });
  const valueOf = (r: Category | Account): number => {
    if (line.kind === 'group') return editing.kind === 'year' ? model.data.categoryBudget(r as Category, editing.year, base) : model.data.categoryBudget(r as Category, editing.month, base);
    return editing.kind === 'year' ? model.data.contribution(r as Account, editing.year, base) : model.data.contribution(r as Account, editing.month, base);
  };
  const planned = valueOf(set(key, undefined));
  const changed = overrides?.[key] !== undefined;
  return {
    editing, key, overrides, set, planned, changed,
    name: line.kind === 'group' ? line.category.name : line.account.name,
    value: valueOf(record),
    unit: line.kind === 'group' ? 'a month' : editing.kind === 'year' ? 'a year' : 'that month',
    saved: (amount) => set(key, Math.abs(amount - planned) < 0.005 && !changed ? undefined : amount),
    inside: editing.kind === 'year' ? monthChanges(overrides, editing.year) : [],
    fromEvents: line.kind === 'group' ? eventsAdded(model.events, line.category.id, editing) : 0,
    percentOfPay: line.kind === 'account' && editing.kind === 'year' && (line.account.payPct ?? 0) > 0,
  };
}

/* ------------------------------------------------------------------------------------------------------ */
/* Categories                                                                                               */

/** The records whose place changes when the item at `from` moves to `to`, each with its new place. */
export function reordered(list: Category[], from: number, to: number): Category[] {
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next.flatMap((c, i) => (c.sortOrder === i ? [] : [c.copy({ sortOrder: i })]));
}

/** What each subcategory of a group came to this month and last: spending, income, or the plain amount for the other roles. */
export function subSpending(data: LedgerData, group: Category, thisMonth: MonthKey): Map<string, { now: number; last: number }> {
  const lastMonth = thisMonth.adding({ months: -1 });
  const by = new Map<string, { now: number; last: number }>();
  for (const t of data.transactions) {
    if (!t.counts || t.categoryId === undefined) continue;
    const now = thisMonth.contains(t.date), last = lastMonth.contains(t.date);
    if (!now && !last) continue;
    const amount = group.resolvedRole === 'income' ? data.income(t) : group.resolvedRole === 'spending' ? data.spending(t) : t.amount;
    const entry = by.get(t.categoryId) ?? { now: 0, last: 0 };
    if (now) entry.now += amount; else entry.last += amount;
    by.set(t.categoryId, entry);
  }
  return by;
}

/**
 * Budgets matched to what things cost, with some of the suggestions left out: which ones are on (a change
 * under a dollar is no change), the budget a month before and with them, and the largest amount, for the scale.
 */
export function matchView(suggestions: BudgetSuggestion[], skipped: Set<string>): {
  on: (s: BudgetSuggestion) => boolean;
  chosen: BudgetSuggestion[];
  before: number;
  after: number;
  most: number;
} {
  const on = (s: BudgetSuggestion) => !skipped.has(s.id) && Math.abs(s.change) >= 1;
  return {
    on,
    chosen: suggestions.filter(on),
    before: suggestions.reduce((n, s) => n + s.current, 0),
    after: suggestions.reduce((n, s) => n + (on(s) ? s.suggested : s.current), 0),
    most: Math.max(1, ...suggestions.map((s) => Math.max(s.current, s.average, s.suggested))),
  };
}
