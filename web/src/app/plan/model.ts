// What the Plan area's screens share: the layers of its chart, the periods of its tables, the words for a
// scenario, and the scenario operations the native app's store had.

import {
  AccountFlow, AccountKind, IncomeSource, LocalDate, MonthKey, Plan, Scenario, ScenarioComparison, ScenarioPlan,
  type Account, type LedgerRecord, type Bucket, type LedgerData, type ProjectedAccount, type ProjectionPoint, type ProjectionResult, type ScenarioInit, type Settings, type SettingsInit,
} from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, percent, share } from '../../ui/format.ts';
import type { GridCell, GridColumn, GridRow } from '../../ui/grid.tsx';
import { monthName, monthTitle } from '../month.ts';
import type { CellEdit } from './CellEditor.tsx';
import type { LayerId } from './view.ts';

/**
 * The four kinds of asset, in the order the chart stacks them. Invested and retirement lie at the bottom
 * because they are what's measured against the independence number; cash and property sit on top.
 * Retirement is gold here rather than the indigo of `BUCKET_COLOR`: next to the blue of invested, indigo
 * can't be told apart as a neighboring layer.
 */
export const LAYERS: { id: Bucket; label: string; color: string }[] = [
  { id: 'invested', label: 'Invested', color: 'var(--c0)' },
  { id: 'retirement', label: 'Retirement', color: 'var(--c11)' },
  { id: 'cash', label: 'Cash', color: 'var(--c5)' },
  { id: 'property', label: 'Property', color: 'var(--c2)' },
];

export const layerColor = (id: LayerId): string =>
  id === 'debt' ? 'var(--ink-2)' : id === 'short' ? 'var(--flare)' : LAYERS.find((l) => l.id === id)!.color;

export function bucketValue(p: ProjectionPoint, bucket: Bucket): number {
  return bucket === 'cash' ? p.cash : bucket === 'invested' ? p.invested : bucket === 'retirement' ? p.retirement : p.property;
}

/** A point's amount as shown: as projected, or in today's dollars. */
export const shown = (p: ProjectionPoint, value: number, real: boolean): number => (real ? value / p.deflator : value);

/** The label of a projection point: "Now", or its calendar year. */
export const pointLabel = (p: ProjectionPoint): string => (p.isNow ? 'Now' : String(p.year));

/** "by the end of 2046", or "today" for the first point. */
export const pointWhen = (p: ProjectionPoint): string => (p.isNow ? 'today' : `by the end of ${p.year}`);

/** The yearly point of a calendar year (never the "now" point), as an index into `result.points`. */
export function yearIndex(result: ProjectionResult, year: number | undefined): number {
  return year === undefined ? -1 : result.points.findIndex((p) => !p.isNow && p.year === year);
}

/** The last year the plan still has spending it couldn't fund. */
export function shortUntil(result: ProjectionResult): number | undefined {
  let last: number | undefined;
  for (const p of result.points) if (p.shortfall > 0.5) last = p.year;
  return last;
}

/* ---------------------------------------------------------------------------------------------------- */
// Periods of the plan tables: each year, with its months under it for this year and the next two.

export type Period = { year: number; month?: undefined } | { year: number; month: MonthKey };

export const MONTHLY_YEARS = 3;

export function periods(firstYear: number, endYear: number): Period[] {
  const out: Period[] = [];
  for (let y = firstYear; y <= Math.max(firstYear, endYear); y++) {
    out.push({ year: y });
    if (y < firstYear + MONTHLY_YEARS) for (let m = 1; m <= 12; m++) out.push({ year: y, month: new MonthKey(y, m) });
  }
  return out;
}

/** The key a change for this period is stored under: "2028" or "2027-03". */
export const periodKey = (p: Period): string => (p.month ? p.month.key : Plan.yearKey(p.year));
export const periodId = (p: Period): string => (p.month ? `m${p.month.key}` : `y${p.year}`);
export const periodLabel = (p: Period): string => (p.month ? monthName(p.month).slice(0, 3) : String(p.year));
export const periodTitle = (p: Period): string => (p.month ? monthTitle(p.month) : String(p.year));

/** A table cell: whole dollars, a dash for nothing. */
export const cell = (n: number): string => (Math.abs(n) < 0.5 ? '–' : dollars(n));

/* ---------------------------------------------------------------------------------------------------- */

/** "+8%", "−5%", "0%". */
export const signed = (pct: number): string => `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${percent(Math.abs(pct))}`;

/** The account types a scenario can set a return for, in the order they're listed. */
export const RETURN_KINDS: readonly AccountKind[] = ['brokerage', 'other', 'retirement', 'hsa', 'savings', 'checking', 'cash', 'property'];
/** The types the one market return (`Scenario.returnPct`) covers. */
const MARKET_KINDS: readonly AccountKind[] = ['brokerage', 'other', 'retirement', 'hsa'];
/** An account type as it reads mid-sentence: "retirement accounts at 5%". */
export const RETURN_NOUN: Record<AccountKind, string> = {
  brokerage: 'brokerage', other: 'other investments', retirement: 'retirement accounts', hsa: 'HSA',
  savings: 'savings', checking: 'checking', cash: 'cash', property: 'property',
};

/** The return a scenario sets for each account type, with its one market rate (when it has one) written out per type. */
export function returnsOf(s: Pick<Scenario, 'returnPct' | 'returns'>): Record<string, number> {
  const out: Record<string, number> = {};
  if (s.returnPct !== undefined) for (const kind of MARKET_KINDS) out[kind] = s.returnPct;
  return { ...out, ...s.returns };
}

