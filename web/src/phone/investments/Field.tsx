import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import type { Book, Group, Holding } from '../../app/investments/model.ts';
import { grown, inset, squarify, type Rect } from '../../app/investments/treemap.ts';
import type { View } from '../../app/investments/workspace.ts';
import { dollars, share } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { still, useScrub, type ScrubPoint } from '../gestures.ts';

/** The name of a sector or bet, pinned to the corner of its cluster of blocks. */
interface Tab {
  key: string;
  label: string;
  weight: number;
  x: number;
  y: number;
  /** How wide its cluster is: a long name is cut to it. */
  w: number;
}

/** How long a reading stays after the thumb lifts, so the block it's on can still be opened. */
const LINGER = 9000;

/** Where every block goes: one field in size order, or clustered by sector or by bet. */
function arrange(book: Book, view: View, width: number, height: number, rem: number): { rects: Map<string, Rect>; tabs: Tab[] } {
  const rects = new Map<string, Rect>(), tabs: Tab[] = [];
  const box = { x: 0, y: 0, w: width, h: height };
  if (view === 'security') {
    squarify(book.holdings.map((h) => h.value), box).forEach((r, i) => rects.set(book.holdings[i].symbol, inset(r, 1)));
    return { rects, tabs };
  }
  const groups: Group[] = view === 'sector' ? book.sectors : book.bets;
  squarify(groups.map((g) => g.value), box).forEach((outer, i) => {
    const g = groups[i], area = inset(outer, 2.5);
    squarify(g.members.map((h) => h.value), area).forEach((r, k) => rects.set(g.members[k].symbol, inset(r, 1)));
    // The name shows where its cluster has room for it.
    if (area.h >= 3.25 * rem && area.w >= 4.5 * rem) tabs.push({ key: g.key, label: g.label, weight: g.weight, x: area.x + 1, y: area.y + area.h - 1, w: area.w - 2 });
  });
  return { rects, tabs };
}

/**
 * The account in the hand, to scale and edge to edge: every security as a block whose area is what you
 * hold of it (SPYG opened up into its holdings), in its bet's color, the part held directly brighter than
 * the part inside the fund. The blocks arrive by weight: they drop into the field and pack, the largest
 * first and the smallest last, like gravel into the gaps; a change of arrangement sends each to its new
 * place, where it settles.
 *
 * The thumb reads it by moving over it: the block under the thumb grows its 2030 range out of itself as
 * hatching and `onRead` reports it (the head's figure is the readout). The reading stays a while after the
 * thumb lifts, because many blocks are too small to press: the button under the field opens the one being
 * read. A touch on a block opens its research; a press and hold asks for more about it.
 */
export const Field = memo(function Field({ book, view, focus, back, onRead, onOpen, onHold }: {
  book: Book;
  view: View;
  /** One bet picked out: the others step back. */
  focus: string | null;
  /** The security whose research was just closed: its block lands back in its place. */
  back: string | null;
  onRead: (symbol: string | null) => void;
  onOpen: (symbol: string, from: DOMRect | undefined) => void;
  onHold: (symbol: string) => void;
}) {
  const [plot, { width, height }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const [read, setRead] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  const linger = useRef(0);
  useEffect(() => () => clearTimeout(linger.current), []);
  // Once the blocks have dropped they stay put: coming back from a company's research doesn't drop them again.
  const [packed, setPacked] = useState(() => !!back || still());
  useEffect(() => {
    if (packed) return;
    const timer = window.setTimeout(() => setPacked(true), 1900);
    return () => clearTimeout(timer);
  }, [packed]);

  const { rects, tabs } = useMemo(() => arrange(book, view, width, height, rem), [book, view, width, height, rem]);
  const where = (at: ScrubPoint) => document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-sym]') ?? null;
  const scrub = useScrub({
    onRead: (at) => {
      const symbol = where(at)?.dataset.sym ?? null;
      clearTimeout(linger.current);
      if (!symbol || symbol === last.current) return;
      last.current = symbol;
      setRead(symbol);
      onRead(symbol);
    },
    onEnd: () => {
      clearTimeout(linger.current);
      linger.current = window.setTimeout(() => {
        last.current = null;
        setRead(null);
        onRead(null);
      }, LINGER);
    },
    onTap: (at) => {
      const el = where(at);
      const h = el?.dataset.sym ? book.bySymbol.get(el.dataset.sym) : undefined;
      if (h?.security) onOpen(h.symbol, el?.getBoundingClientRect());
    },
    onHold: (at) => {
      const symbol = where(at)?.dataset.sym;
      if (symbol) onHold(symbol);
    },
  });

  const measured = width > 0 && height > 0;
  const bounds = { x: 0, y: 0, w: width, h: height };
  const hot = read ? book.bySymbol.get(read) : undefined, hotRect = read ? rects.get(read) : undefined;
  return (
    <div ref={plot} className={cx('ph-field', packed && 'ph-field--packed', hot && 'ph-field--reading')} {...scrub} role="group" aria-label="What the account holds, to scale">
      {measured && book.holdings.map((h, i) => (
        <Block key={h.symbol} h={h} r={rects.get(h.symbol)!} rank={i} dim={!!focus && h.bet !== focus} lit={read === h.symbol} back={back === h.symbol} />
      ))}
      {measured && tabs.map((t) => (
        <span key={`${view}/${t.key}`} className="ph-field__tab truncate" style={{ transform: `translate(${t.x}px, ${t.y}px) translateY(-100%)`, maxWidth: t.w }}>
          <strong>{t.label}</strong> {share(t.weight)}
        </span>
      ))}
      {measured && hot && hotRect && hotRect.w > 0 && <Growth key={hot.symbol} h={hot} r={hotRect} bounds={bounds} />}
    </div>
  );
});

