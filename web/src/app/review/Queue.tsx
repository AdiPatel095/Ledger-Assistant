import { motion, useDragControls, useReducedMotion } from '@ledger/motion';
import { memo, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { ReviewQueue, type LedgerData, type ReviewGroup } from '../../core/index.ts';
import { CategoryChoice } from '../../ui/forms.tsx';
import { money } from '../../ui/format.ts';
import { cx, Icon, Meter } from '../../ui/kit.tsx';
import { catColor, relativeDate } from '../month.ts';
import { sign, sureness } from '../spending/describe.ts';
import { span } from './model.ts';

export { span } from './model.ts';

/** How far a row has to be dragged to the right before letting go confirms it, in px. */
const FAR = 150;

/**
 * One merchant in the queue: what it is, how much, the category suggested and how sure the classifier was,
 * and the button that confirms every charge at once. Picking another category moves them all there. The
 * row can also be dragged to the right to confirm it: the suggestion's color shows solid behind it, and
 * letting go past the mark files it.
 */
export const QueueRow = memo(function QueueRow({ g, data, year, selected, index, pouring, onSelect, onHot, onConfirm, onMove, ref }: {
  g: ReviewGroup;
  data: LedgerData;
  /** This year: dates in it are written without it. */
  year: number;
  selected: boolean;
  index: number;
  /** The queue has just appeared: rows come in one after another, in queue order. */
  pouring: boolean;
  onSelect: (id: string) => void;
  onHot: (id: string | null) => void;
  onConfirm: (g: ReviewGroup) => void;
  onMove: (g: ReviewGroup, categoryId: string) => void;
  ref?: React.Ref<HTMLDivElement>;
}) {
  const controls = useDragControls();
  const still = useReducedMotion();
  const [armed, setArmed] = useState(false);
  const group = data.group(g.categoryId);
  const color = group ? catColor(group.color) : undefined;
  const ready = g.categoryId !== undefined;
  const sure = sureness(g.suggestedBy, g.confidence, ready);
  const income = g.kind === 'income';
  const delay = pouring ? Math.min(1.4, index * 0.028) : 0;

  // The drag starts anywhere on the row that isn't a control of its own.
  const grab = (e: PointerEvent<HTMLDivElement>) => {
    onSelect(g.id);
    if (e.button === 0 && !(e.target as HTMLElement).closest('select, button, a, input')) controls.start(e);
  };

  return (
    <motion.div ref={ref} layout="position" role="option" aria-selected={selected} data-g={g.id}
      className={cx('rv-row', selected && 'rv-row--on', armed && 'rv-row--armed', !ready && 'rv-row--open')}
      style={{ '--c': color } as CSSProperties}
      initial={still ? false : { opacity: 0, x: -24 }} animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 220, transition: { duration: 0.24, ease: [0.3, 0, 0.8, 0.2] } }}
      transition={{ opacity: { delay, duration: 0.25 }, x: { delay, type: 'spring', stiffness: 420, damping: 34 }, layout: { type: 'spring', stiffness: 460, damping: 38 } }}
      onPointerEnter={() => onHot(g.id)} onPointerLeave={() => onHot(null)}>
      <span className="rv-row__under" aria-hidden="true">
        <Icon name={ready ? 'check_circle' : 'help'} fill />
        <span className="truncate">{!ready ? 'Choose a category first' : `${armed ? 'Let go to file under' : 'Confirm as'} ${data.category(g.categoryId)?.name ?? 'its category'}`}</span>
      </span>
      <motion.div className="rv-row__face" drag="x" dragControls={controls} dragListener={false} dragSnapToOrigin
        dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: 0.03, right: ready ? 0.7 : 0.15 }}
        onPointerDown={grab}
        onDrag={(_, info) => setArmed(ready && info.offset.x > FAR)}
        onDragEnd={(_, info) => {
          setArmed(false);
          if (ready && (info.offset.x > FAR || (info.velocity.x > 900 && info.offset.x > 50))) onConfirm(g);
        }}>
        {selected && <motion.span layoutId="rv-cursor" className="rv-row__cursor" transition={{ type: 'spring', stiffness: 560, damping: 40 }} />}
        <span className="rv-row__swatch" />
        <span className="rv-row__who">
          <span className="rv-row__name truncate">{g.merchant}</span>
          <span className="small muted truncate">{g.count === 1 ? relativeDate(g.first) : span(g, year)}</span>
        </span>
        <span className={cx('rv-row__total num', income && 'pos')}>{sign(income)}{money(g.total)}</span>
        <span className="rv-row__cat">
          <CategoryChoice data={data} value={g.categoryId} none="Choose a category" groups={!!g.categoryId && data.children(g.categoryId).length > 0}
            onChange={(id) => { if (id) onMove(g, id); }} />
        </span>
        <span className="rv-row__sure">
          <span className={cx('small truncate', sure.unsure ? 'warn' : 'muted')}>{sure.text}</span>
          {g.confidence != null && <Meter value={g.confidence} tick={ReviewQueue.autoAccept} />}
        </span>
        <button type="button" className="btn btn--primary rv-row__go" disabled={!ready} onClick={() => onConfirm(g)}
          aria-label={`Confirm ${g.count === 1 ? g.merchant : `${g.count} from ${g.merchant}`}`}>
          <Icon name="check" />{g.count > 1 ? `Confirm ${g.count}` : 'Confirm'}
        </button>
      </motion.div>
    </motion.div>
  );
});
