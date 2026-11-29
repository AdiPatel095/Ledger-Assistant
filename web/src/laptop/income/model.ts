// What the laptop's Income scenes draw: a year of income laid end to end, and the table of income by
// period. The money math is the core's and `app/income/model.ts`'s.

import { periodFigures, periodContext, type StreamModel } from '../../app/income/model.ts';
import { cell, periodId, periodLabel, type Period } from '../../app/plan/model.ts';
import type { IncomeSource, LedgerData, LocalDate, ProjectionResult } from '../../core/index.ts';
import { dollars } from '../../ui/format.ts';
import type { GridCell, GridColumn, GridRow } from '../../ui/grid.tsx';
import type { Piece } from '../kit.tsx';
import { shade } from '../plan/model.ts';

/** A source's stretch of the year's tape: what's kept from it, as amounts along the line. */
export interface SourceSpan { id: string; name: string; color: string; from: number; to: number }

/**
 * One year of income end to end: what's kept from each salary (then its bonus), what RSU vests leave after
 * tax, then what leaves before the bank: the 401k and HSA, and taxes. `bank` is where take-home ends.
 */
export function yearTape(model: StreamModel, at: number, hot: string | null): { pieces: Piece[]; spans: SourceSpan[]; bank: number; gross: number } {
  const pieces: Piece[] = [], spans: SourceSpan[] = [];
  const off = (group: string): boolean => hot !== null && hot !== group;
  let sum = 0, bank = 0;
  for (const r of model.runs) {
    const y = r.years[at], s = r.source;
    if (!y || y.gross < 0.5) continue;
    const from = sum;
    if (s.isRSU) {
      pieces.push({ id: s.id, amount: y.kept, color: r.color, label: s.name, kind: 'hatch', off: off(s.id) });
      sum += y.kept;
    } else {
      pieces.push({ id: s.id, amount: y.kept - y.keptBonus, color: r.color, label: s.name, kind: 'hatch', off: off(s.id) });
      if (y.keptBonus > 0.5) pieces.push({ id: `${s.id}.bonus`, amount: y.keptBonus, color: shade(r.color, 1), label: 'Bonus', kind: 'hatch', off: off(s.id) });
      sum += y.kept;
      bank = sum;
    }
    spans.push({ id: s.id, name: s.name, color: r.color, from, to: sum });
  }
  const t = model.years[at];
  for (const l of model.leaves) {
    const amount = l.values[at] ?? 0;
    if (amount > 0.5) pieces.push({ id: l.id, amount, color: l.color, label: l.label, kind: 'hatch', off: off(l.id) });
  }
  return { pieces, spans, bank, gross: t?.gross ?? 0 };
}

/* ---------------------------------------------------------------------------------------------------- */
// Income by period: the same assembly as the desk design's table (`build` in `app/income/Periods.tsx`),
// from the same model functions; fold the two together when that file is free.

// Income by period as a table is the shared model's.
export { incomeTable } from '../../app/income/model.ts';
