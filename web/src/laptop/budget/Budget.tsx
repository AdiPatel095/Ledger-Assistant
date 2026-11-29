import { useCallback, useMemo } from '@ledger/view';
import '../../app/budget/budget.css.js';
import { budgetModel } from '../../app/budget/table.ts';
import { useRoute } from '../../app/router.ts';
import { useLedger } from '../../data/store.ts';
import { Reel } from '../kit.tsx';
import { BillsScene } from './Bills.tsx';
import { CategoriesScene } from './Categories.tsx';
import { MatchScene } from './Match.tsx';
import { ThroughScene } from './Through.tsx';
import './budget.css.js';

/**
 * The budget as a reel of scenes at the desk's addresses: the budget through time (`/budget`), the
 * categories (`/budget/categories[/<group>]`), budgets matched to what things cost (`/budget/match`) and
 * bills and regular income (`/budget/bills`). The desk's stylesheet is loaded for the editors it shares.
 */
export default function Budget() {
  const data = useLedger((s) => s.current);
  const go = useRoute((s) => s.go);
  const model = useMemo(() => budgetModel(data), [data]);
  const toGroup = useCallback((id: string) => go('budget', 'categories', id), [go]);
  return (
    <Reel routed>
      <ThroughScene model={model} onGroup={toGroup} />
      <CategoriesScene model={model} />
      <MatchScene model={model} />
      <BillsScene model={model} />
    </Reel>
  );
}
