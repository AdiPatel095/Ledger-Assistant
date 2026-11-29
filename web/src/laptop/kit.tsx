// The laptop design's own pieces ("Traverse"): the reel of scenes an area is made of, a scene's three bands,
// the tape that draws money as length, and the small things around them. See laptop.css for the idea.

import { scaleLinear } from '@ledger/scale';
import { motion } from '@ledger/motion';
import {
  Children, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode,
} from '@ledger/view';
import { createPortal } from '@ledger/view';
import { useRoute, type Section } from '../app/router.ts';
import { compact, dollars } from '../ui/format.ts';
import { cx, Icon, useRem, useSize } from '../ui/kit.tsx';

/** Each area's hue, for the spine, which shows them all at once. Mirrors `:root[data-area]` in ui/theme.css. */
export const AREA_HUE: Record<Section, number> = {
  overview: 165, spending: 32, budget: 92, review: 228, credits: 352, plan: 292, accounts: 182, income: 318, events: 62, goals: 138, investments: 258, settings: 205,
};

/** Opens an area (and a screen inside it) the laptop way: its band's color runs out across the window from the spine. */
export function visit(section: Section, ...rest: string[]): void {
  const band = document.querySelector<HTMLElement>(`[data-band="${section}"]`)?.getBoundingClientRect();
  const root = document.documentElement;
  root.style.setProperty('--lt-from-top', `${band ? band.top : 0}px`);
  root.style.setProperty('--lt-from-bottom', `${band ? window.innerHeight - band.bottom : 0}px`);
  useRoute.getState().go(section, ...rest);
}

const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/** A small key cap, shown on the control the key presses. */
export function Key({ children }: { children: ReactNode }) {
  return <kbd className="lt-key" aria-hidden="true">{children}</kbd>;
}

/** An editor or a menu is open over the page (not one that is on its way out). */
export const covered = (): boolean => !!document.querySelector('[role="dialog"][data-open], [role="menu"][data-open], [role="listbox"][data-open]');

/**
 * A key press that isn't a shortcut: something is being typed, a menu or an editor is open, or it belongs
 * to the browser.
 */
export function taken(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return true;
  const el = e.target instanceof Element ? e.target : null;
  if (el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="listbox"]')) return true;
  return covered();
}

/** Shortcuts of one scene: live only while that scene is the one in the window. Keys are `KeyboardEvent.key`. */
export function useKeys(keys: Record<string, () => void>, on = true): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!on) return;
    const press = (e: KeyboardEvent) => {
      const run = latest.current[e.key];
      if (!run || taken(e)) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [on]);
}

/* ---------------------------------------------------------------------------------------------- the reel */

/** Where the frame wants the reel's stations drawn: the line along the bottom edge. */
export const FrameSlots = createContext<{ index: HTMLElement | null }>({ index: null });

interface ReelState {
  count: number;
  /** The scene in the window (the nearer one, mid-travel). */
  current: number;
  /** Travels to a scene, by its place or its id. */
  go: (to: number | string, instant?: boolean) => void;
  rail: HTMLElement | null;
  name: (index: number, id: string) => void;
}
const ReelContext = createContext<ReelState | null>(null);
const PlaceContext = createContext(-1);

/** The reel a scene is on: which scene is in the window, and a way to travel to another. */
export function useReel(): Pick<ReelState, 'count' | 'current' | 'go'> {
  const reel = useContext(ReelContext);
  if (!reel) throw new Error('useReel outside a Reel');
  return reel;
}

/**
 * An area: its scenes side by side, one filling the window at a time. Two fingers sideways, the arrow keys,
 * Home and End, a station on the line, or dragging along the line all travel it. Each child is one scene
 * (a component that renders a `Scene`).
 *
 * With `routed`, the scenes are the area's screens: the first scene is the area's own address and every
 * other scene's `id` is the first part of the address after the area, so `/plan/accounts` opens on the scene
 * with id "accounts", travelling changes the address, and Back travels back.
 */
