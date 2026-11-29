// What the Life events area's screens share: the kinds of event, the words for one, the starting rows of
// a new one, and the road (the stage's picture) worked out from the core's `EventPlan`.

import {
  EventCost, EventPlan, LifeEvent, LocalDate, MonthKey, Projection, PurchaseKind,
  type Category, type EventSchedule, type LedgerData, type LedgerRecord, type ProjectionPoint, type ProjectionResult,
} from '../../core/index.ts';
import { dollars, percent, plural } from '../../ui/format.ts';
import { catColor, monthName } from '../month.ts';

/* ---------------------------------------------------------------------------------------------------- */
// Words for an event. Amounts here are as typed: today's dollars for one-off amounts and running costs, the
// actual dollars of the purchase year for a price and a down payment.

/** "2032", or "2039 to 2041" for a cost or windfall that repeats. A purchase happens once. */
export const eventYears = (e: LifeEvent): string => (!e.purchase && e.years > 1 ? `${e.year} to ${e.year + e.years - 1}` : String(e.year));

/** Whether a purchase is paid for in full on day one: no loan, or a down payment that covers the price. */
export const paidInFull = (e: LifeEvent): boolean => !!e.purchase && (Math.round(e.purchase.termYears * 12) <= 0 || e.amount >= e.purchase.price);

/** A loan on its own (personal, car, student): money borrowed, with nothing bought, owned or sold. */
export const isLoanEvent = (e: LifeEvent): boolean => !!e.purchase && PurchaseKind.isLoan(e.purchase.kind);

/** "−$60,000", "+$40,000 a year", "−$90,000 down on $450,000", "−$450,000 paid in full", "+$12,000 borrowed". */
export function eventAmount(e: LifeEvent): string {
  const p = e.purchase;
  if (p && PurchaseKind.isLoan(p.kind)) return `${p.cash ? '+' : ''}${dollars(p.price)} borrowed`;
  if (p?.fromEquity) return `the sale's equity + ${dollars(p.borrow ?? 0)} borrowed`;
  if (p) return paidInFull(e) ? `−${dollars(p.price)} paid in full` : `−${dollars(e.amount)} down on ${dollars(p.price)}`;
  return `${e.kind === 'income' ? '+' : '−'}${dollars(e.amount)}${e.years > 1 ? ' a year' : ''}`;
}

/** "June 2037", or "2037" for one with no month of its own (it lands in January). */
export const eventWhen = (e: LifeEvent): string => (e.month ? `${monthName(new MonthKey(e.year, e.month))} ${e.year}` : String(e.year));

/* ---------------------------------------------------------------------------------------------------- */
// What an event is. The record has no field for it: it follows from the purchase, the direction and the icon.

export type What = 'home' | 'car' | 'child' | 'cost' | 'windfall' | 'purchase' | 'personalLoan' | 'carLoan' | 'studentLoan';

export interface WhatInfo {
  id: What;
  /** "A home". */
  label: string;
  /** "home", as in "sell the previous home". */
  noun: string;
  icon: string;
  /** The Apple symbol a new one starts with (records carry those names). */
  symbol: string;
  /** A name to suggest in the empty field. */
  example: string;
}

export const WHATS: Record<What, WhatInfo> = {
  home: { id: 'home', label: 'A home', noun: 'home', icon: 'home', symbol: 'house', example: 'First home' },
  car: { id: 'car', label: 'A car', noun: 'car', icon: 'directions_car', symbol: 'car', example: 'New car' },
  child: { id: 'child', label: 'A child', noun: 'child', icon: 'child_friendly', symbol: 'stroller', example: 'First child' },
  cost: { id: 'cost', label: 'A one-off cost', noun: 'cost', icon: 'auto_awesome', symbol: 'sparkles', example: 'Wedding' },
  windfall: { id: 'windfall', label: 'A windfall', noun: 'windfall', icon: 'payments', symbol: 'banknote', example: 'Inheritance' },
  purchase: { id: 'purchase', label: 'Something bought on a loan', noun: 'purchase', icon: 'sell', symbol: 'tag', example: 'Boat' },
  personalLoan: { id: 'personalLoan', label: 'A personal loan', noun: 'loan', icon: 'request_quote', symbol: 'banknote', example: 'Personal loan' },
  carLoan: { id: 'carLoan', label: 'A car loan', noun: 'loan', icon: 'car_rental', symbol: 'car', example: 'Car loan' },
  studentLoan: { id: 'studentLoan', label: 'A student loan', noun: 'loan', icon: 'school', symbol: 'graduationcap', example: 'Student loan' },
};

