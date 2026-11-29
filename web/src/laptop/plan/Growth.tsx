import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { AccountEditor } from '../../app/plan/Accounts.tsx';
import { CellEditor } from '../../app/plan/CellEditor.tsx';
import { contributionEdit, GROWTH_GROUPS, layerColor, periodId, periods, periodTitle, pointLabel, windowPresets, yearIndex, type Period } from '../../app/plan/model.ts';
import { usePlanResult } from '../../app/plan/view.ts';
import { LocalDate, type Account, type Bucket, type ProjectionPoint } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Grid, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Gutter, Ledger, Line, Readout, Scene, Tabs, Tape, useScene, Values, type Piece } from '../kit.tsx';
import { TryBar, useTryKeys } from '../trying.tsx';
import { clamp, growthTable, shade } from './model.ts';
import { Years, type YearCol } from '../years.tsx';

/**
 * Account growth by period, one kind of account at a time. The channel is that kind through the years: a
 * column a year of where each account stands, with what's drawn out that year hanging under it; then the
 * period the pointer is on in the table, account by account, as one tape. The table runs the periods down
 * its rows (months for three years, then years); a planned contribution is pressed to change it.
 */
export function GrowthScene({ bucket, onBucket, pin }: { bucket: Bucket; onBucket: (bucket: Bucket) => void; pin: number | null }) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const result = usePlanResult();
  const { on } = useScene();
  const wrap = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ account: Account; period: Period } | null>(null);
  const [adding, setAdding] = useState(false);
  const today = LocalDate.today();
  const base = today.year;
  const settings = data.resolvedSettings;

  const groups = GROWTH_GROUPS.filter((g) => g.bucket !== 'property' || result.accounts.some((a) => a.bucket === 'property'));
  const group = groups.find((g) => g.bucket === bucket) ?? groups[0];
  const list = useMemo(() => periods(base, settings.projectionEndYear), [base, settings.projectionEndYear]);
  const accounts = useMemo(() => result.accounts.filter((a) => a.bucket === group.bucket), [result, group.bucket]);
  const sources = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data]);
  const color = layerColor(group.bucket);
  const table = useMemo(() => {
    const built = growthTable(data, result, accounts, list, today);
    // Each row's label carries its key, so the pointer can read the period it's on.
    const rows = built.rows.map((r): GridRow => ({ ...r, label: <span className="lt-pl-period" data-k={r.key}>{r.label}</span> }));
    return { columns: built.columns, rows };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, result, accounts, list, today.toString()]);
  const grid = useMemo(() => <Grid columns={table.columns} rows={table.rows} first="6.75rem" width="6.5rem" corner="Period"
    onCell={(row: GridRow, column: GridColumn) => {
      const period = list.find((x) => periodId(x) === row.key);
      const account = data.accounts.find((a) => `${a.id}.plan` === column.key);
      if (period && account) setEditing({ account, period });
    }} />, [table, list, data]);

  // The years as columns: the window the plan's front opens on, or forty years of it.
  const points = result.points;
  const reach = yearIndex(result, result.fiYear);
  const presets = windowPresets(reach, points.length);
  const end = clamp((presets.find((x) => x.id === 'forty') ?? presets[presets.length - 1]).to - 1, 0, points.length - 1);
  const strip = useMemo(() => {
    let top = 1, low = 0;
    const cols = points.slice(0, end + 1).map((p): YearCol => {
      let sum = 0;
      const up = accounts.map((a, n) => {
        const balance = Math.max(0, p.accounts.get(a.id)?.balance ?? 0);
        sum += balance;
        const held = sources.get(a.id)?.isHeld(p.year) ?? false;
        return { id: a.id, amount: balance, color: shade(color, n), kind: held ? 'line' as const : p.isNow ? 'solid' as const : 'hatch' as const };
      });
      const out = p.isNow ? 0 : p.withdrawnFrom(accounts);
      top = Math.max(top, sum);
      low = Math.max(low, out);
      return { label: pointLabel(p), up, down: [{ id: 'out', amount: out, color: 'var(--flare)' }], shade: p.retired && !p.isNow };
    });
    top *= 1.06;
    return { cols, top, low: low > 0.5 ? Math.max(low * 1.1, top * 0.08) : 0 };
  }, [points, end, accounts, sources, color]);

  // The period in view: the row under the pointer, else the year held on the plan's front (today when none is).
  const period = read && read !== 'now' ? list.find((x) => periodId(x) === read) : undefined;
  // With no year held, the year independence comes (where the plan's front rests too), else the last year shown.
  const resting = pin ?? (reach > 0 ? Math.min(reach, end) : end);
  const held = resting > 0 && resting < points.length ? points[resting] : undefined;
  const point: ProjectionPoint = (read === 'now' ? result.first : period ? (period.month ? result.point(period.month) : result.point(period.year)) : held) ?? result.first;
  const at = point.isNow ? 0 : clamp(yearIndex(result, point.year), 0, end);
  const pieces = accounts.map((a, n): Piece => {
    const waits = sources.get(a.id)?.isHeld(point.year) ?? false;
    return { id: a.id, amount: Math.max(0, point.accounts.get(a.id)?.balance ?? 0), color: shade(color, n), label: a.name, kind: waits ? 'line' : point.isNow ? 'solid' : 'hatch' };
  });
  const total = accounts.reduce((n, a) => n + ((sources.get(a.id)?.isHeld(point.year) ?? false) ? 0 : point.accounts.get(a.id)?.balance ?? 0), 0);
  const out = point.isNow ? 0 : point.withdrawnFrom(accounts);
  const when = point.isNow ? 'today' : period?.month ? `by the end of ${periodTitle(period)}` : `by the end of ${point.year}`;
  const flow = hot ? point.accounts.get(hot) : undefined;
  const account = hot ? accounts.find((a) => a.id === hot) : undefined;

  const over = (e: PointerEvent<HTMLDivElement>) => {
    const key = (e.target as HTMLElement).closest('.grid__row')?.querySelector<HTMLElement>('.lt-pl-period')?.dataset.k ?? null;
    if (key !== read) setRead(key);
  };
  useTryKeys(on);

  return (
    <Scene id="growth" name="Account growth" className="lt-fc lt-pl"
      figure={<Rolling value={total} format={compact} />} caption={`in ${group.title === '401k and HSA' ? 'the 401k and HSA' : group.title.toLowerCase()} ${when}`}
      aside={(
        <>
          <TryBar />
          <Tabs label="Kind of account" value={group.bucket} options={groups.map((g) => ({ value: g.bucket, label: g.title }))} onChange={onBucket} />
        </>
      )}>
      <Channel>
        <Gutter title="By year" label={`${base} to ${points[end].year}`} />
        <Line>
          <Years cols={strip.cols} top={strip.top} low={strip.low} at={at} hot={hot} onHot={setHot} style={{ '--yrs-h': '10.5rem' } as CSSProperties} />
        </Line>
        <Values>
          <div className="lt-legend lt-pl-key">
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': color } as CSSProperties} />Where it stands</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--flare)' } as CSSProperties} />Drawn out</span>
            {accounts.some((a) => sources.get(a.id)?.heldUntil !== undefined) && <span><span className="lt-pl-key__box" />Not counted yet</span>}
          </div>
        </Values>

        <Gutter title={point.isNow ? 'Now' : period?.month ? periodTitle(period) : String(point.year)} label={point.retired && !point.isNow ? 'retired' : 'account by account'} />
        <Line>
          <Tape scale={strip.top} pieces={pieces} labels hot={hot} dim onHot={setHot} style={{ '--tape-h': '4.25rem' } as CSSProperties} />
          <Axis scale={strip.top} />
        </Line>
        <Values figure={compact(total)} note={out > 0.5 ? `${compact(out)} drawn out` : 'in all'} />
      </Channel>

      <Ledger className="lt-table">
        {accounts.length === 0 ? (
          <div className="lt-none"><button type="button" className="btn btn--primary" onClick={() => setAdding(true)}><Icon name="add" />Add an account</button></div>
        ) : <div ref={wrap} className="lt-table__wrap" onPointerMove={over} onPointerLeave={() => setRead(null)}>{grid}</div>}
      </Ledger>

      <Readout show={!!account && on}>
        {account && (
          <>
            <span className="lt-readout__line"><strong>{account.name}</strong><span className="num">{dollars(flow?.balance ?? 0)}</span></span>
            {flow && !point.isNow && <span className="tiny num">{dollars(flow.added)} added, {dollars(flow.growth)} growth{flow.withdrawn > 0.5 ? `, ${dollars(flow.withdrawn)} drawn out` : ''}</span>}
          </>
        )}
      </Readout>
      {editing && <CellEditor edit={contributionEdit(data, editing.account, editing.period, base, savePlan)} onClose={() => setEditing(null)} />}
      {adding && <AccountEditor account={undefined} onClose={() => setAdding(false)} />}
    </Scene>
  );
}
