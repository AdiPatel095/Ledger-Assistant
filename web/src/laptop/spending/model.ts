// What the laptop Spending draws, worked out with the same models as the desk Spending (`app/month.ts`, the
// core). The desk components keep these steps inside themselves (Transactions, Breakdown, Pay, Upcoming,
// YearView), so the same steps are written out here as functions; the numbers are the same.

import type { Deposit } from '../../charts/strata.tsx';
import { catColor, deposits, forecastByDay, monthModel, paceSeries, shortDate, type MonthModel } from '../../app/month.ts';
import { describe, type Described } from '../../app/spending/describe.ts';
import {
  breakdown, payChecks, payDeposits, yearTable as sharedYearTable,
  type GroupSpend, type SubSpend, type YearLine, type YearTable as SharedYearTable,
} from '../../app/spending/model.ts';
import {
  LocalDate, MonthKey, PaycheckCheck, Recurrence,
  type CategoryMonth, type LedgerData, type MonthSummary, type Occurrence, type Transaction,
} from '../../core/index.ts';

/* ------------------------------------------------------------------------------------------ the month's tape */

// The tape itself is shared with Overview's month: `laptop/month/tape.ts`.
export { dayAt, monthTape, type MonthTape } from '../month/tape.ts';
import type { MonthTape } from '../month/tape.ts';

/* --------------------------------------------------------------------------------------------- the list */

export type Show = 'all' | 'out' | 'in' | 'off';

/**
 * What the list is cut to: a stretch of days along the tape, a budget group and one of its subcategories
 * ('' is what has no category), the words typed in the search, and which side of the month is listed.
 */
export interface Cut {
  days: [number, number] | null;
  group: string | null;
  sub: string | null;
  words: string;
  show: Show;
}

/** Whether anything is cut away at all. */
export const isCut = (c: Cut): boolean => !!c.days || !!c.group || c.sub !== null || !!c.words.trim() || c.show !== 'all';

/** One transaction as a row: where its piece sits on the month's line, and what it is to its budget group. */
export interface Entry {
  t: Transaction;
  seen: Described;
  day: number;
  /** Where its piece starts along the month's line, and how long it is. */
  from: number;
  amount: number;
  /** A purchase on the tape, money in, a refund, or something the month leaves out. */
  kind: 'spend' | 'in' | 'refund' | 'off';
  /** Its share of its budget group's budget (or of what the group spent, when it has no budget). */
  share: { part: number; name: string; budget: number } | undefined;
}

/**
 * The month's transactions, newest first: the ones that count, and the ones the month leaves out (transfers,
 * card payments, what's paid straight from pay). A purchase's piece is the one on the tape; anything else is
 * placed where the month's spending stood that day.
 */
export function entries(m: MonthModel, real: LedgerData, tape: MonthTape): { counted: Entry[]; leftOut: Entry[] } {
  const rows = new Map(m.rows.map((r) => [r.id, r]));
  const byId = new Map(tape.pieces.map((d) => [d.id, d]));
  const make = (t: Transaction, off: boolean): Entry => {
    const day = Math.min(tape.days, Math.max(1, t.date.day));
    const piece = off ? undefined : byId.get(t.id);
    const seen = describe(t, real);
    const row = rows.get(seen.group?.id ?? '');
    const of = row ? (row.budget > 0.5 ? row.budget : row.spent) : 0;
    return {
      t, seen, day,
      from: piece ? tape.from.get(t.id) ?? 0 : tape.byDay[day],
      amount: piece ? piece.amount : t.amount,
      kind: off ? 'off' : piece ? 'spend' : m.data.income(t) > 0 ? 'in' : 'refund',
      share: piece && row && of > 0.5 ? { part: piece.amount / of, name: row.category.name, budget: row.budget } : undefined,
    };
  };
  const counted = new Set(m.transactions.map((t) => t.id));
  return {
    counted: m.transactions.map((t) => make(t, false)),
    leftOut: real.transactions.filter((t) => m.month.contains(t.date) && !counted.has(t.id)).map((t) => make(t, true)),
  };
}

/** Whether a row survives the cut. */
export function keeps(cut: Cut, e: Entry, m: MonthModel, real: LedgerData, live: Set<string>): boolean {
  const { t } = e;
  if (cut.show === 'out' && !m.data.isSpending(t)) return false;
  if (cut.show === 'in' && !(m.data.income(t) > 0)) return false;
  if (cut.days && (e.day < cut.days[0] || e.day > cut.days[1])) return false;
  const at = real.group(t.categoryId)?.id;
  if (cut.group && at !== cut.group) return false;
  if (cut.sub === '' && !(m.data.isSpending(t) && !live.has(at ?? ''))) return false;
  if (cut.sub && t.categoryId !== cut.sub) return false;
  const words = cut.words.trim().toLowerCase();
  if (!words) return true;
  return [t.payee, t.plaidName, t.note, real.path(t.categoryId), t.account, t.amount.toFixed(2)].some((s) => s?.toLowerCase().includes(words));
}

/** The side a row leaves by when it's cut away: the side of the tape it sits on, seen from the stretch that's kept. */
export function side(cut: Cut | null, day: number): -1 | 1 {
  return cut?.days && day < cut.days[0] ? -1 : 1;
}

/** A day of the list. */
export interface DayGroup {
  key: string;
  date: LocalDate;
  day: number;
  /** What came in less what went out that day, among the rows shown. */
  net: number;
  items: Entry[];
}

