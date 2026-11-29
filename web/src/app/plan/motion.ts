// The Plan chart's motion. Every number the chart draws from (each layer of each year, the window, the
// scale, how far each year has risen) lives in a channel that eases toward its target, so a new scenario,
// a dragged assumption or a moved window all morph the same picture instead of replacing it.

import { useEffect, useReducer, useRef } from '@ledger/view';

interface Channel {
  cur: Float64Array;
  tgt: Float64Array;
  /** When each number may start moving (a wave across the years). */
  wait: Float64Array;
  /** How quickly it closes the distance, in ms. */
  tau: number;
  /** Close enough to count as arrived. */
  eps: number;
  /** The array last aimed at: aiming at the same one again changes nothing. */
  source: ArrayLike<number> | undefined;
}

export interface Aim {
  tau?: number;
  /** Jump there. */
  snap?: boolean;
  /** Milliseconds between one number setting off and the next. */
  wave?: number;
  /** The index the wave sets off from (earlier ones go at once). */
  origin?: number;
  /** Where numbers that are new to the channel start from (default: already at the target). */
  from?: number;
  eps?: number;
}

export class Motion {
  private channels = new Map<string, Channel>();
  moving = false;
  frame = 0;
  readonly still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Sets where a channel is headed. Call it while rendering; it ignores a target it already has. */
  aim(key: string, target: ArrayLike<number>, options: Aim = {}): void {
    const existing = this.channels.get(key);
    if (existing && existing.source === target) return;
    const n = target.length;
    if (existing && existing.tgt.length === n && existing.tgt.every((v, i) => v === target[i])) {
      existing.source = target;
      return;
    }
    const jump = options.snap || this.still;
    const cur = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      cur[i] = jump ? target[i] : existing && i < existing.cur.length ? existing.cur[i] : options.from ?? target[i];
    }
    const wait = new Float64Array(n);
    if (!jump && options.wave) {
      const now = performance.now();
      for (let i = 0; i < n; i++) wait[i] = now + Math.max(0, i - (options.origin ?? 0)) * options.wave;
    }
    this.channels.set(key, { cur, tgt: Float64Array.from(target), wait, tau: options.tau ?? 120, eps: options.eps ?? 1e-3, source: target });
    if (!jump) this.moving = true;
  }

  /** What a channel shows now. */
  get(key: string): Float64Array {
    return this.channels.get(key)?.cur ?? new Float64Array(0);
  }

  /** Where a channel is headed. */
  target(key: string): Float64Array {
    return this.channels.get(key)?.tgt ?? new Float64Array(0);
  }

  /** Moves everything on by `dt` ms. */
  step(now: number, dt: number): void {
    let moving = false;
    for (const ch of this.channels.values()) {
      const k = 1 - Math.exp(-dt / ch.tau);
      for (let i = 0; i < ch.cur.length; i++) {
        const d = ch.tgt[i] - ch.cur[i];
        if (d === 0) continue;
        if (ch.wait[i] > now) {
          moving = true;
        } else if (Math.abs(d) <= ch.eps) {
          ch.cur[i] = ch.tgt[i];
        } else {
          ch.cur[i] += d * k;
          moving = true;
        }
      }
    }
    this.moving = moving;
  }
}

/** A `Motion` that redraws the component on every frame while anything is still moving. */
export function useMotion(): Motion {
  const ref = useRef<Motion | null>(null);
  ref.current ??= new Motion();
  const motion = ref.current;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!motion.moving || motion.frame) return;
    let last = performance.now();
    const tick = (now: number) => {
      motion.step(now, Math.min(48, now - last));
      last = now;
      redraw();
      motion.frame = motion.moving ? requestAnimationFrame(tick) : 0;
    };
    motion.frame = requestAnimationFrame(tick);
  });
  useEffect(() => () => {
    cancelAnimationFrame(motion.frame);
    motion.frame = 0;
  }, [motion]);
  return motion;
}

/**
 * Keeps a drag coming to the element it started on, even when the pointer leaves it. A pointer the browser
 * no longer knows (one that was let go in the meantime) is not an error worth stopping for.
 */
export function keepPointer(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The drag still works while the pointer stays over the element.
  }
}
