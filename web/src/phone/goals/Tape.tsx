import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import { cx, useSize } from '../../ui/kit.tsx';
import { still } from '../gestures.ts';

/** How far apart two steps are on the tape, in px: the thumb moves it one to one. */
const PX = 14;
/** Every fifth step carries its amount. */
const MAJOR = 5;
/** The same curve as `--ph-settle`: it carries a little past its place and comes back. */
const SETTLE: [number, number][] = [[0, 0], [0.08, 0.33], [0.18, 0.72], [0.3, 1.01], [0.39, 1.09], [0.48, 1.07], [0.6, 1.02], [0.74, 0.99], [1, 1]];

function settle(t: number): number {
  for (let i = 1; i < SETTLE.length; i++) {
    const [t0, v0] = SETTLE[i - 1], [t1, v1] = SETTLE[i];
    if (t <= t1) return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return 1;
}

/**
 * An amount set by the thumb: a ruled tape under a fixed needle. The tape follows the thumb exactly (to
 * the left for more, as a number line runs); let go and it carries on a little with the speed it had, then
 * settles on a step. At either end it gives a little and comes back. It has no figure of its own: whatever
 * it sets is read above it, clear of the thumb.
 *
 * `min` and `max` needn't be whole steps: the tape stops on them exactly (the last dollar out of a goal,
 * the amount that reaches its target).
 */
export function Tape({ value, step, min = 0, max, format, label, onChange, onLive }: {
  value: number;
  step: number;
  min?: number;
  max: number;
  /** The amount on a ruled mark. */
  format: (n: number) => string;
  label: string;
  onChange: (value: number) => void;
  /** The thumb has it, or it is still settling: what follows it should do so at once. */
  onLive?: (on: boolean) => void;
}) {
  const [box, { width }] = useSize<HTMLDivElement>();
  // Where the needle is on the tape, in steps; it runs ahead of `value` while the tape is moving.
  const [pos, setPos] = useState(value / step);
  const at = useRef(pos);
  const drag = useRef<{ id: number; x: number; y: number; from: number; on: boolean; lastX: number; lastT: number; speed: number } | null>(null);
  const frame = useRef(0);
  const moving = useRef(false);
  const told = useRef(value);
  const lo = min / step, hi = max / step;

  const place = (p: number) => {
    at.current = p;
    setPos(p);
  };
  /** The mark the tape rests on from `p`: a whole step, or an end when that is nearer. */
  const rest = (p: number) => (p > hi - 0.5 ? hi : p < lo + 0.5 ? lo : Math.round(p));
  const tell = (p: number) => {
    const next = p >= hi - 1e-6 ? max : p <= lo + 1e-6 ? min : Math.round(p) * step;
    if (next === told.current) return;
    told.current = next;
    onChange(next);
  };
  const stop = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  };
  /** Runs the tape to a mark and rests there. */
  const glide = (to: number, report: boolean) => {
    stop();
    const from = at.current, began = performance.now();
    const done = () => {
      moving.current = false;
      place(to);
      onLive?.(false);
    };
    // The amount is the mark it's headed for at once; only the tape takes its time getting there.
    moving.current = true;
    if (report) tell(to);
    if (still() || Math.abs(to - from) < 0.01) return done();
    const run = (now: number) => {
      const t = Math.min(1, (now - began) / 460);
      place(from + (to - from) * settle(t));
      if (t < 1) frame.current = requestAnimationFrame(run);
      else done();
    };
    frame.current = requestAnimationFrame(run);
  };

  // An amount set from elsewhere (typed, cancelled, saved): the tape runs to it.
  useEffect(() => {
    told.current = value;
    if (drag.current?.on || moving.current || Math.abs(at.current - value / step) < 0.01) return;
    glide(value / step, false);
    // Only when the amount or its step changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, step]);
  useEffect(() => stop, []);

  const release = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.on) return;
    // It keeps the speed it was let go with for a moment, then comes to rest on a step, inside its ends.
    const carried = commit ? at.current - (d.speed * 150) / PX : at.current;
    glide(rest(carried), true);
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: at.current, on: false, lastX: e.clientX, lastT: performance.now(), speed: 0 };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy)) return;
      d.on = true;
      d.from = at.current;
      d.x = e.clientX;
      stop();
      moving.current = false;
      onLive?.(true);
      return;
    }
    const now = performance.now();
    if (now > d.lastT) d.speed = d.speed * 0.6 + ((e.clientX - d.lastX) / (now - d.lastT)) * 0.4;
    d.lastX = e.clientX;
    d.lastT = now;
    let p = d.from - dx / PX;
    // Past an end it gives, a quarter as far as the thumb goes.
    if (p < lo) p = lo - (lo - p) * 0.25;
    if (p > hi) p = hi + (p - hi) * 0.25;
    place(p);
    tell(Math.min(hi, Math.max(lo, p)));
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'PageUp' ? 10 : e.key === 'PageDown' ? -10 : 0;
    if (!by) return;
    e.preventDefault();
    glide(rest(Math.round(at.current) + by), true);
  };

  const half = Math.ceil((width || 440) / 2 / PX) + 1;
  const first = Math.max(Math.ceil(lo), Math.floor(pos) - half), last = Math.min(Math.floor(hi), Math.ceil(pos) + half);
  const marks: number[] = [];
  for (let i = first; i <= last; i++) marks.push(i);
  // The ends themselves are ruled even where they fall between steps.
  const ends = [lo, hi].filter((p) => !Number.isInteger(p) && Math.abs(p - pos) <= half);
  const near = Math.round(pos / MAJOR) * MAJOR;

  return (
    <div ref={box} className="ph-tape" role="slider" tabIndex={0} aria-label={label} aria-orientation="horizontal"
      aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(value)} aria-valuetext={format(value)}
      onPointerDown={down} onPointerMove={move} onPointerUp={() => release(true)} onPointerCancel={() => release(false)} onKeyDown={key}
      onContextMenu={(e) => e.preventDefault()}>
      <div className="ph-tape__rule" aria-hidden="true">
        {marks.map((i) => {
          const major = i % MAJOR === 0;
          return (
            <span key={i} className={cx('ph-tape__mark', major && 'ph-tape__mark--major', i === 0 && 'ph-tape__mark--zero')} style={{ transform: `translateX(${((i - pos) * PX).toFixed(1)}px)` }}>
              {major && <span className={cx('ph-tape__amount num', i === near && Math.abs(pos - i) < 1.5 && 'ph-tape__amount--at')}>{format(i * step)}</span>}
            </span>
          );
        })}
        {ends.map((p) => <span key={p} className="ph-tape__mark ph-tape__mark--end" style={{ transform: `translateX(${((p - pos) * PX).toFixed(1)}px)` }} />)}
      </div>
      <span className="ph-tape__needle" aria-hidden="true" />
    </div>
  );
}
