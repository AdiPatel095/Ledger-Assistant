// Port of ios/LedgerCore/Tests/LedgerCoreTests/CoreTests.swift: same suites, same test names, same expectations.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  Account,
  BudgetMath,
  BudgetPace,
  Category,
  Debt,
  DebtMath,
  DebtSim,
  Envelope,
  EventCost,
  EventPlan,
  Goal,
  GoalMath,
  IncomeSource,
  LedgerData,
  LifeEvent,
  Limits,
  Taxes,
  LocalDate,
  Merchant,
  MonthKey,
  Plan,
  Projection,
  Purchase,
  Records,
  Recurrence,
  Recurring,
  ReviewQueue,
  Scenario,
  ScenarioComparison,
  ScenarioPlan,
  Settings,
  Transaction,
} from '../../src/core/index.ts';
import type { Overrides } from '../../src/core/index.ts';
import { d, equal, missing, near, required, same } from './helpers.ts';

describe('DateTests', () => {
  test('monthEndClamps', () => {
    equal(d('2026-01-31').adding({ months: 1 }), d('2026-02-28'));
    equal(d('2028-01-31').adding({ months: 1 }), d('2028-02-29'));
    equal(d('2026-12-15').adding({ months: 1 }), d('2027-01-15'));
    equal(d('2026-03-01').adding({ days: -1 }), d('2026-02-28'));
  });

  test('codableRoundTrip', () => {
    const data = JSON.stringify(d('2026-11-05'));
    same(data, '"2026-11-05"');
    equal(LocalDate.decode(JSON.parse(data)), d('2026-11-05'));
  });
});

describe('RecurrenceTests', () => {
  test('monthlyKeepsAnchorDay', () => {
    const r = new Recurring({ name: 'Rent', amount: 2000, anchor: d('2026-01-31') });
    const ds = Recurrence.dates(r, d('2026-02-01'), d('2026-04-30'));
    equal(ds, [d('2026-02-28'), d('2026-03-31'), d('2026-04-30')]);
  });

  test('biweeklyFromPastAnchor', () => {
    const r = new Recurring({ name: 'Pay', amount: 3000, kind: 'income', cadence: 'biweekly', anchor: d('2026-01-02') });
    const ds = Recurrence.dates(r, d('2026-11-01'), d('2026-11-30'));
    equal(ds, [d('2026-11-06'), d('2026-11-20')]);
  });

  test('respectsEndDateAndFutureAnchor', () => {
    const r = new Recurring({ name: 'Gym', amount: 40, anchor: d('2026-12-10'), endDate: d('2027-02-01') });
    equal(Recurrence.dates(r, d('2026-11-01'), d('2027-06-01')), [d('2026-12-10'), d('2027-01-10')]);
  });

  test('paidOccurrenceIsMatched', () => {
    const data = new LedgerData();
    const r = new Recurring({ name: 'Internet', amount: 70, anchor: d('2026-11-15') });
    data.recurring = [r];
    const occ = Recurrence.occurrences(data, d('2026-11-01'), d('2026-11-30'));
    assert.ok(occ.length === 1 && occ[0]!.paid === undefined);
    data.transactions = [Recurrence.payment(occ[0]!, d('2026-11-14'))];
    assert.ok(Recurrence.occurrences(data, d('2026-11-01'), d('2026-11-30'))[0]!.paid !== undefined);
  });
});

describe('BudgetTests', () => {
  test('monthSummary', () => {
    const data = new LedgerData();
    const food = new Category({ id: 'food', name: 'Food', monthlyBudget: 500 });
    const fun = new Category({ id: 'fun', name: 'Fun', monthlyBudget: 100 });
    data.categories = [food, fun];
    data.transactions = [
      new Transaction({ date: d('2026-11-02'), amount: 120, payee: 'Market', categoryId: 'food' }),
      new Transaction({ date: d('2026-11-03'), amount: 30, payee: 'Cinema', categoryId: 'fun' }),
      new Transaction({ date: d('2026-11-04'), amount: 15, payee: 'Misc' }),
      new Transaction({ date: d('2026-10-30'), amount: 999, payee: 'Old', categoryId: 'food' }),
      new Transaction({ date: d('2026-11-01'), amount: 4000, kind: 'income', payee: 'Salary' }),
    ];
    data.recurring = [new Recurring({ name: 'Phone', amount: 50, anchor: d('2026-10-20') })];
    const s = BudgetMath.summary(data, new MonthKey(2026, 11), d('2026-11-05'));
    same(s.budgeted, 600);
    same(s.spent, 165);
    same(s.uncategorized, 15);
    same(s.income, 4000);
    same(s.upcomingBills, 50);
    same(s.categories.find((c) => c.id === 'food')?.remaining, 380);
    // 435 left over 26 days (Nov 5 through Nov 30).
    near(BudgetMath.dailyAllowance(s, d('2026-11-05')), 435.0 / 26);
  });

  test('goalMonthlyNeeded', () => {
    const g = new Goal({ name: 'Trip', target: 3000, saved: 600, targetDate: d('2027-11-01') });
    same(GoalMath.monthlyNeeded(g, d('2026-11-05')), 200);
    same(GoalMath.monthlyNeeded(new Goal({ name: 'x', target: 10 }), d('2026-11-05')), undefined);
  });
});

describe('DebtTests', () => {
  const card = new Debt({ name: 'Card', balance: 5000, aprPct: 24, minPayment: 150 });
  const car = new Debt({ name: 'Car', kind: 'auto', balance: 2000, aprPct: 5, minPayment: 100 });

  test('payoffCompletesAndExtraHelps', () => {
    const base = DebtMath.payoff([card, car], 'avalanche', 0);
    const faster = DebtMath.payoff([card, car], 'avalanche', 300);
    assert.ok(base.months !== undefined && faster.months !== undefined);
    assert.ok(faster.months < base.months);
    assert.ok(faster.totalInterest < base.totalInterest);
    same(base.balances[base.balances.length - 1], 0);
    same(base.balances.length, base.months + 1);
  });

  test('avalancheBeatsSnowballOnInterest', () => {
    const a = DebtMath.payoff([card, car], 'avalanche', 200);
    const s = DebtMath.payoff([card, car], 'snowball', 200);
    assert.ok(a.totalInterest <= s.totalInterest);
    // Snowball clears the small car loan first.
    same(s.lines[0]?.debt.name, 'Car');
  });

  test('aRateWithNoMinimumPaysTheUsualMinimumRatherThanGrowing', () => {
    // What a bank gives for a card: the APR, and no minimum payment.
    const card = new Debt({ name: 'Card', balance: 3_000, aprPct: 30, minPayment: 0 });
    const sim = new DebtSim([card], 'avalanche', 0);
    // The first month: $75 of interest, and a payment of that plus 1% of the balance.
    near(sim.step(), 75 + 30, 1e-9);
    near(sim.total, 3_000 - 30, 1e-9);
    for (let m = 0; m < 599 && !sim.isPaidOff; m++) sim.step();
    assert.ok(sim.isPaidOff, 'it ends');
    // With nothing owed on it in interest, a debt with no minimum is still left alone.
    const free = new DebtSim([new Debt({ name: 'Loan from family', balance: 3_000, aprPct: 0, minPayment: 0 })], 'avalanche', 0);
    same(free.step(), 0);
    same(free.total, 3_000);
  });

  test('minimumBelowInterestNeverPaysOff', () => {
    const bad = new Debt({ name: 'Bad', balance: 10_000, aprPct: 30, minPayment: 100 });
    same(DebtMath.payoff([bad], 'avalanche', 0).months, undefined);
  });

  test('amortization', () => {
    const p = DebtMath.amortizedPayment({ principal: 400_000, aprPct: 6.5, years: 30 });
    near(p, 2528.27, 0.01);
  });
});

