// What the phone frame shares with its kit and with the areas inside it.

import { createContext, useContext, type RefObject } from '@ledger/view';
import type { Section } from '../app/router.ts';

export interface FrameState {
  sync?: { text: string; tone: 'ok' | 'busy' | 'bad' };
  /** Opened with ?dry=1: nothing is saved. */
  dry: boolean;
  /** Transactions waiting to be reviewed. */
  review: number;
  /** The active scenario's name. */
  scenario?: string;
  /** The element the area scrolls in (the page itself never scrolls). */
  scroller: RefObject<HTMLDivElement | null>;
  /** Where a head docks its figure once the figure itself has scrolled away. */
  ledge: HTMLElement | null;
  /** Scrolls the area back to its start. */
  toTop: () => void;
  /** Opens LEA's sheet; with `talk` it starts listening at once. */
  openLea: (talk?: boolean) => void;
  /**
   * Says what was just done and offers to take it back, on a bar above the bar of areas, for a few seconds.
   * Anything a single touch or swipe changes and saves goes through this; `back` puts it as it was.
   */
  undo: (label: string, back: () => void) => void;
}

export const FrameContext = createContext<FrameState>({
  dry: false, review: 0, scroller: { current: null }, ledge: null, toTop: () => {}, openLea: () => {}, undo: () => {},
});

export const useFrame = (): FrameState => useContext(FrameContext);

/**
 * Each area's hue, the same numbers as `:root[data-area]` in ui/theme.css. The page takes its hue from the
 * address; a key that leads to another area is drawn in that area's own color, so it needs the number here.
 */
export const HUES: Record<Section, number> = {
  overview: 165, spending: 32, budget: 92, review: 228, credits: 352, plan: 292, accounts: 182,
  income: 318, events: 62, goals: 138, investments: 258, settings: 205,
};

/** Springs for `motion`: what follows the thumb, and what settles after it lets go. */
export const SPRING = {
  follow: { type: 'spring', stiffness: 560, damping: 42 },
  settle: { type: 'spring', stiffness: 380, damping: 28 },
} as const;
