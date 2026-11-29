import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import type { GoalView } from '../../app/goals/model.ts';
import { GoalKind } from '../../core/index.ts';
import { dollars } from '../../ui/format.ts';
import { cx, Icon, useRem, useSize } from '../../ui/kit.tsx';
import { still, useScrub, type ScrubPoint } from '../gestures.ts';

/** Money on its way into a goal (or out of it, when negative) that hasn't been confirmed yet. */
export interface Pour {
  id: string;
  amount: number;
}

interface Place {
  v: GoalView;
  x: number;
  w: number;
  h: number;
  /** Its turn to be filled when the shelf appears. */
  i: number;
}

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;
/** The key a new goal is asked for with. */
const NEW = 'new';

/**
 * Every goal as a jar on one shelf. A jar's size is its target (its area is the dollars, so a small fund
 * next to a large goal is still a jar you can see), what's in it is what's saved, the hatching above is
 * what the plan still puts in by the due date (a slice a month), and the rim is the target.
 *
 * A phone is held upright, so the jars are filled from above: when the shelf appears each is poured into in
 * turn, its level rises, slops once and lies still; and it does so again whenever money goes in.
 *
 * The thumb reads the shelf by moving along it (`onRead`: the head's figure is the readout); a touch picks
 * the jar the tape below pours into; a press and hold asks for more about it.
 */
