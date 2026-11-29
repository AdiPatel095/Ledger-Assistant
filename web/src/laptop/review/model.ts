// What the laptop To review draws: the queue and what's been filed, as pieces of two tapes. The queue itself
// is the core's (`ReviewQueue.groups`); the desk Review keeps the steps below inside its component, so they
// are written out here as functions.

import { useMemo, useRef } from '@ledger/view';
import { catColor, shortDate } from '../../app/month.ts';
import { Merchant, type FlowKind, type LedgerData, type ReviewGroup, type Transaction } from '../../core/index.ts';

// The blocks themselves (one merchant's transactions as a piece), how many are drawn at once and their words
// are the shared model's.
import { LIMIT, queueBlocks, type Block } from '../../app/review/model.ts';
export { LIMIT, merchants, span, type Block } from '../../app/review/model.ts';

/** The queue as pieces of the waiting tape; past `LIMIT` the rest stand as one piece. */
export const waitingBlocks = (groups: ReviewGroup[], current: LedgerData): Block[] => queueBlocks(groups, groups.length > LIMIT ? groups.slice(0, LIMIT) : groups, current);

/**
 * What has been filed this sitting, in the order it was filed: everything that waited here at some point and
 * no longer does, whichever way it left (a confirm, a move, the editor). One piece per filing of a merchant
 * under a category; a filing that is undone leaves again.
 */
export function useFiled(groups: ReviewGroup[], data: LedgerData, current: LedgerData): { blocks: Block[]; count: number; total: number } {
  const sitting = useRef(new Set<string>());
  const filings = useRef<{ id: string; ids: string[] }[]>([]);
  const where = useRef(new Map<string, string>());
  const serial = useRef(0);
  return useMemo(() => {
    for (const g of groups) for (const t of g.transactions) sitting.current.add(t.id);
    const byId = new Map(data.transactions.map((t) => [t.id, t]));
    const filed = (id: string): Transaction | undefined => {
      const t = byId.get(id);
      return t && !t.needsReview ? t : undefined;
    };
    // What went back to the queue (an undo) or was deleted is no longer filed.
    for (const f of filings.current) {
      f.ids = f.ids.filter((id) => {
        if (filed(id)) return true;
        where.current.delete(id);
        return false;
      });
    }
    filings.current = filings.current.filter((f) => f.ids.length);
    // What has just left the queue is filed now: a new piece per merchant and category, at the end.
    const fresh = new Map<string, { id: string; ids: string[] }>();
    for (const id of sitting.current) {
      if (where.current.has(id)) continue;
      const t = filed(id);
      if (!t) continue;
      const key = `${Merchant.key(t.payee)}|${t.categoryId ?? ''}`;
      let f = fresh.get(key);
      if (!f) {
        fresh.set(key, f = { id: `filed-${++serial.current}`, ids: [] });
        filings.current.push(f);
      }
      f.ids.push(id);
      where.current.set(id, f.id);
    }
    const blocks = filings.current.map((f): Block => {
      const list = f.ids.map((id) => byId.get(id)!);
      const first = list[0];
      const group = current.group(first.categoryId);
      return {
        id: f.id, merchant: first.payee || 'Transaction', total: list.reduce((n, t) => n + t.amount, 0), count: list.length, kind: first.kind,
        color: group ? catColor(group.color) : undefined, under: `filed under ${current.path(first.categoryId) ?? 'no category'}`,
        parts: list.map((t) => ({ id: t.id, amount: t.amount })),
      };
    });
    return { blocks, count: blocks.reduce((n, b) => n + b.count, 0), total: blocks.reduce((n, b) => n + b.total, 0) };
  }, [groups, data, current]);
}

/** Where each piece starts along its tape. */
export function starts(blocks: Block[]): Map<string, number> {
  const out = new Map<string, number>();
  let at = 0;
  for (const b of blocks) {
    out.set(b.id, at);
    at += Math.max(0, b.total);
  }
  return out;
}

/** A piece on its way between the two tapes: from where it was to where it is now. */
export interface Flight {
  key: string;
  /** Where it leaves from and lands, as shares of the tape's length. */
  x0: number;
  x1: number;
  width: number;
  /** Back up to the queue (an undo) rather than down to what's filed. */
  up: boolean;
  color: string | undefined;
  /** The piece it lands on, which stands back until it does. */
  lands: string;
  /** Its place among the pieces leaving together: they go one after another. */
  order: number;
}

/** Where every transaction sits: on which tape, in which piece, and where that piece starts. */
export type Places = Map<string, { tape: 'waiting' | 'filed'; piece: string; from: number; amount: number; color: string | undefined }>;

export function placesOf(waiting: Block[], filed: Block[]): Places {
  const out: Places = new Map();
  const put = (blocks: Block[], tape: 'waiting' | 'filed') => {
    let at = 0;
    for (const b of blocks) {
      let inside = 0;
      for (const p of b.parts) {
        out.set(p.id, { tape, piece: b.id, from: at + inside, amount: p.amount, color: b.color });
        inside += p.amount;
      }
      at += Math.max(0, b.total);
    }
  };
  put(waiting, 'waiting');
  put(filed, 'filed');
  return out;
}

/** The pieces that changed tape between two moments, one flight for each pair of pieces. */
export function flightsBetween(before: Places, beforeScale: number, now: Places, scale: number, serial: number): Flight[] {
  const by = new Map<string, Flight & { amount: number }>();
  for (const [id, to] of now) {
    const from = before.get(id);
    if (!from || from.tape === to.tape) continue;
    const key = `${from.piece}>${to.piece}`;
    let f = by.get(key);
    if (!f) by.set(key, f = { key: `${serial}:${key}`, x0: from.from / beforeScale, x1: to.from / scale, width: 0, amount: 0, up: to.tape === 'waiting', color: to.tape === 'filed' ? to.color : from.color, lands: to.piece, order: by.size });
    f.x0 = Math.min(f.x0, from.from / beforeScale);
    f.x1 = Math.min(f.x1, to.from / scale);
    f.amount += to.amount;
    f.width = f.amount / scale;
  }
  return [...by.values()];
}

/** A category this merchant's earlier charges were filed under. */
export interface Before { id: string | undefined; path: string; color: string | undefined; count: number; total: number; last: Transaction['date'] }

/** What a merchant's charges were filed under before, the most used first. */
export function filedBefore(data: LedgerData, current: LedgerData, g: ReviewGroup): Before[] {
  const key = Merchant.key(g.merchant);
  const by = new Map<string, Before>();
  for (const t of data.transactions) {
    if (t.needsReview || t.kind !== g.kind || Merchant.key(t.payee) !== key) continue;
    const id = t.categoryId ?? '';
    let b = by.get(id);
    if (!b) {
      const group = current.group(t.categoryId);
      by.set(id, b = { id: t.categoryId, path: current.path(t.categoryId) ?? 'No category', color: group ? catColor(group.color) : undefined, count: 0, total: 0, last: t.date });
    }
    b.count += 1;
    b.total += t.amount;
    if (t.date.isAfter(b.last)) b.last = t.date;
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.total - a.total);
}
