import { useMemo, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { insights, relativeDate, type MonthModel } from '../../app/month.ts';
import { CardCreditMath, ReviewQueue, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Heading, visit } from '../kit.tsx';

/** The colors an insight asks for by name; the rest are category fills already. */
const TONES: Record<string, string> = { 'var(--amber)': 'var(--warn)', 'var(--mint)': 'var(--pos)', 'var(--iris)': 'var(--accent)' };

/** What's waiting for a category, merchant by merchant; one whose suggestion is right is confirmed here. */
export function ReviewList({ data }: { data: LedgerData }) {
  const save = useLedger((s) => s.save);
  const groups = useMemo(() => ReviewQueue.groups(data), [data]);
  const count = groups.reduce((n, g) => n + g.count, 0);
  return (
    <section aria-label="To review">
      <Heading title="To review" detail={count > 0 ? plural(count, 'transaction') : undefined}>
        <button type="button" className="iconbtn" onClick={() => visit('review')} aria-label="Open To review" title="Open To review"><Icon name="arrow_outward" /></button>
      </Heading>
      {groups.length === 0 ? (
        <p className="empty lt-ov-clear"><Icon name="verified" fill className="pos" /> Everything is reviewed.</p>
      ) : groups.slice(0, 8).map((g) => (
        <div key={g.id} className="lt-ov-review">
          <span className="lt-ov-review__text">
            <span className="truncate">{g.merchant}</span>
            <span className="small muted truncate">
              {g.count === 1 ? relativeDate(g.first) : `${g.count} charges`}{g.categoryId ? `, suggested ${data.path(g.categoryId) ?? 'a category'}` : ', no suggestion yet'}
            </span>
          </span>
          <span className={cx('num lt-ov-review__amount', g.kind === 'income' && 'pos')}>{g.kind === 'income' ? '+' : '−'}{money(g.total)}</span>
          <button type="button" className="btn btn--small btn--primary" disabled={!g.categoryId}
            onClick={() => save(...g.transactions.map((t) => ReviewQueue.categorize(t, t.categoryId, data)))}>
            Confirm
          </button>
        </div>
      ))}
    </section>
  );
}

/** What stands out in the month, a sentence each. One about a budget group lays the month's tape around it. */
export function Notes({ m, real }: { m: MonthModel; real: LedgerData }) {
  const { group, toggle } = useFocus();
  const notes = useMemo(() => {
    const account = CardCreditMath.platinumAccounts(real)[0];
    return insights(m, account ? CardCreditMath.dashboard(real, account, m.today) : undefined);
  }, [m, real]);
  return (
    <section aria-label="Worth knowing">
      <Heading title="Worth knowing" />
      {notes.length === 0 && <p className="empty lt-ov-clear">Nothing stands out yet this month.</p>}
      <div className="lt-ov-notes">
        {notes.map((n) => {
          const act = n.section ? () => visit(n.section!) : n.group ? () => toggle(n.group!) : undefined;
          const body = (
            <>
              <span className="lt-ov-note__mark" style={{ '--tone': TONES[n.tone] ?? n.tone } as CSSProperties}><Icon name={n.icon} fill /></span>
              <span className="lt-ov-note__text">
                <span className="lt-ov-note__title">{n.title}</span>
                {n.detail && <span className="lt-ov-note__detail">{n.detail}</span>}
              </span>
            </>
          );
          return act
            ? <button key={n.id} type="button" className="lt-ov-note" onClick={act} aria-pressed={n.group ? n.group === group : undefined}>{body}</button>
            : <div key={n.id} className="lt-ov-note">{body}</div>;
        })}
      </div>
    </section>
  );
}
