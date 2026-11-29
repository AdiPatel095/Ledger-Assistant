import { memo, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { catColor, monthName, relativeDate, type MonthModel } from '../../app/month.ts';
import { describe, type Described } from '../../app/spending/describe.ts';
import { dayList, leftOut as leftOutOf, placesOf, type Narrow, type Place, type Show } from '../../app/spending/model.ts';
import type { Editing } from '../../app/spending/TransactionEditor.tsx';
import type { LedgerData, Transaction } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { still } from '../gestures.ts';
import { useFrame } from '../frame.ts';
import { AreaKey, Deck, Line, Press, Seg, Sheet, SheetBody, SwipeRow, useRows } from '../kit.tsx';

/** How many transactions the list opens with; the days that hold them are shown whole. */
const FIRST = 12;

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;
const whole = (n: number): string => String(Math.round(n));
/** Money in or out of what's listed, signed. */
const net = (n: number): string => `${n > 0.005 ? '+' : n < -0.005 ? '−' : ''}${money(Math.abs(n))}`;

/**
 * The month purchase by purchase, newest first under its day, with the search and the way to add one at
 * its top (they stand at the foot of the first screen, under the thumb). The list is a sieve: search, pick
 * a kind, or put a budget group in focus, and what doesn't belong drops out of it while the rest closes up
 * and settles; a new month's days fall in. Every purchase carries its amount to scale against the month's
 * largest. A touch opens the editor; a press and hold shows where the purchase sits in its budget group;
 * a swipe to the right leaves it out of the budget (or, among what's left out, counts it again).
 */
export const Transactions = memo(function Transactions({ m, real, narrow, onNarrow, onEdit }: {
  m: MonthModel;
  /** Everything for real: what the month leaves out is listed from here. */
  real: LedgerData;
  narrow: Narrow;
  onNarrow: (narrow: Narrow) => void;
  onEdit: (editing: Editing) => void;
}) {
  const { group, set } = useFocus();
  const save = useLedger((s) => s.save);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [all, setAll] = useState(false);
  const [peek, setPeek] = useState<string | null>(null);
  const { undo } = useFrame();
  const focused = group ? m.rows.find((r) => r.id === group) : undefined;
  const name = monthName(m.month);
  const current = m.month.equals(m.today.monthKey);

  const leftOut = useMemo(() => leftOutOf(m, real), [m, real]);
  const { places, most } = useMemo(() => placesOf(m), [m]);
  const days = useMemo(() => dayList(m, real, { leftOut, show, query, focused, narrow }), [m, real, leftOut, show, query, focused, narrow]);

  const count = days.reduce((n, d) => n + d.items.length, 0);
  const total = days.reduce((n, d) => n + d.net, 0);
  const review = useMemo(() => real.transactions.reduce((n, t) => n + (t.needsReview ? 1 : 0), 0), [real]);
  const sub = narrow === '' ? 'No category' : narrow ? real.category(narrow)?.name : undefined;
  const searching = !!query.trim();
  const filtered = searching || show !== 'all' || !!focused || narrow !== null;
  const date = current ? undefined : m.month.last;

  // The list opens with the latest days; a search or a filter looks through the whole month.
  let shown = days, earlier = 0;
  if (!all && !filtered) {
    let n = 0;
    const cut = days.findIndex((d) => (n += d.items.length) >= FIRST);
    if (cut >= 0 && cut < days.length - 1) {
      shown = days.slice(0, cut + 1);
      earlier = count - n;
    }
  }
  useEffect(() => setAll(false), [m.month.key]);

  const rows = useRows<HTMLDivElement>(shown.map((d) => `${d.key}:${d.items.map((t) => t.id).join(',')}`).join('|'), { pour: true });

  // What a swipe just did can be taken back for a few seconds (the frame's undo bar).
  const leaveOut = (t: Transaction) => {
    save(t.copy({ excluded: true }));
    undo(`Left out ${t.payee || 'a purchase'}`, () => save(t));
  };
  const countAgain = (t: Transaction) => {
    save(t.copy({ excluded: undefined }));
    undo(`Counting ${t.payee || 'a purchase'} again`, () => save(t));
  };
  /** What a swipe does to a transaction, when it does anything. */
  const swipe = (t: Transaction): { label: string; icon: string; act: () => void } | undefined => {
    if (show === 'off') return t.excluded === true && real.isSpending(t.copy({ excluded: undefined })) ? { label: 'Count it', icon: 'visibility', act: () => countAgain(t) } : undefined;
    return m.data.isSpending(t) ? { label: 'Leave out', icon: 'visibility_off', act: () => leaveOut(t) } : undefined;
  };
  /** Shows only one subcategory's purchases. */
  const only = (t: Transaction) => {
    const at = real.group(t.categoryId);
    if (!at || !t.categoryId || !m.rows.some((r) => r.id === at.id)) return;
    set(at.id);
    onNarrow(t.categoryId === at.id ? null : t.categoryId);
    setQuery('');
    setShow('all');
  };

  return (
    <Deck className="ph-sp-list">
      <h2 className="ph-sp-vh">Transactions</h2>
      <div className="ph-sp-tools">
        <label className="ph-sp-search">
          <Icon name="search" />
          <input type="search" enterKeyHint="search" value={query} placeholder={`Search ${name}`} aria-label={`Search ${name}'s transactions`}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={(e) => e.currentTarget.closest('.ph-sp-list')?.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' })} />
          {query && <button type="button" className="ph-sp-search__clear" onClick={() => setQuery('')} aria-label="Clear the search"><Icon name="close" /></button>}
        </label>
        <button type="button" className="ph-iconbtn ph-iconbtn--primary" onClick={() => onEdit({ add: show === 'in' ? 'income' : 'expense', date })}
          aria-label={show === 'in' ? 'Add income' : 'Add a purchase'}>
          <Icon name="add" />
        </button>
      </div>
      <Seg label="Which transactions" value={show} onChange={setShow}
        options={[{ value: 'all', label: 'All' }, { value: 'out', label: 'Spending' }, { value: 'in', label: 'Income' }, { value: 'off', label: 'Left out' }]} />
      {(focused || sub) && (
        <div className="ph-sp-chips">
          {focused && (
            <button type="button" className="ph-chip ph-sp-chip" onClick={() => set(null)} aria-label={`Show every group, not only ${focused.category.name}`}>
              <i style={{ background: catColor(focused.category.color) }} /><span className="truncate">{focused.category.name}</span><Icon name="close" />
            </button>
          )}
          {sub && (
            <button type="button" className="ph-chip ph-sp-chip" onClick={() => onNarrow(null)} aria-label={`Show more than ${sub}`}>
              <span className="truncate">{sub}</span><Icon name="close" />
            </button>
          )}
        </div>
      )}
      <div className="ph-sp-count">
        <span className="small muted truncate">
          <Rolling value={count} format={whole} />
          {show === 'off' ? ` left out of ${name}` : `${filtered ? ` of ${m.transactions.length}` : ''} in ${sub ?? focused?.category.name ?? name}${!filtered && leftOut.length ? `, ${leftOut.length} left out` : ''}`}
        </span>
        {show !== 'off' && count > 0 && <span className={cx('ph-sp-count__net figure', total > 0.005 && 'pos')}><Rolling value={total} format={net} /></span>}
      </div>
      {review > 0 && !filtered && <AreaKey to="review" detail={review} />}

      <div ref={rows} className="ph-sp-days">
        {shown.flatMap((day) => [
          <div key={day.key} data-row={`day ${day.key}`} className="ph-sp-day">
            <span className="title">{relativeDate(day.date, m.today)}</span>
            {show !== 'off' && <span className={cx('num small', day.net > 0.005 ? 'pos' : 'muted')}>{net(day.net)}</span>}
          </div>,
          ...day.items.map((t) => {
            const act = swipe(t);
            const row = <Row t={t} seen={describe(t, real)} place={places.get(t.id)} most={most} off={show === 'off'} onEdit={onEdit} onPeek={setPeek} />;
            return (
              <div key={t.id} data-row={t.id} className="ph-sp-item">
                {act ? <SwipeRow label={act.label} icon={act.icon} onCommit={act.act}>{row}</SwipeRow> : row}
              </div>
            );
          }),
        ])}
      </div>

      {count === 0 && (
        <div className="ph-sp-none">
          <p>
            {searching ? `Nothing in ${name} matches “${query.trim()}”.`
              : show === 'off' ? `Nothing is left out of ${name}.`
              : focused ? `Nothing in ${sub ?? focused.category.name} here.`
              : narrow === '' ? 'Every purchase has a category.'
              : show === 'in' ? `No income has arrived in ${name} yet.`
              : `Nothing in ${name} yet.`}
          </p>
          {filtered && !(show === 'off' && !searching && !focused) && (
            <button type="button" className="ph-btn" onClick={() => { setQuery(''); setShow('all'); set(null); onNarrow(null); }}>Show all of {name}</button>
          )}
        </div>
      )}
      {earlier > 0 && (
        <button type="button" className="ph-btn ph-btn--wide" onClick={() => setAll(true)}>
          <Icon name="expand_more" />{earlier} earlier in {name}
        </button>
      )}
      <Filed m={m} real={real} id={peek} places={places} onClose={() => setPeek(null)} onEdit={onEdit} onOnly={only}
        onToggle={(t) => (t.excluded === true ? countAgain(t) : leaveOut(t))} />
    </Deck>
  );
});

/**
 * One transaction: its budget group's color, what and where, the amount, and under it the amount to scale
 * against the month's largest purchase.
 */
const Row = memo(function Row({ t, seen, place, most, off, onEdit, onPeek }: {
  t: Transaction;
  seen: Described;
  place: Place | undefined;
  most: number;
  /** In the list of what the month leaves out. */
  off: boolean;
  onEdit: (editing: Editing) => void;
  onPeek: (id: string) => void;
}) {
  const credited = t.creditAmount ?? 0;
  const out = off || t.excluded === true;
  return (
    <Press className={cx('ph-sp-tx', out && 'ph-sp-tx--off')} style={{ '--c': seen.color } as CSSProperties}
      onTap={() => onEdit({ transaction: t })} onHold={() => onPeek(t.id)}>
      <span className="ph-sp-tx__tile"><Icon name={seen.icon} fill /></span>
      <span className="ph-sp-tx__text">
        <span className="ph-sp-tx__payee truncate">{t.payee || seen.group?.name || 'Transaction'}</span>
        <span className="ph-sp-tx__what small muted">
          <span className="truncate">{seen.what}</span>
          {t.needsReview && <span className="ph-sp-tag warn">To review</span>}
          {t.pending === true && <span className="ph-sp-tag">Pending</span>}
        </span>
      </span>
      <span className="ph-sp-tx__amount num">
        <span className={cx((seen.moneyIn && !out) || seen.refund ? 'pos' : undefined)}>{t.kind === 'income' ? '+' : ''}{money(t.amount)}</span>
        {credited > 0.005 && <span className="tiny muted">{money(credited)} credited</span>}
      </span>
      {place && !off && <span className="ph-sp-tx__scale" aria-hidden="true"><span style={{ width: pct(place.amount / most) }} /></span>}
    </Press>
  );
});

/**
 * The sheet a press and hold opens: where the purchase is filed, and where it sits in its budget group's
 * month (what the group had spent before it, the purchase itself, and the group's budget as the line). It
 * keeps showing the last purchase while it closes.
 */
function Filed({ m, real, id, places, onClose, onEdit, onOnly, onToggle }: {
  m: MonthModel;
  real: LedgerData;
  id: string | null;
  places: Map<string, Place>;
  onClose: () => void;
  onEdit: (editing: Editing) => void;
  onOnly: (t: Transaction) => void;
  onToggle: (t: Transaction) => void;
}) {
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  const t = shown ? real.transactions.find((x) => x.id === shown) : undefined;
  if (!t) return null;
  const seen = describe(t, real);
  const place = places.get(t.id);
  const scale = place ? Math.max(place.budget, place.spent, place.before + place.amount, 1) : 1;
  const of = place ? (place.budget > 0.5 ? place.budget : place.spent) : 0;
  const credited = t.creditAmount ?? 0;
  const leaf = real.category(t.categoryId);
  const spending = real.isSpending(t.copy({ excluded: undefined }));
  const narrows = !!seen.group && !!leaf && leaf.id !== seen.group.id && m.rows.some((r) => r.id === seen.group?.id);
  return (
    <Sheet open={id !== null} onClose={onClose} title={t.payee || seen.group?.name || 'Transaction'} detail={`${t.kind === 'income' ? '+' : ''}${money(t.amount)}`}>
      <SheetBody>
        <p className="ph-sp-filed"><i style={{ background: seen.color }} /><span>{seen.what}</span></p>
        {place && (
          <div className="ph-sp-place" style={{ '--c': seen.color } as CSSProperties} aria-hidden="true">
            <span className="ph-sp-place__spent" style={{ width: pct(place.spent / scale) }} />
            <span className="ph-sp-place__here" style={{ left: pct(place.before / scale), width: pct(place.amount / scale) }} />
            {place.budget > 0.5 && <span className="ph-sp-place__line" style={{ left: pct(place.budget / scale) }} />}
          </div>
        )}
        <div>
          {place && of > 0.5 && (
            <Line label={place.budget > 0.5 ? `Share of ${place.name}'s budget` : `Share of ${place.name}`} value={share(place.amount / of)}
              sub={place.budget > 0.5 ? `${dollars(place.spent)} of ${dollars(place.budget)} spent` : `${dollars(place.spent)} spent, no budget`} />
          )}
          {place && <Line label={`${place.name} before it`} value={dollars(place.before)} />}
          <Line label="Date" value={relativeDate(t.date, m.today)} />
          {credited > 0.005 && <Line label="Card credit" value={money(credited)} sub={`counts as ${money(t.netAmount)}`} />}
          {t.needsReview && <Line label="Category" value="To review" tone="warn" />}
          {t.pending === true && <Line label="At the bank" value="Pending" />}
          {t.excluded === true && <Line label="Budget" value="Left out" />}
        </div>
        {(t.account || t.note) && (
          <dl className="ph-sp-facts">
            {t.account && <div><dt className="label">Account</dt><dd>{t.account}</dd></div>}
            {t.note && <div><dt className="label">Note</dt><dd>{t.note}</dd></div>}
          </dl>
        )}
        <div className="ph-sp-acts">
          <button type="button" className="ph-btn ph-btn--primary" onClick={() => { onClose(); onEdit({ transaction: t }); }}><Icon name="edit" />Edit</button>
          {spending && (
            <button type="button" className="ph-btn" onClick={() => { onClose(); onToggle(t); }}>
              <Icon name={t.excluded === true ? 'visibility' : 'visibility_off'} />{t.excluded === true ? 'Count it' : 'Leave out'}
            </button>
          )}
        </div>
        {narrows && leaf && t.excluded !== true && (
          <button type="button" className="ph-btn ph-btn--wide" onClick={() => { onClose(); onOnly(t); }}><Icon name="filter_list" />Only {leaf.name}</button>
        )}
      </SheetBody>
    </Sheet>
  );
}
