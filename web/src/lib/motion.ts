// Motion for the screens: `motion.div` and friends animate opacity, movement, scale and height between
// states (`initial` → `animate`, and `exit` while `AnimatePresence` keeps a leaving element on screen), and
// glide to their new place when the layout changes (`layout`, or `layoutId` shared between two elements,
// like a selection thumb moving from one tab to the next). Springs are simulated; tweens use cubic Bézier
// easing. Everything honors Reduce Motion where `MotionConfig reducedMotion="user"` asks for it.
import {
  createContext, jsx, onCommit, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type VElement,
} from './view.ts';
import type { DOMAttributes } from './jsx-runtime.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------------------------------------
// Transitions

export interface Transition {
  type?: 'spring' | 'tween' | 'keyframes' | 'inertia' | false;
  duration?: number;
  delay?: number;
  ease?: string | readonly number[];
  stiffness?: number;
  damping?: number;
  mass?: number;
  bounce?: number;
  visualDuration?: number;
  restDelta?: number;
  restSpeed?: number;
  velocity?: number;
  [value: string]: any;
}

type Target = { [value: string]: any; transition?: Transition };
type Variant = Target | ((custom: any) => Target);

const TRANSFORMS = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotate'] as const;
const isTransform = (k: string) => (TRANSFORMS as readonly string[]).includes(k);

function defaultTransition(key: string, to: number): Transition {
  if (key === 'x' || key === 'y' || key === 'rotate') return { type: 'spring', stiffness: 500, damping: 25, restSpeed: 10 };
  if (key === 'scale' || key === 'scaleX' || key === 'scaleY') return { type: 'spring', stiffness: 550, damping: to === 0 ? 2 * Math.sqrt(550) : 30, restSpeed: 10 };
  return { type: 'tween', ease: [0.25, 0.1, 0.35, 1], duration: 0.3 };
}

function transitionFor(key: string, own: Transition | undefined, base: Transition | undefined, to: number): Transition {
  const pick = (t: Transition | undefined): Transition | undefined => {
    if (!t) return undefined;
    if (t[key] && typeof t[key] === 'object') return { ...t[key] };
    if (t.default && typeof t.default === 'object') return { ...t.default };
    const out: Transition = {};
    let any = false;
    for (const k in t) {
      const v = t[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) continue;
      out[k] = v;
      any = true;
    }
    return any ? out : undefined;
  };
  const chosen = pick(own) ?? pick(base);
  if (!chosen) return defaultTransition(key, to);
  if (chosen.type === undefined && (chosen.stiffness !== undefined || chosen.damping !== undefined)) chosen.type = 'spring';
  if (chosen.type === undefined && chosen.duration === undefined && chosen.ease === undefined) {
    return { ...defaultTransition(key, to), delay: chosen.delay };
  }
  return chosen;
}

// Easing

const NAMED: Record<string, readonly number[]> = {
  linear: [0, 0, 1, 1], easeIn: [0.42, 0, 1, 1], easeOut: [0, 0, 0.58, 1], easeInOut: [0.42, 0, 0.58, 1],
  circIn: [0.55, 0, 1, 0.45], circOut: [0, 0.55, 0.45, 1], circInOut: [0.85, 0, 0.15, 1],
  backIn: [0.31, 0.01, 0.66, -0.59], backOut: [0.33, 1.53, 0.69, 0.99], backInOut: [0.68, -0.6, 0.32, 1.6], anticipate: [0.68, -0.6, 0.32, 1.6],
};

function bezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  if (x1 === y1 && x2 === y2) return (t) => t;
  const calc = (t: number, a1: number, a2: number) => (((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t + 3 * a1) * t;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 24; i++) {
      t = (lo + hi) / 2;
      const cx = calc(t, x1, x2);
      if (Math.abs(cx - x) < 1e-6) break;
      if (cx < x) lo = t; else hi = t;
    }
    return calc(t, y1, y2);
  };
}

function easing(ease: Transition['ease']): (t: number) => number {
  if (Array.isArray(ease) && ease.length === 4) return bezier(ease[0], ease[1], ease[2], ease[3]);
  const named = typeof ease === 'string' ? NAMED[ease] : undefined;
  if (named) return bezier(named[0], named[1], named[2], named[3]);
  return bezier(0.25, 0.1, 0.35, 1);
}

