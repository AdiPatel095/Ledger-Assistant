import { useMemo, useState } from '@ledger/view';
import { monthModel, monthTitle } from '../../app/month.ts';
import { LocalDate, MonthKey } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Month } from '../month/Month.tsx';
import { NotesDeck, PlanDeck, ReviewDeck } from './Decks.tsx';
import { HoldingsDeck } from './Holdings.tsx';
import { LongDeck } from './LongView.tsx';
import { Year } from './Year.tsx';
import './overview.css.js';

/**
 * The front page in the hand. The first screen is the month: what's left, read at a glance, over the month
 * to scale and its budget groups. Under it, in the order a day needs them: what stands out, what waits to
 * be sorted, the twelve months, where a month's pay goes, what you hold, and where the plan leads. The
 * head steps through the months (a swipe across it, or the arrows by its name); a cell of the twelve
 * months puts its month on the stage.
 */
export default function Overview() {
  const data = useLedger((s) => s.current);
  const real = useLedger((s) => s.data);
  const [picked, setPicked] = useState<string | null>(null);
  const today = LocalDate.today().monthKey;
  const model = useMemo(() => monthModel(data, LocalDate.today().monthKey), [data]);
  const month = (picked ? MonthKey.parse(picked) : undefined) ?? today;
  const staged = useMemo(() => (month.equals(model.month) ? model : monthModel(data, month)), [data, model, month.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (m: MonthKey) => setPicked(m.equals(today) ? null : m.key);
  return (
    <>
      <Month m={staged} onNow={month.equals(today) ? undefined : () => setPicked(null)}
        step={{
          onStep: (by) => show(month.adding({ months: by })),
          canPrev: true, canNext: month.isBefore(today),
          prevLabel: monthTitle(month.adding({ months: -1 })), nextLabel: monthTitle(month.adding({ months: 1 })),
        }} />
      <NotesDeck m={model} real={real} />
      <ReviewDeck data={real} />
      <Year m={model} staged={month} onSelect={show} />
      <PlanDeck m={model} />
      <HoldingsDeck />
      <LongDeck data={real} />
    </>
  );
}
