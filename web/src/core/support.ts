// Swift standard-library and Foundation behaviour the port has to reproduce. Nothing here is Ledger logic;
// the other files use these so their arithmetic, ordering and text handling match `ios/LedgerCore`.

// MARK: Numbers

/** Swift's `min(x, y)`: returns `x` unless `y` is smaller (so NaN and signed zeros come out as in Swift). */
export function min(x: number, y: number): number {
  return y < x ? y : x;
}

/** Swift's `max(x, y)`: returns `y` when it is at least `x` (so NaN and signed zeros come out as in Swift). */
export function max(x: number, y: number): number {
  return y >= x ? y : x;
}

/** Swift's `Double.rounded()`: to the nearest whole number, halves away from zero. */
export function rounded(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

/** Ascending order for a sort comparator. */
export function order(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Swift's `Int(String)`: optional sign and ASCII digits only. */
export function swiftInt(text: string): number | undefined {
  if (!/^[+-]?[0-9]+$/.test(text)) return undefined;
  const n = Number(text);
  return n >= -9223372036854775808 && n <= 9223372036854775807 ? n : undefined;
}

/** `String(format: "%0<width>d", value)`: zero padded, the sign counts toward the width, 32-bit like C's `int`. */
export function pad(value: number, width: number): string {
  const n = value | 0;
  const digits = String(n < 0 ? -n : n);
  return n < 0 ? '-' + digits.padStart(width - 1, '0') : digits.padStart(width, '0');
}

// MARK: Strings

/** Text below U+0300 has no combining marks and nothing outside the BMP: already normalized, ordered by code unit. */
const plain = /^[\u0000-˿]*$/;

/** Swift's `String <`: by Unicode scalar after canonical (NFC) normalization. */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  if (!plain.test(a) || !plain.test(b)) {
    a = a.normalize('NFC');
    b = b.normalize('NFC');
    if (a === b) return 0;
  }
  const n = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    // A surrogate is half of a scalar above U+FFFF, which sorts after everything in the BMP.
    const xs = x >= 0xd800 && x <= 0xdfff;
    const ys = y >= 0xd800 && y <= 0xdfff;
    if (xs !== ys) return xs ? 1 : -1;
    return x < y ? -1 : 1;
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

/** Swift's `lowercased()`: JavaScript alone turns a word-final capital sigma into "ς"; Swift always gives "σ". */
export function lowercased(text: string): string {
  return (text.indexOf('Σ') < 0 ? text : text.replace(/Σ/g, 'σ')).toLowerCase();
}

/** Swift's `String.contains(_:)`: canonically equivalent text matches ("é" typed either way). */
export function contains(text: string, part: string): boolean {
  if (plain.test(text) && plain.test(part)) return text.includes(part);
  return text.normalize('NFC').includes(part.normalize('NFC'));
}

/** `trimmingCharacters(in: .whitespaces)`: spaces and tabs, not line breaks. */
export function trimWhitespaces(text: string): string {
  return text.replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, '');
}

/** `trimmingCharacters(in: .whitespacesAndNewlines)`. */
export function trimWhitespacesAndNewlines(text: string): string {
  return text.replace(/^[\t-\r\u0085\p{Z}]+|[\t-\r\u0085\p{Z}]+$/gu, '');
}

/** `String.utf8.count`. */
export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

/** `UUID().uuidString.lowercased()`. Works on plain-HTTP pages, where `crypto.randomUUID` is unavailable. */
export function newUUID(): string {
  const bytes = new Uint8Array(16);
  const source = (globalThis as unknown as { crypto?: { getRandomValues?: (array: Uint8Array) => unknown } }).crypto;
  if (source && typeof source.getRandomValues === 'function') source.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  let out = '';
  for (let i = 0; i < 16; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) out += '-';
    out += (bytes[i]! + 0x100).toString(16).slice(1);
  }
  return out;
}

// MARK: Calendar

/**
 * Days from 1970-01-01 to a date in the proleptic Gregorian calendar. A month or day outside its range rolls
 * over the way `Calendar.date(from:)` does (February 31 is March 3; month 13 is next January).
 */
export function daysFromCivil(year: number, month: number, day: number): number {
  const carry = Math.floor((month - 1) / 12);
  let y = year + carry;
  const m = month - carry * 12;
  if (m <= 2) y -= 1;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5);
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468 + (day - 1);
}

/** The date `days` after 1970-01-01, as [year, month, day]. */
export function civilFromDays(days: number): [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/** Days in a month; a month outside 1...12 rolls into the neighbouring year. */
export function daysInMonth(year: number, month: number): number {
  const carry = Math.floor((month - 1) / 12);
  const y = year + carry;
  const m = month - carry * 12;
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

const instant =
  /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d+))?( ?)(Z|z|GMT|UTC|([+-])(\d{1,2})(?::?(\d{1,2}))?)/;

/**
 * Milliseconds since 1970 for an ISO 8601 date and time with a zone ("2026-11-10T16:00:00.000Z"), or undefined.
 * - "fractional": `ISO8601DateFormatter` with `.withInternetDateTime, .withFractionalSeconds` (a fraction is required).
 * - "whole": a plain `ISO8601DateFormatter` (no fraction allowed).
 * - "either": `Date(_:strategy: .iso8601)`.
 * Text after the zone is ignored, as Foundation ignores it.
 */
export function parseISO8601(text: string, mode: 'fractional' | 'whole' | 'either'): number | undefined {
  const formatter = mode !== 'either';
  const m = instant.exec(formatter ? text.replace(/^\s+/, '') : text);
  if (!m) return undefined;
  const fraction = m[7];
  if (mode === 'fractional' && fraction === undefined) return undefined;
  if (mode === 'whole' && fraction !== undefined) return undefined;
  if (m[8] !== '' && !formatter) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  if (formatter && (hour > 24 || minute > 59 || second > 59)) return undefined;
  let offset = 0;
  if (m[10] !== undefined) {
    const hours = Number(m[11]);
    const minutes = m[12] === undefined ? 0 : Number(m[12]);
    if (!formatter && (hours > 23 || minutes > 59)) return undefined;
    offset = (m[10] === '-' ? -1 : 1) * (hours * 60 + minutes);
  }
  const millis = fraction === undefined ? 0 : Number((fraction + '00').slice(0, 3));
  return ((daysFromCivil(year, month, day) * 24 + hour) * 60 + minute - offset) * 60000 + second * 1000 + millis;
}

// MARK: Equality

/**
 * Swift's synthesized `==` for values: same type and equal fields, recursively. `undefined` and a missing
 * field are the same (a nil optional); NaN is not equal to itself.
 */
export function isEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || a === null) return b === undefined || b === null;
  if (b === undefined || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!isEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Map) {
    const other = b as Map<unknown, unknown>;
    if (a.size !== other.size) return false;
    for (const [key, value] of a) if (!other.has(key) || !isEqual(value, other.get(key))) return false;
    return true;
  }
  if (a instanceof Set) {
    const other = b as Set<unknown>;
    if (a.size !== other.size) return false;
    for (const value of a) if (!other.has(value)) return false;
    return true;
  }
  if (a instanceof Date) return a.getTime() === (b as Date).getTime();
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const key of Object.keys(x)) if (!isEqual(x[key], y[key])) return false;
  for (const key of Object.keys(y)) if (x[key] === undefined && y[key] !== undefined && y[key] !== null) return false;
  return true;
}
