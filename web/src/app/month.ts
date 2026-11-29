// One month, worked out once for every tile that shows it; and the sentences worth saying about it.

import type { Deposit } from '../charts/strata.tsx';
import {
  BudgetMath, BudgetPace, LocalDate, MonthKey,
  type CardCreditDashboard, type Category, type CategoryMonth, type LedgerData, type MonthSummary, type Transaction,
} from '../core/index.ts';
import { dollars } from '../ui/format.ts';
import type { Section } from './router.ts';

export interface MonthModel {
  /** The records the month is worked out from: everything but what's paid straight from pay (see `fixed`). */
  data: LedgerData;
  today: LocalDate;
  month: MonthKey;
  summary: MonthSummary;
  pace: BudgetPace;
  /** Fixed monthly amounts paid straight from pay, which the month leaves out on every side. */
  fixed: { total: number; names: string[] };
  /** Budget groups with a budget or spending: budgeted ones first, biggest spending first. */
  rows: CategoryMonth[];
  /** The month's counted transactions, newest first. */
  transactions: Transaction[];
  earned: number;
  expectedIncome: number;
  /** The twelve months ending with this one, oldest first. */
  year: MonthSummary[];
}

/**
 * A fixed monthly amount paid straight from pay (a set-aside, such as $3,000 to his parents) never reaches
 * the bank: it is neither income that arrived nor spending you can steer. So the month views leave it out
 * on every side: it comes off the budget, the spending and the expected income alike.
 */
const nets = new WeakMap<LedgerData, { shown: LedgerData; fixed: Category[] }>();
function withoutFixed(data: LedgerData): { shown: LedgerData; fixed: Category[] } {
  let hit = nets.get(data);
  if (!hit) {
    const fixed = data.allCategories.filter((c) => !c.archived && (c.setAsideMonthly ?? 0) > 0);
    let shown = data;
    if (fixed.length) {
      const ids = new Set(fixed.map((c) => c.id));
      const clear = (c: Category) => (ids.has(c.id) ? c.copy({ setAsideMonthly: undefined, setAsideSince: undefined }) : c);
      shown = data.copy();
      shown.categories = shown.categories.map(clear);
      shown.subcategories = shown.subcategories.map(clear);
      shown.transactions = shown.transactions.filter((t) => !(t.kind === 'expense' && t.categoryId !== undefined && ids.has(t.categoryId)));
    }
    hit = { shown, fixed };
    nets.set(data, hit);
  }
  return hit;
}

/** A month's summary with the fixed amounts taken off the budget and the expected income. */
function netSummary(shown: LedgerData, fixed: Category[], month: MonthKey, today: LocalDate): { summary: MonthSummary; total: number; names: string[] } {
  const summary = BudgetMath.summary(shown, month, today);
  let total = 0;
  const names: string[] = [];
  for (const c of fixed) {
    const since = c.setAsideSince !== undefined ? MonthKey.parse(c.setAsideSince) : undefined;
    if (since && month.isBefore(since)) continue;
    const planned = c.setAsideMonthly ?? 0;
    const row = summary.categories.find((r) => r.id === (shown.group(c.id)?.id ?? ''));
    const off = row ? Math.min(row.budget, planned) : 0;
    if (row) row.budget -= off;
    summary.budgeted -= off;
    total += planned;
    names.push(c.name);
  }
  summary.expectedTakeHome -= total;
  return { summary, total, names };
}

/** One month of how it actually went against what the plan expected, net of what's paid straight from pay. */
export interface TrackMonth {
  month: MonthKey;
  /** 1 for a finished month; for the month in progress, the part of it that's gone. */
  share: number;
  income: number;
  /** What the plan expected to arrive (for the month in progress: by today, at an even rate). */
  plannedIncome: number;
  spent: number;
  budget: number;
  /** Fixed amounts paid from pay that month; left out of every figure above. */
  fixed: number;
}

/**
 * The last `months` finished months and the one in progress: what came in and went out against what the
 * plan expected. Starts at the first month the plan has income for.
 */
