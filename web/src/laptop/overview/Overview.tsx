import { useMemo, useState } from '@ledger/view';
import { monthModel } from '../../app/month.ts';
import { LocalDate, MonthKey } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Reel } from '../kit.tsx';
import { HoldingsScene } from './Holdings.tsx';
import { LongScene } from './Long.tsx';
import { MonthScene } from './Month.tsx';
import { YearScene } from './Year.tsx';
import './overview.css.js';

/**
 * The front page as a reel of four scenes: the month (its purchases, its plan, its budget groups, and what
 * needs review and is worth knowing), the twelve months, the long view, and what you hold. A month picked in
 * the twelve months goes onto the month's tape.
 */
export default function Overview() {
  const data = useLedger((s) => s.current);
  const real = useLedger((s) => s.data);
  const [picked, setPicked] = useState<string | null>(null);
  const today = LocalDate.today().monthKey;
  const model = useMemo(() => monthModel(data, LocalDate.today().monthKey), [data]);
  const month = (picked ? MonthKey.parse(picked) : undefined) ?? today;
  const staged = useMemo(() => (month.equals(model.month) ? model : monthModel(data, month)), [data, model, month.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const stage = (to: MonthKey | null) => setPicked(!to || to.equals(today) ? null : to.key);
  return (
    <Reel>
      <MonthScene m={staged} real={real} onMonth={stage} />
      <YearScene m={model} staged={month} onSelect={stage} />
      <LongScene data={real} />
      <HoldingsScene />
    </Reel>
  );
}