/** The kinds a new event is chosen from. */
export const CHOICES: What[] = ['home', 'car', 'child', 'cost', 'windfall', 'personalLoan', 'carLoan', 'studentLoan'];
/** The few an empty screen offers outright; the rest are a press away in the editor. */
export const STARTERS: What[] = ['home', 'car', 'child', 'cost', 'windfall'];

export const isPurchase = (what: What): boolean => what === 'home' || what === 'car' || what === 'purchase';
/** A loan on its own: an amount borrowed, a rate and a term, with nothing bought. */
export const isLoan = (what: What): boolean => what === 'personalLoan' || what === 'carLoan' || what === 'studentLoan';

export function whatOf(e: LifeEvent): What {
  if (e.purchase) return PurchaseKind.isLoan(e.purchase.kind) ? (e.purchase.kind as What) : e.purchase.kind === 'home' ? 'home' : e.purchase.kind === 'car' ? 'car' : 'purchase';
  if (e.kind === 'income') return 'windfall';
  return e.isChild ? 'child' : 'cost';
}

/* ---------------------------------------------------------------------------------------------------- */
// Budget groups an event's money lands on.

/** The plan's budget groups, in the Budget table's order. */
export function budgetGroups(data: LedgerData): Category[] {
  return data.categories.filter((c) => !c.archived).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

const NAMED = {
  home: /^(home|housing|house)\b/i,
  utilities: /utilit/i,
  transport: /transport|^car\b|^auto/i,
  children: /child|kids/i,
  family: /family/i,
  education: /educat|school|college/i,
  debt: /debt|loan/i,
};

/** The first group whose name matches one of the patterns, trying each pattern in turn. */
function groupNamed(data: LedgerData, ...patterns: RegExp[]): string | undefined {
  const groups = budgetGroups(data);
  for (const p of patterns) {
    const found = groups.find((g) => p.test(g.name));
    if (found) return found.id;
  }
  return undefined;
}

/** The group a new purchase's loan starts on: Home for a home, Transportation for a car, when the budget has one. */
export function loanGroup(what: What, data: LedgerData): string | undefined {
  return what === 'home' ? groupNamed(data, NAMED.home)
    : what === 'car' ? groupNamed(data, NAMED.transport)
    : what === 'carLoan' ? groupNamed(data, NAMED.transport, NAMED.debt)
    : what === 'studentLoan' ? groupNamed(data, NAMED.education, NAMED.debt)
    : what === 'personalLoan' ? groupNamed(data, NAMED.debt)
    : undefined;
}

/** The running costs a new event of a kind starts with: figures to change to your own, or delete. */
export function starterCosts(what: What, data: LedgerData): EventCost[] {
  const home = groupNamed(data, NAMED.home), car = groupNamed(data, NAMED.transport);
  const child = groupNamed(data, NAMED.children, NAMED.family);
  switch (what) {
    case 'home': return [
      new EventCost({ name: 'Property tax and insurance', monthly: 900, categoryId: home }),
      new EventCost({ name: 'Utilities', monthly: 400, categoryId: groupNamed(data, NAMED.utilities) ?? home }),
      new EventCost({ name: 'Upkeep', monthly: 500, categoryId: home }),
    ];
    case 'car': return [
      new EventCost({ name: 'Insurance', monthly: 150, categoryId: car }),
      new EventCost({ name: 'Fuel and upkeep', monthly: 200, categoryId: car }),
    ];
    case 'child': return [
      new EventCost({ name: 'Raising a child', monthly: 1500, years: 18, categoryId: child }),
      new EventCost({ name: 'College', monthly: 3000, years: 4, afterYears: 18, categoryId: groupNamed(data, NAMED.education) ?? child }),
    ];
    default: return [];
  }
}

/* ---------------------------------------------------------------------------------------------------- */
// The events worked out.

const index = (m: MonthKey): number => m.year * 12 + m.month - 1;

/** In the order they come; ones in the same month keep the order they were added in. */
export function inOrder(events: LifeEvent[]): LifeEvent[] {
  return [...events].sort((a, b) => a.year - b.year || (a.month ?? 1) - (b.month ?? 1));
}

/** The events with one swapped in (or added, when it's new). */
export function eventsWith(events: LifeEvent[], event: LifeEvent): LifeEvent[] {
  return events.some((e) => e.id === event.id) ? events.map((e) => (e.id === event.id ? event : e)) : [...events, event];
}

export function planOf(events: LifeEvent[], inflationPct: number, start: MonthKey = LocalDate.today().monthKey): EventPlan {
  return new EventPlan(events, inflationPct, start);
}

/** Whether a purchase of this kind comes before a month: what "sell the previous one" would sell. */
export function hasEarlier(events: LifeEvent[], kind: string, year: number, month: number, except: string | undefined): boolean {
  return events.some((e) => e.id !== except && e.purchase?.kind === kind && (e.year * 12 + (e.month ?? 1)) < year * 12 + month);
}

/* ---------------------------------------------------------------------------------------------------- */
// The road: the stage's picture. Every amount is in the dollars of the year it lands in, or, with `real`,
// in today's dollars (each divided by the inflation up to its year).

/** Day-one money in one month. Positive goes out (a cost, a down payment); negative comes in. */
export interface DayOne {
  /** Months from the road's first January. */
  at: number;
  year: number;
  amount: number;
  /** Set when this is what selling an earlier purchase leaves in hand. */
  sale: LifeEvent | undefined;
}

/** One line an event adds to the budget, as it reads when it begins. */
export interface Added {
  name: string;
  categoryId: string | undefined;
  /** A month, in the dollars of the year it begins. */
  amount: number;
  loan: boolean;
  /** The year it begins. */
  from: number;
  /** The last year it's paid; undefined when it has no end. */
  to: number | undefined;
}

export interface RoadEvent {
  event: LifeEvent;
  what: What;
  schedule: EventSchedule;
  /** Months from the road's first January to the month it happens (negative: it began before the road). */
  at: number;
  /** The year it shows under: its own, or this year for one that began earlier. */
  year: number;
  dayOne: DayOne[];
  /** A purchase's price, in the dollars the road shows. */
  price: number;
  /** What it adds to the budget, line by line. */
  adds: Added[];
  /** What it adds a month in its first month. */
  addsAtStart: number;
  /** A purchase: the months (from the road's first January) its loan runs to, and it's kept to (Infinity: for good). */
  loanTo: number;
  keptTo: number;
  /** Everything about it is in the past: it's listed, not drawn. */
  gone: boolean;
  /** A home: what it's worth when it's sold, or by the road's last year. Undefined for anything else, and for a retirement home. */
  worth: { year: number; value: number; sold: boolean } | undefined;
}

/** A home the events buy, year by year: what it's worth and what is still owed on it, in the dollars the road shows. */
export interface HomeWorth {
  event: LifeEvent;
  /** At the end of each year it's owned. */
  years: Map<number, { value: number; owed: number }>;
  /** The sale that ends it, when one falls on the road. */
  sold: { year: number; value: number; owed: number } | undefined;
}

/** What the events add to the budget in one year: an average month, by budget group and by event. */
export interface RoadYear {
  year: number;
  total: number;
  /** One part per event and budget group, in the Budget table's order of groups. */
  parts: { key: string; eventId: string; groupId: string | undefined; amount: number }[];
  /** The same by group alone. */
  groups: Map<string | undefined, number>;
  /** How this year differs from the one before, in lines that begin or end; '' when it only moves with inflation. */
  signature: string;
}

export interface Road {
  first: number;
  last: number;
  /** Months on the road. */
  months: number;
  years: RoadYear[];
  events: RoadEvent[];
  /** The largest day-one amounts, in and out, and the most a month added in any year. */
  most: { out: number; in: number; added: number };
  /** The year the most is added, when anything is. */
  peakYear: number | undefined;
  /** The groups the events add to, in the Budget table's order; `undefined` id is money filed under no group. */
  groups: { id: string | undefined; name: string; color: string }[];
  /** The years in which what's added changes by more than inflation: a line begins or ends. */
  steps: number[];
  /** The homes and what they're worth; a home marked as the retirement home is left out. */
  homes: HomeWorth[];
}

export const NO_GROUP = 'var(--ink-3)';

/** The color of the budget group an id names; the neutral one when it names none. */
export function groupColor(groups: Category[], id: string | undefined): string {
  const g = id === undefined ? undefined : groups.find((c) => c.id === id);
  return g ? catColor(g.color) : NO_GROUP;
}

export function roadOf(input: {
  events: LifeEvent[];
  groups: Category[];
  inflationPct: number;
  start: MonthKey;
  /** The plan's last year: the road never runs past it. */
  endYear: number;
  real: boolean;
  /** Keeps the road's last year where it is (while an event is being carried along it). */
  holdLast?: number;
}): Road {
  const { events, groups, inflationPct, start, real } = input;
  const plan = planOf(events, inflationPct, start);
  const first = start.year;
  const origin = first * 12;
  const deflate = (year: number): number => (real ? Math.pow(1 + inflationPct / 100, year - first) : 1);
  const order = new Map(groups.map((g, i) => [g.id, i]));
  const known = (id: string | undefined): string | undefined => (id !== undefined && order.has(id) ? id : undefined);

  // How far the road runs: a little past the last thing any event does.
  let reach = first;
  const out: RoadEvent[] = [];
  for (const s of plan.schedules) {
    const e = s.event;
    const from = index(s.starts);
    // A loan on its own is "kept" until it's paid off; a purchase until it's sold, or for good.
    const loanOnly = isLoanEvent(e);
    const kept = s.sold ? index(s.sold) : loanOnly ? from + s.defer + s.months : Infinity;

    const adds: Added[] = [];
    if (s.months > 0) {
      const firstPaid = from + s.defer;
      const lastPaid = Math.min(firstPaid + s.months, kept) - 1;
      const year = Math.floor(firstPaid / 12);
      adds.push({ name: 'Loan payment', categoryId: e.purchase?.categoryId, amount: s.payment / deflate(year), loan: true, from: year, to: Math.floor(lastPaid / 12) });
    }
    let ends = e.purchase ? kept : from + (Math.max(1, e.years) - 1) * 12;
    for (const c of e.costs ?? []) {
      const begins = from + Math.round((c.afterYears ?? 0) * 12);
      const until = Math.min(c.years > 0 ? begins + Math.round(c.years * 12) : Infinity, kept);
      if (begins >= until) continue;
      const year = Math.floor(begins / 12);
      // As it reads in its first month: the core's own line for it, so no figure is worked out twice.
      const line = plan.lines(new MonthKey(year, (begins % 12) + 1)).find((l) => l.event.id === e.id && !l.loan && l.name === c.name && l.categoryId === c.categoryId);
      adds.push({ name: c.name, categoryId: c.categoryId, amount: (line?.amount ?? 0) / deflate(year), loan: false, from: year, to: Number.isFinite(until) ? Math.floor((until - 1) / 12) : undefined });
      ends = Math.max(ends, until - 1);
    }
    const gone = ends < index(start);

    const dayOne: DayOne[] = [];
    if (e.purchase) {
      if (from >= index(start)) {
        if (s.down > 0.005) dayOne.push({ at: from - origin, year: s.starts.year, amount: s.down / deflate(s.starts.year), sale: undefined });
        // A loan whose money comes to you lands on day one.
        if (s.received > 0.005) dayOne.push({ at: from - origin, year: s.starts.year, amount: -s.received / deflate(s.starts.year), sale: undefined });
        if (s.sells) dayOne.push({ at: from - origin, year: s.starts.year, amount: -s.sells.proceeds / deflate(s.starts.year), sale: s.sells.event });
      }
    } else if (!gone) {
      // On its own, an event's day-one money is exactly what the core nets into the month.
      const solo = planOf([e], inflationPct, start);
      for (let y = Math.max(e.year, first); y < e.year + Math.max(1, e.years); y++) {
        const month = y === first ? Math.max(e.month ?? 1, start.month) : (e.month ?? 1);
        const amount = solo.upfront(new MonthKey(y, month));
        if (Math.abs(amount) > 0.005) dayOne.push({ at: y * 12 + month - 1 - origin, year: y, amount: amount / deflate(y), sale: undefined });
      }
    }

    const atStart = plan.lines(s.starts).filter((l) => l.event.id === e.id).reduce((n, l) => n + l.amount, 0) / deflate(s.starts.year);
    out.push({
      event: e, what: whatOf(e), schedule: s, at: from - origin, year: Math.max(s.starts.year, first), dayOne, price: s.price / deflate(s.starts.year), adds, addsAtStart: atStart,
      loanTo: s.months > 0 ? Math.min(from + s.defer + s.months, kept) - origin : from - origin, keptTo: e.purchase ? kept - origin : from - origin, gone,
      worth: undefined,
    });
    if (gone) continue;
    reach = Math.max(reach, s.starts.year, ...dayOne.map((d) => d.year), ...adds.map((a) => a.to ?? a.from), s.sold?.year ?? first);
  }
  const last = input.holdLast ?? Math.min(Math.max(first + 8, reach + 2), Math.max(first + 8, input.endYear));

  // What the homes are worth at the end of each year they're owned, and what is still owed on them.
  const homes: HomeWorth[] = [];
  for (const r of out) {
    const s = r.schedule, p = r.event.purchase;
    if (!p || p.kind !== 'home' || p.retirementHome || r.gone) continue;
    const until = Math.min(s.sold ? s.sold.year - 1 : last, last);
    const years = new Map<number, { value: number; owed: number }>();
    for (let y = Math.max(first, s.starts.year); y <= until; y++) {
      years.set(y, { value: plan.value(s, y) / deflate(y), owed: plan.owed(s, new MonthKey(y, 12)) / deflate(y) });
    }
    const sold = s.sold && s.sold.year <= last ? { year: s.sold.year, value: s.saleValue / deflate(s.sold.year), owed: s.owed / deflate(s.sold.year) } : undefined;
    homes.push({ event: r.event, years, sold });
    const kept = years.get(until);
    r.worth = sold ? { year: sold.year, value: sold.value, sold: true } : kept ? { year: until, value: kept.value, sold: false } : undefined;
  }

  // What's added a month, year by year: an average month, as the Budget table's year columns have it.
  const years: RoadYear[] = [];
  let before = '';
  const steps: number[] = [];
  for (let y = first; y <= last; y++) {
    const sums = new Map<string, { eventId: string; groupId: string | undefined; amount: number; months: number; names: Set<string> }>();
    for (let m = 1; m <= 12; m++) {
      for (const l of plan.lines(new MonthKey(y, m))) {
        const groupId = known(l.categoryId);
        const key = `${groupId ?? ''}|${l.event.id}`;
        const sum = sums.get(key) ?? { eventId: l.event.id, groupId, amount: 0, months: 0, names: new Set<string>() };
        sum.amount += l.amount;
        sum.names.add(`${l.name}:${m}`);
        sums.set(key, sum);
      }
    }
    const parts = [...sums.entries()].map(([key, v]) => ({ key, eventId: v.eventId, groupId: v.groupId, amount: v.amount / 12 / deflate(y) }))
      .sort((a, b) => (order.get(a.groupId ?? '') ?? 999) - (order.get(b.groupId ?? '') ?? 999));
    const byGroup = new Map<string | undefined, number>();
    for (const p of parts) byGroup.set(p.groupId, (byGroup.get(p.groupId) ?? 0) + p.amount);
    const signature = [...sums.entries()].map(([key, v]) => `${key}:${[...v.names].sort().join(',')}`).sort().join(';');
    if (signature !== before) steps.push(y);
    before = signature;
    years.push({ year: y, total: parts.reduce((n, p) => n + p.amount, 0), parts, groups: byGroup, signature });
  }

  const shown = out.filter((r) => !r.gone);
  const amounts = shown.flatMap((r) => r.dayOne.map((d) => d.amount));
  const added = Math.max(0, ...years.map((y) => y.total));
  const used = new Set(years.flatMap((y) => [...y.groups.keys()]));
  return {
    first, last, months: (last - first + 1) * 12, years, events: out,
    most: { out: Math.max(0, ...amounts), in: Math.max(0, ...amounts.map((a) => -a)), added },
    peakYear: added > 0.5 ? years.find((y) => y.total >= added - 0.005)?.year : undefined,
    groups: [
      ...groups.filter((g) => used.has(g.id)).map((g) => ({ id: g.id as string | undefined, name: g.name, color: catColor(g.color) })),
      ...(used.has(undefined) ? [{ id: undefined, name: 'No budget group', color: NO_GROUP }] : []),
    ],
    steps,
    homes,
  };
}

/** Day-one money across the whole road: what goes out, and what comes in from windfalls and sales. */
export function dayOneTotals(road: Road): { out: number; in: number } {
  let out = 0, came = 0;
  for (const r of road.events) for (const d of r.dayOne) {
    if (d.amount > 0) out += d.amount;
    else came -= d.amount;
  }
  return { out, in: came };
}

/** How long a line an event adds runs: "from 2037", "2037 to 2054", "2051 to 2054". */
export const addedSpan = (a: Added): string => (a.to === undefined ? `from ${a.from}` : a.to === a.from ? `in ${a.from}` : `${a.from} to ${a.to}`);

/** When an event's part in the budget ends, in words. */
export function eventUntil(r: RoadEvent): string {
  const s = r.schedule, e = r.event;
  if (s.sold) return `sold in ${s.sold.year}`;
  if (s.paidOff) return `paid off in ${s.paidOff.year}`;
  if (e.purchase) return 'kept';
  const ends = r.adds.map((a) => a.to);
  if (!ends.length) return e.years > 1 ? `for ${plural(e.years, 'year')}` : 'once';
  return ends.some((t) => t === undefined) ? 'from then on' : `through ${Math.max(...(ends as number[]))}`;
}

/* ---------------------------------------------------------------------------------------------------- */
// What the screens of every design work out the same way. Each of these was a step inside a desk component;
// it lives here so the laptop and phone designs draw from the same numbers.

/** The events as the area shows them: with the year being tried, where one is. */
export function eventsShown(saved: LifeEvent[], tried: readonly LedgerRecord[] | undefined): LifeEvent[] {
  const events = (tried ?? []).filter((r): r is LifeEvent => r instanceof LifeEvent);
  return saved.map((e) => events.find((t) => t.id === e.id) ?? e);
}

/** The saved year of each event that's being tried in another one. */
export function triedYears(saved: LifeEvent[], shown: LifeEvent[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of saved) if (shown.find((t) => t.id === e.id)?.year !== e.year) out.set(e.id, e.year);
  return out;
}

/** The same plan with no life events at all: what the events cost it. Undefined when there are none. */
export function withoutEvents(data: LedgerData, current: LedgerData): ProjectionResult | undefined {
  const active = data.activeScenario;
  if (!current.lifeEvents.length) return undefined;
  if (active?.plan) {
    const plan = active.plan.copy();
    plan.lifeEvents = [];
    return Projection.run(data, active.copy({ plan }));
  }
  const without = data.copy();
  without.lifeEvents = [];
  return Projection.run(without, active);
}

/** What the plan makes of the events: the figures beside the road. */
export interface RoadReading {
  /** The figure that leads: the most a month the events add; with day-one money only, what that comes to. */
  lead: number;
  totals: { out: number; in: number };
  /** The projection's point where the road ends. */
  end: ProjectionPoint;
  worth: number;
  reach: number | undefined;
  /** While a change is being tried: the saved independence year, and how net worth differs from saved. */
  trying: boolean;
  reachSaved: number | undefined;
  moved: boolean;
  gap: number;
  /** The next event still ahead. */
  next: RoadEvent | undefined;
  /** How much more the plan with no events would have where the road ends, and how many years sooner it's independent. */
  cost: number;
  sooner: number | undefined;
}

export function roadReading(road: Road, result: ProjectionResult, saved: ProjectionResult | undefined, bare: ProjectionResult | undefined, real: boolean): RoadReading {
  const today = LocalDate.today();
  const inDollars = (p: ProjectionPoint, value: number): number => (real ? value / p.deflator : value);
  const totals = dayOneTotals(road);
  const end = result.point(road.last) ?? result.end;
  const endSaved = saved ? saved.point(road.last) ?? saved.end : undefined;
  const worth = inDollars(end, end.netWorth);
  const worthSaved = endSaved ? inDollars(endSaved, endSaved.netWorth) : undefined;
  const reach = result.fiYear, reachSaved = saved?.fiYear;
  const trying = !!saved;
  const endBare = bare ? bare.point(road.last) ?? bare.end : undefined;
  return {
    lead: road.most.added > 0.5 ? road.most.added : totals.out, totals, end, worth, reach, trying, reachSaved,
    moved: trying && reach !== reachSaved,
    gap: worthSaved !== undefined ? worth - worthSaved : 0,
    next: road.events.find((r) => !r.gone && r.at >= 0 && r.event.year >= today.year),
    cost: endBare ? inDollars(endBare, endBare.netWorth) - worth : 0,
    sooner: bare?.fiYear !== undefined && reach !== undefined ? reach - bare.fiYear : undefined,
  };
}

/** What an event is, in a line: "$450,000 home, 15 years at 6.5%; worth $540,000 by 2040". */
export function describeEvent(r: RoadEvent): string {
  const e = r.event, p = e.purchase;
  if (p && PurchaseKind.isLoan(p.kind)) {
    const first = r.schedule.starts.adding({ months: r.schedule.defer });
    return `${dollars(p.price)} borrowed, ${plural(p.termYears, 'year')} at ${percent(p.ratePct)}${r.schedule.defer > 0 ? `, payments from ${first.year}` : ''}`;
  }
  if (p) {
    const noun = WHATS[r.what].noun;
    const worth = r.worth ? `; worth ${dollars(r.worth.value)} ${r.worth.sold ? `when sold in ${r.worth.year}` : `by ${r.worth.year}`}` : p.retirementHome ? '; the retirement home' : '';
    // The price as worked out: for one paid with a sale's equity, that equity plus what's borrowed.
    const price = r.schedule.price;
    return `${r.schedule.loan <= 0.005 ? `${dollars(price)} ${noun}, paid in full` : `${dollars(price)} ${noun}, ${plural(p.termYears, 'year')} at ${percent(p.ratePct)}`}${worth}`;
  }
  if (e.kind === 'income') return e.years > 1 ? `a windfall each year for ${plural(e.years, 'year')}` : 'a windfall';
  const running = e.costs?.length ? ` and ${plural(e.costs.length, 'running cost')}` : '';
  return e.years > 1 ? `a cost each year for ${plural(e.years, 'year')}${running}` : `a one-off cost${running}`;
}

/** The years in which what the events add changes by more than inflation, as the road has them. */
export const stepYears = (road: Road): RoadYear[] => road.steps.map((y) => road.years[y - road.first]).filter((y) => y !== undefined);

/** A home in one year: what it's worth and what is still owed (the sale's figures in the year it's sold). */
export const homeAt = (h: HomeWorth, year: number): { value: number; owed: number } | undefined => h.years.get(year) ?? (h.sold?.year === year ? h.sold : undefined);

/** The years the homes are shown in: the year each is bought and the year it's sold (or the road's last), with every fifth year between. */
export function homeYears(road: Road): number[] {
  const edges = new Set<number>(), fifths = new Set<number>();
  for (const h of road.homes) {
    const owned = [...h.years.keys()];
    if (owned.length) edges.add(owned[0]!);
    edges.add(h.sold ? h.sold.year : owned[owned.length - 1] ?? road.last);
    for (const y of owned) if (y % 5 === 0) fifths.add(y);
  }
  const all = [...new Set([...edges, ...fifths])].sort((a, b) => a - b);
  return all.length <= 9 ? all : all.filter((y) => edges.has(y) || y % 10 === 0);
}

/** What is yours of the homes after their loans, at the end of a year. A home sold that year has already become the money for the next one. */
export function homeEquity(road: Road, year: number): number | undefined {
  const held = road.homes.map((h) => h.years.get(year)).filter((v) => v !== undefined);
  return held.length ? held.reduce((n, v) => n + v.value - v.owed, 0) : undefined;
}

/** Day-one money in one year: what has to be on hand, what a sale or a windfall brings, and the events it belongs to. */
export interface DayOneYear { year: number; out: number; in: number; events: RoadEvent[] }

export function dayOneYears(road: Road): DayOneYear[] {
  const years = new Map<number, DayOneYear>();
  for (const r of road.events) for (const d of r.dayOne) {
    const y = years.get(d.year) ?? { year: d.year, out: 0, in: 0, events: [] };
    if (d.amount > 0) y.out += d.amount;
    else y.in -= d.amount;
    if (!y.events.includes(r)) y.events.push(r);
    years.set(d.year, y);
  }
  return [...years.values()].sort((a, b) => a.year - b.year);
}
