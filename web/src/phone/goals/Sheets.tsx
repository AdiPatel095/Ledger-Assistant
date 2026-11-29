// What opens over the Goals area: more about a goal, an amount typed for it, more about a debt, and a
// month of the payoff. The editors themselves are the shared ones (app/goals/Editors.tsx).

import { useEffect, useState, type FormEvent } from '@ledger/view';
import { fromBank, fullDate, hasTerms, monthlyInterest, monthYear, pourOutcome, rate, type DebtPlan, type GoalView } from '../../app/goals/model.ts';
import { DebtKind, DebtMath, GoalKind, type Debt, type Goal, type LocalDate } from '../../core/index.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { MoneyInput } from '../../ui/forms.tsx';
import { Icon } from '../../ui/kit.tsx';
import { Line, Scale, Seg, Sheet, SheetBody } from '../kit.tsx';

/** What a goal needs, in a line: the pace that makes its date, or where it stands without one. */
export function paceOf(v: GoalView): string {
  const { goal } = v;
  if (v.funded) return goal.targetDate ? `Funded for ${monthYear(goal.targetDate)}` : 'Funded';
  if (v.late) return `Past due since ${monthYear(goal.targetDate!)}, ${dollars(v.toGo)} short`;
  if (v.monthly !== undefined && goal.targetDate) return `${dollars(v.monthly)} a month to ${monthYear(goal.targetDate)}`;
  return `${dollars(v.toGo)} to go, no due date`;
}

/** More about one goal: what a pointer resting on its vessel shows on the wall, and the ways to change it. */
export function GoalPeek({ views, id, onClose, onAdd, onEdit }: {
  views: GoalView[];
  /** The goal to show, or null when the sheet is closed. */
  id: string | null;
  onClose: () => void;
  onAdd: (id: string) => void;
  onEdit: (goal: Goal) => void;
}) {
  // It keeps showing the last goal while it closes.
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  const v = views.find((x) => x.goal.id === shown);
  if (!v) return null;
  const { goal } = v;
  return (
    <Sheet open={id !== null} onClose={onClose} title={goal.name} detail={`${dollars(goal.saved)} of ${dollars(goal.target)}`}>
      <SheetBody>
        <div className="ph-gl-scale"><Scale value={goal.saved} of={goal.target} color={v.color} /></div>
        <div>
          <Line label="To go" value={v.funded ? 'Funded' : dollars(v.toGo)} tone={v.funded ? 'pos' : undefined} />
          <Line label="Due" value={goal.targetDate ? fullDate(goal.targetDate) : 'No date'} tone={v.late ? 'warn' : undefined}
            sub={v.late ? 'past due' : goal.targetDate && !v.funded && v.months !== undefined ? `${plural(v.months, 'month')} left` : undefined} />
          {!v.funded && v.monthly !== undefined && !v.late && <Line label="A month to make it" value={dollars(v.monthly)} />}
          <Line label="Kind" value={GoalKind.label(goal.kind)} />
        </div>
        <div className="ph-gl-actions">
          <button type="button" className="ph-btn" onClick={() => { onClose(); onEdit(goal); }}><Icon name="edit" />Edit</button>
          <button type="button" className="ph-btn ph-btn--primary" onClick={() => { onClose(); onAdd(goal.id); }}><Icon name="add" />Add money</button>
        </div>
      </SheetBody>
    </Sheet>
  );
}

/** An exact amount into a goal, or out of it, typed rather than poured. */
export function AmountSheet({ v, open, today, onClose, onSave }: {
  v: GoalView | undefined;
  open: boolean;
  today: LocalDate;
  onClose: () => void;
  onSave: (goal: Goal, amount: number) => void;
}) {
  const [way, setWay] = useState<'in' | 'out'>('in');
  const [typed, setTyped] = useState<number | undefined>(undefined);
  const id = v?.goal.id;
  // Every opening starts empty.
  useEffect(() => {
    if (!open) return;
    setWay('in');
    setTyped(undefined);
  }, [open, id]);
  if (!v) return null;
  const { goal } = v;
  const out = way === 'out';
  const amount = Math.min(out ? goal.saved : Infinity, Math.max(0, typed ?? 0)) * (out ? -1 : 1);
  const o = pourOutcome(v, amount, today);
  const moved = Math.abs(amount) > 0.005;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!moved) return;
    onSave(goal, amount);
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title={goal.name} detail={`${dollars(goal.saved)} of ${dollars(goal.target)}`} className="ph-gl-amount">
      <SheetBody>
        <Seg label="Add or take out" value={way} onChange={setWay} options={[{ value: 'in', label: 'Add' }, { value: 'out', label: 'Take out' }]} />
        <form onSubmit={submit}><MoneyInput value={typed} onChange={setTyped} placeholder="0" autoFocus /></form>
        <div>
          <Line label="Takes it to" value={Number.isInteger(o.after.saved) ? dollars(o.after.saved) : money(o.after.saved)} sub={`of ${dollars(goal.target)}`} tone={o.toGo < 0.005 ? 'pos' : undefined} />
          {o.toGo >= 0.005 && o.pace !== undefined && o.monthsAtPace !== undefined && (
            <Line label={`At ${dollars(o.pace)} a month`} value={`Done ${monthYear(today.adding({ months: o.monthsAtPace }))}`} tone={o.sooner > 0 ? 'pos' : o.sooner < 0 ? 'warn' : undefined}
              sub={o.sooner !== 0 ? `${plural(Math.abs(o.sooner), 'month')} ${o.sooner > 0 ? 'sooner' : 'later'}` : undefined} />
          )}
          {o.toGo >= 0.005 && o.keepDate !== undefined && goal.targetDate && <Line label={`To keep ${monthYear(goal.targetDate)}`} value={`${dollars(o.keepDate)} a month`} />}
        </div>
        <div className="ph-gl-actions">
          <button type="button" className="ph-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ph-btn ph-btn--primary" disabled={!moved} onClick={() => { onSave(goal, amount); onClose(); }}>
            {out ? 'Take out' : 'Add'} {Number.isInteger(amount) ? dollars(Math.abs(amount)) : money(Math.abs(amount))}
          </button>
        </div>
      </SheetBody>
    </Sheet>
  );
}

