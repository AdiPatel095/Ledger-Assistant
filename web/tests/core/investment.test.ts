// Port of ios/LedgerCore/Tests/LedgerCoreTests/InvestmentTests.swift.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  InvestmentChange,
  InvestmentDigest,
  InvestmentFundLookThrough,
  InvestmentPastRun,
  InvestmentPortfolio,
  InvestmentPosition,
  InvestmentReport,
  InvestmentState,
  InvestmentTicket,
  RobinhoodConnection,
} from '../../src/core/index.ts';
import {
  breakWord, breakWords, byOutcome, caseExitGrowth, entryAside, entryCagr, entryDetail, entryLabel, entryValue, entryVerdict,
  exitRateWords, floorParts, formatForecastRow, hasEntryMove, isMethod3, laneOf, latestDigestChange, modelName, neededWords, outcomeTone, outcomeWord,
  rateMoveWords, reasonWord, researchOrder, reviewDay, reviewedBy, reviewPriceFact, reviewView, runHeading, showsHeldOutPerShare,
  targetChangeDetail, totalReturnWords, triggerName, underwriteWords, valuationLines, valuationRows,
} from '../../src/app/investments/model.ts';
import { money } from '../../src/ui/format.ts';
import { missing, required, same } from './helpers.ts';

describe('InvestmentContractTests', () => {
  function connection(
    url = 'https://robinhood.com/oauth?state=example',
    callback = 'http://127.0.0.1:4790/api/investments/oauth/callback',
  ): RobinhoodConnection {
    return RobinhoodConnection.decode({ url, callbackURL: callback, expiresAt: '2026-11-10T16:10:00Z', browser: 'device' });
  }

  test('externalChromeLinkPreservesRobinhoodAuthorizationParameters', () => {
    const c = connection(
      'https://robinhood.com/oauth?state=one&code_challenge=two&redirect_uri=http%3A%2F%2F127.0.0.1%3A4790%2Fapi%2Finvestments%2Foauth%2Fcallback',
    );
    const authorization = new URL(required(c.authorizationURL));
    same(authorization.host, 'robinhood.com');
    const chrome = new URL(required(c.chromeURL));
    same(chrome.protocol, 'googlechromes:');
    same(chrome.search, authorization.search);
    for (const bad of [
      'https://example.com/oauth',
      'https://robinhood.com.example.com/oauth',
      'http://robinhood.com/oauth',
      'https://user@robinhood.com/oauth',
      'https://robinhood.com/oauth#secret',
    ]) {
      same(connection(bad).chromeURL, undefined);
    }
  });

  test('pastedReturnAddressMustMatchTheLoopbackCallbackAndContainOneCodeAndState', () => {
    const c = connection();
    const good = 'http://127.0.0.1:4790/api/investments/oauth/callback?state=example&code=example';
    assert.ok(c.acceptsReturnAddress(good));
    assert.ok(c.acceptsReturnAddress(' \n' + good + ' \n'));
    for (const bad of [
      good.replace('127.0.0.1', 'example.com'),
      good.replace(':4790/', ':4791/'),
      good + '&state=other',
      good + '&code=other',
      good + '#fragment',
      good + '&error=access_denied',
      'https://robinhood.com/oauth?state=example&code=example',
      'not a return address',
      good + 'x'.repeat(8192),
    ]) {
      assert.ok(!c.acceptsReturnAddress(bad), bad.slice(0, 120));
    }
  });

  function ticket(expiry: string, status = 'preview'): InvestmentTicket {
    return InvestmentTicket.decode({
      id: 'ticket',
      symbol: 'ACME',
      side: 'buy',
      quantity: '2',
      limitPrice: '10.50',
      createdAt: '2026-11-10T16:00:00.000Z',
      expiresAt: expiry,
      status,
      review: 'Broker review',
    });
  }

  test('fractionalAndWholeSecondExpiry', () => {
    assert.ok(ticket('2099-01-01T00:00:00.000Z').canConfirm);
    assert.ok(ticket('2099-01-01T00:00:00Z').canConfirm);
    assert.ok(!ticket('2020-01-01T00:00:00.000Z').canConfirm);
    assert.ok(!ticket('invalid').canConfirm);
  });

  test('dispatchedTicketCannotBeConfirmedAgain', () => {
    for (const status of ['submitted', 'submitting', 'unknown', 'expired']) {
      assert.ok(!ticket('2099-01-01T00:00:00Z', status).canConfirm);
    }
  });

  test('disconnectedStateDecodesWithoutInventingBalances', () => {
    const json =
      '{"connected":false,"targetDate":"2030-12-31","companyLimit":25,"companyCount":0,"schedule":{"weeklyEnabled":true,"watchlist":[],"time":"Monday 5:00 PM America/New_York","nextRunAt":"2026-11-16T22:00:00.000Z","requiresMac":true},"portfolio":null,"job":null,"reports":[],"history":[],"tickets":[]}';
    const state = InvestmentState.decode(JSON.parse(json));
    assert.ok(!state.connected);
    missing(state.portfolio);
    same(state.companyLimit, 25);
    assert.ok(state.schedule.weeklyEnabled);
  });

  test('oldPositionSnapshotsDecodeWithoutRiskOrSuggestedBets', () => {
    const raw =
      '{"asOf":"2026-11-10T20:00:00Z","positions":[{"symbol":"SPYG","name":"Fund","kind":"etf","quantity":30,"value":3417.9}],"warnings":[]}';
    const p = InvestmentPortfolio.decode(JSON.parse(raw));
    missing(p.analytics);
    missing(p.positions[0]!.beta);
    missing(p.positions[0]!.bet);
  });

  test('sourcedPrimaryBetAndMarketRiskDecodeTogether', () => {
    const raw =
      '{"symbol":"ACME","name":"Example","kind":"stock","quantity":1,"value":100,"profile":{"sector":"Technology Services","industry":"Software","asOf":"2026-11-10"},"bet":{"label":"AI infrastructure","source":"custom","rationale":"Assigned by you","asOf":"2026-11-10"},"beta":{"value":1.5,"rSquared":0.4,"annualizedVolatility":0.5,"observations":104,"startDate":"2024-11-08","endDate":"2026-11-06"}}';
    const p = InvestmentPosition.decode(JSON.parse(raw));
    same(p.bet?.label, 'AI infrastructure');
    same(p.bet?.source, 'custom');
    same(p.beta?.value, 1.5);
    same(p.beta?.observations, 104);
    same(p.profile?.sector, 'Technology Services');
  });

  test('fundLookThroughDecodesCombinedExposureAndOnlyLinksToTheIssuerDownload', () => {
    const raw =
      '{"symbol":"SPYG","status":"current","asOf":"2026-11-09","sourceURL":"https://www.ssga.com/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spyg.xlsx","holdingCount":155,"fundWeight":0.44,"holdingsCoverage":0.99987086,"exposures":[{"symbol":"NOVL","name":"Novel Trackers","value":550,"weight":0.55,"directValue":100,"fundValue":450,"sector":"Electronic Technology","bet":"Compute"}]}';
    const fund = InvestmentFundLookThrough.decode(JSON.parse(raw));
    same(fund.exposures[0]!.directValue + fund.exposures[0]!.fundValue, fund.exposures[0]!.value);
    same(fund.holdingCount, 155);
    same(new URL(required(fund.source)).host, 'www.ssga.com');
    const bad = raw.replace('www.ssga.com', 'example.com');
    same(InvestmentFundLookThrough.decode(JSON.parse(bad)).source, undefined);
    const missing =
      '{"symbol":"SPYG","status":"unavailable","sourceURL":"","holdingCount":0,"fundWeight":0.44,"holdingsCoverage":0,"exposures":[]}';
    same(InvestmentFundLookThrough.decode(JSON.parse(missing)).asOf, undefined);
  });
});

