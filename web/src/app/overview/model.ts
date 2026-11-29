// The Overview's holdings and long view, worked out once for every design that draws them: the 4K screens
// (Holdings.tsx, LongView.tsx), the phone (phone/overview/) and, once it is folded in, the laptop. Nothing
// here draws anything.

import { scaleLinear } from '@ledger/scale';
import { useEffect, useState } from '@ledger/view';
import { LocalDate, Projection, Scenario, type LedgerData, type ProjectionResult } from '../../core/index.ts';
import { api } from '../../data/api.ts';
import { share } from '../../ui/format.ts';
import { monthName, trackRecord } from '../month.ts';

/* ------------------------------------------------------------------------------------------------------ */
/* Holdings and their 2030 targets                                                                          */

export interface Investments {
  connected: boolean;
  portfolio?: {
    asOf: string;
    positions: { symbol: string; name: string; value?: number; price?: number; profile?: { sector?: string }; bet?: { label?: string } }[];
    analytics?: { lookThrough?: { exposures: { symbol: string; name?: string; directValue?: number; fundValue?: number; sector?: string | null; bet?: string | null }[] } };
  };
  reports: { symbol: string; name: string; bearTarget?: number; baseTarget?: number; bullTarget?: number; currentPrice?: number; isStale: boolean }[];
}

/** One security you own: directly, through SPYG, or both. */
export interface Item {
  symbol: string;
  name: string;
  direct: number;
  fund: number;
  sector: string;
  bet: string;
  price?: number;
  bear?: number;
  base?: number;
  bull?: number;
  stale: boolean;
}

/** A row of the table: one security, or everything in a sector or a bet. */
export interface Line {
  key: string;
  title: string;
  sub: string;
  direct: number;
  fund: number;
  /** How much of it has research, and what that part would be worth in each 2030 case. */
  covered: number;
  bear: number;
  base: number;
  bull: number;
  /** A single security, when the row is one. */
  one?: Item;
  members: Item[];
  stale: boolean;
}

export type View = 'security' | 'sector' | 'bet';

export const FUND = 'SPYG';
export const MEMBERS_SHOWN = 8;

/** Where a multiple of today's price sits on the range track: a quarter at the left, four times at the right, today in the middle. */
export const at = (multiple: number): number => (Math.log2(Math.min(4, Math.max(0.25, multiple))) + 2) / 4;
export const TICKS = [{ m: 0.5, label: 'half' }, { m: 1, label: "today's price" }, { m: 2, label: 'double' }];

/** Yearly growth that takes `multiple` of today's price by the end of 2030. */
export function perYear(multiple: number | undefined): number | undefined {
  if (!multiple || multiple <= 0) return undefined;
  const years = (Date.UTC(2031, 0, 1) - Date.now()) / (365.25 * 86_400_000);
  return years > 0.05 ? Math.pow(multiple, 1 / years) - 1 : undefined;
}

export const worth = (i: Item) => i.direct + i.fund;
export const titled = (name: string) => name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
/** "+18%" or "−38%" for a multiple of today's price. */
export const change = (multiple: number) => `${multiple >= 1 ? '+' : '−'}${share(Math.abs(multiple - 1))}`;

export function line(key: string, title: string, sub: string, members: Item[], one?: Item): Line {
  const out: Line = { key, title, sub, direct: 0, fund: 0, covered: 0, bear: 0, base: 0, bull: 0, one, members: [...members].sort((a, b) => worth(b) - worth(a)), stale: false };
  for (const i of members) {
    out.direct += i.direct;
    out.fund += i.fund;
    if (!i.base || !i.price || i.price <= 0) continue;
    const value = worth(i);
    out.covered += value;
    out.base += (value * i.base) / i.price;
    out.bear += (value * (i.bear ?? i.base)) / i.price;
    out.bull += (value * (i.bull ?? i.base)) / i.price;
    out.stale ||= i.stale;
  }
  return out;
}

/** The first few names of a group, for under its title. */
export function names(members: Item[]): string {
  const sorted = [...members].sort((a, b) => worth(b) - worth(a));
  return sorted.slice(0, 4).map((i) => i.symbol).join(', ') + (sorted.length > 4 ? ` and ${sorted.length - 4} more` : '');
}

export type Order = 'size' | 'room';

