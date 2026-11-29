// What the Income area draws and says: every income source of the scenario, year by year, with what each
// one keeps after its taxes and its share of the 401k and HSA. All of the money math is the core's
// (`Plan.grossIncome`, `LedgerData.pay`); this only lays it out along the years.

import {
  IncomeSource, MonthKey, Plan,
  type Account, type Category, type EventPlan, type LedgerData, type LedgerRecord, type LocalDate, type ProjectedAccount, type ProjectionResult,
} from '../../core/index.ts';
import { compact, dollars, percent, plural } from '../../ui/format.ts';
import type { GridCell, GridColumn, GridRow } from '../../ui/grid.tsx';
import type { CellEdit } from '../plan/CellEditor.tsx';
import { cell, periodId, periodKey, periodLabel, periodTitle, signed, type Period } from '../plan/model.ts';

/** Fills for the sources, in the order they're stored. Gold is kept for the 401k and HSA, red for "over". */
const COLORS = ['var(--c1)', 'var(--c0)', 'var(--c2)', 'var(--c5)', 'var(--c8)', 'var(--c10)', 'var(--c6)', 'var(--c9)', 'var(--c4)'];
/** The fill of the source at this place in the scenario's list. */
export const sourceColor = (index: number): string => COLORS[((index % COLORS.length) + COLORS.length) % COLORS.length]!;
export const PRETAX_COLOR = 'var(--c11)';
export const TAX_COLOR = 'var(--ink-2)';

/** One source in one year. `kept` is what's left of `gross` after `pretax` (401k and HSA) and `taxes`. */
export interface SourceYear {
  gross: number;
  /** The part of `gross` that is the yearly bonus. */
  bonus: number;
  pretax: number;
  taxes: number;
  kept: number;
  /** The part of `kept` that comes from the bonus. */
  keptBonus: number;
}

/** A source along the years of the stream. */
export interface SourceRun {
  source: IncomeSource;
  color: string;
  years: SourceYear[];
  /** The first year of the stream it pays in, as an index; -1 when it never does. */
  from: number;
  /** The last one. */
  to: number;
}

/** Everything in one year. `bank` is take-home; `savings` is what RSU vests leave after tax. */
export interface YearTotal {
  year: number;
  gross: number;
  taxes: number;
  pretax: number;
  bank: number;
  savings: number;
  retired: boolean;
}

/** A ribbon of the stream: one amount a year. */
export interface StreamLayer {
  id: string;
  /** The source it belongs to; undefined for taxes and the 401k and HSA. */
  sourceId: string | undefined;
  kind: 'pay' | 'bonus' | 'rsu' | 'pretax' | 'taxes';
  label: string;
  color: string;
  values: Float64Array;
}

export interface StreamModel {
  first: number;
  years: YearTotal[];
  runs: SourceRun[];
  /** What's kept, from the line up: each salary (then its bonus), then RSU vests. */
  kept: StreamLayer[];
  /** What leaves before the bank, from the line down: the 401k and HSA, then taxes. */
  leaves: StreamLayer[];
  /** Take-home a year once the scenario's own change to income is applied; undefined when it has none. */
  adjusted: Float64Array | undefined;
  /** The most kept and the most leaving in any one year: the scale. */
  most: { kept: number; leaves: number };
  /** The index of the retirement year, when it's on the stream. */
  retire: number | undefined;
}

export const ZERO: SourceYear = { gross: 0, bonus: 0, pretax: 0, taxes: 0, kept: 0, keptBonus: 0 };

/** The last year a source pays anything, or undefined when it's left out of the plan. */
function lastPaid(s: IncomeSource, data: LedgerData): number | undefined {
  if (!s.enabled) return undefined;
  const settings = data.resolvedSettings;
  if (s.isRSU) {
    const changed = Object.keys(s.overrides ?? {}).map((k) => Number(k.slice(0, 4))).filter(Number.isFinite);
    const last = s.grantPct === undefined ? s.startYear : Plan.lastGrantYear(s, data);
    const scheduled = last === undefined ? -Infinity : last + (s.vesting?.length ?? 0) - 1;
    return Math.max(scheduled, ...changed);
  }
  const stops = settings.retirementYearOf(s.resolvedOwner);
  const working = stops !== undefined ? stops - 1 : settings.projectionEndYear;
  return Math.min(s.endYear ?? settings.projectionEndYear, working);
}

