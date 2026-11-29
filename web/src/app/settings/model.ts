// What Settings works with, whatever the design: how this browser reaches the server, the export, the
// addresses for other devices, and the bank connections (Plaid, on the Mac).

import { useCallback, useEffect, useRef, useState } from '@ledger/view';
import { AccountKind, DebtKind, type LedgerData } from '../../core/index.ts';
import { api, ApiError, DRY } from '../../data/api.ts';
import { forget } from '../../data/local.ts';
import { useLedger } from '../../data/store.ts';
import type { Appearance } from '../shell.ts';
import { clock, localDay } from './time.ts';

/** Where this browser reaches the server, in words. */
export function connection(host: string): string {
  const name = host.replace(/:\d+$/, '');
  if (name === 'localhost' || name === '127.0.0.1' || name === '[::1]') return 'this Mac';
  return name.endsWith('.ts.net') ? 'Tailscale' : name.endsWith('.local') ? 'the home network' : host;
}

export const APPEARANCES: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** The text sizes the slider runs between, as multiples of the browser's own. */
export const MIN_SIZE = 0.8, MAX_SIZE = 2;
/** The text size a window of this width gets when none is chosen. */
export const automaticScale = (): number => (window.innerWidth >= 3000 ? 1.35 : 1);

/** What the server holds, by kind, largest counts first as the stage lists them. */
export function recordCounts(data: LedgerData): [string, number][] {
  return [
    ['transactions', data.transactions.length], ['categories', data.allCategories.length], ['accounts', data.accounts.length],
    ['debts', data.debts.length], ['goals', data.goals.length], ['scenarios', data.scenarios.length],
  ];
}

