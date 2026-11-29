// The years as an instrument, for the three areas that run through them (Plan, Income, Life events): a strip
// of columns, one a year, on the scene's middle column, and the marks that stand along it. The pointer
// reads a year anywhere on the strip; a mark is pressed to open what it stands for, or carried to another
// year to try it there.

import { useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from '@ledger/view';
import { keepPointer } from '../app/plan/motion.ts';
import { cx, Icon, useRem, useSize } from '../ui/kit.tsx';
import './years.css.js';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/** One amount in a year's column. */
export interface YearPart {
  id: string;
  /** What it belongs to (a kind of account, a source, an event): what `hot` names. Its own id when left out. */
  group?: string;
  amount: number;
  color: string;
  /** Solid is what happened, hatching is forecast, an outline is counted apart (the default is hatching). */
  kind?: 'solid' | 'hatch' | 'line';
}

/** One year of the strip. */
export interface YearCol {
  label: string;
  /** Stacked up from zero, in order. */
  up: YearPart[];
  /** Hanging below zero, in order. */
  down?: YearPart[];
  /** A mark across the column: the plan, or a number to reach. */
  line?: number;
  /** A dotted mark across it: the same year as saved, while a change is tried. */
  ghost?: number;
  /** Stands back a little (retired years). */
  shade?: boolean;
  /** Its name always shows under it (the years something begins or ends). */
  tick?: boolean;
}

/**
 * A column a year, to one dollar scale: `top` is the amount at the top edge, `low` the amount at the bottom
 * edge below zero. `at` is the year held, `read` the one the pointer is on; with `cut`, the years after the
 * one in view stand back. `slim` is the same years as a row of a ledger: no names under it.
 */
export function Years({ cols, top, low = 0, at, read, cut, hot, slim, live, onRead, onPick, onHot, className, style, children }: {
  cols: YearCol[];
  top: number;
  low?: number;
  at?: number | null;
  read?: number | null;
  cut?: boolean;
  /** The group the pointer is on, here or elsewhere in the scene: the others stand back. */
  hot?: string | null;
  slim?: boolean;
  /** Something is being dragged: the columns follow without easing. */
  live?: boolean;
  onRead?: (index: number | null) => void;
  /** A press, or a drag along the years. */
  onPick?: (index: number) => void;
  onHot?: (group: string | null) => void;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const [box, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const held = useRef(false);
  const n = cols.length;
  const up = Math.max(top, 1e-9), down = Math.max(low, 0);
  const zero = down / (up + down);
  const view = read ?? at ?? null;

  const index = (e: PointerEvent<HTMLDivElement>): number => {
    const b = e.currentTarget.getBoundingClientRect();
    return clamp(Math.floor(((e.clientX - b.left) / Math.max(1, b.width)) * n), 0, n - 1);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const i = index(e);
    if (onRead && i !== read) onRead(i);
    if (held.current && onPick && i !== at) onPick(i);
    if (onHot) {
      const group = (e.target as HTMLElement).closest<HTMLElement>('[data-part]')?.dataset.part ?? null;
      if (group !== (hot ?? null)) onHot(group);
    }
  };
  const leave = () => {
    onRead?.(null);
    onHot?.(null);
  };

  // Which years are named: the ones that must be, else every so many, as the width allows.
  const named = useMemo(() => {
    const out = new Set<number>();
    if (slim || !width || !n) return out;
    const room = 2.75 * rem, step = width / n;
    if (cols.some((c) => c.tick)) {
      let last = -Infinity;
      cols.forEach((c, i) => {
        if (!c.tick || (i - last) * step < room) return;
        out.add(i);
        last = i;
      });
      return out;
    }
    const every = [1, 2, 5, 10, 20, 25, 50].find((k) => step * k >= room) ?? 50;
    // A first column that isn't a year ("Now") keeps its name, and the years too close to it give theirs up.
    const lead = !Number.isFinite(Number(cols[0].label));
    cols.forEach((c, i) => {
      const year = Number(c.label);
      if (Number.isFinite(year) ? year % every === 0 && (!lead || i * step >= room * 0.8) : i === 0) out.add(i);
    });
    return out;
  }, [cols, slim, width, n, rem]);

  // A year's name gives way to the name of the year held or read, when that one stands too close to it.
  const crowds = (i: number): boolean => [at, read].some((x) => x != null && x !== i && Math.abs(x - i) * (width / Math.max(1, n)) < 2.4 * rem);

  return (
    <div className={cx('lt-yrs', slim && 'lt-yrs--slim', live && 'lt-yrs--live', className)} style={{ '--n': n, ...style } as CSSProperties}>
      <div ref={box} className={cx('lt-yrs__plot', onPick && 'lt-yrs__plot--press')}
        onPointerMove={onRead || onHot || onPick ? move : undefined} onPointerLeave={onRead || onHot ? leave : undefined}
        onPointerDown={onPick ? (e) => {
          if (e.button !== 0) return;
          keepPointer(e.currentTarget, e.pointerId);
          held.current = true;
          onPick(index(e));
        } : undefined}
        onPointerUp={() => { held.current = false; }} onPointerCancel={() => { held.current = false; }}>
        {cols.map((c, i) => {
          let above = 0, below = 0;
          return (
            <div key={i} style={{ '--i': i } as CSSProperties}
              className={cx('lt-yrs__col', i === at && 'lt-yrs__col--at', i === read && 'lt-yrs__col--read', c.shade && 'lt-yrs__col--shade', cut && view != null && i > view && 'lt-yrs__col--off')}>
              <div className="lt-yrs__up" style={{ bottom: pct(zero) }}>
                {c.up.map((p) => {
                  const from = above;
                  above += Math.max(0, p.amount);
                  if (p.amount <= 0) return null;
                  const group = p.group ?? p.id;
                  return (
                    <span key={p.id} data-part={group} style={{ bottom: pct(from / up), height: pct(p.amount / up), '--c': p.color } as CSSProperties}
                      className={cx('lt-yrs__part', (p.kind ?? 'hatch') === 'hatch' && 'lt-yrs__part--hatch lt-hatch', p.kind === 'line' && 'lt-yrs__part--line', hot === group && 'lt-yrs__part--hot', hot != null && hot !== group && 'lt-yrs__part--dim')} />
                  );
                })}
                {c.ghost != null && c.ghost > 0 && c.ghost <= up && <span className="lt-yrs__ghost" style={{ bottom: pct(c.ghost / up) }} />}
                {c.line != null && c.line > 0 && c.line <= up && <span className="lt-yrs__line" style={{ bottom: pct(c.line / up) }} />}
              </div>
              {down > 0 && c.down && (
                <div className="lt-yrs__down" style={{ top: pct(1 - zero) }}>
                  {c.down.map((p) => {
                    const from = below;
                    below += Math.max(0, p.amount);
                    if (p.amount <= 0) return null;
                    const group = p.group ?? p.id;
                    return (
                      <span key={p.id} data-part={group} style={{ top: pct(from / down), height: pct(p.amount / down), '--c': p.color } as CSSProperties}
                        className={cx('lt-yrs__part', (p.kind ?? 'hatch') === 'hatch' && 'lt-yrs__part--hatch lt-hatch', p.kind === 'line' && 'lt-yrs__part--line', hot === group && 'lt-yrs__part--hot', hot != null && hot !== group && 'lt-yrs__part--dim')} />
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        <span className="lt-yrs__zero" style={{ bottom: pct(zero) }} />
        {children}
      </div>
      {!slim && (
        <div className="lt-yrs__names" aria-hidden="true">
          {cols.map((c, i) => (i === at || i === read || (named.has(i) && !crowds(i))) && (
            <span key={i} className={cx('lt-yrs__name num', i === at && 'lt-yrs__name--at', i === read && 'lt-yrs__name--read')} style={{ left: pct((i + 0.5) / n) }}>{c.label}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Something that stands at a year: a life event, the year of retirement. */
export interface YearMark {
  id: string;
  /** The column it stands at. */
  index: number;
  icon: string;
  name: string;
  /** Said after its name while it's tried somewhere else ("2037 as saved"), or for one that began earlier ("since 2024"). */
  note?: string;
  /** It's being tried in another year than the saved one. */
  tried?: boolean;
  /** It can't be carried. */
  fixed?: boolean;
  /** Drawn as an outline: a plan (retirement) rather than an event. */
  flag?: boolean;
  /** Money in. */
  pos?: boolean;
}

/**
 * The marks along the years, on the same columns as the strip under them. A mark that would cover another
 * stands a row lower. A press opens it; carried sideways, it reports each year it's carried over, and comes
 * to rest on the year it's let go in.
 */
export function Marks({ n, marks, hot, small, rows, onHot, onPress, onCarry, onCarrying }: {
  n: number;
  marks: YearMark[];
  /** How many rows the lane keeps, whatever stands in it (so it doesn't change height while a mark is carried). */
  rows?: number;
  hot?: string | null;
  /** Icons alone (the names are read out under the pointer). */
  small?: boolean;
  onHot?: (id: string | null) => void;
  onPress?: (id: string) => void;
  /** The mark was carried over this column. */
  onCarry?: (id: string, index: number) => void;
  /** A mark was picked up (its id) or put down (null). */
  onCarrying?: (id: string | null) => void;
}) {
  const [lane, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const carried = useRef<{ id: string; index: number; from: number; grip: number; moved: boolean; down?: boolean } | null>(null);
  const [carry, setCarry] = useState<{ id: string; x: number; row: number } | null>(null);

  // Where each stands, and the row it takes so no two cover each other. When the rows there are can't hold
  // the names, the marks go down to their icons (the names are read out under the pointer).
  const placed = useMemo(() => {
    const most = rows ?? (small ? 2 : 3);
    const lay = (icons: boolean) => {
      const items = marks.map((m) => {
        const x = clamp((m.index + 0.5) / Math.max(1, n), 0, 1);
        const w = (icons ? 1.625 : Math.min(12, 2.25 + m.name.length * 0.43 + (m.note ? 0.75 + m.note.length * 0.4 : 0))) * rem;
        const flip = width > 0 && x * width + w > width;
        return { m, x, w, flip, left: flip ? x * width - w : x * width, row: 0 };
      });
      const taken: [number, number][][] = [];
      let crowded = false;
      for (const it of [...items].sort((a, b) => a.left - b.left)) {
        const covers = (row: number): boolean => !!taken[row]?.some(([l, r]) => it.left < r + 0.25 * rem && it.left + it.w + 0.25 * rem > l);
        let row = 0;
        while (row < most - 1 && covers(row)) row++;
        if (covers(row)) crowded = true;
        (taken[row] ??= []).push([it.left, it.left + it.w]);
        it.row = row;
      }
      return { items, rows: rows ?? Math.max(1, taken.length), icons, crowded };
    };
    const named = lay(!!small);
    return named.crowded && !small ? lay(true) : named;
  }, [marks, n, small, rows, width, rem]);
  const icons = placed.icons;

  const putDown = () => {
    const c = carried.current;
    if (!c?.moved || c.down) return;
    c.down = true;
    setCarry(null);
    onCarrying?.(null);
    // The press that ends a carry is told apart by `moved`, cleared once that press has had its turn.
    window.setTimeout(() => { if (carried.current === c) carried.current = null; }, 0);
  };

  return (
    <div ref={lane} className={cx('lt-marks', icons && 'lt-marks--small', carry && 'lt-marks--carrying')} style={{ '--rows': placed.rows } as CSSProperties}>
      {placed.items.map(({ m, x, flip, row }) => {
        const up = carry?.id === m.id;
        const at = up ? carry.row : row;
        const can = !!onCarry && !m.fixed;
        return (
          <span key={m.id} className="lt-marks__at">
            <span className={cx('lt-mark__post', hot != null && hot !== m.id && 'lt-mark__post--dim')} style={{ left: up ? `${carry.x}px` : pct(x), '--row': at } as CSSProperties} />
            <button type="button" aria-label={`${m.name}${m.note ? `, ${m.note}` : ''}`} style={{ left: up ? `${carry.x}px` : pct(x), '--row': at } as CSSProperties}
              className={cx('lt-mark', flip && 'lt-mark--flip', can && 'lt-mark--carry', m.tried && 'lt-mark--tried', m.flag && 'lt-mark--flag', m.pos && 'lt-mark--pos', up && 'lt-mark--up', hot === m.id && 'lt-mark--hot', hot != null && hot !== m.id && 'lt-mark--dim')}
              onPointerEnter={onHot && (() => onHot(m.id))} onPointerLeave={onHot && (() => onHot(null))} onFocus={onHot && (() => onHot(m.id))} onBlur={onHot && (() => onHot(null))}
              onPointerDown={(e) => {
                if (!can || e.button !== 0) return;
                keepPointer(e.currentTarget, e.pointerId);
                const b = lane.current?.getBoundingClientRect();
                carried.current = { id: m.id, index: m.index, from: e.clientX, grip: b ? e.clientX - (b.left + x * b.width) : 0, moved: false };
              }}
              onPointerMove={(e) => {
                const c = carried.current, b = lane.current?.getBoundingClientRect();
                if (!c || c.id !== m.id || !b) return;
                // A press that wobbles a little is still a press.
                if (!c.moved && Math.abs(e.clientX - c.from) < 5) return;
                if (!c.moved) {
                  c.moved = true;
                  onCarrying?.(m.id);
                }
                const px = clamp(e.clientX - c.grip - b.left, 0, b.width);
                setCarry({ id: m.id, x: px, row });
                const i = clamp(Math.floor((px / Math.max(1, b.width)) * n), 0, n - 1);
                if (i === c.index) return;
                c.index = i;
                onCarry?.(m.id, i);
              }}
              onPointerUp={putDown} onPointerCancel={putDown} onLostPointerCapture={putDown}
              onClick={() => {
                // A press opens it; putting it down after carrying it doesn't.
                const moved = carried.current?.id === m.id && carried.current.moved;
                carried.current = null;
                if (!moved) onPress?.(m.id);
              }}>
              <Icon name={m.icon} fill />
              {!icons && <span className="lt-mark__name truncate">{m.name}</span>}
              {!icons && m.note && <span className="lt-mark__note num">{m.note}</span>}
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** A stretch of the years on a ledger row's line: from one month to another, as shares of the strip's width. */
export function Stretch({ from, to, color, kind, className }: { from: number; to: number; color?: string; kind?: 'hatch' | 'line' | 'solid'; className?: string }) {
  const a = clamp(Math.min(from, to), 0, 1), b = clamp(Math.max(from, to), 0, 1);
  if (b - a <= 0) return null;
  return (
    <span className={cx('lt-stretch', kind === 'hatch' && 'lt-stretch--hatch lt-hatch', kind === 'line' && 'lt-stretch--line', className)}
      style={{ left: pct(a), width: pct(b - a), '--c': color } as CSSProperties} />
  );
}