/** The scenario fields that hold returns by type: always the list, never the one market rate. */
export function returnsInit(rates: Record<string, number | undefined>): Pick<ScenarioInit, 'returnPct' | 'returns'> {
  const returns: Record<string, number> = {};
  for (const [kind, rate] of Object.entries(rates)) if (rate !== undefined) returns[kind] = rate;
  return { returnPct: undefined, returns: Object.keys(returns).length ? returns : undefined };
}

/** The account types the plan holds accounts of. An account's type is real in every scenario. */
export function heldKinds(data: LedgerData): AccountKind[] {
  return RETURN_KINDS.filter((kind) => data.liveAccounts.some((a) => a.kind === kind));
}

/** "income +8%, spending +5%, brokerage at 7%, retirement accounts at 5%", or nothing when a scenario changes none of them. */
export function adjustments(s: Pick<Scenario, 'incomePct' | 'spendPct' | 'returnPct' | 'returns'>): string {
  const parts: string[] = [];
  if (s.incomePct !== 0) parts.push(`income ${signed(s.incomePct)}`);
  if (s.spendPct !== 0) parts.push(`spending ${signed(s.spendPct)}`);
  const rates = returnsOf(s);
  const held = heldKinds(useLedger.getState().data);
  const set = held.filter((kind) => rates[kind] !== undefined);
  const market = held.filter((kind) => MARKET_KINDS.includes(kind));
  // One rate across every market account the plan holds reads as it always has: "returns 6%".
  const one = market.length ? rates[market[0]!] : s.returnPct;
  if (one !== undefined && set.length === market.length && market.every((kind) => rates[kind] === one)) parts.push(`returns ${percent(one)}`);
  else for (const kind of set) parts.push(`${RETURN_NOUN[kind]} at ${percent(rates[kind]!)}`);
  return parts.join(', ');
}

/** What a scenario is, in a line. */
export function scenarioSummary(s: Scenario): string {
  const parts: string[] = [];
  if (s.plan) {
    const p = s.plan;
    parts.push(`its own ${p.incomes.filter((i) => i.enabled).length} incomes, ${p.categories.filter((c) => !c.archived).length} budget groups and ${p.lifeEvents.length} life events`);
    if (p.settings?.retirementYear !== undefined) parts.push(`retire ${p.settings.retirementYear}`);
  }
  const changes = adjustments(s);
  if (changes) parts.push(changes);
  return parts.length ? parts.join(', ') : 'Your real plan as is';
}

/** The scenario Plan edits go into: the active one, when it has its own setup. Undefined when edits are for real. */
export function useOwnSetup(): Scenario | undefined {
  return useLedger((s) => (s.data.activeScenario?.plan ? s.data.activeScenario : undefined));
}

/** The line under an editor's title that says where a save goes, when it isn't the real plan. */
export const ownSetupNote = (scenario: Scenario | undefined): string | undefined =>
  scenario ? `Saved in ${scenario.name} only.` : undefined;

/* ---------------------------------------------------------------------------------------------------- */
// Scenarios are always real records. These are the native store's operations.

/** Makes a scenario the one the whole app shows. */
export function switchScenario(id: string): void {
  useLedger.getState().saveSettings((s) => { s.activeScenarioId = id; });
}

/** Gives a scenario its own setup, copied from what it currently shows. */
export function giveOwnSetup(scenario: Scenario): void {
  const { data, save } = useLedger.getState();
  save(scenario.copy({ plan: ScenarioPlan.copying(data.applying(scenario)) }));
}

/** A new scenario that starts as a copy of the plan on screen, and becomes the active one. */
export function newScenarioFromCurrentPlan(name: string): Scenario {
  const { data, save, saveSettings } = useLedger.getState();
  const source = data.activeScenario;
  const scenario = new Scenario({
    name, incomePct: source?.incomePct ?? 0, spendPct: source?.spendPct ?? 0, returnPct: source?.returnPct, returns: source?.returns,
    notes: `Copied from ${source?.name ?? 'the current plan'}.`,
    sortOrder: Math.max(0, ...data.scenarios.map((s) => s.sortOrder)) + 1,
    plan: ScenarioPlan.copying(data.applying(source)),
  });
  save(scenario);
  saveSettings((s) => { s.activeScenarioId = scenario.id; });
  return scenario;
}

/** Deletes a scenario; if it was the active one, the first of the others takes over. */
export function deleteScenario(scenario: Scenario): void {
  const { data, remove, saveSettings } = useLedger.getState();
  const next = data.scenarios.find((s) => s.id !== scenario.id);
  if (data.activeScenario?.id === scenario.id && next) saveSettings((s) => { s.activeScenarioId = next.id; });
  remove(scenario);
}

/** A year typed into a field: a whole number in a sensible range, else undefined. */
export function validYear(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value >= 1950 && value <= 2300 ? value : undefined;
}

export const thisYear = (): number => LocalDate.today().year;

/* ---------------------------------------------------------------------------------------------------- */
// What the screens of every design work out the same way. Each of these was a step inside a desk component;
// it lives here so the laptop and phone designs draw from the same numbers.

/** The choices of how many years the chart shows: columns 0 to `to`. */
export interface WindowPreset { id: string; label: string; to: number }

/** The default runs a little past independence (column `reach`), so the approach to the line is what you see. */
export function windowPresets(reach: number, count: number): WindowPreset[] {
  const all: WindowPreset[] = [
    { id: 'ten', label: '10 years', to: 12 },
    { id: 'reach', label: reach > 0 ? 'To independence' : '25 years', to: reach > 0 ? Math.min(36, Math.max(17, reach + 2)) : 27 },
    { id: 'forty', label: '40 years', to: 42 },
  ];
  return [...all.filter((p) => p.to < count), { id: 'all', label: 'Whole plan', to: count }];
}

