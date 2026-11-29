import { useMemo, useState, type ReactNode } from '@ledger/view';
import { IncomeSource, LocalDate, type LedgerData, type ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars } from '../../ui/format.ts';
import { Grid, type GridCell, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { Panel } from '../../ui/kit.tsx';
import { CellEditor, type CellEdit } from '../plan/CellEditor.tsx';
import { cell, periodId, periodLabel, periods, type Period } from '../plan/model.ts';
import { incomeTable, payEdit, periodContext, periodFigures } from './model.ts';

interface Editing { source: IncomeSource; period: Period; bonus: boolean }

/**
 * Income by period: months for this year and the next two, then years. First what the plan draws from
 * savings, then each source's gross pay (and bonus), then what's left after tax and after the budget.
 * Pay cells can be pressed to change that period.
 */
export function Periods({ data, saved, result, action }: {
  /** The plan inputs as the area shows them: with a source being tried in or out. */
  data: LedgerData;
  /** The sources as saved: a change to a cell is made to these. */
  saved: IncomeSource[];
  result: ProjectionResult;
  /** What sits at the right of the table's title. */
  action?: ReactNode;
}) {
  const savePlan = useLedger((s) => s.savePlan);
  const [editing, setEditing] = useState<Editing | null>(null);
  const today = LocalDate.today();
  const base = today.year;
  const s = data.resolvedSettings;
  const sources = useMemo(() => data.incomes.filter((i) => i.enabled), [data]);
  const list = useMemo(() => periods(base, s.projectionEndYear), [base, s.projectionEndYear]);

  const table = useMemo(() => build(data, result, sources, list, today), [data, result, sources, list, today.toString()]); // eslint-disable-line react-hooks/exhaustive-deps

  function open(row: GridRow, column: GridColumn) {
    const period = list.find((p) => periodId(p) === row.key);
    const bonus = column.key.endsWith('.bonus');
    const source = sources.find((i) => i.id === (bonus ? column.key.slice(0, -6) : column.key));
    if (period && source) setEditing({ source, period, bonus });
  }

  /** What changing this cell means, and what it holds now. */
  const edit = (e: Editing): CellEdit => payEdit(data, e.source, e.period, e.bonus, base, saved, savePlan);

  return (
    <Panel title="Income by period" detail={`${today.year} to ${s.projectionEndYear}`} scroll className="inc-table" action={action}>
      {sources.length === 0
        ? <p className="empty">No income is included in this plan. Add a source, or turn one back on.</p>
        : <Grid columns={table.columns} rows={table.rows} first="6.75rem" width="6.25rem" corner="Period" onCell={open} />}
      {editing && <CellEditor edit={edit(editing)} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

/** The table's columns and rows, from the shared model. */
const build = incomeTable;

/** A name short enough for a column heading. */
function short(name: string): string {
  return name.length > 26 ? `${name.slice(0, 25).trimEnd()}…` : name;
}
