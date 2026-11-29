// Things that open over the page: a modal dialog (`Dialog`), a popover anchored to an element (`Popover`)
// and a menu opened from a button (`Menu`). They carry the same states for styling the screens use:
// `data-starting-style` on the first frame and `data-ending-style` while closing (so CSS transitions run),
// `data-open`, `data-popup-open` on a menu's button, `data-highlighted` and `data-checked` on menu items,
// and `--transform-origin` toward the anchor. Focus moves in and comes back, Escape and a press outside
// close, the page behind a dialog doesn't scroll.
import {
  createContext, createPortal, jsx, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode, type Ref, type RefObject, type VElement,
} from './view.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const TABBABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void | (() => void) {
  if (!ref) return;
  if (typeof ref === 'function') return ref(value) as void | (() => void);
  (ref as RefObject<T | null>).current = value;
}

/** Mounted while open and while its closing transitions run; `phase` drives the data attributes. */
function usePresence(open: boolean, popup: RefObject<HTMLElement | null>, extra?: RefObject<HTMLElement | null>): { mounted: boolean; phase: 'starting' | 'open' | 'ending' } {
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<'starting' | 'open' | 'ending'>(open ? 'starting' : 'ending');
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      setPhase('starting');
      return;
    }
    if (!mounted) return;
    setPhase('ending');
  }, [open]);
  useEffect(() => {
    if (!mounted) return;
    if (phase === 'starting') {
      // One frame with the starting style, then the open style: the transition runs between them.
      let second = 0;
      const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setPhase('open')); });
      return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }
    if (phase === 'ending') {
      const els = [popup.current, extra?.current].filter(Boolean) as HTMLElement[];
      const running = els.flatMap((el) => el.getAnimations?.({ subtree: false }) ?? []);
      let done = false;
      const finish = () => { if (!done) { done = true; setMounted(false); } };
      if (!running.length) {
        // Transitions start a frame after the attribute changes.
        const t = window.setTimeout(() => {
          const now = els.flatMap((el) => el.getAnimations?.({ subtree: false }) ?? []);
          if (!now.length) finish();
          else Promise.allSettled(now.map((a) => a.finished)).then(finish);
        }, 34);
        return () => clearTimeout(t);
      }
      Promise.allSettled(running.map((a) => a.finished)).then(finish);
    }
    return undefined;
  }, [phase, mounted]);
  return { mounted: mounted || open, phase };
}

function phaseAttrs(phase: 'starting' | 'open' | 'ending'): Record<string, string | undefined> {
  return {
    'data-starting-style': phase === 'starting' ? '' : undefined,
    'data-ending-style': phase === 'ending' ? '' : undefined,
    'data-open': phase !== 'ending' ? '' : undefined,
    'data-closed': phase === 'ending' ? '' : undefined,
  };
}

let locks = 0;
function lockScroll(): () => void {
  if (locks++ === 0) {
    const width = window.innerWidth - document.documentElement.clientWidth;
    document.documentElement.style.overflow = 'hidden';
    if (width > 0) document.documentElement.style.paddingRight = `${width}px`;
  }
  return () => {
    if (--locks === 0) {
      document.documentElement.style.removeProperty('overflow');
      document.documentElement.style.removeProperty('padding-right');
    }
  };
}

/** Keeps Tab inside `el`, moves focus in, and puts it back when closed. */
function useFocusTrap(active: boolean, el: RefObject<HTMLElement | null>, initial?: RefObject<HTMLElement | null> | boolean, trap = true): void {
  useEffect(() => {
    if (!active) return;
    const node = el.current;
    if (!node) return;
    const before = document.activeElement as HTMLElement | null;
    const explicit = initial && typeof initial === 'object';
    const target = explicit ? initial.current : node.querySelector<HTMLElement>(TABBABLE);
    // A field that focused itself (autoFocus) keeps the focus, as with the original dialogs.
    const settled = !explicit && node.contains(document.activeElement);
    if (initial !== false && !settled) (target ?? node).focus({ preventScroll: true });
    const keys = (e: KeyboardEvent) => {
      if (!trap || e.key !== 'Tab') return;
      const all = Array.from(node.querySelectorAll<HTMLElement>(TABBABLE)).filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!all.length) { e.preventDefault(); return; }
      const first = all[0], last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    node.addEventListener('keydown', keys);
    return () => {
      node.removeEventListener('keydown', keys);
      if (before && before.isConnected && (document.activeElement === document.body || node.contains(document.activeElement))) before.focus({ preventScroll: true });
    };
  }, [active]);
}

