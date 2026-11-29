import { useMemo, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { insights, relativeDate, type MonthModel } from '../../app/month.ts';
import { useRoute } from '../../app/router.ts';
import { BudgetMath, CardCreditMath, ReviewQueue, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { AreaKey, Deck, Line, Rail, SwipeRow } from '../kit.tsx';

const SHOWN = 6;

/**
 * What the bank sent that still needs a category, merchant by merchant. Swiping a row to the right
 * confirms the suggestion (so does the button at its end), with the way to take it back on the frame's
 * undo bar; pressing it opens To review.
 */
export function ReviewDeck({ data }: { data: LedgerData }) {
  const save = useLedger((s) => s.save);
  const go = useRoute((s) => s.go);
  const { undo } = useFrame();
  const groups = useMemo(() => ReviewQueue.groups(data), [data]);
  const count = groups.reduce((n, g) => n + g.count, 0);
  return (
    <Deck title="To review" detail={count ? plural(count, 'transaction') : undefined}>
      {groups.length === 0 ? (
        <p className="ph-empty"><Icon name="verified" fill className="pos" /> Everything is reviewed.</p>
      ) : (
        <div className="ph-rv">
          {groups.slice(0, SHOWN).map((g) => {
            const confirm = () => {
              save(...g.transactions.map((t) => ReviewQueue.categorize(t, t.categoryId, data)));
              undo(`Confirmed ${g.merchant}`, () => save(...g.transactions));
            };
            return (
              <SwipeRow key={g.id} label="Confirm" can={!!g.categoryId} onCommit={confirm}>
                <div className="ph-rv__row">
                  <button type="button" className="ph-rv__text" onClick={() => go('review')}>
                    <span className="ph-rv__line">
                      <span className="truncate">{g.merchant}</span>
                      <span className={cx('num', g.kind === 'income' && 'pos')}>{g.kind === 'income' ? '+' : '−'}{money(g.total)}</span>
                    </span>
                    <span className="small muted truncate">
                      {g.count === 1 ? relativeDate(g.first) : `${g.count} charges`}{g.categoryId ? `, suggested ${data.path(g.categoryId) ?? 'a category'}` : ', no suggestion yet'}
                    </span>
                  </button>
                  <button type="button" className="ph-iconbtn ph-iconbtn--primary" disabled={!g.categoryId} onClick={confirm} aria-label={`Confirm ${g.merchant}`}>
                    <Icon name="check" />
                  </button>
                </div>
              </SwipeRow>
            );
          })}
        </div>
      )}
      <AreaKey to="review" label={groups.length > SHOWN ? `All ${count} in To review` : undefined} />
    </Deck>
  );
}

/** Where a month's take-home is assigned: one stack, to scale. */
export function PlanDeck({ m }: { m: MonthModel }) {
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
    <Deck title="Monthly plan" detail={takeHome > 0 ? `${dollars(takeHome)} take-home` : undefined}>
      {takeHome <= 0 ? <p className="ph-empty">No income yet.</p> : (
        <>
          <div className="ph-split" aria-hidden="true">
            {parts.map((p) => <span key={p.label} style={{ width: `${(p.value / widest) * 100}%`, background: p.color }} />)}
            {unassigned > 0.5 && <span className="ph-split__free" style={{ width: `${(unassigned / widest) * 100}%` }} />}
          </div>
          <div>
            {parts.map((p) => <Line key={p.label} dot={p.color} label={p.label} value={dollars(p.value)} />)}
            <Line label={<strong>{unassigned >= 0 ? 'Unassigned' : 'Over-assigned'}</strong>} value={dollars(Math.abs(unassigned))} tone={unassigned >= 0 ? 'pos' : 'neg'} />
          </div>
        </>
      )}
      <AreaKey to="budget" />
    </Deck>
  );
}

/**
 * What stands out this month, a block of color and a sentence each, in a row the thumb runs through. One
 * about a budget group stacks the month around it (and goes back up to show it); one about another area
 * leads there.
 */
export function NotesDeck({ m, real }: { m: MonthModel; real: LedgerData }) {
  const { group, toggle } = useFocus();
  const { toTop } = useFrame();
  const go = useRoute((s) => s.go);
  const notes = useMemo(() => {
    const account = CardCreditMath.platinumAccounts(real)[0];
    return insights(m, account ? CardCreditMath.dashboard(real, account, m.today) : undefined);
  }, [m, real]);
  return (
    <Deck title="Worth knowing" stage flush className="ph-notes">
      {notes.length === 0 ? <p className="ph-empty ph-notes__none">Nothing stands out yet this month.</p> : (
        <Rail label="Worth knowing">
          {notes.map((n) => {
            const act = n.section ? () => go(n.section!) : n.group ? () => { toggle(n.group!); toTop(); } : undefined;
            const body = (
              <>
                <Icon name={n.icon} fill className="ph-note__icon" />
                <span className="ph-note__title">{n.title}</span>
                {n.detail && <span className="ph-note__detail">{n.detail}</span>}
              </>
            );
            const style = { '--tone': n.tone } as CSSProperties;
            return act
              ? <button key={n.id} type="button" className="ph-note" style={style} onClick={act} aria-pressed={n.group ? n.group === group : undefined}>{body}</button>
              : <div key={n.id} className="ph-note" style={style}>{body}</div>;
          })}
        </Rail>
      )}
    </Deck>
  );
}
