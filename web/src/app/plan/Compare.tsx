import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { ScenarioComparison, type ProjectionResult, type Scenario } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Grid, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { columns as figureColumns, cx, Icon, Panel, Row, RowsHead, Select } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { PlanHead } from './Head.tsx';
import { Horizon, type Picture, type Preset } from './Horizon.tsx';
import { keyNumbers, pointLabel, shown, windowPresets } from './model.ts';
import { columnsOf, pictureOf } from './picture.ts';
import { Roll } from './Roll.tsx';
import { usePlanView } from './view.ts';
import { useLitRow } from './Years.tsx';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** A picture cut to the columns both futures have. */
function trimmed(p: Picture, count: number): Picture {
  const cut = (values: number[]): number[] => values.slice(0, count);
  return {
    ...p, assets: p.assets.map(cut), below: p.below.map(cut), need: cut(p.need), independent: p.independent < count ? p.independent : -1,
    short: p.short && p.short[0] < count ? [p.short[0], Math.min(p.short[1], count - 1)] : undefined,
  };
}

/**
 * Two futures on one chart, told apart by hand: a divider cuts through a year, the first scenario's layers
 * to its left and the second's to its right, so the step at the divider is the difference in that year.
 * Both outlines run all the way across. Holding a scenario's name brings the whole of it forward.
 */