// ---------------------------------------------------------------------------------------------------------
// Dialog

interface DialogState { open: boolean; setOpen: (open: boolean) => void; titleId: string; descId: string; popup: RefObject<HTMLElement | null>; backdrop: RefObject<HTMLElement | null> }
const DialogContext = createContext<DialogState | null>(null);

function DialogRoot({ open = false, onOpenChange, children }: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode; modal?: boolean }): ReactNode {
  const titleId = useId(), descId = useId();
  const popup = useRef<HTMLElement | null>(null);
  const backdrop = useRef<HTMLElement | null>(null);
  const value = useMemo<DialogState>(() => ({ open, setOpen: (o) => onOpenChange?.(o), titleId, descId, popup, backdrop }), [open, onOpenChange]);
  return jsx(DialogContext, { value, children });
}

function DialogPortal({ children }: { children?: ReactNode; container?: Element }): ReactNode {
  const ctx = useContext(DialogContext)!;
  const { mounted, phase } = usePresence(ctx.open, ctx.popup, ctx.backdrop);
  const value = useMemo(() => ({ phase }), [phase]);
  useEffect(() => (ctx.open ? lockScroll() : undefined), [ctx.open]);
  useEffect(() => {
    if (!ctx.open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); ctx.setOpen(false); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [ctx.open, ctx.setOpen]);
  if (!mounted) return null;
  return createPortal(jsx(PhaseContext, { value, children }), document.body);
}

const PhaseContext = createContext<{ phase: 'starting' | 'open' | 'ending' }>({ phase: 'open' });

function DialogBackdrop(props: any): VElement {
  const ctx = useContext(DialogContext)!;
  const { phase } = useContext(PhaseContext);
  const { ref, ...rest } = props;
  return jsx('div', {
    role: 'presentation', ...rest, ...phaseAttrs(phase),
    ref: useMemo(() => (el: HTMLElement | null) => { ctx.backdrop.current = el; return assignRef(ref, el); }, [ref]),
    onPointerDown: (e: PointerEvent) => { if (e.target === e.currentTarget) ctx.setOpen(false); },
  });
}

function DialogPopup(props: any): VElement {
  const ctx = useContext(DialogContext)!;
  const { phase } = useContext(PhaseContext);
  const { ref, initialFocus, finalFocus: _final, ...rest } = props;
  void _final;
  useFocusTrap(ctx.open, ctx.popup, initialFocus);
  // A press outside the popup that isn't on the backdrop (the backdrop handles its own) still closes it.
  useEffect(() => {
    if (!ctx.open) return;
    const down = (e: PointerEvent) => {
      const el = ctx.popup.current;
      const t = e.target as Node;
      if (!el || el.contains(t) || ctx.backdrop.current?.contains(t)) return;
      if ((t as Element).closest?.('[data-popup-layer]')) return;
      ctx.setOpen(false);
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [ctx.open]);
  return jsx('div', {
    role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': ctx.titleId, 'aria-describedby': ctx.descId, tabIndex: -1,
    'data-popup-layer': '', ...rest, ...phaseAttrs(phase),
    ref: useMemo(() => (el: HTMLElement | null) => { ctx.popup.current = el; return assignRef(ref, el); }, [ref]),
  });
}

function DialogTitle(props: any): VElement {
  const ctx = useContext(DialogContext) ?? useContext(PopoverContext as any) as any;
  return jsx('h2', { id: ctx?.titleId, ...props });
}

function DialogDescription(props: any): VElement {
  const ctx = useContext(DialogContext) ?? useContext(PopoverContext as any) as any;
  return jsx('p', { id: ctx?.descId, ...props });
}

function DialogClose(props: any): VElement {
  const ctx = useContext(DialogContext) ?? (useContext(PopoverContext as any) as any);
  const { onClick, ...rest } = props;
  return jsx('button', { type: 'button', ...rest, onClick: (e: MouseEvent) => { onClick?.(e); if (!e.defaultPrevented) ctx?.setOpen(false); } });
}

export const Dialog = {
  Root: DialogRoot, Portal: DialogPortal, Backdrop: DialogBackdrop, Popup: DialogPopup, Title: DialogTitle,
  Description: DialogDescription, Close: DialogClose,
};

// ---------------------------------------------------------------------------------------------------------
// Positioning next to an anchor

type Side = 'top' | 'bottom' | 'left' | 'right';
type Align = 'start' | 'center' | 'end';

function place(popup: HTMLElement, anchor: Element, side: Side, align: Align, offset: number, padding: number): void {
  const a = anchor.getBoundingClientRect();
  // floating-ui's size: the computed CSS size, unless it disagrees with the layout box by a pixel or more.
  const css = getComputedStyle(popup);
  let w = parseFloat(css.width), h = parseFloat(css.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || Math.round(w) !== popup.offsetWidth || Math.round(h) !== popup.offsetHeight) { w = popup.offsetWidth; h = popup.offsetHeight; }
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  let s = side;
  // Flip to the other side when it doesn't fit.
  if (s === 'bottom' && a.bottom + offset + h > vh - padding && a.top - offset - h >= padding) s = 'top';
  else if (s === 'top' && a.top - offset - h < padding && a.bottom + offset + h <= vh - padding) s = 'bottom';
  else if (s === 'right' && a.right + offset + w > vw - padding && a.left - offset - w >= padding) s = 'left';
  else if (s === 'left' && a.left - offset - w < padding && a.right + offset + w <= vw - padding) s = 'right';
  let x: number, y: number;
  if (s === 'top' || s === 'bottom') {
    y = s === 'bottom' ? a.bottom + offset : a.top - offset - h;
    x = align === 'start' ? a.left : align === 'end' ? a.right - w : a.left + a.width / 2 - w / 2;
    x = Math.max(padding, Math.min(x, vw - padding - w));
  } else {
    x = s === 'right' ? a.right + offset : a.left - offset - w;
    y = align === 'start' ? a.top : align === 'end' ? a.bottom - h : a.top + a.height / 2 - h / 2;
    y = Math.max(padding, Math.min(y, vh - padding - h));
  }
  const host = popup.parentElement as HTMLElement;
  host.style.position = 'fixed';
  host.style.left = '0px';
  host.style.top = '0px';
  host.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  host.dataset.side = s;
  host.dataset.align = align;
  const ox = s === 'left' ? w : s === 'right' ? 0 : Math.max(0, Math.min(w, a.left + a.width / 2 - x));
  const oy = s === 'top' ? h : s === 'bottom' ? 0 : Math.max(0, Math.min(h, a.top + a.height / 2 - y));
  popup.style.setProperty('--transform-origin', `${ox}px ${oy}px`);
  host.style.setProperty('--anchor-width', `${a.width}px`);
  host.style.setProperty('--anchor-height', `${a.height}px`);
  host.style.setProperty('--available-height', `${Math.max(0, s === 'top' ? a.top - offset - padding : vh - a.bottom - offset - padding)}px`);
}

function usePlacement(open: boolean, host: RefObject<HTMLElement | null>, popup: RefObject<HTMLElement | null>, anchor: () => Element | null, side: Side, align: Align, offset: number, padding: number): void {
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const p = popup.current, a = anchor();
      if (p && a && host.current) place(p, a, side, align, offset, padding);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    if (popup.current) ro?.observe(popup.current);
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); ro?.disconnect(); };
  }, [open, side, align, offset, padding]);
}

