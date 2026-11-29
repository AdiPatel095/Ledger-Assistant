// The portfolio worked out once from the server's state: every security you own (SPYG opened up into what
// it holds), the sectors and bets they fall into, and what research says each becomes by the end of 2030.
// Money math that the server owns (weights, allocation, beta, targets, entry prices) is read, not redone.

import {
  AccountKind, InvestmentChange,
  type Account, type InvestmentAllocation, type InvestmentBeta, type InvestmentDigest, type InvestmentEntryBasis,
  type InvestmentFundLookThrough, type InvestmentOutcome, type InvestmentPortfolioAnalytics, type InvestmentPosition,
  type InvestmentPastRun, type InvestmentReport, type InvestmentState, type InvestmentTrigger, type InvestmentValuationCase,
} from '../../core/index.ts';
import { compact, money, percent, share } from '../../ui/format.ts';

/** One thing the account holds: a security (directly, inside SPYG, or both), or a balance that isn't one. */
export interface Holding {
  /** The ticker. A balance that isn't a security (cash, what the broker's total doesn't account for) carries "~" and the allocation's id. */
  symbol: string;
  name: string;
  /** Held directly, and inside SPYG. */
  direct: number;
  fund: number;
  value: number;
  /** Its share of the allocation. */
  weight: number;
  sector: string;
  bet: string;
  /** The bet's color (a fill): the same wherever the security shows. */
  color: string;
  /** False for cash and other balances. */
  security: boolean;
  position?: InvestmentPosition;
  report?: InvestmentReport;
  beta?: InvestmentBeta;
  price?: number;
  /** The 2030 cases as multiples of today's price. */
  bear?: number;
  base?: number;
  bull?: number;
  stale: boolean;
}

/** Everything in one sector or one bet. */
export interface Group {
  key: string;
  label: string;
  color: string;
  value: number;
  weight: number;
  direct: number;
  fund: number;
  /** Largest first. */
  members: Holding[];
  /** Value-weighted beta of the members that have a history, and how much of the group that covers. */
  beta?: number;
  betaCoverage?: number;
  /** A real sector or bet, rather than "unassigned", cash or a remainder. */
  named: boolean;
}

/** Today against the three 2030 cases, in the same unit (dollars held, or a share price). */
export interface Outlook {
  today: number;
  /** The part of `today` that has research behind it. */
  covered: number;
  bear: number;
  base: number;
  bull: number;
}

export interface Book {
  holdings: Holding[];
  bySymbol: Map<string, Holding>;
  /** The broker's own positions, by ticker (SPYG is one of these, though the holdings open it up). */
  positions: Map<string, InvestmentPosition>;
  sectors: Group[];
  bets: Group[];
  /** What weights are measured against. */
  total: number;
  /** The securities as a whole; what has no research is carried at today's value in every case. */
  outlook: Outlook;
  /** Years left until the end of the target date. */
  years: number;
  fund?: InvestmentFundLookThrough;
  stale: boolean;
}

const NEUTRAL = 'var(--inv-neutral)';
const YEAR_MS = 365.25 * 86_400_000;

/** Years from now to the end of the research horizon (the end of December 31, Eastern). */
export function yearsLeft(targetDate: string, at = Date.now()): number {
  const end = Date.parse(`${targetDate}T23:59:59.999-05:00`) + 1;
  return Number.isFinite(end) ? (end - at) / YEAR_MS : 0;
}

/** Yearly growth that takes `multiple` of today's price to the target date. */
export function perYear(multiple: number | undefined, years: number): number | undefined {
  if (!multiple || multiple <= 0 || years <= 0.05) return undefined;
  return Math.pow(multiple, 1 / years) - 1;
}

const titled = (name: string) => name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

function group(key: string, label: string, color: string, members: Holding[], total: number, bucket: InvestmentAllocation | undefined): Group {
  const sorted = [...members].sort((a, b) => b.value - a.value);
  const value = sorted.reduce((n, h) => n + h.value, 0);
  return {
    key, label, color, value, members: sorted,
    weight: bucket?.weight ?? (total > 0 ? value / total : 0),
    direct: sorted.reduce((n, h) => n + h.direct, 0), fund: sorted.reduce((n, h) => n + h.fund, 0),
    beta: bucket?.coveredBeta, betaCoverage: bucket?.betaCoverage,
    named: bucket ? /^(sector|bet):/.test(bucket.id) || bucket.id === 'funds' || bucket.id === 'crypto' : sorted.some((h) => h.security),
  };
}

