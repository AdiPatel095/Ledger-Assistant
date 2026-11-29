// Small shared stores: `create((set, get) => state)` gives a hook that reads a slice of the state and
// re-renders the component when that slice changes, plus `getState`, `setState` and `subscribe`.
import { useSyncExternalStore } from './view.ts';

type SetState<T> = (partial: Partial<T> | T | ((state: T) => Partial<T> | T), replace?: boolean) => void;
type GetState<T> = () => T;
type Listener<T> = (state: T, previous: T) => void;

export interface StoreApi<T> {
  getState: GetState<T>;
  getInitialState: GetState<T>;
  setState: SetState<T>;
  subscribe: (listener: Listener<T>) => () => void;
}

export interface UseStore<T> extends StoreApi<T> {
  (): T;
  <U>(selector: (state: T) => U): U;
}

export type StateCreator<T> = (set: SetState<T>, get: GetState<T>, api: StoreApi<T>) => T;

export function createStore<T>(make: StateCreator<T>): StoreApi<T> {
  let state: T;
  const listeners = new Set<Listener<T>>();
  const setState: SetState<T> = (partial, replace) => {
    const next = typeof partial === 'function' ? (partial as (s: T) => Partial<T> | T)(state) : partial;
    if (Object.is(next, state)) return;
    const previous = state;
    state = replace || typeof next !== 'object' || next === null ? (next as T) : Object.assign({}, state, next);
    for (const listener of [...listeners]) listener(state, previous);
  };
  const getState = () => state;
  const api: StoreApi<T> = {
    getState, setState, getInitialState: () => initial,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const initial = (state = make(setState, getState, api));
  return api;
}

const identity = <T,>(x: T) => x;

export function create<T>(make: StateCreator<T>): UseStore<T> {
  const api = createStore(make);
  const subscribe = (onChange: () => void) => api.subscribe(onChange);
  const use = (<U,>(selector: (state: T) => U = identity as (state: T) => U) => useSyncExternalStore(subscribe, () => selector(api.getState()))) as UseStore<T>;
  Object.assign(use, api);
  return use;
}