// ---------------------------------------------------------------------------------------------------------
// Popover

interface PopoverState { open: boolean; setOpen: (open: boolean) => void; titleId: string; descId: string; popup: RefObject<HTMLElement | null>; trigger: RefObject<HTMLElement | null> }
const PopoverContext = createContext<PopoverState | null>(null);
const PositionContext = createContext<{ host: RefObject<HTMLElement | null> } | null>(null);

function PopoverRoot({ open = false, onOpenChange, children }: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }): ReactNode {
  const titleId = useId(), descId = useId();
  const popup = useRef<HTMLElement | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const value = useMemo<PopoverState>(() => ({ open, setOpen: (o) => onOpenChange?.(o), titleId, descId, popup, trigger }), [open, onOpenChange]);
  return jsx(PopoverContext, { value, children });
}

function PopoverPortal({ children }: { children?: ReactNode }): ReactNode {
  const ctx = useContext(PopoverContext)!;
  const { mounted, phase } = usePresence(ctx.open, ctx.popup);
  const value = useMemo(() => ({ phase }), [phase]);
  useEffect(() => {
    if (!ctx.open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') ctx.setOpen(false); };
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ctx.popup.current?.contains(t) || ctx.trigger.current?.contains(t)) return;
      ctx.setOpen(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', down);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', down); };
  }, [ctx.open]);
  if (!mounted) return null;
  return createPortal(jsx(PhaseContext, { value, children }), document.body);
}