export function book(state: InvestmentState): Book {
  const portfolio = state.portfolio;
  const analytics = portfolio?.analytics;
  const fund = analytics?.lookThrough;
  const reports = new Map(state.reports.map((r) => [r.symbol, r]));
  const positions = new Map((portfolio?.positions ?? []).map((p) => [p.symbol, p]));
  const years = yearsLeft(state.targetDate);

  // The server's allocation says which sector and which bet each ticker counts under.
  const sectorOf = new Map<string, InvestmentAllocation>(), betOf = new Map<string, InvestmentAllocation>();
  for (const b of analytics?.sectors ?? []) for (const s of b.symbols) sectorOf.set(s, b);
  for (const b of analytics?.bets ?? []) for (const s of b.symbols) betOf.set(s, b);

  // Bets take the twelve colors in alphabetical order, so a bet keeps its color whatever its size.
  const named = [...new Set((analytics?.bets ?? []).filter((b) => b.id.startsWith('bet:')).map((b) => b.label))];
  if (!analytics) for (const p of positions.values()) if (p.bet && !named.includes(p.bet.label)) named.push(p.bet.label);
  named.sort((a, b) => a.localeCompare(b, 'en-US', { sensitivity: 'base' }));
  const colorOf = (bet: string) => {
    const i = named.indexOf(bet);
    return i >= 0 && i < 12 ? `var(--c${i})` : NEUTRAL;
  };

  const holdings: Holding[] = [];
  const add = (symbol: string, name: string | undefined, direct: number, fundValue: number, weight: number | undefined, beta: InvestmentBeta | undefined, sector?: string, bet?: string) => {
    const p = positions.get(symbol), r = reports.get(symbol);
    const price = p?.price ?? r?.currentPrice;
    const targets = r?.baseTarget && price && price > 0 ? r : undefined;
    const betLabel = betOf.get(symbol)?.label ?? bet ?? p?.bet?.label ?? 'Unassigned bet';
    holdings.push({
      symbol, direct, fund: fundValue, value: direct + fundValue, weight: weight ?? 0, security: true, position: p, report: r, price,
      name: r?.name ?? (p && p.name !== symbol ? p.name : name && name !== symbol ? titled(name) : symbol),
      sector: sectorOf.get(symbol)?.label ?? sector ?? p?.profile?.sector ?? 'Sector unavailable',
      bet: betLabel, color: colorOf(betLabel), beta: beta ?? p?.beta,
      bear: targets ? (targets.bearTarget ?? targets.baseTarget!) / price! : undefined,
      base: targets ? targets.baseTarget! / price! : undefined,
      bull: targets ? (targets.bullTarget ?? targets.baseTarget!) / price! : undefined,
      stale: !!r?.isStale,
    });
  };
  if (fund?.exposures.length) {
    for (const e of fund.exposures) add(e.symbol, e.name, e.directValue, e.fundValue, e.weight, e.beta, e.sector, e.bet);
    // A fund whose holdings couldn't be read stays whole, as itself.
    for (const p of positions.values()) if (p.value != null && !holdings.some((h) => h.symbol === p.symbol) && (p.symbol !== fund.symbol || fund.status === 'unavailable')) add(p.symbol, p.name, p.value, 0, undefined, p.beta);
  } else {
    for (const p of positions.values()) if (p.value != null) add(p.symbol, p.name, p.value, 0, undefined, p.beta);
  }
  // Cash, and what the broker's total holds that no position explains: part of the account, not securities.
  for (const b of analytics?.sectors ?? []) {
    if (b.symbols.length || b.value < 0.5) continue;
    holdings.push({ symbol: `~${b.id}`, name: b.label, direct: b.value, fund: 0, value: b.value, weight: b.weight, sector: b.label, bet: b.label, color: NEUTRAL, security: false, stale: false });
  }
  if (!analytics && portfolio?.cash != null && portfolio.cash >= 0.5) {
    holdings.push({ symbol: '~cash', name: 'Cash', direct: portfolio.cash, fund: 0, value: portfolio.cash, weight: 0, sector: 'Cash', bet: 'Cash', color: NEUTRAL, security: false, stale: false });
  }
  const live = holdings.filter((h) => h.value > 0.005).sort((a, b) => b.value - a.value);
  const total = analytics?.denominator && analytics.denominator > 0 ? analytics.denominator : live.reduce((n, h) => n + h.value, 0);
  for (const h of live) if (!h.weight && total > 0) h.weight = h.value / total;

  const cut = (label: (h: Holding) => string, buckets: InvestmentAllocation[] | undefined, color: (label: string) => string): Group[] => {
    const by = new Map<string, Holding[]>();
    for (const h of live) by.set(label(h), [...(by.get(label(h)) ?? []), h]);
    return [...by].map(([name, members]) => group(name, name, color(name), members, total, buckets?.find((b) => b.label === name))).sort((a, b) => b.value - a.value);
  };

  const outlook: Outlook = { today: 0, covered: 0, bear: 0, base: 0, bull: 0 };
  let stale = false;
  for (const h of live) {
    if (!h.security) continue;
    outlook.today += h.value;
    const known = h.base != null;
    if (known) outlook.covered += h.value;
    outlook.bear += h.value * (known ? h.bear! : 1);
    outlook.base += h.value * (known ? h.base! : 1);
    outlook.bull += h.value * (known ? h.bull! : 1);
    if (known && h.stale) stale = true;
  }

  return {
    holdings: live, bySymbol: new Map(live.map((h) => [h.symbol, h])), positions, total, outlook, years, fund, stale,
    sectors: cut((h) => h.sector, analytics?.sectors, () => 'var(--accent)'),
    bets: cut((h) => h.bet, analytics?.bets, colorOf),
  };
}

