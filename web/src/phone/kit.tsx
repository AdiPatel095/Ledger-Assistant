// The phone design's own pieces ("Heft"). An area is a `Head` (the deep top of the screen: what this is and
// the one figure, read at a glance) over a run of `Deck`s (full-width fields the thumb works in). Their
// styles are in phone.css, which the frame loads. See ios/build/redesign/web/PHONE_DESIGN.md.

import { Dialog as Base } from '@ledger/popup';
import { motion } from '@ledger/motion';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type Ref, type RefObject } from '@ledger/view';
import { createPortal } from '@ledger/view';
import { SECTION_INFO, useRoute, type Section } from '../app/router.ts';
import { useSheetDrag } from '../ui/forms.tsx';
import { cx, Icon, Rolling } from '../ui/kit.tsx';
import { HUES, SPRING, useFrame } from './frame.ts';
import { still, usePressHold, useSwipeStep, type Step } from './gestures.ts';

type Tone = 'pos' | 'neg' | 'warn';

/* ------------------------------------------------------------------------------------------------------ */
/* The head                                                                                                 */

/** The figure a head is about. */
export interface HeadFigure {
  value: number;
  format: (n: number) => string;
  /** The word that goes with it when it docks ("left", "over"). */
  word?: string;
  tone?: Tone;
}

/**
 * The size that makes a figure span the head: its characters are counted (a comma or a point takes less
 * room), and the type is as tall as that many fit across, up to a cap.
 */
function fit(text: string): string {
  const slim = (text.match(/[,.]/g) ?? []).length;
  return `min(7.75rem, ${(100 / ((text.length - slim * 0.62) * 1.03)).toFixed(1)}cqi)`;
}

/** Sync and dry-run status, where every head carries it: read at a glance, never pressed. */
function Status() {
  const { sync, dry } = useFrame();
  return (
    <span className="ph-status" role="status">
      {dry && <span className="ph-status__dry">Dry run</span>}
      {sync?.tone === 'bad' && <span className="ph-status__text truncate">{sync.text}</span>}
      {sync && (
        <span className={cx('ph-status__dot', sync.tone === 'busy' && 'ph-status__dot--busy')} title={sync.text} aria-label={sync.text}
          style={{ '--sync': sync.tone === 'bad' ? 'var(--flare)' : sync.tone === 'busy' ? 'var(--ink)' : undefined } as CSSProperties} />
      )}
    </span>
  );
}

/**
 * The deep top of an area, in the area's color under the status bar: what this is, and the one figure. It
 * is for reading, not pressing (the thumb doesn't reach it); `step` is the exception, and its swipe works
 * anywhere across the head. The figure is the readout for whatever the thumb does below, so pass it the
 * value being read. Once it has scrolled away, the figure docks in the frame's ledge; pressing the ledge
 * comes back up.
 */
