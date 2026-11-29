// The phone design's touch forms. There is no pointer to hover with, so everything the wall shows under a
// pointer has one of these instead: reading a chart under the thumb, pressing and holding for more, and
// swiping to the period before or after.
//
// All of them are pointer events on an element with `touch-action: pan-y`: a sideways move is ours, an
// up-or-down move is the page's scroll (the browser then cancels the pointer, and the gesture ends).

import { useRef, type PointerEvent as ReactPointerEvent, type SyntheticEvent } from '@ledger/view';

export const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How far a finger may wander and still be pressing rather than dragging, in px. */
const SLOP = 10;
/** How long a press is held before it counts as "show me more". */
export const HOLD_MS = 420;

const clamp = (n: number): number => Math.min(1, Math.max(0, n));

/**
 * A hold usually opens something under the thumb; when the thumb then lifts, the browser may count that as
 * a tap on whatever is there now. This takes that one tap away.
 */
function swallowTap(): void {
  let timer = 0;
  const off = () => {
    clearTimeout(timer);
    window.removeEventListener('click', stop, true);
    window.removeEventListener('pointerup', lifted, true);
    window.removeEventListener('pointercancel', lifted, true);
  };
  const stop = (e: Event) => {
    // Only the thumb's own tap; a press the app makes itself (starting LEA's recorder) goes through.
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    off();
  };
  // The tap, if there is one, comes right after the thumb lifts.
  const lifted = () => { timer = window.setTimeout(off, 120); };
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerup', lifted, true);
  window.addEventListener('pointercancel', lifted, true);
  timer = window.setTimeout(off, 15_000);
}

/** Where the thumb is: on the screen, and as a share of the element it is reading (0…1 from its top left). */
export interface ScrubPoint {
  x: number;
  y: number;
  fx: number;
  fy: number;
}

type Handlers = {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  onContextMenu: (e: SyntheticEvent) => void;
};

/**
 * Reading a chart with the thumb. `onRead` runs from the moment the thumb lands and on every move, `onEnd`
 * when it lifts (or the page takes the gesture to scroll). A quick touch that doesn't move is `onTap`; one
 * that stays put is `onHold`, which also ends the reading. Whatever shows the reading must sit clear of the
 * thumb: the head's figure, or a readout above the chart.
 */
export function useScrub({ onRead, onEnd, onTap, onHold }: {
  onRead: (at: ScrubPoint) => void;
  onEnd: () => void;
  onTap?: (at: ScrubPoint) => void;
  onHold?: (at: ScrubPoint) => void;
}): Handlers {
  const s = useRef<{ id: number; x: number; y: number; t: number; moved: boolean; timer: number } | null>(null);
  const point = (e: ReactPointerEvent<HTMLElement>): ScrubPoint => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX, y: e.clientY, fx: clamp((e.clientX - box.left) / box.width), fy: clamp((e.clientY - box.top) / box.height) };
  };
  const stop = () => {
    if (s.current) clearTimeout(s.current.timer);
    s.current = null;
  };
  return {
    onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stop();
      const at = point(e);
      const timer = window.setTimeout(() => {
        if (!s.current || s.current.moved || !onHold) return;
        stop();
        onEnd();
        swallowTap();
        onHold(at);
      }, HOLD_MS);
      s.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: false, timer };
      onRead(at);
    },
    onPointerMove(e) {
      const st = s.current;
      if (!st || e.pointerId !== st.id) return;
      if (!st.moved && Math.hypot(e.clientX - st.x, e.clientY - st.y) > SLOP) {
        st.moved = true;
        clearTimeout(st.timer);
      }
      onRead(point(e));
    },
    onPointerUp(e) {
      const st = s.current;
      if (!st) return;
      stop();
      onEnd();
      if (!st.moved && performance.now() - st.t < 350) onTap?.(point(e));
    },
    onPointerCancel() {
      if (!s.current) return;
      stop();
      onEnd();
    },
    onContextMenu(e) { e.preventDefault(); },
  };
}

/**
 * Pressing and holding something for more (what a pointer resting on it shows on the wall). The element
 * sinks while it's pressed (`data-press`) and gives once when the hold takes (`data-press="held"`); the
 * press that follows a hold doesn't also count as a tap. Spread the result on the element.
 */
