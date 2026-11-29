// The pieces both scenes of To review are made of: a row of the queue's table, the category a row is filed
// under, and how sure the classifier was.

import { motion } from '@ledger/motion';
import type { CSSProperties, ReactNode } from '@ledger/view';
import { sureness } from '../../app/spending/describe.ts';
import { ReviewQueue, type LedgerData } from '../../core/index.ts';
import { CategoryChoice } from '../../ui/forms.tsx';
import { cx, Meter } from '../../ui/kit.tsx';
import { Key, Tape, type Piece } from '../kit.tsx';

/** The category a row is suggested for; choosing another files the row there. The key cap shows on the row the keys are on. */
export function Category({ data, value, cap, onMove }: { data: LedgerData; value: string | undefined; cap: boolean; onMove: (categoryId: string) => void }) {
  return (
    <span className={cx('lt-rv-cat', value === undefined && 'lt-rv-cat--none')}>
      <CategoryChoice data={data} value={value} none="Choose a category" groups={!!value && data.children(value).length > 0} onChange={(id) => { if (id) onMove(id); }} />
      {cap && <Key>C</Key>}
    </span>
  );
}

/** How a suggestion was arrived at, and how sure it is against the mark where it would have been accepted by itself. */
export function Sure({ by, confidence, has }: { by: string | undefined; confidence: number | undefined; has: boolean }) {
  const sure = sureness(by, confidence, has);
  return (
    <span className="lt-rv-sure">
      <span className={cx('tiny truncate', sure.unsure ? 'warn' : 'muted')}>{sure.text}</span>
      {confidence != null && <Meter value={confidence} tick={ReviewQueue.autoAccept} />}
    </span>
  );
}

/**
 * A row of the queue's table: who, its charges to scale, the category, how sure, the amount, what can be done.
 * The row the keys are on carries the cursor, which slides between rows; a row that's filed leaves to the right.
 */
export function TableRow({ id, cursor, selected, hot, ready, color, name, sub, pieces, scale, category, sure, amount, income, actions, onSelect, onHot, ref }: {
  id: string;
  /** The name the cursor slides under, one per list. */
  cursor: string;
  selected: boolean;
  hot?: boolean;
  /** It has a category to be confirmed as. */
  ready: boolean;
  color: string | undefined;
  name: ReactNode;
  sub: ReactNode;
  pieces: Piece[];
  scale: number;
  category: ReactNode;
  sure: ReactNode;
  amount: string;
  income: boolean;
  actions: ReactNode;
  onSelect: (id: string) => void;
  onHot?: (id: string | null) => void;
  ref?: React.Ref<HTMLDivElement>;
}) {
  return (
    <motion.div ref={ref} layout="position" role="option" aria-selected={selected} data-row={id}
      className={cx('lt-rv-row', selected && 'lt-rv-row--on', hot && 'lt-rv-row--hot', !ready && 'lt-rv-row--open')} style={{ '--c': color } as CSSProperties}
      initial={{ opacity: 0, x: '-1.5rem' }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: '14rem', transition: { duration: 0.26, ease: [0.3, 0, 0.8, 0.2] } }}
      transition={{ opacity: { duration: 0.22 }, x: { type: 'spring', stiffness: 420, damping: 34 }, layout: { type: 'spring', stiffness: 460, damping: 38 } }}
      onPointerDown={() => onSelect(id)} onPointerEnter={onHot ? () => onHot(id) : undefined} onPointerLeave={onHot ? () => onHot(null) : undefined}>
      {selected && <motion.span layoutId={cursor} className="lt-rv-cursor" transition={{ type: 'spring', stiffness: 560, damping: 40 }} />}
      <span className="lt-rv-row__who">
        <span className="lt-rv-swatch lt-hatch" />
        <span className="lt-row__text">
          <span className="lt-row__title truncate">{name}</span>
          <span className="lt-row__sub tiny muted truncate">{sub}</span>
        </span>
      </span>
      <span className="lt-rv-row__tape"><Tape bare scale={scale} pieces={pieces} style={{ '--tape-h': '1.5rem' } as CSSProperties} /></span>
      {category}
      {sure}
      <span className={cx('lt-rv-row__total num', income && 'pos')}>{amount}</span>
      <span className="lt-rv-row__act">{actions}</span>
    </motion.div>
  );
}