export function Reel({ children, routed }: { children: ReactNode; routed?: boolean }) {
  const slot = useContext(FrameSlots).index;
  const scenes = Children.toArray(children);
  const count = scenes.length;
  const track = useRef<HTMLDivElement>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const [current, setCurrent] = useState(0);
  const ids = useRef<string[]>([]);
  // Where the last request to travel was headed: a second press of an arrow goes on from there.
  const aim = useRef(0);
  const spring = useRef<{ frame: number; v: number; x: number; to: number } | null>(null);
  const scrub = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const section = useRoute((s) => s.section);
  const screen = useRoute((s) => s.rest[0] ?? '');
  const open = useRoute((s) => s.go);
  const scrubbed = useRef(0);

  const settle = useCallback(() => {
    if (!spring.current) return;
    cancelAnimationFrame(spring.current.frame);
    spring.current = null;
    track.current?.style.removeProperty('scroll-snap-type');
  }, []);

  const go = useCallback((to: number | string, instant?: boolean, velocity = 0) => {
    const el = track.current;
    const index = typeof to === 'number' ? to : ids.current.indexOf(to);
    if (!el || index < 0) return;
    const target = Math.max(0, Math.min(count - 1, index));
    aim.current = target;
    const left = target * el.clientWidth;
    // Without motion, or while the page isn't being drawn (no frames, no scroll events), it is simply there.
    if (instant || still() || document.hidden) {
      settle();
      el.scrollLeft = left;
      setCurrent(target);
      return;
    }
    // A spring carries the reel there; a new request while it's moving keeps its speed.
    const from = spring.current;
    if (from) cancelAnimationFrame(from.frame);
    const s = { frame: 0, v: from?.v ?? velocity, x: from?.x ?? el.scrollLeft, to: left };
    spring.current = s;
    el.style.scrollSnapType = 'none';
    let last = performance.now();
    const stiffness = 105, damping = 2 * Math.sqrt(stiffness) * 0.86;
    const step = (now: number) => {
      let dt = Math.min(0.034, (now - last) / 1000);
      last = now;
      while (dt > 0) {
        const h = Math.min(dt, 0.004);
        s.v += (-stiffness * (s.x - s.to) - damping * s.v) * h;
        s.x += s.v * h;
        dt -= h;
      }
      if (Math.abs(s.x - s.to) < 0.5 && Math.abs(s.v) < 6) {
        el.scrollLeft = s.to;
        settle();
        setCurrent(target);
        return;
      }
      el.scrollLeft = s.x;
      s.frame = requestAnimationFrame(step);
    };
    s.frame = requestAnimationFrame(step);
  }, [count, settle]);

  // Which scene is in the window follows the scroll; two fingers on the reel take over from a spring.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const scrolled = () => {
      const index = Math.max(0, Math.min(count - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
      setCurrent(index);
      if (!spring.current) aim.current = index;
    };
    const touched = () => settle();
    el.addEventListener('scroll', scrolled, { passive: true });
    el.addEventListener('touchstart', touched, { passive: true });
    return () => {
      el.removeEventListener('scroll', scrolled);
      el.removeEventListener('touchstart', touched);
      settle();
    };
  }, [count, settle]);

  // Two fingers sideways. The reel follows the fingers exactly, never further than the next scene; when
  // they let go (or the swipe is clearly on its way) the spring takes it to the scene it's nearest, or on
  // to the next once it has moved a sixth of the way. What the trackpad sends after that (its coasting) is
  // left alone until a new swipe starts. A wheel that turns in clicks moves one scene a click.
  const swipe = useRef<{ base: number; last: number; size: number; falling: number; v: number; locked: boolean; timer: number } | null>(null);
  const push = useCallback((dx: number, time: number) => {
    const el = track.current;
    if (!el) return;
    const width = Math.max(1, el.clientWidth);
    let g = swipe.current;
    if (!g || time - g.last > 140 || (g.locked && Math.abs(dx) > g.size * 2.2 + 6)) {
      if (g) clearTimeout(g.timer);
      const base = aim.current;
      settle();
      el.style.scrollSnapType = 'none';
      g = swipe.current = { base, last: time - 16, size: 0, falling: 0, v: 0, locked: false, timer: 0 };
      if (Math.abs(dx) >= 80) {
        g.locked = true;
        g.size = Math.abs(dx);
        g.last = time;
        go(base + Math.sign(dx));
        return;
      }
    }
    const now = g;
    now.v = 0.55 * now.v + 0.45 * (dx / Math.max(4, time - now.last)) * 1000;
    now.falling = Math.abs(dx) < now.size ? now.falling + 1 : 0;
    now.size = Math.abs(dx);
    now.last = time;
    if (now.locked) return;
    const low = Math.max(0, (now.base - 1) * width), high = Math.min((count - 1) * width, (now.base + 1) * width);
    el.scrollLeft = Math.max(low, Math.min(high, el.scrollLeft + dx));
    const moved = () => el.scrollLeft - now.base * width;
    const land = (far: number) => {
      clearTimeout(now.timer);
      now.locked = true;
      const by = moved();
      go(Math.abs(by) >= width * far ? now.base + Math.sign(by) : now.base, false, now.v);
    };
    clearTimeout(now.timer);
    if (Math.abs(moved()) >= width * 0.5 || (now.falling >= 4 && now.size < 6 && Math.abs(moved()) >= width * 0.16)) land(0.16);
    else now.timer = window.setTimeout(() => { if (swipe.current === now && !now.locked) land(0.16); }, 110);
  }, [count, go, settle]);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    // A table inside a scene that scrolls sideways itself keeps the swipe that starts on it, to its end.
    let inner = -Infinity;
    const scroller = (from: EventTarget | null): HTMLElement | undefined => {
      for (let node = from instanceof HTMLElement ? from : null; node && node !== el; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return node;
      }
      return undefined;
    };
    const wheel = (e: WheelEvent) => {
      const dx = e.deltaMode === 1 ? e.deltaX * 40 : e.deltaX;
      // Mostly up or down belongs to whatever scrolls under the pointer; a pinch belongs to the browser.
      if (e.ctrlKey || dx === 0 || Math.abs(dx) <= Math.abs(e.deltaY) * 1.2) return;
      const within = scroller(e.target);
      const room = within && (dx > 0 ? within.scrollLeft + within.clientWidth < within.scrollWidth - 1 : within.scrollLeft > 0);
      if (room || e.timeStamp - inner < 140) {
        inner = e.timeStamp;
        // At its end, the rest of that swipe goes nowhere rather than on to the reel.
        if (!room) e.preventDefault();
        return;
      }
      e.preventDefault();
      push(dx, e.timeStamp);
    };
    const targets = [el, rail].filter((t): t is HTMLElement => !!t);
    targets.forEach((t) => t.addEventListener('wheel', wheel, { passive: false }));
    return () => {
      targets.forEach((t) => t.removeEventListener('wheel', wheel));
      if (swipe.current) clearTimeout(swipe.current.timer);
    };
  }, [push, rail]);

  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (taken(e)) return;
      const to = e.key === 'ArrowRight' ? aim.current + 1 : e.key === 'ArrowLeft' ? aim.current - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : undefined;
      if (to === undefined) return;
      e.preventDefault();
      go(to);
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [count, go]);

  // The scenes are the area's screens: the address opens one, and the address follows the reel once it has
  // come to rest on a scene. The first scene is the area's own address.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!routed) return;
    const index = screen === '' ? 0 : Math.max(0, ids.current.indexOf(screen));
    if (index !== aim.current || !opened.current) go(index, !opened.current);
    opened.current = true;
  }, [routed, screen, go]);
  useEffect(() => {
    if (!routed) return;
    const id = current === 0 ? '' : ids.current[current] ?? '';
    if (id === screen) return;
    const timer = window.setInterval(() => {
      const el = track.current;
      if (!el || spring.current || scrub.current?.moved || Math.abs(el.scrollLeft - current * el.clientWidth) > 1) return;
      clearInterval(timer);
      open(section, ...(id ? [id] : []));
    }, 120);
    return () => clearInterval(timer);
  }, [routed, current, screen, section, open]);

  // Where each scene's figure flies to: from its place in the scene to its station on the line.
  const measure = useCallback(() => {
    const el = track.current;
    if (!el || !rail) return;
    const box = el.getBoundingClientRect();
    el.style.setProperty('--lt-w', `${el.clientWidth}px`);
    el.querySelectorAll<HTMLElement>('.lt-scene').forEach((scene) => {
      const fig = scene.querySelector<HTMLElement>('.lt-fig');
      const dock = rail.querySelector<HTMLElement>(`.lt-station[data-i="${scene.dataset.i}"] .lt-station__fig`);
      if (!fig || !dock) return;
      let left = 0, top = 0;
      for (let node: HTMLElement | null = fig; node && node !== scene; node = node.offsetParent as HTMLElement | null) {
        left += node.offsetLeft;
        top += node.offsetTop;
      }
      const to = dock.getBoundingClientRect();
      const scale = parseFloat(getComputedStyle(dock).fontSize) / (parseFloat(getComputedStyle(fig).fontSize) || 1);
      fig.style.setProperty('--dx', `${(to.left - box.left - left).toFixed(1)}px`);
      // The two sizes are set on different line heights; this lines their digits up.
      fig.style.setProperty('--dy', `${(to.top + to.height / 2 - box.top - top - (fig.offsetHeight * scale) / 2).toFixed(1)}px`);
      fig.style.setProperty('--s', scale.toFixed(4));
    });
  }, [rail]);
  useLayoutEffect(() => {
    measure();
    const el = track.current;
    if (!el || !rail) return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    watch.observe(rail);
    el.querySelectorAll('.lt-scene__head').forEach((head) => watch.observe(head));
    void document.fonts?.ready.then(measure);
    return () => watch.disconnect();
  }, [measure, rail, count]);

  // Dragging along the line scrubs the reel: one station's width is one scene.
  const grab = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !track.current) return;
    scrub.current = { x: e.clientX, left: track.current.scrollLeft, moved: false };
  };
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = scrub.current, el = track.current;
    if (!s || !el) return;
    if (!s.moved && Math.abs(e.clientX - s.x) < 5) return;
    if (!s.moved) {
      s.moved = true;
      settle();
      el.style.scrollSnapType = 'none';
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const station = e.currentTarget.clientWidth / count;
    el.scrollLeft = s.left + ((e.clientX - s.x) / station) * el.clientWidth;
  };
  const drop = () => {
    const s = scrub.current, el = track.current;
    scrub.current = null;
    if (!s?.moved || !el) return;
    // Hand the reel back to the spring from where it was let go; the press that ends a drag picks no station.
    scrubbed.current = performance.now();
    go(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
  };

  const name = useCallback((index: number, id: string) => { ids.current[index] = id; }, []);
  const state = useMemo<ReelState>(() => ({ count, current, go, rail, name }), [count, current, go, rail, name]);

  return (
    <ReelContext.Provider value={state}>
      <div className="lt-reel">
        <div ref={track} className="lt-track">
          {scenes.map((scene, i) => <PlaceContext.Provider key={i} value={i}>{scene}</PlaceContext.Provider>)}
        </div>
      </div>
      {slot && createPortal(
        <nav className="lt-index" aria-label="Scenes">
          <button type="button" className="lt-index__step" onClick={() => go(aim.current - 1)} disabled={current === 0} aria-label="The scene before">
            <Icon name="chevron_left" />
            <Key>←</Key>
          </button>
          <div ref={setRail} className="lt-index__rail" style={{ '--n': count, '--at': current } as CSSProperties}
            onPointerDown={grab} onPointerMove={drag} onPointerUp={drop} onPointerCancel={drop}
            onClickCapture={(e) => { if (performance.now() - scrubbed.current < 250) e.stopPropagation(); }}>
            <span className="lt-index__marker" />
          </div>
          <button type="button" className="lt-index__step" onClick={() => go(aim.current + 1)} disabled={current === count - 1} aria-label="The scene after">
            <Icon name="chevron_right" />
            <Key>→</Key>
          </button>
        </nav>,
        slot,
      )}
    </ReelContext.Provider>
  );
}