export const Jars = memo(function Jars({ views, picked, pour, live, onRead, onPick, onHold, onNew }: {
  views: GoalView[];
  /** The jar the tape pours into. */
  picked: string | null;
  pour: Pour | null;
  /** The tape is moving: levels follow at once. */
  live: boolean;
  onRead: (id: string | null) => void;
  onPick: (id: string) => void;
  onHold: (id: string) => void;
  onNew: () => void;
}) {
  const [plot, { width, height }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const [read, setRead] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  // Once every jar has been poured into, a jar slops as soon as money goes in, not in its turn.
  const [opened, setOpened] = useState(still);
  useEffect(() => {
    if (opened) return;
    const timer = window.setTimeout(() => setOpened(true), 1300 + views.length * 130);
    return () => clearTimeout(timer);
    // Only once, when the shelf appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const g = useMemo(() => {
    // Savings goals, then sinking funds, each soonest due first.
    const order = GoalKind.allCases.flatMap((kind) => views.filter((v) => v.goal.kind === kind));
    const gutter = rem, gap = 0.625 * rem, ghost = 2.75 * rem;
    const room = Math.max(0, height - 2.25 * rem - 1.625 * rem);
    const most = Math.max(1, ...order.map((v) => v.goal.target));
    const side = order.map((v) => Math.sqrt(Math.max(0, v.goal.target) / most));
    const least = 0.875 * rem;
    const free = Math.max(0, width - gutter * 2 - ghost - gap * order.length);
    // The widest jar is two thirds as wide as it is tall, or narrower when the shelf is full.
    let k = room * 0.66;
    for (let n = 0; n < 4; n++) {
      const used = side.reduce((sum, s) => sum + Math.max(least, k * s), 0);
      if (used <= free + 0.5) break;
      const fixed = side.reduce((sum, s) => sum + (k * s < least ? least : 0), 0), loose = side.reduce((sum, s) => sum + (k * s < least ? 0 : s), 0);
      k = loose > 0 ? Math.max(0, (free - fixed) / loose) : 0;
    }
    let x = gutter;
    const places: Place[] = order.map((v, i) => {
      const w = Math.max(least, k * side[i]), h = Math.max(0.75 * rem, room * side[i]);
      const place = { v, x, w, h, i };
      x += w + gap;
      return place;
    });
    return { places, ghostX: x, ghost, room };
  }, [views, width, height, rem]);

  const where = (at: ScrubPoint): string | null => {
    const box = plot.current?.getBoundingClientRect();
    if (!box) return null;
    const x = at.x - box.left;
    if (x >= g.ghostX - 0.3125 * rem) return NEW;
    let best: Place | undefined;
    for (const p of g.places) if (!best || Math.abs(p.x + p.w / 2 - x) < Math.abs(best.x + best.w / 2 - x)) best = p;
    return best?.v.goal.id ?? null;
  };
  const scrub = useScrub({
    onRead: (at) => {
      const id = where(at);
      if (id === last.current) return;
      last.current = id;
      setRead(id);
      onRead(id === NEW ? null : id);
    },
    onEnd: () => {
      last.current = null;
      setRead(null);
      onRead(null);
    },
    onTap: (at) => {
      const id = where(at);
      if (id === NEW) onNew();
      else if (id) onPick(id);
    },
    onHold: (at) => {
      const id = where(at);
      if (id && id !== NEW) onHold(id);
    },
  });

  const measured = width > 0 && height > 0;
  const shown = read && read !== NEW ? read : picked;
  return (
    <div ref={plot} className={cx('ph-jars', opened && 'ph-jars--opened', live && 'ph-jars--live', read && read !== NEW && 'ph-jars--reading')} {...scrub}
      role="group" aria-label="Goals as jars, each sized by its target and filled with what's saved">
      <span className="ph-jars__shelf" aria-hidden="true" />
      {measured && g.places.map((p) => (
        <Jar key={p.v.goal.id} p={p} plotW={width} drop={Math.max(0, height - 1.625 * rem - p.h)} rem={rem} on={shown === p.v.goal.id} picked={picked === p.v.goal.id} dim={!!read && read !== NEW && read !== p.v.goal.id}
          amount={pour?.id === p.v.goal.id ? pour.amount : undefined} live={live} />
      ))}
      {measured && (
        <span className={cx('ph-jars__new', read === NEW && 'ph-jars__new--on')} style={{ left: g.ghostX, width: g.ghost }} aria-hidden="true">
          <Icon name="add" />
        </span>
      )}
    </div>
  );
});

const Jar = memo(function Jar({ p, plotW, drop, rem, on, picked, dim, amount, live }: {
  p: Place;
  plotW: number;
  /** How far above its rim the screen's chart begins: where the pour falls from. */
  drop: number;
  rem: number;
  /** Named above its rim: it is being read, or it is the one the tape pours into. */
  on: boolean;
  picked: boolean;
  dim: boolean;
  /** What's being poured in (negative: taken out); undefined when this jar isn't the one. */
  amount: number | undefined;
  live: boolean;
}) {
  const { v } = p, { goal } = v;
  const pouring = amount !== undefined && Math.abs(amount) > 0.005;
  const level = Math.max(0, goal.saved + (amount ?? 0));
  const whole = Math.max(goal.target, 0.01);
  // The surface slops when the jar appears, when the thumb lets go of the tape, and when money has gone in.
  const slop = `${goal.saved}/${live && pouring ? 'live' : 'still'}`;

  // The plan above the level: a slice a month, at what a month already has to put in.
  const monthly = v.monthly && v.monthly > 0.005 ? v.monthly : undefined;
  const planned = !!monthly && level < goal.target - 0.005;
  const slice = monthly ? (monthly / whole) * p.h : 0;
  const out = pouring && amount < 0;
  // The name sits over the rim, held inside the screen.
  const flagW = Math.min(11 * rem, Math.max(4 * rem, goal.name.length * 0.5 * rem + 1.25 * rem));
  const mid = p.x + p.w / 2;
  const shift = Math.min(plotW - 0.5 * rem - flagW / 2, Math.max(0.5 * rem + flagW / 2, mid)) - mid;

  return (
    <div className={cx('ph-jar', on && 'ph-jar--on', picked && 'ph-jar--picked', dim && 'ph-jar--dim', v.funded && 'ph-jar--funded', pouring && (out ? 'ph-jar--out' : 'ph-jar--in'), level / whole < 0.004 && 'ph-jar--empty')}
      style={{ left: p.x, width: p.w, height: p.h, '--c': v.color, '--i': p.i, '--level': pct(level / whole), '--was': pct(goal.saved / whole), '--drop': `${drop.toFixed(1)}px` } as CSSProperties}>
      <span className="ph-jar__stream" />
      <span className="ph-jar__glass">
        {planned && <span className={cx('ph-jar__plan', slice >= 5 && 'ph-jar__plan--sliced')} style={{ '--slice': `${slice.toFixed(2)}px` } as CSSProperties} />}
        <span className="ph-jar__liquid"><i key={slop} className="ph-jar__surface" /></span>
        <span className="ph-jar__moved" />
        {v.funded && !pouring && p.w >= 1.5 * rem && p.h >= 1.75 * rem && <Icon name="check" className="ph-jar__done" />}
      </span>
      {on && (
        <span className="ph-jar__flag label" style={{ width: flagW, marginLeft: -flagW / 2 + shift }}>
          <span className="truncate">{goal.name}</span>
        </span>
      )}
      {p.w >= 2.75 * rem && <span className="ph-jar__name truncate" aria-hidden="true">{goal.name}</span>}
      <span className="ph-jar__words">{goal.name}: {dollars(level)} of {dollars(goal.target)}</span>
    </div>
  );
});