/** The last year the stream shows: one past the last year anything is paid, and never fewer than six years. */
export function lastYear(data: LedgerData, first: number): number {
  const paid = data.incomes.map((s) => lastPaid(s, data)).filter((y): y is number => y !== undefined);
  const last = Math.max(first, ...paid);
  return Math.max(first, Math.min(data.resolvedSettings.projectionEndYear, Math.max(last + 1, first + 5)));
}

/**
 * The stream from `first` to `last`. `real` shows every year at today's prices. `scale` is the scenario's
 * own change to income (1.1 for +10%), which the projection applies to salaries on top of the sources.
 */
export function streamOf(data: LedgerData, options: { first: number; last: number; real: boolean; scale: number }): StreamModel {
  const { first, last, real, scale } = options;
  const settings = data.resolvedSettings;
  const count = Math.max(1, last - first + 1);
  const retired = (year: number): boolean => settings.retirementYear !== undefined && year >= settings.retirementYear;
  const worth = (year: number): number => (real ? 1 / Math.pow(1 + settings.inflationPct / 100, year - first) : 1);

  // Salaries first (yours, then your partner's), then RSU grants; each keeps the color of its place in the list.
  const rank = (s: IncomeSource): number => (s.isRSU ? 2 : s.resolvedOwner === 'me' ? 0 : 1);
  const ordered = data.incomes.map((source, index) => ({ source, index })).sort((a, b) => rank(a.source) - rank(b.source) || a.index - b.index);

  const runs = ordered.map(({ source: s, index }): SourceRun => {
    const years: SourceYear[] = [];
    let from = -1, to = -1;
    for (let i = 0; i < count; i++) {
      const year = first + i, k = worth(year);
      let y = ZERO;
      if (s.isRSU) {
        const gross = data.grossIncome(s, year, first) * k;
        if (gross > 0.005) {
          const taxes = gross * data.rsuTaxRate(Plan.rsuOwner(s, data), year, first);
          y = { gross, bonus: 0, pretax: 0, taxes, kept: gross - taxes, keptBonus: 0 };
        }
      } else if (s.active(year) && !settings.isRetired(s.resolvedOwner, year)) {
        let gross = 0, pretax = 0, taxes = 0;
        for (let m = 1; m <= 12; m++) {
          const pay = data.pay(new MonthKey(year, m), { baseYear: first, sources: [s] });
          gross += pay.gross;
          pretax += pay.pretax;
          taxes += pay.taxes;
        }
        if (gross > 0.005) {
          const bonus = Math.min(gross, Plan.bonus(s, year, first));
          const kept = gross - pretax - taxes;
          y = { gross: gross * k, bonus: bonus * k, pretax: pretax * k, taxes: taxes * k, kept: kept * k, keptBonus: kept * (bonus / gross) * k };
        }
      }
      if (y.gross > 0.005) {
        if (from < 0) from = i;
        to = i;
      }
      years.push(y);
    }
    return { source: s, color: sourceColor(index), years, from, to };
  });

  const totals = Array.from({ length: count }, (_, i): YearTotal => {
    const t: YearTotal = { year: first + i, gross: 0, taxes: 0, pretax: 0, bank: 0, savings: 0, retired: retired(first + i) };
    for (const r of runs) {
      const y = r.years[i]!;
      t.gross += y.gross;
      t.taxes += y.taxes;
      t.pretax += y.pretax;
      if (r.source.isRSU) t.savings += y.kept;
      else t.bank += y.kept;
    }
    return t;
  });

  const layer = (id: string, sourceId: string | undefined, kind: StreamLayer['kind'], label: string, color: string, value: (i: number) => number): StreamLayer =>
    ({ id, sourceId, kind, label, color, values: Float64Array.from({ length: count }, (_, i) => Math.max(0, value(i))) });
  const kept: StreamLayer[] = [];
  for (const r of runs) {
    const s = r.source;
    if (s.isRSU) {
      kept.push(layer(s.id, s.id, 'rsu', s.name, r.color, (i) => r.years[i]!.kept));
    } else {
      kept.push(layer(s.id, s.id, 'pay', s.name, r.color, (i) => r.years[i]!.kept - r.years[i]!.keptBonus));
      if (r.years.some((y) => y.keptBonus > 0.5)) kept.push(layer(`${s.id}.bonus`, s.id, 'bonus', `${s.name}, bonus`, r.color, (i) => r.years[i]!.keptBonus));
    }
  }
  const leaves = [
    layer('pretax', undefined, 'pretax', '401k and HSA', PRETAX_COLOR, (i) => totals[i]!.pretax),
    layer('taxes', undefined, 'taxes', 'Taxes', TAX_COLOR, (i) => totals[i]!.taxes),
  ];

  let adjusted: Float64Array | undefined;
  if (Math.abs(scale - 1) > 1e-9) {
    adjusted = Float64Array.from({ length: count }, (_, i) => {
      const year = first + i;
      const working = data.incomes.filter((i) => !i.isRSU && !settings.isRetired(i.resolvedOwner, year));
      if (!working.length) return 0;
      let net = 0;
      for (let m = 1; m <= 12; m++) net += data.pay(new MonthKey(year, m), { baseYear: first, scale, sources: working }).takeHome;
      return Math.max(0, net * worth(year));
    });
  }

  const retire = settings.retirementYear !== undefined && settings.retirementYear > first && settings.retirementYear <= last ? settings.retirementYear - first : undefined;
  return {
    first, years: totals, runs, kept, leaves, adjusted,
    most: {
      kept: Math.max(1, ...totals.map((t) => t.bank + t.savings), ...(adjusted ? Array.from(adjusted, (v, i) => v + totals[i]!.savings) : [])),
      leaves: Math.max(1, ...totals.map((t) => t.taxes + t.pretax)),
    },
    retire,
  };
}

