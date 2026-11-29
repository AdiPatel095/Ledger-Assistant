import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { longView, scenarioRows, type Cell } from '../../app/overview/model.ts';
import type { LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import { AreaKey, Deck, Line, Readout } from '../kit.tsx';

const pct = (v: number) => `${(v * 100).toFixed(3)}%`;

/**
 * Six years in the month's own terms: solid is what happened, hatching is where it's headed, the line is
 * the plan. Two plots one over the other, each on its own scale: the past year against what the plan
 * expected, and the next five on plan and at your pace. The thumb reads either one; the figure above them
 * is the readout. Every scenario is a row under them with where its plan ends up: pressing one makes it
 * the scenario the whole app shows.
 */
export function LongDeck({ data }: { data: LedgerData }) {
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const saveSettings = useLedger((s) => s.saveSettings);
  const [at, setAt] = useState<{ past: boolean; index: number } | null>(null);
  const active = data.activeScenario;
  const v = useMemo(() => longView(data, current, projection, active), [data, current, projection, active]);
  const scenarios = useMemo(() => scenarioRows(data, projection), [data, projection]);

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

  const reader = (past: boolean, cells: Cell[]) => ({
    onRead: ({ fx }: { fx: number }) => {
      const index = cells.findIndex((c) => fx >= c.from && fx < c.to);
      const hit = index < 0 ? (fx >= 1 ? cells.length - 1 : -1) : index;
      setAt((was) => (hit < 0 ? null : was?.past === past && was.index === hit ? was : { past, index: hit }));
    },
    onEnd: () => setAt(null),
  });
  const readPast = useScrub(reader(true, v.past));
  const readAhead = useScrub(reader(false, v.ahead));
  const cell = at ? (at.past ? v.past : v.ahead)[at.index] : undefined;

  const shown = cell ? cell.level ?? cell.plan : endPace ?? endPlan ?? v.worth;
  const caption = cell
    ? at!.past ? `net worth in ${cell.label}; the plan expected ${compact(cell.plan)}`
      : cell.level != null ? `by the end of ${cell.label} at your pace; on plan ${compact(cell.plan)}` : `by the end of ${cell.label} on plan`
    : endPace != null && endPlan != null ? `by the end of ${when} at your pace; on plan ${compact(endPlan)}`
    : `by the end of ${when} on plan`;

  return (
    <Deck title="The long view" detail={active ? `on ${active.name}` : undefined} className="ph-long">
      <Readout value={compact(shown)} caption={caption} tone={shown < 0 ? 'neg' : undefined} />

      <div className="ph-six">
        <p className={cx('ph-six__title small', v.past.length > 1 && (gap >= 0 ? 'pos' : 'neg'))}>
          {v.past.length > 1 ? <><strong>{compact(Math.abs(gap))} {gap >= 0 ? 'ahead of' : 'behind'} plan</strong> after the past year</> : 'The past year'}
        </p>
        <div className="ph-six__scale" aria-hidden="true">
          {v.yPast.ticks.map((t) => <span key={t} className="ph-six__tick" style={{ top: pct(v.yPast.at(t)) }}>{compact(t)}</span>)}
        </div>
        <div className="ph-six__plot ph-six__plot--past" {...readPast} role="img" aria-label="Net worth over the past year against what the plan expected">
          {v.yPast.ticks.map((t) => <span key={t} className="ph-six__grid" style={{ top: pct(v.yPast.at(t)) }} />)}
          <div className="ph-six__solid" style={{ clipPath: filled(v.past, v.yPast.at, (c) => c.level ?? c.plan), '--zero': pct(v.yPast.zero) } as CSSProperties} />
          <span className="ph-six__zero" style={{ top: pct(v.yPast.zero) }} />
          <svg className="ph-six__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {v.past.length > 0 && <path className="ph-six__plan" d={line(v.past, v.yPast.at, (c) => c.plan)} />}
          </svg>
          {v.past.length > 1 && Math.abs(gap) > 0.5 && (
            <span className={cx('ph-six__gap', gap < 0 && 'ph-six__gap--behind')}
              style={{ top: pct(v.yPast.at(Math.max(v.worth, v.behind))), height: pct(Math.abs(v.yPast.at(v.worth) - v.yPast.at(v.behind))) }} />
          )}
          {cell && at!.past && <span className="ph-six__cursor" style={{ left: pct((cell.from + cell.to) / 2) }} />}
        </div>
        <div className="ph-six__years ph-six__years--ends" aria-hidden="true"><span>{v.since}</span><span>today</span></div>

        <p className={cx('ph-six__title small', diff != null && (diff >= 0 ? 'pos' : 'neg'))}>
          {diff != null ? <><strong>{compact(Math.abs(diff))} {diff >= 0 ? 'more' : 'less'} than the plan</strong> in five years, at your pace</> : 'The next five years, on plan'}
        </p>
        <div className="ph-six__scale" aria-hidden="true">
          {v.yAhead.ticks.map((t) => <span key={t} className="ph-six__tick" style={{ top: pct(v.yAhead.at(t)) }}>{compact(t)}</span>)}
        </div>
        <div className="ph-six__plot ph-six__plot--ahead" {...readAhead} role="img" aria-label="Net worth over the next five years, on plan and at your pace">
          {v.yAhead.ticks.map((t) => <span key={t} className="ph-six__grid" style={{ top: pct(v.yAhead.at(t)) }} />)}
          {paced.length > 0 && (
            <div className="ph-six__ahead" style={{ clipPath: filled(paced, v.yAhead.at, (c) => c.level!) }}>
              <span className="ph-six__hatch" />
              <span className="ph-six__hatch ph-six__hatch--under" style={{ top: pct(v.yAhead.zero) }} />
            </div>
          )}
          <span className="ph-six__zero" style={{ top: pct(v.yAhead.zero) }} />
          <svg className="ph-six__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {paced.length > 0 && <path className="ph-six__pace" d={line(paced, v.yAhead.at, (c) => c.level!)} />}
            {v.ahead.length > 0 && <path className="ph-six__plan" d={line(v.ahead, v.yAhead.at, (c) => c.plan)} />}
          </svg>
          {cell && !at!.past && <span className="ph-six__cursor" style={{ left: pct((cell.from + cell.to) / 2) }} />}
        </div>
        <div className="ph-six__years" aria-hidden="true">
          <span style={{ left: 0 }}>today</span>
          {/* A phone's plot is narrow: the last year's mark stops a little earlier than on the wall. */}
          {v.years.filter((t) => t.x < 0.95).map((t) => <span key={t.year} style={{ left: pct(t.x) }}>{t.year}</span>)}
        </div>
      </div>

      <div className="legend">
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />What happened</span>
        <span className="legend__item"><span className="ph-legend__hatch ph-legend__hatch--pace" />At your pace</span>
        <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />The plan</span>
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--flare)' } as CSSProperties} />Below zero</span>
      </div>

      {v.pace && (
        <div>
          <Line label="Your pace is the last" value={plural(v.pace.months, 'finished month')} />
          <Line label="Spending" value={`${dollars(v.pace.spend)} a month`} sub={`the plan budgets ${dollars(v.planBudget)} from here`} />
          <Line label="Income arriving" value={`${dollars(v.pace.income)} a month`} sub={`the plan counted on ${dollars(v.pace.plannedIncome)}`} />
        </div>
      )}

      {scenarios.length > 1 && (
        <div className="ph-scn" role="group" aria-label="Scenario">
          <div className="ph-scn__head label" aria-hidden="true"><span>Scenario</span><span>{when}, on plan</span><span>Independent</span></div>
          {scenarios.map((s) => (
            <button key={s.id} type="button" className="ph-scn__row" aria-pressed={s.id === active?.id}
              onClick={() => saveSettings((settings) => { settings.activeScenarioId = s.id; })}>
              <span className="ph-scn__name truncate">{s.name}</span>
              <span className={cx('num', s.end != null && s.end < 0 && 'neg')}>{s.end != null ? compact(s.end) : '–'}</span>
              <span className="num">{s.independent ?? '–'}</span>
            </button>
          ))}
        </div>
      )}
      <AreaKey to="plan" />
    </Deck>
  );
}
