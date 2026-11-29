// The weight of the phone design, for charts that are drawn frame by frame rather than moved by CSS: the
// same two curves as `--ph-settle` and `--ph-land` in phone.css, a clock that runs once when something
// opens, and a value that glides in and settles out. Used by Plan, Income and Life events.

import { useEffect, useRef, useState } from '@ledger/view';
import { still } from '../gestures.ts';

type Curve = readonly (readonly [number, number])[];

/** What the thumb let go of: it carries a little past its place and comes back (`--ph-settle`). */
const SETTLE: Curve = [[0, 0], [0.08, 0.33], [0.18, 0.72], [0.3, 1.01], [0.39, 1.09], [0.48, 1.07], [0.6, 1.02], [0.74, 0.99], [1, 1]];
/** What falls: it gathers speed, lands, and gives once (`--ph-land`). */
const LAND: Curve = [[0, 0], [0.1, 0.04], [0.22, 0.16], [0.34, 0.4], [0.45, 0.74], [0.52, 1], [0.6, 0.94], [0.66, 0.915], [0.72, 0.94], [0.81, 1], [0.9, 0.988], [1, 1]];

function along(curve: Curve, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  for (let i = 1; i < curve.length; i++) {
    const [x1, y1] = curve[i]!, [x0, y0] = curve[i - 1]!;
    if (t <= x1) return y0 + ((t - x0) / (x1 - x0)) * (y1 - y0);
  }
  return 1;
}

export const settle = (t: number): number => along(SETTLE, t);
export const land = (t: number): number => along(LAND, t);
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Milliseconds since `key` last changed, up to `ms`, redrawing every frame until then: the clock an
 * opening motion plays on. Under reduced motion it is already at `ms`.
 */
export function useClock(key: unknown, ms: number): number {
  const [t, setT] = useState(() => (still() || ms <= 0 ? ms : 0));
  useEffect(() => {
    if (still() || ms <= 0) {
      setT(ms);
      return;
    }
    const began = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const p = Math.min(ms, now - began);
      setT(p);
      if (p < ms) frame = requestAnimationFrame(tick);
    };
    setT(0);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [key, ms]);
  return t;
}

/**
 * 1 while `on`, 0 otherwise, with weight between them: it comes up quickly when the thumb lands, and when
 * the thumb lifts it goes back a little past nothing and settles.
 */
export function useGlide(on: boolean, rise = 150, fall = 560): number {
  const [value, setValue] = useState(on ? 1 : 0);
  const now = useRef(value);
  useEffect(() => {
    const to = on ? 1 : 0, from = now.current;
    if (still()) {
      now.current = to;
      setValue(to);
      return;
    }
    if (from === to) return;
    const began = performance.now(), ms = on ? rise : fall;
    let frame = 0;
    const tick = (time: number) => {
      const p = Math.min(1, (time - began) / ms);
      now.current = from + (to - from) * (on ? 1 - (1 - p) ** 3 : settle(p));
      setValue(now.current);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [on, rise, fall]);
  return value;
}

/**
 * Where the edges of `count` columns stand (0…1) when the ones around `focus` swell under the thumb: a
 * column at the focus is `1 + swell` times as wide as before, its neighbors less so over `reach` columns,
 * and the rest give way evenly. The point under the thumb stays under the thumb.
 */
export function swollen(count: number, span: number, focus: number, swell: number, reach: number): number[] {
  const edges = new Array<number>(count + 1);
  if (Math.abs(swell) < 1e-3) {
    for (let b = 0; b <= count; b++) edges[b] = b / span;
    return edges;
  }
  const c = clamp(focus, 0, 1) * span;
  const sum = new Array<number>(count + 1);
  sum[0] = 0;
  for (let j = 0; j < count; j++) sum[j + 1] = sum[j]! + 1 + swell * Math.exp(-(((j + 0.5 - c) / reach) ** 2));
  // The running width at a place between two edges.
  const at = (x: number): number => {
    const j = clamp(Math.floor(x), 0, count - 1);
    return sum[j]! + (x - j) * (sum[j + 1]! - sum[j]!);
  };
  const mid = at(c), whole = at(span), f = c / span;
  for (let b = 0; b <= count; b++) {
    edges[b] = b <= c ? (mid > 0 ? (f * sum[b]!) / mid : 0) : f + ((1 - f) * (sum[b]! - mid)) / Math.max(1e-9, whole - mid);
  }
  return edges;
}
