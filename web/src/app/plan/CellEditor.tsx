import { useState } from '@ledger/view';
import { dollars } from '../../ui/format.ts';
import { Actions, Dialog, Field, MoneyInput } from '../../ui/forms.tsx';
import { Icon } from '../../ui/kit.tsx';
import { Problem } from './fields.tsx';

/** One cell of a plan table being changed: what it holds, and what the plan would use without the change. */
export interface CellEdit {
  title: string;
  /** What the amount is, and the period it's for ("Yearly salary from 2028 on"). */
  note: string;
  value: number;
  planned: number;
  /** The cell already holds a change. */
  changed: boolean;
  /** Called with the new amount, or undefined to go back to the planned one. */
  onSave: (value: number | undefined) => void;
}

/**
 * Changes one period of a plan line. Saving the planned amount on a cell that had no change leaves it
 * unchanged; a cell that has one can be put back to what the plan says.
 */
export function CellEditor({ edit, onClose }: { edit: CellEdit; onClose: () => void }) {
  const [amount, setAmount] = useState<number | undefined>(Math.round(edit.value * 100) / 100);
  const problem = amount === undefined ? 'Type an amount, or 0 for nothing.' : amount < 0 ? "An amount can't be negative." : undefined;
  const save = () => {
    if (amount === undefined || amount < 0) return;
    edit.onSave(Math.abs(amount - edit.planned) < 0.005 && !edit.changed ? undefined : Math.max(0, amount));
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title={edit.title} detail={edit.note}
      footer={(
        <Actions onCancel={onClose} onSave={save} saveLabel="Save change" disabled={!!problem}
          danger={edit.changed ? (
            <button type="button" className="btn btn--quiet" onClick={() => { edit.onSave(undefined); onClose(); }}>
              <Icon name="undo" />Use the planned {dollars(edit.planned)}
            </button>
          ) : undefined} />
      )}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Amount">
          <MoneyInput value={amount} onChange={setAmount} autoFocus />
        </Field>
      </form>
      <Problem>{problem}</Problem>
    </Dialog>
  );
}
