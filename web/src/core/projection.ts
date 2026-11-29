import { DebtSim } from './debts.ts';
import { LocalDate, MonthKey } from './localDate.ts';
import { AccountKind, LedgerData, PayMonth } from './models.ts';
import type { Account, Bucket, Owner, Scenario, Settings } from './models.ts';
import { Plan } from './plan.ts';
import { max, min, order } from './support.ts';

/** One account's money movement in a projection period. */
export class AccountFlow {
  /** Planned contributions, net RSU vests, surplus or reserve top-ups, and the employer's match: everything put in. */
  added: number;
  /** The employer's 401k match, inside `added`. */
  matched: number;
  /** Interest, market return or appreciation earned. */
  growth: number;
  /** Taken out to cover a deficit. */
  withdrawn: number;
  /** Balance at the end of the period. */
  balance: number;

  constructor(init: { added?: number; matched?: number; growth?: number; withdrawn?: number; balance?: number } = {}) {
    this.added = init.added ?? 0;
    this.matched = init.matched ?? 0;
    this.growth = init.growth ?? 0;
    this.withdrawn = init.withdrawn ?? 0;
    this.balance = init.balance ?? 0;
  }
}

/**
 * An account the projection tracks. Ids starting with "projection." are placeholders for money that has
 * no account yet (surplus with no brokerage account, a cash reserve with no cash account).
 */
export class ProjectedAccount {
  id: string;
  name: string;
  kind: AccountKind;

  constructor(init: { id: string; name: string; kind: AccountKind }) {
    this.id = init.id;
    this.name = init.name;
    this.kind = init.kind;
  }

  get bucket(): Bucket {
    return AccountKind.bucket(this.kind);
  }

  get isPlaceholder(): boolean {
    return this.id.startsWith('projection.');
  }
}

export interface ProjectionPointInit {
  index: number;
  year: number;
  month?: number | undefined;
  months: number;
  end: LocalDate;
  retired: boolean;
  gross?: number;
  partnerGross?: number;
  taxes?: number;
  spending?: number;
  living?: number;
  events?: number;
  debtPayments?: number;
  contributions?: number;
  surplus?: number;
  cash?: number;
  invested?: number;
  retirement?: number;
  property?: number;
  debt?: number;
  shortfall?: number;
  held?: number;
  loans?: number;
  owned?: number;
  fiNumber?: number;
  deflator?: number;
  accounts?: Map<string, AccountFlow>;
}

/** One period of the projection: a month, a calendar year, or "now". */
export class ProjectionPoint {
  index: number;
  year: number;
  /** Set for monthly points. */
  month: number | undefined;
  /** Months of flows in this point (0 for "now"; under 12 for the current partial year). */
  months: number;
  /** Last day of the period (today for "now"); balances are as of this date. */
  end: LocalDate;
  retired: boolean;
  // Flows during the period.
  gross: number;
  /** The partner's share of `gross`: their salaries and RSUs (`IncomeSource.owner`). */
  partnerGross: number;
  taxes: number;
  spending: number;
  /** The spending independence is measured by: `spending` less a child's running costs and a home's loan payments. */
  living: number;
  /** Net life-event impact (positive = cost). */
  events: number;
  debtPayments: number;
  contributions: number;
  /** Take-home minus everything above. Positive is saved; negative is drawn from savings. */
  surplus: number;
  // Balances.
  cash: number;
  invested: number;
  retirement: number;
  /** Property accounts, and what the things bought with life events are worth (`owned`). */
  property: number;
  /** What's owed: the debts, and the loans that came with life events (`loans`). */
  debt: number;
  /** Spending the plan couldn't fund from any account, accumulated. */
  shortfall: number;
  /** What sits in accounts that don't count yet (`Account.availableFromYear`); in none of the balances above. */
  held: number;
  /** What's owed on life events' loans (a mortgage, a car loan, a loan on its own); inside `debt`. */
  loans: number;
  /** What the things bought with life events are worth until they're sold, the retirement home left out; inside `property`. */
  owned: number;
  fiNumber: number;
  /** Divide by this to convert to today's dollars. */
  deflator: number;
  /** Per account (`ProjectionResult.accounts` ids). */
  accounts: Map<string, AccountFlow>;

