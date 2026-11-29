// The editors of the Goals area: a goal or sinking fund, and a debt.

import { useState, type CSSProperties } from '@ledger/view';
import { Debt, DebtKind, Defaults, Goal, GoalKind, GoalMath, LocalDate } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money } from '../../ui/format.ts';
import { Actions, Choice, ConfirmButton, DateInput, Dialog, Field, Fields, MoneyInput, NumberInput, TextInput, Toggle } from '../../ui/forms.tsx';
import { Badge, cx, Icon, Segmented } from '../../ui/kit.tsx';
import { catColor, symbolIcon } from '../month.ts';
import { fromBank, fullDate, hasTerms, monthlyInterest } from './model.ts';

/** A new goal (pass `kind` to start it as one), or an existing one to change, archive or delete. */
export function GoalDialog({ goal, kind = 'goal', today, onClose }: { goal?: Goal; kind?: GoalKind; today: LocalDate; onClose: () => void }) {
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const [g, setG] = useState(() => goal ?? new Goal({ name: '', kind, color: Math.floor(Math.random() * 12), target: 0 }));
  const [target, setTarget] = useState<number | undefined>(goal ? goal.target : undefined);
  const [saved, setSaved] = useState<number | undefined>(goal ? goal.saved : 0);
  const change = (changes: Parameters<Goal['copy']>[0]) => setG((was) => was.copy(changes));
  const draft = g.copy({ target: target ?? 0, saved: Math.max(0, saved ?? 0) });
  const valid = draft.name.trim() !== '' && draft.target > 0;
  const monthly = GoalMath.monthlyNeeded(draft, today);
  const done = () => {
    save(draft.copy({ name: draft.name.trim() }));
    onClose();
  };
  return (
    <Dialog open onClose={onClose} wide title={goal ? goal.name : g.kind === 'goal' ? 'New savings goal' : 'New sinking fund'}
      footer={(
        <Actions onCancel={onClose} onSave={done} saveLabel={goal ? 'Save changes' : g.kind === 'goal' ? 'Add goal' : 'Add sinking fund'} disabled={!valid}
          danger={goal && (
            <>
              <ConfirmButton label="Delete" confirm="Delete for good?" onConfirm={() => { remove(goal); onClose(); }} />
              <button type="button" className="btn" onClick={() => { save(goal.copy({ archived: true })); onClose(); }}
                title="Takes it off the page and out of the monthly plan; it can be restored from the list of archived goals">
                <Icon name="inventory_2" />Archive
              </button>
            </>
          )} />
      )}>
      <div><Segmented label="Kind of goal" value={g.kind} onChange={(k) => change({ kind: k })} options={GoalKind.allCases.map((k) => ({ value: k, label: GoalKind.label(k) }))} /></div>
      <Fields>
        <Field label="Name" span={2}>
          <span className="gl-named">
            <Badge icon={symbolIcon(g.symbol)} tone={catColor(g.color)} solid size="2.75rem" />
            <TextInput value={g.name} onChange={(name) => change({ name })} placeholder={g.kind === 'goal' ? 'Emergency fund' : 'Car repairs'} autoFocus={!goal} />
          </span>
        </Field>
        <Field label="Target" hint={target !== undefined && target <= 0 ? 'The target has to be above $0.' : undefined}>
          <MoneyInput value={target} onChange={setTarget} placeholder="0" />
        </Field>
        <Field label="Saved so far"><MoneyInput value={saved} onChange={setSaved} placeholder="0" /></Field>
        {/* These three hold more than one control, so they're groups rather than labels. */}
        <div className="field field--wide" role="group" aria-label="Due date">
          <span className="label">Due</span>
          <span className="gl-due">
            <Toggle value={!!g.targetDate} onChange={(on) => change({ targetDate: on ? today.adding({ months: 12 }) : undefined })} label="It has a due date" />
            {g.targetDate && <DateInput value={g.targetDate} onChange={(d) => { if (d) change({ targetDate: d }); }} />}
          </span>
          {g.targetDate && monthly !== undefined && draft.target > 0 && (
            <span className="field__hint tiny muted">
              {monthly > 0.005 ? `${dollars(monthly)} a month reaches it by ${fullDate(g.targetDate)}.` : 'Already funded.'}
            </span>
          )}
        </div>
        <div className="field field--wide" role="group" aria-label="Color">
          <span className="label">Color</span>
          <span className="gl-swatches">
            {Array.from({ length: 12 }, (_, i) => (
              <button key={i} type="button" className="gl-swatch" style={{ '--c': catColor(i) } as CSSProperties} aria-pressed={g.color === i}
                aria-label={`Color ${i + 1}`} onClick={() => change({ color: i })} />
            ))}
          </span>
        </div>
        <div className="field field--wide" role="group" aria-label="Icon">
          <span className="label">Icon</span>
          <span className="gl-symbols">
            {Defaults.symbols.map((s) => (
              <button key={s} type="button" className={cx('gl-symbol', g.symbol === s && 'gl-symbol--on')} aria-pressed={g.symbol === s} aria-label={symbolIcon(s).replace(/_/g, ' ')}
                onClick={() => change({ symbol: s })}>
                <Icon name={symbolIcon(s)} fill={g.symbol === s} />
              </button>
            ))}
          </span>
        </div>
      </Fields>
    </Dialog>
  );
}

