import { arr, bool, fields, int, num, oneOf, opt, str, struct } from './codec.ts';
import type { Decoded } from './codec.ts';
import { parseISO8601, trimWhitespacesAndNewlines, utf8Length } from './support.ts';

// Investment API wire models (`/api/investments`), separate from `LedgerData` and scenarios. They are only
// decoded, never sent back. `X.decode(json)` throws `DecodingError` exactly where Swift's `JSONDecoder` fails.

// MARK: - Addresses (Foundation `URLComponents`)

/** An address split the way `URLComponents(string:)` splits it: the same parts, percent-decoded where Foundation decodes. */
export class URLParts {
  scheme: string | undefined;
  user: string | undefined;
  password: string | undefined;
  host: string | undefined;
  port: number | undefined;
  /** Percent-decoded. */
  path: string;
  /** Still percent-encoded. */
  query: string | undefined;
  fragment: string | undefined;
  /** The text as given, and its pieces still percent-encoded, to write the address out again. */
  private readonly raw: { text: string; userInfo: string | undefined; host: string | undefined; path: string; fragment: string | undefined };

  private constructor(init: {
    scheme: string | undefined;
    user: string | undefined;
    password: string | undefined;
    host: string | undefined;
    port: number | undefined;
    path: string;
    query: string | undefined;
    fragment: string | undefined;
    raw: { text: string; userInfo: string | undefined; host: string | undefined; path: string; fragment: string | undefined };
  }) {
    this.scheme = init.scheme;
    this.user = init.user;
    this.password = init.password;
    this.host = init.host;
    this.port = init.port;
    this.path = init.path;
    this.query = init.query;
    this.fragment = init.fragment;
    this.raw = init.raw;
  }

  /** Undefined where `URLComponents(string:)` returns nil: a port that isn't a number, white space in the host. */
  static parse(text: string): URLParts | undefined {
    const m = /^(?:([^:/?#]+):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/.exec(text);
    if (!m) return undefined;
    const scheme = m[1];
    const authority = m[2];
    let user: string | undefined;
    let password: string | undefined;
    let host: string | undefined;
    let port: number | undefined;
    let rawUserInfo: string | undefined;
    let rawHost: string | undefined;
    if (authority !== undefined) {
      let hostPort = authority;
      const at = authority.lastIndexOf('@');
      if (at >= 0) {
        const info = authority.slice(0, at);
        rawUserInfo = info;
        hostPort = authority.slice(at + 1);
        const colon = info.indexOf(':');
        user = decodePercent(colon < 0 ? info : info.slice(0, colon)) ?? '';
        if (colon >= 0) password = decodePercent(info.slice(colon + 1)) ?? '';
      }
      const bracket = hostPort.startsWith('[') ? hostPort.indexOf(']') : -1;
      const colon = hostPort.indexOf(':', bracket + 1);
      rawHost = colon < 0 ? hostPort : hostPort.slice(0, colon);
      if (colon >= 0) {
        const digits = hostPort.slice(colon + 1);
        if (digits !== '' && !/^[0-9]+$/.test(digits)) return undefined;
        if (digits !== '') port = Number(digits);
      }
      if (/\s/.test(rawHost)) return undefined;
      host = decodePercent(rawHost) ?? '';
    }
    return new URLParts({
      scheme,
      user,
      password,
      host,
      port,
      path: decodePercent(m[3] ?? '') ?? '',
      query: m[4],
      fragment: m[5] === undefined ? undefined : (decodePercent(m[5]) ?? ''),
      raw: { text, userInfo: rawUserInfo, host: rawHost, path: m[3] ?? '', fragment: m[5] },
    });
  }

  /** `URLComponents.queryItems`: names and values percent-decoded ("+" stays "+"); a value is undefined without "=". */
  get queryItems(): { name: string; value: string | undefined }[] {
    if (this.query === undefined || this.query === '') return [];
    return this.query.split('&').map((piece) => {
      const eq = piece.indexOf('=');
      if (eq < 0) return { name: decodePercent(piece) ?? '', value: undefined };
      return { name: decodePercent(piece.slice(0, eq)) ?? '', value: decodePercent(piece.slice(eq + 1)) };
    });
  }

  /**
   * The address as text (`URLComponents.url`). With another scheme it is written out again from its parts, as
   * Foundation does after `scheme` is set: an empty port ("host:") is dropped and a port loses leading zeros.
   */
  string(scheme: string | undefined = this.scheme): string {
    if (scheme === this.scheme) return encodeInvalid(this.raw.text);
    let out = scheme === undefined ? '' : scheme + ':';
    if (this.raw.host !== undefined) {
      out += '//' + (this.raw.userInfo === undefined ? '' : this.raw.userInfo + '@') + this.raw.host;
      if (this.port !== undefined) out += ':' + this.port;
    }
    out += this.raw.path;
    if (this.query !== undefined) out += '?' + this.query;
    if (this.raw.fragment !== undefined) out += '#' + this.raw.fragment;
    return encodeInvalid(out);
  }
}

/** Percent-decodes; a "%" that doesn't start an escape stays as it is; undefined when the bytes aren't UTF-8. */
function decodePercent(text: string): string | undefined {
  if (text.indexOf('%') < 0) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '%' || !/^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      out += text[i]!;
      i += 1;
      continue;
    }
    const bytes: number[] = [];
    while (text[i] === '%' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 3;
    }
    const decoded = decodeUTF8(bytes);
    if (decoded === undefined) return undefined;
    out += decoded;
  }
  return out;
}

function decodeUTF8(bytes: number[]): string | undefined {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i]!;
    let extra = 0;
    let code = b;
    if (b >= 0xc2 && b <= 0xdf) [extra, code] = [1, b & 0x1f];
    else if (b >= 0xe0 && b <= 0xef) [extra, code] = [2, b & 0x0f];
    else if (b >= 0xf0 && b <= 0xf4) [extra, code] = [3, b & 0x07];
    else if (b >= 0x80) return undefined;
    if (i + extra >= bytes.length) return undefined;
    for (let k = 1; k <= extra; k++) {
      const next = bytes[i + k]!;
      if ((next & 0xc0) !== 0x80) return undefined;
      code = (code << 6) | (next & 0x3f);
    }
    const smallest = extra === 0 ? 0 : extra === 1 ? 0x80 : extra === 2 ? 0x800 : 0x10000;
    if (code < smallest || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return undefined;
    out += String.fromCodePoint(code);
    i += extra + 1;
  }
  return out;
}