/** The plan inputs with the incomes being tried put in place of the saved ones (and new ones added). */
export function withTried(current: LedgerData, records: readonly LedgerRecord[] | undefined): LedgerData {
  const tried = (records ?? []).filter((r): r is IncomeSource => r instanceof IncomeSource);
  if (!tried.length) return current;
  const next = current.copy();
  next.incomes = current.incomes.map((s) => tried.find((t) => t.id === s.id) ?? s);
  for (const t of tried) if (!current.incomes.some((s) => s.id === t.id)) next.incomes.push(t);
  return next;
}

/* ---------------------------------------------------------------------------------------------------- */
// Words.

/** What a source is, in a line: whose it is, how it grows, the years it runs. */
export function describe(s: IncomeSource): string {
  if (s.isRSU) {
    const schedule = (s.vesting ?? []).map((v) => v.toLocaleString('en-US', { maximumFractionDigits: 1 })).join('/');
    const grant = s.grantPct === undefined ? `RSU grant of ${compact(s.grant ?? 0)}` : `Annual RSU grants of ${percent(s.grantPct)} of base salary`;
    return [grant, schedule && `${schedule}% from ${s.startYear}`, `stock ${signed(s.growthPct)} a year`].filter(Boolean).join(', ');
  }
  const changes = Object.keys(s.overrides ?? {}).length + Object.keys(s.bonusOverrides ?? {}).length;
  return [
    s.resolvedOwner === 'partner' && "your partner's",
    s.endYear === s.startYear ? `${s.startYear} only` : `${signed(s.growthPct)} a year`,
    s.endYear === s.startYear ? undefined : s.endYear !== undefined ? `${s.startYear} to ${s.endYear}` : `from ${s.startYear}`,
    s.bonusPct !== undefined && `${percent(s.bonusPct)} of base salary as bonus`,
    changes > 0 && plural(changes, 'change'),
  ].filter(Boolean).join(', ');
}

/** The next year something about the sources changes: one starts, or one ends. */
export function nextChange(model: StreamModel): string | undefined {
  const last = model.years.length - 1;
  let best: { at: number; text: string } | undefined;
  for (const r of model.runs) {
    if (r.from < 0) continue;
    const starts = r.from > 0 ? { at: r.from, text: `${r.source.name} starts in ${model.first + r.from}` } : undefined;
    const ends = r.to < last && !model.years[r.to + 1]?.retired ? { at: r.to + 1, text: `${r.source.name} ends after ${model.first + r.to}` } : undefined;
    for (const c of [starts, ends]) if (c && (!best || c.at < best.at)) best = c;
  }
  return best?.text;
}