// ---------------------------------------------------------------------------------------------------------
// The frame loop

interface Running {
  key: string;
  from: number;
  to: number;
  value: number;
  velocity: number;
  start: number;
  delay: number;
  t: Transition;
  ease?: (t: number) => number;
  done: (finished: boolean) => void;
  stopped?: boolean;
}

const active = new Set<MotionNode>();
let frame = 0;

function loop(now: number): void {
  frame = 0;
  for (const node of [...active]) node.step(now);
  if (active.size) frame = requestAnimationFrame(loop);
}

function wake(node: MotionNode): void {
  active.add(node);
  if (!frame) frame = requestAnimationFrame(loop);
}

// ---------------------------------------------------------------------------------------------------------
// One animated element

const px = (v: number) => `${Math.round(v * 1000) / 1000}px`;

class MotionNode {
  el: Element | null = null;
  values: Record<string, number> = {};
  /** Values given as strings (height: 'auto', colors): written as they are. */
  raw: Record<string, string> = {};
  running = new Map<string, Running>();
  layout = { x: 0, y: 0, sx: 1, sy: 1 };
  layoutRun: Running[] = [];
  radius: { x: number; y: number } | null = null;
  snapshot: DOMRect | null = null;
  pop: { top: number; left: number; width: number; height: number } | null = null;
  props: any = {};
  reduced = false;
  wroteTransform = false;

