// Port of ios/LedgerCore/Tests/LedgerCoreTests/ProjectionCacheTests.swift.
import { describe, test } from 'node:test';
import {
  Category,
  Debt,
  Goal,
  LifeEvent,
  LocalDate,
  MonthKey,
  Projection,
  ProjectionCache,
  Recurring,
  Scenario,
  ScenarioPlan,
  Transaction,
} from '../../src/core/index.ts';
import type { LedgerData } from '../../src/core/index.ts';
import { equal, same, tablePerformanceData } from './helpers.ts';

describe('ProjectionCacheTests', () => {
  const today = new LocalDate(2026, 11, 9);

  function counting(): { cache: ProjectionCache; calls: () => number } {
    let calls = 0;
    const cache = new ProjectionCache((data, scenario, day) => {
      calls += 1;
      return Projection.run(data, scenario, day);
    });
    return { cache, calls: () => calls };
  }

  test('reusesAcrossScreensAndIgnoresNonProjectionRecords', () => {
    const { cache, calls } = counting();
    const data = tablePerformanceData();
    const first = cache.result(data, undefined, today);
    equal(cache.result(data, undefined, today), first);
    data.transactions.push(new Transaction({ date: today, amount: 25, payee: 'Purchase' }));
    data.subcategories.push(new Category({ name: 'Subcategory', parentId: 'c0' }));
    data.recurring.push(new Recurring({ name: 'Bill', amount: 20, anchor: today }));
    data.goals.push(new Goal({ name: 'Goal', target: 100 }));
    data.scenarios.push(new Scenario({ name: 'Another' }));
    data.settings!.activeScenarioId = 'another';
    equal(cache.result(data, undefined, today), first);
    same(calls(), 1);
  });

  test('everyProjectionInputInvalidatesAndMatchesFreshCalculation', () => {
    const { cache, calls } = counting();
    const data = tablePerformanceData();
    cache.result(data, undefined, today);
    const mutations: ((data: LedgerData) => void)[] = [
      (x) => (x.accounts[0]!.balance += 500),
      (x) => (x.accounts[0]!.returnPct += 1),
      (x) => (x.accounts[2]!.contributionOverrides!['2027'] = 7000),
      (x) => (x.accounts[0]!.archived = true),
      (x) => (x.categories[0]!.overrides!['2027'] = 900),
      (x) => (x.categories[1]!.archived = true),
      (x) => (x.incomes[0]!.annual += 10_000),
      (x) => x.lifeEvents.push(new LifeEvent({ name: 'Cost', year: 2027, amount: 5000 })),
      (x) => x.debts.push(new Debt({ name: 'Loan', kind: 'personal', balance: 5000, aprPct: 5, minPayment: 100 })),
      (x) => (x.settings!.retirementWithdrawalStartYear = 2065),
      (x) => (x.settings!.retirementFirstWithdrawalYear = 2069),
      (x) => (x.settings!.projectionEndYear = 2119),
    ];
    for (const change of mutations) {
      change(data);
      const cached = cache.result(data, undefined, today);
      equal(cached, Projection.run(data, undefined, today));
    }
    same(calls(), mutations.length + 1);
    const tomorrow = today.adding({ days: 1 });
    equal(cache.result(data, undefined, tomorrow), Projection.run(data, undefined, tomorrow));
    same(calls(), mutations.length + 2);
  });

  test('scenarioSwitchesReuseButScenarioEditsAndRealBalancesRefresh', () => {
    const { cache, calls } = counting();
    const data = tablePerformanceData();
    const a = new Scenario({ id: 'a', name: 'A', plan: ScenarioPlan.copying(data) });
    const b = new Scenario({ id: 'b', name: 'B', returnPct: 3 });
    const firstA = cache.result(data, a, today);
    cache.result(data, b, today);
    equal(cache.result(data, a, today), firstA);
    same(calls(), 2);
    a.plan!.incomes[0]!.annual += 25_000;
    equal(cache.result(data, a, today), Projection.run(data, a, today));
    same(calls(), 3);
    data.accounts[0]!.balance += 1234;
    equal(cache.result(data, a, today), Projection.run(data, a, today));
    same(calls(), 4);
    const nextMonth = new LocalDate(2026, 12, 1);
    same(cache.result(data, a, nextMonth).monthly[0]?.month, 12);
    same(calls(), 5);
  });

  test('monthKeysRetainExactOverrideFormat', () => {
    // String(format: "%04d-%02d", year, month)
    const expected = (year: number, month: number): string =>
      `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
    for (const year of [1, 999, 1000, 2026, 2120, 9999, 10000]) {
      for (let month = 1; month <= 12; month++) {
        same(new MonthKey(year, month).key, expected(year, month));
      }
    }
  });
});
