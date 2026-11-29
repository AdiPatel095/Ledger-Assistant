import { AnimatePresence, motion, useReducedMotion } from '@ledger/motion';
import type { LedgerData, ReviewGroup, Transaction } from '../../core/index.ts';
import { CategoryChoice } from '../../ui/forms.tsx';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon, Panel, Pill } from '../../ui/kit.tsx';
import { relativeDate } from '../month.ts';
import { sign, sureness } from '../spending/describe.ts';

/**
 * The merchant that's open: each of its waiting transactions on its own, with the bank's own description,
 * so one can be confirmed, moved to another category or edited without touching the rest.
 */
export function Merchant({ g, data, onConfirm, onMove, onEdit }: {
  g: ReviewGroup | undefined;
  data: LedgerData;
  onConfirm: (t: Transaction) => void;
  onMove: (t: Transaction, categoryId: string) => void;
  onEdit: (t: Transaction) => void;
}) {
  const still = useReducedMotion();
  if (!g) {
    return (
      <Panel title="One by one">
        <p className="empty">Pick a merchant.</p>
      </Panel>
    );
  }
  const income = g.kind === 'income';
  return (
    <Panel title={g.merchant} className="rv-one"
      detail={`${plural(g.count, 'transaction')}, ${sign(income)}${money(g.total)}`}>
      <motion.div key={g.id} className="rv-one__list" layoutScroll
        initial={still ? false : { opacity: 0, x: 18 }} animate={{ opacity: 1, x: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 36 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {g.transactions.map((t) => {
            const sure = sureness(t.suggestedBy, t.confidence, t.categoryId !== undefined);
            return (
              <motion.div key={t.id} layout="position" className="rv-tx"
                exit={{ opacity: 0, x: 120, transition: { duration: 0.2 } }} transition={{ layout: { type: 'spring', stiffness: 460, damping: 38 } }}>
                <div className="rv-tx__line">
                  <span className="rv-tx__what">{t.plaidName ?? t.payee}</span>
                  <span className={cx('rv-tx__amount num', income && 'pos')}>{sign(income)}{money(t.amount)}</span>
                </div>
                <div className="rv-tx__line small muted">
                  <span className="truncate">{[relativeDate(t.date), t.account].filter(Boolean).join(', ')}</span>
                  {t.pending === true && <Pill>Pending</Pill>}
                  <span className={cx('rv-tx__sure', sure.unsure && 'warn')}>{sure.text}</span>
                </div>
                <div className="rv-tx__act">
                  <CategoryChoice data={data} value={t.categoryId} none="Choose a category" groups={!!t.categoryId && data.children(t.categoryId).length > 0}
                    onChange={(id) => { if (id) onMove(t, id); }} />
                  <button type="button" className="iconbtn" onClick={() => onEdit(t)} aria-label="Edit this transaction" title="Edit this transaction"><Icon name="edit" /></button>
                  <button type="button" className="btn btn--primary" disabled={t.categoryId === undefined} onClick={() => onConfirm(t)}><Icon name="check" />Confirm</button>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </motion.div>
    </Panel>
  );
}
