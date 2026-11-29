import { motion } from '@ledger/motion';
import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { GroupEditor, ROLE_LABEL, SubEditor } from '../../app/budget/CategoryEditors.tsx';
import { byOrder, growsText, reordered, subSpending, type BudgetModel } from '../../app/budget/table.ts';
import { catColor, monthName, monthTitle } from '../../app/month.ts';
import { useRoute } from '../../app/router.ts';
import { MonthKey, Plan, type Category, type CategoryRole } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Tape, useKeys, useScene, Values, type Piece } from '../kit.tsx';

const ROLES: CategoryRole[] = ['spending', 'income', 'credit', 'transfer'];
const glide = { type: 'spring', stiffness: 520, damping: 40 } as const;
/** A lighter tone of a color, for the piece after one of the same color. */
const lighter = (color: string): string => `color-mix(in oklch, ${color} 62%, transparent)`;

/** A group as the scene draws it: what its subcategories came to last month and this, and what's set aside. */
interface GroupView {
  group: Category;
  color: string;
  subs: SubView[];
  archived: Category[];
  budget: number;
  now: number;
  last: number;
  aside: number;
}
interface SubView { sub: Category; color: string; now: number; last: number; aside: number; /** Set aside and not yet spent: still counted this month. */ held: number }

/**
 * The categories: every group as a row (its subcategories' spending this month end to end, under the mark
 * of its budget), opening to its subcategories with what's set aside on the 1st. The channel is the open
 * group to scale, last month over this one. Groups and subcategories are added, edited, ordered and
 * archived here with the shared editors.
 */
