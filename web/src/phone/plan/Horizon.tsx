import { scaleLinear } from '@ledger/scale';
import { memo, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { LAYERS, pointLabel } from '../../app/plan/model.ts';
import { useMotion } from '../../app/plan/motion.ts';
import { pictureOf } from '../../app/plan/picture.ts';
import type { LayerId } from '../../app/plan/view.ts';
import type { ProjectionResult } from '../../core/index.ts';
import { compact } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { clamp, settle, swollen, useClock, useGlide } from './ease.ts';
import { usePick } from './read.ts';

const f2 = (n: number): string => n.toFixed(2);

/**
 * The plan through the years, in the hand. Each column is where things stand at the end of a year: the four
 * kinds of asset as layers (hatched, because none of it has happened; today's column is solid), debt and
 * unfunded spending hanging below zero, and the independence number as the line overhead.
 *
 * It opens with the climb: the years stand up from today outward, each carrying a little past its height
 * and settling, until they reach the line. The thumb reads it by moving across: the years around the thumb
 * swell so one year is wide enough to tell from the next, everything after it dims, and when the thumb lifts
 * the swell goes back a little past flat and settles. The year stays where the thumb left it.
 */
export const Horizon = memo(function Horizon({ result, real, scene, to, at, onRead, onAt, onHold, hot, saved, retire, events, mini }: {
  result: ProjectionResult;
  real: boolean;
  /** Which future this is (the scenario): another one crosses the chart as a wave, and climbs again. */
  scene: string;
  /** How many columns show: today and the years after it. */
  to: number;
  /** The column the year is on. */
  at: number;
  /** The column under the thumb while it reads, then null. */
  onRead?: (index: number | null) => void;
  /** The thumb lifted on a column: the year moves there. */
  onAt?: (index: number) => void;
  onHold?: (index: number) => void;
  hot?: LayerId | null;
  /** What the saved plan would own in each column, while a change is being tried. */
  saved?: number[];
  /** The retirement year's column. */
  retire?: number;
  /** The columns something happens in (life events), marked under the years. */
  events?: number[];
  /** A small one that only shows: no reading, no scale. */
  mini?: boolean;
}) {
  const M = result.points.length;
  const count = clamp(Math.round(to), 2, M);
  const motion = useMotion();
  const rem = useRem();
  const [plot, { width: W }] = useSize<HTMLDivElement>();
  const [focus, setFocus] = useState<number | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const lastFocus = useRef(0.5);
  const seen = useRef(scene);
  if (focus !== null) lastFocus.current = focus;

  const picture = useMemo(() => pictureOf(result, real, scene, ''), [result, real, scene]);

  // The scale fits what the window holds, with room over the top; below zero gets a lane when there's debt.
  const domain = useMemo<[number, number]>(() => {
    let top = 0, low = 0;
    for (let i = 0; i < count; i++) {
      let total = 0, under = 0;
      for (const layer of picture.assets) total += layer[i] ?? 0;
      for (const layer of picture.below) under += layer[i] ?? 0;
      top = Math.max(top, total, picture.need[i] ?? 0, saved?.[i] ?? 0);
      low = Math.max(low, under);
    }
    top = Math.max(top, 1) * (mini ? 1.3 : 1.2);
    return [top, low > 0.5 ? -Math.max(low * 1.4, top * 0.05) : -top * 0.004];
  }, [picture, saved, count, mini]);

  // Every amount eases to where it's headed; another future crosses the chart as a wave, left to right.
  const wave = seen.current !== scene ? 12 : 0;
  seen.current = scene;
  picture.assets.forEach((values, k) => motion.aim(`a${k}`, values, { tau: 70, wave, eps: domain[0] * 2e-4 }));
  picture.below.forEach((values, k) => motion.aim(`b${k}`, values, { tau: 70, wave, eps: domain[0] * 2e-4 }));
  motion.aim('need', picture.need, { tau: 70, wave, eps: domain[0] * 2e-4 });
  motion.aim('dom', domain, { tau: 170, eps: domain[0] * 1e-4 });
  const span = useMemo(() => [count], [count]);
  motion.aim('span', span, { tau: 150, eps: 1e-3 });

  // The climb: each year stands up a beat after the one before it.
  const beat = Math.min(26, 640 / count), rise = 560;
  const clock = useClock(mini ? 'still' : scene, mini ? 0 : count * beat + rise);
  const up = (i: number): number => (mini ? 1 : settle(clamp((clock - i * beat) / rise, 0, 1)));

  // The swell under the thumb.
  const strength = useGlide(focus !== null);
  const n = motion.get('span')[0] ?? count;
  const colW = W > 0 ? W / n : 12;
  const cols = Math.min(M, Math.ceil(n - 1e-6));
  const edges = swollen(cols, n, lastFocus.current, strength * clamp(46 / colW - 1, 0, 9), clamp(18 / colW, 1, 3.2));
  const X = (i: number): number => (edges[clamp(i, 0, cols)] ?? 1) * 100;

  const [top = 1, bottom = 0] = motion.get('dom');
  const range = Math.max(1e-6, top - bottom);
  const Y = (v: number): number => ((top - v) / range) * 100;

  /** The area between two stepped edges, from column `i0` to `i1`. */
  const band = (lower: Float64Array, upper: Float64Array, i0: number, i1: number): string => {
    if (i1 < i0) return 'polygon(0 0)';
    const pts: string[] = [];
    for (let i = i0; i <= i1; i++) pts.push(`${f2(X(i))}% ${f2(Y(upper[i]!))}%`, `${f2(X(i + 1))}% ${f2(Y(upper[i]!))}%`);
    for (let i = i1; i >= i0; i--) pts.push(`${f2(X(i + 1))}% ${f2(Y(lower[i]!))}%`, `${f2(X(i))}% ${f2(Y(lower[i]!))}%`);
    return `polygon(${pts.join(',')})`;
  };
  const steps = (values: ArrayLike<number>): string => {
    let d = '';
    for (let i = 0; i < cols; i++) d += `${i ? 'L' : 'M'}${f2(X(i))},${f2(Y(values[i] ?? 0))}L${f2(X(i + 1))},${f2(Y(values[i] ?? 0))}`;
    return d;
  };

  const base = new Float64Array(cols), under = new Float64Array(cols);
  const layers: string[] = [], now: string[] = [], below: string[] = [];
  picture.assets.forEach((_, k) => {
    const values = motion.get(`a${k}`);
    const upper = new Float64Array(cols);
    for (let i = 0; i < cols; i++) upper[i] = base[i]! + (values[i] ?? 0) * up(i);
    layers.push(band(base, upper, 1, cols - 1));
    now.push(band(base, upper, 0, 0));
    base.set(upper);
  });
  picture.below.forEach((_, k) => {
    const values = motion.get(`b${k}`);
    const lower = new Float64Array(cols);
    for (let i = 0; i < cols; i++) lower[i] = under[i]! - (values[i] ?? 0) * up(i);
    below.push(band(lower, under, 0, cols - 1));
    under.set(lower);
  });
  const need = motion.get('need');
  const climbed = mini || clock >= count * beat + rise - 1;

  // While the thumb reads, the line is on the year under it.
  const here = clamp(reading ?? at, 0, M - 1);
  const inView = here < cols;
  const ticks = mini ? [] : scaleLinear().domain([bottom, top]).ticks(4).filter((t) => t !== 0 && Y(t) > 9 && Y(t) < 94);
  const every = [1, 2, 5, 10, 20, 25, 50].find((s) => s * colW >= 2.75 * rem) ?? 50;
  const near = (i: number, j: number): boolean => (Math.abs(X(i + 0.5) - X(j + 0.5)) / 100) * W < 2.75 * rem;
  const labelled = (i: number): boolean => i === here || (!near(i, here) && (i === 0 || (result.points[i]!.year % every === 0 && X(i + 0.5) > 9)));
  const reached = picture.independent, short = picture.short?.[0];

  const pick = usePick(count, { onRead: (i) => { setReading(i); onRead?.(i); }, onAt, onHold, onFocus: setFocus });
  const touch = mini ? {} : pick;

  return (
    <div className={cx('ph-hz', mini && 'ph-hz--mini', focus !== null && 'ph-hz--reading', climbed && 'ph-hz--climbed')}
      role="img" aria-label={`What you'd own each year to ${result.points[cols - 1]?.year ?? ''}, against the independence number`}>
      <div ref={plot} className="ph-hz__plot" {...touch}>
        {ticks.map((t) => (
          <span key={t} className="ph-hz__grid" style={{ top: `${f2(Y(t))}%` }}><span className="ph-hz__tick">{compact(t)}</span></span>
        ))}
        {LAYERS.map((l, k) => (
          <div key={l.id} className={cx('ph-hz__layer', !!hot && hot !== l.id && 'ph-hz__layer--dim')} style={{ '--c': l.color, clipPath: layers[k] } as CSSProperties} />
        ))}
        {LAYERS.map((l, k) => (
          <div key={l.id} className={cx('ph-hz__now', !!hot && hot !== l.id && 'ph-hz__layer--dim')} style={{ '--c': l.color, clipPath: now[k] } as CSSProperties} />
        ))}
        <div className={cx('ph-hz__layer ph-hz__layer--debt', !!hot && hot !== 'debt' && 'ph-hz__layer--dim')} style={{ clipPath: below[0] }} />
        <div className={cx('ph-hz__layer ph-hz__layer--short', !!hot && hot !== 'short' && 'ph-hz__layer--dim')} style={{ clipPath: below[1] }} />
        {!mini && inView && <div className="ph-hz__curtain" style={{ left: `${f2(X(here + 1))}%` }} />}
        <span className="ph-hz__zero" style={{ top: `${f2(Y(0))}%` }} />
        <svg className="ph-hz__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {saved && <path className="ph-hz__saved" d={steps(saved)} />}
          <path className="ph-hz__top" d={steps(base)} />
          <path className="ph-hz__need" d={steps(need)} />
        </svg>
        {!mini && Y(need[0] ?? 0) < 88 && Y(need[0] ?? 0) > 7 && (
          <span className="ph-hz__tag" style={{ top: `${f2(Y(need[0] ?? 0))}%` }}>Independence number</span>
        )}
        {retire !== undefined && retire > 0 && retire < cols && (
          <span className="ph-hz__retire" style={{ left: `${f2(X(retire))}%` }}><span className="ph-hz__retirename">Retire {result.points[retire]!.year}</span></span>
        )}
        {short !== undefined && short < cols && (
          <span className={cx('ph-hz__flag ph-hz__flag--short', X(short) > 58 && 'ph-hz__flag--flip')} style={{ left: `${f2(X(short))}%`, top: `${f2(Y(0))}%` }}>
            <span className="ph-hz__flagchip">Runs short {result.points[short]!.year}</span>
          </span>
        )}
        {reached >= 0 && reached < cols && (
          <span className={cx('ph-hz__flag', X(reached + 0.5) > 58 && 'ph-hz__flag--flip')} style={{ left: `${f2(X(reached + 0.5))}%`, top: `${f2(Y(need[reached] ?? 0))}%` }}>
            <span className="ph-hz__flagchip">Independent {result.points[reached]!.year}</span>
          </span>
        )}
        {!mini && inView && (
          <div className="ph-hz__at" style={{ left: `${f2(X(here))}%`, width: `${f2(X(here + 1) - X(here))}%` }}>
            <span className={cx('ph-hz__year label', X(here + 0.5) > 80 && 'ph-hz__year--left', X(here + 0.5) < 20 && 'ph-hz__year--right')}>{pointLabel(result.points[here]!)}</span>
          </div>
        )}
      </div>
      {!mini && (
        <div className="ph-hz__years" aria-hidden="true">
          {events?.filter((i) => i < cols).map((i, k) => <span key={`e${k}`} className="ph-hz__event" style={{ left: `${f2(X(i + 0.5))}%` }} />)}
          {Array.from({ length: cols }, (_, i) => labelled(i) && (
            <span key={i} className={cx('ph-hz__yr', i === here && 'ph-hz__yr--at')} style={{ left: `${f2(clamp(X(i + 0.5), 5, 95))}%` }}>{pointLabel(result.points[i]!)}</span>
          ))}
        </div>
      )}
    </div>
  );
});