  write(): void {
    const el = this.el as HTMLElement | null;
    if (!el) return;
    const v = this.values;
    const l = this.layout;
    const parts: string[] = [];
    const tx = (v.x ?? 0) + l.x, ty = (v.y ?? 0) + l.y;
    if (tx || ty) parts.push(`translateX(${px(tx)}) translateY(${px(ty)})`);
    const s = v.scale ?? 1;
    const sx = (v.scaleX ?? 1) * s * l.sx, sy = (v.scaleY ?? 1) * s * l.sy;
    if (sx !== 1 || sy !== 1) parts.push(sx === sy ? `scale(${sx})` : `scale(${sx}, ${sy})`);
    if (v.rotate) parts.push(`rotate(${v.rotate}deg)`);
    if (parts.length) { el.style.transform = parts.join(' '); this.wroteTransform = true; }
    else if (this.wroteTransform) { el.style.transform = ''; this.wroteTransform = false; }
    if (this.radius && (l.sx !== 1 || l.sy !== 1)) el.style.borderRadius = `${px(this.radius.x / l.sx)} / ${px(this.radius.y / l.sy)}`;
    else if (this.radius) el.style.borderRadius = '';
    for (const k in v) {
      if (isTransform(k)) continue;
      if (k === 'opacity') el.style.opacity = String(Math.round(v[k] * 10000) / 10000);
      else if (k === 'height' || k === 'width' || k === 'top' || k === 'left' || k === 'right' || k === 'bottom') el.style.setProperty(k, px(v[k]));
      else if (k === 'pathLength') { el.setAttribute('pathLength', '1'); el.setAttribute('stroke-dasharray', `${v[k]} 1`); }
      else el.style.setProperty(k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()), String(v[k]));
    }
    for (const k in this.raw) el.style.setProperty(k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()), this.raw[k]);
  }

  /** Sets values at once, no animation. */
  set(target: Target): void {
    for (const k in target) {
      if (k === 'transition' || k === 'transitionEnd') continue;
      const value = length(k, target[k], this.el as HTMLElement | null);
      if (value === undefined) continue;
      this.running.get(k)?.done(false);
      this.running.delete(k);
      if (typeof value === 'number') { this.values[k] = value; delete this.raw[k]; } else { this.raw[k] = value; delete this.values[k]; }
    }
    this.write();
  }

  current(k: string): number {
    if (k in this.values) return this.values[k];
    const el = this.el as HTMLElement | null;
    if (k === 'opacity') return el ? Number(getComputedStyle(el).opacity) : 1;
    if (k === 'scale' || k === 'scaleX' || k === 'scaleY') return 1;
    if ((k === 'height' || k === 'width') && el) return k === 'height' ? el.getBoundingClientRect().height : el.getBoundingClientRect().width;
    return 0;
  }

  /** Animates to `target`; resolves when every value has arrived (false when interrupted). */
  animate(target: Target, base: Transition | undefined, instant = false): Promise<boolean> {
    const own = target.transition;
    const jobs: Promise<boolean>[] = [];
    const now = performance.now();
    const el = this.el as HTMLElement | null;
    for (const k in target) {
      if (k === 'transition' || k === 'transitionEnd') continue;
      let to = target[k];
      if (to === undefined) continue;
      let autoAfter = false;
      if (to === 'auto' && el && (k === 'height' || k === 'width')) {
        const was = el.style.getPropertyValue(k);
        el.style.setProperty(k, 'auto');
        to = k === 'height' ? el.getBoundingClientRect().height : el.getBoundingClientRect().width;
        el.style.setProperty(k, was);
        autoAfter = true;
      }
      to = length(k, to, el);
      if (typeof to !== 'number') {
        this.raw[k] = to;
        continue;
      }
      const from = k in this.raw && (this.raw[k] === 'auto') ? this.current(k) : this.current(k);
      delete this.raw[k];
      const t = transitionFor(k, own, base, to);
      const reduceThis = this.reduced && (isTransform(k) || k === 'height' || k === 'width');
      if (instant || t.type === false || reduceThis || (from === to && !this.running.has(k))) {
        this.running.get(k)?.done(false);
        this.running.delete(k);
        this.values[k] = to;
        if (autoAfter) { delete this.values[k]; this.raw[k] = 'auto'; }
        continue;
      }
      const prior = this.running.get(k);
      const velocity = prior?.velocity ?? 0;
      prior?.done(false);
      jobs.push(new Promise<boolean>((resolve) => {
        const run: Running = {
          key: k, from, to, value: from, velocity, start: now, delay: (t.delay ?? 0) * 1000, t,
          ease: t.type === 'spring' ? undefined : easing(t.ease),
          done: (finished) => {
            if (run.stopped) return;
            run.stopped = true;
            if (this.running.get(k) === run) this.running.delete(k);
            if (finished && autoAfter) { delete this.values[k]; this.raw[k] = 'auto'; this.el && (this.el as HTMLElement).style.setProperty(k, 'auto'); }
            resolve(finished);
          },
        };
        this.running.set(k, run);
      }));
    }
    this.write();
    if (this.running.size) wake(this);
    return Promise.all(jobs).then((all) => all.every(Boolean));
  }

  step(now: number): void {
    for (const run of [...this.running.values(), ...this.layoutRun]) {
      const elapsed = now - run.start - run.delay;
      if (elapsed < 0) continue;
      if (run.ease) {
        const duration = (run.t.duration ?? 0.3) * 1000;
        const p = duration <= 0 ? 1 : Math.min(1, elapsed / duration);
        run.value = run.from + (run.to - run.from) * run.ease(p);
        if (p >= 1) run.value = run.to;
      } else {
        springStep(run, now);
      }
      this.apply(run);
      if (run.value === run.to && (run.ease || Math.abs(run.velocity) < 1e-9)) run.done(true);
    }
    this.layoutRun = this.layoutRun.filter((r) => !r.stopped);
    this.write();
    if (!this.running.size && !this.layoutRun.length) active.delete(this);
  }

  apply(run: Running): void {
    switch (run.key) {
      case '$lx': this.layout.x = run.value; break;
      case '$ly': this.layout.y = run.value; break;
      case '$lsx': this.layout.sx = run.value; break;
      case '$lsy': this.layout.sy = run.value; break;
      default: this.values[run.key] = run.value;
    }
  }

  /** Glides from where the element was drawn to where the layout put it. */
  glide(from: { x: number; y: number; w: number; h: number }, to: DOMRect, transition: Transition | undefined, size: boolean): void {
    for (const r of this.layoutRun) r.done(false);
    this.layoutRun = [];
    const dx = from.x - to.left, dy = from.y - to.top;
    const sx = size && to.width > 0 ? from.w / to.width : 1;
    const sy = size && to.height > 0 ? from.h / to.height : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) {
      this.layout = { x: 0, y: 0, sx: 1, sy: 1 };
      this.write();
      return;
    }
    if (this.reduced) { this.layout = { x: 0, y: 0, sx: 1, sy: 1 }; this.write(); return; }
    const t = transitionFor('layout', transition, undefined, 0);
    const spec = t.type === undefined && t.duration === undefined ? { type: 'spring' as const, stiffness: 500, damping: 40 } : t;
    // Scaling about the top left corner keeps the math simple.
    const el = this.el as HTMLElement;
    if (size) el.style.transformOrigin = '0 0';
    if (size && this.radius === null) {
      const cs = getComputedStyle(el);
      const r = parseFloat(cs.borderTopLeftRadius);
      this.radius = Number.isFinite(r) && r > 0 ? { x: r, y: r } : null;
    }
    this.layout = { x: dx, y: dy, sx, sy };
    const now = performance.now();
    const mk = (key: string, fromV: number, toV: number): Running => {
      const run: Running = {
        key, from: fromV, to: toV, value: fromV, velocity: 0, start: now, delay: (spec.delay ?? 0) * 1000, t: spec,
        ease: spec.type === 'spring' ? undefined : easing(spec.ease),
        done: () => { run.stopped = true; },
      };
      return run;
    };
    this.layoutRun = [mk('$lx', dx, 0), mk('$ly', dy, 0)];
    if (size) this.layoutRun.push(mk('$lsx', sx, 1), mk('$lsy', sy, 1));
    this.write();
    wake(this);
  }

  /** Where the element is drawn now, without this layer's own glide. */
  box(): DOMRect | null {
    const el = this.el as HTMLElement | null;
    if (!el || !el.isConnected) return null;
    return el.getBoundingClientRect();
  }

  layoutBox(): DOMRect | null {
    const el = this.el as HTMLElement | null;
    if (!el || !el.isConnected) return null;
    const l = this.layout;
    if (!l.x && !l.y && l.sx === 1 && l.sy === 1) return el.getBoundingClientRect();
    const keep = this.layout;
    this.layout = { x: 0, y: 0, sx: 1, sy: 1 };
    this.write();
    const box = el.getBoundingClientRect();
    this.layout = keep;
    this.write();
    return box;
  }
}

