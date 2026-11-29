// Ledger's own view layer: function components written as TSX (tsc compiles the tags to `jsx()` calls from
// `@ledger/jsx-runtime`), hooks, keyed reconciliation against the real DOM, portals, lazy areas with a
// loading fallback, and error boundaries. No library: this file is the whole of it.
//
// The names follow the familiar ones (useState, useMemo, …) so screens read the way they always have; the
// behavior is the subset those screens use. What it does not do: concurrent rendering, transitions, server
// rendering, or synthetic events (handlers get the browser's own event; `nativeEvent` is the event itself).

/* eslint-disable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------------------------------------
// Elements

export const Fragment = Symbol.for('ledger.fragment') as unknown as (props: { children?: ReactNode; key?: Key }) => ReactNode;
const PORTAL = Symbol.for('ledger.portal');
const PROVIDER = Symbol.for('ledger.provider');
const SUSPENSE = Symbol.for('ledger.suspense');
const MEMO = Symbol.for('ledger.memo');
const LAZY = Symbol.for('ledger.lazy');

export type Key = string | number | bigint | null | undefined;

export interface VElement<P = any> {
  $$v: true;
  type: any;
  props: P;
  key: Key;
}

export type ReactNode = VElement | string | number | bigint | boolean | null | undefined | Iterable<ReactNode>;
export type ReactElement = VElement;
export type JSXElement = VElement;

export interface RefObject<T> { current: T }
export type RefCallback<T> = (instance: T | null) => void | (() => void);
export type Ref<T> = RefObject<T | null> | RefCallback<T> | null | undefined;

export type FC<P = object> = (props: P) => ReactNode;
export type ComponentType<P = object> = FC<P> | (new (props: P) => Component<P, any>);
export interface LazyExoticComponent<C> { (props: any): ReactNode; $$lazy: C }
export type PropsWithChildren<P = unknown> = P & { children?: ReactNode };
export type Dispatch<A> = (value: A) => void;
export type SetStateAction<S> = S | ((prev: S) => S);

export function jsx(type: any, props: any, key?: Key): VElement {
  return { $$v: true, type, props: props ?? {}, key: key === undefined ? (props?.key ?? null) : key };
}
export const jsxs = jsx;
export const jsxDEV = jsx;

export function createElement(type: any, config?: any, ...children: any[]): VElement {
  const props: any = {};
  let key: Key = null;
  if (config) for (const k in config) { if (k === 'key') key = config[k]; else props[k] = config[k]; }
  if (children.length === 1) props.children = children[0];
  else if (children.length > 1) props.children = children;
  return { $$v: true, type, props, key };
}

export function isValidElement(value: unknown): value is VElement {
  return typeof value === 'object' && value !== null && (value as VElement).$$v === true;
}

export function cloneElement(element: VElement, props?: any, ...children: any[]): VElement {
  const next = { ...element.props, ...props };
  if (children.length) next.children = children.length === 1 ? children[0] : children;
  return { $$v: true, type: element.type, props: next, key: props?.key ?? element.key };
}

export function StrictMode({ children }: { children?: ReactNode }): ReactNode { return children; }

export function createPortal(children: ReactNode, container: Element | DocumentFragment, key?: Key): VElement {
  return { $$v: true, type: PORTAL, props: { children, container }, key: key ?? null };
}

// ---------------------------------------------------------------------------------------------------------
// Instances: what is mounted. One per rendered slot.

type Inst = TextInst | ElementInst | CompInst | GroupInst | PortalInst | EmptyInst;

interface Base {
  parent: Inst | null;
  key: Key;
  /** Position-independent identity of what this slot renders (a tag, a component, a group). */
  type: any;
  depth: number;
  dead?: boolean;
}
interface TextInst extends Base { kind: 'text'; dom: Text; text: string }
interface ElementInst extends Base { kind: 'el'; dom: Element; props: any; children: Inst[]; svg: boolean }
interface GroupInst extends Base { kind: 'group'; children: Inst[]; props?: any }
interface PortalInst extends Base { kind: 'portal'; container: Element | DocumentFragment; children: Inst[] }
interface EmptyInst extends Base { kind: 'empty' }
interface CompInst extends Base {
  kind: 'comp';
  props: any;
  hooks: any[];
  children: Inst[];
  dirty: boolean;
  /** The class instance, for the class components (error boundaries). */
  self?: Component<any, any>;
  /** Suspense: the promise waited on, while the fallback shows. */
  waiting?: boolean;
  /** Context providers: consumers to tell when the value changes. */
  consumers?: Set<CompInst>;
  value?: any;
  layout?: Array<() => void>;
  effects?: Array<() => void>;
  /** Scheduled by something other than its own state (a store, context, a load): always renders. */
  forced?: boolean;
  /** Parent DOM node for the slot (for re-rendering this component on its own). */
  dom: Element | DocumentFragment;
  svg: boolean;
}

let current: CompInst | null = null;
let hookIndex = 0;

// ---------------------------------------------------------------------------------------------------------
// Scheduling

const dirty = new Set<CompInst>();
let scheduled = false;
let rendering = false;
const layoutQueue: Array<() => void> = [];
const effectQueue: Array<() => void> = [];
let effectTimer = 0;
const beforeCommit = new Set<() => void>();
const afterCommit = new Set<() => void>();

/** Called before every DOM update and after every one (the motion layer measures boxes around them). */
export function onCommit(before: () => void, after: () => void): () => void {
  beforeCommit.add(before);
  afterCommit.add(after);
  return () => { beforeCommit.delete(before); afterCommit.delete(after); };
}

function schedule(inst: CompInst, fromState = false): void {
  if (inst.dead) return;
  if (!fromState) inst.forced = true;
  inst.dirty = true;
  dirty.add(inst);
  if (rendering || scheduled) return;
  scheduled = true;
  queueMicrotask(flush);
}

function flushEffects(): void {
  if (effectTimer) { clearTimeout(effectTimer); effectTimer = 0; }
  while (effectQueue.length) {
    const run = effectQueue.splice(0, effectQueue.length);
    for (const fn of run) {
      try { fn(); } catch (error) { reportError(error); }
    }
  }
}

