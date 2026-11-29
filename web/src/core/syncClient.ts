import { DecodingError, arr, bool, fields, int, oneOf, opt, str } from './codec.ts';
import type { Decoded, JSONObject } from './codec.ts';
import { Envelope } from './records.ts';
import { parseISO8601 } from './support.ts';

// The wire types of `SyncClient.swift`: the replies of `/api/records` and the LEA endpoints (`/api/lea`).
// Its networking (`SyncClient`, `SyncConfig`, `SyncError`) and `Pairing` are not ported.

const envelopes = arr((value, path) => Envelope.decode(value, path));

/** `POST /api/records` reply. */
export class PushResponse {
  accepted: number;
  /** Server copies of records the server already had a newer version of. */
  conflicts: Envelope[];
  cursor: number;

  constructor(init: { accepted: number; conflicts: Envelope[]; cursor: number }) {
    this.accepted = init.accepted;
    this.conflicts = init.conflicts;
    this.cursor = init.cursor;
  }

  static decode(value: unknown, path = '$'): PushResponse {
    return new PushResponse(fields(value, { accepted: int, conflicts: envelopes, cursor: int }, path));
  }
}

/** `GET /api/records?after=` reply. */
export class PullResponse {
  records: Envelope[];
  cursor: number;
  more: boolean;

  constructor(init: { records: Envelope[]; cursor: number; more: boolean }) {
    this.records = init.records;
    this.cursor = init.cursor;
    this.more = init.more;
  }

  static decode(value: unknown, path = '$'): PullResponse {
    return new PullResponse(fields(value, { records: envelopes, cursor: int, more: bool }, path));
  }
}

const leaAttachment = { name: str, contentType: str, size: int };
/** A file that went with a request, as the server lists it. */
export type LeaAttachment = Decoded<typeof leaAttachment>;
export const LeaAttachment = {
  decode: (json: unknown, path = '$'): LeaAttachment => fields(json, leaAttachment, path),
};

/** Swift `LeaJob.Status`. */
export type LeaJobStatus = 'running' | 'done' | 'failed';
export const LeaJobStatus = {
  allCases: ['running', 'done', 'failed'] as readonly LeaJobStatus[],
};

const leaJob = {
  id: str,
  text: str,
  status: oneOf(LeaJobStatus.allCases),
  say: opt(str),
  applied: opt(int),
  error: opt(str),
  threadId: opt(str),
  attachments: opt(arr((value, path) => LeaAttachment.decode(value, path))),
  createdAt: opt(str),
  finishedAt: opt(str),
  kind: opt(str),
};
const leaJobKeys = Object.keys(leaJob);

function instant(text: string | undefined): Date | undefined {
  const millis = text === undefined ? undefined : parseISO8601(text, 'either');
  return millis === undefined ? undefined : new Date(millis);
}

/** A request to LEA and its outcome (`server/src/lea.ts` `Job`). */
export class LeaJob {
  id!: string;
  text!: string;
  status!: LeaJobStatus;
  /** What LEA did, in one sentence (or a question back). */
  say: string | undefined;
  applied: number | undefined;
  error: string | undefined;
  threadId: string | undefined;
  attachments: LeaAttachment[] | undefined;
  createdAt: string | undefined;
  finishedAt: string | undefined;
  /** "reset": marks where a new conversation started. */
  kind: string | undefined;

  constructor(init: Decoded<typeof leaJob>) {
    Object.assign(this, init);
  }

  get isConversationStart(): boolean {
    return this.kind === 'reset';
  }

  get created(): Date | undefined {
    return instant(this.createdAt);
  }

  get finished(): Date | undefined {
    return instant(this.finishedAt);
  }

  static decode(json: unknown, path = '$'): LeaJob {
    return new LeaJob(fields(json, leaJob, path));
  }

  encode(): JSONObject {
    const out: JSONObject = {};
    for (const key of leaJobKeys) {
      const value = (this as unknown as Record<string, JSONObject[string] | undefined>)[key];
      if (value !== undefined && value !== null) out[key] = value;
    }
    return out;
  }

  toJSON(): JSONObject {
    return this.encode();
  }
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | (b >> 4)]!;
    out += i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)]! : '=';
    out += i + 2 < bytes.length ? alphabet[c & 63]! : '=';
  }
  return out;
}

function fromBase64(text: string, path: string): Uint8Array {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new DecodingError(`${path}: invalid Base64`);
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - padding);
  let n = 0;
  for (let i = 0; i < text.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (text[i + k] === '=' ? 0 : alphabet.indexOf(text[i + k]!)));
    const word = (v[0]! << 18) | (v[1]! << 12) | (v[2]! << 6) | v[3]!;
    for (const shift of [16, 8, 0]) if (n < out.length) out[n++] = (word >> shift) & 255;
  }
  return out;
}

/** The encoded bytes travel with a typed chat request; the server keeps them private on the Mac. */
export class LeaUpload {
  name: string;
  contentType: string;
  data: Uint8Array;

  constructor(init: { name: string; contentType: string; data: Uint8Array }) {
    this.name = init.name;
    this.contentType = init.contentType;
    this.data = init.data;
  }

  static decode(json: unknown, path = '$'): LeaUpload {
    const f = fields(json, { name: str, contentType: str, data: str }, path);
    return new LeaUpload({ name: f.name, contentType: f.contentType, data: fromBase64(f.data, `${path}.data`) });
  }

  /** The JSON the server expects: `data` as Base64, like Swift's `Data`. */
  encode(): JSONObject {
    return { name: this.name, contentType: this.contentType, data: base64(this.data) };
  }

  toJSON(): JSONObject {
    return this.encode();
  }
}