export function trackRecord(real: LedgerData, today: LocalDate = LocalDate.today(), months = 12): TrackMonth[] {
  const { shown, fixed } = withoutFixed(real);
  const thisMonth = today.monthKey;
  const out: TrackMonth[] = [];
  for (let back = months; back >= 0; back--) {
    const month = thisMonth.adding({ months: -back });
    const { summary, total } = netSummary(shown, fixed, month, today);
    const empty = summary.expectedTakeHome + total < 0.5 || (summary.income < 0.5 && Math.abs(summary.spent) < 0.5);
    if (!out.length && back > 0 && empty) continue;
    const share = back === 0 ? today.day / month.dayCount : 1;
    out.push({ month, share, income: summary.income, plannedIncome: summary.expectedTakeHome * share, spent: summary.spent, budget: summary.budgeted * share, fixed: total });
  }
  return out;
}

export function monthModel(real: LedgerData, month: MonthKey, today: LocalDate = LocalDate.today()): MonthModel {
  const { shown: data, fixed } = withoutFixed(real);
  const { summary, total, names } = netSummary(data, fixed, month, today);
  const rows = summary.categories
    .filter((c) => c.budget > 0.5 || Math.abs(c.spent) > 0.005)
    .sort((a, b) => (a.budget > 0.5 ? 0 : 1) - (b.budget > 0.5 ? 0 : 1) || b.spent - a.spent);
  const transactions = data.transactions.filter((t) => t.counts && month.contains(t.date));
  const year: MonthSummary[] = [];
  for (let back = 11; back >= 1; back--) year.push(netSummary(data, fixed, month.adding({ months: -back }), today).summary);
  year.push(summary);
  return {
    data, today, month, summary,
    pace: new BudgetPace(data, summary, today),
    fixed: { total, names },
    rows, transactions,
    earned: transactions.reduce((n, t) => n + data.income(t), 0),
    expectedIncome: Math.max(0, data.takeHome(month) - total),
    year,
  };
}

/** Spending so far in a month, cumulative by day; index 0 is what counts before the 1st. */
export function cumulative(data: LedgerData, month: MonthKey, spent: number, through: number): number[] {
  const days = month.dayCount;
  const byDay = new Array<number>(days + 1).fill(0);
  let variable = 0;
  for (const t of data.transactions) {
    if (!t.counts || !month.contains(t.date) || !data.isSpending(t)) continue;
    const amount = data.spending(t);
    byDay[Math.min(days, Math.max(1, t.date.day))] += amount;
    variable += amount;
  }
  let running = spent - variable;
  const out = [running];
  for (let d = 1; d <= Math.min(through, days); d++) {
    running += byDay[d];
    out.push(running);
  }
  return out;
}

export interface PaceSeries {
  days: number;
  /** The last day with data (today, or the month's last day once it's over). */
  last: number;
  spent: number[];
  plan: number[];
  before: number[];
  forecast: number | undefined;
}

export function paceSeries(m: MonthModel): PaceSeries {
  const days = m.month.dayCount;
  const thisMonth = m.today.monthKey;
  const last = m.month.equals(thisMonth) ? m.today.day : m.month.isBefore(thisMonth) ? days : 0;
  const previous = m.month.adding({ months: -1 });
  return {
    days, last,
    spent: cumulative(m.data, m.month, m.summary.spent, last),
    plan: m.pace.expectedByDay.length === days + 1 ? m.pace.expectedByDay : [0, m.pace.budgeted],
    before: cumulative(m.data, previous, BudgetMath.summary(m.data, previous, m.today).spent, previous.dayCount).slice(0, days + 1),
    forecast: last < days ? m.pace.projected : undefined,
  };
}

/**
 * Every purchase that added to the month's spending, in date order, for the layered chart. A refund comes
 * off what its group has deposited so far.
 */
