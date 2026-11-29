// What the laptop Investments area draws, arranged from the desk model's `book()` (`app/investments/model.ts`):
// the book laid end to end as one tape in four arrangements, its rows, and the book again in order of the
// room research sees. Weights, targets, entry prices and beta are the server's; nothing here re-works them.
// The rows repeat `ofHolding` / `ofGroup` of the desk `Table.tsx`, which keeps them to itself.

import { perYear, securityRows, shares, type Book, type Group, type Holding } from '../../app/investments/model.ts';
import type { InvestmentPosition } from '../../core/index.ts';
import type { Piece, Span } from '../kit.tsx';

/** How the book is laid out: as the broker holds it (the fund whole), or looked through by size, sector or bet. */
export type Arrange = 'held' | 'security' | 'sector' | 'bet';

/** The part of a company held inside the fund: lighter than what's held directly. */
export const fundTone = (color: string): string => `color-mix(in oklch, ${color} 48%, transparent)`;
const NEUTRAL = 'var(--inv-neutral)';
/** The company a piece of the book belongs to (a fund part's id ends in "/f"). */
export const symbolOfPiece = (id: string): string => id.replace(/\/f$/, '');

export interface BookTape {
  pieces: Piece[];
  /** Named stretches: the fund while it's whole, or each sector or bet. */
  spans: Span[];
  /** Stretches past the line worth a second look (10% for a security, 25% for a sector or a bet). */
  over: { id: string; from: number; to: number }[];
  scale: number;
}

/**
 * The whole account as one tape. Every company is two pieces, what's held directly and what's held inside
 * the fund, and they keep their identity across arrangements: while the fund is whole its pieces lie
 * together where the fund stands among the positions, and opening it sends each one to its company.
 */
export function bookTape(book: Book, arrange: Arrange, focus: string | null, hot: string | null): BookTape {
  const fund = book.fund && book.fund.status !== 'unavailable' ? book.fund.symbol : undefined;
  const held = arrange === 'held' && fund !== undefined;
  const pieces: Piece[] = [], spans: Span[] = [], over: BookTape['over'] = [];
  let at = 0;
  const outside = (h: Holding, key: string) => (focus != null && key !== focus) || (hot != null && h.symbol !== hot);
  const push = (h: Holding, part: 'direct' | 'fund', key: string, first: boolean) => {
    const amount = part === 'direct' ? h.direct : h.fund;
    if (!(amount > 0.005)) return;
    pieces.push({
      id: part === 'direct' ? h.symbol : `${h.symbol}/f`, amount, first, off: outside(h, key),
      color: !h.security ? NEUTRAL : part === 'direct' ? h.color : held ? NEUTRAL : fundTone(h.color),
      label: part === 'direct' || !held ? (h.security ? h.symbol : h.name) : undefined,
    });
    at += amount;
  };
  const flag = (id: string, from: number, weight: number, line: number) => {
    if (weight > line + 1e-9) over.push({ id, from, to: at });
  };

  if (held) {
    // Positions in size order; the fund's run of pieces stands where the fund does.
    const fundValue = book.positions.get(fund)?.value ?? book.holdings.reduce((n, h) => n + h.fund, 0);
    const direct = book.holdings.filter((h) => h.security && h.direct > 0.005).sort((a, b) => b.direct - a.direct);
    let placed = false;
    const run = () => {
      const from = at;
      [...book.holdings].filter((h) => h.fund > 0.005).sort((a, b) => b.fund - a.fund).forEach((h, i) => push(h, 'fund', h.bet, i === 0));
      spans.push({ id: `fund:${fund}`, from, to: at, label: fund });
      placed = true;
    };
    for (const h of direct) {
      if (!placed && fundValue >= h.direct) run();
      const from = at;
      push(h, 'direct', h.bet, true);
      flag(h.symbol, from, book.total > 0 ? h.direct / book.total : 0, 0.1);
    }
    if (!placed) run();
    for (const h of book.holdings) if (!h.security) push(h, 'direct', h.bet, true);
  } else if (arrange === 'sector' || arrange === 'bet') {
    for (const g of arrange === 'sector' ? book.sectors : book.bets) {
      const from = at;
      g.members.forEach((h, i) => {
        push(h, 'direct', g.key, i === 0);
        push(h, 'fund', g.key, i === 0 && !(h.direct > 0.005));
      });
      spans.push({ id: g.key, from, to: at, label: g.label, on: focus === g.key });
      if (g.named) flag(g.key, from, g.weight, 0.25);
    }
  } else {
    for (const h of book.holdings) {
      const from = at;
      push(h, 'direct', h.bet, true);
      push(h, 'fund', h.bet, !(h.direct > 0.005));
      if (h.security) flag(h.symbol, from, h.weight, 0.1);
    }
  }
  return { pieces, spans, over, scale: Math.max(1, at, book.total) * 1.015 };
}

/** A row of the book: one position or company, or everything in a sector, a bet, or the rest of the fund. */
export interface BookLine {
  key: string;
  title: string;
  sub: string;
  color: string;
  direct: number;
  fund: number;
  weight: number;
  sector: string;
  bet: string;
  beta?: number;
  /** The fund as the broker holds it: pressing it opens it. */
  whole?: boolean;
  one?: Holding;
  position?: InvestmentPosition;
  members?: Holding[];
}

const names = (members: Holding[], shown = 5): string =>
  members.slice(0, shown).map((h) => h.symbol).join(', ') + (members.length > shown ? ` and ${members.length - shown} more` : '');