/* ---------------------------------------------------------------------------------------------------- */
// The kinds of source the area offers to add. Each is the same record with a different start.

export type Preset = 'job' | 'partner' | 'side' | 'once' | 'rsu';

export const PRESETS: Record<Preset, { label: string; icon: string; placeholder: string }> = {
  job: { label: 'A salary', icon: 'work', placeholder: 'My salary' },
  partner: { label: "Partner's pay", icon: 'diversity_1', placeholder: 'Partner salary' },
  side: { label: 'Side income', icon: 'storefront', placeholder: 'Freelance work' },
  once: { label: 'One-year income', icon: 'event', placeholder: 'Contract work' },
  rsu: { label: 'RSU grant', icon: 'show_chart', placeholder: 'RSUs' },
};
export const PRESET_ORDER: readonly Preset[] = ['job', 'partner', 'side', 'once', 'rsu'];

/* ---------------------------------------------------------------------------------------------------- */
// What the screens of every design work out the same way. Each of these was a step inside a desk component;
// it lives here so the laptop and phone designs draw from the same numbers.

/** A source that's left out of the plan, saved that way or only being tried. */
export interface LeftOut { id: string; name: string; trying: boolean }

/** The sources left out of the plan as the area shows it; `trying` when that isn't how it's saved. */
export function leftOut(shown: LedgerData, current: LedgerData): LeftOut[] {
  return shown.incomes.filter((s) => !s.enabled).map((s) => ({
    id: s.id, name: s.name, trying: current.incomes.find((o) => o.id === s.id)?.enabled !== s.enabled,
  }));
}

/** How a source grows, and where that takes it. */
export function grows(r: SourceRun, first: number): { head: string; sub?: string } {
  const s = r.source;
  if (s.isRSU) return { head: `stock ${signed(s.growthPct)} a year`, sub: r.from >= 0 ? `vests ${first + r.from}${r.to > r.from ? ` to ${first + r.to}` : ''}` : undefined };
  if (r.from < 0) return { head: `${signed(s.growthPct)} a year` };
  if (r.to === r.from) return { head: 'one year only' };
  return { head: `${signed(s.growthPct)} a year`, sub: `${compact(r.years[r.to]!.gross)} by ${first + r.to}` };
}

/** A source in the list: its amounts in one year, and what to say when it pays nothing then. */
export interface SourceRow { r: SourceRun; s: IncomeSource; y: SourceYear; note: string | undefined; trying: boolean }

/**
 * Every source read at one year of the stream (`at`, an index), or, with no year pointed at, this year;
 * then a source that starts later shows its first year. `saved` tells a try from what's saved.
 */
export function sourceRows(model: StreamModel, saved: IncomeSource[], at: number | null): SourceRow[] {
  const first = model.first, i = at ?? 0;
  return model.runs.map((r) => {
    const s = r.source;
    const later = at === null && r.from > 0;
    const y = r.years[later ? r.from : i] ?? ZERO;
    const note = !s.enabled ? 'left out of the plan'
      : later ? `in ${first + r.from}, its first year`
      : y.gross >= 0.5 ? undefined
      : r.from < 0 ? 'pays nothing' : i < r.from ? `starts in ${first + r.from}` : i > r.to ? `ended after ${first + r.to}` : 'nothing this year';
    return { r, s, y, note, trying: saved.find((o) => o.id === s.id)?.enabled !== s.enabled };
  });
}

/** A part of a year's gross pay: where it goes. */
export interface BriefPart { label: string; value: number; color: string; hatch?: boolean }

/** A year's gross salary split into where it goes: taxes, the 401k and HSA, the budget, and what's left. */
export function briefOf(data: LedgerData, year: number): { gross: number; left: number; parts: BriefPart[] } {
  let gross = 0, pretax = 0, taxes = 0, net = 0, budget = 0;
  const groups = data.categories.filter((c) => !c.archived);
  const lifeEvents = data.eventPlan();
  for (let m = 1; m <= 12; m++) {
    const month = new MonthKey(year, m), pay = data.pay(month, { baseYear: year });
    gross += pay.gross;
    pretax += pay.pretax;
    taxes += pay.taxes;
    net += pay.takeHome;
    for (const c of groups) budget += data.categoryBudget(c, month, year);
    const added = lifeEvents.totals(month);
    budget += added.loans + added.costs;
  }
  for (const a of data.liveAccounts) if (a.kind !== 'property' && !a.isPayroll) budget += data.contribution(a, year, year);
  const left = net - budget;
  const parts: BriefPart[] = [
    { label: 'Taxes', value: taxes, color: TAX_COLOR }, { label: '401k and HSA, before tax', value: pretax, color: PRETAX_COLOR },
    { label: left < 0 ? 'Budget, as far as take-home goes' : 'Budget', value: Math.min(budget, net), color: 'var(--c5)' },
    { label: 'Left over', value: Math.max(0, left), color: 'var(--c1)', hatch: true },
  ];
  return { gross, left, parts: parts.filter((p) => p.value > 0.5) };
}

