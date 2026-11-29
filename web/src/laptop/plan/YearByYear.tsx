import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { agesColumn, lineTitle, pointLabel, shown, windowPresets, yearIndex, yearLines } from '../../app/plan/model.ts';
import { usePlanResult, usePlanView } from '../../app/plan/view.ts';
import { useLitRow } from '../../app/plan/Years.tsx';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, share } from '../../ui/format.ts';
import { Grid, type GridCell, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { cx, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Callout, Channel, Fact, Gutter, Ledger, Readout, Scene, Tape, useKeys, useScene, Values } from '../kit.tsx';
import { RealToggle, Steps, TryBar, useTryKeys } from '../trying.tsx';
import { clamp, yearFlows } from './model.ts';

/**
 * One year of the plan as two tapes on one scale: what came in (income, and anything drawn from accounts)
 * over what went out (taxes, spending, life events, debt, what's paid in to accounts). The difference in
 * their lengths is what the year leaves over. Under them, every year as a row: the row the pointer is on is
 * the year on the tapes; a press, or the arrows, holds a year.
 */
export function YearByYearScene({ pin, onPin }: { pin: number | null; onPin: (index: number | null) => void }) {
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const result = usePlanResult();
  const { on } = useScene();
  const rem = useRem();
  const wrap = useRef<HTMLDivElement>(null);
  const [went, { width }] = useSize<HTMLDivElement>();
  const [read, setRead] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null);

  const points = result.points, last = points.length - 1;
  const reach = yearIndex(result, result.fiYear);
  // "Now" has no year of money behind it: the tapes start at the first year.
  const rest = clamp(pin ?? (reach > 0 ? reach : 1), Math.min(1, last), last);
  const at = clamp(read ?? rest, Math.min(1, last), last);
  const p = points[at];
  const f = useMemo(() => yearFlows(p, real), [p, real]);
  // One scale for the years the plan's front shows, so a year's tapes can be read against the next one's.
  const scale = useMemo(() => {
    const presets = windowPresets(reach, points.length);
    const far = Math.max(at, (presets.find((x) => x.id === 'reach') ?? presets[presets.length - 1]).to - 1);
    let most = 1;
    for (let i = 1; i <= Math.min(far, last); i++) {
      const y = yearFlows(points[i], real);
      most = Math.max(most, y.in, y.out);
    }
    return most * 1.04;
  }, [points, reach, at, last, real]);

  const settings = useLedger((s) => s.current).resolvedSettings;
  const ages = useMemo(() => agesColumn(settings), [settings]);
  const lines = useMemo(() => yearLines(points), [points]);
  const columns = useMemo<GridColumn[]>(() => [
    ...(ages ? [{ key: 'ages', label: ages.label, sub: ages.sub }] : []),
    ...lines.map((l) => ({ key: l.key, label: l.label, sub: l.sub, divide: l.divide })),
  ], [lines, ages]);
  const body = useMemo(() => points.map((q) => [
    ...(ages ? [{ text: ages.text(q.year) }] : []),
    ...lines.map((l): GridCell => {
      if (l.flow && q.isNow) return { text: '' };
      const value = shown(q, l.value(q), real);
      return { text: Math.abs(value) < 0.5 ? '–' : compact(value), title: lineTitle(l, q, real), tone: l.tone?.(value), strong: l.strong };
    }),
  ]), [points, lines, real, ages]);
  const hold = (i: number) => onPin(clamp(i, Math.min(1, last), last));
  const rows = useMemo<GridRow[]>(() => points.map((q, i) => ({
    key: String(q.index),
    label: <span className={cx('pl-yr', i === rest && 'pl-yr--at')} data-i={i}>{pointLabel(q)}</span>,
    detail: q.isNow ? 'today' : result.fiYear === q.year ? 'independent' : q.months < 12 ? `${q.months} months` : q.retired ? 'retired' : undefined,
    cells: body[i],
    // Only when the held year or the figures change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [points, body, rest, result.fiYear]);
  const table = useMemo(() => <Grid columns={columns} rows={rows} first="6.75rem" width="5.5rem" corner="Year" />, [columns, rows]);
  const press = useLitRow(wrap, rest, false, hold);
  const over = (e: PointerEvent<HTMLDivElement>) => {
    const i = (e.target as HTMLElement).closest('.grid__row')?.querySelector<HTMLElement>('.pl-yr')?.dataset.i;
    const next = i === undefined ? null : Number(i);
    if (next !== read) setRead(next);
  };

  const left = shown(p, p.surplus, real), net = shown(p, p.netWorth, real);
  const gap = f.in - f.out;
  const part = p.fiNumber > 0 ? p.netWorth / p.fiNumber : 0;
  const piece = hot ? [...f.came, ...f.went].find((x) => x.id === hot) : undefined;

  useKeys({
    '[': () => hold(rest - 1), ']': () => hold(rest + 1), ArrowUp: () => hold(rest - 1), ArrowDown: () => hold(rest + 1),
    k: () => hold(rest - 1), j: () => hold(rest + 1), K: () => hold(rest - 1), J: () => hold(rest + 1),
    t: () => setReal(!real), T: () => setReal(!real),
  }, on);
  useTryKeys(on);

  return (
    <Scene id="years" name="Year by year" className="lt-fc lt-pl" tone={left < -0.5 ? 'neg' : undefined}
      figure={<Rolling value={Math.abs(left)} format={compact} />}
      caption={left < -0.5 ? `more went out than came in, in ${p.year}` : `left over in ${p.year}${p.retired ? ', retired' : ''}`}
      aside={(
        <>
          {draft ? <TryBar /> : (
            <div className="lt-facts">
              <Fact label={`Net worth by the end of ${p.year}`} tone={net < -0.5 ? 'neg' : undefined}><strong>{compact(net)}</strong></Fact>
              <Fact label="Independence" tone={part >= 1 ? 'pos' : undefined}><strong>{part >= 1 ? 'Reached' : share(part)}</strong>{part >= 1 ? '' : ` of ${compact(shown(p, p.fiNumber, real))}`}</Fact>
              {p.savingsRate !== undefined && <Fact label="Saved"><strong>{share(p.savingsRate)}</strong> of take-home</Fact>}
            </div>
          )}
          <RealToggle />
        </>
      )}>
      <Channel className="lt-pl-flows">
        <Gutter title="Came in" label={`in ${p.year}${p.months < 12 ? `, ${p.months} months` : ''}`} />
        <Tape scale={scale} pieces={f.came} labels hot={hot} dim onHot={setHot} style={{ '--tape-h': '4rem' } as CSSProperties} />
        <Values figure={compact(f.in)} note={p.withdrawn > 0.5 ? `${compact(shown(p, p.withdrawn, real))} of it drawn` : 'income'} />

        <Gutter title="Went out" label={p.retired ? 'retired' : 'and was paid in'}>
          <Steps label="year" onBack={() => hold(rest - 1)} onOn={() => hold(rest + 1)} back={rest > 1} on={rest < last} />
        </Gutter>
        <div ref={went}>
          <Tape scale={scale} pieces={f.went} limit={f.in} labels hot={hot} dim onHot={setHot} style={{ '--tape-h': '4rem' } as CSSProperties}>
            {gap > 0.5 && (gap / scale) * width >= 8.5 * rem && <Callout scale={scale} from={f.out} to={f.in}>{compact(gap)} left over</Callout>}
          </Tape>
        </div>
        <Values figure={compact(f.out)} note={gap < -0.5 ? `${compact(-gap)} unfunded` : 'out and paid in'} tone={gap < -0.5 ? 'neg' : undefined} />

        <span /><Axis scale={scale} /><span />
      </Channel>

      <Ledger className="lt-table">
        <div ref={wrap} className="lt-table__wrap lt-table__wrap--rows" onClick={press} onPointerMove={over} onPointerLeave={() => setRead(null)}>{table}</div>
      </Ledger>

      <Readout show={!!piece && on}>
        {piece && (
          <span className="lt-readout__line">
            <span className="lt-swatch" style={{ '--c': piece.color } as CSSProperties} /><strong>{piece.label}</strong><span className="num">{dollars(piece.amount)}</span>
          </span>
        )}
        {piece && <span className="tiny num">{share(piece.amount / Math.max(1, f.in))} of what came in, in {p.year}</span>}
      </Readout>
    </Scene>
  );
}
