import { memo, useEffect, useMemo, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { MonthKey, type LedgerData } from '../../core/index.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx, Icon, Panel } from '../../ui/kit.tsx';
import { useFocus } from '../focus.ts';
import { monthModel, monthName, monthTitle, type MonthModel } from '../month.ts';
import { yearChart, yearTable } from './model.ts';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;
/** 1,234 for a cell of the table: whole dollars, nothing when there is nothing. */
const cell = (n: number): string => (Math.abs(n) < 0.5 ? '' : `${n < 0 ? '−' : ''}${Math.round(Math.abs(n)).toLocaleString('en-US')}`);

/**
 * A calendar year, January to December: each month as a stack to scale under its budget line, and under
 * the stacks the same months as a table of budget groups with totals. Pick a group and the stacks become
 * that group's own history, built from its subcategories against its budget. A month's name (or its stack)
 * puts that month on the stage; a cell does that and picks its group.
 */
export const YearView = memo(function YearView({ current, now, staged, onMonth, hot }: {
  current: LedgerData;
  /** The month in progress: where its spending is headed caps this month's stack in hatching. */
  now: MonthModel;
  staged: MonthKey;
  onMonth: (month: MonthKey) => void;
  /** The budget group of the transaction under the pointer in the list. */
  hot: string | null;
}) {
  const { group, toggle, set } = useFocus();
  const [year, setYear] = useState(staged.year);
  const [at, setAt] = useState<{ col: number; row?: string } | null>(null);
  useEffect(() => setYear(staged.year), [staged.year]);
  const thisMonth = now.today.monthKey;
  const y = useMemo(() => monthModel(current, new MonthKey(year, 12)), [current, year]);

  const table = useMemo(() => yearTable(y, thisMonth), [y, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const focused = group ? table.lines.find((l) => l.id === group) : undefined;

  // The stacks: every group, or the focused group's subcategories.
  const chart = useMemo(() => yearChart(table, focused, y, year, now, thisMonth), [table, focused, y, year, now, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const { months, gone, lines } = table;
  const stagedCol = staged.year === year ? staged.month - 1 : -1;
  const pick = (i: number, row?: string) => {
    if (!gone[i]) return;
    if (row) set(row);
    onMonth(months[i].month);
  };
  const over = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const col = Math.min(11, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * 12)));
    if (at?.col !== col || at.row) setAt({ col });
  };

  const hovered = at?.row ? lines.find((l) => l.id === at.row) : undefined;
  const what = focused?.name ?? 'Spending';
  const average = table.elapsed ? (focused ? focused.total : table.spent) / table.elapsed : 0;
  const detail = at
    ? hovered
      ? `${hovered.name}, ${monthName(months[at.col].month)}: ${dollars(hovered.cells[at.col].spent)}${hovered.cells[at.col].budget > 0.5 ? ` of ${dollars(hovered.cells[at.col].budget)}` : ''}`
      : `${what}, ${monthName(months[at.col].month)}: ${gone[at.col] ? dollars(chart.spent[at.col]) : 'still ahead'}${chart.budget[at.col] > 0.5 ? `${gone[at.col] ? ' of' : ', budget'} ${dollars(chart.budget[at.col])}` : ''}`
    : `${what}: ${dollars(focused ? focused.total : table.spent)}${year === thisMonth.year ? ' so far' : ''}, ${dollars(average)} a month`;

  return (
    <Panel title={`${year} by month`} detail={detail} scroll className="sp-year"
      action={(
        <>
          {year !== thisMonth.year && <button type="button" className="btn btn--small" onClick={() => setYear(thisMonth.year)}>This year</button>}
          <button type="button" className="iconbtn" onClick={() => setYear(year - 1)} aria-label="The year before"><Icon name="chevron_left" /></button>
          <button type="button" className="iconbtn" onClick={() => setYear(year + 1)} aria-label="The year after" disabled={year >= thisMonth.year}><Icon name="chevron_right" /></button>
        </>
      )}>
      <div className={cx('sp-yr', !!hot && !focused && 'sp-yr--hot')} onPointerLeave={() => setAt(null)}>
        {/* The stacks: one per month, to scale, under the budget line. */}
        <div className="sp-yr__scale" aria-hidden="true">
          {chart.ticks.map((t) => <span key={t} style={{ bottom: pct(t / chart.top) }}>{compact(t)}</span>)}
        </div>
        <div key={`${year}-${focused?.id ?? ''}`} className="sp-yr__plot" onPointerMove={over} onClick={() => at && pick(at.col)}
          role="img" aria-label={`${what} by month in ${year}, stacked${chart.hasBudget ? ' under the budget line' : ''}`}>
          {chart.ticks.map((t) => <span key={t} className="sp-yr__grid" style={{ bottom: pct(t / chart.top) }} />)}
          {chart.stacks.map((stack, i) => (
            <div key={i} className={cx('sp-yr__col', at?.col === i && 'sp-yr__col--at', stagedCol === i && 'sp-yr__col--on', !gone[i] && 'sp-yr__col--ahead')}>
              <div className="sp-yr__stack">
                {stack.map((p, n) => p.value > 0.5 && (
                  <span key={p.key} className={cx('sp-yr__piece', hot === p.key && 'sp-yr__piece--hot')}
                    style={{ height: pct(p.value / chart.top), background: p.color, '--m': i, '--s': n } as CSSProperties} />
                ))}
                {chart.headed?.col === i && (
                  <span className="sp-yr__headed" style={{ height: pct((chart.headed.value - chart.spent[i]) / chart.top) }}
                    title={`Headed for ${dollars(chart.headed.value)} by the end of ${monthName(months[i].month)}`} />
                )}
              </div>
            </div>
          ))}
          {chart.hasBudget && (
            <svg className="sp-yr__line" viewBox="0 0 12 100" preserveAspectRatio="none" aria-hidden="true"><path d={chart.line} /></svg>
          )}
        </div>
        <span />

        {/* The same months as numbers. */}
        <span className="sp-yr__corner label">Budget group</span>
        {months.map((s, i) => (
          <button key={s.month.key} type="button" className={cx('sp-yr__month label', stagedCol === i && 'sp-yr__month--on', at?.col === i && 'sp-yr__month--at')}
            disabled={!gone[i]} aria-pressed={stagedCol === i} onClick={() => pick(i)} onPointerEnter={() => setAt({ col: i })}
            title={gone[i] ? `Put ${monthTitle(s.month)} on the stage` : `${monthTitle(s.month)} is still ahead`}>
            {monthName(s.month).slice(0, 3)}
          </button>
        ))}
        <span className="sp-yr__month sp-yr__month--total label">Year</span>

        {lines.map((l) => (
          <div key={l.id} className={cx('sp-yr__row', !!focused && focused.id !== l.id && 'sp-yr__row--dim', (at?.row === l.id || hot === l.id) && 'sp-yr__row--at')} style={{ '--c': l.color } as CSSProperties}>
            <button type="button" className="sp-yr__name" aria-pressed={focused?.id === l.id} onClick={() => toggle(l.id)}
              title={focused?.id === l.id ? 'Show every group' : `Show ${l.name}'s own history`}>
              <span className="row__dot" style={{ background: l.color }} />
              <span className="truncate">{l.name}</span>
            </button>
            {l.cells.map((x, i) => {
              const out = x.budget > 0.5 && x.spent > x.budget + 0.5;
              return (
                <button key={i} type="button" tabIndex={-1} disabled={!gone[i]}
                  className={cx('sp-yr__cell num', out && 'sp-yr__cell--over', at?.col === i && 'sp-yr__cell--col', stagedCol === i && 'sp-yr__cell--on')}
                  style={{ '--use': x.budget > 0.5 ? Math.max(0, Math.min(1, x.spent / x.budget)) : 0 } as CSSProperties}
                  onPointerEnter={() => setAt({ col: i, row: l.id })} onClick={() => pick(i, l.id)}>
                  {cell(x.spent)}
                </button>
              );
            })}
            <span className={cx('sp-yr__cell sp-yr__cell--total num', l.allowed > 0.5 && l.total > l.allowed + 0.5 && 'sp-yr__cell--over')}
              style={{ '--use': l.allowed > 0.5 ? Math.max(0, Math.min(1, l.total / l.allowed)) : 0 } as CSSProperties}
              title={l.allowed > 0.5 ? `${dollars(l.total)} of ${dollars(l.allowed)} budgeted so far` : undefined}>
              {cell(l.total)}
            </span>
          </div>
        ))}

        {table.unsorted.some((v) => v > 0.5) && (
          <div className="sp-yr__row">
            <span className="sp-yr__name"><span className="row__dot" style={{ background: 'var(--ink-3)' }} /><span className="truncate">No category</span></span>
            {table.unsorted.map((v, i) => <span key={i} className={cx('sp-yr__cell num', at?.col === i && 'sp-yr__cell--col')}>{cell(v)}</span>)}
            <span className="sp-yr__cell sp-yr__cell--total num">{cell(table.unsorted.reduce((n, v) => n + v, 0))}</span>
          </div>
        )}
        <div className="sp-yr__row sp-yr__row--sum">
          <span className="sp-yr__name">Spending</span>
          {months.map((s, i) => {
            const out = s.budgeted > 0.5 && s.spent > s.budgeted + 0.5;
            return (
              <button key={i} type="button" tabIndex={-1} disabled={!gone[i]}
                className={cx('sp-yr__cell num', out && 'sp-yr__cell--over', at?.col === i && 'sp-yr__cell--col', stagedCol === i && 'sp-yr__cell--on')}
                style={{ '--use': s.budgeted > 0.5 ? Math.max(0, Math.min(1, s.spent / s.budgeted)) : 0 } as CSSProperties}
                onPointerEnter={() => setAt({ col: i })} onClick={() => { set(null); pick(i); }}
                title={gone[i] ? `${monthTitle(s.month)}: ${dollars(s.spent)}${s.budgeted > 0.5 ? ` of ${dollars(s.budgeted)}` : ''}` : undefined}>
                {cell(s.spent)}
              </button>
            );
          })}
          <span className={cx('sp-yr__cell sp-yr__cell--total num', table.allowed > 0.5 && table.spent > table.allowed + 0.5 && 'sp-yr__cell--over')}
            style={{ '--use': table.allowed > 0.5 ? Math.max(0, Math.min(1, table.spent / table.allowed)) : 0 } as CSSProperties}>
            {cell(table.spent)}
          </span>
        </div>
        <div className="sp-yr__row sp-yr__row--in">
          <span className="sp-yr__name">Income</span>
          {months.map((s, i) => <span key={i} className={cx('sp-yr__cell num', at?.col === i && 'sp-yr__cell--col', stagedCol === i && 'sp-yr__cell--on')}>{cell(s.income)}</span>)}
          <span className="sp-yr__cell sp-yr__cell--total num">{cell(table.income)}</span>
        </div>
      </div>
    </Panel>
  );
});
