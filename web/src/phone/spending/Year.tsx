import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { monthModel, monthName, monthTitle, type MonthModel } from '../../app/month.ts';
import { yearChart, yearTable } from '../../app/spending/model.ts';
import { MonthKey, type LedgerData } from '../../core/index.ts';
import { brief, dollars } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { stay, useScrub } from '../gestures.ts';
import { Deck, Readout } from '../kit.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;
/** An amount in a row of the table: nothing when there is nothing. */
const cell = (n: number): string => (Math.abs(n) < 0.5 ? '' : dollars(n));

/**
 * A calendar year, January to December: each month as a stack to scale under its budget line, read by
 * moving the thumb across them. Under the stacks, the budget groups with what each spent in the month
 * being read and in the year; a touch on a group turns the stacks into that group's own history, built
 * from its subcategories against its budget. "Open" puts the month being read on the stage. The stacks
 * drop into place whenever the year or the group changes.
 */
export const YearDeck = memo(function YearDeck({ current, now, staged, onMonth }: {
  current: LedgerData;
  /** The month in progress: where its spending is headed caps this month's stack in hatching. */
  now: MonthModel;
  staged: MonthKey;
  onMonth: (month: MonthKey) => void;
}) {
  const { group, toggle } = useFocus();
  const { scroller } = useFrame();
  const [year, setYear] = useState(staged.year);
  const [at, setAt] = useState<number | null>(null);
  const fade = useRef(0);
  useEffect(() => setYear(staged.year), [staged.year]);
  useEffect(() => setAt(null), [year]);
  useEffect(() => () => clearTimeout(fade.current), []);
  const thisMonth = now.today.monthKey;
  const y = useMemo(() => monthModel(current, new MonthKey(year, 12)), [current, year]);
  const table = useMemo(() => yearTable(y, thisMonth), [y, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const focused = group ? table.lines.find((l) => l.id === group) : undefined;
  const chart = useMemo(() => yearChart(table, focused, y, year, now, thisMonth), [table, focused, y, year, now, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const { months, gone, lines } = table;
  const stagedCol = staged.year === year ? staged.month - 1 : -1;
  // The month the rows show: the one under the thumb, else the one on the stage, else the latest begun.
  const col = at ?? (stagedCol >= 0 ? stagedCol : Math.max(0, table.elapsed - 1));
  const what = focused?.name ?? 'Spending';
  const whole = focused ? focused.total : table.spent;
  const average = table.elapsed ? whole / table.elapsed : 0;

  const scrub = useScrub({
    onRead: (p) => {
      const next = Math.min(11, Math.max(0, Math.floor(p.fx * 12)));
      clearTimeout(fade.current);
      if (next !== at) setAt(next);
    },
    // The reading stays a while after the thumb lifts, so "Open" can be reached.
    onEnd: () => {
      clearTimeout(fade.current);
      fade.current = window.setTimeout(() => setAt(null), 9000);
    },
  });

  const over = at !== null && gone[at] && chart.budget[at] > 0.5 && chart.spent[at] > chart.budget[at] + 0.5;
  return (
    <Deck title={`${year} by month`} className="ph-sp-year"
      action={(
        <>
          {year !== thisMonth.year && <button type="button" className="ph-btn" onClick={() => setYear(thisMonth.year)}>This year</button>}
          <button type="button" className="ph-iconbtn" onClick={() => setYear(year - 1)} aria-label="The year before"><Icon name="chevron_left" /></button>
          <button type="button" className="ph-iconbtn" onClick={() => setYear(year + 1)} aria-label="The year after" disabled={year >= thisMonth.year}><Icon name="chevron_right" /></button>
        </>
      )}>
      <Readout
        value={dollars(at === null ? average : gone[at] ? chart.spent[at] : chart.budget[at])}
        tone={over ? 'neg' : undefined}
        caption={at === null
          ? `a month${focused ? ` in ${focused.name}` : ''}, ${dollars(whole)} ${year === thisMonth.year ? 'so far' : `in ${year}`}`
          : gone[at]
            ? `${what}, ${monthTitle(months[at].month)}${chart.budget[at] > 0.5 ? `, of ${dollars(chart.budget[at])}` : ''}`
            : `budgeted for ${monthTitle(months[at].month)}, still ahead`}
        action={at !== null && gone[at] && <button type="button" className="ph-btn ph-btn--primary" onClick={() => onMonth(months[at].month)}>Open</button>}
      />
      <div className="ph-sp-yrbox">
        <div className="ph-sp-yr__scale" aria-hidden="true">
          {chart.ticks.map((t) => <span key={t} style={{ bottom: pct(t / chart.top) }}>{brief(t)}</span>)}
        </div>
        <div key={`${year}-${focused?.id ?? ''}`} className="ph-sp-yr" {...scrub}
          role="img" aria-label={`${what} by month in ${year}, stacked${chart.hasBudget ? ' under the budget line' : ''}`}>
          {chart.ticks.map((t) => <span key={t} className="ph-sp-yr__grid" style={{ bottom: pct(t / chart.top) }} />)}
          {chart.stacks.map((stack, i) => (
            <div key={i} className={cx('ph-sp-yr__col', at === i && 'ph-sp-yr__col--at', !gone[i] && 'ph-sp-yr__col--ahead')}>
              <div className="ph-sp-yr__stack" style={{ '--m': i } as CSSProperties}>
                {stack.map((p) => p.value > 0.5 && <span key={p.key} className="ph-sp-yr__piece" style={{ height: pct(p.value / chart.top), background: p.color }} />)}
                {chart.headed?.col === i && <span className="ph-sp-yr__headed" style={{ height: pct((chart.headed.value - chart.spent[i]) / chart.top) }} />}
              </div>
            </div>
          ))}
          {chart.hasBudget && <svg className="ph-sp-yr__line" viewBox="0 0 12 100" preserveAspectRatio="none" aria-hidden="true"><path d={chart.line} /></svg>}
        </div>
        <span />
        <div className="ph-sp-yr__months" aria-hidden="true">
          {months.map((s, i) => (
            <span key={s.month.key} className={cx('label', stagedCol === i && 'ph-sp-yr__month--on', at === i && 'ph-sp-yr__month--at')}>{monthName(s.month).slice(0, 1)}</span>
          ))}
        </div>
      </div>

      <div className="ph-sp-yt">
        <div className="ph-sp-yt__head label">
          <span>Budget group</span>
          <span>{monthName(months[col].month).slice(0, 3)}</span>
          <span>{year}</span>
        </div>
        {lines.map((l) => {
          const x = l.cells[col];
          return (
            <button key={l.id} type="button" className={cx('ph-sp-yt__row', !!focused && focused.id !== l.id && 'ph-sp-yt__row--dim')} aria-pressed={focused?.id === l.id}
              onClick={(e) => { stay(e.currentTarget, scroller.current); toggle(l.id); }}>
              <span className="ph-sp-yt__name"><i style={{ background: l.color }} /><span className="truncate">{l.name}</span></span>
              <span className={cx('num', x.budget > 0.5 && x.spent > x.budget + 0.5 && 'neg')}>{cell(x.spent)}</span>
              <span className={cx('num', l.allowed > 0.5 && l.total > l.allowed + 0.5 && 'neg')}>{cell(l.total)}</span>
            </button>
          );
        })}
        {table.unsorted.some((v) => v > 0.5) && (
          <div className="ph-sp-yt__row">
            <span className="ph-sp-yt__name"><i style={{ background: 'var(--ink-3)' }} /><span className="truncate">No category</span></span>
            <span className="num">{cell(table.unsorted[col])}</span>
            <span className="num">{cell(table.unsorted.reduce((n, v) => n + v, 0))}</span>
          </div>
        )}
        <div className="ph-sp-yt__row ph-sp-yt__row--sum">
          <span className="ph-sp-yt__name">Spending</span>
          <span className={cx('num', months[col].budgeted > 0.5 && months[col].spent > months[col].budgeted + 0.5 && 'neg')}>{cell(months[col].spent)}</span>
          <span className={cx('num', table.allowed > 0.5 && table.spent > table.allowed + 0.5 && 'neg')}>{cell(table.spent)}</span>
        </div>
        <div className="ph-sp-yt__row">
          <span className="ph-sp-yt__name">Income</span>
          <span className="num">{cell(months[col].income)}</span>
          <span className="num">{cell(table.income)}</span>
        </div>
      </div>
    </Deck>
  );
});
