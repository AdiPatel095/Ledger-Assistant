import { scaleLinear } from '@ledger/scale';
import { memo, useMemo, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import { GoalKind } from '../../core/index.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx, Icon, Rolling, useSize } from '../../ui/kit.tsx';
import { monthYear, type GoalView } from './model.ts';

/** Money on its way into a goal (or out of it, when negative) that hasn't been confirmed yet. */
export interface Pour {
  id: string;
  amount: number;
  /** Started by a press rather than a drag: the amount is about to be typed. */
  typed?: boolean;
}

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const STEPS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

/**
 * Every goal as a vessel on one dollar scale: solid is what's saved, hatching is what the plan still puts
 * in by the due date (one slice a month), the line is the target. A vessel fills to its level when it
 * appears. Drag its level up to pour money in, or down to take some out: the slices above re-count as you
 * go, and nothing is saved until it's confirmed beside the chart.
 */
export function GoalVessels({ views, pour, onPour, onCommit, hot, onHot, onNew }: {
  views: GoalView[];
  pour: Pour | null;
  onPour: (pour: Pour | null) => void;
  /** Saves the pour as it stands. */
  onCommit: () => void;
  hot: string | null;
  onHot: (id: string | null) => void;
  onNew: (kind: GoalKind) => void;
}) {
  if (views.length === 0) {
    return (
      <div className="gl-vessels gl-vessels--empty">
        {GoalKind.allCases.map((kind, i) => (
          <button key={kind} type="button" className="gl-ghost" style={{ '--i': i } as CSSProperties} onClick={() => onNew(kind)}>
            <span className="gl-ghost__well" aria-hidden="true">
              <span className="gl-ghost__line" />
              <Icon name="add" className="gl-ghost__plus" />
            </span>
            <span className="gl-ghost__name title">{kind === 'goal' ? 'A savings goal' : 'A sinking fund'}</span>
          </button>
        ))}
      </div>
    );
  }

  return <VesselChart views={views} pour={pour} onPour={onPour} onCommit={onCommit} hot={hot} onHot={onHot} />;
}

/** The vessels themselves, once there is at least one goal. */
function VesselChart({ views, pour, onPour, onCommit, hot, onHot }: {
  views: GoalView[];
  pour: Pour | null;
  onPour: (pour: Pour | null) => void;
  onCommit: () => void;
  hot: string | null;
  onHot: (id: string | null) => void;
}) {
  const [well, { height: wellH }] = useSize<HTMLDivElement>();
  const top = useMemo(() => Math.max(1, ...views.map((v) => Math.max(v.goal.target, v.goal.saved))) * 1.2, [views]);
  const ticks = useMemo(() => scaleLinear().domain([0, top]).ticks(4).filter((t) => t > 0 && t < top * 0.97), [top]);
  const groups = GoalKind.allCases.map((kind) => ({ kind, views: views.filter((v) => v.goal.kind === kind) })).filter((g) => g.views.length);
  let index = 0;
  return (
    <div className="gl-vessels" role="group" aria-label="Goals, each filling toward its target on one dollar scale">
      <div className="gl-vessels__ticks" aria-hidden="true">
        {ticks.map((t) => <span key={t} className="gl-vessels__tick" style={{ bottom: pct(t / top) }}>{compact(t)}</span>)}
      </div>
      <div className="gl-vessels__plot">
        <div ref={well} className="gl-vessels__grid" aria-hidden="true">
          {ticks.map((t) => <span key={t} className="gl-vessels__rule" style={{ bottom: pct(t / top) }} />)}
        </div>
        <div className="gl-vessels__row">
          {groups.map((g) => (
            <div key={g.kind} className="gl-vessels__group" style={{ flexGrow: g.views.length }}>
              {g.views.map((v) => (
                <Vessel key={v.goal.id} v={v} index={index++} top={top} wellH={wellH}
                  amount={pour?.id === v.goal.id ? pour.amount : undefined}
                  hot={hot === v.goal.id} dim={(!!pour && pour.id !== v.goal.id) || (!pour && !!hot && hot !== v.goal.id)}
                  onHot={onHot} onPour={onPour} onCommit={onCommit} />
              ))}
              <span className="gl-vessels__kind label">{g.kind === 'goal' ? 'Savings goals' : 'Sinking funds'}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const Vessel = memo(function Vessel({ v, index, top, wellH, amount, hot, dim, onHot, onPour, onCommit }: {
  v: GoalView;
  index: number;
  /** The dollar value at the top of the plot. */
  top: number;
  wellH: number;
  /** What's being poured in (negative: taken out); undefined when this vessel isn't the one. */
  amount: number | undefined;
  hot: boolean;
  dim: boolean;
  onHot: (id: string | null) => void;
  onPour: (pour: Pour | null) => void;
  onCommit: () => void;
}) {
  const { goal } = v;
  const drag = useRef<{ y: number; moved: boolean } | null>(null);
  // Where the last pour ran from and to: the brighter block keeps that shape while it fades into what's saved.
  const last = useRef({ from: goal.saved, to: goal.saved });
  // What was saved when the vessel appeared: the surface only ripples once that has changed.
  const first = useRef(goal.saved);
  const pouring = amount !== undefined;
  const ceiling = Math.max(goal.target, goal.saved);
  const to = Math.min(top, Math.max(0, goal.saved + (amount ?? 0)));
  if (pouring) last.current = { from: goal.saved, to };
  const level = pouring ? to : goal.saved;
  // The smallest amount a drag can tell apart: about five pixels of the scale, rounded to a familiar step.
  const perPx = wellH > 0 ? top / wellH : top;
  const step = STEPS.find((s) => s >= perPx * 5) ?? STEPS[STEPS.length - 1];

  // The plan above the level: one slice a month, at the amount a month already has to put in.
  const monthly = v.monthly && v.monthly > 0.005 ? v.monthly : undefined;
  const planned = !!monthly && level < goal.target - 0.005;
  const slices = planned ? Math.ceil((goal.target - level) / monthly - 1e-6) : 0;
  const slicePx = monthly ? (monthly / top) * wellH : 0;
  const levelPx = (level / top) * wellH;

  function set(next: number) {
    const clamped = Math.min(ceiling, Math.max(0, next));
    onPour({ id: goal.id, amount: Math.round((clamped - goal.saved) * 100) / 100 });
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, moved: false };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientY - d.y) < 4) return;
    d.moved = true;
    const box = e.currentTarget.getBoundingClientRect();
    const raw = (1 - (e.clientY - box.top) / box.height) * top;
    // The level catches on the two places that mean something: the target, and where it already is.
    const near = (value: number, px: number) => Math.abs(raw - value) < perPx * px;
    set(near(goal.target, 7) ? goal.target : near(goal.saved, 5) ? goal.saved : Math.round(raw / step) * step);
  }
  function up() {
    const d = drag.current;
    drag.current = null;
    // A press without a drag opens the amount for typing.
    if (d && !d.moved && !pouring) onPour({ id: goal.id, amount: 0, typed: true });
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const by = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : e.key === 'PageUp' ? step * 10 : e.key === 'PageDown' ? -step * 10 : 0;
    if (by) {
      e.preventDefault();
      set(Math.round((level + by) / step) * step);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (pouring) onCommit();
      else onPour({ id: goal.id, amount: 0, typed: true });
    } else if (e.key === 'Escape' && pouring) onPour(null);
  }

  const out = pouring && to < goal.saved;
  const moved = pouring && Math.abs(amount) > 0.005;
  // Two short lines under the amount: what it takes, and by when.
  const [note, when] = moved
    ? [`${amount > 0 ? '+' : '−'}${dollars(Math.abs(amount))}`, planned ? `${slices} ${slices === 1 ? 'month' : 'months'} left` : level >= goal.target - 0.005 ? 'reaches the target' : `${dollars(goal.target - level)} to go`]
    : v.funded ? ['Funded', goal.targetDate ? `for ${monthYear(goal.targetDate)}` : '']
    : v.late ? ['Past due', `since ${monthYear(goal.targetDate!)}`]
    : monthly && goal.targetDate ? [`${dollars(monthly)} a month`, `to ${monthYear(goal.targetDate)}`]
    : [`${dollars(v.toGo)} to go`, 'no due date'];

  return (
    <div className={cx('gl-vessel', hot && 'gl-vessel--hot', dim && 'gl-vessel--dim', pouring && 'gl-vessel--pouring', v.funded && 'gl-vessel--funded')}
      style={{
        '--c': v.color, '--i': index, '--saved': pct(Math.min(goal.saved, level) / top), '--level': pct(level / top),
        '--to': pct(last.current.to / top), '--from-level': pct(last.current.from / top), '--was': pct(goal.saved / top), '--target': pct(goal.target / top),
        '--slices': Math.min(60, Math.max(1, slices)),
      } as CSSProperties}
      role="slider" tabIndex={0} aria-orientation="vertical" aria-label={`${goal.name}, saved. Arrow keys change it, Enter confirms.`}
      aria-valuemin={0} aria-valuemax={Math.round(ceiling)} aria-valuenow={Math.round(level)} aria-valuetext={`${dollars(level)} of ${dollars(goal.target)}`}
      onKeyDown={key} onPointerEnter={() => onHot(goal.id)} onPointerLeave={() => onHot(null)}>
      <div className="gl-vessel__well" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        title={pouring ? undefined : `Drag the level to add to ${goal.name}, or press to type an amount`}>
        <span className="gl-vessel__room" />
        {planned && (
          <span className={cx('gl-vessel__plan', slicePx >= 5 && 'gl-vessel__plan--sliced')}
            style={{ '--slice': `${slicePx.toFixed(2)}px`, '--from': `${levelPx.toFixed(2)}px` } as CSSProperties} />
        )}
        <span className="gl-vessel__saved" />
        <span className={cx('gl-vessel__pour', pouring && !out && 'gl-vessel__pour--on')} />
        <span className={cx('gl-vessel__out', out && 'gl-vessel__out--on')} />
        {goal.saved !== first.current && <span key={goal.saved} className="gl-vessel__ripple" />}
        <span className="gl-vessel__grip" style={{ transform: `translateY(${(wellH - levelPx).toFixed(1)}px)` }}><Icon name="drag_handle" /></span>
        <span className="gl-vessel__line">
          <span className="gl-vessel__target figure num">{goal.target >= 100_000 ? compact(goal.target) : dollars(goal.target)}</span>
        </span>
      </div>
      <div className="gl-vessel__foot">
        <span className="gl-vessel__name">{goal.name}</span>
        <span className="gl-vessel__amount figure"><Rolling value={level} format={dollars} /></span>
        <span className={cx('gl-vessel__note small truncate num', v.funded && !moved && 'pos', v.late && !moved && 'warn')}>
          {v.funded && !moved && <Icon name="check_circle" fill />}{note}
        </span>
        <span className="gl-vessel__count tiny num">{when}</span>
      </div>
    </div>
  );
});
