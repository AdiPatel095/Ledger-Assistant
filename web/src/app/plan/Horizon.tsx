import { scaleLinear } from '@ledger/scale';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from '@ledger/view';
import { compact } from '../../ui/format.ts';
import { cx, Icon, Segmented, useRem, useSize } from '../../ui/kit.tsx';
import { LAYERS } from './model.ts';
import { keepPointer, useMotion } from './motion.ts';
import type { LayerId } from './view.ts';

/** One future, as the chart draws it: an amount per column for each layer. */
export interface Picture {
  /** Changes when it's another future (a different scenario): the change then crosses the chart as a wave. */
  key: string;
  name: string;
  /** Invested, retirement, cash, property (the order of `LAYERS`): stacked up from zero. */
  assets: number[][];
  /** Debt, then spending the plan can't fund: stacked down from zero. */
  below: number[][];
  /** The independence number. */
  need: number[];
  /** The column where independence is reached; -1 when it never is. */
  independent: number;
  /** The first and last column with unfunded spending. */
  short?: [number, number];
}

export interface Column { label: string; year: number }

/** Something that happens in a column (a life event), marked under the years. */
export interface Mark {
  id: string;
  index: number;
  icon: string;
  title: string;
  /** How many marks before it share its column: it sits that much to the right of them. */
  nth: number;
  onPress?: () => void;
  /** With this, the mark can be dragged to another column to try it there. */
  onDrag?: (index: number) => void;
}

/** A choice of how many years to show: columns 0 to `to`. */
export interface Preset { id: string; label: string; to: number }

const MIN = 5;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const f2 = (n: number): string => n.toFixed(2);
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** How far layer `k` of a column is up when the column is `r` of the way: its layers rise one after another. */
const lift = (r: number, k: number): number => smooth(clamp(r * 1.9 - 0.3 * k, 0, 1));

/**
 * The plan through the years, to scale. Each column is where things stand at the end of that year: the
 * four kinds of asset as layers (hatched, because none of it has happened), debt and unfunded spending
 * hanging below zero, and the independence number as the line overhead.
 *
 * With one picture, the years are built up to the playhead: drag it (or press anywhere and drag) and time
 * runs forward or back, the layers of each year rising as it reaches them. With two pictures, a divider
 * takes the playhead's place: one future on each side of it, and both outlines all the way across.
 *
 * The scale is linear and fits the years in the window; the strip underneath is the whole plan on a log
 * scale, and its window is how the years shown are chosen.
 */