/** A layer of the chart in one year: its amount as projected, and what to say under it. */
export interface LayerKey { id: LayerId; label: string; value: number; note: string }

/**
 * The key to the chart's layers at one point. Retirement accounts held back until a later year aren't in
 * the layer yet: its note says how much waits, and until when.
 */
export function layerKeys(result: ProjectionResult, p: ProjectionPoint, real: boolean, current: LedgerData): LayerKey[] {
  const owned = Math.max(1, p.assets);
  const until = p.held > 0.5 ? Math.min(...current.liveAccounts.filter((a) => a.isHeld(p.year)).map((a) => a.heldUntil!)) : Infinity;
  const keys: LayerKey[] = LAYERS.map((l) => {
    const value = bucketValue(p, l.id);
    const note = l.id === 'retirement' && Number.isFinite(until) ? `${compact(shown(p, p.held, real))} more left out until ${until}` : `${share(value / owned)} of what you'd own`;
    return { id: l.id, label: l.label, value, note };
  });
  if (result.points.some((q) => q.debt > 0.5)) keys.push({ id: 'debt', label: 'Debt', value: p.debt, note: 'still owed' });
  if (result.points.some((q) => q.shortfall > 0.5)) keys.push({ id: 'short', label: 'Unfunded', value: p.shortfall, note: '' });
  return keys;
}

/** A line of the year-by-year figures. */
export interface YearLine {
  key: string;
  label: string;
  sub?: string;
  value: (p: ProjectionPoint) => number;
  /** A flow of the year (blank for "now"), rather than a balance at its end. */
  flow?: boolean;
  /** Left out when no year has any. */
  optional?: boolean;
  tone?: (value: number) => 'pos' | 'neg' | undefined;
  strong?: boolean;
  divide?: boolean;
  /** The part of the value that doesn't count yet (accounts held back until a later year), for the cell's note. */
  held?: (p: ProjectionPoint) => number;
}

/** A year-table cell's note: the exact amount, and the part held back when there is one. */
export function lineTitle(l: YearLine, p: ProjectionPoint, real: boolean): string {
  const value = shown(p, l.value(p), real);
  const held = l.held ? shown(p, l.held(p), real) : 0;
  return held > 0.5 ? `${dollars(value)}, of which ${dollars(held)} can't be used yet` : dollars(value);
}

export const YEAR_LINES: YearLine[] = [
  { key: 'gross', label: 'Income', sub: 'gross', flow: true, value: (p) => p.gross },
  { key: 'taxes', label: 'Taxes', flow: true, value: (p) => p.taxes },
  { key: 'spending', label: 'Spending', flow: true, value: (p) => p.spending },
  { key: 'events', label: 'Life events', sub: 'net cost', flow: true, optional: true, value: (p) => p.events, tone: (v) => (v < -0.5 ? 'pos' : undefined) },
  { key: 'debtPayments', label: 'Debt', sub: 'payments', flow: true, optional: true, value: (p) => p.debtPayments },
  { key: 'contributions', label: 'Paid in', sub: 'to accounts', flow: true, value: (p) => p.contributions },
  { key: 'surplus', label: 'Left over', flow: true, value: (p) => p.surplus, tone: (v) => (v < -0.5 ? 'neg' : undefined), strong: true },
  { key: 'withdrawn', label: 'Drawn', sub: 'from accounts', flow: true, value: (p) => p.withdrawn },
  { key: 'invested', label: 'Invested', value: (p) => p.invested, divide: true },
  // Every 401k and HSA at its projected value, as the Accounts tab shows it, with what's held back until its
  // year (`Account.heldUntil`) included; net worth and independence still leave that part out.
  { key: 'retirement', label: 'Retirement', value: (p) => p.retirement + p.held, held: (p) => p.held },
  { key: 'cash', label: 'Cash', value: (p) => p.cash },
  { key: 'property', label: 'Property', optional: true, value: (p) => p.property },
  { key: 'debt', label: 'Debt', sub: 'owed', optional: true, value: (p) => p.debt, tone: (v) => (v > 0.5 ? 'neg' : undefined) },
  { key: 'shortfall', label: 'Unfunded', sub: 'so far', optional: true, value: (p) => p.shortfall, tone: (v) => (v > 0.5 ? 'neg' : undefined) },
  { key: 'netWorth', label: 'Net worth', value: (p) => p.netWorth, tone: (v) => (v < -0.5 ? 'neg' : undefined), strong: true, divide: true },
  { key: 'fiNumber', label: 'Target', sub: 'independence', value: (p) => p.fiNumber },
];

/** Income split between the two of you: it takes the place of the one income line when the partner has any. */
const SPLIT_INCOME: YearLine[] = [
  { key: 'grossMine', label: 'Yours', sub: 'income', flow: true, value: (p) => p.gross - p.partnerGross },
  { key: 'grossPartner', label: "Partner's", sub: 'income', flow: true, value: (p) => p.partnerGross },
];

/** The lines a plan has anything in. */
export const yearLines = (points: ProjectionPoint[]): YearLine[] => {
  const split = points.some((p) => p.partnerGross > 0.5);
  return YEAR_LINES
    .flatMap((l) => (l.key === 'gross' && split ? SPLIT_INCOME : [l]))
    .filter((l) => !l.optional || points.some((p) => Math.abs(l.value(p)) > 0.5));
};

/** The ages column of a year table: each person's age in the year, for whoever's birth year is set. */
export interface AgesColumn { label: string; sub: string; text: (year: number) => string }

