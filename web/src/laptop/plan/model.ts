// What the laptop's Plan scenes draw, worked out from the projection: the years as columns, a year's
// money end to end, and the two tables (account growth, two scenarios by year). The numbers are the core's
// and `app/plan/model.ts`'s; this only lays them out for this design.

import { cell, bucketValue, LAYERS, periodId, periodLabel, plannedContribution, pointLabel, shown, type Period } from '../../app/plan/model.ts';
import {
  AccountFlow,
  type Account, type LedgerData, type LocalDate, type ProjectedAccount, type ProjectionPoint, type ProjectionResult,
} from '../../core/index.ts';
import { compact, dollars, percent } from '../../ui/format.ts';
import type { GridCell, GridColumn, GridRow } from '../../ui/grid.tsx';
import type { Piece } from '../kit.tsx';
import type { YearCol } from '../years.tsx';

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The choices of how many years are shown, by the names that fit the head of a scene. */
export const WINDOW_LABEL: Record<string, string> = { ten: '10 years', forty: '40 years', all: 'Whole plan' };

/** The plan's years as columns: what you'd own by kind, what's owed or unfunded under zero, the independence number across. */
export interface PlanStrip { cols: YearCol[]; top: number; low: number; owes: boolean }

export function planStrip(points: ProjectionPoint[], end: number, real: boolean, saved?: ProjectionPoint[]): PlanStrip {
  let top = 1, low = 0;
  const cols = points.slice(0, end + 1).map((p, i): YearCol => {
    const was = saved?.[i];
    const ghost = was ? shown(was, was.assets, real) : undefined;
    const line = shown(p, p.fiNumber, real);
    const debt = shown(p, p.debt, real), short = shown(p, p.shortfall, real);
    top = Math.max(top, shown(p, p.assets, real), line, ghost ?? 0);
    low = Math.max(low, debt + short);
    return {
      label: pointLabel(p),
      up: LAYERS.map((l) => ({ id: l.id, amount: shown(p, bucketValue(p, l.id), real), color: l.color, kind: p.isNow ? 'solid' as const : 'hatch' as const })),
      down: [
        { id: 'debt', amount: debt, color: 'var(--ink-2)', kind: p.isNow ? 'solid' as const : 'hatch' as const },
        { id: 'short', amount: short, color: 'var(--flare)' },
      ],
      line, ghost, shade: p.retired && !p.isNow,
    };
  });
  top *= 1.07;
  return { cols, top, low: low > 0.5 ? Math.max(low * 1.12, top * 0.06) : 0, owes: low > 0.5 };
}

/** What you'd own at one point, by kind, end to end. Today is solid; every later year is a forecast. */
export function ownedPieces(p: ProjectionPoint, real: boolean): Piece[] {
  return LAYERS.map((l) => ({ id: l.id, amount: Math.max(0, shown(p, bucketValue(p, l.id), real)), color: l.color, label: l.label, kind: p.isNow ? 'solid' as const : 'hatch' as const }));
}

/** What hangs under zero at one point: debt still owed, then spending the plan couldn't fund. */
export function owedPieces(p: ProjectionPoint, real: boolean): Piece[] {
  return [
    { id: 'debt', amount: Math.max(0, shown(p, p.debt, real)), color: 'var(--ink-2)', label: 'Debt', kind: p.isNow ? 'solid' as const : 'hatch' as const },
    { id: 'short', amount: Math.max(0, shown(p, p.shortfall, real)), color: 'var(--flare)', label: 'Unfunded', kind: 'hatch' as const },
  ];
}

/** A year's money as two lines: what came in, and what went out. The difference in their lengths is what was left over. */
export interface YearFlows { came: Piece[]; went: Piece[]; in: number; out: number }

export function yearFlows(p: ProjectionPoint, real: boolean): YearFlows {
  const v = (n: number): number => Math.max(0, shown(p, n, real));
  const piece = (id: string, amount: number, color: string, label: string): Piece => ({ id, amount: v(amount), color, label, kind: 'hatch' });
  const came = [piece('gross', p.gross, 'var(--accent)', 'Income')];
  if (p.events < -0.5) came.push(piece('windfall', -p.events, 'var(--c1)', 'Life events'));
  if (p.withdrawn > 0.5) came.push(piece('withdrawn', p.withdrawn, 'var(--c5)', 'Drawn'));
  const went = [piece('taxes', p.taxes, 'var(--ink-2)', 'Taxes'), piece('spending', p.spending, 'var(--c2)', 'Spending')];
  if (p.events > 0.5) went.push(piece('events', p.events, 'var(--c3)', 'Life events'));
  if (p.debtPayments > 0.5) went.push(piece('debt', p.debtPayments, 'var(--c7)', 'Debt payments'));
  if (p.contributions > 0.5) went.push(piece('paid', p.contributions, 'var(--c0)', 'Paid in'));
  const sum = (list: Piece[]): number => list.reduce((n, x) => n + x.amount, 0);
  return { came, went, in: sum(came), out: sum(went) };
}

/** A shade of a color for the second, fourth… of several things that share it (accounts of one kind). */
export const shade = (color: string, nth: number): string => (nth % 2 ? `color-mix(in oklch, ${color} 70%, transparent)` : color);

/* ---------------------------------------------------------------------------------------------------- */
// The account growth table is the shared model's.
export { growthTable } from '../../app/plan/model.ts';

/** A table cell of a projected amount: short, with the whole amount as its title. */
export function moneyCell(value: number, signedTone = false): GridCell {
  return { text: Math.abs(value) < 0.5 ? '–' : compact(value), title: dollars(value), tone: signedTone && value < -0.5 ? 'neg' : undefined };
}
