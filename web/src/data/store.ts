// The app's data: every record from the server, kept in step with it. Edits are written here first, shown
// at once, and pushed to the server; the server's newer copies come back on the next pull.

import { create } from '@ledger/store';
import {
  Envelope, LedgerData, LocalDate, ProjectionCache, Records, Settings,
  type LedgerRecord, type ProjectionResult, type Scenario,
} from '../core/index.ts';
import { api, ApiError, DRY } from './api.ts';
import * as local from './local.ts';

export type SyncStatus =
  | { kind: 'loading' }
  | { kind: 'syncing' }
  | { kind: 'synced'; at: number }
  | { kind: 'failed'; message: string }
  | { kind: 'signedOut' };

interface PullPage { records: unknown[]; cursor: number; more: boolean }
interface PushReply { conflicts?: unknown[] }

interface LedgerState {
  /** Every record as it is for real. */
  data: LedgerData;
  /** What the app shows: the real data with the active scenario's own plan applied, when it has one. */
  current: LedgerData;
  /** Bumps whenever `data` changes; cheap to depend on. */
  version: number;
  ready: boolean;
  status: SyncStatus;
  sync: () => Promise<void>;
  save: (...records: LedgerRecord[]) => void;
  remove: (...records: LedgerRecord[]) => void;
  saveSettings: (change: (settings: Settings) => void) => void;
  /**
   * Saves plan inputs (incomes, budget groups, accounts, life events, the plan's own settings): into the
   * active scenario's own setup when it has one and holds that kind of record, otherwise for real. Use it
   * for anything edited from what `current` shows; `save` is for what is always real (transactions,
   * subcategories, bills, goals, debts, scenarios).
   */
  savePlan: (...records: LedgerRecord[]) => void;
  removePlan: (...records: LedgerRecord[]) => void;
  /** The projection for a scenario, shared by every chart and table that shows it. */
  projection: (scenario: Scenario | undefined) => ProjectionResult;
}

let envelopes = new Map<string, Envelope>();
const dirty = new Set<string>();
let cursor = 0;
let lastStamp = 0;
let running: Promise<void> | undefined;
let pushTimer = 0;
const cache = new ProjectionCache();

function rebuild(): Pick<LedgerState, 'data' | 'current' | 'version'> {
  const data = Records.data(envelopes.values());
  const active = data.activeScenario;
  return { data, current: data.applying(active?.plan ? active : undefined), version: useLedger.getState().version + 1 };
}

function stage(record: LedgerRecord, deleted: boolean): void {
  const key = Envelope.key((record.constructor as unknown as { recordType: Envelope['type'] }).recordType, record.id);
  // Strictly increasing timestamps, so two quick edits never tie.
  const now = Math.max(Date.now(), lastStamp + 1, (envelopes.get(key)?.updatedAt ?? 0) + 1);
  lastStamp = now;
  const envelope = Envelope.make(record, now, deleted);
  envelopes = new Map(envelopes).set(envelope.key, envelope);
  dirty.add(envelope.key);
}

/** Keeps this device's copy in step (not in a dry run). */
function keep(): void {
  if (DRY) return;
  local.saveSoon(() => ({ records: [...envelopes.values()].map((e) => e.encode()), cursor, dirty: [...dirty], savedAt: Date.now() }));
}

function schedulePush(): void {
  keep();
  if (DRY) return;
  clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => void useLedger.getState().sync(), 800);
}

function apply(incoming: unknown[]): boolean {
  if (!incoming.length) return false;
  const decoded: Envelope[] = [];
  for (const raw of incoming) {
    try {
      decoded.push(Envelope.decode(raw));
    } catch {
      // A record this version can't read: skip it rather than fail the whole pull.
    }
  }
  const { merged, changed } = Records.merge(envelopes, decoded);
  envelopes = merged;
  for (const e of decoded) if (envelopes.get(e.key)?.updatedAt === e.updatedAt) dirty.delete(e.key);
  return changed;
}