export function agesColumn(s: Settings): AgesColumn | undefined {
  const me = s.birthYear !== undefined, partner = s.partnerBirthYear !== undefined;
  if (!me && !partner) return undefined;
  return {
    label: 'Ages', sub: me && partner ? 'you · partner' : me ? 'you' : 'partner',
    text: (year) => {
      const a = s.ages(year);
      return [a.me, a.partner].filter((n): n is number => n !== undefined).join(' · ');
    },
  };
}

/** A scenario beside the others: when it reaches independence, when it runs short, and its net worth in one year. */
export interface ScenarioRow { s: Scenario; independent: number | undefined; short: number | undefined; until: number | undefined; worth: number; at: number }

/** Every scenario read at `year`. `result` is the active one as the screen shows it (with a change being tried). */
export function scenarioRows(data: LedgerData, result: ProjectionResult, projection: (s: Scenario | undefined) => ProjectionResult, year: number, real: boolean): ScenarioRow[] {
  const active = data.activeScenario;
  return data.scenarios.map((s) => {
    const r = s.id === active?.id ? result : projection(s);
    const at = r.point(year) ?? r.end;
    return { s, independent: r.fiYear, short: r.shortfallYear, until: shortUntil(r), worth: shown(at, at.netWorth, real), at: at.year };
  });
}

/** One span of years for every scenario row: far enough to hold the latest independence, never shorter than twenty years. */
export const scenarioSpan = (rows: ScenarioRow[], base: number): number => Math.max(20, ...rows.map((r) => (r.independent ?? base) - base + 4));

/** A milestone of two futures side by side; `better` is -1 when the first is better, 1 when the second is. */
export interface KeyNumber { label: string; a: string; b: string; better: -1 | 0 | 1 }

export function keyNumbers(cmp: ScenarioComparison, real: boolean): KeyNumber[] {
  const now = LocalDate.today().year;
  const worth = (p: ProjectionPoint): number => shown(p, p.netWorth, real);
  const rows: KeyNumber[] = [];
  const pair = (label: string, va: number, vb: number, lowerIsBetter = false) =>
    rows.push({ label, a: compact(va), b: compact(vb), better: Math.abs(va - vb) < 0.5 ? 0 : (va < vb) === lowerIsBetter ? -1 : 1 });
  for (const year of [now + 5, now + 10, now + 20]) {
    const qa = cmp.a.point(year), qb = cmp.b.point(year);
    if (qa && qb) pair(`Net worth in ${year}`, worth(qa), worth(qb));
  }
  const last = cmp.years[cmp.years.length - 1];
  const ea = last !== undefined ? cmp.a.point(last) : undefined, eb = last !== undefined ? cmp.b.point(last) : undefined;
  if (ea && eb) pair(`Net worth in ${last}`, worth(ea), worth(eb));
  const sooner = (x: number | undefined, y: number | undefined, lowerIsBetter: boolean): -1 | 0 | 1 =>
    (x === y ? 0 : ((x ?? Infinity) < (y ?? Infinity)) === lowerIsBetter ? -1 : 1);
  rows.push({ label: 'Financially independent', a: String(cmp.a.fiYear ?? 'Not reached'), b: String(cmp.b.fiYear ?? 'Not reached'), better: sooner(cmp.a.fiYear, cmp.b.fiYear, true) });
  rows.push({ label: 'Money runs short', a: String(cmp.a.shortfallYear ?? 'Never'), b: String(cmp.b.shortfallYear ?? 'Never'), better: sooner(cmp.a.shortfallYear, cmp.b.shortfallYear, false) });
  const ta = ScenarioComparison.totals(cmp.a), tb = ScenarioComparison.totals(cmp.b);
  pair('Income, every year added up', ta.gross, tb.gross);
  pair('Spending, every year added up', ta.spending, tb.spending, true);
  pair('Saved, every year added up', ta.saved, tb.saved);
  return rows;
}

/* ---------------------------------------------------------------------------------------------------- */
// Accounts.

/** What an account is and what the plan does with it, in a line. */
export function describeAccount(a: Account, data: LedgerData, year: number): string {
  const yearly = data.contribution(a, year);
  // The scenario's return for the account's type, when it sets one, is what the projection uses.
  const set = useLedger.getState().data.activeScenario?.returnFor(a.kind);
  return [
    AccountKind.label(a.kind), a.follows === 'robinhood' && 'follows your Robinhood account', a.isHeld(year) && `left out until ${a.heldUntil}`, set !== undefined && set !== a.returnPct ? `${percent(set)} a year in this scenario` : a.returnPct !== 0 && `${percent(a.returnPct)} a year`,
    a.kind === 'hsa' && a.maxOut ? `the IRS limit, ${compact(yearly)} this year`
      : (a.payPct ?? 0) > 0 ? `${percent(a.payPct!)} of ${a.resolvedOwner === 'me' ? 'your' : "your partner's"} pay${(a.matchPct ?? 0) > 0 && a.kind === 'retirement' ? `, matched ${percent(a.matchPct!)}` : ''}`
      : yearly > 0.5 && `${compact(yearly)} going in this year`,
    a.archived && 'archived',
  ].filter(Boolean).join(', ');
}

/** The kinds of account the growth figures are shown by. */
export const GROWTH_GROUPS: { bucket: Bucket; title: string }[] = [
  { bucket: 'retirement', title: '401k and HSA' }, { bucket: 'cash', title: 'Cash reserves' },
  { bucket: 'invested', title: 'Investments' }, { bucket: 'property', title: 'Property' },
];

/** What the plan puts into an account in one period, and whether that amount can be changed for the period. */
export interface PlannedContribution {
  /** Undefined once the plan has retired: nothing is planned. */
  amount: number | undefined;
  editable: boolean;
  /** The period already holds a change. */
  changed: boolean;
  /** A year's contribution that follows a percent of pay (which is what it is, so it isn't changed here). */
  payPct: number | undefined;
}

