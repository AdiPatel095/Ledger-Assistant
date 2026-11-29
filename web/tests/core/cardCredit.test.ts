// Port of ios/LedgerCore/Tests/LedgerCoreTests/CardCreditTests.swift.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CardCreditMath, Category, LedgerData, Transaction } from '../../src/core/index.ts';
import type { CardCreditUsage, LocalDate } from '../../src/core/index.ts';
import { d, equal, near, same } from './helpers.ts';

describe('CardCreditTests', () => {
  const card = 'American Express Platinum Card® ••0001';
  const today = d('2026-11-10');

  function credit(id: string, amount: number, category: string, date = '2026-11-08'): Transaction {
    const t = new Transaction({
      id,
      date: d(date),
      amount,
      kind: 'income',
      payee: 'Statement credit',
      categoryId: category,
      reviewed: true,
      excluded: true,
    });
    t.account = card;
    return t;
  }

  function data(transactions: Transaction[]): LedgerData {
    const out = new LedgerData();
    out.subcategories = [
      new Category({ id: 'credits', name: 'Card credits', role: 'credit' }),
      ...['digital-entertainment', 'dining-resy', 'lululemon', 'hotel', 'clear', 'walmart', 'card-offers', 'global-entry-tsa'].map(
        (name) => new Category({ id: 'credits.' + name, name, parentId: 'credits' }),
      ),
    ];
    out.transactions = transactions;
    return out;
  }

  function usage(from: LedgerData, id: string, on?: LocalDate): CardCreditUsage {
    return CardCreditMath.dashboard(from, card, on ?? today).usages.find((u) => u.id === id)!;
  }

  function benefit(id: string) {
    return CardCreditMath.platinum.find((b) => b.id === id)!;
  }

  test('monthQuarterHalfYearAndYearResetIndependently', () => {
    const month = benefit('digital').period(today)!;
    const quarter = benefit('resy').period(today)!;
    const half = benefit('hotel').period(today)!;
    const year = benefit('clear').period(today)!;
    equal(month.start, d('2026-11-01'));
    equal(month.resetsOn, d('2026-12-01'));
    equal(quarter.start, d('2026-10-01'));
    equal(quarter.resetsOn, d('2027-01-01'));
    equal(half.start, d('2026-07-01'));
    equal(half.resetsOn, d('2027-01-01'));
    equal(year.start, d('2026-01-01'));
    equal(year.resetsOn, d('2027-01-01'));
    same(year.limit, 219);
    const leap = CardCreditMath.platinum[0]!.period(d('2028-02-29'))!;
    equal(leap.end, d('2028-02-29'));
  });

  test('realExampleDoesNotCarryMonthlyOrQuarterlyCreditsForward', () => {
    const all = data([
      credit('nov', 25, 'credits.digital-entertainment'),
      credit('oct', 25, 'credits.digital-entertainment', '2026-10-08'),
      credit('resy1', 23.45, 'credits.dining-resy', '2026-10-20'),
      credit('resy2', 23.45, 'credits.dining-resy', '2026-10-27'),
    ]);
    same(usage(all, 'digital').used, 25);
    same(usage(all, 'digital').remaining, 0);
    near(usage(all, 'resy').used, 46.9, 0.00001);
    near(usage(all, 'resy').remaining, 53.1, 0.00001);
    same(usage(all, 'digital', d('2026-12-01')).used, 0);
    same(usage(all, 'resy', d('2027-01-01')).used, 0);
  });

  test('accountScopePendingReviewFutureAndRefunds', () => {
    const correct = credit('ok', 10, 'credits.digital-entertainment');
    const other = credit('other', 25, 'credits.digital-entertainment');
    other.account = 'Other Platinum';
    const pending = credit('pending', 25, 'credits.digital-entertainment');
    pending.pending = true;
    const review = credit('review', 25, 'credits.digital-entertainment');
    review.reviewed = false;
    const refund = credit('refund', 25, 'food.restaurants');
    refund.excluded = false;
    const future = credit('future', 25, 'credits.digital-entertainment', '2026-11-11');
    const all = data([correct, other, pending, review, refund, future]);
    const result = CardCreditMath.dashboard(all, card, today);
    same(usage(all, 'digital').used, 10);
    same(result.unconfirmed.length, 2);
    same(result.receivedThisYear, 10);
  });

  test('linkedPurchasesUseTheirDateAndNeverDoubleCount', () => {
    const statement = credit('credit', 25, 'credits.digital-entertainment', '2026-11-02');
    const purchase = new Transaction({ id: 'purchase', date: d('2026-10-30'), amount: 29.21, payee: 'YouTube Premium' });
    purchase.account = card;
    purchase.creditId = statement.id;
    purchase.creditAmount = 25;
    const all = data([statement, purchase]);
    same(usage(all, 'digital').used, 0);
    const entries = usage(all, 'digital').entries;
    assert.ok(entries.length === 1 && entries[0]!.amount === 25);
    assert.ok(entries[0]!.benefitDate.equals(purchase.date) && !entries[0]!.usesPostingDate);
    same(CardCreditMath.dashboard(all, card, today).receivedThisYear, 25);
  });

  test('partialAndMultiplePurchaseLinksAreCappedAtPostedCredit', () => {
    const statement = credit('c', 25, 'credits.digital-entertainment');
    const p1 = new Transaction({ id: 'p1', date: d('2026-10-30'), amount: 10, payee: 'A' });
    p1.account = card;
    p1.creditId = 'c';
    p1.creditAmount = 15;
    const p2 = new Transaction({ id: 'p2', date: d('2026-11-01'), amount: 100, payee: 'B' });
    p2.account = card;
    p2.creditId = 'c';
    p2.creditAmount = 100;
    const result = usage(data([statement, p1, p2]), 'digital');
    same(result.used, 15);
    same(
      result.entries.reduce((total, e) => total + e.amount, 0),
      25,
    );
    const partial = usage(data([statement, p1]), 'digital');
    assert.ok(partial.used === 15 && partial.estimatedDates);
  });

  test('linksFromAnotherAccountAreIgnored', () => {
    const statement = credit('c', 25, 'credits.digital-entertainment');
    const p = new Transaction({ date: d('2026-10-30'), amount: 25, payee: 'Other card' });
    p.account = 'Other card';
    p.creditId = 'c';
    p.creditAmount = 25;
    same(usage(data([statement, p]), 'digital').used, 25);
    assert.ok(usage(data([statement, p]), 'digital').estimatedDates);
  });

  test('reversalsOveragesAndWalmartTaxRemainVisible', () => {
    const posted = credit('p', 25, 'credits.digital-entertainment');
    const reversal = credit('r', 10, 'credits.digital-entertainment');
    reversal.kind = 'expense';
    same(usage(data([posted, reversal]), 'digital').remaining, 10);
    same(usage(data([reversal]), 'digital').remaining, 25);
    const over = usage(data([credit('over', 40, 'credits.digital-entertainment')]), 'digital');
    assert.ok(over.used === 40 && over.remaining === 0);
    const walmart = usage(data([credit('tax', 13.99, 'credits.walmart')]), 'walmart');
    assert.ok(walmart.used === 13.99 && walmart.remaining === 0);
  });

  test('offersAreSeparateAndMissingAccountsAreFlagged', () => {
    const offer = credit('offer', 40, 'credits.card-offers');
    offer.payee = 'Merchant offer';
    const missing = credit('missing', 25, 'credits.digital-entertainment');
    missing.account = undefined;
    const result = CardCreditMath.dashboard(data([offer, missing]), card, today);
    equal(
      result.otherCredits.map((t) => t.id),
      [offer.id],
    );
    assert.ok(result.receivedThisYear === 40 && result.unattributedCount === 1);
    assert.ok(result.usages.every((u) => u.used === 0));
  });

  test('benefitNamesOnlyMatchWithinCreditRole', () => {
    const airline = credit('a', 80, 'credits.card-offers');
    airline.payee = 'Airline Fee Credit';
    const ordinary = credit('b', 80, 'food.restaurants');
    ordinary.payee = 'Airline Fee Credit';
    same(usage(data([airline, ordinary]), 'airline').used, 80);
  });

  test('externalWalletAndApplicationEligibilityStayUnknown', () => {
    const all = data([credit('entry', 120, 'credits.global-entry-tsa')]);
    assert.ok(usage(all, 'entry').remaining === undefined && usage(all, 'entry').entries.length === 1);
    same(usage(all, 'uber-cash').remaining, undefined);
    same(usage(all, 'uber-cash', d('2026-12-01')).period?.limit, 35);
    same(usage(all, 'saks').remaining, undefined);
  });

  test('discoversConsumerCardsWithoutMixingBusinessOrOtherIssuers', () => {
    const one = credit('1', 25, 'credits.digital-entertainment');
    const two = one.copy({ id: '2', account: 'Amex Platinum ••2222' });
    const business = one.copy({ id: '3', account: 'American Express Business Platinum' });
    const other = one.copy({ id: '4', account: 'Other Bank Platinum' });
    one.account = card;
    equal(CardCreditMath.platinumAccounts(data([one, two, business, other])), [card, 'Amex Platinum ••2222']);
  });
});
