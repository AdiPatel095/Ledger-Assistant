// What the laptop Card credits draws on top of the area's own model (`app/credits/model.ts`): each benefit's
// year as money (used, lapsed, open now, still to come), a benefit's periods as the pieces of a tape, and
// which periods share a stretch of dates. Nothing here decides what counts toward a benefit; the core does.

import type { PeriodCell, Track } from '../../app/credits/model.ts';
import type { CardCreditDashboard, CardCreditUsage, LocalDate } from '../../core/index.ts';
import type { Piece } from '../kit.tsx';

/** What a period came to: what was used of its allowance, and what's left of it. */
export function split(cell: PeriodCell): { used: number; rest: number } {
  const used = Math.min(cell.period.limit, cell.used);
  return { used, rest: cell.period.limit - used };
}

/** A benefit's year in dollars, by what became of each period's allowance. */
export interface Fate {
  /** Every period's allowance. */
  year: number;
  used: number;
  /** Unused in periods that have ended. */
  lapsed: number;
  /** Unused in the period running now. */
  open: number;
  /** The allowance of periods still to start. */
  later: number;
}

export function fateOf(t: Track): Fate {
  const out: Fate = { year: 0, used: 0, lapsed: 0, open: 0, later: 0 };
  for (const cell of t.cells) {
    const { used, rest } = split(cell);
    out.year += cell.period.limit;
    out.used += used;
    if (cell.state === 'past') out.lapsed += rest;
    else if (cell.state === 'now') out.open += rest;
    else out.later += rest;
  }
  return out;
}

/** A benefit the card's statement measures: its credits post to the card. */
export const measured = (t: Track): boolean => t.usage.benefit.automatic;

/** A period's piece on a tape names its period: "<benefit>:<first month>", then what the piece is. */
export const cellOf = (piece: string): string => piece.slice(0, piece.lastIndexOf('/'));

/**
 * A benefit's year as the pieces of a tape, period after period: in each, what was used is solid, and the rest
 * of its allowance is an empty outline once it has lapsed, a bright outline while it's open, hatching while
 * it's still to come. `lit` is the periods a window of dates has lit; the others stand back.
 */
export function periodPieces(t: Track, lit?: Set<string>): Piece[] {
  const tracked = measured(t);
  return t.cells.flatMap((cell): Piece[] => {
    const { used, rest } = tracked ? split(cell) : { used: 0, rest: cell.period.limit };
    const off = !!lit && !lit.has(cell.key);
    return [
      { id: `${cell.key}/used`, amount: used, color: t.color, first: true, off },
      {
        id: `${cell.key}/rest`, amount: rest, off, first: used < 0.005,
        color: !tracked || cell.state === 'past' ? 'var(--ink-3)' : t.color,
        kind: tracked && cell.state === 'ahead' ? 'hatch' : 'line',
      },
    ];
  });
}

/** Every period, on any benefit, that shares dates with this one: the same window of the year. */
export function windowOf(tracks: Track[], cell: PeriodCell): Set<string> {
  const { start, end } = cell.period;
  const out = new Set<string>();
  for (const t of tracks) {
    for (const c of t.cells) if (!c.period.end.isBefore(start) && !c.period.start.isAfter(end)) out.add(c.key);
  }
  return out;
}

/**
 * What a window of dates holds across the measured benefits. A period that runs longer than the window (a
 * year-long allowance under a month) is in play for only what was still unused when the window began, and
 * only the credits dated inside the window count as used in it. So "in play" is what could be used in those
 * dates, and "used" is what was.
 */
export function windowSums(tracks: Track[], lit: Set<string>, window: { start: LocalDate; end: LocalDate }): { limit: number; used: number } {
  let limit = 0, used = 0;
  for (const t of tracks) {
    if (!measured(t)) continue;
    for (const c of t.cells) {
      if (!lit.has(c.key)) continue;
      let before = 0, within = 0;
      for (const e of c.entries) {
        if (e.benefitDate.isBefore(window.start)) before += e.amount;
        else if (!e.benefitDate.isAfter(window.end)) within += e.amount;
      }
      const open = Math.max(0, c.period.limit - Math.max(0, before));
      limit += open;
      used += Math.min(open, Math.max(0, within));
    }
  }
  return { limit, used };
}

/** The period a piece belongs to, among every benefit's. */
export function findCell(tracks: Track[], key: string | null): { track: Track; cell: PeriodCell } | undefined {
  if (!key) return undefined;
  for (const track of tracks) {
    const cell = track.cells.find((c) => c.key === key);
    if (cell) return { track, cell };
  }
  return undefined;
}

/** What posted to the card this year, benefit by benefit, for the year's tape of credits. */
export function postedBy(dashboard: CardCreditDashboard, today: LocalDate): { usage: CardCreditUsage; amount: number }[] {
  return dashboard.usages
    .map((usage) => ({ usage, amount: usage.entries.reduce((n, e) => n + (e.transaction.date.year === today.year ? e.amount : 0), 0) }))
    .filter((p) => p.amount > 0.005);
}