export function plannedContribution(data: LedgerData, account: Account, period: Period, base: number): PlannedContribution {
  const s = data.resolvedSettings;
  const changed = account.contributionOverrides?.[periodKey(period)] != null;
  // A 401k or HSA stops when its owner retires; any other account when you do.
  if (s.isRetired(account.isPayroll ? account.resolvedOwner : 'me', period.year)) return { amount: undefined, editable: false, changed: false, payPct: undefined };
  if (period.month) return { amount: data.contribution(account, period.month, base), editable: true, changed, payPct: undefined };
  if (account.kind === 'hsa' && account.maxOut) return { amount: data.contribution(account, period.year, base), editable: false, changed: false, payPct: undefined };
  if ((account.payPct ?? 0) > 0) return { amount: data.contribution(account, period.year, base), editable: false, changed: false, payPct: account.payPct };
  return { amount: Plan.contribution(account, period.year, base), editable: true, changed, payPct: undefined };
}

/** Changing what goes into an account in one period: what it holds now, what the plan would use, and how it's saved. */
export function contributionEdit(data: LedgerData, account: Account, period: Period, base: number, save: (account: Account) => void): CellEdit {
  const key = periodKey(period);
  const cleared = account.copy({ contributionOverrides: Plan.set(account.contributionOverrides, key, undefined) });
  const month = period.month;
  return {
    title: `${account.name}, ${periodTitle(period)}`,
    note: month ? `What goes into it in ${periodTitle(period)} only.`
      : `The yearly contribution from ${period.year} on${account.contributionGrowthPct ? `, growing ${percent(account.contributionGrowthPct)} a year` : ''}.`,
    value: month ? data.contribution(account, month, base) : Plan.contribution(account, period.year, base),
    planned: month ? data.contribution(cleared, month, base) : Plan.contribution(cleared, period.year, base),
    changed: account.contributionOverrides?.[key] != null,
    onSave: (v) => save(account.copy({ contributionOverrides: Plan.set(account.contributionOverrides, key, v) })),
  };
}

/* ---------------------------------------------------------------------------------------------------- */
// The assumptions that can be tried by moving them.

/** One assumption as something to move: where it is, where it's saved, and how far it goes. */
export interface LeverSpec {
  id: string;
  label: string;
  value: number;
  saved: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  /** Shown in place of the value when the assumption isn't in use ("not planned"). */
  off?: string;
}

/** A lever on the plan's settings: what moving it to a value changes, and the switch that goes with it. */
export interface SettingLever extends LeverSpec {
  change: (value: number) => Partial<SettingsInit>;
  toggle?: { label: string; changes: Partial<SettingsInit> };
}

/** The settings that move the picture most. `settings` are the ones being tried, `saved` the plan's own. */
export function settingLevers(settings: Settings, saved: Settings, year: number): SettingLever[] {
  const money = (v: number): string => dollars(v);
  const pct = (v: number): string => percent(Math.round(v * 10) / 10);
  // Retirement moves by age where the birth year is known (it's kept as the year: birth year + age), else by year.
  const last = Math.min(settings.projectionEndYear, year + 60);
  const byAge = (born: number | undefined) => ({
    min: born !== undefined ? year + 1 - born : year + 1, max: born !== undefined ? last - born : last,
    at: (y: number): number => (born !== undefined ? y - born : y),
    year: (v: number): number => (born !== undefined ? born + v : v),
    format: (v: number): string => (born !== undefined ? `${v}, in ${born + v}` : String(v)),
  });
  const mine = byAge(settings.birthYear), theirs = byAge(settings.partnerBirthYear);
  const yours = settings.retirementYear ?? saved.retirementYear ?? year + 25;
  const partnerYear = settings.partnerRetirementYear ?? yours;
  const partnerSaved = saved.partnerRetirementYear ?? saved.retirementYear ?? yours;
  const partner: SettingLever[] = settings.partnerBirthYear !== undefined || settings.partnerRetirementYear !== undefined ? [{
    id: 'partnerRetire', label: settings.partnerBirthYear !== undefined ? 'Partner retires at' : 'Partner retires in',
    value: theirs.at(partnerYear), saved: theirs.at(partnerSaved), min: theirs.min, max: theirs.max, step: 1,
    format: (v) => `${theirs.format(v)}${settings.partnerRetirementYear === undefined ? ', with you' : ''}`,
    change: (v) => ({ partnerRetirementYear: theirs.year(v) }),
    toggle: settings.partnerRetirementYear !== undefined ? { label: 'Retire with you', changes: { partnerRetirementYear: undefined } } : undefined,
  }] : [];
  // Birth years and the year you file jointly from: the scenario's own, moved like any other assumption.
  const bornLever = (id: string, label: string, value: number | undefined, was: number | undefined, key: 'birthYear' | 'partnerBirthYear'): SettingLever => ({
    id, label, value: value ?? was ?? year - 30, saved: was ?? value ?? year - 30, min: year - 90, max: year - 16, step: 1, format: String,
    off: value === undefined ? 'not set' : undefined, change: (v) => ({ [key]: v }),
    toggle: value === undefined ? { label: 'Set it', changes: { [key]: was ?? year - 30 } } : undefined,
  });
  const household: SettingLever[] = [
    bornLever('born', 'Your birth year', settings.birthYear, saved.birthYear, 'birthYear'),
    bornLever('partnerBorn', "Partner's birth year", settings.partnerBirthYear, saved.partnerBirthYear, 'partnerBirthYear'),
    {
      id: 'joint', label: 'File jointly from', value: settings.jointFilingFrom ?? saved.jointFilingFrom ?? year + 1, saved: saved.jointFilingFrom ?? settings.jointFilingFrom ?? year + 1,
      min: year, max: last, step: 1, format: String,
      off: settings.jointFilingFrom === undefined ? 'single throughout' : undefined, change: (v) => ({ jointFilingFrom: v }),
      toggle: {
        label: settings.jointFilingFrom === undefined ? 'File jointly' : 'Single throughout',
        changes: { jointFilingFrom: settings.jointFilingFrom === undefined ? saved.jointFilingFrom ?? year + 1 : undefined },
      },
    },
  ];
  return [
    ...household,
    {
      id: 'retire', label: settings.birthYear !== undefined ? 'You retire at' : 'Retire in',
      value: mine.at(yours), saved: mine.at(saved.retirementYear ?? settings.retirementYear ?? year + 25),
      min: mine.min, max: mine.max, step: 1, format: mine.format,
      off: settings.retirementYear === undefined ? 'not planned' : undefined, change: (v) => ({ retirementYear: mine.year(v) }),
      toggle: {
        label: settings.retirementYear === undefined ? 'Plan for it' : 'Leave it out',
        changes: { retirementYear: settings.retirementYear === undefined ? saved.retirementYear ?? year + 25 : undefined },
      },
    },
    ...partner,
    {
      id: 'withdrawal', label: 'Safe withdrawal rate', value: settings.safeWithdrawalPct, saved: saved.safeWithdrawalPct,
      min: 2, max: 8, step: 0.1, format: pct, change: (v) => ({ safeWithdrawalPct: Math.round(v * 10) / 10 }),
    },
    {
      id: 'inflation', label: 'Inflation', value: settings.inflationPct, saved: saved.inflationPct,
      min: 0, max: 8, step: 0.1, format: pct, change: (v) => ({ inflationPct: Math.round(v * 10) / 10 }),
    },
    {
      ...(settings.cashReservePct !== undefined || saved.cashReservePct !== undefined ? {
        id: 'reserve', label: 'Cash reserve, of investments and cash', value: settings.cashReservePct ?? saved.cashReservePct ?? 10, saved: saved.cashReservePct ?? 10,
        min: 0, max: 50, step: 1, format: pct, change: (v: number) => ({ cashReservePct: Math.round(v) }),
      } : {
        id: 'reserve', label: 'Cash reserve to keep', value: settings.cashReserveTarget, saved: saved.cashReserveTarget,
        min: 0, max: Math.max(100_000, saved.cashReserveTarget * 2), step: 1000, format: money, change: (v: number) => ({ cashReserveTarget: v }),
      }),
    },
  ];
}

