import { LocalDate, MonthKey } from './localDate.ts';
import { LedgerData, Transaction } from './models.ts';
import type { Category, Goal, Recurring } from './models.ts';
import { Plan, overrideValue } from './plan.ts';
import { compareStrings, max, min, rounded } from './support.ts';

export class Occurrence {
  recurring: Recurring;
  date: LocalDate;
  paid: Transaction | undefined;

  constructor(init: { recurring: Recurring; date: LocalDate; paid?: Transaction | undefined }) {
    this.recurring = init.recurring;
    this.date = init.date;
    this.paid = init.paid;
  }

  get id(): string {
    return `${this.recurring.id}@${this.date}`;
  }
}

export const Recurrence = {
  /** Due dates of `r` that fall in `from...to`. */
  dates(r: Recurring, from: LocalDate, to: LocalDate): LocalDate[] {
    if (from.isAfter(to)) return [];
    const end = LocalDate.min(to, r.endDate ?? to);
    const out: LocalDate[] = [];
    if (r.cadence === 'weekly' || r.cadence === 'biweekly') {
      const step = r.cadence === 'weekly' ? 7 : 14;
      let d = r.anchor;
      if (d.isBefore(from)) {
        const skip = Math.trunc(d.days(from) / step);
        d = d.adding({ days: skip * step });
        while (d.isBefore(from)) d = d.adding({ days: step });
      }
      while (!d.isAfter(end)) {
        out.push(d);
        d = d.adding({ days: step });
      }
    } else {
      const step = r.cadence === 'monthly' ? 1 : r.cadence === 'quarterly' ? 3 : 12;
      // Always derive from the anchor so a 31st stays the 31st (or month end) every period.
      let i = 0;
      if (r.anchor.isBefore(from)) {
        const months = (from.year - r.anchor.year) * 12 + (from.month - r.anchor.month);
        i = max(0, Math.trunc(months / step) - 1);
      }
      for (;;) {
        const d = r.anchor.adding({ months: i * step });
        if (d.isAfter(end)) break;
        if (!d.isBefore(from)) out.push(d);
        i += 1;
      }
    }
    return out;
  },

  /** Occurrences in a window, matched to the transactions that paid them. */
  occurrences(data: LedgerData, from: LocalDate, to: LocalDate): Occurrence[] {
    const paid = new Map<string, Transaction>();
    for (const t of data.transactions) {
      if (t.recurringId !== undefined && t.occurrence !== undefined) paid.set(`${t.recurringId}@${t.occurrence}`, t);
    }
    const out: Occurrence[] = [];
    for (const r of data.recurring) {
      for (const date of Recurrence.dates(r, from, to)) {
        out.push(new Occurrence({ recurring: r, date, paid: paid.get(`${r.id}@${date}`) }));
      }
    }
    return out.sort((a, b) => LocalDate.compare(a.date, b.date) || compareStrings(a.recurring.name, b.recurring.name));
  },

  /** Swift `payment(for:on:)`: the transaction that marks an occurrence as paid. */
  payment(o: Occurrence, day: LocalDate): Transaction {
    return new Transaction({
      date: day,
      amount: o.recurring.amount,
      kind: o.recurring.kind,
      payee: o.recurring.name,
      categoryId: o.recurring.categoryId,
      recurringId: o.recurring.id,
      occurrence: o.date,
    });
  },
};

/** A monthly set-aside: the placeholder counted as spent from the 1st until real spending covers it. */
export class SetAside {
  category: Category;
  month: MonthKey;
  planned: number;
  /** Real spending in the category this month. */
  spent: number;

  constructor(init: { category: Category; month: MonthKey; planned: number; spent: number }) {
    this.category = init.category;
    this.month = init.month;
    this.planned = init.planned;
    this.spent = init.spent;
  }

  /** Still counted as a placeholder. */
  get remaining(): number {
    return max(0, this.planned - this.spent);
  }

  get id(): string {
    return `${this.category.id}@${this.month.key}`;
  }
}

/**
 * Expected take-home (after 401k/HSA and taxes) vs what reached the bank. The difference should be the fixed amounts
 * paid straight from the paycheck (support for parents); anything left is unaccounted pay to look into.
 */
export class PaycheckCheck {
  month: MonthKey;
  /** Take-home planned for the pay that has a deposit name (401k/HSA and taxes already out). */
  expected: number;
  deposited: number;
  /** Fixed monthly amounts (set-asides) paid before the deposit, by subcategory. */
  paidFromPay: SetAside[];
  /** 401k and HSA taken before tax (for reference; already out of `expected`). */
  pretax: number;

