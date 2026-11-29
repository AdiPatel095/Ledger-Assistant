import { MotionConfig } from '@ledger/motion';
import { useCallback, useEffect, useMemo, useRef, useState } from '@ledger/view';
import { TransactionEditor, type Editing } from '../../app/spending/TransactionEditor.tsx';
import { LocalDate, ReviewQueue, type LedgerData, type ReviewGroup, type Transaction } from '../../core/index.ts';
import { api } from '../../data/api.ts';
import { useLedger } from '../../data/store.ts';
import { plural } from '../../ui/format.ts';
import { Reel } from '../kit.tsx';
import { LIMIT, merchants, useFiled, type Block } from './model.ts';
import { OneScene } from './One.tsx';
import { QueueScene } from './Queue.tsx';
import '../spending/editor.css.js';
import './review.css.js';

/** Something done this sitting, kept so it can be undone: the transactions as they were before it. */
interface Step { label: string; before: Transaction[] }

/** What both scenes of To review are given: the queue, the merchant the keys are on, and what can be done. */
export interface Sitting {
  data: LedgerData;
  current: LedgerData;
  today: LocalDate;
  groups: ReviewGroup[];
  /** The merchants drawn as rows (the first of a very long queue). */
  shown: ReviewGroup[];
  /** Transactions waiting, and what they come to. */
  count: number;
  waiting: number;
  /** Merchants with a suggestion, and how many are no better than a guess. */
  ready: ReviewGroup[];
  unsure: number;
  /** The most money that has waited at once this sitting: the tapes' scale, so the line shortens as it's cleared. */
  reference: number;
  filed: { blocks: Block[]; count: number; total: number };
  /** With nothing waiting and nothing filed just now: the last 30 days as they were filed. */
  recent: { blocks: Block[]; count: number; total: number };
  /** The merchant the keys are on, and the charge of it they're on in One by one. */
  selected: ReviewGroup | undefined;
  index: number;
  select: (id: string) => void;
  step: (by: 1 | -1) => void;
  at: string | null;
  setAt: (id: string | null) => void;
  confirm: (g: ReviewGroup) => void;
  move: (g: ReviewGroup, categoryId: string) => void;
  confirmOne: (t: Transaction) => void;
  moveOne: (t: Transaction, categoryId: string) => void;
  /** Confirming everything asks twice: the first press arms it for a few seconds. */
  confirmAll: () => void;
  sure: boolean;
  undo: () => void;
  last: string | undefined;
  edit: (t: Transaction) => void;
  resuggest: () => void;
  busy: boolean;
  note: string | undefined;
}

/**
 * To review: the bank transactions the classifier wasn't sure about. Two scenes: the queue, every merchant a
 * hatched piece of one tape that drops to the solid tape of what's filed as it's confirmed; and one merchant's
 * charges one by one. Both are worked from the keyboard, and everything done this sitting can be undone.
 */
