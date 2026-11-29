// Port of ios/LedgerCore/Tests/LedgerCoreTests/WithdrawalTests.swift.
import { describe, test } from 'node:test';
import { Account, LedgerData, LocalDate, Projection, Scenario, ScenarioPlan, Settings } from '../../src/core/index.ts';
import { near, same } from './helpers.ts';

describe('WithdrawalTests', () => {
  function plan(): LedgerData {
    const d = new LedgerData();
    d.settings = new Settings({
      inflationPct: 0,
      cashReserveTarget: 0,
      projectionEndYear: 2071,
      retirementYear: 2068,
      retirementSpendMonthly: 100,
      retirementWithdrawalStartYear: 2069,
      retirementFirstWithdrawalYear: 2069,
    });
    d.accounts = [
      new Account({ id: 'cash', name: 'Cash', kind: 'cash', balance: 100, returnPct: 0 }),
      new Account({ id: 'taxable', name: 'Taxable', kind: 'brokerage', balance: 2_000, returnPct: 0 }),
      new Account({ id: '401k', name: '401k', kind: 'retirement', balance: 500, returnPct: 0 }),
      new Account({ id: 'hsa', name: 'HSA', kind: 'hsa', balance: 2_000, returnPct: 0 }),
    ];
    return d;
  }

  test('bridgeThenRetirementFirstIncludingHSA', () => {
    const r = Projection.run(plan(), undefined, new LocalDate(2068, 1, 1));
    const bridge = r.point(2068)!;
    same(bridge.accounts.get('401k')!.withdrawn, 0);
    same(bridge.accounts.get('hsa')!.withdrawn, 0);
    // Cash is the emergency fund, never drawn: the bridge year comes from taxable investments alone.
    same(bridge.accounts.get('cash')!.withdrawn, 0);
    near(bridge.accounts.get('taxable')!.withdrawn, 1_200, 0.001);
    const next = r.point(2069)!;
    near(next.accounts.get('401k')!.withdrawn, 500, 0.001);
    near(next.accounts.get('hsa')!.withdrawn, 700, 0.001);
    same(next.accounts.get('taxable')!.withdrawn, 0);
    // When retirement balances run out, taxable investments remain available.
    same(r.point(2071)!.accounts.get('taxable')!.withdrawn, 800);
  });

  test('inaccessibleFundsStayProtectedEvenWhenBridgeFails', () => {
    const d = plan();
    d.accounts = d.accounts.filter((a) => !(a.id === 'cash' || a.id === 'taxable'));
    const r = Projection.run(d, undefined, new LocalDate(2068, 1, 1));
    const bridge = r.point(2068)!;
    near(bridge.shortfall, 1_200, 0.001);
    same(bridge.retirement, 2_500);
  });

  test('priorityCannotBypassWithdrawalLockAndDefaultsKeepOldOrder', () => {
    const d = plan();
    d.settings!.retirementFirstWithdrawalYear = 2068;
    const locked = Projection.run(d, undefined, new LocalDate(2068, 1, 1));
    same(locked.point(2068)!.accounts.get('401k')!.withdrawn, 0);
    d.settings!.retirementWithdrawalStartYear = undefined;
    d.settings!.retirementFirstWithdrawalYear = undefined;
    const old = Projection.run(d, undefined, new LocalDate(2068, 1, 1));
    // Investments, then retirement; never cash.
    same(old.point(2069)!.accounts.get('taxable')!.withdrawn, 800);
    same(old.point(2069)!.accounts.get('401k')!.withdrawn, 400);
    same(old.point(2069)!.accounts.get('cash')!.withdrawn, 0);
  });

  test('settingsRoundTripAndScenarioIsolation', () => {
    const d = plan();
    const json = JSON.stringify(d.settings);
    const decoded = Settings.decode(JSON.parse(json));
    same(decoded.retirementWithdrawalStartYear, 2069);
    const legacy = JSON.parse(json) as Record<string, unknown>;
    delete legacy['retirementWithdrawalStartYear'];
    delete legacy['retirementFirstWithdrawalYear'];
    const old = Settings.decode(JSON.parse(JSON.stringify(legacy)));
    same(old.retirementWithdrawalStartYear, undefined);
    const setup = ScenarioPlan.copying(d);
    setup.settings!.retirementWithdrawalStartYear = 2070;
    const scenario = new Scenario({ name: 'Later' });
    scenario.plan = setup;
    same(d.applying(scenario).resolvedSettings.retirementWithdrawalStartYear, 2070);
    same(d.resolvedSettings.retirementWithdrawalStartYear, 2069);
  });

  test('displayedWithdrawalsFollow2065LockAnd2069Priority', () => {
    const d = plan();
    d.settings!.retirementYear = 2064;
    d.settings!.retirementWithdrawalStartYear = 2065;
    d.settings!.retirementFirstWithdrawalYear = 2069;
    d.accounts[1]!.balance = 10_000;
    const r = Projection.run(d, undefined, new LocalDate(2064, 1, 1));
    const retirement = r.accounts.filter((a) => a.bucket === 'retirement');
    const other = r.accounts.filter((a) => a.bucket !== 'retirement');
    for (let y = 2064; y <= 2068; y++) {
      const p = r.point(y)!;
      same(p.withdrawnFrom(retirement), 0);
      near(p.withdrawn, 1_200, 0.001);
    }
    const first = r.point(2069)!;
    same(first.withdrawnFrom(other), 0);
    near(first.withdrawnFrom(retirement), 1_200, 0.001);
    for (const p of r.points) {
      if (p.isNow) continue;
      const months = r.monthly.filter((m) => m.year === p.year);
      near(
        p.withdrawn,
        months.reduce((total, m) => total + m.withdrawn, 0),
        0.001,
      );
      near(p.withdrawn - p.withdrawnFrom(retirement) - p.withdrawnFrom(other), 0, 0.001);
    }
  });

  test('displayedDrawsExcludeUnfundedCosts', () => {
    const d = plan();
    d.settings!.projectionEndYear = 2068;
    d.accounts = d.accounts.filter((a) => a.id !== 'taxable');
    d.accounts[0]!.balance = 75;
    const r = Projection.run(d, undefined, new LocalDate(2068, 1, 1));
    const p = r.point(2068)!;
    same(p.surplus, -1_200);
    // The cash isn't touched: with nothing else open, all of it is unfunded.
    same(p.withdrawn, 0);
    same(p.shortfall, 1_200);
    same(p.cash, 75);
    same(p.withdrawnFrom(r.accounts.filter((a) => a.bucket === 'retirement')), 0);
  });
});
