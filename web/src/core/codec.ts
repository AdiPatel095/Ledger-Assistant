// JSON coding that behaves like Swift's synthesized `Codable`:
// - decoding: a required field must be present, not null and of the right type; an optional field may be
//   missing or null, but a present value of the wrong type fails; unknown fields are ignored;
// - encoding: nil optionals are left out.

/** Any JSON value (Swift `JSONValue`). */
export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };
export type JSONObject = { [key: string]: JSONValue };

/** Thrown when JSON doesn't match the type being decoded (Swift `DecodingError`). */
export class DecodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodingError';
  }
}

/** Thrown when a value can't be written as JSON (Swift `EncodingError`): NaN and infinity. */
export class EncodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EncodingError';
  }
}

export type Decoder<T> = (value: unknown, path: string) => T;
export type Spec = Record<string, Decoder<unknown>>;
export type Decoded<S extends Spec> = { [K in keyof S]: ReturnType<S[K]> };

function fail(path: string, expected: string, value: unknown): DecodingError {
  const found = value === undefined ? 'nothing' : value === null ? 'null' : Array.isArray(value) ? 'an array' : typeof value;
  return new DecodingError(`${path}: expected ${expected}, found ${found}`);
}

export const str: Decoder<string> = (value, path) => {
  if (typeof value !== 'string') throw fail(path, 'a string', value);
  return value;
};

/** Swift `Double`. */
export const num: Decoder<number> = (value, path) => {
  if (typeof value !== 'number') throw fail(path, 'a number', value);
  return value;
};

/** Swift `Int`: a whole number (3.0 is accepted, 3.5 is not). */
export const int: Decoder<number> = (value, path) => {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw fail(path, 'a whole number', value);
  return value;
};

export const bool: Decoder<boolean> = (value, path) => {
  if (typeof value !== 'boolean') throw fail(path, 'true or false', value);
  return value;
};

/** A Swift optional: missing or null is nil. */
export function opt<T>(inner: Decoder<T>): Decoder<T | undefined> {
  return (value, path) => (value === undefined || value === null ? undefined : inner(value, path));
}

export function arr<T>(inner: Decoder<T>): Decoder<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) throw fail(path, 'an array', value);
    return value.map((item, i) => inner(item, `${path}[${i}]`));
  };
}

/** A Swift `[String: T]`. */
export function dict<T>(inner: Decoder<T>): Decoder<Record<string, T>> {
  return (value, path) =>
    Object.fromEntries(Object.entries(object(value, path)).map(([key, item]) => [key, inner(item, `${path}.${key}`)]));
}

/** A Swift enum with string raw values. */
export function oneOf<T extends string>(cases: readonly T[]): Decoder<T> {
  return (value, path) => {
    if (typeof value !== 'string' || !(cases as readonly string[]).includes(value)) {
      throw fail(path, `one of ${cases.join(', ')}`, value);
    }
    return value as T;
  };
}

/** Any JSON value, null included (Swift `JSONValue`); only a missing key fails. */
export const json: Decoder<JSONValue> = (value, path) => {
  if (value === undefined) throw fail(path, 'a value', value);
  return value as JSONValue;
};

export function object(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw fail(path, 'an object', value);
  return value as Record<string, unknown>;
}

/** Decodes a JSON object field by field. */
export function fields<S extends Spec>(value: unknown, spec: S, path = '$'): Decoded<S> {
  const source = object(value, path);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(spec)) {
    const present = Object.prototype.hasOwnProperty.call(source, key);
    out[key] = spec[key]!(present ? source[key] : undefined, `${path}.${key}`);
  }
  return out as Decoded<S>;
}

/** A decoder for a plain struct. */
export function struct<S extends Spec>(spec: S): Decoder<Decoded<S>> {
  return (value, path) => fields(value, spec, path);
}

/** One value as JSON; `undefined` means "leave the field out". Values with an `encode()` method encode themselves. */
export function encodeValue(value: unknown): JSONValue | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => encodeValue(item) ?? null);
  if (typeof value !== 'object') return undefined;
  const encode = (value as { encode?: unknown }).encode;
  if (typeof encode === 'function') return (encode as () => JSONValue).call(value);
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      const encoded = encodeValue(item);
      return encoded === undefined ? [] : [[key, encoded] as [string, JSONValue]];
    }),
  );
}

/** The named fields of `source` as a JSON object, without the nil ones. */
export function encodeFields(source: object, keys: readonly string[]): JSONObject {
  const out: JSONObject = {};
  for (const key of keys) {
    const encoded = encodeValue((source as Record<string, unknown>)[key]);
    if (encoded !== undefined) out[key] = encoded;
  }
  return out;
}

/** Fails on NaN and infinity, which Swift's `JSONEncoder` refuses and `JSON.stringify` would turn into null. */
export function assertFinite(value: JSONValue, path = '$'): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new EncodingError(`${path}: ${value} can't be written as JSON`);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => assertFinite(item, `${path}[${i}]`));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) assertFinite(item, `${path}.${key}`);
  }
}

/** A deep copy: Swift assignment copies a value, JavaScript shares it. Values with a `copy()` method copy themselves. */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T;
  const copy = (value as { copy?: unknown }).copy;
  if (typeof copy === 'function') return (copy as () => T).call(value);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)])) as unknown as T;
}

/** Deep copies of an object's own fields, to build a changed copy from. */
export function cloneFields(source: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) out[key] = cloneValue((source as Record<string, unknown>)[key]);
  return out;
}