/**
 * Whether this scene is the one in the window. Works in the component that renders the `Scene` and in
 * anything inside it: use it to keep a scene's keys and timers to the time it's on.
 */
export function useScene(): { on: boolean; index: number } {
  const reel = useContext(ReelContext);
  const index = useContext(PlaceContext);
  return { on: !!reel && reel.current === index, index };
}

/**
 * One scene of a reel: the figure that matters with its caption (and `aside`, beside it), then the bands
 * given as children: a `Channel` for the drawing and a `Ledger` for the rows under it. `name` and `figure`
 * are also its station on the line; the figure flies between the two as the reel travels.
 */
export function Scene({ id, name, figure, caption, tone, aside, className, children }: {
  /** Its name to `useReel().go`, and with a routed reel the screen's part of the address. */
  id: string;
  name: string;
  figure: ReactNode;
  caption: ReactNode;
  tone?: 'pos' | 'neg' | 'warn';
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const reel = useContext(ReelContext);
  const index = useContext(PlaceContext);
  if (!reel || index < 0) throw new Error('Scene outside a Reel');
  const on = reel.current === index;
  const [seen, setSeen] = useState(false);
  reel.name(index, id);
  // The drawing plays when the scene first arrives in the window.
  useEffect(() => {
    if (!on || seen) return;
    const frame = requestAnimationFrame(() => setSeen(true));
    return () => cancelAnimationFrame(frame);
  }, [on, seen]);
  const timeline = { '--lt-tl': `--lt-s${index}` } as CSSProperties;
  return (
    <>
      <section className={cx('lt-scene', seen && 'lt-scene--seen', className)} data-scene={id} data-i={index} aria-label={name} inert={!on}
        style={{ ...timeline, viewTimeline: `--lt-s${index} inline` } as CSSProperties}>
        <header className="lt-scene__head lt-band">
          <div className="lt-headline">
            <div className={cx('lt-fig display', tone)}>{figure}</div>
            <p className="lt-caption">{caption}</p>
          </div>
          {aside != null && <div className="lt-scene__aside">{aside}</div>}
        </header>
        {children}
      </section>
      {reel.rail && createPortal(
        <button type="button" className="lt-station" data-i={index} style={{ '--i': index, ...timeline } as CSSProperties}
          aria-current={on ? 'true' : undefined} onClick={() => reel.go(index)}>
          <span className="lt-station__name">{name}</span>
          <span className={cx('lt-station__fig display', tone)}>{figure}</span>
        </button>,
        reel.rail,
      )}
    </>
  );
}

/**
 * The deep band across the middle of a scene: its one drawing. Three columns shared with the ledger under
 * it: what the line is (`Gutter`), the line itself, its figures (`Values`). `fill` gives it the height the
 * scene has to spare (a chart); otherwise it is as tall as what's in it (a tape).
 */
export function Channel({ fill, className, children }: { fill?: boolean; className?: string; children: ReactNode }) {
  return <div className={cx('lt-channel lt-band stage', fill && 'lt-channel--fill', className)}>{children}</div>;
}

/**
 * The rows under the channel. It scrolls inside the scene when they don't fit. `spread` lets a short list of
 * `Row`s share the height there is to spare; `hug` makes the ledger only as tall as what's in it. `aside` is
 * a companion column at its right, on the other ground, for a second list that belongs beside the rows (what
 * needs attention, the same things cut another way); the two scroll separately. Start each list in it with a
 * `Heading`.
 */
export function Ledger({ hug, spread, aside, className, children }: { hug?: boolean; spread?: boolean; aside?: ReactNode; className?: string; children: ReactNode }) {
  const split = aside != null && aside !== false;
  const rows = <div className={cx('lt-ledger', !split && 'lt-band', hug && 'lt-ledger--hug', spread && 'lt-ledger--spread', className)}>{children}</div>;
  return split ? <div className="lt-split lt-band">{rows}<aside className="lt-aside">{aside}</aside></div> : rows;
}

/** The title of a list in a ledger or its companion column, with a detail beside it and controls at its end. It stays put while the list scrolls. */
export function Heading({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <header className="lt-heading">
      <h2 className="title">{title}</h2>
      {detail != null && <span className="small muted num truncate">{detail}</span>}
      {children != null && <span className="lt-heading__end">{children}</span>}
    </header>
  );
}

/** The first column: what the line beside it is. `title` names it, `label` says its unit or span; children go under them. */
export function Gutter({ title, label, className, children }: { title?: ReactNode; label?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <div className={cx('lt-gutter', title != null && 'lt-gutter--named', className)}>
      {title != null && <h2 className="title lt-gutter__title">{title}</h2>}
      {label != null && <span className="label">{label}</span>}
      {children}
    </div>
  );
}

/** The middle column when it's more than one thing: a tape with its `Spans`, `Ruler`s or `Axis` stacked on it. */
export function Line({ className, children, ref }: { className?: string; children: ReactNode; ref?: React.Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cx('lt-line', className)}>{children}</div>;
}

/** The last column: the line's figures. `figure` (with a `note` under it) is its total; children are `Fact`s. */
export function Values({ figure, note, tone, className, children }: { figure?: ReactNode; note?: ReactNode; tone?: 'pos' | 'neg' | 'warn'; className?: string; children?: ReactNode }) {
  return (
    <div className={cx('lt-values num', className)}>
      {figure != null && <strong className={cx('lt-values__figure', tone)}>{figure}</strong>}
      {note != null && <span className="small muted">{note}</span>}
      {children}
    </div>
  );
}

/** Words set on a stretch of a tape (what's left, between what's spent and the budget). A child of `Tape`; `from` and `to` are amounts. */
export function Callout({ scale, from, to, tone, children }: { scale: number; from: number; to: number; tone?: 'neg'; children: ReactNode }) {
  const top = Math.max(scale, 1e-9);
  return (
    <span className={cx('lt-callout', tone)} style={{ left: pct(Math.min(from, to) / top), width: pct(Math.abs(to - from) / top) }}>
      <span className="figure">{children}</span>
    </span>
  );
}

/* -------------------------------------------------------------------------------------------- the tape */

/** One amount on a tape. */
export interface Piece {
  id: string;
  amount: number;
  color: string;
  /** Written inside it when it's long enough. */
  label?: string;
  /** How it's drawn: solid (what happened, the default), hatched (a forecast), or an outline (the plan, a budget). */
  kind?: 'solid' | 'hatch' | 'line';
  /** Stands back: it's after the moment being read, or outside what's picked. */
  off?: boolean;
  /** Starts a new stretch (a month in a year): a firmer edge before it. */
  first?: boolean;
}

/**
 * Amounts laid end to end along one line, to scale: `scale` is the amount at the right end. `ahead` is
 * where it's headed (hatched from the end of the pieces to there), `limit` the mark across it (a budget, a
 * plan), `due` a small notch for where it's expected to be by now. A limit is a ceiling: what's past it is
 * flagged red, unless it is a `target` (income against what the plan expected). Children are drawn in the
 * same space (labels, handles).
 */
export function Tape({ scale, pieces, size, ahead, limit, target, due, hot, dim, labels, bare, live, onHot, onRead, onPick, className, style, children }: {
  scale: number;
  pieces: Piece[];
  /** Its height: the scene's one drawing ('hero'), a line beside it ('line'), or a row's ('row'). Without it, `--tape-h` in `style`. */
  size?: 'hero' | 'line' | 'row';
  ahead?: number;
  limit?: number;
  target?: boolean;
  due?: number;
  /** The piece the pointer is on, and whether the others stand back. */
  hot?: string | null;
  dim?: boolean;
  /** Names inside the pieces that have room: with their amounts, or ('name') the names alone. */
  labels?: boolean | 'name';
  /** Not part of a scene's arrival: drawn at once. */
  bare?: boolean;
  /** Something is being dragged along it: it follows without easing. */
  live?: boolean;
  /** The piece under the pointer. */
  onHot?: (id: string | null) => void;
  /** The amount under the pointer, along the whole line (also where no piece is). */
  onRead?: (amount: number | null) => void;
  onPick?: (id: string) => void;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const [box, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const top = Math.max(scale, 1e-9);
  let at = 0;
  const placed = pieces.map((p) => {
    const from = at;
    at += Math.max(0, p.amount);
    return { p, from };
  });
  const total = at;
  const end = ahead != null && ahead > total + 0.005 ? ahead : undefined;
  const mark = limit != null && limit > 0.5 ? limit : undefined;
  const ceiling = target ? undefined : mark;
  const over = ceiling != null && total > ceiling + 0.5;
  const read = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (onHot) {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-piece]')?.dataset.piece ?? null;
      if (id !== (hot ?? null)) onHot(id);
    }
    if (onRead) {
      const b = e.currentTarget.getBoundingClientRect();
      onRead(Math.max(0, Math.min(1, (e.clientX - b.left) / Math.max(1, b.width))) * top);
    }
  };
  const leave = () => {
    onHot?.(null);
    onRead?.(null);
  };
  const follows = onHot || onRead;
  return (
    <div ref={box} className={cx('lt-tape', size && `lt-tape--${size}`, bare && 'lt-tape--bare', live && 'lt-tape--live', className)} style={style}
      onPointerMove={follows ? read : undefined} onPointerLeave={follows ? leave : undefined}>
      <div className="lt-tape__bed" />
      <div className="lt-tape__run">
        {placed.map(({ p, from }) => {
          const px = (p.amount / top) * width;
          return (
            <div key={p.id} data-piece={p.id} style={{ left: pct(from / top), width: pct(p.amount / top), '--c': p.color } as CSSProperties}
              className={cx('lt-piece', p.kind === 'hatch' && 'lt-piece--hatch lt-hatch', p.kind === 'line' && 'lt-piece--line', p.first && 'lt-piece--first',
                onPick && 'lt-piece--press', px < 0.1875 * rem && 'lt-piece--fine', hot === p.id && 'lt-piece--hot', (p.off || (dim && hot != null && hot !== p.id)) && 'lt-piece--dim')}
              onClick={onPick ? () => onPick(p.id) : undefined}>
              {labels && p.label && px >= (labels === 'name' ? p.label.length * 0.6 + 1.5 : 6.25) * rem && (
                <span className="lt-piece__label"><span>{p.label}</span>{labels !== 'name' && <span className="num">{dollars(p.amount)}</span>}</span>
              )}
            </div>
          );
        })}
      </div>
      {end != null && !(ceiling != null && total >= ceiling) && (
        <div className="lt-tape__ahead lt-hatch" style={{ left: pct(total / top), width: pct((Math.min(end, ceiling ?? end) - total) / top) }} />
      )}
      {end != null && ceiling != null && end > ceiling + 0.5 && (
        <div className="lt-tape__ahead lt-tape__ahead--over lt-hatch" style={{ left: pct(Math.max(total, ceiling) / top), width: pct((end - Math.max(total, ceiling)) / top) }} />
      )}
      {over && ceiling != null && <div className="lt-tape__over" style={{ left: pct(ceiling / top), width: pct((total - ceiling) / top) }} />}
      {mark != null && <div className="lt-tape__limit" style={{ left: pct(mark / top) }} />}
      {due != null && due > 0 && due < top && <div className="lt-tape__due" style={{ left: pct(due / top) }} />}
      {children}
    </div>
  );
}

/**
 * A level against its plan, on a line that can run below zero: solid from zero to where it is `now`,
 * hatching from there to where it's `headed`, a mark across at the `plan`. `lo` and `hi` are the amounts at
 * the two ends of the line. Below zero it is red.
 */
export function Level({ lo, hi, now, size, headed, plan, onRead, className, style, children }: {
  lo: number;
  hi: number;
  now: number;
  /** Its height, as for `Tape`. */
  size?: 'hero' | 'line' | 'row';
  headed?: number;
  plan?: number;
  onRead?: (amount: number | null) => void;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const span = Math.max(hi - lo, 1e-9);
  const x = (v: number) => (Math.max(lo, Math.min(hi, v)) - lo) / span;
  // A stretch of the line, split at zero so the part below it is red.
  const stretch = (from: number, to: number, kind: 'solid' | 'hatch') => {
    const a = Math.min(from, to), b = Math.max(from, to);
    const parts: { a: number; b: number; under: boolean }[] = [];
    if (a < 0) parts.push({ a, b: Math.min(b, 0), under: true });
    if (b > 0) parts.push({ a: Math.max(a, 0), b, under: false });
    return parts.filter((p) => p.b - p.a > span * 0.0005).map((p) => (
      <div key={`${kind}${p.under ? '-' : '+'}`} style={{ left: pct(x(p.a)), width: pct(x(p.b) - x(p.a)) }}
        className={cx(kind === 'solid' ? 'lt-level__solid' : 'lt-level__ahead lt-hatch', p.under && 'lt-level--under')} />
    ));
  };
  const read = (e: ReactPointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    onRead?.(lo + Math.max(0, Math.min(1, (e.clientX - b.left) / Math.max(1, b.width))) * span);
  };
  return (
    <div className={cx('lt-tape lt-level', size && `lt-tape--${size}`, className)} style={style} onPointerMove={onRead ? read : undefined} onPointerLeave={onRead ? () => onRead(null) : undefined}>
      <div className="lt-tape__bed" />
      <div className="lt-tape__run">{stretch(0, now, 'solid')}</div>
      {headed != null && stretch(now, headed, 'hatch')}
      {lo < 0 && <div className="lt-level__zero" style={{ left: pct(x(0)) }} />}
      {plan != null && <div className="lt-tape__limit" style={{ left: pct(x(plan)) }} />}
      {children}
    </div>
  );
}

/** A tick on a ruler. */
export interface Tick {
  at: number;
  label?: string;
  /** Still ahead: dotted. */
  ahead?: boolean;
  /** The one that stands for now. */
  on?: boolean;
  /** The one the pointer is reading. */
  read?: boolean;
}

/** Ticks at amounts along a tape of the same `scale` (and `origin`, the amount at its left end), above it or below it. */
export function Ruler({ scale, origin = 0, ticks, side }: { scale: number; origin?: number; ticks: Tick[]; side: 'above' | 'below' }) {
  return (
    <div className={cx('lt-ruler', `lt-ruler--${side}`)} aria-hidden="true">
      {ticks.map((t, i) => (
        <span key={i} className={cx('lt-tick', t.ahead && 'lt-tick--ahead', t.on && 'lt-tick--on', t.read && 'lt-tick--read')} style={{ left: pct((t.at - origin) / Math.max(scale, 1e-9)) }}>
          {t.label != null && <span>{t.label}</span>}
        </span>
      ))}
    </div>
  );
}

/** The dollars a tape's length stands for. */
export function Axis({ scale, origin = 0, count = 6 }: { scale: number; origin?: number; count?: number }) {
  const ticks = scaleLinear().domain([origin, origin + scale]).ticks(count).filter((t) => t - origin < scale * 0.985);
  return (
    <div className="lt-ruler lt-ruler--axis" aria-hidden="true">
      {ticks.map((t) => <span key={t} className="lt-tick" style={{ left: pct((t - origin) / Math.max(scale, 1e-9)) }}><span>{compact(t)}</span></span>)}
    </div>
  );
}

/** A named stretch along a tape. */
export interface Span {
  id: string;
  from: number;
  to: number;
  label: string;
  /** The one that's picked, or that stands for now. */
  on?: boolean;
  /** The one the pointer is reading. */
  read?: boolean;
  /** Still ahead: its edge is dotted. */
  ahead?: boolean;
  /** Its name sits at its end and always shows, however short the stretch (today, on a month). */
  edge?: boolean;
}

/**
 * Stretches of a tape by name (the days of a month, the months of a year), above or below it. A name shows
 * when its stretch has room for it. With `onPick` each is pressed to choose it.
 */
export function Spans({ scale, spans, onPick, onHot }: { scale: number; spans: Span[]; onPick?: (id: string) => void; onHot?: (id: string | null) => void }) {
  const [box, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const top = Math.max(scale, 1e-9);
  const room = (label: string) => (label.length * 0.4 + 0.75) * rem;
  // A name held at its stretch's end covers the names it reaches over.
  const held = spans.filter((s) => s.edge).map((s) => ({ id: s.id, to: (s.to / top) * width, from: (s.to / top) * width - room(s.label) }));
  return (
    <div ref={box} className="lt-spans" onPointerLeave={onHot ? () => onHot(null) : undefined}>
      {spans.map((s) => {
        const from = (s.from / top) * width, to = (s.to / top) * width;
        const fits = s.edge || (to - from >= room(s.label) && !held.some((h) => h.id !== s.id && to > h.from - 2 && from < h.to + 2));
        const style = { left: pct(s.from / top), width: pct((s.to - s.from) / top) };
        const className = cx('lt-span', s.on && 'lt-span--on', s.read && 'lt-span--read', s.ahead && 'lt-span--ahead', s.edge && 'lt-span--edge');
        const name = fits && width > 0 ? <span>{s.label}</span> : null;
        return onPick
          ? <button key={s.id} type="button" className={className} style={style} aria-pressed={!!s.on} aria-label={s.label} onClick={() => onPick(s.id)} onPointerEnter={onHot ? () => onHot(s.id) : undefined}>{name}</button>
          : <span key={s.id} className={className} style={style}>{name}</span>;
      })}
    </div>
  );
}

/** Which ticks keep their label: the ones that must, then every other one that clears its neighbours by `gap` px. */
export function spaced<T extends { at: number }>(ticks: T[], scale: number, width: number, gap: number, keep?: (t: T) => boolean): Set<T> {
  const x = (t: T) => (t.at / Math.max(scale, 1e-9)) * width;
  const must = keep ? ticks.filter(keep) : [];
  const out = new Set<T>(must);
  let last = -Infinity;
  for (const t of ticks) {
    if (out.has(t)) {
      last = x(t);
      continue;
    }
    if (x(t) - last < gap || must.some((m) => Math.abs(x(m) - x(t)) < gap)) continue;
    out.add(t);
    last = x(t);
  }
  return out;
}

/* ------------------------------------------------------------------------------------- pointer and words */

let pointer = { x: 0, y: 0 };
window.addEventListener('pointermove', (e) => { pointer = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });

/** A tag that follows the pointer while `show` is on, saying what it's on. It stays inside the window. */
export function Readout({ show, children }: { show: boolean; children: ReactNode }) {
  const tag = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const el = tag.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const left = pointer.x + rem + w > window.innerWidth ? pointer.x - rem - w : pointer.x + rem;
    const top = pointer.y - h - rem < 0.25 * rem ? pointer.y + 1.125 * rem : pointer.y - h - 0.875 * rem;
    el.style.transform = `translate(${Math.max(0.25 * rem, left)}px, ${top}px)`;
  }, []);
  useLayoutEffect(() => {
    if (show) place();
  });
  useEffect(() => {
    if (!show) return;
    window.addEventListener('pointermove', place, { passive: true });
    return () => window.removeEventListener('pointermove', place);
  }, [show, place]);
  return createPortal(<div ref={tag} className={cx('lt-readout', show && 'lt-readout--on')} role="status">{show && children}</div>, document.body);
}

/**
 * A row of a ledger on the scene's three columns: what it is, its line (the children, usually a `Tape`), its
 * figures. With `onClick` its name is pressed to pick it. `head` makes it the row of column titles.
 */
export function Row({ name, sub, dot, values, head, onClick, pressed, dim, hot, onHot, className, children }: {
  name: ReactNode;
  sub?: ReactNode;
  dot?: string;
  values?: ReactNode;
  head?: boolean;
  onClick?: () => void;
  pressed?: boolean;
  dim?: boolean;
  hot?: boolean;
  onHot?: (on: boolean) => void;
  className?: string;
  children?: ReactNode;
}) {
  const label = (
    <>
      {dot && <span className="lt-swatch" style={{ '--c': dot } as CSSProperties} />}
      <span className="lt-row__text">
        <span className="lt-row__title truncate">{name}</span>
        {sub != null && <span className="lt-row__sub tiny muted truncate">{sub}</span>}
      </span>
    </>
  );
  return (
    <div className={cx('lt-row', head && 'lt-row--head label', hot && 'lt-row--hot', dim && 'lt-row--dim', pressed && 'lt-row--on', className)}
      onPointerEnter={onHot ? () => onHot(true) : undefined} onPointerLeave={onHot ? () => onHot(false) : undefined}>
      {onClick
        ? <button type="button" className="lt-row__name lt-gutter" aria-pressed={pressed} onClick={onClick}>{label}</button>
        : <div className="lt-row__name lt-gutter">{label}</div>}
      <div className="lt-row__line">{children}</div>
      <div className="lt-row__values lt-values num">{values}</div>
    </div>
  );
}

/** A label over a value. */
export function Fact({ label, tone, children }: { label: string; tone?: 'pos' | 'neg' | 'warn'; children: ReactNode }) {
  return (
    <div className="lt-fact">
      <span className="label">{label}</span>
      <span className={cx('lt-fact__value', tone)}>{children}</span>
    </div>
  );
}

/** A small set of choices where exactly one is on. */
export function Tabs<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="lt-tabs" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className="lt-tabs__item" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.value === value && <motion.span layoutId={`lt-tabs-${label}`} className="lt-tabs__thumb" transition={{ type: 'spring', stiffness: 520, damping: 38 }} />}
          <span className="lt-tabs__text">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * A figure that is a year or a date rather than an amount: it is simply there when it first appears (a year
 * doesn't count up from zero) and rolls only when it changes. For amounts use `Rolling` from `ui/kit.tsx`.
 */
export function Turning({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (still() || start === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const began = performance.now(), duration = 520;
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / duration), at = start + (value - start) * (1 - Math.pow(1 - t, 4));
      from.current = at;
      setShown(at);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <span className="num" aria-label={format(value)}>{format(shown)}</span>;
}

/**
 * Opens a choice (a `<select>`) from the keyboard. Where the browser can open it itself it does; where it
 * can't (the Mac app's web view has no `showPicker`), the choice takes the focus and wears the key that
 * opens it, so the next press does.
 */
export function openChoice(choice: HTMLSelectElement | null | undefined): void {
  if (!choice) return;
  choice.focus({ preventScroll: true });
  let opened = false;
  try {
    if (typeof choice.showPicker === 'function') {
      choice.showPicker();
      opened = true;
    }
  } catch { /* not allowed just now: the key will do it */ }
  if (opened) return;
  choice.dataset.ltOpen = 'key';
  const clear = () => {
    delete choice.dataset.ltOpen;
    choice.removeEventListener('blur', clear);
    choice.removeEventListener('change', clear);
  };
  choice.addEventListener('blur', clear);
  choice.addEventListener('change', clear);
}

/**
 * Enter for the row a scene's keys are on. Unlike `useKeys`, it leaves Enter alone while a control has the
 * focus, so a focused button or choice is still pressed by it.
 */
export function useEnter(run: () => void, on = true): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!on) return;
    const press = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey || taken(e)) return;
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest('button, a, summary, [role="button"]')) return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [on]);
}

/**
 * Moves the keyboard to the ledger row before or after, in the scene that's in the window: a row whose name
 * is a button takes the focus, so Enter presses it. For a scene's `ArrowUp` and `ArrowDown`.
 */
export function stepRow(by: 1 | -1): void {
  const rows = [...document.querySelectorAll<HTMLElement>('.lt-scene:not([inert]) button.lt-row__name')];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = rows[at < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + by))];
  next?.focus({ preventScroll: true });
  next?.scrollIntoView({ block: 'nearest' });
}
