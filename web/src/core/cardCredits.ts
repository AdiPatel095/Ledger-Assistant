import { LocalDate } from './localDate.ts';
import type { Category, LedgerData, Transaction } from './models.ts';
import { compareStrings, contains, lowercased, max, min } from './support.ts';

export type CreditReset = 'monthly' | 'quarterly' | 'semiannual' | 'annual';
export const CreditReset = {
  allCases: ['monthly', 'quarterly', 'semiannual', 'annual'] as readonly CreditReset[],
  months(reset: CreditReset): number {
    return { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 }[reset];
  },
  label(reset: CreditReset): string {
    return { monthly: 'Monthly', quarterly: 'Quarterly', semiannual: 'Semiannual', annual: 'Annual' }[reset];
  },
};

export class CardCreditPeriod {
  start: LocalDate;
  end: LocalDate;
  limit: number;

  constructor(init: { start: LocalDate; end: LocalDate; limit: number }) {
    this.start = init.start;
    this.end = init.end;
    this.limit = init.limit;
  }

  get resetsOn(): LocalDate {
    return this.end.adding({ days: 1 });
  }

  contains(date: LocalDate): boolean {
    return !date.isBefore(this.start) && !date.isAfter(this.end);
  }
}

export class CardCreditBenefit {
  id: string;
  title: string;
  /** SF Symbol name used by the iPhone app. */
  symbol: string;
  limit: number;
  reset: CreditReset | undefined;
  categoryIDs: Set<string>;
  statementNames: string[];
  detail: string;
  /** External wallets and application-fee eligibility cannot be measured as a calendar allowance. */
  automatic: boolean;

  constructor(init: {
    id: string;
    title: string;
    symbol: string;
    limit: number;
    reset: CreditReset | undefined;
    categoryIDs: Set<string>;
    statementNames: string[];
    detail: string;
    automatic: boolean;
  }) {
    this.id = init.id;
    this.title = init.title;
    this.symbol = init.symbol;
    this.limit = init.limit;
    this.reset = init.reset;
    this.categoryIDs = init.categoryIDs;
    this.statementNames = init.statementNames;
    this.detail = init.detail;
    this.automatic = init.automatic;
  }

  /** Swift `period(on:)`: the allowance period `date` falls in; undefined for a benefit that doesn't reset. */
  period(date: LocalDate): CardCreditPeriod | undefined {
    if (this.reset === undefined) return undefined;
    const months = CreditReset.months(this.reset);
    const month = Math.trunc((date.month - 1) / months) * months + 1;
    const start = new LocalDate(date.year, month, 1);
    const limit = this.id === 'uber-cash' && date.month === 12 ? 35 : this.limit;
    return new CardCreditPeriod({ start, end: start.adding({ months }).adding({ days: -1 }), limit });
  }
}

/** A share of a posted statement credit. Linked purchases supply its benefit date without counting the purchase twice. */
export class CardCreditEntry {
  id: string;
  transaction: Transaction;
  amount: number;
  benefitDate: LocalDate;
  usesPostingDate: boolean;

  constructor(init: { id: string; transaction: Transaction; amount: number; benefitDate: LocalDate; usesPostingDate: boolean }) {
    this.id = init.id;
    this.transaction = init.transaction;
    this.amount = init.amount;
    this.benefitDate = init.benefitDate;
    this.usesPostingDate = init.usesPostingDate;
  }
}

export class CardCreditUsage {
  benefit: CardCreditBenefit;
  period: CardCreditPeriod | undefined;
  entries: CardCreditEntry[];

  constructor(init: { benefit: CardCreditBenefit; period: CardCreditPeriod | undefined; entries: CardCreditEntry[] }) {
    this.benefit = init.benefit;
    this.period = init.period;
    this.entries = init.entries;
  }

  get id(): string {
    return this.benefit.id;
  }

  get currentEntries(): CardCreditEntry[] {
    const period = this.period;
    return period ? this.entries.filter((e) => period.contains(e.benefitDate)) : [];
  }

  get used(): number {
    let total = 0;
    for (const e of this.currentEntries) total += e.amount;
    return max(0, total);
  }

  get remaining(): number | undefined {
    if (!this.benefit.automatic || !this.period) return undefined;
    return max(0, this.period.limit - this.used);
  }

  get estimatedDates(): boolean {
    return this.currentEntries.some((e) => e.usesPostingDate);
  }
}

