import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import {
  adjustments, giveOwnSetup, keyNumbers, pointLabel, pointWhen, scenarioRows, scenarioSummary, shown, switchScenario, windowPresets, yearIndex,
} from '../../app/plan/model.ts';
import { NewScenario, ScenarioEditor } from '../../app/plan/Scenarios.tsx';
import { usePlanResult, usePlanView } from '../../app/plan/view.ts';
import { useLitRow } from '../../app/plan/Years.tsx';
import { ScenarioComparison, type ProjectionResult, type Scenario } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Grid, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Row, Scene, Tabs, Tape, useKeys, useScene, Values } from '../kit.tsx';
import { RealToggle, Steps, TryBar, useTryKeys } from '../trying.tsx';
import { clamp, moneyCell, ownedPieces } from './model.ts';
import { Years, type YearCol } from '../years.tsx';

type View = 'scenarios' | 'years';

/**
 * The scenarios, and two of them against each other. The channel is the scenario the app is showing and
 * another one as two tapes on one scale, each with its own independence number across it, in the year held;
 * under them, the gap between the two through the years, up where the second is ahead and down where it's
 * behind. The ledger is every scenario (a press shows it everywhere; Against sets the one it's compared
 * with, and resting on a row tries that) beside the milestones of the pair, or the pair year by year.
 */