describe('ResearchMethod2ContractTests', () => {
  const fixture = JSON.parse(readFileSync(new URL('./Fixtures/investments-method2.json', import.meta.url), 'utf8'));
  const state = InvestmentState.decode(fixture.state);
  const report = (symbol: string) => required(state.reports.find((row) => row.symbol === symbol));

  test('entry values switch together and preserve the base and the pre-cutover labels', () => {
    const cutover = required(state.history[0]);
    const covered = state.reports.filter((row) => row.kind === 'stock' && (row.held || state.schedule.watchlist.includes(row.symbol)));
    same(cutover.changes.length, covered.length);
    for (const row of covered) {
      same(row.entryBasis, 'weighted');
      same(entryValue(row), row.weightedValue);
      assert.ok(row.weights);
      const change = required(cutover.changes.find((change) => change.symbol === row.symbol));
      same(change.entryValue, row.entryValue);
      same(change.previousEntryValue, row.baseTarget);
    }
    const acme = report('ACME');
    same(money(required(entryValue(acme))), '$913.57');
    same(entryDetail(acme), 'base $896.07');
    const pending = InvestmentReport.decode({ ...acme, entryBasis: 'base', entryValue: acme.baseTarget });
    same(entryLabel(pending.entryBasis), '2030 base');
    same(entryValue(pending), acme.baseTarget);
    same(entryAside(pending), '2030 weighted $913.57');
    same(runHeading(cutover), 'New method');
    same(outcomeWord(required(cutover.changes.find((change) => change.symbol === 'ACME'))), 'New method');
  });

  test('weights, floor inputs, resolved factors and watch rows decode from the fixture', () => {
    const acme = report('ACME'), corl = report('CORL');
    assert.deepEqual(valuationRows(acme).map((row) => row.weight), [25, 55, 20]);
    same(money(required(acme.tenPointShift)), '-$141.29');
    same(corl.bearTarget, 1.04);
    assert.deepEqual(floorParts(required(corl.valuation.bear)), {
      metric: 'Net cash −$261.2M', multiple: 'floor', debt: 'residual $391.8M',
    });
    same(acme.factors?.[0]?.probabilityPct, 40);
    same(acme.factors?.[1]?.status, 'resolved');
    same(acme.factors?.[1]?.resolvedOn, '2026-11-22');
    same(acme.watches?.find((watch) => watch.due)?.nextEvent?.date, '2026-12-17');
    const trigger = required(acme.watches?.find((watch) => watch.kind === 'trigger')?.trigger);
    same(triggerName(trigger), 'Segment revenue ≥ $191.49B by Feb 28, 2027');
    same(acme.watchRows?.find((row) => row.watchId === 'trigger:segment-sales')?.status, 'open');
  });

  test('the chart can decode the break and each point retains its own entry basis', () => {
    for (const symbol of ['ACME', 'CORL']) {
      const runs = (fixture.history[symbol].runs as unknown[]).map((row) => InvestmentPastRun.decode(row));
      const after = required(runs[0]), before = required(runs[1]);
      same(after.break?.from, 1);
      same(after.break?.to, 2);
      same(after.break?.oldValues?.base, before.baseTarget);
      same(after.break?.oldValues?.weighted, before.weightedValue);
      same(entryValue(before), before.baseTarget);
      same(entryValue(after), report(symbol).weightedValue);
    }
    const breakRun = InvestmentPastRun.decode(fixture.history.CORL.runs[0]);
    same(money(required(breakRun.break?.oldValues?.weighted)), '$82.52');
    same(money(required(breakRun.break?.oldValues?.base)), '$66.44');
  });
});