export function deposits(m: MonthModel): Deposit[] {
  const { data } = m;
  const out: Deposit[] = [];
  const color = (group: Category | undefined) => (group ? catColor(group.color) : 'var(--ink-3)');
  const spending = m.transactions
    .filter((t) => data.isSpending(t))
    .sort((a, b) => LocalDate.compare(a.date, b.date) || data.spending(b) - data.spending(a));
  for (const t of spending) {
    const amount = data.spending(t), group = data.group(t.categoryId);
    if (amount > 0.005) {
      out.push({
        id: t.id, group: group?.id ?? '', color: color(group), day: Math.min(m.month.dayCount, Math.max(1, t.date.day)), amount,
        label: t.payee || data.category(t.categoryId)?.name || 'Purchase', detail: data.path(t.categoryId) ?? 'Unsorted',
      });
    } else if (amount < -0.005) {
      let owed = -amount;
      for (let i = out.length - 1; i >= 0 && owed > 0.005; i--) {
        if (out[i].group !== (group?.id ?? '')) continue;
        const take = Math.min(out[i].amount, owed);
        out[i].amount -= take;
        owed -= take;
      }
    }
  }
  return out.filter((d) => d.amount > 0.005);
}

/**
 * One budget group's pace through the month, from when its spending usually lands: what its budget expects
 * by the end of each day, where it is headed, and what it has usually spent by today.
 */
export interface GroupPace {
  /** Its budget spread the way the group usually spends it (index 0..days). */
  expected: number[] | undefined;
  /** Where it's headed by the end of each day still ahead (index 0..days); only while the month is running. */
  forecast: number[] | undefined;
  /** The part of its month usually spent by today (0…1). */
  share: number | undefined;
  /** What it has usually spent by today, and what it usually ends the month at. */
  usualNow: number | undefined;
  usualEnd: number | undefined;
  /** Month-end spending: what's spent plus what usually follows. */
  headed: number | undefined;
}

export function groupPace(m: MonthModel, row: CategoryMonth): GroupPace {
  const timing = m.pace.byGroup.get(row.id);
  const days = m.month.dayCount;
  if (!timing || timing.usual.length !== days + 1) return { expected: undefined, forecast: undefined, share: undefined, usualNow: undefined, usualEnd: undefined, headed: undefined };
  const thisMonth = m.today.monthKey;
  const running = m.month.equals(thisMonth) && m.today.day < days;
  const day = m.month.equals(thisMonth) ? Math.min(days, m.today.day) : m.month.isBefore(thisMonth) ? days : 0;
  const headed = running ? row.spent + timing.follows[day] : undefined;
  return {
    expected: timing.share && row.budget > 0.5 ? timing.share.map((s) => s * row.budget) : undefined,
    forecast: running ? timing.follows.map((v, d) => (d <= day ? row.spent : row.spent + timing.follows[day] - v)) : undefined,
    share: timing.share?.[day],
    usualNow: timing.usual[day],
    usualEnd: timing.usual[days],
    headed,
  };
}

/** Where spending is headed by the end of each day still ahead, following how the months usually unfold. */
export function forecastByDay(m: MonthModel, s: PaceSeries): number[] | undefined {
  if (s.forecast == null || s.last >= s.days) return undefined;
  const now = s.spent[s.last] ?? m.summary.spent;
  const usual = m.pace.expectedByDay.length === s.days + 1 ? m.pace.expectedByDay : undefined;
  const span = usual ? usual[s.days] - usual[s.last] : 0;
  const out = new Array<number>(s.days + 1).fill(now);
  for (let d = s.last + 1; d <= s.days; d++) {
    const share = usual && span > 0.5 ? (usual[d] - usual[s.last]) / span : (d - s.last) / (s.days - s.last);
    out[d] = now + (s.forecast - now) * Math.min(1, Math.max(0, share));
  }
  return out;
}

/** One thing worth knowing about the month, in a sentence. */
export interface Insight {
  id: string;
  icon: string;
  tone: string;
  title: string;
  detail?: string;
  /** Picking it concentrates the page on this budget group. */
  group?: string;
  /** Or it leads to this area. */
  section?: Section;
}

