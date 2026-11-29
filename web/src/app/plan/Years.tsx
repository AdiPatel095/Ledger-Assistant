import { useEffect, useMemo, useRef, type MouseEvent, type RefObject } from '@ledger/view';
import type { ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Grid, type GridCell, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { cx, Panel } from '../../ui/kit.tsx';
import { agesColumn, lineTitle, pointLabel, shown, yearLines } from './model.ts';

/**
 * Keeps the lit row of a year table (the one whose label carries `.pl-yr--at`) in view as the playhead
 * moves, and returns the press handler that moves the playhead to whichever row was pressed.
 */
export function useLitRow(wrap: RefObject<HTMLDivElement | null>, at: number, following: boolean, onAt: (index: number) => void): (e: MouseEvent<HTMLDivElement>) => void {
  useEffect(() => {
    const grid = wrap.current?.querySelector<HTMLElement>('.grid');
    const cell = wrap.current?.querySelector<HTMLElement>('.pl-yr--at')?.closest<HTMLElement>('.grid__label');
    const head = grid?.querySelector<HTMLElement>('.grid__corner');
    if (!grid || !cell || !head) return;
    const box = grid.getBoundingClientRect(), row = cell.getBoundingClientRect();
    const top = row.top - box.top - head.offsetHeight, bottom = row.bottom - box.top;
    const room = row.height * 2;
    let to: number | undefined;
    if (top < room) to = grid.scrollTop + top - room;
    else if (bottom > grid.clientHeight - room) to = grid.scrollTop + bottom - grid.clientHeight + room;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (to !== undefined) grid.scrollTo({ top: Math.max(0, to), behavior: following || still ? 'auto' : 'smooth' });
  }, [wrap, at, following]);
  return (e) => {
    const row = (e.target as HTMLElement).closest('.grid__row');
    const i = row?.querySelector<HTMLElement>('.pl-yr')?.dataset.i;
    if (i !== undefined) onAt(Number(i));
  };
}

/**
 * Every year of the plan as a row: what comes in, what goes out, what's left, and where each kind of
 * account ends the year. The row of the year the playhead is on is lit and kept in view; pressing a row
 * moves the playhead there.
 */
export function Years({ result, real, at, onAt, following }: {
  result: ProjectionResult;
  real: boolean;
  /** The point (row) the playhead is on. */
  at: number;
  onAt: (index: number) => void;
  /** The playhead is moving by itself: keep up with it without easing. */
  following: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const points = result.points;
  const settings = useLedger((s) => s.current).resolvedSettings;
  const ages = useMemo(() => agesColumn(settings), [settings]);
  const lines = useMemo(() => yearLines(points), [points]);
  const columns = useMemo<GridColumn[]>(() => [
    ...(ages ? [{ key: 'ages', label: ages.label, sub: ages.sub }] : []),
    ...lines.map((l) => ({ key: l.key, label: l.label, sub: l.sub, divide: l.divide })),
  ], [lines, ages]);
  const body = useMemo(() => points.map((p) => [
    ...(ages ? [{ text: ages.text(p.year) }] : []),
    ...lines.map((l): GridCell => {
      if (l.flow && p.isNow) return { text: '' };
      const value = shown(p, l.value(p), real);
      return { text: Math.abs(value) < 0.5 ? '–' : compact(value), title: lineTitle(l, p, real), tone: l.tone?.(value), strong: l.strong };
    }),
  ]), [points, lines, real, ages]);

  const rows: GridRow[] = points.map((p, i) => ({
    key: String(p.index),
    label: <span className={cx('pl-yr', i === at && 'pl-yr--at')} data-i={i}>{pointLabel(p)}</span>,
    detail: p.isNow ? 'today' : result.fiYear === p.year ? 'independent' : p.months < 12 ? `${p.months} months` : p.retired ? 'retired' : undefined,
    cells: body[i],
    onLabel: () => onAt(i),
  }));

  const press = useLitRow(wrap, at, following, onAt);

  return (
    <Panel title="Year by year" scroll className="pl-years" detail={real ? "in today's dollars" : undefined}>
      <div ref={wrap} className="pl-years__wrap" onClick={press}>
        <Grid columns={columns} rows={rows} first="5.25rem" width="5.25rem" corner="Year" />
      </div>
    </Panel>
  );
}