describe('ProjectionTests', () => {
  const jan = d('2026-01-01');

  function plan(): LedgerData {
    const data = new LedgerData();
    data.settings = new Settings({
      federalTaxPct: 20,
      stateTaxPct: 0,
      ficaPct: 0,
      inflationPct: 0,
      cashReserveTarget: 10_000,
      projectionEndYear: 2035,
      retirementSpendMonthly: 4_000,
      safeWithdrawalPct: 4,
    });
    data.incomes = [new IncomeSource({ name: 'Salary', annual: 100_000, growthPct: 0, startYear: 2026 })];
    data.categories = [new Category({ id: 'life', name: 'Life', monthlyBudget: 4_000, growthPct: 0, ownGrowth: true })];
    data.accounts = [
      new Account({ name: 'Checking', kind: 'checking', balance: 5_000, returnPct: 0 }),
      new Account({ name: 'Index', kind: 'brokerage', balance: 50_000, returnPct: 0 }),
    ];
    return data;
  }

  test('simpleCashFlowWithZeroReturns', () => {
    const r = Projection.run(plan(), undefined, jan);
    same(r.points.length, 11); // now + 2026...2035
    same(r.monthly.length, 120);
    same(r.first.netWorth, 55_000);
    // Take-home 80k, spending 48k: 32k saved a year, the first 5k tops up cash.
    const y1 = required(r.point(2026));
    near(y1.surplus, 32_000, 1e-6);
    near(y1.cash, 10_000, 1e-6);
    near(y1.invested, 77_000, 1e-6);
    near(r.end.netWorth, 55_000 + 10 * 32_000, 1e-6);
    same(r.fiYear, undefined); // 1.2M needed
  });

  test('partialFirstYear', () => {
    const r = Projection.run(plan(), undefined, d('2026-11-05'));
    assert.ok(r.points[1]!.year === 2026 && r.points[1]!.months === 2);
    near(r.points[1]!.surplus, 32_000.0 / 6, 1e-6);
    equal(r.monthly[0]?.monthKey, new MonthKey(2026, 11));
  });

  test('scenarioAdjustsIncomeSpendingAndReturns', () => {
    const s = new Scenario({ name: 'Bad', incomePct: -10, spendPct: 10, returnPct: 5 });
    const base = Projection.run(plan(), undefined, jan);
    const bad = Projection.run(plan(), s, jan);
    near(bad.points[1]!.gross, 90_000, 1e-6);
    near(bad.points[1]!.spending, 52_800, 1e-6);
    assert.ok(bad.points[1]!.invested > base.points[1]!.invested - 20_000);
  });

  test('scenarioSetsAReturnByAccountType', () => {
    const data = plan();
    data.accounts.push(new Account({ id: 'k', name: '401k', kind: 'retirement', balance: 20_000, returnPct: 0 }));
    data.accounts.push(new Account({ id: 'home', name: 'Home', kind: 'property', balance: 100_000, returnPct: 0 }));
    const year = (s: Scenario) => required(Projection.run(data, s, jan).point(2026));
    // A type that is listed takes its rate; the others keep each account's own.
    const split = year(new Scenario({ name: 'Split', returns: { retirement: 10, property: 3 } }));
    near(split.retirement, 22_000, 1e-6);
    near(split.property, 103_000, 1e-6);
    near(split.invested, 77_000, 1e-6);
    // A type's rate comes ahead of the one market return.
    const mixed = year(new Scenario({ name: 'Mixed', returnPct: 5, returns: { retirement: 0 } }));
    near(mixed.retirement, 20_000, 1e-6);
    assert.ok(mixed.invested > 77_000);
    near(mixed.property, 100_000, 1e-6);
    same(Scenario.decode(new Scenario({ name: 'Split', returns: { hsa: 4.5 } }).encode()).returnFor('hsa'), 4.5);
    same(new Scenario({ name: 'One', returnPct: 6 }).returnFor('savings'), undefined);
  });

  test('anAccountHeldBackIsLeftOutUntilItsYear', () => {
    const data = plan();
    data.accounts.push(new Account({ id: 'k', name: '401k', kind: 'retirement', balance: 20_000, returnPct: 0, annualContribution: 12_000, availableFromYear: 2030 }));
    const r = Projection.run(data, undefined, jan);
    // Until 2030 the 401k is in no total: net worth is cash and the brokerage account only.
    near(r.first.retirement, 0, 1e-6);
    near(r.first.held, 20_000, 1e-6);
    same(r.first.netWorth, 55_000);
    const y4 = required(r.point(2029));
    near(y4.retirement, 0, 1e-6);
    near(y4.held, 20_000 + 4 * 12_000, 1e-6);
    // From 2030 it counts, with everything paid in meanwhile.
    const y5 = required(r.point(2030));
    near(y5.retirement, 20_000 + 5 * 12_000, 1e-6);
    near(y5.held, 0, 1e-6);
    near(y5.netWorth - y4.netWorth, 80_000 + y5.surplus, 1e-6);
    // The account's own balance is still followed every year.
    near(required(y4.accounts.get('k')).balance, 68_000, 1e-6);

    // Held money pays for nothing: retired with no income, the shortfall comes before the 401k is touched.
    const lean = plan();
    lean.settings = required(lean.settings).copy({ retirementYear: 2026, retirementSpendMonthly: 4_000 });
    lean.accounts = [new Account({ id: 'k', name: '401k', kind: 'retirement', balance: 500_000, returnPct: 0, availableFromYear: 2028 })];
    const short = Projection.run(lean, undefined, jan);
    near(required(short.point(2027)).shortfall, 96_000, 1e-6);
    near(required(required(short.point(2027)).accounts.get('k')).balance, 500_000, 1e-6);
    assert.ok(required(required(short.point(2028)).accounts.get('k')).balance < 500_000);

    // A scenario's copy of the account follows the real one's year.
    const s = new Scenario({ name: 'Own', plan: ScenarioPlan.copying(data) });
    data.accounts[2] = data.accounts[2]!.copy({ availableFromYear: 2032 });
    same(data.applying(s).accounts.find((a) => a.id === 'k')?.availableFromYear, 2032);
    same(Account.decode(data.accounts[2]!.encode()).availableFromYear, 2032);
  });

  test('aLifeEventCarriesItsLoanItsRunningCostsAndTheSaleOfTheOneBefore', () => {
    const data = plan();
    data.categories.push(new Category({ id: 'home', name: 'Home', monthlyBudget: 0, growthPct: 0, ownGrowth: true }));
    data.lifeEvents = [
      new LifeEvent({ id: 'first', name: 'First home', year: 2028, amount: 60_000,
        purchase: new Purchase({ price: 300_000, ratePct: 6, termYears: 30, categoryId: 'home', appreciationPct: 2 }),
        costs: [new EventCost({ name: 'Taxes and upkeep', categoryId: 'home', monthly: 250 }), new EventCost({ name: 'Furniture', monthly: 100, years: 1, afterYears: 1 })] }),
      new LifeEvent({ id: 'second', name: 'Next home', year: 2032, amount: 100_000, purchase: new Purchase({ price: 400_000, ratePct: 0, termYears: 2, sellsPrevious: true }) }),
      new LifeEvent({ id: 'gift', name: 'Inheritance', year: 2029, amount: 10_000, kind: 'income' }),
    ];
    const events = data.eventPlan(jan.monthKey);
    const first = required(events.schedule('first')), second = required(events.schedule('second'));
    near(first.loan, 240_000, 1e-6);
    near(first.payment, 1438.92, 0.01);
    near(second.payment, 12_500, 1e-9);
    // Day one is the down payment; every month after, the loan and the running costs land on the budget.
    const r = Projection.run(data, undefined, jan);
    const y = (year: number) => required(r.point(year));
    near(y(2028).events, 60_000, 1e-6);
    near(y(2028).spending, 48_000 + 12 * (first.payment + 250), 1e-6);
    near(y(2029).events, -10_000, 1e-6);
    near(y(2029).spending, 48_000 + 12 * (first.payment + 250 + 100), 1e-6);
    near(y(2030).spending, 48_000 + 12 * (first.payment + 250), 1e-6);
    near(events.added('home', new MonthKey(2030, 6)), first.payment + 250, 1e-9);
    // 2032: the first home sells for its price grown 2% a year, less what's still owed after four years; its costs stop.
    near(first.saleValue, 300_000 * Math.pow(1.02, 4), 1e-6);
    near(first.owed, EventPlan.balance(first, 48), 1e-9);
    assert.ok(first.owed > 220_000 && first.owed < 230_000);
    assert.equal(second.sells, first);
    near(y(2032).events, 100_000 - first.proceeds, 1e-6);
    near(y(2032).spending, 48_000 + 12 * second.payment, 1e-6);
    near(y(2034).spending, 48_000, 1e-6);
    // Moving the event moves all of it.
    data.lifeEvents[0] = data.lifeEvents[0]!.copy({ year: 2030 });
    const moved = Projection.run(data, undefined, jan);
    near(required(moved.point(2028)).spending, 48_000, 1e-6);
    near(required(moved.point(2030)).events, 60_000, 1e-6);
    near(required(moved.point(2030)).spending, 48_000 + 12 * (first.payment + 250), 1e-6);
    // A scenario's spending change scales the running costs, never the loan payment.
    const lean = Projection.run(data, new Scenario({ name: 'Lean', spendPct: -50 }), jan);
    near(required(lean.point(2030)).spending, 24_000 + 12 * (first.payment + 125), 1e-6);
    const again = LifeEvent.decode(data.lifeEvents[0]!.encode());
    same(again.purchase?.categoryId, 'home');
    same(again.costs?.[1]?.afterYears, 1);
  });

  test('inflationRaisesRunningCostsAndOneOffsButNeverAPriceOrADownPayment', () => {
    const data = plan();
    data.settings = required(data.settings).copy({ inflationPct: 3 });
    data.lifeEvents = [
      new LifeEvent({ id: 'home', name: 'Home', year: 2030, amount: 100_000,
        purchase: new Purchase({ price: 500_000, ratePct: 0, termYears: 10, appreciationPct: 2 }), costs: [new EventCost({ name: 'Utilities', monthly: 400 })] }),
      new LifeEvent({ id: 'next', name: 'Next home', year: 2033, amount: 0, purchase: new Purchase({ price: 600_000, ratePct: 0, termYears: 0, sellsPrevious: true }) }),
      new LifeEvent({ id: 'wedding', name: 'Wedding', year: 2030, amount: 20_000 }),
    ];
    const events = data.eventPlan(jan.monthKey);
    const home = required(events.schedule('home'));
    // The price, the down payment and so the loan are exactly what was typed.
    same(home.price, 500_000);
    same(home.down, 100_000);
    near(home.payment, 400_000 / 120, 1e-9);
    // It sells for its price grown at its own rate, with no inflation on top.
    near(home.saleValue, 500_000 * Math.pow(1.02, 3), 1e-6);
    // Day one in January 2030: the down payment as typed, and the wedding raised by four years of inflation.
    near(events.upfront(new MonthKey(2030, 1)), 100_000 + 20_000 * Math.pow(1.03, 4), 1e-6);
    // The running cost rises with inflation; the loan payment never does.
    const lines = events.lines(new MonthKey(2031, 6));
    near(required(lines.find((l) => l.loan)).amount, 400_000 / 120, 1e-9);
    near(required(lines.find((l) => !l.loan)).amount, 400 * Math.pow(1.03, 5), 1e-9);
    // What's still owed falls by a payment a month; a home can be marked as the one kept for good.
    near(events.owed(home, new MonthKey(2030, 12)), 400_000 - 12 * (400_000 / 120), 1e-6);
    same(Purchase.decode(new Purchase({ price: 1, retirementHome: true }).encode()).retirementHome, true);
  });

  test('aLoanIsALifeEventOfItsOwn', () => {
    const data = plan();
    data.categories.push(new Category({ id: 'debt', name: 'Debt & fees', monthlyBudget: 0, growthPct: 0, ownGrowth: true }));
    data.lifeEvents = [
      new LifeEvent({ id: 'personal', name: 'Personal loan', year: 2027, amount: 0,
        purchase: new Purchase({ kind: 'personalLoan', price: 12_000, ratePct: 0, termYears: 2, categoryId: 'debt', cash: true }) }),
      new LifeEvent({ id: 'car', name: 'Car loan', year: 2027, amount: 0,
        purchase: new Purchase({ kind: 'carLoan', price: 24_000, ratePct: 6, termYears: 5, categoryId: 'debt' }) }),
      new LifeEvent({ id: 'school', name: 'Student loan', year: 2027, amount: 0,
        purchase: new Purchase({ kind: 'studentLoan', price: 20_000, ratePct: 6, termYears: 10, deferYears: 2 }) }),
    ];
    const events = data.eventPlan(jan.monthKey);
    const personal = required(events.schedule('personal')), car = required(events.schedule('car')), school = required(events.schedule('school'));
    // A personal loan's money comes in on day one; a car loan's pays for the car, so nothing lands.
    near(events.upfront(new MonthKey(2027, 1)), -12_000, 1e-9);
    near(personal.payment, 500, 1e-9);
    same(car.received, 0);
    near(car.payment, 463.99, 0.01);
    // A student loan waits two years, its interest building, then pays for ten.
    near(school.loan, 20_000 * Math.pow(1.005, 24), 1e-6);
    same(events.lines(new MonthKey(2028, 12)).some((l) => l.event.id === 'school'), false);
    near(required(events.lines(new MonthKey(2029, 1)).find((l) => l.event.id === 'school')).amount, school.payment, 1e-9);
    same(school.paidOff?.key, new MonthKey(2038, 12).key);
    near(events.owed(school, new MonthKey(2027, 12)), 20_000 * Math.pow(1.005, 12), 1e-6);
    // In the plan the money in is day-one money and the payments are spending on their group.
    const r = Projection.run(data, undefined, jan);
    near(required(r.point(2027)).events, -12_000, 1e-6);
    near(required(r.point(2027)).spending, 48_000 + 12 * (500 + car.payment), 1e-6);
    near(events.added('debt', new MonthKey(2027, 3)), 500 + car.payment, 1e-9);
    same(Purchase.decode(new Purchase({ kind: 'studentLoan', price: 1, deferYears: 4 }).encode()).deferYears, 4);
  });

  test('netWorthCountsEventLoansAndWhatTheyBought', () => {
    const data = plan();
    const bare = Projection.run(data, undefined, jan);
    data.lifeEvents = [
      // A loan already running: 24 payments of 500 from March 2025.
      new LifeEvent({ id: 'old', name: 'Old loan', year: 2025, month: 3, amount: 0,
        purchase: new Purchase({ kind: 'studentLoan', price: 12_000, ratePct: 0, termYears: 2 }) }),
      new LifeEvent({ id: 'home', name: 'Home', year: 2028, amount: 100_000,
        purchase: new Purchase({ kind: 'home', price: 500_000, ratePct: 0, termYears: 10, appreciationPct: 2 }) }),
      new LifeEvent({ id: 'last', name: 'Home for good', year: 2031, amount: 200_000,
        purchase: new Purchase({ kind: 'home', price: 600_000, ratePct: 0, termYears: 10, sellsPrevious: true, retirementHome: true }) }),
    ];
    const events = data.eventPlan(jan.monthKey);
    // Nothing is owed before a loan begins, and nothing is owned before it's bought.
    same(events.loansOwed(new MonthKey(2025, 2)), 0);
    same(events.worth(new MonthKey(2027, 12)), 0);
    near(events.loansOwed(new MonthKey(2025, 12)), 12_000 - 10 * 500, 1e-6);
    const r = Projection.run(data, undefined, jan);
    const y = (year: number) => required(r.point(year)), was = (year: number) => required(bare.point(year));
    // Today: what's left of the running loan is owed, on top of the debts.
    near(r.first.loans, 7_000, 1e-6);
    near(r.first.debt, bare.first.debt + 7_000, 1e-6);
    near(r.first.netWorth, bare.first.netWorth - 7_000, 1e-6);
    same(y(2027).loans, 0);
    // A home is in neither side of net worth: not its value, not its mortgage.
    same(y(2028).owned, 0);
    same(y(2028).loans, 0);
    near(y(2028).property, was(2028).property, 1e-6);
    near(y(2028).debt, was(2028).debt, 1e-6);
    const before = required(r.point(new MonthKey(2027, 12))), bought = required(r.point(new MonthKey(2028, 1)));
    // The month it's bought, net worth moves by what the month saved (the down payment and the mortgage payment
    // spent) and earned.
    const grew = [...bought.accounts.values()].reduce((n, f) => n + f.growth, 0);
    near(bought.netWorth - before.netWorth, bought.surplus + bought.contributions + grew, 1e-6);
    same(y(2030).owned, 0);
    same(y(2031).owned, 0);
    same(y(2031).loans, 0);
    // A loan dated earlier this year began then; any other event dated earlier this year lands this month.
    data.lifeEvents = [
      new LifeEvent({ id: 'loan', name: 'Loan', year: 2026, month: 2, amount: 0, purchase: new Purchase({ kind: 'personalLoan', price: 12_000, ratePct: 0, termYears: 2, cash: true }) }),
      new LifeEvent({ id: 'trip', name: 'Trip', year: 2026, month: 2, amount: 5_000 }),
    ];
    const june = new MonthKey(2026, 6), mid = data.eventPlan(june);
    same(required(mid.schedule('loan')).starts.key, new MonthKey(2026, 2).key);
    same(required(mid.schedule('trip')).starts.key, june.key);
    near(mid.upfront(june), 5_000, 1e-9);
    near(mid.loansOwed(new MonthKey(2026, 5)), 12_000 - 4 * 500, 1e-6);
    same(data.netWorth, data.assetsTotal + data.ownedTotal - data.debtTotal - data.loansTotal);
  });

  test('lifeEventMoneyMovesThroughInvestmentsNotCash', () => {
    const data = plan();
    data.lifeEvents = [
      new LifeEvent({ name: 'Wedding', year: 2027, amount: 30_000 }),
      new LifeEvent({ name: 'Inheritance', year: 2028, amount: 20_000, kind: 'income' }),
      new LifeEvent({ name: 'Boat', year: 2029, amount: 500_000 }),
    ];
    const r = Projection.run(data, undefined, jan);
    const y = (year: number) => required(r.point(year));
    // 2026 fills the cash reserve (10k) and invests the rest (77k). The wedding comes out of investments.
    near(y(2027).cash, 10_000, 1e-6);
    near(y(2027).invested, 77_000 - 30_000 + 32_000, 1e-6);
    // A windfall lands in investments.
    near(y(2028).cash, 10_000, 1e-6);
    near(y(2028).invested, 79_000 + 32_000 + 20_000, 1e-6);
    // A cost bigger than the investments empties them and leaves the rest unfunded; cash is never touched.
    near(y(2029).invested, 0, 1e-6);
    near(y(2029).cash, 10_000, 1e-6);
    near(y(2029).shortfall, 500_000 - 131_000 - 32_000, 1e-6);
  });

  test('retirementDrawsDownAndCanShortfall', () => {
    const data = plan();
    data.settings!.retirementYear = 2028;
    data.settings!.retirementSpendMonthly = 10_000;
    const r = Projection.run(data, undefined, jan);
    assert.ok(r.point(2028)!.retired);
    same(r.point(2028)!.gross, 0);
    assert.ok(r.shortfallYear !== undefined);
    // Investments run out; the cash, the emergency fund, is never drawn on.
    assert.ok(r.end.invested < 0.01 && r.end.cash >= r.first.cash - 0.01);
  });

  test('lifeEventsAndDebtsCount', () => {
    const data = plan();
    data.lifeEvents = [new LifeEvent({ name: 'Wedding', year: 2027, amount: 30_000, month: 6 })];
    data.debts = [new Debt({ name: 'Loan', balance: 12_000, aprPct: 0, minPayment: 1_000 })];
    const r = Projection.run(data, undefined, jan);
    same(r.first.debt, 12_000);
    same(r.point(2026)!.debtPayments, 12_000);
    same(r.point(2026)!.debt, 0);
    same(r.point(2027)!.events, 30_000);
    same(r.point(new MonthKey(2027, 6))!.events, 30_000);
    near(r.end.netWorth, 55_000 - 12_000 + 10 * 32_000 - 30_000, 1e-6);
  });

  test('fiYearWhenInvestmentsCoverSpending', () => {
    const data = plan();
    data.accounts[1]!.balance = 1_150_000;
    const r = Projection.run(data, undefined, jan);
    same(r.fiYear, 2027); // 1,177,000 at end of 2026; 1,209,000 at end of 2027
  });

  test('perAccountFlowsReconcile', () => {
    const data = plan();
    data.accounts[0]!.returnPct = 2;
    data.accounts[1]!.returnPct = 7;
    data.accounts.push(
      new Account({ id: 'k', name: '401k', kind: 'retirement', balance: 20_000, returnPct: 7, annualContribution: 12_000 }),
    );
    data.accounts.push(new Account({ id: 'h', name: 'HSA', kind: 'hsa', balance: 3_000, returnPct: 5, annualContribution: 4_000 }));
    data.settings!.retirementYear = 2032;
    data.settings!.retirementSpendMonthly = 9_000;
    const r = Projection.run(data, undefined, jan);
    equal(
      r.accounts.map((a) => a.name),
      ['Checking', 'Index', '401k', 'HSA'],
    );
    const y = r.point(2026)!;
    near(y.accounts.get('k')!.added, 12_000, 1e-6);
    near(y.accounts.get('h')!.added, 4_000, 1e-6);
    for (const a of r.accounts) {
      let prev = r.first.accounts.get(a.id)!.balance;
      for (const p of r.points.slice(1)) {
        const f = p.accounts.get(a.id)!;
        near(prev + f.added + f.growth - f.withdrawn - f.balance, 0, 1e-6);
        prev = f.balance;
      }
    }
    for (const p of r.points) {
      const sum = (bucket: string): number =>
        r.accounts.filter((a) => a.bucket === bucket).reduce((total, a) => total + p.accounts.get(a.id)!.balance, 0);
      assert.ok(Math.abs(sum('cash') - p.cash) < 1e-6 && Math.abs(sum('retirement') - p.retirement) < 1e-6);
    }
    assert.ok(r.points.some((p) => (p.accounts.get(data.accounts[1]!.id)?.withdrawn ?? 0) > 0));
  });

  test('placeholderAccountsWhenNoneExist', () => {
    const data = plan();
    data.accounts = [];
    const r = Projection.run(data, undefined, jan);
    equal(
      r.accounts.map((a) => a.id),
      ['projection.cash', 'projection.invested'],
    );
    const y = r.point(2026)!;
    near(y.accounts.get('projection.cash')!.balance, 10_000, 1e-6);
    near(y.accounts.get('projection.invested')!.added, 22_000, 1e-6);
  });

  test('monthlyCompoundingMatchesYearlyRate', () => {
    const data = new LedgerData();
    data.settings = new Settings({ inflationPct: 0, cashReserveTarget: 0, projectionEndYear: 2026 });
    data.accounts = [new Account({ name: 'Index', kind: 'brokerage', balance: 100_000, returnPct: 6 })];
    const r = Projection.run(data, undefined, jan);
    near(r.end.invested, 106_000, 0.01);
  });
});

