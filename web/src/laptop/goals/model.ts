// What the laptop Goals area draws beyond `app/goals/model.ts`: money on its way into a goal, the plan's
// deposits month by month, and the times the debt payoff is drawn at. The pour's arithmetic and the payoff's
// reach are written inside the desk components (`PourPanel`, `Goals`, `DebtsHalf` in `app/goals/Goals.tsx`),
// so the same steps are written out here as functions; the numbers are the same.

import { extraReach as reachOf, goalView, pourOutcome, shortMonth, type DebtPlan, type GoalView } from '../../app/goals/model.ts';
import type { LocalDate } from '../../core/index.ts';

// How far the payoff is drawn is the shared model's.
export { payoffDomain } from '../../app/goals/model.ts';

/** Money on its way into a goal (or out of it, when negative) that hasn't been confirmed yet. */
export interface Pour {
  id: string;
  amount: number;
  /** Started by a press rather than a drag: the amount is about to be typed. */
  typed?: boolean;
}

const STEPS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
/** The smallest amount a drag can tell apart: about five pixels of the scale, rounded to a familiar step. */
export const stepFor = (perPx: number): number => STEPS.find((s) => s >= perPx * 5) ?? STEPS[STEPS.length - 1];

/**
 * A goal as it would stand with a pour in it. The months it still needs are counted at what a month already
 * puts in, so a pour is seen to bring the finish nearer rather than to shrink every month.
 */
export function poured(v: GoalView, pour: Pour | null, today: LocalDate): GoalView {
  if (!pour || pour.id !== v.goal.id) return v;
  const e = pourEffect(v, pour, today);
  const next = goalView(v.goal.copy({ saved: e.saved }), today);
  return e.pace !== undefined && e.doneIn !== undefined && !next.funded ? { ...next, monthly: e.pace, months: e.doneIn } : next;
}

export interface PourEffect {
  /** The amount, never taking out more than is saved. */
  amount: number;
  out: boolean;
  moved: boolean;
  /** Where it takes the goal. */
  saved: number;
  toGo: number;
  /** What a month already puts in. */
  pace: number | undefined;
  /** When it's done if a month keeps putting that in, and how many months sooner that is. */
  doneIn: number | undefined;
  sooner: number;
  /** What a month has to put in to keep the date instead. */
  keepDate: number | undefined;
}

/**
 * What a pour does to its goal's finish. Keep paying what a month already has to and the goal finishes
 * sooner; keep the date and each month has to put in less.
 */
export function pourEffect(v: GoalView, pour: Pour, today: LocalDate): PourEffect {
  // The arithmetic is the shared model's; this adds what the laptop's keys need to know about the pour.
  const o = pourOutcome(v, pour.amount, today);
  return {
    amount: o.amount,
    // Taking out: a negative amount, or the zero that "Take out" leaves before anything is typed (kept as -0).
    out: o.amount < 0 || Object.is(pour.amount, -0),
    moved: Math.abs(o.amount) > 0.005,
    saved: o.after.saved, toGo: o.toGo, pace: o.pace, doneIn: o.monthsAtPace, sooner: o.sooner, keepDate: o.keepDate,
  };
}

/** How many of a goal's monthly deposits the plan has made by `month` months from now. */
export const putInBy = (v: GoalView, month: number): number =>
  v.funded || v.monthly === undefined || v.months === undefined ? 0 : Math.min(v.toGo, v.monthly * Math.min(month, v.months));

/** A stretch of the months ahead: one month, or one calendar year when the plan runs long. */
export interface Stretch {
  id: string;
  label: string;
  /** Months from today at its end. */
  end: number;
  /** What each goal gets in it. */
  parts: { goal: string; color: string; name: string; amount: number }[];
  total: number;
}

export interface Ahead {
  stretches: Stretch[];
  /** Everything the dated goals still need. */
  total: number;
  /** What the goals without a date still need: no month is asked for it. */
  undated: number;
  /** What the first month has to put in. */
  monthly: number;
  /** Months until the last date. */
  months: number;
}

