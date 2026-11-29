import { Fragment, useCallback, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from '@ledger/view';
import { DebtKind, DebtStrategy, GoalKind, type Debt, type Goal, type LocalDate, DebtMath } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural } from '../../ui/format.ts';
import { ConfirmButton, MoneyInput } from '../../ui/forms.tsx';
import { Badge, cx, Icon, Panel, Rolling, Segmented } from '../../ui/kit.tsx';
import { symbolIcon } from '../month.ts';
import { DebtLayers } from './DebtLayers.tsx';
import { DebtDialog, GoalDialog } from './Editors.tsx';
import { GoalVessels, type Pour } from './GoalVessels.tsx';
import { debtPlan, extraReach, fromBank, fullDate, goalViews, hasTerms, monthYear, payoffDomain, pourOutcome, rate, useToday, type DebtPlan, type GoalView } from './model.ts';
import './goals.css.js';

type Editing = { goal: Goal | undefined; kind?: GoalKind } | { debt: Debt | undefined };

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const DEBT_ICON: Record<DebtKind, string> = { creditCard: 'credit_card', student: 'school', auto: 'directions_car', mortgage: 'home', personal: 'person', other: 'description' };

/**
 * Goals: what you're filling up and what you're paying down. On the stage, every goal is a vessel filling
 * toward its target and the debts are layers coming down to the debt-free date; under it, the same goals
 * and debts as tables. Money goes into a goal by dragging its level; the extra debt payment is tried out
 * on a slider before it's saved.
 */
export default function Goals() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const save = useLedger((s) => s.save);
  const savePlan = useLedger((s) => s.savePlan);
  const today = useToday();
  const [hot, setHot] = useState<string | null>(null);
  const [pour, setPour] = useState<Pour | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [trial, setTrial] = useState<number | null>(null);
  const [sliding, setSliding] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);

  // Soonest due first, so the vessels read left to right as what comes next.
  const views = useMemo(() => goalViews(data.goals, today), [data.goals, today]);
  const archived = useMemo(() => data.goals.filter((g) => g.archived).sort((a, b) => a.name.localeCompare(b.name)), [data.goals]);

  // The strategy and the extra payment are plan settings: the active scenario's own, when it has its own setup.
  const settings = current.resolvedSettings;
  const extra = trial ?? settings.extraDebtPayment;
  const kept = useMemo(() => debtPlan(data, settings.debtStrategy, settings.extraDebtPayment), [data, settings.debtStrategy, settings.extraDebtPayment]);
  const plan = useMemo(() => (trial === null ? kept : debtPlan(data, settings.debtStrategy, trial)), [data, settings.debtStrategy, trial, kept]);
  // How many months the payoff is drawn across: out to where minimums alone would end, within reason. It
  // comes from what's saved, so the debt-free date is seen to move while an extra payment is tried out.
  const domain = useMemo(() => payoffDomain(kept), [kept]);

  // The pour in play, unless its goal has since gone (archived or deleted from its editor).
  const pouring = pour && views.some((v) => v.goal.id === pour.id) ? pour : null;
  const pending = useRef(pouring);
  pending.current = pouring;
  const commit = useCallback(() => {
    const now = pending.current;
    const goal = now ? useLedger.getState().data.goals.find((g) => g.id === now.id) : undefined;
    if (goal && now && Math.abs(now.amount) > 0.005) save(goal.copy({ saved: Math.max(0, goal.saved + now.amount) }));
    setPour(null);
  }, [save]);
  const scenario = data.activeScenario;
  // What's under the pointer is a goal or a debt; each side only reacts to its own.
  const hotGoal = views.some((v) => v.goal.id === hot) ? hot : null;
  const hotDebt = hotGoal ? null : hot;

  return (
    <div className="gl">
      <div className="gl-stage stage">
        <GoalsHalf views={views} today={today} pour={pouring} onPour={setPour} onCommit={commit} hot={hotGoal} onHot={setHot}
          onNew={(kind) => setEditing({ goal: undefined, kind })} />
        <DebtsHalf plan={plan} kept={kept} domain={domain} today={today} at={at} onAt={setAt} hot={hotDebt} onHot={setHot}
          strategy={settings.debtStrategy} onStrategy={(debtStrategy) => savePlan(settings.copy({ debtStrategy }))}
          extra={extra} saved={settings.extraDebtPayment} sliding={sliding} onSliding={setSliding}
          onTrial={(value) => setTrial(value === null || Math.abs(value - settings.extraDebtPayment) < 0.005 ? null : value)}
          onKeep={() => { if (trial !== null) savePlan(settings.copy({ extraDebtPayment: Math.max(0, trial) })); setTrial(null); }}
          scenario={scenario?.plan?.settings ? scenario.name : undefined}
          onEdit={(debt) => setEditing({ debt })} />
      </div>
      <div className="band band--fill" style={{ '--cols': 'minmax(0, 1fr) minmax(0, 1fr)', '--min': '26rem' } as CSSProperties}>
        <GoalsTable views={views} archived={archived} today={today} hot={hotGoal} onHot={setHot}
          onAdd={(goal) => setPour({ id: goal.id, amount: 0, typed: true })} onEdit={(goal, kind) => setEditing({ goal, kind })}
          onRestore={(goal) => save(goal.copy({ archived: false }))} />
        <DebtsTable plan={plan} today={today} at={at} hot={hotDebt} onHot={setHot} onEdit={(debt) => setEditing({ debt })} />
      </div>
      {editing && ('debt' in editing
        ? <DebtDialog debt={editing.debt} onClose={() => setEditing(null)} />
        : <GoalDialog goal={editing.goal} kind={editing.kind} today={today} onClose={() => setEditing(null)} />)}
    </div>
  );
}

