import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { monthName } from '../../app/month.ts';
import { MONTHS_AHEAD, short } from '../../app/overview/model.ts';
import type { LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Heading, Ledger, Level, Readout, Row, Ruler, Scene, spaced, Tape, useScene, Values, visit, type Piece, type Tick } from '../kit.tsx';
import { longModel } from './model.ts';

/**
 * Six years on three tapes. The past year is two of them on one scale: what came in, month by month, against
 * what the plan expected to arrive, and what went out against what it budgeted; the difference in their
 * lengths is what was kept. The next five years is the third: net worth today, solid, then hatching out to
 * where your pace leads, with the plan as the mark across it and each year's end ticked along both edges
 * (the plan's above, your pace's below). Under them, every scenario's five years on one scale; pressing one
 * makes it the scenario the whole app shows.
 */
export function LongScene({ data }: { data: LedgerData }) {
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const saveSettings = useLedger((s) => s.saveSettings);
  const { on } = useScene();
  const rem = useRem();
  const [line, { width }] = useSize<HTMLDivElement>();
  const [at, setAt] = useState<{ past: boolean; index: number } | null>(null);
  const active = data.activeScenario;
  const plan = useMemo(() => projection(active), [projection, active, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = useMemo(() => longModel(data, current, projection, active), [data, current, projection, active]);

  // The past year: one piece a month on each tape.
  const p = useMemo(() => {
    const sum = (f: (r: (typeof v.record)[number]) => number) => v.record.reduce((n, r) => n + f(r), 0);
    const pieces = (f: (r: (typeof v.record)[number]) => number, tone: string): Piece[] => v.record.map((r, i) => ({
      id: String(i), amount: Math.max(0, f(r)), label: monthName(r.month).slice(0, 3), first: i > 0,
      color: i % 2 ? `color-mix(in oklch, ${tone} 74%, transparent)` : tone,
    }));
    const came = sum((r) => r.income), planned = sum((r) => r.plannedIncome), went = sum((r) => r.spent), budget = sum((r) => r.budget);
    return { income: pieces((r) => r.income, 'var(--accent)'), spent: pieces((r) => r.spent, 'oklch(0.9 0.03 var(--hue))'), came, planned, went, budget, scale: Math.max(1, came, planned, went, budget) * 1.04 };
  }, [v]);
  const dimPast = at?.past ? String(at.index) : undefined;
  const income = useMemo(() => p.income.map((x) => ({ ...x, off: dimPast != null && x.id !== dimPast })), [p.income, dimPast]);
  const spent = useMemo(() => p.spent.map((x) => ({ ...x, off: dimPast != null && x.id !== dimPast })), [p.spent, dimPast]);
  const hotPast = (id: string | null) => setAt(id ? { past: true, index: Number(id) } : null);

  // The next five: the line runs from the lowest level in view (zero, unless it dips under) to the highest.
  const end = v.ahead[v.ahead.length - 1];
  const endPace = end?.level, endPlan = end?.plan;
  const f = useMemo(() => {
    const values = [0, v.worth, ...v.ahead.flatMap((c) => (c.level != null ? [c.level, c.plan] : [c.plan]))];
    const low = Math.min(...values), high = Math.max(...values);
    const pad = Math.max(1, high - low) * 0.04;
    // Where each calendar year ends, and the last month.
    const marks = v.ahead.map((c, i) => ({ c, i })).filter(({ c, i }) => c.label.startsWith('Dec') || i === v.ahead.length - 1);
    return { lo: low < 0 ? low - pad : 0, hi: high + pad, marks };
  }, [v]);
  const span = f.hi - f.lo;
  const cell = at ? (at.past ? v.past : v.ahead)[at.index] : undefined;
  const reading = cell && !at!.past ? cell : undefined;

  const ticks = (value: (c: (typeof v.ahead)[number]) => number | undefined, dotted: boolean): Tick[] => {
    const all = f.marks.flatMap(({ c, i }) => {
      const level = value(c);
      return level == null ? [] : [{ at: level - f.lo, label: i === v.ahead.length - 1 ? c.label : c.label.slice(4), ahead: dotted, read: false }];
    });
    const level = reading ? value(reading) : undefined;
    if (reading && level != null) all.push({ at: level - f.lo, label: reading.label, ahead: dotted, read: true });
    all.sort((a, b) => a.at - b.at);
    const named = spaced(all, span, width, 3.4 * rem, (t) => t.read);
    return all.map((t) => (named.has(t) ? { ...t, at: t.at + f.lo } : { ...t, at: t.at + f.lo, label: undefined }));
  };

  function readAhead(amount: number | null) {
    if (amount == null || amount < v.worth || !v.ahead.length) return setAt((was) => (was && !was.past ? null : was));
    let i = v.ahead.findIndex((c) => (c.level ?? c.plan) >= amount);
    if (i < 0) i = v.ahead.length - 1;
    setAt((was) => (was && !was.past && was.index === i ? was : { past: false, index: i }));
  }

  const gap = v.worth - v.behind;
  const diff = endPace != null && endPlan != null ? endPace - endPlan : undefined;
  const when = end?.label ?? '';
  const shown = cell ? cell.level ?? cell.plan : endPace ?? endPlan ?? v.worth;
  const caption = cell
    ? at!.past ? `net worth in ${cell.label}; the plan expected ${compact(cell.plan)}`
      : cell.level != null ? `by the end of ${cell.label} at your pace; on plan ${compact(cell.plan)}` : `by the end of ${cell.label} on plan`
    : endPace != null && endPlan != null ? `by the end of ${when} at your pace; on plan ${compact(endPlan)}`
    : `by the end of ${when} on plan; not enough finished months yet to tell your pace`;
  const month = at?.past ? v.record[at.index] : undefined;

  // Every scenario's next five years, on one scale. The other scenarios are worked out when the scene is first
  // looked at, not when the Overview opens.
  const pick = (id: string) => saveSettings((settings) => { settings.activeScenarioId = id; });
  const [looked, setLooked] = useState(false);
  useEffect(() => { if (on) setLooked(true); }, [on]);
  const scenarios = useMemo(() => data.scenarios.filter((s) => looked || s.id === active?.id).map((s) => {
    const months = (s.id === active?.id ? plan : projection(s)).monthly.slice(0, MONTHS_AHEAD);
    const last = months[months.length - 1];
    const steps = months.filter((x, i) => x.end.month === 12 || i === months.length - 1).map((x) => x.netWorth);
    return { s, steps, end: last?.netWorth ?? v.worth, when: last ? short(last.end) : '', fiYear: (s.id === active?.id ? plan : projection(s)).fiYear };
  }), [data, active, plan, projection, v.worth, looked]);
  const top = Math.max(1, v.worth, ...scenarios.flatMap((r) => r.steps)) * 1.04;
  const bottom = Math.min(0, v.worth, ...scenarios.flatMap((r) => r.steps));

  return (
    <Scene id="long" name="Long view" tone={shown < 0 ? 'neg' : undefined} figure={<Rolling value={shown} format={compact} />} caption={caption}
      aside={(
        <>
          <div className="lt-facts">
            {v.past.length > 1 && (
              <Fact label={`Since ${v.since}`} tone={gap >= 0 ? 'pos' : 'neg'}><strong>{compact(Math.abs(gap))}</strong> {gap >= 0 ? 'ahead of' : 'behind'} plan</Fact>
            )}
            {diff != null && (
              <Fact label="In five years, at your pace" tone={diff >= 0 ? 'pos' : 'neg'}><strong>{compact(Math.abs(diff))}</strong> {diff >= 0 ? 'more' : 'less'} than the plan</Fact>
            )}
          </div>
          <button type="button" className="iconbtn" onClick={() => visit('plan')} aria-label="Open Plan" title="Open Plan"><Icon name="arrow_outward" /></button>
        </>
      )}>
      <Channel className="lt-ov-long">
        <Gutter title="Came in" label={`since ${v.since}`} />
        <Tape size="line" scale={p.scale} pieces={income} limit={p.planned} target labels="name" onHot={hotPast} />
        <Values figure={compact(p.came)} note={`plan ${compact(p.planned)}`} />

        <Gutter title="Went out" label={`since ${v.since}`} />
        <Tape size="line" scale={p.scale} pieces={spent} limit={p.budget} labels="name" onHot={hotPast} />
        <Values figure={compact(p.went)} note={`budget ${compact(p.budget)}`} />

        <span /><Axis scale={p.scale} /><span />
        <span className="lt-ov-long__rule" />

        <Gutter className="label lt-ov-long__edge">On plan</Gutter>
        <div ref={line}><Ruler side="above" scale={span} origin={f.lo} ticks={ticks((c) => c.plan, false)} /></div>
        <span />

        <Gutter title="Net worth" label={`to ${when}`} />
        <Level size="hero" lo={f.lo} hi={f.hi} now={v.worth} headed={endPace} plan={endPlan} onRead={readAhead} />
        <Values className="lt-values--facts lt-values--side">
          {endPlan != null && <Fact label="On plan"><strong>{compact(endPlan)}</strong></Fact>}
          {endPace != null && <Fact label="At your pace" tone={diff != null ? (diff >= 0 ? 'pos' : 'neg') : undefined}><strong>{compact(endPace)}</strong></Fact>}
        </Values>

        <Gutter className="label lt-ov-long__edge">{endPace != null ? 'At your pace' : ''}</Gutter>
        <Ruler side="below" scale={span} origin={f.lo} ticks={endPace != null ? ticks((c) => c.level, true) : []} />
        <span />

        <span />
        <div className="lt-legend lt-ov-long__legend">
          <span><span className="lt-legend__solid" />What happened</span>
          <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />At your pace</span>
          <span><span className="lt-legend__line" />The plan</span>
          <span><span className="lt-legend__solid" style={{ '--c': 'var(--flare)' } as CSSProperties} />Below zero</span>
        </div>
        <span />
      </Channel>

      <Ledger spread aside={(
        <section aria-label="Year by year" onPointerLeave={() => setAt((was) => (was && !was.past ? null : was))}>
          <Heading title="Year by year" detail={active?.name} />
          <div className="lt-ov-yby lt-ov-yby--head label"><span>Year end</span><span /><span>On plan</span><span>At your pace</span></div>
          {f.marks.map(({ c, i }) => {
            const most = Math.max(1, ...f.marks.map((x) => Math.max(x.c.plan, x.c.level ?? 0))) * 1.04;
            const gap = c.level != null ? c.level - c.plan : undefined;
            return (
              <div key={i} className={cx('lt-ov-yby', at && !at.past && at.index === i && 'lt-ov-yby--at')} onPointerEnter={() => setAt({ past: false, index: i })}>
                <span className="lt-ov-yby__when">{i === v.ahead.length - 1 ? c.label : c.label.slice(4)}</span>
                <Tape size="row" bare scale={most} limit={c.plan} target
                  pieces={[c.level != null ? { id: 'pace', amount: Math.max(0, c.level), color: 'var(--accent)', kind: 'hatch' } : { id: 'plan', amount: Math.max(0, c.plan), color: 'var(--ink)', kind: 'line' }]} />
                <span className="num">{compact(c.plan)}</span>
                <span className={cx('num lt-ov-yby__pace', gap != null && (gap >= 0 ? 'pos' : 'neg'))}>{c.level != null ? compact(c.level) : '–'}</span>
              </div>
            );
          })}
        </section>
      )}>
        <Row head name="Scenario" values={<span>{when}, on plan</span>}><Axis scale={top - bottom} origin={bottom} /></Row>
        {scenarios.map(({ s, steps, end: reach, fiYear }) => {
          // The plan is an outline from today's net worth to where it ends, with each year's end ruled across it.
          const x = (value: number) => `${((Math.min(top, Math.max(bottom, value)) - bottom) / (top - bottom)) * 100}%`;
          return (
            <Row key={s.id} name={s.name} sub={fiYear != null ? `independent ${fiYear}` : undefined} onClick={() => pick(s.id)} pressed={s.id === active?.id}
              values={<span className={cx(reach < 0 && 'neg')}><strong>{compact(reach)}</strong></span>}>
              <Level size="row" lo={bottom} hi={top} now={v.worth}>
                <span className="lt-ov-plan" style={{ left: x(Math.min(v.worth, reach)), width: `calc(${x(Math.max(v.worth, reach))} - ${x(Math.min(v.worth, reach))})` }} />
                {steps.slice(0, -1).map((step, i) => <span key={i} className="lt-ov-plan__year" style={{ left: x(step) }} />)}
              </Level>
            </Row>
          );
        })}
        {v.pace && (
          <div className="lt-facts lt-ov-pace">
            <Fact label="Your pace is the last"><strong>{plural(v.pace.months, 'month')}</strong> that finished</Fact>
            <Fact label="Spending"><strong>{dollars(v.pace.spend)}</strong> a month; the plan budgets {dollars(v.planBudget)} from here</Fact>
            <Fact label="Income arriving"><strong>{dollars(v.pace.income)}</strong> a month; the plan counted on {dollars(v.pace.plannedIncome)}</Fact>
          </div>
        )}
      </Ledger>

      <Readout show={!!month && on}>
        {month && (
          <>
            <span className="lt-readout__line"><strong>{short(month.month)}</strong></span>
            <span className="tiny num">{dollars(month.income)} came in; the plan expected {dollars(month.plannedIncome)}</span>
            <span className="tiny num">{dollars(month.spent)} went out; the budget was {dollars(month.budget)}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
