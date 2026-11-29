import { scaleLinear } from '@ledger/scale';
import { area, curveMonotoneX, line } from '@ledger/shape';
import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import { compact, dollars } from '../../ui/format.ts';
import { cx, Icon, useRem, useSize } from '../../ui/kit.tsx';
import { keepPointer, useMotion } from '../plan/motion.ts';
import type { LeftOut, StreamLayer, StreamModel } from './model.ts';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
/** Where the part that leaves ends up: all the way under the line. */
const SUNK = [1];


/**
 * Income as a stream through the years, to scale. From the line up is what's kept: a ribbon for each
 * salary (and its bonus), then RSU vests on top of take-home. From the line down is what leaves before it
 * reaches the bank: the 401k and HSA, then taxes. A source joins the stream the year it starts and runs
 * out the year it ends. All of it is hatched, because all of it is a forecast.
 *
 * The stream arrives whole, then the part that leaves sinks under the line while what's kept rises over it.
 * A ribbon can be lifted up out of the stream to try the plan without that source; a press opens it.
 */
export function Stream({ model, counted, hot, onHot, at, onAt, out, onOpen, onToggle }: {
  model: StreamModel;
  /** What the dashed line stands for ("Take-home with Baseline's income +10%"), when the scenario changes income. */
  counted: string | undefined;
  /** The source the pointer is on (its id), or 'pretax' / 'taxes'; here or in the list under the stage. */
  hot: string | null;
  onHot: (id: string | null) => void;
  /** The year the pointer reads, as an index. */
  at: number | null;
  onAt: (index: number | null) => void;
  out: LeftOut[];
  onOpen: (sourceId: string) => void;
  /** Tries a source out of the plan, or back in it. */
  onToggle: (sourceId: string) => void;
}) {
  const rem = useRem();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const motion = useMotion();
  const [plotRef, { width: W, height: H }] = useSize<HTMLDivElement>();
  const lift = useRef<{ id: string; from: number; dy: number; moved: boolean } | null>(null);
  const [lifted, setLifted] = useState<{ id: string; dy: number } | null>(null);

  const N = model.years.length;
  const layers = useMemo(() => [...model.kept, ...model.leaves], [model]);
  const dom = useMemo(() => [model.most.kept, model.most.leaves], [model.most.kept, model.most.leaves]);

  // Every amount eases to where it's headed, a year after the year before it, so a change runs down the stream.
  for (const l of layers) motion.aim(`v:${l.id}`, l.values, { tau: 150, from: 0, wave: 16 });
  if (model.adjusted) motion.aim('adj', model.adjusted, { tau: 150, from: 0, wave: 16 });
  motion.aim('dom', dom, { tau: 170 });
  motion.aim('sink', SUNK, { tau: 230, from: 0, wave: 900, origin: -1 });

  // The plot's points: the left edge, the middle of each year, the right edge.
  const points = useMemo(() => Array.from({ length: N + 2 }, (_, j) => j), [N]);
  const knot = (j: number): number => clamp(j - 1, 0, N - 1);
  const X = (j: number): number => (j === 0 ? 0 : j === N + 1 ? W : ((j - 0.5) / N) * W);

  // One dollar scale for both sides of the line. While the part that leaves is still on top, the line is at the bottom.
  const sink = motion.get('sink')[0] ?? 1;
  const [mostKept = 1, mostLeaves = 1] = motion.get('dom');
  const below = mostLeaves * 1.07, extent = mostKept * 1.1 + below;
  const Y = (v: number): number => H * (1 - (sink * below + v) / extent);

  const drawn = W > 0 && H > 0;
  const shapes = new Map<string, string>();
  let bankLine = '', countedLine = '';
  if (drawn) {
    const shape = (lo: ArrayLike<number>, hi: ArrayLike<number>): string =>
      area<number>().x(X).y0((j) => Y(lo[knot(j)]!)).y1((j) => Y(hi[knot(j)]!)).curve(curveMonotoneX)(points) ?? '';
    const edge = (top: ArrayLike<number>): string => line<number>().x(X).y((j) => Y(top[knot(j)]!)).curve(curveMonotoneX)(points) ?? '';
    let low: number[] = new Array<number>(N).fill(0), bank = low;
    for (const l of model.kept) {
      const v = motion.get(`v:${l.id}`);
      const high = low.map((n, i) => n + (v[i] ?? 0));
      shapes.set(l.id, shape(low, high));
      low = high;
      if (l.kind !== 'rsu') bank = high;
    }
    bankLine = edge(bank);
    if (model.adjusted) {
      const adj = motion.get('adj');
      countedLine = edge(Array.from({ length: N }, (_, i) => adj[i] ?? 0));
    }
    // What leaves: on top of the stream when it arrives, under the line once it has sunk.
    const pretax = motion.get('v:pretax'), taxes = motion.get('v:taxes');
    const base = low.map((top, i) => (1 - sink) * top - sink * ((pretax[i] ?? 0) + (taxes[i] ?? 0)));
    const mid = base.map((n, i) => n + (taxes[i] ?? 0));
    shapes.set('taxes', shape(base, mid));
    shapes.set('pretax', shape(mid, mid.map((n, i) => n + (pretax[i] ?? 0))));
  }

  // Where things rest once everything has arrived: the scale's marks and the names on the ribbons.
  const rest = useMemo(() => {
    const [k, l] = dom as [number, number];
    const b = l * 1.07, e = k * 1.1 + b;
    const y = (v: number): number => H * (1 - (b + v) / e);
    const px = H / e;
    // The scale's marks keep clear of the two captions at the ends of the gutter.
    const ticks = {
      kept: k * px > 3.5 * rem ? scaleLinear().domain([0, k]).ticks(3).filter((t) => t > 0 && t <= k && y(t) > 1.75 * rem) : [],
      leaves: l * px > 3 * rem ? scaleLinear().domain([0, l]).ticks(2).filter((t) => t > 0 && t <= l && y(-t) < H - 2.75 * rem) : [],
    };
    // A ribbon carries its name where it stays thick enough along the name's whole length.
    const names: { id: string; key: string; kind: StreamLayer['kind']; text: string; x: number; y: number }[] = [];
    if (W > 0 && H > 0) {
      const step = W / N;
      const place = (layer: StreamLayer, lows: number[], sign: 1 | -1) => {
        const width = (layer.label.length * 0.45 + 1.2) * rem, half = Math.ceil(width / 2 / step);
        let best = -1, room = 0;
        for (let i = half; i < N - half; i++) {
          let thin = Infinity;
          for (let n = i - half; n <= i + half; n++) thin = Math.min(thin, layer.values[n]!);
          if (thin > room) {
            room = thin;
            best = i;
          }
        }
        if (best < 0 || room * px < 1.5 * rem) return;
        names.push({ id: layer.id, key: layer.sourceId ?? layer.id, kind: layer.kind, text: layer.label, x: ((best + 0.5) / N) * W, y: y(sign * (lows[best]! + layer.values[best]! / 2)) });
      };
      for (const [stack, sign] of [[model.kept, 1], [model.leaves, -1]] as const) {
        let low = new Array<number>(N).fill(0);
        for (const layer of stack) {
          place(layer, low, sign);
          low = low.map((v, i) => v + layer.values[i]!);
        }
      }
    }
    const every = [1, 2, 5, 10, 20].find((n) => (W / Math.max(1, N)) * n >= 3.1 * rem) ?? 20;
    // The dashed line is named at its highest year.
    let peak = 0;
    if (model.adjusted) for (let i = 1; i < N; i++) if (model.adjusted[i]! > model.adjusted[peak]!) peak = i;
    const countedAt = model.adjusted ? { x: (peak + 0.5) / N, y: y(model.adjusted[peak]!) } : undefined;
    return { y, ticks, names, every, countedAt };
  }, [model, dom, W, H, N, rem]);

  const read = (e: PointerEvent<HTMLDivElement>) => {
    if (lift.current?.moved) return;
    const box = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--py', String(Math.round(e.clientY - box.top)));
    const i = clamp(Math.floor(((e.clientX - box.left) / box.width) * N), 0, N - 1);
    if (i !== at) onAt(i);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    onAt(clamp((at ?? -1) + by, 0, N - 1));
  };

  // Lifting a ribbon: it follows the pointer up, and let go past a little way it's out of the plan.
  const reach = 2.75 * rem;
  const putDown = (sourceId: string) => {
    const l = lift.current;
    if (!l?.moved || l.id !== sourceId) return;
    l.moved = false;
    setLifted(null);
    if (l.dy < -reach) onToggle(sourceId);
    // The press that ends the lift is told apart by `lift`, which is cleared once that press has had its turn.
    window.setTimeout(() => { if (lift.current === l) lift.current = null; }, 0);
  };
  const grip = (sourceId: string) => ({
    onPointerDown: (e: PointerEvent<SVGGElement>) => {
      if (e.button !== 0) return;
      keepPointer(e.currentTarget, e.pointerId);
      lift.current = { id: sourceId, from: e.clientY, dy: 0, moved: false };
    },
    onPointerMove: (e: PointerEvent<SVGGElement>) => {
      const l = lift.current;
      if (!l || l.id !== sourceId || (e.buttons & 1) === 0) return;
      // A press that wobbles a little is still a press.
      if (!l.moved && Math.abs(e.clientY - l.from) < 6) return;
      if (!l.moved) {
        l.moved = true;
        onAt(null);
      }
      l.dy = Math.min(0, e.clientY - l.from);
      setLifted({ id: sourceId, dy: l.dy });
    },
    onPointerUp: () => putDown(sourceId),
    onPointerCancel: () => putDown(sourceId),
    onLostPointerCapture: () => putDown(sourceId),
    onClick: () => {
      // A press opens the source; letting go after lifting it doesn't.
      const carried = lift.current?.id === sourceId && lift.current.dy !== 0;
      lift.current = null;
      if (!carried) onOpen(sourceId);
    },
    onPointerEnter: () => onHot(sourceId),
    onPointerLeave: () => onHot(null),
  });

  const reading = at !== null && !lifted ? model.years[at] : undefined;
  const beyond = lifted !== null && lifted.dy < -reach;
  const liftedName = lifted ? model.runs.find((r) => r.source.id === lifted.id)?.source.name : undefined;

  return (
    <div className={cx('inc-stream', lifted && 'inc-stream--lifting')} role="group" aria-label={`Income from ${model.first} to ${model.first + N - 1}, to scale`}>
      <div className="inc-gutter" aria-hidden="true">
        <span className="label inc-gutter__cap" style={{ top: 0 }}>Kept</span>
        {rest.ticks.kept.map((t) => <span key={`k${t}`} className="inc-tick" style={{ top: rest.y(t) }}>{compact(t)}</span>)}
        {rest.ticks.leaves.map((t) => <span key={`l${t}`} className="inc-tick" style={{ top: rest.y(-t) }}>{compact(t)}</span>)}
        <span className="label inc-gutter__cap" style={{ bottom: 0 }}>Leaves first</span>
      </div>

      <div className="inc-plot" ref={plotRef} tabIndex={0} onPointerMove={read} onPointerLeave={() => onAt(null)} onKeyDown={keys} onBlur={() => onAt(null)}
        aria-label="The year the readout is on. Arrow keys move it through the years.">
        {rest.ticks.kept.map((t) => <span key={`k${t}`} className="inc-rule" style={{ top: rest.y(t) }} />)}
        {rest.ticks.leaves.map((t) => <span key={`l${t}`} className="inc-rule" style={{ top: rest.y(-t) }} />)}
        {drawn && (
          <svg className="inc-svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
            <defs>
              {layers.map((l) => (
                <g key={l.id}>
                  <path id={`${uid}s${l.id}`} d={shapes.get(l.id) ?? ''} />
                  <pattern id={`${uid}h${l.id}`} patternUnits="userSpaceOnUse" width="8" height="8" patternTransform="rotate(-45)">
                    <line x1="0" y1="1" x2="8" y2="1" strokeWidth="2" style={{ stroke: l.color }} />
                  </pattern>
                </g>
              ))}
            </defs>
            {/* What leaves is drawn first, so on its way down it passes behind what's kept. */}
            {[...model.leaves, ...model.kept].map((l) => {
              const key = l.sourceId ?? l.id;
              const up = lifted?.id === key;
              return (
                <g key={l.id} className={cx('inc-rib', `inc-rib--${l.kind}`, l.sourceId && 'inc-rib--source', hot === key && 'inc-rib--hot', hot !== null && hot !== key && 'inc-rib--dim', up && 'inc-rib--up')}
                  style={{ '--c': l.color, transform: up ? `translateY(${lifted.dy.toFixed(1)}px)` : undefined } as CSSProperties}
                  {...(l.sourceId ? grip(l.sourceId) : { onPointerEnter: () => onHot(l.id), onPointerLeave: () => onHot(null) })}>
                  <use href={`#${uid}s${l.id}`} className="inc-rib__ground" />
                  <use href={`#${uid}s${l.id}`} className="inc-rib__tint" />
                  <use href={`#${uid}s${l.id}`} className="inc-rib__hatch" fill="none" />
                  {/* The hatching is laid in once the ribbons have landed: a pattern fill repainted on every
                      frame of their flight costs Safari's engine (and so the iPhone and Mac apps) most of the frame. */}
                  {!motion.moving && <use href={`#${uid}s${l.id}`} className="inc-rib__fill" fill={`url(#${uid}h${l.id})`} />}
                </g>
              );
            })}
            <path className="inc-line inc-line--bank" d={bankLine} />
            {countedLine && <path className="inc-line inc-line--counted" d={countedLine} />}
            <line className="inc-zero" x1="0" x2={W} y1={Y(0)} y2={Y(0)} />
          </svg>
        )}

        {rest.names.map((n) => (
          <span key={n.id} className={cx('inc-name tiny', `inc-name--${n.kind}`, hot === n.key && 'inc-name--hot', hot !== null && hot !== n.key && 'inc-name--dim')} style={{ left: n.x, top: n.y }}>{n.text}</span>
        ))}
        {model.retire !== undefined && (
          <span className="inc-retire" style={{ left: pct(model.retire / N) }}>
            <span className="inc-retire__chip tiny num">Retired from {model.first + model.retire}</span>
          </span>
        )}
        {counted && rest.countedAt && drawn && (
          <span className={cx('inc-counted tiny', rest.countedAt.x < 0.3 && 'inc-counted--right')} style={{ left: pct(rest.countedAt.x), top: rest.countedAt.y }}>{counted}</span>
        )}

        {out.length > 0 && (
          <div className="inc-outs">
            <span className="label">Left out</span>
            {out.map((o) => (
              <button key={o.id} type="button" className={cx('inc-out', o.trying && 'inc-out--trying')} onClick={() => onToggle(o.id)}
                title={`${o.name} is left out of the plan${o.trying ? ', as a try' : ''}. Press to try the plan with it.`}>
                <Icon name="south" />
                <span className="truncate">{o.name}</span>
              </button>
            ))}
          </div>
        )}
        {lifted && liftedName && (
          <span className={cx('inc-lift small', beyond && 'inc-lift--go')}>
            <Icon name={beyond ? 'north' : 'drag_pan'} />
            {beyond ? `Let go to try the plan without ${liftedName}` : `Lift ${liftedName} higher to take it out`}
          </span>
        )}

        {reading && at !== null && (
          <>
            <span className="inc-at" style={{ left: pct(at / N), width: pct(1 / N) }} />
            <div className={cx('inc-tag', at / N > 0.6 && 'inc-tag--flip')} style={at / N > 0.6 ? { right: pct(1 - at / N) } : { left: pct((at + 1) / N) }}>
              <strong className="num">{reading.year}{reading.retired ? ', retired' : ''}</strong>
              {model.runs.filter((r) => r.years[at]!.gross > 0.5).map((r) => (
                <span key={r.source.id} className="inc-tag__line small">
                  <span className="inc-tag__name"><span className="inc-dot" style={{ background: r.color }} /><span className="truncate">{r.source.name}</span></span>
                  <span className="num">{dollars(r.years[at]!.gross)}</span>
                </span>
              ))}
              {reading.gross > 0.5 ? (
                <>
                  <span className="inc-tag__line inc-tag__line--sum small"><span>Earned, before anything leaves</span><span className="num">{dollars(reading.gross)}</span></span>
                  <span className="inc-tag__line tiny"><span>Taxes</span><span className="num">−{dollars(reading.taxes)}</span></span>
                  {reading.pretax > 0.5 && <span className="inc-tag__line tiny"><span>401k and HSA</span><span className="num">−{dollars(reading.pretax)}</span></span>}
                  {reading.savings > 0.5 && <span className="inc-tag__line tiny"><span>RSU vests, to savings after tax</span><span className="num">{dollars(reading.savings)}</span></span>}
                  <span className="inc-tag__line inc-tag__line--sum small"><span>Reaches the bank</span><span className="num">{dollars(reading.bank)}</span></span>
                  <span className="inc-tag__line tiny"><span>which is, a month</span><span className="num">{dollars(reading.bank / 12)}</span></span>
                  {model.adjusted && counted && <span className="inc-tag__line tiny"><span>{counted}</span><span className="num">{dollars(model.adjusted[at]!)}</span></span>}
                </>
              ) : <span className="tiny">Nothing comes in this year.</span>}
            </div>
          </>
        )}
      </div>

      <div className="inc-years" aria-hidden="true">
        {model.years.map((y, i) => (i % rest.every === 0 || i === at) && (
          <span key={y.year} className={cx('inc-year num', i === at && 'inc-year--at')} style={{ left: pct((i + 0.5) / N) }}>{y.year}</span>
        ))}
      </div>
    </div>
  );
}
