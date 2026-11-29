import { motion } from '@ledger/motion';
import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { BudgetMath, LocalDate, MonthKey, Plan, type Category, type CategoryRole, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural, share } from '../../ui/format.ts';
import { Badge, cx, Icon, Panel, Rolling, Segmented } from '../../ui/kit.tsx';
import { catColor, monthName, monthTitle, symbolIcon } from '../month.ts';
import { GroupEditor, ROLE_LABEL, SubEditor } from './CategoryEditors.tsx';
import { byOrder, growsText, matchView, reordered, subSpending } from './table.ts';

const glide = { type: 'spring', stiffness: 520, damping: 38 } as const;

/** Up and down, for a row in a list you order by hand. */
function Order({ index, count, onMove, name }: { index: number; count: number; onMove: (to: number) => void; name: string }) {
  return (
    <span className="cat__order">
      <button type="button" className="iconbtn" disabled={index === 0} onClick={() => onMove(index - 1)} aria-label={`Move ${name} up`}><Icon name="arrow_upward" /></button>
      <button type="button" className="iconbtn" disabled={index === count - 1} onClick={() => onMove(index + 1)} aria-label={`Move ${name} down`}><Icon name="arrow_downward" /></button>
    </span>
  );
}

/**
 * Categories: the groups on the left (budget groups first, drawn to scale by this month's budget), the
 * picked group's subcategories and set-asides in the middle, and on the right what each group has actually
 * cost against its budget, to move budgets to it.
 */