export function Compare() {
  const data = useLedger((s) => s.data);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const go = useRoute((s) => s.go);
  const scenarios = data.scenarios;
  const [first, setFirst] = useState<string>();
  const [second, setSecond] = useState<string>();
  const [held, setHeld] = useState<'a' | 'b' | null>(null);
  const a = scenarios.find((s) => s.id === first) ?? data.activeScenario ?? scenarios[0];
  const b = scenarios.find((s) => s.id === second && s.id !== a?.id) ?? scenarios.find((s) => s.id !== a?.id);

  const cmp = useMemo(() => new ScenarioComparison(projection(a), projection(b ?? a)), [projection, a, b]);
  const count = Math.min(cmp.a.points.length, cmp.b.points.length);
  const columns = useMemo(() => columnsOf(cmp.a).slice(0, count), [cmp, count]);
  const pictures = useMemo(() => [
    trimmed(pictureOf(cmp.a, real, a?.id ?? 'a', a?.name ?? 'The plan'), count),
    trimmed(pictureOf(cmp.b, real, b?.id ?? 'b', b?.name ?? 'The plan'), count),
  ], [cmp, real, a?.id, a?.name, b?.id, b?.name, count]);

  const reach = Math.max(pictures[0].independent, pictures[1].independent);
  const presets = useMemo<Preset[]>(() => {
    return windowPresets(reach, count);
  }, [reach, count]);
  const opening = presets.find((p) => p.id === 'reach') ?? presets[presets.length - 1];
  const [end, setEnd] = useState(() => clamp(opening.to - 1, 0, count - 1));
  const [start, setStart] = useState(0);
  const [cut, setCut] = useState<number | null>(null);
  const at = clamp(cut ?? Math.round(start + (end - start) * 0.6), Math.min(start, end), Math.min(end, count - 1));
  // Holding a name slides the divider off the far side, so the whole chart is that scenario.
  const head = held === 'a' ? end + 1 : held === 'b' ? start - 1 : at;

  if (!a || !b) {
    return (
      <div className="pl">
        <section className="stage pl-top" aria-label="Compare two scenarios"><PlanHead /></section>
        <div className="band band--fill">
          <Panel title="Compare two scenarios">
            <p className="empty">Comparing takes two scenarios, and there is {scenarios.length === 1 ? 'one' : 'none'} so far.</p>
            <div><button type="button" className="btn btn--primary" onClick={() => go('plan')}><Icon name="add" />Go to the plan to make one</button></div>
          </Panel>
        </div>
      </div>
    );
  }

  const pa = cmp.a.points[at], pb = cmp.b.points[at];
  const worthA = shown(pa, pa.netWorth, real), worthB = shown(pb, pb.netWorth, real);
  const gap = worthB - worthA;
  const figure = compact(Math.abs(gap));
  const options = scenarios.map((s) => ({ value: s.id, label: s.name }));
  const caption = (i: number): ReactNode => {
    const qa = cmp.a.points[i], qb = cmp.b.points[i];
    if (!qa || !qb) return null;
    const va = shown(qa, qa.netWorth, real), vb = shown(qb, qb.netWorth, real);
    return (
      <>
        <strong>{qa.isNow ? 'Today' : `The end of ${qa.year}`}</strong>
        <span className="tiny num">{a.name} {compact(va)}</span>
        <span className="tiny num">{b.name} {compact(vb)}</span>
      </>
    );
  };

  return (
    <div className="pl">
      <section className="stage pl-top" aria-label={`${a.name} compared with ${b.name}`}>
        <PlanHead />
        <div className="pl-stage pl-stage--compare">
          <div className="pl-aside">
            <div className="pl-vs">
              <Select label="First scenario" value={a.id} options={options.filter((o) => o.value !== b.id)} onChange={setFirst} />
              <span className="muted">against</span>
              <Select label="Second scenario" value={b.id} options={options.filter((o) => o.value !== a.id)} onChange={setSecond} />
            </div>
            <div className="pl-aside__lead">
              <div className={cx('display pl-aside__figure', Math.abs(gap) < 0.5 && 'muted')} style={{ fontSize: `min(4.75rem, ${(100 / (figure.length * 0.84)).toFixed(1)}cqi)` }}>
                <Roll value={Math.abs(gap)} format={compact} />
              </div>
              <p className="pl-aside__caption">
                {Math.abs(gap) < 0.5 ? 'no difference' : `${gap > 0 ? 'more' : 'less'} with ${b.name}`} {pa.isNow ? 'today' : `by the end of ${pa.year}`}
              </p>
            </div>
            <div className="pl-holds" role="group" aria-label="Hold a scenario to see the whole of it">
              <Hold name={a.name} worth={worthA} which="a" held={held} onHold={setHeld} />
              <Hold name={b.name} worth={worthB} which="b" held={held} onHold={setHeld} dashed />
            </div>
          </div>
          <div className="pl-chart">
            <Horizon columns={columns} pictures={pictures} head={head} onHead={(i) => setCut(i)} presets={presets} initial={opening.id} onWindow={(to, from) => { setEnd(to); setStart(from); }} caption={caption}
              label="The year the divider cuts through. Arrow keys move it."
              legend={(
                <div className="legend">
                  <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />What {a.name} would own</span>
                  <span className="legend__item"><span className="legend__swatch legend__swatch--dash" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />What {b.name} would own</span>
                  <span className="legend__item"><span className="pl-swatch pl-swatch--line" />Each side's independence number</span>
                </div>
              )} />
          </div>
        </div>
      </section>
      <div className="band band--fill" style={{ '--cols': 'minmax(0, 0.8fr) minmax(0, 2fr)', '--min': '30rem' } as CSSProperties}>
        <KeyNumbers cmp={cmp} a={a} b={b} real={real} />
        <CompareYears cmp={cmp} a={a} b={b} real={real} at={at} onAt={setCut} />
      </div>
    </div>
  );
}

/** A scenario's name as something to hold: while it's held, the chart is all that scenario. */
function Hold({ name, worth, which, held, onHold, dashed }: {
  name: string;
  worth: number;
  which: 'a' | 'b';
  held: 'a' | 'b' | null;
  onHold: (which: 'a' | 'b' | null) => void;
  dashed?: boolean;
}) {
  const down = useRef(false);
  // Letting go anywhere ends the hold.
  useEffect(() => {
    const up = () => {
      if (down.current) {
        down.current = false;
        onHold(null);
      }
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [onHold]);
  const start = () => {
    down.current = true;
    onHold(which);
  };
  return (
    <button type="button" className={cx('pl-hold', held === which && 'pl-hold--on', held !== null && held !== which && 'pl-hold--off')} aria-pressed={held === which}
      onPointerDown={start}
      onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) start(); }}
      onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { down.current = false; onHold(null); } }}
      onBlur={() => { if (down.current) { down.current = false; onHold(null); } }}>
      <span className={cx('pl-hold__line', dashed && 'pl-hold__line--dash')} aria-hidden="true" />
      <span className="pl-hold__name truncate">{name}</span>
      <span className={cx('figure pl-hold__worth num', worth < -0.5 && 'neg')}><Roll value={worth} format={compact} /></span>
      <span className="tiny pl-hold__hint">net worth</span>
    </button>
  );
}

