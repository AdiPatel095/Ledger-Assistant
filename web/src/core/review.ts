import { LocalDate } from './localDate.ts';
import type { FlowKind, LedgerData, Transaction } from './models.ts';
import { lowercased, order } from './support.ts';

// NSRegularExpression's `\w`: letters, marks, digits and connector punctuation in any script.
const word = '[\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\u200c\\u200d]';
const noise = new RegExp(`conf#${word}+|#\\s*\\p{Nd}+|\\p{Nd}{3,}|\\*+${word}*|[^a-z&' ]`, 'gu');

/** Merchant names reduced to what stays the same between charges ("QT 1234 ANYTOWN" and "QT 88" match). */
export const Merchant = {
  key(payee: string): string {
    return lowercased(payee)
      .replace(noise, ' ')
      .split(' ')
      .filter((piece) => piece !== '')
      .join(' ');
  },
};

/**
 * Transactions waiting for review that share a merchant, direction and suggested category, so they can be
 * confirmed or changed together.
 */
export class ReviewGroup {
  id: string;
  merchant: string;
  kind: FlowKind;
  categoryId: string | undefined;
  excluded: boolean;
  transactions: Transaction[];
  suggestedBy: string | undefined;
  /** The lowest confidence among the group's suggestions. */
  confidence: number | undefined;

  constructor(init: {
    id: string;
    merchant: string;
    kind: FlowKind;
    categoryId: string | undefined;
    excluded: boolean;
    transactions: Transaction[];
    suggestedBy: string | undefined;
    confidence: number | undefined;
  }) {
    this.id = init.id;
    this.merchant = init.merchant;
    this.kind = init.kind;
    this.categoryId = init.categoryId;
    this.excluded = init.excluded;
    this.transactions = init.transactions;
    this.suggestedBy = init.suggestedBy;
    this.confidence = init.confidence;
  }

  get total(): number {
    let total = 0;
    for (const t of this.transactions) total += t.amount;
    return total;
  }

  get count(): number {
    return this.transactions.length;
  }

  /** The earliest date in the group. */
  get first(): LocalDate {
    return this.transactions.map((t) => t.date).reduce((a, b) => LocalDate.min(a, b));
  }

  /** The latest date in the group. */
  get last(): LocalDate {
    return this.transactions.map((t) => t.date).reduce((a, b) => LocalDate.max(a, b));
  }
}

/** The value that occurs most often; the first one seen wins a tie. */
function mostCommon(values: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | undefined;
  let bestCount = 0;
  for (const [v, n] of counts) {
    if (n > bestCount) {
      best = v;
      bestCount = n;
    }
  }
  return best;
}

export const ReviewQueue = {
  /** Suggestions at or above this are accepted without review. Keep equal to `AUTO_ACCEPT` in the server's `suggest.ts`. */
  autoAccept: 0.97,
  /** Below this the suggestion is a guess; those groups come first. */
  unsure: 0.6,

  groups(data: LedgerData): ReviewGroup[] {
    const grouped = new Map<string, Transaction[]>();
    for (const t of data.transactions) {
      if (!t.needsReview) continue;
      const id = `${Merchant.key(t.payee)}|${t.kind}|${t.categoryId ?? '-'}|${t.excluded === true}`;
      const list = grouped.get(id);
      if (list) list.push(t);
      else grouped.set(id, [t]);
    }
    const out: ReviewGroup[] = [];
    for (const [id, txs] of grouped) {
      const t = txs[0]!;
      let confidence: number | undefined;
      for (const x of txs) {
        if (x.confidence !== undefined && (confidence === undefined || x.confidence < confidence)) confidence = x.confidence;
      }
      out.push(
        new ReviewGroup({
          id,
          merchant: mostCommon(txs.map((x) => x.payee))!,
          kind: t.kind,
          categoryId: t.categoryId,
          excluded: t.excluded === true,
          transactions: txs.slice().sort((a, b) => LocalDate.compare(b.date, a.date)),
          suggestedBy: mostCommon(txs.flatMap((x) => (x.suggestedBy === undefined ? [] : [x.suggestedBy]))),
          confidence,
        }),
      );
    }
    const unsure = (g: ReviewGroup): boolean => g.categoryId === undefined || (g.confidence ?? 0) < ReviewQueue.unsure;
    const totals = new Map(out.map((g) => [g, g.total]));
    return out.sort((a, b) => {
      const ua = unsure(a);
      const ub = unsure(b);
      if (ua !== ub) return ua ? -1 : 1;
      if (a.count !== b.count) return b.count - a.count;
      return order(totals.get(b)!, totals.get(a)!);
    });
  },

  /**
   * Swift `categorize(_:as:in:)`. Applies a category to a transaction the way the review screen does:
   * transfers and card credits stop counting as spending; anything else counts again. Returns the changed copy.
   */
  categorize(t: Transaction, categoryId: string | undefined, data: LedgerData): Transaction {
    const role = data.group(categoryId)?.resolvedRole;
    return t.copy({
      categoryId,
      excluded: role === 'transfer' || role === 'credit' ? true : undefined,
      reviewed: true,
    });
  },
};