/** Percent-encodes what an address can't hold (spaces, quotes, non-ASCII, a stray "%"), as Foundation does when parsing. */
function encodeInvalid(text: string): string {
  let out = '';
  let seenHash = false;
  for (let i = 0; i < text.length; ) {
    const code = text.codePointAt(i)!;
    const ch = String.fromCodePoint(code);
    const validEscape = ch === '%' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3));
    const allowed = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=]$/.test(ch) && !(ch === '#' && seenHash);
    if (ch === '#') seenHash = true;
    if (allowed || validEscape) out += ch;
    else for (const byte of encodeUTF8(code)) out += '%' + (byte + 0x100).toString(16).slice(1).toUpperCase();
    i += ch.length;
  }
  return out;
}

function encodeUTF8(code: number): number[] {
  if (code < 0x80) return [code];
  if (code < 0x800) return [0xc0 | (code >> 6), 0x80 | (code & 0x3f)];
  if (code < 0x10000) return [0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f)];
  return [0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f)];
}

// MARK: - Robinhood sign-in

const robinhoodConnection = { url: str, callbackURL: str, expiresAt: str, browser: str };

/** Sign-in links are opened in an external browser; only return addresses are pasted back. */
export class RobinhoodConnection {
  url!: string;
  callbackURL!: string;
  expiresAt!: string;
  browser!: string;

  constructor(init: Decoded<typeof robinhoodConnection>) {
    Object.assign(this, init);
  }

  static decode(json: unknown, path = '$'): RobinhoodConnection {
    return new RobinhoodConnection(fields(json, robinhoodConnection, path));
  }

  private get authorization(): URLParts | undefined {
    const u = URLParts.parse(this.url);
    if (!u || u.scheme !== 'https' || u.host !== 'robinhood.com' || u.path !== '/oauth') return undefined;
    if (u.user !== undefined || u.password !== undefined || u.fragment !== undefined) return undefined;
    if (!(u.port === undefined || u.port === 443)) return undefined;
    return u;
  }

  /** The sign-in address, only when it really is Robinhood's OAuth page over HTTPS. */
  get authorizationURL(): string | undefined {
    return this.authorization?.string();
  }

  /** The same address for Chrome on the iPhone (`googlechromes://`). */
  get chromeURL(): string | undefined {
    return this.authorization?.string('googlechromes');
  }

