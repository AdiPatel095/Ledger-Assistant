import { memo, useMemo, type CSSProperties } from '@ledger/view';
import { monthName, relativeDate, shortDate } from '../../app/month.ts';
import { upcoming } from '../../app/spending/model.ts';
import { Recurrence, type LedgerData, type LocalDate, type MonthKey, type Occurrence } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { Deck, SwipeRow, useRows } from '../kit.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * Bills and paydays still to come in the month on the stage, each hatched to scale because it hasn't
 * happened. A swipe to the right (or the button at the row's end) marks one paid: its block turns solid,
 * the transaction is added, and it goes to the end of the list. In the month in progress, bills that fell
 * due in the last two weeks and aren't marked paid come first.
 */
export const Upcoming = memo(function Upcoming({ real, month, today }: { real: LedgerData; month: MonthKey; today: LocalDate }) {
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const { openLea, undo } = useFrame();
  const name = monthName(month);
  const items = useMemo(() => upcoming(real, month, today), [real, month.key, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = items.filter((o) => !o.paid);
  const due = open.filter((o) => o.recurring.kind === 'expense').reduce((n, o) => n + o.recurring.amount, 0);
  const coming = open.filter((o) => o.recurring.kind === 'income').reduce((n, o) => n + o.recurring.amount, 0);
  const most = Math.max(1, ...items.map((o) => o.recurring.amount));
  const list = useRows<HTMLDivElement>(items.map((o) => `${o.id}${o.paid ? ' paid' : ''}`).join('|'));

  return (
    <Deck title="Still to come"
      detail={open.length ? [due > 0.5 ? `${dollars(due)} due` : '', coming > 0.5 ? `${dollars(coming)} coming in` : ''].filter(Boolean).join(', ') : undefined}>
      {real.recurring.length === 0 ? (
        <div className="ph-sp-none">
          <p>No bills or paydays yet.</p>
          <button type="button" className="ph-btn" onClick={() => openLea()}><Icon name="auto_awesome" fill />Ask LEA</button>
        </div>
      ) : items.length === 0 ? (
        <p className="ph-sp-none">Nothing is due in {name}.</p>
      ) : (
        <>
          {open.length === 0 && <p className="ph-sp-none"><Icon name="verified" fill className="pos" />Everything due in {name} is paid.</p>}
          <div ref={list} className="ph-sp-due">
            {items.map((o) => {
              // A paid one is a row of its own, so it arrives in its new place rather than staying swiped away.
              const key = `${o.id}${o.paid ? ' paid' : ''}`;
              const pay = () => {
                const payment = Recurrence.payment(o, today);
                save(payment);
                undo(`${o.recurring.name} marked ${o.recurring.kind === 'income' ? 'received' : 'paid'}`, () => remove(payment));
              };
              const row = <Due o={o} today={today} most={most} onPay={pay} />;
              return (
                <div key={key} data-row={key} className="ph-sp-item">
                  {o.paid ? row : <SwipeRow label={o.recurring.kind === 'income' ? 'Received' : 'Paid'} onCommit={pay}>{row}</SwipeRow>}
                </div>
              );
            })}
          </div>
        </>
      )}
    </Deck>
  );
});

/** One bill or payday: what and when, the amount, the button that marks it paid, and its block to scale. */
function Due({ o, today, most, onPay }: { o: Occurrence; today: LocalDate; most: number; onPay: () => void }) {
  const r = o.recurring, income = r.kind === 'income';
  const late = !o.paid && o.date.isBefore(today);
  return (
    <div className={cx('ph-sp-bill', o.paid && 'ph-sp-bill--paid', income && 'ph-sp-bill--in')} style={{ '--w': pct(r.amount / most) } as CSSProperties}>
      <span className="ph-sp-bill__text">
        <span className="ph-sp-bill__name truncate">{r.name}</span>
        <span className={cx('small truncate', late ? (income ? 'warn' : 'neg') : 'muted')}>
          {o.paid ? `${income ? 'Received' : 'Paid'} ${shortDate(o.paid.date)}`
            : late ? (income ? `Expected ${relativeDate(o.date, today)}` : `Overdue since ${relativeDate(o.date, today)}`)
            : `${relativeDate(o.date, today)}${r.autopay ? ', on autopay' : ''}`}
        </span>
      </span>
      <span className={cx('ph-sp-bill__amount num', income && 'pos')}>{income ? '+' : ''}{money(r.amount)}</span>
      {o.paid
        ? <Icon name="check_circle" fill className="ph-sp-bill__done" />
        : (
          <button type="button" className="ph-iconbtn ph-iconbtn--primary" onClick={onPay} aria-label={income ? `Mark ${r.name} received` : `Mark ${r.name} paid`}>
            <Icon name="check" />
          </button>
        )}
      <span className="ph-sp-bill__block" aria-hidden="true" />
    </div>
  );
}