function flush(): void {
  scheduled = false;
  if (rendering) return;
  flushEffects();
  if (!dirty.size) return;
  rendering = true;
  try {
    for (const fn of beforeCommit) fn();
    let guard = 0;
    while (dirty.size) {
      if (++guard > 1000) { console.error('view: too many nested updates in', [...dirty].map((d) => d.type?.name ?? String(d.type)).join(', ')); dirty.clear(); break; }
      const list = [...dirty].sort((a, b) => a.depth - b.depth);
      dirty.clear();
      for (const inst of list) {
        if (inst.dead || !inst.dirty) continue;
        rerender(inst);
      }
      runLayout();
    }
    for (const fn of afterCommit) fn();
  } finally {
    rendering = false;
  }
  if (effectQueue.length && !effectTimer) effectTimer = window.setTimeout(() => { effectTimer = 0; flushEffects(); flush(); }, 0);
  if (dirty.size) { scheduled = true; queueMicrotask(flush); }
}

function runLayout(): void {
  while (layoutQueue.length) {
    const run = layoutQueue.splice(0, layoutQueue.length);
    for (const fn of run) {
      try { fn(); } catch (error) { reportError(error); }
    }
  }
}

/** Runs `fn`, then renders what it changed before returning. */
export function flushSync<T>(fn?: () => T): T {
  const out = fn ? fn() : (undefined as T);
  if (!rendering) { scheduled = false; flush(); }
  return out;
}

export function startTransition(fn: () => void): void { fn(); }

// ---------------------------------------------------------------------------------------------------------
// Roots

export interface Root { render(node: ReactNode): void; unmount(): void }

export function createRoot(container: Element): Root {
  let top: CompInst | null = null;
  return {
    render(node: ReactNode) {
      if (top) { top.props = { children: node }; schedule(top); return; }
      top = {
        kind: 'comp', type: RootComp, key: null, parent: null, depth: 0, props: { children: node }, hooks: [], children: [],
        dirty: false, dom: container, svg: false,
      };
      rendering = true;
      try {
        renderComp(top, null, true);
        runLayout();
      } finally { rendering = false; }
      if (effectQueue.length) effectTimer = window.setTimeout(() => { effectTimer = 0; flushEffects(); flush(); }, 0);
      if (dirty.size && !scheduled) { scheduled = true; queueMicrotask(flush); }
    },
    unmount() { if (top) unmount(top, true); top = null; },
  };
}

function RootComp({ children }: { children?: ReactNode }): ReactNode { return children; }

// ---------------------------------------------------------------------------------------------------------
// Rendering

function reportError(error: unknown): void {
  setTimeout(() => { throw error; });
}

function rerender(inst: CompInst): void {
  // Its own state changed and came back (set to null, then to the same element again): nothing to render.
  if (!inst.forced && !inst.self && inst.hooks.every((h) => !h?.$state || Object.is(h.value, h.rendered))) {
    inst.dirty = false;
    return;
  }
  // The component's DOM lives among its siblings: find where its range ends, render, put the nodes back.
  const before = nextDomAfter(inst);
  renderComp(inst, before, true);
}

/** The first DOM node after `inst` within its DOM parent, or null when it is last there. */
function nextDomAfter(inst: Inst): Node | null {
  let node: Inst = inst;
  while (node.parent) {
    const parent: Inst = node.parent;
    if (parent.kind === 'el' || parent.kind === 'portal') {
      return siblingDom(parent.children, node);
    }
    if (parent.kind === 'comp' || parent.kind === 'group') {
      const found = siblingDom(parent.children, node);
      if (found) return found;
      node = parent;
      continue;
    }
    return null;
  }
  return null;
}

function siblingDom(children: Inst[], after: Inst): Node | null {
  const at = children.indexOf(after);
  for (let i = at + 1; i < children.length; i++) {
    const first = firstDom(children[i]);
    if (first) return first;
  }
  return null;
}

function firstDom(inst: Inst): Node | null {
  switch (inst.kind) {
    case 'text': case 'el': return inst.dom;
    case 'comp': case 'group':
      for (const c of inst.children) { const d = firstDom(c); if (d) return d; }
      return null;
    default: return null;
  }
}

function collectDom(inst: Inst, out: Node[]): void {
  switch (inst.kind) {
    case 'text': case 'el': out.push(inst.dom); break;
    case 'comp': case 'group': for (const c of inst.children) collectDom(c, out); break;
    default: break;
  }
}

/**
 * Puts the DOM of `children` into `parent`, in order, ending before `before`. Like the familiar renderers, it
 * moves only nodes that are new or out of order: nodes a portal put into the same parent stay where they are.
 */
function placeChildren(parent: Element | DocumentFragment, children: Inst[], before: Node | null): void {
  const nodes: Node[] = [];
  for (const c of children) collectDom(c, nodes);
  if (!nodes.length) return;
  // Already in place: every node in this parent, each right after the one before it.
  let inPlace = nodes[0].parentNode === parent;
  for (let i = 1; inPlace && i < nodes.length; i++) inPlace = nodes[i].parentNode === parent && nodes[i - 1].nextSibling === nodes[i];
  if (inPlace && (before === null || nodes[nodes.length - 1].nextSibling === before)) return;
  // Positions of what is already there; keep the longest run that is in order (and before `before`), move the rest.
  const index = new Map<Node, number>();
  let k = 0;
  for (let c = parent.firstChild; c; c = c.nextSibling) index.set(c, k++);
  const limit = before && before.parentNode === parent ? index.get(before)! : Infinity;
  const pos = nodes.map((n) => (n.parentNode === parent ? index.get(n)! : -1));
  const keep = longestRun(pos, limit);
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (keep[i]) continue;
    parent.insertBefore(nodes[i], i + 1 < nodes.length ? nodes[i + 1] : before);
  }
}