/** "Taxes on income" in a line: the share of this year's pay that goes to tax, and how it's worked out. */
export function taxSummary(data: LedgerData, year: number): { value: string; detail: string } {
  const s = data.resolvedSettings;
  if (!s.taxBrackets) {
    return { value: percent(s.totalTaxPct), detail: `federal ${percent(s.federalTaxPct)}, state ${percent(s.stateTaxPct)}, FICA ${percent(s.ficaPct)}` };
  }
  const filing = s.filesJointly(year) ? 'filed jointly' : s.jointFilingFrom !== undefined ? `single until ${s.jointFilingFrom}` : 'filed single';
  return { value: percent(Math.round(data.taxRate(year) * 1000) / 10), detail: `${year} by the brackets, ${filing}, state ${percent(s.stateTaxPct)}` };
}

/** A lever on plan records (incomes, accounts) rather than the settings: moving it tries `records(value)`. */
export interface RecordLever extends LeverSpec {
  records: (value: number) => LedgerRecord[];
}

/**
 * The levers on records: how fast the partner's pay grows (every salary of theirs together), and what each of
 * you puts into a 401k from each paycheck (every 401k taking a percent of pay, both of you together; the
 * employer's match follows it). Each is left out when the plan has nothing it moves. `tried` = the records being tried.
 */
export function recordLevers(current: LedgerData, tried: readonly LedgerRecord[]): RecordLever[] {
  const now = <R extends LedgerRecord>(r: R): R => (tried.find((t) => t.constructor === r.constructor && t.id === r.id) as R | undefined) ?? r;
  const out: RecordLever[] = [];
  const salaries = current.incomes.filter((i) => i.enabled && !i.isRSU && i.resolvedOwner === 'partner');
  if (salaries.length) {
    const first = salaries[0]!;
    out.push({
      id: 'partnerGrowth', label: "Partner's pay growth, a year", value: now(first).growthPct, saved: first.growthPct,
      min: 0, max: Math.max(10, Math.ceil(first.growthPct * 2)), step: 0.1, format: (v) => percent(Math.round(v * 10) / 10),
      records: (v) => salaries.map((i) => now(i).copy({ growthPct: Math.round(v * 10) / 10 })),
    });
  }
  const plans = current.liveAccounts.filter((a) => a.kind === 'retirement' && (a.payPct ?? 0) > 0);
  if (plans.length) {
    const first = plans[0]!;
    const match = first.matchPct ?? 0;
    out.push({
      id: 'retirementPay', label: '401k from each paycheck', value: now(first).payPct ?? 0, saved: first.payPct ?? 0,
      min: 0.5, max: Math.max(20, Math.ceil(first.payPct ?? 0)), step: 0.5,
      format: (v) => `${percent(v)}${match > 0 ? `, matched ${percent(match)}` : ''}`,
      records: (v) => plans.map((a) => now(a).copy({ payPct: v })),
    });
  }
  return out;
}

