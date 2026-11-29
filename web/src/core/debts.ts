import type { LocalDate } from './localDate.ts';
import type { Debt, DebtStrategy } from './models.ts';
import { compareStrings, max, min, order } from './support.ts';

/** One debt in a payoff plan (Swift `DebtPayoff.Line`). */
export class DebtPayoffLine {
  debt: Debt;
  /** Months from now until paid off (1 = next month). Undefined if it never pays off within the horizon. */
  payoffMonth: number | undefined;
  interest: number;

  constructor(init: { debt: Debt; payoffMonth: number | undefined; interest: number }) {
    this.debt = init.debt;
    this.payoffMonth = init.payoffMonth;
    this.interest = init.interest;
  }

  get id(): string {
    return this.debt.id;
  }
}

export class DebtPayoff {
  lines: DebtPayoffLine[];
  /** Total remaining balance at the end of each month; index 0 is today. */
  balances: number[];
  totalInterest: number;
  months: number | undefined;
  /** Payments made in each simulated month (index 0 = month 1). */
  payments: number[];

  constructor(init: {
    lines: DebtPayoffLine[];
    balances: number[];
    totalInterest: number;
    months: number | undefined;
    payments: number[];
  }) {
    this.lines = init.lines;
    this.balances = init.balances;
    this.totalInterest = init.totalInterest;
    this.months = init.months;
    this.payments = init.payments;
  }

  /** Swift `debtFreeDate(from:)`. */
  debtFreeDate(today: LocalDate): LocalDate | undefined {
    return this.months === undefined ? undefined : today.adding({ months: this.months });
  }
}

/**
 * Month-by-month debt paydown: every debt gets its minimum, and the extra payment plus freed-up minimums
 * go to the target `strategy` picks. Shared by the payoff planner and the projection.
 */
export class DebtSim {
  readonly debts: Debt[];
  balances: number[];
  interest: number[];
  paidOffMonth: (number | undefined)[];
  month = 0;
  readonly budget: number;
  readonly order: number[];

  constructor(debts: Debt[], strategy: DebtStrategy, extra: number) {
    const live = debts.filter((d) => !d.archived && d.balance > 0.005);
    this.debts = live;
    this.balances = live.map((d) => d.balance);
    this.interest = live.map(() => 0);
    this.paidOffMonth = live.map(() => undefined);
    let minimums = 0;
    for (const d of live) minimums += d.minPayment;
    this.budget = minimums + max(0, extra);
    this.order = live
      .map((_, i) => i)
      .sort((a, b) => {
        const x = live[a]!;
        const y = live[b]!;
        // Avalanche: highest rate first, then the larger balance. Snowball: smallest balance first, then the higher rate.
        return strategy === 'avalanche'
          ? order(y.aprPct, x.aprPct) || order(-y.balance, -x.balance)
          : order(x.balance, y.balance) || order(-x.aprPct, -y.aprPct);
      });
  }

  get total(): number {
    let total = 0;
    for (const b of this.balances) total += b;
    return total;
  }

  get isPaidOff(): boolean {
    return !this.balances.some((b) => b > 0.005);
  }

  /** Advances one month and returns the amount paid. */
  step(): number {
    if (this.isPaidOff) return 0;
    const { debts, balances, interest, paidOffMonth } = this;
    this.month += 1;
    // A debt with a rate but no minimum on record (a bank gives the APR alone) would grow for ever. It's taken
    // to pay a card's usual minimum instead: the month's interest plus 1% of the balance, at least $25.
    let assumed = 0;
    for (let i = 0; i < debts.length; i++) {
      if (!(balances[i]! > 0.005)) continue;
      const before = balances[i]!;
      const accrued = (before * debts[i]!.aprPct) / 100 / 12;
      balances[i] = before + accrued;
      interest[i] = interest[i]! + accrued;
      if (debts[i]!.aprPct > 0 && !(debts[i]!.minPayment > 0)) {
        const pay = DebtMath.usualMinimum(before, debts[i]!.aprPct);
        balances[i] = balances[i]! - pay;
        assumed += pay;
      }
    }
    let available = this.budget;
    for (let i = 0; i < debts.length; i++) {
      if (!(balances[i]! > 0.005)) continue;
      const pay = min(min(balances[i]!, debts[i]!.minPayment), available);
      balances[i] = balances[i]! - pay;
      available -= pay;
    }
    for (const i of this.order) {
      if (!(balances[i]! > 0.005 && available > 0.005)) continue;
      const pay = min(balances[i]!, available);
      balances[i] = balances[i]! - pay;
      available -= pay;
    }
    for (let i = 0; i < debts.length; i++) {
      if (paidOffMonth[i] === undefined && balances[i]! <= 0.005) {
        paidOffMonth[i] = this.month;
        balances[i] = 0;
      }
    }
    return this.budget - available + assumed;
  }
}