/**
 * The money still to put in, laid out in the order the plan puts it in: every dated goal gets the same
 * amount each month until its date. Month `i` is `i` months from today; a goal due in `m` months gets its
 * last deposit in month `m`.
 */
export function ahead(views: GoalView[], today: LocalDate): Ahead {
  const dated = views.filter((v) => !v.funded && v.monthly !== undefined && v.months !== undefined && v.monthly > 0.005);
  const months = Math.max(0, ...dated.map((v) => v.months!));
  const byYear = months > 24;
  const stretches: Stretch[] = [];
  for (let i = 1; i <= months; i++) {
    const date = today.adding({ months: i });
    const id = byYear ? String(date.year) : `${date.year}-${date.month}`;
    let s = stretches[stretches.length - 1];
    if (!s || s.id !== id) {
      s = { id, label: byYear ? String(date.year) : shortMonth(date.month), end: i, parts: [], total: 0 };
      stretches.push(s);
    }
    s.end = i;
    for (const v of dated) {
      // The last deposit is whatever is still missing.
      const amount = i > v.months! ? 0 : Math.min(v.monthly!, v.toGo - v.monthly! * (i - 1));
      if (amount <= 0.005) continue;
      const part = s.parts.find((p) => p.goal === v.goal.id);
      if (part) part.amount += amount;
      else s.parts.push({ goal: v.goal.id, color: v.color, name: v.goal.name, amount });
      s.total += amount;
    }
  }
  return {
    stretches, months,
    total: dated.reduce((n, v) => n + v.toGo, 0),
    undated: views.reduce((n, v) => n + (!v.funded && v.monthly === undefined ? v.toGo : 0), 0),
    monthly: dated.reduce((n, v) => n + v.monthly!, 0),
  };
}

/* ------------------------------------------------------------------------------------------------ debts */

/** How far the extra payment can be pulled, from the plan as saved so it doesn't shift under the hand (the shared model's reach). */
export const extraReach = (kept: DebtPlan, saved: number): { max: number; step: number } => reachOf(kept.planned, saved);

/** A time the payoff is drawn at. */
export interface PayoffStep {
  /** Months from today. */
  month: number;
  label: string;
}

const SPANS = [1, 2, 3, 6, 12, 24, 36, 60, 120];

/** Today, then even steps on calendar boundaries out to `domain`, in at most `rows` rows. */
export function payoffSteps(domain: number, rows: number, today: LocalDate): PayoffStep[] {
  const span = SPANS.find((s) => Math.ceil(domain / s) <= Math.max(2, rows - 1)) ?? SPANS[SPANS.length - 1];
  const start = today.year * 12 + today.month - 1;
  const out: PayoffStep[] = [{ month: 0, label: 'Today' }];
  for (let m = 1; m <= domain + span - 1 && out.length < rows; m++) {
    const index = start + m;
    if (index % span !== 0) continue;
    const year = Math.floor(index / 12), month = (index % 12) + 1;
    out.push({ month: m, label: span >= 12 ? String(year) : month === 1 || out.length === 1 ? `${shortMonth(month)} ${year}` : shortMonth(month) });
  }
  return out;
}

/** What's owed on one debt of the plan at a month. */
export const owedAt = (balances: number[], month: number): number => (month < balances.length ? balances[month] : 0);

/** "16 years 8 months", "8 months". */
export function span(months: number): string {
  const y = Math.floor(months / 12), m = months % 12;
  const years = y ? `${y} ${y === 1 ? 'year' : 'years'}` : '', rest = m ? `${m} ${m === 1 ? 'month' : 'months'}` : '';
  return [years, rest].filter(Boolean).join(' ') || '0 months';
}

/** A debt's name without what a bank adds to it: the brand said twice, and the card's last digits. */
export function shortName(name: string): string {
  const words = name.replace(/\s*(••|\*\*)\d+/g, '').trim().split(/\s+/);
  if (words.length > 1 && words[0].toLowerCase() === words[1].toLowerCase()) words.shift();
  return words.join(' ') || name;
}
/** The card's last digits, when the bank put them in the name: "••0042". */
export const mask = (name: string): string | undefined => /••\d+/.exec(name)?.[0];
