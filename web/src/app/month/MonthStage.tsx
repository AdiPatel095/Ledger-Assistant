import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from '@ledger/view';
import { Strata, type Reading } from '../../charts/strata.tsx';
import { BudgetMath, type CategoryMonth } from '../../core/index.ts';
import { dollars } from '../../ui/format.ts';
import { cx, Icon, Meter, Rolling } from '../../ui/kit.tsx';
import { useFocus } from '../focus.ts';
import { catColor, deposits, forecastByDay, groupPace, monthName, monthTitle, paceSeries, shortDate, type MonthModel } from '../month.ts';
import './month.css.js';

/**
 * A month on the stage: every purchase as a layer under the budget line, the figure for what's left, and
 * the budget groups along the bottom. Pick a group and the chart re-stacks around it; move across the chart
 * and the figures follow the day under the pointer. `side` sits beside the chart on a wide window. Used by
 * the Overview and by Spending.
 */
export function MonthStage({ m, onNow, onStep, side }: {
  m: MonthModel;
  /** Shown when the month isn't the current one: goes back to it. */
  onNow?: () => void;
  /** Steps to the month before (-1) or after (1); the arrows show when it's given. */
  onStep?: (by: -1 | 1) => void;
  side?: ReactNode;
}) {
  const { group, toggle, set } = useFocus();
  const [reading, setReading] = useState<Reading | null>(null);
  const light = useRef<HTMLSpanElement>(null);
  const series = useMemo(() => paceSeries(m), [m]);
  const layers = useMemo(() => deposits(m), [m]);
  const ahead = useMemo(() => forecastByDay(m, series), [m, series]);
  const dayLabel = useCallback((d: number) => shortDate(m.month.first.adding({ days: d - 1 })), [m.month]);
  const pick = useCallback((id: string) => toggle(id), [toggle]);

  // A link can open the page already stacked around a group: /?focus=Technology
  useEffect(() => {
    const wanted = new URLSearchParams(location.search).get('focus')?.toLowerCase();
    const row = wanted ? m.rows.find((r) => r.category.name.toLowerCase() === wanted) : undefined;
    if (row) set(row.id);
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
  const value = hasBudget ? Math.abs(left) : spent;
  const word = !hasBudget ? 'spent' : left < 0 ? 'over' : over && !reading ? 'under' : 'left';
  const caption = reading
    ? `${word} ${reading.ahead ? 'by' : 'on'} ${dayLabel(reading.day)}${reading.ahead ? ', most likely' : ''}`
    : focused ? `${word} in ${focused.category.name}`
    : !hasBudget ? `spent in ${name}` : left < 0 ? `over budget in ${name}` : over ? `under budget in ${name}` : `left to spend in ${name}`;
  const text = dollars(value);

  // A soft light follows the pointer across the stage.
  function shine(e: PointerEvent<HTMLElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (light.current) light.current.style.transform = `translate(${e.clientX - box.left}px, ${e.clientY - box.top}px)`;
  }

  return (
    <section className="month stage" onPointerMove={shine} aria-label={`${monthTitle(m.month)}${over ? '' : ' so far'}`}>
      <span ref={light} className="month__light" aria-hidden="true" />
      <div className="month__aside">
        <div className="month__when">
          {onStep && <button type="button" className="iconbtn" onClick={() => onStep(-1)} aria-label="The month before"><Icon name="chevron_left" /></button>}
          <h1 className="title month__name">{name}</h1>
          {onStep && <button type="button" className="iconbtn" onClick={() => onStep(1)} aria-label="The month after" disabled={!m.month.isBefore(m.today.monthKey)}><Icon name="chevron_right" /></button>}
          <span className="label">{series.last > 0 && !over ? `day ${series.last} of ${series.days}` : m.month.year}</span>
          {onNow && <button type="button" className="btn btn--small month__now" onClick={onNow}><Icon name="today" />This month</button>}
        </div>
        <div className="month__lead">
          <div className={cx('display month__figure', hasBudget && left < 0 && 'neg')} style={{ fontSize: `min(4.75rem, ${(100 / (text.length * 0.72)).toFixed(1)}cqi)` }}>
            <Rolling value={value} format={dollars} />
          </div>
          <p className="month__caption">{caption}</p>
        </div>
        {focused ? <GroupFacts m={m} row={focused} onClear={() => set(null)} /> : <MonthFacts m={m} />}
        {!focused && m.fixed.total > 0.5 && (
          <p className="tiny faint">Leaves out {dollars(m.fixed.total)} to {m.fixed.names.join(' and ')}.</p>
        )}
      </div>
      <div className="month__chart">
        <Strata
          days={series.days} today={series.last} firstWeekday={((m.month.first.epochDay % 7) + 11) % 7}
          deposits={layers} focus={focused ? focused.id : null} ceiling={ceiling}
          expected={expected} forecast={forecast}
          sweepKey={m.month.key} dayLabel={dayLabel} onRead={setReading} onPick={pick}
        />
      </div>
      <div className="month__rail" role="group" aria-label="Budget groups">
        {m.rows.map((row) => <GroupKey key={row.id} m={m} row={row} on={group === row.id} dim={!!focused && group !== row.id} onPick={pick} />)}
      </div>
      {side && <div className="month__side">{side}</div>}
    </section>
  );
}

function Fact({ label, children, tone }: { label: string; children: ReactNode; tone?: 'pos' | 'neg' | 'warn' }) {
  return (
    <div className="fact">
      <dt className="label">{label}</dt>
      <dd className={cx('fact__value num', tone)}>{children}</dd>
    </div>
  );
}

function MonthFacts({ m }: { m: MonthModel }) {
  const s = m.summary, p = m.pace;
  const daily = BudgetMath.dailyAllowance(s, m.today);
  const diff = p.projected != null ? p.projected - p.budgeted : undefined;
  const current = m.month.equals(m.today.monthKey);
  return (
    <dl className="facts">
      <Fact label={current ? 'Spent so far' : 'Spent'}><strong>{dollars(s.spent)}</strong> of {dollars(s.budgeted)}</Fact>
      {p.projected != null && diff != null && (
        <Fact label={p.usesHistory ? 'Headed for, as months usually go' : 'Headed for'} tone={diff > 0.5 ? 'warn' : 'pos'}>
          <strong>{dollars(p.projected)}</strong>, {dollars(Math.abs(diff))} {diff > 0.5 ? 'over' : 'under'}
        </Fact>
      )}
      {current && daily != null && <Fact label="A day can take"><strong>{dollars(daily)}</strong> and stay on budget</Fact>}
      <Fact label="Income arrived"><strong>{dollars(m.earned)}</strong> of {dollars(m.expectedIncome)}</Fact>
    </dl>
  );
}

function GroupFacts({ m, row, onClear }: { m: MonthModel; row: CategoryMonth; onClear: () => void }) {
  const pace = useMemo(() => groupPace(m, row), [m, row]);
  const top = useMemo(() => {
    const by = new Map<string, number>();
    for (const t of m.transactions) {
      if (!m.data.isSpending(t) || m.data.group(t.categoryId)?.id !== row.id) continue;
      by.set(t.categoryId ?? '', (by.get(t.categoryId ?? '') ?? 0) + m.data.spending(t));
    }
    return [...by].sort((a, b) => b[1] - a[1]).slice(0, 3);
  }, [m, row.id]);
  return (
    <dl className="facts">
      <Fact label="Spent"><strong>{dollars(row.spent)}</strong>{row.budget > 0.5 ? ` of ${dollars(row.budget)}` : ', no budget set'}</Fact>
      {pace.usualNow != null && pace.headed != null && <Fact label="Usually by now"><strong>{dollars(pace.usualNow)}</strong> of {dollars(pace.usualEnd ?? 0)} in a month</Fact>}
      {pace.headed != null && (
        <Fact label="Headed for, as it usually goes" tone={row.budget > 0.5 ? (pace.headed > row.budget + 0.5 ? 'warn' : 'pos') : undefined}>
          <strong>{dollars(pace.headed)}</strong>{row.budget > 0.5 ? `, ${dollars(Math.abs(pace.headed - row.budget))} ${pace.headed > row.budget + 0.5 ? 'over' : 'under'}` : ''}
        </Fact>
      )}
      {top.map(([id, total]) => <Fact key={id} label={m.data.category(id)?.name ?? 'Unsorted'}><strong>{dollars(total)}</strong></Fact>)}
      <div className="fact fact--action">
        <button type="button" className="btn btn--small" onClick={onClear}><Icon name="layers" />Show every group</button>
      </div>
    </dl>
  );
}

/**
 * A budget group under the chart: its color (the key to the layers), what it's spent, and its budget. The
 * tick on its bar is where the budget expects it by today, going by when the group's spending usually lands
 * (a loan paid on the 5th and 10th is expected to be nearly all in by the 11th), or an even share of the
 * month when there's no history to go by.
 */
function GroupKey({ m, row, on, dim, onPick }: { m: MonthModel; row: CategoryMonth; on: boolean; dim: boolean; onPick: (id: string) => void }) {
  const f = m.pace.fraction;
  const budgeted = row.budget > 0.5;
  const over = budgeted && row.spent > row.budget + 0.5;
  const mid = f > 0 && f < 1;
  const pace = useMemo(() => groupPace(m, row), [m, row]);
  const due = pace.share ?? f;
  return (
    <button type="button" className={cx('gkey', on && 'gkey--on', dim && 'gkey--dim')} style={{ '--c': catColor(row.category.color) } as CSSProperties}
      aria-pressed={on} onClick={() => onPick(row.id)}>
      <span className="gkey__name truncate">{row.category.name}</span>
      <span className="gkey__spent figure num">{dollars(row.spent)}</span>
      <span className={cx('gkey__of small num', over && 'gkey__over')}>
        {!budgeted ? 'no budget' : over ? `${dollars(row.spent - row.budget)} over ${dollars(row.budget)}` : `of ${dollars(row.budget)}`}
      </span>
      {budgeted && <Meter value={row.spent / row.budget} tick={mid ? due : undefined} tone={over ? 'var(--flare)' : 'var(--c)'} />}
      {mid && pace.usualNow != null && <span className="gkey__usual tiny num">usually {dollars(pace.usualNow)} by now</span>}
    </button>
  );
}