/**
 * The holdings as every design lists them, security by security, straight from the server's look-through:
 * each company held directly at its whole value (direct plus its part of SPYG), largest first; then the rest
 * of the fund, the companies held only inside it; then cash and what no position explains.
 */
export function securityRows(book: Book, focus: string | null = null): { own: Holding[]; rest: Holding[]; other: Holding[] } {
  const pool = focus ? book.holdings.filter((h) => h.bet === focus) : book.holdings;
  return {
    own: pool.filter((h) => h.security && h.direct > 0.005).sort((a, b) => b.value - a.value),
    rest: pool.filter((h) => h.security && h.direct <= 0.005),
    other: pool.filter((h) => !h.security),
  };
}

/** A group's outlook, measured on the part of it that has research (the rest isn't guessed at). */
export function outlookOf(members: Holding[]): Outlook {
  const out: Outlook = { today: 0, covered: 0, bear: 0, base: 0, bull: 0 };
  for (const h of members) {
    out.today += h.value;
    if (h.base == null) continue;
    out.covered += h.value;
    out.bear += h.value * h.bear!;
    out.base += h.value * h.base;
    out.bull += h.value * h.bull!;
  }
  return out;
}

/** A looked-through fund as one holding: its shares, its own beta; its companies are counted one by one elsewhere. */
export function fundHolding(p: InvestmentPosition, book: Book): Holding {
  return {
    symbol: p.symbol, name: p.name, direct: p.value ?? 0, fund: 0, value: p.value ?? 0, weight: book.total > 0 ? (p.value ?? 0) / book.total : 0,
    sector: 'A fund', bet: p.bet?.label ?? 'Core funds', color: 'var(--inv-neutral)', security: true, position: p, beta: p.beta, price: p.price, stale: false,
  };
}

/** Each bet as it stands and at its base case; what has no research is carried at today's value. */
export interface BetOutlook {
  group: Group;
  now: number;
  base: number;
  /** Some of it has research behind it. */
  known: boolean;
  yearly: number | undefined;
}

export function betOutlooks(book: Book): BetOutlook[] {
  return book.bets.filter((g) => g.members.some((h) => h.security)).map((g) => {
    const o = outlookOf(g.members.filter((h) => h.security));
    return { group: g, now: o.today, base: o.base + o.today - o.covered, known: o.covered > 0.005, yearly: o.covered > 0.005 ? perYear(o.base / o.covered, book.years) : undefined };
  });
}

/** How far a holding has moved with the market, in bands; `tone` is a fill. */
export const BETA_BANDS: Record<string, { label: string; tone: string }> = {
  negative: { label: 'Against the market, below 0', tone: 'var(--c7)' },
  below: { label: 'Lower, 0 to 0.8', tone: 'color-mix(in oklch, var(--accent) 34%, transparent)' },
  market: { label: 'Market-like, 0.8 to 1.2', tone: 'color-mix(in oklch, var(--accent) 56%, transparent)' },
  elevated: { label: 'Elevated, 1.2 to 1.5', tone: 'color-mix(in oklch, var(--accent) 78%, transparent)' },
  high: { label: 'High, 1.5 and up', tone: 'var(--accent)' },
};
const BAND_ORDER = ['negative', 'below', 'market', 'elevated', 'high'];

/** The allocation's beta bands from least to most sensitive, the ones that aren't a band (cash, remainders) last. */
export function betaBands(a: InvestmentPortfolioAnalytics): InvestmentAllocation[] {
  return [...a.betaBands].sort((x, y) => (BAND_ORDER.indexOf(x.id) + 99) % 99 - (BAND_ORDER.indexOf(y.id) + 99) % 99);
}

/** The company an address inside the area names: /investments/acme is "ACME". */
export function symbolOf(rest: string[]): string | null {
  try {
    return rest[0] ? decodeURIComponent(rest[0]).toUpperCase() : null;
  } catch {
    return null;
  }
}

/** Bets already in use, to pick from when a holding's bet is changed. */
export function betNames(state: InvestmentState | undefined): string[] {
  return [...new Set((state?.portfolio?.positions ?? []).flatMap((p) => (p.bet ? [p.bet.label] : [])))].sort();
}

/**
 * Which of the plan's accounts stands for the brokerage account: the one that follows it (its balance is set
 * from the account value by the server), or else the one that could.
 */
