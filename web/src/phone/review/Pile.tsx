import { memo, useMemo, useRef, type CSSProperties } from '@ledger/view';
import type { Block } from '../../app/review/model.ts';
import { dollars } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { useScrub, type ScrubPoint } from '../gestures.ts';
import { useRows } from '../kit.tsx';

/**
 * The queue as a pile, to scale: one block per merchant, its area the money waiting there, standing on
 * whatever is under it (the merchant in hand). The scale is fixed for the sitting, so when a merchant is
 * filed its block goes off to the right, the blocks above it fall and give, and the pile stands lower.
 * Hatched blocks are suggestions; solid ones (`solid`) are filed.
 *
 * The blocks can be a few points wide, so the thumb reads them by moving across (`onRead`; the head is
 * the readout); a touch picks the merchant, and a press and hold asks for its charges.
 */
export const Pile = memo(function Pile({ blocks, reference, solid, selected, reading, onRead, onPick, onHold }: {
  blocks: Block[];
  /** The money the full pile stands for: the most that has waited during this sitting. */
  reference: number;
  solid?: boolean;
  /** The merchant in hand. */
  selected?: string;
  /** The block under the thumb. */
  reading: string | null;
  onRead: (id: string | null) => void;
  onPick?: (id: string) => void;
  onHold?: (id: string) => void;
}) {
  const [box, { width, height }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const last = useRef<string | null>(null);
  const row = 2.25 * rem, gap = 2;

  const sized = useMemo(() => {
    if (width < 1 || height < 1) return [];
    // The whole pile at its tallest fills about two thirds of the space.
    const area = (width * height * 0.68) / Math.max(1, reference);
    return blocks.map((b) => {
      const w = (b.total * area) / row;
      // A block worth more than a full row gets taller instead of wider, so its area still holds.
      return w > width ? { b, w: width, h: Math.max(row, (w * row) / width) } : { b, w: Math.max(0.5 * rem, w - gap), h: row };
    });
  }, [blocks, reference, width, height, row, rem]);

  const stack = useRows<HTMLDivElement>(`${sized.map((s) => s.b.id).join('|')}/${sized.length > 0}`, { leave: 'slide', pour: true });

  /** The block under the thumb, or the nearest one when the thumb is just off it. */
  const at = (p: ScrubPoint): string | null => {
    const hit = document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>('[data-b]')?.dataset.b;
    if (hit) return hit;
    let best: string | null = null, near = 30;
    for (const el of stack.current?.querySelectorAll<HTMLElement>('[data-b]') ?? []) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));
      if (d < near) {
        near = d;
        best = el.dataset.b ?? null;
      }
    }
    return best;
  };
  const scrub = useScrub({
    onRead: (p) => {
      const id = at(p);
      if (id === last.current) return;
      last.current = id;
      onRead(id);
    },
    onEnd: () => {
      last.current = null;
      onRead(null);
    },
    onTap: (p) => {
      const id = at(p);
      if (!id || id === 'rest' || !onPick) return;
      // The merchant picked falls into the hand, just under the thumb: the press that picked it must not
      // also count as a press on what arrives there.
      const stop = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
      };
      window.addEventListener('click', stop, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', stop, true), 400);
      onPick(id);
    },
    onHold: (p) => {
      const id = at(p);
      if (id && id !== 'rest') onHold?.(id);
    },
  });

  return (
    <div ref={box} className={cx('ph-rev-pile', solid && 'ph-rev-pile--solid')} {...scrub}
      role="img" aria-label={`${blocks.length === 1 ? '1 merchant' : `${blocks.length} merchants`}, ${dollars(blocks.reduce((n, b) => n + b.total, 0))}, drawn as one block each`}>
      <div ref={stack} className="ph-rev-pile__stack">
        {sized.map(({ b, w, h }) => (
          <span key={b.id} data-row={b.id} data-b={b.id}
            className={cx('ph-rev-block', selected === b.id && 'ph-rev-block--on', reading === b.id && 'ph-rev-block--at', !b.color && 'ph-rev-block--none')}
            style={{ width: w, height: h, '--c': b.color } as CSSProperties}>
            {w >= 6.5 * rem && (
              <span className="ph-rev-block__label">
                <span className="truncate">{b.merchant}</span>
                <span className="num">{dollars(b.total)}</span>
              </span>
            )}
          </span>
        ))}
      </div>
    </div>
  );
});
