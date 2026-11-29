// The phone design (an iPhone): its frame and the areas it has built so far.
// An area missing from `areas` is shown in its desk version until it is built. See `app/form.ts`.

import { createElement, lazy, Suspense, type ComponentType } from '@ledger/view';
import type { FrameProps } from '../app/App.tsx';

export { areas } from './areas.ts';

const Loaded = lazy(() => import('./Frame.tsx'));

/**
 * The frame, with its code (and the design's stylesheet) loaded only when a window gets this design. Until
 * it arrives the screen is the area's color, so the app never opens on a blank page; and because the wait
 * is held here, switching to this design while the app is running can't fault it.
 */
export const frame: ComponentType<FrameProps> = (props) => createElement(
  Suspense,
  { fallback: createElement('div', { className: 'stage', style: { position: 'fixed', inset: 0 } }) },
  createElement(Loaded, props),
);
