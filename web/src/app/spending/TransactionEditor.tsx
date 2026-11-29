// The editor for one transaction: a purchase or income entered by hand, or one the bank sent. Spending and
// To review both open it.

import { useState, type KeyboardEvent } from '@ledger/view';
import { LocalDate, ReviewQueue, Transaction, type FlowKind } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { money } from '../../ui/format.ts';
import { Actions, CategoryChoice, ConfirmButton, DateInput, Dialog, Field, Fields, MoneyInput, TextArea, TextInput, Toggle } from '../../ui/forms.tsx';
import { Segmented } from '../../ui/kit.tsx';
import { relativeDate } from '../month.ts';
import { sureness } from './describe.ts';

/** What the editor is open on: a transaction to change, or a new one to add (dated today unless told otherwise). */
export type Editing = { transaction: Transaction } | { add: FlowKind; date?: LocalDate };

/**
 * The dialog. Give it what to edit, or null to close it; it keeps showing the last thing while it closes.
 * Changing the category goes through the review queue's rule, so a transfer or a card credit stops counting
 * as spending and anything else counts again. Saving a bank transaction confirms its category.
 */
export function TransactionEditor({ editing, onClose }: { editing: Editing | null; onClose: () => void }) {
  const [shown, setShown] = useState<{ editing: Editing; serial: number } | null>(editing ? { editing, serial: 0 } : null);
  if (editing && editing !== shown?.editing) setShown({ editing, serial: (shown?.serial ?? 0) + 1 });
  if (!shown) return null;
  return <Form key={shown.serial} open={editing !== null} editing={shown.editing} onClose={onClose} />;
}

function Form({ open, editing, onClose }: { open: boolean; editing: Editing; onClose: () => void }) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const original = 'transaction' in editing ? editing.transaction : undefined;
  const [t, setT] = useState<Transaction>(() => original ?? new Transaction({ date: ('add' in editing ? editing.date : undefined) ?? LocalDate.today(), amount: 0, payee: '', kind: 'add' in editing ? editing.add : 'expense' }));
  const [amount, setAmount] = useState<number | undefined>(original?.amount);
  const [date, setDate] = useState<LocalDate | undefined>(t.date);
  const [touched, setTouched] = useState(false);

  const income = t.kind === 'income';
  const valid = amount != null && amount > 0 && date != null;
  const credited = t.creditAmount ?? 0;
  const suggestion = t.needsReview ? sureness(t.suggestedBy, t.confidence, t.categoryId !== undefined) : undefined;

  function commit() {
    setTouched(true);
    if (amount == null || !(amount > 0) || !date) return;
    save(t.copy({ amount, date, payee: t.payee.trim(), reviewed: t.reviewed === false ? true : t.reviewed }));
    onClose();
  }

  // Enter in a one-line field saves, as it would in a form.
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Enter' || e.shiftKey || !(e.target instanceof HTMLInputElement) || e.target.type === 'checkbox') return;
    e.preventDefault();
    commit();
  }

  return (
    <Dialog open={open} onClose={onClose}
      title={original ? (original.payee || 'Transaction') : income ? 'Add income' : 'Add a purchase'}
      detail={original
        ? [relativeDate(original.date), original.account, original.pending ? 'still pending at the bank' : undefined].filter(Boolean).join(', ')
        : undefined}
      footer={(
        <Actions onCancel={onClose} onSave={commit} disabled={touched && !valid}
          saveLabel={original ? 'Save changes' : income ? 'Add income' : 'Add purchase'}
          danger={original && <ConfirmButton label="Delete" confirm="Delete for good?" onConfirm={() => { remove(original); onClose(); }} />} />
      )}>
      <div className="sp-edit" onKeyDown={onKey}>
        <Segmented label="Money out or in" value={t.kind} onChange={(kind) => setT(t.copy({ kind }))}
          options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
        <Fields>
          <Field label="Amount" hint={touched && !(amount != null && amount > 0) ? <span className="neg">Enter an amount above zero.</span> : undefined}>
            <MoneyInput value={amount} onChange={(v) => { setAmount(v); setTouched(true); }} autoFocus={!original} placeholder="0.00" />
          </Field>
          <Field label="Date" hint={touched && !date ? <span className="neg">Pick a date.</span> : undefined}>
            <DateInput value={date} onChange={setDate} />
          </Field>
          <Field label={income ? 'From' : 'Payee'} span={2}>
            <TextInput value={t.payee} onChange={(payee) => setT(t.copy({ payee }))} placeholder={income ? 'Who paid you' : 'Where you spent it'} />
          </Field>
          <Field label="Category" span={2} hint={suggestion?.text}>
            <CategoryChoice data={current} value={t.categoryId} groups={!!t.categoryId && current.children(t.categoryId).length > 0}
              onChange={(id) => setT(ReviewQueue.categorize(t, id, data).copy({ reviewed: t.reviewed }))} />
          </Field>
        </Fields>
        <Toggle label="Leave out of the budget" value={t.excluded === true} onChange={(off) => setT(t.copy({ excluded: off ? true : undefined }))} />
        {(t.isBank || credited > 0) && (
          <dl className="sp-edit__facts small">
            {t.isBank && t.plaidName && t.plaidName !== t.payee && <div><dt className="label">Bank description</dt><dd>{t.plaidName}</dd></div>}
            {t.isBank && t.account && <div><dt className="label">Account</dt><dd>{t.account}</dd></div>}
            {credited > 0 && <div><dt className="label">Card credit</dt><dd>{money(credited)} of it was paid back by a card credit, so it counts as {money(t.netAmount)}.</dd></div>}
          </dl>
        )}
        <Field label="Note">
          <TextArea value={t.note} onChange={(note) => setT(t.copy({ note }))} placeholder="Optional" rows={2} />
        </Field>
      </div>
    </Dialog>
  );
}
