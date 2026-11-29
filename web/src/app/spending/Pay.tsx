import { memo, useMemo, useState, type CSSProperties } from '@ledger/view';
import { MonthKey, PaycheckCheck, type LedgerData } from '../../core/index.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Figures, Panel } from '../../ui/kit.tsx';
import { monthName, monthTitle, shortDate, type MonthModel } from '../month.ts';
import { payChecks, payDeposits } from './model.ts';
import type { Editing } from './TransactionEditor.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * Beside the month on the stage: the pay that month was meant to run on. First the month's income, each
 * deposit a block to scale against what was expected. Then the paycheck check for every month of the year:
 * expected take-home against what reached the bank and what's paid straight from pay, with what's left
 * unaccounted. A month's row puts it on the stage.
 */
export const Pay = memo(function Pay({ m, current, onMonth, onEdit }: {
  m: MonthModel;
  /** The plan as the app shows it, fixed amounts included: the paycheck check counts them. */
  current: LedgerData;
  onMonth: (month: MonthKey) => void;
  onEdit: (editing: Editing) => void;
}) {
  const [at, setAt] = useState<string | null>(null);
  const thisMonth = m.today.monthKey;
  const running = m.month.equals(thisMonth);

  // The month's income, oldest first; a paycheck is one that matches an income's deposit name.
  const deposits = useMemo(() => payDeposits(m, current), [m, current]);
  const checks = useMemo(() => payChecks(m, current), [current, m.month.year, m.today, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const expected = m.expectedIncome, earned = m.earned;
  const left = expected - m.summary.spent;
  const scale = Math.max(expected, earned, 1);
  const hovered = at ? deposits.find((d) => d.t.id === at) : undefined;
  const name = monthName(m.month);

  const total = checks.length ? checks.slice(1).reduce((a, b) => PaycheckCheck.add(a, b), checks[0]) : undefined;
  const widest = Math.max(1, ...checks.map((c) => Math.max(c.expected, c.deposited + c.paidFromPayTotal)));
  const fixedNames = [...new Set(checks.flatMap((c) => c.paidFromPay.map((a) => a.category.name)))];
  const hasFixed = fixedNames.length > 0;
  const hasPretax = checks.some((c) => c.pretax > 0.5);
  const columns = 3 + (hasFixed ? 1 : 0) + (hasPretax ? 1 : 0);

  return (
    <Panel title="Pay" scroll className="sp-pay"
      detail={hovered ? `${hovered.t.payee || 'Deposit'}, ${shortDate(hovered.t.date)}: ${money(hovered.amount)}` : `${monthTitle(m.month)}${running ? ', so far' : ''}`}>
      <Figures perRow={3} size="1.625rem" items={[
        { label: 'Expected to arrive', value: dollars(expected) },
        { label: 'Arrived', value: dollars(earned), tone: earned > 0.5 ? 'pos' : 'muted' },
        { label: 'Left after spending', value: dollars(left), tone: left < 0 ? 'neg' : undefined },
      ]} />

      {/* Each deposit to scale, in the order it arrived; hatching is what's still expected. */}
      <div className="sp-in" onPointerLeave={() => setAt(null)}>
        {deposits.map((d, i) => (
          <button key={d.t.id} type="button" className={cx('sp-in__block', !d.paycheck && 'sp-in__block--other', at === d.t.id && 'sp-in__block--at')}
            style={{ width: pct(d.amount / scale), '--i': i } as CSSProperties}
            onPointerEnter={() => setAt(d.t.id)} onClick={() => onEdit({ transaction: d.t })}
            aria-label={`${d.t.payee || 'Deposit'}, ${shortDate(d.t.date)}, ${money(d.amount)}`}>
            <span className="sp-in__label truncate">{shortDate(d.t.date)}</span>
          </button>
        ))}
        {expected - earned > 0.5 && (
          <span className={cx('sp-in__wait', !running && 'sp-in__wait--missed')} style={{ width: pct((expected - earned) / scale), '--i': deposits.length } as CSSProperties}>
            <span className="sp-in__label truncate">{dollars(expected - earned)} {running ? 'still expected' : "didn't arrive"}</span>
          </span>
        )}
        {expected > 0.5 && <span className="sp-in__line" style={{ left: pct(expected / scale) }} />}
      </div>
      {deposits.length === 0 && <p className="small muted">No income has arrived in {name} yet.</p>}

      {total ? (
        <div className="sp-chk" style={{ '--n': columns } as CSSProperties}>
          <div className="sp-chk__head label">
            <span>Paycheck check</span>
            <span>Expected</span>
            <span>Reached the bank</span>
            {hasFixed && <span className="truncate" title="Paid straight from the paycheck">{fixedNames.length === 1 ? fixedNames[0] : 'Paid from pay'}</span>}
            {hasPretax && <span title="Taken before tax; already out of what's expected">401k and HSA</span>}
            <span>Unaccounted</span>
          </div>
          {checks.map((c, i) => (
            <CheckRow key={c.month.key} c={c} index={i} label={monthName(c.month).slice(0, 3)} widest={widest} hasFixed={hasFixed} hasPretax={hasPretax}
              running={c.month.equals(thisMonth)} on={c.month.equals(m.month)} onClick={() => onMonth(c.month)} />
          ))}
          <CheckRow c={total} index={checks.length} label={m.month.year === thisMonth.year ? 'To date' : String(m.month.year)} widest={total.expected > 0 ? Math.max(total.expected, total.deposited + total.paidFromPayTotal) : 1}
            hasFixed={hasFixed} hasPretax={hasPretax} sum />
        </div>
      ) : (
        <p className="small muted">To check each paycheck against the plan, give an income its bank deposit name in Plan.</p>
      )}
    </Panel>
  );
});

/** One month of the paycheck check: a bar to scale, then its figures. */
function CheckRow({ c, index, label, widest, hasFixed, hasPretax, running, on, sum, onClick }: {
  c: PaycheckCheck;
  index: number;
  label: string;
  /** The largest month of the year: bars are drawn to this. */
  widest: number;
  hasFixed: boolean;
  hasPretax: boolean;
  /** The month in progress: what hasn't arrived may still. */
  running?: boolean;
  on?: boolean;
  sum?: boolean;
  onClick?: () => void;
}) {
  const fixed = c.paidFromPayTotal, gap = c.unaccounted;
  const off = Math.abs(gap) > 50;
  const body = (
    <>
      <span className="sp-chk__month">{label}</span>
      <span className="sp-chk__bar" style={{ '--i': index } as CSSProperties} aria-hidden="true">
        <span className="sp-chk__got" style={{ width: pct(c.deposited / widest) }} />
        {fixed > 0.5 && <span className="sp-chk__fixed" style={{ width: pct(fixed / widest) }} />}
        {gap > 0.5 && <span className={cx('sp-chk__gap', running && 'sp-chk__gap--ahead')} style={{ width: pct(gap / widest) }} />}
        <span className="sp-chk__line" style={{ left: pct(c.expected / widest) }} />
      </span>
      <span className="num">{dollars(c.expected)}</span>
      <span className="num">{dollars(c.deposited)}</span>
      {hasFixed && <span className="num">{fixed > 0.5 ? dollars(fixed) : ''}</span>}
      {hasPretax && <span className="num sp-chk__soft">{c.pretax > 0.5 ? dollars(c.pretax) : ''}</span>}
      <span className={cx('num sp-chk__left', gap > 50 && !running && 'warn', gap < -50 && 'pos')}>
        {gap < -0.5 ? `${dollars(-gap)} more` : running && off ? `${dollars(gap)} to come` : dollars(gap)}
      </span>
    </>
  );
  return onClick
    ? <button type="button" className={cx('sp-chk__row', on && 'sp-chk__row--on')} aria-pressed={on} onClick={onClick} title={`Put ${monthTitle(c.month)} on the stage`}>{body}</button>
    : <div className={cx('sp-chk__row', sum && 'sp-chk__row--sum')}>{body}</div>;
}
