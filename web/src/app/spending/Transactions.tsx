import { AnimatePresence, motion, useReducedMotion } from '@ledger/motion';
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import type { LedgerData, Transaction } from '../../core/index.ts';
import { money, plural, share } from '../../ui/format.ts';
import { Badge, cx, Icon, Panel, Pill, Segmented } from '../../ui/kit.tsx';
import { useFocus } from '../focus.ts';
import { catColor, monthName, relativeDate, type MonthModel } from '../month.ts';
import { useRoute } from '../router.ts';
import { describe, type Described } from './describe.ts';
import { dayList, leftOut as leftOutOf, placesOf, type Narrow, type Place, type Show } from './model.ts';
import type { Hot } from './Spending.tsx';
import type { Editing } from './TransactionEditor.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * When the stage's sweep passes a day, as a share of the sweep's time. The sweep eases out (fast through
 * the first days, slower toward today), so the days of the list arrive the same way.
 */
const passes = (day: number, last: number): number => (last <= 0 || day >= last ? 1 : 1 - Math.cbrt(1 - Math.max(0, day - 0.5) / last));

/** A row comes in from the left when the sweep reaches its day, and slides to its new place when the list changes. */
const arrive = (delay: number) => ({
  opacity: { delay, duration: 0.35 },
  x: { delay, type: 'spring' as const, stiffness: 420, damping: 34 },
  layout: { type: 'spring' as const, stiffness: 520, damping: 44 },
});

/**
 * The month's transactions, newest first under their day. The list arrives in date order as the stage
 * sweeps from the 1st to today; typing in the search moves the rows that still match into place. With a
 * budget group in focus it shows only that group's. A row opens the editor; resting the pointer on one shows
 * where it sits in its group's month.
 */