export function planAccount(accounts: Account[]): { follower?: Account; candidate?: Account } {
  const live = accounts.filter((a) => !a.archived);
  const follower = live.find((a) => a.follows === 'robinhood');
  if (follower) return { follower };
  return { candidate: live.find((a) => a.kind === 'brokerage') ?? live.find((a) => AccountKind.bucket(a.kind) === 'invested') };
}

export const entryCagr = (report: InvestmentReport | undefined): number | undefined =>
  report?.entryCagr ?? (report?.entryBasis === 'weighted' ? undefined : report?.impliedCagr);

type Entry = Pick<InvestmentReport, 'entryBasis' | 'entryValue' | 'weightedValue' | 'baseTarget'>;

export function entryValue(target: Entry | undefined): number | undefined {
  if (target?.entryBasis === 'weighted') return target.entryValue ?? target.weightedValue;
  return target?.entryValue ?? target?.baseTarget;
}

export function entryAside(target: Entry | undefined, format = money): string | undefined {
  if (target?.entryBasis === 'weighted') return target.baseTarget == null ? undefined : `base ${format(target.baseTarget)}`;
  return target?.weightedValue == null ? undefined : `${entryLabel('weighted')} ${format(target.weightedValue)}`;
}

export function entryDetail(report: InvestmentReport, format = money): string | undefined {
  if (report.entryBasis !== 'weighted') return targetChangeDetail(report, format);
  const { previousEntryValue, entryChangePct } = report;
  if (report.review?.outcome === 'revised' && previousEntryValue != null && entryChangePct != null && Math.abs(entryChangePct) >= 0.05) {
    return `${rate(entryChangePct / 100, 1)} from ${format(previousEntryValue)}`;
  }
  return entryAside(report, format);
}

/** Research in the order it's read: the highest return to the entry value first, or as the server lists it (A to Z). */
export function researchOrder(reports: InvestmentReport[], order: 'room' | 'name'): InvestmentReport[] {
  const list = [...reports];
  if (order === 'room') list.sort((a, b) => (entryCagr(b) ?? -9) - (entryCagr(a) ?? -9) || a.symbol.localeCompare(b.symbol));
  return list;
}

const ENTRY_SPAN = Math.log(2);
/** Where a price sits on the entry lane, as a multiple of today's price: half at the left, double at the right, today in the middle. */
export const entryAt = (multiple: number): number => (Math.log(Math.min(2, Math.max(0.5, multiple))) + ENTRY_SPAN) / (2 * ENTRY_SPAN);

/** How today's price sits against the prices that buy 15% and 20% a year. */
export function entryVerdict(report: InvestmentReport, price: number | undefined): { tone: 'pos' | undefined; text: string } | undefined {
  const buy15 = report.buyAt15, buy20 = report.buyAt20;
  if (price == null || buy15 == null || buy20 == null) return undefined;
  if (price <= buy20) return { tone: 'pos', text: `Today's price is below the 20% price by ${share(1 - price / buy20)}.` };
  if (price <= buy15) return { tone: 'pos', text: "Today's price is inside the range that buys 15 to 20% a year." };
  return { tone: undefined, text: `Today's price is ${share(price / buy15 - 1)} above the price that buys 15% a year.` };
}

/** How a valuation method names its metric and its multiple. */
export const METHOD: Record<string, { metric: string; multiple: string; name: string }> = {
  pe: { metric: '2030 net income', multiple: 'P/E', name: 'price to earnings' },
  evEbitda: { metric: '2030 EBITDA', multiple: 'EV/EBITDA', name: 'enterprise value to EBITDA' },
  evFcf: { metric: '2030 free cash flow', multiple: 'EV/FCF', name: 'enterprise value to free cash flow' },
};
export const SOURCE_KIND: Record<string, string> = { filing: 'Filing', ir: 'Investor relations', news: 'News', market: 'Market data' };

export function valuationRows(report: InvestmentReport) {
  const { valuation, weights } = report;
  const targets = { bear: report.bearTarget, base: report.baseTarget, bull: report.bullTarget };
  return (['bear', 'base', 'bull'] as const).map((key) => ({
    key, label: CASE_LABEL[key], value: valuation[key], weight: weights?.[key] ?? valuation[key]?.probabilityPct,
    target: targets[key],
  }));
}

const CASE_LABEL = { bear: 'Bear', base: 'Base', bull: 'Bull' } as const;
const signedCompact = (value: number): string => compact(value).replace('-', '−');

export const EXIT_RATE = 'Exit rate';
export const WITH_DIVIDENDS = 'With dividends';

export const exitRateWords = (pct: number): string => share(pct / 100, 1);

export function isMethod3(report: InvestmentReport): boolean {
  const { valuation, exitRatePct, forecastPath, provenance } = report;
  return provenance?.method === 3 || exitRatePct != null || forecastPath != null ||
    [valuation.bear, valuation.base, valuation.bull].some((value) => value?.exit != null);
}