describe('PlanChangeTests', () => {
  test('yearlyChangeAnchorsLaterYears', () => {
    const s = new IncomeSource({ name: 'Pay', annual: 100_000, growthPct: 10, startYear: 2026 });
    near(Plan.salary(s, 2027, 2026), 110_000, 1e-6);
    s.overrides = { '2028': 150_000 };
    near(Plan.salary(s, 2027, 2026), 110_000, 1e-6);
    same(Plan.salary(s, 2028, 2026), 150_000);
    near(Plan.salary(s, 2029, 2026), 165_000, 1e-6);
  });

  test('monthChangeIsOneOffAndCountsInYear', () => {
    const s = new IncomeSource({ name: 'Pay', annual: 120_000, growthPct: 0, startYear: 2026 });
    s.overrides = { '2026-12': 25_000 }; // bonus month
    s.bonusOverrides = { '2027': 6_000 };
    same(Plan.grossIncome(s, new MonthKey(2026, 11), 2026), 10_000);
    same(Plan.grossIncome(s, new MonthKey(2026, 12), 2026), 25_000);
    same(Plan.grossIncome(s, 2026, 2026), 135_000);
    same(Plan.grossIncome(s, 2027, 2026), 126_000);
  });

  test('categoryChangesFlowIntoBudgetAndProjection', () => {
    const data = new LedgerData();
    const c = new Category({ id: 'fun', name: 'Fun', monthlyBudget: 100, growthPct: 0, ownGrowth: true });
    c.overrides = { '2026-12': 600, '2027': 200 };
    data.categories = [c];
    const dec = BudgetMath.summary(data, new MonthKey(2026, 12), d('2026-11-05'));
    same(dec.budgeted, 600);
    same(Plan.categoryBudget(c, new MonthKey(2027, 4), 2026, 3), 200);
    c.overrides['2027-03'] = 350;
    same(Plan.categoryBudget(c, new MonthKey(2027, 2), 2026, 3), 200);
    same(Plan.categoryBudget(c, new MonthKey(2027, 9), 2026, 3), 350); // carried forward
    delete c.overrides['2027-03'];
    data.settings = new Settings({ inflationPct: 0, projectionEndYear: 2027 });
    const r = Projection.run(data, undefined, d('2026-11-05'));
    same(r.point(2026)!.spending, 700); // Nov 100 + Dec 600
    same(r.point(2027)!.spending, 2_400);
  });

  test('contributionChanges', () => {
    const a = new Account({ name: '401k', kind: 'retirement', annualContribution: 12_000 });
    a.contributionOverrides = { '2027': 24_000, '2026-12': 5_000 };
    same(Plan.contribution(a, new MonthKey(2026, 11), 2026), 1_000);
    same(Plan.contribution(a, new MonthKey(2026, 12), 2026), 5_000);
    same(Plan.contribution(a, new MonthKey(2027, 1), 2026), 2_000);
  });

  test('setAndClear', () => {
    let o: Overrides | undefined = undefined;
    o = Plan.set(o, '2027', 5);
    assert.ok(Plan.hasChange(o, '2027'));
    o = Plan.set(o, '2027-03', 1);
    o = Plan.set(o, '2027', undefined);
    assert.ok(Plan.hasChange(o, '2027')); // the month still counts for the year
    o = Plan.set(o, '2027-03', undefined);
    assert.ok(o === undefined);
  });
});

