import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { monthName, monthTitle, shortDate, type MonthModel } from '../../app/month.ts';
import { payChecks, payDeposits } from '../../app/spending/model.ts';
import type { Editing } from '../../app/spending/TransactionEditor.tsx';
import { PaycheckCheck, type LedgerData, type MonthKey } from '../../core/index.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import { AreaKey, Deck, Line, Press, Readout, Sheet, SheetBody } from '../kit.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/** What's left unaccounted in a month of the paycheck check, in words. */
function unaccounted(c: PaycheckCheck, running: boolean): { text: string; tone: 'warn' | 'pos' | undefined } {
  const gap = c.unaccounted;
  return {
    text: gap < -0.5 ? `${dollars(-gap)} more` : running && Math.abs(gap) > 50 ? `${dollars(gap)} to come` : dollars(gap),
    tone: gap > 50 && !running ? 'warn' : gap < -50 ? 'pos' : undefined,
  };
}

/**
 * The pay the month was meant to run on. First the month's income, each deposit a block to scale against
 * what was expected (the line), with what hasn't arrived in hatching; the thumb reads a deposit and the
 * readout offers to edit it. Then the paycheck check for every month of the year: what reached the bank,
 * what's paid straight from pay and what's left unaccounted, against what was expected. A month's row puts
 * it on the stage; a press and hold opens its figures.
 */