export function totalReturnWords(totalReturn: number | undefined): string | undefined {
  return totalReturn == null ? undefined : `${rate(totalReturn, 1)} a year`;
}

export function underwriteWords(asOf: string | undefined): string | undefined {
  const written = reviewDay(asOf);
  return written && `written ${written}`;
}

export function valuationLines(report: InvestmentReport): { label: string; value: string; sub?: string }[] {
  const { exitRatePct, costOfEquityPct, tier, rateSensitivity, totalReturn, valueToday, netCashOutside } = report;
  const latest = report.sinceReview?.yield10y?.latestPct;
  const discount = latest != null && costOfEquityPct != null && exitRatePct != null
    ? latest + costOfEquityPct - exitRatePct : undefined;
  const lines: ReturnType<typeof valuationLines> = [];
  if (exitRatePct != null) lines.push({ label: EXIT_RATE, value: exitRateWords(exitRatePct) });
  if (costOfEquityPct != null) {
    lines.push({ label: 'Cost of equity', value: exitRateWords(costOfEquityPct), sub: tier == null ? undefined : `tier ${tier}` });
  }
  if (rateSensitivity) {
    const { lowerPct, lowerValue, higherPct, higherValue } = rateSensitivity;
    for (const [pct, value] of [[lowerPct, lowerValue], [higherPct, higherValue]]) {
      if (pct != null && value != null) lines.push({ label: `At ${exitRateWords(pct)}`, value: money(value) });
    }
  }
  const withDividends = totalReturnWords(totalReturn);
  if (withDividends != null) lines.push({ label: WITH_DIVIDENDS, value: withDividends });
  if (valueToday != null) {
    lines.push({ label: 'Value today', value: money(valueToday), sub: discount == null ? undefined : `at ${exitRateWords(discount)}` });
  }
  if (netCashOutside != null && netCashOutside !== 0) {
    lines.push({ label: '2030 net cash outside the value', value: `${money(netCashOutside).replace('-', '−')} a share` });
  }
  return lines;
}

export function caseExitGrowth({ growth2031Pct, fadeYears, longRunGrowthPct }: NonNullable<InvestmentValuationCase['exit']>): string | undefined {
  return growth2031Pct != null && fadeYears != null && longRunGrowthPct != null
    ? `${percent(growth2031Pct)} growth in 2031 fading ${fadeYears} years to ${percent(longRunGrowthPct)}` : undefined;
}

export function floorParts(value: InvestmentValuationCase): { metric: string; multiple: string; debt: string } {
  return {
    metric: value.netCash2030 == null ? '–' : `Net cash ${signedCompact(value.netCash2030)}`,
    multiple: 'floor',
    debt: value.residual == null ? '–' : `residual ${signedCompact(value.residual)}`,
  };
}

export function triggerName(trigger: InvestmentTrigger): string {
  const { metric, comparator, threshold, unit, byDate } = trigger;
  if (comparator === 'happens' || threshold == null) return `${metric} by ${day(byDate)}`;
  const sign = { '>': '>', '>=': '≥', '<': '<', '<=': '≤' }[comparator];
  const value = unit === 'USD' ? signedCompact(threshold)
    : unit === 'USD billions' ? `$${threshold.toLocaleString('en-US')}B`
    : unit === 'USD millions' ? `$${threshold.toLocaleString('en-US')}M`
    : `${threshold.toLocaleString('en-US')}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
  return `${metric} ${sign} ${value} by ${day(byDate)}`;
}

/** 23,500,000,000 is "23.5B" */
export function count(n: number): string {
  const a = Math.abs(n);
  const cut = (d: number) => (n / d).toLocaleString('en-US', { maximumFractionDigits: 2 });
  return a >= 1e9 ? `${cut(1e9)}B` : a >= 1e6 ? `${cut(1e6)}M` : a >= 1e3 ? `${cut(1e3)}K` : cut(1);
}

export type ForecastValueKind = 'money' | 'shares' | 'percent';

const forecastNumber = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Use the largest magnitude to choose a row scale and show exact monetary zeros as $0. */
export function formatForecastRow(values: readonly (number | undefined)[], kind: ForecastValueKind = 'money'): string[] {
  if (kind === 'percent') return values.map((value) => value == null ? '–' : share(value, 1).replace('-', '−'));

  const largest = values.reduce<number>((max, value) => Math.max(max, Math.abs(value ?? 0)), 0);
  const [scale, unit] = largest >= 1e9 ? [1e9, 'B'] : [1e6, 'M'];
  const currency = kind === 'money' ? '$' : '';
  return values.map((value) => {
    if (value == null) return '–';
    if (kind === 'money' && value === 0) return '$0';
    const sign = value < 0 ? '−' : '';
    return `${sign}${currency}${forecastNumber.format(Math.abs(value) / scale)}${unit}`;
  });
}

// --- Words ------------------------------------------------------------------------------------------------

const NY = 'America/New_York';
const reviewDayFormat = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric' });

/** A short Eastern date. A source's date-only string already names its calendar day. */
export function reviewDay(date: string | undefined): string | undefined {
  if (!date) return undefined;
  const at = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T12:00:00Z` : date);
  return Number.isFinite(at) ? reviewDayFormat.format(at) : undefined;
}