function Fact({ label, children, tone }: { label: string; children: ReactNode; tone?: 'pos' | 'neg' | 'warn' }) {
  return (
    <div className="gl-fact">
      <dt className="label">{label}</dt>
      <dd className={cx('gl-fact__value num', tone)}>{children}</dd>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

/** The left of the stage: the figure for what's saved, and the vessels. While money is being poured, the figures are about that. */
function GoalsHalf({ views, today, pour, onPour, onCommit, hot, onHot, onNew }: {
  views: GoalView[];
  today: LocalDate;
  pour: Pour | null;
  onPour: (pour: Pour | null) => void;
  onCommit: () => void;
  hot: string | null;
  onHot: (id: string | null) => void;
  onNew: (kind: GoalKind) => void;
}) {
  const saved = views.reduce((n, v) => n + v.goal.saved, 0), target = views.reduce((n, v) => n + v.goal.target, 0);
  const open = views.filter((v) => !v.funded);
  const dated = open.filter((v) => v.monthly !== undefined);
  const monthly = dated.reduce((n, v) => n + (v.monthly ?? 0), 0);
  const undated = open.filter((v) => v.monthly === undefined);
  const late = open.filter((v) => v.late);
  const next = dated.find((v) => !v.late);
  const funded = views.length - open.length;
  const pouring = pour ? views.find((v) => v.goal.id === pour.id) : undefined;
  const text = dollars(saved);

  return (
    <section className="gl-half" aria-label="Goals and sinking funds">
      <div className="gl-aside">
        <div className="gl-when">
          <h1 className="title gl-name">Goals</h1>
          {views.length > 0 && <span className="label">{plural(views.length, 'goal')}{funded > 0 ? `, ${funded} funded` : ''}</span>}
        </div>
        {pouring && pour ? <PourPanel key={pour.id} v={pouring} pour={pour} today={today} onPour={onPour} onCommit={onCommit} /> : views.length === 0 ? (
          <>
            <div className="gl-lead">
              <p className="gl-blank title">Nothing to fill yet</p>
            </div>
            <div className="gl-actions"><button type="button" className="btn btn--primary" onClick={() => onNew('goal')}><Icon name="add" />New goal</button></div>
          </>
        ) : (
          <>
            <div className="gl-lead">
              <div className="display gl-figure" style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.84)).toFixed(1)}cqi)` }}><Rolling value={saved} format={dollars} /></div>
              <p className="gl-caption">saved of {dollars(target)}</p>
            </div>
            <dl className="gl-facts">
              {dated.length > 0 && <Fact label="A month has to put in"><strong>{dollars(monthly)}</strong> to make {dated.length === 1 ? 'its date' : 'every date'}</Fact>}
              {next && <Fact label="Next due"><strong>{next.goal.name}</strong>, {monthYear(next.goal.targetDate!)}</Fact>}
              {late.length > 0 && <Fact label="Past its date" tone="warn"><strong>{late.length === 1 ? late[0].goal.name : plural(late.length, 'goal')}</strong>, {dollars(late.reduce((n, v) => n + v.toGo, 0))} short</Fact>}
              {undated.length > 0 && <Fact label="No date yet"><strong>{dollars(undated.reduce((n, v) => n + v.toGo, 0))}</strong> to go on {undated.length === 1 ? undated[0].goal.name : plural(undated.length, 'goal')}</Fact>}
              {open.length === 0 && <Fact label="Every goal" tone="pos"><strong>Funded</strong></Fact>}
            </dl>
            <div className="gl-actions">
              <button type="button" className="btn btn--primary" onClick={() => onNew('goal')}><Icon name="add" />New goal</button>
            </div>
          </>
        )}
      </div>
      <div className="gl-chart">
        <GoalVessels views={views} pour={pour} onPour={onPour} onCommit={onCommit} hot={hot} onHot={onHot} onNew={onNew} />
      </div>
    </section>
  );
}

/**
 * Money on its way into a goal, before it's confirmed: how much, where it takes the goal, and what it does
 * to the finish. Keep paying what a month already has to and the goal finishes sooner; keep the date and
 * each month has to put in less.
 */
function PourPanel({ v, pour, today, onPour, onCommit }: { v: GoalView; pour: Pour; today: LocalDate; onPour: (pour: Pour | null) => void; onCommit: () => void }) {
  const { goal } = v;
  const { amount, after, toGo, keepDate, pace, monthsAtPace, sooner } = pourOutcome(v, pour.amount, today);
  // Taking out: a negative amount, or the zero that "Take out" leaves before anything is typed (kept as -0).
  const out = amount < 0 || Object.is(pour.amount, -0);
  const moved = Math.abs(amount) > 0.005;
  const text = `${out ? '−' : '+'}${dollars(Math.abs(amount))}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onCommit();
  };
  return (
    <form className="gl-pour" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') onPour(null); }}>
      <div className="gl-lead">
        <div className={cx('display gl-figure', out && moved && 'warn')} style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.84)).toFixed(1)}cqi)` }}>
          {out ? '−' : '+'}<Rolling value={Math.abs(amount)} format={dollars} />
        </div>
        <p className="gl-caption">{out ? 'out of' : 'into'} {goal.name}</p>
      </div>
      <div className="gl-pour__amount">
        <Segmented label="Add or take out" value={out ? 'out' : 'in'} onChange={(way) => onPour({ ...pour, amount: way === 'out' ? -Math.abs(amount) : Math.abs(amount) })}
          options={[{ value: 'in', label: 'Add' }, { value: 'out', label: 'Take out' }]} />
        <MoneyInput value={moved ? Math.abs(amount) : undefined} placeholder="0" autoFocus={pour.typed}
          onChange={(n) => onPour({ ...pour, amount: Math.min(out ? goal.saved : Infinity, Math.max(0, n ?? 0)) * (out ? -1 : 1) })} />
      </div>
      <dl className="gl-facts">
        <Fact label="Takes it to"><strong>{dollars(after.saved)}</strong> of {dollars(goal.target)}</Fact>
        {toGo < 0.005 ? <Fact label="Which is" tone="pos"><strong>Funded</strong></Fact> : (
          <>
            {pace !== undefined && monthsAtPace !== undefined && (
              <Fact label={`Keep putting in ${dollars(pace)} a month`} tone={sooner > 0 ? 'pos' : sooner < 0 ? 'warn' : undefined}>
                <strong>Done {monthYear(today.adding({ months: monthsAtPace }))}</strong>{sooner !== 0 ? `, ${plural(Math.abs(sooner), 'month')} ${sooner > 0 ? 'sooner' : 'later'}` : ''}
              </Fact>
            )}
            {keepDate !== undefined && goal.targetDate && (
              <Fact label={`Keep ${monthYear(goal.targetDate)}`}>
                <strong>{dollars(keepDate)}</strong> a month{pace !== undefined && Math.abs(pace - keepDate) > 0.5 ? `, ${dollars(Math.abs(pace - keepDate))} ${keepDate < pace ? 'less' : 'more'}` : ''}
              </Fact>
            )}
            {keepDate === undefined && <Fact label="Still to go"><strong>{dollars(toGo)}</strong>, with no due date</Fact>}
          </>
        )}
      </dl>
      <div className="gl-actions">
        <button type="submit" className="btn btn--primary" disabled={!moved}>{out ? `Take out ${dollars(Math.abs(amount))}` : `Add ${dollars(Math.abs(amount))}`}</button>
        <button type="button" className="btn" onClick={() => onPour(null)}>Cancel</button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

/** The right of the stage: what's owed, the two plan settings, and the payoff as layers. The figure follows the month being read. */
function DebtsHalf({ plan, kept, domain, today, at, onAt, hot, onHot, strategy, onStrategy, extra, saved, sliding, onSliding, onTrial, onKeep, scenario, onEdit }: {
  plan: DebtPlan;
  /** The plan as saved, to measure a trial extra payment against. */
  kept: DebtPlan;
  domain: number;
  today: LocalDate;
  at: number | null;
  onAt: (month: number | null) => void;
  hot: string | null;
  onHot: (id: string | null) => void;
  strategy: DebtStrategy;
  onStrategy: (strategy: DebtStrategy) => void;
  /** The extra payment in play: the saved one, or the one being tried. */
  extra: number;
  saved: number;
  sliding: boolean;
  onSliding: (on: boolean) => void;
  onTrial: (value: number | null) => void;
  onKeep: () => void;
  /** The scenario these settings are kept with, when it has its own. */
  scenario: string | undefined;
  onEdit: (debt: Debt | undefined) => void;
}) {
  const live = plan.layers.length + plan.unset.length;
  const planned = plan.layers.length > 0;
  const unsetTotal = plan.unset.reduce((n, d) => n + d.balance, 0);
  const reading = at !== null && planned;
  const owed = reading ? (at < plan.payoff.balances.length ? plan.payoff.balances[at] : 0) + unsetTotal : plan.owed;
  const free = plan.payoff.months, only = plan.minimumsOnly.months;
  const trying = Math.abs(extra - saved) > 0.005;
  const moved = free !== undefined && kept.payoff.months !== undefined ? kept.payoff.months - free : 0;
  // The slider's reach: about a year's worth of what's owed, a month. Taken from what's saved so it doesn't shift under the thumb.
  const { max, step } = useMemo(() => extraReach(kept.planned, saved), [kept.planned, saved]);
  const text = dollars(owed);

  return (
    <section className="gl-half gl-half--debts" aria-label="Debts and their payoff">
      <div className="gl-aside">
        <div className="gl-when">
          <h1 className="title gl-name">Debts</h1>
          {live > 0 && <span className="label">{plural(live, 'debt')} with a balance</span>}
        </div>
        {live === 0 ? (
          <>
            <div className="gl-lead">
              <p className="gl-blank title">Nothing owed</p>
            </div>
            <div className="gl-actions"><button type="button" className="btn btn--primary" onClick={() => onEdit(undefined)}><Icon name="add" />Add a debt</button></div>
          </>
        ) : (
          <>
            <div className="gl-lead">
              <div className="display gl-figure" style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.84)).toFixed(1)}cqi)` }}><Rolling value={owed} format={dollars} /></div>
              <p className="gl-caption">{reading && at > 0 ? `still owed in ${monthYear(today.adding({ months: at }))}` : 'owed today'}</p>
            </div>
            <div className="gl-knobs">
              <div className="gl-knob">
                <Segmented label="Payoff strategy" value={strategy} onChange={onStrategy} options={DebtStrategy.allCases.map((s) => ({ value: s, label: DebtStrategy.label(s) }))} />
              </div>
              <label className="gl-knob">
                <span className="gl-knob__line">
                  <span className="label">Extra each month</span>
                  <span className={cx('gl-knob__value figure num', trying && 'gl-knob__value--trying')}>{dollars(extra)}</span>
                </span>
                <input type="range" className="gl-range" min={0} max={max} step={step} value={Math.min(max, extra)} style={{ '--p': Math.min(1, extra / max) } as CSSProperties}
                  aria-valuetext={`${dollars(extra)} extra each month`}
                  onChange={(e) => onTrial(Number(e.target.value))} onPointerDown={() => onSliding(true)} onPointerUp={() => onSliding(false)} onPointerCancel={() => onSliding(false)} onBlur={() => onSliding(false)} />
              </label>
              {trying && (
                <div className="gl-actions">
                  <button type="button" className="btn btn--small btn--primary" onClick={onKeep}>Save {dollars(extra)} a month</button>
                  <button type="button" className="btn btn--small" onClick={() => onTrial(null)}>Back to {dollars(saved)}</button>
                </div>
              )}
            </div>
            <dl className="gl-facts">
              {!planned ? (
                <Fact label="Debt-free" tone="warn"><strong>Not known yet</strong>: no debt has a rate or a minimum</Fact>
              ) : free === undefined ? (
                <Fact label="Debt-free" tone="neg"><strong>Never, as it stands</strong></Fact>
              ) : (
                <Fact label="Debt-free" tone={trying && moved > 0 ? 'pos' : trying && moved < 0 ? 'warn' : undefined}>
                  <strong>{monthYear(today.adding({ months: free }))}</strong>
                  {trying && moved !== 0 ? `, ${plural(Math.abs(moved), 'month')} ${moved > 0 ? 'sooner' : 'later'}` : `, in ${plural(free, 'month')}`}
                </Fact>
              )}
              {planned && plan.unset.length > 0 && (
                <Fact label="Not counted in that" tone="warn"><strong>{dollars(unsetTotal)}</strong> on {plural(plan.unset.length, 'debt')} with no rate or minimum yet</Fact>
              )}
              {planned && <Fact label="Interest still to pay"><strong>{dollars(plan.payoff.totalInterest)}</strong>{free === undefined ? ' and counting' : ''}</Fact>}
              {planned && (
                <Fact label="Going to them each month">
                  <strong>{dollars(plan.monthly)}</strong>{extra > 0.005 ? `, ${dollars(plan.minimums)} of it minimums` : ' in minimums'}
                </Fact>
              )}
            </dl>
            {planned && extra > 0.005 && free !== undefined && only !== undefined && only > free && (
              <p className="gl-note small pos"><Icon name="bolt" fill /> The extra {dollars(extra)} a month saves {dollars(plan.minimumsOnly.totalInterest - plan.payoff.totalInterest)} in interest and {plural(only - free, 'month')}.</p>
            )}
            {planned && free === undefined && (
              <p className="gl-note small neg"><Icon name="warning" fill /> Some minimum payments don't cover the interest. Raise them or add an extra payment.</p>
            )}
            {scenario && <p className="tiny faint">The strategy and the extra payment are kept with the {scenario} scenario.</p>}
          </>
        )}
      </div>
      <div className="gl-chart">
        {live === 0 ? (
          <div className="gl-none">
            <Icon name="celebration" />
            <p className="muted">No balances to bring down.</p>
          </div>
        ) : (
          <div className="gl-chart__stack">
            <DebtLayers plan={plan} domain={domain} today={today} at={planned ? at : null} onAt={onAt} hot={hot} onHot={onHot} live={sliding} onEdit={onEdit} />
            {!planned && (
              <div className="gl-unplanned">
                <p className="title">No payoff to draw yet</p>
                <p className="muted">
                  {plan.unset.every(fromBank) ? `${plan.unset.length === 1 ? 'This came' : `These ${plan.unset.length} came`} from the bank` : `${plan.unset.length === 1 ? 'This has' : `These ${plan.unset.length} have`} come in`} with
                  a 0% rate and a $0 minimum payment.
                </p>
                <div className="gl-unplanned__list">
                  {plan.unset.slice(0, 5).map((d) => (
                    <button key={d.id} type="button" className="btn btn--small" onClick={() => onEdit(d)}
                      onPointerEnter={() => onHot(d.id)} onPointerLeave={() => onHot(null)}>
                      <Icon name="tune" /><span className="truncate">{d.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

/** Every goal with its figures, and how long the plan has to fill it, on one time scale. */
function GoalsTable({ views, archived, today, hot, onHot, onAdd, onEdit, onRestore }: {
  views: GoalView[];
  archived: Goal[];
  today: LocalDate;
  hot: string | null;
  onHot: (id: string | null) => void;
  onAdd: (goal: Goal) => void;
  onEdit: (goal: Goal | undefined, kind?: GoalKind) => void;
  onRestore: (goal: Goal) => void;
}) {
  const remove = useLedger((s) => s.remove);
  const [showArchived, setShowArchived] = useState(false);
  // The time scale: from today to the furthest due date, at least a year.
  const horizon = Math.max(12, ...views.map((v) => (v.goal.targetDate && !v.funded ? v.months ?? 0 : 0)));
  const years = useMemo(() => {
    const start = today.year * 12 + today.month - 1;
    const every = horizon > 96 ? 24 : 12;
    const out: { m: number; year: number }[] = [];
    for (let m = 1; m <= horizon; m++) if ((start + m) % every === 0 && m / horizon > 0.12) out.push({ m, year: Math.floor((start + m) / 12) });
    return out;
  }, [horizon, today]);
  const monthly = views.reduce((n, v) => n + (v.funded ? 0 : v.monthly ?? 0), 0);

  return (
    <Panel title="Goals and sinking funds" detail={monthly > 0.5 ? `${dollars(monthly)} a month keeps every date` : undefined} scroll>
      <div className="gl-table gl-table--goals">
        {views.length > 0 && <div className="gl-table__head label" aria-hidden="true">
          <span>Goal</span>
          <span className="gl-num">Saved</span>
          <span className="gl-num">Target</span>
          <span className="gl-num">To go</span>
          <span className="gl-time">
            <span style={{ left: 0 }}>today</span>
            {years.map((y) => <span key={y.year} style={{ left: pct(y.m / horizon) }}>{y.year}</span>)}
          </span>
          <span className="gl-num">Due</span>
          <span className="gl-num">A month</span>
          <span />
        </div>}
        {GoalKind.allCases.map((kind) => {
          const rows = views.filter((v) => v.goal.kind === kind);
          const need = rows.reduce((n, v) => n + (v.funded ? 0 : v.monthly ?? 0), 0);
          return (
            <Fragment key={kind}>
              <div className="gl-table__kind">
                <h3 className="title">{kind === 'goal' ? 'Savings goals' : 'Sinking funds'}</h3>
                {need > 0.5 && <span className="small muted num">{dollars(need)} a month keeps these on track</span>}
                <span className="spacer" />
                <button type="button" className="btn btn--small" onClick={() => onEdit(undefined, kind)}><Icon name="add" />{kind === 'goal' ? 'New savings goal' : 'New sinking fund'}</button>
              </div>
              {rows.length === 0 && (
                <p className="gl-table__none empty">
                  None yet.
                </p>
              )}
              {rows.map((v) => {
                const { goal } = v;
                return (
                  <div key={goal.id} className={cx('gl-row', hot === goal.id && 'gl-row--hot')} style={{ '--c': v.color } as CSSProperties}
                    onPointerEnter={() => onHot(goal.id)} onPointerLeave={() => onHot(null)}>
                    <button type="button" className="gl-row__name" onClick={() => onEdit(goal)} title={`Edit ${goal.name}`}>
                      <Badge icon={symbolIcon(goal.symbol)} tone={v.color} solid size="1.875rem" />
                      <span className="truncate">{goal.name}</span>
                    </button>
                    <span className="gl-num gl-strong num">{dollars(goal.saved)}</span>
                    <span className="gl-num num">{dollars(goal.target)}</span>
                    <span className={cx('gl-num num', v.funded && 'pos')}>{v.funded ? 'Funded' : dollars(v.toGo)}</span>
                    <span className="gl-row__track">
                      {!v.funded && v.months !== undefined && goal.targetDate && (
                        <span className={cx('gl-row__span', v.late && 'gl-row__span--late', v.months / horizon > 0.72 && 'gl-row__span--in')} style={{ width: pct(Math.min(1, v.months / horizon)) }}>
                          <span className="gl-row__left tiny num">{v.late ? 'past due' : plural(v.months, 'month')}</span>
                        </span>
                      )}
                    </span>
                    <span className={cx('gl-num num', v.late && 'warn')} title={goal.targetDate ? fullDate(goal.targetDate) : undefined}>
                      {goal.targetDate ? monthYear(goal.targetDate) : <span className="faint">No date</span>}
                    </span>
                    <span className="gl-num gl-strong num">{v.funded ? '' : v.monthly !== undefined ? dollars(v.monthly) : <span className="faint">–</span>}</span>
                    <span className="gl-row__actions">
                      <button type="button" className="btn btn--small" onClick={() => onAdd(goal)}>Add money</button>
                      <button type="button" className="iconbtn" onClick={() => onEdit(goal)} aria-label={`Edit ${goal.name}`} title="Edit, archive or delete"><Icon name="edit" /></button>
                    </span>
                  </div>
                );
              })}
            </Fragment>
          );
        })}
      </div>
      {archived.length > 0 && (
        <div className="gl-archived">
          <button type="button" className="btn btn--small btn--quiet" aria-expanded={showArchived} onClick={() => setShowArchived((on) => !on)}>
            <Icon name={showArchived ? 'expand_less' : 'expand_more'} />{plural(archived.length, 'archived goal')}
          </button>
          {showArchived && archived.map((goal) => (
            <div key={goal.id} className="gl-archived__row">
              <span className="truncate">{goal.name}</span>
              <span className="small muted num">{dollars(goal.saved)} of {dollars(goal.target)}</span>
              <span className="spacer" />
              <button type="button" className="btn btn--small" onClick={() => onRestore(goal)}>Restore</button>
              <ConfirmButton label="Delete" confirm="Delete for good?" onConfirm={() => remove(goal)} />
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

/** Every debt: what's owed (a block to scale, which follows the month being read on the chart), its terms, and when the plan pays it off. */
function DebtsTable({ plan, today, at, hot, onHot, onEdit }: {
  plan: DebtPlan;
  today: LocalDate;
  at: number | null;
  hot: string | null;
  onHot: (id: string | null) => void;
  onEdit: (debt: Debt | undefined) => void;
}) {
  const most = Math.max(1, ...plan.layers.map((l) => l.debt.balance), ...plan.unset.map((d) => d.balance));
  const reading = at !== null && at > 0 && plan.layers.length > 0;
  const none = plan.layers.length + plan.unset.length + plan.idle.length === 0;
  const row = (debt: Debt, color: string, cells: { balance: number; share: number; paid: ReactNode; interest: ReactNode; order?: number; note?: ReactNode }) => (
    <button key={debt.id} type="button" className={cx('gl-row gl-row--debt', hot === debt.id && 'gl-row--hot')} style={{ '--c': color } as CSSProperties}
      onPointerEnter={() => onHot(debt.id)} onPointerLeave={() => onHot(null)} onClick={() => onEdit(debt)} title={`Edit ${debt.name}`}>
      <span className="gl-row__name">
        <Badge icon={DEBT_ICON[debt.kind]} tone={color} solid size="1.875rem" />
        <span className="gl-row__names">
          <span className="truncate">{cells.order !== undefined && <span className="gl-row__order num">{cells.order}</span>}{debt.name}</span>
          <span className={cx('tiny truncate', cells.note ? 'warn' : 'muted')}>{cells.note ?? DebtKind.label(debt.kind)}</span>
        </span>
      </span>
      <span className="gl-row__block"><span className="gl-row__bar" style={{ width: pct(debt.balance / most) }}><span style={{ transform: `scaleX(${cells.share})` }} /></span></span>
      <span className="gl-num gl-strong num">{cells.balance > 0.005 ? dollars(cells.balance) : debt.balance > 0.005 ? 'paid off' : '$0'}</span>
      <span className="gl-num num">{hasTerms(debt) ? rate(debt.aprPct) : <span className="faint">not set</span>}</span>
      <span className="gl-num num" title={hasTerms(debt) && !(debt.minPayment > 0) ? 'No minimum on record: the usual card minimum is used' : undefined}>
        {!hasTerms(debt) ? <span className="faint">not set</span> : debt.minPayment > 0 ? dollars(debt.minPayment) : <span className="muted">{dollars(DebtMath.usualMinimum(debt.balance, debt.aprPct))} usual</span>}
      </span>
      <span className="gl-num num">{cells.paid}</span>
      <span className="gl-num num">{cells.interest}</span>
    </button>
  );

  return (
    <Panel title="Debts" detail={reading ? `as they'd stand in ${monthYear(today.adding({ months: at }))}` : plan.owed > 0.005 ? `${dollars(plan.owed)} owed` : undefined} scroll
      action={<button type="button" className="btn btn--small" onClick={() => onEdit(undefined)}><Icon name="add" />Add a debt</button>}>
      {none ? <p className="empty">No debts.</p> : (
        <div className="gl-table gl-table--debts">
          <div className="gl-table__head label" aria-hidden="true">
            <span>Debt</span>
            <span>Owed, to scale</span>
            <span className="gl-num">{reading ? 'Owed then' : 'Owed'}</span>
            <span className="gl-num">Rate</span>
            <span className="gl-num">Minimum</span>
            <span className="gl-num">Paid off</span>
            <span className="gl-num">Interest</span>
          </div>
          {plan.layers.length > 0 && <div className="gl-table__kind"><h3 className="title">In the order they're paid off</h3></div>}
          {plan.layers.map((l, i) => {
            const balance = reading ? (at < l.balances.length ? l.balances[at] : 0) : l.debt.balance;
            return row(l.debt, l.color, {
              balance, share: l.debt.balance > 0 ? Math.min(1, balance / l.debt.balance) : 0, order: i + 1,
              paid: l.paidOff !== undefined ? monthYear(today.adding({ months: l.paidOff })) : <span className="neg">not paid off</span>,
              interest: dollars(l.interest),
            });
          })}
          {plan.unset.length > 0 && (
            <div className="gl-table__kind"><h3 className="title">No rate or minimum yet</h3></div>
          )}
          {plan.unset.map((d) => row(d, plan.colors.get(d.id) ?? 'var(--ink-3)', {
            balance: d.balance, share: 1, paid: <span className="faint">–</span>, interest: <span className="faint">–</span>,
            note: fromBank(d) ? 'From the bank at 0% and $0' : 'No rate or minimum set',
          }))}
          {plan.idle.length > 0 && <div className="gl-table__kind"><h3 className="title">Nothing owed right now</h3></div>}
          {plan.idle.map((d) => row(d, 'var(--ink-3)', { balance: 0, share: 0, paid: <span className="faint">–</span>, interest: <span className="faint">–</span> }))}
          <div className="gl-table__total">
            <span>Total</span>
            <span />
            <span className="gl-num num">{dollars(reading ? plan.layers.reduce((n, l) => n + (at < l.balances.length ? l.balances[at] : 0), 0) + plan.unset.reduce((n, d) => n + d.balance, 0) : plan.owed)}</span>
            <span />
            <span className="gl-num num">{plan.minimums > 0 ? dollars(plan.minimums) : ''}</span>
            <span />
            <span className="gl-num num">{plan.layers.length ? dollars(plan.payoff.totalInterest) : ''}</span>
          </div>
        </div>
      )}
    </Panel>
  );
}