describe('ResearchReviewerTests', () => {
  const fixture = JSON.parse(readFileSync(new URL('./Fixtures/investments-opus.json', import.meta.url), 'utf8'));
  const state = InvestmentState.decode(fixture.state);
  const report = (symbol: string) => required(state.reports.find((row) => row.symbol === symbol));
  const change = (symbol: string) => required(latestDigestChange(state.history, symbol)).change;

  test('L41 maps supported model IDs and keeps other IDs as stored', () => {
    for (const [id, name] of [
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-sonnet-4-6', 'Sonnet 4.6'],
      ['gpt-6.2-sol', 'GPT-6.2 Sol'],
      ['gpt-6.2-astra', 'GPT-6.2 Astra'],
      ['gpt-5-codex', 'GPT-5 Codex'],
      ['claude-opus-4', 'claude-opus-4'],
      ['local-model', 'local-model'],
    ] as const) {
      same(modelName(id), name);
    }
  });

  test('L41 shows effort or the fallback reason on reports and digest entries', () => {
    for (const [symbol, value, sub, fallbackReason] of [
      ['ACME', 'Opus 5.5', 'max'],
      ['ARBR', 'GPT-6.2 Sol', 'high'],
      ['JUNO', 'GPT-6.2 Sol', 'Claude quota out', 'quota'],
      ['WREN', 'GPT-6.2 Sol', 'Claude unavailable', 'unavailable'],
      ['CORL', 'GPT-6.2 Sol', 'Claude declined', 'declined'],
      ['LARK', 'GPT-6.2 Sol', 'Claude attempt failed', 'failed'],
    ] as const) {
      const row = change(symbol);
      const view = required(reviewView(report(symbol)));
      same(row.model, symbol === 'ACME' ? 'claude-opus-5-5' : 'gpt-6.2-sol');
      same(row.effort, symbol === 'ACME' ? 'max' : 'high');
      same(row.fallbackReason, fallbackReason);
      assert.deepEqual(reviewedBy(row), { value, sub });
      assert.deepEqual(reviewedBy(view), { value, sub });
    }
  });

  test('L41 decodes optional provenance fields and ignores usage', () => {
    const acme = report('ACME');
    const provenance = required(acme.provenance);
    same(provenance.corrections, 0);
    same(report('JUNO').provenance?.fallbackReason, 'quota');
    assert.deepEqual(
      InvestmentReport.decode({ ...acme, provenance: { ...provenance, corrections: 2, usage: { requests: 3 } } }).provenance,
      { ...provenance, corrections: 2 },
    );
    const old = required(report('MAPL').provenance);
    missing(old.fallbackReason);
    missing(old.corrections);
  });

  test('L41 keeps old report provenance and omits attribution for digest entries without a model', () => {
    assert.deepEqual(reviewedBy(required(reviewView(report('MAPL')))), { value: 'GPT-6.2 Sol', sub: 'high' });
    missing(reviewedBy(change('MAPL')));
    const oldRun = required(state.history.find((run) => run.id === 'opus-fixture-legacy'));
    missing(reviewedBy(required(oldRun.changes.find((row) => row.symbol === 'ACME'))));
    const failed = change('NOVL');
    same(outcomeWord(failed), 'No review');
    same(failed.failureReason, 'The research attempt timed out.');
    missing(reviewedBy(failed));
  });
});

