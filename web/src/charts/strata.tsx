import { scaleLinear } from '@ledger/scale';
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { compact, dollars, money, plural } from '../ui/format.ts';
import { cx, useRem, useSize } from '../ui/kit.tsx';
import './strata.css.js';

/** One purchase that added to the month's spending. */
export interface Deposit {
  id: string;
  /** Its budget group ('' when it has none). */
  group: string;
  color: string;
  /** The day of the month it landed. */
  day: number;
  amount: number;
  label: string;
  detail?: string;
}

/** What the pointer is reading: spending by the end of that day (a forecast when the day is still ahead). */
export interface Reading { day: number; spent: number; ahead: boolean }

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const SOIL = 'soil';

/**
 * The month, to scale. Every purchase big enough to see is a layer that starts on its day and stays, so
 * the top edge is what's been spent so far. Purchases too small to be a layer of their own lie over the
 * top as one soft layer, the topsoil, which thickens as they add up. The line overhead is the budget; the
 * gap under it is what's left; hatching is where the month is headed. Time sweeps across the month when
 * the chart appears and whenever `sweepKey` changes.
 *
 * `focus` re-stacks the chart around one budget group (its purchases only, under that group's budget).
 */
export const Strata = memo(function Strata({ days, today, firstWeekday, deposits, focus, ceiling, expected, forecast, sweepKey, dayLabel, onRead, onPick }: {
  days: number;
  /** The last day with data: today, the month's last day once it's over, 0 before it starts. */
  today: number;
  /** Weekday of the 1st, 0 = Sunday. */
  firstWeekday: number;
  /** In date order. */
  deposits: Deposit[];
  focus: string | null;
  /** The budget overhead: the month's, or the focused group's. 0 when there is none. */
  ceiling: number;
  /** What the budget (the month's, or the focused group's) expects by the end of each day, at the usual timing (index 0..days). */
  expected?: number[];
  /** Where spending (the month's, or the focused group's) is headed by the end of each day still ahead (index 0..days). */
  forecast?: number[];
  /** Which month this is; a new one plays the sweep again. */
  sweepKey: string;
  dayLabel: (day: number) => string;
  onRead?: (reading: Reading | null) => void;
  onPick?: (group: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const [plot, { width: plotW, height: plotH }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const [settled, setSettled] = useState(false);
  const played = useRef<string | null>(null);
  const [hover, setHover] = useState<{ day: number; dep: string | null } | null>(null);

  const g = useMemo(() => {
    const shown = focus ? deposits.filter((d) => d.group === focus) : deposits;
    const total = shown.reduce((n, d) => n + d.amount, 0);
    const ahead = forecast && today < days ? forecast : undefined;
    const usual = expected && expected.length === days + 1 ? expected : undefined;
    const top = Math.max(1, ceiling, total, ahead?.[days] ?? 0, usual?.[days] ?? 0) * 1.16;
    // Thinner than this, a purchase is topsoil rather than a layer.
    const floor = plotH > 0 ? (top * 0.5 * rem) / plotH : 0;
    const big = new Array<number>(days + 1).fill(0), small = new Array<number>(days + 1).fill(0);
    const soilByDay: Deposit[][] = Array.from({ length: days + 1 }, () => []);
    let acc = 0, soilCount = 0;
    const boxes = deposits.map((d) => {
      const on = !focus || d.group === focus;
      const day = Math.min(days, Math.max(1, d.day));
      const layer = on && d.amount >= floor;
      const box = { d, layer, from: acc / top, size: layer ? d.amount / top : 0 };
      if (layer) {
        acc += d.amount;
        big[day] += d.amount;
      } else if (on) {
        small[day] += d.amount;
        soilByDay[day].push(d);
        soilCount += 1;
      }
      return box;
    });
    for (let d = 1; d <= days; d++) {
      big[d] += big[d - 1];
      small[d] += small[d - 1];
    }
    const x = (d: number) => (d / days) * 100, y = (v: number) => (1 - v / top) * 100;
    // The topsoil: between the top of the layers and everything spent, day by day.
    const up: string[] = [], down: string[] = [];
    for (let d = 1; d <= days; d++) {
      up.push(`${x(d - 1)}% ${y(big[d] + small[d])}%`, `${x(d)}% ${y(big[d] + small[d])}%`);
      down.unshift(`${x(d)}% ${y(big[d])}%`, `${x(d - 1)}% ${y(big[d])}%`);
    }
    const soil = `polygon(${[...up, ...down].join(', ')})`;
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
      top, total, boxes, big, small, soil, soilByDay, soilCount, ghost, ghostLine, usualLine, ahead,
      end: ahead ? Math.max(total, ahead[days]) : undefined,
      ticks: scaleLinear().domain([0, top]).ticks(4).filter((t) => t > 0 && t < top * 0.97),
    };
  }, [deposits, focus, ceiling, forecast, expected, today, days, plotH, rem]);

  // Time sweeps from the 1st to today; layers light up as it passes.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const target = days ? today / days : 0;
    if (played.current === sweepKey || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.style.setProperty('--play', String(target));
      played.current = sweepKey;
      setSettled(true);
      return;
    }
    setSettled(false);
    let frame = 0;
    const began = performance.now(), duration = played.current === null ? 1500 : 900;
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / duration);
      el.style.setProperty('--play', String(target * (1 - Math.pow(1 - t, 3))));
      if (t < 1) frame = requestAnimationFrame(step);
      else {
        played.current = sweepKey;
        setSettled(true);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [today, days, sweepKey]);

  function move(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left, py = e.clientY - box.top;
    if (px < 0 || px > box.width) return;
    const day = Math.min(days, Math.max(1, Math.ceil((px / box.width) * days)));
    const dep = (e.target as HTMLElement).closest<HTMLElement>('[data-dep]')?.dataset.dep ?? null;
    if (cursor.current) cursor.current.style.transform = `translateX(${px}px)`;
    if (tag.current) {
      const w = tag.current.offsetWidth, h = tag.current.offsetHeight;
      const left = px + 16 + w > box.width ? px - 16 - w : px + 16;
      tag.current.style.transform = `translate(${Math.max(0, left)}px, ${Math.min(box.height - h, Math.max(0, py - h - 12))}px)`;
    }
    if (hover?.day !== day || hover.dep !== dep) {
      setHover({ day, dep });
      const ahead = day > today;
      onRead?.({ day, spent: ahead ? Math.max(g.total, g.ahead?.[day] ?? g.total) : g.big[day] + g.small[day], ahead });
    }
  }
  function leave() {
    setHover(null);
    onRead?.(null);
  }

  const hot = hover?.dep && hover.dep !== SOIL ? g.boxes.find((b) => b.d.id === hover.dep)?.d : undefined;
  const overSoil = hover?.dep === SOIL;
  const left = ceiling - g.total;
  const showCeiling = ceiling > 0.5;
  const px = (share: number) => share * plotH;
  // The two labels in the right margin keep clear of each other.
  const gap = 2.9 * rem;
  const ceilingAt = px(ceiling / g.top);
  let endAt = g.end != null ? px(g.end / g.top) : 0;
  if (g.end != null && showCeiling && Math.abs(endAt - ceilingAt) < gap) endAt = g.end >= ceiling ? ceilingAt + gap : ceilingAt - gap;
  const everyNth = plotW > 0 ? Math.max(1, Math.ceil((1.7 * rem) / (plotW / days))) : 1;
  const play = days ? today / days : 0;
  // How much of a layer that starts on `day` lies before the playhead, in px: its label has to fit there.
  const lit = (day: number) => ((today - Math.max(0, day - 1)) / days) * plotW;
  const soilNow = g.small[Math.max(1, today)] ?? 0;
  const soilColor = focus ? deposits.find((d) => d.group === focus)?.color : undefined;

  return (
    <div ref={root} className={cx('strata', settled && 'strata--settled', focus && 'strata--focus')} style={{ '--days': days } as CSSProperties}
      role="img" aria-label={`Spending so far, ${dollars(g.total)}${showCeiling ? ` of ${dollars(ceiling)}` : ''}, drawn as one layer per purchase`}>
      <div className="strata__ticks" aria-hidden="true">
        {g.ticks.map((t) => <span key={t} className="strata__tick" style={{ bottom: pct(t / g.top) }}>{compact(t)}</span>)}
      </div>
      <div ref={plot} className="strata__plot" onPointerMove={move} onPointerLeave={leave}>
        {Array.from({ length: days }, (_, i) => (firstWeekday + i) % 7).map((w, i) => (w === 0 || w === 6) && (
          <span key={i} className="strata__weekend" style={{ left: pct(i / days), width: pct(1 / days) }} />
        ))}
        {g.ticks.map((t) => <span key={t} className="strata__grid" style={{ bottom: pct(t / g.top) }} />)}
        {g.boxes.map(({ d, layer, from, size }) => (
          <div key={d.id} data-dep={d.id}
            className={cx('dep', !layer && 'dep--off', hot?.id === d.id && 'dep--hot', (hot && hot.id !== d.id && hot.group !== d.group || overSoil) && 'dep--dim')}
            style={{ left: pct(Math.max(0, d.day - 1) / days), bottom: pct(from), height: pct(size), '--c': d.color } as CSSProperties}
            onClick={() => d.group && onPick?.(d.group)}>
            {px(size) >= 1.2 * rem && lit(d.day) >= 6 * rem && (
              <span className="dep__label" style={{ maxWidth: lit(d.day) - rem }}>
                <span className="dep__name">{d.label}</span>
                <span className="num">{dollars(d.amount)}</span>
              </span>
            )}
          </div>
        ))}
        <div data-dep={SOIL} className={cx('strata__soil', overSoil && 'strata__soil--hot', hot && 'strata__soil--dim')}
          style={{ clipPath: g.soil, '--soil': soilColor } as CSSProperties} />
        <div className="strata__curtain" />
        {g.ghost && (
          <div className="strata__ghost" style={{ clipPath: g.ghost }}>
            <span className="strata__hatch" />
            {showCeiling && <span className="strata__hatch strata__hatch--over" style={{ bottom: pct(ceiling / g.top) }} />}
          </div>
        )}
        <svg className="strata__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {g.usualLine && <path className="strata__usual" d={g.usualLine} />}
          {g.ghostLine && <path className="strata__ahead" d={g.ghostLine} />}
        </svg>
        {today > 0 && g.soilCount > 0 && px(soilNow / g.top) >= 1.2 * rem && (
          <span className={cx('strata__soillabel', play > 0.86 && 'strata__soillabel--in')} style={{ bottom: pct((g.big[today] + soilNow / 2) / g.top) }}>
            {plural(g.soilCount, 'small purchase')} <span className="num">{dollars(soilNow)}</span>
          </span>
        )}
        {showCeiling && <div className="strata__ceiling" style={{ bottom: pct(ceiling / g.top) }} />}
        {today > 0 && today < days && <div className="strata__playhead"><span className="strata__flag label">Today</span></div>}
        {showCeiling && today > 0 && (
          <div className={cx('strata__gap', left < 0 && 'strata__gap--over', play > 0.86 && 'strata__gap--flip')}
            style={{ bottom: pct(Math.min(g.total, ceiling) / g.top), height: pct(Math.abs(left) / g.top) }}>
            <span className="strata__gaplabel figure">{dollars(Math.abs(left))} {left < 0 ? 'over' : today < days ? 'left' : 'under'}</span>
          </div>
        )}
        <div ref={cursor} className="strata__cursor" hidden={!hover} />
        <div ref={tag} className="strata__tag" style={{ visibility: hover ? 'visible' : 'hidden' }}>
          {hover && (hot ? (
            <>
              <span className="strata__tagline">
                <span className="strata__swatch" style={{ background: hot.color }} />
                <strong className="truncate">{hot.label}</strong>
                <span className="num">{money(hot.amount)}</span>
              </span>
              <span className="tiny">{[hot.detail, dayLabel(hot.day)].filter(Boolean).join(', ')}</span>
            </>
          ) : overSoil ? (
            <>
              <strong>Small purchases</strong>
              <span className="tiny num">{dollars(g.small[Math.min(hover.day, Math.max(1, today))])} by {dayLabel(Math.min(hover.day, Math.max(1, today)))}</span>
              {g.soilByDay[hover.day].slice(0, 6).map((d) => (
                <span key={d.id} className="strata__tagline tiny">
                  <span className="strata__swatch" style={{ background: d.color }} />
                  <span className="truncate">{d.label}</span>
                  <span className="num">{money(d.amount)}</span>
                </span>
              ))}
              {g.soilByDay[hover.day].length > 6 && <span className="tiny">and {g.soilByDay[hover.day].length - 6} more that day</span>}
            </>
          ) : (
            <>
              <strong>{dayLabel(hover.day)}</strong>
              <span className="tiny num">
                {hover.day > today
                  ? g.ahead ? `Likely ${dollars(Math.max(g.total, g.ahead[hover.day]))} spent by then` : 'Still ahead'
                  : `${dollars(g.big[hover.day] + g.small[hover.day])} spent by then`}
              </span>
            </>
          ))}
        </div>
      </div>
      <div className="strata__margin" aria-hidden="true">
        {showCeiling && (
          <span className="strata__note" style={{ bottom: ceilingAt }}>
            <span className="label">{focus ? 'Its budget' : 'Budget'}</span>
            <span className="figure num">{dollars(ceiling)}</span>
          </span>
        )}
        {g.end != null && (
          <span className={cx('strata__note strata__note--ahead', showCeiling && g.end > ceiling + 0.5 && 'warn')} style={{ bottom: endAt }}>
            <span className="label">Headed for</span>
            <span className="figure num">{dollars(g.end)}</span>
          </span>
        )}
      </div>
      <div className="strata__days" aria-hidden="true">
        {Array.from({ length: days }, (_, i) => i + 1).map((d) => {
          const w = (firstWeekday + d - 1) % 7;
          const shown = d === today || d === hover?.day || (d - 1) % everyNth === 0;
          return (
            <span key={d} className={cx('strata__day', (w === 0 || w === 6) && 'strata__day--rest', d === today && today < days && 'strata__day--today', d === hover?.day && 'strata__day--read')}>
              {shown ? d : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
});
