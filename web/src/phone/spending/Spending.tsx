import { useCallback, useEffect, useMemo, useState } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { monthModel, monthTitle } from '../../app/month.ts';
import type { Narrow } from '../../app/spending/model.ts';
import { TransactionEditor, type Editing } from '../../app/spending/TransactionEditor.tsx';
import { LocalDate, MonthKey } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { useFrame } from '../frame.ts';
import { still } from '../gestures.ts';
import { Month } from '../month/Month.tsx';
import { Breakdown } from './Breakdown.tsx';
import { Pay } from './Pay.tsx';
import { Transactions } from './Transactions.tsx';
import { Upcoming } from './Upcoming.tsx';
import { YearDeck } from './Year.tsx';
import './spending.css.js';

/**
 * Spending in the hand: a month you step through (a swipe across the head, or the arrows by its name),
 * with the search and the way to add a purchase standing at the foot of the first screen. Under it, that
 * month purchase by purchase, where it went by budget group and subcategory, what is still to come, the
 * pay it ran on, and the calendar year. Every deck follows the month on the stage and the budget group in
 * focus; the year and the paycheck check put another month on the stage and go back up to it.
 */
export default function Spending() {
  const current = useLedger((s) => s.current);
  const real = useLedger((s) => s.data);
  const focus = useFocus((s) => s.group);
  const { toTop } = useFrame();
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [narrow, setNarrow] = useState<Narrow>(null);

  const thisMonth = LocalDate.today().monthKey;
  const month = (picked ? MonthKey.parse(picked) : undefined) ?? thisMonth;
  const now = useMemo(() => monthModel(current, LocalDate.today().monthKey), [current]);
  const m = useMemo(() => (month.equals(now.month) ? now : monthModel(current, month)), [current, now, month.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = useCallback((next: MonthKey) => {
    const latest = LocalDate.today().monthKey;
    if (next.isAfter(latest)) return;
    setPicked(next.equals(latest) ? null : next.key);
  }, []);
  // From a deck further down: put the month on the stage, and go up to it.
  const stage = useCallback((next: MonthKey) => {
    show(next);
    toTop();
  }, [show, toTop]);

  // A subcategory stays picked only while its group is the one in focus.
  useEffect(() => {
    setNarrow((n) => (n === null ? n : n === '' ? (focus ? null : n) : current.group(n)?.id === focus ? n : null));
  }, [focus, current]);

  // Narrowing to a subcategory is answered by the list: bring it into sight.
  const narrowTo = useCallback((next: Narrow) => {
    setNarrow(next);
    if (next !== null) document.querySelector('.ph-sp-list')?.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' });
  }, []);

  return (
    <>
      <Month m={m} onNow={month.equals(thisMonth) ? undefined : () => setPicked(null)}
        step={{
          onStep: (by) => show(month.adding({ months: by })),
          canPrev: true, canNext: month.isBefore(thisMonth),
          prevLabel: monthTitle(month.adding({ months: -1 })), nextLabel: monthTitle(month.adding({ months: 1 })),
        }} />
      <Transactions m={m} real={real} narrow={narrow} onNarrow={setNarrow} onEdit={setEditing} />
      <Breakdown m={m} narrow={narrow} onNarrow={narrowTo} />
      <Upcoming real={real} month={m.month} today={now.today} />
      <Pay m={m} current={current} onMonth={stage} onEdit={setEditing} />
      <YearDeck current={current} now={now} staged={m.month} onMonth={stage} />
      <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
    </>
  );
}
