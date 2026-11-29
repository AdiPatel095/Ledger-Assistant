import { scaleLinear } from '@ledger/scale';
import { area, curveMonotoneX, line } from '@ledger/shape';
import { memo, useId, useMemo, type CSSProperties } from '@ledger/view';
import type { StreamLayer, StreamModel } from '../../app/income/model.ts';
import { useMotion } from '../../app/plan/motion.ts';
import { compact } from '../../ui/format.ts';
import { cx, useRem, useSize } from '../../ui/kit.tsx';
import { useScrub, type ScrubPoint } from '../gestures.ts';
import { clamp, land, settle, useClock } from '../plan/ease.ts';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/**
 * Income through the years, in the hand, to one dollar scale from the floor up. What's kept lies at the
 * bottom, a ribbon for each salary (its bonus a lighter ribbon on it), with the line of what reaches the
 * bank over them and RSU vests, which go to savings, above the line. What leaves before the bank floats over
 * all of it, parted from it: the 401k and HSA, then taxes. A ribbon begins the year its source starts and
 * runs out the year it ends. All of it is hatched, because all of it is a forecast.
 *
 * It opens with the pour: the stream comes down from the top, year after year from the left, lands and
 * gives once; then what leaves parts from what's kept. When a source is tried out of the plan its ribbon
 * drains and the ones above it come down onto what's left.
 *
 * The thumb reads a year by moving across (`onRead`); a press and hold asks for more about the ribbon under
 * the thumb, or about the year when it is on none.
 */