export function Head({ title, detail, step, figure, caption, note, steady, bare, children }: {
  title: string;
  /** Beside the title, small ("day 12 of 30"). */
  detail?: ReactNode;
  /** Steps through periods: arrows by the title, and a swipe across the head. */
  step?: Step;
  figure?: HeadFigure;
  /** What the figure is, in words ("left to spend in November"). */
  caption?: ReactNode;
  /** A fainter line under the caption: a value or a status, or what the thumb is on. */
  note?: ReactNode;
  /**
   * The figure's block keeps one height, with the figure sitting on its caption, however long the amount
   * being read is: for a head whose readings run from "$33" to "$1.24M", so the chart doesn't move under
   * the thumb. `'low'` is the shorter block, for figures that are never short. (Where every reading can be
   * listed, `figureFit` holds one size instead.)
   */
  steady?: boolean | 'low';
  /** Only the status line, with the title kept for screen readers: the frame's head over an area that isn't built yet. */
  bare?: boolean;
  /** More to read: usually `Facts`. */
  children?: ReactNode;
}) {
  const frame = useFrame();
  const mark = useRef<HTMLDivElement>(null);
  const [docked, setDocked] = useState(false);
  const swipe = useSwipeStep(step);
  const text = figure ? figure.format(figure.value) : '';

  // The figure has gone up under the status bar: dock it.
  useEffect(() => {
    const el = mark.current, root = frame.scroller.current;
    if (!el || !root) return;
    const observer = new IntersectionObserver(([entry]) => {
      setDocked(!entry.isIntersecting && entry.boundingClientRect.bottom < (entry.rootBounds?.top ?? 0) + 80);
    }, { root, rootMargin: '-56px 0px 0px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [frame.scroller]);

  return (
    <header className={cx('ph-head stage', bare && 'ph-head--bare', steady && 'ph-head--steady', steady === 'low' && 'ph-head--low')}>
      <div className="ph-head__top">
        {step && (
          <button type="button" className="ph-head__step" onClick={() => step.onStep(-1)} disabled={!step.canPrev} aria-label={step.prevLabel}>
            <Icon name="chevron_left" />
          </button>
        )}
        <h1 className="ph-head__title title">{title}</h1>
        {step && (
          <button type="button" className="ph-head__step" onClick={() => step.onStep(1)} disabled={!step.canNext} aria-label={step.nextLabel}>
            <Icon name="chevron_right" />
          </button>
        )}
        {detail != null && <span className="ph-head__detail label">{detail}</span>}
        <span className="spacer" />
        <Status />
      </div>
      <div className="ph-head__body" {...swipe}>
        <div ref={mark} className="ph-head__mark">
          {figure && (
            <div className={cx('ph-figure display', figure.tone)} style={{ fontSize: fit(text) }}>
              <Rolling value={figure.value} format={figure.format} />
            </div>
          )}
          {caption != null && <p className="ph-head__caption">{caption}</p>}
        </div>
        {note != null && <p className="ph-head__note">{note}</p>}
        {children}
      </div>
      {frame.ledge && createPortal(
        <button type="button" className="ph-dock stage" data-on={docked ? '' : undefined} tabIndex={docked ? 0 : -1} aria-hidden={!docked} onClick={frame.toTop}>
          <span className="ph-dock__title title truncate">{title}</span>
          {figure && <span className={cx('ph-dock__figure figure num', figure.tone)}>{text}{figure.word ? ` ${figure.word}` : ''}</span>}
        </button>,
        frame.ledge,
      )}
    </header>
  );
}

/** Small figures across a head, under its caption. Three or four fit. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="ph-facts">{children}</dl>;
}

export function Fact({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className="ph-fact">
      <dt className="label truncate">{label}</dt>
      <dd className={cx('ph-fact__value figure num', tone)}>{value}</dd>
      {sub != null && <dd className={cx('ph-fact__sub num truncate', tone)}>{sub}</dd>}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------------ */
/* Decks                                                                                                    */

/**
 * A full-width field under the head. Decks alternate between the ground's two tones on their own; `stage`
 * makes one deep, with the dark set of colors (for charts and blocks of category color). `flush` drops the
 * side gutters for content that runs edge to edge (a `Rail`, a chart).
 */
export function Deck({ title, detail, action, stage, flush, className, children }: {
  title?: string;
  detail?: ReactNode;
  /** A small control at the end of the title line. */
  action?: ReactNode;
  stage?: boolean;
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cx('ph-deck', stage && 'ph-deck--stage stage', flush && 'ph-deck--flush', className)} aria-label={title}>
      {title && (
        <header className="ph-deck__head">
          <h2 className="ph-deck__title title">{title}</h2>
          {detail != null && <span className="ph-deck__detail small muted num truncate">{detail}</span>}
          <span className="spacer" />
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

/** A row that scrolls sideways under the thumb and rests on an item. Put it in a `flush` deck. */
export function Rail({ label, className, ref, children }: { label: string; className?: string; ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return <div ref={ref} className={cx('ph-rail', className)} role="group" aria-label={label}>{children}</div>;
}

/**
 * Brings one item of a rail to its middle by moving the rail alone. (`scrollIntoView` would also move the
 * area up or down to reach a rail that is off the screen, taking whatever was pressed out from under the thumb.)
 */
export function railTo(rail: HTMLElement | null, item: Element | null | undefined): void {
  if (!rail || !item) return;
  const a = rail.getBoundingClientRect(), b = item.getBoundingClientRect();
  rail.scrollTo({ left: rail.scrollLeft + b.left - a.left - (a.width - b.width) / 2, behavior: still() ? 'auto' : 'smooth' });
}

/** A figure with what it is, above a chart in a deck: the chart's readout, clear of the thumb. */
export function Readout({ value, caption, tone, action }: { value: ReactNode; caption: ReactNode; tone?: Tone; action?: ReactNode }) {
  return (
    <div className="ph-readout">
      <span className={cx('ph-readout__figure figure num', tone)}>{value}</span>
      <span className="ph-readout__caption small muted">{caption}</span>
      {action}
    </div>
  );
}

/** A label and its value on a line; a list of them is how a sheet says more about something. */
export function Line({ label, value, sub, tone, dot }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: Tone; dot?: string }) {
  return (
    <div className="ph-line">
      {dot && <span className="ph-line__dot" style={{ background: dot }} />}
      <span className="ph-line__label">
        <span className="truncate">{label}</span>
        {sub != null && <span className="ph-line__sub tiny muted truncate">{sub}</span>}
      </span>
      <span className={cx('ph-line__value num', tone)}>{value}</span>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------------ */
/* Money to scale                                                                                           */

/**
 * One amount against its budget, in the grammar every design shares: solid is what happened, hatching is
 * where it's headed, the line is the budget, and the notch is where it usually is by today. The bar's
 * whole width is the largest of the three, so "over" shows as solid past the line.
 */
export function Scale({ value, of, headed, due, color }: {
  value: number;
  /** The budget; 0 when there is none (then the bar is just the amount against `most`). */
  of: number;
  headed?: number;
  /** The share of the budget usually spent by today (0…1). */
  due?: number;
  /** Its fill: any color, `var(--c)` included (it is kept in a property of the bar's own, `--ph-scale`). */
  color?: string;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const whole = Math.max(of, value, headed ?? 0, 1);
  const over = of > 0.5 && value > of + 0.5;
  const pct = (n: number) => `${(Math.max(0, Math.min(1, n / whole)) * 100).toFixed(2)}%`;
  return (
    <span className={cx('ph-scale', shown && 'ph-scale--in')} style={{ '--ph-scale': over ? 'var(--flare)' : color } as CSSProperties} aria-hidden="true">
      {headed != null && headed > value + 0.5 && <span className="ph-scale__ahead" style={{ left: pct(value), width: `calc(${pct(headed)} - ${pct(value)})` }} />}
      <span className="ph-scale__done" style={{ width: pct(value) }} />
      {of > 0.5 && due != null && due > 0 && due < 1 && <span className="ph-scale__due" style={{ left: pct(of * due) }} />}
      {of > 0.5 && <span className="ph-scale__line" style={{ left: pct(of) }} />}
    </span>
  );
}

/* ------------------------------------------------------------------------------------------------------ */
/* Controls                                                                                                 */

/** A few choices, one of them on; thumb-sized, and the chip slides to the one picked. */
export function Seg<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="ph-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className="ph-seg__item" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.value === value && <motion.span layoutId={`ph-seg-${label}`} className="ph-seg__thumb" transition={SPRING.follow} />}
          <span className="ph-seg__text">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The way to another area: a block of that area's own color. Pressing it floods the screen with the color
 * from under the thumb (the router does that for every change of area).
 */
export function AreaKey({ to, rest = [], label, detail, current, onGo }: {
  to: Section;
  /** The screen inside the area. */
  rest?: string[];
  label?: string;
  detail?: ReactNode;
  current?: boolean;
  /** Runs just before leaving, to put things away. */
  onGo?: () => void;
}) {
  const go = useRoute((s) => s.go);
  const info = SECTION_INFO[to];
  return (
    <a className="ph-akey" href={info.path} style={{ '--hue': HUES[to] } as CSSProperties} aria-current={current ? 'page' : undefined}
      onClick={(e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        onGo?.();
        go(to, ...rest);
      }}>
      <Icon name={info.icon} fill className="ph-akey__icon" />
      <span className="ph-akey__name truncate">{label ?? info.title}</span>
      {detail != null && <span className="ph-akey__detail num">{detail}</span>}
    </a>
  );
}

/**
 * A row the thumb can swipe to the right to act on. The row follows the thumb and uncovers the action under
 * it, whose word widens as the swipe nears its mark; let go past the mark and the row leaves and the list
 * closes over it, otherwise it settles back. `can` false gives a little and returns. The action must also
 * be offered inside the row (a button), for anyone who doesn't swipe. A swipe is quick and easy to make by
 * mistake: what it saves must be offered back with `useFrame().undo(...)` (or be a try that is kept or
 * discarded), from the action itself so the button gets it too.
 */
export function SwipeRow({ label, icon = 'check', can = true, onCommit, children }: {
  /** The action, in a word ("Confirm"). */
  label: string;
  icon?: string;
  can?: boolean;
  onCommit: () => void;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const s = useRef<{ id: number; x: number; y: number; t: number; on: boolean; dx: number } | null>(null);
  const swiped = useRef(false);
  const MARK = 96;

  const set = (dx: number) => {
    row.current?.style.setProperty('--ph-row', `${dx}px`);
    row.current?.style.setProperty('--ph-row-t', String(Math.min(1, dx / MARK)));
  };
  const finish = (commit: boolean) => {
    const st = s.current, el = row.current;
    s.current = null;
    if (!st?.on || !el) return;
    const thrown = st.dx > 28 && st.dx / Math.max(1, performance.now() - st.t) > 0.5;
    if (commit && can && (st.dx >= MARK || thrown)) {
      if (still()) return onCommit();
      el.dataset.state = 'gone';
      window.setTimeout(onCommit, 430);
      return;
    }
    el.dataset.state = 'back';
    set(0);
    window.setTimeout(() => { if (el.dataset.state === 'back') delete el.dataset.state; }, 520);
  };

  return (
    <div ref={row} className="ph-swiperow">
      <div className="ph-swiperow__under" aria-hidden="true"><Icon name={icon} fill /><span>{label}</span></div>
      <div className="ph-swiperow__top"
        onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
          swiped.current = false;
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          s.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), on: false, dx: 0 };
        }}
        onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
          const st = s.current;
          if (!st || e.pointerId !== st.id) return;
          const dx = e.clientX - st.x, dy = e.clientY - st.y;
          if (!st.on) {
            if (dx < 10 || dx < Math.abs(dy)) return;
            st.on = true;
            swiped.current = true;
            if (row.current) row.current.dataset.state = 'drag';
          }
          st.dx = Math.max(0, can ? dx : dx * 0.2);
          set(st.dx);
        }}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onClickCapture={(e) => {
          if (!swiped.current) return;
          swiped.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}>
        {children}
      </div>
    </div>
  );
}

/** Something to press that also answers a press-and-hold (`onHold`: usually opening a `Sheet` with more). */
export function Press({ onTap, onHold, pressed, className, style, label, children }: {
  onTap?: () => void;
  onHold?: () => void;
  pressed?: boolean;
  className?: string;
  style?: CSSProperties;
  label?: string;
  children: ReactNode;
}) {
  const hold = usePressHold(onHold);
  return (
    <button type="button" className={cx('ph-press', className)} style={style} aria-pressed={pressed} aria-label={label} onClick={onTap} {...hold}>
      {children}
    </button>
  );
}

/**
 * A button for what can't be taken back (delete, disconnect, erase): the first press arms it and asks, the
 * second does it; left alone for four seconds it goes back to waiting. What can be taken back uses the
 * frame's undo bar instead and acts at once.
 */
export function Confirm({ label, confirm, icon = 'delete', onConfirm }: { label: string; confirm: string; icon?: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button type="button" className={cx('ph-btn ph-confirm', armed && 'ph-confirm--armed')} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      <Icon name={icon} />{armed ? confirm : label}
    </button>
  );
}

/* ------------------------------------------------------------------------------------------------------ */
/* Sheets                                                                                                   */

/**
 * A sheet from the bottom, for anything that opens over an area: more about something (after a press and
 * hold), a list of choices, LEA. It rises with a spring, follows a thumb that drags it down, and goes when
 * let go far enough or flicked. `tall` takes nearly the whole screen. Editors don't use this: they are the
 * shared `Dialog`, which is the same sheet in this design.
 */
export function Sheet({ open, onClose, title, detail, tall, cut, className, children }: {
  open: boolean;
  onClose: () => void;
  /** Its heading; without one, pass `label` content inside and the sheet is named by `detail`. */
  title?: string;
  detail?: ReactNode;
  tall?: boolean;
  /** Leave at once, without sliding away: for a sheet that closes because the area changed under it. */
  cut?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const drag = useSheetDrag(onClose);
  return (
    <Base.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Base.Portal>
        <Base.Backdrop className={cx('ph-sheet__backdrop', cut && 'ph-sheet--cut')} data-sheet-backdrop="" />
        <Base.Popup ref={drag} className={cx('ph-sheet', tall && 'ph-sheet--tall', cut && 'ph-sheet--cut', className)}>
          <span className="ph-sheet__grab" aria-hidden="true" />
          {title && (
            <header className="ph-sheet__head">
              <Base.Title className="ph-sheet__title title">{title}</Base.Title>
              {detail != null && <Base.Description className="small muted num">{detail}</Base.Description>}
            </header>
          )}
          {children}
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

/** The part of a sheet that scrolls. */
export function SheetBody({ children }: { children: ReactNode }) {
  return <div className="ph-sheet__body">{children}</div>;
}

/* ------------------------------------------------------------------------------------------------------ */
/* Lists with weight                                                                                        */

/** Where a row stood the last time its list was looked at, from the list's top left. */
interface RowBox { el: HTMLElement; x: number; y: number; w: number; h: number }

/**
 * A list whose rows have weight. Whenever `change` changes: a row that stays goes to its new place (it
 * falls and gives once when that is straight down, and settles when it is anywhere else); a new row falls
 * into its place; and a row that has gone is seen going, dropping out of the list (`leave: 'fall'`) or off
 * to the right (`leave: 'slide'`, for a row that was acted on). With `pour`, the rows there when the list
 * is first on the screen fall in one after another. Give the returned ref to the element that holds the
 * rows and mark each row `data-row="<its key>"`. That element must be positioned and `isolation: isolate`:
 * the rows that leave are drawn in it, behind the ones that stay (so give those a background). Only rows
 * on the screen move; under reduced motion nothing does.
 */
export function useRows<T extends HTMLElement>(change: unknown, { leave = 'fall', pour = false }: { leave?: 'fall' | 'slide'; pour?: boolean } = {}): RefObject<T | null> {
  const box = useRef<T>(null);
  const seen = useRef<Map<string, RowBox> | null>(null);
  const poured = useRef(!pour);
  const moving = useRef(new WeakMap<HTMLElement, Animation>());

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const rows = new Map<string, RowBox>();
    for (const row of el.querySelectorAll<HTMLElement>('[data-row]')) {
      let x = 0, y = 0;
      for (let n: HTMLElement | null = row; n && n !== el; n = n.offsetParent as HTMLElement | null) {
        x += n.offsetLeft;
        y += n.offsetTop;
      }
      rows.set(row.dataset.row ?? '', { el: row, x, y, w: row.offsetWidth, h: row.offsetHeight });
    }
    const before = seen.current;
    seen.current = rows;
    if (still()) {
      poured.current = true;
      return;
    }

    const tokens = getComputedStyle(el);
    const land = tokens.getPropertyValue('--ph-land').trim() || 'ease-out';
    const settle = tokens.getPropertyValue('--ph-settle').trim() || 'ease-out';
    const play = (node: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): Animation => {
      try {
        return node.animate(frames, options);
      } catch {
        // A browser without `linear()` easing: the same move, without the give.
        return node.animate(frames, { ...options, easing: 'ease-out' });
      }
    };
    /** Which rows are on the screen now. */
    const visible = (): ((b: RowBox) => boolean) => {
      const top = el.getBoundingClientRect().top;
      return (b) => top + b.y + b.h > -60 && top + b.y < window.innerHeight + 60;
    };
    /** New rows fall into their places, one after another. */
    const drop = (list: RowBox[]) => {
      list.filter(visible()).forEach((b, i) => {
        const from = Math.min(76, Math.max(28, b.h * 0.9));
        play(b.el, [{ transform: `translateY(${-from}px)`, opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'none', opacity: 1 }],
          { duration: 520, delay: Math.min(i, 16) * 26, easing: land, fill: 'backwards' });
      });
    };

    if (!poured.current) {
      const start = () => {
        poured.current = true;
        drop([...(seen.current?.values() ?? [])]);
      };
      const at = el.getBoundingClientRect();
      if (at.top < window.innerHeight - 110 && at.bottom > 0) {
        start();
        return;
      }
      // Further down the area: wait until it comes up over the bar.
      const observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        start();
      }, { rootMargin: '0px 0px -110px 0px' });
      observer.observe(el);
      return () => observer.disconnect();
    }
    if (!before) return;

    const shown = visible();
    const arrived: RowBox[] = [];
    for (const [key, now] of rows) {
      const was = before.get(key);
      if (!was) {
        arrived.push(now);
        continue;
      }
      let dx = was.x - now.x, dy = was.y - now.y;
      // Still on its way from the last change: carry on from where it is.
      const running = moving.current.get(now.el);
      if (running?.playState === 'running') {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(now.el).transform);
        dx += matrix.m41;
        dy += matrix.m42;
        running.cancel();
      }
      if ((Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) || (!shown(now) && !shown(was))) continue;
      const falls = dy < -0.5 && Math.abs(dx) < 0.5;
      moving.current.set(now.el, play(now.el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 520, easing: falls ? land : settle }));
    }
    drop(arrived);

    let gone = 0;
    for (const [key, was] of before) {
      if (rows.has(key) || was.h < 4 || !shown(was) || gone >= 14) continue;
      const ghost = was.el.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-row');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      Object.assign(ghost.style, { position: 'absolute', left: `${was.x}px`, top: `${was.y}px`, width: `${was.w}px`, height: `${was.h}px`, margin: '0', pointerEvents: 'none', zIndex: '-1' });
      el.appendChild(ghost);
      const frames = leave === 'slide'
        ? [{ transform: 'none', opacity: 1 }, { transform: 'translateX(112%)', opacity: 0.5 }]
        : [{ transform: 'none', opacity: 1 }, { transform: `translateY(${Math.min(88, was.h + 24)}px) rotate(${gone % 2 ? -1.4 : 1.4}deg)`, opacity: 0 }];
      const remove = () => ghost.remove();
      play(ghost, frames, { duration: leave === 'slide' ? 240 : 300, delay: Math.min(gone, 8) * 14, easing: 'cubic-bezier(0.5, 0, 1, 0.75)', fill: 'forwards' }).finished.then(remove, remove);
      gone += 1;
    }
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps

  return box;
}

/**
 * The size at which every one of `texts` fits across a head, for an area that keeps its figure one size
 * while the thumb reads (a figure that grew for a shorter amount would push the chart out from under the
 * thumb). Set it as `--ph-fit` on the area's first screen and give its `.ph-figure` that size.
 */
export function figureFit(...texts: string[]): string {
  const span = (text: string) => (text.length - (text.match(/[,.]/g) ?? []).length * 0.62) * 1.03;
  return `min(7.75rem, ${(100 / Math.max(1, ...texts.map(span))).toFixed(1)}cqi)`;
}