  /** Whether pasted text is this sign-in's return address: the loopback callback with exactly one code and one state. */
  acceptsReturnAddress(text: string): boolean {
    if (utf8Length(text) > 8192) return false;
    const expected = URLParts.parse(this.callbackURL);
    if (!expected || expected.scheme !== 'http' || expected.host !== '127.0.0.1') return false;
    if (expected.path !== '/api/investments/oauth/callback' || expected.port === undefined) return false;
    const actual = URLParts.parse(trimWhitespacesAndNewlines(text));
    if (!actual || actual.scheme !== expected.scheme || actual.host !== expected.host) return false;
    if (actual.port !== expected.port || actual.path !== expected.path) return false;
    if (actual.user !== undefined || actual.password !== undefined || actual.fragment !== undefined) return false;
    const items = actual.queryItems;
    const named = (name: string): number => items.filter((item) => item.name === name).length;
    const filled = (name: string): number => items.filter((item) => item.name === name && (item.value ?? '') !== '').length;
    return filled('state') === 1 && named('state') === 1 && filled('code') === 1 && named('code') === 1 && named('error') === 0;
  }
}

const robinhoodConnectionStatus = { status: str, expiresAt: opt(str) };
export type RobinhoodConnectionStatus = Decoded<typeof robinhoodConnectionStatus>;
export const RobinhoodConnectionStatus = {
  decode: (json: unknown, path = '$'): RobinhoodConnectionStatus => fields(json, robinhoodConnectionStatus, path),
};

// MARK: - Portfolio

const investmentBet = { label: str, source: str, rationale: str, asOf: str };
export type InvestmentBet = Decoded<typeof investmentBet>;
export const InvestmentBet = {
  decode: (json: unknown, path = '$'): InvestmentBet => fields(json, investmentBet, path),
};

const investmentPositionProfile = { sector: str, industry: str, asOf: str };
export type InvestmentPositionProfile = Decoded<typeof investmentPositionProfile>;
export const InvestmentPositionProfile = {
  decode: (json: unknown, path = '$'): InvestmentPositionProfile => fields(json, investmentPositionProfile, path),
};

const investmentBeta = {
  value: num,
  rSquared: num,
  annualizedVolatility: num,
  observations: int,
  startDate: str,
  endDate: str,
};
export type InvestmentBeta = Decoded<typeof investmentBeta>;
export const InvestmentBeta = {
  decode: (json: unknown, path = '$'): InvestmentBeta => fields(json, investmentBeta, path),
};

const investmentPosition = {
  symbol: str,
  name: str,
  kind: str,
  quantity: num,
  price: opt(num),
  quoteAt: opt(str),
  value: opt(num),
  profile: opt(struct(investmentPositionProfile)),
  beta: opt(struct(investmentBeta)),
  bet: opt(struct(investmentBet)),
};

export class InvestmentPosition {
  symbol!: string;
  name!: string;
  kind!: string;
  quantity!: number;
  price: number | undefined;
  quoteAt: string | undefined;
  value: number | undefined;
  profile: InvestmentPositionProfile | undefined;
  beta: InvestmentBeta | undefined;
  bet: InvestmentBet | undefined;

  constructor(init: Decoded<typeof investmentPosition>) {
    Object.assign(this, init);
  }

  get id(): string {
    return this.symbol;
  }

  static decode(json: unknown, path = '$'): InvestmentPosition {
    return new InvestmentPosition(fields(json, investmentPosition, path));
  }
}

const investmentAllocation = {
  id: str,
  label: str,
  value: num,
  weight: num,
  symbols: arr(str),
  coveredBeta: opt(num),
  betaCoverage: opt(num),
};
export type InvestmentAllocation = Decoded<typeof investmentAllocation>;
export const InvestmentAllocation = {
  decode: (json: unknown, path = '$'): InvestmentAllocation => fields(json, investmentAllocation, path),
};

const investmentSecurityExposure = {
  symbol: str,
  name: str,
  value: num,
  weight: num,
  directValue: num,
  fundValue: num,
  sector: opt(str),
  bet: opt(str),
  beta: opt(struct(investmentBeta)),
};

export class InvestmentSecurityExposure {
  symbol!: string;
  name!: string;
  value!: number;
  weight!: number;
  directValue!: number;
  fundValue!: number;
  sector: string | undefined;
  bet: string | undefined;
  beta: InvestmentBeta | undefined;

  constructor(init: Decoded<typeof investmentSecurityExposure>) {
    Object.assign(this, init);
  }

  get id(): string {
    return this.symbol;
  }

