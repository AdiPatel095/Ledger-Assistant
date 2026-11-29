import { PaycheckCheck, SetAside } from './budget.ts';
import { arr, bool, cloneFields, dict, encodeFields, fields, int, num, oneOf, opt, str } from './codec.ts';
import type { Decoded, Decoder, JSONObject, Spec } from './codec.ts';
import { EventCost, EventPlan, Purchase } from './lifeEvents.ts';
import { Limits } from './limits.ts';
import { Taxes } from './taxes.ts';
import { LocalDate, MonthKey } from './localDate.ts';
import { Plan, overrideValue } from './plan.ts';
import type { Overrides } from './plan.ts';
import { compareStrings, contains, isEqual, lowercased, max, min, newUUID, order, trimWhitespaces } from './support.ts';

// Records are classes: fields are the Swift `Codable` property names, computed properties are getters.
// Swift structs are values (assigning one copies it); these are shared objects, so make an edited copy with
// `record.copy({ … })` instead of changing a record that sits in a `LedgerData`.
//
// Each record has `new X({ … })` (the Swift initializer with its defaults), `X.decode(json)` (throws
// `DecodingError` exactly where Swift's decoder fails), `encode()` (nil optionals left out) and `copy()`.

/** Every synced record kind. The value is the `type` field on the wire and in the server's `records` table. */
export type RecordType =
  | 'account'
  | 'category'
  | 'transaction'
  | 'recurring'
  | 'goal'
  | 'debt'
  | 'income'
  | 'lifeEvent'
  | 'scenario'
  | 'settings';
export const RecordType = {
  allCases: [
    'account',
    'category',
    'transaction',
    'recurring',
    'goal',
    'debt',
    'income',
    'lifeEvent',
    'scenario',
    'settings',
  ] as readonly RecordType[],
};

/** What every record class offers (Swift `LedgerRecord`). */
export interface LedgerRecord {
  readonly id: string;
  encode(): JSONObject;
}

/** A record class, as passed to `Envelope.decode`. */
export interface RecordClass<T extends LedgerRecord> {
  readonly recordType: RecordType;
  decode(json: unknown, path?: string): T;
}

export function newID(): string {
  return newUUID();
}

/** An initializer argument: the named fields are required, the rest have the Swift initializer's defaults. */
type Init<S extends Spec, Required extends keyof S> = { [K in Required]: Decoded<S>[K] } & {
  [K in Exclude<keyof S, Required>]?: Decoded<S>[K] | undefined;
};

const date: Decoder<LocalDate> = (value, path) => LocalDate.decode(value, path);

// MARK: - Accounts (assets)

export type AccountKind = 'checking' | 'savings' | 'cash' | 'brokerage' | 'retirement' | 'hsa' | 'property' | 'other';

const accountKinds: Record<AccountKind, { label: string; symbol: string; bucket: Bucket; defaultReturnPct: number }> = {
  checking: { label: 'Checking', symbol: 'building.columns', bucket: 'cash', defaultReturnPct: 0 },
  savings: { label: 'Savings', symbol: 'banknote', bucket: 'cash', defaultReturnPct: 3.5 },
  cash: { label: 'Cash', symbol: 'dollarsign.circle', bucket: 'cash', defaultReturnPct: 0 },
  brokerage: { label: 'Brokerage', symbol: 'chart.line.uptrend.xyaxis', bucket: 'invested', defaultReturnPct: 6 },
  retirement: { label: 'Retirement', symbol: 'beach.umbrella', bucket: 'retirement', defaultReturnPct: 6 },
  hsa: { label: 'HSA', symbol: 'cross.case', bucket: 'retirement', defaultReturnPct: 5 },
  property: { label: 'Property', symbol: 'house', bucket: 'property', defaultReturnPct: 3 },
  other: { label: 'Other', symbol: 'square.stack.3d.up', bucket: 'invested', defaultReturnPct: 6 },
};

export const AccountKind = {
  allCases: ['checking', 'savings', 'cash', 'brokerage', 'retirement', 'hsa', 'property', 'other'] as readonly AccountKind[],
  label(kind: AccountKind): string {
    return accountKinds[kind].label;
  },
  /** SF Symbol name used by the iPhone app. */
  symbol(kind: AccountKind): string {
    return accountKinds[kind].symbol;
  },
  bucket(kind: AccountKind): Bucket {
    return accountKinds[kind].bucket;
  },
  defaultReturnPct(kind: AccountKind): number {
    return accountKinds[kind].defaultReturnPct;
  },
};

/** Where money sits in the projection. */
export type Bucket = 'cash' | 'invested' | 'retirement' | 'property';
export const Bucket = {
  allCases: ['cash', 'invested', 'retirement', 'property'] as readonly Bucket[],
  label(bucket: Bucket): string {
    return { cash: 'Cash', invested: 'Invested', retirement: 'Retirement', property: 'Property' }[bucket];
  },
};

/** Whose income or payroll account it is. A payroll contribution comes out of its owner's own pay. */
export type Owner = 'me' | 'partner';
export const Owner = {
  allCases: ['me', 'partner'] as readonly Owner[],
  label(owner: Owner): string {
    return owner === 'me' ? 'You' : 'Partner';
  },
};

const accountSpec = {
  id: str,
  name: str,
  kind: oneOf(AccountKind.allCases),
  balance: num,
  returnPct: num,
  annualContribution: num,
  contributionGrowthPct: num,
  archived: bool,
  sortOrder: int,
  contributionOverrides: opt(dict(num)),
  payPct: opt(num),
  matchPct: opt(num),
  maxOut: opt(bool),
  owner: opt(oneOf(Owner.allCases)),
  availableFromYear: opt(int),
  follows: opt(str),
};
const accountKeys = Object.keys(accountSpec);
export type AccountInit = Init<typeof accountSpec, 'name' | 'kind'>;

export class Account implements LedgerRecord {
  static readonly recordType: RecordType = 'account';
  id: string;
  name: string;
  kind: AccountKind;
  balance: number;
  /** Expected yearly growth (interest, market return or appreciation). */
  returnPct: number;
  /** Planned yearly contribution while working (for example 401k deferrals). */
  annualContribution: number;
  contributionGrowthPct: number;
  archived: boolean;
  sortOrder: number;
  /** Contribution changes: "2028" = yearly amount from that year on; "2027-03" = that month only. */
  contributionOverrides: Overrides | undefined;
  /** Percent of gross salary paid in from each paycheck (401k, HSA). When set it replaces the yearly amount; month changes still win. */
  payPct: number | undefined;
  /** A 401k: what the employer adds, as a percent of what you put in (100 = matched dollar for dollar). It doesn't come out of pay. */
  matchPct: number | undefined;
  /** An HSA: put in the IRS family limit, shared with the other person's HSA by each one's share of pay, plus the 55+ catch-up. */
  maxOut: boolean | undefined;
  /** Whose paycheck a 401k/HSA comes from (undefined = you). */
  owner: Owner | undefined;
  /**
   * The calendar year this money can first be used (a 401k at 65). Before it the account is left out of net
   * worth and can't pay for a shortfall; it still grows and takes contributions. A fact about the account, the
   * same in every scenario.
   */
  availableFromYear: number | undefined;
  /**
   * The connected brokerage whose account value this balance follows ("robinhood"). The server sets the balance
   * whenever it reads that brokerage's positions, so it isn't typed. A fact about the account, the same in
   * every scenario.
   */
  follows: string | undefined;

  constructor(init: AccountInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.kind = init.kind;
    this.balance = init.balance ?? 0;
    this.returnPct = init.returnPct ?? AccountKind.defaultReturnPct(init.kind);
    this.annualContribution = init.annualContribution ?? 0;
    this.contributionGrowthPct = init.contributionGrowthPct ?? 0;
    this.archived = init.archived ?? false;
    this.sortOrder = init.sortOrder ?? 0;
    this.contributionOverrides = init.contributionOverrides;
    this.payPct = init.payPct;
    this.matchPct = init.matchPct;
    this.maxOut = init.maxOut;
    this.owner = init.owner;
    this.availableFromYear = init.availableFromYear;
    this.follows = init.follows;
    this.accessYear = (init as { accessYear?: number }).accessYear;
  }

  /**
   * The year its owner can first take money out without the early-withdrawal penalty, worked out from their
   * birth year by `LedgerData.resolveAccess` (a 401k: the year they turn 60, past 59½; an HSA: 65). Not saved.
   */
  accessYear: number | undefined;

