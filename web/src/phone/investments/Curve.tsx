import { memo, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { entryLabel, entryValue, perYear, rate } from '../../app/investments/model.ts';
import type { InvestmentReport } from '../../core/index.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;
/** A share price as it's read on a small screen: cents until it's in the thousands. */
export const price = (n: number): string => (Math.abs(n) >= 1000 ? dollars(n) : money(n));

/** What the thumb is reading: a price, and the yearly return it would buy to the 2030 base target. */
export interface PriceReading {
  price: number;
  yearly: number | undefined;
}

/**
 * What a price buys. Across is the price paid for a share (each doubling the same distance, so the prices
 * near today's have room); up is the yearly return that price would earn to the 2030 base target, so the
 * line falls as the price rises. The two rules are the returns worth buying
 * for (15% and 20% a year): where the line crosses them are the buy-below prices. Today's price stands on
 * it as a solid post (it's real); the 2030 range lies along the bottom as hatching (it's a forecast) with
 * the base target marked on it.
 *
 * The thumb reads it by moving across: `onRead` reports the price under it and what it buys (the head's
 * figure is the readout).
 */
export const Curve = memo(function Curve({ report, today, years, color, onRead }: {
  report: InvestmentReport;
  /** Today's price. */
  today: number;
  /** Years left to the end of the target date. */
  years: number;
  /** The bet's color: today's post is drawn in it. */
  color: string;
  onRead: (reading: PriceReading | null) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState<number | null>(null);
  const target = entryValue(report)!;
  const base = report.baseTarget;
  const weighted = report.entryBasis === 'weighted';
  const lo = Math.min(report.bearTarget ?? target, report.bullTarget ?? target), hi = Math.max(report.bearTarget ?? target, report.bullTarget ?? target);
  const buy15 = weighted && report.targetStatus === 'standing' ? undefined : report.buyAt15;
  const buy20 = weighted && report.targetStatus === 'standing' ? undefined : report.buyAt20;

  const g = useMemo(() => {
    const near = Math.min(today, buy20 != null && buy20 > 0 ? buy20 : today);
    // Keep the prices around today's legible when the bear case is close to zero.
    const lowCase = weighted ? Math.max(lo, near / 4) : lo;
    const lowestPrice = Math.min(near, lowCase > 0 ? lowCase : near);
    const x0 = lowestPrice * 0.45, x1 = Math.max(today, hi, buy15 ?? today) * 1.1;
    const yearly = (p: number) => perYear(target / p, years) ?? 0;
    const top = Math.max(0.24, yearly(x0)) + 0.03, bottom = Math.min(-0.03, yearly(x1) - 0.03);
    const x = (p: number) => Math.log(p / x0) / Math.log(x1 / x0), y = (r: number) => (top - r) / (top - bottom);
    const points: string[] = [];
    for (let i = 0; i <= 64; i++) {
      const p = x0 * Math.pow(x1 / x0, i / 64);
      points.push(`${i ? 'L' : 'M'}${(x(p) * 100).toFixed(2)},${(y(yearly(p)) * 100).toFixed(2)}`);
    }
    return { x0, x1, x, y, yearly, line: points.join(' ') };
  }, [today, target, lo, hi, buy15, buy20, years, weighted]);

  const scrub = useScrub({
    onRead: ({ fx }) => {
      // Whole cents below a hundred dollars, whole dollars above.
      const raw = g.x0 * Math.pow(g.x1 / g.x0, fx);
      const p = raw >= 100 ? Math.round(raw) : Math.max(0.01, Math.round(raw * 100) / 100);
      root.current?.style.setProperty('--read', g.x(p).toFixed(4));
      setRead(p);
      onRead({ price: p, yearly: perYear(target / p, years) });
    },
    onEnd: () => {
      setRead(null);
      onRead(null);
    },
  });

  const now = g.yearly(today);
  const label = entryLabel(report.entryBasis);
  const showBase = weighted && base != null && Math.abs(base - target) >= 0.03 * target && base !== target;
  const at = read ?? today, atYearly = g.yearly(at);
  const marks = [{ value: buy20, label: 'buys 20%' }, { value: buy15, label: 'buys 15%' }].filter((m): m is { value: number; label: string } => m.value != null);
  return (
    <div ref={root} className={cx('ph-curve', weighted && 'ph-curve--weighted', read !== null && 'ph-curve--reading')} style={{ '--c': color } as CSSProperties} {...scrub}
      role="img" aria-label={`What a price buys: today's ${money(today)} earns ${rate(now, 1)} a year to the ${label} ${weighted ? 'value' : 'target'} of ${money(target)}${showBase ? `, base ${money(base)}` : ''}`}>
      {[0.2, 0.15, 0].map((r) => (
        <span key={r} className={cx('ph-curve__rule', r === 0 && 'ph-curve__rule--zero')} style={{ top: pct(g.y(r)) }}>
          <span className="ph-curve__ruletext">{r === 0 ? 'no gain' : `${r * 100}% a year`}</span>
        </span>
      ))}
      {/* The 2030 range, along the bottom. */}
      <span className="ph-curve__range" style={{ left: pct(g.x(lo)), width: `calc(${pct(g.x(hi))} - ${pct(g.x(lo))})` }} />
      {showBase && <span className="ph-curve__case" style={{ left: pct(g.x(base)) }}>
        <span className={cx('ph-curve__tag tiny', g.x(base) > 0.78 && 'ph-curve__tag--left')}>base {price(base)}</span>
      </span>}
      <span className={cx('ph-curve__base', target < today && 'ph-curve__base--down')} style={{ left: pct(g.x(target)) }}>
        <span className={cx('ph-curve__tag', g.x(target) > 0.62 && 'ph-curve__tag--left')}>{label} <strong className="num">{price(target)}</strong></span>
      </span>
      {/* The prices that buy 15% and 20% a year: where the line crosses the rules. */}
      {marks.map((m) => (
        <span key={m.label} className={cx('ph-curve__buy', weighted && m.value === buy20 && 'ph-curve__buy--earlier')}
          style={{ left: pct(g.x(m.value)), top: pct(g.y(g.yearly(m.value))) }}>
          <span className="ph-curve__buytext num">{price(m.value)}</span>
        </span>
      ))}
      <span className="ph-curve__today" style={{ left: pct(g.x(today)), top: pct(g.y(now)) }}>
        <span className={cx('ph-curve__tag', g.x(today) > 0.27 && 'ph-curve__tag--left')}>today <strong className="num">{price(today)}</strong></span>
      </span>
      <svg className="ph-curve__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path className="ph-curve__line" d={g.line} />
      </svg>
      <span className="ph-curve__dot" style={{ left: pct(g.x(at)), top: pct(g.y(atYearly)) }} />
      {read !== null && (
        <div className="ph-curve__cursor">
          <span className={cx('ph-curve__flag label', g.x(read) > 0.66 && 'ph-curve__flag--left')}>{price(read)}</span>
        </div>
      )}
    </div>
  );
});
