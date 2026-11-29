// Life events as their own feature: what a big event costs on day one, and what it adds to the budget every
// month after (a loan payment, taxes, insurance, utilities), each on the budget group it belongs to.
// A home or a car is one event: its down payment, its loan, its running costs, and the sale of the one before.
// Swift: `LifeEvents.swift`.

import { bool, cloneFields, encodeFields, fields, num, oneOf, opt, str } from './codec.ts';
import type { JSONObject } from './codec.ts';
import { MonthKey } from './localDate.ts';
import type { LifeEvent } from './models.ts';

export type PurchaseKind = 'home' | 'car' | 'other' | 'personalLoan' | 'carLoan' | 'studentLoan';
export const PurchaseKind = {
  allCases: ['home', 'car', 'other', 'personalLoan', 'carLoan', 'studentLoan'] as readonly PurchaseKind[],
  /** A loan on its own (a personal, car or student loan): `price` is what's borrowed, and nothing is bought, owned or sold. */
  isLoan(kind: PurchaseKind): boolean {
    return kind === 'personalLoan' || kind === 'carLoan' || kind === 'studentLoan';
  },
};

const purchaseSpec = {
  kind: oneOf(PurchaseKind.allCases),
  price: num,
  ratePct: num,
  termYears: num,
  categoryId: opt(str),
  appreciationPct: num,
  sellsPrevious: bool,
  retirementHome: opt(bool),
  cash: opt(bool),
  deferYears: opt(num),
  borrow: opt(num),
};
const purchaseKeys = Object.keys(purchaseSpec);
export type PurchaseInit = { price: number } & Partial<{
  kind: PurchaseKind; ratePct: number; termYears: number; categoryId: string | undefined; appreciationPct: number; sellsPrevious: boolean;
  retirementHome: boolean | undefined;
  cash: boolean | undefined; deferYears: number | undefined; borrow: number | undefined;
}>;

/**
 * Something bought with a life event, usually on a loan: a home, a car. The event's `amount` is the down
 * payment. It and `price` are the actual amounts paid, in the dollars of the year it's bought: inflation is
 * never added to them, nor to the loan. Only running costs and one-off amounts rise with inflation.
 */
export class Purchase {
  kind: PurchaseKind;
  /** Purchase price, as paid in the year it's bought. */
  price: number;
  /** The loan's rate a year. */
  ratePct: number;
  /** Years the loan runs; 0 when it's paid for in full. */
  termYears: number;
  /** The budget group the loan payment is added to (Home, Transportation). */
  categoryId: string | undefined;
  /** Yearly change in its value from the year it's bought (a car: negative). Only matters when it's sold. */
  appreciationPct: number;
  /** The purchase of the same kind before this one is sold in the month this one is bought. */
  sellsPrevious: boolean;
  /** The home you'll keep for good: its value isn't shown among the homes' values. Undefined means no. */
  retirementHome: boolean | undefined;
  /** A loan: the borrowed money lands in your accounts on day one (a personal loan). Undefined means it pays for the thing directly. */
  cash: boolean | undefined;
  /** A loan: years before the first payment (a student loan while studying); interest builds on it meanwhile. Undefined means none. */
  deferYears: number | undefined;
  /**
   * With `sellsPrevious`: it's paid for with what the sale of the one before leaves (the down payment) plus this
   * much borrowed, so the price follows the earlier purchase. `price` and the event's `amount` then stand only
   * when there's nothing earlier to sell. Undefined means the price and down payment are as typed.
   */
  borrow: number | undefined;

  constructor(init: PurchaseInit) {
    this.kind = init.kind ?? 'home';
    this.price = init.price;
    this.ratePct = init.ratePct ?? 6.5;
    this.termYears = init.termYears ?? 30;
    this.categoryId = init.categoryId;
    this.appreciationPct = init.appreciationPct ?? 0;
    this.sellsPrevious = init.sellsPrevious ?? false;
    this.retirementHome = init.retirementHome;
    this.cash = init.cash;
    this.deferYears = init.deferYears;
    this.borrow = init.borrow;
  }

  /** Paid for with the equity of the one it sells, plus `borrow`. */
  get fromEquity(): boolean {
    return this.sellsPrevious && this.borrow !== undefined && !PurchaseKind.isLoan(this.kind);
  }