/** A server time in the household's own time: "Nov 10, 3:51 PM EST" (the year only when it isn't this one). */
export function stamp(iso: string | undefined, options: { weekday?: boolean; seconds?: boolean; timeOnly?: boolean } = {}): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return iso ?? '';
  const year = (d: number) => new Intl.DateTimeFormat('en-US', { timeZone: NY, year: 'numeric' }).format(d);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: NY, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    month: options.timeOnly ? undefined : 'short', day: options.timeOnly ? undefined : 'numeric',
    weekday: options.weekday ? 'short' : undefined, second: options.seconds ? '2-digit' : undefined,
    year: options.timeOnly || year(at) === year(Date.now()) ? undefined : 'numeric',
  }).format(at);
}

/** A calendar date as the server wrote it ("2026-11-09"): "Nov 9, 2026". It names a day, not a moment. */
export function day(date: string | undefined): string {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return date ?? '';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(Date.UTC(+m[1], +m[2] - 1, +m[3]));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CLOCK = String.raw`(\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?\s?(?:Z|UTC|GMT)\b`;
const two = (n: string | number) => String(n).padStart(2, '0');

/**
 * Research text quotes moments in UTC ("2026-11-10T16:54:10.128Z", "November 10, 2026, 16:54:10 UTC",
 * "16:54:10.128 UTC"); the page shows them in local time. A time with no date is taken to be on `on`, the
 * day the research was written.
 */
export function localTimes(text: string, on?: string): string {
  const at = (date: string, clock: string, seconds: string | undefined, timeOnly = false) => {
    const iso = `${date}T${clock}:${seconds ?? '00'}Z`;
    return Number.isFinite(Date.parse(iso)) ? stamp(iso, { timeOnly }) : undefined;
  };
  let out = text.replace(new RegExp(String.raw`\b(\d{4}-\d{2}-\d{2})[T ]` + CLOCK, 'g'), (all, date: string, clock: string, seconds?: string) => at(date, clock, seconds) ?? all);
  out = out.replace(new RegExp(`\\b(${MONTHS.join('|')}) (\\d{1,2}), (\\d{4}),? (?:at )?` + CLOCK, 'g'), (all, month: string, d: string, year: string, clock: string, seconds?: string) =>
    at(`${year}-${two(MONTHS.indexOf(month) + 1)}-${two(d)}`, clock, seconds) ?? all);
  const date = on && /^\d{4}-\d{2}-\d{2}/.exec(on)?.[0];
  if (date) out = out.replace(new RegExp(String.raw`\b` + CLOCK, 'g'), (all, clock: string, seconds?: string) => at(date, clock, seconds, true) ?? all);
  return out;
}

/** "+25%" or "−4%". */
export const rate = (r: number, digits = 0): string => `${r >= 0 ? '+' : '−'}${share(Math.abs(r), digits)}`;
/** How a multiple of today's price reads as a change: "+18%", "−38%". */
export const change = (multiple: number): string => rate(multiple - 1);
export const beta2 = (value: number): string => value.toFixed(2).replace('-', '−');
/** Shares, without trailing zeros: "0.125", "30". */
export const shares = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 6 });

/** What a report is, in a word: something you hold, an idea being followed, or a holding kept apart from the company count. */
export function standing(r: InvestmentReport): string {
  return r.held ? 'Held' : r.kind === 'stock' ? 'Candidate' : 'Separate holding';
}

// --- Reviews ----------------------------------------------------------------------------------------------

export const separateReview = (symbol: string | undefined): boolean => symbol === 'SPYG' || symbol === 'BTC';

export function outcomeWord(change: Partial<Pick<InvestmentChange, 'symbol' | 'outcome' | 'items'>> & { itemCount?: number }): string | undefined {
  if (separateReview(change.symbol)) return undefined;
  switch (change.outcome) {
    case 'initiated': return 'First target';
    case 'revised': return 'Revised';
    case 'heldOnEvidence': {
      const count = change.itemCount ?? change.items?.length;
      return count != null && count >= 1 ? `Held on ${count} ${count === 1 ? 'item' : 'items'}` : undefined;
    }
    case 'notReexamined': return 'Nothing new';
    case 'needsEvidence': return 'Needs evidence';
    case 'failed': return 'No review';
    case 'methodBreak': return 'New method';
    case 'confirmedFresh': return 'Fresh estimate agrees';
    case 'rates': return 'Rates';
  }
}