export function usePressHold(onHold: (() => void) | undefined): Handlers & {
  onPointerLeave: (e: ReactPointerEvent<HTMLElement>) => void;
  onClickCapture: (e: SyntheticEvent) => void;
} {
  const s = useRef<{ x: number; y: number; el: HTMLElement; timer: number } | null>(null);
  const held = useRef(false);
  const clear = () => {
    if (!s.current) return;
    clearTimeout(s.current.timer);
    delete s.current.el.dataset.press;
    s.current = null;
  };
  return {
    onPointerDown(e) {
      held.current = false;
      if (!onHold || (e.pointerType === 'mouse' && e.button !== 0)) return;
      clear();
      const el = e.currentTarget;
      el.dataset.press = '';
      const timer = window.setTimeout(() => {
        held.current = true;
        s.current = null;
        el.dataset.press = 'held';
        window.setTimeout(() => { if (el.dataset.press === 'held') delete el.dataset.press; }, 320);
        swallowTap();
        onHold();
      }, HOLD_MS);
      s.current = { x: e.clientX, y: e.clientY, el, timer };
    },
    onPointerMove(e) {
      if (s.current && Math.hypot(e.clientX - s.current.x, e.clientY - s.current.y) > SLOP) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onClickCapture(e) {
      if (!held.current) return;
      held.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onContextMenu(e) { e.preventDefault(); },
  };
}

/** A head that steps through periods (months, years): the arrows by its title, and a swipe across it. */
export interface Step {
  /** -1 is the period before, 1 the one after. */
  onStep: (by: -1 | 1) => void;
  canPrev: boolean;
  canNext: boolean;
  prevLabel: string;
  nextLabel: string;
}

/**
 * Swiping across an element to step to the period before or after. What's swiped follows the thumb; let go
 * far enough or fast enough and it leaves that way while the next period arrives from the other side and
 * settles. Where there is nothing to step to, it gives a little and comes back. The element is moved
 * through `--ph-swipe` and `data-swipe` (see `.ph-head__body` in phone.css).
 */
export function useSwipeStep(step: Step | undefined): Omit<Handlers, 'onContextMenu'> {
  const live = useRef(step);
  live.current = step;
  const s = useRef<{ id: number; x: number; y: number; t: number; on: boolean; dx: number; el: HTMLElement } | null>(null);

  const rest = (el: HTMLElement) => {
    el.dataset.swipe = 'back';
    el.style.removeProperty('--ph-swipe');
    window.setTimeout(() => { if (el.dataset.swipe === 'back') delete el.dataset.swipe; }, 520);
  };
  const finish = (commit: boolean) => {
    const st = s.current, now = live.current;
    s.current = null;
    if (!st?.on || !now) return;
    const el = st.el, by = st.dx < 0 ? 1 : -1;
    const can = by === 1 ? now.canNext : now.canPrev;
    const thrown = Math.abs(st.dx) > 24 && Math.abs(st.dx) / Math.max(1, performance.now() - st.t) > 0.45;
    if (!commit || !can || (Math.abs(st.dx) < 72 && !thrown)) return rest(el);
    if (still()) {
      rest(el);
      now.onStep(by);
      return;
    }
    el.dataset.swipe = 'out';
    el.style.setProperty('--ph-swipe', `${-by * el.offsetWidth}px`);
    window.setTimeout(() => {
      live.current?.onStep(by);
      el.dataset.swipe = 'drag';
      el.style.setProperty('--ph-swipe', `${by * el.offsetWidth * 0.45}px`);
      requestAnimationFrame(() => requestAnimationFrame(() => rest(el)));
    }, 150);
  };

  return {
    onPointerDown(e) {
      if (!live.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
      s.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), on: false, dx: 0, el: e.currentTarget };
    },
    onPointerMove(e) {
      const st = s.current, now = live.current;
      if (!st || !now || e.pointerId !== st.id) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y;
      if (!st.on) {
        if (Math.abs(dx) < SLOP || Math.abs(dx) < Math.abs(dy)) return;
        st.on = true;
        st.el.dataset.swipe = 'drag';
      }
      st.dx = (dx < 0 ? now.canNext : now.canPrev) ? dx : dx * 0.22;
      st.el.style.setProperty('--ph-swipe', `${st.dx}px`);
    },
    onPointerUp() { finish(true); },
    onPointerCancel() { finish(false); },
  };
}

/** Where an element is in a scroller, by layout (so a move still in flight doesn't count). */
function place(el: HTMLElement, scroller: HTMLElement): number {
  let y = 0;
  for (let n: HTMLElement | null = el; n && n !== scroller; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
  return y;
}

/**
 * Keeps what the thumb just pressed where it is on the screen for the next few frames, when the press
 * changes how tall the area is above it (a list further up that filters down to one group). Without it
 * the thing being pressed would slide away from under the thumb. Call it just before the change, with the
 * frame's scroller (`useFrame().scroller.current`).
 */
export function stay(el: HTMLElement, scroller: HTMLElement | null): void {
  if (!scroller) return;
  const at = place(el, scroller) - scroller.scrollTop;
  let frames = 0;
  const hold = () => {
    if (!el.isConnected) return;
    const top = place(el, scroller) - at;
    if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTo({ top, behavior: 'instant' });
    if (++frames < 8) requestAnimationFrame(hold);
  };
  requestAnimationFrame(hold);
}