  constructor(init: { month: MonthKey; expected: number; deposited: number; paidFromPay: SetAside[]; pretax: number }) {
    this.month = init.month;
    this.expected = init.expected;
    this.deposited = init.deposited;
    this.paidFromPay = init.paidFromPay;
    this.pretax = init.pretax;
  }

  get notDeposited(): number {
    return this.expected - this.deposited;
  }

  get paidFromPayTotal(): number {
    let total = 0;
    for (const a of this.paidFromPay) total += a.planned;
    return total;
  }

  /** Positive: pay that went somewhere unexplained. Negative: more arrived than expected. */
  get unaccounted(): number {
    return this.expected - this.deposited - this.paidFromPayTotal;
  }

  /** Swift `a + b`: two months added up, keeping `a`'s month. */
  static add(a: PaycheckCheck, b: PaycheckCheck): PaycheckCheck {
    return new PaycheckCheck({
      month: a.month,
      expected: a.expected + b.expected,
      deposited: a.deposited + b.deposited,
      paidFromPay: [...a.paidFromPay, ...b.paidFromPay],
      pretax: a.pretax + b.pretax,
    });
  }
}

export class CategoryMonth {
  category: Category;
  /** This month's budget, including yearly and monthly plan changes. */
  budget: number;
  spent: number;
  transactions: number;

  constructor(init: { category: Category; budget: number; spent: number; transactions: number }) {
    this.category = init.category;
    this.budget = init.budget;
    this.spent = init.spent;
    this.transactions = init.transactions;
  }

  get id(): string {
    return this.category.id;
  }

  get remaining(): number {
    return this.budget - this.spent;
  }

  get fraction(): number {
    return this.budget > 0 ? this.spent / this.budget : this.spent > 0 ? 1 : 0;
  }
}

export class MonthSummary {
  month: MonthKey;
  categories: CategoryMonth[];
  /** Spending with no category or an archived one. */
  uncategorized: number;
  /** Placeholders still counted as spent (included in `spent` and in their group). */
  setAsides: SetAside[];
  income: number;
  budgeted: number;
  spent: number;
  /** Expense bills due later this month that aren't paid yet. */
  upcomingBills: number;
  expectedTakeHome: number;

  constructor(init: {
    month: MonthKey;
    categories: CategoryMonth[];
    uncategorized: number;
    setAsides?: SetAside[] | undefined;
    income: number;
    budgeted: number;
    spent: number;
    upcomingBills: number;
    expectedTakeHome: number;
  }) {
    this.month = init.month;
    this.categories = init.categories;
    this.uncategorized = init.uncategorized;
    this.setAsides = init.setAsides ?? [];
    this.income = init.income;
    this.budgeted = init.budgeted;
    this.spent = init.spent;
    this.upcomingBills = init.upcomingBills;
    this.expectedTakeHome = init.expectedTakeHome;
  }

  get left(): number {
    return this.budgeted - this.spent;
  }

  get fraction(): number {
    return this.budgeted > 0 ? this.spent / this.budgeted : 0;
  }
}

function zeros(count: number): number[] {
  return new Array<number>(count).fill(0);
}

function cumulative(daily: number[]): number[] {
  const out = daily.slice();
  let running = 0;
  for (let i = 0; i < out.length; i++) {
    running += out[i]!;
    out[i] = running;
  }
  return out;
}

/**
 * How a month's spending is running against its budget.
 *
 * Built from a summary alone, fixed monthly amounts count in full from the 1st and the rest of the budget is
 * expected evenly through the month. Built with the data as well, each budget group follows the way its
 * spending has actually arrived in recent months: a payment that always lands on the 5th is expected on the
 * 5th and not again, groceries a little every day.
 */
/** How one budget group's month usually unfolds; see `BudgetPace.byGroup`. */
export interface GroupTiming {
  share: number[] | undefined;
  usual: number[];
  follows: number[];
}

export class BudgetPace {
  /** Share of the month gone (1 for a past month, 0 for a future one). */
  fraction: number;
  budgeted: number;
  spent: number;
  /** What the budget expects to be spent by today. */
  expectedByNow: number;
  /** Month-end spending: what's spent so far plus what usually follows (current month only). */
  projected: number | undefined;
  /**
   * What the budget expects to be spent by the end of each day (index 0 is what counts before the 1st).
   * Empty when built without history; the pace is then a straight line.
   */
  expectedByDay: number[] = [];
  /** The expectations come from how recent months unfolded, not a straight line. */
  usesHistory = false;
  /**
   * How each budget group's month usually unfolds, by group id (empty without history). Every array is
   * indexed by day of the month, 0 being "before the 1st":
   * - `share`: the part of its month it has usually spent by the end of that day (0…1); missing when the
   *   group spent nothing in the months looked at;
   * - `usual`: what it has usually spent by the end of that day;
   * - `follows`: what it usually still spends after that day.
   * A group that pays on set days (a loan on the 5th and 10th) steps up on those days instead of climbing
   * evenly.
   */
  byGroup = new Map<string, GroupTiming>();