export function reasonWord(change: Pick<InvestmentChange, 'reason' | 'lateDays'>): string | undefined {
  switch (change.reason) {
    case 'newEvidence': return 'new evidence';
    case 'lateEvidence': return change.lateDays == null ? undefined : `late evidence ${change.lateDays} days`;
    case 'modelCorrection': return 'correction';
    case 'freshEstimate': return 'fresh estimate';
  }
}

export function outcomeTone(change: InvestmentChange): 'pos' | 'neg' | 'warn' | undefined {
  if (separateReview(change.symbol)) return undefined;
  if (change.outcome === 'needsEvidence' || change.outcome === 'failed') return 'warn';
  if (change.outcome === 'revised' && change.entryChangePct) return change.entryChangePct > 0 ? 'pos' : 'neg';
  return undefined;
}

const outcomeRank: Record<InvestmentOutcome, number> = {
  revised: 0, methodBreak: 0, rates: 0, heldOnEvidence: 1, initiated: 2, confirmedFresh: 2,
  notReexamined: 3, needsEvidence: 4, failed: 5,
};

export const hasEntryMove = (outcome: InvestmentOutcome | undefined): boolean =>
  outcome === 'revised' || outcome === 'methodBreak' || outcome === 'rates';

export function targetChangeDetail(
  { previousTarget, targetChangePct }: Pick<InvestmentReport, 'previousTarget' | 'targetChangePct'>,
  format: (target: number) => string,
): string {
  if (targetChangePct == null || previousTarget == null) return 'first target';
  return `${rate(targetChangePct / 100, 1)} from ${format(previousTarget)}`;
}

/** History arrives newest first, and a digest may omit the company. */
export function latestDigestChange(history: readonly InvestmentDigest[], symbol: string) {
  for (const digest of history) {
    const change = digest.changes.find((c) => c.symbol === symbol);
    if (change) return { change, asOf: digest.asOf };
  }
}

export function byOutcome(changes: InvestmentChange[]): InvestmentChange[] {
  const rank = (change: InvestmentChange): number =>
    separateReview(change.symbol) ? 7 : change.outcome ? outcomeRank[change.outcome] : 6;
  const magnitude = (change: InvestmentChange): number => {
    switch (change.outcome) {
      case 'revised':
      case 'rates':
      case 'methodBreak': return Math.abs(change.entryChangePct ?? 0);
      case 'heldOnEvidence': return Math.abs(change.heldOutPct ?? 0);
      case 'notReexamined': return Math.abs(change.excessPct ?? 0);
      default: return 0;
    }
  };
  return [...changes].sort((a, b) =>
    rank(a) - rank(b) || (separateReview(a.symbol) ? 0 : magnitude(b) - magnitude(a)) || a.symbol.localeCompare(b.symbol));
}

export function entryLabel(basis: InvestmentEntryBasis | undefined): string {
  return basis === 'weighted' ? '2030 weighted' : '2030 base';
}

export function reviewPriceFact(change: InvestmentChange, form: 'row' | 'since'): string | undefined {
  if (form === 'since') {
    const move = change.sinceSet?.stockPct;
    return move == null ? undefined : rate(move / 100, 1);
  }
  const { price, pricePct } = change;
  if (price == null) return undefined;
  return pricePct == null ? money(price) : `${money(price)} ${rate(pricePct / 100, 1)}`;
}

export interface ReviewLaneData {
  price?: number;
  bench?: number;
  value?: number;
  outside?: number;
  limits: boolean;
  label: string;
}

export function laneOf(change: InvestmentChange, form: 'row' | 'since'): ReviewLaneData | undefined {
  if (!change.outcome) return undefined;
  const limits = form === 'since';
  const price = limits ? change.sinceSet?.stockPct : change.pricePct;
  const bench = limits ? change.sinceSet?.benchPct : change.benchPct;
  const value = limits || change.outcome === 'initiated' ? undefined : hasEntryMove(change.outcome) ? change.entryChangePct : 0;
  const addedOutside = change.items?.some((item) => item.disposition === 'outsideBase' || item.disposition === 'immaterial');
  const outside = limits || addedOutside ? change.heldOutPct : undefined;
  const label = [
    price == null ? undefined : `Price ${rate(price / 100, 1)}`,
    bench == null ? undefined : `SPYG ${rate(bench / 100, 1)}`,
    value == null ? undefined : value === 0 ? '2030 value unchanged' : `2030 value ${rate(value / 100, 1)}`,
    outside == null ? undefined : `outside the base ${rate(outside / 100, 1)}`,
  ].filter(Boolean).join(', ');
  return { price, bench, value, outside, limits, label };
}

