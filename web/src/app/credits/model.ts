// What the Card credits area draws: each benefit as a track of its periods across the year, with the
// credits that counted toward each one.

import { useEffect, useState } from '@ledger/view';
import {
  CreditReset, LocalDate, MonthKey,
  type CardCreditBenefit, type CardCreditDashboard, type CardCreditEntry, type CardCreditPeriod, type CardCreditUsage,
} from '../../core/index.ts';
import { catColor, monthName, shortDate, symbolIcon } from '../month.ts';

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

/** "Mar" for 3 */
export const shortMonth = (month: number): string => monthName(new MonthKey(2000, month)).slice(0, 3);
/** "Mar 15, 2027" */
export const fullDate = (d: LocalDate): string => `${shortDate(d)}, ${d.year}`;
/** A date written like the rest of the area; the year only when it isn't this one. */
export const when = (d: LocalDate, today: LocalDate): string => (d.year === today.year ? shortDate(d) : fullDate(d));
/** "Oct 1 to Dec 31" */
export const periodLabel = (p: CardCreditPeriod): string => `${shortDate(p.start)} to ${shortDate(p.end)}`;

const EVERY: Record<CreditReset, string> = { monthly: 'a month', quarterly: 'a quarter', semiannual: 'a half-year', annual: 'a year' };
/** "a month", "a quarter", "a half-year", "a year". */
export const every = (reset: CreditReset): string => EVERY[reset];

/** The benefits carry Apple symbol names; a few have no match in the shared table. */
const ICONS: Record<string, string> = { 'play.rectangle': 'smart_display', 'bed.double': 'hotel', 'person.crop.rectangle': 'badge' };
export const benefitIcon = (b: CardCreditBenefit): string => ICONS[b.symbol] ?? symbolIcon(b.symbol);

/** Where a date sits on a year drawn as twelve equal months, 0…1. `end` puts it at the end of that day. */
export function yearX(d: LocalDate, end = false): number {
  return (d.month - 1 + (d.day - (end ? 0 : 1)) / LocalDate.daysIn(d.year, d.month)) / 12;
}

/** One credit as it lands in a period: where across the period (0…1), and how full the allowance is after it (0…1). */
export interface Step {
  entry: CardCreditEntry;
  x: number;
  level: number;
}

/** One period of a benefit: a month, a quarter, a half or the year. */
export interface PeriodCell {
  key: string;
  period: CardCreditPeriod;
  /** Where it sits on the year, 0…1. */
  from: number;
  to: number;
  state: 'past' | 'now' | 'ahead';
  /** The credits that counted toward it, oldest first. */
  entries: CardCreditEntry[];
  /** What they add up to (never below zero). */
  used: number;
  /** How full that leaves the allowance, 0…1. */
  level: number;
  steps: Step[];
  /** One of them is dated by when the credit posted, not by its purchase. */
  estimated: boolean;
  /** More was recorded than the preset allows. */
  over: boolean;
}

/** A benefit across the year. */
export interface Track {
  usage: CardCreditUsage;
  color: string;
  icon: string;
  cells: PeriodCell[];
  /** The period running now. */
  now: PeriodCell | undefined;
  /** Unused in it; undefined for a benefit the card's statement can't measure. */
  left: number | undefined;
  /** How much of the period running now is gone, 0…1. */
  gone: number;
  daysLeft: number;
}

function cellsOf(usage: CardCreditUsage, today: LocalDate): PeriodCell[] {
  const { benefit } = usage;
  if (!benefit.reset) return [];
  const span = CreditReset.months(benefit.reset);
  const out: PeriodCell[] = [];
  for (let month = 1; month <= 12; month += span) {
    const period = benefit.period(new LocalDate(today.year, month, 1));
    if (!period) continue;
    const from = yearX(period.start), to = yearX(period.end, true);
    const entries = usage.entries.filter((e) => period.contains(e.benefitDate)).sort((a, b) => LocalDate.compare(a.benefitDate, b.benefitDate) || a.id.localeCompare(b.id));
    let total = 0;
    const steps = entries.map((entry) => {
      total += entry.amount;
      return { entry, x: Math.min(1, Math.max(0, (yearX(entry.benefitDate) - from) / (to - from))), level: period.limit > 0 ? Math.min(1, Math.max(0, total / period.limit)) : 0 };
    });
    const used = Math.max(0, total);
    out.push({
      key: `${benefit.id}:${month}`, period, from, to, entries, used, steps,
      state: period.contains(today) ? 'now' : period.end.isBefore(today) ? 'past' : 'ahead',
      level: period.limit > 0 ? Math.min(1, used / period.limit) : 0,
      estimated: entries.some((e) => e.usesPostingDate),
      over: used > period.limit + 0.005,
    });
  }
  return out;
}

/**
 * The benefits that reset, soonest reset first. Periods nest (a month ends no later than its quarter, a
 * quarter no later than its half), so benefits on the same schedule stay together and the tracks read month,
 * quarter, half, year; within a schedule, the most unused leads. Benefits the statement can't measure (Uber
 * Cash) come last.
 */
export function tracksOf(dashboard: CardCreditDashboard, today: LocalDate): Track[] {
  const tracks = dashboard.usages.filter((u) => u.period).map((usage): Track => {
    const cells = cellsOf(usage, today);
    const period = usage.period!;
    const length = period.start.days(period.resetsOn);
    return {
      usage, cells,
      color: catColor(dashboard.usages.indexOf(usage)),
      icon: benefitIcon(usage.benefit),
      now: cells.find((c) => c.state === 'now'),
      left: usage.remaining,
      gone: length > 0 ? Math.min(1, period.start.days(today) / length) : 0,
      daysLeft: today.days(period.resetsOn),
    };
  });
  return tracks.sort((a, b) =>
    (a.usage.benefit.automatic ? 0 : 1) - (b.usage.benefit.automatic ? 0 : 1)
    || LocalDate.compare(a.usage.period!.end, b.usage.period!.end)
    || CreditReset.months(a.usage.benefit.reset!) - CreditReset.months(b.usage.benefit.reset!)
    || (b.left ?? 0) - (a.left ?? 0)
    || b.usage.period!.limit - a.usage.period!.limit);
}

/** What's unused, grouped by the day it resets, soonest first. */
export interface ResetGroup {
  resetsOn: LocalDate;
  daysLeft: number;
  total: number;
  tracks: Track[];
}

export function resetGroups(tracks: Track[]): ResetGroup[] {
  const groups: ResetGroup[] = [];
  for (const t of tracks) {
    if (!(t.left !== undefined && t.left > 0.005)) continue;
    const resetsOn = t.usage.period!.resetsOn;
    let group = groups.find((g) => g.resetsOn.equals(resetsOn));
    if (!group) groups.push(group = { resetsOn, daysLeft: t.daysLeft, total: 0, tracks: [] });
    group.total += t.left;
    group.tracks.push(t);
  }
  return groups.sort((a, b) => LocalDate.compare(a.resetsOn, b.resetsOn));
}

const ACCOUNT_KEY = 'ledger.credits.account';

/** The card account last looked at, when there is more than one Platinum card. */
export function rememberedAccount(): string {
  try {
    return localStorage.getItem(ACCOUNT_KEY) ?? '';
  } catch {
    return '';
  }
}

export function rememberAccount(name: string): void {
  try {
    localStorage.setItem(ACCOUNT_KEY, name);
  } catch {
    // Private browsing: the choice lasts for this page only.
  }
}