  static decode(json: unknown, path = '$'): InvestmentSecurityExposure {
    return new InvestmentSecurityExposure(fields(json, investmentSecurityExposure, path));
  }
}

const investmentFundLookThrough = {
  symbol: str,
  status: str,
  asOf: opt(str),
  sourceURL: str,
  holdingCount: int,
  fundWeight: num,
  holdingsCoverage: num,
  exposures: arr((value, path) => InvestmentSecurityExposure.decode(value, path)),
};

export class InvestmentFundLookThrough {
  symbol!: string;
  status!: string;
  asOf: string | undefined;
  sourceURL!: string;
  holdingCount!: number;
  fundWeight!: number;
  holdingsCoverage!: number;
  exposures!: InvestmentSecurityExposure[];

  constructor(init: Decoded<typeof investmentFundLookThrough>) {
    Object.assign(this, init);
  }

  /** The issuer's holdings download, and nothing else, as a link. */
  get source(): string | undefined {
    return this.sourceURL === 'https://www.ssga.com/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spyg.xlsx'
      ? this.sourceURL
      : undefined;
  }

  static decode(json: unknown, path = '$'): InvestmentFundLookThrough {
    return new InvestmentFundLookThrough(fields(json, investmentFundLookThrough, path));
  }
}

/** Swift `InvestmentPortfolioAnalytics.Holding`. */
const analyticsHolding = { symbol: str, weight: num };
export type InvestmentAnalyticsHolding = Decoded<typeof analyticsHolding>;
/** Swift `InvestmentPortfolioAnalytics.Sector`. */
const analyticsSector = { label: str, weight: num };
export type InvestmentAnalyticsSector = Decoded<typeof analyticsSector>;

const investmentPortfolioAnalytics = {
  asOf: str,
  source: str,
  benchmark: str,
  method: str,
  basis: str,
  denominator: num,
  pricedValue: num,
  unpricedSymbols: arr(str),
  reconciliation: num,
  warnings: arr(str),
  sectors: arr(struct(investmentAllocation)),
  betaBands: arr(struct(investmentAllocation)),
  sectorCoverage: num,
  betaCoverage: num,
  coveredHoldingsBeta: opt(num),
  accountBeta: opt(num),
  largestHolding: opt(struct(analyticsHolding)),
  topFiveWeight: num,
  largestSector: opt(struct(analyticsSector)),
  bets: arr(struct(investmentAllocation)),
  betCoverage: num,
  largestBet: opt(struct(analyticsSector)),
  lookThrough: opt((value, path) => InvestmentFundLookThrough.decode(value, path)),
};
export type InvestmentPortfolioAnalytics = Decoded<typeof investmentPortfolioAnalytics>;
export const InvestmentPortfolioAnalytics = {
  decode: (json: unknown, path = '$'): InvestmentPortfolioAnalytics => fields(json, investmentPortfolioAnalytics, path),
};

const investmentPortfolio = {
  asOf: str,
  positions: arr((value, path) => InvestmentPosition.decode(value, path)),
  totalValue: opt(num),
  cash: opt(num),
  buyingPower: opt(num),
  warnings: arr(str),
  analytics: opt(struct(investmentPortfolioAnalytics)),
};
export type InvestmentPortfolio = Decoded<typeof investmentPortfolio>;
export const InvestmentPortfolio = {
  decode: (json: unknown, path = '$'): InvestmentPortfolio => fields(json, investmentPortfolio, path),
};

// MARK: - Research

const investmentSchedule = { weeklyEnabled: bool, watchlist: arr(str), time: str, nextRunAt: str, requiresMac: bool };
export type InvestmentSchedule = Decoded<typeof investmentSchedule>;
export const InvestmentSchedule = {
  decode: (json: unknown, path = '$'): InvestmentSchedule => fields(json, investmentSchedule, path),
};

const investmentJob = {
  id: str,
  kind: str,
  status: str,
  startedAt: str,
  finishedAt: opt(str),
  progress: str,
  errors: arr(str),
};

export class InvestmentJob {
  id!: string;
  kind!: string;
  status!: string;
  startedAt!: string;
  finishedAt: string | undefined;
  progress!: string;
  errors!: string[];

  constructor(init: Decoded<typeof investmentJob>) {
    Object.assign(this, init);
  }

  get isRunning(): boolean {
    return this.status === 'running';
  }

  static decode(json: unknown, path = '$'): InvestmentJob {
    return new InvestmentJob(fields(json, investmentJob, path));
  }
}