/** The milestones side by side; the better of each pair is the heavier one. */
function KeyNumbers({ cmp, a, b, real }: { cmp: ScenarioComparison; a: Scenario; b: Scenario; real: boolean }) {
  const rows = keyNumbers(cmp, real);
  return (
    <Panel title="Key numbers" scroll>
      <div className="rows" style={figureColumns(2, '8.5rem')}>
        <RowsHead columns={[a.name, b.name]} />
        {rows.map((r) => (
          <Row key={r.label} name={r.label} values={[{ text: r.a, strong: r.better < 0, tone: r.better > 0 ? 'muted' : undefined }, { text: r.b, strong: r.better > 0, tone: r.better < 0 ? 'muted' : undefined }]} />
        ))}
      </div>
      {real && <p className="tiny muted">Net worth is in today's dollars; the totals are in the dollars of their years.</p>}
    </Panel>
  );
}

/** Year rows: both futures' net worth, the difference, and what each saved and earned that year. */
function CompareYears({ cmp, a, b, real, at, onAt }: { cmp: ScenarioComparison; a: Scenario; b: Scenario; real: boolean; at: number; onAt: (index: number) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const press = useLitRow(wrap, at, false, onAt);
  const head = (name: string): string => (name.length > 15 ? `${name.slice(0, 14).trimEnd()}…` : name);
  const columns: GridColumn[] = [
    { key: 'a', label: head(a.name), sub: 'net worth' }, { key: 'b', label: head(b.name), sub: 'net worth' }, { key: 'diff', label: 'Difference' },
    { key: 'as', label: head(a.name), sub: 'left over', divide: true }, { key: 'bs', label: head(b.name), sub: 'left over' },
    { key: 'ai', label: head(a.name), sub: 'income', divide: true }, { key: 'bi', label: head(b.name), sub: 'income' },
  ];
  const rows = useMemo(() => {
    const index = (r: ProjectionResult, year: number): number => r.points.findIndex((p) => !p.isNow && p.year === year);
    return cmp.years.flatMap((year): GridRow[] => {
      const i = index(cmp.a, year), qa = cmp.a.points[i], qb = cmp.b.point(year);
      if (!qa || !qb) return [];
      const va = shown(qa, qa.netWorth, real), vb = shown(qb, qb.netWorth, real), diff = vb - va;
      const money = (v: number, signedTone = false) => ({ text: Math.abs(v) < 0.5 ? '–' : compact(v), title: dollars(v), tone: signedTone && v < -0.5 ? 'neg' as const : undefined });
      return [{
        key: String(year), label: <span className={cx('pl-yr', i === at && 'pl-yr--at')} data-i={i}>{pointLabel(qa)}</span>,
        detail: qa.months < 12 ? `${qa.months} months left` : undefined, onLabel: () => onAt(i),
        cells: [
          money(va, true), money(vb, true),
          { text: `${diff >= 0 ? '+' : '−'}${compact(Math.abs(diff))}`, title: dollars(diff), tone: diff < -0.5 ? 'neg' : diff > 0.5 ? 'pos' : 'muted', strong: true },
          money(shown(qa, qa.surplus, real), true), money(shown(qb, qb.surplus, real), true),
          money(shown(qa, qa.gross, real)), money(shown(qb, qb.gross, real)),
        ],
      }];
    });
  }, [cmp, real, at, onAt]);
  return (
    <Panel title="Year by year" detail={`the difference is ${b.name} less ${a.name}${real ? ", in today's dollars" : ''}`} scroll className="pl-years">
      <div ref={wrap} className="pl-years__wrap" onClick={press}>
        <Grid columns={columns} rows={rows} first="6.5rem" width="7rem" corner="Year" />
      </div>
    </Panel>
  );
}