/* ---------------------------------------------------------------------------------------------------- */
// Income by period.

/** What the figures of every period are worked out from. */
export interface PeriodContext {
  data: LedgerData;
  result: ProjectionResult;
  today: LocalDate;
  base: number;
  /** The sources included in the plan: salaries, then RSU grants. */
  sources: IncomeSource[];
  salaries: IncomeSource[];
  grants: IncomeSource[];
  retirement: ProjectedAccount[];
  hsa: ProjectedAccount[];
  /** Cash and investments: the other savings a year can draw on. */
  other: ProjectedAccount[];
  /** Whether any account is paid into from pay, before tax. */
  payroll: boolean;
  groups: Category[];
  lifeEvents: EventPlan;
  /** Accounts paid into from the bank: a budget line. The 401k and HSA come out before tax (shown, not budgeted). */
  saving: Account[];
}

export function periodContext(data: LedgerData, result: ProjectionResult, sources: IncomeSource[], today: LocalDate): PeriodContext {
  return {
    data, result, today, base: today.year, sources,
    salaries: sources.filter((i) => !i.isRSU), grants: sources.filter((i) => i.isRSU),
    // Withdrawals first, so how the later years are funded shows without scrolling past the pay columns.
    retirement: result.accounts.filter((a) => a.kind === 'retirement'), hsa: result.accounts.filter((a) => a.kind === 'hsa'),
    other: result.accounts.filter((a) => a.bucket === 'cash' || a.bucket === 'invested'),
    payroll: data.liveAccounts.some((a) => a.isPayroll),
    groups: data.categories.filter((c) => !c.archived), lifeEvents: data.eventPlan(today.monthKey),
    saving: data.liveAccounts.filter((a) => a.kind !== 'property' && !a.isPayroll),
  };
}

/** One amount of pay in a period: a salary, a bonus or a vest. `amount` undefined is a dash (retired). */
export interface PayAmount { key: string; source: IncomeSource; bonus: boolean; amount: number | undefined; changed: boolean; editable: boolean }

/** A period of the income table, worked out. */
export interface PeriodFigures {
  period: Period;
  /** The plan has retired by then. */
  gone: boolean;
  /** A month already behind today. */
  past: boolean;
  /** What the plan draws from savings; undefined for a period the projection doesn't reach. */
  withdrawn: { all: number; retirement: number; hsa: number; other: number } | undefined;
  /** Each source's pay, keyed like the table's columns: the source's id, and `<id>.bonus`. */
  pay: PayAmount[];
  pretax: number;
  net: number;
  budget: number;
  /** RSU vests after tax, which go to savings. */
  rsu: number;
}