export function runHeading(digest: InvestmentDigest): string {
  if (digest.kind === 'methodBreak') return 'New method';
  if (digest.kind === 'rates') {
    const { from, to } = digest.exitRate ?? {};
    return from == null || to == null ? 'Rates' : `Rates: exit rate ${exitRateWords(from)} to ${exitRateWords(to)}`;
  }
  const companies = digest.changes.filter((change) => !separateReview(change.symbol));
  const counts: [InvestmentOutcome, string][] = [
    ['revised', 'revised'], ['heldOnEvidence', 'held'], ['notReexamined', 'nothing new'], ['failed', 'no review'],
  ];
  const summary = counts.flatMap(([outcome, word]) => {
    const count = companies.filter((change) => change.outcome === outcome).length;
    return count > 0 ? [`${count} ${word}`] : [];
  });
  const heading = `${companies.length} ${companies.length === 1 ? 'company' : 'companies'}`;
  return summary.length ? `${heading}: ${summary.join(', ')}` : heading;
}

type SeriesBreak = NonNullable<InvestmentPastRun['break']>;

export const breakWord = (type: SeriesBreak['type']): string =>
  ({ method: 'New method', rates: 'Rates', model: 'Model' })[type];

export function breakWords(point: SeriesBreak): string {
  const { base, weighted } = point.oldValues ?? {};
  const values = [weighted == null ? null : `${money(weighted)} weighted`, base == null ? null : `${money(base)} base`].filter(Boolean);
  return `${breakWord(point.type)}${values.length ? `, was ${values.join(' and ')}` : ''}`;
}

export const rateMoveWords = (move: number): string => `${rate(move, 1)}, rates`;

const neededMetric: Record<string, string> = {
  pe: 'earnings', evEbitda: 'EBITDA', evFcf: 'free cash flow', ptbv: 'book value',
};

export function neededWords(method: string | undefined, pct: number | undefined): string | undefined {
  const metric = method == null ? undefined : neededMetric[method];
  return pct == null || !metric ? undefined : `${share(pct / 100)} of base ${metric}`;
}

export function showsHeldOutPerShare(amount: number): boolean {
  return money(Math.abs(amount)) !== money(0);
}

export function modelName(id: string): string {
  const claude = /^claude-([a-z])([a-z]*)-(\d+)-(\d+)$/.exec(id);
  if (claude) return `${claude[1]!.toUpperCase()}${claude[2]} ${claude[3]}.${claude[4]}`;
  const gpt = /^gpt-(\d+(?:\.\d+)*)-([a-z])([a-z]*)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${gpt[2]!.toUpperCase()}${gpt[3]}`;
  return id;
}

const fallbackWords = new Map([
  ['quota', 'Claude quota out'],
  ['unavailable', 'Claude unavailable'],
  ['declined', 'Claude declined'],
  ['failed', 'Claude attempt failed'],
]);

export function reviewedBy({ model, effort, fallbackReason }: Pick<InvestmentChange, 'model' | 'effort' | 'fallbackReason'>):
  { value: string; sub?: string } | undefined {
  if (!model) return undefined;
  const fallback = fallbackReason && fallbackWords.get(fallbackReason);
  return { value: modelName(model), sub: fallback || effort };
}

/** The report's last review in the same form as a digest row. */
export function reviewView(report: InvestmentReport): InvestmentChange | undefined {
  const { review, sinceReview, provenance } = report;
  if (!review) return undefined;
  const sinceSet = sinceReview?.sinceSet;
  return new InvestmentChange({
    symbol: report.symbol, baseTarget: report.baseTarget, previousTarget: report.previousTarget,
    targetChangePct: report.targetChangePct, changed: report.changed, why: report.why,
    outcome: review.outcome, reason: review.reason, lateDays: review.lateDays, kind: review.kind,
    method: report.valuation.method, entryBasis: report.entryBasis, entryValue: report.entryValue,
    previousEntryValue: report.previousEntryValue, entryChangePct: report.entryChangePct,
    weights: report.weights, weightedValue: report.weightedValue,
    price: report.currentPrice, pricePct: sinceReview?.prev?.stockPct, benchPct: sinceReview?.prev?.benchPct,
    excessPct: sinceReview?.prev?.excessPct, cagrThen: sinceReview?.cagrThen, cagrNow: sinceReview?.cagrNow,
    neededPct15: sinceReview?.neededPct15, heldOutPct: review.heldOut.pct, heldOutPerShare: review.heldOut.perShare,
    heldOutSince: review.heldOut.since,
    items: review.items.map(({ date, title, url, disposition, effectPerShare, late, lateDays }) =>
      ({ date, title, url, disposition, effectPerShare, late, lateDays })),
    bridge: review.bridge, bridgeTotal: review.bridgeTotal,
    marketCause: sinceReview?.flagged ? report.marketMove?.cause : undefined,
    sinceSet: sinceSet && { since: sinceSet.since, stockPct: sinceSet.stockPct, benchPct: sinceSet.benchPct, excessPct: sinceSet.excessPct },
    estimates: sinceReview?.estimates, acceptedAsOf: report.acceptedAsOf,
    failureReason: undefined,
    model: provenance?.model, effort: provenance?.effort, fallbackReason: provenance?.fallbackReason,
  });
}