const investmentSource = { id: str, title: str, url: str, publishedAt: str, kind: str };
export type InvestmentSource = Decoded<typeof investmentSource>;
export const InvestmentSource = {
  decode: (json: unknown, path = '$'): InvestmentSource => fields(json, investmentSource, path),
};

const scenario = oneOf(['bear', 'base', 'bull']);
const weights = { bear: num, base: num, bull: num };
const investmentValuationCase = {
  metric2030: num, multiple: opt(num), netDebt2030: num, dilutedShares2030: num,
  kind: opt(oneOf(['operating', 'floor'])), probabilityPct: opt(num), definingEvent: opt(str),
  netCash2030: opt(num), residual: opt(num), residualSourceId: opt(str),
  exit: opt(struct({
    growth2031Pct: opt(num), fadeYears: opt(int), longRunGrowthPct: opt(num),
    adjustPct: opt(num), adjustReason: opt(str), adjustSourceIds: opt(arr(str)),
  })),
};
export type InvestmentValuationCase = Decoded<typeof investmentValuationCase>;
export const InvestmentValuationCase = {
  decode: (json: unknown, path = '$'): InvestmentValuationCase => fields(json, investmentValuationCase, path),
};

const investmentValuation = {
  method: str,
  assumptions: str,
  crossCheck: str,
  bear: opt(struct(investmentValuationCase)),
  base: opt(struct(investmentValuationCase)),
  bull: opt(struct(investmentValuationCase)),
};
export type InvestmentValuation = Decoded<typeof investmentValuation>;
export const InvestmentValuation = {
  decode: (json: unknown, path = '$'): InvestmentValuation => fields(json, investmentValuation, path),
};

/** A force on the 2030 outcome, as the research weighs it (server `ResearchFactor`). */
const investmentFactor = {
  kind: str, title: str, detail: str, effect: str, weight: str, inCase: str, sources: arr(str), id: opt(str),
  scenario: opt(scenario), probabilityPct: opt(num), effectPerShare: opt(num), resolvesBy: opt(str),
  status: opt(oneOf(['open', 'resolved', 'expired'])), agencies: opt(arr(str)), resolvedOn: opt(str),
};
export type InvestmentFactor = Decoded<typeof investmentFactor>;
const investmentCompetitor = { name: str, shareNowPct: opt(num), growthPct: opt(num), note: str };
/** The market a company sells into, its place in it now and in 2030, and what it depends on upstream (server `MarketView`). */
const investmentMarket = {
  definition: str, sizeYear: opt(num), sizeNow: opt(num), size2030: opt(num), revenueNow: opt(num), revenue2030: opt(num),
  shareNowPct: opt(num), share2030Pct: opt(num), impliedShare2030Pct: opt(num),
  competitors: arr(struct(investmentCompetitor)), demand: str, supply: str, durability: str, sources: arr(str),
};
export type InvestmentMarket = Decoded<typeof investmentMarket>;

