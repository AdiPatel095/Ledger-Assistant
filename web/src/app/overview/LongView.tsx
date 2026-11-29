import { useMemo, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import type { LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Panel, Segmented, Select, useRem, useSize } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { longView, type Cell } from './model.ts';

// The laptop design still imports these from here; they live in the model now.
export { MONTHS_AHEAD, short, vertical, yearOf, type Cell } from './model.ts';

const pct = (v: number) => `${(v * 100).toFixed(3)}%`;

/**
 * Six years in the month's own terms: solid is what happened, hatching is where it's headed, the line is
 * the plan. Two plots, each on its own scale: the past year (how you fared against what the plan expected)
 * and the next five (the plan from what you really have today, and where your actual pace would lead).
 *
 * "Your pace" is the plan with income and spending held at the level of the finished months just gone;
 * growth rates, contributions and everything else stay as planned.
 */
export function LongView({ data }: { data: LedgerData }) {
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const saveSettings = useLedger((s) => s.saveSettings);
  const go = useRoute((s) => s.go);
  const [at, setAt] = useState<{ past: boolean; index: number } | null>(null);
  const [plot, { height: plotH }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const active = data.activeScenario;

  const v = useMemo(() => longView(data, current, projection, active), [data, current, projection, active]);

  const gap = v.worth - v.behind;
  const endPace = v.end?.level, endPlan = v.end?.plan;
  const diff = endPace != null && endPlan != null ? endPace - endPlan : undefined;
  const when = v.end?.label ?? '';
  const paced = v.ahead.filter((c) => c.level != null);

  // A stepped outline: each month holds its level until the next.
  const steps = (cells: Cell[], y: (n: number) => number, value: (c: Cell) => number) => cells.flatMap((c) => [`${pct(c.from)} ${pct(y(value(c)))}`, `${pct(c.to)} ${pct(y(value(c)))}`]);
  // Net worth is drawn from zero: the shape runs along the levels and back along the zero line.
  const filled = (cells: Cell[], y: (n: number) => number, value: (c: Cell) => number) =>
    cells.length ? `polygon(${[`${pct(cells[0].from)} ${pct(y(0))}`, ...steps(cells, y, value), `${pct(cells[cells.length - 1].to)} ${pct(y(0))}`].join(', ')})` : undefined;
  const line = (cells: Cell[], y: (n: number) => number, value: (c: Cell) => number) =>
    cells.map((c, i) => `${i ? 'L' : 'M'}${c.from * 100},${y(value(c)) * 100} L${c.to * 100},${y(value(c)) * 100}`).join(' ');

  const read = (past: boolean, cells: Cell[]) => (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    const index = cells.findIndex((c) => x >= c.from && x < c.to);
    if (index < 0) setAt(null);
    else if (at?.past !== past || at.index !== index) setAt({ past, index });
  };
  const cell = at ? (at.past ? v.past : v.ahead)[at.index] : undefined;

  // The two figures in the right margin keep clear of each other.
  const clear = 2.9 * rem;
  const planAt = endPlan != null ? (1 - v.yAhead.at(endPlan)) * plotH : 0;
  let paceAt = endPace != null ? (1 - v.yAhead.at(endPace)) * plotH : 0;
  if (endPace != null && endPlan != null && Math.abs(paceAt - planAt) < clear) paceAt = endPace >= endPlan ? planAt + clear : planAt - clear;

  // Which plan to measure against: the scenario the whole app is showing. Tabs while they fit, a list when they don't.
  const choices = data.scenarios.map((s) => ({ value: s.id, label: s.name }));
  const pick = (id: string) => saveSettings((settings) => { settings.activeScenarioId = id; });
  const tabs = choices.length <= 4 && choices.reduce((n, c) => n + c.label.length, 0) <= 44;

  const shown = cell ? cell.level ?? cell.plan : endPace ?? endPlan ?? v.worth;
  const caption = cell
    ? at!.past ? `net worth in ${cell.label}; the plan expected ${compact(cell.plan)}`
      : cell.level != null ? `by the end of ${cell.label} at your pace; on plan ${compact(cell.plan)}` : `by the end of ${cell.label} on plan`
    : endPace != null && endPlan != null ? `by the end of ${when} at your pace; on plan ${compact(endPlan)}`
    : `by the end of ${when} on plan; not enough finished months yet to tell your pace`;

  return (
    <Panel title="The long view" detail="the past year and the next five" scroll
      action={(
        <>
          {choices.length > 1 && (tabs
            ? <Segmented label="Scenario" value={active?.id ?? ''} onChange={pick} options={choices} />
            : <Select label="Scenario" value={active?.id ?? ''} onChange={pick} options={choices} />)}
          <button type="button" className="iconbtn" onClick={() => go('plan')} aria-label="Open Plan" title="Open Plan"><Icon name="arrow_outward" /></button>
        </>
      )}>
      <div className="readout readout--line">
        <span className={cx('figure readout__figure num', shown < 0 && 'neg')}>{compact(shown)}</span>
        <span className="muted small truncate">{caption}</span>
      </div>

      <div className="six">
        <span />
        <p className={cx('six__title small', v.past.length > 1 && (gap >= 0 ? 'pos' : 'neg'))}>
          {v.past.length > 1 ? <strong>{compact(Math.abs(gap))} {gap >= 0 ? 'ahead of' : 'behind'} plan</strong> : 'The past year'}
        </p>
        <span />
        <p className={cx('six__title small', diff != null && (diff >= 0 ? 'pos' : 'neg'))}>
          {diff != null ? <><strong>{compact(Math.abs(diff))} {diff >= 0 ? 'more' : 'less'} than the plan</strong> in five years, at your pace</> : 'The next five years, on plan'}
        </p>
        <span />

        <div className="six__scale" aria-hidden="true">
          {v.yPast.ticks.map((t) => <span key={t} className="six__tick" style={{ top: pct(v.yPast.at(t)) }}>{compact(t)}</span>)}
        </div>
        <div className="six__plot" onPointerMove={read(true, v.past)} onPointerLeave={() => setAt(null)}
          role="img" aria-label="Net worth over the past year against what the plan expected">
          {v.yPast.ticks.map((t) => <span key={t} className="six__grid" style={{ top: pct(v.yPast.at(t)) }} />)}
          <div className="six__solid" style={{ clipPath: filled(v.past, v.yPast.at, (c) => c.level ?? c.plan), '--zero': pct(v.yPast.zero) } as CSSProperties} />
          <span className="six__zero" style={{ top: pct(v.yPast.zero) }} />
          <svg className="six__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {v.past.length > 0 && <path className="six__plan" d={line(v.past, v.yPast.at, (c) => c.plan)} />}
          </svg>
          {v.past.length > 1 && Math.abs(gap) > 0.5 && (
            <span className={cx('six__gap', gap < 0 && 'six__gap--behind')}
              style={{ top: pct(v.yPast.at(Math.max(v.worth, v.behind))), height: pct(Math.abs(v.yPast.at(v.worth) - v.yPast.at(v.behind))) }} />
          )}
          {cell && at!.past && <span className="six__cursor" style={{ left: pct(cell.to) }} />}
        </div>
        <div className="six__scale" aria-hidden="true">
          {v.yAhead.ticks.map((t) => <span key={t} className="six__tick" style={{ top: pct(v.yAhead.at(t)) }}>{compact(t)}</span>)}
        </div>
        <div ref={plot} className="six__plot" onPointerMove={read(false, v.ahead)} onPointerLeave={() => setAt(null)}
          role="img" aria-label="Net worth over the next five years, on plan and at your pace">
          {v.yAhead.ticks.map((t) => <span key={t} className="six__grid" style={{ top: pct(v.yAhead.at(t)) }} />)}
          {paced.length > 0 && (
            <div className="six__ahead" style={{ clipPath: filled(paced, v.yAhead.at, (c) => c.level!) }}>
              <span className="six__hatch" />
              <span className="six__hatch six__hatch--under" style={{ top: pct(v.yAhead.zero) }} />
            </div>
          )}
          <span className="six__zero" style={{ top: pct(v.yAhead.zero) }} />
          <svg className="six__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {paced.length > 0 && <path className="six__pace" d={line(paced, v.yAhead.at, (c) => c.level!)} />}
            {v.ahead.length > 0 && <path className="six__plan" d={line(v.ahead, v.yAhead.at, (c) => c.plan)} />}
          </svg>
          {cell && !at!.past && <span className="six__cursor" style={{ left: pct(cell.to) }} />}
        </div>
        <div className="six__margin" aria-hidden="true">
          {endPlan != null && (
            <span className="six__note" style={{ bottom: planAt }}>
              <span className="label">On plan</span>
              <span className="figure num">{compact(endPlan)}</span>
            </span>
          )}
          {endPace != null && (
            <span className={cx('six__note', diff != null && (diff >= 0 ? 'pos' : 'neg'))} style={{ bottom: paceAt }}>
              <span className="label">At your pace</span>
              <span className="figure num">{compact(endPace)}</span>
            </span>
          )}
        </div>

        <span />
        <div className="six__years six__years--ends" aria-hidden="true"><span>{v.since}</span><span>today</span></div>
        <span />
        <div className="six__years" aria-hidden="true">
          <span style={{ left: 0 }}>today</span>
          {v.years.map((t) => <span key={t.year} style={{ left: pct(t.x) }}>{t.year}</span>)}
        </div>
        <span />
      </div>

      <div className="legend">
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />What happened</span>
        <span className="legend__item"><span className="legend__hatch legend__hatch--pace" />At your pace</span>
        <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />The plan</span>
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--flare)' } as CSSProperties} />Below zero</span>
      </div>

      {v.pace && (
        <dl className="six__facts">
          <div className="fact">
            <dt className="label">Your pace is the last</dt>
            <dd className="fact__value num"><strong>{plural(v.pace.months, 'month')}</strong> that finished</dd>
          </div>
          <div className="fact">
            <dt className="label">Spending</dt>
            <dd className="fact__value num"><strong>{dollars(v.pace.spend)}</strong> a month; the plan budgets {dollars(v.planBudget)} from here</dd>
          </div>
          <div className="fact">
            <dt className="label">Income arriving</dt>
            <dd className="fact__value num"><strong>{dollars(v.pace.income)}</strong> a month; the plan counted on {dollars(v.pace.plannedIncome)}</dd>
          </div>
        </dl>
      )}
    </Panel>
  );
}
