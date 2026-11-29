import { useState } from '@ledger/view';
import { DebtDialog, GoalDialog } from '../../app/goals/Editors.tsx';
import { useToday } from '../../app/goals/model.ts';
import type { Debt, Goal, GoalKind } from '../../core/index.ts';
import { Reel } from '../kit.tsx';
import { DebtScene } from './Debts.tsx';
import { SavingScene } from './Saving.tsx';
// The goal and debt editors are the shared ones; their own rules (the color and icon pickers) are in the desk stylesheet.
import '../../app/goals/goals.css.js';
import './goals.css.js';

type Editing = { goal: Goal | undefined; kind?: GoalKind } | { debt: Debt | undefined };

/**
 * Goals as a reel of two scenes: what you're filling up (`/goals`) and what you're paying down
 * (`/goals/debts`). Both open the shared editors, as a sheet down the right edge.
 */
export default function Goals() {
  const today = useToday();
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    <>
      <Reel routed>
        <SavingScene today={today} onEdit={(goal, kind) => setEditing({ goal, kind })} />
        <DebtScene today={today} onEdit={(debt) => setEditing({ debt })} />
      </Reel>
      {editing && ('debt' in editing
        ? <DebtDialog debt={editing.debt} onClose={() => setEditing(null)} />
        : <GoalDialog goal={editing.goal} kind={editing.kind} today={today} onClose={() => setEditing(null)} />)}
    </>
  );
}
