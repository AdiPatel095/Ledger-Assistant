import { DecodingError } from './codec.ts';
import type { JSONObject } from './codec.ts';
import { civilFromDays, daysFromCivil, daysInMonth, pad, swiftInt } from './support.ts';

/**
 * A calendar day with no time zone, encoded as "yyyy-MM-dd". Immutable. All arithmetic is whole-number
 * calendar math; a `Date` is only involved in `today()` and the `date` conversions.
 */
export class LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;

  constructor(year: number, month: number, day: number) {
    this.year = year;
    this.month = month;
    this.day = day;
  }

  /** Today's date on this machine's clock and time zone. */
  static today(now: Date = new Date()): LocalDate {
    return new LocalDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }

  /** Swift `LocalDate(_ string:)`: "2026-11-05", or undefined when it isn't a date. */
  static parse(text: string): LocalDate | undefined {
    const parts: number[] = [];
    for (const piece of text.split('-')) {
      if (piece === '') continue;
      const n = swiftInt(piece);
      if (n !== undefined) parts.push(n);
    }
    if (parts.length !== 3) return undefined;
    const [year, month, day] = parts as [number, number, number];
    if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
    return new LocalDate(year, month, day);
  }

  static decode(json: unknown, path = '$'): LocalDate {
    const date = typeof json === 'string' ? LocalDate.parse(json) : undefined;
    if (!date) throw new DecodingError(`${path}: invalid date ${JSON.stringify(json)}`);
    return date;
  }

  get description(): string {
    return `${pad(this.year, 4)}-${pad(this.month, 2)}-${pad(this.day, 2)}`;
  }

  toString(): string {
    return this.description;
  }

  encode(): string {
    return this.description;
  }

  toJSON(): string {
    return this.description;
  }

  /** Negative when `a` is earlier, positive when later, 0 when the same day. */
  static compare(a: LocalDate, b: LocalDate): number {
    return a.year - b.year || a.month - b.month || a.day - b.day;
  }

  /** Swift `min(a, b)`. */
  static min(a: LocalDate, b: LocalDate): LocalDate {
    return LocalDate.compare(b, a) < 0 ? b : a;
  }

  /** Swift `max(a, b)`. */
  static max(a: LocalDate, b: LocalDate): LocalDate {
    return LocalDate.compare(b, a) >= 0 ? b : a;
  }

  compare(other: LocalDate): number {
    return LocalDate.compare(this, other);
  }

  equals(other: LocalDate | undefined): boolean {
    return other !== undefined && LocalDate.compare(this, other) === 0;
  }

  isBefore(other: LocalDate): boolean {
    return LocalDate.compare(this, other) < 0;
  }

  isAfter(other: LocalDate): boolean {
    return LocalDate.compare(this, other) > 0;
  }

  /** Days since 1970-01-01. */
  get epochDay(): number {
    return daysFromCivil(this.year, this.month, this.day);
  }

  static fromEpochDay(days: number): LocalDate {
    const [year, month, day] = civilFromDays(days);
    return new LocalDate(year, month, day);
  }

  /** Midnight UTC; only for arithmetic and formatting in UTC. */
  get date(): Date {
    return new Date(this.epochDay * 86400000);
  }

  /** Swift `LocalDate(date:)`: the UTC day of an instant. */
  static fromDate(date: Date): LocalDate {
    return LocalDate.fromEpochDay(Math.floor(date.getTime() / 86400000));
  }

  /**
   * Swift `adding(days:)` and `adding(months:)`. Adding months clamps the day to the target month's length
   * (Jan 31 + 1 month = Feb 28/29).
   */
  adding(by: { days?: number; months?: number }): LocalDate {
    let out: LocalDate = this;
    if (by.months !== undefined) {
      const total = out.year * 12 + (out.month - 1) + by.months;
      const y = Math.trunc(total / 12);
      const m = (total % 12) + 1;
      const length = LocalDate.daysIn(y, m);
      out = new LocalDate(y, m, length < out.day ? length : out.day);
    }
    if (by.days !== undefined) out = LocalDate.fromEpochDay(out.epochDay + by.days);
    return out;
  }

  /** Swift `days(until:)`: whole days from this date to `until` (negative when it is earlier). */
  days(until: LocalDate): number {
    return until.epochDay - this.epochDay;
  }

  get monthKey(): MonthKey {
    return new MonthKey(this.year, this.month);
  }

  static daysIn(year: number, month: number): number {
    return daysInMonth(year, month);
  }

  /** Dates are immutable, so a copy is the date itself. */
  copy(): LocalDate {
    return this;
  }
}

/** A calendar month. Immutable. */
export class MonthKey {
  readonly year: number;
  readonly month: number;

  constructor(year: number, month: number) {
    this.year = year;
    this.month = month;
  }

  /** Swift `MonthKey(key:)`: "2026-11", or undefined. */
  static parse(key: string): MonthKey | undefined {
    const parts = key.split('-').filter((piece) => piece !== '');
    if (parts.length !== 2) return undefined;
    const year = swiftInt(parts[0]!);
    const month = swiftInt(parts[1]!);
    if (year === undefined || month === undefined || month < 1 || month > 12) return undefined;
    return new MonthKey(year, month);
  }

  static decode(json: unknown, path = '$'): MonthKey {
    const o = json as { year?: unknown; month?: unknown } | null;
    if (!o || typeof o !== 'object' || !Number.isInteger(o.year) || !Number.isInteger(o.month)) {
      throw new DecodingError(`${path}: invalid month`);
    }
    return new MonthKey(o.year as number, o.month as number);
  }

  encode(): JSONObject {
    return { year: this.year, month: this.month };
  }

  /** "2027-03": the key of a month change in `overrides`. */
  get key(): string {
    const { year, month } = this;
    if (year >= 1000 && year <= 9999 && month >= 1 && month <= 12) return `${year}-${month < 10 ? '0' : ''}${month}`;
    return `${pad(year, 4)}-${pad(month, 2)}`;
  }

  toString(): string {
    return this.key;
  }

  static compare(a: MonthKey, b: MonthKey): number {
    return a.year - b.year || a.month - b.month;
  }

  compare(other: MonthKey): number {
    return MonthKey.compare(this, other);
  }

  equals(other: MonthKey | undefined): boolean {
    return other !== undefined && this.year === other.year && this.month === other.month;
  }

  isBefore(other: MonthKey): boolean {
    return MonthKey.compare(this, other) < 0;
  }

  isAfter(other: MonthKey): boolean {
    return MonthKey.compare(this, other) > 0;
  }

  get first(): LocalDate {
    return new LocalDate(this.year, this.month, 1);
  }

  get last(): LocalDate {
    return new LocalDate(this.year, this.month, this.dayCount);
  }

  get dayCount(): number {
    return LocalDate.daysIn(this.year, this.month);
  }

  adding(by: { months: number }): MonthKey {
    return this.first.adding({ months: by.months }).monthKey;
  }

  contains(d: LocalDate): boolean {
    return d.year === this.year && d.month === this.month;
  }

  copy(): MonthKey {
    return this;
  }
}