export const Pay = memo(function Pay({ m, current, onMonth, onEdit }: {
  m: MonthModel;
  /** The plan as the app shows it, fixed amounts included: the paycheck check counts them. */
  current: LedgerData;
  onMonth: (month: MonthKey) => void;
  onEdit: (editing: Editing) => void;
}) {
  const [at, setAt] = useState<string | null>(null);
  // The month of the paycheck check whose figures are open ('sum' for the year so far).
  const [peek, setPeek] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const fade = useRef(0);
  const thisMonth = m.today.monthKey;
  const running = m.month.equals(thisMonth);
  const name = monthName(m.month);

  const deposits = useMemo(() => payDeposits(m, current), [m, current]);
  const checks = useMemo(() => payChecks(m, current), [current, m.month.year, m.today, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(fade.current), []);
  useEffect(() => setAt(null), [m.month.key]);
  // The sheet keeps showing the last month while it closes.
  if (peek && peek !== held) setHeld(peek);

  const expected = m.expectedIncome, earned = m.earned;
  const left = expected - m.summary.spent;
  const scale = Math.max(expected, earned, 1);
  const read = at ? deposits.find((d) => d.t.id === at) : undefined;
  const total = checks.length ? checks.slice(1).reduce((a, b) => PaycheckCheck.add(a, b), checks[0]) : undefined;
  const widest = Math.max(1, ...checks.map((c) => Math.max(c.expected, c.deposited + c.paidFromPayTotal)));
  const opened = held === 'sum' ? total : checks.find((c) => c.month.key === held);

  const scrub = useScrub({
    onRead: (p) => {
      const id = document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>('[data-in]')?.dataset.in;
      clearTimeout(fade.current);
      if (id && id !== at) setAt(id);
    },
    // The reading stays a while after the thumb lifts, so "Edit" can be reached.
    onEnd: () => {
      clearTimeout(fade.current);
      fade.current = window.setTimeout(() => setAt(null), 9000);
    },
  });

  return (
    <Deck title="Pay" detail={`${monthTitle(m.month)}${running ? ', so far' : ''}`} className="ph-sp-pay">
      <Readout
        value={read ? money(read.amount) : dollars(earned)}
        caption={read ? `${shortDate(read.t.date)}, ${read.t.payee || 'Deposit'}` : `arrived of ${dollars(expected)} expected`}
        action={read && <button type="button" className="ph-btn ph-btn--primary" onClick={() => onEdit({ transaction: read.t })}><Icon name="edit" />Edit</button>}
      />
      <div className="ph-sp-in" {...scrub} role="img" aria-label={`${dollars(earned)} arrived of ${dollars(expected)} expected in ${name}`}>
        {deposits.map((d, i) => (
          <span key={d.t.id} data-in={d.t.id} className={cx('ph-sp-in__block', !d.paycheck && 'ph-sp-in__block--other', at === d.t.id && 'ph-sp-in__block--at')}
            style={{ width: pct(d.amount / scale), '--i': i } as CSSProperties}>
            <span className="ph-sp-in__label">{shortDate(d.t.date)}</span>
          </span>
        ))}
        {expected - earned > 0.5 && (
          <span className={cx('ph-sp-in__wait', !running && 'ph-sp-in__wait--missed')} style={{ width: pct((expected - earned) / scale) }}>
            <span className="ph-sp-in__label">{dollars(expected - earned)} {running ? 'still expected' : "didn't arrive"}</span>
          </span>
        )}
        {expected > 0.5 && <span className="ph-sp-in__line" style={{ left: pct(expected / scale) }} />}
      </div>
      {deposits.length === 0 && <p className="ph-sp-none">No income has arrived in {name} yet.</p>}
      <Line label="Left after spending" value={dollars(left)} tone={left < 0 ? 'neg' : undefined} />

      {total ? (
        <div className="ph-sp-chk">
          <div className="ph-sp-chk__head label"><span>Paycheck check</span><span>Unaccounted</span></div>
          {checks.map((c) => (
            <CheckRow key={c.month.key} c={c} label={monthName(c.month).slice(0, 3)} widest={widest} running={c.month.equals(thisMonth)} on={c.month.equals(m.month)}
              onTap={() => onMonth(c.month)} onHold={() => setPeek(c.month.key)} />
          ))}
          <CheckRow c={total} label={m.month.year === thisMonth.year ? 'To date' : String(m.month.year)} sum
            widest={total.expected > 0 ? Math.max(total.expected, total.deposited + total.paidFromPayTotal) : 1} onTap={() => setPeek('sum')} onHold={() => setPeek('sum')} />
        </div>
      ) : (
        <>
          <p className="ph-sp-none">No income has a deposit name yet.</p>
          <AreaKey to="income" />
        </>
      )}
      {opened && (
        <CheckSheet c={opened} open={peek !== null} sum={held === 'sum'} year={m.month.year} running={held !== 'sum' && opened.month.equals(thisMonth)}
          onClose={() => setPeek(null)} onOpen={() => { setPeek(null); onMonth(opened.month); }} />
      )}
    </Deck>
  );
});

/** One month of the paycheck check: a bar to scale under the expected line, and what's left unaccounted. */
function CheckRow({ c, label, widest, running = false, on, sum, onTap, onHold }: {
  c: PaycheckCheck;
  label: string;
  /** The largest month of the year: bars are drawn to this. */
  widest: number;
  /** The month in progress: what hasn't arrived may still. */
  running?: boolean;
  on?: boolean;
  sum?: boolean;
  onTap: () => void;
  onHold: () => void;
}) {
  const fixed = c.paidFromPayTotal, gap = c.unaccounted;
  const say = unaccounted(c, running);
  return (
    <Press className={cx('ph-sp-chk__row', on && 'ph-sp-chk__row--on', sum && 'ph-sp-chk__row--sum')} pressed={sum ? undefined : !!on} onTap={onTap} onHold={onHold}>
      <span className="ph-sp-chk__month">{label}</span>
      <span className="ph-sp-chk__bar" aria-hidden="true">
        <span className="ph-sp-chk__got" style={{ width: pct(c.deposited / widest) }} />
        {fixed > 0.5 && <span className="ph-sp-chk__fixed" style={{ width: pct(fixed / widest) }} />}
        {gap > 0.5 && <span className={cx('ph-sp-chk__gap', running && 'ph-sp-chk__gap--ahead')} style={{ width: pct(gap / widest) }} />}
        <span className="ph-sp-chk__line" style={{ left: pct(c.expected / widest) }} />
      </span>
      <span className={cx('ph-sp-chk__left num', say.tone)}>{say.text}</span>
    </Press>
  );
}

/** Every figure of one month of the paycheck check (or of the year so far). */
function CheckSheet({ c, open, sum, year, running, onClose, onOpen }: {
  c: PaycheckCheck;
  open: boolean;
  sum: boolean;
  year: number;
  running: boolean;
  onClose: () => void;
  onOpen: () => void;
}) {
  // What's paid straight from pay, by name (a year adds up its months).
  const fixed = new Map<string, number>();
  for (const a of c.paidFromPay) fixed.set(a.category.name, (fixed.get(a.category.name) ?? 0) + a.planned);
  const say = unaccounted(c, running);
  return (
    <Sheet open={open} onClose={onClose} title={sum ? `Paycheck check, ${year}` : monthTitle(c.month)} detail={sum ? undefined : 'Paycheck check'}>
      <SheetBody>
        <div>
          <Line label="Expected" value={dollars(c.expected)} />
          <Line label="Reached the bank" value={dollars(c.deposited)} />
          {[...fixed].filter(([, amount]) => amount > 0.5).map(([label, amount]) => <Line key={label} label={label} sub="paid from pay" value={dollars(amount)} />)}
          {c.pretax > 0.5 && <Line label="401k and HSA" sub="before tax" value={dollars(c.pretax)} />}
          <Line label={<strong>Unaccounted</strong>} value={say.text} tone={say.tone} />
        </div>
        {!sum && <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" onClick={onOpen}>Open {monthName(c.month)}</button>}
      </SheetBody>
    </Sheet>
  );
}
