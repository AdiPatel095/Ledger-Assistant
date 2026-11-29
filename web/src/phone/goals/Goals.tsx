import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { DebtDialog, GoalDialog } from '../../app/goals/Editors.tsx';
import { goalViews, monthYear, pourOutcome, useToday, type GoalView } from '../../app/goals/model.ts';
import { useRoute } from '../../app/router.ts';
import { GoalKind, type Debt, type Goal, type LocalDate } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import type { Step } from '../gestures.ts';
import { AreaKey, Confirm, Deck, Fact, Facts, figureFit, Head, type HeadFigure, Press, Scale, SwipeRow } from '../kit.tsx';
import { DebtsFace } from './Debts.tsx';
import { Jars, type Pour } from './Jars.tsx';
import { FaceKeys, TryBar, type Face } from './parts.tsx';
import { AmountSheet, GoalPeek, paceOf } from './Sheets.tsx';
import { Tape } from './Tape.tsx';
import './goals.css.js';

type Editing = { goal: Goal | undefined; kind?: GoalKind } | { debt: Debt | undefined };

/** Steps a pour can move in; a goal takes the one that rules its whole target in about a hundred and fifty marks. */
const STEPS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

/**
 * Goals in the hand: what you're filling up and what you're paying down, as two sides of one area (`/goals`
 * and `/goals/debts`). The keys at the bottom of the first screen switch between them, and so does a swipe
 * across the head. With no goals yet and something owed, it opens on the debts.
 */
export default function Goals() {
  const data = useLedger((s) => s.data);
  const today = useToday();
  const rest = useRoute((s) => s.rest[0]);
  const go = useRoute((s) => s.go);
  const { toTop } = useFrame();
  const [editing, setEditing] = useState<Editing | null>(null);
  const views = useMemo(() => goalViews(data.goals, today), [data.goals, today]);
  const archived = useMemo(() => data.goals.filter((g) => g.archived).sort((a, b) => a.name.localeCompare(b.name)), [data.goals]);

  // The side being shown: the one last picked here or named by the address, else the one that has something in it.
  const [picked, setPicked] = useState<Face | null>(null);
  const [seen, setSeen] = useState(rest);
  if (seen !== rest) {
    setSeen(rest);
    setPicked(rest === 'debts' ? 'debts' : 'goals');
  }
  const face: Face = picked ?? (rest === 'debts' || (views.length === 0 && data.liveDebts.length > 0) ? 'debts' : 'goals');
  const show = useCallback((next: Face) => {
    setPicked(next);
    go('goals', ...(next === 'debts' ? ['debts'] : []));
    toTop();
  }, [go, toTop]);
  const step: Step = { onStep: (by) => show(by > 0 ? 'debts' : 'goals'), canPrev: face === 'debts', canNext: face === 'goals', prevLabel: 'Goals', nextLabel: 'Debts' };
  const saved = views.reduce((n, v) => n + v.goal.saved, 0);

  return (
    <>
      {face === 'goals'
        ? <GoalsFace views={views} archived={archived} today={today} owed={data.debtTotal} step={step} onFace={show}
            onEdit={(goal, kind) => setEditing({ goal, kind })} />
        : <DebtsFace today={today} saved={saved} step={step} onFace={show} onEdit={(debt) => setEditing({ debt })} />}
      {editing && ('debt' in editing
        ? <DebtDialog debt={editing.debt} onClose={() => setEditing(null)} />
        : <GoalDialog goal={editing.goal} kind={editing.kind} today={today} onClose={() => setEditing(null)} />)}
    </>
  );
}

/**
 * The saving side. The first screen is the shelf of jars under the figure for what's saved; the tape under
 * it pours into the jar that's picked (or takes out of it), the head reading what that does before it's
 * kept. Under it, every goal and fund by name: a swipe puts this month's amount in.
 */