export function periodFigures(ctx: PeriodContext, p: Period): PeriodFigures {
  const { data, result, today, base, groups, lifeEvents, saving } = ctx;
  const s = data.resolvedSettings;
  // What life events add to spending in a month: loans always, running costs unless a flat retirement amount
  // stands in for the budget.
  const added = (m: MonthKey, gone: boolean): number => {
    const t = lifeEvents.totals(m);
    return t.loans + (gone ? 0 : t.costs);
  };
  const year = p.year, month = p.month;
  const gone = s.retirementYear !== undefined && year >= s.retirementYear;
  const past = !!month && month.isBefore(today.monthKey);
  const point = month ? result.point(month) : result.point(year);
  const withdrawn = point ? {
    all: point.withdrawn, retirement: point.withdrawnFrom(ctx.retirement), hsa: point.withdrawnFrom(ctx.hsa), other: point.withdrawnFrom(ctx.other),
  } : undefined;
  let vested = 0, kept = 0, budget = 0;
  const key = periodKey(p);
  const pay: PayAmount[] = [];
  for (const i of ctx.grants) {
    const v = month ? data.grossIncome(i, month, base) : Plan.vest(i, year, base, data);
    vested += v;
    kept += v * (1 - data.rsuTaxRate(Plan.rsuOwner(i, data), month ?? year, base));
    pay.push({ key: i.id, source: i, bonus: false, amount: v, changed: i.overrides?.[key] != null, editable: true });
  }
  // Each person's pay stops in their own retirement year (the partner's follows yours unless set).
  const working = ctx.salaries.filter((i) => !s.isRetired(i.resolvedOwner, year));
  for (const i of ctx.salaries) {
    const out = !working.includes(i);
    const live = !out && i.active(year);
    if (month) {
      pay.push({ key: i.id, source: i, bonus: false, amount: out ? 0 : data.grossIncome(i, month, base), changed: i.overrides?.[key] != null, editable: live });
    } else {
      pay.push({ key: i.id, source: i, bonus: false, amount: out ? undefined : Plan.salary(i, year, base), changed: i.overrides?.[key] != null, editable: live });
      pay.push({ key: `${i.id}.bonus`, source: i, bonus: true, amount: out ? undefined : Plan.bonus(i, year, base), changed: i.bonusOverrides?.[key] != null, editable: live });
    }
  }
  // The budget carries on in retirement, unless a flat retirement amount is set in its place.
  const flat = gone && s.retirementSpendMonthly !== undefined;
  const months = flat ? [] : month ? [month] : Array.from({ length: 12 }, (_, m) => new MonthKey(year, m + 1));
  const paid = !working.length ? [] : month ? [month] : Array.from({ length: 12 }, (_, m) => new MonthKey(year, m + 1));
  if (month) {
    if (flat) budget += s.retirementSpendMonthly! * Math.pow(1 + s.inflationPct / 100, year - base);
    else for (const c of groups) budget += data.categoryBudget(c, month, base);
    budget += added(month, flat);
    if (!gone) for (const a of saving) budget += data.contribution(a, month, base);
  } else if (flat) {
    budget = s.retirementSpendMonthly! * 12 * Math.pow(1 + s.inflationPct / 100, year - base);
    for (let m = 1; m <= 12; m++) budget += added(new MonthKey(year, m), true);
  } else {
    for (const m of months) for (const c of groups) budget += data.categoryBudget(c, m, base);
    for (const m of months) budget += added(m, false);
    if (!gone) for (const a of saving) budget += data.contribution(a, year, base);
  }
  let net = 0, pretax = 0;
  for (const m of paid) {
    const one = data.pay(m, { baseYear: base, sources: working });
    net += one.takeHome;
    pretax += one.pretax;
  }
  return { period: p, gone, past, withdrawn, pay, pretax, net, budget, rsu: kept };
}

/**
 * Changing one amount of pay in one period: what it holds now, what the plan would use, and how it's saved.
 * The change goes onto the source as it's saved (`saved`), so a source that's only being tried stays a try.
 */
export function payEdit(data: LedgerData, source: IncomeSource, period: Period, bonus: boolean, base: number, saved: IncomeSource[], save: (source: IncomeSource) => void): CellEdit {
  const key = periodKey(period);
  const cleared = source.copy({ overrides: Plan.set(source.overrides, key, undefined), bonusOverrides: Plan.set(source.bonusOverrides, key, undefined) });
  let value: number, planned: number, note: string, changed: boolean;
  if (period.month) {
    value = Plan.grossIncome(source, period.month, base, data);
    planned = Plan.grossIncome(cleared, period.month, base, data);
    note = `Total gross pay in ${periodTitle(period)} only.`;
    changed = source.overrides?.[key] != null;
  } else if (source.isRSU) {
    value = Plan.vest(source, period.year, base, data);
    planned = Plan.vest(cleared, period.year, base, data);
    note = `The value vesting in ${period.year} only.`;
    changed = source.overrides?.[key] != null;
  } else if (bonus) {
    value = Plan.bonus(source, period.year, base);
    planned = Plan.bonus(cleared, period.year, base);
    note = `${source.name}'s bonus for ${period.year} only.`;
    changed = source.bonusOverrides?.[key] != null;
  } else {
    value = Plan.salary(source, period.year, base);
    planned = Plan.salary(cleared, period.year, base);
    note = `Yearly salary from ${period.year} on, growing ${percent(source.growthPct)} a year.`;
    changed = source.overrides?.[key] != null;
  }
  const record = saved.find((i) => i.id === source.id) ?? source;
  return {
    title: `${source.name}${bonus ? ' bonus' : ''}, ${periodTitle(period)}`, note, value, planned, changed,
    onSave: (v) => save(bonus
      ? record.copy({ bonusOverrides: Plan.set(record.bonusOverrides, key, v) })
      : record.copy({ overrides: Plan.set(record.overrides, key, v) })),
  };
}