/** Movement written with units ('-1.5rem', '40%') as pixels. */
function length(k: string, v: unknown, el: HTMLElement | null): any {
  if (typeof v !== 'string' || !isTransform(k) || k.startsWith('scale')) return v;
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return v;
  if (v.endsWith('%')) return el ? (n / 100) * (k === 'y' ? el.offsetHeight : el.offsetWidth) : 0;
  if (v.endsWith('rem')) return n * parseFloat(getComputedStyle(document.documentElement).fontSize || '16');
  if (v.endsWith('em')) return n * parseFloat(el ? getComputedStyle(el).fontSize : '16');
  return n;
}

function springStep(run: Running, now: number): void {
  const t = run.t;
  const stiffness = t.stiffness ?? 100;
  const damping = t.damping ?? 10;
  const mass = t.mass ?? 1;
  const last = (run as any).last ?? (run.start + run.delay);
  let dt = Math.min(64, now - last);
  (run as any).last = now;
  const range = Math.abs(run.to - run.from);
  const restDelta = t.restDelta ?? (range > 5 ? 0.5 : 0.005);
  const restSpeed = t.restSpeed && range > 5 ? t.restSpeed : (range > 5 ? 2 : 0.05);
  while (dt > 0) {
    const h = Math.min(1, dt) / 1000;
    const force = -stiffness * (run.value - run.to) - damping * run.velocity;
    run.velocity += (force / mass) * h;
    run.value += run.velocity * h;
    dt -= 1;
  }
  if (Math.abs(run.velocity) < restSpeed && Math.abs(run.value - run.to) < restDelta) {
    run.value = run.to;
    run.velocity = 0;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Layout: boxes measured just before each DOM update, compared just after.

const layoutNodes = new Set<MotionNode>();
let lastShared = new Map<string, { x: number; y: number; w: number; h: number }>();
const popNodes = new Set<MotionNode>();

onCommit(() => {
  lastShared = new Map();
  for (const node of layoutNodes) {
    const box = node.box();
    node.snapshot = box;
    const id = node.props.layoutId as string | undefined;
    if (id && box) lastShared.set(id, { x: box.left, y: box.top, w: box.width, h: box.height });
  }
  for (const node of popNodes) {
    const el = node.el as HTMLElement | null;
    if (el?.isConnected) node.pop = { top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight };
  }
}, () => {
  for (const node of layoutNodes) {
    const before = node.snapshot;
    node.snapshot = null;
    const layout = node.props.layout;
    if (!before || (!layout && !node.props.layoutId)) continue;
    const after = node.layoutBox();
    if (!after) continue;
    const size = layout !== 'position';
    node.glide({ x: before.left, y: before.top, w: before.width, h: before.height }, after, node.props.transition, size);
  }
});

// ---------------------------------------------------------------------------------------------------------
// Presence and configuration

interface Presence {
  isPresent: boolean;
  initial: boolean;
  custom: any;
  pop: boolean;
  register: (exits: boolean) => () => void;
  onExitComplete: () => void;
}

const PresenceContext = createContext<Presence | null>(null);
const ConfigContext = createContext<{ reducedMotion: 'user' | 'always' | 'never' }>({ reducedMotion: 'never' });

const reducedQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => !!reducedQuery?.matches);
  useLayoutEffect(() => {
    if (!reducedQuery) return;
    const on = () => setReduced(reducedQuery.matches);
    reducedQuery.addEventListener('change', on);
    return () => reducedQuery.removeEventListener('change', on);
  }, []);
  return reduced;
}

