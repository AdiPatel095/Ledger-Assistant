// The offline worker: keeps this version of the app's files on the device, so Ledger opens from the Home
// Screen without the server (the records come from the device's own copy, see data/local.ts). The page is
// always asked of the server first; the app's files come from the saved copy. `/api/` is never cached.
// The server writes the build's version into this file, so a new build installs a new worker. A classic
// script (no imports), which every browser that installs Home Screen apps runs as a worker.

interface LedgerExtendableEvent extends Event { waitUntil(work: Promise<unknown>): void }
interface LedgerFetchEvent extends LedgerExtendableEvent { request: Request; respondWith(response: Response | Promise<Response>): void }
interface LedgerWorkerScope {
  addEventListener(type: 'install' | 'activate', listener: (event: LedgerExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: LedgerFetchEvent) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  location: Location;
}

const worker = self as unknown as LedgerWorkerScope;
const LEDGER_CACHE = 'ledger-__LEDGER_VERSION__';

worker.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(LEDGER_CACHE);
    const manifest = await (await fetch('/asset-manifest.json', { cache: 'no-store' })).json() as { files: string[] };
    // Fonts are many and only some are ever used: they are kept as the page asks for them.
    await cache.addAll(['/', ...manifest.files.filter((f) => !f.startsWith('/fonts/') || f === '/fonts/fonts.css')]);
    await worker.skipWaiting();
  })());
});

worker.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('ledger-') && name !== LEDGER_CACHE) await caches.delete(name);
    await worker.clients.claim();
  })());
});

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match('/', { cacheName: LEDGER_CACHE })) ?? Response.error()));
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(LEDGER_CACHE);
    const saved = await cache.match(request);
    if (saved) return saved;
    const response = await fetch(request);
    if (response.ok) void cache.put(request, response.clone());
    return response;
  })());
});