  /** The straight-line pace of a summary. */
  constructor(summary: MonthSummary, today?: LocalDate);
  /**
   * The pace for `summary.month`, learned from up to `months` (default 6) complete months before it. Falls
   * back to the straight-line pace when fewer than two earlier months have spending.
   */
  constructor(data: LedgerData, summary: MonthSummary, today?: LocalDate, months?: number);
  constructor(first: MonthSummary | LedgerData, second?: MonthSummary | LocalDate, third?: LocalDate, months = 6) {
    const data = first instanceof LedgerData ? first : undefined;
    const s = (data ? second : first) as MonthSummary;
    const today = ((data ? third : second) as LocalDate | undefined) ?? LocalDate.today();

    const thisMonth = today.monthKey;
    const f = s.month.isBefore(thisMonth) ? 1 : s.month.isAfter(thisMonth) ? 0 : today.day / s.month.dayCount;
    let planned = 0;
    let counted = 0;
    for (const a of s.setAsides) {
      planned += a.planned;
      counted += max(a.planned, a.spent);
    }
    this.fraction = f;
    this.budgeted = s.budgeted;
    this.spent = s.spent;
    this.expectedByNow = min(s.budgeted, planned + max(0, s.budgeted - planned) * f);
    this.projected = f >= 0.1 && f < 1 ? counted + max(0, s.spent - counted) / f : undefined;
    if (data) this.learn(data, s, today, months);
  }

  private learn(data: LedgerData, s: MonthSummary, today: LocalDate, months: number): void {
    const month = s.month;
    const days = month.dayCount;
    const thisMonth = today.monthKey;
    // Fixed monthly amounts already count in full from the 1st; everything else is "variable".
    const fixedIDs = new Set(s.setAsides.map((a) => a.category.id));
    const variable = (t: Transaction): boolean =>
      t.counts && data.isSpending(t) && !(t.categoryId !== undefined && fixedIDs.has(t.categoryId));
    // Variable spending by budget group and day of the month, for this month and the ones before it.
    const earliest = month.adding({ months: -months });
    const byMonth = new Map<string, Map<string, number[]>>();
    for (const t of data.transactions) {
      if (!variable(t)) continue;
      const m = t.date.monthKey;
      if (m.isBefore(earliest) || m.isAfter(month)) continue;
      const group = data.group(t.categoryId)?.id ?? '';
      const day = min(days, max(1, t.date.day)); // the 31st of a longer month lands on this month's last day
      let groups = byMonth.get(m.key);
      if (!groups) byMonth.set(m.key, (groups = new Map()));
      let daily = groups.get(group);
      if (!daily) groups.set(group, (daily = zeros(days + 1)));
      daily[day]! += data.spending(t);
    }
    const history: Map<string, number[]>[] = [];
    for (let i = 1; i <= max(1, months); i++) {
      const m = month.adding({ months: -i });
      const groups = byMonth.get(m.key);
      if (groups && m.isBefore(thisMonth)) history.push(groups);
    }
    if (history.length < 2) return;

    // For each group: the share of its month usually spent by each day, and what usually still follows.
    const shape = new Map<string, number[]>();
    const remaining = new Map<string, number[]>();
    const groupIDs = new Set<string>();
    for (const groups of history) for (const id of groups.keys()) groupIDs.add(id);
    for (const group of groupIDs) {
      const shares = zeros(days + 1);
      const after = zeros(days + 1);
      let counted = 0;
      for (const groups of history) {
        const daily = groups.get(group);
        if (!daily) continue;
        const running = cumulative(daily);
        const total = running[days]!;
        for (let d = 0; d <= days; d++) after[d]! += total - running[d]!;
        if (!(total > 0.005)) continue;
        counted += 1;
        for (let d = 0; d <= days; d++) shares[d]! += min(1, max(0, running[d]! / total));
      }
      remaining.set(
        group,
        after.map((v) => v / history.length),
      );
      if (counted > 0) {
        shape.set(
          group,
          shares.map((v) => v / counted),
        );
      }
    }

    for (const group of groupIDs) {
      const follows = remaining.get(group)!;
      this.byGroup.set(group, { share: shape.get(group), usual: follows.map((v) => follows[0]! - v), follows });
    }

    // What the budget expects by each day: fixed amounts on the 1st, the rest along each group's usual shape.
    const fixedPlanned = new Map<string, number>();
    const fixedCounted = new Map<string, number>();
    for (const a of s.setAsides) {
      const group = data.group(a.category.id)?.id ?? '';
      fixedPlanned.set(group, (fixedPlanned.get(group) ?? 0) + a.planned);
      fixedCounted.set(group, (fixedCounted.get(group) ?? 0) + max(a.planned, a.spent));
    }
    const expected = zeros(days + 1);
    for (const row of s.categories) {
      if (!(row.budget > 0)) continue;
      const fixed = min(row.budget, fixedPlanned.get(row.id) ?? 0);
      const rest = row.budget - fixed;
      const curve = shape.get(row.id);
      for (let d = 0; d <= days; d++) expected[d]! += fixed + rest * (curve ? curve[d]! : d / days);
    }
    this.expectedByDay = expected.map((v) => min(s.budgeted, v));
    this.usesHistory = true;

    const day = month.isBefore(thisMonth) ? days : month.isAfter(thisMonth) ? 0 : min(days, today.day);
    this.expectedByNow = this.expectedByDay[day]!;
    if (!month.equals(thisMonth) || !(day < days)) {
      this.projected = undefined;
      return;
    }
    // Spent so far, plus what each group usually spends after this day of the month.
    const current = byMonth.get(month.key) ?? new Map<string, number[]>();
    let total = 0;
    for (const v of fixedCounted.values()) total += v;
    for (const group of new Set([...current.keys(), ...remaining.keys()])) {
      const daily = current.get(group);
      total += (daily ? cumulative(daily)[day]! : 0) + (remaining.get(group)?.[day] ?? 0);
    }
    this.projected = max(s.spent, total);
  }