/** Which positions form the longest increasing run (-1 = not placed yet, never kept). */
function longestRun(pos: number[], limit: number): boolean[] {
  const tails: number[] = [];
  const prev = new Array<number>(pos.length).fill(-1);
  for (let i = 0; i < pos.length; i++) {
    const p = pos[i];
    if (p < 0 || p >= limit) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pos[tails[mid]] < p) lo = mid + 1; else hi = mid; }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Array<boolean>(pos.length).fill(false);
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep[i] = true;
  return keep;
}

function hostParent(inst: Inst): { dom: Element | DocumentFragment; svg: boolean } {
  let p = inst.parent;
  while (p) {
    if (p.kind === 'el') return { dom: p.dom, svg: p.svg && p.dom.nodeName !== 'foreignObject' };
    if (p.kind === 'portal') return { dom: p.container, svg: false };
    if (p.kind === 'comp' && p.parent === null) return { dom: p.dom, svg: false };
    p = p.parent;
  }
  return { dom: document.body, svg: false };
}

function renderComp(inst: CompInst, before: Node | null, place = false): void {
  inst.dirty = false;
  inst.forced = false;
  dirty.delete(inst);
  const { dom, svg } = inst.parent ? hostParent(inst) : { dom: inst.dom, svg: false };
  inst.dom = dom;
  inst.svg = svg;
  let output: ReactNode;
  const type = inst.type;
  try {
    if (type === SUSPENSE) {
      output = inst.waiting ? inst.props.fallback : inst.props.children;
    } else if (type?.[PROVIDER]) {
      const ctx = type[PROVIDER] as Context<any>;
      const value = 'value' in inst.props ? inst.props.value : ctx._default;
      if (inst.consumers && !Object.is(inst.value, value)) for (const c of inst.consumers) if (!c.dead) schedule(c);
      inst.value = value;
      output = inst.props.children;
    } else if (inst.self) {
      const self = inst.self;
      self.props = inst.props;
      output = self.render();
    } else {
      current = inst;
      hookIndex = 0;
      try {
        output = (type[MEMO] ? type.inner : type[LAZY] ? lazyRender(type) : type)(inst.props);
      } finally {
        current = null;
      }
    }
  } catch (thrown) {
    if (handleThrow(inst, thrown)) {
      // Rendered nothing here; a boundary above shows the problem or the fallback instead.
      inst.children = reconcile(inst, dom, svg, inst.children, null, before, place);
      queuePending(inst);
      return;
    }
    throw thrown;
  }
  try {
    inst.children = reconcile(inst, dom, svg, inst.children, output, before, place);
  } catch (thrown) {
    if (handleThrow(inst, thrown)) {
      inst.children = reconcile(inst, dom, svg, inst.children, null, before, place);
      queuePending(inst);
      return;
    }
    throw thrown;
  }
  queuePending(inst);
}

/** A component's effects run after its children's, like they always have. */
function queuePending(inst: CompInst): void {
  if (inst.layout?.length) { layoutQueue.push(...inst.layout); inst.layout.length = 0; }
  if (inst.effects?.length) { effectQueue.push(...inst.effects); inst.effects.length = 0; }
}

function isThenable(value: unknown): boolean {
  return typeof value === 'object' && value !== null && typeof (value as PromiseLike<unknown>).then === 'function';
}

function suspend(boundary: CompInst, promise: PromiseLike<unknown>): void {
  boundary.waiting = true;
  promise.then(() => { boundary.waiting = false; schedule(boundary); }, () => { boundary.waiting = false; schedule(boundary); });
}

/** A component threw: a thrown promise goes to the nearest Suspense, an error to the nearest boundary. */
function handleThrow(from: CompInst, thrown: unknown): boolean {
  if (isThenable(thrown)) {
    for (let p = from.parent; p; p = p.parent) {
      if (p.kind === 'comp' && p.type === SUSPENSE) {
        if (!p.waiting) { suspend(p, thrown as PromiseLike<unknown>); schedule(p); }
        return true;
      }
    }
    // No boundary: the part that is loading shows once it has loaded, the way a suspended root does.
    (thrown as PromiseLike<unknown>).then(() => schedule(from), () => schedule(from));
    return true;
  }
  for (let p = from.parent; p; p = p.parent) {
    if (p.kind === 'comp' && p.self) {
      const ctor = p.self.constructor as any;
      if (typeof ctor.getDerivedStateFromError === 'function') {
        const update = ctor.getDerivedStateFromError(thrown);
        p.self.state = { ...p.self.state, ...update };
        schedule(p);
        console.error(thrown);
        return true;
      }
    }
  }
  return false;
}

// Children: normalized to slots. Nulls and booleans keep their position, like they always have.

type Slot = { kind: 'empty'; key: Key } | { kind: 'text'; key: Key; text: string } | { kind: 'node'; key: Key; el: VElement } | { kind: 'list'; key: Key; items: ReactNode[] };

function toSlots(node: ReactNode): Slot[] {
  if (Array.isArray(node)) return node.map((n, i) => slotOf(n, i));
  if (node !== null && typeof node === 'object' && !isValidElement(node) && Symbol.iterator in (node as object)) {
    return [...(node as Iterable<ReactNode>)].map((n, i) => slotOf(n, i));
  }
  return [slotOf(node, 0)];
}

function slotOf(node: ReactNode, index: number): Slot {
  if (node === null || node === undefined || typeof node === 'boolean') return { kind: 'empty', key: `#${index}` };
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') return { kind: 'text', key: `#${index}`, text: String(node) };
  if (isValidElement(node)) return { kind: 'node', key: node.key != null ? `k${String(node.key)}` : `#${index}`, el: node };
  if (Array.isArray(node) || (typeof node === 'object' && Symbol.iterator in (node as object))) return { kind: 'list', key: `#${index}`, items: [...(node as Iterable<ReactNode>)] };
  return { kind: 'text', key: `#${index}`, text: String(node) };
}

function slotType(slot: Slot): any {
  switch (slot.kind) {
    case 'empty': return null;
    case 'text': return '#text';
    case 'list': return Fragment;
    case 'node': {
      const t = slot.el.type;
      return t === PORTAL ? PORTAL : t;
    }
  }
}