describe('RecordTests', () => {
  test('envelopeRoundTripKeepsTypes', () => {
    const t = new Transaction({ date: d('2026-11-05'), amount: 12.5, payee: 'Café', categoryId: 'food' });
    const e = Envelope.make(t, 10);
    const wire = Envelope.decode(JSON.parse(JSON.stringify(e)));
    equal(wire.decode(Transaction), t);
    const c = new Category({ name: 'Food', monthlyBudget: 500, sortOrder: 3 });
    equal(Envelope.make(c, 1).decode(Category), c);
  });

  test('mergeIsLastWriterWins', () => {
    const a = Envelope.make(new Category({ id: 'x', name: 'Old' }), 100);
    const b = Envelope.make(new Category({ id: 'x', name: 'New' }), 200);
    let local = new Map([[a.key, a]]);
    let r = Records.merge(local, [b]);
    assert.ok(r.changed && r.merged.get(a.key)?.decode(Category)?.name === 'New');
    local = new Map([[b.key, b]]);
    r = Records.merge(local, [a]);
    assert.ok(!r.changed && r.merged.get(a.key)?.decode(Category)?.name === 'New');
  });

  test('deletedRecordsAreHidden', () => {
    const e = Envelope.make(new Goal({ id: 'g', name: 'Trip', target: 1 }), 5, true);
    same(Records.data([e]).goals.length, 0);
  });

  // `Pairing` (ledger://pair links, server list) is the iPhone's way to reach the Mac and is not ported.
  test('pairingLink', { skip: 'Pairing is not part of the web port' }, () => {});
});

describe('LegacyImportTests', () => {
  /** Fixture produced by `server/src/legacy.ts` from the old Ledger plan; every record must decode. */
  test('serverImportDecodes', () => {
    const body = JSON.parse(readFileSync(new URL('./Fixtures/legacy-import.json', import.meta.url), 'utf8')) as { records: unknown[] };
    const records = body.records.map((record) => Envelope.decode(record));
    const data = Records.data(records);
    const decoded =
      data.accounts.length +
      data.categories.length +
      data.incomes.length +
      data.scenarios.length +
      data.debts.length +
      data.lifeEvents.length +
      data.goals.length +
      (data.settings === undefined ? 0 : 1);
    same(decoded, records.length);
    same(data.settings?.projectionEndYear, 2060);
    same(
      data.categories.reduce((total, c) => total + c.monthlyBudget, 0),
      5300,
    );
    same(data.activeScenario?.id, 'baseline');
    const r = Projection.run(data, data.activeScenario, d('2026-11-05'));
    assert.ok(r.end.netWorth > 0);
  });
});

describe('ScenarioSetupTests', () => {
  function base(): LedgerData {
    const data = new LedgerData();
    data.settings = new Settings({
      federalTaxPct: 20,
      stateTaxPct: 0,
      ficaPct: 0,
      inflationPct: 0,
      cashReserveTarget: 0,
      projectionEndYear: 2030,
      activeScenarioId: 'own',
    });
    data.incomes = [new IncomeSource({ id: 'pay', name: 'Pay', annual: 100_000, growthPct: 0, startYear: 2026 })];
    data.categories = [new Category({ id: 'life', name: 'Life', monthlyBudget: 4_000, growthPct: 0, ownGrowth: true })];
    data.accounts = [new Account({ id: 'idx', name: 'Index', kind: 'brokerage', balance: 10_000, returnPct: 0 })];
    return data;
  }

  test('ownSetupReplacesPlanInputsButKeepsRealBalances', () => {
    const data = base();
    const plan = ScenarioPlan.copying(data);
    plan.incomes[0]!.annual = 150_000;
    plan.categories[0]!.overrides = { '2027': 6_000 };
    plan.settings!.retirementYear = 2029;
    plan.accounts[0]!.balance = 999_999; // ignored: balances come from the real account
    plan.accounts[0]!.annualContribution = 12_000;
    const own = new Scenario({ id: 'own', name: 'Move', plan });
    data.scenarios = [new Scenario({ id: 'baseline', name: 'Baseline' }), own];
    data.accounts[0]!.balance = 20_000; // real balance changed after the copy

    const applied = data.applying(own);
    same(applied.incomes[0]!.annual, 150_000);
    same(applied.accounts[0]!.balance, 20_000);
    same(applied.accounts[0]!.annualContribution, 12_000);
    same(applied.settings?.activeScenarioId, 'own');

    const cmp = new ScenarioComparison(data, data.scenarios[0], own, d('2026-01-01'));
    near(cmp.a.point(2026)!.gross, 100_000, 1e-6);
    near(cmp.b.point(2026)!.gross, 150_000, 1e-6);
    same(cmp.b.point(2027)!.spending, 72_000);
    assert.ok(cmp.b.point(2029)!.retired);
    assert.ok(!cmp.a.point(2029)!.retired);
    equal(cmp.years, [2026, 2027, 2028, 2029, 2030]);
    near(ScenarioComparison.totals(cmp.a).gross, 500_000, 1e-6);
  });

  test('putAndRemove', () => {
    const plan = ScenarioPlan.copying(base());
    const cat = plan.categories[0]!.copy();
    cat.monthlyBudget = 1;
    const putCat = plan.put(cat);
    assert.ok(putCat);
    same(plan.categories[0]!.monthlyBudget, 1);
    const putEvent = plan.put(new LifeEvent({ name: 'Car', year: 2028, amount: 30_000 }));
    assert.ok(putEvent && plan.lifeEvents.length === 1);
    const putTx = plan.put(new Transaction({ date: d('2026-01-01'), amount: 1, payee: 'x' }));
    assert.ok(!putTx);
    const removed = plan.remove(plan.lifeEvents[0]!);
    assert.ok(removed);
    same(plan.lifeEvents.length, 0);
  });

  test('scenarioWithPlanRoundTrips', () => {
    const s = new Scenario({ name: 'Move', plan: ScenarioPlan.copying(base()) });
    equal(Envelope.make(s, 1).decode(Scenario), s);
    const plain = new Scenario({ name: 'Plain' });
    const decoded = required(Envelope.make(plain, 1).decode(Scenario));
    missing(decoded.plan);
  });
});

describe('RSUTests', () => {
  function grant(): IncomeSource {
    return new IncomeSource({
      id: 'rsu',
      name: 'RSUs',
      annual: 0,
      growthPct: 10,
      startYear: 2026,
      kind: 'rsu',
      grant: 100_000,
      vesting: [5, 15, 40, 40],
      depositAccountId: 'idx',
    });
  }

  test('scheduleGrowthAndVestMonths', () => {
    const r = grant();
    same(Plan.vest(r, 2026), 5_000);
    near(Plan.vest(r, 2027), 16_500, 1e-6); // 15% grown one year
    near(Plan.vest(r, 2029), 40_000 * 1.331, 1e-6);
    same(Plan.vest(r, 2030), 0);
    same(Plan.grossIncome(r, new MonthKey(2026, 3), 2026), 1_250);
    same(Plan.grossIncome(r, new MonthKey(2026, 4), 2026), 0);
    same(Plan.grossIncome(r, 2026, 2026), 5_000);
    same(Plan.salary(r, 2026, 2026), 0);
    const yearly = r.copy({ vestMonths: [12] });
    same(Plan.grossIncome(yearly, new MonthKey(2026, 12), 2026), 5_000);
    const changed = r.copy({ overrides: { '2027': 30_000 } });
    same(Plan.vest(changed, 2027), 30_000);
    near(Plan.vest(changed, 2028), 48_400, 1e-6); // year change is one-off
  });

  test('vestsGoToTheAccountNotSpending', () => {
    const data = new LedgerData();
    data.settings = new Settings({
      federalTaxPct: 25,
      stateTaxPct: 0,
      ficaPct: 0,
      inflationPct: 0,
      cashReserveTarget: 0,
      projectionEndYear: 2030,
    });
    data.incomes = [new IncomeSource({ name: 'Pay', annual: 120_000, growthPct: 0, startYear: 2026 }), grant()];
    data.categories = [new Category({ name: 'Life', monthlyBudget: 7_500, growthPct: 0, ownGrowth: true })];
    data.accounts = [
      new Account({ id: 'idx', name: 'Brokerage', kind: 'brokerage', returnPct: 0 }),
      new Account({ id: 'k', name: '401k', kind: 'retirement', returnPct: 0 }),
    ];
    near(data.takeHome(new MonthKey(2026, 3), 2026), 7_500, 1e-6); // RSU not spendable
    near(data.rsuNet(2026, 2026), 3_750, 1e-6);
    const r = Projection.run(data, undefined, d('2026-01-01'));
    const y = r.point(2026)!;
    near(y.gross, 125_000, 1e-6);
    near(y.surplus, 0, 1e-6); // salary exactly covers spending; RSUs don't change that
    near(y.contributions, 3_750, 1e-6); // net vest counted as savings
    near(y.invested, 3_750, 1e-6); // landed in the brokerage account
    near(r.point(2029)!.invested, 3_750 + 12_375 + 36_300 + 39_930, 1e-6);
  });

  test('annual grants follow their linked salary and keep vesting after retirement', () => {
    const pay = new IncomeSource({
      id: 'pay', name: 'Pay', annual: 300_000, startYear: 2028, bonus: 30_000,
      overrides: { '2029': 400_000 },
    });
    const rsu = IncomeSource.decode(grant().copy({
      startYear: 2028, grantPct: 20, grantSalaryId: pay.id, vesting: [25, 75],
    }).encode());
    const data = new LedgerData();
    data.incomes = [pay, rsu];
    data.settings = new Settings({
      projectionEndYear: 2031, retirementYear: 2030, federalTaxPct: 25, stateTaxPct: 0, ficaPct: 0,
    });
    data.accounts = [new Account({ id: 'idx', name: 'Brokerage', kind: 'brokerage', returnPct: 0 })];

    near(data.grossIncome(rsu, 2028, 2026), 15_000, 1e-6);
    near(data.grossIncome(rsu, 2029, 2026), 69_500, 1e-6);
    near(data.grossIncome(rsu, 2030, 2026), 66_000, 1e-6);
    same(data.grossIncome(rsu, 2031, 2026), 0);
    near(data.grossIncome(rsu.copy({ endYear: 2028 }), 2029, 2026), 49_500, 1e-6);
    same(data.grossIncome(rsu.copy({ grantSalaryId: 'missing' }), 2029, 2026), 0);
    const manual = rsu.copy({ overrides: { '2029': 20_000, '2029-03': 1_000 } });
    near(data.grossIncome(manual, 2029, 2026), 16_000, 1e-6);

    const result = Projection.run(data, undefined, d('2026-01-01'));
    near(result.point(2029)!.gross, 430_000 + 69_500, 1e-6);
    near(result.point(2030)!.gross, 66_000, 1e-6);
    near(result.point(2030)!.contributions, 49_500, 1e-6);
  });

  test('percentage bonus follows base salary starting in the selected year', () => {
    const pay = new IncomeSource({
      name: 'Pay', annual: 100_000, startYear: 2026, growthPct: 10, bonus: 5_000,
      bonusPct: 10, bonusStartYear: 2027,
      overrides: { '2028': 150_000, '2029-01': 8_000 }, bonusOverrides: { '2028': 0 },
    });
    const decoded = IncomeSource.decode(pay.encode());
    same(Plan.bonus(decoded, 2026, 2026), 5_000);
    near(Plan.bonus(decoded, 2027, 2026), 11_000, 1e-6);
    same(Plan.bonus(decoded, 2028, 2026), 0);
    near(Plan.bonus(decoded, 2029, 2026), 16_500, 1e-6);
    near(Plan.grossIncome(decoded, 2029, 2026), 8_000 + 181_500 * 11 / 12, 1e-6);
  });
});

