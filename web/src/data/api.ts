// Talking to the Ledger server. Every call carries the access token (once this browser has one) and a
// stable id for this browser, which the server uses to tell devices apart.

/**
 * A dry run (`?dry=1` in the address): the app reads as usual but sends nothing that changes anything, so
 * a screen can be tried against real data. Edits show on the page and are gone on reload.
 */
export const DRY = new URLSearchParams(location.search).has('dry');

const TOKEN_KEY = 'ledger.token';
const DEVICE_KEY = 'ledger.device';

export function token(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Remembers the access token in this browser, or forgets it when given null. */
export function setToken(value: string | null): void {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value.trim());
    else localStorage.setItem(TOKEN_KEY, '');
  } catch {
    // Private browsing: the token lasts for this page only.
  }
}

/** A link opened on the Mac can carry the token after `#token=`: remember it and clean the address. */
export function adoptTokenFromAddress(): void {
  const match = /[#&]token=([^&]+)/.exec(location.hash);
  if (!match) return;
  setToken(decodeURIComponent(match[1]));
  history.replaceState(null, '', location.pathname + location.search);
}

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = `web-${crypto.randomUUID()}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'web-private';
  }
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Options {
  signal?: AbortSignal;
  /** A non-JSON body (a recording, a file), with its content type. */
  raw?: BodyInit;
  contentType?: string;
}

/** `await api('GET', '/api/records?after=0')`. Throws `ApiError` carrying the server's own message. */
export async function api<T>(method: string, path: string, body?: unknown, options: Options = {}): Promise<T> {
  if (DRY && method !== 'GET') throw new ApiError(0, 'Dry run: nothing was sent to the server.');
  const headers: Record<string, string> = { 'X-Ledger-Device': deviceId() };
  const t = token();
  if (t) headers.Authorization = `Bearer ${t}`;
  let payload: BodyInit | undefined = options.raw;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  } else if (options.contentType) {
    headers['Content-Type'] = options.contentType;
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: payload, signal: options.signal });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(0, "Can't reach the Ledger server. Check that your Mac is on.");
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const message = (data as { error?: string } | undefined)?.error ?? `The server answered ${res.status}.`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}
