import { useCallback, useMemo, useState } from '@ledger/view';
import type { Account, Category } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { useRoute } from '../router.ts';
import { Bills } from './Bills.tsx';
import { BudgetStage } from './BudgetStage.tsx';
import { BudgetTable } from './BudgetTable.tsx';
import { Categories } from './Categories.tsx';
import { budgetModel, stageColumn } from './table.ts';
import './budget.css.js';

export type BudgetScreen = 'table' | 'categories' | 'bills';

/**
 * The budget: a slim stage that says where the plan stands (take-home as a bar the budget fills, for a
 * month and for this year, to scale), then one of three screens under it: the table of groups by month and
 * year (`/budget`), the categories (`/budget/categories`) or bills and regular income (`/budget/bills`).
 */
export default function Budget() {
  const data = useLedger((s) => s.current);
  const { rest, go } = useRoute();
  const model = useMemo(() => budgetModel(data), [data]);
  const screen: BudgetScreen = rest[0] === 'categories' ? 'categories' : rest[0] === 'bills' ? 'bills' : 'table';
  // The budget line the pointer is on, in the table or on the stage: each lights the other up.
  const [hot, setHot] = useState<string | null>(null);
  // The column the stage shows instead of this month: the one being edited (with the amount being typed
  // or dragged), else the one under the pointer.
  const [edit, setEdit] = useState<{ column: string; draft?: Category | Account } | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  // A column the stage asked the table to bring into view.
  const [jump, setJump] = useState<{ id: string; n: number } | null>(null);

  const show = useCallback((next: BudgetScreen, ...more: string[]) => go('budget', ...(next === 'table' ? [] : [next, ...more])), [go]);
  const toGroup = useCallback((id: string) => show('categories', id), [show]);
  const toColumn = useCallback((id: string) => {
    setJump((j) => ({ id, n: (j?.n ?? 0) + 1 }));
    show('table');
  }, [show]);
  const column = useMemo(() => stageColumn(model, edit?.column ?? peek ?? model.nowMonth, edit?.draft), [model, edit, peek]);

  return (
    <div className="bg">
      <BudgetStage model={model} column={column} live={!!edit?.draft} screen={screen} onScreen={show}
        hot={hot} onHot={setHot} onPeek={setPeek} onMonth={toColumn} onGroup={toGroup} />
      {screen === 'table' && <BudgetTable model={model} hot={hot} onHot={setHot} onPeek={setPeek} onEdit={setEdit} jump={jump} onGroup={toGroup} />}
      {screen === 'categories' && <Categories selected={rest[1]} onSelect={toGroup} />}
      {screen === 'bills' && <Bills />}
    </div>
  );
}