async function exchange(): Promise<boolean> {
  let changed = false;
  const outgoing = [...dirty].map((key) => envelopes.get(key)).filter((e): e is Envelope => !!e);
  if (outgoing.length && !DRY) {
    const reply = await api<PushReply>('POST', '/api/records', { records: outgoing.map((e) => e.encode()) });
    for (const e of outgoing) if (envelopes.get(e.key)?.updatedAt === e.updatedAt) dirty.delete(e.key);
    changed = apply(reply.conflicts ?? []) || changed;
  }
  let more = true;
  while (more) {
    const page = await api<PullPage>('GET', `/api/records?after=${cursor}&limit=2000`);
    changed = apply(page.records) || changed;
    cursor = Math.max(cursor, page.cursor);
    more = page.more;
  }
  return changed;
}

export const useLedger = create<LedgerState>((set, get) => ({
  data: new LedgerData(),
  current: new LedgerData(),
  version: 0,
  ready: false,
  status: { kind: 'loading' },

  sync: () => {
    running ??= (async () => {
      if (get().ready) set({ status: { kind: 'syncing' } });
      try {
        const changed = await exchange();
        set({ ...(changed || !get().ready ? rebuild() : {}), ready: true, status: { kind: 'synced', at: Date.now() } });
        keep();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) set({ status: { kind: 'signedOut' } });
        else set({ status: { kind: 'failed', message: (error as Error).message } });
      } finally {
        running = undefined;
      }
    })();
    return running;
  },

  save: (...records) => {
    for (const r of records) stage(r, false);
    set(rebuild());
    schedulePush();
  },

  remove: (...records) => {
    for (const r of records) stage(r, true);
    set(rebuild());
    schedulePush();
  },

  saveSettings: (change) => {
    const settings = get().data.resolvedSettings.copy();
    change(settings);
    get().save(settings);
  },

  savePlan: (...records) => {
    const scenario = get().data.activeScenario;
    if (!scenario?.plan) return get().save(...records);
    const plan = scenario.plan.copy();
    const real = records.filter((r) => !plan.put(r));
    get().save(...real, scenario.copy({ plan }));
  },

  removePlan: (...records) => {
    const scenario = get().data.activeScenario;
    if (!scenario?.plan) return get().remove(...records);
    const plan = scenario.plan.copy();
    const real = records.filter((r) => !plan.remove(r));
    if (real.length) get().remove(...real);
    if (real.length !== records.length) get().save(scenario.copy({ plan }));
  },

  projection: (scenario) => cache.result(get().data, scenario, LocalDate.today()),
}));

/** Keeps the data fresh: now, every 15 seconds while the page is visible, and when it comes back into view. */
export function startSync(): () => void {
  const tick = () => {
    if (document.visibilityState === 'visible') void useLedger.getState().sync();
  };
  // This device's copy first: the app shows the last synced data at once, even without the server.
  void (DRY ? Promise.resolve(undefined) : local.load()).then((saved) => {
    if (saved && !useLedger.getState().ready && envelopes.size === 0) {
      apply(saved.records);
      cursor = saved.cursor;
      for (const key of saved.dirty) if (envelopes.has(key)) dirty.add(key);
      useLedger.setState({ ...rebuild(), ready: true, status: { kind: 'synced', at: saved.savedAt } });
    }
    tick();
  });
  const timer = window.setInterval(tick, 15_000);
  document.addEventListener('visibilitychange', tick);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', tick);
  };
}

/** "Synced just now", "Syncing", or what went wrong. */
export function syncLabel(status: SyncStatus, now = Date.now()): { text: string; tone: 'ok' | 'busy' | 'bad' } {
  switch (status.kind) {
    case 'loading': return { text: 'Loading', tone: 'busy' };
    case 'syncing': return { text: 'Syncing', tone: 'busy' };
    case 'signedOut': return { text: 'Signed out', tone: 'bad' };
    case 'failed': return { text: status.message, tone: 'bad' };
    case 'synced': {
      const minutes = Math.floor((now - status.at) / 60_000);
      return { text: minutes < 1 ? 'Synced just now' : `Synced ${minutes} min ago`, tone: 'ok' };
    }
  }
}