export const Stream = memo(function Stream({ model, scene, counted, at, onRead, onHold }: {
  model: StreamModel;
  /** Which stream this is (the scenario): another one pours in again. */
  scene: string;
  /** The scenario changes income: its take-home is drawn as a dashed line. */
  counted: boolean;
  /** The year the thumb reads, as an index. */
  at: number | null;
  onRead: (index: number | null) => void;
  onHold: (at: { index: number; source: string | undefined }) => void;
}) {
  const rem = useRem();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const motion = useMotion();
  const [plot, { width: W, height: H }] = useSize<HTMLDivElement>();
  const N = model.years.length;
  const layers = useMemo(() => [...model.kept, ...model.leaves], [model]);
  const most = useMemo(() => [Math.max(1, ...model.years.map((t) => t.gross))], [model]);

  // Every amount eases to where it's headed, a year after the year before it, so a change runs down the stream.
  for (const l of layers) motion.aim(`v:${l.id}`, l.values, { tau: 150, wave: 14 });
  if (model.adjusted) motion.aim('adj', model.adjusted, { tau: 150, wave: 14 });
  motion.aim('top', most, { tau: 170 });

  // The pour, then the parting.
  const beat = Math.min(34, 720 / N), fall = 640, part = 520;
  const clock = useClock(scene, N * beat + fall + part);
  const fallen = (i: number): number => land(clamp((clock - i * beat) / fall, 0, 1));
  const parted = settle(clamp((clock - N * beat - fall) / part, 0, 1));
  const gapMost = 0.4375 * rem, gap = gapMost * parted;

  const top = (motion.get('top')[0] ?? 1) * 1.16;
  const room = Math.max(1, H - gapMost);
  // The plot's points: the left edge, the middle of each year, the right edge.
  const points = useMemo(() => Array.from({ length: N + 2 }, (_, j) => j), [N]);
  const knot = (j: number): number => clamp(j - 1, 0, N - 1);
  const X = (j: number): number => (j === 0 ? 0 : j === N + 1 ? W : ((j - 0.5) / N) * W);
  const Y = (v: number, i: number, lift = 0): number => H - (v / top) * room - lift - (1 - fallen(i)) * (H + 12);

  const drawn = W > 0 && H > 0;
  const shapes = new Map<string, string>();
  let bankLine = '', countedLine = '';
  if (drawn) {
    const shape = (lo: ArrayLike<number>, hi: ArrayLike<number>, lift = 0): string =>
      area<number>().x(X).y0((j) => Y(lo[knot(j)]!, knot(j), lift)).y1((j) => Y(hi[knot(j)]!, knot(j), lift)).curve(curveMonotoneX)(points) ?? '';
    const edge = (level: ArrayLike<number>): string => line<number>().x(X).y((j) => Y(level[knot(j)]!, knot(j))).curve(curveMonotoneX)(points) ?? '';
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
    for (const l of model.leaves) {
      const v = motion.get(`v:${l.id}`);
      const high = low.map((n, i) => n + (v[i] ?? 0));
      shapes.set(l.id, shape(low, high, gap));
      low = high;
    }
  }

  // Where things rest once everything has arrived: the scale's marks and the names on the ribbons.
  const rest = useMemo(() => {
    const whole = most[0]! * 1.16, px = Math.max(1, H - gapMost) / whole;
    const y = (v: number, lift = 0): number => H - v * px - lift;
    const ticks = scaleLinear().domain([0, whole]).ticks(4).filter((t) => t > 0 && y(t) > 1.25 * rem);
    // A ribbon carries its name where it is thickest, when it is thick enough there.
    const names: { id: string; text: string; x: number; y: number }[] = [];
    if (W > 0 && H > 0) {
      let low = new Array<number>(N).fill(0);
      const step = W / N;
      for (const [stack, lift] of [[model.kept, 0], [model.leaves, gapMost]] as const) {
        for (const layer of stack) {
          const half = Math.ceil(((layer.label.length * 0.42 + 1) * rem) / 2 / step);
          let best = -1, thick = 0;
          for (let i = Math.min(half, N - 1); i < Math.max(1, N - half); i++) {
            let thin = Infinity;
            for (let n = Math.max(0, i - half); n <= Math.min(N - 1, i + half); n++) thin = Math.min(thin, layer.values[n]!);
            if (thin > thick) {
              thick = thin;
              best = i;
            }
          }
          if (best >= 0 && thick * px >= 1.375 * rem) names.push({ id: layer.id, text: layer.label, x: ((best + 0.5) / N) * W, y: y(low[best]! + layer.values[best]! / 2, lift) });
          low = low.map((v, i) => v + layer.values[i]!);
        }
      }
    }
    const every = [1, 2, 5, 10, 20].find((n) => (W / Math.max(1, N)) * n >= 2.75 * rem) ?? 20;
    return { y, ticks, names, every };
  }, [model, most, W, H, N, rem, gapMost]);

  const index = (p: ScrubPoint): number => clamp(Math.floor(p.fx * N), 0, N - 1);
  const scrub = useScrub({
    onRead: (p) => {
      const i = index(p);
      if (i !== at) onRead(i);
    },
    onEnd: () => onRead(null),
    onHold: (p) => onHold({ index: index(p), source: document.elementFromPoint(p.x, p.y)?.closest<SVGGElement>('[data-source]')?.dataset.source }),
  });
  const settled = clock >= N * beat + fall + part - 1;

  return (
    <div className={cx('ph-st', settled && 'ph-st--settled')} role="img" aria-label={`Income from ${model.first} to ${model.first + N - 1}, to scale: what's kept, and what leaves before the bank`}>
      <div className="ph-st__plot" ref={plot} {...scrub}>
        {rest.ticks.map((t) => <span key={t} className="ph-st__grid" style={{ top: rest.y(t) }}><span className="ph-st__tick">{compact(t)}</span></span>)}
        {drawn && (
          <svg className="ph-st__svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
            <defs>
              {layers.map((l) => (
                <pattern key={l.id} id={`${uid}h${l.id}`} patternUnits="userSpaceOnUse" width="8" height="8" patternTransform="rotate(-45)">
                  <line x1="0" y1="1" x2="8" y2="1" strokeWidth="2" style={{ stroke: l.color }} />
                </pattern>
              ))}
            </defs>
            {layers.map((l: StreamLayer) => (
              <g key={l.id} data-source={l.sourceId} className={cx('ph-rib', `ph-rib--${l.kind}`)} style={{ '--c': l.color } as CSSProperties}>
                <path d={shapes.get(l.id) ?? ''} className="ph-rib__tint" />
                {/* Hatching once the ribbons have landed: a pattern fill repainted every frame of their flight is slow in Safari's engine. */}
                {!motion.moving && <path d={shapes.get(l.id) ?? ''} className="ph-rib__hatch" fill={`url(#${uid}h${l.id})`} />}
              </g>
            ))}
            <path className="ph-st__bank" d={bankLine} style={{ opacity: clamp(parted, 0, 1) }} />
            {counted && countedLine && <path className="ph-st__counted" d={countedLine} style={{ opacity: clamp(parted, 0, 1) }} />}
          </svg>
        )}
        {rest.names.map((n) => <span key={n.id} className="ph-st__name" style={{ left: n.x, top: n.y }}>{n.text}</span>)}
        {model.retire !== undefined && (
          <span className="ph-st__retire" style={{ left: pct(model.retire / N) }}><span className="ph-st__retirename">Retired from {model.first + model.retire}</span></span>
        )}
        {at !== null && (
          <div className="ph-st__at" style={{ left: pct(at / N), width: pct(1 / N) }}>
            <span className={cx('ph-st__year label', at / N < 0.2 && 'ph-st__year--right')}>{model.years[at]!.year}</span>
          </div>
        )}
      </div>
      <div className="ph-st__years" aria-hidden="true">
        {model.years.map((y, i) => (i === at || (i % rest.every === 0 && (at === null || Math.abs(i - at) * (W / N) > 2.5 * rem))) && (
          <span key={y.year} className={cx('ph-st__yr', i === at && 'ph-st__yr--at')} style={{ left: pct(clamp((i + 0.5) / N, 0.05, 0.95)) }}>{y.year}</span>
        ))}
      </div>
    </div>
  );
});