function anchorOf(anchor: unknown, fallback: RefObject<HTMLElement | null>): () => Element | null {
  return () => {
    if (!anchor) return fallback.current;
    if (anchor instanceof Element) return anchor;
    if (typeof anchor === 'function') return (anchor as () => Element | null)();
    if (typeof anchor === 'object' && anchor && 'current' in anchor) return (anchor as RefObject<Element | null>).current;
    return fallback.current;
  };
}

function PopoverPositioner({ anchor, side = 'bottom', align = 'center', sideOffset = 0, collisionPadding = 5, children, style, className, ...rest }: any): VElement {
  const ctx = useContext(PopoverContext)!;
  const host = useRef<HTMLElement | null>(null);
  usePlacement(true, host, ctx.popup, anchorOf(anchor, ctx.trigger), side, align, sideOffset, typeof collisionPadding === 'number' ? collisionPadding : 5);
  const value = useMemo(() => ({ host }), []);
  return jsx('div', { ...rest, className, ref: host, role: 'presentation', style: { position: 'fixed', left: 0, top: 0, zIndex: 30, ...style }, children: jsx(PositionContext, { value, children }) });
}

function PopoverPopup(props: any): VElement {
  const ctx = useContext(PopoverContext)!;
  const { phase } = useContext(PhaseContext);
  const { ref, initialFocus, finalFocus: _final, ...rest } = props;
  void _final;
  useFocusTrap(ctx.open, ctx.popup, initialFocus, false);
  return jsx('div', {
    role: 'dialog', 'aria-labelledby': ctx.titleId, 'aria-describedby': ctx.descId, tabIndex: -1, 'data-popup-layer': '',
    ...rest, ...phaseAttrs(phase),
    ref: useMemo(() => (el: HTMLElement | null) => { ctx.popup.current = el; return assignRef(ref, el); }, [ref]),
  });
}

function PopoverTrigger(props: any): VElement {
  const ctx = useContext(PopoverContext)!;
  const { ref, onClick, ...rest } = props;
  return jsx('button', {
    type: 'button', 'aria-expanded': ctx.open, ...rest, 'data-popup-open': ctx.open ? '' : undefined,
    ref: useMemo(() => (el: HTMLElement | null) => { ctx.trigger.current = el; return assignRef(ref, el); }, [ref]),
    onClick: (e: MouseEvent) => { onClick?.(e); ctx.setOpen(!ctx.open); },
  });
}

