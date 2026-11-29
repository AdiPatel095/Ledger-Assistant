// What the Goals area draws, worked out once: each goal against its target and its date, and the debts as
// a payoff plan with every debt's balance month by month.

import { useEffect, useState } from '@ledger/view';
import { DebtMath, DebtSim, GoalMath, LocalDate, MonthKey, type Debt, type DebtPayoff, type DebtStrategy, type Goal, type LedgerData } from '../../core/index.ts';
import { catColor, monthName, shortDate } from '../month.ts';

/** "Mar" for 3 */
export const shortMonth = (month: number): string => monthName(new MonthKey(2000, month)).slice(0, 3);
/** "Mar 2027" */
export const monthYear = (d: LocalDate): string => `${shortMonth(d.month)} ${d.year}`;
/** 24.99 → "24.99%": a yearly rate as it's written on a statement. */
export const rate = (pct: number): string => `${pct.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
/** "Mar 15, 2027" */
export const fullDate = (d: LocalDate): string => `${shortDate(d)}, ${d.year}`;

/** Today's date, kept current while the page stays open past midnight. */
export function useToday(): LocalDate {
  const [today, setToday] = useState(() => LocalDate.today());
  useEffect(() => {
    const timer = window.setInterval(() => setToday((was) => {
      const now = LocalDate.today();
      return now.equals(was) ? was : now;
    }), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}

/** A goal with what it takes to get there on time. */
export interface GoalView {
  goal: Goal;
  color: string;
  funded: boolean;
  /** Still to save. */
  toGo: number;
  /** Months the plan has left to fill it; undefined without a due date. */
  months: number | undefined;
  /** What a month has to put in to make the date: undefined without a date, 0 once funded. */
  monthly: number | undefined;
  /** The date has passed and it isn't funded. */
  late: boolean;
}

export function goalView(goal: Goal, today: LocalDate): GoalView {
  const funded = GoalMath.fraction(goal) >= 1;
  return {
    goal, funded,
    color: catColor(goal.color),
    toGo: Math.max(0, goal.target - goal.saved),
    months: GoalMath.monthsLeft(goal, today),
    monthly: GoalMath.monthlyNeeded(goal, today),
    late: !funded && !!goal.targetDate && goal.targetDate.isBefore(today),
  };
}

/** Every goal that isn't archived, soonest due first, so they read as what comes next. */
export function goalViews(goals: Goal[], today: LocalDate): GoalView[] {
  return goals.filter((g) => !g.archived)
    .sort((a, b) => (a.targetDate?.epochDay ?? Infinity) - (b.targetDate?.epochDay ?? Infinity) || a.name.localeCompare(b.name))
    .map((g) => goalView(g, today));
}

/** What money on its way into a goal (or out of it, when negative) does to it, before it's confirmed. */
export interface PourOutcome {
  /** The amount, held to what the goal has to give. */
  amount: number;
  /** The goal as it would stand. */
  after: Goal;
  toGo: number;
  /** What a month has to put in afterwards to keep the due date. */
  keepDate: number | undefined;
  /** What a month already has to put in. */
  pace: number | undefined;
  /** Months to the target at that pace, and how many sooner that is. */
  monthsAtPace: number | undefined;
  sooner: number;
}

export function pourOutcome(v: GoalView, poured: number, today: LocalDate): PourOutcome {
  const { goal } = v;
  const amount = Math.max(-goal.saved, poured);
  const after = goal.copy({ saved: Math.max(0, goal.saved + amount) });
  const toGo = Math.max(0, goal.target - after.saved);
  const pace = v.monthly !== undefined && v.monthly > 0.005 ? v.monthly : undefined;
  const monthsAtPace = pace !== undefined ? Math.ceil(toGo / pace - 1e-6) : undefined;
  return {
    amount, after, toGo, pace, monthsAtPace,
    keepDate: GoalMath.monthlyNeeded(after, today),
    sooner: monthsAtPace !== undefined && v.months !== undefined ? v.months - monthsAtPace : 0,
  };
}

/** One debt in the payoff plan, as a layer that comes down. */
export interface DebtLayer {
  debt: Debt;
  color: string;
  /** What's owed on it at the end of each month; index 0 is today. */
  balances: number[];
  /** Months until it's paid off; undefined when the plan never gets there. */
  paidOff: number | undefined;
  interest: number;
}

export interface DebtPlan {
  /** Debts with something owed and terms to plan with, in payoff order (first paid off first). */
  layers: DebtLayer[];
  /** Something owed, but no rate and no minimum payment yet: left out of the plan rather than guessed at. */
  unset: Debt[];
  /** Nothing owed right now. */
  idle: Debt[];
  payoff: DebtPayoff;
  /** The same debts paying minimums only: what the extra payment is measured against. */
  minimumsOnly: DebtPayoff;
  /** What goes to the planned debts each month: their minimums plus the extra payment. */
  monthly: number;
  minimums: number;
  /** Everything owed, with or without terms. */
  owed: number;
  /** Owed on the debts in the plan. */
  planned: number;
  /** Every debt's color, by its id. */
  colors: Map<string, string>;
}

/**
 * A debt the plan can work with has a rate or a minimum payment. Cards and loans imported from the bank
 * arrive with neither (0% and $0), and simulating those would show a payoff date and an interest cost that
 * aren't true.
 */
export const hasTerms = (d: Debt): boolean => d.aprPct > 0 || d.minPayment > 0;
/** Came from a bank connection: its balance follows the bank. */
export const fromBank = (d: Debt): boolean => d.id.startsWith('plaid-');

/** A debt's color: its place among all debts, so it keeps the color as balances and payoff order change. */
export function debtColors(data: LedgerData): Map<string, string> {
  const ids = data.debts.map((d) => d.id).sort();
  return new Map(ids.map((id, i) => [id, catColor(i)]));
}

export function debtPlan(data: LedgerData, strategy: DebtStrategy, extra: number): DebtPlan {
  const live = data.liveDebts;
  const withTerms = live.filter(hasTerms);
  const colors = debtColors(data);
  const payoff = DebtMath.payoff(withTerms, strategy, extra);

  // The same month-by-month stepper the payoff uses, kept per debt so each can be drawn as its own layer.
  const sim = new DebtSim(withTerms, strategy, extra);
  const series = sim.debts.map((_, i) => [sim.balances[i]]);
  while (!sim.isPaidOff && sim.month < DebtMath.horizon) {
    sim.step();
    sim.balances.forEach((b, i) => series[i].push(b));
  }
  const byId = new Map(sim.debts.map((d, i) => [d.id, series[i]]));

  let minimums = 0;
  // A debt with a rate but no minimum on record pays the usual card minimum (see `DebtMath.usualMinimum`).
  for (const d of withTerms) minimums += d.minPayment > 0 ? d.minPayment : d.aprPct > 0 ? DebtMath.usualMinimum(d.balance, d.aprPct) : 0;
  return {
    layers: payoff.lines.map((line) => ({
      debt: line.debt, color: colors.get(line.debt.id) ?? catColor(0),
      balances: byId.get(line.debt.id) ?? [line.debt.balance], paidOff: line.payoffMonth, interest: line.interest,
    })),
    unset: live.filter((d) => !hasTerms(d)).sort((a, b) => b.balance - a.balance),
    idle: data.debts.filter((d) => !d.archived && !(d.balance > 0.005)).sort((a, b) => a.name.localeCompare(b.name)),
    payoff,
    minimumsOnly: DebtMath.payoff(withTerms, strategy, 0),
    monthly: withTerms.length ? minimums + Math.max(0, extra) : 0,
    minimums,
    owed: data.debtTotal,
    planned: withTerms.reduce((n, d) => n + d.balance, 0),
    colors,
  };
}

/**
 * How many months the payoff is drawn across: out to where minimums alone would end, within reason. Take it
 * from the plan as saved, so the debt-free date is seen to move while an extra payment is tried out.
 */
export function payoffDomain(kept: DebtPlan): number {
  const mine = kept.payoff.months, only = kept.minimumsOnly.months;
  if (mine === undefined) return 120;
  const reach = only !== undefined ? Math.min(only, Math.max(24, Math.ceil(mine * 2.5))) : Math.ceil(mine * 1.5);
  return Math.min(480, Math.max(reach, mine) + Math.max(1, Math.round(reach * 0.04)));
}

/**
 * How far the extra payment's control reaches and the step it moves in: about a year's worth of what's
 * owed, a month. Taken from what's saved so it doesn't shift while it is being moved.
 */
export function extraReach(planned: number, saved: number): { max: number; step: number } {
  const max = Math.max(500, Math.ceil(Math.min(5000, planned / 12) / 100) * 100, Math.ceil((saved * 1.5) / 100) * 100);
  return { max, step: max <= 1000 ? 10 : max <= 2500 ? 25 : 50 };
}

/** What a month's interest comes to on a debt: a minimum at or under it never pays the debt down. */
export const monthlyInterest = (balance: number, aprPct: number): number => (balance * aprPct) / 100 / 12;
