// How one transaction reads in a list: what it was filed under, its color and icon, and how its category was
// suggested. Shared by Spending and To review.

import { ReviewQueue, type Category, type LedgerData, type Transaction } from '../../core/index.ts';
import { share } from '../../ui/format.ts';
import { catColor, symbolIcon } from '../month.ts';

export interface Described {
  /** Its budget group (or the income, card credit or transfer group). */
  group: Category | undefined;
  /** "Food › Groceries", "Refund, Food › Groceries", "Uncategorized". */
  what: string;
  /** Money that came in and counts as such (a refund doesn't: it lowers its category). */
  moneyIn: boolean;
  refund: boolean;
  icon: string;
  /** The fill for its block and badge. */
  color: string;
}

export function describe(t: Transaction, data: LedgerData): Described {
  const group = data.group(t.categoryId);
  const role = group?.resolvedRole;
  const refund = t.kind === 'income' && role === 'spending';
  const path = data.path(t.categoryId);
  const what = !group ? (t.kind === 'income' ? 'Income' : 'Uncategorized')
    : refund ? `Refund, ${path}`
    : role === 'spending' && t.excluded === true ? `${path}, left out of the budget`
    : path ?? group.name;
  const moneyIn = t.kind === 'income' && !refund;
  return {
    group, what, moneyIn, refund,
    icon: moneyIn ? 'south_west' : group ? symbolIcon(group.symbol) : 'help',
    color: moneyIn && role !== 'transfer' && role !== 'credit' ? 'var(--accent)' : group ? catColor(group.color) : 'var(--ink-3)',
  };
}

/** "+$20.00" or "−$45.10" style sign for money in and out. */
export const sign = (income: boolean): string => (income ? '+' : '−');

/** How a suggested category was arrived at, in words, and whether it is no better than a guess. */
export function sureness(by: string | undefined, confidence: number | undefined, hasCategory: boolean): { text: string; unsure: boolean } {
  if (!hasCategory) return { text: 'No suggestion yet', unsure: true };
  const sure = confidence != null ? `, ${share(confidence)} sure` : '';
  const unsure = (confidence ?? 1) < ReviewQueue.unsure;
  switch (by) {
    case 'memory': return { text: 'Remembered merchant', unsure };
    case 'classifier': return { text: `Classifier${sure}`, unsure };
    case 'luna': return { text: 'Suggested by LEA', unsure };
    case 'starter': return { text: `Starter rules${sure}`, unsure };
    case undefined: return { text: 'Suggested', unsure };
    default: return { text: `${by}${sure}`, unsure };
  }
}