function reconcile(parent: Inst, dom: Element | DocumentFragment, svg: boolean, old: Inst[], output: ReactNode, before: Node | null, place = true): Inst[] {
  const slots = toSlots(output);
  const byKey = new Map<Key, Inst>();
  for (const inst of old) byKey.set(inst.key, inst);
  const next: Inst[] = [];
  for (const slot of slots) {
    const prev = byKey.get(slot.key);
    let inst: Inst;
    if (prev && prev.type === slotType(slot) && !(slot.kind === 'node' && prev.kind === 'portal' && prev.container !== slot.el.props.container)) {
      byKey.delete(slot.key);
      inst = update(prev, slot, svg);
    } else {
      inst = mount(parent, slot, svg);
    }
    next.push(inst);
  }
  for (const gone of byKey.values()) unmount(gone, true);
  if (place) placeChildren(dom, next, before);
  return next;
}

function mount(parent: Inst, slot: Slot, svg: boolean): Inst {
  const depth = parent.depth + 1;
  switch (slot.kind) {
    case 'empty': return { kind: 'empty', key: slot.key, type: null, parent, depth };
    case 'text': return { kind: 'text', key: slot.key, type: '#text', parent, depth, dom: document.createTextNode(slot.text), text: slot.text };
    case 'list': {
      const inst: GroupInst = { kind: 'group', key: slot.key, type: Fragment, parent, depth, children: [] };
      inst.children = reconcile(inst, document.body, svg, [], slot.items, null, false);
      return inst;
    }
    case 'node': {
      const el = slot.el;
      const type = el.type;
      if (type === PORTAL) {
        const inst: PortalInst = { kind: 'portal', key: slot.key, type: PORTAL, parent, depth, container: el.props.container, children: [] };
        inst.children = reconcile(inst, inst.container, false, [], el.props.children, null);
        return inst;
      }
      if (type === Fragment) {
        const inst: GroupInst = { kind: 'group', key: slot.key, type, parent, depth, children: [], props: el.props };
        inst.children = reconcile(inst, document.body, svg, [], el.props.children, null, false);
        return inst;
      }
      if (typeof type === 'string') {
        const isSvg = svg || type === 'svg';
        const dom = isSvg ? document.createElementNS('http://www.w3.org/2000/svg', type) : document.createElement(type);
        const inst: ElementInst = { kind: 'el', key: slot.key, type, parent, depth, dom, props: {}, children: [], svg: isSvg };
        setProps(inst, el.props);
        if (el.props.dangerouslySetInnerHTML == null) {
          inst.children = reconcile(inst, dom, isSvg && type !== 'foreignObject', [], el.props.children, null);
        }
        if (type === 'select') syncSelect(dom as HTMLSelectElement, el.props);
        attachRef(el.props.ref, dom, inst);
        if (el.props.autoFocus) layoutQueue.push(() => { if (dom.isConnected) (dom as HTMLElement).focus(); });
        if (type === 'select' && el.props.value == null && el.props.defaultValue != null) layoutQueue.push(() => syncSelect(dom as HTMLSelectElement, el.props));
        return inst;
      }
      const inst: CompInst = {
        kind: 'comp', key: slot.key, type: componentKey(type), parent, depth, props: el.props, hooks: [], children: [],
        dirty: false, dom: document.body, svg,
      };
      if (typeof type === 'function' && type.prototype instanceof Component) {
        const self = new type(el.props);
        inst.self = self;
        self._inst = inst;
        self.state ??= {};
      }
      if (type?.[PROVIDER]) inst.consumers = new Set();
      renderComp(inst, null);
      if (inst.self?.componentDidMount) { const self = inst.self; layoutQueue.push(() => self.componentDidMount!()); }
      return inst;
    }
  }
}

function componentKey(type: any): any {
  if (type === Suspense) return SUSPENSE;
  return type;
}

function update(inst: Inst, slot: Slot, svg: boolean): Inst {
  switch (inst.kind) {
    case 'empty': return inst;
    case 'text': {
      const text = (slot as { text: string }).text;
      if (inst.text !== text) { inst.dom.data = text; inst.text = text; }
      return inst;
    }
    case 'group': {
      const items = slot.kind === 'list' ? slot.items : (slot as { el: VElement }).el.props.children;
      inst.children = reconcile(inst, document.body, svg, inst.children, items, null, false);
      return inst;
    }
    case 'portal': {
      const el = (slot as { el: VElement }).el;
      inst.children = reconcile(inst, inst.container, false, inst.children, el.props.children, null);
      return inst;
    }
    case 'el': {
      const el = (slot as { el: VElement }).el;
      const oldRef = inst.props.ref;
      setProps(inst, el.props);
      if (el.props.dangerouslySetInnerHTML == null) {
        inst.children = reconcile(inst, inst.dom, inst.svg && inst.type !== 'foreignObject', inst.children, el.props.children, null);
      }
      if (inst.type === 'select') syncSelect(inst.dom as HTMLSelectElement, el.props);
      if (oldRef !== el.props.ref) { detachRef(oldRef, inst); attachRef(el.props.ref, inst.dom, inst); }
      return inst;
    }
    case 'comp': {
      const el = (slot as { el: VElement }).el;
      const type = inst.type;
      const prev = inst.props;
      inst.props = el.props;
      if (type?.[MEMO] && !inst.dirty) {
        const same = type.compare ? type.compare(prev, el.props) : shallowEqual(prev, el.props);
        if (same) return inst;
      }
      if (inst.self?.shouldComponentUpdate && !inst.dirty && !inst.self.shouldComponentUpdate(el.props, inst.self.state)) return inst;
      renderComp(inst, null);
      return inst;
    }
  }
}

function shallowEqual(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) return false;
  return true;
}