/** A new debt, or an existing one to change or delete. */
export function DebtDialog({ debt, onClose }: { debt?: Debt; onClose: () => void }) {
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const [name, setName] = useState(debt?.name ?? '');
  const [kind, setKind] = useState<DebtKind>(debt?.kind ?? 'creditCard');
  const [balance, setBalance] = useState<number | undefined>(debt ? debt.balance : undefined);
  const [apr, setApr] = useState<number | undefined>(debt ? (hasTerms(debt) ? debt.aprPct : undefined) : 20);
  const [minimum, setMinimum] = useState<number | undefined>(debt ? (hasTerms(debt) ? debt.minPayment : undefined) : undefined);
  const bank = !!debt && fromBank(debt);
  const interest = monthlyInterest(balance ?? 0, apr ?? 0);
  const short = (balance ?? 0) > 0 && (apr ?? 0) > 0 && (minimum ?? 0) <= interest;
  const done = () => {
    const values = { name: name.trim(), kind, balance: Math.max(0, balance ?? 0), aprPct: Math.max(0, apr ?? 0), minPayment: Math.max(0, minimum ?? 0) };
    save(debt ? debt.copy(values) : new Debt(values));
    onClose();
  };
  return (
    <Dialog open onClose={onClose} wide title={debt ? debt.name : 'New debt'}
      detail={bank ? 'Imported from the bank.' : undefined}
      footer={(
        <Actions onCancel={onClose} onSave={done} saveLabel={debt ? 'Save changes' : 'Add debt'} disabled={name.trim() === ''}
          danger={debt && <ConfirmButton label="Delete debt" confirm="Delete for good?" onConfirm={() => { remove(debt); onClose(); }} />} />
      )}>
      <Fields>
        <Field label="Name" span={2}><TextInput value={name} onChange={setName} placeholder="Car loan" autoFocus={!debt} /></Field>
        <Field label="Kind"><Choice value={kind} onChange={setKind} options={DebtKind.allCases.map((k) => ({ value: k, label: DebtKind.label(k) }))} /></Field>
        <Field label="Balance"><MoneyInput value={balance} onChange={setBalance} placeholder="0" /></Field>
        <Field label="Interest rate" hint={debt && !hasTerms(debt) ? 'Not set yet.' : undefined}>
          <NumberInput value={apr} onChange={setApr} suffix="% a year" placeholder="0" min={0} autoFocus={!!debt && !hasTerms(debt)} />
        </Field>
        <Field label="Minimum payment" hint={debt && !hasTerms(debt) ? 'Not set yet.' : undefined}>
          <MoneyInput value={minimum} onChange={setMinimum} suffix="a month" placeholder="0" />
        </Field>
      </Fields>
      {short && (
        <p className="small neg"><Icon name="warning" fill /> This minimum doesn't cover the monthly interest of {money(interest)}, so on minimums alone the balance never comes down.</p>
      )}
      {bank && <p className="tiny muted">Deleting it here lasts only until the bank next syncs: while the account is connected it comes back, without its rate and minimum.</p>}
    </Dialog>
  );
}
