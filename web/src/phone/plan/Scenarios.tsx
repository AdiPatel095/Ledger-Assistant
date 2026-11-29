import { memo, useMemo, useState, type CSSProperties } from '@ledger/view';
import {
  adjustments, giveOwnSetup, keyNumbers, scenarioRows, scenarioSpan, scenarioSummary, shown, switchScenario, thisYear,
} from '../../app/plan/model.ts';
import { NewScenario, ScenarioEditor } from '../../app/plan/Scenarios.tsx';
import { usePlanView } from '../../app/plan/view.ts';
import { ScenarioComparison, type ProjectionResult, type Scenario } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Deck, Readout } from '../kit.tsx';
import { clamp } from './ease.ts';
import { usePick } from './read.ts';

const pct = (n: number): string => `${(clamp(n, 0, 1) * 100).toFixed(2)}%`;
const f2 = (n: number): string => n.toFixed(2);

/**
 * Every scenario, with how long it takes to reach independence drawn on one shared span of years (the
 * years it runs short in red) and what it's worth in the year the plan is on. Pressing one makes it the
 * scenario the whole app shows, and the chart above crosses over to it; the pencil edits it.
 */
export const ScenariosDeck = memo(function ScenariosDeck({ result, year }: { result: ProjectionResult; year: number }) {
  const data = useLedger((s) => s.data);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const [editing, setEditing] = useState<Scenario | null>(null);
  const [naming, setNaming] = useState(false);
  const active = data.activeScenario;
  const base = thisYear();
  const rows = useMemo(() => scenarioRows(data, result, projection, year, real), [data, result, projection, year, real]);
  const span = scenarioSpan(rows, base);
  const share = (y: number): number => clamp((y - base) / span, 0, 1);
  const changes = active ? adjustments(active) : '';
  return (
    <Deck title="Scenarios" action={<button type="button" className="ph-btn" onClick={() => setNaming(true)}><Icon name="add" />New</button>}>
      <div className="ph-pscns">
        {rows.map(({ s, independent, short, until, worth, at }) => {
          const on = s.id === active?.id;
          return (
            <div key={s.id} className={cx('ph-pscn', on && 'ph-pscn--on')}>
              <button type="button" className="ph-pscn__main" aria-pressed={on} onClick={() => switchScenario(s.id)}>
                <span className="ph-pscn__head">
                  <strong className="truncate">{s.name}</strong>
                  {s.plan && <span className="ph-pscn__own">own setup</span>}
                </span>
                <span className="ph-pscn__sum small truncate">{scenarioSummary(s)}</span>
                <span className="ph-pscn__track" aria-hidden="true">
                  <span className="ph-pscn__run" style={{ width: pct(independent !== undefined ? share(independent) : 1) }} />
                  {short !== undefined && <span className="ph-pscn__short" style={{ left: pct(share(short)), width: pct(Math.max(0.012, share((until ?? short) + 1) - share(short))) }} />}
                </span>
                <span className="ph-pscn__out small num">
                  <span><strong>{independent ?? 'Not reached'}</strong>{independent !== undefined ? ' independent' : ''}{short !== undefined ? `, short from ${short}` : ''}</span>
                  <span>{compact(worth)} by {at}</span>
                </span>
              </button>
              <button type="button" className="ph-iconbtn" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}><Icon name="edit" /></button>
            </div>
          );
        })}
      </div>
      {active && <p className="small muted">{active.plan ? `Editing ${active.name}` : `${active.name} follows your real plan${changes ? `, with ${changes}` : ''}`}</p>}
      {active && !active.plan && active.id !== data.scenarios[0]?.id && (
        <button type="button" className="ph-btn ph-btn--wide" onClick={() => giveOwnSetup(active)}><Icon name="content_copy" />Give {active.name} its own setup</button>
      )}
      {editing && <ScenarioEditor scenario={editing} onClose={() => setEditing(null)} />}
      {naming && <NewScenario onClose={() => setNaming(false)} />}
    </Deck>
  );
});

/**
 * Two futures against each other. Both lines run across the years; what lies between them is the
 * difference, filled green where the second is ahead and red where it's behind. The thumb reads a year
 * (the same year the rest of the plan is on), and the milestones of both are listed under it.
 */