/** A column's source name, cut to fit its header. */
const shortName = (name: string): string => (name.length > 26 ? `${name.slice(0, 25).trimEnd()}…` : name);

/**
 * Income by period as a table: periods down the rows; withdrawals, each source's pay, what's taken before it
 * reaches the bank, take-home and the budget across. One assembly for every design that shows it.
 */
export function incomeTable(data: LedgerData, result: ProjectionResult, sources: IncomeSource[], list: Period[], today: LocalDate): { columns: GridColumn[]; rows: GridRow[] } {
  const base = today.year;
  const ctx = periodContext(data, result, sources, today);
  const { grants, retirement, hsa, payroll } = ctx;

  const columns: GridColumn[] = [{ key: 'withdrawn', label: 'Withdrawn', sub: 'in all' }];
  if (retirement.length) columns.push({ key: 'withdrawn.401k', label: 'Withdrawn', sub: 'from 401k' });
  if (hsa.length) columns.push({ key: 'withdrawn.hsa', label: 'Withdrawn', sub: 'from HSA' });
  columns.push({ key: 'withdrawn.other', label: 'Withdrawn', sub: 'other savings' });
  sources.forEach((i, n) => {
    columns.push({ key: i.id, label: shortName(i.name), sub: i.isRSU ? 'vesting' : 'salary', divide: n === 0 });
    if (!i.isRSU) columns.push({ key: `${i.id}.bonus`, label: shortName(i.name), sub: 'bonus' });
  });
  if (payroll) columns.push({ key: 'pretax', label: '401k and HSA', sub: 'before tax', divide: true });
  columns.push({ key: 'net', label: 'Take-home', divide: !payroll }, { key: 'budget', label: 'Budget', sub: 'after tax' }, { key: 'left', label: 'Left over' });
  if (grants.length) columns.push({ key: 'rsu', label: 'RSUs', sub: 'to savings' });

  const rows = list.map((p): GridRow => {
    const cells = new Map<string, GridCell>();
    const f = periodFigures(ctx, p);
    const year = p.year, month = p.month;
    if (f.withdrawn) {
      cells.set('withdrawn', { text: dollars(f.withdrawn.all) });
      cells.set('withdrawn.401k', { text: dollars(f.withdrawn.retirement) });
      cells.set('withdrawn.hsa', { text: dollars(f.withdrawn.hsa) });
      cells.set('withdrawn.other', { text: dollars(f.withdrawn.other) });
    }
    for (const c of f.pay) cells.set(c.key, { text: c.amount === undefined ? '–' : cell(c.amount), changed: c.changed, editable: c.editable });
    cells.set('pretax', { text: cell(f.pretax) });
    cells.set('net', { text: cell(f.net), strong: true });
    cells.set('budget', { text: cell(f.budget) });
    cells.set('left', { text: dollars(f.net - f.budget), tone: f.net - f.budget < -0.5 ? 'neg' : undefined, strong: true });
    cells.set('rsu', { text: cell(f.rsu) });
    const monthly = year < base + 3;
    return {
      key: periodId(p), label: periodLabel(p), kind: month ? 'sub' : undefined,
      detail: month ? (month.equals(today.monthKey) ? 'this month' : undefined) : f.gone ? 'retired' : year === base ? 'this year' : undefined,
      cells: columns.map((c) => {
        const found = cells.get(c.key) ?? { text: '' };
        return { ...found, tone: found.tone ?? (f.past ? 'muted' : undefined), strong: found.strong || (!month && monthly) };
      }),
    };
  });
  return { columns, rows };
}