export function byDate(list: Entry[], m: MonthModel): DayGroup[] {
  const out: DayGroup[] = [];
  for (const e of list) {
    const key = e.t.date.toString();
    let day = out[out.length - 1];
    if (!day || day.key !== key) out.push(day = { key, date: e.t.date, day: e.day, net: 0, items: [] });
    day.items.push(e);
    day.net += m.data.income(e.t) - m.data.spending(e.t);
  }
  return out;
}

/** "Nov 5", or "Nov 5 to 9". */
export function stretch(month: MonthKey, days: [number, number]): string {
  const a = shortDate(month.first.adding({ days: days[0] - 1 }));
  return days[0] === days[1] ? a : `${a} to ${days[1]}`;
}

/* ---------------------------------------------------------------------------------------- where it went */

export type SubTotal = SubSpend;
export type GroupSubs = GroupSpend;

/** Every budget group of the month with what each of its subcategories took, biggest first. */
export const groupSubs = breakdown;

/** A second tone of a group's color, so neighbouring subcategories can be told apart. */
export const shade = (color: string, index: number): string => (index % 2 ? `color-mix(in oklch, ${color} 64%, transparent)` : color);

/* --------------------------------------------------------------------------------------------------- pay */

export interface PayModel {
  /** The month's income, oldest first; a paycheck is one that matches an income's bank deposit name. */
  deposits: { t: Transaction; amount: number; paycheck: boolean }[];
  /** The paycheck check for each month of the year so far. */
  checks: PaycheckCheck[];
  total: PaycheckCheck | undefined;
  /** The largest month of the year: the check's tapes are drawn to it. */
  widest: number;
  /** What's paid straight from the paycheck, by name. */
  fixedNames: string[];
  hasPretax: boolean;
}

export function payModel(m: MonthModel, current: LedgerData): PayModel {
  const checks = payChecks(m, current);
  return {
    deposits: payDeposits(m, current),
    checks,
    total: checks.length ? checks.slice(1).reduce((a, b) => PaycheckCheck.add(a, b), checks[0]) : undefined,
    widest: Math.max(1, ...checks.map((c) => Math.max(c.expected, c.deposited + c.paidFromPayTotal))),
    fixedNames: [...new Set(checks.flatMap((c) => c.paidFromPay.map((a) => a.category.name)))],
    hasPretax: checks.some((c) => c.pretax > 0.5),
  };
}

/* ------------------------------------------------------------------------------------------ still to come */

export interface DueModel {
  /** Bills and paydays of the month in date order; in the month in progress, the last two weeks' too. */
  items: Occurrence[];
  due: number;
  coming: number;
  paid: number;
  late: number;
  /** No bill or payday is set up at all. */
  none: boolean;
}

export function dueModel(real: LedgerData, month: MonthKey, today: LocalDate): DueModel {
  const running = month.equals(today.monthKey);
  const from = running ? LocalDate.min(month.first, today.adding({ days: -14 })) : month.first;
  const items = Recurrence.occurrences(real, from, month.last);
  const open = items.filter((o) => !o.paid);
  const sum = (list: Occurrence[], kind: 'expense' | 'income') => list.filter((o) => o.recurring.kind === kind).reduce((n, o) => n + o.recurring.amount, 0);
  return {
    items,
    due: sum(open, 'expense'), coming: sum(open, 'income'), paid: sum(items.filter((o) => o.paid), 'expense'),
    late: open.filter((o) => o.recurring.kind === 'expense' && o.date.isBefore(today)).length,
    none: real.recurring.length === 0,
  };
}

/* ------------------------------------------------------------------------------------------------ the year */

export type { YearLine } from '../../app/spending/model.ts';

/** January to December as a table (the shared model's), with the December it was worked out from. */
export interface YearTable extends SharedYearTable {
  /** The December of the year, worked out as a month: its `year` is January to December. */
  y: MonthModel;
}


export function yearTable(current: LedgerData, year: number, thisMonth: MonthKey): YearTable {
  const y = monthModel(current, new MonthKey(year, 12));
  return { y, ...sharedYearTable(y, thisMonth) };
}

/** One budget group's year, month by month, by subcategory (the biggest of the year first). */
export function groupHistory(y: MonthModel, year: number, group: string): { id: string; name: string; byMonth: number[] }[] {
  const by = new Map<string, number[]>();
  for (const t of y.data.transactions) {
    if (t.date.year !== year || !y.data.isSpending(t) || y.data.group(t.categoryId)?.id !== group) continue;
    const id = t.categoryId ?? '';
    let months = by.get(id);
    if (!months) by.set(id, months = new Array<number>(12).fill(0));
    months[t.date.month - 1] += y.data.spending(t);
  }
  return [...by].map(([id, byMonth]) => ({ id, name: y.data.category(id)?.name ?? 'Unsorted', byMonth }))
    .sort((a, b) => b.byMonth.reduce((n, v) => n + v, 0) - a.byMonth.reduce((n, v) => n + v, 0));
}

/** 1,234 for a cell of a table: whole dollars, nothing when there is nothing. */
export const whole = (n: number): string => (Math.abs(n) < 0.5 ? '' : `${n < 0 ? '−' : ''}${Math.round(Math.abs(n)).toLocaleString('en-US')}`);

/** The month a key steps to: never past the current one. */
export function stepped(month: MonthKey, by: -1 | 1, today: MonthKey): MonthKey {
  const next = month.adding({ months: by });
  return today.isBefore(next) ? today : next;
}