export const DebtMath = {
  horizon: 600,

  /**
   * What a debt pays in a month when it has a rate but no minimum on record: the month's interest plus 1% of
   * the balance, at least $25 (and never more than is owed).
   */
  usualMinimum(balance: number, aprPct: number): number {
    const accrued = (balance * aprPct) / 100 / 12;
    return min(balance + accrued, max(25, accrued + balance * 0.01));
  },

  payoff(debts: Debt[], strategy: DebtStrategy, extra: number): DebtPayoff {
    const sim = new DebtSim(debts, strategy, extra);
    const balances = [sim.total];
    const payments: number[] = [];
    while (!sim.isPaidOff && sim.month < DebtMath.horizon) {
      payments.push(sim.step());
      balances.push(sim.total);
    }
    let totalInterest = 0;
    for (const v of sim.interest) totalInterest += v;
    return new DebtPayoff({
      lines: sim.debts
        .map((debt, i) => new DebtPayoffLine({ debt, payoffMonth: sim.paidOffMonth[i], interest: sim.interest[i]! }))
        .sort(
          (a, b) =>
            order(a.payoffMonth ?? Infinity, b.payoffMonth ?? Infinity) || compareStrings(a.debt.name, b.debt.name),
        ),
      balances,
      totalInterest,
      months: sim.isPaidOff ? sim.month : undefined,
      payments,
    });
  },

  /** Monthly payment for a fully amortizing loan. */
  amortizedPayment(loan: { principal: number; aprPct: number; years: number }): number {
    const n = loan.years * 12;
    if (!(n > 0)) return loan.principal;
    const r = loan.aprPct / 100 / 12;
    if (r === 0) return loan.principal / n;
    return (loan.principal * r) / (1 - Math.pow(1 + r, -n));
  },
};

/** One year of `Calculators.compound` (Swift `Calculators.CompoundPoint`). */
export interface CompoundPoint {
  year: number;
  contributed: number;
  balance: number;
}

/** Swift `Calculators.Mortgage`. */
export interface Mortgage {
  loan: number;
  principalAndInterest: number;
  monthlyTotal: number;
  totalInterest: number;
}

export const Calculators = {
  /** Monthly compounding with end-of-month contributions. */
  compound(input: { principal: number; monthly: number; years: number; returnPct: number }): CompoundPoint[] {
    const r = input.returnPct / 100 / 12;
    let balance = input.principal;
    let contributed = input.principal;
    const out: CompoundPoint[] = [{ year: 0, contributed, balance }];
    for (let y = 1; y <= max(1, input.years); y++) {
      for (let m = 0; m < 12; m++) {
        balance = balance * (1 + r) + input.monthly;
        contributed += input.monthly;
      }
      out.push({ year: y, contributed, balance });
    }
    return out;
  },

  mortgage(input: {
    homePrice: number;
    downPayment: number;
    ratePct: number;
    years: number;
    taxInsuranceMonthly: number;
  }): Mortgage {
    const loan = max(0, input.homePrice - input.downPayment);
    const pi = DebtMath.amortizedPayment({ principal: loan, aprPct: input.ratePct, years: input.years });
    return {
      loan,
      principalAndInterest: pi,
      monthlyTotal: pi + input.taxInsuranceMonthly,
      totalInterest: pi * (input.years * 12) - loan,
    };
  },
};