/** A lever on the scenario's own change to income or spending. */
export interface AdjustLever extends LeverSpec { field: 'incomePct' | 'spendPct' }

export function adjustLevers(scenario: Scenario, adjust: Partial<Pick<ScenarioInit, 'incomePct' | 'spendPct'>>): AdjustLever[] {
  return [
    { id: 'income', field: 'incomePct', label: 'Income', value: 'incomePct' in adjust ? adjust.incomePct ?? 0 : scenario.incomePct, saved: scenario.incomePct, min: -30, max: 30, step: 1, format: signed },
    { id: 'spending', field: 'spendPct', label: 'Spending', value: 'spendPct' in adjust ? adjust.spendPct ?? 0 : scenario.spendPct, saved: scenario.spendPct, min: -30, max: 30, step: 1, format: signed },
  ];
}

/** The return the accounts of one type carry themselves: one rate when they agree, else what they average, weighted by balance. */
export function ownReturn(accounts: Account[]): { rate: number; low: number; high: number } {
  const rates = accounts.map((a) => a.returnPct);
  const low = Math.min(...rates), high = Math.max(...rates);
  const total = accounts.reduce((n, a) => n + Math.max(0, a.balance), 0);
  const mean = total > 0 ? accounts.reduce((n, a) => n + Math.max(0, a.balance) * a.returnPct, 0) / total : rates.reduce((n, r) => n + r, 0) / rates.length;
  return { rate: low === high ? low : Math.round(mean * 2) / 2, low, high };
}

/** The yearly return of one type of account as a lever. A type the scenario doesn't set runs on its accounts' own rates. */
export interface ReturnLever extends LeverSpec {
  kind: AccountKind;
  /** The chart layer it moves. */
  bucket: Bucket;
  /** What trying a rate for this type means for the scenario; undefined lets each account keep its own. */
  put: (rate: number | undefined) => Pick<ScenarioInit, 'returnPct' | 'returns'>;
  /** The rate a value on the lever stands for: back at what the accounts carry themselves, with nothing saved for the type, is no rate at all. */
  rateFor: (value: number) => number | undefined;
  /** The way back to each account's own rate, or from mixed rates to one. While a change is being tried, "was" is the way back. */
  toggle?: { label: string; rate: number | undefined };
}

/** One return lever per type of account the plan holds. `adjust` is the scenario's change being tried. */
export function returnLevers(current: LedgerData, scenario: Scenario, adjust: Partial<Pick<ScenarioInit, 'incomePct' | 'spendPct' | 'returnPct' | 'returns'>> | undefined): ReturnLever[] {
  const saved = returnsOf(scenario);
  const rates = adjust ? returnsOf(scenario.copy(adjust)) : saved;
  const pct = (v: number): string => percent(Math.round(v * 100) / 100);
  return heldKinds(current).map((kind) => ({ kind, accounts: current.liveAccounts.filter((a) => a.kind === kind) }))
    .filter(({ kind, accounts }) => {
      const bucket = AccountKind.bucket(kind);
      return bucket === 'invested' || bucket === 'retirement' || accounts.some((a) => a.returnPct !== 0) || rates[kind] !== undefined || saved[kind] !== undefined;
    })
    .map(({ kind, accounts }): ReturnLever => {
      const bucket = AccountKind.bucket(kind);
      const own = ownReturn(accounts);
      const set = rates[kind];
      const mixed = set === undefined && own.low !== own.high;
      const steady = bucket === 'cash' || bucket === 'property';
      return {
        id: kind, kind, bucket, label: AccountKind.label(kind), value: set ?? own.rate, saved: saved[kind] ?? own.rate,
        min: 0, max: steady ? 8 : 14, step: steady ? 0.25 : 0.5, format: pct, off: mixed ? `${pct(own.low)} to ${pct(own.high)}` : undefined,
        put: (rate) => returnsInit({ ...rates, [kind]: rate }),
        rateFor: (v) => (saved[kind] === undefined && v === own.rate && own.low === own.high ? undefined : v),
        toggle: set !== undefined
          ? (set === saved[kind] ? { label: accounts.length > 1 ? "Use each account's" : "Use the account's", rate: undefined } : undefined)
          : mixed ? { label: 'Set one rate', rate: own.rate } : undefined,
      };
    });
}

/* ---------------------------------------------------------------------------------------------------- */
// The calculators.

export interface ToolInputs {
  principal: number;
  monthly: number;
  years: number;
  returnPct: number;
  homePrice: number;
  down: number;
  rate: number;
  term: number;
  taxIns: number;
}

const TOOL_START: ToolInputs = { principal: 10_000, monthly: 500, years: 20, returnPct: 6, homePrice: 500_000, down: 100_000, rate: 6.5, term: 30, taxIns: 600 };
const TOOL_KEY = 'plan.tools';

/** What was typed into the calculators last time, kept in this browser. */
export function rememberedTools(): ToolInputs {
  try {
    return { ...TOOL_START, ...(JSON.parse(localStorage.getItem(TOOL_KEY) ?? '{}') as Partial<ToolInputs>) };
  } catch {
    return TOOL_START;
  }
}

export function rememberTools(v: ToolInputs): void {
  try {
    localStorage.setItem(TOOL_KEY, JSON.stringify(v));
  } catch {
    // Private browsing: the numbers last for this page only.
  }
}

/** A year of mortgage payments: how much went to the loan, how much to interest, and what's still owed after it. */
export interface PaidYear { year: number; principal: number; interest: number; owed: number }