function unmount(inst: Inst, removeDom: boolean): void {
  inst.dead = true;
  switch (inst.kind) {
    case 'text': if (removeDom) inst.dom.remove(); break;
    case 'el':
      detachRef(inst.props.ref, inst);
      for (const c of inst.children) unmount(c, false);
      if (removeDom) inst.dom.remove();
      break;
    case 'group': for (const c of inst.children) unmount(c, removeDom); break;
    case 'portal': for (const c of inst.children) unmount(c, true); break;
    case 'comp': {
      dirty.delete(inst);
      if (inst.self?.componentWillUnmount) { try { inst.self.componentWillUnmount(); } catch (e) { reportError(e); } }
      for (const h of inst.hooks) {
        if (h && h.$effect && typeof h.cleanup === 'function') {
          const fn = h.cleanup; h.cleanup = undefined;
          try { fn(); } catch (e) { reportError(e); }
        }
        if (h && h.$context) h.$context.consumers?.delete(inst);
      }
      for (const c of inst.children) unmount(c, removeDom);
      break;
    }
    default: break;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Refs

const refCleanups = new WeakMap<Inst, () => void>();

function attachRef(ref: any, dom: Element, inst: Inst): void {
  if (!ref) return;
  layoutQueue.push(() => { if (!inst.dead) attachNow(ref, dom, inst); });
}

function attachNow(ref: any, dom: Element, inst: Inst): void {
  if (typeof ref === 'function') {
    const out = ref(dom);
    if (typeof out === 'function') refCleanups.set(inst, out);
  } else ref.current = dom;
}

function detachRef(ref: any, inst: Inst): void {
  if (!ref) return;
  if (typeof ref === 'function') {
    const cleanup = refCleanups.get(inst);
    if (cleanup) { refCleanups.delete(inst); cleanup(); } else ref(null);
  } else ref.current = null;
}

// ---------------------------------------------------------------------------------------------------------
// DOM properties

const UNITLESS = new Set([
  'animationIterationCount', 'aspectRatio', 'borderImageOutset', 'borderImageSlice', 'borderImageWidth', 'boxFlex', 'boxFlexGroup',
  'boxOrdinalGroup', 'columnCount', 'columns', 'flex', 'flexGrow', 'flexPositive', 'flexShrink', 'flexNegative', 'flexOrder', 'gridArea',
  'gridRow', 'gridRowEnd', 'gridRowSpan', 'gridRowStart', 'gridColumn', 'gridColumnEnd', 'gridColumnSpan', 'gridColumnStart', 'fontWeight',
  'lineClamp', 'lineHeight', 'opacity', 'order', 'orphans', 'scale', 'tabSize', 'widows', 'zIndex', 'zoom', 'fillOpacity', 'floodOpacity',
  'stopOpacity', 'strokeDasharray', 'strokeDashoffset', 'strokeMiterlimit', 'strokeOpacity', 'strokeWidth', 'WebkitLineClamp',
]);

function cssName(name: string): string {
  if (name.startsWith('--')) return name;
  if (name.startsWith('Webkit')) return '-webkit-' + name.slice(6).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  if (name.startsWith('ms')) return '-ms-' + name.slice(2).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  return name.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
}

function styleValue(name: string, value: any): string {
  if (typeof value === 'number' && value !== 0 && !name.startsWith('--') && !UNITLESS.has(name)) return `${value}px`;
  return String(value);
}

function setStyle(dom: HTMLElement | SVGElement, old: any, next: any): void {
  const style = dom.style;
  if (typeof next === 'string') { style.cssText = next; return; }
  if (typeof old === 'string') { style.cssText = ''; old = undefined; }
  if (old) for (const k in old) if (!next || next[k] == null || next[k] === '') style.removeProperty(cssName(k));
  if (next) for (const k in next) {
    const v = next[k];
    if (v == null || v === '' || typeof v === 'boolean') continue;
    if (old && old[k] === v) continue;
    style.setProperty(cssName(k), styleValue(k, v));
  }
}

// SVG presentation attributes are written camelCase in TSX and kebab-case in the document; these few
// keep their case.
const SVG_CAMEL = new Set([
  'viewBox', 'preserveAspectRatio', 'gradientUnits', 'gradientTransform', 'patternUnits', 'patternContentUnits', 'patternTransform',
  'stdDeviation', 'textLength', 'lengthAdjust', 'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'pathLength',
  'clipPathUnits', 'maskUnits', 'maskContentUnits', 'spreadMethod', 'baseFrequency', 'numOctaves', 'startOffset', 'tableValues',
  'filterUnits', 'primitiveUnits', 'kernelMatrix', 'diffuseConstant', 'specularConstant', 'specularExponent', 'surfaceScale',
  'xChannelSelector', 'yChannelSelector', 'edgeMode', 'targetX', 'targetY', 'keyPoints', 'keySplines', 'keyTimes', 'repeatCount',
  'repeatDur', 'attributeName', 'calcMode', 'limitingConeAngle', 'pointsAtX', 'pointsAtY', 'pointsAtZ', 'viewTarget', 'zoomAndPan',
]);

const ATTR_NAMES: Record<string, string> = { className: 'class', htmlFor: 'for', xlinkHref: 'xlink:href', acceptCharset: 'accept-charset', httpEquiv: 'http-equiv' };

const PROPERTY_PROPS = new Set(['value', 'checked', 'selected', 'muted', 'indeterminate', 'defaultValue', 'defaultChecked']);

/** React's event names → the browser's. onChange on a text field fires as you type. */
function eventName(prop: string, dom: Element): { name: string; capture: boolean } {
  let name = prop.slice(2);
  let capture = false;
  if (name.endsWith('Capture') && name !== 'GotPointerCapture' && name !== 'LostPointerCapture') { capture = true; name = name.slice(0, -7); }
  const lower = name.toLowerCase();
  if (lower === 'change') {
    const tag = dom.nodeName;
    const type = (dom as HTMLInputElement).type;
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && type !== 'checkbox' && type !== 'radio' && type !== 'file')) return { name: 'input', capture };
    return { name: 'change', capture };
  }
  if (lower === 'doubleclick') return { name: 'dblclick', capture };
  if (lower === 'focus') return { name: 'focusin', capture };
  if (lower === 'blur') return { name: 'focusout', capture };
  return { name: lower, capture };
}