export function insights(m: MonthModel, credits: CardCreditDashboard | undefined): Insight[] {
  const out: Insight[] = [];
  const { pace: p, data } = m;
  const name = monthName(m.month);
  const current = m.month.equals(m.today.monthKey);
  const basis = p.usesHistory ? 'Going by how your months usually unfold' : 'At this rate';
  if (p.projected != null) {
    const diff = p.projected - p.budgeted;
    const daysLeft = Math.max(1, m.month.dayCount - m.today.day);
    out.push(diff > 0.5
      ? { id: 'pace', icon: 'local_fire_department', tone: 'var(--amber)', title: `On course to overspend by ${dollars(diff)}`,
          detail: `${basis}, ${name} ends at ${dollars(p.projected)}. ${dollars(diff / daysLeft)} less a day gets back to budget.` }
      : { id: 'pace', icon: 'verified', tone: 'var(--mint)', title: `On course to finish ${dollars(-diff)} under budget`,
          detail: `${basis}, ${name} ends at ${dollars(p.projected)} of ${dollars(p.budgeted)}.` });
  }
  const past = m.year.slice(0, -1);
  if (current && past.length >= 3 && p.fraction > 0) {
    const deltas: { row: CategoryMonth; delta: number; usual: number }[] = [];
    for (const row of m.rows) {
      // By now, going by when this group's spending usually lands (a loan paid on the 5th and 10th is all
      // in by the 11th), not by an even share of the month.
      const timing = p.byGroup.get(row.id);
      const history = past.map((s) => s.categories.find((c) => c.id === row.id)?.spent).filter((v): v is number => v != null);
      if (!history.length) continue;
      const usual = history.reduce((a, b) => a + b, 0) / history.length;
      const byNow = timing ? timing.usual[Math.min(m.today.day, timing.usual.length - 1)] : usual * p.fraction;
      if (usual > 20) deltas.push({ row, delta: row.spent - byNow, usual: byNow });
    }
    const hot = deltas.reduce<typeof deltas[number] | undefined>((best, d) => (!best || d.delta > best.delta ? d : best), undefined);
    if (hot && hot.delta > 25) {
      out.push({ id: 'hot', icon: 'north_east', tone: catColor(hot.row.category.color), title: `${hot.row.category.name} is ${dollars(hot.delta)} above its usual`,
        detail: `${dollars(hot.row.spent)} so far. A usual month has spent ${dollars(hot.usual)} by now.`, group: hot.row.id });
    }
    const cool = deltas.reduce<typeof deltas[number] | undefined>((best, d) => (!best || d.delta < best.delta ? d : best), undefined);
    if (cool && cool.delta < -25) {
      out.push({ id: 'cool', icon: 'south_east', tone: 'var(--mint)', title: `${cool.row.category.name} is ${dollars(-cool.delta)} below its usual`,
        detail: `${dollars(cool.row.spent)} so far. A usual month has spent ${dollars(cool.usual)} by now.`, group: cool.row.id });
    }
  }
  const spending = m.transactions.filter((t) => data.isSpending(t) && data.spending(t) > 0);
  const merchants = new Map<string, { total: number; count: number }>();
  for (const t of spending) {
    if (!t.payee) continue;
    const entry = merchants.get(t.payee) ?? { total: 0, count: 0 };
    entry.total += data.spending(t);
    entry.count += 1;
    merchants.set(t.payee, entry);
  }
  const top = [...merchants].filter(([, v]) => v.count >= 2).sort((a, b) => b[1].total - a[1].total)[0];
  if (top) {
    out.push({ id: 'merchant', icon: 'shopping_bag', tone: 'var(--c0)', title: `${top[0]} leads your spending`,
      detail: `${top[1].count} purchases, ${dollars(top[1].total)} in ${name}.` });
  }
  const big = spending.reduce<Transaction | undefined>((best, t) => (!best || data.spending(t) > data.spending(best) ? t : best), undefined);
  if (big) {
    out.push({ id: 'biggest', icon: 'credit_card', tone: 'var(--c4)', title: `Biggest purchase: ${dollars(data.spending(big))}`,
      detail: `${big.payee || 'A purchase'} on ${shortDate(big.date)}.`, group: data.group(big.categoryId)?.id });
  }
  if (current && m.today.day > 1) {
    const spentDays = new Set(spending.map((t) => t.date.day));
    let quiet = 0;
    for (let d = 1; d <= m.today.day; d++) if (!spentDays.has(d)) quiet += 1;
    if (quiet > 0) {
      out.push({ id: 'quiet', icon: 'eco', tone: 'var(--mint)', title: `${quiet} no-spend day${quiet === 1 ? '' : 's'} so far`,
        detail: `Out of ${m.today.day} days in ${name}.` });
    }
  }
  const soon = credits?.usages
    .filter((u) => u.benefit.automatic && (u.remaining ?? 0) > 0.5 && u.period && m.today.days(u.period.end) <= 21)
    .sort((a, b) => LocalDate.compare(a.period!.end, b.period!.end))[0];
  if (soon?.period) {
    out.push({ id: 'credit', icon: 'redeem', tone: 'var(--iris)', title: `${dollars(soon.remaining ?? 0)} of ${soon.benefit.title} is unused`,
      detail: `It resets ${shortDate(soon.period.resetsOn)}.`, section: 'credits' });
  }
  const review = data.transactions.filter((t) => t.needsReview).length;
  if (review > 0) {
    out.push({ id: 'review', icon: 'checklist', tone: 'var(--amber)', title: `${review} transaction${review === 1 ? ' needs' : 's need'} a category`, section: 'review' });
  }
  return out;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "November" */
export const monthName = (m: MonthKey): string => MONTHS[m.month - 1];
/** "November 2026" */
export const monthTitle = (m: MonthKey): string => `${MONTHS[m.month - 1]} ${m.year}`;
/** "Nov 5" */
export const shortDate = (d: LocalDate): string => `${MONTHS[d.month - 1].slice(0, 3)} ${d.day}`;

/** "Today", "Yesterday", "Tomorrow", or "Mon, Nov 10". */
export function relativeDate(d: LocalDate, today: LocalDate = LocalDate.today()): string {
  const days = today.days(d);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][((d.epochDay % 7) + 11) % 7];
  return `${weekday}, ${shortDate(d)}`;
}

