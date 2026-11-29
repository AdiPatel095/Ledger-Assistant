import assert from 'node:assert/strict';
import { Account, Category, IncomeSource, LedgerData, LocalDate, Settings, isEqual } from '../../src/core/index.ts';

/** Swift test helper `d("2026-11-05")`. */
export function d(text: string): LocalDate {
  const date = LocalDate.parse(text);
  assert.ok(date, `not a date: ${text}`);
  return date;
}

/** Swift `#expect(a == b)` for numbers, strings and booleans (`===`: -0 equals 0, NaN equals nothing). */
export function same(actual: number | string | boolean | undefined, expected: number | string | boolean | undefined): void {
  assert.ok(actual === expected, `expected ${String(expected)}, got ${String(actual)}`);
}

/** Swift `#expect(x == nil)`. */
export function missing(value: unknown): void {
  assert.ok(value === undefined, `expected nothing, got ${JSON.stringify(value)}`);
}

/** Swift `#expect(a == b)` for values: records, dates, arrays, dictionaries. */
export function equal(actual: unknown, expected: unknown): void {
  assert.ok(isEqual(actual, expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Swift `#expect(abs(a - b) < tolerance)`. */
export function near(actual: number | undefined, expected: number, tolerance = 1e-9): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) < tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
}

/** Swift `try #require(x)`. */
export function required<T>(value: T | undefined): T {
  assert.ok(value !== undefined, 'required value is missing');
  return value;
}

/** A long plan with yearly and monthly overrides, like the tables users actually open (TablePerformanceTests.swift). */
export function tablePerformanceData(): LedgerData {
  const data = new LedgerData();
  data.settings = new Settings({ projectionEndYear: 2120, retirementYear: 2058 });
  data.categories = Array.from(
    { length: 18 },
    (_, i) =>
      new Category({
        id: `c${i}`,
        name: `Category ${i}`,
        monthlyBudget: 100 + i * 10,
        overrides: { '2027': 300, '2032': 500, '2040': 800, '2026-03': 200, '2026-11': 250 },
      }),
  );
  data.incomes = [
    new IncomeSource({
      id: 'salary',
      name: 'Salary',
      annual: 95_000,
      growthPct: 5,
      startYear: 2026,
      endYear: 2057,
      overrides: { '2028': 120_000, '2031': 160_000, '2045': 400_000 },
    }),
  ];
  data.accounts = [
    new Account({ id: 'cash', name: 'Cash', kind: 'savings', balance: 10_000 }),
    new Account({ id: 'invested', name: 'Investments', kind: 'brokerage', balance: 20_000 }),
    new Account({
      id: 'retirement',
      name: '401k',
      kind: 'retirement',
      balance: 10_000,
      contributionOverrides: { '2027': 6600, '2031': 12_000, '2058': 0 },
    }),
    new Account({ id: 'hsa', name: 'HSA', kind: 'hsa', contributionOverrides: { '2027': 4400, '2058': 0 } }),
  ];
  return data;
}