export function MotionConfig({ reducedMotion = 'never', children }: { reducedMotion?: 'user' | 'always' | 'never'; transition?: Transition; children?: ReactNode }): ReactNode {
  const value = useMemo(() => ({ reducedMotion }), [reducedMotion]);
  return jsx(ConfigContext, { value, children });
}

export function LayoutGroup({ children }: { id?: string; children?: ReactNode }): ReactNode { return children; }

// ---------------------------------------------------------------------------------------------------------
// Drag (one axis, started by the screen through drag controls)

export interface DragInfo { point: { x: number; y: number }; offset: { x: number; y: number }; velocity: { x: number; y: number }; delta: { x: number; y: number } }

export interface DragControls { start(event: PointerEvent | { nativeEvent?: PointerEvent }): void; _node?: MotionNode; _begin?: (e: PointerEvent) => void }

export function useDragControls(): DragControls {
  return useMemo<DragControls>(() => ({
    start(event) {
      const e = ((event as { nativeEvent?: PointerEvent }).nativeEvent ?? event) as PointerEvent;
      this._begin?.(e);
    },
  }), []);
}

function startDrag(node: MotionNode, e: PointerEvent): void {
  const props = node.props;
  const axis = props.drag === 'y' ? 'y' : 'x';
  const el = node.el as HTMLElement;
  const origin = axis === 'x' ? e.clientX : e.clientY;
  const start = node.values[axis] ?? 0;
  const samples: Array<{ t: number; v: number }> = [];
  const elastic = props.dragElastic ?? 0.35;
  const bounds = props.dragConstraints as { left?: number; right?: number; top?: number; bottom?: number } | undefined;
  const lo = axis === 'x' ? bounds?.left : bounds?.top;
  const hi = axis === 'x' ? bounds?.right : bounds?.bottom;
  const elasticLo = typeof elastic === 'number' ? elastic : (axis === 'x' ? elastic.left : elastic.top) ?? 0.35;
  const elasticHi = typeof elastic === 'number' ? elastic : (axis === 'x' ? elastic.right : elastic.bottom) ?? 0.35;
  let moved = false;
  const info = (offset: number, client: number): DragInfo => {
    const now = performance.now();
    samples.push({ t: now, v: offset });
    while (samples.length > 2 && now - samples[0].t > 100) samples.shift();
    const first = samples[0];
    const vel = samples.length > 1 && now - first.t > 0 ? ((offset - first.v) / (now - first.t)) * 1000 : 0;
    return {
      point: { x: axis === 'x' ? client : 0, y: axis === 'y' ? client : 0 },
      offset: { x: axis === 'x' ? offset : 0, y: axis === 'y' ? offset : 0 },
      velocity: { x: axis === 'x' ? vel : 0, y: axis === 'y' ? vel : 0 },
      delta: { x: 0, y: 0 },
    };
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    const client = axis === 'x' ? ev.clientX : ev.clientY;
    const offset = client - origin;
    if (!moved && Math.abs(offset) < 3) return;
    if (!moved) { moved = true; props.onDragStart?.(ev, info(0, client)); }
    let value = start + offset;
    if (lo !== undefined && value < lo) value = lo + (value - lo) * elasticLo;
    if (hi !== undefined && value > hi) value = hi + (value - hi) * elasticHi;
    node.running.get(axis)?.done(false);
    node.values[axis] = value;
    node.write();
    props.onDrag?.(ev, info(offset, client));
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    const client = axis === 'x' ? ev.clientX : ev.clientY;
    if (moved) props.onDragEnd?.(ev, info(client - origin, client));
    if (props.dragSnapToOrigin || lo !== undefined || hi !== undefined) {
      const current = node.values[axis] ?? 0;
      const to = props.dragSnapToOrigin ? 0 : Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, current));
      void node.animate({ [axis]: to }, { type: 'spring', stiffness: 400, damping: 40 });
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  void el;
}