const investmentOutcome = oneOf(['initiated', 'revised', 'heldOnEvidence', 'notReexamined', 'needsEvidence', 'failed', 'methodBreak', 'confirmedFresh', 'rates']);
export type InvestmentOutcome = ReturnType<typeof investmentOutcome>;
const investmentReason = oneOf(['newEvidence', 'lateEvidence', 'modelCorrection', 'freshEstimate']);
export type InvestmentReason = ReturnType<typeof investmentReason>;
const investmentReviewKind = oneOf(['routine', 'fresh']);
export type InvestmentReviewKind = ReturnType<typeof investmentReviewKind>;
const investmentEntryBasis = oneOf(['base', 'weighted']);
export type InvestmentEntryBasis = ReturnType<typeof investmentEntryBasis>;
const dispositionWord = oneOf(['revises', 'outsideBase', 'inModel', 'immaterial']);
const dispositionCase = opt(scenario);
const disposition = {
  sourceId: str, disposition: dispositionWord, case: dispositionCase, target: str,
  before: opt(num), after: opt(num), effectPerShare: num, note: str,
};
const allowance = { id: str, cause: str, input: str, amountUsd: num, sourceId: str, factorId: opt(str) };
const marketMove = { cause: str, sourceIds: arr(str) };
const investmentProvenance = {
  model: str, cli: str, promptHash: str, method: int, effort: str,
  attempt: int, cutoffAt: str, completedAt: str,
  output: opt(str), repair: opt(bool), fallbackReason: opt(str), corrections: opt(int),
};
export type InvestmentProvenance = Decoded<typeof investmentProvenance>;
const accepted = {
  runId: str, asOf: str, valuation: struct(investmentValuation),
  bearTarget: opt(num), baseTarget: opt(num), bullTarget: opt(num),
  weights: opt(struct(weights)), weightedValue: opt(num),
};
const investmentChangeItem = {
  date: str, title: str, url: str, disposition: dispositionWord,
  effectPerShare: num, late: bool, lateDays: opt(int),
};
export type InvestmentChangeItem = Decoded<typeof investmentChangeItem>;
const reviewItem = { ...investmentChangeItem, sourceId: str, case: dispositionCase, target: str, note: str };
const investmentBridgePart = { key: oneOf(['metric', 'multiple', 'netDebt', 'netCash', 'shares', 'bear', 'bull', 'weights', 'exitRate']), perShare: num };
export type InvestmentBridgePart = Decoded<typeof investmentBridgePart>;
const investmentReview = {
  runId: str, kind: investmentReviewKind, outcome: investmentOutcome,
  reason: opt(investmentReason), lateDays: opt(int),
  items: arr(struct(reviewItem)), heldOut: struct({ perShare: num, pct: num, since: str }),
  bridge: opt(arr(struct(investmentBridgePart))), bridgeTotal: opt(num), setAt: str,
  attempts: arr(struct({ attempt: int, outcome: oneOf(['ok', 'rejected', 'error']), reason: str })),
  flags: arr(str),
};
const priceMoves = { stockPct: num, benchPct: num, excessPct: num };
const sinceWindow = { ...priceMoves, from: str, to: str };
const estimateMove = { year: str, epsPct: opt(num), revenuePct: opt(num), analysts: opt(int) };
const estimates = { since: str, fy1: opt(struct(estimateMove)), fy2: opt(struct(estimateMove)) };
const investmentSinceReview = {
  prev: opt(struct(sinceWindow)), sinceSet: opt(struct({ ...sinceWindow, since: str })),
  bench: oneOf(['SPYG']), flagged: bool,
  yield10y: opt(struct({ latestPct: num, latestDate: str, average91dPct: num })),
  estimates: opt(struct(estimates)), cagrThen: opt(num), cagrNow: opt(num), neededPct15: opt(num),
};
const watchEvent = { date: str, what: str };
const trigger = {
  id: str, metric: str, comparator: oneOf(['>', '>=', '<', '<=', 'happens']), threshold: opt(num),
  unit: opt(str), byDate: str, direction: oneOf(['up', 'down']),
};
export type InvestmentTrigger = Decoded<typeof trigger>;
const triggerOrDescription = (value: unknown, path: string): InvestmentTrigger | string =>
  typeof value === 'string' ? value : fields(value, trigger, path);
const watch = {
  id: str, kind: oneOf(['issuer', 'competitor', 'agency', 'factor', 'trigger']), name: str,
  lastItemDate: opt(str), nextEvent: opt(struct(watchEvent)), slug: opt(str),
  factorId: opt(str), resolvesBy: opt(str), trigger: opt(struct(trigger)), due: bool,
};
export type InvestmentWatch = Decoded<typeof watch>;
const watchRow = {
  watchId: str, sourceIds: arr(str), checkedThrough: opt(str), nextEvent: opt(struct(watchEvent)),
  status: opt(oneOf(['open', 'met', 'missed'])), observed: opt(num),
};
const outsideView = {
  growthPct: num, margin2030Pct: num, ownHigh: num, ownLow: num, ownAverage: num,
  ownBestFiveYearGrowthPct: num, className: str, classSource: str, classSharePct: num,
  argument: str, cyclePosition: str,
};
const forecastYear = {
  fiscalYearEnd: str, reported: bool,
  revenue: opt(num), operatingProfit: opt(num), netIncome: opt(num), freeCashFlow: opt(num),
  stockComp: opt(num), capex: opt(num), ebitda: opt(num), unleveredFcf: opt(num),
  buybacks: opt(num), dividends: opt(num), equityRaised: opt(num), otherCashUses: opt(num),
  dilutedShares: opt(num), netDebt: opt(num), impliedBuybackPrice: opt(num),
  tangibleBook: opt(num), rotePct: opt(num),
};
const breakEndpoint = (value: unknown, path: string): number | string =>
  typeof value === 'string' ? value : num(value, path);
const oldValues = { base: opt(num), weighted: opt(num), buyAt15: opt(num), buyAt20: opt(num) };

