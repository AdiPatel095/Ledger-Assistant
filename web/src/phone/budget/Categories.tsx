import { motion } from '@ledger/motion';
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { GroupEditor, ROLE_LABEL, SubEditor } from '../../app/budget/CategoryEditors.tsx';
import { byOrder, growsText, matchView, reordered, subSpending } from '../../app/budget/table.ts';
import { catColor, monthName, symbolIcon } from '../../app/month.ts';
import { useRoute } from '../../app/router.ts';
import { BudgetMath, LocalDate, Plan, type Category, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { SPRING } from '../frame.ts';
import { still } from '../gestures.ts';
import { Deck, Fact, Facts, Head, Line, Press, Seg } from '../kit.tsx';

/**
 * The categories in the hand. Budget groups are rows drawn to scale by this month's budget; pressing one
 * opens it in place (its subcategories with what they came to last month and this one, and what's set
 * aside on the 1st), pushing the rows under it down; holding it opens its editor. "Order" turns the rows'
 * figures into arrows that move them. Then the groups that aren't budgets, and budgets matched to what
 * things have cost. The editors are the shared ones.
 */
export function Categories({ selected, screens }: { selected: string | undefined; screens: ReactNode }) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const go = useRoute((s) => s.go);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const [ordering, setOrdering] = useState(false);
  const today = LocalDate.today();
  const budgetNow = (c: Category) => data.categoryBudget(c, today.monthKey, today.year);

  const spending = useMemo(() => data.categories.filter((c) => !c.archived).sort(byOrder), [data]);
  const others = useMemo(() => data.groups.filter((g) => g.resolvedRole !== 'spending'), [data]);
  const archived = useMemo(() => data.allCategories.filter((c) => c.parentId === undefined && c.archived).sort(byOrder), [data]);
  const total = spending.reduce((n, c) => n + budgetNow(c), 0);
  const most = Math.max(1, ...spending.map(budgetNow));
  const takeHome = data.takeHome(today.monthKey, today.year);
  const subs = spending.reduce((n, c) => n + data.children(c.id).length, 0);
  const aside = data.subcategories.filter((c) => !c.archived).reduce((n, c) => n + (c.setAsideMonthly ?? 0), 0);
  const sections = (['income', 'credit', 'transfer'] as const).map((role) => ({ role, groups: others.filter((g) => g.resolvedRole === role) })).filter((s) => s.groups.length > 0);
  const toggle = (id: string) => go('budget', 'categories', ...(selected === id ? [] : [id]));

  // A group opened from somewhere else (a group's sheet on the amounts screen) is brought into view.
  useEffect(() => {
    if (selected) document.querySelector('.ph-cat--open')?.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' });
    // Only when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const row = (g: Category, i: number, peers: Category[]) => (
    <Group key={g.id} data={data} group={g} open={selected === g.id} ordering={ordering} amount={g.isBudgetGroup ? budgetNow(g) : undefined} most={most} takeHome={takeHome}
      onToggle={() => toggle(g.id)} onEdit={() => setEditing(g)}
      onMove={i > 0 || i < peers.length - 1 ? (by) => savePlan(...reordered(peers, i, i + by)) : undefined} canUp={i > 0} canDown={i < peers.length - 1} />
  );

  return (
    <>
      <Head title="Categories" figure={{ value: total, format: dollars, word: 'a month' }}
        caption={`a month across ${plural(spending.length, 'budget group')}`} note="">
        <Facts>
          <Fact label="Subcategories" value={subs} />
          <Fact label="Of take-home" value={takeHome > 0.5 ? share(total / takeHome) : '–'} sub={monthName(today.monthKey)} />
          <Fact label="Set aside" value={dollars(aside)} sub="on the 1st" />
        </Facts>
      </Head>
      {screens}
      <Deck title="Budget groups"
        action={(
          <span className="ph-cats__tools">
            <button type="button" className="ph-chip" aria-pressed={ordering} onClick={() => setOrdering((on) => !on)}><Icon name="swap_vert" />Order</button>
            <button type="button" className="ph-iconbtn ph-iconbtn--primary" onClick={() => setEditing('new')} aria-label="Add a group"><Icon name="add" /></button>
          </span>
        )}>
        {spending.length === 0 ? <p className="ph-empty">No budget groups yet.</p> : <div className="ph-cats">{spending.map((g, i) => row(g, i, spending))}</div>}
      </Deck>

      {sections.length > 0 && (
        <Deck title="Other groups">
          {sections.map((s) => (
            <div key={s.role} className="ph-cats">
              <span className="label ph-cats__role">{ROLE_LABEL[s.role]}</span>
              {s.groups.map((g, i) => row(g, i, s.groups))}
            </div>
          ))}
        </Deck>
      )}

      <Match data={data} />

      {archived.length > 0 && (
        <Deck title="Archived">
          <div>
            {archived.map((g) => (
              <button key={g.id} type="button" className="ph-line" onClick={() => setEditing(g)}>
                <span className="ph-line__label"><span className="truncate muted">{g.name}</span></span>
                <span className="ph-line__value muted"><Icon name="unarchive" /></span>
              </button>
            ))}
          </div>
        </Deck>
      )}

      {editing && <GroupEditor data={data} group={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={editing === 'new' ? (id) => go('budget', 'categories', id) : undefined} />}
    </>
  );
}

/** Up and down, for a row in a list ordered by hand. */
function Order({ name, canUp, canDown, onMove }: { name: string; canUp: boolean; canDown: boolean; onMove: (by: -1 | 1) => void }) {
  return (
    <span className="ph-cat__order">
      <button type="button" className="ph-iconbtn" disabled={!canUp} onClick={() => onMove(-1)} aria-label={`Move ${name} up`}><Icon name="arrow_upward" /></button>
      <button type="button" className="ph-iconbtn" disabled={!canDown} onClick={() => onMove(1)} aria-label={`Move ${name} down`}><Icon name="arrow_downward" /></button>
    </span>
  );
}

/** A group as a row, and (opened) what's in it. */
function Group({ data, group, open, ordering, amount, most, takeHome, onToggle, onEdit, onMove, canUp, canDown }: {
  data: LedgerData;
  group: Category;
  open: boolean;
  ordering: boolean;
  /** This month's budget, for a budget group. */
  amount: number | undefined;
  most: number;
  takeHome: number;
  onToggle: () => void;
  onEdit: () => void;
  onMove?: (by: -1 | 1) => void;
  canUp: boolean;
  canDown: boolean;
}) {
  const count = data.children(group.id).length;
  return (
    <motion.div layout={ordering ? 'position' : false} transition={SPRING.settle} className={cx('ph-cat', open && 'ph-cat--open')} style={{ '--c': catColor(group.color) } as CSSProperties}>
      <div className="ph-cat__top">
        <Press className="ph-cat__head" onTap={onToggle} onHold={onEdit} pressed={open}>
          <span className="ph-cat__icon"><Icon name={symbolIcon(group.symbol)} fill /></span>
          <span className="ph-cat__name">
            <span className="truncate">{group.name}</span>
            <span className="ph-cat__detail truncate">{plural(count, 'subcategory', 'subcategories')}</span>
          </span>
          {!ordering && amount !== undefined && <span className="ph-cat__value figure num">{amount > 0.5 ? dollars(amount) : 'no budget'}</span>}
          {!ordering && <Icon name="expand_more" className={cx('ph-cat__caret', open && 'ph-cat__caret--open')} />}
          {amount !== undefined && <span className="ph-cat__bar" aria-hidden="true"><span style={{ transform: `scaleX(${(amount / most).toFixed(4)})` }} /></span>}
        </Press>
        {ordering && onMove && <Order name={group.name} canUp={canUp} canDown={canDown} onMove={onMove} />}
      </div>
      <div className="ph-cat__body" aria-hidden={!open}>
        <div className="ph-cat__inner">{open && <Inside data={data} group={group} ordering={ordering} takeHome={takeHome} amount={amount} onEdit={onEdit} />}</div>
      </div>
    </motion.div>
  );
}

/** An opened group: how its budget is made, and its subcategories with what they came to and what's set aside on the 1st. */
function Inside({ data, group, ordering, takeHome, amount, onEdit }: { data: LedgerData; group: Category; ordering: boolean; takeHome: number; amount: number | undefined; onEdit: () => void }) {
  const save = useLedger((s) => s.save);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const thisMonth = LocalDate.today().monthKey, lastMonth = thisMonth.adding({ months: -1 });
  const subs = data.children(group.id);
  const archived = data.subcategories.filter((c) => c.parentId === group.id && c.archived).sort(byOrder);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spent = useMemo(() => subSpending(data, group, thisMonth), [data, group.resolvedRole, thisMonth.key]);
  const changes = Object.keys(group.overrides ?? {}).length;
  const most = Math.max(1, ...subs.map((c) => Math.max(spent.get(c.id)?.now ?? 0, spent.get(c.id)?.last ?? 0, c.setAsideMonthly ?? 0)));

  return (
    <>
      {amount !== undefined && (
        <div>
          <Line label="Starts at" sub={growsText(group)} value={dollars(group.monthlyBudget)} />
          {takeHome > 0.5 && amount > 0.5 && <Line label="Of take-home" value={share(amount / takeHome)} />}
          {changes > 0 && <Line label="Set by hand" value={plural(changes, 'amount')} />}
        </div>
      )}
      <div className="ph-subs">
        <div className="ph-subs__head label"><span>Subcategories</span><span>{monthName(lastMonth).slice(0, 3)}</span><span>{monthName(thisMonth).slice(0, 3)}</span><span>On the 1st</span></div>
        {subs.length === 0 && <p className="ph-empty ph-subs__none">No subcategories yet.</p>}
        {subs.map((c, i) => {
          const s = spent.get(c.id);
          return (
            <motion.div key={c.id} layout={ordering ? 'position' : false} transition={SPRING.settle} className="ph-sub">
              <button type="button" className="ph-sub__main" onClick={() => setEditing(c)}>
                <span className="ph-sub__name">
                  <span className="truncate">{c.name}</span>
                  <span className="ph-sub__bar" aria-hidden="true"><span style={{ transform: `scaleX(${(Math.max(0, s?.now ?? 0) / most).toFixed(4)})` }} /></span>
                </span>
                {!ordering && (
                  <>
                    <span className="num muted">{s?.last ? dollars(s.last) : '–'}</span>
                    <span className="num">{s?.now ? dollars(s.now) : '–'}</span>
                    <span className={cx('num', !c.setAsideMonthly && 'faint')}>{c.setAsideMonthly ? dollars(c.setAsideMonthly) : '–'}</span>
                  </>
                )}
              </button>
              {ordering && <Order name={c.name} canUp={i > 0} canDown={i < subs.length - 1} onMove={(by) => save(...reordered(subs, i, i + by))} />}
            </motion.div>
          );
        })}
        {archived.map((c) => (
          <div key={c.id} className="ph-sub ph-sub--archived">
            <button type="button" className="ph-sub__main" onClick={() => setEditing(c)}>
              <span className="ph-sub__name"><span className="truncate">{c.name}</span></span>
              <span /><span /><span className="tiny">archived</span>
            </button>
          </div>
        ))}
      </div>
      <div className="ph-bud__actions">
        <button type="button" className="ph-btn" onClick={() => setEditing('new')}><Icon name="add" />Subcategory</button>
        <button type="button" className="ph-btn" onClick={onEdit}><Icon name="edit" />Edit group</button>
      </div>
      {editing && <SubEditor data={data} group={group} sub={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/**
 * Budgets matched to what things cost: each group's average month (solid) against its budget (the line).
 * Pressing a group moves its line to the average; applying saves the picked ones from this month on.
 */
function Match({ data }: { data: LedgerData }) {
  const savePlan = useLedger((s) => s.savePlan);
  const [months, setMonths] = useState<'3' | '6' | '12'>('6');
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const suggestions = useMemo(() => BudgetMath.suggestedBudgets(data, Number(months), LocalDate.today()).sort((a, b) => byOrder(a.category, b.category)), [data, months]);
  const { on, chosen, before, after, most } = matchView(suggestions, skipped);
  const toggle = (id: string) => setSkipped((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  if (suggestions.length === 0) return null;

  return (
    <Deck title="Match budgets" detail="to what things cost">
      <Seg label="Months to average" value={months} onChange={setMonths} options={[{ value: '3', label: '3 months' }, { value: '6', label: '6 months' }, { value: '12', label: '12 months' }]} />
      <div className="ph-match">
        {suggestions.map((s) => {
          const same = Math.abs(s.change) < 1, ticked = on(s);
          const line = (ticked ? s.suggested : s.current) / most;
          return (
            <button key={s.id} type="button" className={cx('ph-match__row', ticked && 'ph-match__row--on')} disabled={same} aria-pressed={ticked} onClick={() => toggle(s.id)}
              style={{ '--c': catColor(s.category.color) } as CSSProperties}>
              <Icon name={ticked ? 'check_box' : 'check_box_outline_blank'} fill={ticked} className="ph-match__tick" />
              <span className="ph-match__name truncate">{s.category.name}</span>
              <span className="ph-match__num num">{dollars(ticked ? s.suggested : s.current)}</span>
              <span className="ph-match__track" aria-hidden="true">
                <span className="ph-match__cost" style={{ transform: `scaleX(${(Math.max(0, s.average) / most).toFixed(4)})` }} />
                <span className="ph-match__line" style={{ left: `${(line * 100).toFixed(3)}%` }} />
              </span>
              <span className={cx('ph-match__was tiny num', ticked ? (s.change > 0 ? 'warn' : 'pos') : 'muted')}>
                costs {dollars(s.average)}{same ? '' : ticked ? `, was ${dollars(s.current)}` : `, could be ${dollars(s.suggested)}`}
              </span>
            </button>
          );
        })}
      </div>
      <div className="ph-match__foot">
        <span className="ph-match__total"><span className="label">Now</span><span className="figure num">{dollars(before)}</span></span>
        <span className="ph-match__total"><span className="label">With these</span><span className={cx('figure', after > before + 0.5 ? 'warn' : after < before - 0.5 ? 'pos' : undefined)}><Rolling value={after} format={dollars} /></span></span>
        <button type="button" className="ph-btn ph-btn--primary" disabled={chosen.length === 0}
          onClick={() => { savePlan(...chosen.map((s) => BudgetMath.apply(s, LocalDate.today()))); setSkipped(new Set()); }}>
          {chosen.length ? `Apply ${chosen.length}` : 'Nothing to apply'}
        </button>
      </div>
    </Deck>
  );
}