// ---------------------------------------------------------------------------------------------------------
// The components

const MOTION_PROPS = new Set([
  'initial', 'animate', 'exit', 'transition', 'layout', 'layoutId', 'layoutScroll', 'layoutRoot', 'variants', 'custom', 'drag', 'dragControls',
  'dragListener', 'dragSnapToOrigin', 'dragConstraints', 'dragElastic', 'dragMomentum', 'onDrag', 'onDragEnd', 'onDragStart',
  'whileTap', 'whileHover', 'whileFocus', 'whileInView', 'onAnimationComplete', 'onAnimationStart', 'onLayoutAnimationComplete',
]);

function resolve(value: unknown, variants: Record<string, Variant> | undefined, custom: unknown): Target | undefined {
  if (value === undefined || value === false || value === null) return undefined;
  if (typeof value === 'string') {
    const v = variants?.[value];
    if (!v) return undefined;
    return typeof v === 'function' ? v(custom) : v;
  }
  return value as Target;
}

function sameTarget(a: Target | undefined, b: Target | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a).filter((k) => k !== 'transition'), kb = Object.keys(b).filter((k) => k !== 'transition');
  if (ka.length !== kb.length) return false;
  return ka.every((k) => a[k] === b[k]);
}

function makeMotion(tag: string) {
  function Motion(props: any): VElement {
    const presence = useContext(PresenceContext);
    const config = useContext(ConfigContext);
    const node = useRef<MotionNode | null>(null);
    if (!node.current) node.current = new MotionNode();
    const n = node.current;
    n.props = props;
    n.reduced = config.reducedMotion === 'always' || (config.reducedMotion === 'user' && !!reducedQuery?.matches);
    const state = useRef<{ target?: Target; mounted: boolean; exiting: boolean; firstInitial: boolean }>({ mounted: false, exiting: false, firstInitial: presence ? presence.initial : true });

    const rest: any = {};
    for (const k in props) if (!MOTION_PROPS.has(k) && k !== 'ref') rest[k] = props[k];

    const userRef = props.ref as Ref<Element>;
    const setRef = useMemo(() => (el: Element | null) => {
      n.el = el;
      if (el && !state.current.mounted) {
        // The first frame shows the starting state.
        const initial = state.current.firstInitial === false || props.initial === false
          ? resolve(props.animate, props.variants, presence?.custom ?? props.custom)
          : resolve(props.initial, props.variants, presence?.custom ?? props.custom) ?? resolve(props.animate, props.variants, presence?.custom ?? props.custom);
        if (initial) n.set(stripAuto(initial, el as HTMLElement));
      }
      if (typeof userRef === 'function') userRef(el as any);
      else if (userRef && typeof userRef === 'object') (userRef as { current: unknown }).current = el;
    }, [userRef]);

    // Registration for layout and for leaving.
    useLayoutEffect(() => {
      if (props.layout || props.layoutId) layoutNodes.add(n);
      else layoutNodes.delete(n);
      if (presence?.pop) popNodes.add(n);
      return () => { layoutNodes.delete(n); popNodes.delete(n); };
    }, [!!(props.layout || props.layoutId), presence?.pop]);

    useLayoutEffect(() => {
      const unregister = presence?.register(props.exit !== undefined);
      // A shared element (layoutId) that was elsewhere a moment ago glides from there.
      const id = props.layoutId as string | undefined;
      if (id) {
        const from = lastShared.get(id);
        const box = n.box();
        if (from && box) n.glide(from, box, props.transition, true);
      }
      return () => {
        unregister?.();
        active.delete(n);
        for (const r of n.running.values()) r.done(false);
      };
    }, []);

    // Arriving, and changing what to show.
    useLayoutEffect(() => {
      const s = state.current;
      if (presence && !presence.isPresent) return;
      const target = resolve(props.animate, props.variants, props.custom);
      if (s.exiting) {
        // Back before it finished leaving.
        s.exiting = false;
        const el = n.el as HTMLElement | null;
        if (el) for (const k of ['position', 'top', 'left', 'width', 'height', 'pointer-events']) el.style.removeProperty(k);
        s.target = undefined;
      }
      if (!s.mounted) {
        s.mounted = true;
        s.target = target;
        if (target && !(state.current.firstInitial === false || props.initial === false)) {
          void n.animate(target, props.transition).then((done) => { if (done) props.onAnimationComplete?.(target); });
        } else if (target) {
          n.set(stripAuto(target, n.el as HTMLElement));
        }
        return;
      }
      if (!sameTarget(target, s.target)) {
        s.target = target;
        if (target) void n.animate(target, props.transition).then((done) => { if (done) props.onAnimationComplete?.(target); });
      }
    });

    // Leaving.
    useLayoutEffect(() => {
      if (!presence || presence.isPresent || state.current.exiting) return;
      state.current.exiting = true;
      const el = n.el as HTMLElement | null;
      if (presence.pop && el && n.pop) {
        el.style.position = 'absolute';
        el.style.top = `${n.pop.top}px`;
        el.style.left = `${n.pop.left}px`;
        el.style.width = `${n.pop.width}px`;
        el.style.height = `${n.pop.height}px`;
        el.style.pointerEvents = 'none';
      }
      const target = resolve(props.exit, props.variants, presence.custom ?? props.custom);
      if (!target) { presence.onExitComplete(); return; }
      const h = target.height === 0 && el ? { ...target } : target;
      void n.animate(h, props.transition).then(() => presence.onExitComplete());
    });

    useLayoutEffect(() => {
      const controls = props.dragControls as DragControls | undefined;
      if (!props.drag) return;
      const begin = (e: PointerEvent) => startDrag(n, e);
      if (controls) controls._begin = begin;
      const el = n.el as HTMLElement | null;
      if (props.dragListener === false || !el) return;
      el.addEventListener('pointerdown', begin);
      return () => el.removeEventListener('pointerdown', begin);
    }, [props.drag, props.dragControls, props.dragListener]);

    rest.ref = setRef;
    return jsx(tag, rest);
  }
  return Motion;
}