const investmentReportReviewFields = {
  body: opt(str), provenance: opt(struct(investmentProvenance)), accepted: opt(struct(accepted)),
  targetStatus: opt(oneOf(['current', 'standing'])), acceptedAsOf: opt(str),
  review: opt(struct(investmentReview)), sinceReview: opt(struct(investmentSinceReview)),
  entryBasis: opt(investmentEntryBasis), entryValue: opt(num), entryCagr: opt(num),
  previousEntryValue: opt(num), entryChangePct: opt(num),
  dispositions: opt(arr(struct(disposition))), allowances: opt(arr(struct(allowance))), marketMove: opt(struct(marketMove)),
  weights: opt(struct(weights)), weightedValue: opt(num), tenPointShift: opt(num),
  watches: opt(arr(struct(watch))), watchRows: opt(arr(struct(watchRow))), outsideView: opt(struct(outsideView)),
  leadership: opt(struct({ revisionTriggers: opt(arr(triggerOrDescription)) })),
  tier: opt(int), exitRatePct: opt(num), costOfEquityPct: opt(num),
  rateSensitivity: opt(struct({ lowerPct: opt(num), lowerValue: opt(num), higherPct: opt(num), higherValue: opt(num) })),
  totalReturn: opt(num), valueToday: opt(num), netCashOutside: opt(num),
  forecastPath: opt(struct({ kind: oneOf(['operating', 'bank']), years: arr(struct(forecastYear)) })),
  underwriteAsOf: opt(str),
};

const investmentReport = {
  symbol: str,
  name: str,
  kind: str,
  status: str,
  asOf: str,
  summary: str,
  changed: str,
  why: str,
  report: str,
  risks: str,
  confidence: str,
  gaps: arr(str),
  sources: arr(struct(investmentSource)),
  valuation: struct(investmentValuation),
  market: opt(struct(investmentMarket)),
  factors: opt(arr(struct(investmentFactor))),
  bearTarget: opt(num),
  baseTarget: opt(num),
  bullTarget: opt(num),
  previousTarget: opt(num),
  targetChangePct: opt(num),
  buyAt15: opt(num),
  buyAt20: opt(num),
  currentPrice: opt(num),
  quoteAt: opt(str),
  impliedCagr: opt(num),
  held: bool,
  isStale: bool,
  ...investmentReportReviewFields,
};

export interface InvestmentReport extends Decoded<typeof investmentReportReviewFields> {}
export class InvestmentReport {
  symbol!: string;
  name!: string;
  kind!: string;
  status!: string;
  asOf!: string;
  summary!: string;
  changed!: string;
  why!: string;
  report!: string;
  risks!: string;
  confidence!: string;
  gaps!: string[];
  sources!: InvestmentSource[];
  valuation!: InvestmentValuation;
  /** Absent on research from before the market view and the factors were asked for. */
  market: InvestmentMarket | undefined;
  factors: InvestmentFactor[] | undefined;
  bearTarget: number | undefined;
  baseTarget: number | undefined;
  bullTarget: number | undefined;
  previousTarget: number | undefined;
  targetChangePct: number | undefined;
  buyAt15: number | undefined;
  buyAt20: number | undefined;
  currentPrice: number | undefined;
  quoteAt: string | undefined;
  impliedCagr: number | undefined;
  held!: boolean;
  isStale!: boolean;

  constructor(init: Decoded<typeof investmentReport>) {
    Object.assign(this, init);
  }

  get id(): string {
    return this.symbol;
  }

  static decode(json: unknown, path = '$'): InvestmentReport {
    return new InvestmentReport(fields(json, investmentReport, path));
  }
}

const investmentChange = {
  symbol: str,
  baseTarget: opt(num),
  previousTarget: opt(num),
  targetChangePct: opt(num),
  changed: str,
  why: str,
  outcome: opt(investmentOutcome),
  reason: opt(investmentReason),
  lateDays: opt(int),
  kind: opt(investmentReviewKind),
  method: opt(str),
  entryBasis: opt(investmentEntryBasis),
  entryValue: opt(num),
  previousEntryValue: opt(num),
  entryChangePct: opt(num),
  weights: opt(struct(weights)),
  weightedValue: opt(num),
  price: opt(num),
  pricePct: opt(num),
  benchPct: opt(num),
  excessPct: opt(num),
  cagrThen: opt(num),
  cagrNow: opt(num),
  neededPct15: opt(num),
  heldOutPct: opt(num),
  heldOutPerShare: opt(num),
  heldOutSince: opt(str),
  items: opt(arr(struct(investmentChangeItem))),
  bridge: opt(arr(struct(investmentBridgePart))),
  bridgeTotal: opt(num),
  marketCause: opt(str),
  sinceSet: opt(struct({ ...priceMoves, since: str })),
  estimates: opt(struct(estimates)),
  acceptedAsOf: opt(str),
  failureReason: opt(str),
  model: opt(str),
  effort: opt(str),
  fallbackReason: opt(str),
};