export const Transactions = memo(function Transactions({ m, real, narrow, onNarrow, onEdit, onHot }: {
  m: MonthModel;
  /** Everything for real: what the month leaves out is listed from here. */
  real: LedgerData;
  narrow: Narrow;
  onNarrow: (narrow: Narrow) => void;
  onEdit: (editing: Editing) => void;
  onHot: (hot: Hot | null) => void;
}) {
  const { group, set } = useFocus();
  const go = useRoute((s) => s.go);
  const still = useReducedMotion();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const focused = group ? m.rows.find((r) => r.id === group) : undefined;
  const name = monthName(m.month);
  const current = m.month.equals(m.today.monthKey);

  // The sweep this list keeps time with: a second and a half the first time, quicker when the month changes.
  const played = useRef<string | null>(null);
  const arrival = useMemo(() => ({ began: performance.now(), sweep: played.current === null ? 1.5 : 0.9 }), [m.month.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { played.current = m.month.key; }, [m.month.key]);
  const last = current ? m.today.day : m.month.dayCount;
  const wait = (day: number): number => {
    const gone = (performance.now() - arrival.began) / 1000;
    return gone >= arrival.sweep ? 0 : Math.max(0, passes(day, last) * arrival.sweep - gone);
  };

  // What the month leaves out: transfers, card payments, and what's paid straight from pay.
  const leftOut = useMemo(() => leftOutOf(m, real), [m, real]);
  const { places, most } = useMemo(() => placesOf(m), [m]);
  const days = useMemo(() => dayList(m, real, { leftOut, show, query, focused, narrow }), [m, real, leftOut, show, query, focused, narrow]);

  const count = days.reduce((n, d) => n + d.items.length, 0);
  const review = useMemo(() => real.transactions.reduce((n, t) => n + (t.needsReview ? 1 : 0), 0), [real]);
  const sub = narrow === '' ? 'No category' : narrow ? real.category(narrow)?.name : undefined;
  const filtered = !!query.trim() || show !== 'all' || !!focused || narrow !== null;
  const date = current ? undefined : m.month.last;

  return (
    <Panel title="Transactions" className="sp-list"
      detail={focused ? `${plural(count, 'transaction')} in ${focused.category.name}` : `${m.transactions.length} in ${name}${leftOut.length ? `, ${leftOut.length} left out` : ''}`}
      action={(
        <>
          <button type="button" className="btn btn--small btn--primary" onClick={() => onEdit({ add: 'expense', date })}><Icon name="add" />Add a purchase</button>
          <button type="button" className="btn btn--small" onClick={() => onEdit({ add: 'income', date })}>Add income</button>
        </>
      )}>
      <div className="sp-tools">
        <label className="sp-search">
          <Icon name="search" />
          <input type="search" value={query} placeholder={`Search ${name}`} aria-label={`Search ${name}'s transactions`} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {focused && (
          <button type="button" className="sp-chip" style={{ '--c': catColor(focused.category.color) } as CSSProperties} onClick={() => set(null)}
            title="Show every group">
            <span className="truncate">{sub ?? focused.category.name}</span><Icon name="close" />
          </button>
        )}
        {!focused && sub && (
          <button type="button" className="sp-chip" onClick={() => onNarrow(null)} title="Show everything"><span className="truncate">{sub}</span><Icon name="close" /></button>
        )}
        <Segmented label="Which transactions" value={show} onChange={setShow}
          options={[{ value: 'all', label: 'All' }, { value: 'out', label: 'Spending' }, { value: 'in', label: 'Income' }, { value: 'off', label: 'Left out' }]} />
      </div>
      {review > 0 && (
        <button type="button" className="sp-notice" onClick={() => go('review')}>
          <Icon name="checklist" />
          <span><strong>{plural(review, 'transaction')}</strong> {review === 1 ? 'is' : 'are'} waiting for a category.</span>
          <span className="sp-notice__go">Review {review === 1 ? 'it' : 'them'}</span>
        </button>
      )}
      <motion.div key={m.month.key} layoutScroll className="sp-scroll">
        {count === 0 ? (
          <p className="empty sp-none">
            {query.trim() ? `Nothing in ${name} matches “${query.trim()}”.`
              : show === 'off' ? `Nothing is left out of ${name}.`
              : focused ? `Nothing in ${sub ?? focused.category.name} here.`
              : narrow === '' ? 'Every purchase has a category.'
              : show === 'in' ? `No income has arrived in ${name} yet.`
              : `Nothing in ${name} yet.`}
            {filtered && !(show === 'off' && !query.trim() && !focused) && (
              <button type="button" className="btn btn--small" onClick={() => { setQuery(''); setShow('all'); set(null); onNarrow(null); }}>Show all of {name}</button>
            )}
          </p>
        ) : (
          <AnimatePresence mode="popLayout">
            {days.flatMap((day) => [
              <motion.div key={day.key} layout="position" className="sp-day"
                initial={still ? false : { opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={arrive(wait(day.date.day))}>
                <span className="title">{relativeDate(day.date, m.today)}</span>
                {show !== 'off' && <span className={cx('num small', day.net > 0.005 ? 'pos' : 'muted')}>{day.net > 0.005 ? '+' : day.net < -0.005 ? '−' : ''}{money(Math.abs(day.net))}</span>}
              </motion.div>,
              ...day.items.map((t) => (
                <Row key={t.id} t={t} seen={describe(t, real)} place={places.get(t.id)} most={most} off={show === 'off'} still={!!still}
                  delay={wait(t.date.day)} onEdit={onEdit} onHot={onHot} />
              )),
            ])}
          </AnimatePresence>
        )}
      </motion.div>
    </Panel>
  );
});

/**
 * One transaction. Its block is the purchase to scale against the month's largest; under the pointer the
 * block gives way to the purchase's place in its budget group: what the group had spent before it, the
 * purchase itself, and the group's budget line.
 */
const Row = memo(function Row({ t, seen, place, most, off, still, delay, onEdit, onHot, ref }: {
  t: Transaction;
  seen: Described;
  place: Place | undefined;
  most: number;
  off: boolean;
  still: boolean;
  /** Seconds until the stage's sweep reaches its day. */
  delay: number;
  onEdit: (editing: Editing) => void;
  onHot: (hot: Hot | null) => void;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const credited = t.creditAmount ?? 0;
  const out = t.excluded === true;
  const scale = place ? Math.max(place.budget, place.spent, place.before + place.amount, 1) : 1;
  const of = place ? (place.budget > 0.5 ? place.budget : place.spent) : 0;
  return (
    <motion.button ref={ref} type="button" layout="position" className={cx('sp-tx', (off || out) && 'sp-tx--off')} style={{ '--c': seen.color, '--wait': `${delay.toFixed(2)}s` } as CSSProperties}
      initial={still ? false : { opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.14 } }}
      transition={arrive(delay)}
      onClick={() => onEdit({ transaction: t })}
      onPointerEnter={() => seen.group && onHot({ group: seen.group.id, sub: t.categoryId ?? '' })} onPointerLeave={() => onHot(null)}>
      <Badge icon={seen.icon} tone={seen.color} solid size="2rem" />
      <span className="sp-tx__text">
        <span className="sp-tx__payee truncate">{t.payee || seen.group?.name || 'Transaction'}</span>
        <span className="sp-tx__what">
          <span className="truncate">{seen.what}</span>
          {t.needsReview && <Pill tone="var(--warn)">To review</Pill>}
          {t.pending === true && <Pill>Pending</Pill>}
        </span>
      </span>
      <span className="sp-tx__scale" aria-hidden="true">
        {place && !off && (
          <>
            <span className="sp-tx__bar" style={{ width: pct(place.amount / most) }} />
            <span className="sp-tx__place">
              <span className="sp-tx__share tiny num">{of > 0.5 ? `${share(place.amount / of)} of ${place.name}` : ''}</span>
              <span className="sp-tx__track">
                <span className="sp-tx__spent" style={{ width: pct(place.spent / scale) }} />
                <span className="sp-tx__here" style={{ left: pct(place.before / scale), width: pct(place.amount / scale) }} />
                {place.budget > 0.5 && <span className="sp-tx__limit" style={{ left: pct(place.budget / scale) }} />}
              </span>
            </span>
          </>
        )}
      </span>
      <span className="sp-tx__amount num">
        <span className={cx(seen.moneyIn && !out && !off && 'pos', seen.refund && 'pos')}>{t.kind === 'income' ? '+' : ''}{money(t.amount)}</span>
        {credited > 0.005 && <span className="tiny muted">{money(credited)} credited</span>}
      </span>
    </motion.button>
  );
});