function stripAuto(target: Target, el: HTMLElement | null): Target {
  const out: Target = {};
  for (const k in target) {
    if (k === 'transition') continue;
    const v = target[k];
    if (v === 'auto') { if (el) el.style.removeProperty(k); continue; }
    out[k] = v;
  }
  return out;
}

export interface MotionProps {
  initial?: Target | false | string;
  animate?: Target | string;
  exit?: Target | string;
  transition?: Transition;
  layout?: boolean | 'position' | 'size';
  layoutId?: string;
  layoutScroll?: boolean;
  variants?: Record<string, Variant>;
  custom?: unknown;
  drag?: boolean | 'x' | 'y';
  dragControls?: DragControls;
  dragListener?: boolean;
  dragSnapToOrigin?: boolean;
  dragConstraints?: { left?: number; right?: number; top?: number; bottom?: number };
  dragElastic?: number | { left?: number; right?: number; top?: number; bottom?: number };
  onDrag?: (event: PointerEvent, info: DragInfo) => void;
  onDragStart?: (event: PointerEvent, info: DragInfo) => void;
  onDragEnd?: (event: PointerEvent, info: DragInfo) => void;
  onAnimationComplete?: (definition: unknown) => void;
}

type Tags = HTMLElementTagNameMap & Omit<SVGElementTagNameMap, keyof HTMLElementTagNameMap>;
const cache = new Map<string, (props: any) => VElement>();
type MotionComponents = { [K in keyof Tags]: (props: MotionProps & Omit<DOMAttributes<Tags[K]>, keyof MotionProps>) => VElement };