export const Popover = {
  Root: PopoverRoot, Portal: PopoverPortal, Positioner: PopoverPositioner, Popup: PopoverPopup, Trigger: PopoverTrigger,
  Title: DialogTitle, Description: DialogDescription, Close: DialogClose,
};

// ---------------------------------------------------------------------------------------------------------
// Menu

interface MenuState {
  open: boolean;
  setOpen: (open: boolean) => void;
  trigger: RefObject<HTMLElement | null>;
  popup: RefObject<HTMLElement | null>;
  highlighted: string | null;
  setHighlighted: (id: string | null) => void;
  /** Opened from the keyboard (or a virtual click): the first item takes the focus. */
  keyboard: { current: boolean };
}
const MenuContext = createContext<MenuState | null>(null);
const RadioContext = createContext<{ value: unknown; onValueChange?: (value: any) => void } | null>(null);
const ItemContext = createContext<{ checked: boolean }>({ checked: false });

function MenuRoot({ open: given, onOpenChange, defaultOpen = false, children }: { open?: boolean; onOpenChange?: (open: boolean) => void; defaultOpen?: boolean; children?: ReactNode }): ReactNode {
  const [own, setOwn] = useState(defaultOpen);
  const open = given ?? own;
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const popup = useRef<HTMLElement | null>(null);
  const keyboard = useRef(false);
  const value = useMemo<MenuState>(() => ({
    open, trigger, popup, highlighted, setHighlighted, keyboard,
    setOpen: (o) => { setOwn(o); onOpenChange?.(o); if (!o) setHighlighted(null); },
  }), [open, onOpenChange, highlighted]);
  return jsx(MenuContext, { value, children });
}

function MenuTrigger(props: any): VElement {
  const ctx = useContext(MenuContext)!;
  const { ref, onClick, onKeyDown, ...rest } = props;
  return jsx('button', {
    type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': ctx.open, ...rest, 'data-popup-open': ctx.open ? '' : undefined,
    ref: useMemo(() => (el: HTMLElement | null) => { ctx.trigger.current = el; return assignRef(ref, el); }, [ref]),
    // A click without a pointer (Enter, Space, a shortcut's .click()) counts as keyboard, as floating-ui reads it.
    onClick: (e: MouseEvent) => { onClick?.(e); ctx.keyboard.current = e.detail === 0 && !(e as PointerEvent).pointerType; ctx.setOpen(!ctx.open); },
    onKeyDown: (e: KeyboardEvent) => { onKeyDown?.(e); if (e.key === 'ArrowDown') { e.preventDefault(); ctx.keyboard.current = true; ctx.setOpen(true); } },
  });
}

function MenuPortal({ children }: { children?: ReactNode }): ReactNode {
  const ctx = useContext(MenuContext)!;
  const { mounted, phase } = usePresence(ctx.open, ctx.popup);
  const value = useMemo(() => ({ phase }), [phase]);
  useEffect(() => {
    if (!ctx.open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { ctx.setOpen(false); ctx.trigger.current?.focus(); }
    };
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ctx.popup.current?.contains(t) || ctx.trigger.current?.contains(t)) return;
      ctx.setOpen(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', down);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', down); };
  }, [ctx.open]);
  if (!mounted) return null;
  return createPortal(jsx(PhaseContext, { value, children }), document.body);
}

function MenuPositioner({ side = 'bottom', align = 'center', sideOffset = 0, collisionPadding = 5, children, style, className, ...rest }: any): VElement {
  const ctx = useContext(MenuContext)!;
  const host = useRef<HTMLElement | null>(null);
  usePlacement(true, host, ctx.popup, () => ctx.trigger.current, side, align, sideOffset, typeof collisionPadding === 'number' ? collisionPadding : 5);
  return jsx('div', { ...rest, className, ref: host, role: 'presentation', style: { position: 'fixed', left: 0, top: 0, ...style }, children });
}

