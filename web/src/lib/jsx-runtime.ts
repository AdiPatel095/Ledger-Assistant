// What tsc's `react-jsx` transform calls for every tag (`jsxImportSource: "@ledger"`), and the types the tags
// are checked against.
import {
  Fragment, jsx, jsxs, type AnimationEvent, type ChangeEvent, type ClipboardEvent, type CSSProperties, type DragEvent, type FocusEvent,
  type FormEvent, type Key, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type Ref, type SyntheticEvent,
  type TouchEvent, type TransitionEvent, type UIEvent, type VElement, type WheelEvent,
} from './view.ts';

export { Fragment, jsx, jsxs };
export const jsxDEV = jsx;

type H<E> = ((event: E) => void) | undefined | null | false;

export interface DOMAttributes<T> {
  children?: ReactNode;
  key?: Key;
  ref?: Ref<T>;
  className?: string;
  style?: CSSProperties | string;
  dangerouslySetInnerHTML?: { __html: string };
  onClick?: H<MouseEvent<T>>; onClickCapture?: H<MouseEvent<T>>; onDoubleClick?: H<MouseEvent<T>>; onContextMenu?: H<MouseEvent<T>>;
  onMouseDown?: H<MouseEvent<T>>; onMouseUp?: H<MouseEvent<T>>; onMouseMove?: H<MouseEvent<T>>; onMouseEnter?: H<MouseEvent<T>>;
  onMouseLeave?: H<MouseEvent<T>>; onMouseOver?: H<MouseEvent<T>>; onMouseOut?: H<MouseEvent<T>>; onAuxClick?: H<MouseEvent<T>>;
  onPointerDown?: H<PointerEvent<T>>; onPointerUp?: H<PointerEvent<T>>; onPointerMove?: H<PointerEvent<T>>; onPointerEnter?: H<PointerEvent<T>>;
  onPointerLeave?: H<PointerEvent<T>>; onPointerCancel?: H<PointerEvent<T>>; onPointerOver?: H<PointerEvent<T>>; onPointerOut?: H<PointerEvent<T>>;
  onPointerDownCapture?: H<PointerEvent<T>>; onPointerMoveCapture?: H<PointerEvent<T>>; onPointerUpCapture?: H<PointerEvent<T>>;
  onLostPointerCapture?: H<PointerEvent<T>>; onGotPointerCapture?: H<PointerEvent<T>>;
  onKeyDown?: H<KeyboardEvent<T>>; onKeyUp?: H<KeyboardEvent<T>>; onKeyDownCapture?: H<KeyboardEvent<T>>;
  onFocus?: H<FocusEvent<T>>; onBlur?: H<FocusEvent<T>>; onFocusCapture?: H<FocusEvent<T>>; onBlurCapture?: H<FocusEvent<T>>;
  onChange?: H<ChangeEvent<T>>; onInput?: H<FormEvent<T>>; onSubmit?: H<FormEvent<T>>; onReset?: H<FormEvent<T>>; onInvalid?: H<FormEvent<T>>;
  onBeforeInput?: H<FormEvent<T>>; onCompositionStart?: H<SyntheticEvent<T>>; onCompositionEnd?: H<SyntheticEvent<T>>;
  onWheel?: H<WheelEvent<T>>; onScroll?: H<UIEvent<T>>; onScrollEnd?: H<UIEvent<T>>;
  onTouchStart?: H<TouchEvent<T>>; onTouchMove?: H<TouchEvent<T>>; onTouchEnd?: H<TouchEvent<T>>; onTouchCancel?: H<TouchEvent<T>>;
  onDragStart?: H<DragEvent<T>>; onDragOver?: H<DragEvent<T>>; onDragEnter?: H<DragEvent<T>>; onDragLeave?: H<DragEvent<T>>;
  onDrop?: H<DragEvent<T>>; onDragEnd?: H<DragEvent<T>>;
  onCopy?: H<ClipboardEvent<T>>; onCut?: H<ClipboardEvent<T>>; onPaste?: H<ClipboardEvent<T>>;
  onAnimationStart?: H<AnimationEvent<T>>; onAnimationEnd?: H<AnimationEvent<T>>; onAnimationIteration?: H<AnimationEvent<T>>;
  onTransitionEnd?: H<TransitionEvent<T>>;
  onLoad?: H<SyntheticEvent<T>>; onError?: H<SyntheticEvent<T>>; onToggle?: H<SyntheticEvent<T>>; onCancel?: H<SyntheticEvent<T>>;
  onClose?: H<SyntheticEvent<T>>; onSelect?: H<SyntheticEvent<T>>;
  onPlay?: H<SyntheticEvent<T>>; onPause?: H<SyntheticEvent<T>>; onEnded?: H<SyntheticEvent<T>>; onTimeUpdate?: H<SyntheticEvent<T>>;
  onLoadedMetadata?: H<SyntheticEvent<T>>;
  /** Every other attribute: names as in HTML/SVG, camelCase where the familiar spelling uses it. */
  [attribute: string]: unknown;
}

type Elements = HTMLElementTagNameMap & Omit<SVGElementTagNameMap, keyof HTMLElementTagNameMap>;

export namespace JSX {
  export type Element = VElement;
  export interface ElementChildrenAttribute { children: object }
  export interface IntrinsicAttributes { key?: Key }
  export type IntrinsicElements = { [K in keyof Elements]: DOMAttributes<Elements[K]> } & { [tag: string]: DOMAttributes<Element> };
  export type ElementType = string | ((props: any) => ReactNode) | (new (props: any) => { render(): ReactNode });
}