export const CompareDeck = memo(function CompareDeck({ at, to, onAt }: { at: number; to: number; onAt: (index: number) => void }) {
  const data = useLedger((s) => s.data);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const [first, setFirst] = useState<string>();
  const [second, setSecond] = useState<string>();
  const [read, setRead] = useState<number | null>(null);
  const scenarios = data.scenarios;
  const a = scenarios.find((s) => s.id === first) ?? data.activeScenario ?? scenarios[0];
  const b = scenarios.find((s) => s.id === second && s.id !== a?.id) ?? scenarios.find((s) => s.id !== a?.id);
  const cmp = useMemo(() => new ScenarioComparison(projection(a), projection(b ?? a)), [projection, a, b]);
  const count = Math.max(2, Math.min(cmp.a.points.length, cmp.b.points.length, to));
  const lines = useMemo(() => {
    const va = cmp.a.points.slice(0, count).map((p) => shown(p, p.netWorth, real));
    const vb = cmp.b.points.slice(0, count).map((p) => shown(p, p.netWorth, real));
    const top = Math.max(1, ...va, ...vb) * 1.14, low = Math.min(0, ...va, ...vb);
    const bottom = low < 0 ? low * 1.25 : 0;
    const X = (i: number): number => (i / count) * 100, Y = (v: number): number => ((top - v) / (top - bottom)) * 100;
    const band = (lower: number[], upper: number[]): string => {
      const pts: string[] = [];
      for (let i = 0; i < count; i++) pts.push(`${f2(X(i))}% ${f2(Y(upper[i]!))}%`, `${f2(X(i + 1))}% ${f2(Y(upper[i]!))}%`);
      for (let i = count - 1; i >= 0; i--) pts.push(`${f2(X(i + 1))}% ${f2(Y(lower[i]!))}%`, `${f2(X(i))}% ${f2(Y(lower[i]!))}%`);
      return `polygon(${pts.join(',')})`;
    };
    const steps = (v: number[]): string => v.map((n, i) => `${i ? 'L' : 'M'}${f2(X(i))},${f2(Y(n))}L${f2(X(i + 1))},${f2(Y(n))}`).join('');
    const most = va.map((n, i) => Math.max(n, vb[i]!));
    return { va, vb, more: band(va, most), less: band(vb, most), pathA: steps(va), pathB: steps(vb), zero: bottom < 0 ? Y(0) : undefined };
  }, [cmp, count, real]);
  const touch = usePick(count, { onRead: setRead, onAt });
  if (!a || !b) return null;

  const i = clamp(read ?? at, 0, count - 1);
  const pa = cmp.a.points[i]!, pb = cmp.b.points[i]!;
  const gap = lines.vb[i]! - lines.va[i]!;
  const money = (p: typeof pa, v: number): string => (p.isNow ? '–' : compact(shown(p, v, real)));
  return (
    <Deck title="Compare" stage className="ph-cmp">
      <div className="ph-cmp__pick">
        <span className="label">First</span>
        <div className="ph-cmp__chips" role="group" aria-label="First scenario">
          {scenarios.filter((s) => s.id !== b.id).map((s) => <button key={s.id} type="button" className="ph-chip" aria-pressed={s.id === a.id} onClick={() => setFirst(s.id)}>{s.name}</button>)}
        </div>
        <span className="label">Against</span>
        <div className="ph-cmp__chips" role="group" aria-label="Second scenario">
          {scenarios.filter((s) => s.id !== a.id).map((s) => <button key={s.id} type="button" className="ph-chip" aria-pressed={s.id === b.id} onClick={() => setSecond(s.id)}>{s.name}</button>)}
        </div>
      </div>
      <Readout value={compact(Math.abs(gap))} tone={Math.abs(gap) < 0.5 ? undefined : gap > 0 ? 'pos' : 'neg'}
        caption={`${Math.abs(gap) < 0.5 ? 'no difference' : `${gap > 0 ? 'more' : 'less'} with ${b.name}`} ${pa.isNow ? 'today' : `by the end of ${pa.year}`}`} />
      <div className="ph-cmp__plot" role="img" aria-label={`Net worth with ${a.name} and with ${b.name}, year by year`} {...touch}>
        <span className="ph-cmp__more" style={{ clipPath: lines.more }} />
        <span className="ph-cmp__less" style={{ clipPath: lines.less }} />
        {lines.zero !== undefined && <span className="ph-cmp__zero" style={{ top: `${f2(lines.zero)}%` }} />}
        <svg className="ph-cmp__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="ph-cmp__a" d={lines.pathA} />
          <path className="ph-cmp__b" d={lines.pathB} />
        </svg>
        <span className="ph-cmp__at" style={{ left: `${f2((i / count) * 100)}%`, width: `${f2(100 / count)}%` }} />
      </div>
      <div className="ph-cmp__ends tiny num" aria-hidden="true"><span>Now</span><span>{cmp.a.points[count - 1]!.year}</span></div>
      <div className="legend">
        <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />{a.name}</span>
        <span className="legend__item"><span className="legend__swatch legend__swatch--dash" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />{b.name}</span>
      </div>
      <div className="ph-cmp__table">
        <div className="ph-cmp__row ph-cmp__row--head label"><span>{pa.isNow ? 'Today' : pa.year}</span><span className="truncate">{a.name}</span><span className="truncate">{b.name}</span></div>
        <div className="ph-cmp__row"><span>Net worth</span><span className="num">{compact(lines.va[i]!)}</span><span className="num">{compact(lines.vb[i]!)}</span></div>
        <div className="ph-cmp__row"><span>Left over</span><span className="num">{money(pa, pa.surplus)}</span><span className="num">{money(pb, pb.surplus)}</span></div>
        <div className="ph-cmp__row"><span>Income</span><span className="num">{money(pa, pa.gross)}</span><span className="num">{money(pb, pb.gross)}</span></div>
      </div>
      <div className="ph-cmp__table">
        <div className="ph-cmp__row ph-cmp__row--head label"><span>Key numbers</span><span className="truncate">{a.name}</span><span className="truncate">{b.name}</span></div>
        {keyNumbers(cmp, real).map((r) => (
          <div key={r.label} className="ph-cmp__row">
            <span>{r.label}</span>
            <span className={cx('num', r.better < 0 && 'ph-cmp__best', r.better > 0 && 'muted')}>{r.a}</span>
            <span className={cx('num', r.better > 0 && 'ph-cmp__best', r.better < 0 && 'muted')}>{r.b}</span>
          </div>
        ))}
      </div>
    </Deck>
  );
});