describe('ResearchMethod3ContractTests', () => {
  const fixture = JSON.parse(readFileSync(new URL('./Fixtures/investments-method3.json', import.meta.url), 'utf8'));
  const state = InvestmentState.decode(fixture.state);
  const report = (symbol: string) => required(state.reports.find((row) => row.symbol === symbol));

  test('decodes optional Method 3 reports and both forecast spines', () => {
    const acme = report('ACME'), corl = report('CORL'), juno = report('JUNO');
    same(isMethod3(acme), true);
    same(acme.tier, 3);
    same(acme.exitRatePct, 5);
    same(acme.costOfEquityPct, 11.48);
    const path = required(acme.forecastPath);
    same(path.kind, 'operating');
    assert.deepEqual(path.years.map(({ fiscalYearEnd, reported }) => [fiscalYearEnd.slice(0, 4), reported]),
      [['2025', true], ['2026', false], ['2027', false], ['2028', false], ['2029', false], ['2030', false]]);
    same(path.years.at(-1)?.netIncome, 64.01e9);
    same(path.years.at(-1)?.dilutedShares, 2e9);
    same(Object.hasOwn(path.years[0], 'sourceIds'), false);
    same(corl.valuation.bear?.kind, 'floor');
    same(corl.valuation.bear?.netCash2030, -261.2e6);
    same(corl.valuation.bear?.residual, 391.8e6);
    same(corl.forecastPath?.kind, 'operating');
    same(juno.forecastPath?.kind, 'bank');
    assert.ok(required(juno.forecastPath?.years.at(-1)?.tangibleBook) > 157e9);
    same(juno.forecastPath?.years[0]?.revenue, undefined);
  });

  test('formats a forecast money row in one unit with one decimal', () => {
    assert.deepEqual(formatForecastRow([700e6, 1.5e9, 12e9, 158e9]), ['$0.7B', '$1.5B', '$12.0B', '$158.0B']);
    assert.deepEqual(formatForecastRow([700e6, -1.5e9]), ['$0.7B', '−$1.5B']);
    assert.deepEqual(formatForecastRow([undefined, 0, 700e6]), ['–', '$0', '$700.0M']);
  });

  test('formats forecast money zeros as $0 in all-zero and mixed rows', () => {
    assert.deepEqual(formatForecastRow([0, 0, 0]), ['$0', '$0', '$0']);
    assert.deepEqual(formatForecastRow([700e6, 0, 1.5e9]), ['$0.7B', '$0', '$1.5B']);
  });

  test('formats a forecast shares row with one decimal, including trailing zeros', () => {
    assert.deepEqual(formatForecastRow([1.64e9, 1.7e9, 1.77e9, 1.84e9, 1.92e9, 2e9], 'shares'),
      ['1.6B', '1.7B', '1.8B', '1.8B', '1.9B', '2.0B']);
  });

  test('decodes both Phase 3 digest kinds, all three break types, and before and after values', () => {
    const step = required(state.history.find((run) => run.id === 'method3-rates-up'));
    const method = required(state.history.find((run) => run.id === 'method3-cutover'));
    assert.deepEqual(step.exitRate, { from: 5, to: 5.5 });
    same(method.kind, 'methodBreak');
    same(step.changes.length, method.changes.length);
    for (const change of step.changes) {
      same(change.outcome, 'rates');
      assert.ok(required(change.entryValue) < required(change.previousEntryValue));
    }
    const acme = report('ACME');
    same(acme.review?.bridge?.[0]?.key, 'exitRate');
    same(acme.rateSensitivity?.higherValue, step.changes.find((change) => change.symbol === acme.symbol)?.entryValue);
    const runs = (fixture.history.ACME.runs as unknown[]).map((run) => InvestmentPastRun.decode(run));
    const types = runs.flatMap((run) => run.break?.type ?? []);
    assert.deepEqual(types, ['rates', 'rates', 'model', 'method', 'method']);
    const stepped = required(runs.find((run) => run.run === step.id));
    const changed = required(runs.find((run) => run.run === 'method3-model'));
    const cutover = required(runs.find((run) => run.run === method.id));
    same(stepped.break?.oldValues?.weighted, acme.entryValue);
    same(changed.break?.from, 'gpt-6.2-sol');
    same(changed.break?.to, 'gpt-6.2-astra');
    same(changed.kind, 'fresh');
    same(changed.outcome, 'confirmedFresh');
    same(cutover.break?.from, 2);
    same(cutover.break?.to, 3);
    same(cutover.break?.oldValues?.weighted, entryValue(runs[runs.indexOf(cutover) + 1]));
  });

  test('decodes Opus provenance at max effort on reports and series points', () => {
    const acme = report('ACME');
    const point = InvestmentPastRun.decode(fixture.history.ACME.runs[0]);
    const model = 'claude-opus-5-5';
    const effort = 'max';
    const reportProvenance = { ...required(acme.provenance), model, effort };
    const pointProvenance = { ...required(point.provenance), model, effort };

    assert.deepEqual(InvestmentReport.decode({ ...acme, provenance: reportProvenance }).provenance, reportProvenance);
    assert.deepEqual(InvestmentPastRun.decode({ ...point, provenance: pointProvenance }).provenance, pointProvenance);
  });

  test('decodes optional research output mode and repair provenance on reports and series points', () => {
    const acme = report('ACME');
    const point = InvestmentPastRun.decode(fixture.history.ACME.runs[0]);
    for (const fields of [{ output: 'json', repair: true }, { output: 'schema', repair: false }, { output: 'future-mode' }]) {
      const reportProvenance = { ...required(acme.provenance), ...fields };
      const pointProvenance = { ...required(point.provenance), ...fields };
      assert.deepEqual(InvestmentReport.decode({ ...acme, provenance: reportProvenance }).provenance, reportProvenance);
      assert.deepEqual(InvestmentPastRun.decode({ ...point, provenance: pointProvenance }).provenance, pointProvenance);
    }
  });

  test('renders the method break when its model also changes', () => {
    const raw = fixture.history.CORL.runs.find((run: { run: string }) => run.run === 'method3-cutover');
    const point = InvestmentPastRun.decode({
      ...raw,
      break: { ...raw.break, model: { from: 'gpt-6.2-sol', to: 'claude-opus-5-5' } },
    });
    const methodBreak = required(point.break);

    same(methodBreak.type, 'method');
    same(methodBreak.from, 2);
    same(methodBreak.to, 3);
    same(breakWords(methodBreak), 'New method, was $80.11 weighted and $66.44 base');
  });

  test('pre-Phase-3 states and reports with partial Phase 3 data still decode', () => {
    for (const name of ['review', 'method2']) {
      const prior = JSON.parse(readFileSync(new URL(`./Fixtures/investments-${name}.json`, import.meta.url), 'utf8'));
      const decoded = InvestmentState.decode(prior.state);
      const acme = required(decoded.reports.find((row) => row.symbol === 'ACME'));
      same(isMethod3(acme), false);
      const { tier, exitRatePct, costOfEquityPct, rateSensitivity, totalReturn, valueToday, netCashOutside,
        forecastPath, underwriteAsOf } = acme;
      assert.ok([tier, exitRatePct, costOfEquityPct, rateSensitivity, totalReturn, valueToday, netCashOutside,
        forecastPath, underwriteAsOf, acme.valuation.base?.exit].every((field) => field === undefined));
      assert.deepEqual(valuationLines(acme), []);
      assert.equal(decoded.history[0]?.exitRate, undefined);
    }
    const acme = InvestmentReport.decode({ ...report('ACME'), rateSensitivity: { lowerPct: 4.5, lowerValue: 0 }, totalReturn: null });
    same(acme.rateSensitivity?.higherPct, undefined);
    same(acme.totalReturn, undefined);
    same(valuationLines(acme).find((line) => line.label === 'At 4.5%')?.value, '$0.00');
    const corl = report('CORL');
    const floor = InvestmentReport.decode({ ...corl,
      valuation: { ...corl.valuation, bear: { ...corl.valuation.bear, multiple: null } } }).valuation.bear;
    same(floor?.multiple, undefined);
  });

  test('Phase 3 valuation words follow the design and leave entry prices on price return', () => {
    same(exitRateWords(5), '5.0%');
    same(totalReturnWords(undefined), undefined);
    same(totalReturnWords(0.057), '+5.7% a year');
    same(totalReturnWords(-0.057), '−5.7% a year');
    same(underwriteWords('2026-11-13T03:30:00Z'), 'written Nov 12');
    same(underwriteWords(undefined), undefined);
    const acme = report('ACME');
    same(caseExitGrowth(required(acme.valuation.base?.exit)), '14% growth in 2031 fading 10 years to 4%');
    same(caseExitGrowth({ ...required(acme.valuation.base?.exit), fadeYears: undefined }), undefined);
    const designExample = InvestmentReport.decode({ ...acme, tier: 2, costOfEquityPct: 9.5, totalReturn: 0.057, valueToday: 428.82,
      rateSensitivity: { lowerPct: 4.5, lowerValue: 686.27, higherPct: 5.5, higherValue: 565.32 } });
    assert.deepEqual(valuationLines(designExample), [
      { label: 'Exit rate', value: '5.0%' },
      { label: 'Cost of equity', value: '9.5%', sub: 'tier 2' },
      { label: 'At 4.5%', value: '$686.27' },
      { label: 'At 5.5%', value: '$565.32' },
      { label: 'With dividends', value: '+5.7% a year' },
      { label: 'Value today', value: '$428.82', sub: 'at 9.4%' },
      { label: '2030 net cash outside the value', value: '$11.49 a share' },
    ]);
    const wren = report('WREN');
    same(entryValue(wren), 271.31);
    same(money(required(wren.buyAt15)), '$152.97');
    same(money(required(wren.buyAt20)), '$128.48');
    same(totalReturnWords(wren.totalReturn), '+5.5% a year');
    same(money(required(wren.valueToday)), '$208.33');
    assert.ok(required(wren.entryCagr) < required(wren.totalReturn));
  });

  test('Phase 3 run, outcome, reason and break words follow §4.8', () => {
    const stepped = required(state.history.find((run) => run.id === 'method3-rates-up'));
    const cutover = required(state.history.find((run) => run.id === 'method3-cutover'));
    same(runHeading(stepped), 'Rates: exit rate 5.0% to 5.5%');
    same(runHeading({ ...stepped, exitRate: undefined }), 'Rates');
    same(runHeading(cutover), 'New method');
    const change = required(stepped.changes[0]);
    same(outcomeWord(change), 'Rates');
    same(hasEntryMove(change.outcome), true);
    same(outcomeWord({ ...change, outcome: 'confirmedFresh' }), 'Fresh estimate agrees');
    same(outcomeWord({ ...change, symbol: 'SPYG' }), undefined);
    same(reasonWord({ ...change, reason: 'freshEstimate' }), 'fresh estimate');
    assert.deepEqual(['method', 'rates', 'model'].map((type) => breakWord(type as 'method' | 'rates' | 'model')),
      ['New method', 'Rates', 'Model']);
    const point = InvestmentPastRun.decode(fixture.history.CORL.runs.find((run: { run: string }) => run.run === 'method3-cutover'));
    same(breakWords(required(point.break)), 'New method, was $80.11 weighted and $66.44 base');
    same(breakWords({ ...required(point.break), type: 'model', oldValues: undefined }), 'Model');
    same(rateMoveWords(-0.089), '−8.9%, rates');
  });
});

