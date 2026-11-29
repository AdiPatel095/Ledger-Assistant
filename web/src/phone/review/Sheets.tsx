import { useEffect, useState } from '@ledger/view';
import { catColor, relativeDate } from '../../app/month.ts';
import { sign, sureness } from '../../app/spending/describe.ts';
import type { LedgerData, ReviewGroup, Transaction } from '../../core/index.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Sheet, SheetBody } from '../kit.tsx';

/**
 * Where a merchant's charges are filed: every budget group as a heading in its color, its subcategories
 * as keys under it. Pressing one files the merchant there. It keeps showing the last merchant while it
 * closes.
 */
export function Choices({ g, data, onClose, onPick }: {
  g: ReviewGroup | undefined;
  data: LedgerData;
  onClose: () => void;
  onPick: (g: ReviewGroup, categoryId: string) => void;
}) {
  const [shown, setShown] = useState(g);
  if (g && g !== shown) setShown(g);
  const open = g !== undefined;
  // It opens on the category the charges are suggested for, among all the others.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const on = document.querySelector<HTMLElement>('.ph-rev-choice [aria-pressed="true"]');
      on?.focus({ preventScroll: true });
      on?.scrollIntoView({ block: 'center' });
    }, 60);
    return () => clearTimeout(timer);
  }, [open]);
  if (!shown) return null;
  const income = shown.kind === 'income';
  return (
    <Sheet open={open} onClose={onClose} tall title={shown.merchant} detail={<span className="ph-rev-nowrap">{sign(income)}{money(shown.total)}</span>}>
      <SheetBody>
        {data.groups.map((group) => {
          const children = data.children(group.id);
          // A group with nothing under it is filed under itself; so is one the charges already point at.
          const own = children.length === 0 || shown.categoryId === group.id;
          return (
            <section key={group.id} className="ph-rev-choice" aria-label={group.name}>
              <h3 className="ph-rev-choice__group label"><i style={{ background: catColor(group.color) }} />{group.name}</h3>
              <div className="ph-rev-choice__keys">
                {own && (
                  <button type="button" className="ph-chip" aria-pressed={shown.categoryId === group.id} onClick={() => onPick(shown, group.id)}>
                    {children.length ? 'The whole group' : group.name}
                  </button>
                )}
                {children.map((c) => (
                  <button key={c.id} type="button" className="ph-chip" aria-pressed={shown.categoryId === c.id} onClick={() => onPick(shown, c.id)}>{c.name}</button>
                ))}
              </div>
            </section>
          );
        })}
      </SheetBody>
    </Sheet>
  );
}

/**
 * A merchant's charges, one by one, with the bank's own description, so one can be confirmed or edited
 * without touching the rest. It keeps showing the last merchant while it closes.
 */
export function Charges({ g, data, onClose, onConfirm, onEdit }: {
  g: ReviewGroup | undefined;
  data: LedgerData;
  onClose: () => void;
  onConfirm: (t: Transaction) => void;
  onEdit: (t: Transaction) => void;
}) {
  const [shown, setShown] = useState(g);
  if (g && g !== shown) setShown(g);
  if (!shown) return null;
  const income = shown.kind === 'income';
  return (
    <Sheet open={g !== undefined} onClose={onClose} title={shown.merchant} detail={<span className="ph-rev-nowrap">{plural(shown.count, 'transaction')}, {sign(income)}{money(shown.total)}</span>}>
      <SheetBody>
        <div className="ph-rev-charges">
          {shown.transactions.map((t) => {
            const sure = sureness(t.suggestedBy, t.confidence, t.categoryId !== undefined);
            return (
              <div key={t.id} className="ph-rev-charge">
                <span className="ph-rev-charge__what">{t.plaidName ?? t.payee}</span>
                <span className={cx('ph-rev-charge__amount num', income && 'pos')}>{sign(income)}{money(t.amount)}</span>
                <span className="ph-rev-charge__text">
                  <span className="small muted">{[relativeDate(t.date), t.account, t.pending === true ? 'pending' : undefined].filter(Boolean).join(', ')}</span>
                  <span className={cx('small', sure.unsure ? 'warn' : 'muted')}>{t.categoryId ? `${data.path(t.categoryId)}, ${sure.text.toLowerCase()}` : sure.text}</span>
                </span>
                <span className="ph-rev-charge__act">
                  <button type="button" className="ph-iconbtn" onClick={() => { onClose(); onEdit(t); }} aria-label="Edit this transaction"><Icon name="edit" /></button>
                  <button type="button" className="ph-iconbtn ph-iconbtn--primary" disabled={t.categoryId === undefined} onClick={() => onConfirm(t)} aria-label="Confirm this transaction"><Icon name="check" /></button>
                </span>
              </div>
            );
          })}
        </div>
      </SheetBody>
    </Sheet>
  );
}
