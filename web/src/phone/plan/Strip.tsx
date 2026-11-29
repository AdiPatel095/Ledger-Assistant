import type { CSSProperties } from '@ledger/view';
import { cx } from '../../ui/kit.tsx';
import { usePick } from './read.ts';

const f2 = (n: number): string => n.toFixed(2);

/**
 * A row of periods as a slim strip of bars the thumb runs along: the period it leaves stays picked, and the
 * figures under the strip are that period's. The first `solid` bars have happened; the rest are forecast and
 * hatched. A bar under zero hangs below the line. Used wherever a table of periods on the wall became "one
 * period at a time" in the hand.
 */
export function Strip({ heights, solid = 0, at, onAt, onRead, label, ends, color }: {
  /** One per period, as a share of the tallest (−1…1). */
  heights: number[];
  solid?: number;
  at: number;
  onAt: (index: number) => void;
  onRead?: (index: number | null) => void;
  /** What the strip is, for a screen reader. */
  label: string;
  /** The names of the first and the last period, under the strip's ends. */
  ends: [string, string];
  color?: string;
}) {
  const n = Math.max(1, heights.length);
  const low = Math.max(0, ...heights.map((h) => -h));
  const zero = 1 / (1 + low);
  const y = (h: number): string => f2((zero - Math.max(-1, Math.min(1, h)) * zero * 0.94) * 100);
  const shape = (from: number, to: number, under: boolean): string => {
    const pts: string[] = [`${f2((from / n) * 100)}% ${y(0)}%`];
    for (let i = from; i < to; i++) {
      const h = under ? Math.min(0, heights[i]!) : Math.max(0, heights[i]!);
      pts.push(`${f2((i / n) * 100)}% ${y(h)}%`, `${f2(((i + 1) / n) * 100)}% ${y(h)}%`);
    }
    pts.push(`${f2((to / n) * 100)}% ${y(0)}%`);
    return `polygon(${pts.join(',')})`;
  };
  const touch = usePick(n, { onRead, onAt });
  const here = Math.max(0, Math.min(n - 1, at));
  return (
    <div className="ph-strip" style={{ '--c': color } as CSSProperties}>
      <div className="ph-strip__plot" role="img" aria-label={label} {...touch}>
        {solid > 0 && <span className="ph-strip__solid" style={{ clipPath: shape(0, Math.min(n, solid), false) }} />}
        {solid < n && <span className="ph-strip__ahead" style={{ clipPath: shape(Math.min(n, solid), n, false) }} />}
        {low > 0 && <span className="ph-strip__under" style={{ clipPath: shape(0, n, true) }} />}
        {low > 0 && <span className="ph-strip__zero" style={{ top: `${y(0)}%` }} />}
        <span className="ph-strip__at" style={{ left: `${f2((here / n) * 100)}%`, width: `${f2(100 / n)}%` }} />
      </div>
      <div className={cx('ph-strip__ends tiny muted num')} aria-hidden="true"><span>{ends[0]}</span><span>{ends[1]}</span></div>
    </div>
  );
}