export function lineOf(h: Holding): BookLine {
  const p = h.position;
  const plain = h.name.toLowerCase() === h.symbol.toLowerCase() ? '' : h.name;
  return {
    key: h.symbol, title: h.security ? h.symbol : h.name, color: h.color, direct: h.direct, fund: h.fund, weight: h.weight,
    sub: !h.security ? (h.symbol === '~unreconciled' ? '' : 'Not invested')
      : [plain, p ? `${shares(p.quantity)} ${p.quantity === 1 ? 'share' : 'shares'}` : h.direct < 0.005 ? 'inside the fund only' : ''].filter(Boolean).join(', '),
    sector: h.security ? h.sector : '', bet: h.security ? h.bet : '', beta: h.beta?.value, one: h, position: p,
  };
}

function groupLine(key: string, title: string, color: string, members: Holding[], extra: Partial<BookLine> = {}): BookLine {
  const securities = members.filter((h) => h.security);
  return {
    key, title, color, members, sub: securities.length ? names(securities) : '', sector: '', bet: '',
    direct: members.reduce((n, h) => n + h.direct, 0), fund: members.reduce((n, h) => n + h.fund, 0), weight: members.reduce((n, h) => n + h.weight, 0),
    ...extra,
  };
}

export function bookLines(book: Book, arrange: Arrange, focus: string | null): BookLine[] {
  const fund = book.fund && book.fund.status !== 'unavailable' ? book.fund : undefined;
  const etf = fund ? book.positions.get(fund.symbol) : undefined;
  if (arrange === 'sector' || arrange === 'bet') {
    const groups: Group[] = arrange === 'sector' ? book.sectors : book.bets;
    return groups.filter((g) => focus == null || g.key === focus).map((g) => groupLine(g.key, g.label, arrange === 'bet' ? g.color : 'var(--accent)', g.members, { weight: g.weight, beta: g.beta }));
  }
  const rows = securityRows(book, focus);
  const own = rows.own, other = rows.other.map(lineOf);
  if (arrange === 'held' && fund && etf) {
    // As the broker holds it: what's inside the fund is the fund's, not the company's.
    const lines = own.map((h) => ({ ...lineOf(h), fund: 0, weight: book.total > 0 ? h.direct / book.total : 0 }));
    lines.push({
      key: fund.symbol, title: fund.symbol, color: NEUTRAL, direct: etf.value ?? 0, fund: 0, weight: fund.fundWeight, sector: 'A fund', bet: etf.bet?.label ?? '', beta: etf.beta?.value, whole: true, position: etf,
      sub: `${etf.name !== fund.symbol ? `${etf.name}, ` : ''}${shares(etf.quantity)} shares, ${fund.holdingCount} holdings`,
    });
    return [...lines.sort((a, b) => b.direct - a.direct), ...other];
  }
  const rest = rows.rest;
  const lines = own.map(lineOf);
  if (rest.length) lines.push(groupLine(`rest:${fund?.symbol ?? 'fund'}`, `Rest of ${fund?.symbol ?? 'the fund'}`, NEUTRAL, rest, { beta: etf?.beta?.value }));
  return [...lines, ...other];
}

/* ------------------------------------------------------------------------------------------- research */

/** The yearly return research implies for a holding, to its 2030 base target. */
export const yearlyOf = (h: Holding, years: number): number | undefined => h.report?.impliedCagr ?? perYear(h.base, years);

const BANDS: { id: string; label: string; from: number }[] = [
  { id: 'r20', label: '20% a year and up', from: 0.2 },
  { id: 'r15', label: '15 to 20%', from: 0.15 },
  { id: 'r0', label: 'Under 15%', from: 0 },
  { id: 'neg', label: 'Below today', from: -Infinity },
];

export interface RoomTape {
  pieces: Piece[];
  spans: Span[];
  scale: number;
  /** Dollars in companies priced to return 15% a year or more, and how many companies that is. */
  roomy: number;
  roomyCount: number;
  covered: number;
}

/**
 * The securities again, in order of the room research sees in them: the most a year first, what has no
 * research last (an outline: nothing is known about it). The stretches name the return each part is priced for.
 */
export function roomTape(book: Book, hot: string | null): RoomTape {
  const list = book.holdings.filter((h) => h.security).map((h) => ({ h, yearly: yearlyOf(h, book.years) }))
    .sort((a, b) => (b.yearly ?? -9) - (a.yearly ?? -9) || b.h.value - a.h.value);
  const pieces: Piece[] = [], spans: Span[] = [];
  let at = 0, roomy = 0, roomyCount = 0, covered = 0, band = '', from = 0;
  const close = () => {
    const def = BANDS.find((b) => b.id === band);
    if (band && at > from) spans.push({ id: band, from, to: at, label: def?.label ?? 'No research yet', ahead: !def });
  };
  for (const { h, yearly } of list) {
    const id = yearly == null ? 'none' : BANDS.find((b) => yearly >= b.from)!.id;
    if (id !== band) {
      close();
      band = id;
      from = at;
    }
    pieces.push({ id: h.symbol, amount: h.value, color: h.color, label: h.symbol, kind: yearly == null ? 'line' : 'solid', first: at === from, off: hot != null && hot !== h.symbol });
    at += h.value;
    if (yearly != null) covered += h.value;
    if (yearly != null && yearly >= 0.15) {
      roomy += h.value;
      roomyCount++;
    }
  }
  close();
  return { pieces, spans, scale: Math.max(1, at) * 1.015, roomy, roomyCount, covered };
}

/** Where a multiple of today's price sits on a price lane: a quarter at the left, four times at the right, today in the middle. */
export const laneAt = (multiple: number): number => (Math.log2(Math.min(4, Math.max(0.25, multiple))) + 2) / 4;
export const LANE_TICKS = [{ m: 0.5, label: 'half' }, { m: 1, label: 'today' }, { m: 2, label: 'double' }];
