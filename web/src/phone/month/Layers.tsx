import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import type { Deposit } from '../../charts/strata.tsx';
import { dollars, plural } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { still, useScrub, type ScrubPoint } from '../gestures.ts';

/** What the thumb is reading: spending by the end of that day (a forecast when the day is still ahead). */
export interface LayerReading {
  day: number;
  spent: number;
  ahead: boolean;
  /** The purchase under the thumb, when it is on one. */
  hot?: Deposit;
  /** Everything bought that day, largest first. */
  that: Deposit[];
}

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const SOIL = 'soil';

/**
 * The month to scale, in the hand: edge to edge, one layer per purchase from the day it landed, the small
 * ones as one soft layer over the top; the line is the budget, the hatching is where the month is headed.
 * A phone is held upright, so the layers arrive by falling: each drops into its place in date order and
 * gives once when it lands (again whenever `dropKey` changes).
 *
 * The thumb reads it by moving across: everything after the day under the thumb dims, so the chart shows
 * the month as it stood that day, and `onRead` reports it (the head's figure is the readout, clear of the
 * thumb). A touch on a layer picks its group; a press and hold asks for more about that purchase or day.
 */
export const Layers = memo(function Layers({ days, today, firstWeekday, deposits, focus, ceiling, expected, forecast, dropKey, dayLabel, onRead, onPick, onHold }: {
  days: number;
  /** The last day with data: today, the month's last day once it's over, 0 before it starts. */
  today: number;
  /** Weekday of the 1st, 0 = Sunday. */
  firstWeekday: number;
  /** In date order. */
  deposits: Deposit[];
  /** Stack the chart around one budget group (its purchases only, under its own budget). */
  focus: string | null;
  /** The budget overhead: the month's, or the focused group's. 0 when there is none. */
  ceiling: number;
  /** What the budget expects by the end of each day, at the usual timing (index 0..days). */
  expected?: number[];
  /** Where spending is headed by the end of each day still ahead (index 0..days). */
  forecast?: number[];
  /** Which month this is; a new one drops its layers in again. */
  dropKey: string;
  dayLabel: (day: number) => string;
  onRead?: (reading: LayerReading | null) => void;
  /** A touch on a purchase gives its group; a touch on nothing gives null. */
  onPick?: (group: string | null) => void;
  onHold?: (at: { day: number; purchase?: Deposit }) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [plot, { width: plotW, height: plotH }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const [settled, setSettled] = useState(false);
  const [read, setRead] = useState<{ day: number; dep: string | null } | null>(null);
  const last = useRef<{ day: number; dep: string | null } | null>(null);

  const g = useMemo(() => {
    const shown = focus ? deposits.filter((d) => d.group === focus) : deposits;
    const total = shown.reduce((n, d) => n + d.amount, 0);
    const ahead = forecast && today < days ? forecast : undefined;
    const usual = expected && expected.length === days + 1 ? expected : undefined;
    const top = Math.max(1, ceiling, total, ahead?.[days] ?? 0, usual?.[days] ?? 0) * 1.17;
    // Thinner than this, a purchase is part of the soft top layer rather than a layer of its own.
    const floor = plotH > 0 ? (top * 0.4375 * rem) / plotH : 0;
    const big = new Array<number>(days + 1).fill(0), small = new Array<number>(days + 1).fill(0);
    const byDay: Deposit[][] = Array.from({ length: days + 1 }, () => []);
    let acc = 0, soilCount = 0, order = 0;
    const boxes = deposits.map((d) => {
      const on = !focus || d.group === focus;
      const day = Math.min(days, Math.max(1, d.day));
      const layer = on && d.amount >= floor;
      // `order` is its turn to fall: only the layers you can see take one.
      const box = { d, layer, from: acc / top, size: layer ? d.amount / top : 0, order: layer ? order++ : order };
      if (on) byDay[day].push(d);
      if (layer) {
        acc += d.amount;
        big[day] += d.amount;
      } else if (on) {
        small[day] += d.amount;
        soilCount += 1;
      }
      return box;
    });
    for (const list of byDay) list.sort((a, b) => b.amount - a.amount);
    for (let d = 1; d <= days; d++) {
      big[d] += big[d - 1];
      small[d] += small[d - 1];
    }
    const x = (d: number) => (d / days) * 100, y = (v: number) => (1 - v / top) * 100;
    // The soft top layer: between the top of the layers and everything spent, day by day.
    const up: string[] = [], down: string[] = [];
    for (let d = 1; d <= days; d++) {
      up.push(`${x(d - 1)}% ${y(big[d] + small[d])}%`, `${x(d)}% ${y(big[d] + small[d])}%`);
      down.unshift(`${x(d)}% ${y(big[d])}%`, `${x(d - 1)}% ${y(big[d])}%`);
    }
    let ghost = '', ghostLine = '';
    if (ahead) {
      const points = [`${x(today)}% ${y(total)}%`];
      const path: string[] = [];
      for (let d = today + 1; d <= days; d++) {
        const v = Math.max(total, ahead[d]);
        points.push(`${x(d - 1)}% ${y(v)}%`, `${x(d)}% ${y(v)}%`);
        path.push(`${d === today + 1 ? 'M' : 'L'}${x(d - 1)},${y(v)} L${x(d)},${y(v)}`);
      }
      points.push(`${x(days)}% ${y(total)}%`);
      ghost = `polygon(${points.join(', ')})`;
      ghostLine = path.join(' ');
    }
    let usualLine = '';
    if (usual) {
      const path: string[] = [];
      for (let d = 1; d <= days; d++) path.push(`${d === 1 ? 'M' : 'L'}${x(d - 1)},${y(usual[d])} L${x(d)},${y(usual[d])}`);
      usualLine = path.join(' ');
    }
    return {
      top, total, boxes, big, small, byDay, soilCount, ghost, ghostLine, usualLine, ahead,
      soil: `polygon(${[...up, ...down].join(', ')})`,
      end: ahead ? Math.max(total, ahead[days]) : undefined,
      // The layers fall one after another, the whole month in under a second.
      beat: Math.min(30, 800 / Math.max(1, order)),
    };
  }, [deposits, focus, ceiling, forecast, expected, today, days, plotH, rem]);

  // What's still to come (the forecast, the bracket) appears once the layers have landed.
  useEffect(() => {
    if (still()) {
      setSettled(true);
      return;
    }
    setSettled(false);
    const timer = window.setTimeout(() => setSettled(true), 1250);
    return () => clearTimeout(timer);
  }, [dropKey]);

  const where = (at: ScrubPoint) => ({
    day: Math.min(days, Math.max(1, Math.ceil(at.fx * days))),
    dep: document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-dep]')?.dataset.dep ?? null,
  });
  const purchase = (dep: string | null) => (dep && dep !== SOIL ? g.boxes.find((b) => b.d.id === dep)?.d : undefined);
  const scrub = useScrub({
    onRead: (at) => {
      const now = where(at);
      root.current?.style.setProperty('--read', at.fx.toFixed(4));
      if (last.current?.day === now.day && last.current.dep === now.dep) return;
      last.current = now;
      setRead(now);
      const ahead = now.day > today;
      onRead?.({
        // A day still ahead has no purchases to point at, whatever lies under the thumb.
        day: now.day, ahead, hot: ahead ? undefined : purchase(now.dep), that: ahead ? [] : g.byDay[now.day],
        spent: ahead ? Math.max(g.total, g.ahead?.[now.day] ?? g.total) : g.big[now.day] + g.small[now.day],
      });
    },
    onEnd: () => {
      last.current = null;
      root.current?.style.removeProperty('--read');
      setRead(null);
      onRead?.(null);
    },
    onTap: (at) => onPick?.(purchase(where(at).dep)?.group || null),
    onHold: (at) => {
      const now = where(at);
      onHold?.({ day: now.day, purchase: purchase(now.dep) });
    },
  });

  const hot = read && read.day <= today ? purchase(read.dep) : undefined;
  const left = ceiling - g.total;
  const showCeiling = ceiling > 0.5;
  const px = (share: number) => share * plotH;
  const play = days ? today / days : 0;
  // How much of a layer that starts on `day` lies before today, in px: its label has to fit there.
  const lit = (day: number) => ((today - Math.max(0, day - 1)) / days) * plotW;
  const soilNow = g.small[Math.max(1, today)] ?? 0;
  const soilColor = focus ? deposits.find((d) => d.group === focus)?.color : undefined;
  const every = plotW > 0 ? Math.max(1, Math.ceil((2 * rem) / (plotW / days))) : 3;
  const marked = [today > 0 && today < days ? today : 0, read?.day ?? 0].filter(Boolean);

  return (
    <div ref={root} className={cx('ph-layers', settled && 'ph-layers--settled', read && 'ph-layers--reading')}
      style={{ '--days': days, '--play': play, '--fall': `${Math.max(120, plotH)}px`, '--beat': `${g.beat.toFixed(1)}ms` } as CSSProperties}
      role="img" aria-label={`Spending so far, ${dollars(g.total)}${showCeiling ? ` of ${dollars(ceiling)}` : ''}, drawn as one layer per purchase`}>
      <div ref={plot} className="ph-layers__plot" {...scrub}>
        {Array.from({ length: days }, (_, i) => (firstWeekday + i) % 7).map((w, i) => (w === 0 || w === 6) && (
          <span key={i} className="ph-layers__weekend" style={{ left: pct(i / days), width: pct(1 / days) }} />
        ))}
        <div key={dropKey} className="ph-layers__stack">
          {g.boxes.map(({ d, layer, from, size, order }) => (
            <div key={d.id} data-dep={d.id}
              className={cx('ph-lay', !layer && 'ph-lay--off', hot?.id === d.id && 'ph-lay--hot', hot && hot.id !== d.id && hot.group !== d.group && 'ph-lay--dim')}
              style={{ left: pct(Math.max(0, d.day - 1) / days), bottom: pct(from), height: pct(size), '--c': d.color, '--i': order } as CSSProperties}>
              {px(size) >= 1.2 * rem && lit(d.day) >= 5.5 * rem && (
                <span className="ph-lay__label" style={{ maxWidth: lit(d.day) - 0.75 * rem }}>
                  <span className="ph-lay__name">{d.label}</span>
                  <span className="num">{dollars(d.amount)}</span>
                </span>
              )}
            </div>
          ))}
          <div data-dep={SOIL} className="ph-layers__soil" style={{ clipPath: g.soil, '--soil': soilColor } as CSSProperties} />
          {today > 0 && g.soilCount > 0 && px(soilNow / g.top) >= 1.2 * rem && lit(1) >= 9 * rem && (
            <span className="ph-layers__soillabel" style={{ bottom: pct((g.big[today] + soilNow / 2) / g.top) }}>
              {plural(g.soilCount, 'small purchase')} <span className="num">{dollars(soilNow)}</span>
            </span>
          )}
        </div>
        <div className="ph-layers__curtain" />
        {g.ghost && (
          <div className="ph-layers__ghost" style={{ clipPath: g.ghost }}>
            <span className="ph-layers__hatch" />
            {showCeiling && <span className="ph-layers__hatch ph-layers__hatch--over" style={{ bottom: pct(ceiling / g.top) }} />}
          </div>
        )}
        <svg className="ph-layers__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {g.usualLine && <path className="ph-layers__usual" d={g.usualLine} />}
          {g.ghostLine && <path className="ph-layers__ahead" d={g.ghostLine} />}
        </svg>
        {showCeiling && (
          <div className="ph-layers__ceiling" style={{ bottom: pct(ceiling / g.top) }}>
            <span className="ph-layers__tag">{focus ? 'Its budget' : 'Budget'} <strong className="num">{dollars(ceiling)}</strong></span>
          </div>
        )}
        {g.end != null && (
          <span className={cx('ph-layers__tag ph-layers__tag--end', showCeiling && g.end > ceiling + 0.5 && 'warn')} style={{ bottom: pct(g.end / g.top) }}>
            Headed for <strong className="num">{dollars(g.end)}</strong>
          </span>
        )}
        {today > 0 && today < days && <div className="ph-layers__now" />}
        {showCeiling && today > 0 && Math.abs(left) > 0.5 && (
          <div className={cx('ph-layers__gap', left < 0 && 'ph-layers__gap--over', play > 0.9 && 'ph-layers__gap--flip')}
            style={{ bottom: pct(Math.min(g.total, ceiling) / g.top), height: pct(Math.abs(left) / g.top) }} />
        )}
        {read && (
          <div className="ph-layers__cursor">
            <span className={cx('ph-layers__flag label', read.day > days * 0.72 && 'ph-layers__flag--left')}>{dayLabel(read.day)}</span>
          </div>
        )}
      </div>
      <div className="ph-layers__days" aria-hidden="true">
        {Array.from({ length: days }, (_, i) => i + 1).map((d) => {
          const w = (firstWeekday + d - 1) % 7;
          const special = marked.includes(d);
          const shown = special || ((d - 1) % every === 0 && marked.every((s) => Math.abs(s - d) >= every));
          return (
            <span key={d} className={cx('ph-layers__day', (w === 0 || w === 6) && 'ph-layers__day--rest', d === today && today < days && 'ph-layers__day--today', d === read?.day && 'ph-layers__day--read')}>
              {shown ? d : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
});