  static decode(json: unknown, path = '$'): Purchase {
    return new Purchase(fields(json, purchaseSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, purchaseKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<PurchaseInit> = {}): Purchase {
    return new Purchase({ ...(cloneFields(this) as unknown as PurchaseInit), ...changes });
  }
}

const eventCostSpec = {
  name: str,
  categoryId: opt(str),
  monthly: num,
  years: num,
  afterYears: opt(num),
};
const eventCostKeys = Object.keys(eventCostSpec);
export type EventCostInit = { name: string; monthly: number } & Partial<{ categoryId: string | undefined; years: number; afterYears: number | undefined }>;

/** Something a life event adds to the budget every month: property tax, insurance, utilities, childcare. */
export class EventCost {
  name: string;
  /** The budget group it's added to. */
  categoryId: string | undefined;
  /** A month, in today's dollars; it rises with inflation. */
  monthly: number;
  /** How long it lasts; 0 means as long as the purchase is kept, or from then on. */
  years: number;
  /** Years after the event before it begins (college, 18 years after a birth); undefined means right away. */
  afterYears: number | undefined;

  constructor(init: EventCostInit) {
    this.name = init.name;
    this.categoryId = init.categoryId;
    this.monthly = init.monthly;
    this.years = init.years ?? 0;
    this.afterYears = init.afterYears;
  }

  static decode(json: unknown, path = '$'): EventCost {
    return new EventCost(fields(json, eventCostSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, eventCostKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<EventCostInit> = {}): EventCost {
    return new EventCost({ ...(cloneFields(this) as unknown as EventCostInit), ...changes });
  }
}

/** One event worked out. The purchase figures are as typed, in the dollars of the year it's bought, and zero without a purchase. */
export interface EventSchedule {
  event: LifeEvent;
  /** The month it happens (this month, for one dated earlier this year). */
  starts: MonthKey;
  price: number;
  down: number;
  /** What's borrowed: the price less the down payment. */
  loan: number;
  /** The loan payment a month. */
  payment: number;
  /** Payments in all. */
  months: number;
  /** The last month with a payment; undefined with no loan. Earlier when it's sold first. */
  paidOff: MonthKey | undefined;
  /** The month a later purchase of the same kind sells it; undefined when it's kept. */
  sold: MonthKey | undefined;
  /** At the sale, in that year's dollars: what it sells for, what is still owed, and what is left in hand. */
  saleValue: number;
  owed: number;
  proceeds: number;
  /** The earlier purchase this one sells. */
  sells: EventSchedule | undefined;
  /** A loan: months before its first payment. */
  defer: number;
  /** A loan whose money comes to you: what lands in your accounts on day one. */
  received: number;
}

/** What an event adds to the budget in one month. */
export interface EventLine {
  event: LifeEvent;
  /** "Loan payment", or the cost's own name. */
  name: string;
  /** The budget group it lands on; undefined when it has none. */
  categoryId: string | undefined;
  amount: number;
  /** A loan payment: fixed in the dollars of the year it began. */
  loan: boolean;
}

const index = (m: MonthKey): number => m.year * 12 + m.month - 1;

/** A plan's life events worked out: what lands on day one, and what each adds to the budget month by month. */
export class EventPlan {
  readonly schedules: EventSchedule[];
  private readonly infl: number;
  private readonly start: MonthKey;

  constructor(events: LifeEvent[], inflationPct: number, start: MonthKey) {
    this.infl = inflationPct / 100;
    this.start = start;
    const schedules: EventSchedule[] = [];
    for (const event of events) {
      const p = event.purchase;
      // An event dated earlier this year than today lands in the current month. A loan on its own began when
      // it began: its payments so far are made, and its money has already arrived.
      const dated = p !== undefined && PurchaseKind.isLoan(p.kind);
      const month = !dated && event.year === start.year ? Math.max(event.month ?? 1, start.month) : (event.month ?? 1);
      const starts = new MonthKey(event.year, month);
      const none = { price: 0, down: 0, loan: 0, payment: 0, months: 0, paidOff: undefined, sold: undefined, saleValue: 0, owed: 0, proceeds: 0, sells: undefined, defer: 0, received: 0 };
      if (!p) {
        schedules.push({ event, starts, ...none });
        continue;
      }
      // A price and a down payment are what's actually paid that year: no inflation on top.
      const price = Math.max(0, p.price);
      const term = Math.max(0, Math.round(p.termYears * 12));
      const r = p.ratePct / 100 / 12;
      if (PurchaseKind.isLoan(p.kind)) {
        // A loan on its own: all of it is borrowed, nothing is paid on day one, and interest builds until the
        // first payment when that waits (a student loan).
        const defer = Math.max(0, Math.round((p.deferYears ?? 0) * 12));
        const loan = term > 0 ? price * Math.pow(1 + Math.max(0, r), defer) : 0;
        const payment = loan <= 0 ? 0 : r > 0 ? (loan * r) / (1 - Math.pow(1 + r, -term)) : loan / term;
        const months = loan > 0 ? term : 0;
        schedules.push({
          ...none, event, starts, price, loan, payment, months, defer, received: p.cash ? price : 0,
          paidOff: months > 0 ? starts.adding({ months: defer + months - 1 }) : undefined,
        });
        continue;
      }
      const down = term > 0 ? Math.min(price, Math.max(0, event.amount)) : price;
      const loan = price - down;
      const payment = loan <= 0 ? 0 : r > 0 ? (loan * r) / (1 - Math.pow(1 + r, -term)) : loan / term;
      const months = loan > 0 ? term : 0;
      schedules.push({ ...none, event, starts, price, down, loan, payment, months, paidOff: months > 0 ? starts.adding({ months: months - 1 }) : undefined });
    }
    // Stable: events in the same month keep their order.
    schedules.sort((a, b) => index(a.starts) - index(b.starts));
    for (let j = 0; j < schedules.length; j++) {
      const next = schedules[j]!;
      const kind = next.event.purchase?.kind;
      if (!next.event.purchase?.sellsPrevious || !kind || PurchaseKind.isLoan(kind)) continue;
      let previous: EventSchedule | undefined;
      for (let i = j - 1; i >= 0 && !previous; i--) if (schedules[i]!.event.purchase?.kind === kind && !schedules[i]!.sold) previous = schedules[i];
      if (!previous) continue;
      const held = index(next.starts) - index(previous.starts);
      previous.sold = next.starts;
      previous.saleValue = this.value(previous, next.starts.year);
      previous.owed = EventPlan.balance(previous, held);
      previous.proceeds = previous.saleValue - previous.owed;
      if (previous.paidOff && index(previous.paidOff) >= index(next.starts)) previous.paidOff = held > 0 ? next.starts.adding({ months: -1 }) : undefined;
      next.sells = previous;
      // Bought with what the sale leaves plus a loan: the down payment is the equity, the price follows it.
      // (Schedules run in date order, so the one sold already has its own price when this one reads it.)
      const p = next.event.purchase;
      if (p.fromEquity) {
        const term = Math.max(0, Math.round(p.termYears * 12));
        const r = p.ratePct / 100 / 12;
        next.down = Math.max(0, previous.proceeds);
        next.loan = term > 0 ? Math.max(0, p.borrow ?? 0) : 0;
        next.price = next.down + next.loan;
        next.payment = next.loan <= 0 ? 0 : r > 0 ? (next.loan * r) / (1 - Math.pow(1 + r, -term)) : next.loan / term;
        next.months = next.loan > 0 ? term : 0;
        next.paidOff = next.months > 0 ? next.starts.adding({ months: next.months - 1 }) : undefined;
      }
    }
    this.schedules = schedules;
  }

  /** What's still owed on a purchase's loan after `paid` monthly payments. */
  static balance(s: EventSchedule, paid: number): number {
    const k = Math.min(Math.max(0, paid), s.months);
    if (s.loan <= 0 || k >= s.months) return 0;
    const r = (s.event.purchase?.ratePct ?? 0) / 100 / 12;
    if (!(r > 0)) return s.loan - s.payment * k;
    const grown = Math.pow(1 + r, k);
    return Math.max(0, s.loan * grown - (s.payment * (grown - 1)) / r);
  }

  /** What a purchase is worth in a year, in that year's dollars: its price (as worked out), changed by its appreciation each year since it was bought. */
  value(s: EventSchedule, year: number): number {
    const p = s.event.purchase;
    if (!p) return 0;
    return Math.max(0, s.price) * Math.pow(1 + p.appreciationPct / 100, year - s.event.year);
  }

  /** What's still owed on a purchase's loan at the end of a month. */
  owed(s: EventSchedule, m: MonthKey): number {
    const elapsed = index(m) - index(s.starts) + 1;
    const paid = elapsed - s.defer;
    if (paid > 0) return EventPlan.balance(s, paid);
    // Before the first payment of a loan that waits, what's borrowed grows with its interest.
    if (s.defer > 0 && elapsed > 0) return s.price * Math.pow(1 + Math.max(0, (s.event.purchase?.ratePct ?? 0) / 100 / 12), Math.min(elapsed, s.defer));
    return s.defer > 0 ? s.price : s.loan;
  }

  /** Whether what an event bought or borrowed is there at the end of a month: begun, and not yet sold. */
  private holds(s: EventSchedule, t: number): boolean {
    return t >= index(s.starts) && (!s.sold || t < index(s.sold));
  }

  /** What's owed on every event's loan at the end of a month: mortgages, car loans, and loans on their own. Part of net worth. */
  loansOwed(m: MonthKey): number {
    const t = index(m);
    let total = 0;
    // A home's loan (the mortgage) isn't counted as debt, as the home's value isn't counted: its payments are in the budget.
    for (const s of this.schedules) if (s.loan > 0 && s.event.purchase?.kind !== 'home' && this.holds(s, t)) total += this.owed(s, m);
    return total;
  }

  /**
   * What the things bought are worth at the end of a month, until they're sold: the other side of their loans
   * in net worth. The home kept for good (`retirementHome`) is never counted, and a loan on its own buys nothing.
   */
  worth(m: MonthKey): number {
    const t = index(m);
    let total = 0;
    for (const s of this.schedules) {
      const p = s.event.purchase;
      // A home is in neither side of net worth: not its value, not its mortgage.
      if (!p || PurchaseKind.isLoan(p.kind) || p.kind === 'home' || p.retirementHome || !this.holds(s, t)) continue;
      total += this.value(s, m.year);
    }
    return total;
  }

  private inflation(year: number): number {
    return Math.pow(1 + this.infl, year - this.start.year);
  }

  /** Day-one money in a month, as a net cost: costs and windfalls, down payments, less what a sale leaves in hand. */
  upfront(m: MonthKey): number {
    const t = index(m);
    let total = 0;
    for (const s of this.schedules) {
      const e = s.event;
      if (e.purchase) {
        if (t === index(s.starts)) total += s.down - s.received;
        if (s.sold && t === index(s.sold)) total -= s.proceeds;
      } else if (e.applies(m.year)) {
        // One that repeats lands in its own month each year; this year, never before the current month.
        const month = m.year === this.start.year ? Math.max(e.month ?? 1, this.start.month) : (e.month ?? 1);
        if (month === m.month) total += (e.kind === 'expense' ? 1 : -1) * e.amount * this.inflation(m.year);
      }
    }
    return total;
  }

  /** What the events add to the budget in a month, line by line: loan payments and running costs. */
  lines(m: MonthKey): EventLine[] {
    const t = index(m);
    const out: EventLine[] = [];
    for (const s of this.schedules) {
      const from = index(s.starts);
      const until = s.sold ? index(s.sold) : Infinity;
      if (t < from || t >= until) continue;
      const e = s.event;
      if (t - from >= s.defer && t - from - s.defer < s.months) out.push({ event: e, name: 'Loan payment', categoryId: e.purchase?.categoryId, amount: s.payment, loan: true });
      for (const c of e.costs ?? []) {
        const begins = Math.round((c.afterYears ?? 0) * 12);
        if (t - from < begins || (c.years > 0 && t - from >= begins + Math.round(c.years * 12))) continue;
        out.push({ event: e, name: c.name, categoryId: c.categoryId, amount: c.monthly * this.inflation(m.year), loan: false });
      }
    }
    return out;
  }

  /** The month's loan payments and running costs, summed. */
  totals(m: MonthKey): { loans: number; costs: number } {
    let loans = 0, costs = 0;
    for (const l of this.lines(m)) {
      if (l.loan) loans += l.amount;
      else costs += l.amount;
    }
    return { loans, costs };
  }

  /** What the events add to one budget group in a month. */
  added(categoryId: string, m: MonthKey): number {
    let total = 0;
    for (const l of this.lines(m)) if (l.categoryId === categoryId) total += l.amount;
    return total;
  }

  schedule(id: string): EventSchedule | undefined {
    return this.schedules.find((s) => s.event.id === id);
  }
}
