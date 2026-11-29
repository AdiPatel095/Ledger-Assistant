import { MonthKey } from './localDate.ts';
import type { Account, Category, IncomeSource, LedgerData, Owner } from './models.ts';
import { order, swiftInt } from './support.ts';

/** Plan changes on a record: "2028" (a year) or "2027-03" (a month) → amount. Swift `[String: Double]`. */
export type Overrides = Record<string, number>;

function lookup(overrides: Overrides | undefined, key: string): number | undefined {
  if (overrides === undefined) return undefined;
  const value = overrides[key];
  return typeof value === 'number' ? value : undefined;
}

/**
 * Resolves what the plan expects for a given month or year, applying yearly and monthly changes.
 *
 * Changes live in each record's `overrides` dictionary:
 * - a year key ("2028") sets the amount from that year on; later years keep growing from it at the usual rate;
 * - a month key ("2027-03") sets that month only for income and contributions; for budget categories it
 *   carries forward to the end of that year until another month is set.
 *
 * Where Swift has `x(_, year:)` and `x(_, month:)`, the second argument here is a year number or a `MonthKey`.
 */
export const Plan = {
  yearKey(year: number): string {
    return String(year);
  },

  /** The latest yearly change at or before `year`. */
  anchor(overrides: Overrides | undefined, year: number): { year: number; value: number } | undefined {
    if (overrides === undefined) return undefined;
    let best: { year: number; value: number } | undefined;
    for (const key of Object.keys(overrides)) {
      if (key.length !== 4) continue;
      const y = swiftInt(key);
      if (y !== undefined && y <= year && (best === undefined || y > best.year)) best = { year: y, value: overrides[key]! };
    }
    return best;
  },

  grown(value: number, pct: number, years: number): number {
    return value * Math.pow(1 + pct / 100, years > 0 ? years : 0);
  },

  // MARK: RSUs

  defaultVestMonths: [3, 6, 9, 12] as readonly number[],

  rsuSalary(s: IncomeSource, data?: LedgerData): IncomeSource | undefined {
    if (s.grantPct === undefined || s.grantSalaryId === undefined) return undefined;
    return data?.incomes.find((i) => i.id === s.grantSalaryId && !i.isRSU);
  },

  rsuOwner(s: IncomeSource, data: LedgerData): Owner {
    return Plan.rsuSalary(s, data)?.resolvedOwner ?? s.resolvedOwner;
  },

  /** Last year a new grant can be made. Existing grants can vest beyond this year. */
  lastGrantYear(s: IncomeSource, data: LedgerData, salary: IncomeSource | undefined = Plan.rsuSalary(s, data)): number | undefined {
    if (!salary?.enabled) return undefined;
    const retirement = data.resolvedSettings.retirementYearOf(salary.resolvedOwner);
    return Math.min(s.endYear ?? Infinity, salary.endYear ?? Infinity, retirement === undefined ? Infinity : retirement - 1);
  },

  /** Vesting in this year from a fixed grant or from all the overlapping annual grants. */
  plannedVest(s: IncomeSource, year: number, baseYear = year, data?: LedgerData): number {
    if (!s.isRSU || !s.enabled || s.vesting === undefined) return 0;
    if (s.grantPct === undefined) {
      const age = year - s.startYear;
      if (s.grant === undefined || age < 0 || age >= s.vesting.length) return 0;
      return Plan.grown((s.grant * s.vesting[age]!) / 100, s.growthPct, age);
    }
    if (!data) return 0;
    const salary = Plan.rsuSalary(s, data);
    const last = Plan.lastGrantYear(s, data, salary);
    if (!salary || last === undefined) return 0;
    let vested = 0;
    for (const [age, pct] of s.vesting.entries()) {
      const grantYear = year - age;
      if (grantYear < s.startYear || grantYear > last) continue;
      const grant = (Plan.salary(salary, grantYear, baseYear) * s.grantPct) / 100;
      vested += Plan.grown((grant * pct) / 100, s.growthPct, age);
    }
    return vested;
  },

  /** Value vesting in `year`: a year change (that year only) or the schedule. */
  vest(s: IncomeSource, year: number, baseYear = year, data?: LedgerData): number {
    if (!s.enabled) return 0;
    return lookup(s.overrides, Plan.yearKey(year)) ?? Plan.plannedVest(s, year, baseYear, data);
  },

  vestMonths(s: IncomeSource): number[] {
    const months = (s.vestMonths ?? Plan.defaultVestMonths).filter((m) => m >= 1 && m <= 12);
    return months.length === 0 ? Plan.defaultVestMonths.slice() : Array.from(new Set(months)).sort(order);
  },

  // MARK: Income

  /** Yearly salary (before bonus) in `year`. `annual` is the salary in `baseYear` or the start year. 0 for RSUs. */
  salary(s: IncomeSource, year: number, baseYear: number): number {
    if (!s.active(year) || s.isRSU) return 0;
    const a = Plan.anchor(s.overrides, year);
    if (a) return Plan.grown(a.value, s.growthPct, year - a.year);
    return Plan.grown(s.annual, s.growthPct, year - (s.startYear >= baseYear ? s.startYear : baseYear));
  },

  bonus(s: IncomeSource, year: number, baseYear = year): number {
    if (!s.active(year) || s.isRSU) return 0;
    const changed = lookup(s.bonusOverrides, Plan.yearKey(year));
    if (changed !== undefined) return changed;
    return s.bonusPct !== undefined && year >= (s.bonusStartYear ?? s.startYear)
      ? (Plan.salary(s, year, baseYear) * s.bonusPct) / 100
      : s.bonus;
  },

  /**
   * Gross pay. For a year: twelve months, so monthly changes count too. For a month: that month's change,
   * otherwise a twelfth of salary plus bonus. RSUs: the year's vest split across its vest months.
   */
  grossIncome(s: IncomeSource, period: number | MonthKey, baseYear: number, data?: LedgerData): number {
    if (typeof period === 'number') {
      if (!(s.isRSU || s.active(period))) return 0;
      let total = 0;
      for (let m = 1; m <= 12; m++) total += Plan.grossIncome(s, new MonthKey(period, m), baseYear, data);
      return total;
    }
    const month = period;
    if (s.isRSU) {
      if (!s.enabled) return 0;
      const change = lookup(s.overrides, month.key);
      if (change !== undefined) return change;
      const months = Plan.vestMonths(s);
      return months.includes(month.month) ? Plan.vest(s, month.year, baseYear, data) / months.length : 0;
    }
    if (!s.active(month.year)) return 0;
    const change = lookup(s.overrides, month.key);
    if (change !== undefined) return change;
    return (Plan.salary(s, month.year, baseYear) + Plan.bonus(s, month.year, baseYear)) / 12;
  },

  // MARK: Spending

  /**
   * Monthly budget. For a year: before any single-month change. For a month: a month change carries forward
   * through the rest of its year until another month is set (as in the original app). It grows from its
   * starting amount (or the latest yearly change) with inflation, or at the group's own rate (`ownGrowth`).
   */
  categoryBudget(c: Category, period: number | MonthKey, baseYear: number, inflationPct: number): number {
    if (typeof period !== 'number') {
      const o = c.overrides;
      if (o !== undefined) {
        for (let m = period.month; m >= 1; m--) {
          const v = lookup(o, new MonthKey(period.year, m).key);
          if (v !== undefined) return v;
        }
      }
      return Plan.categoryBudget(c, period.year, baseYear, inflationPct);
    }
    const a = Plan.anchor(c.overrides, period);
    const rate = c.growthRate(inflationPct);
    if (a) return Plan.grown(a.value, rate, period - a.year);
    return Plan.grown(c.monthlyBudget, rate, period - baseYear);
  },

  // MARK: Contributions

  /** Contribution: the yearly amount for a year (before any single-month change), or one month's amount. */
  contribution(a: Account, period: number | MonthKey, baseYear: number): number {
    if (typeof period !== 'number') {
      return lookup(a.contributionOverrides, period.key) ?? Plan.contribution(a, period.year, baseYear) / 12;
    }
    const o = Plan.anchor(a.contributionOverrides, period);
    if (o) return Plan.grown(o.value, a.contributionGrowthPct, period - o.year);
    return Plan.grown(a.annualContribution, a.contributionGrowthPct, period - baseYear);
  },

  // MARK: Editing helpers

  /** Whether a record has any change for this month (month key) or year (year key or any month in it). */
  hasChange(overrides: Overrides | undefined, key: string): boolean {
    if (overrides === undefined) return false;
    if (Array.from(key).length !== 4) return lookup(overrides, key) !== undefined;
    return Object.keys(overrides).some((k) => k === key || k.startsWith(key + '-'));
  },

  /**
   * Sets (or with undefined, clears) one change and returns the new dictionary, undefined when it ends up
   * empty. Swift mutates in place (`inout`); here assign the result: `c.overrides = Plan.set(c.overrides, …)`.
   */
  set(overrides: Overrides | undefined, key: string, value: number | undefined): Overrides | undefined {
    const o: Overrides = Object.fromEntries(Object.entries(overrides ?? {}).filter(([k]) => k !== key));
    if (value !== undefined) o[key] = value;
    return Object.keys(o).length === 0 ? undefined : o;
  },
};

export { lookup as overrideValue };