describe('BankTransactionTests', () => {
  test('excludedTransactionsDontCount', () => {
    const data = new LedgerData();
    data.categories = [new Category({ id: 'food', name: 'Food', monthlyBudget: 500 })];
    data.transactions = [
      new Transaction({ date: d('2026-11-02'), amount: 100, payee: 'Market', categoryId: 'food', source: 'plaid', reviewed: false }),
      new Transaction({ date: d('2026-11-03'), amount: 900, payee: 'Card payment', source: 'plaid', reviewed: false, excluded: true }),
    ];
    const s = BudgetMath.summary(data, new MonthKey(2026, 11), d('2026-11-05'));
    same(s.spent, 100);
    assert.ok(data.transactions[0]!.needsReview && data.transactions[0]!.isBank);
    assert.ok(!data.transactions[1]!.counts);
  });

  function grouped(): LedgerData {
    const cats = [
      new Category({ id: 'food', name: 'Food', monthlyBudget: 500 }),
      new Category({ id: 'food.fast', name: 'Fast food', parentId: 'food' }),
      new Category({ id: 'food.rest', name: 'Restaurants', parentId: 'food' }),
      new Category({ id: 'income', name: 'Income', role: 'income' }),
      new Category({ id: 'income.pay', name: 'Paycheck', parentId: 'income' }),
      new Category({ id: 'credits', name: 'Card credits', role: 'credit' }),
      new Category({ id: 'credits.resy', name: 'Resy', parentId: 'credits' }),
      new Category({ id: 'transfers', name: 'Transfers', role: 'transfer' }),
      new Category({ id: 'transfers.card', name: 'Credit card payment', parentId: 'transfers' }),
    ];
    return Records.data(cats.map((c) => Envelope.make(c, 1)));
  }

  test('subcategoriesRollUpAndRolesCount', () => {
    const data = grouped();
    equal(
      data.categories.map((c) => c.id),
      ['food'],
    ); // only budget groups are budget lines
    same(data.path('food.fast'), 'Food › Fast food');
    equal(
      data.groups.map((c) => c.id),
      ['food', 'income', 'credits', 'transfers'],
    );
    data.transactions = [
      new Transaction({ id: 'a', date: d('2026-11-02'), amount: 20, payee: 'Chipotle', categoryId: 'food.fast' }),
      new Transaction({ id: 'b', date: d('2026-11-03'), amount: 60, payee: 'Omaggio', categoryId: 'food.rest' }),
      new Transaction({ id: 'c', date: d('2026-11-04'), amount: 5, kind: 'income', payee: 'Chipotle', categoryId: 'food.fast' }), // refund
      new Transaction({ id: 'd', date: d('2026-11-05'), amount: 3_000, kind: 'income', payee: 'Payroll', categoryId: 'income.pay' }),
      new Transaction({ id: 'e', date: d('2026-11-05'), amount: 900, payee: 'Card payment', categoryId: 'transfers.card', excluded: true }),
      new Transaction({ id: 'f', date: d('2026-11-06'), amount: 23.45, kind: 'income', payee: 'Resy credit', categoryId: 'credits.resy', excluded: true }),
    ];
    data.transactions[1]!.creditId = 'f';
    data.transactions[1]!.creditAmount = 23.45;
    const s = BudgetMath.summary(data, new MonthKey(2026, 11), d('2026-11-05'));
    near(s.spent, 20 + 60 - 23.45 - 5);
    same(s.categories.find((c) => c.id === 'food')?.transactions, 3);
    same(s.income, 3_000);
    same(s.uncategorized, 0);
  });

  test('setAsideCountsFromTheFirstUntilRealSpendingCoversIt', () => {
    const data = grouped();
    const family = new Category({ id: 'family', name: 'Family', monthlyBudget: 800 });
    family.sortOrder = 1;
    const his = new Category({ id: 'family.his', name: 'His parents', parentId: 'family' });
    his.setAsideMonthly = 500;
    his.setAsideSince = '2026-11';
    data.categories.push(family);
    data.subcategories.push(his);
    const nov = new MonthKey(2026, 11);
    let s = BudgetMath.summary(data, nov, d('2026-11-01'));
    same(s.spent, 500); // on the 1st, before anything is sent
    same(s.categories.find((c) => c.id === 'family')?.spent, 500);
    data.transactions = [new Transaction({ date: d('2026-11-04'), amount: 300, payee: 'Zelle to Dad', categoryId: 'family.his' })];
    s = BudgetMath.summary(data, nov, d('2026-11-06'));
    assert.ok(s.spent === 500 && s.setAsides[0]?.remaining === 200); // real 300 + 200 still to send, never double
    data.transactions.push(new Transaction({ date: d('2026-11-20'), amount: 250, payee: 'Zelle to Dad', categoryId: 'family.his' }));
    same(BudgetMath.summary(data, nov, d('2026-11-21')).spent, 550); // sent more than planned
    same(BudgetMath.summary(data, new MonthKey(2026, 10), d('2026-11-21')).spent, 0); // before it started
    same(BudgetMath.summary(data, new MonthKey(2026, 12), d('2026-11-21')).setAsides.length, 0); // future month
  });

  test('paceCountsFixedAmountsFromTheFirst', () => {
    const data = grouped();
    data.categories[0]!.monthlyBudget = 600; // Food
    const family = new Category({ id: 'family', name: 'Family', monthlyBudget: 3_000 });
    family.sortOrder = 1;
    const his = new Category({ id: 'family.his', name: 'His parents', parentId: 'family' });
    his.setAsideMonthly = 3_000;
    his.setAsideSince = '2026-03';
    data.categories.push(family);
    data.subcategories.push(his);
    data.transactions = [new Transaction({ date: d('2026-11-03'), amount: 300, payee: 'Harris Teeter', categoryId: 'food.rest' })];
    const today = d('2026-11-10'); // a third of November
    const pace = new BudgetPace(BudgetMath.summary(data, new MonthKey(2026, 11), today), today);
    assert.ok(pace.budgeted === 3_600 && pace.spent === 3_300);
    near(pace.expectedByNow, 3_000 + 200); // all of the fixed amount, a third of the rest
    near(pace.aheadOfPace, 100);
    near(pace.projected, 3_000 + 900); // food at 300 per third of a month
    const past = new BudgetPace(BudgetMath.summary(data, new MonthKey(2026, 10), today), today);
    assert.ok(past.fraction === 1 && past.projected === undefined && past.expectedByNow === 3_600);
  });

  test('paceFollowsHowTheMonthUsuallyUnfolds', () => {
    const data = grouped();
    data.categories[0]!.monthlyBudget = 300; // Food: a little every day
    const loan = new Category({ id: 'debt', name: 'Debt & fees', monthlyBudget: 600 });
    loan.sortOrder = 1;
    data.categories.push(loan);
    data.subcategories.push(new Category({ id: 'debt.loan', name: 'Loan repayment', parentId: 'debt' }));
    const txs: Transaction[] = [];
    for (const month of ['2026-08', '2026-09', '2026-10', '2026-11']) {
      txs.push(new Transaction({ date: d(`${month}-05`), amount: 600, payee: 'SoFi', categoryId: 'debt.loan' })); // always on the 5th
      for (let day = 1; day <= (month === '2026-11' ? 10 : 30); day++) {
        const date = d(`${month}-${String(day).padStart(2, '0')}`);
        txs.push(new Transaction({ date, amount: 10, payee: 'Lunch', categoryId: 'food.rest' }));
      }
    }
    data.transactions = txs;
    const today = d('2026-11-10');
    const nov = new MonthKey(2026, 11);
    const summary = BudgetMath.summary(data, nov, today);
    same(summary.spent, 700);

    // A straight line assumes the loan payment keeps coming: 700 in a third of the month, so 2,100 by the end.
    near(new BudgetPace(summary, today).projected, 2_100);

    // Knowing the month's shape: the loan is done, and lunch usually adds 200 more after the 10th.
    const pace = new BudgetPace(data, summary, today);
    assert.ok(pace.usesHistory && pace.expectedByDay.length === 31);
    near(pace.projected, 900);
    near(pace.expectedByNow, 600 + 100); // the whole loan by the 5th, a third of food
    near(pace.aheadOfPace, 0);
    near(pace.expectedByDay[4], 40); // the step on the 5th
    near(pace.expectedByDay[5], 650);
    near(pace.expectedByDay[30], 900);

    // Too little history: the straight line again.
    const short = data.copy();
    short.transactions = txs.filter((t) => !t.date.isBefore(d('2026-10-01')));
    const fallback = new BudgetPace(short, BudgetMath.summary(short, nov, today), today);
    assert.ok(!fallback.usesHistory);
    near(fallback.projected, 2_100);
  });

  test('suggestedBudgetsAverageRecentMonths', () => {
    const data = grouped();
    data.categories[0]!.monthlyBudget = 100;
    data.transactions = [
      new Transaction({ date: d('2026-10-05'), amount: 400, payee: 'Chipotle', categoryId: 'food.fast' }),
      new Transaction({ date: d('2026-09-05'), amount: 200, payee: 'Chipotle', categoryId: 'food.fast' }),
      new Transaction({ date: d('2026-09-06'), amount: 20, kind: 'income', payee: 'Chipotle', categoryId: 'food.fast' }), // refund
      new Transaction({ date: d('2026-11-02'), amount: 999, payee: 'Chipotle', categoryId: 'food.fast' }), // this month: not counted
    ];
    const s = required(BudgetMath.suggestedBudgets(data, 3, d('2026-11-06'))[0]);
    same(s.current, 100);
    near(s.average, 580.0 / 3);
    same(s.suggested, 190);
    const c = BudgetMath.apply(s, d('2026-11-06'));
    equal(c.overrides, { '2026-11': 190, '2027': 190 });
    same(Plan.categoryBudget(c, new MonthKey(2026, 12), 2026, 3), 190);
  });

  test('scenarioSetupSwapsPlanInputsButNotTransactions', () => {
    const data = grouped();
    data.categories.push(new Category({ id: 'tech', name: 'Technology', monthlyBudget: 1_250 }));
    data.transactions = [new Transaction({ date: d('2026-11-02'), amount: 50, payee: 'OpenAI', categoryId: 'tech' })];
    const plan = new ScenarioPlan({ categories: [new Category({ id: 'food', name: 'Food', monthlyBudget: 900 })] });
    const putSub = plan.put(new Category({ id: 'food.x', name: 'Sub', parentId: 'food' }));
    assert.ok(!putSub); // subcategories stay real
    const s = new Scenario({ name: 'Stretch', plan });
    const v = data.applying(s);
    equal(
      v.categories.map((c) => c.monthlyBudget),
      [900, 1_250],
    ); // scenario budget + a group added later
    equal(v.transactions, data.transactions);
    same(v.path('food.fast'), 'Food › Fast food');
    same(BudgetMath.summary(v, new MonthKey(2026, 11), d('2026-11-06')).uncategorized, 0);
  });

  test('contributionsCanFollowPay', () => {
    const data = new LedgerData();
    const pay = new IncomeSource({ name: 'Pay', annual: 0, growthPct: 0, startYear: 2026 });
    pay.overrides = { '2026-10': 9_000, '2026-11': 8_000 };
    data.incomes = [pay];
    const k = new Account({ name: '401k', kind: 'retirement', annualContribution: 12_000 });
    k.payPct = 6;
    near(data.contribution(k, new MonthKey(2026, 10), 2026), 540);
    k.contributionOverrides = { '2026-11': 100 };
    same(data.contribution(k, new MonthKey(2026, 11), 2026), 100);
    near(data.contribution(k, 2026, 2026), 640);
    k.payPct = undefined;
    same(data.contribution(k, new MonthKey(2026, 10), 2026), 1_000);
    assert.ok(k.isPayroll && !new Account({ name: 'Brokerage', kind: 'brokerage' }).isPayroll);
  });

  test('payrollContributionsComeOutBeforeTax', () => {
    const data = new LedgerData();
    data.settings = new Settings({ federalTaxPct: 20, stateTaxPct: 5, ficaPct: 7.5, projectionEndYear: 2030 });
    const pay = new IncomeSource({ name: 'Pay', annual: 120_000, growthPct: 0, startYear: 2026 });
    pay.depositMatch = 'PAYROLL';
    data.incomes = [pay];
    const k = new Account({ name: '401k', kind: 'retirement' });
    k.payPct = 10; // 1,000 a month
    data.accounts = [
      k,
      new Account({ name: 'HSA', kind: 'hsa', annualContribution: 3_600 }), // 300 a month
      new Account({ name: 'Brokerage', kind: 'brokerage', annualContribution: 6_000 }),
    ];
    const p = data.pay(new MonthKey(2026, 5), { baseYear: 2026 });
    assert.ok(p.gross === 10_000 && p.retirement === 1_000 && p.hsa === 300);
    near(p.taxes, 8_700 * 0.25 + 9_700 * 0.075); // income tax after both, FICA after HSA only
    near(p.takeHome, 10_000 - 1_300 - 2_175 - 727.5);
    const plan = BudgetMath.cashFlowPlan(data, new MonthKey(2026, 5), d('2026-05-01'));
    same(plan.contributions, 500); // only the brokerage comes out of take-home
    const r = Projection.run(data, undefined, d('2026-01-01'));
    const y = r.point(2026)!;
    near(y.taxes, 12 * (2_175 + 727.5), 1e-6);
    near(y.surplus, 120_000 - y.taxes - 12 * 1_800, 1e-6); // all contributions leave the cash flow once
  });

  test('partnerContributionsComeFromPartnerPay', () => {
    const data = new LedgerData();
    data.settings = new Settings({ federalTaxPct: 20, stateTaxPct: 0, ficaPct: 0, projectionEndYear: 2030 });
    const partner = new IncomeSource({ name: 'Partner salary', annual: 60_000, growthPct: 0, startYear: 2026 });
    partner.owner = 'partner';
    data.incomes = [new IncomeSource({ name: 'My salary', annual: 120_000, growthPct: 0, startYear: 2026 }), partner];
    const mine = new Account({ name: '401k', kind: 'retirement' });
    mine.payPct = 10;
    const theirs = new Account({ name: 'Partner 401k', kind: 'retirement' });
    theirs.payPct = 10;
    theirs.owner = 'partner';
    const theirHSA = new Account({ name: 'Partner HSA', kind: 'hsa', annualContribution: 1_200 });
    theirHSA.owner = 'partner';
    data.accounts = [mine, theirs, theirHSA];
    const m = new MonthKey(2026, 3);
    same(data.contribution(mine, m, 2026), 1_000);
    same(data.contribution(theirs, m, 2026), 500);
    const p = data.pay(m, { baseYear: 2026 });
    assert.ok(p.gross === 15_000 && p.retirement === 1_500 && p.hsa === 100);
    near(p.taxes, 9_000 * 0.2 + 4_400 * 0.2);
    let mineOnly = data.pay(m, { baseYear: 2026, sources: [data.incomes[0]!] });
    assert.ok(mineOnly.retirement === 1_000 && mineOnly.hsa === 0);
    data.incomes[1]!.enabled = false; // no partner pay: nothing comes out of it
    mineOnly = data.pay(m, { baseYear: 2026 });
    assert.ok(mineOnly.retirement === 1_000 && mineOnly.hsa === 0);
  });

  test('upgradePaidWithTheSalesEquityFollowsTheFirstHome', () => {
    const first = (price: number) => new LifeEvent({ id: 'first', name: 'First home', symbol: 'house', year: 2030, amount: 300_000,
      purchase: new Purchase({ kind: 'home', price, ratePct: 6, termYears: 30, appreciationPct: 2 }) });
    const upgrade = new LifeEvent({ id: 'up', name: 'Upgraded home', symbol: 'house', year: 2035, amount: 0,
      purchase: new Purchase({ kind: 'home', price: 500_000, ratePct: 7, termYears: 30, appreciationPct: 1, sellsPrevious: true, borrow: 500_000 }) });
    const last = new LifeEvent({ id: 'last', name: 'Retirement home', symbol: 'house', year: 2040, amount: 400_000,
      purchase: new Purchase({ kind: 'home', price: 400_000, ratePct: 0, termYears: 0, sellsPrevious: true }) });
    const plan = (price: number) => new EventPlan([first(price), upgrade, last], 3, new MonthKey(2026, 1));
    const a = plan(1_000_000), b = plan(1_500_000);
    const ua = a.schedule('up')!, ub = b.schedule('up')!;
    const fa = a.schedule('first')!;
    near(ua.down, fa.proceeds, 1e-6); // the down payment is what the sale leaves
    near(ua.loan, 500_000, 1e-6);
    near(ua.price, fa.proceeds + 500_000, 1e-6);
    near(ub.price - ua.price, b.schedule('first')!.proceeds - fa.proceeds, 1e-6); // the price follows the first home's equity
    assert.ok(ub.price > ua.price);
    near(a.upfront(new MonthKey(2035, 1)), 0, 1e-6); // the equity goes straight into the new home
    // The home after it sells it at its worked-out price, not the one typed.
    near(a.schedule('up')!.saleValue, ua.price * Math.pow(1.01, 5), 1e-6);
    // Nothing earlier to sell: it's as typed (all borrowed).
    const alone = new EventPlan([upgrade], 3, new MonthKey(2026, 1)).schedule('up')!;
    assert.ok(alone.down === 0 && alone.price === 500_000);
  });

  test('partnerRetiresInTheirOwnYear', () => {
    const data = new LedgerData();
    data.settings = new Settings({ federalTaxPct: 20, stateTaxPct: 0, ficaPct: 0, projectionEndYear: 2032, retirementYear: 2028, partnerRetirementYear: 2031 });
    const partner = new IncomeSource({ name: 'Partner salary', annual: 60_000, growthPct: 0, startYear: 2026 });
    partner.owner = 'partner';
    data.incomes = [new IncomeSource({ name: 'My salary', annual: 120_000, growthPct: 0, startYear: 2026 }), partner];
    const mine = new Account({ name: '401k', kind: 'retirement' });
    mine.payPct = 10;
    const theirs = new Account({ name: 'Partner 401k', kind: 'retirement' });
    theirs.payPct = 10;
    theirs.owner = 'partner';
    data.accounts = [mine, theirs];
    const r = Projection.run(data, undefined, d('2026-01-01'));
    const working = r.point(2027)!, partnerOnly = r.point(2029)!, both = r.point(2031)!;
    near(working.gross, 180_000, 1e-6);
    near(working.partnerGross, 60_000, 1e-6);
    near(working.contributions, 18_000, 1e-6);
    // You've retired: only the partner's pay comes in, and only their 401k takes contributions.
    assert.ok(partnerOnly.retired);
    near(partnerOnly.gross, 60_000, 1e-6);
    near(partnerOnly.partnerGross, 60_000, 1e-6);
    near(partnerOnly.contributions, 6_000, 1e-6);
    near(partnerOnly.taxes, 54_000 * 0.2, 1e-6);
    near(both.gross, 0, 1e-6);
    near(both.contributions, 0, 1e-6);
    // Unset, the partner's pay stops with yours.
    data.settings = data.settings.copy({ partnerRetirementYear: undefined });
    near(Projection.run(data, undefined, d('2026-01-01')).point(2029)!.gross, 0, 1e-6);
  });

  test('accountsCountFromPenaltyFreeAge', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2080, birthYear: 1994, partnerBirthYear: 1991 });
    const k401 = new Account({ name: '401k', kind: 'retirement', balance: 100 });
    const hsa = new Account({ name: 'HSA', kind: 'hsa', balance: 10 });
    const p401 = new Account({ name: 'Partner 401k', kind: 'retirement', owner: 'partner', balance: 50 });
    const typed = new Account({ name: 'Old 401k', kind: 'retirement', availableFromYear: 2070, balance: 1 });
    const cash = new Account({ name: 'Savings', kind: 'savings', balance: 5 });
    data.accounts = [k401, hsa, p401, typed, cash];
    data.resolveAccess();
    // Penalty-free from 59½ (counted from the year you turn 60), an HSA from 65; a typed year wins.
    assert.ok(k401.heldUntil === 2054 && hsa.heldUntil === 2059 && p401.heldUntil === 2051 && typed.heldUntil === 2070 && cash.heldUntil === undefined);
    assert.ok(k401.isHeld(2053) && !k401.isHeld(2054));
    same(data.assetsTotal, 5);
    // Not saved with the account.
    assert.ok(!('accessYear' in k401.encode()));
  });

  test('eachPersonDrawsFromTheirOwnAccountsThenHalves', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2032, inflationPct: 0, retirementYear: 2026, partnerRetirementYear: 2026,
      retirementSpendMonthly: 1_000, birthYear: 1970, partnerBirthYear: 1966, cashReserveTarget: 0 });
    const mine = new Account({ name: '401k', kind: 'retirement', balance: 1_000_000, returnPct: 0 });
    const theirs = new Account({ name: 'Partner 401k', kind: 'retirement', owner: 'partner', balance: 1_000_000, returnPct: 0 });
    const brokerage = new Account({ name: 'Brokerage', kind: 'brokerage', balance: 1_000_000, returnPct: 0 });
    data.accounts = [mine, theirs, brokerage];
    const r = Projection.run(data, undefined, d('2026-01-01'));
    const out = (y: number, a: Account) => r.point(y)!.accounts.get(a.id)!.withdrawn;
    // 2027: the partner is 61, you're 57, so theirs pays it all, before the brokerage.
    near(out(2027, theirs), 12_000, 1e-6);
    near(out(2027, mine), 0, 1e-6);
    near(out(2027, brokerage), 0, 1e-6);
    // 2030: you're 60 too, and you've both retired: half each.
    near(out(2030, mine), 6_000, 1e-6);
    near(out(2030, theirs), 6_000, 1e-6);
  });

  test('aMortgageIsntCountedAsDebt', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2030, inflationPct: 0, safeWithdrawalPct: 4 });
    data.categories = [new Category({ id: 'life', name: 'Life', monthlyBudget: 1_000 })];
    data.accounts = [new Account({ name: 'Brokerage', kind: 'brokerage', balance: 1_000_000, returnPct: 0 })];
    const home = new LifeEvent({ name: 'Home', symbol: 'house', year: 2026, amount: 100_000,
      purchase: new Purchase({ kind: 'home', price: 500_000, ratePct: 0, termYears: 30 }) });
    const car = new LifeEvent({ name: 'Car loan', symbol: 'car', year: 2026, amount: 0,
      purchase: new Purchase({ kind: 'carLoan', price: 60_000, ratePct: 0, termYears: 5 }) });
    const child = new LifeEvent({ name: 'Child born', symbol: 'stroller', year: 2026, amount: 0,
      costs: [new EventCost({ name: 'Raising a child', monthly: 1_500, categoryId: 'life', years: 18 })] });
    data.lifeEvents = [home, car, child];
    const r = Projection.run(data, undefined, d('2026-01-01'));
    const p = r.point(2026)!;
    // Only the car loan is debt; the home's value isn't counted either.
    near(p.loans, 60_000 - 12 * 1_000, 1e-6);
    near(p.debt, p.loans, 1e-6);
    same(p.owned, 0);
    // Spending has it all: the budget, the child, the car and the mortgage payments.
    near(p.spending, 12 * (1_000 + 1_500 + 1_000 + 400_000 / 360), 1e-6);
    // Independence is 25 years of it without the child's costs or the mortgage: the budget and the car.
    near(p.living, 12 * (1_000 + 1_000), 1e-6);
    near(p.fiNumber, (12 * 2_000) / 0.04, 1e-6);
    same(r.fiYear, 2026); // net worth (the brokerage after the down payment, less the car loan) covers it
  });

  test('theBudgetCarriesOnInRetirement', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2030, inflationPct: 0, retirementYear: 2028, safeWithdrawalPct: 4 });
    data.categories = [new Category({ id: 'life', name: 'Life', monthlyBudget: 4_000 })];
    data.accounts = [new Account({ name: 'Brokerage', kind: 'brokerage', balance: 1_000_000, returnPct: 0 })];
    const r = Projection.run(data, undefined, d('2026-01-01'));
    // No flat retirement amount: retired years spend the budget, and independence needs 25 years of it.
    near(r.point(2029)!.spending, 48_000, 1e-6);
    near(r.point(2029)!.fiNumber, 48_000 / 0.04, 1e-6);
    // A flat amount, when set, still stands in for the budget.
    data.settings = data.settings.copy({ retirementSpendMonthly: 2_000 });
    near(Projection.run(data, undefined, d('2026-01-01')).point(2029)!.spending, 24_000, 1e-6);
  });

  test('aGroupCanStopAtRetirement', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2030, inflationPct: 0, retirementYear: 2028, safeWithdrawalPct: 4 });
    const life = new Category({ id: 'life', name: 'Life', monthlyBudget: 3_000 });
    const work = new Category({ id: 'work', name: 'Work & professional', monthlyBudget: 1_000, endsAtRetirement: true });
    data.categories = [life, work];
    data.accounts = [new Account({ name: 'Brokerage', kind: 'brokerage', balance: 2_000_000, returnPct: 0 })];
    const r = Projection.run(data, undefined, d('2026-01-01'));
    near(r.point(2027)!.spending, 48_000, 1e-6); // working: both
    near(r.point(2029)!.spending, 36_000, 1e-6); // retired: work costs stop
    near(r.point(2027)!.fiNumber, 36_000 / 0.04, 1e-6); // never in the target
    same(data.categoryBudget(work, new MonthKey(2029, 3), 2026), 0);
    same(data.categoryBudget(work, new MonthKey(2027, 3), 2026), 1_000);
  });

  test('cashReserveIsAShareOfInvestmentsAndCash', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2027, inflationPct: 0, cashReservePct: 10, federalTaxPct: 0, ficaPct: 0 });
    data.incomes = [new IncomeSource({ name: 'Pay', annual: 120_000, growthPct: 0, startYear: 2026 })];
    data.accounts = [
      new Account({ id: 'cash', name: 'Savings', kind: 'savings', balance: 0, returnPct: 0 }),
      new Account({ id: 'inv', name: 'Brokerage', kind: 'brokerage', balance: 90_000, returnPct: 0 }),
      new Account({ id: '401k', name: '401k', kind: 'retirement', balance: 500_000, returnPct: 0 }),
    ];
    const r = Projection.run(data, undefined, d('2026-01-01'));
    // $10,000 a month left over: cash fills to 10% of cash + investments (the 401k isn't counted), the rest is invested.
    const jan = r.monthly[0]!;
    near(jan.cash, 0.1 * (90_000 + 10_000), 1e-6);
    near(jan.invested, 90_000 + 10_000 - 10_000, 1e-6);
    near(r.end.cash / (r.end.cash + r.end.invested), 0.1, 1e-6);
  });

  test('budgetGroupsGrowWithInflation', () => {
    const food = new Category({ id: 'food', name: 'Food', monthlyBudget: 1_000, growthPct: 3 });
    const fixed = new Category({ id: 'rent', name: 'Rent', monthlyBudget: 1_000, growthPct: 0, ownGrowth: true });
    // With inflation unless it has its own rate; a yearly change grows on from where it's set.
    near(Plan.categoryBudget(food, 2028, 2026, 5), 1_000 * 1.05 ** 2, 1e-9);
    near(Plan.categoryBudget(fixed, 2028, 2026, 5), 1_000, 1e-9);
    food.overrides = { '2027': 1_200 };
    near(Plan.categoryBudget(food, 2029, 2026, 4), 1_200 * 1.04 ** 2, 1e-9);
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2030, inflationPct: 6 });
    data.categories = [food];
    near(data.categoryBudget(food, 2029, 2026), 1_200 * 1.06 ** 2, 1e-9); // the plan's own inflation
  });

  test('taxesByTheBrackets', () => {
    // 2026 single: $16,100 deduction; 10% to $12,400, 12% to $50,400, 22% to $105,700.
    near(Taxes.federal(100_000, false, 2026, 3), 1_240 + 4_560 + 0.22 * (83_900 - 50_400), 1e-6);
    near(Taxes.federal(16_000, false, 2026, 3), 0, 1e-9);
    near(Taxes.federal(200_000, true, 2026, 3), 2_480 + 0.12 * (100_800 - 24_800) + 0.22 * (167_800 - 100_800), 1e-6);
    near(Taxes.socialSecurity(300_000, 2026, 3), 184_500 * 0.062, 1e-6);
    near(Taxes.medicare(300_000, false), 300_000 * 0.0145 + 100_000 * 0.009, 1e-6);
    // Brackets move with inflation.
    assert.ok(Taxes.federal(100_000, false, 2036, 3) < Taxes.federal(100_000, false, 2026, 3));

    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2040, stateTaxPct: 0, inflationPct: 3, taxBrackets: true, jointFilingFrom: 2028 });
    const partner = new IncomeSource({ name: 'Partner salary', annual: 120_000, growthPct: 0, startYear: 2026 });
    partner.owner = 'partner';
    data.incomes = [new IncomeSource({ name: 'My salary', annual: 120_000, growthPct: 0, startYear: 2026 }), partner];
    const year = (y: number) => {
      let taxes = 0;
      for (let m = 1; m <= 12; m++) taxes += data.pay(new MonthKey(y, m), { baseYear: 2026 }).taxes;
      return taxes;
    };
    // Single in 2026: each pays tax on their own $120,000; jointly in 2028 the couple's $240,000 goes through the joint brackets.
    const single = 2 * (Taxes.federal(120_000, false, 2026, 3) + Taxes.socialSecurity(120_000, 2026, 3) + Taxes.medicare(120_000, false));
    near(year(2026), single, 1e-6);
    const joint = Taxes.federal(240_000, true, 2028, 3) + 2 * Taxes.socialSecurity(120_000, 2028, 3) + Taxes.medicare(240_000, true);
    near(year(2028), joint, 1e-6);
    // The taxes paid rise with pay faster than pay does.
    assert.ok(data.taxRate(2026, 2026) > 0.2 && data.taxRate(2026, 2026) < 0.3);
  });

  test('autoRetirementContributions', () => {
    const data = new LedgerData();
    data.settings = new Settings({ federalTaxPct: 20, stateTaxPct: 0, ficaPct: 0, inflationPct: 0, projectionEndYear: 2060,
      birthYear: 1994, partnerBirthYear: 1970, retirementYear: 2050, partnerRetirementYear: 2030, jointFilingFrom: 2026, limitGrowthPct: 0 });
    const partner = new IncomeSource({ name: 'Partner salary', annual: 100_000, growthPct: 0, startYear: 2026 });
    partner.owner = 'partner';
    const mine = new IncomeSource({ name: 'My salary', annual: 500_000, growthPct: 0, startYear: 2026 });
    data.incomes = [mine, partner];
    const k401 = new Account({ name: '401k', kind: 'retirement', payPct: 6, matchPct: 100 });
    const p401 = new Account({ name: 'Partner 401k', kind: 'retirement', payPct: 6, matchPct: 100, owner: 'partner' });
    const hsa = new Account({ name: 'HSA', kind: 'hsa', maxOut: true });
    const pHsa = new Account({ name: 'Partner HSA', kind: 'hsa', maxOut: true, owner: 'partner' });
    data.accounts = [k401, p401, hsa, pHsa];
    // 6% of $500,000 is $30,000: capped at the $24,500 deferral limit; the partner (56 in 2026) gets the 50+ catch-up.
    near(data.contribution(k401, 2026, 2026), 24_500, 1e-6);
    near(data.employerMatch(k401, 2026, 2026), 24_500, 1e-6);
    near(data.contribution(p401, 2026, 2026), 6_000, 1e-6); // under their $32,500 limit
    // The family HSA limit is shared by pay (5 to 1); the partner, 55 or over, adds the $1,000 catch-up.
    near(data.contribution(hsa, 2026, 2026), (8_750 * 5) / 6, 1e-6);
    near(data.contribution(pHsa, 2026, 2026), 8_750 / 6 + 1_000, 1e-6);
    // The match goes into the 401k but not through pay.
    const p = data.pay(new MonthKey(2026, 3), { baseYear: 2026 });
    near(p.retirement, (24_500 + 6_000) / 12, 1e-6);
    // Once the partner retires, the whole family limit goes to the one still working.
    near(data.contribution(hsa, 2031, 2026), 8_750, 1e-6);
    near(data.contribution(pHsa, 2031, 2026), 0, 1e-6);
    // Before you file jointly, each has the self-only limit on their own (and the partner their catch-up).
    data.settings = data.settings!.copy({ jointFilingFrom: 2028 });
    near(data.contribution(hsa, 2026, 2026), 4_400, 1e-6);
    near(data.contribution(pHsa, 2026, 2026), 4_400 + 1_000, 1e-6);
    near(data.contribution(hsa, 2028, 2026), (8_750 * 5) / 6, 1e-6); // jointly from 2028 (no inflation here)
    data.settings = data.settings.copy({ jointFilingFrom: 2026 });
    // Limits rise with inflation, rounded down to the IRS's steps; catch-ups go by age.
    same(Limits.deferral(2027, 40, 3), 25_000);
    same(Limits.deferral(2027, 61, 0), 24_500 + 11_250);
    same(Limits.hsaFamily(2027, 3), 9_000);
    // The limits grow 2% a year unless set: the 2053 cap at 54 is $41,500 + $13,500.
    same(new Settings({ projectionEndYear: 2060 }).limitGrowth, 2);
    same(Limits.deferral(2053, 54, 2), 55_000);
    const r = Projection.run(data, undefined, d('2026-01-01'));
    const flow = r.point(2027)!.accounts.get(k401.id)!;
    near(flow.added, 49_000, 1e-6); // 24,500 from pay + 24,500 matched
  });

  test('partnerPayIsCutInAChildsBirthYear', () => {
    const data = new LedgerData();
    data.settings = new Settings({ federalTaxPct: 20, stateTaxPct: 0, ficaPct: 0, projectionEndYear: 2032 });
    const partner = new IncomeSource({ name: 'Partner salary', annual: 120_000, growthPct: 0, startYear: 2026 });
    partner.owner = 'partner';
    const mine = new IncomeSource({ name: 'My salary', annual: 120_000, growthPct: 0, startYear: 2026 });
    data.incomes = [mine, partner];
    const theirs = new Account({ name: 'Partner 401k', kind: 'retirement' });
    theirs.payPct = 10;
    theirs.owner = 'partner';
    data.accounts = [theirs];
    data.lifeEvents = [new LifeEvent({ name: 'Child born 2028', symbol: 'stroller', year: 2028, amount: 25_000 })];
    same(data.grossIncome(partner, 2027, 2026), 120_000);
    same(data.grossIncome(partner, 2028, 2026), 60_000);
    same(data.grossIncome(mine, 2028, 2026), 120_000); // only the partner's pay
    same(data.contribution(theirs, new MonthKey(2028, 5), 2026), 500); // their 401k follows their pay
    const r = Projection.run(data, undefined, d('2026-01-01'));
    near(r.point(2028)!.partnerGross, 60_000, 1e-6);
    near(r.point(2029)!.partnerGross, 120_000, 1e-6);
    // The share kept is a setting; a month typed by hand is left as typed; a yearly change still gets the cut.
    data.settings = data.settings.copy({ partnerChildPayPct: 25 });
    partner.overrides = { '2028-03': 10_000, '2028': 144_000 };
    near(data.grossIncome(partner, new MonthKey(2028, 3), 2026), 10_000, 1e-9);
    near(data.grossIncome(partner, new MonthKey(2028, 4), 2026), 3_000, 1e-9);
    // Anything else (a home, money coming in) isn't a child.
    data.lifeEvents = [new LifeEvent({ name: 'First home', symbol: 'house', year: 2028, amount: 50_000 })];
    near(data.grossIncome(partner, new MonthKey(2028, 4), 2026), 12_000, 1e-9);
  });

  test('scenarioOwnsBirthYearsAndFilingButNotChildPay', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2040, birthYear: 1985, partnerBirthYear: 1987, partnerRetirementYear: 2045,
      jointFilingFrom: 2030, partnerChildPayPct: 40, activeScenarioId: 's' });
    const k401 = new Account({ id: 'k', name: '401k', kind: 'retirement' });
    data.accounts = [k401];
    data.resolveAccess();
    const own = new ScenarioPlan({ settings: new Settings({ projectionEndYear: 2050, birthYear: 1990, partnerBirthYear: 1991 }) });
    const s = data.applying(new Scenario({ id: 's', name: 'Own', plan: own }));
    const r = s.resolvedSettings;
    // The scenario's own birth years, filing and retirement; the household's pay in a child's birth year.
    assert.ok(r.projectionEndYear === 2050 && r.birthYear === 1990 && r.partnerBirthYear === 1991 && r.jointFilingFrom === undefined);
    assert.ok(r.partnerRetirementYear === undefined && r.partnerChildPayPct === 40);
    assert.deepEqual(r.ages(2026), { me: 36, partner: 35 });
    // Its accounts follow its own birth years without touching the real plan's.
    same(s.accounts[0]!.heldUntil, 2050);
    same(k401.heldUntil, 2045);
    same(Settings.decode(data.settings.encode()).partnerRetirementYear, 2045);
    const { partnerChildPayPct: _, ...older } = new Settings({ projectionEndYear: 2040, partnerChildPayPct: 30 }).encode();
    same(Settings.decode(older).partnerChildPayPct, 50); // a record saved before the setting existed
  });

  test('paycheckCheckExplainsTheGap', () => {
    const data = grouped();
    data.settings = new Settings({ federalTaxPct: 20, stateTaxPct: 0, ficaPct: 5, projectionEndYear: 2030 });
    const pay = new IncomeSource({ name: 'Day job', annual: 0, growthPct: 0, startYear: 2026 });
    pay.overrides = { '2026-10': 8_000 };
    pay.depositMatch = 'ACME CORP, NWB';
    data.incomes = [pay];
    const his = new Category({ id: 'family.his', name: 'His parents', parentId: 'family' });
    his.setAsideMonthly = 1_500;
    his.setAsideSince = '2026-01';
    data.subcategories.push(his);
    data.accounts = [new Account({ name: '401k', kind: 'retirement', annualContribution: 6_000 })];
    const dep = new Transaction({
      date: d('2026-10-09'),
      amount: 1_700,
      kind: 'income',
      payee: 'ACME CORP PAYROLL',
      categoryId: 'income.pay',
    });
    data.transactions = [dep];
    data.transactions.push(dep.copy({ id: '2', amount: 1_800, payee: 'Payroll', plaidName: 'ORIG CO NAME:ACME CORP' }));
    data.transactions.push(
      new Transaction({ date: d('2026-10-10'), amount: 50, kind: 'income', payee: 'Interest', categoryId: 'income.pay' }),
    );
    const c = required(data.paycheckCheck(new MonthKey(2026, 10), d('2026-11-06')));
    // 8,000 gross − 500 to the 401k before tax; federal 20% on 7,500, FICA 5% on 8,000 → 7,500 − 1,500 − 400
    near(c.expected, 5_600);
    same(c.pretax, 500);
    same(c.deposited, 3_500); // both Acme Corp deposits, not the interest
    same(c.paidFromPayTotal, 1_500);
    near(c.unaccounted, 600);
    missing(new LedgerData().paycheckCheck(new MonthKey(2026, 10)));
  });

  test('reviewQueueGroupsByMerchantAndCategory', () => {
    const data = grouped();
    const t = (payee: string, amount: number, cat: string | undefined, conf = 0.9): Transaction => {
      const x = new Transaction({ date: d('2026-11-02'), amount, payee, categoryId: cat, source: 'plaid', reviewed: false });
      x.confidence = conf;
      return x;
    };
    data.transactions = [
      t('Chipotle Mexican Grill', 12, 'food.fast'),
      t('CHIPOTLE MEXICAN GRILL', 14, 'food.fast'),
      t('GasMart', 4, 'food.fast'),
      t('GasMart', 40, 'food.rest', 0.5),
      t('Mystery LLC', 9, undefined),
    ];
    const g = ReviewQueue.groups(data);
    same(g.length, 4);
    assert.ok(g.slice(0, 2).every((x) => x.categoryId === undefined || (x.confidence ?? 0) < 0.6)); // guesses first
    same(g.find((x) => x.merchant.toLowerCase().startsWith('chipotle'))?.count, 2);
    const moved = ReviewQueue.categorize(data.transactions[0]!, 'transfers.card', data);
    assert.ok(moved.excluded === true && moved.reviewed === true);
    same(ReviewQueue.categorize(moved, 'food.fast', data).excluded, undefined);
  });

  test('plaidRecordFromServerDecodes', () => {
    const json =
      '{"type":"transaction","id":"plaid-x1","updatedAt":5,"deleted":false,"data":{"id":"plaid-x1","date":"2026-11-02","amount":12.35,"kind":"expense","payee":"Starbucks","note":"","source":"plaid","account":"Northwind Bank ••1234","plaidName":"STARBUCKS 123","reviewed":false,"pending":true,"plaidCategory":"FOOD_AND_DRINK_COFFEE","categoryId":"food","suggestedBy":"luna","confidence":0.75}}';
    const e = Envelope.decode(JSON.parse(json));
    const t = required(e.decode(Transaction));
    assert.ok(t.pending === true && t.suggestedBy === 'luna' && t.account === 'Northwind Bank ••1234');
  });
});