export function Horizon({ columns, pictures, head, onHead, outline, saved, hot, onHot, retire, marks, presets, initial, onWindow, caption, label, legend, actions }: {
  columns: Column[];
  pictures: Picture[];
  /** The column the playhead is on (one picture), or the column the divider cuts through (two). */
  head: number;
  onHead: (head: number) => void;
  /** Another future's total, laid over as a line while its name is under the pointer. */
  outline?: { name: string; totals: number[] };
  /** What the saved plan would have, while a change is being tried. */
  saved?: number[];
  hot?: LayerId | null;
  onHot?: (layer: LayerId | null) => void;
  /** The retirement year's column. With `onDrag`, its flag can be dragged to try another year. */
  retire?: { index: number; label: string; onDrag?: (index: number) => void };
  marks?: Mark[];
  presets: Preset[];
  initial: string;
  /** Reports the last and the first column the window shows. */
  onWindow?: (end: number, start: number) => void;
  /** What the tag beside the pointer says about a column. */
  caption: (index: number) => ReactNode;
  label: string;
  legend?: ReactNode;
  actions?: ReactNode;
}) {
  const M = columns.length;
  const split = pictures.length > 1;
  const motion = useMotion();
  const [plot, { width: W }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const clip = useId().replace(/:/g, '');
  const [view, setView] = useState<{ preset: string | null; custom: [number, number] }>({ preset: initial, custom: [0, M] });
  const [brushing, setBrushing] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const grab = useRef<'head' | 'retire' | null>(null);
  const carried = useRef<{ id: string; at: number; moved: boolean } | null>(null);
  const tag = useRef<HTMLDivElement>(null);
  const seen = useRef<string[]>([]);

  // The years in the window: a preset's, or wherever the strip's window was dragged to.
  const want = useMemo<[number, number]>(() => {
    const least = Math.min(MIN, M);
    if (!view.preset) {
      const from = clamp(view.custom[0], 0, M - least);
      return [from, clamp(view.custom[1], from + least, M)];
    }
    return [0, clamp(presets.find((p) => p.id === view.preset)?.to ?? M, least, M)];
  }, [view, presets, M]);
  const end = clamp(Math.ceil(want[1]) - 1, 0, M - 1), start = clamp(Math.round(want[0]), 0, end);
  useEffect(() => {
    onWindow?.(end, start);
    // Only when the window's first or last column changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end, start]);

  // The scale fits what the window holds, with room over the top; below zero gets a lane when there's debt.
  const domain = useMemo<[number, number]>(() => {
    let top = 0, low = 0;
    const from = Math.max(0, Math.floor(want[0])), to = end;
    for (const p of pictures) {
      for (let i = from; i <= to; i++) {
        let total = 0, under = 0;
        for (const layer of p.assets) total += layer[i] ?? 0;
        for (const layer of p.below) under += layer[i] ?? 0;
        top = Math.max(top, total, p.need[i] ?? 0);
        low = Math.max(low, under);
      }
    }
    for (const extra of [outline?.totals, saved]) {
      if (extra) for (let i = from; i <= to; i++) top = Math.max(top, extra[i] ?? 0);
    }
    top = Math.max(top, 1) * 1.16;
    return [top, low > 0.5 ? -Math.max(low * 1.4, top * 0.05) : 0];
  }, [pictures, outline, saved, want, end]);

  // Where everything is headed. A different future crosses the chart as a wave, left to right.
  const origin = Math.max(0, Math.floor(want[0]));
  motion.aim('win', want, { snap: brushing, tau: 150 });
  motion.aim('dom', domain, { tau: 170, eps: domain[0] * 1e-4 });
  pictures.forEach((p, pi) => {
    const wave = seen.current[pi] !== undefined && seen.current[pi] !== p.key ? 14 : 0;
    const aim = { tau: wave ? 150 : 80, wave, origin, eps: domain[0] * 2e-4 };
    p.assets.forEach((values, k) => motion.aim(`a${pi}.${k}`, values, { ...aim, from: 0 }));
    p.below.forEach((values, k) => motion.aim(`b${pi}.${k}`, values, { ...aim, from: 0 }));
    motion.aim(`n${pi}`, p.need, aim);
  });
  useEffect(() => {
    seen.current = pictures.map((p) => p.key);
  });
  const built = useMemo(() => columns.map((_, i) => (split || i <= head ? 1 : 0)), [columns, head, split]);
  motion.aim('rise', built, { tau: 170, from: 0, wave: split ? 16 : 0, origin });
  const headAt = useMemo(() => [split ? head + 0.5 : head + 1], [head, split]);
  motion.aim('head', headAt, { tau: 65 });
  const retireAt = useMemo(() => [retire?.index ?? -1], [retire?.index]);
  motion.aim('retire', retireAt, { tau: 65 });

  // This frame's geometry.
  const [a, b] = motion.get('win');
  const [top, bottom] = motion.get('dom');
  const span = Math.max(1e-6, b - a), range = Math.max(1e-6, top - bottom);
  const X = (i: number): number => ((i - a) / span) * 100;
  const Y = (v: number): number => ((top - v) / range) * 100;
  const colW = W / span;
  const i0 = Math.max(0, Math.floor(a) - 1), i1 = Math.min(M - 1, Math.ceil(b));
  const count = Math.max(0, i1 - i0 + 1);
  const risen = motion.get('rise');
  const hx = motion.get('head')[0] ?? 0;
  const at = clamp(head, 0, M - 1);

  /** The area between two stepped edges, from offset `n0` to `n1`. */
  const band = (lower: Float64Array, upper: Float64Array, n0: number, n1: number): string => {
    if (n1 < n0) return 'polygon(0 0)';
    const pts: string[] = [];
    for (let n = n0; n <= n1; n++) {
      const y = f2(Y(upper[n]));
      pts.push(`${f2(X(i0 + n))}% ${y}%`, `${f2(X(i0 + n + 1))}% ${y}%`);
    }
    for (let n = n1; n >= n0; n--) {
      const y = f2(Y(lower[n]));
      pts.push(`${f2(X(i0 + n + 1))}% ${y}%`, `${f2(X(i0 + n))}% ${y}%`);
    }
    return `polygon(${pts.join(',')})`;
  };
  /** A stepped line through the columns in view. `values` is indexed by column, or with `local` by offset into the view. */
  const steps = (values: ArrayLike<number>, local = false): string => {
    let d = '';
    for (let n = 0; n < count; n++) {
      const y = f2(Y(values[local ? n : i0 + n] ?? 0));
      d += `${n ? 'L' : 'M'}${f2(X(i0 + n))},${y}L${f2(X(i0 + n + 1))},${y}`;
    }
    return d;
  };

  const shapes = pictures.map((p, pi) => {
    const base = new Float64Array(count), full = new Float64Array(count), under = new Float64Array(count);
    const layers: string[] = [], now: string[] = [], below: string[] = [], edges: Float64Array[] = [];
    const hatched = Math.max(0, 1 - i0); // the first column that is a forecast ("now" is solid)
    p.assets.forEach((_, k) => {
      const values = motion.get(`a${pi}.${k}`);
      const upper = new Float64Array(count);
      for (let n = 0; n < count; n++) {
        const v = values[i0 + n] ?? 0;
        upper[n] = base[n] + v * lift(risen[i0 + n] ?? 1, k);
        full[n] += v;
      }
      layers.push(band(base, upper, hatched, count - 1));
      now.push(i0 === 0 ? band(base, upper, 0, 0) : 'polygon(0 0)');
      base.set(upper);
      edges.push(upper);
    });
    p.below.forEach((_, k) => {
      const values = motion.get(`b${pi}.${k}`);
      const lower = new Float64Array(count);
      for (let n = 0; n < count; n++) lower[n] = under[n] - (values[i0 + n] ?? 0) * lift(risen[i0 + n] ?? 1, 0);
      below.push(band(lower, under, 0, count - 1));
      under.set(lower);
    });
    return { layers, now, below, edges, top: steps(base, true), ahead: steps(full, true), need: steps(motion.get(`n${pi}`)) };
  });

  const ticks = scaleLinear().domain([bottom, top]).ticks(5).filter((t) => Y(t) > 4 && Y(t) < 97);
  const step = [1, 2, 5, 10, 20, 25, 50].find((s) => s * colW >= 3.4 * rem) ?? 50;
  const first = Math.max(0, Math.floor(a)), last = Math.min(M - 1, Math.ceil(b) - 1);
  const visible: number[] = [];
  for (let i = first; i <= last; i++) visible.push(i);
  const near = (i: number, j: number): boolean => Math.abs(i - j) * colW < 3.4 * rem;
  const labelled = (i: number): boolean =>
    i === at || (!near(i, at) && (i === 0 ? true : columns[i].year % step === 0 && !(first === 0 && near(i, 0))));

  // What the playhead (or each side of the divider) reads, at the levels it reads them.
  const totalAt = (p: Picture, i: number): number => p.assets.reduce((n, layer) => n + (layer[i] ?? 0), 0);
  const levelAt = (pi: number): number => shapes[pi]?.edges[shapes[pi].edges.length - 1]?.[at - i0] ?? 0;
  const flip = X(hx) > 78;
  // The divider has been slid off one side, so the whole chart is one future: nothing is read at it.
  const away = split && (head < first || head > last);

  function indexAt(clientX: number): number {
    const box = plot.current?.getBoundingClientRect();
    if (!box || !box.width) return at;
    return clamp(Math.floor(a + ((clientX - box.left) / box.width) * span), 0, M - 1);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const i = indexAt(e.clientX);
    if (grab.current === 'head') {
      if (i !== head) onHead(i);
      return;
    }
    if (grab.current) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left, y = e.clientY - box.top;
    if (tag.current) {
      const w = tag.current.offsetWidth, h = tag.current.offsetHeight;
      tag.current.style.transform = `translate(${Math.max(0, x + 16 + w > box.width ? x - 16 - w : x + 16)}px, ${clamp(y - h - 12, 0, box.height - h)}px)`;
    }
    if (i !== hover) setHover(i);
    if (onHot && !split) {
      // Which layer of this column the pointer is on.
      const value = top - (y / box.height) * range;
      const edges = shapes[0]?.edges ?? [];
      const k = value < 0 ? -1 : edges.findIndex((edge) => value <= (edge[i - i0] ?? 0));
      const layer = value < 0 ? null : k >= 0 ? LAYERS[k].id : null;
      if (layer !== (hot ?? null)) onHot(layer);
    }
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    keepPointer(e.currentTarget, e.pointerId);
    grab.current = 'head';
    setScrubbing(true);
    setHover(null);
    onHead(indexAt(e.clientX));
  }
  function up() {
    grab.current = null;
    setScrubbing(false);
  }
  function leave() {
    setHover(null);
    if (hot) onHot?.(null);
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const next = e.key === 'ArrowLeft' ? at - 1 : e.key === 'ArrowRight' ? at + 1 : e.key === 'Home' ? first : e.key === 'End' ? last : undefined;
    if (next === undefined) return;
    e.preventDefault();
    onHead(clamp(next, 0, M - 1));
  }

  const rx = motion.get('retire')[0] ?? -1;
  const dragRetire = retire?.onDrag;
  const lines = (
    <svg className="pl-hz__lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <clipPath id={`${clip}l`}><rect x={-1e4} y={-1e4} width={1e4 + X(hx)} height={2e4} /></clipPath>
        <clipPath id={`${clip}r`}><rect x={X(hx)} y={-1e4} width={2e4} height={2e4} /></clipPath>
      </defs>
      {saved && <path className="pl-hz__saved" d={steps(saved)} />}
      {split ? (
        <>
          <path className="pl-hz__top" d={shapes[0].top} />
          <path className="pl-hz__top pl-hz__top--other" d={shapes[1].top} />
          <g clipPath={`url(#${clip}l)`}><path className="pl-hz__need" d={shapes[0].need} /></g>
          <g clipPath={`url(#${clip}r)`}><path className="pl-hz__need" d={shapes[1].need} /></g>
        </>
      ) : (
        <>
          <path className="pl-hz__ahead" d={shapes[0].ahead} />
          <path className="pl-hz__need pl-hz__need--ahead" d={shapes[0].need} />
          <g clipPath={`url(#${clip}l)`}>
            <path className="pl-hz__top" d={shapes[0].top} />
            <path className="pl-hz__need" d={shapes[0].need} />
          </g>
        </>
      )}
      {outline && <path className="pl-hz__ghost" d={steps(outline.totals)} />}
    </svg>
  );

  return (
    <div className={cx('pl-hz', split && 'pl-hz--split', scrubbing && 'pl-hz--scrub')}>
      <div className="pl-hz__bar">
        {legend}
        <span className="spacer" />
        {actions}
        <Segmented label="Years shown" value={view.preset ?? ''} options={presets.map((p) => ({ value: p.id, label: p.label }))}
          onChange={(id) => setView((v) => ({ ...v, preset: id }))} />
      </div>

      <div className="pl-hz__ticks" aria-hidden="true">
        {ticks.map((t) => <At key={t} y={Y(t)}><span className="pl-hz__tick">{compact(t)}</span></At>)}
      </div>

      <div ref={plot} className="pl-hz__plot" role="slider" tabIndex={0} aria-label={label} aria-orientation="horizontal"
        aria-valuemin={0} aria-valuemax={M - 1} aria-valuenow={at} aria-valuetext={columns[at]?.label}
        onPointerMove={move} onPointerDown={down} onPointerUp={up} onPointerCancel={up} onPointerLeave={leave} onKeyDown={keys}>
        {ticks.map((t) => <At key={t} y={Y(t)}><span className="pl-hz__grid" /></At>)}
        {shapes.map((s, pi) => (
          <div key={pi} className="pl-hz__pic" style={split ? { clipPath: pi === 0 ? `inset(0 ${f2(100 - X(hx))}% 0 0)` : `inset(0 0 0 ${f2(X(hx))}%)` } : undefined}>
            {LAYERS.map((l, k) => (
              <div key={l.id} className={cx('pl-hz__layer', hot === l.id && 'pl-hz__layer--hot', !!hot && hot !== l.id && 'pl-hz__layer--dim')} style={{ '--c': l.color, clipPath: s.layers[k] } as CSSProperties} />
            ))}
            {LAYERS.map((l, k) => (
              <div key={l.id} className={cx('pl-hz__now', !!hot && hot !== l.id && 'pl-hz__layer--dim')} style={{ '--c': l.color, clipPath: s.now[k] } as CSSProperties} />
            ))}
            <div className={cx('pl-hz__layer pl-hz__layer--debt', hot === 'debt' && 'pl-hz__layer--hot', !!hot && hot !== 'debt' && 'pl-hz__layer--dim')} style={{ clipPath: s.below[0] }} />
            <div className={cx('pl-hz__layer pl-hz__layer--short', hot === 'short' && 'pl-hz__layer--hot', !!hot && hot !== 'short' && 'pl-hz__layer--dim')} style={{ clipPath: s.below[1] }} />
          </div>
        ))}
        <At y={Y(0)}><span className="pl-hz__zero" /></At>
        {lines}
        {!split && Y(motion.get('n0')[first] ?? 0) < 86 && (
          <At x={Math.max(0, X(first))} y={Y(motion.get('n0')[first] ?? 0)}><span className="pl-hz__needname label">Independence number</span></At>
        )}

        {hover != null && !scrubbing && <At x={X(hover)}><span className="pl-hz__col" style={{ transform: `scaleX(${1 / span})` }} /></At>}

        {pictures.map((p, pi) => {
          const reached = split ? (pi === 0 ? p.independent <= head : p.independent >= head) : p.independent <= head;
          return p.independent >= 0 && X(p.independent) > -2 && X(p.independent) < 100 && (
            <At key={`fi${pi}`} x={X(p.independent)} y={Y(motion.get(`n${pi}`)[p.independent] ?? 0)}>
              <span className={cx('pl-hz__flag', reached && 'pl-hz__flag--on', X(p.independent) > 80 && 'pl-hz__flag--flip')}><span className="pl-hz__flagchip">Independent {columns[p.independent].year}</span></span>
            </At>
          );
        })}
        {pictures.map((p, pi) => {
          const from = p.short?.[0];
          const reached = from !== undefined && (split ? (pi === 0 ? from <= head : (p.short?.[1] ?? from) >= head) : from <= head);
          return from !== undefined && X(from) > -2 && X(from) < 100 && (
            <At key={`sh${pi}`} x={X(from)} y={Y(0)}>
              <span className={cx('pl-hz__flag pl-hz__flag--short', reached && 'pl-hz__flag--on', X(from) > 80 && 'pl-hz__flag--flip')}><span className="pl-hz__flagchip">Runs short {columns[from].year}</span></span>
            </At>
          );
        })}

        {retire && retire.index > 0 && X(rx) >= 0 && X(rx) <= 100 && (
          <At x={X(rx)}>
            <div className="pl-hz__retire">
              {dragRetire ? (
                <button type="button" className="pl-hz__retirechip pl-hz__retirechip--drag" title="Drag to try another retirement year"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    keepPointer(e.currentTarget, e.pointerId);
                    grab.current = 'retire';
                  }}
                  onPointerMove={(e) => {
                    if (grab.current !== 'retire') return;
                    e.stopPropagation();
                    const i = clamp(indexAt(e.clientX), 1, M - 1);
                    if (i !== retire.index) dragRetire(i);
                  }}
                  onPointerUp={(e) => { e.stopPropagation(); grab.current = null; }}
                  onPointerCancel={() => { grab.current = null; }}
                  onKeyDown={(e) => {
                    const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                    if (!by) return;
                    e.preventDefault();
                    e.stopPropagation();
                    dragRetire(clamp(retire.index + by, 1, M - 1));
                  }}>
                  <Icon name="drag_indicator" />{retire.label}
                </button>
              ) : <span className="pl-hz__retirechip">{retire.label}</span>}
            </div>
          </At>
        )}

        {!away && <At x={X(hx)} className="pl-hz__at--head">
          <div className={cx('pl-hz__head', split && 'pl-hz__head--split')}>
            {split ? (
              <>
                <span className="pl-hz__side pl-hz__side--a truncate">{pictures[0].name}</span>
                <span className="pl-hz__side pl-hz__side--b truncate">{pictures[1].name}</span>
                <span className="pl-hz__grip"><Icon name="drag_indicator" /></span>
              </>
            ) : <span className={cx('pl-hz__chip', flip && 'pl-hz__chip--flip')}><Icon name="drag_indicator" />{columns[at]?.label}</span>}
          </div>
        </At>}
        {away ? null : split ? (
          <>
            <At x={X(hx)} y={Y(levelAt(0))} className="pl-hz__at--head">
              <span className="pl-hz__read pl-hz__read--flip"><strong className="figure num">{compact(totalAt(pictures[0], at))}</strong><span className="tiny">owned</span></span>
            </At>
            <At x={X(hx)} y={Y(levelAt(1))} className="pl-hz__at--head">
              <span className="pl-hz__read"><strong className="figure num">{compact(totalAt(pictures[1], at))}</strong><span className="tiny">owned</span></span>
            </At>
          </>
        ) : (
          <At x={X(hx)} y={Y(levelAt(0))} className="pl-hz__at--head">
            <span className={cx('pl-hz__read', flip && 'pl-hz__read--flip')}>
              <strong className="figure num">{compact(totalAt(pictures[0], at))}</strong>
              <span className="tiny">you'd own</span>
            </span>
          </At>
        )}

        <div ref={tag} className="pl-hz__tag" style={{ visibility: hover != null && !scrubbing ? 'visible' : 'hidden' }}>
          {hover != null && caption(hover)}
        </div>
      </div>
      <span />

      <span />
      <div className="pl-hz__years" aria-hidden="true">
        {pictures.map((p, pi) => p.short && (
          <At key={pi} x={X(p.short[0])}><span className="pl-hz__shortbar" style={{ transform: `scaleX(${(p.short[1] - p.short[0] + 1) / span})` }} /></At>
        ))}
        {visible.map((i) => {
          if (!labelled(i)) return null;
          // A label at either end of the plot leans inward instead of being cut off.
          const edge = X(i + 0.5) < 2.5 ? 'from' : X(i + 0.5) > 97.5 ? 'to' : undefined;
          return (
            <At key={i} x={edge === 'from' ? Math.max(0, X(i)) : edge === 'to' ? Math.min(100, X(i + 1)) : X(i + 0.5)}>
              <span className={cx('pl-hz__year', i === at && !away && 'pl-hz__year--head', edge && `pl-hz__year--${edge}`)}>{columns[i].label}</span>
            </At>
          );
        })}
      </div>
      <span />

      <span />
      <div className="pl-hz__marks">
        {marks?.map((m) => {
          const drag = m.onDrag;
          return m.index >= first && m.index <= last && (
            <At key={m.id} x={X(m.index + 0.5)}>
              <button type="button" className={cx('pl-hz__mark', drag && 'pl-hz__mark--drag')} title={m.title} aria-label={m.title}
                style={{ '--nth': m.nth } as CSSProperties}
                onPointerDown={(e) => {
                  if (!drag || e.button !== 0) return;
                  keepPointer(e.currentTarget, e.pointerId);
                  carried.current = { id: m.id, at: m.index, moved: false };
                }}
                onPointerMove={(e) => {
                  const c = carried.current;
                  if (!drag || !c || c.id !== m.id) return;
                  const i = clamp(indexAt(e.clientX), 1, M - 1);
                  if (i === c.at) return;
                  c.at = i;
                  c.moved = true;
                  drag(i);
                }}
                onPointerCancel={() => { carried.current = null; }}
                onClick={() => {
                  // A press opens it; letting go after a drag doesn't.
                  const moved = carried.current?.id === m.id && carried.current.moved;
                  carried.current = null;
                  if (!moved) m.onPress?.();
                }}
                onKeyDown={(e) => {
                  const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
                  if (!by || !drag) return;
                  e.preventDefault();
                  drag(clamp(m.index + by, 1, M - 1));
                }}>
                <Icon name={m.icon} />
              </button>
            </At>
          );
        })}
      </div>
      <span />

      <span className="pl-strip__what" aria-hidden="true">all years, log scale</span>
      <Strip columns={columns} pictures={pictures} win={want} width={W}
        onWin={(next, held) => {
          setBrushing(held);
          setView({ preset: null, custom: next });
        }} />
      <span />
    </div>
  );
}

/**
 * Carries something to a place on the plot: a see-through sheet the size of the plot, moved by a share of
 * its own size. Only its transform changes from frame to frame, so nothing is laid out again.
 */
function At({ x = 0, y = 0, className, children }: { x?: number; y?: number; className?: string; children?: ReactNode }) {
  return <span className={cx('pl-hz__at', className)} style={{ transform: `translate(${f2(x)}%, ${f2(y)}%)` }}>{children}</span>;
}

const FLOOR = 1000;

/**
 * The whole plan in a strip: net worth on a log scale, so a hundred years of compounding still has a shape.
 * The lit part is the window the chart above shows; drag it, or its edges, to choose the years.
 */
function Strip({ columns, pictures, win, width, onWin }: {
  columns: Column[];
  pictures: Picture[];
  win: [number, number];
  width: number;
  /** `held` is true while the pointer still has hold of it. */
  onWin: (win: [number, number], held: boolean) => void;
}) {
  const M = columns.length;
  const hold = useRef<{ kind: 'from' | 'to' | 'pan'; off: number; width: number } | null>(null);
  const [a, b] = win;
  const least = Math.min(MIN, M);

  const outlines = useMemo(() => {
    const worth = pictures.map((p) => columns.map((_, i) =>
      p.assets.reduce((n, layer) => n + (layer[i] ?? 0), 0) - p.below.reduce((n, layer) => n + (layer[i] ?? 0), 0)));
    const most = Math.max(FLOOR * 10, ...worth.flat());
    const height = (v: number): number => (v <= FLOOR ? 0.05 : 0.05 + 0.95 * (Math.log10(v / FLOOR) / Math.log10(most / FLOOR)));
    return worth.map((values) => {
      const pts = ['0% 100%'];
      values.forEach((v, i) => {
        const y = f2((1 - height(v)) * 100);
        pts.push(`${f2((i / M) * 100)}% ${y}%`, `${f2(((i + 1) / M) * 100)}% ${y}%`);
      });
      pts.push('100% 100%');
      return `polygon(${pts.join(',')})`;
    });
  }, [pictures, columns, M]);

  const every = M > 130 ? 20 : M > 45 ? 10 : 5;
  const at = (e: PointerEvent<HTMLDivElement>): number => {
    const box = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - box.left) / box.width) * M;
  };
  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const x = at(e), reach = (12 / Math.max(1, width)) * M;
    keepPointer(e.currentTarget, e.pointerId);
    if (Math.abs(x - b) <= reach) hold.current = { kind: 'to', off: 0, width: b - a };
    else if (Math.abs(x - a) <= reach && a > 0.01) hold.current = { kind: 'from', off: 0, width: b - a };
    else if (x >= a && x <= b) hold.current = { kind: 'pan', off: x - a, width: b - a };
    else {
      // Pressed outside the window: it comes to the pointer.
      const w = b - a, from = clamp(x - w / 2, 0, M - w);
      hold.current = { kind: 'pan', off: x - from, width: w };
      onWin([from, from + w], true);
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const h = hold.current;
    if (!h) return;
    const x = at(e);
    if (h.kind === 'from') onWin([clamp(x, 0, b - least), b], true);
    else if (h.kind === 'to') onWin([a, clamp(x, a + least, M)], true);
    else {
      const from = clamp(x - h.off, 0, M - h.width);
      onWin([from, from + h.width], true);
    }
  }
  function up() {
    if (!hold.current) return;
    hold.current = null;
    // Settle on whole years.
    const from = Math.round(a);
    onWin([from, Math.max(from + least, Math.round(b))], false);
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const w = b - a;
    let next: [number, number] | undefined;
    if (e.key === 'ArrowLeft') next = [Math.max(0, a - 1), Math.max(0, a - 1) + w];
    else if (e.key === 'ArrowRight') next = [Math.min(M - w, a + 1), Math.min(M - w, a + 1) + w];
    else if (e.key === 'ArrowUp' || e.key === '+' || e.key === '=') next = [a, Math.min(M, b + 2)];
    else if (e.key === 'ArrowDown' || e.key === '-') next = [a, Math.max(a + least, b - 2)];
    if (!next) return;
    e.preventDefault();
    onWin(next, false);
  }

  const edge = (i: number): CSSProperties => ({ transform: `translateX(${f2((i / M) * 100)}%)` });
  return (
    <div className="pl-strip">
      <div className="pl-strip__plot" role="group" tabIndex={0}
        aria-label={`Years shown: ${columns[Math.round(a)]?.label ?? ''} to ${columns[clamp(Math.round(b) - 1, 0, M - 1)]?.label ?? ''}. Arrow keys move the window; up and down widen and narrow it.`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}>
        {outlines.map((shape, pi) => <span key={pi} className={cx('pl-strip__shape', pi > 0 && 'pl-strip__shape--other')} style={{ clipPath: shape }} />)}
        {pictures.map((p, pi) => p.short && (
          <span key={pi} className="pl-strip__at" style={edge(p.short[0])}>
            <span className="pl-strip__short" style={{ transform: `scaleX(${(p.short[1] - p.short[0] + 1) / M})` }} />
          </span>
        ))}
        <span className="pl-strip__lit" style={{ clipPath: `inset(0 ${f2((1 - b / M) * 100)}% 0 ${f2((a / M) * 100)}%)` }} />
        <span className="pl-strip__at" style={edge(a)}><span className="pl-strip__edge" /></span>
        <span className="pl-strip__at" style={edge(b)}><span className="pl-strip__edge" /></span>
      </div>
      <div className="pl-strip__years" aria-hidden="true">
        {columns.map((c, i) => i > 0 && c.year % every === 0 && (
          <span key={i} style={{ left: `${((i + 0.5) / M) * 100}%` }}>{c.year}</span>
        ))}
      </div>
    </div>
  );
}