export const motion = new Proxy({} as MotionComponents, {
  get(_target, tag: string) {
    let c = cache.get(tag);
    if (!c) { c = makeMotion(tag); cache.set(tag, c); }
    return c;
  },
});

// ---------------------------------------------------------------------------------------------------------
// AnimatePresence: keeps a child on screen, in its place, while it animates out.

interface Kept { key: string; element: VElement; present: boolean }

export function AnimatePresence({ children, initial = true, mode = 'sync', custom, onExitComplete }: {
  children?: ReactNode; initial?: boolean; mode?: 'sync' | 'wait' | 'popLayout'; custom?: unknown; onExitComplete?: () => void;
}): ReactNode {
  const list = flatten(children);
  const store = useRef<{ kept: Kept[]; first: boolean; exits: Map<string, number>; done: Set<string> }>({ kept: [], first: true, exits: new Map(), done: new Set() });
  const [, bump] = useState(0);
  const s = store.current;
  const first = s.first;
  const presentKeys = new Set(list.map((c) => c.key));
  // Merge: every present child in its new order, leaving ones where they were.
  const next: Kept[] = [];
  const prevIndex = new Map(s.kept.map((k, i) => [k.key, i]));
  const leaving = s.kept.filter((k) => !presentKeys.has(k.key) && !s.done.has(k.key));
  let li = 0;
  for (const child of list) {
    const at = prevIndex.get(child.key);
    while (li < leaving.length && at !== undefined && (prevIndex.get(leaving[li].key) ?? 0) < at) next.push({ ...leaving[li++], present: false });
    next.push({ key: child.key, element: child.element, present: true });
  }
  while (li < leaving.length) next.push({ ...leaving[li++], present: false });
  for (const k of [...s.done]) if (presentKeys.has(k) || !s.kept.some((x) => x.key === k)) s.done.delete(k);
  s.kept = next.filter((k) => k.present || !s.done.has(k.key));
  s.first = false;

  const waiting = mode === 'wait' && s.kept.some((k) => !k.present);
  const shown = waiting ? s.kept.filter((k) => !k.present) : s.kept;
  return shown.map((k) => jsx(PresenceChild, {
    key: k.key,
    present: k.present,
    initial: first ? initial : true,
    custom,
    pop: mode === 'popLayout',
    onDone: () => {
      if (s.done.has(k.key)) return;
      s.done.add(k.key);
      bump((n) => n + 1);
      if (!s.kept.some((x) => !x.present && !s.done.has(x.key))) onExitComplete?.();
    },
    children: k.element,
  }));
}

function PresenceChild({ present, initial, custom, pop, onDone, children }: { present: boolean; initial: boolean; custom: unknown; pop: boolean; onDone: () => void; children: VElement }): ReactNode {
  const exits = useRef(0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const pending = useRef(0);
  const firstInitial = useRef(initial);
  const value = useMemo<Presence>(() => ({
    isPresent: present,
    initial: firstInitial.current,
    custom,
    pop,
    register: (hasExit: boolean) => {
      if (hasExit) exits.current++;
      return () => { if (hasExit) exits.current--; };
    },
    onExitComplete: () => {
      pending.current--;
      if (pending.current <= 0) doneRef.current();
    },
  }), [present, custom, pop]);
  useLayoutEffect(() => {
    if (present) return;
    pending.current = exits.current;
    if (exits.current === 0) doneRef.current();
  }, [present]);
  return jsx(PresenceContext, { value, children });
}

function flatten(children: ReactNode): Array<{ key: string; element: VElement }> {
  const out: Array<{ key: string; element: VElement }> = [];
  const walk = (n: ReactNode, path: string) => {
    if (n === null || n === undefined || typeof n === 'boolean') return;
    if (Array.isArray(n)) { n.forEach((c, i) => walk(c, `${path}${i}.`)); return; }
    if (typeof n === 'object' && (n as VElement).$$v) {
      const el = n as VElement;
      out.push({ key: el.key != null ? `k${String(el.key)}` : `${path}#`, element: el });
    }
  };
  walk(children, '');
  return out;
}
