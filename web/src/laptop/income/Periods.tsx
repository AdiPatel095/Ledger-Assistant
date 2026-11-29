import { useMemo, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { briefOf, payEdit, type Preset } from '../../app/income/model.ts';
import { CellEditor } from '../../app/plan/CellEditor.tsx';
import { periodId, periods, type Period } from '../../app/plan/model.ts';
import { usePlanResult, usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type IncomeSource, type LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, share } from '../../ui/format.ts';
import { Grid, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Scene, Tape, useKeys, useScene, Values, type Piece } from '../kit.tsx';
import { TryBar, useTryKeys } from '../trying.tsx';
import { incomeTable } from './model.ts';

/**
 * Income by period. The channel is a year's gross pay as one tape, split into where it goes: taxes, the
 * 401k and HSA, the budget, and what's left over; it is the year of the row the pointer is on. The table
 * runs the periods down its rows (months for three years, then years): what's drawn from savings, each
 * source's pay and bonus, take-home, the budget and what's left. A pay cell is pressed to change that period.
 */
export function PeriodsScene({ shown, onAdd }: { shown: LedgerData; onAdd: (preset?: Preset) => void }) {
  const saved = useLedger((s) => s.current.incomes);
  const savePlan = useLedger((s) => s.savePlan);
  const draft = usePlanView((s) => s.draft);
  const result = usePlanResult();
  const { on } = useScene();
  const [read, setRead] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ source: IncomeSource; period: Period; bonus: boolean } | null>(null);
  const today = LocalDate.today();
  const base = today.year;
  const settings = shown.resolvedSettings;
  const sources = useMemo(() => shown.incomes.filter((i) => i.enabled), [shown]);
  const list = useMemo(() => periods(base, settings.projectionEndYear), [base, settings.projectionEndYear]);
  const table = useMemo(() => {
    const built = incomeTable(shown, result, sources, list, today);
    // Each row's label carries its key, so the pointer can read the period it's on.
    return { columns: built.columns, rows: built.rows.map((r): GridRow => ({ ...r, label: <span className="lt-pl-period" data-k={r.key}>{r.label}</span> })) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, result, sources, list, today.toString()]);
  const grid = useMemo(() => <Grid columns={table.columns} rows={table.rows} first="6.75rem" width="6.5rem" corner="Period"
    onCell={(row: GridRow, column: GridColumn) => {
      const period = list.find((x) => periodId(x) === row.key);
      const bonus = column.key.endsWith('.bonus');
      const source = sources.find((i) => i.id === (bonus ? column.key.slice(0, -6) : column.key));
      if (period && source) setEditing({ source, period, bonus });
    }} />, [table, list, sources]);

  const period = read ? list.find((x) => periodId(x) === read) : undefined;
  const year = period?.year ?? base;
  const brief = useMemo(() => briefOf(shown, year), [shown, year]);
  const whole = Math.max(1, brief.parts.reduce((n, x) => n + x.value, 0));
  const scale = whole * 1.04;
  const pieces = brief.parts.map((x): Piece => ({ id: x.label, amount: x.value, color: x.color, label: x.label, kind: x.hatch ? 'hatch' : 'solid' }));
  const part = hot ? brief.parts.find((x) => x.label === hot) : undefined;
  const net = brief.parts.filter((x) => x.label.startsWith('Budget') || x.label === 'Left over').reduce((n, x) => n + x.value, 0);

  const over = (e: PointerEvent<HTMLDivElement>) => {
    const key = (e.target as HTMLElement).closest('.grid__row')?.querySelector<HTMLElement>('.lt-pl-period')?.dataset.k ?? null;
    if (key !== read) setRead(key);
  };
  useKeys({ a: () => onAdd(), A: () => onAdd() }, on);
  useTryKeys(on);

  return (
    <Scene id="periods" name="By period" className="lt-fc lt-pl lt-inc" tone={brief.left < -0.5 ? 'neg' : undefined}
      figure={<Rolling value={Math.abs(brief.left)} format={dollars} />}
      caption={brief.left < -0.5 ? `more budgeted than comes home in ${year}` : `left of ${year}'s take-home after the budget`}
      aside={(
        <>
          {draft ? <TryBar /> : (
            <div className="lt-facts">
              <Fact label={`Gross pay in ${year}`}><strong>{dollars(brief.gross)}</strong></Fact>
              <Fact label="Take-home"><strong>{dollars(net)}</strong>{brief.gross > 0.5 ? `, ${share(net / brief.gross)} of it` : ''}</Fact>
            </div>
          )}
          <button type="button" className="btn btn--small btn--primary" onClick={() => onAdd()} aria-keyshortcuts="A"><Icon name="add" />Add a source<Key>A</Key></button>
        </>
      )}>
      <Channel>
        <Gutter title={String(year)} label="gross pay, and where it goes" />
        <Line>
          <Tape scale={scale} pieces={pieces} labels hot={hot} dim onHot={setHot} style={{ '--tape-h': '6.25rem' } as CSSProperties} />
          <Axis scale={scale} />
        </Line>
        <Values figure={compact(brief.gross)} note="gross pay" />
      </Channel>

      <Ledger className="lt-table">
        {sources.length === 0 ? (
          <div className="lt-none"><button type="button" className="btn btn--primary" onClick={() => onAdd()}><Icon name="add" />Add an income source</button></div>
        ) : <div className="lt-table__wrap" onPointerMove={over} onPointerLeave={() => setRead(null)}>{grid}</div>}
      </Ledger>

      <Readout show={!!part && on}>
        {part && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': part.color } as CSSProperties} /><strong>{part.label}</strong><span className="num">{dollars(part.value)}</span></span>
            <span className="tiny num">{share(part.value / whole)} of {year}'s gross pay, {dollars(part.value / 12)} a month</span>
          </>
        )}
      </Readout>
      {editing && <CellEditor edit={payEdit(shown, editing.source, editing.period, editing.bonus, base, saved, savePlan)} onClose={() => setEditing(null)} />}
    </Scene>
  );
}