const PASSIVE = new Set(['wheel', 'touchstart', 'touchmove']);

interface Listening { [name: string]: ((e: Event) => void) | undefined }

function captureListener(this: Element, e: Event): void {
  const store = (this as any).__on as Listening;
  const fn = store['c:' + e.type];
  if (fn) fn.call(this, e);
}

function setEvent(dom: Element, prop: string, handler: any): void {
  const { name, capture } = eventName(prop, dom);
  const store: Listening = ((dom as any).__on ??= {});
  const slot = (capture ? 'c:' : '') + name;
  const had = store[slot];
  store[slot] = typeof handler === 'function' ? handler : undefined;
  if (!had && store[slot]) {
    const options = PASSIVE.has(name) ? { passive: true, capture } : capture;
    dom.addEventListener(name, capture ? captureListener : bubbleListener, options);
  }
}

function bubbleListener(this: Element, e: Event): void {
  const store = (this as any).__on as Listening;
  const fn = store[e.type];
  if (!fn) return;
  fn.call(this, e);
  if ((e.type === 'input' || e.type === 'change' || e.type === 'click') && (this as any).__controlled) {
    const el = this as HTMLInputElement;
    queueMicrotask(() => {
      const props = (el as any).__props;
      if (!props) return;
      if ('value' in props && props.value != null && el.value !== String(props.value) && el.type !== 'file') el.value = String(props.value);
      if ('checked' in props && props.checked != null && el.checked !== !!props.checked) el.checked = !!props.checked;
    });
  }
}

function setProps(inst: ElementInst, next: any): void {
  const dom = inst.dom as HTMLElement;
  const old = inst.props;
  for (const k in old) {
    if (k === 'children' || k === 'key' || k === 'ref' || k in next) continue;
    setProp(inst, dom, k, old[k], undefined);
  }
  for (const k in next) {
    if (k === 'children' || k === 'key' || k === 'ref') continue;
    const v = next[k];
    const was = old[k];
    if (k === 'value' || k === 'checked') { setProp(inst, dom, k, was, v); continue; }
    if (v === was && k !== 'defaultValue') continue;
    setProp(inst, dom, k, was, v);
  }
  (dom as any).__props = next;
  (dom as any).__controlled = ('value' in next && next.value != null) || ('checked' in next && next.checked != null);
  inst.props = next;
}

function setProp(inst: ElementInst, dom: HTMLElement, name: string, old: any, value: any): void {
  if (name === 'style') return setStyle(dom, old, value);
  if (name === 'dangerouslySetInnerHTML') {
    const html = value?.__html ?? '';
    if (old?.__html !== html) { dom.innerHTML = html; }
    return;
  }
  if (name === 'autoFocus' || name === 'suppressHydrationWarning' || name === 'suppressContentEditableWarning') return;
  if (name.length > 2 && name[0] === 'o' && name[1] === 'n' && name[2] >= 'A' && name[2] <= 'Z') return setEvent(dom, name, value);
  if (PROPERTY_PROPS.has(name) && !inst.svg) {
    if (name === 'defaultValue') { if (old === undefined && value != null) (dom as HTMLInputElement).value = String(value); return; }
    if (name === 'defaultChecked') { if (old === undefined) (dom as HTMLInputElement).checked = !!value; return; }
    if (name === 'value') {
      if (inst.type === 'select') return; // after the options exist: syncSelect
      const v = value == null ? '' : String(value);
      if ((dom as HTMLInputElement).value !== v) (dom as HTMLInputElement).value = v;
      if (inst.type === 'option' || inst.type === 'progress' || inst.type === 'meter' || inst.type === 'li' || inst.type === 'data') dom.setAttribute('value', v);
      return;
    }
    (dom as any)[name] = !!value;
    return;
  }
  let attr = ATTR_NAMES[name] ?? name;
  if (inst.svg && !ATTR_NAMES[name] && !SVG_CAMEL.has(name) && /[A-Z]/.test(name) && !name.startsWith('aria') && !name.startsWith('data')) {
    attr = name.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  }
  if (!inst.svg && name !== 'list' && name !== 'form' && name !== 'type' && name !== 'width' && name !== 'height' && name !== 'size'
    && name !== 'href' && name !== 'src' && name !== 'download' && name !== 'role' && name !== 'popover' && !name.includes('-') && name in dom
    && name !== 'className' && name !== 'htmlFor') {
    try {
      (dom as any)[name] = value == null ? (typeof (dom as any)[name] === 'boolean' ? false : typeof (dom as any)[name] === 'number' ? (name === 'tabIndex' ? -1 : 0) : '') : value;
      if (value == null || value === false) dom.removeAttribute(attr);
      if (name === 'tabIndex' && value == null) dom.removeAttribute('tabindex');
      return;
    } catch { /* fall back to the attribute */ }
  }
  if (value == null || (value === false && !attr.startsWith('aria-') && !attr.startsWith('data-'))) {
    if (attr === 'xlink:href') dom.removeAttributeNS('http://www.w3.org/1999/xlink', 'href'); else dom.removeAttribute(attr);
    return;
  }
  const text = value === true && !attr.startsWith('aria-') && !attr.startsWith('data-') ? '' : String(value);
  if (attr === 'xlink:href') dom.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', text);
  else dom.setAttribute(attr, text);
}

