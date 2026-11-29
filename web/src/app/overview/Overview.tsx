import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { BudgetMath, CardCreditMath, LocalDate, MonthKey, ReviewQueue, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { Badge, columns, cx, Icon, Panel, Row, RowsTotal } from '../../ui/kit.tsx';
import { useFocus } from '../focus.ts';
import { MonthStage } from '../month/MonthStage.tsx';
import { insights, monthModel, relativeDate, type MonthModel } from '../month.ts';
import { useRoute, type Section } from '../router.ts';
import { Holdings } from './Holdings.tsx';
import { LongView } from './LongView.tsx';
import { YearTable } from './YearTable.tsx';
import './overview.css.js';

/**
 * The front page: a month to scale on the stage with the last twelve months as a table beside it (pick a
 * month there to put it on the stage), and under them what you hold, what needs attention and where the
 * plan leads.
 */
export function Overview() {
  const data = useLedger((s) => s.current);
  const real = useLedger((s) => s.data);
  const [picked, setPicked] = useState<string | null>(null);
  const today = LocalDate.today().monthKey;
  const model = useMemo(() => monthModel(data, LocalDate.today().monthKey), [data]);
  const month = (picked ? MonthKey.parse(picked) : undefined) ?? today;
  const staged = useMemo(() => (month.equals(model.month) ? model : monthModel(data, month)), [data, model, month.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="ov">
      <MonthStage m={staged} onNow={month.equals(today) ? undefined : () => setPicked(null)}
        side={<YearTable m={model} staged={month} onSelect={(m) => setPicked(m.equals(today) ? null : m.key)} />} />
      <div className="band band--fill" style={{ '--cols': 'minmax(0, 1.75fr) minmax(0, 0.75fr) minmax(0, 1.4fr)', '--min': '28rem' } as CSSProperties}>
        <Holdings />
        <div className="band__stack">
          <ReviewPanel data={real} />
          <PlanPanel m={model} />
          <NotesPanel m={model} real={real} />
        </div>
        <LongView data={real} />
      </div>
    </div>
  );
}

/** The corner control of a panel that opens its area. */
function Open({ to, label }: { to: Section; label: string }) {
  const go = useRoute((s) => s.go);
  return (
    <button type="button" className="iconbtn" onClick={() => go(to)} aria-label={label} title={label}>
      <Icon name="arrow_outward" />
    </button>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

function ReviewPanel({ data }: { data: LedgerData }) {
  const save = useLedger((s) => s.save);
  const groups = useMemo(() => ReviewQueue.groups(data), [data]);
  const count = groups.reduce((n, g) => n + g.count, 0);
  return (
    <Panel title="To review" detail={count ? plural(count, 'transaction') : undefined} scroll className={groups.length ? undefined : 'panel--hug'} action={<Open to="review" label="Open To review" />}>
      {groups.length === 0 ? (
        <p className="empty"><Icon name="verified" fill className="pos" /> Everything is reviewed.</p>
      ) : groups.slice(0, 8).map((g) => (
        <div key={g.id} className="review">
          <div className="review__line">
            <span className="truncate">{g.merchant}</span>
            <span className={cx('num', g.kind === 'income' && 'pos')}>{g.kind === 'income' ? '+' : '−'}{money(g.total)}</span>
          </div>
          <div className="review__line small">
            <span className="muted truncate">
              {g.count === 1 ? relativeDate(g.first) : `${g.count} charges`}{g.categoryId ? `, suggested ${data.path(g.categoryId) ?? 'a category'}` : ', no suggestion yet'}
            </span>
            <button type="button" className="btn btn--small btn--primary" disabled={!g.categoryId}
              onClick={() => save(...g.transactions.map((t) => ReviewQueue.categorize(t, t.categoryId, data)))}>
              Confirm
            </button>
          </div>
        </div>
      ))}
    </Panel>
  );
}

/** Where a month's take-home is assigned: one stack, to scale. */
function PlanPanel({ m }: { m: MonthModel }) {
  const whole = useMemo(() => BudgetMath.cashFlowPlan(m.data, m.month, m.today), [m]);
  // The month leaves out what's paid straight from pay; so does its plan.
  const takeHome = Math.max(0, whole.takeHome - m.fixed.total), budget = m.summary.budgeted;
  const unassigned = takeHome - budget - whole.debts - whole.goals - whole.contributions;
  const parts = [
    { label: 'Budget', value: budget, color: 'var(--c5)' }, { label: 'Debt payments', value: whole.debts, color: 'var(--c7)' },
    { label: 'Goals', value: whole.goals, color: 'var(--c4)' }, { label: 'Contributions', value: whole.contributions, color: 'var(--c0)' },
  ].filter((p) => p.value > 0);
  const widest = Math.max(takeHome, takeHome - unassigned, 1);
  return (
    <Panel title="Monthly plan" detail={takeHome > 0 ? `${dollars(takeHome)} take-home` : undefined}>
      {takeHome <= 0 ? <p className="empty">No income yet.</p> : (
        <>
          <div className="split" aria-hidden="true">
            {parts.map((p) => <span key={p.label} style={{ width: `${(p.value / widest) * 100}%`, background: p.color }} />)}
            {unassigned > 0.5 && <span className="split__free" style={{ width: `${(unassigned / widest) * 100}%` }} />}
          </div>
          <div className="rows" style={columns(1, '6rem')}>
            {parts.map((p) => <Row key={p.label} name={p.label} dot={p.color} values={[{ text: dollars(p.value) }]} />)}
            <RowsTotal label={unassigned >= 0 ? 'Unassigned' : 'Over-assigned'} values={[{ text: dollars(Math.abs(unassigned)), tone: unassigned >= 0 ? 'pos' : 'neg' }]} />
          </div>
        </>
      )}
    </Panel>
  );
}

/** What stands out this month, a sentence each. One about a budget group stacks the chart around it. */
function NotesPanel({ m, real }: { m: MonthModel; real: LedgerData }) {
  const { group, toggle } = useFocus();
  const go = useRoute((s) => s.go);
  const notes = useMemo(() => {
    const account = CardCreditMath.platinumAccounts(real)[0];
    return insights(m, account ? CardCreditMath.dashboard(real, account, m.today) : undefined);
  }, [m, real]);
  return (
    <Panel title="Worth knowing" scroll>
      {notes.length === 0 && <p className="empty">Nothing stands out yet this month.</p>}
      <div className="notes">
        {notes.map((n) => {
          const active = !!n.group && n.group === group;
          const act = n.section ? () => go(n.section!) : n.group ? () => toggle(n.group!) : undefined;
          const body = (
            <>
              <Badge icon={n.icon} tone={n.tone} solid size="2rem" />
              <span className="note__text">
                <span className="note__title">{n.title}</span>
                {n.detail && <span className="note__detail">{n.detail}</span>}
              </span>
            </>
          );
          return act
            ? <button key={n.id} type="button" className="note" onClick={act} aria-pressed={n.group ? active : undefined}>{body}</button>
            : <div key={n.id} className="note">{body}</div>;
        })}
      </div>
    </Panel>
  );
}