/** Everything the server holds, saved by the browser as one JSON file. Says what happened, or what went wrong. */
export async function exportEverything(): Promise<{ text: string; bad?: boolean }> {
  try {
    const body = await api<{ exportedAt?: string; records?: unknown[] }>('GET', '/api/export');
    const when = new Date();
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `ledger-backup-${localDay(when)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return { text: `Saved ${(body.records?.length ?? 0).toLocaleString('en-US')} records to your downloads at ${clock(when)}.` };
  } catch (error) {
    return { text: error instanceof ApiError ? error.message : "The export couldn't be saved.", bad: true };
  }
}

/**
 * Forgets everything this browser keeps for Ledger: the sign-in, the appearance and text size, LEA's place,
 * and its name for this browser. The server's copy of the data is not touched.
 */
export function eraseBrowser(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('ledger.')) localStorage.removeItem(key);
  } catch {
    // Private browsing keeps nothing to erase.
  }
  // The device's copy of the records and the app's saved files go too.
  void Promise.all([
    forget(),
    typeof caches === 'undefined' ? undefined : caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith('ledger-')).map((n) => caches.delete(n)))),
  ]).catch(() => undefined).finally(() => location.reload());
}

/**
 * The addresses to open Ledger at: the server's own computer, and the address this page came from when that is
 * another one (the home network's `name.local`, or Tailscale's HTTPS name from `tailscale serve --https=443`,
 * which the phone needs for the microphone and to add the app to the Home Screen).
 */
export function addresses(origin: string | undefined = globalThis.location?.origin): { where: string; address: string }[] {
  const list = [{ where: 'On the computer running Ledger', address: 'http://localhost:4790' }];
  const host = origin ? origin.replace(/^[a-z]+:\/\//, '') : '';
  if (origin && connection(host) !== 'this Mac') list.push({ where: `This address (${connection(host)})`, address: origin });
  return list;
}

export const ADDRESSES = addresses();

/* ------------------------------------------------------------------------------------------------------ */
/* Banks                                                                                                    */

/** `GET /api/plaid`: the linked banks, whether a link is being finished, and what the classifier has learned. */
export interface PlaidStatus {
  configured: boolean;
  env: string | null;
  linking: boolean;
  items: {
    id: string; institution: string; lastSync: string | null; error: string | null; accounts: { name?: string; type?: string; mask?: string }[];
    /** Whether the bank shares what its cards and loans cost (rate and minimum payment); null when it has none. */
    terms?: { status: 'ok' | 'none' | 'consent' | 'unsupported' | 'unavailable'; message?: string } | null;
    /** What the bank offers through Plaid that it hasn't been allowed to share yet (Plaid's product names). */
    notShared?: string[];
    /** Whether the bank shares its statements, and each account's latest one beside Ledger's records. */
    statements?: { status: 'ok' | 'consent' | 'unsupported' | 'unavailable'; message?: string; latest?: BankStatement[] } | null;
  }[];
  toReview: number;
  classifier: { trainedOn: number; merchants: number; labels: number };
}
interface SyncResult { added: number; modified: number; removed: number; errors: string[] }

/** An account's latest statement as the server read it (`server/src/statements.ts`). */
export interface BankStatement {
  mask: string | null;
  year: number;
  month: number;
  read: {
    kind: 'card' | 'account'; opening?: string; closing?: string; previousBalance?: number; newBalance?: number;
    payments?: number; purchases?: number; fees?: number; interest?: number; minimumDue?: number; dueDate?: string;
    rates: { name: string; aprPct: number; balance?: number; interest?: number; until?: string }[];
  };
  /** A figure the statement states beside the same figure from the records. */
  checks: { what: 'balance' | 'payments' | 'purchases' | 'interest'; statement: number; ledger: number }[];
}

const SHARED: Record<string, string> = {
  auth: 'account numbers', identity: 'owner details', investments: 'investments', liabilities: 'card rates', signal: 'payment checks', transactions: 'transactions',
};
/** "investments, account numbers": what a bank could still share, in plain words. */
export const notSharedWords = (products: string[] | undefined): string => (products ?? []).map((p) => SHARED[p] ?? p).join(', ');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11-09" as "Nov 9", with the year when it isn't this one. */
const day = (iso: string | undefined): string => {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}${Number(m[1]) === new Date().getFullYear() ? '' : `, ${m[1]}`}`;
};
const dollars = (n: number): string => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** A statement in a line's worth of words: which account and period, what it states, and where the records differ. */
export function statementLine(s: BankStatement): { account: string; period: string; facts: string[]; apart: string[] } {
  const r = s.read;
  const rate = r.rates.find((x) => /purchase/i.test(x.name)) ?? r.rates[0];
  const facts = [
    r.newBalance !== undefined ? `${dollars(r.newBalance)} ${r.kind === 'card' ? 'owed' : 'at the close'}` : '',
    rate ? `${rate.aprPct}% on ${rate.name.toLowerCase()}${rate.until ? ` until ${day(rate.until)}` : ''}` : '',
    r.minimumDue ? `${dollars(r.minimumDue)} minimum${r.dueDate ? ` by ${day(r.dueDate)}` : ''}` : '',
  ].filter(Boolean);
  const apart = s.checks.filter((c) => Math.abs(c.statement - c.ledger) >= 0.01)
    .map((c) => `${c.what} ${dollars(Math.abs(c.statement - c.ledger))} ${c.ledger < c.statement ? 'short' : 'over'}`);
  return {
    account: s.mask ? `••${s.mask}` : 'Account',
    period: r.closing ? `to ${day(r.closing)}` : `${MONTHS[s.month - 1]} ${s.year}`,
    facts, apart,
  };
}

/** An account or a card of a bank, as Ledger keeps it. */
export interface KeptAccount { name: string; mask: string; type: string; balance: number }

/** The page is running inside the iPhone or Mac app, which hands any page off the server to the browser itself. */
const inApp = (): boolean => !!(window as { webkit?: { messageHandlers?: { ledger?: unknown } } }).webkit?.messageHandlers?.ledger;

/**
 * A tab opened at the moment of the press, to send to Plaid once its address is known (a browser only lets a
 * page open a tab while it is answering a press). The app has no tabs, and a dry run opens nothing.
 */
const blankTab = (): Window | null => (DRY || inApp() ? null : window.open('', '_blank'));

/** Sends the tab to an outside page. In the app the page itself is sent there: the app opens it in the browser and stays put. */
function leaveTo(url: string, tab: Window | null): void {
  if (tab) tab.location.href = url;
  else if (inApp()) window.location.href = url;
  else window.open(url, '_blank', 'noopener');
}

const message = (error: unknown) => (error instanceof ApiError ? error.message : 'Something went wrong reaching the server.');

/**
 * Bank connections (Plaid, on the Mac): the linked banks and their accounts, connecting one through
 * Plaid's own page, syncing now, disconnecting, and what the category classifier has learned. Everything
 * but reading the status changes something on the server, so a dry run refuses it.
 */
export function useBanks() {
  const sync = useLedger((s) => s.sync);
  const data = useLedger((s) => s.data);
  const [status, setStatus] = useState<PlaidStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<'connect' | 'sync' | 'waiting' | null>(null);
  const waiting = useRef(0);

  const refresh = useCallback(async (): Promise<PlaidStatus | null> => {
    try {
      const next = await api<PlaidStatus>('GET', '/api/plaid');
      setStatus(next);
      setProblem(next.configured ? null : "Plaid's keys aren't set up on the Mac, so banks can't be connected yet.");
      return next;
    } catch (error) {
      setProblem(message(error));
      return null;
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => clearTimeout(waiting.current);
  }, [refresh]);

  // The Mac finishes a connection in the background once Plaid's page is done: watch for the new bank
  // (every 2 seconds, for up to 10 minutes), then pull its transactions.
  const waitForBank = (before: number, tries = 0) => {
    waiting.current = window.setTimeout(async () => {
      const next = await refresh();
      if (next && next.items.length > before) {
        setBusy(null);
        setNote('Connected. Its transactions are being imported.');
        window.setTimeout(() => { void sync().then(refresh); }, 8000);
      } else if (tries < 300) waitForBank(before, tries + 1);
      else {
        setBusy(null);
        setNote(null);
      }
    }, 2000);
  };
  const stopWaiting = () => {
    clearTimeout(waiting.current);
    setBusy(null);
    setNote(null);
  };

  const connect = async () => {
    setProblem(null);
    setNote(null);
    setBusy('connect');
    // The tab has to open during the press itself, or the browser blocks it; it gets its address once
    // the server has made the link. A dry run never gets that far, so it opens nothing.
    const tab = blankTab();
    try {
      const link = await api<{ url: string; linkToken: string }>('POST', '/api/plaid/link');
      leaveTo(link.url, tab);
      setBusy('waiting');
      setNote("Finish connecting on Plaid's page.");
      waitForBank(status?.items.length ?? 0);
    } catch (error) {
      tab?.close();
      setBusy(null);
      setProblem(message(error));
    }
  };
  // Re-opens a connected bank on Plaid's page so it can share its cards' rates and minimum payments.
  const allowTerms = async (id: string) => {
    setProblem(null);
    setNote(null);
    const tab = blankTab();
    try {
      const link = await api<{ url: string; linkToken: string }>('POST', '/api/plaid/link', { item: id });
      leaveTo(link.url, tab);
      setNote("Finish on Plaid's page.");
    } catch (error) {
      tab?.close();
      setProblem(message(error));
    }
  };
  // The same, asking the bank for its statements as well.
  const allowStatements = async (id: string) => {
    setProblem(null);
    setNote(null);
    const tab = blankTab();
    try {
      const link = await api<{ url: string; linkToken: string }>('POST', '/api/plaid/link', { item: id, statements: true });
      leaveTo(link.url, tab);
      setNote("Finish on Plaid's page.");
    } catch (error) {
      tab?.close();
      setProblem(message(error));
    }
  };
  const syncNow = async () => {
    setProblem(null);
    setBusy('sync');
    try {
      const r = await api<SyncResult>('POST', '/api/plaid/sync');
      setNote(`${r.added} new, ${r.modified} updated, ${r.removed} removed, at ${clock(Date.now())}.${r.errors.length ? ` ${r.errors.join(' ')}` : ''}`);
      await sync();
      await refresh();
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(null);
    }
  };
  const disconnect = async (id: string) => {
    setProblem(null);
    try {
      await api('DELETE', `/api/plaid/items/${encodeURIComponent(id)}`);
      await refresh();
    } catch (error) {
      setProblem(message(error));
    }
  };

  const items = status?.items ?? [];
  // What a bank holds, as Ledger keeps it: its accounts and cards are records named after the bank. Used
  // when the server lists no accounts for a bank of its own.
  const kept = (institution: string): KeptAccount[] => {
    const prefix = `${institution} `;
    const own = (name: string) => name.startsWith(prefix);
    const split = (name: string) => {
      const rest = name.slice(prefix.length), at = rest.lastIndexOf(' ••');
      return at < 0 ? { name: rest, mask: '' } : { name: rest.slice(0, at), mask: rest.slice(at + 1) };
    };
    return [
      ...data.accounts.filter((a) => !a.archived && own(a.name)).map((a) => ({ ...split(a.name), type: AccountKind.label(a.kind).toLowerCase(), balance: a.balance })),
      ...data.debts.filter((d) => !d.archived && own(d.name)).map((d) => ({ ...split(d.name), type: DebtKind.label(d.kind).toLowerCase(), balance: -d.balance })),
    ];
  };
  const listed = items.reduce((n, i) => n + (i.accounts.length || kept(i.institution).length), 0);

  return { status, items, problem, note, busy, listed, kept, connect, allowTerms, allowStatements, syncNow, disconnect, stopWaiting };
}
