// What To review works out and does, once for every design that shows it: the queue by merchant, what has
// been filed this sitting, and confirming, moving and undoing. No layout here.

import { useCallback, useMemo, useRef, useState } from '@ledger/view';
import { LocalDate, Merchant as MerchantName, ReviewQueue, type FlowKind, type LedgerData, type ReviewGroup, type Transaction } from '../../core/index.ts';
import { api } from '../../data/api.ts';
import { useLedger } from '../../data/store.ts';
import { plural } from '../../ui/format.ts';
import { catColor, shortDate } from '../month.ts';

/** Rows and blocks drawn at once; a longer queue shows the rest as one block until it comes up. */
export const LIMIT = 80;

/** Something done this sitting, kept so it can be undone: the transactions as they were before it. */
export interface Step { label: string; before: Transaction[] }

/** One merchant's waiting transactions (or, once filed, what was filed), as a block of the pile. */
export interface Block {
  id: string;
  merchant: string;
  total: number;
  count: number;
  /** The suggested (or filed) category's color; undefined when there is no suggestion. */
  color: string | undefined;
  /** What it is filed or suggested under, for the readout. */
  under: string;
  /** Money in or out, and the transactions it stands for (the laptop design draws each to scale). */
  kind: FlowKind;
  parts: { id: string; amount: number }[];
}

/** "3 charges, Mar 2 to Nov 9", with the year when it isn't this one. */
export function span(g: ReviewGroup, year: number): string {
  const day = (d: ReviewGroup['first']) => (d.year === year ? shortDate(d) : `${shortDate(d)}, ${d.year}`);
  return g.first.equals(g.last) ? `${g.count} charges on ${day(g.first)}` : `${g.count} charges, ${day(g.first)} to ${day(g.last)}`;
}

/** Transactions gathered into one block per merchant and category, in the order given. */
export function merchants(list: Transaction[], data: LedgerData): Block[] {
  const by = new Map<string, Block>();
  for (const t of list) {
    const id = `${MerchantName.key(t.payee)}|${t.categoryId ?? ''}`;
    let block = by.get(id);
    if (!block) {
      const group = data.group(t.categoryId);
      by.set(id, block = { id, merchant: t.payee || 'Transaction', total: 0, count: 0, color: group ? catColor(group.color) : undefined, under: `filed under ${data.path(t.categoryId) ?? 'no category'}`, kind: t.kind, parts: [] });
    }
    block.total += t.amount;
    block.count += 1;
    block.parts.push({ id: t.id, amount: t.amount });
  }
  return [...by.values()];
}

/** The queue's merchants as blocks of the pile; past `LIMIT` the rest stand as one block. */
export function queueBlocks(groups: ReviewGroup[], shown: ReviewGroup[], current: LedgerData): Block[] {
  const out: Block[] = shown.map((g) => {
    const group = current.group(g.categoryId);
    return {
      id: g.id, merchant: g.merchant, total: g.total, count: g.count, color: group ? catColor(group.color) : undefined, under: g.categoryId ? `suggested ${current.path(g.categoryId)}` : 'no suggestion yet',
      kind: g.kind, parts: g.transactions.map((t) => ({ id: t.id, amount: t.amount })),
    };
  });
  const rest = groups.slice(shown.length);
  if (rest.length) out.push({ id: 'rest', merchant: `${rest.length} more merchants`, total: rest.reduce((n, g) => n + g.total, 0), count: rest.reduce((n, g) => n + g.count, 0), color: undefined, under: 'further down the queue', kind: 'expense', parts: rest.flatMap((g) => g.transactions.map((t) => ({ id: t.id, amount: t.amount }))) });
  return out;
}

/**
 * The review queue and a sitting at it: the merchants waiting, confirming and moving them (one merchant,
 * one transaction, or everything suggested), undo for whatever was done since the page opened, what has
 * been filed this sitting, and asking the classifier again. `onAct` runs after anything is filed.
 */