export class CardCreditDashboard {
  usages: CardCreditUsage[];
  receivedThisYear: number;
  otherCredits: Transaction[];
  unconfirmed: Transaction[];
  unattributedCount: number;

  constructor(init: {
    usages: CardCreditUsage[];
    receivedThisYear: number;
    otherCredits: Transaction[];
    unconfirmed: Transaction[];
    unattributedCount: number;
  }) {
    this.usages = init.usages;
    this.receivedThisYear = init.receivedThisYear;
    this.otherCredits = init.otherCredits;
    this.unconfirmed = init.unconfirmed;
    this.unattributedCount = init.unattributedCount;
  }
}

function benefit(
  id: string,
  title: string,
  symbol: string,
  limit: number,
  reset: CreditReset | undefined,
  categories: string[],
  names: string[],
  detail: string,
  automatic = true,
): CardCreditBenefit {
  return new CardCreditBenefit({
    id,
    title,
    symbol,
    limit,
    reset,
    categoryIDs: new Set(categories),
    statementNames: names,
    detail,
    automatic,
  });
}

function newestFirst(a: Transaction, b: Transaction): number {
  return LocalDate.compare(b.date, a.date) || compareStrings(b.id, a.id);
}

export const CardCreditMath = {
  termsChecked: '2026-11-10',
  termsURL: 'https://global.americanexpress.com/card-benefits/view-all/platinum',

  /** U.S. consumer Platinum preset, not Business Platinum. Limits are current terms, not historical entitlement claims. */
  platinum: [
    benefit('digital', 'Digital entertainment', 'play.rectangle', 25, 'monthly', ['credits.digital-entertainment'], ['digital entertainment'], 'Eligible subscriptions; enrollment required.'),
    benefit('resy', 'Dining (Resy)', 'fork.knife', 100, 'quarterly', ['credits.dining-resy'], ['resy credit', 'resy statement'], 'Eligible U.S. Resy dining; enrollment required.'),
    benefit('lululemon', 'lululemon', 'bag', 75, 'quarterly', ['credits.lululemon'], ['lululemon'], 'Eligible U.S. purchases, excluding outlets; enrollment required.'),
    benefit('hotel', 'Hotel', 'bed.double', 300, 'semiannual', ['credits.hotel'], ['hotel credit', 'hotel statement credit'], 'Eligible prepaid Amex Travel hotel bookings; stay requirements apply.'),
    benefit('airline', 'Airline incidentals', 'airplane', 200, 'annual', ['credits.airline-fees'], ['airline fee credit', 'airline incidental'], 'Eligible fees on your selected airline; enrollment required.'),
    benefit('clear', 'CLEAR+', 'person.crop.rectangle', 219, 'annual', ['credits.clear'], ['clear credit', 'clear plus', 'clear+'], 'Eligible CLEAR+ membership; enrollment required.'),
    benefit('walmart', 'Walmart+', 'cart', 12.95, 'monthly', ['credits.walmart'], ['walmart+', 'walmart plus', 'walmart credit'], 'One monthly membership plus eligible tax; tax is outside the displayed base allowance.'),
    benefit('uber-one', 'Uber One', 'car', 120, 'annual', ['credits.uber-one'], ['uber one'], 'Eligible auto-renewing Uber One membership.'),
    benefit('equinox', 'Equinox', 'figure.run', 300, 'annual', ['credits.equinox'], ['equinox'], 'Eligible membership or Equinox+ subscription; enrollment required.'),
    benefit('uber-cash', 'Uber Cash', 'car', 15, 'monthly', [], [], '$15 monthly, $35 in December; check usage in Uber. Not a statement credit.', false),
    benefit('entry', 'Global Entry / TSA PreCheck', 'airplane', 120, undefined, ['credits.global-entry-tsa'], ['global entry', 'tsa precheck', 'tsa pre'], 'Global Entry $120 or TSA PreCheck up to $85, every four years. Confirm eligibility with Amex.', false),
    benefit('saks', 'Saks (historical credits)', 'bag', 0, undefined, ['credits.saks'], ['saks'], 'Benefit ended July 1, 2026. Historical credits remain visible; no current allowance.', false),
  ] as readonly CardCreditBenefit[],

  platinumAccounts(data: LedgerData): string[] {
    const names = new Set<string>();
    const consider = (name: string): void => {
      const s = lowercased(name);
      if (
        (contains(s, 'american express') || contains(s, 'amex')) &&
        contains(s, 'platinum') &&
        !contains(s, 'business') &&
        !contains(s, 'corporate')
      ) {
        names.add(name);
      }
    };
    for (const d of data.debts) if (d.kind === 'creditCard' && !d.archived) consider(d.name);
    for (const t of data.transactions) if (t.account !== undefined) consider(t.account);
    return Array.from(names).sort(compareStrings);
  },

  dashboard(data: LedgerData, account: string, today: LocalDate): CardCreditDashboard {
    const categories = new Map<string, Category>();
    for (const c of data.allCategories) if (!categories.has(c.id)) categories.set(c.id, c);
    const isCredit = (t: Transaction): boolean => {
      const category = t.categoryId === undefined ? undefined : categories.get(t.categoryId);
      if (!category) return false;
      const parent = category.parentId === undefined ? undefined : categories.get(category.parentId);
      return (parent ?? category).resolvedRole === 'credit';
    };
    const benefitFor = (t: Transaction): CardCreditBenefit | undefined => {
      const exact = CardCreditMath.platinum.find((b) => b.categoryIDs.has(t.categoryId ?? ''));
      if (exact) return exact;
      const name = lowercased(t.payee + ' ' + (t.plaidName ?? ''));
      return CardCreditMath.platinum.find((b) => b.statementNames.some((n) => contains(name, n)));
    };
    const onOrBefore = (t: Transaction): boolean => !t.date.isAfter(today);

    const credits = data.transactions.filter((t) => t.account === account && onOrBefore(t) && isCredit(t));
    const confirmed = credits.filter((t) => t.pending !== true && !t.needsReview && Number.isFinite(t.amount) && t.amount > 0);
    const linked = new Map<string, Transaction[]>();
    for (const t of data.transactions) {
      if (
        t.account === account &&
        t.kind === 'expense' &&
        t.pending !== true &&
        !t.needsReview &&
        onOrBefore(t) &&
        (t.creditAmount ?? 0) > 0 &&
        t.creditId !== undefined &&
        !isCredit(t)
      ) {
        const list = linked.get(t.creditId);
        if (list) list.push(t);
        else linked.set(t.creditId, [t]);
      }
    }
    const entries = new Map<string, CardCreditEntry[]>();
    const push = (id: string, entry: CardCreditEntry): void => {
      const list = entries.get(id);
      if (list) list.push(entry);
      else entries.set(id, [entry]);
    };
    const other: Transaction[] = [];
    for (const credit of confirmed) {
      const b = benefitFor(credit);
      if (!b) {
        other.push(credit);
        continue;
      }
      let unassigned = credit.amount;
      if (credit.kind === 'income') {
        const purchases = (linked.get(credit.id) ?? [])
          .slice()
          .sort((x, y) => LocalDate.compare(x.date, y.date) || compareStrings(x.id, y.id));
        for (const purchase of purchases) {
          const amount = min(min(unassigned, purchase.amount), purchase.creditAmount ?? 0);
          if (!(Number.isFinite(amount) && amount > 0)) continue;
          push(
            b.id,
            new CardCreditEntry({
              id: credit.id + ':' + purchase.id,
              transaction: credit,
              amount,
              benefitDate: purchase.date,
              usesPostingDate: false,
            }),
          );
          unassigned -= amount;
        }
      }
      if (unassigned > 0.000001) {
        push(
          b.id,
          new CardCreditEntry({
            id: credit.id + ':posted',
            transaction: credit,
            amount: credit.kind === 'income' ? unassigned : -unassigned,
            benefitDate: credit.date,
            usesPostingDate: true,
          }),
        );
      }
    }
    let receivedThisYear = 0;
    for (const t of confirmed) {
      if (t.date.year === today.year) receivedThisYear += t.kind === 'income' ? t.amount : -t.amount;
    }
    return new CardCreditDashboard({
      usages: CardCreditMath.platinum.map(
        (b) =>
          new CardCreditUsage({
            benefit: b,
            period: b.period(today),
            entries: (entries.get(b.id) ?? [])
              .slice()
              .sort((x, y) => LocalDate.compare(y.benefitDate, x.benefitDate) || compareStrings(y.id, x.id)),
          }),
      ),
      receivedThisYear,
      otherCredits: other.sort(newestFirst),
      unconfirmed: credits.filter((t) => t.pending === true || t.needsReview).sort(newestFirst),
      unattributedCount: data.transactions.filter((t) => t.account === undefined && onOrBefore(t) && isCredit(t)).length,
    });
  },
};
