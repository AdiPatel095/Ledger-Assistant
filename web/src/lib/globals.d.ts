// The `React.Ref` / `React.ReactNode` names some screens write for prop types, as the view layer's types.
declare namespace React {
  type Ref<T> = import('./view.ts').Ref<T>;
  type RefObject<T> = import('./view.ts').RefObject<T>;
  type ReactNode = import('./view.ts').ReactNode;
  type CSSProperties = import('./view.ts').CSSProperties;
}