export function Categories({ selected, onSelect }: { selected: string | undefined; onSelect: (id: string) => void }) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const today = LocalDate.today();
  const budgetNow = (c: Category) => data.categoryBudget(c, today.monthKey, today.year);

  const spending = useMemo(() => data.categories.filter((c) => !c.archived).sort(byOrder), [data]);
  const others = useMemo(() => data.groups.filter((g) => g.resolvedRole !== 'spending'), [data]);
  const archived = useMemo(() => data.allCategories.filter((c) => c.parentId === undefined && c.archived).sort(byOrder), [data]);
  const total = spending.reduce((n, c) => n + budgetNow(c), 0);
  const most = Math.max(1, ...spending.map(budgetNow));
  const group = data.category(selected) ?? spending[0] ?? others[0];
  const sections: { role: CategoryRole; groups: Category[] }[] = [
    { role: 'spending', groups: spending },
    ...(['income', 'credit', 'transfer'] as const).map((role) => ({ role, groups: others.filter((g) => g.resolvedRole === role) })),
  ];

  return (
    <div className="band band--fill cats" style={{ '--cols': 'minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, 1.2fr)', '--min': '30rem' } as CSSProperties}>
      <Panel title="Groups" detail={`${dollars(total)} a month across ${plural(spending.length, 'budget group')}`} scroll
        action={<button type="button" className="btn btn--small btn--primary" onClick={() => setEditing('new')}><Icon name="add" />Add a group</button>}>
        {sections.filter((s) => s.groups.length > 0).map((section) => (
          <div key={section.role} className="cat__section">
            <div className="cat__head label"><span>{section.role === 'spending' ? 'Budget groups' : ROLE_LABEL[section.role]}</span>{section.role === 'spending' && <span>{monthName(today.monthKey)}'s budget</span>}</div>
            {section.groups.map((g, i) => {
              const amount = g.isBudgetGroup ? budgetNow(g) : 0;
              return (
                <motion.div key={g.id} layout="position" transition={glide} className={cx('cat', group?.id === g.id && 'cat--on')} style={{ '--c': catColor(g.color) } as CSSProperties}>
                  <button type="button" className="cat__main" onClick={() => onSelect(g.id)} aria-pressed={group?.id === g.id}>
                    <Badge icon={symbolIcon(g.symbol)} tone={catColor(g.color)} solid size="2rem" />
                    <span className="cat__name">
                      <span className="truncate">{g.name}</span>
                      <span className="cat__detail truncate">{plural(data.children(g.id).length, 'subcategory', 'subcategories')}</span>
                    </span>
                    {g.isBudgetGroup && (
                      <>
                        <span className="cat__bar" aria-hidden="true"><span style={{ transform: `scaleX(${(amount / most).toFixed(4)})` }} /></span>
                        <span className="cat__value num">{amount > 0.5 ? dollars(amount) : 'no budget'}</span>
                      </>
                    )}
                  </button>
                  <Order index={i} count={section.groups.length} name={g.name} onMove={(to) => savePlan(...reordered(section.groups, i, to))} />
                </motion.div>
              );
            })}
          </div>
        ))}
        {archived.length > 0 && (
          <div className="cat__section">
            <div className="cat__head label"><span>Archived</span></div>
            {archived.map((g) => (
              <div key={g.id} className="cat cat--archived">
                <button type="button" className="cat__main" onClick={() => setEditing(g)}>
                  <Badge icon={symbolIcon(g.symbol)} size="2rem" tone="var(--ink-3)" />
                  <span className="cat__name"><span className="truncate">{g.name}</span><span className="cat__detail">archived</span></span>
                </button>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {group ? <GroupPanel data={data} group={group} takeHome={data.takeHome(today.monthKey, today.year)} onEdit={() => setEditing(group)} /> : (
        <Panel title="No groups yet"><p className="empty">Add a group to start.</p></Panel>
      )}

      <MatchBudgets data={data} />

      {editing && <GroupEditor data={data} group={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={editing === 'new' ? onSelect : undefined} />}
    </div>
  );
}

/** One group: what it is, and its subcategories with what they spent and what's set aside on the 1st. */
function GroupPanel({ data, group, takeHome, onEdit }: { data: LedgerData; group: Category; takeHome: number; onEdit: () => void }) {
  const save = useLedger((s) => s.save);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const today = LocalDate.today();
  const thisMonth = today.monthKey, lastMonth = thisMonth.adding({ months: -1 });
  const subs = data.children(group.id);
  const archived = data.subcategories.filter((c) => c.parentId === group.id && c.archived).sort(byOrder);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spent = useMemo(() => subSpending(data, group, thisMonth), [data, group.resolvedRole, thisMonth.key]);
  const budget = group.isBudgetGroup ? data.categoryBudget(group, thisMonth, today.year) : 0;
  const changes = Object.keys(group.overrides ?? {}).length;
  const aside = subs.reduce((n, c) => n + (c.setAsideMonthly ?? 0), 0);
  const most = Math.max(1, ...subs.map((c) => Math.max(spent.get(c.id)?.now ?? 0, spent.get(c.id)?.last ?? 0, c.setAsideMonthly ?? 0)));

  return (
    <Panel title={group.name} detail={group.archived ? 'archived' : ROLE_LABEL[group.resolvedRole].toLowerCase()} scroll
      action={<button type="button" className="btn btn--small" onClick={onEdit}><Icon name="edit" />Edit group</button>}>
      <div className="catd" style={{ '--c': catColor(group.color) } as CSSProperties}>
        <Badge icon={symbolIcon(group.symbol)} tone={catColor(group.color)} solid size="3.25rem" />
        {group.isBudgetGroup && (
          <div className="catd__lead">
            <div className="figure catd__figure"><Rolling value={budget} format={dollars} /> <span className="label">a month in {monthName(thisMonth)}</span></div>
            <p className="small muted">
              Starts at {dollars(group.monthlyBudget)} and {growsText(group)}
              {changes > 0 ? `; ${plural(changes, 'amount')} set by hand in the table` : ''}
              {takeHome > 0.5 && budget > 0.5 ? `. ${share(budget / takeHome)} of take-home.` : '.'}
            </p>
          </div>
        )}
      </div>

      <div className="subs" style={{ '--c': catColor(group.color) } as CSSProperties}>
        <div className="subs__head label"><span>Subcategories</span><span>{monthName(lastMonth).slice(0, 3)}</span><span>{monthName(thisMonth).slice(0, 3)}</span><span>On the 1st</span><span /></div>
        {subs.length === 0 && <p className="empty">No subcategories yet.</p>}
        {subs.map((c, i) => {
          const s = spent.get(c.id);
          return (
            <motion.div key={c.id} layout="position" transition={glide} className="sub">
              <button type="button" className="sub__main" onClick={() => setEditing(c)}>
                <span className="sub__name">
                  <span className="truncate">{c.name}</span>
                  <span className="sub__bar" aria-hidden="true"><span style={{ transform: `scaleX(${(Math.max(0, s?.now ?? 0) / most).toFixed(4)})` }} /></span>
                </span>
                <span className="num muted">{s?.last ? dollars(s.last) : '–'}</span>
                <span className="num">{s?.now ? dollars(s.now) : '–'}</span>
                <span className={cx('num', !c.setAsideMonthly && 'faint')} title={c.setAsideMonthly && c.setAsideSince ? `Since ${monthTitle(MonthKey.parse(c.setAsideSince) ?? thisMonth)}` : undefined}>
                  {c.setAsideMonthly ? dollars(c.setAsideMonthly) : '–'}
                </span>
              </button>
              <Order index={i} count={subs.length} name={c.name} onMove={(to) => save(...reordered(subs, i, to))} />
            </motion.div>
          );
        })}
        {archived.map((c) => (
          <div key={c.id} className="sub sub--archived">
            <button type="button" className="sub__main" onClick={() => setEditing(c)}>
              <span className="sub__name"><span className="truncate">{c.name}</span></span>
              <span /><span /><span className="tiny">archived</span>
            </button>
          </div>
        ))}
      </div>
      <div><button type="button" className="btn btn--small" onClick={() => setEditing('new')}><Icon name="add" />Add a subcategory</button></div>
      {aside > 0.5 && <p className="tiny muted">{dollars(aside)} is set aside on the 1st of every month in this group.</p>}
      {editing && <SubEditor data={data} group={group} sub={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

/**
 * Budgets matched to what things cost: each group's average month (solid) against its budget (the line).
 * Ticking a group moves its line to the average; applying saves the ticked ones from this month on.
 */
function MatchBudgets({ data }: { data: LedgerData }) {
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

  return (
    <Panel title="Match budgets to what things cost" scroll
      action={<Segmented label="Months to average" value={months} onChange={setMonths} options={[{ value: '3', label: '3 months' }, { value: '6', label: '6 months' }, { value: '12', label: '12 months' }]} />}>
      <div className="match">
        {suggestions.map((s) => {
          const same = Math.abs(s.change) < 1, ticked = on(s);
          const line = (ticked ? s.suggested : s.current) / most;
          return (
            <button key={s.id} type="button" className={cx('match__row', ticked && 'match__row--on')} disabled={same} aria-pressed={ticked} onClick={() => toggle(s.id)}
              style={{ '--c': catColor(s.category.color) } as CSSProperties}>
              <span className="match__tick"><Icon name={ticked ? 'check_box' : 'check_box_outline_blank'} fill={ticked} /></span>
              <span className="match__name truncate">{s.category.name}</span>
              <span className="match__track" aria-hidden="true">
                <span className="match__cost" style={{ transform: `scaleX(${(Math.max(0, s.average) / most).toFixed(4)})` }} />
                <span className="match__line" style={{ transform: `translateX(${(line * 100).toFixed(3)}%)` }} />
              </span>
              <span className="match__num num">{dollars(s.average)}<span className="tiny muted">costs</span></span>
              <span className="match__num num">{dollars(ticked ? s.suggested : s.current)}<span className={cx('tiny', ticked ? (s.change > 0 ? 'warn' : 'pos') : 'muted')}>{same ? 'no change' : ticked ? `was ${dollars(s.current)}` : `could be ${dollars(s.suggested)}`}</span></span>
            </button>
          );
        })}
      </div>
      <div className="match__foot">
        <div>
          <div className="match__total">
            <span><span className="label">Budget a month now</span><span className="figure">{dollars(before)}</span></span>
            <span><span className="label">With the ticked ones</span><span className={cx('figure', after > before + 0.5 ? 'warn' : after < before - 0.5 ? 'pos' : undefined)}><Rolling value={after} format={dollars} /></span></span>
          </div>
        </div>
        <button type="button" className="btn btn--primary" disabled={chosen.length === 0}
          onClick={() => { savePlan(...chosen.map((s) => BudgetMath.apply(s, LocalDate.today()))); setSkipped(new Set()); }}>
          {chosen.length ? `Apply ${plural(chosen.length, 'budget')}` : 'Nothing to apply'}
        </button>
      </div>
    </Panel>
  );
}