describe('ReviewQueuePerformanceTests', () => {
  test('groupsThousandsQuickly', () => {
    const data = new LedgerData();
    const payees = [
      'GasMart #1234',
      'Chipotle Mexican Grill',
      'Sample Games GmbH',
      'WALLETCO INST XFER 1000000001 WEB ID: WALLETCO01',
      'Zelle payment to Jordan Sample NWB00sample',
    ];
    data.transactions = Array.from({ length: 3_000 }, (_, i) => {
      const t = new Transaction({
        date: d('2026-01-01').adding({ days: i % 300 }),
        amount: i % 50,
        payee: payees[i % payees.length]!,
        categoryId: `c${i % 7}`,
        source: 'plaid',
        reviewed: false,
      });
      t.confidence = 0.9;
      return t;
    });
    same(Merchant.key('GasMart #1234'), 'gasmart');
    const start = performance.now();
    const g = ReviewQueue.groups(data);
    const elapsed = (performance.now() - start) / 1000;
    same(g.length, 35);
    assert.ok(elapsed < 0.25, `took ${elapsed}s`);
  });
});

describe('RebuildPerformanceTests', () => {
  test('rebuildingThousandsOfRecordsIsQuick', () => {
    const envs = Array.from({ length: 2_600 }, (_, i) => {
      const t = new Transaction({
        id: `t${i}`,
        date: d('2026-01-01').adding({ days: i % 300 }),
        amount: 12.5,
        payee: 'Chipotle Mexican Grill',
        categoryId: 'food.fast',
        source: 'plaid',
        reviewed: false,
      });
      t.plaidName = 'CHIPOTLE 1234 ANYTOWN US';
      t.plaidCategory = 'FOOD_AND_DRINK_FAST_FOOD';
      t.account = 'Northwind Bank ••0001';
      t.confidence = 0.9;
      t.suggestedBy = 'starter';
      return Envelope.make(t, i);
    });
    const start = performance.now();
    const data = Records.data(envs);
    const elapsed = (performance.now() - start) / 1000;
    same(data.transactions.length, 2_600);
    assert.ok(elapsed < 1, `rebuild took ${elapsed}s`);
  });
});