function syncSelect(dom: HTMLSelectElement, props: any): void {
  const value = props.value ?? props.defaultValue;
  if (value == null) return;
  if (props.multiple && Array.isArray(value)) {
    const wanted = new Set(value.map(String));
    for (const o of Array.from(dom.options)) o.selected = wanted.has(o.value);
    return;
  }
  if ('value' in props || !(dom as any).__selectInit) {
    if (dom.value !== String(value)) dom.value = String(value);
    (dom as any).__selectInit = true;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Hooks

function hook<T>(make: () => T): T {
  const inst = current;
  if (!inst) throw new Error('Hooks can only be used inside a component.');
  const i = hookIndex++;
  if (i >= inst.hooks.length) inst.hooks.push(make());
  return inst.hooks[i] as T;
}

export function useState<S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
export function useState<S = undefined>(): [S | undefined, Dispatch<SetStateAction<S | undefined>>];
export function useState<S>(initial?: S | (() => S)): [S, Dispatch<SetStateAction<S>>] {
  const inst = current!;
  const h = hook(() => {
    const box: { $state: true; value: S; rendered?: S; set?: Dispatch<SetStateAction<S>> } = { $state: true, value: typeof initial === 'function' ? (initial as () => S)() : (initial as S) };
    box.set = (action: SetStateAction<S>) => {
      const next = typeof action === 'function' ? (action as (p: S) => S)(box.value) : action;
      if (Object.is(next, box.value)) return;
      box.value = next;
      schedule(inst, true);
    };
    return box;
  });
  h.rendered = h.value;
  return [h.value, h.set!];
}

export function useReducer<S>(reducer: (state: S) => S, initial: S): [S, () => void];
export function useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S, init?: (arg: S) => S): [S, Dispatch<A>];
export function useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S, init?: (arg: S) => S): [S, Dispatch<A>] {
  const inst = current!;
  const h = hook(() => {
    const box: { $state: true; value: S; rendered?: S; reducer: (s: S, a: A) => S; dispatch?: Dispatch<A> } = { $state: true, value: init ? init(initial) : initial, reducer };
    box.dispatch = (action: A) => {
      const next = box.reducer(box.value, action);
      if (Object.is(next, box.value)) return;
      box.value = next;
      schedule(inst, true);
    };
    return box;
  });
  h.reducer = reducer;
  h.rendered = h.value;
  return [h.value, h.dispatch!];
}

function changed(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (!a || !b) return true;
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return true;
  return false;
}

export function useMemo<T>(make: () => T, deps: readonly unknown[] | undefined): T {
  const h = hook<{ value?: T; deps?: readonly unknown[]; init: boolean }>(() => ({ init: false }));
  if (!h.init || changed(h.deps, deps)) {
    h.value = make();
    h.deps = deps;
    h.init = true;
  }
  return h.value as T;
}

export function useCallback<T extends (...args: any[]) => any>(fn: T, deps: readonly unknown[]): T {
  return useMemo(() => fn, deps);
}

export function useRef<T>(initial: T): RefObject<T>;
export function useRef<T>(initial: T | null): RefObject<T | null>;
export function useRef<T = undefined>(): RefObject<T | undefined>;
export function useRef<T>(initial?: T): RefObject<T | undefined> {
  return hook(() => ({ current: initial }));
}

type EffectHook = { $effect: true; deps?: readonly unknown[]; cleanup?: (() => void) | void; init: boolean };

function effect(fn: () => void | (() => void), deps: readonly unknown[] | undefined, layout: boolean): void {
  const inst = current!;
  const h = hook<EffectHook>(() => ({ $effect: true, init: false }));
  if (h.init && !changed(h.deps, deps)) return;
  h.init = true;
  h.deps = deps;
  const run = () => {
    if (inst.dead) return;
    if (typeof h.cleanup === 'function') { const c = h.cleanup; h.cleanup = undefined; c(); }
    h.cleanup = fn();
  };
  if (layout) (inst.layout ??= []).push(run); else (inst.effects ??= []).push(run);
}

export function useEffect(fn: () => void | (() => void), deps?: readonly unknown[]): void { effect(fn, deps, false); }
export function useLayoutEffect(fn: () => void | (() => void), deps?: readonly unknown[]): void { effect(fn, deps, true); }
export const useInsertionEffect = useLayoutEffect;

export function useImperativeHandle<T>(ref: Ref<T> | undefined, make: () => T, deps?: readonly unknown[]): void {
  useLayoutEffect(() => {
    if (!ref) return;
    const value = make();
    if (typeof ref === 'function') { ref(value); return () => { ref(null); }; }
    ref.current = value;
    return () => { ref.current = null; };
  }, deps);
}

let ids = 0;
export function useId(): string {
  return hook(() => `:v${(ids++).toString(36)}:`);
}

export function useDeferredValue<T>(value: T): T { return value; }

export function useTransition(): [boolean, (fn: () => void) => void] { return [false, startTransition]; }

export function useSyncExternalStore<T>(subscribe: (onChange: () => void) => () => void, get: () => T): T {
  const inst = current!;
  const value = get();
  const h = hook<{ value: T; get: () => T; unsub?: () => void; sub?: typeof subscribe }>(() => ({ value, get }));
  h.value = value;
  h.get = get;
  useLayoutEffect(() => {
    const check = () => { if (!Object.is(h.get(), h.value)) schedule(inst); };
    const unsub = subscribe(check);
    check();
    return unsub;
  }, [subscribe]);
  return value;
}

/** Re-renders the component that calls it on demand. */
export function useForceUpdate(): () => void {
  const inst = current!;
  return hook(() => () => schedule(inst));
}

// ---------------------------------------------------------------------------------------------------------
// Context

export interface Context<T> {
  (props: { value: T; children?: ReactNode }): ReactNode;
  Provider: (props: { value: T; children?: ReactNode }) => ReactNode;
  Consumer: (props: { children: (value: T) => ReactNode }) => ReactNode;
  _default: T;
}

export function createContext<T>(value: T): Context<T> {
  const ctx = function Provider(props: { value: T; children?: ReactNode }) { return props.children; } as unknown as Context<T>;
  (ctx as any)[PROVIDER] = ctx;
  ctx.Provider = ctx;
  ctx._default = value;
  ctx.Consumer = (props: { children: (value: T) => ReactNode }) => props.children(useContext(ctx));
  return ctx;
}