  constructor(init: ProjectionPointInit) {
    this.index = init.index;
    this.year = init.year;
    this.month = init.month;
    this.months = init.months;
    this.end = init.end;
    this.retired = init.retired;
    this.gross = init.gross ?? 0;
    this.partnerGross = init.partnerGross ?? 0;
    this.taxes = init.taxes ?? 0;
    this.spending = init.spending ?? 0;
    this.living = init.living ?? 0;
    this.events = init.events ?? 0;
    this.debtPayments = init.debtPayments ?? 0;
    this.contributions = init.contributions ?? 0;
    this.surplus = init.surplus ?? 0;
    this.cash = init.cash ?? 0;
    this.invested = init.invested ?? 0;
    this.retirement = init.retirement ?? 0;
    this.property = init.property ?? 0;
    this.debt = init.debt ?? 0;
    this.shortfall = init.shortfall ?? 0;
    this.held = init.held ?? 0;
    this.loans = init.loans ?? 0;
    this.owned = init.owned ?? 0;
    this.fiNumber = init.fiNumber ?? 0;
    this.deflator = init.deflator ?? 1;
    this.accounts = init.accounts ?? new Map();
  }

  get id(): number {
    return this.index;
  }

  get assets(): number {
    return this.cash + this.invested + this.retirement + this.property;
  }

  get netWorth(): number {
    return this.assets - this.debt - this.shortfall;
  }

  get investable(): number {
    return this.invested + this.retirement;
  }

  get takeHome(): number {
    return this.gross - this.taxes;
  }

  /** Actual account draws in this period; excludes any deficit that remained unfunded. */
  get withdrawn(): number {
    let total = 0;
    for (const flow of this.accounts.values()) total += flow.withdrawn;
    return total;
  }

  /** Swift `withdrawn(from:)`: the draws from some accounts. */
  withdrawnFrom(sources: ProjectedAccount[]): number {
    let total = 0;
    for (const source of sources) total += this.accounts.get(source.id)?.withdrawn ?? 0;
    return total;
  }

  get savingsRate(): number | undefined {
    return this.takeHome > 0 ? (this.contributions + max(0, this.surplus)) / this.takeHome : undefined;
  }

  get monthKey(): MonthKey | undefined {
    return this.month === undefined ? undefined : new MonthKey(this.year, this.month);
  }

  get isNow(): boolean {
    return this.months === 0;
  }
}

export class ProjectionResult {
  /** "Now", then one point per calendar year (the first may be partial). */
  points: ProjectionPoint[];
  /** Every simulated month, starting with the current one. */
  monthly: ProjectionPoint[];
  /** Accounts tracked in `ProjectionPoint.accounts`, in display order. */
  accounts: ProjectedAccount[];
  scenario: Scenario | undefined;
  /** First calendar year that ends with net worth (no mortgage counted as debt) covering a year of spending at the withdrawal rate. */
  fiYear: number | undefined;
  /** First year the plan runs out of money. */
  shortfallYear: number | undefined;

  constructor(init: {
    points: ProjectionPoint[];
    monthly: ProjectionPoint[];
    accounts?: ProjectedAccount[];
    scenario?: Scenario | undefined;
    fiYear?: number | undefined;
    shortfallYear?: number | undefined;
  }) {
    this.points = init.points;
    this.monthly = init.monthly;
    this.accounts = init.accounts ?? [];
    this.scenario = init.scenario;
    this.fiYear = init.fiYear;
    this.shortfallYear = init.shortfallYear;
  }

  get end(): ProjectionPoint {
    return this.points[this.points.length - 1]!;
  }

  get first(): ProjectionPoint {
    return this.points[0]!;
  }

  /** Swift `point(year:)` (a number: that calendar year's point) and `point(month:)` (a `MonthKey`: that month's). */
  point(period: number | MonthKey): ProjectionPoint | undefined {
    if (typeof period === 'number') return this.points.find((p) => !p.isNow && p.year === period);
    return this.monthly.find((p) => p.month !== undefined && p.year === period.year && p.month === period.month);
  }
}

interface Slot {
  account: ProjectedAccount;
  source: Account | undefined;
  balance: number;
  returnPct: number;
  flow: AccountFlow;
}

