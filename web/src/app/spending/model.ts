// What Spending works out from a month, once for every design that shows it: the list of transactions by
// day, where a purchase sits in its budget group, the breakdown by subcategory, what is still to come, the
// pay that arrived, and the calendar year by month. No layout here.

import { scaleLinear } from '@ledger/scale';
import {
  LocalDate, MonthKey, PaycheckCheck, Recurrence,
  type CategoryMonth, type LedgerData, type MonthSummary, type Occurrence, type Transaction,
} from '../../core/index.ts';
import { catColor, groupPace, type MonthModel } from '../month.ts';

/** Narrower than the focused group: one subcategory's transactions, or ('') the ones with no category. */
export type Narrow = string | null;

/** Which of a month's transactions a list shows: all that count, money out, money in, or what the month leaves out. */
export type Show = 'all' | 'out' | 'in' | 'off';

/* ------------------------------------------------------------------------------------------------------ */
/* Transactions                                                                                             */

/** What the month leaves out: transfers, card payments, and what's paid straight from pay. */
export function leftOut(m: MonthModel, real: LedgerData): Transaction[] {
  const counted = new Set(m.transactions.map((t) => t.id));
  return real.transactions.filter((t) => m.month.contains(t.date) && !counted.has(t.id));
}

/** Where a purchase sits in its budget group's month: what the group had spent before it, and against what. */
export interface Place { before: number; amount: number; spent: number; budget: number; name: string }

/** Every purchase's place in its group, and the month's largest purchase (the scale a row's block is drawn to). */
export function placesOf(m: MonthModel): { places: Map<string, Place>; most: number } {
  const places = new Map<string, Place>();
  const running = new Map<string, number>();
  const rows = new Map(m.rows.map((r) => [r.id, r]));
  let most = 1;
  // Oldest first, the way the month went.
  for (let i = m.transactions.length - 1; i >= 0; i--) {
    const t = m.transactions[i];
    if (!m.data.isSpending(t)) continue;
    const amount = m.data.spending(t);
    most = Math.max(most, amount);
    const row = rows.get(m.data.group(t.categoryId)?.id ?? '');
    if (!row || amount <= 0.005) continue;
    const before = running.get(row.id) ?? 0;
    running.set(row.id, before + amount);
    places.set(t.id, { before, amount, spent: row.spent, budget: row.budget, name: row.category.name });
  }
  return { places, most };
}

/** One day of a list: its transactions, and what they come to (money in less money out). */
export interface Day { date: LocalDate; key: string; net: number; items: Transaction[] }

/**
 * The month's transactions under their day, newest first, after the choices a list offers: which kind,
 * the words searched for, the budget group in focus and the subcategory it's narrowed to.
 */
