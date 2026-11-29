import { memo, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { dollars, share } from '../../ui/format.ts';
import { cx, Segmented, useRem, useSize } from '../../ui/kit.tsx';
import { perYear, rate, type Book, type Group, type Holding } from './model.ts';
import { grown, inset, squarify, type Rect } from './treemap.ts';
import { useLens, type View } from './workspace.ts';

/** The name of a sector or bet, pinned to the corner of its cluster of blocks. */
interface Tab {
  key: string;
  label: string;
  weight: number;
  x: number;
  y: number;
}

/** Where every block goes: one field in size order, or clustered by sector or by bet. */
function arrange(book: Book, view: View | 'strip', width: number, height: number, rem: number): { rects: Map<string, Rect>; tabs: Tab[] } {
  const rects = new Map<string, Rect>(), tabs: Tab[] = [];
  const box = { x: 0, y: 0, w: width, h: height };
  if (view === 'strip') {
    // Before the field assembles: the whole portfolio as one bar along the bottom, largest first.
    const thick = 0.875 * rem, total = book.holdings.reduce((n, h) => n + h.value, 0);
    let x = 0;
    for (const h of book.holdings) {
      const w = total > 0 ? (h.value / total) * width : 0;
      rects.set(h.symbol, { x: x + 0.5, y: height - thick, w: Math.max(0, w - 1), h: thick });
      x += w;
    }
    return { rects, tabs };
  }
  if (view === 'security') {
    squarify(book.holdings.map((h) => h.value), box).forEach((r, i) => rects.set(book.holdings[i].symbol, inset(r, 1)));
    return { rects, tabs };
  }
  const groups: Group[] = view === 'sector' ? book.sectors : book.bets;
  squarify(groups.map((g) => g.value), box).forEach((outer, i) => {
    const g = groups[i], area = inset(outer, 2.5);
    squarify(g.members.map((h) => h.value), area).forEach((r, k) => rects.set(g.members[k].symbol, inset(r, 1)));
    // The name shows where its cluster has room for it.
    if (area.h >= 3.75 * rem && area.w >= (g.label.length * 0.4 + 3.75) * rem) tabs.push({ key: g.key, label: g.label, weight: g.weight, x: area.x + 1, y: area.y + area.h - 1 });
  });
  return { rects, tabs };
}

/**
 * The portfolio on the stage: every security as a block whose area is what you hold of it (SPYG opened up
 * into its holdings), in its bet's color, brighter for what's held directly. Switching between security,
 * sector and bet sends each block to its new place, so you can follow one across. Resting on a block grows
 * its 2030 range out of it as hatching; pressing it opens its research beside the portfolio.
 */
export function Field({ book, picked, onPick }: { book: Book; picked: string | null; onPick: (symbol: string) => void }) {
  const view = useLens((s) => s.view);
  const setView = useLens((s) => s.setView);
  const focus = useLens((s) => s.focus);
  const toggleFocus = useLens((s) => s.toggleFocus);
  const setHot = useLens((s) => s.setHot);
  const hot = useLens((s) => s.hot);
  const [ref, size] = useSize<HTMLDivElement>();
  const rem = useRem();
  // The page opens on the portfolio as one bar, which then breaks into the field, largest block first.
  const [assembled, setAssembled] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const measured = size.width > 0 && size.height > 0;
  useEffect(() => {
    if (!measured || assembled) return;
    const timer = window.setTimeout(() => setAssembled(true), 620);
    return () => clearTimeout(timer);
  }, [measured, assembled]);

  const { rects, tabs } = useMemo(
    () => arrange(book, assembled ? view : 'strip', size.width, size.height, rem),
    [book, view, assembled, size.width, size.height, rem],
  );
  const bounds = { x: 0, y: 0, w: size.width, h: size.height };
  // The range shows for the block under the pointer, or else for the one whose research is open.
  const shown = hot && rects.has(hot) ? hot : picked;
  const hotHolding = shown ? book.bySymbol.get(shown) : undefined;
  const hotRect = shown ? rects.get(shown) : undefined;

  return (
    <div className="field">
      <div className="field__head">
        <Segmented label="Arrange the portfolio by" value={view} onChange={setView}
          options={[{ value: 'security', label: 'Security' }, { value: 'sector', label: 'Sector' }, { value: 'bet', label: 'Bet' }]} />
      </div>
      <div ref={ref} className={cx('field__plot', hotRect && 'field__plot--hot', !assembled && 'field__plot--strip')} onPointerLeave={() => setHot(null)}
        role="group" aria-label="What the account holds, to scale">
        {measured && book.holdings.map((h, i) => (
          <Block key={h.symbol} h={h} r={rects.get(h.symbol)!} rank={i} years={book.years} slow={!assembled || view === 'security'}
            dim={!!focus && h.bet !== focus} on={picked === h.symbol} lit={shown === h.symbol} onPick={onPick} />
        ))}
        {measured && tabs.map((t) => (
          <span key={`${view}/${t.key}`} className="field__tab tiny" style={{ transform: `translate(${t.x}px, ${t.y}px) translateY(-100%)` }}>
            <strong>{t.label}</strong> {share(t.weight)}
          </span>
        ))}
        {assembled && hotHolding && hotRect && hotRect.w > 0 && <Growth key={hotHolding.symbol} h={hotHolding} r={hotRect} bounds={bounds} rem={rem} />}
      </div>
      <div className="field__legend" role="group" aria-label="Bets">
        {book.bets.map((g) => (
          <button key={g.key} type="button" className={cx('betkey', focus === g.label && 'betkey--on', !!focus && focus !== g.label && 'betkey--dim')}
            style={{ '--c': g.color } as CSSProperties} aria-pressed={focus === g.label} onClick={() => toggleFocus(g.label)}
            title={`${g.label}: ${dollars(g.value)}, ${share(g.weight, 1)} of the allocation`}>
            <span className="betkey__dot" />
            <span className="betkey__name truncate">{g.label}</span>
            <span className="betkey__share num">{share(g.weight)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** One security: a flat block, its directly held part brighter than the part inside SPYG. */
const Block = memo(function Block({ h, r, rank, years, slow, dim, on, lit, onPick }: {
  h: Holding;
  r: Rect;
  /** Its place in size order: larger blocks set off first. */
  rank: number;
  years: number;
  /** Assembling, or going back to size order: blocks leave one after another. */
  slow: boolean;
  dim: boolean;
  on: boolean;
  /** Its 2030 range is showing. */
  lit: boolean;
  onPick: (symbol: string) => void;
}) {
  const setHot = useLens((s) => s.setHot);
  const wide = r.w >= r.h;
  const d = h.value > 0 ? h.direct / h.value : 1;
  const directFill = wide ? `scale(${(r.w * d) / 100}, ${r.h / 100})` : `scale(${r.w / 100}, ${(r.h * d) / 100})`;
  const fundFill = wide ? `translate(${r.w * d}px, 0) scale(${(r.w * (1 - d)) / 100}, ${r.h / 100})` : `translate(0, ${r.h * d}px) scale(${r.w / 100}, ${(r.h * (1 - d)) / 100})`;

  // The label's size follows the block's area, which is the same in every arrangement; only whether it fits changes.
  const name = h.security ? h.symbol : h.name;
  const size = Math.min(Math.sqrt(r.w * r.h) / 5, 30, (r.w - 9) / (name.length * 0.66));
  const fits = size >= 9.5 && r.h >= size * 1.25 + 5;
  const small = Math.max(10, size * 0.6);
  const withValue = fits && r.h >= size * 1.25 + small * 1.3 + 9 && r.w >= small * 3.4 + 9;
  const yearly = perYear(h.base, years);
  const withRate = withValue && yearly != null && r.h >= size * 1.25 + small * 2.6 + 12 && r.w >= small * 6.2 + 9;
  const delay = `${Math.min(rank, 70) * (slow ? 11 : 4)}ms`;

  return (
    <button type="button" className={cx('blk', lit && 'blk--hot', dim && 'blk--dim', on && 'blk--on', !h.security && 'blk--other')}
      style={{ transform: `translate(${r.x}px, ${r.y}px)`, width: r.w, height: r.h, '--c': h.color, '--d': delay } as CSSProperties}
      tabIndex={h.position ? 0 : -1} aria-pressed={h.security ? on : undefined}
      aria-label={`${h.symbol.replace('~', '')}, ${h.name}: ${dollars(h.value)}, ${share(h.weight, 1)} of the allocation`}
      onPointerEnter={() => setHot(h.symbol, 'field')} onFocus={() => setHot(h.symbol, 'field')} onBlur={() => setHot(null)}
      onClick={() => h.security && onPick(h.symbol)}>
      <span className="blk__fill blk__fill--direct" style={{ transform: directFill }} />
      <span className="blk__fill blk__fill--fund" style={{ transform: fundFill }} />
      {fits && (
        <span className={cx('blk__label', d < 0.2 && 'blk__label--fund')} style={{ fontSize: size }}>
          <span className="blk__name">{name}</span>
          {withValue && <span className="blk__value num" style={{ fontSize: small }}>{dollars(h.value)}</span>}
          {withRate && <span className="blk__value num" style={{ fontSize: small }}>{rate(yearly!)} a year</span>}
        </span>
      )}
    </button>
  );
});

const px = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });

/**
 * A block's 2030 range, grown out of the block itself: the area that stays solid is the cautious case, the
 * hatching runs out to the hopeful case, and the bright outline is the base target. Areas are dollars, on the
 * same scale as every block around it. One line beside it reads the four amounts out.
 */
function Growth({ h, r, bounds, rem }: { h: Holding; r: Rect; bounds: Rect; rem: number }) {
  const known = h.base != null && h.bear != null && h.bull != null;
  const bear = known ? grown(r, Math.min(h.bear!, h.bull!), bounds) : r, base = known ? grown(r, h.base!, bounds) : r, bull = known ? grown(r, Math.max(h.bear!, h.bull!), bounds) : r;
  const pct = (n: number) => `${Math.max(0, n * 100).toFixed(2)}%`;
  // Each layer starts as the block and moves out (or in) to its own size.
  const from = (to: Rect) => ({ '--dx': `${r.x - to.x}px`, '--dy': `${r.y - to.y}px`, '--sx': to.w > 0 ? r.w / to.w : 1, '--sy': to.h > 0 ? r.h / to.h : 1 }) as CSSProperties;
  const worth = (multiple: number) => dollars(h.value * multiple);
  // The readout sits just above the range (below it at the top of the field), on the side that has room.
  const top = Math.min(bull.y, r.y), bottom = Math.max(bull.y + bull.h, r.y + r.h), left = Math.min(bull.x, r.x), right = Math.max(bull.x + bull.w, r.x + r.w);
  const line = 1.5 * rem;
  const read: CSSProperties = {
    top: top >= line + 2 ? top - line - 2 : bottom + line + 2 <= bounds.h ? bottom + 2 : top + 2,
    ...((left + right) / 2 > bounds.w / 2 ? { right: Math.max(0, bounds.w - right) } : { left: Math.max(0, left) }),
  };
  return (
    <div className={cx('grow', known && h.base! < 1 && 'grow--down')} style={{ '--c': h.color } as CSSProperties} aria-hidden="true">
      {known && (
        <>
          <span className="grow__hatch" style={{
            ...px(bull),
            '--t': pct((r.y - bull.y) / bull.h), '--l': pct((r.x - bull.x) / bull.w),
            '--b': pct((bull.y + bull.h - r.y - r.h) / bull.h), '--r': pct((bull.x + bull.w - r.x - r.w) / bull.w),
          } as CSSProperties} />
          <span className="grow__solid" style={{ ...px(bear), ...from(bear) }} />
        </>
      )}
      <span className="grow__today" style={px(r)} />
      {known && <span className="grow__base" style={{ ...px(base), ...from(base) }} />}
      <span className="grow__read tiny num" style={read}>
        <span><i className="grow__key grow__key--now" /><strong>{h.security ? h.symbol : h.name}</strong> {dollars(h.value)} now</span>
        {known ? (
          <>
            <span><i className="grow__key grow__key--bear" />cautious {worth(Math.min(h.bear!, h.bull!))}</span>
            <span><i className="grow__key grow__key--base" />base {worth(h.base!)}</span>
            <span><i className="grow__key grow__key--bull" />hopeful {worth(Math.max(h.bear!, h.bull!))}</span>
          </>
        ) : h.security ? <span>no 2030 target yet</span> : null}
      </span>
    </div>
  );
}
