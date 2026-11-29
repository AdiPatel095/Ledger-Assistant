// This device's copy of the records (IndexedDB), as the iPhone app kept one on disk: the app opens with the
// last synced data at once, works without the server, and edits made offline are sent when it's back.
// Nothing is kept in a dry run. Settings › "Erase this browser" removes it.

const NAME = 'ledger';
const STORE = 'kv';
const KEY = 'records';

export interface Saved {
  /** Every record as the server's wire format. */
  records: unknown[];
  cursor: number;
  /** Keys of records changed here and not yet accepted by the server. */
  dirty: string[];
  savedAt: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** The saved copy, or nothing (first visit, private browsing, storage turned off). */
export async function load(): Promise<Saved | undefined> {
  try {
    if (typeof indexedDB === 'undefined') return undefined;
    const saved = await run<Saved | undefined>('readonly', (s) => s.get(KEY) as IDBRequest<Saved | undefined>);
    return saved && Array.isArray(saved.records) ? saved : undefined;
  } catch {
    return undefined;
  }
}

let timer = 0;
let latest: (() => Saved) | undefined;

/** Saves soon (once for a burst of changes). */
export function saveSoon(snapshot: () => Saved): void {
  latest = snapshot;
  if (timer) return;
  timer = window.setTimeout(() => {
    timer = 0;
    const take = latest;
    latest = undefined;
    if (!take || typeof indexedDB === 'undefined') return;
    void run('readwrite', (s) => s.put(take(), KEY)).catch(() => { /* storage full or off: the server still has everything */ });
  }, 1000);
}

/** Forgets this device's copy. */
export async function forget(): Promise<void> {
  try {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(NAME);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
  } catch {
    // Nothing kept.
  }
}
