import { useState, type CSSProperties } from '@ledger/view';
import { Category, CategoryRole, Defaults, LocalDate, MonthKey, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Actions, Choice, ConfirmButton, Dialog, Field, Fields, MoneyInput, NumberInput, TextInput, Toggle } from '../../ui/forms.tsx';
import { cx, Icon } from '../../ui/kit.tsx';
import { catColor, symbolIcon } from '../month.ts';

export const ROLE_LABEL: Record<CategoryRole, string> = { spending: 'Spending', income: 'Income', credit: 'Card credits', transfer: 'Transfers' };

/** The icon and the color of a group or a subcategory. */
function Look({ symbol, color, onSymbol, onColor }: { symbol: string; color: number; onSymbol: (symbol: string) => void; onColor: (color: number) => void }) {
  return (
    <div className="look" style={{ '--c': catColor(color) } as CSSProperties}>
      <div className="look__colors" role="group" aria-label="Color">
        {Array.from({ length: 12 }, (_, i) => (
          <button key={i} type="button" className="look__color" style={{ background: catColor(i) }} aria-pressed={i === color} aria-label={`Color ${i + 1}`} onClick={() => onColor(i)}>
            {i === color && <Icon name="check" />}
          </button>
        ))}
      </div>
      <div className="look__icons" role="group" aria-label="Icon">
        {Defaults.symbols.map((s) => (
          <button key={s} type="button" className={cx('look__icon', s === symbol && 'look__icon--on')} aria-pressed={s === symbol} aria-label={symbolIcon(s).replace(/_/g, ' ')} onClick={() => onSymbol(s)}>
            <Icon name={symbolIcon(s)} fill={s === symbol} />
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * A group: its name, what its transactions are (the role), its starting budget and growth, its icon and
 * color. A budget group belongs to the plan, so it's saved into the active scenario's own setup when it has
 * one; a new one is also saved for real, so every scenario can file transactions under it.
 */
export function GroupEditor({ data, group, onClose, onSaved }: { data: LedgerData; group?: Category; onClose: () => void; onSaved?: (id: string) => void }) {
  const { save, savePlan, remove, removePlan } = useLedger.getState();
  const scenario = useLedger((s) => s.data.activeScenario);
  const [name, setName] = useState(group?.name ?? '');
  const [role, setRole] = useState<CategoryRole>(group?.resolvedRole ?? 'spending');
  const [budget, setBudget] = useState<number | undefined>(group?.monthlyBudget ?? 0);
  const [growth, setGrowth] = useState<number | undefined>(group?.growthPct ?? data.resolvedSettings.inflationPct);
  const [inflation, setInflation] = useState(!group?.ownGrowth);
  const [ends, setEnds] = useState(!!group?.endsAtRetirement);
  const [symbol, setSymbol] = useState(group?.symbol ?? 'tag');
  const [color, setColor] = useState(group?.color ?? data.categories.length % 12);
  const valid = name.trim() !== '' && (role !== 'spending' || (budget !== undefined && (inflation || growth !== undefined)));

  const submit = () => {
    const peers = role === 'spending' ? data.categories : data.groups.filter((g) => g.resolvedRole === role);
    const fields = {
      name: name.trim(), symbol, color,
      role: group && role === group.resolvedRole ? group.role : role === 'spending' ? undefined : role,
      monthlyBudget: role === 'spending' ? budget ?? 0 : 0,
      growthPct: growth ?? group?.growthPct ?? 3,
      ownGrowth: role === 'spending' && !inflation ? true : undefined,
      endsAtRetirement: role === 'spending' && ends ? true : undefined,
    };
    const next = group ? group.copy(fields) : new Category({ ...fields, sortOrder: Math.max(-1, ...peers.map((c) => c.sortOrder)) + 1 });
    if (!group) {
      save(next);
      if (next.isBudgetGroup) savePlan(next);
    } else if (group.isBudgetGroup && !next.isBudgetGroup) {
      // No longer a budget line: it leaves the scenario's own setup and lives on as a real group.
      if (scenario?.plan) removePlan(group);
      save(next);
    } else if (!group.isBudgetGroup && next.isBudgetGroup) {
      save(next);
      savePlan(next);
    } else {
      savePlan(next);
    }
    onSaved?.(next.id);
    onClose();
  };

  return (
    <Dialog open onClose={onClose} wide title={group ? `Edit ${group.name}` : 'New group'}
      footer={(
        <Actions onCancel={onClose} onSave={submit} saveLabel={group ? 'Save changes' : 'Add group'} disabled={!valid}
          danger={group && (
            <>
              <button type="button" className="btn" onClick={() => { savePlan(group.copy({ archived: !group.archived })); onClose(); }}>
                <Icon name={group.archived ? 'unarchive' : 'archive'} />{group.archived ? 'Restore' : 'Archive'}
              </button>
              <ConfirmButton label="Delete" confirm="Delete it, and leave its transactions without a category?" onConfirm={() => {
                if (scenario?.plan) removePlan(group);
                remove(group);
                onClose();
              }} />
            </>
          )} />
      )}>
      <Fields>
        <Field label="Name"><TextInput value={name} onChange={setName} placeholder="Food" autoFocus={!group} /></Field>
        <Field label="What its transactions are">
          <Choice value={role} onChange={setRole} options={CategoryRole.allCases.map((r) => ({ value: r, label: ROLE_LABEL[r] }))} />
        </Field>
        {role === 'spending' && (
          <>
            <Field label="Monthly budget">
              <MoneyInput value={budget} onChange={setBudget} suffix="a month" />
            </Field>
            {!inflation && (
              <Field label="Yearly growth">
                <NumberInput value={growth} onChange={setGrowth} suffix="% a year" />
              </Field>
            )}
            <Field label="Grows" span={2}>
              <Toggle value={inflation} onChange={setInflation} label={`With inflation (${data.resolvedSettings.inflationPct}% a year)`} />
            </Field>
            <Field label="In retirement" span={2}>
              <Toggle value={ends} onChange={setEnds} label="Stops at retirement" />
            </Field>
          </>
        )}
        <Field label="Color and icon" span={2}><Look symbol={symbol} color={color} onSymbol={setSymbol} onColor={setColor} /></Field>
      </Fields>
    </Dialog>
  );
}

/**
 * A subcategory: its name, its group, its look, and the amount set aside on the 1st of every month (money
 * promised every month, like support paid straight from a paycheck, that the bank never sees). Subcategories
 * are always real, whatever the scenario.
 */
export function SubEditor({ data, group, sub, onClose }: { data: LedgerData; group: Category; sub?: Category; onClose: () => void }) {
  const { save, remove } = useLedger.getState();
  const thisMonth = LocalDate.today().monthKey;
  const [name, setName] = useState(sub?.name ?? '');
  const [parent, setParent] = useState(sub?.parentId ?? group.id);
  const [symbol, setSymbol] = useState(sub?.symbol ?? group.symbol);
  const [color, setColor] = useState(sub?.color ?? group.color);
  const [aside, setAside] = useState<number | undefined>(sub?.setAsideMonthly);
  const [since, setSince] = useState(sub?.setAsideSince ?? thisMonth.key);
  const groups = data.groups;
  const sinceMonth = MonthKey.parse(since);
  const fixed = aside !== undefined && aside > 0;
  const valid = name.trim() !== '' && (!fixed || sinceMonth !== undefined);

  const submit = () => {
    const fields = {
      name: name.trim(), symbol, color, parentId: parent,
      setAsideMonthly: fixed ? aside : undefined,
      setAsideSince: fixed ? since : undefined,
    };
    const siblings = data.children(parent);
    save(sub ? sub.copy(fields) : new Category({ ...fields, monthlyBudget: 0, growthPct: group.growthPct, sortOrder: Math.max(-1, ...siblings.map((c) => c.sortOrder)) + 1 }));
    onClose();
  };

  return (
    <Dialog open onClose={onClose} wide title={sub ? `Edit ${sub.name}` : `New subcategory in ${group.name}`}
      footer={(
        <Actions onCancel={onClose} onSave={submit} saveLabel={sub ? 'Save changes' : 'Add subcategory'} disabled={!valid}
          danger={sub && (
            <>
              <button type="button" className="btn" onClick={() => { save(sub.copy({ archived: !sub.archived })); onClose(); }}>
                <Icon name={sub.archived ? 'unarchive' : 'archive'} />{sub.archived ? 'Restore' : 'Archive'}
              </button>
              <ConfirmButton label="Delete" confirm="Delete it, and leave its transactions without a category?" onConfirm={() => { remove(sub); onClose(); }} />
            </>
          )} />
      )}>
      <Fields>
        <Field label="Name"><TextInput value={name} onChange={setName} placeholder="Groceries" autoFocus={!sub} /></Field>
        <Field label="Group">
          <Choice value={parent} onChange={setParent} options={groups.map((g) => ({ value: g.id, label: g.resolvedRole === 'spending' ? g.name : `${g.name} (${ROLE_LABEL[g.resolvedRole].toLowerCase()})` }))} />
        </Field>
        <Field label="Set aside on the 1st">
          <MoneyInput value={aside} onChange={setAside} suffix="a month" placeholder="0" />
        </Field>
        {fixed && (
          <Field label="Since" hint={sinceMonth ? undefined : 'Pick the first month it counts.'}>
            <input className="input" type="month" value={since} onChange={(e) => setSince(e.target.value)} />
          </Field>
        )}
        <Field label="Color and icon" span={2}><Look symbol={symbol} color={color} onSymbol={setSymbol} onColor={setColor} /></Field>
      </Fields>
    </Dialog>
  );
}