export const Projection = {
  /** Simulates month by month from the current month through the end of `projectionEndYear`. */
  run(input: LedgerData, scenario: Scenario | undefined, today: LocalDate = LocalDate.today()): ProjectionResult {
    const data = input.applying(scenario).resolveAccess();
    const s = data.resolvedSettings;
    const start = today.monthKey;
    const baseYear = start.year;
    const endYear = max(baseYear, s.projectionEndYear);
    const incomeAdj = 1 + (scenario?.incomePct ?? 0) / 100;
    const spendAdj = 1 + (scenario?.spendPct ?? 0) / 100;
    const infl = s.inflationPct / 100;
    const categories = data.categories.filter((c) => !c.archived);

    // Every account keeps its own balance and return, unless the scenario sets a return for its type.
    const slots: Slot[] = data.liveAccounts.map((a) => ({
      account: new ProjectedAccount({ id: a.id, name: a.name, kind: a.kind }),
      source: a,
      balance: a.balance,
      returnPct: scenario?.returnFor(a.kind) ?? a.returnPct,
      flow: new AccountFlow(),
    }));
    // The cash reserve fills the best-paying cash account; deficits draw the lowest-paying first.
    if (!slots.some((slot) => slot.account.bucket === 'cash')) {
      slots.push({
        account: new ProjectedAccount({ id: 'projection.cash', name: 'Cash reserve', kind: 'cash' }),
        source: undefined,
        balance: 0,
        returnPct: 0,
        flow: new AccountFlow(),
      });
    }
    const cashSlots = slots.filter((slot) => slot.account.bucket === 'cash');
    let reserveSlot = cashSlots[0]!;
    for (const slot of cashSlots) if (reserveSlot.returnPct < slot.returnPct) reserveSlot = slot;
    // Surplus goes to the first brokerage-type account (or a placeholder).
    let surplusSlot = slots.find((slot) => slot.account.bucket === 'invested');
    if (!surplusSlot) {
      surplusSlot = {
        account: new ProjectedAccount({ id: 'projection.invested', name: 'New investments', kind: 'brokerage' }),
        source: undefined,
        balance: 0,
        returnPct: scenario?.returnFor('brokerage') ?? 6,
        flow: new AccountFlow(),
      };
      slots.push(surplusSlot);
    }
    const debts = new DebtSim(data.debts, s.debtStrategy, s.extraDebtPayment);
    // Life events: what lands on day one, and what each adds to the budget every month after.
    const lifeEvents = data.eventPlan(start);

    // An account held back until a later year (a 401k until 65) grows and takes contributions, but until that
    // year it's in no total and pays for nothing.
    const held = (slot: Slot, year: number): boolean => slot.source?.isHeld(year) ?? false;
    const total = (bucket: Bucket, year: number): number => {
      let sum = 0;
      for (const slot of slots) if (slot.account.bucket === bucket && !held(slot, year)) sum += slot.balance;
      return sum;
    };
    // Independence: a year of `living` (the budget's spending without a child's running costs or the mortgage's
    // payments; never one-off costs or debt payments) times the inverse of the safe withdrawal rate. A part
    // year is scaled to 12 months.
    const fiNumber = (spending: number, months: number): number =>
      s.safeWithdrawalPct > 0 && months > 0 ? ((spending / months) * 12) / (s.safeWithdrawalPct / 100) : 0;
    // `at` is the month the balances are as of the end of (the month before this one, for "now").
    const snapshot = (p: ProjectionPoint, shortfall: number, elapsed: number, at: MonthKey): void => {
      p.cash = total('cash', p.year);
      p.invested = total('invested', p.year);
      p.retirement = total('retirement', p.year);
      // A life event's loan is owed like any debt, and what it bought counts at its value until it's sold.
      p.loans = lifeEvents.loansOwed(at);
      p.owned = lifeEvents.worth(at);
      p.property = total('property', p.year) + p.owned;
      p.debt = debts.total + p.loans;
      p.shortfall = shortfall;
      p.held = 0;
      for (const slot of slots) if (held(slot, p.year)) p.held += slot.balance;
      p.fiNumber = fiNumber(p.living, p.months);
      p.deflator = Math.pow(1 + infl, elapsed / 12);
      for (const slot of slots) {
        let flow = p.accounts.get(slot.account.id);
        if (!flow) p.accounts.set(slot.account.id, (flow = new AccountFlow()));
        flow.balance = slot.balance;
      }
    };
    const blank = (index: number, year: number, end: LocalDate): ProjectionPoint =>
      new ProjectionPoint({ index, year, months: 0, end, retired: false });

    const now = blank(0, baseYear, today);
    now.retired = Projection.isRetired(s, baseYear);
    snapshot(now, 0, 0, start.adding({ months: -1 }));
    const points = [now];
    const monthly: ProjectionPoint[] = [];
    let shortfall = 0.0;
    let year = blank(1, baseYear, today);
    let m = start;
    let elapsed = 0;

    const add = (slot: Slot, amount: number): void => {
      slot.balance += amount;
      slot.flow.added += amount;
    };
    const take = (slot: Slot, need: number): number => {
      const t = min(need, max(0, slot.balance));
      slot.balance -= t;
      slot.flow.withdrawn += t;
      return t;
    };

    while (m.year <= endYear) {
      elapsed += 1;
      const yearsIn = m.year - baseYear;
      const retired = Projection.isRetired(s, m.year);
      for (const slot of slots) slot.flow = new AccountFlow();

      // Salary taxed after the 401k/HSA taken from it (those land in their accounts as contributions below).
      // Each person's pay stops in their own retirement year (the partner's follows yours unless set).
      const working = (owner: Owner): boolean => !s.isRetired(owner, m.year);
      const salaries = data.incomes.filter((i) => i.enabled && !i.isRSU && working(i.resolvedOwner));
      const salary = salaries.length ? data.pay(m, { baseYear, scale: incomeAdj, sources: salaries }) : new PayMonth();
      const pay = salary.gross;
      let partnerGross = 0.0;
      for (const i of salaries) if (i.resolvedOwner === 'partner') partnerGross += data.grossIncome(i, m, baseYear) * incomeAdj;
      // RSUs keep vesting on their schedule (even in retirement); the shares after tax go straight into an account.
      let rsuGross = 0.0, rsuTax = 0.0;
      const rsuDeposits: { slot: Slot; amount: number }[] = [];
      for (const r of data.incomes) {
        if (!r.isRSU) continue;
        const v = data.grossIncome(r, m, baseYear);
        if (!(v > 0)) continue;
        rsuGross += v;
        const owner = Plan.rsuOwner(r, data);
        if (owner === 'partner') partnerGross += v;
        const target =
          slots.find(
            (slot) => slot.source !== undefined && slot.account.id === r.depositAccountId && slot.account.bucket !== 'cash',
          ) ?? surplusSlot;
        const rate = data.rsuTaxRate(owner, m, baseYear, incomeAdj);
        rsuTax += v * rate;
        rsuDeposits.push({ slot: target, amount: v * (1 - rate) });
      }
      const gross = pay + rsuGross;
      const taxes = salary.taxes + rsuTax;
      // What life events add to the budget: running costs are spending like any other (and, once retired, part
      // of retirement spending); a loan payment is owed either way and isn't scaled by the scenario.
      const added = lifeEvents.totals(m);
      // What independence is measured by leaves out a child's running costs (they end) and a home's loan
      // payments (the mortgage's principal and interest): what's left of the event lines is this.
      let costsKept = 0, loansKept = 0;
      for (const l of lifeEvents.lines(m)) {
        if (l.loan) { if (l.event.purchase?.kind !== 'home') loansKept += l.amount; }
        else if (!l.event.isChild) costsKept += l.amount;
      }
      let spending: number, living: number;
      if (retired && s.retirementSpendMonthly !== undefined) {
        const flat = s.retirementSpendMonthly * Math.pow(1 + infl, yearsIn) * spendAdj;
        spending = flat + added.loans;
        living = flat + loansKept;
      } else {
        // A group that stops at retirement spends nothing from then, and is never in what independence needs.
        let budget = 0, kept = 0;
        for (const c of categories) {
          const v = Plan.categoryBudget(c, m, baseYear, s.inflationPct);
          if (!(c.endsAtRetirement && retired)) budget += v;
          if (!c.endsAtRetirement) kept += v;
        }
        spending = (budget + added.costs) * spendAdj + added.loans;
        living = (kept + costsKept) * spendAdj + loansKept;
      }
      const events = lifeEvents.upfront(m);
      const debtPayments = debts.step();

      for (const slot of slots) {
        const g = slot.balance * (Math.pow(1 + slot.returnPct / 100, 1.0 / 12) - 1);
        slot.balance += g;
        slot.flow.growth = g;
      }

      // A 401k or HSA is paid from its owner's pay, so it takes contributions while they work; any other
      // account takes them until you retire.
      let contributions = 0.0;
      for (const slot of slots) {
        if (!slot.source) continue;
        if (slot.source.isPayroll ? !working(slot.source.resolvedOwner) : retired) continue;
        const c = data.contribution(slot.source, m, baseYear);
        if (c !== 0) {
          add(slot, c);
          contributions += c;
        }
        // The employer's match lands in the 401k on top; it never passed through pay, so it's not in the month's flows.
        const match = data.employerMatch(slot.source, m, baseYear);
        if (match > 0) {
          add(slot, match);
          slot.flow.matched += match;
        }
      }
      for (const d of rsuDeposits) {
        add(d.slot, d.amount);
        contributions += d.amount;
      }
      // The month's own money: what's left of pay after spending, debts and contributions.
      const operating = gross - taxes - spending - debtPayments - contributions;
      const surplus = operating - events;

      const lockedUntil = s.retirementWithdrawalStartYear;
      const firstFrom = s.retirementFirstWithdrawalYear;
      const retirementAllowed = lockedUntil === undefined ? true : m.year >= lockedUntil;
      const retirementFirst = retirementAllowed && (firstFrom === undefined ? false : m.year >= firstFrom);
      let need = 0;
      const open = (slot: Slot): boolean => need > 0 && !held(slot, m.year);
      const drawInvested = (): void => {
        for (const slot of slots) if (slot.account.bucket === 'invested' && open(slot)) need -= take(slot, need);
      };
      const drawRetirement = (): void => {
        for (const slot of slots) if (slot.account.bucket === 'retirement' && open(slot)) need -= take(slot, need);
      };
      // A 401k or HSA whose year comes from its owner's age (`Account.accessYear`) is theirs to draw on from that
      // year, before cash and investments: their 401k, then their HSA. While only one of you is retired and past
      // that year it comes from them; once you both are, each deficit is split down the middle, and what one
      // side can't cover the other does.
      const personal = (slot: Slot): boolean =>
        slot.account.bucket === 'retirement' && slot.source?.accessYear !== undefined && slot.source.availableFromYear === undefined;
      const drawPersonal = (): void => {
        if (!retirementAllowed || !(need > 0)) return;
        const of = (owner: Owner): Slot[] => slots
          .filter((slot) => personal(slot) && slot.source!.resolvedOwner === owner && !held(slot, m.year))
          .sort((a, b) => (a.account.kind === 'hsa' ? 1 : 0) - (b.account.kind === 'hsa' ? 1 : 0));
        const from = (list: Slot[], amount: number): number => {
          let left = amount;
          for (const slot of list) if (left > 0) left -= take(slot, left);
          return amount - left;
        };
        const mine = of('me'), theirs = of('partner');
        const bothRetired = s.isRetired('me', m.year) && s.isRetired('partner', m.year);
        if (bothRetired && mine.length && theirs.length) {
          const half = need / 2;
          need -= from(mine, half) + from(theirs, half);
        }
        // The rest (or all of it, before you've both retired): whoever is retired first, then the other.
        const owners: Owner[] = s.isRetired('partner', m.year) && !s.isRetired('me', m.year) ? ['partner', 'me'] : ['me', 'partner'];
        for (const owner of owners) if (need > 0) need -= from(owner === 'me' ? mine : theirs, need);
      };

      // A life event's day-one money moves through investments, never cash (the emergency fund): a cost is paid
      // from them (then from retirement accounts, where they're allowed), and a windfall or a sale lands in them.
      if (events > 0) {
        need = events;
        drawInvested();
        drawPersonal();
        if (retirementAllowed) drawRetirement();
        shortfall += need;
      } else if (events < 0) {
        const repay = min(shortfall, -events);
        shortfall -= repay;
        if (-events - repay > 0) add(surplusSlot, -events - repay);
      }

      if (operating >= 0) {
        // What's left over first repays any earlier shortfall, then tops up the cash reserve, then is invested.
        const repay = min(shortfall, operating);
        shortfall -= repay;
        // The reserve: a percent of cash and taxable investments together once this month's money is placed, or
        // a set amount rising with inflation.
        const target = s.cashReservePct !== undefined
          ? (s.cashReservePct / 100) * (total('cash', m.year) + total('invested', m.year) + operating - repay)
          : s.cashReserveTarget * Math.pow(1 + infl, yearsIn);
        const toCash = min(operating - repay, max(0, target - total('cash', m.year)));
        if (toCash > 0) add(reserveSlot, toCash);
        const rest = operating - repay - toCash;
        if (rest > 0) add(surplusSlot, rest);
      } else {
        // Spending the month's pay doesn't cover: a 401k or HSA from the year its owner can draw on it, then
        // investments, then any other retirement account. Cash is never drawn: it's the emergency fund, so
        // what's left is unfunded.
        need = -operating;
        drawPersonal();
        if (retirementFirst) drawRetirement();
        drawInvested();
        if (retirementAllowed && !retirementFirst) drawRetirement();
        shortfall += need;
      }

      const p = new ProjectionPoint({
        index: elapsed - 1,
        year: m.year,
        month: m.month,
        months: 1,
        end: m.last,
        retired,
        gross,
        partnerGross,
        taxes,
        spending,
        living,
        events,
        debtPayments,
        contributions,
        surplus,
      });
      for (const slot of slots) p.accounts.set(slot.account.id, new AccountFlow(slot.flow));
      snapshot(p, shortfall, elapsed, m);
      monthly.push(p);

      year.year = m.year;
      year.months += 1;
      year.end = m.last;
      year.retired = retired;
      year.gross += gross;
      year.partnerGross += partnerGross;
      year.taxes += taxes;
      year.spending += spending;
      year.living += living;
      year.events += events;
      year.debtPayments += debtPayments;
      year.contributions += contributions;
      year.surplus += surplus;
      for (const slot of slots) {
        let flow = year.accounts.get(slot.account.id);
        if (!flow) year.accounts.set(slot.account.id, (flow = new AccountFlow()));
        flow.added += slot.flow.added;
        flow.matched += slot.flow.matched;
        flow.growth += slot.flow.growth;
        flow.withdrawn += slot.flow.withdrawn;
      }
      if (m.month === 12) {
        snapshot(year, shortfall, elapsed, m);
        points.push(year);
        year = blank(points.length, m.year + 1, m.last);
      }
      m = m.adding({ months: 1 });
    }

    // "Now" has no spending of its own: it reads the first month's.
    if (monthly[0]) now.fiNumber = monthly[0].fiNumber;
    const fiYear = points.find((p) => !p.isNow && p.fiNumber > 0 && p.netWorth >= p.fiNumber)?.year;
    const shortfallYear = monthly.find((p) => p.shortfall > 0.5)?.year;
    return new ProjectionResult({
      points,
      monthly,
      accounts: slots.map((slot) => slot.account),
      scenario,
      fiYear,
      shortfallYear,
    });
  },

  isRetired(s: Settings, year: number): boolean {
    return s.retirementYear !== undefined && year >= s.retirementYear;
  },
};