export default function Review() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const save = useLedger((s) => s.save);
  const sync = useLedger((s) => s.sync);
  const [picked, setPicked] = useState<{ id: string; index: number } | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [log, setLog] = useState<Step[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const today = useMemo(() => LocalDate.today(), []);

  const groups = useMemo(() => ReviewQueue.groups(data), [data]);
  const shown = useMemo(() => (groups.length > LIMIT ? groups.slice(0, LIMIT) : groups), [groups]);
  const count = groups.reduce((n, g) => n + g.count, 0);
  const waiting = groups.reduce((n, g) => n + g.total, 0);
  const ready = useMemo(() => groups.filter((g) => g.categoryId !== undefined), [groups]);
  const unsure = groups.filter((g) => g.categoryId === undefined || (g.confidence ?? 1) < ReviewQueue.unsure).length;
  const filed = useFiled(groups, data, current);
  const most = useRef(0);
  most.current = Math.max(most.current, waiting);

  const recent = useMemo(() => {
    if (groups.length || filed.count) return { blocks: [], count: 0, total: 0 };
    const from = today.adding({ days: -30 });
    const list = data.transactions.filter((t) => t.counts && !t.needsReview && !t.date.isBefore(from) && !t.date.isAfter(today)).reverse();
    return { blocks: merchants(list, current), count: list.length, total: list.reduce((n, t) => n + t.amount, 0) };
  }, [groups.length, filed.count, data, current, today]);

  // The merchant the keys are on. When it leaves the queue, the one that takes its place is next.
  let index = picked ? shown.findIndex((g) => g.id === picked.id) : -1;
  if (index < 0) index = Math.min(picked?.index ?? 0, shown.length - 1);
  const selected: ReviewGroup | undefined = shown[index];
  useEffect(() => {
    if (selected && (picked?.id !== selected.id || picked.index !== index)) setPicked({ id: selected.id, index });
  }, [selected, index, picked]);

  const act = useCallback((label: string, before: Transaction[], after: Transaction[]) => {
    save(...after);
    setLog((l) => [...l.slice(-49), { label, before }]);
    setSure(false);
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
  const confirmOne = useCallback((t: Transaction) => {
    if (t.categoryId === undefined || !t.needsReview) return;
    act(`Confirmed ${t.payee} as ${current.path(t.categoryId) ?? 'its category'}`, [t], [ReviewQueue.categorize(t, t.categoryId, data)]);
  }, [act, data, current]);
  const moveOne = useCallback((t: Transaction, id: string) => {
    act(`Moved ${t.payee} to ${current.path(id) ?? 'another category'}`, [t], [ReviewQueue.categorize(t, id, data)]);
  }, [act, data, current]);
  const confirmAll = useCallback(() => {
    if (!ready.length) return;
    if (!sure) return setSure(true);
    act(`Confirmed ${plural(ready.length, 'merchant')}`, ready.flatMap((g) => g.transactions), ready.flatMap((g) => g.transactions.map((t) => ReviewQueue.categorize(t, t.categoryId, data))));
  }, [act, data, ready, sure]);
  const steps = useRef(log);
  steps.current = log;
  const undo = useCallback(() => {
    const last = steps.current[steps.current.length - 1];
    if (!last) return;
    save(...last.before);
    setLog((l) => l.slice(0, -1));
  }, [save]);
  const select = useCallback((id: string) => setPicked((p) => (p?.id === id ? p : { id, index: 0 })), []);
  const queue = useRef({ shown, index });
  queue.current = { shown, index };
  const step = useCallback((by: 1 | -1) => {
    const q = queue.current;
    const next = q.shown[Math.min(q.shown.length - 1, Math.max(0, q.index + by))];
    if (next) setPicked({ id: next.id, index: 0 });
  }, []);

  const resuggest = useCallback(() => {
    setBusy(true);
    setNote(undefined);
    api<{ changed: number }>('POST', '/api/categorize/resuggest')
      .then((reply) => {
        setNote(reply.changed === 0 ? 'No suggestion changed.' : `${plural(reply.changed, 'suggestion')} updated.`);
        return sync();
      })
      .catch((error: Error) => setNote(error.message))
      .finally(() => setBusy(false));
  }, [sync]);

  useEffect(() => {
    if (!sure) return;
    const timer = window.setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(timer);
  }, [sure]);

  const edit = useCallback((t: Transaction) => setEditing({ transaction: t }), []);
  const r: Sitting = {
    data, current, today, groups, shown, count, waiting, ready, unsure, reference: most.current, filed, recent,
    selected, index, select, step, at, setAt, confirm, move, confirmOne, moveOne, confirmAll, sure, undo, last: log[log.length - 1]?.label,
    edit, resuggest, busy, note,
  };

  return (
    <MotionConfig reducedMotion="user">
      <Reel routed>
        <QueueScene r={r} />
        <OneScene r={r} />
      </Reel>
      <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
    </MotionConfig>
  );
}