/** The brokerage's positions and research, read now and every two minutes. */
export function useHoldings(): { state: Investments | undefined; problem: string | undefined } {
  const [state, setState] = useState<Investments>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let alive = true;
    const load = () => api<Investments>('GET', '/api/investments').then(
      (s) => { if (alive) { setState(s); setProblem(undefined); } },
      (e: Error) => { if (alive) setProblem(e.message); },
    );
    load();
    const timer = window.setInterval(load, 120_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return { state, problem };
}

/** Every security you own, with SPYG opened up into what it holds. */
function holdingItems(state: Investments | undefined): Item[] {
  if (!state) return [];
  const reports = new Map(state.reports.map((r) => [r.symbol, r]));
  const positions = new Map((state.portfolio?.positions ?? []).map((p) => [p.symbol, p]));
  const make = (symbol: string, name: string | undefined, direct: number, fund: number, sector?: string | null, bet?: string | null): Item => {
    const r = reports.get(symbol), p = positions.get(symbol);
    return {
      symbol, direct, fund,
      name: r?.name ?? (p && p.name !== symbol ? p.name : name ? titled(name) : symbol),
      sector: sector ?? p?.profile?.sector ?? 'Unclassified', bet: bet ?? p?.bet?.label ?? 'No bet assigned',
      price: p?.price ?? r?.currentPrice, bear: r?.bearTarget, base: r?.baseTarget, bull: r?.bullTarget, stale: !!r?.isStale,
    };
  };
  const exposures = state.portfolio?.analytics?.lookThrough?.exposures ?? [];
  const list = exposures.length
    ? exposures.map((e) => make(e.symbol, e.name, e.directValue ?? 0, e.fundValue ?? 0, e.sector, e.bet))
    : [...positions.values()].map((p) => make(p.symbol, p.name, p.value ?? 0, 0));
  return list.filter((i) => worth(i) > 0.005);
}

/** The same holdings cut one of three ways: security by security, by sector, or by bet. */
function holdingLines(items: Item[], view: View, order: Order): Line[] {
  let out: Line[];
  if (view === 'security') {
    out = items.filter((i) => i.direct > 0.005).map((i) => line(i.symbol, i.symbol, i.name.toLowerCase() === i.symbol.toLowerCase() ? '' : i.name, [i], i));
    const rest = items.filter((i) => !(i.direct > 0.005));
    if (rest.length) out.push(line(FUND, FUND, `Everything else in the fund: ${names(rest)}`, rest));
  } else {
    const groups = new Map<string, Item[]>();
    for (const i of items) {
      const key = view === 'sector' ? i.sector : i.bet;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    out = [...groups].map(([key, members]) => line(key, key, names(members), members));
  }
  const room = (l: Line) => (l.covered > 0 ? l.base / l.covered : -1);
  return out.sort((a, b) => (order === 'room' ? room(b) - room(a) : b.direct + b.fund - a.direct - a.fund));
}

export interface Book {
  items: Item[];
  lines: Line[];
  /** What's held now, and what it would be at the 2030 base targets (what has no research stays as it is). */
  now: number;
  then: number;
  covered: number;
  /** The yearly growth that takes `now` to `then`. */
  growth: number | undefined;
  /** The larger of the two totals, and the largest row: what the bars are drawn against. */
  widest: number;
  most: number;
  stale: boolean;
  asOf: string | undefined;
}

export function book(state: Investments | undefined, view: View, order: Order): Book {
  const items = holdingItems(state);
  const lines = holdingLines(items, view, order);
  const now = items.reduce((n, i) => n + worth(i), 0);
  const then = lines.reduce((n, l) => n + l.base + (l.direct + l.fund - l.covered), 0);
  return {
    items, lines, now, then,
    covered: lines.reduce((n, l) => n + l.covered, 0),
    growth: perYear(now > 0 ? then / now : undefined),
    widest: Math.max(1, now, then),
    most: Math.max(1, ...lines.map((l) => l.direct + l.fund)),
    stale: lines.some((l) => l.stale),
    asOf: state?.portfolio?.asOf ? new Date(state.portfolio.asOf).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : undefined,
  };
}

/** One row of the holdings as a single security (for the rows inside an opened sector or bet). */
export const itemLine = (i: Item): Line => line(i.symbol, i.symbol, i.name.toLowerCase() === i.symbol.toLowerCase() ? '' : i.name, [i], i);

/* ------------------------------------------------------------------------------------------------------ */
/* The long view                                                                                            */

export const yearOf = (d: LocalDate) => d.year + (d.month - 1) / 12 + (d.day - 1) / 365;
export const MONTHS_AHEAD = 60;

/** A month on one of the two timelines. */
export interface Cell {
  from: number;
  to: number;
  label: string;
  /** Net worth at its end: what it actually was (past), or where your pace leads (ahead). */
  level: number | undefined;
  /** What the plan expected (past), or the plan from here (ahead). */
  plan: number;
}

/**
 * A plot's own vertical scale: where a value sits (0 at the top of the plot), its ticks, and where zero is.
 * Zero is always on the plot, because net worth is drawn from zero: above it in the area's own color, below
 * it in red.
 */
export function vertical(values: number[]) {
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  const pad = Math.max(1, hi - lo) * 0.14;
  const bottom = lo < 0 ? lo - pad : 0, top = hi > 0 ? hi + pad : pad * 0.6;
  const at = (value: number) => 1 - (value - bottom) / (top - bottom);
  return { at, zero: at(0), ticks: scaleLinear().domain([bottom, top]).ticks(4).filter((t) => at(t) > 0.05 && at(t) < 0.96) };
}

export const short = (d: { month: number; year: number }) => `${monthName(d as never).slice(0, 3)} ${d.year}`;

/**
 * Six years in the month's own terms. The past year: how net worth fared against what the plan expected.
 * The next five: the plan from what you really have today, and where your actual pace would lead ("your
 * pace" is the plan with income and spending held at the level of the finished months just gone; growth
 * rates, contributions and everything else stay as planned).
 */
export function longView(data: LedgerData, current: LedgerData, projection: (scenario: Scenario | undefined) => ProjectionResult, active: Scenario | undefined) {
  const today = LocalDate.today();
  const plan = projection(active);
  const record = trackRecord(current, today);
  const done = record.filter((r) => r.share === 1);
  const sum = (f: (r: (typeof record)[number]) => number, list = done) => list.reduce((n, r) => n + f(r), 0);
  const months = plan.monthly.slice(0, MONTHS_AHEAD);
  const fixedNow = record.length ? record[record.length - 1].fixed : 0;

  // Your pace: income and spending at the level of the finished months, run through the plan's own machinery.
  const nextYear = months.slice(0, 12);
  const planSpend = nextYear.length ? nextYear.reduce((n, p) => n + p.spending, 0) / nextYear.length : 0;
  let pace: { spend: number; income: number; plannedIncome: number; months: number; monthly: typeof plan.monthly } | undefined;
  if (done.length >= 2 && planSpend > 0.5 && sum((r) => r.plannedIncome + r.fixed) > 0.5) {
    const count = done.length;
    const spend = sum((r) => r.spent) / count;
    const base = active ?? new Scenario({ name: 'Plan' });
    const scenario = base.copy({
      id: 'at-your-pace', name: 'At your pace',
      incomePct: ((1 + base.incomePct / 100) * (sum((r) => r.income + r.fixed) / sum((r) => r.plannedIncome + r.fixed)) - 1) * 100,
      spendPct: ((1 + base.spendPct / 100) * ((spend + fixedNow) / planSpend) - 1) * 100,
    });
    pace = { spend, income: sum((r) => r.income) / count, plannedIncome: sum((r) => r.plannedIncome) / count, months: count, monthly: Projection.run(data, scenario, today).monthly };
  }

  // The past, worked back from today's net worth: a month's level is today's, less what came in and went out since.
  // Today's, as the active plan counts it: its life events' loans are owed and what they bought is owned.
  const worthNow = current.netWorth;
  const start = worthNow - sum((r) => r.income - r.spent, record);
  const t0 = record.length ? yearOf(record[0].month.first) : yearOf(today), tNow = yearOf(today);
  const pastX = (d: LocalDate) => (tNow > t0 ? Math.min(1, (yearOf(d) - t0) / (tNow - t0)) : 1);
  const past: Cell[] = [];
  let level = start, expected = start;
  record.forEach((r, i) => {
    level += r.income - r.spent;
    expected += r.plannedIncome - r.budget;
    const last = i === record.length - 1;
    past.push({ from: pastX(r.month.first), to: last ? 1 : pastX(r.month.adding({ months: 1 }).first), label: short(r.month), level: last ? worthNow : level, plan: expected });
  });

  // Ahead: the plan from today's real balances, and the same five years at your pace.
  const span = months.length ? yearOf(months[months.length - 1].end) - tNow : 1;
  const ahead: Cell[] = [];
  let from = 0;
  months.forEach((p, i) => {
    const to = Math.min(1, (yearOf(p.end) - tNow) / span);
    ahead.push({ from, to, label: short(p.end), level: pace?.monthly[i]?.netWorth, plan: p.netWorth });
    from = to;
  });
  const years: { year: number; x: number }[] = [];
  for (let year = today.year + 1; year <= today.year + 6; year++) {
    const x = (year - tNow) / span;
    if (x > 0.09 && x < 0.97) years.push({ year, x });
  }
  return {
    pace, past, ahead, worth: worthNow, start, years,
    end: ahead[ahead.length - 1] as Cell | undefined,
    behind: past.length ? past[past.length - 1].plan : worthNow,
    planBudget: Math.max(0, planSpend - fixedNow),
    yPast: vertical([start, ...past.flatMap((c) => [c.level ?? c.plan, c.plan])]),
    yAhead: vertical([worthNow, ...ahead.flatMap((c) => (c.level != null ? [c.level, c.plan] : [c.plan]))]),
    since: record.length ? short(record[0].month) : '',
  };
}

/** Every scenario, with where its plan stands in five years and the year it reaches independence. */
export function scenarioRows(data: LedgerData, projection: (scenario: Scenario | undefined) => ProjectionResult): { id: string; name: string; end: number | undefined; independent: number | undefined }[] {
  return data.scenarios.map((s) => {
    const result = projection(s);
    const months = result.monthly.slice(0, MONTHS_AHEAD);
    return { id: s.id, name: s.name, end: months[months.length - 1]?.netWorth, independent: result.fiYear };
  });
}