export function CategoriesScene({ model }: { model: BudgetModel }) {
  const data = useLedger((s) => s.current);
  const { save, savePlan } = useLedger.getState();
  const go = useRoute((s) => s.go);
  const asked = useRoute((s) => (s.section === 'budget' && s.rest[0] === 'categories' ? s.rest[1] : undefined));
  const { on } = useScene();
  const [picked, setPicked] = useState<string | undefined>(asked);
  const [hot, setHot] = useState<string | null>(null);
  const [hotSub, setHotSub] = useState<string | null>(null);
  const [editGroup, setEditGroup] = useState<Category | 'new' | null>(null);
  const [editSub, setEditSub] = useState<{ group: Category; sub?: Category } | null>(null);
  const thisMonth = model.today.monthKey, lastMonth = thisMonth.adding({ months: -1 });
  // The address names the open group; the choice is kept when the reel travels away and back.
  useEffect(() => { if (asked) setPicked(asked); }, [asked]);

  const views = useMemo(() => {
    // What each subcategory came to depends on what its group's transactions are, so once per kind of group.
    const spent = new Map<CategoryRole, Map<string, { now: number; last: number }>>();
    const view = (group: Category): GroupView => {
      const role = group.resolvedRole;
      if (!spent.has(role)) spent.set(role, subSpending(data, group, thisMonth));
      const by = spent.get(role)!;
      const color = catColor(group.color);
      const subs = data.children(group.id).map((sub, i, all): SubView => {
        const s = by.get(sub.id) ?? { now: 0, last: 0 };
        const tone = catColor(sub.color);
        const since = sub.setAsideSince ? MonthKey.parse(sub.setAsideSince) : undefined;
        const aside = sub.setAsideMonthly && (!since || !since.isAfter(thisMonth)) ? sub.setAsideMonthly : 0;
        return { sub, now: Math.max(0, s.now), last: Math.max(0, s.last), aside: sub.setAsideMonthly ?? 0, held: Math.max(0, aside - Math.max(0, s.now)), color: i > 0 && all[i - 1].color === sub.color && i % 2 ? lighter(tone) : tone };
      });
      const own = by.get(group.id) ?? { now: 0, last: 0 };
      return {
        group, color, subs,
        archived: data.subcategories.filter((c) => c.parentId === group.id && c.archived).sort(byOrder),
        budget: group.isBudgetGroup ? data.categoryBudget(group, thisMonth, model.today.year) : 0,
        now: subs.reduce((n, s) => n + s.now, 0) + Math.max(0, own.now),
        last: subs.reduce((n, s) => n + s.last, 0) + Math.max(0, own.last),
        aside: subs.reduce((n, s) => n + s.aside, 0),
      };
    };
    const live = [...data.categories.filter((c) => !c.archived).sort(byOrder), ...data.groups.filter((g) => g.resolvedRole !== 'spending')];
    return {
      sections: ROLES.map((role) => ({ role, groups: live.filter((g) => g.resolvedRole === role).map(view) })).filter((s) => s.groups.length > 0),
      archived: data.allCategories.filter((c) => c.parentId === undefined && c.archived).sort(byOrder),
    };
  }, [data, thisMonth.key, model.today.year]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = views.sections.flatMap((s) => s.groups);
  const open = all.find((v) => v.group.id === picked) ?? all.find((v) => v.budget > 0.5) ?? all[0];
  const budgets = all.filter((v) => v.group.isBudgetGroup);
  const total = budgets.reduce((n, v) => n + v.budget, 0);
  const asideTotal = all.reduce((n, v) => n + v.aside, 0);
  const takeHome = data.takeHome(thisMonth, model.today.year);
  // One scale for the rows: the largest budget, or the most a group came to.
  const most = Math.max(1, ...all.filter((v) => v.group.resolvedRole === 'spending').map((v) => Math.max(v.budget, v.now + v.subs.reduce((n, s) => n + s.held, 0), v.last))) * 1.04;
  // The open group's subcategories read against each other on a scale of their own.
  const subMost = Math.max(1, ...(open?.subs ?? []).map((s) => Math.max(s.now + s.held, s.last))) * 1.04;
  const select = (id: string) => go('budget', 'categories', id);
  const move = (list: GroupView[], from: number, to: number) => savePlan(...reordered(list.map((v) => v.group), from, to));

  // The open group on the channel: last month over this month, by subcategory, on one scale.
  const c = useMemo(() => {
    if (!open) return undefined;
    const loose = (amount: number, id: string): Piece[] => (amount > 0.5 ? [{ id, amount, color: 'var(--ink-3)', label: 'In the group itself' }] : []);
    const now: Piece[] = [
      ...open.subs.flatMap((s): Piece[] => [
        { id: s.sub.id, amount: s.now, color: s.color, label: s.sub.name },
        { id: `${s.sub.id}+`, amount: s.held, color: s.color, label: `${s.sub.name}, set aside`, kind: 'line' },
      ]),
      ...loose(open.now - open.subs.reduce((n, s) => n + s.now, 0), 'own'),
    ];
    const last: Piece[] = [
      ...open.subs.map((s): Piece => ({ id: s.sub.id, amount: s.last, color: s.color, label: s.sub.name })),
      ...loose(open.last - open.subs.reduce((n, s) => n + s.last, 0), 'own'),
    ];
    const drawn = now.reduce((n, p) => n + p.amount, 0);
    return { now, last, drawn, scale: Math.max(1, open.budget, drawn, open.last) * 1.05 };
  }, [open]);

  useKeys({
    n: () => setEditGroup('new'), N: () => setEditGroup('new'),
    e: () => { if (open) setEditGroup(open.group); }, E: () => { if (open) setEditGroup(open.group); },
    a: () => { if (open) setEditSub({ group: open.group }); }, A: () => { if (open) setEditSub({ group: open.group }); },
    ArrowDown: () => { const next = all[all.indexOf(open) + 1]; if (next) select(next.group.id); },
    ArrowUp: () => { const next = all[all.indexOf(open) - 1]; if (next) select(next.group.id); },
  }, on);

  const read = all.find((v) => v.group.id === hot) ?? open;
  const readSub = hotSub ? all.flatMap((v) => v.subs).find((s) => s.sub.id === hotSub) : undefined;
  const isBudget = read?.group.isBudgetGroup;

  return (
    <Scene id="categories" name="Categories" className="lt-bc"
      figure={read ? <Rolling value={isBudget ? read.budget : read.now} format={dollars} /> : '–'}
      caption={!read ? 'No groups yet.' : isBudget
        ? `a month for ${read.group.name}${takeHome > 0.5 && read.budget > 0.5 ? `, ${share(read.budget / takeHome)} of take-home` : ''}`
        : `in ${read.group.name} in ${monthName(thisMonth)}`}
      aside={(
        <>
          <div className="lt-facts">
            <Fact label={plural(budgets.length, 'budget group')}><strong>{dollars(total)}</strong> a month</Fact>
            {asideTotal > 0.5 && <Fact label="Set aside on the 1st"><strong>{dollars(asideTotal)}</strong> a month</Fact>}
          </div>
          <button type="button" className="btn btn--small btn--primary" onClick={() => setEditGroup('new')} aria-keyshortcuts="N"><Icon name="add" />Add a group<Key>N</Key></button>
        </>
      )}>
      {open && c && (
        <Channel className="lt-bc-channel">
          <Gutter title={open.group.name} label={plural(open.subs.length, 'subcategory', 'subcategories')}>
            <span className="lt-bg-steps">
              <button type="button" className="lt-bg-step" onClick={() => setEditGroup(open.group)} aria-keyshortcuts="E"><Icon name="edit" />Edit<Key>E</Key></button>
              <button type="button" className="lt-bg-step" onClick={() => setEditSub({ group: open.group })} aria-keyshortcuts="A"><Icon name="add" />Subcategory<Key>A</Key></button>
            </span>
          </Gutter>
          <Line>
            <Tape scale={c.scale} pieces={c.last.map((p) => ({ ...p, off: hotSub != null && p.id !== hotSub }))} onHot={setHotSub} style={{ '--tape-h': '1.125rem' } as CSSProperties} className="lt-bc-last" />
            <Tape className="lt-bg-tape" scale={c.scale} pieces={c.now.map((p) => ({ ...p, off: hotSub != null && p.id.replace(/\+$/, '') !== hotSub }))} limit={open.budget > 0.5 ? open.budget : undefined} labels
              onHot={(id) => setHotSub(id ? id.replace(/\+$/, '') : null)} onPick={(id) => { const s = open.subs.find((x) => x.sub.id === id.replace(/\+$/, '')); if (s) setEditSub({ group: open.group, sub: s.sub }); }}
              style={{ '--tape-h': '5rem' } as CSSProperties} />
            <Axis scale={c.scale} />
          </Line>
          <Values className="lt-values--facts">
            <Fact label={monthName(lastMonth)}>{dollars(open.last)}</Fact>
            <Fact label={monthName(thisMonth)} tone={open.budget > 0.5 && c.drawn > open.budget + 0.5 ? 'neg' : undefined}>
              <strong>{dollars(c.drawn)}</strong>{open.group.isBudgetGroup ? (open.budget > 0.5 ? ` of ${dollars(open.budget)}` : ', no budget') : ''}
            </Fact>
          </Values>

          <span />
          <div className="lt-legend">
            <span><span className="lt-legend__solid" />Spent</span>
            <span><span className="lt-bg-legend__box" />Set aside, still held</span>
            {open.budget > 0.5 && <span><span className="lt-legend__line" />Budget</span>}
            {open.group.isBudgetGroup && <span>Starts at {dollars(open.group.monthlyBudget)}, {growsText(open.group)}</span>}
            {open.group.isBudgetGroup && Object.keys(open.group.overrides ?? {}).length > 0 && <span>{plural(Object.keys(open.group.overrides ?? {}).length, 'amount')} set by hand</span>}
          </div>
          <span />
        </Channel>
      )}

      <Ledger className="lt-bc-two">
        <div className="lt-bc-col">
          <Row head name="Group" values={<><span>{monthName(lastMonth).slice(0, 3)}</span><span>{monthName(thisMonth).slice(0, 3)}</span><span>Budget</span></>}><Axis scale={most} /></Row>
          {views.sections.map((section) => (
            <div key={section.role} className="lt-bc-section">
              {section.role !== 'spending' && <div className="lt-bc-section__head label">{ROLE_LABEL[section.role]}</div>}
              {section.groups.map((v, i) => (
                <motion.div key={v.group.id} layout="position" transition={glide}>
                  <Row name={v.group.name} sub={plural(v.subs.length, 'subcategory', 'subcategories')} dot={v.color} onClick={() => select(v.group.id)} pressed={open?.group.id === v.group.id}
                    hot={hot === v.group.id} onHot={(isHot) => setHot(isHot ? v.group.id : null)} className="lt-bc-row"
                    values={<><span className="muted">{v.last > 0.5 ? dollars(v.last) : '–'}</span><span>{v.now > 0.5 ? dollars(v.now) : '–'}</span><strong>{v.group.isBudgetGroup ? (v.budget > 0.5 ? dollars(v.budget) : 'none') : ''}</strong></>}>
                    {v.group.resolvedRole === 'spending' && (
                      <Tape scale={most} limit={v.budget > 0.5 ? v.budget : undefined} style={{ '--tape-h': '1.375rem' } as CSSProperties} className="lt-bg-tape"
                        pieces={v.subs.flatMap((s): Piece[] => [{ id: s.sub.id, amount: s.now, color: s.color }, { id: `${s.sub.id}+`, amount: s.held, color: s.color, kind: 'line' }])} />
                    )}
                    <span className="lt-bc-order">
                      <button type="button" className="iconbtn" disabled={i === 0} onClick={() => move(section.groups, i, i - 1)} aria-label={`Move ${v.group.name} up`}><Icon name="arrow_upward" /></button>
                      <button type="button" className="iconbtn" disabled={i === section.groups.length - 1} onClick={() => move(section.groups, i, i + 1)} aria-label={`Move ${v.group.name} down`}><Icon name="arrow_downward" /></button>
                    </span>
                  </Row>
                </motion.div>
              ))}
            </div>
          ))}
          {views.archived.length > 0 && (
            <div className="lt-bc-section">
              <div className="lt-bc-section__head label">Archived</div>
              {views.archived.map((g) => <Row key={g.id} name={g.name} sub="archived" dim className="lt-bc-row" onClick={() => setEditGroup(g)} values={<span />} />)}
            </div>
          )}
          {all.length === 0 && <p className="empty lt-bg-empty">No groups yet.</p>}
        </div>

        {open && (
          <div className="lt-bc-col" key={open.group.id}>
            <Row head name={`In ${open.group.name}`} values={<><span>{monthName(lastMonth).slice(0, 3)}</span><span>{monthName(thisMonth).slice(0, 3)}</span><span>Set aside</span></>}><Axis scale={subMost} /></Row>
            {open.subs.map((s, k) => (
              <motion.div key={s.sub.id} layout="position" transition={glide}>
                <Row name={s.sub.name} dot={s.color} className="lt-bc-row" onClick={() => setEditSub({ group: open.group, sub: s.sub })}
                  hot={hotSub === s.sub.id} onHot={(isHot) => setHotSub(isHot ? s.sub.id : null)}
                  sub={s.aside > 0.5 && s.sub.setAsideSince ? `set aside since ${monthTitle(MonthKey.parse(s.sub.setAsideSince) ?? thisMonth)}` : undefined}
                  values={<><span className="muted">{s.last > 0.5 ? dollars(s.last) : '–'}</span><span>{s.now > 0.5 ? dollars(s.now) : '–'}</span><strong>{s.aside > 0.5 ? dollars(s.aside) : ''}</strong></>}>
                  <Tape scale={subMost} bare style={{ '--tape-h': '1.375rem' } as CSSProperties} className="lt-bg-tape"
                    pieces={[{ id: 'now', amount: s.now, color: s.color }, { id: 'held', amount: s.held, color: s.color, kind: 'line' }]} due={s.last > 0.5 ? s.last : undefined} />
                  <span className="lt-bc-order">
                    <button type="button" className="iconbtn" disabled={k === 0} onClick={() => save(...reordered(open.subs.map((x) => x.sub), k, k - 1))} aria-label={`Move ${s.sub.name} up`}><Icon name="arrow_upward" /></button>
                    <button type="button" className="iconbtn" disabled={k === open.subs.length - 1} onClick={() => save(...reordered(open.subs.map((x) => x.sub), k, k + 1))} aria-label={`Move ${s.sub.name} down`}><Icon name="arrow_downward" /></button>
                  </span>
                </Row>
              </motion.div>
            ))}
            {open.subs.length === 0 && <p className="lt-bc-none small muted">No subcategories yet.</p>}
            {open.archived.map((sub) => <Row key={sub.id} name={sub.name} sub="archived" dim className="lt-bc-row" onClick={() => setEditSub({ group: open.group, sub })} values={<span />} />)}
          </div>
        )}
      </Ledger>

      {editGroup && <GroupEditor data={data} group={editGroup === 'new' ? undefined : editGroup} onClose={() => setEditGroup(null)} onSaved={editGroup === 'new' ? select : undefined} />}
      {editSub && <SubEditor data={data} group={editSub.group} sub={editSub.sub} onClose={() => setEditSub(null)} />}

      <Readout show={on && !!readSub && !editGroup && !editSub}>
        {readSub && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': readSub.color } as CSSProperties} /><strong>{readSub.sub.name}</strong><span className="num">{dollars(readSub.now)}</span></span>
            <span className="tiny num">{dollars(readSub.last)} in {monthName(lastMonth)}</span>
            {readSub.aside > 0.5 && <span className="tiny num">{dollars(readSub.aside)} set aside on the 1st{readSub.held > 0.5 ? `, ${dollars(readSub.held)} of it still held` : ''}</span>}
          </>
        )}
      </Readout>
    </Scene>
  );
}
