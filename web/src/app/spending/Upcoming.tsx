import { memo, useMemo, type CSSProperties } from '@ledger/view';
import { Recurrence, type LedgerData, type LocalDate, type MonthKey } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Icon, Panel } from '../../ui/kit.tsx';
import { monthName, relativeDate, shortDate } from '../month.ts';
import { upcoming } from './model.ts';
import { useShell } from '../shell.ts';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * Bills and paydays still to come in the month on the stage, each hatched to scale because it hasn't
 * happened; marking one paid makes it solid and adds the transaction. In the month in progress, bills that
 * fell due in the last two weeks and aren't marked paid are listed first, as overdue.
 */
export const Upcoming = memo(function Upcoming({ real, month, today }: { real: LedgerData; month: MonthKey; today: LocalDate }) {
  const save = useLedger((s) => s.save);
  const leaOpen = useShell((s) => s.leaOpen);
  const toggleLea = useShell((s) => s.toggleLea);
  const name = monthName(month);

  const items = useMemo(() => upcoming(real, month, today), [real, month.key, today]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = items.filter((o) => !o.paid);
  const due = open.filter((o) => o.recurring.kind === 'expense').reduce((n, o) => n + o.recurring.amount, 0);
  const coming = open.filter((o) => o.recurring.kind === 'income').reduce((n, o) => n + o.recurring.amount, 0);
  const most = Math.max(1, ...items.map((o) => o.recurring.amount));
  const none = real.recurring.length === 0;

  return (
    <Panel title="Still to come" scroll={items.length > 0} className={cx('sp-due', items.length === 0 && 'panel--hug')}
      detail={open.length ? [due > 0.5 ? `${dollars(due)} due` : '', coming > 0.5 ? `${dollars(coming)} coming in` : ''].filter(Boolean).join(', ') : undefined}>
      {none ? (
        <p className="empty">
          No bills or paydays yet.
          {!leaOpen && <button type="button" className="btn btn--small" onClick={toggleLea}><Icon name="auto_awesome" fill />Ask LEA</button>}
        </p>
      ) : items.length === 0 ? (
        <p className="empty">Nothing is due in {name}.</p>
      ) : (
        <div className="sp-due__list">
          {open.length === 0 && <p className="empty"><Icon name="verified" fill className="pos" /> Everything due in {name} is paid.</p>}
          {items.map((o, i) => {
            const r = o.recurring, income = r.kind === 'income';
            const late = !o.paid && o.date.isBefore(today);
            return (
              <div key={o.id} className={cx('sp-due__row', o.paid && 'sp-due__row--paid')} style={{ '--i': i } as CSSProperties}>
                <span className="sp-due__text">
                  <span className="truncate">{r.name}</span>
                  <span className={cx('tiny truncate', late ? (income ? 'warn' : 'neg') : 'muted')}>
                    {o.paid ? `${income ? 'Received' : 'Paid'} ${shortDate(o.paid.date)}`
                      : late ? (income ? `Expected ${relativeDate(o.date, today)}, not marked received` : `Overdue since ${relativeDate(o.date, today)}`)
                      : `${relativeDate(o.date, today)}${r.autopay ? ', on autopay' : ''}`}
                  </span>
                </span>
                <span className={cx('num sp-due__amount', income && 'pos')}>{income ? '+' : ''}{money(r.amount)}</span>
                <button type="button" className="sp-due__check" disabled={!!o.paid} onClick={() => save(Recurrence.payment(o, today))}
                  aria-label={o.paid ? (income ? 'Received' : 'Paid') : income ? `Mark ${r.name} received` : `Mark ${r.name} paid`}
                  title={o.paid ? undefined : income ? 'Mark it received' : 'Mark it paid'}>
                  <Icon name={o.paid ? 'check_circle' : 'radio_button_unchecked'} fill={!!o.paid} />
                </button>
                <span className={cx('sp-due__block', income && 'sp-due__block--in')} style={{ width: pct(r.amount / most) }} aria-hidden="true" />
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
});