  /** Positive: spending faster than budgeted. */
  get aheadOfPace(): number {
    return this.spent - this.expectedByNow;
  }
}

export class BudgetSuggestion {
  category: Category;
  /** This month's budget now. */
  current: number;
  average: number;
  suggested: number;
  months: number;

  constructor(init: { category: Category; current: number; average: number; suggested: number; months: number }) {
    this.category = init.category;
    this.current = init.current;
    this.average = init.average;
    this.suggested = init.suggested;
    this.months = init.months;
  }

  get id(): string {
    return this.category.id;
  }

  get change(): number {
    return this.suggested - this.current;
  }
}

export class CashFlowPlan {
  takeHome: number;
  budget: number;
  debts: number;
  goals: number;
  contributions: number;

  constructor(init: { takeHome: number; budget: number; debts: number; goals: number; contributions: number }) {
    this.takeHome = init.takeHome;
    this.budget = init.budget;
    this.debts = init.debts;
    this.goals = init.goals;
    this.contributions = init.contributions;
  }

  get allocated(): number {
    return this.budget + this.debts + this.goals + this.contributions;
  }

  get unallocated(): number {
    return this.takeHome - this.allocated;
  }
}

export const BudgetMath = {
  summary(data: LedgerData, month: MonthKey, today: LocalDate = LocalDate.today()): MonthSummary {
    const spentBy = new Map<string, number>();
    const countBy = new Map<string, number>();
    let income = 0;
    for (const t of data.transactions) {
      if (!t.counts || !month.contains(t.date)) continue;
      income += data.income(t);
      if (!data.isSpending(t)) continue;
      const key = data.group(t.categoryId)?.id ?? '';
      spentBy.set(key, (spentBy.get(key) ?? 0) + data.spending(t));
      countBy.set(key, (countBy.get(key) ?? 0) + 1);
    }
    const setAsides = data.setAsides(month, today);
    for (const a of setAsides) {
      const key = data.group(a.category.id)?.id ?? '';
      spentBy.set(key, (spentBy.get(key) ?? 0) + a.remaining);
    }
    const live = data.categories.filter((c) => !c.archived);
    // A group's budget is what you set plus what life events add to it (a loan payment, running costs).
    const lifeEvents = data.eventPlan(today.monthKey);
    const rows = live.map(
      (c) =>
        new CategoryMonth({
          category: c,
          budget: data.categoryBudget(c, month, today.year) + lifeEvents.added(c.id, month),
          spent: spentBy.get(c.id) ?? 0,
          transactions: countBy.get(c.id) ?? 0,
        }),
    );
    const liveIDs = new Set(live.map((c) => c.id));
    let uncategorized = 0;
    for (const [key, value] of spentBy) if (!liveIDs.has(key)) uncategorized += value;
    const start = LocalDate.max(month.first, today);
    let upcoming = 0;
    if (!start.isAfter(month.last)) {
      for (const o of Recurrence.occurrences(data, start, month.last)) {
        if (o.paid === undefined && o.recurring.kind === 'expense') upcoming += o.recurring.amount;
      }
    }
    let spent = 0;
    let budgeted = 0;
    for (const row of rows) {
      spent += row.spent;
      budgeted += row.budget;
    }
    return new MonthSummary({
      month,
      categories: rows,
      uncategorized,
      setAsides,
      income,
      budgeted,
      spent: spent + uncategorized,
      upcomingBills: upcoming,
      expectedTakeHome: data.takeHome(month, today.year),
    });
  },

  /**
   * Budgets that match what each group actually costs: the average of the last `months` complete months
   * (refunds, card credits and fixed monthly amounts included), rounded to $10.
   */
  suggestedBudgets(data: LedgerData, months = 6, today: LocalDate = LocalDate.today()): BudgetSuggestion[] {
    const range: MonthKey[] = [];
    for (let i = 1; i <= max(1, months); i++) range.push(today.monthKey.adding({ months: -i }));
    const summaries = range.map((m) => BudgetMath.summary(data, m, today));
    return data.categories
      .filter((c) => !c.archived)
      .map((c) => {
        let total = 0;
        for (const s of summaries) total += s.categories.find((row) => row.id === c.id)?.spent ?? 0;
        const average = total / range.length;
        return new BudgetSuggestion({
          category: c,
          current: data.categoryBudget(c, today.monthKey, today.year),
          average,
          suggested: max(0, rounded(average / 10) * 10),
          months: range.length,
        });
      });
  },

  /**
   * Applies a suggestion from this month on: through December, and next year unless next year is already set.
   * Returns the changed copy of the category.
   */
  apply(s: BudgetSuggestion, today: LocalDate = LocalDate.today()): Category {
    const c = s.category.copy();
    c.overrides = Plan.set(c.overrides, today.monthKey.key, s.suggested);
    const next = Plan.yearKey(today.year + 1);
    if (overrideValue(c.overrides, next) === undefined) c.overrides = Plan.set(c.overrides, next, s.suggested);
    return c;
  },

  /** Daily amount that can still be spent this month without going over budget. */
  dailyAllowance(s: MonthSummary, today: LocalDate): number | undefined {
    if (!s.month.contains(today)) return undefined;
    const daysLeft = s.month.dayCount - today.day + 1;
    return max(0, s.left) / daysLeft;
  },

  /** Where each month's take-home pay goes under the plan. */
  cashFlowPlan(data: LedgerData, month: MonthKey, today: LocalDate = LocalDate.today()): CashFlowPlan {
    const takeHome = data.takeHome(month, today.year);
    let budget = 0;
    for (const c of data.categories) if (!c.archived) budget += data.categoryBudget(c, month, today.year);
    const added = data.eventPlan(today.monthKey).totals(month);
    budget += added.loans + added.costs;
    const liveDebts = data.liveDebts;
    let debts = 0;
    for (const d of liveDebts) debts += d.minPayment;
    debts += liveDebts.length === 0 ? 0 : data.resolvedSettings.extraDebtPayment;
    let goals = 0;
    for (const g of data.goals) if (!g.archived) goals += GoalMath.monthlyNeeded(g, today) ?? 0;
    // 401k/HSA are already out of take-home; only contributions paid from the bank use it.
    let contributions = 0;
    for (const a of data.liveAccounts) if (!a.isPayroll) contributions += data.contribution(a, month, today.year);
    return new CashFlowPlan({ takeHome, budget, debts, goals, contributions });
  },
};

export const GoalMath = {
  fraction(g: Goal): number {
    return g.target > 0 ? min(1, g.saved / g.target) : 0;
  },

  monthsLeft(g: Goal, today: LocalDate): number | undefined {
    const d = g.targetDate;
    if (!d) return undefined;
    const months = (d.year - today.year) * 12 + (d.month - today.month);
    return max(1, months);
  },

  /** Monthly saving needed to reach the target by its date. Undefined with no date; 0 once funded. */
  monthlyNeeded(g: Goal, today: LocalDate): number | undefined {
    const m = GoalMath.monthsLeft(g, today);
    if (m === undefined) return undefined;
    return max(0, g.target - g.saved) / m;
  },
};
