// A table that scrolls both ways with its header and its first column held in place: the budget by month,
// the plan by year. Cells can be pressed to edit; a table with its periods across can be moved through them
// with the wheel.

import { useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from '@ledger/view';
import { cx } from './kit.tsx';
import './grid.css.js';

/**
 * The wheel moves the table through its periods: down goes later, up comes back, and it comes to rest with a
 * period's edge against the label column. When there are more rows than fit, the wheel over the label column
 * scrolls the rows as usual. A sideways gesture, Shift and pinch are left to the browser.
 */
function useWheelAcross(ref: RefObject<HTMLDivElement | null>, on: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let target = 0, at = 0, frame = 0, idle = 0, heading = 0;
    const room = (): number => el.scrollWidth - el.clientWidth;
    const follow = (): void => {
      // Something else moved the table (a button, the scrollbar): let it.
      if (Math.abs(el.scrollLeft - at) > 2) {
        frame = 0;
        window.clearTimeout(idle);
        return;
      }
      const gap = target - at;
      at = Math.abs(gap) < 0.75 ? target : at + gap * 0.28;
      el.scrollLeft = at;
      frame = at === target ? 0 : requestAnimationFrame(follow);
    };
    const go = (to: number): void => {
      target = Math.min(room(), Math.max(0, to));
      if (still.matches) el.scrollLeft = at = target;
      else if (!frame) frame = requestAnimationFrame(follow);
    };
    // Once the wheel stops: on to the next period's edge, in the direction it was going.
    const settle = (): void => {
      const column = el.querySelector<HTMLElement>('.grid__head')?.getBoundingClientRect().width ?? 0;
      if (!column) return;
      if (!frame) target = at = el.scrollLeft;
      const n = target / column, near = Math.round(n);
      go((Math.abs(n - near) * column < 1.5 ? near : heading > 0 ? Math.ceil(n) : Math.floor(n)) * column);
    };
    const wheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || room() <= 0) return;
      const tall = el.scrollHeight > el.clientHeight + 1;
      if (tall && (e.target as Element).closest('.grid__label, .grid__corner')) return;
      const delta = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientWidth : 1);
      if (!frame) target = at = el.scrollLeft;
      const to = Math.min(room(), Math.max(0, target + delta));
      // At either end with no rows to scroll, the page takes the wheel.
      if (to === target && !tall) return;
      e.preventDefault();
      heading = Math.sign(delta);
      go(to);
      window.clearTimeout(idle);
      idle = window.setTimeout(settle, 140);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', wheel);
      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
    };
  }, [ref, on]);
}

export interface GridColumn {
  key: string;
  label: string;
  /** A second, smaller line under the label ("actual", "2027"). */
  sub?: string;
  /** Shades the whole column: what's already happened, or the period you're in. */
  tone?: 'past' | 'now';
  /** Starts a new block of columns (a rule down its left side). */
  divide?: boolean;
}

export interface GridCell {
  text: string;
  tone?: 'pos' | 'neg' | 'warn' | 'muted';
  strong?: boolean;
  /** Pressing it calls the grid's `onCell`. */
  editable?: boolean;
  /** The value was set by hand for this period (a dot marks it). */
  changed?: boolean;
  title?: string;
}

export interface GridRow {
  key: string;
  label: ReactNode;
  detail?: ReactNode;
  /** A color block before the label. */
  dot?: string;
  /** `section` is a heading across the table, `total` a sum row, `sub` an indented row. */
  kind?: 'section' | 'total' | 'sub';
  /** One cell per column, in the columns' order. A section row has none. */
  cells?: GridCell[];
  onLabel?: () => void;
}

/**
 * `first` is the width of the label column, `width` of every other one (CSS lengths). The grid fills its
 * container and scrolls inside it, so give the container a height.
 */
export function Grid({ columns, rows, first = '14rem', width = '5.75rem', corner, onCell, wheel }: {
  columns: GridColumn[];
  rows: GridRow[];
  first?: string;
  width?: string;
  /** What sits above the label column. */
  corner?: ReactNode;
  onCell?: (row: GridRow, column: GridColumn, anchor: HTMLElement) => void;
  /** For a table whose columns are periods: the wheel moves through them (down is later) instead of down the rows. */
  wheel?: 'across';
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useWheelAcross(scroller, wheel === 'across');
  return (
    <div ref={scroller} className="grid" style={{ '--first': first, '--col': width, '--count': columns.length } as CSSProperties} role="table">
      <div className="grid__row grid__row--head" role="row">
        <div className="grid__corner label" role="columnheader">{corner}</div>
        {columns.map((c) => (
          <div key={c.key} className={cx('grid__head', c.tone && `grid__col--${c.tone}`, c.divide && 'grid__col--divide')} role="columnheader">
            <span className="grid__headlabel">{c.label}</span>
            {c.sub && <span className="grid__headsub">{c.sub}</span>}
          </div>
        ))}
      </div>
      {rows.map((r) => (
        <div key={r.key} className={cx('grid__row', r.kind && `grid__row--${r.kind}`)} role="row">
          {r.onLabel ? (
            <button type="button" className="grid__label" role="rowheader" onClick={r.onLabel}><GridLabel row={r} /></button>
          ) : (
            <div className="grid__label" role="rowheader"><GridLabel row={r} /></div>
          )}
          {r.kind === 'section' ? <div className="grid__fill" /> : columns.map((c, i) => {
            const cell = r.cells?.[i];
            const className = cx('grid__cell num', c.tone && `grid__col--${c.tone}`, c.divide && 'grid__col--divide', cell?.tone, cell?.strong && 'grid__cell--strong', cell?.changed && 'grid__cell--changed');
            return cell?.editable && onCell
              ? <button key={c.key} type="button" className={cx(className, 'grid__cell--edit')} role="cell" title={cell.title} onClick={(e) => onCell(r, c, e.currentTarget)}>{cell.text}</button>
              : <div key={c.key} className={className} role="cell" title={cell?.title}>{cell?.text ?? ''}</div>;
          })}
        </div>
      ))}
    </div>
  );
}

function GridLabel({ row }: { row: GridRow }) {
  return (
    <>
      {row.dot && <span className="row__dot" style={{ background: row.dot }} />}
      <span className="grid__name">
        <span className="truncate" style={{ display: 'block' }}>{row.label}</span>
        {row.detail != null && <span className="grid__detail truncate" style={{ display: 'block' }}>{row.detail}</span>}
      </span>
    </>
  );
}
