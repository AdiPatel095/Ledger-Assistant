import { assertFinite, bool, fields, int, json, oneOf, opt, str } from './codec.ts';
import type { JSONObject, JSONValue } from './codec.ts';
import { LocalDate } from './localDate.ts';
import {
  Account,
  Category,
  Debt,
  Goal,
  IncomeSource,
  LedgerData,
  LifeEvent,
  RecordType,
  Recurring,
  Scenario,
  Settings,
  Transaction,
} from './models.ts';
import type { LedgerRecord, RecordClass } from './models.ts';
import { compareStrings, order } from './support.ts';

const envelopeSpec = {
  type: oneOf(RecordType.allCases),
  id: str,
  data: json,
  updatedAt: int,
  deleted: bool,
  seq: opt(int),
};

/** One synced record: the wire format shared with the server (`server/src/records.ts`). */
export class Envelope {
  type: RecordType;
  id: string;
  /** The record as JSON, so its payload survives a round trip even when this app version doesn't know every field. */
  data: JSONValue;
  /** Milliseconds since 1970, set by the device that made the change. Last writer wins. */
  updatedAt: number;
  deleted: boolean;
  /** Server sequence number; undefined until the server has accepted the record. */
  seq: number | undefined;

  constructor(init: { type: RecordType; id: string; data: JSONValue; updatedAt: number; deleted?: boolean; seq?: number | undefined }) {
    this.type = init.type;
    this.id = init.id;
    this.data = init.data;
    this.updatedAt = init.updatedAt;
    this.deleted = init.deleted ?? false;
    this.seq = init.seq;
  }

  get key(): string {
    return Envelope.key(this.type, this.id);
  }

  static key(type: RecordType, id: string): string {
    return `${type}:${id}`;
  }

  /** Wraps a record for syncing. Throws `EncodingError` when the record holds NaN or infinity. */
  static make(record: LedgerRecord, updatedAt: number, deleted = false): Envelope {
    const encoded = record.encode();
    assertFinite(encoded);
    const type = (record.constructor as unknown as { recordType: RecordType }).recordType;
    return new Envelope({ type, id: record.id, data: JSON.parse(JSON.stringify(encoded)) as JSONValue, updatedAt, deleted });
  }

  /** Reads an envelope from wire JSON; throws `DecodingError` when it isn't one. */
  static decode(value: unknown, path = '$'): Envelope {
    return new Envelope(fields(value, envelopeSpec, path));
  }

  encode(): JSONObject {
    const out: JSONObject = { type: this.type, id: this.id, data: this.data, updatedAt: this.updatedAt, deleted: this.deleted };
    if (this.seq !== undefined) out['seq'] = this.seq;
    return out;
  }

  toJSON(): JSONObject {
    return this.encode();
  }

  /** The record inside, or undefined when it is deleted, of another type, or doesn't decode. */
  decode<T extends LedgerRecord>(type: RecordClass<T>): T | undefined {
    if (this.type !== type.recordType || this.deleted) return undefined;
    try {
      return type.decode(this.data);
    } catch {
      return undefined;
    }
  }

  /** True when this should replace `other` (later write wins; ties keep the existing copy). */
  supersedes(other: Envelope): boolean {
    return this.updatedAt > other.updatedAt;
  }

  copy(): Envelope {
    return new Envelope({ ...this, data: JSON.parse(JSON.stringify(this.data)) as JSONValue });
  }
}

function bySortOrderThenName(a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }): number {
  return order(a.sortOrder, b.sortOrder) || compareStrings(a.name, b.name);
}

function byName(a: { name: string }, b: { name: string }): number {
  return compareStrings(a.name, b.name);
}

export const Records = {
  /**
   * Merges records from the server into the local set (keyed by `Envelope.key`). Returns the merged set and
   * whether anything changed; `local` and its envelopes are left untouched.
   */
  merge(local: ReadonlyMap<string, Envelope>, incoming: Iterable<Envelope>): { merged: Map<string, Envelope>; changed: boolean } {
    const out = new Map(local);
    let changed = false;
    for (const e of incoming) {
      const existing = out.get(e.key);
      if (existing) {
        if (e.supersedes(existing)) {
          out.set(e.key, e);
          changed = true;
        } else if (existing.updatedAt === e.updatedAt && existing.seq === undefined && e.seq !== undefined) {
          // Server acknowledged our own write.
          out.set(e.key, new Envelope({ ...existing, seq: e.seq }));
        }
      } else {
        out.set(e.key, e);
        changed = true;
      }
    }
    return { merged: out, changed };
  },

  /** Decodes every live record. Records that fail to decode (newer schema, corruption) are skipped, not fatal. */
  data(envelopes: Iterable<Envelope>): LedgerData {
    const d = new LedgerData();
    for (const e of envelopes) {
      if (e.deleted) continue;
      switch (e.type) {
        case 'account': {
          const r = e.decode(Account);
          if (r) d.accounts.push(r);
          break;
        }
        case 'category': {
          const r = e.decode(Category);
          if (r) (r.isBudgetGroup ? d.categories : d.subcategories).push(r);
          break;
        }
        case 'transaction': {
          const r = e.decode(Transaction);
          if (r) d.transactions.push(r);
          break;
        }
        case 'recurring': {
          const r = e.decode(Recurring);
          if (r) d.recurring.push(r);
          break;
        }
        case 'goal': {
          const r = e.decode(Goal);
          if (r) d.goals.push(r);
          break;
        }
        case 'debt': {
          const r = e.decode(Debt);
          if (r) d.debts.push(r);
          break;
        }
        case 'income': {
          const r = e.decode(IncomeSource);
          if (r) d.incomes.push(r);
          break;
        }
        case 'lifeEvent': {
          const r = e.decode(LifeEvent);
          if (r) d.lifeEvents.push(r);
          break;
        }
        case 'scenario': {
          const r = e.decode(Scenario);
          if (r) d.scenarios.push(r);
          break;
        }
        case 'settings':
          if (e.id === Settings.singletonID) d.settings = e.decode(Settings);
          break;
      }
    }
    d.accounts.sort(bySortOrderThenName);
    d.categories.sort(bySortOrderThenName);
    d.subcategories.sort(bySortOrderThenName);
    d.transactions.sort((a, b) => LocalDate.compare(b.date, a.date) || compareStrings(b.id, a.id));
    d.recurring.sort(byName);
    d.goals.sort(byName);
    d.debts.sort(byName);
    d.incomes.sort((a, b) => order(a.startYear, b.startYear) || compareStrings(a.name, b.name));
    d.lifeEvents.sort((a, b) => order(a.year, b.year) || compareStrings(a.name, b.name));
    d.scenarios.sort(bySortOrderThenName);
    return d.resolveAccess();
  },
};
