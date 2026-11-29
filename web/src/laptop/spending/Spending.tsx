import { MotionConfig } from '@ledger/motion';
import { useCallback, useEffect, useMemo, useState } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { monthModel, type MonthModel } from '../../app/month.ts';
import { TransactionEditor, type Editing } from '../../app/spending/TransactionEditor.tsx';
import { LocalDate, MonthKey, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Reel } from '../kit.tsx';
import { BreakdownScene } from './Breakdown.tsx';
import { MonthScene } from './Month.tsx';
import { PayScene } from './Pay.tsx';
import { UpcomingScene } from './Upcoming.tsx';
import { YearScene } from './Year.tsx';
import './editor.css.js';
import './spending.css.js';

/** What every scene of Spending is given: the month in view, and the cut the list is held to. */
export interface Shared {
  /** The month in view. */
  m: MonthModel;
  /** The month in progress. */
  now: MonthModel;
  current: LedgerData;
  real: LedgerData;
  /** Puts a month in view (never one that hasn't begun). */
  show: (month: MonthKey) => void;
  /** The stretch of days the list is cut to, along the month's tape. */
  days: [number, number] | null;
  setDays: (days: [number, number] | null) => void;
  /** The subcategory the list is cut to inside the group in focus; '' is what has no category. */
  sub: string | null;
  setSub: (sub: string | null) => void;
  edit: (editing: Editing) => void;
}

/**
 * Spending as a reel of five scenes: the month as a tape with its transactions opened out under it, the pay
 * the month was meant to run on, where the money went by group and subcategory, what is still to come, and
 * the calendar year. Every scene follows the month in view and the budget group in focus; a stretch cut on
 * the month's tape, a group or a subcategory cuts the list of transactions to it.
 */
export default function Spending() {
  const current = useLedger((s) => s.current);
  const real = useLedger((s) => s.data);
  const focus = useFocus((s) => s.group);
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [days, setDays] = useState<[number, number] | null>(null);
  const [sub, setSub] = useState<string | null>(null);

  const thisMonth = LocalDate.today().monthKey;
  const month = (picked ? MonthKey.parse(picked) : undefined) ?? thisMonth;
  const now = useMemo(() => monthModel(current, LocalDate.today().monthKey), [current]);
  const m = useMemo(() => (month.equals(now.month) ? now : monthModel(current, month)), [current, now, month.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = useCallback((next: MonthKey) => {
    const latest = LocalDate.today().monthKey;
    if (next.isAfter(latest)) return;
    setPicked(next.equals(latest) ? null : next.key);
  }, []);

  // A stretch of days belongs to the month it was cut on; a subcategory stays picked only while its group is in focus.
  useEffect(() => setDays(null), [month.key]);
  useEffect(() => {
    setSub((n) => (n === null ? n : n === '' ? (focus ? null : n) : current.group(n)?.id === focus ? n : null));
  }, [focus, current]);

  const s = useMemo<Shared>(() => ({ m, now, current, real, show, days, setDays, sub, setSub, edit: setEditing }), [m, now, current, real, show, days, sub]);

  return (
    <MotionConfig reducedMotion="user">
      <Reel routed>
        <MonthScene s={s} />
        <PayScene s={s} />
        <BreakdownScene s={s} />
        <UpcomingScene s={s} />
        <YearScene s={s} />
      </Reel>
      <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
    </MotionConfig>
  );
}