/** One security: a flat block, its directly held part brighter than the part inside SPYG. */
const Block = memo(function Block({ h, r, rank, dim, lit, back }: {
  h: Holding;
  r: Rect;
  /** Its place in size order: larger blocks drop first. */
  rank: number;
  dim: boolean;
  /** The thumb is reading it. */
  lit: boolean;
  back: boolean;
}) {
  const wide = r.w >= r.h;
  const d = h.value > 0 ? h.direct / h.value : 1;
  // The label's size follows the block's area, which is the same in every arrangement; only whether it fits changes.
  const name = h.security ? h.symbol : h.name;
  const size = Math.min(Math.sqrt(r.w * r.h) / 4.4, 26, (r.w - 8) / (name.length * 0.66));
  const fits = size >= 9 && r.h >= size * 1.25 + 4;
  const small = Math.max(10, size * 0.62);
  const withValue = fits && r.h >= size * 1.25 + small * 1.3 + 8 && r.w >= small * 3.4 + 8;
  return (
    <span data-sym={h.symbol} className={cx('ph-blk', lit && 'ph-blk--lit', dim && 'ph-blk--dim', back && 'ph-blk--back', !h.security && 'ph-blk--other')}
      style={{
        translate: `${r.x.toFixed(1)}px ${r.y.toFixed(1)}px`, width: r.w, height: r.h, '--c': h.color, '--d': `${(d * 100).toFixed(1)}%`, '--to': wide ? 'to right' : 'to bottom',
        '--k': Math.min(rank, 56), '--fall': `${(r.y + r.h + 24).toFixed(0)}px`,
      } as CSSProperties}>
      {fits && (
        <span className={cx('ph-blk__label', d < 0.2 && 'ph-blk__label--fund')} style={{ fontSize: size }}>
          <span className="ph-blk__name">{name}</span>
          {withValue && <span className="num" style={{ fontSize: small }}>{dollars(h.value)}</span>}
        </span>
      )}
    </span>
  );
});

const px = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });

/**
 * The 2030 range of the block being read, grown out of the block itself: the area that stays solid is the
 * cautious case, the hatching runs out to the hopeful case, and the bright outline is the base target. Areas
 * are dollars, on the same scale as every block around it.
 */
function Growth({ h, r, bounds }: { h: Holding; r: Rect; bounds: Rect }) {
  const known = h.base != null && h.bear != null && h.bull != null;
  const bear = known ? grown(r, Math.min(h.bear!, h.bull!), bounds) : r, base = known ? grown(r, h.base!, bounds) : r, bull = known ? grown(r, Math.max(h.bear!, h.bull!), bounds) : r;
  const pct = (n: number) => `${Math.max(0, n * 100).toFixed(2)}%`;
  // Each layer starts as the block and moves out (or in) to its own size.
  const from = (to: Rect) => ({ '--dx': `${r.x - to.x}px`, '--dy': `${r.y - to.y}px`, '--sx': to.w > 0 ? r.w / to.w : 1, '--sy': to.h > 0 ? r.h / to.h : 1 }) as CSSProperties;
  return (
    <div className={cx('ph-grow2030', known && h.base! < 1 && 'ph-grow2030--down')} style={{ '--c': h.color } as CSSProperties} aria-hidden="true">
      {known && (
        <>
          <span className="ph-grow2030__hatch" style={{
            ...px(bull),
            '--t': pct((r.y - bull.y) / bull.h), '--l': pct((r.x - bull.x) / bull.w),
            '--b': pct((bull.y + bull.h - r.y - r.h) / bull.h), '--r': pct((bull.x + bull.w - r.x - r.w) / bull.w),
          } as CSSProperties} />
          <span className="ph-grow2030__solid" style={{ ...px(bear), ...from(bear) }} />
        </>
      )}
      <span className="ph-grow2030__today" style={px(r)} />
      {known && <span className="ph-grow2030__base" style={{ ...px(base), ...from(base) }} />}
    </div>
  );
}