/** What was asked about on the debts side: one debt, or a month of the payoff. */
export type DebtAsk = { debt: string } | { month: number };

/** More about a debt, or about a month the thumb held on. It keeps showing the last thing while it closes. */
export function DebtPeek({ plan, ask, today, onClose, onEdit }: {
  plan: DebtPlan;
  ask: DebtAsk | null;
  today: LocalDate;
  onClose: () => void;
  onEdit: (debt: Debt) => void;
}) {
  const [shown, setShown] = useState(ask);
  if (ask && ask !== shown) setShown(ask);
  if (!shown) return null;
  const open = ask !== null;

  if ('month' in shown) {
    const m = shown.month;
    const left = (balances: number[]) => (m < balances.length ? balances[m] : 0);
    const unset = plan.unset.reduce((n, d) => n + d.balance, 0);
    const owed = left(plan.payoff.balances) + unset;
    const extra = plan.monthly - plan.minimums > 0.005;
    return (
      <Sheet open={open} onClose={onClose} title={m === 0 ? 'Today' : monthYear(today.adding({ months: m }))} detail={owed > 0.005 ? `${dollars(owed)} still owed` : 'Nothing owed'}>
        <SheetBody>
          <div>
            {plan.layers.map((l) => (
              <Line key={l.debt.id} dot={l.color} label={l.debt.name} value={left(l.balances) > 0.005 ? dollars(left(l.balances)) : 'paid off'} tone={left(l.balances) > 0.005 ? undefined : 'pos'} />
            ))}
            {plan.unset.map((d) => <Line key={d.id} dot={plan.colors.get(d.id)} label={d.name} value={dollars(d.balance)} sub="no terms yet" />)}
            {extra && <Line label="On minimums only" value={dollars(left(plan.minimumsOnly.balances) + unset)} />}
          </div>
        </SheetBody>
      </Sheet>
    );
  }

  const layer = plan.layers.find((l) => l.debt.id === shown.debt);
  const debt = layer?.debt ?? [...plan.unset, ...plan.idle].find((d) => d.id === shown.debt);
  if (!debt) return null;
  const order = layer ? plan.layers.indexOf(layer) + 1 : undefined;
  const terms = hasTerms(debt);
  return (
    <Sheet open={open} onClose={onClose} title={debt.name} detail={dollars(debt.balance)}>
      <SheetBody>
        <div>
          <Line label="Kind" value={DebtKind.label(debt.kind)} sub={fromBank(debt) ? 'from the bank' : undefined} />
          <Line label="Rate" value={terms ? rate(debt.aprPct) : 'Not set'} tone={terms ? undefined : 'warn'} />
          <Line label="Minimum" tone={terms ? undefined : 'warn'}
            value={!terms ? 'Not set' : debt.minPayment > 0 ? `${dollars(debt.minPayment)} a month` : `${dollars(DebtMath.usualMinimum(debt.balance, debt.aprPct))} a month`}
            sub={terms && !(debt.minPayment > 0) ? 'the usual card minimum' : undefined} />
          {terms && debt.aprPct > 0 && <Line label="Interest this month" value={money(monthlyInterest(debt.balance, debt.aprPct))} />}
          {layer && (
            <>
              <Line label="Paid off" value={layer.paidOff !== undefined ? monthYear(today.adding({ months: layer.paidOff })) : 'Not in this plan'} tone={layer.paidOff !== undefined ? undefined : 'neg'}
                sub={order !== undefined && plan.layers.length > 1 ? `${order} of ${plan.layers.length} in the order paid` : undefined} />
              <Line label="Interest still to pay" value={dollars(layer.interest)} />
            </>
          )}
        </div>
        <div className="ph-gl-actions">
          <button type="button" className="ph-btn ph-btn--primary" onClick={() => { onClose(); onEdit(debt); }}><Icon name="edit" />{terms ? 'Edit' : 'Set its rate and minimum'}</button>
        </div>
      </SheetBody>
    </Sheet>
  );
}