export function useContext<T>(ctx: Context<T>): T {
  const inst = current!;
  let provider: CompInst | null = null;
  for (let p = inst.parent; p; p = p.parent) {
    if (p.kind === 'comp' && p.type === ctx) { provider = p; break; }
  }
  const h = hook<{ $context?: CompInst }>(() => ({}));
  if (h.$context !== provider) {
    h.$context?.consumers?.delete(inst);
    h.$context = provider ?? undefined;
  }
  if (!provider) return ctx._default;
  provider.consumers!.add(inst);
  return provider.value as T;
}

export function use<T>(ctx: Context<T>): T { return useContext(ctx); }

// ---------------------------------------------------------------------------------------------------------
// memo, lazy, Suspense, forwardRef, classes

export function memo<P>(inner: (props: P) => ReactNode, compare?: (a: P, b: P) => boolean): (props: P) => ReactNode {
  const wrapped = function Memo(props: P) { return inner(props); } as any;
  wrapped[MEMO] = true;
  wrapped.inner = inner;
  wrapped.compare = compare;
  return wrapped;
}

export function forwardRef<T, P = object>(render: (props: P, ref: Ref<T>) => ReactNode): (props: P & { ref?: Ref<T> }) => ReactNode {
  return (props: P & { ref?: Ref<T> }) => render(props, props.ref);
}

export function lazy<C extends (props: any) => ReactNode>(load: () => Promise<{ default: C }>): LazyExoticComponent<C> {
  const box: { status: 'idle' | 'loading' | 'done' | 'failed'; promise?: Promise<void>; value?: C; error?: unknown } = { status: 'idle' };
  const lazyComp = function Lazy(props: any) { return props; } as any;
  lazyComp[LAZY] = box;
  lazyComp.load = load;
  return lazyComp;
}

function lazyRender(type: any): (props: any) => ReactNode {
  const box = type[LAZY];
  if (box.status === 'done') return box.value;
  if (box.status === 'failed') throw box.error;
  if (box.status === 'idle') {
    box.status = 'loading';
    box.promise = type.load().then((m: { default: unknown }) => { box.status = 'done'; box.value = m.default; }, (e: unknown) => {
      // A module of a newer build: let the page decide to load that build (main.tsx) before showing the problem.
      const reload = new Event('ledger:preloadError', { cancelable: true });
      if (!window.dispatchEvent(reload)) { box.status = 'idle'; return new Promise(() => undefined); }
      box.status = 'failed';
      box.error = e;
    });
  }
  throw box.promise;
}

export function Suspense(props: { fallback?: ReactNode; children?: ReactNode }): ReactNode { return props.children; }

export abstract class Component<P = object, S = object> {
  props: P;
  state: S = {} as S;
  /** @internal */
  _inst?: CompInst;
  constructor(props: P) { this.props = props; }
  setState(update: Partial<S> | ((s: S, p: P) => Partial<S>)): void {
    const next = typeof update === 'function' ? update(this.state, this.props) : update;
    this.state = { ...this.state, ...next };
    if (this._inst) schedule(this._inst);
  }
  forceUpdate(): void { if (this._inst) schedule(this._inst); }
  abstract render(): ReactNode;
  componentDidMount?(): void;
  componentWillUnmount?(): void;
  shouldComponentUpdate?(props: P, state: S): boolean;
}

export const Children = {
  toArray(children: ReactNode): ReactNode[] {
    const out: ReactNode[] = [];
    const walk = (n: ReactNode) => {
      if (n == null || typeof n === 'boolean') return;
      if (Array.isArray(n)) n.forEach(walk); else out.push(n);
    };
    walk(children);
    return out;
  },
  count(children: ReactNode): number { return Children.toArray(children).length; },
  map<T>(children: ReactNode, fn: (child: ReactNode, index: number) => T): T[] { return Children.toArray(children).map(fn); },
};

// ---------------------------------------------------------------------------------------------------------
// Types the screens name for events and styles: the browser's own.

export type CSSProperties = { [K in keyof CSSStyleDeclaration]?: string | number | null } & { [custom: `--${string}`]: string | number | undefined | null };
export type SyntheticEvent<T = Element, E = Event> = E & { currentTarget: T; nativeEvent: E };
export type PointerEvent<T = Element> = globalThis.PointerEvent & { currentTarget: T; nativeEvent: globalThis.PointerEvent };
export type MouseEvent<T = Element> = globalThis.MouseEvent & { currentTarget: T; nativeEvent: globalThis.MouseEvent };
export type KeyboardEvent<T = Element> = globalThis.KeyboardEvent & { currentTarget: T; nativeEvent: globalThis.KeyboardEvent };
export type FocusEvent<T = Element> = globalThis.FocusEvent & { currentTarget: T; target: EventTarget & T; relatedTarget: EventTarget | null; nativeEvent: globalThis.FocusEvent };
export type ChangeEvent<T = Element> = Event & { currentTarget: T; target: T; nativeEvent: Event };
export type FormEvent<T = Element> = Event & { currentTarget: T; nativeEvent: Event };
export type WheelEvent<T = Element> = globalThis.WheelEvent & { currentTarget: T; nativeEvent: globalThis.WheelEvent };
export type TouchEvent<T = Element> = globalThis.TouchEvent & { currentTarget: T; nativeEvent: globalThis.TouchEvent };
export type DragEvent<T = Element> = globalThis.DragEvent & { currentTarget: T; nativeEvent: globalThis.DragEvent };
export type UIEvent<T = Element> = globalThis.UIEvent & { currentTarget: T; nativeEvent: globalThis.UIEvent };
export type ClipboardEvent<T = Element> = globalThis.ClipboardEvent & { currentTarget: T; nativeEvent: globalThis.ClipboardEvent };
export type AnimationEvent<T = Element> = globalThis.AnimationEvent & { currentTarget: T; nativeEvent: globalThis.AnimationEvent };
export type TransitionEvent<T = Element> = globalThis.TransitionEvent & { currentTarget: T; nativeEvent: globalThis.TransitionEvent };

// Handlers read `event.nativeEvent`: here that is the event itself.
if (typeof Event !== 'undefined' && !('nativeEvent' in Event.prototype)) {
  Object.defineProperty(Event.prototype, 'nativeEvent', { get() { return this; }, configurable: true });
}