/** The color of a category, goal or account, by its stored index. */
export const catColor = (index: number): string => `var(--c${((index % 12) + 12) % 12})`;

export const BUCKET_COLOR = { cash: 'var(--c5)', invested: 'var(--c0)', retirement: 'var(--c6)', property: 'var(--c2)' } as const;
export const BUCKET_LABEL = { cash: 'Cash', invested: 'Invested', retirement: 'Retirement', property: 'Property' } as const;

/** Records carry Apple symbol names; the web draws Material Symbols. */
const ICONS: Record<string, string> = {
  house: 'home', cart: 'shopping_cart', 'fork.knife': 'restaurant', 'cup.and.saucer': 'local_cafe', car: 'directions_car',
  fuelpump: 'local_gas_station', tram: 'tram', bolt: 'bolt', drop: 'water_drop', wifi: 'wifi', phone: 'call', heart: 'favorite',
  'cross.case': 'medical_services', pills: 'medication', 'figure.run': 'directions_run', bag: 'shopping_bag', tshirt: 'apparel',
  gift: 'redeem', popcorn: 'movie', gamecontroller: 'sports_esports', 'music.note': 'music_note', book: 'menu_book',
  graduationcap: 'school', airplane: 'flight', suitcase: 'luggage', 'beach.umbrella': 'beach_access', pawprint: 'pets', leaf: 'eco',
  'wrench.and.screwdriver': 'build', hammer: 'construction', creditcard: 'credit_card', banknote: 'payments',
  'dollarsign.circle': 'paid', 'chart.line.uptrend.xyaxis': 'trending_up', 'building.columns': 'account_balance',
  briefcase: 'work', 'person.2': 'group', 'figure.and.child.holdinghands': 'family_restroom', stroller: 'child_friendly',
  sparkles: 'auto_awesome', star: 'star', shield: 'shield', umbrella: 'umbrella', tag: 'sell', 'ellipsis.circle': 'more_horiz',
  questionmark: 'help', 'arrow.down.left': 'south_west',
};
export const symbolIcon = (symbol: string | undefined): string => ICONS[symbol ?? ''] ?? 'sell';