describe('ResearchReviewContractTests', () => {
  const fixture = JSON.parse(readFileSync(new URL('./Fixtures/investments-review.json', import.meta.url), 'utf8'));
  const state = InvestmentState.decode(fixture.state);
  const newest = state.history[0]!;
  const change = (symbol: string) => required(newest.changes.find((row) => row.symbol === symbol));
  const report = (symbol: string) => required(state.reports.find((row) => row.symbol === symbol));
  const row = (symbol: string, fields: Record<string, unknown>) => InvestmentChange.decode({ symbol, changed: '', why: '', ...fields });

  test('phaseOneStateDecodesTheReportAndDigestFields', () => {
    const acme = report('ACME');
    const acmeChange = change('ACME');
    same(newest.kind, 'research');
    assert.ok(newest.startedAt);
    assert.ok(acme.body);
    same(acme.provenance?.method, 1);
    same(acme.accepted?.baseTarget, acme.baseTarget);
    same(acme.targetStatus, 'current');
    same(acme.entryBasis, 'base');
    same(acme.entryCagr, acme.impliedCagr);
    same(acme.previousEntryValue, acme.previousTarget);
    same(acme.entryChangePct, 0);
    same(acme.dispositions?.[1]?.case, 'bear');
    same(acme.factors?.[0]?.id, 'compute-demand');
    assert.deepEqual(acme.allowances, []);
    same(acme.review?.attempts[0]?.outcome, 'ok');
    assert.ok(acme.sinceReview?.flagged);
    same(acme.sinceReview?.yield10y?.latestPct, 4.92);
    same(acmeChange.estimates?.fy1?.analysts, 45);
    missing(acmeChange.estimates?.fy2?.epsPct);
    same(acmeChange.marketCause, 'No cause found in public sources.');
    assert.ok(acmeChange.items?.some((item) => item.late && item.lateDays != null));
    assert.ok(required(acmeChange.heldOutPct) < -5);
    same(acmeChange.heldOutPerShare, -55.56);
    assert.deepEqual(change('LARK').bridge, [{ key: 'metric', perShare: -2.65 }, { key: 'netCash', perShare: -0.8141 }]);
    same(change('LARK').bridgeTotal, -3.47);
    same(change('NOVL').failureReason, 'The research attempt timed out.');
    same(report('VALE').targetStatus, 'standing');
    same(report('VALE').acceptedAsOf, change('VALE').acceptedAsOf);
    missing(report('VALE').buyAt15);
    missing(report('VALE').buyAt20);
  });

  test('reviewDatesKeepSourceDaysAndUseEasternForTimestamps', () => {
    same(reviewDay('2026-11-25'), 'Nov 25');
    same(reviewDay('2026-11-25T02:00:00Z'), 'Nov 24');
    missing(reviewDay(''));
  });

  test('seriesOutcomeRequiresARecordedPositiveItemCount', () => {
    const point = fixture.history.ACME.runs[0];
    same(point.itemCount, change('ACME').items?.length);
    same(outcomeWord(point), 'Held on 3 items');
    same(outcomeWord({ outcome: 'heldOnEvidence', itemCount: 1 }), 'Held on 1 item');
    missing(outcomeWord({ outcome: 'heldOnEvidence', itemCount: 0 }));
    missing(outcomeWord({ outcome: 'heldOnEvidence' }));
    same(outcomeWord({ outcome: 'notReexamined' }), 'Nothing new');
    missing(outcomeWord({}));
  });

  test('spygAndBtcKeepTheirLanesWithoutOutcomeWordsOrTones', () => {
    for (const symbol of ['SPYG', 'BTC']) {
      const digestRow = change(symbol);
      same(digestRow.outcome, 'needsEvidence');
      missing(outcomeWord(digestRow));
      missing(outcomeTone(digestRow));
      same(required(laneOf(digestRow, 'row')).price, digestRow.pricePct);
      const failed = row(symbol, { outcome: 'failed' });
      missing(outcomeWord(failed));
      missing(outcomeTone(failed));
    }
  });

  test('heldOutLineRequiresAnAmountThatDisplaysAtLeastOneCent', () => {
    for (const amount of [0, 0.004, -0.004]) assert.equal(showsHeldOutPerShare(amount), false);
    for (const amount of [0.005, -0.005, -23.40]) assert.equal(showsHeldOutPerShare(amount), true);
  });

  for (const [description, targetChangePct, detail] of [
    ['rounds a +0.03% move to +0.0%', 0.03, '+0.0% from $100.00'],
    ['shows first target when the previous target has no percentage', undefined, 'first target'],
    ['shows a normal move', -8, '−8.0% from $100.00'],
  ] as const) {
    test(`Method 1 report target detail ${description}`, () => {
      const target = { previousTarget: 100, targetChangePct };
      same(targetChangeDetail(target, money), detail);
      for (const entryBasis of [undefined, 'base'] as const) {
        same(entryDetail(new InvestmentReport({ ...report('ACME'), ...target, entryBasis })), detail);
      }
    });
  }

  test('latest digest change skips digests that omit the symbol', () => {
    const latest = InvestmentDigest.decode({ ...newest, asOf: '2026-11-26T23:00:00Z', changes: [change('ACME')] });
    const match = latestDigestChange([latest, newest], 'NOVL');
    assert.strictEqual(match?.change, change('NOVL'));
    same(match?.asOf, newest.asOf);
    missing(latestDigestChange([latest, newest], 'UNLISTED'));
  });

  test('a newer digest entry supersedes an older failed review for the symbol', () => {
    const latest = InvestmentDigest.decode({ ...newest, asOf: '2026-11-26T23:00:00Z', changes: [row('NOVL', { outcome: 'notReexamined' })] });
    const match = latestDigestChange([latest, newest], 'NOVL');
    same(match?.change.outcome, 'notReexamined');
    same(match?.asOf, latest.asOf);
  });

  test('oldFieldsKeepTheirBaseValueMeaning', () => {
    const legacy = InvestmentState.decode({ ...fixture.state, reports: fixture.state.reports.filter((r: { review?: unknown }) => !r.review), history: fixture.state.history.slice(1) });
    const fern = required(legacy.reports.find((r) => r.symbol === 'FERN'));
    const acme = required(legacy.history[0]?.changes.find((r) => r.symbol === 'ACME'));
    same(fern.baseTarget, 233.57);
    same(fern.previousTarget, 233.57);
    same(fern.targetChangePct, 0);
    same(fern.impliedCagr, -0.0088052897544868);
    missing(fern.entryCagr);
    missing(reviewView(fern));
    same(acme.baseTarget, 896.07);
    same(acme.previousTarget, 896.07);
    same(acme.targetChangePct, 0);
    missing(acme.outcome);
    missing(laneOf(acme, 'row'));
    missing(laneOf(acme, 'since'));
    missing(legacy.history[0]?.kind);
    missing(legacy.history[0]?.startedAt);
  });

  test('newOptionalObjectsIgnoreUnknownFieldsAndRejectMalformedFields', () => {
    const old = row('ACME', { outcome: null, items: null, unknown: true });
    missing(old.outcome);
    missing(old.items);
    assert.ok(!Object.hasOwn(old, 'unknown'));
    assert.throws(() => row('ACME', { sinceSet: { since: '2026-11-17', stockPct: '-10' } }), /\.sinceSet\.stockPct: expected a number/);
  });

  test('reviewWordsAndTonesFollowTheDesign', () => {
    for (const [symbol, word] of [
      ['SAGE', 'First target'], ['LARK', 'Revised'], ['ACME', 'Held on 3 items'],
      ['ARBR', 'Nothing new'], ['VALE', 'Needs evidence'], ['NOVL', 'No review'],
    ] as const) same(outcomeWord(change(symbol)), word);
    same(outcomeWord(row('ACME', { outcome: 'heldOnEvidence', items: change('ACME').items?.slice(0, 1) })), 'Held on 1 item');
    missing(outcomeWord(row('ACME', {})));
    same(reasonWord(row('ACME', { reason: 'newEvidence' })), 'new evidence');
    same(reasonWord(row('LARK', { reason: 'lateEvidence', lateDays: 26 })), 'late evidence 26 days');
    same(reasonWord(row('LARK', { reason: 'modelCorrection' })), 'correction');
    missing(reasonWord(change('ACME')));
    same(outcomeTone(change('LARK')), 'neg');
    same(outcomeTone(row('LARK', { outcome: 'revised', entryChangePct: 1 })), 'pos');
    same(outcomeTone(change('VALE')), 'warn');
    same(outcomeTone(change('NOVL')), 'warn');
    missing(outcomeTone(change('ACME')));
    same(entryLabel('base'), '2030 base');
    same(entryLabel('weighted'), '2030 weighted');
    same(neededWords('pe', 120.5), '121% of base earnings');
    same(neededWords('evEbitda', 120.5), '121% of base EBITDA');
    same(neededWords('evFcf', 120.5), '121% of base free cash flow');
    same(neededWords('ptbv', 120.5), '121% of base book value');
    missing(neededWords('unavailable', 120.5));
    missing(neededWords('pe', undefined));
    const changes = [change('ACME'), change('ARBR'), change('VALE'), change('NOVL'), change('LARK'), change('BTC'), change('SPYG')];
    same(runHeading(InvestmentDigest.decode({ ...newest, changes })), '5 companies: 1 revised, 1 held, 1 nothing new, 1 no review');
  });

  test('ordersByOutcomeMagnitudeAndSymbolWithSeparateHoldingsLast', () => {
    const changes = [
      row('SPYG', { outcome: 'revised', entryChangePct: 99 }),
      row('TWO', { outcome: 'revised', entryChangePct: -5 }),
      row('SAME', { outcome: 'notReexamined', excessPct: -10 }),
      row('ONE', { outcome: 'revised', entryChangePct: 5 }),
      row('GAP', { outcome: 'needsEvidence' }), row('BAD', { outcome: 'failed' }),
      row('MORE', { outcome: 'revised', entryChangePct: -6 }),
      row('LOW', { outcome: 'heldOnEvidence', heldOutPct: -2 }),
      row('HIGH', { outcome: 'heldOnEvidence', heldOutPct: 6 }),
      row('NEW', { outcome: 'initiated' }), row('SMALL', { outcome: 'notReexamined', excessPct: 2 }),
      row('BTC', { outcome: 'heldOnEvidence', heldOutPct: 99 }),
    ];
    assert.deepEqual(byOutcome(changes).map((c) => c.symbol), [
      'MORE', 'ONE', 'TWO', 'HIGH', 'LOW', 'NEW', 'SAME', 'SMALL', 'GAP', 'BAD', 'BTC', 'SPYG',
    ]);
    same(changes[0]?.symbol, 'SPYG');
  });

  test('reviewPriceFactShowsTheQuoteBeforeTheMove', () => {
    const acme = change('ACME');
    same(reviewPriceFact(acme, 'row'), '$608.71 −9.0%');
    same(reviewPriceFact(acme, 'since'), '−17.9%');
  });

  test('reviewPriceFactShowsTheQuoteWithoutAMove', () => {
    same(reviewPriceFact(row('ACME', { price: 413 }), 'row'), '$413.00');
  });

  test('reviewPriceFactOmitsTheRowFactWithoutAQuote', () => {
    missing(reviewPriceFact(row('ACME', { pricePct: -9 }), 'row'));
  });

  test('reviewLanesKeepSignedMovesAndBothTimeWindows', () => {
    const acme = change('ACME');
    const lane = required(laneOf(acme, 'row'));
    same(lane.price, acme.pricePct);
    same(lane.bench, acme.benchPct);
    same(lane.value, 0);
    same(lane.outside, acme.heldOutPct);
    same(lane.label, 'Price −9.0%, SPYG −1.5%, 2030 value unchanged, outside the base −6.2%');
    assert.ok(!lane.limits);
    const since = required(laneOf(acme, 'since'));
    same(since.price, acme.sinceSet?.stockPct);
    same(since.bench, acme.sinceSet?.benchPct);
    same(since.outside, acme.heldOutPct);
    same(since.label, 'Price −17.9%, SPYG −2.6%, outside the base −6.2%');
    assert.ok(since.limits);
    missing(since.value);
    missing(laneOf(change('SAGE'), 'row')?.value);
    missing(laneOf(change('MAPL'), 'row')?.price);
    missing(laneOf(change('MAPL'), 'row')?.bench);
    missing(laneOf(row('ACME', { outcome: 'heldOnEvidence', heldOutPct: -8 }), 'row')?.outside);
    const large = laneOf(row('ACME', { outcome: 'revised', pricePct: -28, benchPct: 25, entryChangePct: 40 }), 'row');
    assert.deepEqual(large, { limits: false, price: -28, bench: 25, value: 40, outside: undefined, label: 'Price −28.0%, SPYG +25.0%, 2030 value +40.0%' });
  });

  test('reportReviewMapsToTheSameLanesAndFactsAsTheDigest', () => {
    const acme = required(reviewView(report('ACME')));
    same(outcomeWord(acme), outcomeWord(change('ACME')));
    same(acme.price, report('ACME').currentPrice);
    same(reviewPriceFact(acme, 'row'), '$608.71 −9.0%');
    assert.deepEqual(laneOf(acme, 'row'), laneOf(change('ACME'), 'row'));
    assert.deepEqual(laneOf(acme, 'since'), laneOf(change('ACME'), 'since'));
    assert.deepEqual(acme.sinceSet, change('ACME').sinceSet);
    assert.deepEqual(acme.items, change('ACME').items);
    assert.deepEqual(acme.estimates, change('ACME').estimates);
    same(acme.cagrThen, change('ACME').cagrThen);
    same(acme.cagrNow, change('ACME').cagrNow);
    same(acme.heldOutPerShare, change('ACME').heldOutPerShare);
    const lark = required(reviewView(report('LARK')));
    same(reasonWord(lark), reasonWord(change('LARK')));
    assert.deepEqual(lark.bridge, change('LARK').bridge);
    same(lark.bridgeTotal, change('LARK').bridgeTotal);
    same(lark.method, 'evEbitda');
  });

  test('entryRankingPrefersEntryCagrAndLegacyVerdictsUseServerPrices', () => {
    const reports = [report('DAWN'), report('ACME')];
    const acme = new InvestmentReport({ ...reports[1]!, entryCagr: 0.2 });
    same(entryCagr(reports[0]), reports[0]?.impliedCagr);
    same(entryCagr(acme), 0.2);
    same(researchOrder([reports[0]!, acme], 'room')[0]?.symbol, 'ACME');
    assert.deepEqual(entryVerdict(acme, acme.currentPrice), entryVerdict(report('ACME'), acme.currentPrice));
    missing(entryVerdict(report('VALE'), report('VALE').currentPrice));
  });
});