  /** The year it starts to count: as typed (`availableFromYear`), else its owner's `accessYear`. */
  get heldUntil(): number | undefined {
    return this.availableFromYear ?? this.accessYear;
  }

  get resolvedOwner(): Owner {
    return this.owner ?? 'me';
  }

  /** Not counted yet in `year` (see `heldUntil`). */
  isHeld(year: number): boolean {
    const from = this.heldUntil;
    return from !== undefined && year < from;
  }

  /** Paid straight from the paycheck, so the bank never sees it. */
  get isPayroll(): boolean {
    return this.kind === 'retirement' || this.kind === 'hsa';
  }

  static decode(json: unknown, path = '$'): Account {
    return new Account(fields(json, accountSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, accountKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<AccountInit> = {}): Account {
    return new Account({ ...(cloneFields(this) as AccountInit), ...changes });
  }
}

// MARK: - Budget

/**
 * What a category's transactions are. Only spending categories have budgets and count as spending.
 * - credit: card statement credits (Resy, Lululemon…): tracked, and they cancel the purchase they paid for.
 * - transfer: card payments, moves between your own accounts, investing, money to and from people. Never spending or income.
 */
export type CategoryRole = 'spending' | 'income' | 'credit' | 'transfer';
export const CategoryRole = {
  allCases: ['spending', 'income', 'credit', 'transfer'] as readonly CategoryRole[],
};

const categorySpec = {
  id: str,
  name: str,
  symbol: str,
  color: int,
  monthlyBudget: num,
  growthPct: num,
  ownGrowth: opt(bool),
  endsAtRetirement: opt(bool),
  archived: bool,
  sortOrder: int,
  overrides: opt(dict(num)),
  parentId: opt(str),
  role: opt(oneOf(CategoryRole.allCases)),
  setAsideMonthly: opt(num),
  setAsideSince: opt(str),
};
const categoryKeys = Object.keys(categorySpec);
export type CategoryInit = Init<typeof categorySpec, 'name'>;

export class Category implements LedgerRecord {
  static readonly recordType: RecordType = 'category';
  id: string;
  name: string;
  symbol: string;
  /** Index into the app's category palette. */
  color: number;
  monthlyBudget: number;
  /** The yearly growth when `ownGrowth` is set; otherwise the group grows with the plan's inflation. */
  growthPct: number;
  /** The group grows at its own `growthPct` rather than with inflation. Undefined means with inflation. */
  ownGrowth: boolean | undefined;
  /** Nothing is spent on it once you retire (work costs, say), and it isn't in the independence target. */
  endsAtRetirement: boolean | undefined;
  archived: boolean;
  sortOrder: number;
  /** Budget changes: "2028" = monthly amount from that year on; "2027-12" = that month only. */
  overrides: Overrides | undefined;
  /** Set on a subcategory: its group. Budgets live on groups; transactions use subcategories. */
  parentId: string | undefined;
  /** undefined = spending. */
  role: CategoryRole | undefined;
  /**
   * Counted as spent on the 1st of every month from `setAsideSince` ("YYYY-MM") until real spending in this
   * category covers it (money promised every month, like support for parents).
   */
  setAsideMonthly: number | undefined;
  setAsideSince: string | undefined;

  constructor(init: CategoryInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.symbol = init.symbol ?? 'tag';
    this.color = init.color ?? 0;
    this.monthlyBudget = init.monthlyBudget ?? 0;
    this.growthPct = init.growthPct ?? 3;
    this.ownGrowth = init.ownGrowth;
    this.endsAtRetirement = init.endsAtRetirement;
    this.archived = init.archived ?? false;
    this.sortOrder = init.sortOrder ?? 0;
    this.overrides = init.overrides;
    this.parentId = init.parentId;
    this.role = init.role;
    this.setAsideMonthly = init.setAsideMonthly;
    this.setAsideSince = init.setAsideSince;
  }
  /** How fast the budget grows a year: its own rate, or the plan's inflation. */
  growthRate(inflationPct: number): number {
    return this.ownGrowth ? this.growthPct : inflationPct;
  }


  get resolvedRole(): CategoryRole {
    return this.role ?? 'spending';
  }

  /** A budget line: a top-level spending category. */
  get isBudgetGroup(): boolean {
    return this.parentId === undefined && this.resolvedRole === 'spending';
  }

  static decode(json: unknown, path = '$'): Category {
    return new Category(fields(json, categorySpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, categoryKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<CategoryInit> = {}): Category {
    return new Category({ ...(cloneFields(this) as CategoryInit), ...changes });
  }
}

export type FlowKind = 'expense' | 'income';
export const FlowKind = {
  allCases: ['expense', 'income'] as readonly FlowKind[],
};

const transactionSpec = {
  id: str,
  date,
  amount: num,
  kind: oneOf(FlowKind.allCases),
  payee: str,
  categoryId: opt(str),
  note: str,
  recurringId: opt(str),
  occurrence: opt(date),
  source: opt(str),
  account: opt(str),
  plaidName: opt(str),
  plaidCategory: opt(str),
  pending: opt(bool),
  reviewed: opt(bool),
  excluded: opt(bool),
  suggestedBy: opt(str),
  confidence: opt(num),
  creditId: opt(str),
  creditAmount: opt(num),
};
const transactionKeys = Object.keys(transactionSpec);
export type TransactionInit = Init<typeof transactionSpec, 'date' | 'amount' | 'payee'>;

export class Transaction implements LedgerRecord {
  static readonly recordType: RecordType = 'transaction';
  id: string;
  date: LocalDate;
  /** Always positive; `kind` gives the direction. */
  amount: number;
  kind: FlowKind;
  payee: string;
  categoryId: string | undefined;
  note: string;
  /** Set when the transaction settles a recurring bill or paycheck. */
  recurringId: string | undefined;
  occurrence: LocalDate | undefined;
  /** "plaid" for bank imports; undefined for entries made in the app. */
  source: string | undefined;
  /** Bank account it came from. */
  account: string | undefined;
  /** The bank's own description and category (Plaid personal finance category). */
  plaidName: string | undefined;
  plaidCategory: string | undefined;
  pending: boolean | undefined;
  /** false = the category is a suggestion waiting for review. undefined (manual entries) or true = confirmed. */
  reviewed: boolean | undefined;
  /** Not spending: transfers between accounts, card payments. */
  excluded: boolean | undefined;
  /** Who suggested the category: "memory", "classifier", "luna" or "starter". */
  suggestedBy: string | undefined;
  confidence: number | undefined;
  /** On a purchase a card credit paid for: the credit transaction and how much of this purchase it covered. */
  creditId: string | undefined;
  creditAmount: number | undefined;

  constructor(init: TransactionInit) {
    this.id = init.id ?? newID();
    this.date = init.date;
    this.amount = init.amount;
    this.kind = init.kind ?? 'expense';
    this.payee = init.payee;
    this.categoryId = init.categoryId;
    this.note = init.note ?? '';
    this.recurringId = init.recurringId;
    this.occurrence = init.occurrence;
    this.source = init.source;
    this.account = init.account;
    this.plaidName = init.plaidName;
    this.plaidCategory = init.plaidCategory;
    this.pending = init.pending;
    this.reviewed = init.reviewed;
    this.excluded = init.excluded;
    this.suggestedBy = init.suggestedBy;
    this.confidence = init.confidence;
    this.creditId = init.creditId;
    this.creditAmount = init.creditAmount;
  }

  /** Counts toward spending and income totals. */
  get counts(): boolean {
    return this.excluded !== true;
  }

  /** What this purchase cost after any card credit. */
  get netAmount(): number {
    return max(0, this.amount - (this.creditAmount ?? 0));
  }

  get needsReview(): boolean {
    return this.reviewed === false;
  }

  get isBank(): boolean {
    return this.source === 'plaid';
  }

  static decode(json: unknown, path = '$'): Transaction {
    return new Transaction(fields(json, transactionSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, transactionKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<TransactionInit> = {}): Transaction {
    return new Transaction({ ...(cloneFields(this) as TransactionInit), ...changes });
  }
}

export type Cadence = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly';
export const Cadence = {
  allCases: ['weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'] as readonly Cadence[],
  label(cadence: Cadence): string {
    return { weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' }[
      cadence
    ];
  },
  /** Average occurrences per month, for monthly cash-flow totals. */
  perMonth(cadence: Cadence): number {
    return { weekly: 52.0 / 12, biweekly: 26.0 / 12, monthly: 1, quarterly: 1.0 / 3, yearly: 1.0 / 12 }[cadence];
  },
};

const recurringSpec = {
  id: str,
  name: str,
  amount: num,
  kind: oneOf(FlowKind.allCases),
  categoryId: opt(str),
  cadence: oneOf(Cadence.allCases),
  anchor: date,
  endDate: opt(date),
  autopay: bool,
};
const recurringKeys = Object.keys(recurringSpec);
export type RecurringInit = Init<typeof recurringSpec, 'name' | 'amount' | 'anchor'>;

/** A bill, subscription or paycheck that repeats. */
export class Recurring implements LedgerRecord {
  static readonly recordType: RecordType = 'recurring';
  id: string;
  name: string;
  amount: number;
  kind: FlowKind;
  categoryId: string | undefined;
  cadence: Cadence;
  /** First due date; later occurrences are derived from it. */
  anchor: LocalDate;
  endDate: LocalDate | undefined;
  autopay: boolean;

  constructor(init: RecurringInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.amount = init.amount;
    this.kind = init.kind ?? 'expense';
    this.categoryId = init.categoryId;
    this.cadence = init.cadence ?? 'monthly';
    this.anchor = init.anchor;
    this.endDate = init.endDate;
    this.autopay = init.autopay ?? false;
  }

  static decode(json: unknown, path = '$'): Recurring {
    return new Recurring(fields(json, recurringSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, recurringKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<RecurringInit> = {}): Recurring {
    return new Recurring({ ...(cloneFields(this) as RecurringInit), ...changes });
  }
}

// MARK: - Goals and debts

export type GoalKind = 'goal' | 'sinkingFund';
export const GoalKind = {
  allCases: ['goal', 'sinkingFund'] as readonly GoalKind[],
  label(kind: GoalKind): string {
    return kind === 'goal' ? 'Savings goal' : 'Sinking fund';
  },
};

const goalSpec = {
  id: str,
  name: str,
  symbol: str,
  color: int,
  kind: oneOf(GoalKind.allCases),
  target: num,
  saved: num,
  targetDate: opt(date),
  archived: bool,
};
const goalKeys = Object.keys(goalSpec);
export type GoalInit = Init<typeof goalSpec, 'name' | 'target'>;

export class Goal implements LedgerRecord {
  static readonly recordType: RecordType = 'goal';
  id: string;
  name: string;
  symbol: string;
  color: number;
  kind: GoalKind;
  target: number;
  saved: number;
  targetDate: LocalDate | undefined;
  archived: boolean;

  constructor(init: GoalInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.symbol = init.symbol ?? 'star';
    this.color = init.color ?? 0;
    this.kind = init.kind ?? 'goal';
    this.target = init.target;
    this.saved = init.saved ?? 0;
    this.targetDate = init.targetDate;
    this.archived = init.archived ?? false;
  }

  static decode(json: unknown, path = '$'): Goal {
    return new Goal(fields(json, goalSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, goalKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<GoalInit> = {}): Goal {
    return new Goal({ ...(cloneFields(this) as GoalInit), ...changes });
  }
}

export type DebtKind = 'creditCard' | 'student' | 'auto' | 'mortgage' | 'personal' | 'other';
export const DebtKind = {
  allCases: ['creditCard', 'student', 'auto', 'mortgage', 'personal', 'other'] as readonly DebtKind[],
  label(kind: DebtKind): string {
    return {
      creditCard: 'Credit card',
      student: 'Student loan',
      auto: 'Auto loan',
      mortgage: 'Mortgage',
      personal: 'Personal loan',
      other: 'Other',
    }[kind];
  },
  /** SF Symbol name used by the iPhone app. */
  symbol(kind: DebtKind): string {
    return {
      creditCard: 'creditcard',
      student: 'graduationcap',
      auto: 'car',
      mortgage: 'house',
      personal: 'person',
      other: 'doc.text',
    }[kind];
  },
};

const debtSpec = {
  id: str,
  name: str,
  kind: oneOf(DebtKind.allCases),
  balance: num,
  aprPct: num,
  minPayment: num,
  archived: bool,
};
const debtKeys = Object.keys(debtSpec);
export type DebtInit = Init<typeof debtSpec, 'name' | 'balance' | 'aprPct' | 'minPayment'>;

export class Debt implements LedgerRecord {
  static readonly recordType: RecordType = 'debt';
  id: string;
  name: string;
  kind: DebtKind;
  balance: number;
  aprPct: number;
  minPayment: number;
  archived: boolean;

  constructor(init: DebtInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.kind = init.kind ?? 'creditCard';
    this.balance = init.balance;
    this.aprPct = init.aprPct;
    this.minPayment = init.minPayment;
    this.archived = init.archived ?? false;
  }

  static decode(json: unknown, path = '$'): Debt {
    return new Debt(fields(json, debtSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, debtKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<DebtInit> = {}): Debt {
    return new Debt({ ...(cloneFields(this) as DebtInit), ...changes });
  }
}

// MARK: - Plan inputs

export type IncomeKind = 'salary' | 'rsu';
export const IncomeKind = {
  allCases: ['salary', 'rsu'] as readonly IncomeKind[],
  label(kind: IncomeKind): string {
    return kind === 'salary' ? 'Salary' : 'RSU grant';
  },
};

const incomeSpec = {
  id: str,
  name: str,
  annual: num,
  growthPct: num,
  bonus: num,
  bonusPct: opt(num),
  bonusStartYear: opt(int),
  startYear: int,
  endYear: opt(int),
  enabled: bool,
  overrides: opt(dict(num)),
  bonusOverrides: opt(dict(num)),
  kind: opt(oneOf(IncomeKind.allCases)),
  grant: opt(num),
  grantPct: opt(num),
  grantSalaryId: opt(str),
  vesting: opt(arr(num)),
  vestMonths: opt(arr(int)),
  depositAccountId: opt(str),
  depositMatch: opt(str),
  owner: opt(oneOf(Owner.allCases)),
};
const incomeKeys = Object.keys(incomeSpec);
export type IncomeSourceInit = Init<typeof incomeSpec, 'name' | 'annual' | 'startYear'>;

export class IncomeSource implements LedgerRecord {
  static readonly recordType: RecordType = 'income';
  id: string;
  name: string;
  /** Gross yearly salary in the start year. */
  annual: number;
  growthPct: number;
  bonus: number;
  /** Percentage of base salary instead of the fixed annual bonus, from the specified year. */
  bonusPct: number | undefined;
  bonusStartYear: number | undefined;
  startYear: number;
  /** Last year this income is received (inclusive). Undefined means through the plan's end. */
  endYear: number | undefined;
  enabled: boolean;
  /** Salary changes: "2028" = yearly salary from that year on; "2027-03" = total pay that month only. */
  overrides: Overrides | undefined;
  /** Bonus for a specific year ("2027"). */
  bonusOverrides: Overrides | undefined;
  /** undefined means salary. */
  kind: IncomeKind | undefined;
  /** RSU: grant value (at grant price). `growthPct` is the expected yearly stock growth. */
  grant: number | undefined;
  /** RSU refreshers: a new grant each year, sized from the linked salary's base pay. */
  grantPct: number | undefined;
  grantSalaryId: string | undefined;
  /** RSU: percent of the grant vesting in each year, starting at `startYear` (e.g. [25, 25, 25, 25]). */
  vesting: number[] | undefined;
  /** RSU: months shares vest in (default quarterly: 3, 6, 9, 12). */
  vestMonths: number[] | undefined;
  /** RSU: account the vested shares (after tax) go into; default the first brokerage account. */
  depositAccountId: string | undefined;
  /**
   * Text in the bank's description of this pay's deposits ("ACME PAYROLL"; several separated by commas), so the
   * paycheck check can compare expected take-home with what reached the bank.
   */
  depositMatch: string | undefined;
  /** undefined = you. */
  owner: Owner | undefined;

  constructor(init: IncomeSourceInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.annual = init.annual;
    this.growthPct = init.growthPct ?? 3;
    this.bonus = init.bonus ?? 0;
    this.bonusPct = init.bonusPct;
    this.bonusStartYear = init.bonusStartYear;
    this.startYear = init.startYear;
    this.endYear = init.endYear;
    this.enabled = init.enabled ?? true;
    this.overrides = init.overrides;
    this.bonusOverrides = init.bonusOverrides;
    this.kind = init.kind;
    this.grant = init.grant;
    this.grantPct = init.grantPct;
    this.grantSalaryId = init.grantSalaryId;
    this.vesting = init.vesting;
    this.vestMonths = init.vestMonths;
    this.depositAccountId = init.depositAccountId;
    this.depositMatch = init.depositMatch;
    this.owner = init.owner;
  }

  get resolvedOwner(): Owner {
    return this.owner ?? 'me';
  }

  get isRSU(): boolean {
    return this.kind === 'rsu';
  }

  /** Whether a bank deposit is this pay, by `depositMatch`. */
  matchesDeposit(t: Transaction): boolean {
    const match = this.depositMatch;
    if (t.kind !== 'income' || match === undefined) return false;
    const text = lowercased(t.payee + ' ' + (t.plaidName ?? ''));
    for (const piece of match.split(',')) {
      const word = lowercased(trimWhitespaces(piece));
      if (word !== '' && contains(text, word)) return true;
    }
    return false;
  }

  /** Swift `active(in:)`. */
  active(year: number): boolean {
    if (!this.enabled || year < this.startYear) return false;
    if (this.endYear !== undefined && year > this.endYear) return false;
    if (!this.isRSU) return true;
    if (year - this.startYear < (this.vesting?.length ?? 0)) return true;
    if (this.overrides === undefined) return false;
    const prefix = String(year);
    return Object.keys(this.overrides).some((key) => key.startsWith(prefix));
  }

  static decode(json: unknown, path = '$'): IncomeSource {
    return new IncomeSource(fields(json, incomeSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, incomeKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<IncomeSourceInit> = {}): IncomeSource {
    return new IncomeSource({ ...(cloneFields(this) as IncomeSourceInit), ...changes });
  }
}

const lifeEventSpec = {
  id: str,
  name: str,
  symbol: str,
  year: int,
  amount: num,
  kind: oneOf(FlowKind.allCases),
  years: int,
  month: opt(int),
  purchase: opt((value, path) => Purchase.decode(value, path)),
  costs: opt(arr((value, path) => EventCost.decode(value, path))),
};
const lifeEventKeys = Object.keys(lifeEventSpec);
export type LifeEventInit = Init<typeof lifeEventSpec, 'name' | 'year' | 'amount'>;

export class LifeEvent implements LedgerRecord {
  static readonly recordType: RecordType = 'lifeEvent';
  id: string;
  name: string;
  symbol: string;
  year: number;
  /** Positive amount; `kind` gives the direction (expense = cost, income = windfall). */
  amount: number;
  kind: FlowKind;
  /** Repeats yearly for this many years (1 = one-time). */
  years: number;
  /** Month it lands in (1–12); undefined means January. */
  month: number | undefined;
  /**
   * Set when the event buys something on a loan (a home, a car): `amount` is then the down payment, taken as
   * typed with no inflation added, and the loan payment and the sale of the one before it come from the event
   * (`EventPlan`).
   */
  purchase: Purchase | undefined;
  /** What the event adds to the budget every month afterwards (taxes, insurance, utilities, childcare). */
  costs: EventCost[] | undefined;

  constructor(init: LifeEventInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.symbol = init.symbol ?? 'sparkles';
    this.year = init.year;
    this.amount = init.amount;
    this.kind = init.kind ?? 'expense';
    this.years = init.years ?? 1;
    this.month = init.month;
    this.purchase = init.purchase;
    this.costs = init.costs;
  }

  /** A child being born: no purchase, not money coming in, and drawn or named as a child. */
  get isChild(): boolean {
    if (this.purchase || this.kind === 'income') return false;
    return ['stroller', 'figure.and.child.holdinghands'].includes(this.symbol) || /\b(child|baby|born|kid)/i.test(this.name);
  }

  /** Swift `applies(to:)`. */
  applies(year: number): boolean {
    return year >= this.year && year < this.year + max(1, this.years);
  }

  static decode(json: unknown, path = '$'): LifeEvent {
    return new LifeEvent(fields(json, lifeEventSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, lifeEventKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<LifeEventInit> = {}): LifeEvent {
    return new LifeEvent({ ...(cloneFields(this) as LifeEventInit), ...changes });
  }
}

export type DebtStrategy = 'avalanche' | 'snowball';
export const DebtStrategy = {
  allCases: ['avalanche', 'snowball'] as readonly DebtStrategy[],
  label(strategy: DebtStrategy): string {
    return strategy === 'avalanche' ? 'Avalanche' : 'Snowball';
  },
  detail(strategy: DebtStrategy): string {
    return strategy === 'avalanche'
      ? 'Highest interest first. Least interest paid.'
      : 'Smallest balance first. Quickest wins.';
  },
};

const settingsSpec = {
  id: str,
  federalTaxPct: num,
  stateTaxPct: num,
  ficaPct: num,
  inflationPct: num,
  cashReserveTarget: num,
  cashReservePct: opt(num),
  limitGrowthPct: opt(num),
  projectionEndYear: int,
  retirementYear: opt(int),
  retirementWithdrawalStartYear: opt(int),
  retirementFirstWithdrawalYear: opt(int),
  retirementSpendMonthly: opt(num),
  safeWithdrawalPct: num,
  activeScenarioId: opt(str),
  debtStrategy: oneOf(DebtStrategy.allCases),
  extraDebtPayment: num,
  birthYear: opt(int),
  partnerBirthYear: opt(int),
  partnerRetirementYear: opt(int),
  partnerChildPayPct: opt(num),
  taxBrackets: opt(bool),
  jointFilingFrom: opt(int),
};
const settingsKeys = Object.keys(settingsSpec);
export type SettingsInit = Init<typeof settingsSpec, 'projectionEndYear'>;

/** Singleton plan settings (id is always "settings"). */
export class Settings implements LedgerRecord {
  static readonly recordType: RecordType = 'settings';
  static readonly singletonID = 'settings';
  id: string;
  federalTaxPct: number;
  stateTaxPct: number;
  ficaPct: number;
  inflationPct: number;
  /** The cash reserve in today's dollars (it rises with inflation); used when `cashReservePct` isn't set. */
  cashReserveTarget: number;
  /** The cash reserve as a percent of what's in cash and taxable investments (retirement, property and debt left out). */
  cashReservePct: number | undefined;
  /** How fast the IRS 401k and HSA limits (and catch-ups) grow a year; undefined means 2%. Tax brackets follow inflation. */
  limitGrowthPct: number | undefined;
  projectionEndYear: number;
  /** First year without your salary. Undefined means no retirement in the plan. */
  retirementYear: number | undefined;
  /** Retirement and HSA accounts cannot fund deficits before this calendar year. */
  retirementWithdrawalStartYear: number | undefined;
  /** From this year, retirement/HSA accounts fund deficits before cash and taxable investments. */
  retirementFirstWithdrawalYear: number | undefined;
  /**
   * A flat month of spending from retirement on, in today's dollars, in place of the budget; also what the
   * independence target is worked out from. Undefined (the usual): the budget groups carry on in retirement.
   */
  retirementSpendMonthly: number | undefined;
  safeWithdrawalPct: number;
  activeScenarioId: string | undefined;
  debtStrategy: DebtStrategy;
  extraDebtPayment: number;
  /** The year you were born (and your partner's): a scenario with its own setup has its own. */
  birthYear: number | undefined;
  partnerBirthYear: number | undefined;
  /** First year without the partner's pay; undefined means it stops with yours (`retirementYear`). */
  partnerRetirementYear: number | undefined;
  /** The share of the partner's salary kept in a year a child is born (a child life event). */
  partnerChildPayPct: number;
  /**
   * Income tax by the federal brackets (single or joint, `jointFilingFrom`) and payroll tax by its own rules, on
   * each year's income; `federalTaxPct` and `ficaPct` are then unused. Undefined/false: the flat rates.
   */
  taxBrackets: boolean;
  /** The first year the two of you file jointly; before it (or when undefined) each files single. A scenario's own. */
  jointFilingFrom: number | undefined;

  constructor(init: SettingsInit) {
    this.id = init.id ?? Settings.singletonID;
    this.federalTaxPct = init.federalTaxPct ?? 18;
    this.stateTaxPct = init.stateTaxPct ?? 0;
    this.ficaPct = init.ficaPct ?? 7.65;
    this.inflationPct = init.inflationPct ?? 3;
    this.cashReserveTarget = init.cashReserveTarget ?? 20_000;
    this.cashReservePct = init.cashReservePct;
    this.limitGrowthPct = init.limitGrowthPct;
    this.projectionEndYear = init.projectionEndYear;
    this.retirementYear = init.retirementYear;
    this.retirementWithdrawalStartYear = init.retirementWithdrawalStartYear;
    this.retirementFirstWithdrawalYear = init.retirementFirstWithdrawalYear;
    this.retirementSpendMonthly = init.retirementSpendMonthly;
    this.safeWithdrawalPct = init.safeWithdrawalPct ?? 4;
    this.activeScenarioId = init.activeScenarioId;
    this.debtStrategy = init.debtStrategy ?? 'avalanche';
    this.extraDebtPayment = init.extraDebtPayment ?? 0;
    this.birthYear = init.birthYear;
    this.partnerBirthYear = init.partnerBirthYear;
    this.partnerRetirementYear = init.partnerRetirementYear;
    this.partnerChildPayPct = init.partnerChildPayPct ?? 50;
    this.taxBrackets = init.taxBrackets ?? false;
    this.jointFilingFrom = init.jointFilingFrom;
  }

  get totalTaxPct(): number {
    return this.federalTaxPct + this.stateTaxPct + this.ficaPct;
  }

  /** How fast the IRS 401k and HSA limits grow a year. */
  get limitGrowth(): number {
    return this.limitGrowthPct ?? 2;
  }

  /** Whether the two of you file jointly in `year`. */
  filesJointly(year: number): boolean {
    return this.jointFilingFrom !== undefined && year >= this.jointFilingFrom;
  }

  /** The first year without `owner`'s pay: yours is `retirementYear`, your partner's their own year or else yours. */
  retirementYearOf(owner: Owner): number | undefined {
    return owner === 'partner' ? this.partnerRetirementYear ?? this.retirementYear : this.retirementYear;
  }

  /** Whether `owner` is past their last working year in `year`. */
  isRetired(owner: Owner, year: number): boolean {
    const last = this.retirementYearOf(owner);
    return last !== undefined && year >= last;
  }

  /** Each person's age in `year` (the age they turn that year), when their birth year is known. */
  ages(year: number): { me: number | undefined; partner: number | undefined } {
    return {
      me: this.birthYear !== undefined ? year - this.birthYear : undefined,
      partner: this.partnerBirthYear !== undefined ? year - this.partnerBirthYear : undefined,
    };
  }

  static decode(json: unknown, path = '$'): Settings {
    return new Settings(fields(json, settingsSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, settingsKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<SettingsInit> = {}): Settings {
    return new Settings({ ...(cloneFields(this) as SettingsInit), ...changes });
  }
}

const scenarioPlanSpec = {
  incomes: arr((value, path) => IncomeSource.decode(value, path)),
  categories: arr((value, path) => Category.decode(value, path)),
  accounts: arr((value, path) => Account.decode(value, path)),
  lifeEvents: arr((value, path) => LifeEvent.decode(value, path)),
  settings: opt((value, path) => Settings.decode(value, path)),
};
const scenarioPlanKeys = Object.keys(scenarioPlanSpec);
export type ScenarioPlanInit = Init<typeof scenarioPlanSpec, never>;

function upsert<R extends LedgerRecord>(list: R[], record: R): void {
  const i = list.findIndex((item) => item.id === record.id);
  if (i >= 0) list[i] = record;
  else list.push(record);
}

function removeAll<R extends LedgerRecord>(list: R[], id: string): void {
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.id === id) list.splice(i, 1);
}

/**
 * A scenario's own copy of the plan inputs. When present it replaces the real plan inputs in projections;
 * account balances still come from the real accounts so every scenario starts from today.
 */
export class ScenarioPlan {
  incomes: IncomeSource[];
  categories: Category[];
  accounts: Account[];
  lifeEvents: LifeEvent[];
  settings: Settings | undefined;

  constructor(init: ScenarioPlanInit = {}) {
    this.incomes = init.incomes ?? [];
    this.categories = init.categories ?? [];
    this.accounts = init.accounts ?? [];
    this.lifeEvents = init.lifeEvents ?? [];
    this.settings = init.settings;
  }

  /** Swift `ScenarioPlan(copying:)`: a copy of the plan inputs in `data` (deep, so editing it leaves `data` alone). */
  static copying(data: LedgerData): ScenarioPlan {
    return new ScenarioPlan({
      incomes: data.incomes.map((r) => r.copy()),
      categories: data.categories.map((r) => r.copy()),
      accounts: data.accounts.map((r) => r.copy()),
      lifeEvents: data.lifeEvents.map((r) => r.copy()),
      settings: data.settings?.copy(),
    });
  }

  /** Replaces (or adds) one record in the copy. Returns false for record types a scenario doesn't hold. */
  put(record: LedgerRecord): boolean {
    if (record instanceof IncomeSource) upsert(this.incomes, record);
    else if (record instanceof Category && record.isBudgetGroup) upsert(this.categories, record); // subcategories are always real
    else if (record instanceof Account) upsert(this.accounts, record);
    else if (record instanceof LifeEvent) upsert(this.lifeEvents, record);
    else if (record instanceof Settings) this.settings = record;
    else return false;
    return true;
  }

  remove(record: LedgerRecord): boolean {
    if (record instanceof IncomeSource) removeAll(this.incomes, record.id);
    else if (record instanceof Category) removeAll(this.categories, record.id);
    else if (record instanceof Account) removeAll(this.accounts, record.id);
    else if (record instanceof LifeEvent) removeAll(this.lifeEvents, record.id);
    else return false;
    return true;
  }

  static decode(json: unknown, path = '$'): ScenarioPlan {
    return new ScenarioPlan(fields(json, scenarioPlanSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, scenarioPlanKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(): ScenarioPlan {
    return new ScenarioPlan(cloneFields(this) as ScenarioPlanInit);
  }
}

const scenarioSpec = {
  id: str,
  name: str,
  incomePct: num,
  spendPct: num,
  returnPct: opt(num),
  returns: opt(dict(num)),
  notes: str,
  sortOrder: int,
  plan: opt((value, path) => ScenarioPlan.decode(value, path)),
};
const scenarioKeys = Object.keys(scenarioSpec);
export type ScenarioInit = Init<typeof scenarioSpec, 'name'>;

export class Scenario implements LedgerRecord {
  static readonly recordType: RecordType = 'scenario';
  id: string;
  name: string;
  /** Percent adjustment to all income (for example -5). */
  incomePct: number;
  /** Percent adjustment to all spending. */
  spendPct: number;
  /** One market return for every invested and retirement account; undefined keeps each account's own rate. */
  returnPct: number | undefined;
  /**
   * A yearly return by account type (`AccountKind`, for example "retirement": 5). It comes ahead of `returnPct`;
   * a type that isn't listed keeps `returnPct` or each account's own rate.
   */
  returns: Record<string, number> | undefined;
  notes: string;
  sortOrder: number;
  /** The scenario's own setup; undefined means it follows the real plan (adjusted by the percentages above). */
  plan: ScenarioPlan | undefined;

  constructor(init: ScenarioInit) {
    this.id = init.id ?? newID();
    this.name = init.name;
    this.incomePct = init.incomePct ?? 0;
    this.spendPct = init.spendPct ?? 0;
    this.returnPct = init.returnPct;
    this.returns = init.returns;
    this.notes = init.notes ?? '';
    this.sortOrder = init.sortOrder ?? 0;
    this.plan = init.plan;
  }

  /** The yearly return this scenario sets for accounts of a type; undefined leaves each account its own rate. */
  returnFor(kind: AccountKind): number | undefined {
    const set = this.returns?.[kind];
    if (set !== undefined) return set;
    const bucket = AccountKind.bucket(kind);
    return bucket === 'invested' || bucket === 'retirement' ? this.returnPct : undefined;
  }

  static decode(json: unknown, path = '$'): Scenario {
    return new Scenario(fields(json, scenarioSpec, path));
  }

  encode(): JSONObject {
    return encodeFields(this, scenarioKeys);
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  copy(changes: Partial<ScenarioInit> = {}): Scenario {
    return new Scenario({ ...(cloneFields(this) as ScenarioInit), ...changes });
  }
}

/** A month of pay: gross, what is taken before tax, and the taxes. */
export class PayMonth {
  gross: number;
  /** 401k (and other retirement plans) paid from the paycheck before tax. */
  retirement: number;
  hsa: number;
  taxes: number;

  constructor(init: { gross?: number; retirement?: number; hsa?: number; taxes?: number } = {}) {
    this.gross = init.gross ?? 0;
    this.retirement = init.retirement ?? 0;
    this.hsa = init.hsa ?? 0;
    this.taxes = init.taxes ?? 0;
  }

  get pretax(): number {
    return this.retirement + this.hsa;
  }

  /** What reaches the bank. */
  get takeHome(): number {
    return this.gross - this.pretax - this.taxes;
  }
}

/** Optional arguments of `LedgerData.pay`. */
export interface PayOptions {
  /** Default: this year. */
  baseYear?: number | undefined;
  /** Limits it to some incomes (their share of the 401k/HSA). Default: every salary. */
  sources?: IncomeSource[] | undefined;
  /** Adjusts gross (scenarios). Default 1. */
  scale?: number | undefined;
  /** false leaves the 401k/HSA out. Default true. */
  contributing?: boolean | undefined;
}

function bySortOrderThenName(a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }): number {
  return order(a.sortOrder, b.sortOrder) || compareStrings(a.name, b.name);
}

const roleOrder: Record<CategoryRole, number> = { spending: 0, income: 1, credit: 2, transfer: 3 };

/** All live (non-deleted) records, the input to every engine. */
export class LedgerData {
  accounts: Account[] = [];
  /** Budget groups: top-level spending categories (the plan's budget lines). */
  categories: Category[] = [];
  /** Everything else: subcategories, and the income, card-credit and transfer groups. */
  subcategories: Category[] = [];
  transactions: Transaction[] = [];
  recurring: Recurring[] = [];
  goals: Goal[] = [];
  debts: Debt[] = [];
  incomes: IncomeSource[] = [];
  lifeEvents: LifeEvent[] = [];
  scenarios: Scenario[] = [];
  settings: Settings | undefined = undefined;

  /** A copy with its own lists that shares the records (Swift `var d = self`; replace records, don't edit them). */
  copy(): LedgerData {
    const d = new LedgerData();
    d.accounts = this.accounts.slice();
    d.categories = this.categories.slice();
    d.subcategories = this.subcategories.slice();
    d.transactions = this.transactions.slice();
    d.recurring = this.recurring.slice();
    d.goals = this.goals.slice();
    d.debts = this.debts.slice();
    d.incomes = this.incomes.slice();
    d.lifeEvents = this.lifeEvents.slice();
    d.scenarios = this.scenarios.slice();
    d.settings = this.settings;
    return d;
  }

  /** Swift `==`. */
  equals(other: LedgerData): boolean {
    return isEqual(this, other);
  }

  get resolvedSettings(): Settings {
    return this.settings ?? new Settings({ projectionEndYear: LocalDate.today().year + 30 });
  }

  get activeScenario(): Scenario | undefined {
    const active = this.resolvedSettings.activeScenarioId;
    return (
      this.scenarios.find((s) => s.id === active) ?? this.scenarios.slice().sort((a, b) => order(a.sortOrder, b.sortOrder))[0]
    );
  }

  /**
   * The plan inputs a scenario sees: its own setup if it has one (with today's real account balances), else
   * these. Without a setup it returns this same object.
   */
  applying(scenario: Scenario | undefined): LedgerData {
    const p = scenario?.plan;
    if (!p) return this;
    const d = this.copy();
    d.incomes = p.incomes.slice();
    // Budget groups added after the copy was made still exist here (with the real budget), so transactions
    // filed under them stay categorized in every scenario.
    d.categories = [...p.categories, ...this.categories.filter((c) => !p.categories.some((x) => x.id === c.id))];
    d.lifeEvents = p.lifeEvents.slice();
    const real = new Map<string, Account>();
    for (const a of this.accounts) if (!real.has(a.id)) real.set(a.id, a);
    d.accounts = [
      ...p.accounts.map((a) => {
        const r = real.get(a.id);
        if (!r) return a; // an account that only exists in the scenario
        return a.copy({ balance: r.balance, archived: r.archived, availableFromYear: r.availableFromYear, follows: r.follows });
      }),
      // Accounts opened since the copy; copies, since this scenario's birth years set their `accessYear`.
      ...this.accounts.filter((a) => !p.accounts.some((x) => x.id === a.id)).map((a) => a.copy()),
    ];
    // The partner's pay in a child's birth year is the household's, from the real settings. Birth years, the
    // year you file jointly from and retirement are the scenario's own.
    if (p.settings) {
      d.settings = p.settings.copy({ activeScenarioId: this.settings?.activeScenarioId, partnerChildPayPct: this.resolvedSettings.partnerChildPayPct });
    }
    d.resolveAccess();
    return d;
  }

  get allCategories(): Category[] {
    return [...this.categories, ...this.subcategories];
  }

  category(id: string | undefined): Category | undefined {
    if (id === undefined) return undefined;
    return this.categories.find((c) => c.id === id) ?? this.subcategories.find((c) => c.id === id);
  }

  /** Swift `group(of:)`: the group a category belongs to (itself for a group). */
  group(id: string | undefined): Category | undefined {
    const c = this.category(id);
    if (!c) return undefined;
    return (c.parentId !== undefined ? this.category(c.parentId) : undefined) ?? c;
  }

  /** Top-level groups of every role, in display order. */
  get groups(): Category[] {
    return this.allCategories
      .filter((c) => c.parentId === undefined && !c.archived)
      .sort((a, b) => order(roleOrder[a.resolvedRole], roleOrder[b.resolvedRole]) || bySortOrderThenName(a, b));
  }

  /** Swift `children(of:)`. */
  children(groupID: string): Category[] {
    return this.subcategories.filter((c) => c.parentId === groupID && !c.archived).sort(bySortOrderThenName);
  }

  /** "Food › Fast food", or the group name. */
  path(id: string | undefined): string | undefined {
    const c = this.category(id);
    if (!c) return undefined;
    const g = c.parentId !== undefined ? this.category(c.parentId) : undefined;
    return g ? `${g.name} › ${c.name}` : c.name;
  }

  /** Swift `role(of:)`. */
  role(t: Transaction): CategoryRole | undefined {
    return this.group(t.categoryId)?.resolvedRole;
  }

  /** Spending (positive) or a refund (negative) from one transaction; 0 when it isn't spending. */
  spending(t: Transaction): number {
    if (!t.counts) return 0;
    const role = this.role(t);
    if (t.kind === 'expense') return role === undefined || role === 'spending' ? t.netAmount : 0;
    return role === 'spending' ? -t.amount : 0; // a merchant refund
  }

  /** A purchase or refund that belongs in spending (uncategorized purchases included). */
  isSpending(t: Transaction): boolean {
    if (!t.counts) return false;
    const role = this.role(t);
    return t.kind === 'expense' ? role === undefined || role === 'spending' : role === 'spending';
  }

  /** Income from one transaction (refunds, credits and transfers aren't income). */
  income(t: Transaction): number {
    if (!t.counts || t.kind !== 'income') return 0;
    const role = this.role(t);
    return role === undefined || role === 'income' ? t.amount : 0;
  }

  /** The life events worked out from `start` (this month): day-one money, and what each adds to the budget. */
  eventPlan(start: MonthKey = LocalDate.today().monthKey): EventPlan {
    return new EventPlan(this.lifeEvents, this.resolvedSettings.inflationPct, start);
  }

  get liveAccounts(): Account[] {
    return this.accounts.filter((a) => !a.archived);
  }

  get liveDebts(): Debt[] {
    return this.debts.filter((d) => !d.archived && d.balance > 0.005);
  }

  /** What counts today: the live accounts, less the ones held back until a later year (`Account.availableFromYear`). */
  get assetsTotal(): number {
    const year = LocalDate.today().year;
    let total = 0;
    for (const a of this.liveAccounts) if (!a.isHeld(year)) total += a.balance;
    return total;
  }

  /** What sits in live accounts that don't count yet. */
  get heldTotal(): number {
    const year = LocalDate.today().year;
    let total = 0;
    for (const a of this.liveAccounts) if (a.isHeld(year)) total += a.balance;
    return total;
  }

  get debtTotal(): number {
    let total = 0;
    for (const d of this.liveDebts) total += d.balance;
    return total;
  }

  /** What's owed today on the loans that came with life events: a mortgage, a car loan, a loan on its own. */
  get loansTotal(): number {
    const month = LocalDate.today().monthKey;
    return this.eventPlan(month).loansOwed(month.adding({ months: -1 }));
  }

  /** What the things bought with life events are worth today; the retirement home is never counted. */
  get ownedTotal(): number {
    const month = LocalDate.today().monthKey;
    return this.eventPlan(month).worth(month.adding({ months: -1 }));
  }

  get netWorth(): number {
    return this.assetsTotal + this.ownedTotal - this.debtTotal - this.loansTotal;
  }

  /**
   * Planned contribution to an account: what you put in (from pay, for a 401k or HSA), never the employer's
   * match (`employerMatch`). For a month (`MonthKey`): a month change, else an HSA's share of the IRS limit
   * (`maxOut`), else its percent of that month's gross salary (a 401k's capped at the IRS deferral limit for its
   * owner's age), else its yearly amount / 12. For a year (a number): the twelve months added up.
   */
  contribution(a: Account, period: MonthKey | number, baseYear: number = LocalDate.today().year): number {
    if (typeof period === 'number') {
      let total = 0;
      for (let m = 1; m <= 12; m++) total += this.contribution(a, new MonthKey(period, m), baseYear);
      return total;
    }
    const change = overrideValue(a.contributionOverrides, period.key);
    if (change !== undefined) return change;
    // Worked out from pay: nothing once its owner has retired.
    const auto = (a.kind === 'hsa' && a.maxOut) || (a.isPayroll && (a.payPct ?? 0) > 0);
    if (auto && this.resolvedSettings.isRetired(a.resolvedOwner, period.year)) return 0;
    if (a.kind === 'hsa' && a.maxOut) return this.hsaShare(a, period, baseYear);
    const pct = a.payPct;
    if (pct !== undefined && pct > 0) {
      const c = (this.salaryOf(a.resolvedOwner, period, baseYear) * pct) / 100;
      if (a.kind !== 'retirement') return c;
      const s = this.resolvedSettings;
      return min(c, Limits.deferral(period.year, this.ageOf(a.resolvedOwner, period.year), s.limitGrowth) / 12);
    }
    return Plan.contribution(a, period, baseYear);
  }

  /** What the employer adds to a 401k: `matchPct` of what you put in. Not from pay, so not in take-home or taxes. */
  employerMatch(a: Account, period: MonthKey | number, baseYear: number = LocalDate.today().year): number {
    if (a.kind !== 'retirement' || !((a.matchPct ?? 0) > 0)) return 0;
    return (this.contribution(a, period, baseYear) * a.matchPct!) / 100;
  }

  /** The age `owner` turns in `year`, when their birth year is known. */
  ageOf(owner: Owner, year: number): number | undefined {
    const a = this.resolvedSettings.ages(year);
    return owner === 'partner' ? a.partner : a.me;
  }

  /** `owner`'s gross salary in a month (every enabled salary of theirs, RSUs left out). */
  private salaryOf(owner: Owner, month: MonthKey, baseYear: number): number {
    let gross = 0;
    for (const s of this.incomes) if (s.enabled && !s.isRSU && s.resolvedOwner === owner) gross += this.grossIncome(s, month, baseYear);
    return gross;
  }

  /**
   * An HSA put in at the IRS limit. Before the two of you file jointly (`Settings.jointFilingFrom`), each has the
   * self-only limit on their own; from then, the family limit, split between the people with such an HSA by
   * their share of the month's pay (someone retired, or not paid, takes none of it). Plus the owner's own 55+
   * catch-up. Never more than the owner's pay; two such HSAs of one person split their part.
   */
  private hsaShare(a: Account, month: MonthKey, baseYear: number): number {
    const s = this.resolvedSettings;
    const maxed = this.liveAccounts.filter((x) => x.kind === 'hsa' && x.maxOut);
    const pay = (o: Owner): number => (s.isRetired(o, month.year) || !maxed.some((x) => x.resolvedOwner === o) ? 0 : this.salaryOf(o, month, baseYear));
    const mine = pay(a.resolvedOwner), all = pay('me') + pay('partner');
    if (!(mine > 0) || !(all > 0)) return 0;
    const count = Math.max(1, maxed.filter((x) => x.resolvedOwner === a.resolvedOwner).length);
    const limit = s.filesJointly(month.year) ? (Limits.hsaFamily(month.year, s.limitGrowth) * mine) / all : Limits.hsaSelf(month.year, s.limitGrowth);
    const share = limit + Limits.hsaCatchUp(this.ageOf(a.resolvedOwner, month.year));
    return min(mine, share / 12) / count;
  }

  /**
   * Sets each 401k's and HSA's `accessYear` from its owner's birth year: the 401k from the year they turn 60
   * (penalty-free at 59½), the HSA from 65. An account with a year typed (`availableFromYear`) keeps it.
   * A scenario with its own setup has its own birth years, so `applying` gives it its own account copies.
   */
  resolveAccess(): this {
    const s = this.resolvedSettings;
    for (const a of this.accounts) {
      const born = a.resolvedOwner === 'partner' ? s.partnerBirthYear : s.birthYear;
      a.accessYear = !a.isPayroll || born === undefined ? undefined : born + (a.kind === 'hsa' ? 65 : 60);
    }
    return this;
  }

  /** A budget group's monthly budget (`Plan.categoryBudget`), growing with this plan's inflation unless it has its own rate. */
  categoryBudget(c: Category, period: number | MonthKey, baseYear: number = LocalDate.today().year): number {
    const s = this.resolvedSettings;
    if (c.endsAtRetirement && s.isRetired('me', typeof period === 'number' ? period : period.year)) return 0;
    return Plan.categoryBudget(c, period, baseYear, s.inflationPct);
  }

  /** Whether a child is born in `year` in this plan (one of its child life events). */
  childBorn(year: number): boolean {
    return this.lifeEvents.some((e) => e.year === year && e.isChild);
  }

  /**
   * What an income pays in a month or a year: `Plan.grossIncome`, except that the partner's salary is cut to
   * `Settings.partnerChildPayPct` in a year a child is born, except in a month whose pay was typed by hand.
   * Every salary figure (pay, take-home, 401k from pay, the projection, the Income tables) goes through here.
   */
  grossIncome(i: IncomeSource, period: number | MonthKey, baseYear: number = LocalDate.today().year): number {
    if (typeof period === 'number') {
      if (i.isRSU || !i.active(period)) return Plan.grossIncome(i, period, baseYear, this);
      let total = 0;
      for (let m = 1; m <= 12; m++) total += this.grossIncome(i, new MonthKey(period, m), baseYear);
      return total;
    }
    const gross = Plan.grossIncome(i, period, baseYear, this);
    if (i.isRSU || i.resolvedOwner !== 'partner' || !this.childBorn(period.year)) return gross;
    // A month typed by hand is that month's whole pay; a yearly change is a new rate, and the cut applies to it.
    if (i.overrides?.[period.key] != null) return gross;
    return (gross * this.resolvedSettings.partnerChildPayPct) / 100;
  }

  /**
   * A month of salary: gross, then 401k and HSA taken before tax, the taxes on what's left, and the deposit.
   * Federal and state tax apply to gross − 401k − HSA; FICA to gross − HSA (a payroll 401k still pays FICA).
   */
  pay(month: MonthKey, options: PayOptions = {}): PayMonth {
    const baseYear = options.baseYear ?? LocalDate.today().year;
    const scale = options.scale ?? 1;
    const contributing = options.contributing ?? true;
    // Each person's 401k/HSA comes out of their own pay and lowers their own taxable pay.
    const whole = this.wholePay(month, baseYear, scale, contributing);
    const chosen = (options.sources ?? this.incomes).filter((i) => i.enabled && !i.isRSU);
    const taxes = this.monthTaxes(month, whole, baseYear);
    const out = new PayMonth();
    for (const owner of Owner.allCases) {
      const w = whole.get(owner);
      if (!w) continue;
      let mine = 0;
      for (const i of chosen) if (i.resolvedOwner === owner) mine += this.grossIncome(i, month, baseYear);
      if (!(mine > 0)) continue;
      // Some of the owner's salaries: their share of the owner's 401k, HSA and taxes.
      const share = w.salary > 0 ? mine / w.salary : 0;
      out.gross += mine * scale;
      out.retirement += w.retirement * share;
      out.hsa += w.hsa * share;
      out.taxes += taxes.get(owner)!.salary * share;
    }
    return out;
  }

  /**
   * Each working person's whole pay in a month: every salary of theirs (`salary`, before `scale`; `gross` after
   * it), and the 401k and HSA taken from it. Someone retired by then has none.
   */
  private wholePay(month: MonthKey, baseYear: number, scale = 1, contributing = true): Map<Owner, { salary: number; gross: number; retirement: number; hsa: number }> {
    const s = this.resolvedSettings;
    const out = new Map<Owner, { salary: number; gross: number; retirement: number; hsa: number }>();
    for (const owner of Owner.allCases) {
      if (s.isRetired(owner, month.year)) continue;
      let salary = 0;
      for (const i of this.incomes) if (i.enabled && !i.isRSU && i.resolvedOwner === owner) salary += this.grossIncome(i, month, baseYear);
      if (!(salary > 0)) continue;
      const gross = salary * scale;
      const payroll = (kind: AccountKind): number => {
        if (!contributing) return 0;
        let sum = 0;
        for (const a of this.liveAccounts) if (a.kind === kind && a.resolvedOwner === owner) sum += this.contribution(a, month, baseYear);
        return sum;
      };
      const retirement = min(gross, payroll('retirement'));
      out.set(owner, { salary, gross, retirement, hsa: min(gross - retirement, payroll('hsa')) });
    }
    return out;
  }

  /** What each person's RSUs vest in `year`, before tax. */
  private rsuYear(owner: Owner, year: number, baseYear: number): number {
    let total = 0;
    for (const r of this.incomes) if (r.isRSU && r.enabled && Plan.rsuOwner(r, this) === owner) total += this.grossIncome(r, year, baseYear);
    return total;
  }

  /**
   * Taxes for a month, per person: `salary` = the tax on the month's pay, `rsuRate` = the share of an RSU vest
   * that year that goes to tax. With the flat rates, each rate applies as set. By the brackets, the year is
   * worked out as if every month paid like this one, with the year's RSU vests on top: federal income tax by
   * the single or joint brackets, Social Security up to each person's wage base, Medicare with its extra 0.9%,
   * and the state's flat rate; each person's pay and RSUs then carry their share of it.
   */
  private monthTaxes(month: MonthKey, whole: Map<Owner, { gross: number; retirement: number; hsa: number }>, baseYear: number): Map<Owner, { salary: number; rsuRate: number }> {
    const s = this.resolvedSettings;
    const out = new Map<Owner, { salary: number; rsuRate: number }>();
    if (!s.taxBrackets) {
      for (const owner of Owner.allCases) {
        const w = whole.get(owner);
        const salary = w ? ((w.gross - w.retirement - w.hsa) * (s.federalTaxPct + s.stateTaxPct)) / 100 + ((w.gross - w.hsa) * s.ficaPct) / 100 : 0;
        out.set(owner, { salary, rsuRate: s.totalTaxPct / 100 });
      }
      return out;
    }
    const year = month.year, infl = s.inflationPct, joint = s.filesJointly(year);
    const people = Owner.allCases.map((owner) => {
      const w = whole.get(owner);
      const taxable = w ? 12 * (w.gross - w.retirement - w.hsa) : 0;
      const wages = w ? 12 * (w.gross - w.hsa) : 0;
      return { owner, taxable, wages, rsu: this.rsuYear(owner, year, baseYear) };
    });
    const income = (p: (typeof people)[number]): number => p.taxable + p.rsu;
    const allIncome = people.reduce((n, p) => n + income(p), 0);
    const jointFederal = joint ? Taxes.federal(allIncome, true, year, infl) : 0;
    const allWages = people.reduce((n, p) => n + p.wages + p.rsu, 0);
    const jointMedicare = joint ? Taxes.medicare(allWages, true) : 0;
    for (const p of people) {
      const inc = income(p), paid = p.wages + p.rsu;
      const federal = joint ? (allIncome > 0 ? (jointFederal * inc) / allIncome : 0) : Taxes.federal(inc, false, year, infl);
      const medicare = joint ? (allWages > 0 ? (jointMedicare * paid) / allWages : 0) : Taxes.medicare(paid, false);
      const ss = Taxes.socialSecurity(paid, year, infl);
      // Each tax split between pay and RSUs by what each brings to it.
      const salary = (inc > 0 ? (federal * p.taxable) / inc : 0) + (paid > 0 ? ((ss + medicare) * p.wages) / paid : 0) + (p.taxable * s.stateTaxPct) / 100;
      const rsu = (inc > 0 ? (federal * p.rsu) / inc : 0) + (paid > 0 ? ((ss + medicare) * p.rsu) / paid : 0) + (p.rsu * s.stateTaxPct) / 100;
      out.set(p.owner, { salary: salary / 12, rsuRate: p.rsu > 0 ? rsu / p.rsu : (federal + ss + medicare) / Math.max(1, inc) });
    }
    return out;
  }

  /** The share of `owner`'s RSU vests in a month (or a year: its average month) that goes to tax. */
  rsuTaxRate(owner: Owner, period: MonthKey | number, baseYear: number = LocalDate.today().year, scale = 1): number {
    if (typeof period === 'number') period = new MonthKey(period, 12);
    return this.monthTaxes(period, this.wholePay(period, baseYear, scale), baseYear).get(owner)!.rsuRate;
  }

  /** Taxes on a year's pay and RSU vests, as a share of them (0 with nothing paid). */
  taxRate(year: number, baseYear: number = LocalDate.today().year): number {
    let gross = 0, taxes = 0;
    for (let m = 1; m <= 12; m++) {
      const p = this.pay(new MonthKey(year, m), { baseYear });
      gross += p.gross;
      taxes += p.taxes;
    }
    for (const owner of Owner.allCases) {
      const rsu = this.rsuYear(owner, year, baseYear);
      gross += rsu;
      taxes += rsu * this.rsuTaxRate(owner, year, baseYear);
    }
    return gross > 0 ? taxes / gross : 0;
  }

  /** What reaches the bank from salary in `month` (after 401k/HSA and taxes; RSU vests go straight to savings). */
  takeHome(month: MonthKey, baseYear: number = LocalDate.today().year): number {
    return this.pay(month, { baseYear }).takeHome;
  }

  /** Average monthly take-home in `year`. */
  monthlyTakeHome(year: number, baseYear: number = LocalDate.today().year): number {
    let total = 0;
    for (let m = 1; m <= 12; m++) total += this.takeHome(new MonthKey(year, m), baseYear);
    return total / 12;
  }

  /** RSU value vesting in `year` after tax, i.e. what lands in savings. */
  rsuNet(year: number, baseYear: number = LocalDate.today().year): number {
    let total = 0;
    for (const owner of Owner.allCases) total += this.rsuYear(owner, year, baseYear) * (1 - this.rsuTaxRate(owner, year, baseYear));
    return total;
  }

  // MARK: Set-asides and the paycheck check (Budget.swift)

  /** Set-asides for `month`: every category with a monthly amount, from its start month up to this month. */
  setAsides(month: MonthKey, today: LocalDate = LocalDate.today()): SetAside[] {
    if (month.isAfter(today.monthKey)) return [];
    const out: SetAside[] = [];
    for (const c of this.allCategories) {
      const amount = c.setAsideMonthly;
      if (c.archived || amount === undefined || !(amount > 0)) continue;
      const since = c.setAsideSince !== undefined ? MonthKey.parse(c.setAsideSince) : undefined;
      if (since && month.isBefore(since)) continue;
      let spent = 0;
      for (const t of this.transactions) {
        if (month.contains(t.date) && t.categoryId === c.id && this.isSpending(t)) spent += this.spending(t);
      }
      out.push(new SetAside({ category: c, month, planned: amount, spent }));
    }
    return out;
  }

  /** Income sources the paycheck check follows (those with a deposit name). */
  get checkedIncomes(): IncomeSource[] {
    return this.incomes.filter((s) => s.enabled && !s.isRSU && trimWhitespaces(s.depositMatch ?? '') !== '');
  }

  paycheckCheck(month: MonthKey, today: LocalDate = LocalDate.today()): PaycheckCheck | undefined {
    const sources = this.checkedIncomes;
    if (sources.length === 0) return undefined;
    const pay = this.pay(month, { baseYear: today.year, sources });
    let deposited = 0;
    for (const t of this.transactions) {
      if (month.contains(t.date) && sources.some((s) => s.matchesDeposit(t))) deposited += t.amount;
    }
    return new PaycheckCheck({
      month,
      expected: pay.takeHome,
      deposited,
      paidFromPay: this.setAsides(month, today),
      pretax: pay.pretax,
    });
  }
}