/** The loan paid down month by month at the fixed payment, a row a year. */
export function mortgageSchedule(loan: number, ratePct: number, years: number, payment: number): PaidYear[] {
  const r = ratePct / 100 / 12;
  const out: PaidYear[] = [];
  let owed = loan;
  for (let y = 1; y <= years; y++) {
    let principal = 0, interest = 0;
    for (let m = 0; m < 12; m++) {
      const cost = owed * r, down = Math.min(owed, Math.max(0, payment - cost));
      interest += cost;
      principal += down;
      owed -= down;
    }
    out.push({ year: y, principal, interest, owed: Math.max(0, owed) });
  }
  return out;
}

/** Everything a home costs over the term, as the parts of one whole. */
export function mortgageParts(v: ToolInputs, loan: number, totalInterest: number): { whole: number; interest: number; parts: { label: string; value: number; color: string; hatch: boolean }[] } {
  const down = Math.min(v.down, v.homePrice), upkeep = v.taxIns * v.term * 12;
  const interest = Math.max(0, totalInterest);
  const whole = Math.max(1, down + loan + interest + upkeep);
  const parts = [
    { label: 'Down payment', value: down, color: 'var(--c5)', hatch: false }, { label: 'Loan repaid', value: loan, color: 'var(--accent)', hatch: false },
    { label: 'Interest', value: interest, color: 'var(--c2)', hatch: true }, { label: 'Tax and insurance', value: upkeep, color: 'var(--ink-2)', hatch: true },
  ].filter((p) => p.value > 0.5);
  return { whole, interest, parts };
}

/**
 * The account growth table: periods down the rows, and for each account its planned contribution, what went
 * in, what it earned, what was drawn and where it ends. One assembly for every design that shows it.
 */
export function growthTable(data: LedgerData, result: ProjectionResult, accounts: ProjectedAccount[], list: Period[], today: LocalDate): { columns: GridColumn[]; rows: GridRow[] } {
  const base = today.year;
  const sources = new Map<string, Account>(data.accounts.map((a) => [a.id, a]));
  const columns: GridColumn[] = [{ key: 'withdrawn', label: 'Withdrawn', sub: 'in all' }];
  for (const a of accounts) {
    const name = a.name.length > 20 ? `${a.name.slice(0, 19).trimEnd()}…` : a.name;
    if (sources.has(a.id)) columns.push({ key: `${a.id}.plan`, label: 'Planned', sub: name, divide: true });
    columns.push(
      { key: `${a.id}.added`, label: 'Added', sub: name, divide: !sources.has(a.id) }, { key: `${a.id}.growth`, label: 'Growth', sub: name },
      { key: `${a.id}.out`, label: 'Withdrawn', sub: name }, { key: `${a.id}.value`, label: 'Value', sub: name },
    );
  }
  if (accounts.length > 1) columns.push({ key: 'total', label: 'Value', sub: 'in all', divide: true });

  const flows = (p: ProjectionPoint | undefined, cells: Map<string, GridCell>): void => {
    if (!p) return;
    if (!p.isNow) {
      const out = p.withdrawnFrom(accounts);
      cells.set('withdrawn', { text: out > 0.5 ? `−${dollars(out)}` : dollars(0), tone: out > 0.5 ? 'neg' : undefined });
    }
    let total = 0;
    for (const a of accounts) {
      const f = p.accounts.get(a.id) ?? new AccountFlow();
      if (!p.isNow) {
        cells.set(`${a.id}.added`, { text: cell(f.added) });
        cells.set(`${a.id}.growth`, { text: cell(f.growth), tone: f.growth < -0.5 ? 'neg' : undefined });
        cells.set(`${a.id}.out`, { text: f.withdrawn > 0.5 ? `−${dollars(f.withdrawn)}` : dollars(0), tone: f.withdrawn > 0.5 ? 'neg' : undefined });
      }
      // An account held back until a later year keeps its own column, but isn't in the total until then.
      const source = sources.get(a.id);
      const held = source?.isHeld(p.year) ?? false;
      cells.set(`${a.id}.value`, { text: dollars(f.balance), strong: !held, tone: held ? 'muted' : undefined, title: held ? `Left out until ${source!.heldUntil}` : undefined });
      if (!held) total += f.balance;
    }
    cells.set('total', { text: dollars(total), strong: true });
  };
  const fill = (cells: Map<string, GridCell>, muted: boolean, strong: boolean): GridCell[] => columns.map((c) => {
    const found = cells.get(c.key) ?? { text: '' };
    return { ...found, tone: found.tone ?? (muted ? 'muted' : undefined), strong: found.strong || strong };
  });

  const now = new Map<string, GridCell>();
  flows(result.first, now);
  const rows: GridRow[] = [{ key: 'now', label: 'Now', detail: 'today', cells: fill(now, false, true) }];
  for (const p of list) {
    const cells = new Map<string, GridCell>();
    const month = p.month;
    const point = month ? result.point(month) : result.point(p.year);
    flows(point, cells);
    for (const a of accounts) {
      const source = sources.get(a.id);
      if (!source) continue;
      const planned = plannedContribution(data, source, p, base);
      cells.set(`${a.id}.plan`, planned.amount === undefined ? { text: '–' }
        : planned.payPct !== undefined ? { text: cell(planned.amount), title: `${percent(planned.payPct)} of gross pay` }
        : { text: cell(planned.amount), editable: true, changed: planned.changed });
    }
    const partial = !month && point && point.months < 12;
    rows.push({
      key: periodId(p), label: periodLabel(p), kind: month ? 'sub' : undefined,
      detail: month ? (month.equals(today.monthKey) ? 'this month' : undefined) : partial ? `${point.months} months left` : point?.retired ? 'retired' : undefined,
      cells: fill(cells, !!month && month.isBefore(today.monthKey), !month && p.year < base + 3),
    });
  }
  return { columns, rows };
}
