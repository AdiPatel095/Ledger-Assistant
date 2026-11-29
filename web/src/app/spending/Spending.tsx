import { MotionConfig } from '@ledger/motion';
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { LocalDate, MonthKey } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { useFocus } from '../focus.ts';
import { MonthStage } from '../month/MonthStage.tsx';
import { monthModel } from '../month.ts';
import { Breakdown } from './Breakdown.tsx';
import type { Narrow } from './model.ts';
import { Pay } from './Pay.tsx';
import { Transactions } from './Transactions.tsx';
import { TransactionEditor, type Editing } from './TransactionEditor.tsx';
import { Upcoming } from './Upcoming.tsx';
import { YearView } from './YearView.tsx';
import './spending.css.js';

/** The transaction the pointer is on: its budget group and subcategory light up in the other panels. */
export interface Hot { group: string; sub: string }

export type { Narrow } from './model.ts';

/**
 * Spending: a month you can step through on the stage, with the pay it was meant to be covered by beside
 * it; under it that month's transactions, where the money went by subcategory, what is still to come, and
 * the whole year by month. Every panel follows the month on the stage and the budget group in focus.
 */
export default function Spending() {
  const current = useLedger((s) => s.current);
  const real = useLedger((s) => s.data);
  const focus = useFocus((s) => s.group);
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [narrow, setNarrow] = useState<Narrow>(null);
  const [hot, setHot] = useState<Hot | null>(null);

  const thisMonth = LocalDate.today().monthKey;
  const month = (picked ? MonthKey.parse(picked) : undefined) ?? thisMonth;
  const now = useMemo(() => monthModel(current, LocalDate.today().monthKey), [current]);
  const m = useMemo(() => (month.equals(now.month) ? now : monthModel(current, month)), [current, now, month.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = useCallback((next: MonthKey) => {
    const latest = LocalDate.today().monthKey;
    if (next.isAfter(latest)) return;
    setPicked(next.equals(latest) ? null : next.key);
  }, []);

  // A subcategory stays picked only while its group is the one in focus.
  useEffect(() => {
    setNarrow((n) => (n === null ? n : n === '' ? (focus ? null : n) : current.group(n)?.id === focus ? n : null));
  }, [focus, current]);
  useEffect(() => setHot(null), [month.key]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="sp">
        <MonthStage m={m} onStep={(by) => show(month.adding({ months: by }))} onNow={month.equals(thisMonth) ? undefined : () => setPicked(null)}
          side={<Pay m={m} current={current} onMonth={show} onEdit={setEditing} />} />
        <div className="band band--fill sp__band" style={{ '--cols': 'minmax(0, 1.12fr) minmax(0, 1fr) minmax(0, 1.72fr)', '--min': '30rem' } as CSSProperties}>
          <Transactions m={m} real={real} narrow={narrow} onNarrow={setNarrow} onEdit={setEditing} onHot={setHot} />
          <div className="band__stack">
            <Breakdown m={m} narrow={narrow} onNarrow={setNarrow} hot={hot} />
            <Upcoming real={real} month={m.month} today={now.today} />
          </div>
          <YearView current={current} now={now} staged={m.month} onMonth={show} hot={hot?.group ?? null} />
        </div>
        <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
      </div>
    </MotionConfig>
  );
}
