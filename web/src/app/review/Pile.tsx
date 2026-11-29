import { AnimatePresence, motion, useReducedMotion } from '@ledger/motion';
import { memo, useMemo, useRef, type CSSProperties } from '@ledger/view';
import { dollars } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import type { Block } from './model.ts';

export type { Block } from './model.ts';

/**
 * The queue as a pile, to scale: one block per merchant, its area the money waiting there. The blocks sit
 * on the ground in queue order, a row at a time. The scale is fixed for the sitting, so confirming a
 * merchant makes its block leave, the rest close up, and the pile get lower. Hatched blocks are
 * suggestions; solid ones (`solid`) are filed.
 */
export const Pile = memo(function Pile({ blocks, reference, solid, selected, onHot, onPick }: {
  blocks: Block[];
  /** The money the full pile stands for: the most that has waited during this sitting. */
  reference: number;
  solid?: boolean;
  selected?: string;
  /** The block under the pointer; its row lights up with it. */
  onHot?: (id: string | null) => void;
  onPick?: (id: string) => void;
}) {
  const [box, { width, height }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const still = useReducedMotion();
  // Blocks that are here when the pile first appears pour in, in queue order; later ones just arrive.
  const born = useRef<number | null>(null);
  const row = 2.125 * rem, gap = 2;

  const sized = useMemo(() => {
    if (width < 1 || height < 1) return [];
    // The whole pile at its tallest fills about two thirds of the space.
    const area = (width * height * 0.66) / Math.max(1, reference);
    return blocks.map((b) => {
      const w = (b.total * area) / row;
      // A block worth more than a full row gets taller instead of wider, so its area still holds.
      return w > width ? { b, w: width, h: Math.max(row, (w * row) / width) } : { b, w: Math.max(0.5 * rem, w - gap), h: row };
    });
  }, [blocks, reference, width, height, row, rem]);

  if (born.current === null && sized.length) born.current = performance.now();
  const pouring = born.current !== null && performance.now() - born.current < 400;

  return (
    <div ref={box} className={cx('rv-pile', solid && 'rv-pile--solid')} onPointerLeave={() => onHot?.(null)}>
      <AnimatePresence mode="popLayout">
        {sized.map(({ b, w, h }, i) => (
          <motion.button key={b.id} type="button" layout="position" data-g={b.id} className={cx('rv-block', selected === b.id && 'rv-block--on', !b.color && 'rv-block--none')}
            style={{ width: w, height: h, '--c': b.color } as CSSProperties}
            initial={still ? false : { opacity: 0, y: -3 * rem }} animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2.5 * rem, scale: 0.8, transition: { duration: 0.26, ease: [0.3, 0, 0.8, 0.2] } }}
            transition={{
              opacity: { delay: pouring ? Math.min(1.4, i * 0.028) : 0, duration: 0.2 },
              y: { delay: pouring ? Math.min(1.4, i * 0.028) : 0, type: 'spring', stiffness: 380, damping: 26 },
              layout: { type: 'spring', stiffness: 420, damping: 34 },
            }}
            onPointerEnter={() => onHot?.(b.id)} onClick={() => onPick?.(b.id)} tabIndex={-1}
            aria-label={`${b.merchant}, ${dollars(b.total)}, ${b.under}`}>
            <span className="rv-block__face">
              {w >= 6.5 * rem && (
                <span className="rv-block__label">
                  <span className="truncate">{b.merchant}</span>
                  <span className="num">{dollars(b.total)}</span>
                </span>
              )}
            </span>
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  );
});