export function ScenariosScene({ pin, onPin }: { pin: number | null; onPin: (index: number | null) => void }) {
  const data = useLedger((s) => s.data);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const result = usePlanResult();
  const { on } = useScene();
  const wrap = useRef<HTMLDivElement>(null);
  const scenarios = data.scenarios;
  const a = data.activeScenario ?? scenarios[0];
  const [against, setAgainst] = useState<string>();
  const [peek, setPeek] = useState<string | null>(null);
  const [view, setView] = useState<View>('scenarios');
  const [read, setRead] = useState<number | null>(null);
  const [editing, setEditing] = useState<Scenario | 'new' | null>(null);
  const others = scenarios.filter((s) => s.id !== a?.id);
  const b = others.find((s) => s.id === (peek ?? against)) ?? others.find((s) => s.id === against) ?? others[0];

  const cmp = useMemo(() => new ScenarioComparison(result, b ? projection(b) : result), [result, projection, b]);
  const count = Math.min(cmp.a.points.length, cmp.b.points.length);
  const reach = Math.max(yearIndex(cmp.a, cmp.a.fiYear), yearIndex(cmp.b, cmp.b.fiYear));
  const presets = windowPresets(reach, count);
  const end = clamp((presets.find((x) => x.id === 'reach') ?? presets[presets.length - 1]).to - 1, 0, count - 1);
  const rest = clamp(pin ?? (reach > 0 ? Math.min(reach, end) : end), 0, end);
  const at = clamp(read ?? rest, 0, count - 1);
  const pa = cmp.a.points[at], pb = cmp.b.points[at];
  const worth = (r: ProjectionResult, i: number): number => shown(r.points[i], r.points[i].netWorth, real);
  const worthA = worth(cmp.a, at), worthB = worth(cmp.b, at);
  const gap = worthB - worthA;

  // The gap through the years, and one scale for the two tapes.
  const strip = useMemo(() => {
    let top = 0, low = 0, scale = 1;
    const cols: YearCol[] = [];
    for (let i = 0; i <= end; i++) {
      const qa = cmp.a.points[i], qb = cmp.b.points[i];
      const g = worth(cmp.b, i) - worth(cmp.a, i);
      top = Math.max(top, g);
      low = Math.max(low, -g);
      scale = Math.max(scale, shown(qa, qa.assets, real), shown(qb, qb.assets, real), shown(qa, qa.fiNumber, real), shown(qb, qb.fiNumber, real));
      const kind = qa.isNow ? 'solid' as const : 'hatch' as const;
      cols.push({ label: pointLabel(qa), up: [{ id: 'more', amount: Math.max(0, g), color: 'var(--accent)', kind }], down: [{ id: 'less', amount: Math.max(0, -g), color: 'var(--flare)', kind }] });
    }
    const most = Math.max(top, low, 1);
    return { cols, top: Math.max(top * 1.1, most * 0.12), low: low > 0.5 ? Math.max(low * 1.1, most * 0.12) : 0, scale: scale * 1.05 };
    // `worth` reads `real`, which is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmp, end, real]);

  const rows = useMemo(() => scenarioRows(data, result, projection, pa.year, real), [data, result, projection, pa.year, real]);
  const most = Math.max(1, ...rows.map((r) => r.worth)) * 1.05;
  const numbers = useMemo(() => (b ? keyNumbers(cmp, real) : []), [cmp, real, b]);
  const hold = (i: number) => onPin(clamp(i, 0, end));
  const changes = a ? adjustments(a) : '';

  // The pair, year by year.
  const head = (name: string): string => (name.length > 15 ? `${name.slice(0, 14).trimEnd()}…` : name);
  const columns = useMemo<GridColumn[]>(() => (a && b ? [
    { key: 'a', label: head(a.name), sub: 'net worth' }, { key: 'b', label: head(b.name), sub: 'net worth' }, { key: 'diff', label: 'Difference' },
    { key: 'as', label: head(a.name), sub: 'left over', divide: true }, { key: 'bs', label: head(b.name), sub: 'left over' },
    { key: 'ai', label: head(a.name), sub: 'income', divide: true }, { key: 'bi', label: head(b.name), sub: 'income' },
  ] : []), [a, b]);
  const yearRows = useMemo<GridRow[]>(() => (view !== 'years' ? [] : cmp.years.flatMap((year): GridRow[] => {
    const i = yearIndex(cmp.a, year), qa = cmp.a.points[i], qb = cmp.b.point(year);
    if (!qa || !qb) return [];
    const va = shown(qa, qa.netWorth, real), vb = shown(qb, qb.netWorth, real), diff = vb - va;
    return [{
      key: String(year), label: <span className={cx('pl-yr', i === rest && 'pl-yr--at')} data-i={i}>{pointLabel(qa)}</span>,
      detail: qa.months < 12 ? `${qa.months} months left` : undefined,
      cells: [
        moneyCell(va, true), moneyCell(vb, true),
        { text: `${diff >= 0 ? '+' : '−'}${compact(Math.abs(diff))}`, title: dollars(diff), tone: diff < -0.5 ? 'neg' : diff > 0.5 ? 'pos' : 'muted', strong: true },
        moneyCell(shown(qa, qa.surplus, real), true), moneyCell(shown(qb, qb.surplus, real), true),
        moneyCell(shown(qa, qa.gross, real)), moneyCell(shown(qb, qb.gross, real)),
      ],
    }];
  })), [cmp, real, rest, view]);
  const table = useMemo(() => <Grid columns={columns} rows={yearRows} first="6.5rem" width="7rem" corner="Year" />, [columns, yearRows]);
  const press = useLitRow(wrap, rest, false, hold);
  const over = (e: PointerEvent<HTMLDivElement>) => {
    const i = (e.target as HTMLElement).closest('.grid__row')?.querySelector<HTMLElement>('.pl-yr')?.dataset.i;
    const next = i === undefined ? null : Number(i);
    if (next !== read) setRead(next);
  };

  useKeys({
    '[': () => hold(rest - 1), ']': () => hold(rest + 1),
    n: () => setEditing('new'), N: () => setEditing('new'),
    e: () => { if (a) setEditing(a); }, E: () => { if (a) setEditing(a); },
    t: () => setReal(!real), T: () => setReal(!real),
  }, on);
  useTryKeys(on);

  const tape = { '--tape-h': '5.5rem' } as CSSProperties;
  return (
    <Scene id="compare" name="Scenarios" className="lt-fc lt-pl"
      figure={<Rolling value={b ? Math.abs(gap) : worthA} format={compact} />}
      caption={!b ? `net worth ${pointWhen(pa)}, in the one scenario there is`
        : Math.abs(gap) < 0.5 ? `no difference between ${a?.name} and ${b.name} ${pointWhen(pa)}`
        : `${gap > 0 ? 'more' : 'less'} with ${b.name} than with ${a?.name}, ${pointWhen(pa)}`}
      tone={b && gap < -0.5 ? 'neg' : b && gap > 0.5 ? 'pos' : undefined}
      aside={(
        <>
          {draft ? <TryBar /> : b && (
            <div className="lt-facts">
              <Fact label={`${a?.name} independent`}><strong>{cmp.a.fiYear ?? 'Not reached'}</strong></Fact>
              <Fact label={`${b.name} independent`}><strong>{cmp.b.fiYear ?? 'Not reached'}</strong></Fact>
            </div>
          )}
          {b && <Tabs label="What the rows are" value={view} options={[{ value: 'scenarios', label: 'Scenarios' }, { value: 'years', label: 'Year by year' }]} onChange={setView} />}
          <RealToggle />
          <button type="button" className="btn btn--small btn--primary" onClick={() => setEditing('new')} aria-keyshortcuts="N"><Icon name="add" />New scenario<Key>N</Key></button>
        </>
      )}>
      <Channel className="lt-pl-cmp">
        <Gutter title={a?.name ?? 'The plan'} label={`${pa.isNow ? 'owns' : 'would own'} ${pointWhen(pa)}`} />
        <Tape scale={strip.scale} pieces={ownedPieces(pa, real)} limit={shown(pa, pa.fiNumber, real)} target labels style={tape} />
        <Values figure={<Rolling value={worthA} format={compact} />} note="net worth" tone={worthA < -0.5 ? 'neg' : undefined} />

        {b && <Gutter title={b.name} label={peek && peek !== against ? 'tried against it' : 'against it'} />}
        {b && <Tape scale={strip.scale} pieces={ownedPieces(pb, real)} limit={shown(pb, pb.fiNumber, real)} target labels style={tape} />}
        {b && <Values figure={<Rolling value={worthB} format={compact} />} note="net worth" tone={worthB < -0.5 ? 'neg' : undefined} />}

        <span /><Axis scale={strip.scale} /><span />

        {b && (
          <Gutter title={pointLabel(pa)} label={`${b.name} less ${a?.name}`}>
            <Steps label="year" onBack={() => hold(rest - 1)} onOn={() => hold(rest + 1)} back={rest > 0} on={rest < end} />
          </Gutter>
        )}
        {b && (
          <Line>
            <Years cols={strip.cols} top={strip.top} low={strip.low} at={rest} read={read != null && read <= end ? read : null} onRead={setRead} onPick={hold}
              style={{ '--yrs-h': '11.75rem' } as CSSProperties} />
          </Line>
        )}
        {b && (
          <Values>
            <div className="lt-legend lt-pl-key lt-pl-key--one">
              <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />{b.name} ahead</span>
              <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--flare)' } as CSSProperties} />{b.name} behind</span>
            </div>
          </Values>
        )}
      </Channel>

      {view === 'years' && b ? (
        <Ledger className="lt-table">
          <div ref={wrap} className="lt-table__wrap lt-table__wrap--rows" onClick={press} onPointerMove={over} onPointerLeave={() => setRead(null)}>{table}</div>
        </Ledger>
      ) : (
        <Ledger className={cx(b && 'lt-two lt-two--wide')}>
          <div className="lt-two__col">
            <Row head name="Scenario" values={<span>Independent</span>}><Axis scale={most} /></Row>
            {rows.map(({ s, independent, short, worth: w, at: year }) => {
              const showing = s.id === a?.id;
              return (
                <Row key={s.id} name={s.name} sub={scenarioSummary(s)} pressed={showing} hot={!showing && s.id === b?.id} onClick={() => switchScenario(s.id)}
                  onHot={(is) => setPeek(is && !showing ? s.id : null)}
                  values={(
                    <>
                      <span><strong>{independent ?? 'Not reached'}</strong></span>
                      <span className="tiny muted lt-wrap">{compact(w)} by {year}{short !== undefined ? <span className="neg">, short from {short}</span> : ''}</span>
                    </>
                  )}>
                  <div className="lt-pl-scn">
                    <Tape scale={most} pieces={[{ id: s.id, amount: Math.max(0, w), color: 'var(--accent)', kind: pa.isNow ? 'solid' : 'hatch' }]} style={{ '--tape-h': '1.5rem' } as CSSProperties} />
                    {showing ? <span className="lt-pl-scn__on tiny">Showing</span>
                      : <button type="button" className="lt-switch" aria-pressed={s.id === against || (!against && s.id === others[0]?.id)} onClick={() => setAgainst(s.id)}>Against</button>}
                    <button type="button" className="iconbtn" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}><Icon name="edit" /></button>
                  </div>
                </Row>
              );
            })}
            {a && (
              <div className="lt-pl-setup">
                <span>{a.plan ? <><strong>{a.name}</strong> has its own setup</> : <><strong>{a.name}</strong> follows your real plan{changes ? `, with ${changes}` : ''}</>}</span>
                {!a.plan && a.id !== scenarios[0]?.id && (
                  <button type="button" className="btn btn--small" onClick={() => giveOwnSetup(a)}><Icon name="content_copy" />Give {a.name} its own setup</button>
                )}
                <button type="button" className="btn btn--small" onClick={() => setEditing(a)} aria-keyshortcuts="E"><Icon name="edit" />Edit {a.name}<Key>E</Key></button>
              </div>
            )}
          </div>
          {b && (
            <div className="lt-two__col lt-pl-nums">
              <Row head name="Key numbers"><div className="lt-pl-pair"><span className="truncate">{a?.name}</span><span className="truncate">{b.name}</span></div></Row>
              {numbers.map((r) => (
                <Row key={r.label} name={r.label}>
                  <div className="lt-pl-pair num">
                    <span className={cx(r.better < 0 && 'lt-pl-pair__best', r.better > 0 && 'muted')}>{r.a}</span>
                    <span className={cx(r.better > 0 && 'lt-pl-pair__best', r.better < 0 && 'muted')}>{r.b}</span>
                  </div>
                </Row>
              ))}
            </div>
          )}
        </Ledger>
      )}
      {editing === 'new' && <NewScenario onClose={() => setEditing(null)} />}
      {editing && editing !== 'new' && <ScenarioEditor scenario={editing} onClose={() => setEditing(null)} />}
    </Scene>
  );
}