export function useReviewQueue(onAct?: () => void) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const save = useLedger((s) => s.save);
  const sync = useLedger((s) => s.sync);
  const [log, setLog] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const today = useMemo(() => LocalDate.today(), []);
  const acted = useRef(onAct);
  acted.current = onAct;

  const groups = useMemo(() => ReviewQueue.groups(data), [data]);
  const shown = useMemo(() => (groups.length > LIMIT ? groups.slice(0, LIMIT) : groups), [groups]);
  const count = groups.reduce((n, g) => n + g.count, 0);
  const waiting = groups.reduce((n, g) => n + g.total, 0);
  const ready = groups.filter((g) => g.categoryId !== undefined);
  const unsure = groups.filter((g) => g.categoryId === undefined || (g.confidence ?? 1) < ReviewQueue.unsure).length;

  // Everything that has waited here during this sitting, in the order it first showed up.
  const sitting = useRef(new Set<string>());
  // The most money the pile has stood for: its scale, so it gets lower as the queue is cleared.
  const reference = useRef(0);
  const filed = useMemo(() => {
    for (const g of groups) for (const t of g.transactions) sitting.current.add(t.id);
    const byId = new Map(data.transactions.map((t) => [t.id, t]));
    const now = [...sitting.current].map((id) => byId.get(id)).filter((t): t is Transaction => !!t && !t.needsReview);
    return { blocks: merchants(now, current), count: now.length };
  }, [groups, data, current]);
  reference.current = Math.max(reference.current, waiting);

  // With nothing waiting and nothing filed just now, the last 30 days as they were filed.
  const recent = useMemo(() => {
    if (groups.length || filed.count) return { blocks: [] as Block[], count: 0, total: 0 };
    const from = today.adding({ days: -30 });
    const list = data.transactions.filter((t) => t.counts && !t.needsReview && !t.date.isBefore(from) && !t.date.isAfter(today)).reverse();
    return { blocks: merchants(list, current), count: list.length, total: list.reduce((n, t) => n + t.amount, 0) };
  }, [groups.length, filed.count, data, current, today]);

  const act = useCallback((label: string, before: Transaction[], after: Transaction[]) => {
    save(...after);
    setLog((l) => [...l.slice(-49), { label, before }]);
    acted.current?.();
  }, [save]);
  const waits = useRef(new Set<string>());
  waits.current = new Set(groups.map((g) => g.id));
  const confirm = useCallback((g: ReviewGroup) => {
    if (g.categoryId === undefined || !waits.current.has(g.id)) return;
    act(`Confirmed ${g.merchant} as ${current.path(g.categoryId) ?? 'its category'}`, g.transactions, g.transactions.map((t) => ReviewQueue.categorize(t, t.categoryId, data)));
  }, [act, data, current]);
  const move = useCallback((g: ReviewGroup, id: string) => {
    act(`Moved ${g.merchant} to ${current.path(id) ?? 'another category'}`, g.transactions, g.transactions.map((t) => ReviewQueue.categorize(t, id, data)));
  }, [act, data, current]);
  const confirmOne = (t: Transaction) => act(`Confirmed ${t.payee} as ${current.path(t.categoryId) ?? 'its category'}`, [t], [ReviewQueue.categorize(t, t.categoryId, data)]);
  const moveOne = (t: Transaction, id: string) => act(`Moved ${t.payee} to ${current.path(id) ?? 'another category'}`, [t], [ReviewQueue.categorize(t, id, data)]);
  const confirmAll = () => act(`Confirmed ${plural(ready.length, 'merchant')}`, ready.flatMap((g) => g.transactions), ready.flatMap((g) => g.transactions.map((t) => ReviewQueue.categorize(t, t.categoryId, data))));
  const steps = useRef(log);
  steps.current = log;
  const undo = useCallback(() => {
    const last = steps.current[steps.current.length - 1];
    if (!last) return;
    save(...last.before);
    setLog((l) => l.slice(0, -1));
  }, [save]);

  // Runs the classifier again over what's waiting, with everything confirmed since.
  async function resuggest() {
    setBusy(true);
    setNote(undefined);
    try {
      const reply = await api<{ changed: number }>('POST', '/api/categorize/resuggest');
      setNote(reply.changed === 0 ? 'No suggestion changed.' : `${plural(reply.changed, 'suggestion')} updated.`);
      await sync();
    } catch (error) {
      setNote((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return {
    data, current, today, groups, shown, count, waiting, ready, unsure,
    /** The most money that has waited this sitting: the pile's scale. */
    reference: reference.current,
    filed, recent, log, confirm, move, confirmOne, moveOne, confirmAll, undo, busy, note, resuggest,
  };
}
