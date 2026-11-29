// The LedgerCore (Swift) tests that had no TypeScript port yet, against the web core (the app's core now).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { Account, Category, IncomeSource, LedgerData, LocalDate, MonthKey, Plan, Projection, Settings } from '../../src/core/index.ts';
import { InvestmentState } from '../../src/core/investments.ts';
import { near, same } from './helpers.ts';

function required<T>(value: T | undefined | null): T {
  assert.ok(value !== undefined && value !== null, 'expected a value');
  return value;
}

describe('CoreTests (ported)', () => {
  test('salaryBasedCompensationUsesBasePayAndVestsAfterRetirement', () => {
    const salary = new IncomeSource({ id: 'pay', name: 'Pay', annual: 300_000, startYear: 2028, overrides: { '2029': 400_000 }, bonusOverrides: { '2028': 0 }, bonusPct: 10, bonusStartYear: 2028 });
    const rsu = new IncomeSource({ id: 'rsu', name: 'RSUs', annual: 0, growthPct: 10, startYear: 2028, kind: 'rsu', grant: 100_000, vesting: [25, 75],
      depositAccountId: 'idx', grantPct: 20, grantSalaryId: 'pay' });
    const data = new LedgerData();
    data.incomes = [salary, rsu];
    data.settings = new Settings({ projectionEndYear: 2031, retirementYear: 2030 });
    same(Plan.bonus(salary, 2028, 2026), 0);
    same(Plan.bonus(salary, 2029, 2026), 40_000);
    near(Plan.vest(rsu, 2029, 2026, data), 69_500, 1e-6);
    near(Plan.vest(rsu, 2030, 2026, data), 66_000, 1e-6);
    same(Plan.vest(rsu, 2031, 2026, data), 0);
  });
});

describe('InvestmentTests (ported)', () => {
  const load = (name: string) => InvestmentState.decode(JSON.parse(readFileSync(new URL(`./Fixtures/investments-${name}.json`, import.meta.url), 'utf8')).state);

  test('researchReviewFixtureDecodesNewAndLegacyReportsAndDigests', () => {
    const state = load('review');
    const lark = required(state.reports.find((r) => r.symbol === 'LARK'));
    same(lark.baseTarget, 39.63);
    same(lark.previousTarget, 43.09);
    same(lark.targetChangePct, -8.028013711673964);
    same(lark.impliedCagr, 0.11752023426060942);
    const revised = required(required(state.history[0]).changes.find((c) => c.symbol === 'LARK'));
    same(revised.baseTarget, lark.baseTarget);
    same(revised.previousTarget, lark.previousTarget);
    same(revised.targetChangePct, lark.targetChangePct);
    const fern = required(state.reports.find((r) => r.symbol === 'FERN'));
    same(fern.baseTarget, 233.57);
    same(fern.previousTarget, 233.57);
    same(fern.targetChangePct, 0);
    same(fern.impliedCagr, -0.0088052897544868);
    const unchanged = required(required(state.history[1]).changes.find((c) => c.symbol === 'ACME'));
    same(unchanged.baseTarget, 896.07);
    same(unchanged.previousTarget, 896.07);
    same(unchanged.targetChangePct, 0);
  });

  test('method2FixtureDecodesReportsAndCutoverDigest', () => {
    const state = load('method2');
    const acme = required(state.reports.find((r) => r.symbol === 'ACME'));
    same(acme.baseTarget, 896.07);
    assert.ok(required(acme.buyAt15) > 505);
    const corl = required(state.reports.find((r) => r.symbol === 'CORL'));
    same(corl.bearTarget, 1.04);
    same(corl.valuation.bear?.multiple, 0);
    const cutover = required(state.history[0]);
    same(cutover.changes.length, 25);
    same(cutover.changes.find((c) => c.symbol === 'ACME')?.baseTarget, acme.baseTarget);
  });
});

describe('TablePerformanceTests (ported)', () => {
  test('longPlanWorkload', () => {
    const data = new LedgerData();
    data.settings = new Settings({ projectionEndYear: 2120, retirementYear: 2058 });
    data.categories = Array.from({ length: 18 }, (_, i) => new Category({ id: `c${i}`, name: `Category ${i}`, monthlyBudget: 100 + i * 10,
      overrides: { '2027': 300, '2032': 500, '2040': 800, '2026-03': 200, '2026-11': 250 } }));
    data.incomes = [new IncomeSource({ id: 'salary', name: 'Salary', annual: 95_000, growthPct: 5, startYear: 2026, endYear: 2057, overrides: { '2028': 120_000, '2031': 160_000, '2045': 400_000 } })];
    data.accounts = [
      new Account({ id: 'cash', name: 'Cash', kind: 'savings', balance: 10_000 }),
      new Account({ id: 'invested', name: 'Investments', kind: 'brokerage', balance: 20_000 }),
      new Account({ id: 'retirement', name: '401k', kind: 'retirement', balance: 10_000, contributionOverrides: { '2027': 6600, '2031': 12_000, '2058': 0 } }),
      new Account({ id: 'hsa', name: 'HSA', kind: 'hsa', contributionOverrides: { '2027': 4400, '2058': 0 } }),
    ];
    const started = performance.now();
    let total = 0;
    for (let year = 2026; year <= 2120; year++) {
      for (let month = 1; month <= 12; month++) {
        const key = new MonthKey(year, month);
        total += data.categories.reduce((sum, c) => sum + data.categoryBudget(c, key, 2026), 0);
        total += data.pay(key, { baseYear: 2026 }).takeHome;
      }
    }
    const budgetMs = performance.now() - started;
    const result = Projection.run(data, undefined, new LocalDate(2026, 11, 9));
    // Checksum and month count from the original web core on this workload.
    near(total, 66_355_755.42159745, 0.000001);
    same(result.monthly.length, 1130);
    assert.ok(budgetMs < 2000, `budget and income for 95 years took ${budgetMs} ms`);
  });
});