function MenuPopup(props: any): VElement {
  const ctx = useContext(MenuContext)!;
  const { phase } = useContext(PhaseContext);
  const { ref, ...rest } = props;
  useEffect(() => {
    if (!ctx.open) return;
    const first = ctx.keyboard.current ? ctx.popup.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled])') : null;
    if (first) {
      ctx.setHighlighted(first.dataset.itemId ?? null);
      first.focus({ preventScroll: true });
    } else ctx.popup.current?.focus({ preventScroll: true });
  }, [ctx.open]);
  const move = (e: KeyboardEvent) => {
    const items = Array.from(ctx.popup.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    if (!items.length) return;
    const at = items.findIndex((i) => i.dataset.itemId === ctx.highlighted);
    let next = at;
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % items.length;
    else if (e.key === 'ArrowUp') next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) { e.preventDefault(); items[at].click(); return; }
    else return;
    e.preventDefault();
    ctx.setHighlighted(items[next].dataset.itemId ?? null);
    items[next].focus({ preventScroll: true });
  };
  return jsx('div', {
    role: 'menu', tabIndex: -1, 'data-popup-layer': '', ...rest, ...phaseAttrs(phase), onKeyDown: move,
    ref: useMemo(() => (el: HTMLElement | null) => { ctx.popup.current = el; return assignRef(ref, el); }, [ref]),
  });
}

function MenuItem(props: any): VElement {
  const ctx = useContext(MenuContext)!;
  const id = useId();
  const { onClick, closeOnClick = true, disabled, role = 'menuitem', ...rest } = props;
  return jsx('div', {
    role, tabIndex: -1, 'data-item-id': id, 'aria-disabled': disabled || undefined, ...rest,
    'data-highlighted': ctx.highlighted === id ? '' : undefined,
    onPointerEnter: () => ctx.setHighlighted(id),
    onPointerLeave: () => { if (ctx.highlighted === id) ctx.setHighlighted(null); },
    onClick: (e: MouseEvent) => {
      if (disabled) return;
      onClick?.(e);
      if (closeOnClick) ctx.setOpen(false);
    },
  });
}

function MenuRadioGroup({ value, onValueChange, children, ...rest }: any): VElement {
  const ctx = useMemo(() => ({ value, onValueChange }), [value, onValueChange]);
  return jsx('div', { role: 'group', ...rest, children: jsx(RadioContext, { value: ctx, children }) });
}

function MenuRadioItem({ value, closeOnClick = false, onClick, children, ...rest }: any): VElement {
  const group = useContext(RadioContext);
  const checked = group ? Object.is(group.value, value) : false;
  const item = useMemo(() => ({ checked }), [checked]);
  return jsx(MenuItem, {
    role: 'menuitemradio', 'aria-checked': checked, ...rest, 'data-checked': checked ? '' : undefined, closeOnClick,
    onClick: (e: MouseEvent) => { onClick?.(e); group?.onValueChange?.(value); },
    children: jsx(ItemContext, { value: item, children }),
  });
}

function MenuRadioItemIndicator({ keepMounted, ...props }: any): VElement | null {
  const { checked } = useContext(ItemContext);
  if (!checked && !keepMounted) return null;
  return jsx('span', { 'aria-hidden': 'true', ...props, 'data-checked': checked ? '' : undefined });
}

function MenuSeparator(props: any): VElement {
  return jsx('div', { role: 'separator', ...props });
}

export const Menu = {
  Root: MenuRoot, Trigger: MenuTrigger, Portal: MenuPortal, Positioner: MenuPositioner, Popup: MenuPopup, Item: MenuItem,
  RadioGroup: MenuRadioGroup, RadioItem: MenuRadioItem, RadioItemIndicator: MenuRadioItemIndicator, Separator: MenuSeparator,
};