export function dayList(m: MonthModel, real: LedgerData, pick: {
  /** `leftOut(m, real)`. */
  leftOut: Transaction[];
  show: Show;
  query: string;
  focused: CategoryMonth | undefined;
  narrow: Narrow;
}): Day[] {
  const { show, focused, narrow } = pick;
  const words = pick.query.trim().toLowerCase();
  const live = new Set(m.data.categories.filter((c) => !c.archived).map((c) => c.id));
  const base = show === 'off' ? pick.leftOut : m.transactions.filter((t) => show === 'all' || (show === 'out' ? m.data.isSpending(t) : m.data.income(t) > 0));
  const list = base.filter((t) => {
    const at = real.group(t.categoryId)?.id;
    if (focused && at !== focused.id) return false;
    if (narrow === '' && !(m.data.isSpending(t) && !live.has(at ?? ''))) return false;
    if (narrow && t.categoryId !== narrow) return false;
    if (!words) return true;
    return [t.payee, t.plaidName, t.note, real.path(t.categoryId), t.account, t.amount.toFixed(2)].some((s) => s?.toLowerCase().includes(words));
  });
  const out: Day[] = [];
  for (const t of list) {
    const key = t.date.toString();
    let day = out[out.length - 1];
    if (!day || day.key !== key) out.push(day = { date: t.date, key, net: 0, items: [] });
    day.items.push(t);
    day.net += m.data.income(t) - m.data.spending(t);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------ */
/* Where it went                                                                                            */

/** A subcategory's part of a budget group's month. */
export interface SubSpend { id: string; name: string; total: number; count: number }
/** A budget group's month, and the subcategories it is made of, largest first. */
export interface GroupSpend { row: CategoryMonth; color: string; subs: SubSpend[] }

export function breakdown(m: MonthModel): GroupSpend[] {
  const by = new Map<string, Map<string, SubSpend>>();
  for (const t of m.transactions) {
    if (!m.data.isSpending(t)) continue;
    const g = m.data.group(t.categoryId)?.id ?? '';
    let subs = by.get(g);
    if (!subs) by.set(g, subs = new Map());
    const id = t.categoryId ?? '';
    let sub = subs.get(id);
    if (!sub) subs.set(id, sub = { id, name: m.data.category(id)?.name ?? 'Unsorted', total: 0, count: 0 });
    sub.total += m.data.spending(t);
    sub.count += 1;
  }
  return m.rows.map((row) => ({ row, color: catColor(row.category.color), subs: [...(by.get(row.id)?.values() ?? [])].sort((a, b) => b.total - a.total) }));
}

/* ------------------------------------------------------------------------------------------------------ */
/* Still to come                                                                                            */

/**
 * Bills and paydays of a month: what's still open first (oldest due date first), then what's been paid. In
 * the month in progress, the last two weeks are included, so a bill that fell due and isn't marked paid shows.
 */
export function upcoming(real: LedgerData, month: MonthKey, today: LocalDate): Occurrence[] {
  const running = month.equals(today.monthKey);
  const from = running ? LocalDate.min(month.first, today.adding({ days: -14 })) : month.first;
  const all = Recurrence.occurrences(real, from, month.last);
  return [...all.filter((o) => !o.paid), ...all.filter((o) => o.paid)];
}

/* ------------------------------------------------------------------------------------------------------ */
/* Pay                                                                                                      */

/** Income that arrived in the month; a paycheck is one that matches an income's deposit name. */
export interface PayDeposit { t: Transaction; amount: number; paycheck: boolean }

/** The month's income, oldest first. `current` is the plan as the app shows it. */
export function payDeposits(m: MonthModel, current: LedgerData): PayDeposit[] {
  const checked = current.checkedIncomes;
  return m.transactions.filter((t) => m.data.income(t) > 0).reverse()
    .map((t) => ({ t, amount: m.data.income(t), paycheck: checked.some((s) => s.matchesDeposit(t)) }));
}

/** The paycheck check for every month of the staged month's year, up to the month in progress. */
export function payChecks(m: MonthModel, current: LedgerData): PaycheckCheck[] {
  const thisMonth = m.today.monthKey;
  const out: PaycheckCheck[] = [];
  for (let month = 1; month <= 12; month++) {
    const key = new MonthKey(m.month.year, month);
    if (key.isAfter(thisMonth)) break;
    const check = current.paycheckCheck(key, m.today);
    if (check) out.push(check);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------ */
/* A calendar year                                                                                          */

export interface YearCell { spent: number; budget: number }
export interface YearLine { id: string; name: string; color: string; cells: YearCell[]; total: number; allowed: number }
export interface YearPiece { key: string; color: string; value: number }

/** January to December as a table: budget groups down, months across, with the year's totals. */
export interface YearTable {
  months: MonthSummary[];
  /** Which months have begun. */
  gone: boolean[];
  lines: YearLine[];
  unsorted: number[];
  spent: number;
  /** Budgeted in the months that have begun. */
  allowed: number;
  income: number;
  elapsed: number;
}

/** `y` is the month model of that year's December (its `year` is the twelve months). */
export function yearTable(y: MonthModel, thisMonth: MonthKey): YearTable {
  const months = y.year;
  const gone = months.map((s) => !s.month.isAfter(thisMonth));
  const lines: YearLine[] = y.data.categories.filter((c) => !c.archived).map((c) => {
    const cells = months.map((s) => {
      const row = s.categories.find((r) => r.id === c.id);
      return { spent: row?.spent ?? 0, budget: row?.budget ?? 0 };
    });
    return {
      id: c.id, name: c.name, color: catColor(c.color), cells,
      total: cells.reduce((n, x) => n + x.spent, 0),
      allowed: cells.reduce((n, x, i) => n + (gone[i] ? x.budget : 0), 0),
    };
  }).filter((l) => l.cells.some((x, i) => Math.abs(x.spent) > 0.5 || (gone[i] && x.budget > 0.5))).sort((a, b) => b.total - a.total);
  const sum = (f: (i: number) => number) => months.reduce((n, _, i) => n + f(i), 0);
  return {
    months, gone, lines,
    unsorted: months.map((s) => s.uncategorized),
    spent: sum((i) => months[i].spent), allowed: sum((i) => (gone[i] ? months[i].budgeted : 0)), income: sum((i) => months[i].income),
    elapsed: gone.filter(Boolean).length,
  };
}

/** The year as twelve stacks to scale under the budget line: every group, or one group's subcategories. */
export interface YearChart {
  stacks: YearPiece[][];
  spent: number[];
  budget: number[];
  /** Where the month in progress is headed, as its months usually go. */
  headed: { col: number; value: number } | undefined;
  top: number;
  /** The budget as a path through a 12 × 100 box. */
  line: string;
  hasBudget: boolean;
  ticks: number[];
}

export function yearChart(table: YearTable, focused: YearLine | undefined, y: MonthModel, year: number, now: MonthModel, thisMonth: MonthKey): YearChart {
  const { months, lines } = table;
  let stacks: YearPiece[][];
  let spent: number[], budget: number[];
  if (focused) {
    const by = months.map(() => new Map<string, number>());
    const totals = new Map<string, number>();
    for (const t of y.data.transactions) {
      if (t.date.year !== year || !y.data.isSpending(t) || y.data.group(t.categoryId)?.id !== focused.id) continue;
      const id = t.categoryId ?? '', amount = y.data.spending(t);
      by[t.date.month - 1].set(id, (by[t.date.month - 1].get(id) ?? 0) + amount);
      totals.set(id, (totals.get(id) ?? 0) + amount);
    }
    const order = [...totals].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    stacks = by.map((map) => order.map((id, i) => ({ key: id, color: i % 2 ? `color-mix(in oklch, ${focused.color} 62%, transparent)` : focused.color, value: Math.max(0, map.get(id) ?? 0) })));
    spent = focused.cells.map((x) => x.spent);
    budget = focused.cells.map((x) => x.budget);
  } else {
    stacks = months.map((s, i) => [
      ...lines.map((l) => ({ key: l.id, color: l.color, value: Math.max(0, l.cells[i].spent) })),
      { key: '', color: 'var(--ink-3)', value: Math.max(0, s.uncategorized) },
    ]);
    spent = months.map((s) => s.spent);
    budget = months.map((s) => s.budgeted);
  }
  let headed: { col: number; value: number } | undefined;
  if (year === thisMonth.year) {
    const row = focused ? now.rows.find((r) => r.id === focused.id) : undefined;
    const value = focused ? (row ? groupPace(now, row).headed : undefined) : now.pace.projected;
    if (value != null && value > spent[thisMonth.month - 1] + 0.5) headed = { col: thisMonth.month - 1, value };
  }
  const top = Math.max(1, ...spent, ...budget, headed?.value ?? 0) * 1.08;
  const line = budget.map((b, i) => `${i === 0 ? 'M' : 'L'}${i},${(1 - b / top) * 100} L${i + 1},${(1 - b / top) * 100}`).join(' ');
  return { stacks, spent, budget, headed, top, line, hasBudget: budget.some((b) => b > 0.5), ticks: scaleLinear().domain([0, top]).ticks(3).filter((t) => t > 0 && t < top * 0.96) };
}
