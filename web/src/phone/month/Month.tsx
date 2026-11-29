import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { catColor, deposits, forecastByDay, groupPace, monthName, monthTitle, paceSeries, shortDate, type MonthModel } from '../../app/month.ts';
import { TransactionEditor, type Editing } from '../../app/spending/TransactionEditor.tsx';
import { BudgetMath, LocalDate, type CategoryMonth, type Transaction } from '../../core/index.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import type { Step } from '../gestures.ts';
import { AreaKey, Fact, Facts, Head, Line, Press, Rail, railTo, Scale, Sheet, SheetBody } from '../kit.tsx';
import { Layers, type LayerReading } from './Layers.tsx';
import './month.css.js';

/** What a press and hold asked to see more of. */
type Peek = { kind: 'group'; id: string } | { kind: 'purchase'; id: string } | { kind: 'day'; day: number };

/**
 * A month in the hand, filling the first screen: the head with what's left (and the month's other figures,
 * for reading), the month to scale under the thumb, and the budget groups along the bottom as the key to
 * its colors. Moving the thumb across the chart turns the head's figure into what was left that day; a
 * group's key stacks the chart around it; a press and hold on a group, a purchase or a day opens more.
 * Used by the Overview, and made for Spending.
 */
export function Month({ m, step, onNow }: {
  m: MonthModel;
  /** Steps to the month before or after: the arrows by the month's name, and a swipe across the head. */
  step?: Step;
  /** Shown when the month isn't the current one: goes back to it. */
  onNow?: () => void;
}) {
  const { group, toggle, set } = useFocus();
  const [reading, setReading] = useState<LayerReading | null>(null);
  const [peek, setPeek] = useState<Peek | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const keys = useRef<HTMLDivElement>(null);
  const series = useMemo(() => paceSeries(m), [m]);
  const layers = useMemo(() => deposits(m), [m]);
  const ahead = useMemo(() => forecastByDay(m, series), [m, series]);
  const dayLabel = useCallback((d: number) => shortDate(m.month.first.adding({ days: d - 1 })), [m.month]);
  const pick = useCallback((id: string | null) => (id ? toggle(id) : set(null)), [toggle, set]);
  const hold = useCallback((at: { day: number; purchase?: { id: string } }) => setPeek(at.purchase ? { kind: 'purchase', id: at.purchase.id } : { kind: 'day', day: at.day }), []);

  // A link can open the page already stacked around a group: /?focus=Technology
  useEffect(() => {
    const wanted = new URLSearchParams(location.search).get('focus')?.toLowerCase();
    const row = wanted ? m.rows.find((r) => r.category.name.toLowerCase() === wanted) : undefined;
    if (row) set(row.id);
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The group the month is stacked around is brought into view among the keys; a new month starts the keys
  // from their beginning (where "This month" is, when it's another month).
  useEffect(() => {
    if (group) railTo(keys.current, keys.current?.querySelector('.ph-gkey--on'));
    else keys.current?.scrollTo({ left: 0 });
  }, [group, m.month.key]);

  const focused = group ? m.rows.find((r) => r.id === group) : undefined;
  // The pace the chart draws: the month's, or the focused group's own (when its spending usually lands).
  const own = useMemo(() => (focused ? groupPace(m, focused) : undefined), [m, focused]);
  const expected = focused ? own?.expected : series.plan.length === series.days + 1 ? series.plan : undefined;
  const forecast = focused ? own?.forecast : ahead;
  const over = series.last >= series.days; // the month has ended
  const ceiling = focused ? focused.budget : m.summary.budgeted;
  const spent = reading ? reading.spent : focused ? focused.spent : m.summary.spent;
  const hasBudget = ceiling > 0.5;
  const left = ceiling - spent;
  const name = monthName(m.month);
  const word = !hasBudget ? 'spent' : left < 0 ? 'over' : over && !reading ? 'under' : 'left';
  const caption = reading
    ? `${word} ${reading.ahead ? 'by' : 'on'} ${dayLabel(reading.day)}${reading.ahead ? ', most likely' : ''}`
    : focused ? `${word} in ${focused.category.name}`
    : !hasBudget ? `spent in ${name}` : left < 0 ? `over budget in ${name}` : over ? `under budget in ${name}` : `left to spend in ${name}`;

  // The fainter line under the caption: what the thumb is on, or what the month leaves out.
  let note: ReactNode;
  if (reading?.hot) {
    note = <span className="ph-day"><i style={{ background: reading.hot.color }} /><b>{reading.hot.label}</b><span className="num">{money(reading.hot.amount)}</span><span className="truncate">{dayLabel(reading.hot.day)}, {reading.hot.detail}</span></span>;
  } else if (reading) {
    note = reading.that.length === 0 ? (reading.ahead ? '' : 'Nothing bought') : (
      <>
        {reading.that.slice(0, 2).map((d) => <span key={d.id} className="ph-day"><i style={{ background: d.color }} /><b>{d.label}</b><span className="num">{dollars(d.amount)}</span></span>)}
        {reading.that.length > 2 && <span>and {reading.that.length - 2} more</span>}
      </>
    );
  } else if (!focused && m.fixed.total > 0.5) {
    note = `Leaves out ${dollars(m.fixed.total)} to ${m.fixed.names.join(' and ')}`;
  }

  return (
    <section className="ph-month stage" aria-label={`${monthTitle(m.month)}${over ? '' : ' so far'}`}>
      <Head title={name} step={step}
        detail={series.last > 0 && !over ? `day ${series.last} of ${series.days}` : m.month.year}
        figure={{ value: hasBudget ? Math.abs(left) : spent, format: dollars, word, tone: hasBudget && left < 0 ? 'neg' : undefined }}
        caption={caption} note={note ?? ''}>
        {focused ? <GroupFacts m={m} row={focused} /> : <MonthFacts m={m} />}
      </Head>
      <div className="ph-month__chart">
        <Layers
          days={series.days} today={series.last} firstWeekday={((m.month.first.epochDay % 7) + 11) % 7}
          deposits={layers} focus={focused ? focused.id : null} ceiling={ceiling}
          expected={expected} forecast={forecast}
          dropKey={m.month.key} dayLabel={dayLabel} onRead={setReading} onPick={pick} onHold={hold}
        />
      </div>
      <Rail ref={keys} label="Budget groups" className="ph-month__groups">
        {onNow && (
          <button type="button" className="ph-gkey ph-gkey--now" onClick={onNow}>
            <Icon name="today" fill />
            This month
          </button>
        )}
        {m.rows.map((row) => (
          <GroupKey key={row.id} m={m} row={row} on={group === row.id} dim={!!focused && group !== row.id}
            onPick={pick} onPeek={(id) => setPeek({ kind: 'group', id })} />
        ))}
      </Rail>
      <MonthPeek m={m} peek={peek} dayLabel={dayLabel} focused={group} onClose={() => setPeek(null)}
        onFocus={(id) => { pick(id); setPeek(null); }} onEdit={(transaction) => setEditing({ transaction })} onAdd={(date) => setEditing({ add: 'expense', date })} />
      <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function MonthFacts({ m }: { m: MonthModel }) {
  const s = m.summary, p = m.pace;
  const daily = BudgetMath.dailyAllowance(s, m.today);
  const diff = p.projected != null ? p.projected - p.budgeted : undefined;
  const current = m.month.equals(m.today.monthKey);
  return (
    <Facts>
      <Fact label={current ? 'Spent so far' : 'Spent'} value={dollars(s.spent)} sub={`of ${dollars(s.budgeted)}`} />
      {p.projected != null && diff != null && (
        <Fact label="Headed for" value={dollars(p.projected)} tone={diff > 0.5 ? 'warn' : 'pos'} sub={`${dollars(Math.abs(diff))} ${diff > 0.5 ? 'over' : 'under'}`} />
      )}
      {current && daily != null && <Fact label="A day can take" value={dollars(daily)} sub="on budget" />}
      <Fact label="Income in" value={dollars(m.earned)} sub={`of ${dollars(m.expectedIncome)}`} />
    </Facts>
  );
}

function GroupFacts({ m, row }: { m: MonthModel; row: CategoryMonth }) {
  const pace = useMemo(() => groupPace(m, row), [m, row]);
  const budgeted = row.budget > 0.5;
  return (
    <Facts>
      <Fact label="Spent" value={dollars(row.spent)} sub={budgeted ? `of ${dollars(row.budget)}` : 'no budget'} />
      {pace.usualNow != null && pace.headed != null && <Fact label="Usually by now" value={dollars(pace.usualNow)} sub={`of ${dollars(pace.usualEnd ?? 0)}`} />}
      {pace.headed != null && (
        <Fact label="Headed for" value={dollars(pace.headed)} tone={budgeted ? (pace.headed > row.budget + 0.5 ? 'warn' : 'pos') : undefined}
          sub={budgeted ? `${dollars(Math.abs(pace.headed - row.budget))} ${pace.headed > row.budget + 0.5 ? 'over' : 'under'}` : undefined} />
      )}
    </Facts>
  );
}

/**
 * A budget group under the chart: its color (the key to the layers), what it's spent of its budget, and
 * that drawn to scale, with a notch where it usually is by today (going by when the group's spending
 * usually lands, or an even share of the month when there's no history). A touch stacks the chart around
 * it; a press and hold opens more.
 */
function GroupKey({ m, row, on, dim, onPick, onPeek }: { m: MonthModel; row: CategoryMonth; on: boolean; dim: boolean; onPick: (id: string) => void; onPeek: (id: string) => void }) {
  const f = m.pace.fraction;
  const budgeted = row.budget > 0.5;
  const over = budgeted && row.spent > row.budget + 0.5;
  const pace = useMemo(() => groupPace(m, row), [m, row]);
  return (
    <Press className={cx('ph-gkey', on && 'ph-gkey--on', dim && 'ph-gkey--dim')} style={{ '--c': catColor(row.category.color) } as CSSProperties}
      pressed={on} onTap={() => onPick(row.id)} onHold={() => onPeek(row.id)}>
      <span className="ph-gkey__name truncate">{row.category.name}</span>
      <span className="ph-gkey__spent figure num">{dollars(row.spent)}</span>
      <span className={cx('ph-gkey__of num', over && !on && 'ph-gkey__over')}>
        {!budgeted ? 'no budget' : over ? `${dollars(row.spent - row.budget)} over` : `of ${dollars(row.budget)}`}
      </span>
      {budgeted && <Scale value={row.spent} of={row.budget} headed={pace.headed} due={f > 0 && f < 1 ? pace.share ?? f : undefined} color="var(--c)" />}
    </Press>
  );
}

/** A purchase on a line: what, when, how much. Pressing it opens the editor. */
function Buy({ m, t, onEdit }: { m: MonthModel; t: Transaction; onEdit: (t: Transaction) => void }) {
  const group = m.data.group(t.categoryId);
  return (
    <button type="button" className="ph-line" onClick={() => onEdit(t)}>
      <span className="ph-line__dot" style={{ background: group ? catColor(group.color) : 'var(--ink-3)' }} />
      <span className="ph-line__label">
        <span className="truncate">{t.payee || m.data.category(t.categoryId)?.name || 'Purchase'}</span>
        <span className="ph-line__sub tiny muted truncate">{shortDate(t.date)}, {m.data.path(t.categoryId) ?? 'Unsorted'}</span>
      </span>
      <span className="ph-line__value num">{money(m.data.spending(t))}</span>
    </button>
  );
}

/**
 * The sheet a press and hold opens: a budget group (its pace, what it's made of, its purchases), one
 * purchase, or everything bought on a day. It keeps showing the last thing while it closes.
 */
function MonthPeek({ m, peek, dayLabel, focused, onClose, onFocus, onEdit, onAdd }: {
  m: MonthModel;
  peek: Peek | null;
  dayLabel: (day: number) => string;
  focused: string | null;
  onClose: () => void;
  onFocus: (id: string) => void;
  onEdit: (t: Transaction) => void;
  onAdd: (date: LocalDate) => void;
}) {
  const [shown, setShown] = useState(peek);
  if (peek && peek !== shown) setShown(peek);
  const spending = useMemo(() => m.transactions.filter((t) => m.data.isSpending(t) && m.data.spending(t) > 0.005), [m]);
  if (!shown) return null;
  const open = peek !== null;

  if (shown.kind === 'group') {
    const row = m.rows.find((r) => r.id === shown.id);
    if (!row) return null;
    const pace = groupPace(m, row);
    const budgeted = row.budget > 0.5;
    const color = catColor(row.category.color);
    const mine = spending.filter((t) => m.data.group(t.categoryId)?.id === row.id).sort((a, b) => LocalDate.compare(b.date, a.date));
    const parts = new Map<string, number>();
    for (const t of mine) parts.set(t.categoryId ?? '', (parts.get(t.categoryId ?? '') ?? 0) + m.data.spending(t));
    const f = m.pace.fraction;
    return (
      <Sheet open={open} onClose={onClose} title={row.category.name} detail={budgeted ? `${dollars(row.spent)} of ${dollars(row.budget)}` : `${dollars(row.spent)}, no budget`}>
        <SheetBody>
          {budgeted && <div className="ph-peek__scale"><Scale value={row.spent} of={row.budget} headed={pace.headed} due={f > 0 && f < 1 ? pace.share ?? f : undefined} color={color} /></div>}
          <div>
            {pace.usualNow != null && pace.headed != null && <Line label="Usually by now" value={dollars(pace.usualNow)} sub={`of ${dollars(pace.usualEnd ?? 0)} in a month`} />}
            {pace.headed != null && (
              <Line label="Headed for" value={dollars(pace.headed)} tone={budgeted ? (pace.headed > row.budget + 0.5 ? 'warn' : 'pos') : undefined}
                sub={budgeted ? `${dollars(Math.abs(pace.headed - row.budget))} ${pace.headed > row.budget + 0.5 ? 'over' : 'under'}` : undefined} />
            )}
            {[...parts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, total]) => <Line key={id} dot={color} label={m.data.category(id)?.name ?? 'Unsorted'} value={dollars(total)} />)}
          </div>
          <div className="ph-peek__actions">
            <button type="button" className="ph-btn ph-btn--primary" onClick={() => onFocus(row.id)}>
              <Icon name="layers" />{focused === row.id ? 'Show every group' : 'Stack the month around it'}
            </button>
          </div>
          {mine.length > 0 && (
            <div className="ph-buys">
              <span className="label">{mine.length === 1 ? '1 purchase' : `${mine.length} purchases`} in {monthName(m.month)}</span>
              {mine.slice(0, 40).map((t) => <Buy key={t.id} m={m} t={t} onEdit={onEdit} />)}
            </div>
          )}
          <AreaKey to="spending" onGo={onClose} />
        </SheetBody>
      </Sheet>
    );
  }

  if (shown.kind === 'purchase') {
    const t = m.transactions.find((x) => x.id === shown.id);
    if (!t) return null;
    const group = m.data.group(t.categoryId);
    return (
      <Sheet open={open} onClose={onClose} title={t.payee || 'Purchase'} detail={money(m.data.spending(t))}>
        <SheetBody>
          <div>
            <Line label="Date" value={shortDate(t.date)} />
            <Line dot={group ? catColor(group.color) : 'var(--ink-3)'} label="Category" value={m.data.path(t.categoryId) ?? 'Unsorted'} />
            {t.note ? <Line label="Note" value={t.note} /> : null}
          </div>
          <div className="ph-peek__actions">
            <button type="button" className="ph-btn" onClick={() => { onClose(); onEdit(t); }}><Icon name="edit" />Edit</button>
            {group && <button type="button" className="ph-btn ph-btn--primary" onClick={() => onFocus(group.id)}><Icon name="layers" />{focused === group.id ? 'Every group' : group.name}</button>}
          </div>
        </SheetBody>
      </Sheet>
    );
  }

  const day = m.month.first.adding({ days: shown.day - 1 });
  const that = spending.filter((t) => t.date.day === shown.day).sort((a, b) => m.data.spending(b) - m.data.spending(a));
  const total = that.reduce((n, t) => n + m.data.spending(t), 0);
  const future = LocalDate.compare(day, m.today) > 0;
  return (
    <Sheet open={open} onClose={onClose} title={dayLabel(shown.day)} detail={future ? 'still ahead' : `${dollars(total)} spent`}>
      <SheetBody>
        {that.length > 0
          ? <div className="ph-buys">{that.map((t) => <Buy key={t.id} m={m} t={t} onEdit={onEdit} />)}</div>
          : <p className="muted">{future ? 'Nothing yet.' : 'Nothing bought.'}</p>}
        {!future && (
          <div className="ph-peek__actions">
            <button type="button" className="ph-btn" onClick={() => { onClose(); onAdd(day); }}><Icon name="add" />Add a purchase</button>
          </div>
        )}
      </SheetBody>
    </Sheet>
  );
}
