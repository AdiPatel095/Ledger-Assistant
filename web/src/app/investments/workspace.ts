// What the Investments area knows and can ask the server to do: the broker and research state, the Robinhood
// sign-in in progress, and what the page is looking at. Every call goes through `api()`, so a dry run sends
// nothing: reading works, and every action answers "Dry run: nothing was sent to the server."

import { useEffect } from '@ledger/view';
import { create } from '@ledger/store';
import { InvestmentState, InvestmentTicket, RobinhoodConnection, RobinhoodConnectionStatus } from '../../core/index.ts';
import { api, ApiError } from '../../data/api.ts';

interface Workspace {
  state?: InvestmentState;
  /** What went wrong last, in words. */
  error?: string;
  /** The error came from reading the state, so the next good read clears it. */
  loadFailed: boolean;
  /** A request that changes something is on its way. */
  working: boolean;
  /** A Robinhood sign-in that has been started and not finished. */
  connection?: RobinhoodConnection;
  checking: boolean;

  load: () => Promise<void>;
  /** `POST /api/investments/<path>`, then reads the state again. Resolves to what went wrong, if anything. */
  action: (path: string, body?: Record<string, string>) => Promise<string | undefined>;
  /** Starts sign-in: in Chrome on the Mac (it returns by itself), or from this browser (an address to open). */
  connect: (onMac: boolean) => Promise<void>;
  /** Finishes sign-in with the return address copied from the browser. */
  finish: (returnAddress: string) => Promise<void>;
  /** Asks whether the sign-in has come back. Does nothing unless one is in progress. */
  checkConnection: () => Promise<void>;
  cancelConnection: () => Promise<void>;
  preview: (order: { symbol: string; side: string; quantity: string; limitPrice: string }) => Promise<InvestmentTicket>;
  confirm: (id: string) => Promise<InvestmentTicket>;
  dismiss: () => void;
}

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** The last state as the server sent it, to tell a change from a repeat. */
let lastRead = '';

export const useInvestments = create<Workspace>((set, get) => ({
  loadFailed: false,
  working: false,
  checking: false,

  load: async () => {
    try {
      const json = await api<unknown>('GET', '/api/investments');
      // The same answer as last time leaves the page as it is, so nothing redraws every half minute.
      const text = JSON.stringify(json);
      const state = text === lastRead && get().state ? get().state! : InvestmentState.decode(json);
      lastRead = text;
      set((s) => (s.loadFailed ? { state, error: undefined, loadFailed: false } : s.state === state ? s : { state }));
    } catch (error) {
      const missing = error instanceof ApiError && error.status === 404;
      set({ loadFailed: true, error: missing ? 'Investments needs the updated Ledger server. Restart it on your Mac once LEA has finished its request.' : words(error) });
    }
  },

  action: async (path, body = {}) => {
    set({ working: true, error: undefined, loadFailed: false });
    try {
      await api('POST', `/api/investments/${path}`, body);
      await get().load();
      return undefined;
    } catch (error) {
      set({ error: words(error) });
      return words(error);
    } finally {
      set({ working: false });
    }
  },

  connect: async (onMac) => {
    set({ working: true, error: undefined, loadFailed: false });
    try {
      const connection = RobinhoodConnection.decode(await api<unknown>('POST', '/api/investments/connect', { browser: onMac ? 'mac' : 'device' }));
      // Only Robinhood's own sign-in page over HTTPS is ever offered as a link.
      if (!connection.authorizationURL) throw new Error("The server's sign-in address isn't Robinhood's. Nothing was opened.");
      set({ connection });
    } catch (error) {
      set({ error: words(error) });
    } finally {
      set({ working: false });
    }
  },

  finish: async (returnAddress) => {
    const { connection } = get();
    if (!connection?.acceptsReturnAddress(returnAddress)) {
      set({ error: 'Paste the full 127.0.0.1 return address from the browser after choosing Allow.' });
      return;
    }
    set({ working: true, error: undefined });
    try {
      await api('POST', '/api/investments/connect/complete', { callback: returnAddress.trim() });
      set({ connection: undefined });
      await get().load();
    } catch (error) {
      set({ error: words(error) });
      return;
    } finally {
      set({ working: false });
    }
    if (get().state?.connected) await get().action('positions/refresh');
  },

  checkConnection: async () => {
    const { connection, working, checking } = get();
    if (!connection || working || checking) return;
    set({ checking: true });
    try {
      const { status } = RobinhoodConnectionStatus.decode(await api<unknown>('GET', '/api/investments/connect/status'));
      if (status === 'connected') {
        set({ connection: undefined, error: undefined });
        await get().load();
        if (get().state?.connected) await get().action('positions/refresh');
      } else if (status === 'failed' || status === 'expired' || status === 'idle') {
        set({ connection: undefined, error: status === 'failed' ? 'Robinhood did not finish sign-in. Start a new connection in desktop Chrome.' : 'The connection attempt ended. Connect again.' });
      }
    } catch (error) {
      set({ error: words(error) });
    } finally {
      set({ checking: false });
    }
  },

  cancelConnection: async () => {
    set({ working: true, error: undefined });
    try {
      await api('POST', '/api/investments/connect/cancel', {});
      set({ connection: undefined });
    } catch (error) {
      set({ error: words(error) });
    } finally {
      set({ working: false });
    }
  },

  preview: async (order) => InvestmentTicket.decode(await api<unknown>('POST', '/api/investments/orders/preview', order)),
  confirm: async (id) => InvestmentTicket.decode(await api<unknown>('POST', '/api/investments/orders/confirm', { id })),
  dismiss: () => set({ error: undefined, loadFailed: false }),
}));

/**
 * Keeps the state fresh while the area is open: every 30 seconds, every 3 while the server is working, and
 * watches a sign-in in progress.
 */
export function useLive(): void {
  useEffect(() => {
    let alive = true, timer = 0, next = 0;
    const tick = async () => {
      const w = useInvestments.getState();
      await w.checkConnection();
      if (alive && Date.now() >= next && !document.hidden) {
        await w.load();
        next = Date.now() + (useInvestments.getState().state?.job?.isRunning ? 3000 : 30_000);
      }
      if (alive) timer = window.setTimeout(() => void tick(), 2000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
}

/** Nothing that changes the account may start while a request or a server job is running. */
export function useBusy(): boolean {
  return useInvestments((s) => s.working || !!s.state?.job?.isRunning);
}

export type View = 'security' | 'sector' | 'bet';

interface Lens {
  /** How the stage and the table arrange what you hold. */
  view: View;
  setView: (view: View) => void;
  order: 'size' | 'room';
  setOrder: (order: 'size' | 'room') => void;
  /** The security under the pointer: every place it shows on the page lights up. */
  hot: string | null;
  /** Where the pointer is, so that place doesn't scroll itself. */
  hotFrom: 'field' | 'table' | 'research' | null;
  setHot: (symbol: string | null, from?: 'field' | 'table' | 'research') => void;
  /** One bet picked out: the rest of the stage steps back and the table keeps to it. */
  focus: string | null;
  toggleFocus: (bet: string) => void;
}

export const useLens = create<Lens>((set) => ({
  view: 'security',
  setView: (view) => set({ view }),
  order: 'size',
  setOrder: (order) => set({ order }),
  hot: null,
  hotFrom: null,
  setHot: (hot, from) => set((s) => (s.hot === hot ? s : { hot, hotFrom: hot ? from ?? null : null })),
  focus: null,
  toggleFocus: (bet) => set((s) => ({ focus: s.focus === bet ? null : bet })),
}));
