// Reading a row of periods (years, months) with the thumb, where the period the thumb leaves stays picked.

import { useRef, type PointerEvent } from '@ledger/view';
import { useScrub } from '../gestures.ts';
import { clamp } from './ease.ts';

/**
 * The thumb moves across `count` periods laid side by side. While it moves, `onRead` says which one it is
 * on (then null); when it lifts, `onAt` picks that period for good. A touch the page takes to scroll picks
 * nothing, and neither does a press and hold, which asks for more about the period instead (`onHold`).
 * `onFocus` follows the thumb itself (0…1 across), for a chart that answers it. Spread the result on the
 * element; it needs `touch-action: pan-y`.
 */
export function usePick(count: number, { onRead, onAt, onHold, onFocus }: {
  onRead?: (index: number | null) => void;
  onAt?: (index: number) => void;
  onHold?: (index: number) => void;
  onFocus?: (fx: number | null) => void;
}) {
  const reading = useRef<number | null>(null);
  const dropped = useRef(false);
  const index = (fx: number): number => clamp(Math.floor(fx * count), 0, count - 1);
  const scrub = useScrub({
    onRead: ({ fx }) => {
      onFocus?.(fx);
      const i = index(fx);
      if (i === reading.current) return;
      reading.current = i;
      onRead?.(i);
    },
    onEnd: () => {
      const i = reading.current;
      reading.current = null;
      onFocus?.(null);
      if (i !== null && !dropped.current) onAt?.(i);
      onRead?.(null);
    },
    onHold: onHold ? ({ fx }) => {
      dropped.current = true;
      onHold(index(fx));
    } : undefined,
  });
  return {
    ...scrub,
    onPointerDown: (e: PointerEvent<HTMLElement>) => { dropped.current = false; scrub.onPointerDown(e); },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => { dropped.current = true; scrub.onPointerCancel(e); },
  };
}