/** Swift `ScenarioComparison.Totals`. */
export interface ScenarioTotals {
  gross: number;
  taxes: number;
  spending: number;
  saved: number;
}

/** Two scenarios side by side. */
export class ScenarioComparison {
  a: ProjectionResult;
  b: ProjectionResult;

  /** From two finished projections. */
  constructor(a: ProjectionResult, b: ProjectionResult);
  /** Runs both scenarios on `data`. */
  constructor(data: LedgerData, a: Scenario | undefined, b: Scenario | undefined, today?: LocalDate);
  constructor(
    first: ProjectionResult | LedgerData,
    second: ProjectionResult | Scenario | undefined,
    third?: Scenario,
    today: LocalDate = LocalDate.today(),
  ) {
    if (first instanceof LedgerData) {
      this.a = Projection.run(first, second as Scenario | undefined, today);
      this.b = Projection.run(first, third, today);
    } else {
      this.a = first;
      this.b = second as ProjectionResult;
    }
  }

  static totals(r: ProjectionResult): ScenarioTotals {
    const out: ScenarioTotals = { gross: 0, taxes: 0, spending: 0, saved: 0 };
    for (const p of r.points.slice(1)) {
      out.gross += p.gross;
      out.taxes += p.taxes;
      out.spending = out.spending + p.spending + p.events;
      out.saved = out.saved + p.surplus + p.contributions;
    }
    return out;
  }

  /** Calendar years both projections cover. */
  get years(): number[] {
    const bYears = new Set(this.b.points.slice(1).map((p) => p.year));
    return this.a.points
      .slice(1)
      .map((p) => p.year)
      .filter((year) => bYears.has(year));
  }
}
