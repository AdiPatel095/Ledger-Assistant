import { type CSSProperties } from '@ledger/view';
import { cx } from '../../ui/kit.tsx';

/** A price worth marking on the scale, such as what to pay for 15% a year. */
export interface ScaleMark {
  value: number;
  label: string;
}

/**
 * Today against 2030 on one scale drawn from zero: the solid bar is today (a share price, or what you hold),
 * the hatching under it runs from the cautious case to the hopeful one, the bright mark is the base target,
 * and thin ticks carry the entry prices. Everything is labelled where it sits, so there is no axis to read.
 * It draws itself whenever `id` changes: the bar first, then the range growing out of today's line.
 */
export function Scale({ id, today, todayWord, bear, base, bull, baseNote, weighted, weights, marks = [], format, large, quiet }: {
  id: string;
  today: number;
  /** What the solid bar is: "today", "held now". */
  todayWord: string;
  bear?: number;
  base?: number;
  bull?: number;
  /** Said after the base figure: "+25% a year". */
  baseNote?: string;
  weighted?: number;
  weights?: { bear: number; base: number; bull: number };
  marks?: ScaleMark[];
  format: (n: number) => string;
  large?: boolean;
  /** Leave out the line that says there is no target (when the page says why next to it). */
  quiet?: boolean;
}) {
  const known = bear != null && base != null && bull != null;
  const target = weighted ?? base;
  const lo = known ? Math.min(bear, bull) : 0, hi = known ? Math.max(bear, bull) : 0;
  const top = Math.max(today, hi, ...marks.map((m) => m.value), 1e-9) * 1.04;
  const at = (v: number) => Math.min(100, Math.max(0, (v / top) * 100));
  const pct = (v: number) => `${at(v).toFixed(3)}%`;
  // The range first shows as a sliver at today's line (or its nearer end), then opens both ways.
  const t = known && hi > lo ? Math.min(1, Math.max(0, (today - lo) / (hi - lo))) : 0;
  // A label sits after its tick, or before it when the tick is near the right edge.
  const side = (v: number, turn = 62) => (at(v) > turn ? 'before' : 'after');

  return (
    <div key={id} className={cx('scale', large && 'scale--large', !known && 'scale--bare', weighted != null && 'scale--weighted')}>
      {marks.length > 0 && (
        <div className="scale__marks" style={{ '--rows': marks.length } as CSSProperties}>
          {marks.map((m, i) => (
            <span key={m.label} className={cx('scale__mark', `scale__mark--${side(m.value)}`)} style={{ left: pct(m.value), '--row': i, '--i': i } as CSSProperties}>
              <span className="scale__marktext small num"><strong>{format(m.value)}</strong> {m.label}</span>
            </span>
          ))}
        </div>
      )}
      <div className="scale__lanes">
        <span className="scale__now" style={{ width: pct(today) }} />
        <span className={cx('scale__nowtext num', at(today) > 70 && 'scale__nowtext--in')} style={at(today) > 70 ? { right: `${(100 - at(today)).toFixed(3)}%` } : { left: pct(today) }}>
          <strong>{format(today)}</strong> {todayWord}
        </span>
        {known && (
          <>
            <span className="scale__range" style={{ left: pct(lo), width: `${(at(hi) - at(lo)).toFixed(3)}%`, '--l': `${(t * 100).toFixed(2)}%`, '--r': `${((1 - t) * 100).toFixed(2)}%` } as CSSProperties} />
            {weighted != null && <span className="scale__base-case" style={{ left: pct(base) }} />}
            <span className={cx('scale__base', target! < today && 'scale__base--down')} style={{ left: pct(target!) }} />
          </>
        )}
        <span className="scale__today" style={{ left: pct(today) }} />
        {marks.map((m, i) => <span key={m.label} className="scale__tick" style={{ left: pct(m.value), '--i': i } as CSSProperties} />)}
      </div>
      {known ? (
        <div className="scale__cases">
          <span className={cx('scale__case small num', `scale__case--${at(lo) < 16 ? 'after' : 'before'}`)} style={{ left: pct(lo) }}>cautious <strong>{format(lo)}</strong>{weights && ` ${weights.bear}%`}</span>
          <span className={cx('scale__case small num', `scale__case--${at(hi) > 80 ? 'before' : 'after'}`)} style={{ left: pct(hi) }}>hopeful <strong>{format(hi)}</strong>{weights && ` ${weights.bull}%`}</span>
          {weighted != null && <span className="scale__case scale__case--secondary small num" style={{ left: `clamp(3rem, ${pct(base)}, calc(100% - 3rem))` }}>
            base <strong>{format(base)}</strong>
          </span>}
          <span className={cx('scale__case scale__case--base num', target! < today && 'scale__case--down')} style={{ left: `clamp(7rem, ${pct(target!)}, calc(100% - 7rem))` }}>
            {weighted == null ? 'base' : 'weighted'} <strong>{format(target!)}</strong>{baseNote ? `, ${baseNote}` : ''}
          </span>
        </div>
      ) : quiet ? null : (
        <p className="scale__none small muted">No 2030 target yet.</p>
      )}
    </div>
  );
}