export interface InvestmentChange extends Decoded<typeof investmentChange> {}
export class InvestmentChange {
  constructor(init: Decoded<typeof investmentChange>) {
    Object.assign(this, init);
  }

  get id(): string {
    return this.symbol;
  }

  static decode(json: unknown, path = '$'): InvestmentChange {
    return new InvestmentChange(fields(json, investmentChange, path));
  }
}

const investmentDigest = {
  id: str,
  asOf: str,
  errors: arr(str),
  changes: arr((value, path) => InvestmentChange.decode(value, path)),
  kind: opt(oneOf(['research', 'methodBreak', 'rates'])),
  exitRate: opt(struct({ from: opt(num), to: opt(num) })),
  startedAt: opt(str),
};
export type InvestmentDigest = Decoded<typeof investmentDigest>;
export const InvestmentDigest = {
  decode: (json: unknown, path = '$'): InvestmentDigest => fields(json, investmentDigest, path),
};

const investmentPastRun = {
  run: str, asOf: str, status: str, bearTarget: opt(num), baseTarget: opt(num), bullTarget: opt(num),
  method: str, metric2030: opt(num), multiple: opt(num), changed: str, why: str, price: opt(num), quoteAt: opt(str),
  outcome: opt(investmentOutcome), reason: opt(investmentReason), lateDays: opt(int), itemCount: opt(int),
  kind: opt(investmentReviewKind), entryBasis: opt(investmentEntryBasis), entryValue: opt(num),
  cases: opt(struct({
    bear: opt(struct(investmentValuationCase)), base: opt(struct(investmentValuationCase)), bull: opt(struct(investmentValuationCase)),
  })),
  provenance: opt(struct(investmentProvenance)), weights: opt(struct(weights)), weightedValue: opt(num),
  break: opt(struct({
    type: oneOf(['method', 'rates', 'model'] as const), from: opt(breakEndpoint), to: opt(breakEndpoint),
    oldValues: opt(struct(oldValues)),
  })),
};
export type InvestmentPastRun = Decoded<typeof investmentPastRun>;
export const InvestmentPastRun = {
  decode: (json: unknown, path = '$'): InvestmentPastRun => fields(json, investmentPastRun, path),
};

// MARK: - Orders

const investmentTicket = {
  id: str,
  symbol: str,
  side: str,
  quantity: str,
  limitPrice: str,
  createdAt: str,
  expiresAt: str,
  status: str,
  review: str,
  orderId: opt(str),
  brokerStatus: opt(str),
};

export class InvestmentTicket {
  id!: string;
  symbol!: string;
  side!: string;
  quantity!: string;
  limitPrice!: string;
  createdAt!: string;
  expiresAt!: string;
  status!: string;
  review!: string;
  orderId: string | undefined;
  brokerStatus: string | undefined;

  constructor(init: Decoded<typeof investmentTicket>) {
    Object.assign(this, init);
  }

  /** A preview that hasn't expired. The expiry may have fractional seconds or not. */
  get canConfirm(): boolean {
    const expiry = parseISO8601(this.expiresAt, 'fractional') ?? parseISO8601(this.expiresAt, 'whole');
    return this.status === 'preview' && expiry !== undefined && expiry > Date.now();
  }

  static decode(json: unknown, path = '$'): InvestmentTicket {
    return new InvestmentTicket(fields(json, investmentTicket, path));
  }
}

// MARK: - State

const investmentState = {
  connected: bool,
  targetDate: str,
  companyLimit: int,
  companyCount: int,
  schedule: struct(investmentSchedule),
  portfolio: opt(struct(investmentPortfolio)),
  job: opt((value, path) => InvestmentJob.decode(value, path)),
  reports: arr((value, path) => InvestmentReport.decode(value, path)),
  history: arr(struct(investmentDigest)),
  tickets: arr((value, path) => InvestmentTicket.decode(value, path)),
};
/** Investment data is broker/research state, independent of household plans and scenarios. */
export type InvestmentState = Decoded<typeof investmentState>;
export const InvestmentState = {
  decode: (json: unknown, path = '$'): InvestmentState => fields(json, investmentState, path),
};