function GoalsFace({ views, archived, today, owed, step, onFace, onEdit }: {
  views: GoalView[];
  archived: Goal[];
  today: LocalDate;
  owed: number;
  step: Step;
  onFace: (face: Face) => void;
  onEdit: (goal: Goal | undefined, kind?: GoalKind) => void;
}) {
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const { toTop, undo } = useFrame();
  const [reading, setReading] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [pour, setPour] = useState<Pour | null>(null);
  const [live, setLive] = useState(false);
  const [peek, setPeek] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  // Rows come back after a swipe has put money in.
  const [round, setRound] = useState(0);

  // The jar the tape pours into: the one picked, else the first that still has room.
  const into = views.find((v) => v.goal.id === pick) ?? views.find((v) => !v.funded) ?? views[0];
  const pouring = pour && into && pour.id === into.goal.id && Math.abs(pour.amount) > 0.005 ? pour : null;
  const choose = useCallback((id: string) => {
    setPick(id);
    setPour((was) => (was && was.id !== id ? null : was));
  }, []);
  const add = useCallback((id: string) => {
    choose(id);
    toTop();
  }, [choose, toTop]);
  /** Puts money into a goal (or takes it out); gives back the goal as it was, when anything changed. */
  const put = useCallback((goal: Goal, amount: number): Goal | undefined => {
    const now = useLedger.getState().data.goals.find((g) => g.id === goal.id);
    if (!now || Math.abs(amount) <= 0.005) return undefined;
    save(now.copy({ saved: Math.max(0, now.saved + amount) }));
    return now;
  }, [save]);
  // A row's month goes in with one swipe or press, with nothing to keep or discard first: so it can be undone.
  const month = (goal: Goal, amount: number) => {
    const was = put(goal, amount);
    if (was) undo(`Added ${dollars(amount)} to ${goal.name}`, () => save(was));
    setRound((n) => n + 1);
  };
  const keep = () => {
    if (pouring && into) put(into.goal, pouring.amount);
    setPour(null);
  };

  const saved = views.reduce((n, v) => n + v.goal.saved, 0), target = views.reduce((n, v) => n + v.goal.target, 0);
  const open = views.filter((v) => !v.funded);
  const dated = open.filter((v) => v.monthly !== undefined && !v.late);
  const monthly = dated.reduce((n, v) => n + (v.monthly ?? 0), 0);
  const undated = open.filter((v) => v.monthly === undefined);
  const late = open.filter((v) => v.late);
  const next = dated[0];
  const funded = views.length - open.length;

  // The head reads whatever the thumb is doing: money on its way in, the jar under it, or everything saved.
  const reads = reading ? views.find((v) => v.goal.id === reading) : undefined;
  const o = pouring && into ? pourOutcome(into, pouring.amount, today) : undefined;
  const out = !!o && o.amount < 0;
  let figure: HeadFigure, caption: string, note: ReactNode = '', facts: ReactNode;
  if (o && into) {
    figure = { value: Math.abs(o.amount), format: (n) => `${out ? '−' : '+'}${dollars(n)}`, word: out ? 'out' : 'in', tone: out ? 'warn' : undefined };
    caption = `${out ? 'out of' : 'into'} ${into.goal.name}`;
    facts = (
      <Facts>
        <Fact label="Takes it to" value={dollars(o.after.saved)} sub={`of ${dollars(into.goal.target)}`} tone={o.toGo < 0.005 ? 'pos' : undefined} />
        {o.toGo >= 0.005 && o.pace !== undefined && o.monthsAtPace !== undefined && (
          <Fact label={`At ${dollars(o.pace)} a month`} value={monthYear(today.adding({ months: o.monthsAtPace }))} tone={o.sooner > 0 ? 'pos' : o.sooner < 0 ? 'warn' : undefined}
            sub={o.sooner !== 0 ? `${plural(Math.abs(o.sooner), 'month')} ${o.sooner > 0 ? 'sooner' : 'later'}` : 'as planned'} />
        )}
        {o.toGo >= 0.005 && o.keepDate !== undefined && into.goal.targetDate && (
          <Fact label={`To keep ${monthYear(into.goal.targetDate)}`} value={dollars(o.keepDate)} sub="a month" />
        )}
        {o.toGo >= 0.005 && o.keepDate === undefined && <Fact label="Still to go" value={dollars(o.toGo)} sub="no due date" />}
        {o.toGo < 0.005 && <Fact label="Which is" value="Funded" tone="pos" />}
      </Facts>
    );
  } else {
    figure = { value: reads ? reads.goal.saved : saved, format: dollars, word: 'saved' };
    caption = reads ? `saved of ${dollars(reads.goal.target)} in ${reads.goal.name}` : views.length ? `saved of ${dollars(target)}` : 'saved, with no goals yet';
    note = reads ? paceOf(reads) : '';
    facts = views.length > 0 && (
      <Facts>
        {dated.length > 0 && <Fact label="A month" value={dollars(monthly)} sub={dated.length === 1 ? 'makes its date' : 'makes every date'} />}
        {next && <Fact label="Next due" value={monthYear(next.goal.targetDate!)} sub={next.goal.name} />}
        {late.length > 0 && <Fact label="Past due" tone="warn" value={dollars(late.reduce((n, v) => n + v.toGo, 0))} sub={late.length === 1 ? late[0].goal.name : plural(late.length, 'goal')} />}
        {undated.length > 0 && <Fact label="No date yet" value={dollars(undated.reduce((n, v) => n + v.toGo, 0))} sub={undated.length === 1 ? undated[0].goal.name : `on ${plural(undated.length, 'goal')}`} />}
        {(open.length === 0 || (dated.length === 0 && late.length + undated.length < 3)) && <Fact label="Funded" value={`${funded} of ${views.length}`} tone={open.length === 0 ? 'pos' : undefined} />}
      </Facts>
    );
  }

  // The tape's reach: everything saved can come out, and it stops on the amount that reaches the target.
  const by = into ? STEPS.find((s) => s >= into.goal.target / 150) ?? STEPS[STEPS.length - 1] : 1;
  const mark = (n: number) => (Math.abs(n) < 0.005 ? '$0' : `${n > 0 ? '+' : '−'}${dollars(Math.abs(n))}`);

  return (
    <>
      <section className="ph-goals stage" aria-label="Goals and sinking funds" style={{ '--ph-fit': figureFit(dollars(saved), figure.format(figure.value)) } as CSSProperties}>
        <Head title="Goals" step={step} detail={views.length ? `${plural(views.length, 'goal')}${funded > 0 ? `, ${funded} funded` : ''}` : undefined}
          figure={figure} caption={caption} note={note}>
          {facts}
        </Head>
        <div className="ph-goals__chart">
          {views.length > 0 ? (
            <Jars views={views} picked={into?.goal.id ?? null} pour={pouring} live={live} onRead={setReading} onPick={choose} onHold={setPeek} onNew={() => onEdit(undefined, 'goal')} />
          ) : (
            <div className="ph-jars ph-jars--none">
              <span className="ph-jars__shelf" aria-hidden="true" />
              {GoalKind.allCases.map((kind, i) => (
                <button key={kind} type="button" className="ph-ghost" style={{ '--i': i } as CSSProperties} onClick={() => onEdit(undefined, kind)}>
                  <span className="ph-ghost__jar" aria-hidden="true"><Icon name="add" /></span>
                  <span className="ph-ghost__name">{kind === 'goal' ? 'A savings goal' : 'A sinking fund'}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="ph-goals__work">
          {into && (
            <>
              <div className="ph-goals__into">
                <i className="ph-goals__dot" style={{ background: into.color }} />
                <span className="ph-goals__name truncate">{into.goal.name}</span>
                <span className="small muted num">{dollars(into.goal.saved)} of {dollars(into.goal.target)}</span>
                <span className="spacer" />
                <button type="button" className="ph-iconbtn" onClick={() => setTyping(true)} aria-label={`Type an amount for ${into.goal.name}`}><Icon name="dialpad" /></button>
              </div>
              <Tape key={into.goal.id} value={pouring?.amount ?? 0} step={by} min={-into.goal.saved} max={Math.max(0, into.goal.target - into.goal.saved)} format={mark}
                label={`Money into ${into.goal.name}`} onLive={setLive} onChange={(amount) => setPour({ id: into.goal.id, amount })} />
            </>
          )}
          {pouring && o ? (
            <TryBar back="Cancel" keep={out ? `Take out ${dollars(Math.abs(o.amount))}` : `Add ${dollars(o.amount)}`} tone={out ? 'warn' : undefined} onBack={() => setPour(null)} onKeep={keep} />
          ) : (
            <FaceKeys face="goals" saved={saved} owed={owed} onFace={onFace} />
          )}
        </div>
      </section>

      {GoalKind.allCases.map((kind) => {
        const rows = views.filter((v) => v.goal.kind === kind);
        const need = rows.reduce((n, v) => n + (v.funded || v.late ? 0 : v.monthly ?? 0), 0);
        const title = kind === 'goal' ? 'Savings goals' : 'Sinking funds';
        return (
          <Deck key={kind} title={title} detail={need > 0.5 ? `${dollars(need)} a month` : undefined}
            action={<button type="button" className="ph-iconbtn" onClick={() => onEdit(undefined, kind)} aria-label={kind === 'goal' ? 'New savings goal' : 'New sinking fund'}><Icon name="add" /></button>}>
            {rows.length === 0 ? <p className="ph-gl-none">None yet.</p> : (
              <div className="ph-grows">
                {rows.map((v) => (
                  <GoalRow key={`${v.goal.id}/${round}`} v={v} onPeek={setPeek} onPour={add}
                    onMonth={(amount) => month(v.goal, amount)} />
                ))}
              </div>
            )}
          </Deck>
        );
      })}

      {archived.length > 0 && (
        <Deck title="Archived" detail={plural(archived.length, 'goal')}>
          <div className="ph-grows">
            {archived.map((goal) => (
              <div key={goal.id} className="ph-gold">
                <span className="ph-gold__text">
                  <span className="truncate">{goal.name}</span>
                  <span className="small muted num">{dollars(goal.saved)} of {dollars(goal.target)}</span>
                </span>
                <button type="button" className="ph-btn" onClick={() => save(goal.copy({ archived: false }))}>Restore</button>
                <Confirm label="Delete" confirm="For good?" onConfirm={() => remove(goal)} />
              </div>
            ))}
          </div>
        </Deck>
      )}

      <Deck>
        <AreaKey to="goals" rest={['debts']} label="Debts" detail={owed > 0.005 ? dollars(owed) : undefined} onGo={toTop} />
        <AreaKey to="plan" />
      </Deck>

      <GoalPeek views={views} id={peek} onClose={() => setPeek(null)} onAdd={add} onEdit={(goal) => onEdit(goal)} />
      <AmountSheet v={into} open={typing} today={today} onClose={() => setTyping(false)} onSave={(goal, amount) => { put(goal, amount); setPour(null); }} />
    </>
  );
}

/**
 * A goal by name: what's saved of its target, to scale, and when it's due. A touch opens more about it; a
 * swipe to the right puts in what this month owes it (so does the button at its end), and the frame's undo
 * bar takes it back. One with no date, or
 * past it, has no such amount: its button goes up to the tape instead.
 */
function GoalRow({ v, onPeek, onPour, onMonth }: { v: GoalView; onPeek: (id: string) => void; onPour: (id: string) => void; onMonth: (amount: number) => void }) {
  const { goal } = v;
  const month = !v.funded && !v.late && v.monthly !== undefined ? Math.min(v.toGo, Math.round(v.monthly * 100) / 100) : 0;
  const quick = month > 0.005;
  return (
    <SwipeRow label={quick ? `Add ${dollars(month)}` : 'Add'} icon="add" can={quick} onCommit={() => onMonth(month)}>
      <div className="ph-grow" style={{ '--c': v.color } as CSSProperties}>
        <Press className="ph-grow__main" onTap={() => onPeek(goal.id)} onHold={() => onPeek(goal.id)}>
          <span className="ph-grow__line">
            <i className="ph-goals__dot" />
            <span className="ph-grow__name truncate">{goal.name}</span>
            <span className="ph-grow__saved num"><strong>{dollars(goal.saved)}</strong> of {dollars(goal.target)}</span>
          </span>
          <Scale value={goal.saved} of={goal.target} color={v.color} />
          <span className={cx('ph-grow__sub small truncate', v.funded ? 'pos' : v.late ? 'warn' : 'muted')}>{paceOf(v)}</span>
        </Press>
        {quick ? (
          <button type="button" className="ph-btn ph-grow__add num" onClick={() => onMonth(month)} aria-label={`Add ${dollars(month)} to ${goal.name}`}>+{dollars(month)}</button>
        ) : (
          <button type="button" className="ph-iconbtn" onClick={() => onPour(goal.id)} aria-label={`Add money to ${goal.name}`}><Icon name="add" /></button>
        )}
      </div>
    </SwipeRow>
  );
}
