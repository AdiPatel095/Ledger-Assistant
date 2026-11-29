// Part of the laptop kit, for the areas where a change is tried before it's saved (Plan, Income, Life
// events): what's being tried with its two ways out, the switch to today's dollars, the lever (a value
// pulled sideways) and the keys that step a scene's year.

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from '@ledger/view';
import { describeDraft } from '../app/plan/Levers.tsx';
import type { LeverSpec } from '../app/plan/model.ts';
import { keepPointer } from '../app/plan/motion.ts';
import { usePlanView } from '../app/plan/view.ts';
import { useLedger } from '../data/store.ts';
import { cx, Icon, useRem } from '../ui/kit.tsx';
import { Key, Row, taken } from './kit.tsx';
import './trying.css.js';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * The trying bar, the same in every area that tries a change before saving it: what's being tried, then the
 * two ways out, in this order and with these keys. `children` are controls that belong to the trial (what a
 * tried amount applies to); `color` is the thing's own color for the hatched swatch.
 */
export function Trying({ what, color, onKeep, onDiscard, children }: { what: ReactNode; color?: string; onKeep: () => void; onDiscard: () => void; children?: ReactNode }) {
  return (
    <div className="lt-try" role="status">
      <span className="lt-try__hatch lt-hatch lt-hatch--live" style={color ? { '--hatch': color, boxShadow: `inset 0 0 0 0.09375rem ${color}` } as CSSProperties : undefined} aria-hidden="true" />
      <strong className="lt-try__text truncate">Trying {what}</strong>
      {children}
      <button type="button" className="btn btn--small btn--primary" onClick={onKeep} aria-keyshortcuts="Enter">Save changes<Key>↵</Key></button>
      <button type="button" className="btn btn--small" onClick={onDiscard} aria-keyshortcuts="Escape">Discard<Key>esc</Key></button>
    </div>
  );
}

/** What's being tried in the plan, and the two ways out of it. Nothing is drawn while nothing is tried. */
export function TryBar() {
  const draft = usePlanView((s) => s.draft);
  const keep = usePlanView((s) => s.keep);
  const discard = usePlanView((s) => s.discard);
  const current = useLedger((s) => s.current);
  const scenario = useLedger((s) => s.data.activeScenario);
  if (!draft) return null;
  const what = describeDraft(draft, current, scenario);
  return <Trying what={what.length ? what.join(', ') : 'a change'} onKeep={keep} onDiscard={discard} />;
}

/** While something is tried in the scene in the window: Enter saves it, Escape lets it go. */
export function useTryKeys(on: boolean): void {
  const trying = usePlanView((s) => !!s.draft);
  useEffect(() => {
    if (!on || !trying) return;
    const press = (event: globalThis.KeyboardEvent) => {
      if (taken(event)) return;
      if (event.key === 'Escape') usePlanView.getState().discard();
      // Enter on a button presses that button.
      else if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('button, a, summary'))) usePlanView.getState().keep();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [on, trying]);
}

/** Every projected amount at today's prices, or in the dollars of its year. */
export function RealToggle() {
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  return (
    <button type="button" className="btn btn--small lt-real" aria-pressed={real} aria-keyshortcuts="T" onClick={() => setReal(!real)}>
      <Icon name={real ? 'check_box' : 'check_box_outline_blank'} fill={real} />Today's dollars<Key>T</Key>
    </button>
  );
}

/**
 * A value pulled sideways. The mark across the line is where it's saved; the solid part runs to whichever of
 * the two is lower, and the hatched stretch between them is the change being tried. It catches on the saved
 * value, so letting go there is no change at all.
 */
export function Lever({ spec, free, onChange, onHeld }: {
  spec: LeverSpec;
  /** It has no saved value to come back to (a calculator's input). */
  free?: boolean;
  onChange: (value: number) => void;
  onHeld?: (held: boolean) => void;
}) {
  const { value, saved, min, max, step, off } = spec;
  const rem = useRem();
  const held = useRef(false);
  const [dragging, setDragging] = useState(false);
  const lo = Math.min(min, saved, value), hi = Math.max(max, saved, value);
  const share = (v: number): number => clamp((v - lo) / Math.max(hi - lo, 1e-9), 0, 1);
  const snap = (v: number): number => clamp(Number((Math.round(v / step) * step).toFixed(6)), lo, hi);
  const read = (e: PointerEvent<HTMLDivElement>): number => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = clamp((e.clientX - box.left) / Math.max(1, box.width), 0, 1);
    return !free && Math.abs(at - share(saved)) * box.width < 0.4 * rem ? saved : snap(lo + at * (hi - lo));
  };
  const let_go = () => {
    if (!held.current) return;
    held.current = false;
    setDragging(false);
    onHeld?.(false);
  };
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const by = e.key === 'ArrowDown' ? -1 : e.key === 'ArrowUp' ? 1 : e.key === 'PageDown' ? -10 : e.key === 'PageUp' ? 10 : 0;
    if (!by || off) return;
    e.preventDefault();
    onChange(snap(value + by * step));
  }
  const a = Math.min(share(value), share(saved)), b = Math.max(share(value), share(saved));
  return (
    <div className={cx('lt-lever', dragging && 'lt-lever--held', !!off && 'lt-lever--off', free && 'lt-lever--free', b - a > 1e-6 && !off && 'lt-lever--changed')}
      role="slider" tabIndex={off ? -1 : 0} aria-label={spec.label} aria-disabled={!!off}
      aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={value} aria-valuetext={off ?? spec.format(value)}
      style={{ '--v': share(value), '--s': share(saved), '--a': a, '--b': b } as CSSProperties}
      onPointerDown={(e) => {
        if (off || e.button !== 0) return;
        keepPointer(e.currentTarget, e.pointerId);
        held.current = true;
        setDragging(true);
        onHeld?.(true);
        onChange(read(e));
      }}
      onPointerMove={(e) => {
        if (!held.current) return;
        const next = read(e);
        if (next !== value) onChange(next);
      }}
      onPointerUp={let_go} onPointerCancel={let_go} onLostPointerCapture={let_go}
      onDoubleClick={free ? undefined : () => onChange(saved)} onKeyDown={keys}>
      <span className="lt-lever__bed" />
      <span className="lt-lever__fill" />
      <span className={cx('lt-lever__try lt-hatch', dragging && 'lt-hatch--live')} />
      <span className="lt-lever__saved" />
      <span className="lt-lever__grip" />
    </div>
  );
}

/**
 * A lever as a row of a ledger: its name, the line it's pulled along, and its value, with the way back to
 * the saved one beside it once it has moved. `children` takes the value's place (a field to type into).
 */
export function LeverRow({ spec, dot, toggle, free, onChange, onHot, onHeld, children }: {
  spec: LeverSpec;
  free?: boolean;
  dot?: string;
  /** The switch that goes with it ("Leave it out", "Set one rate"). */
  toggle?: { label: string; run: () => void };
  onChange: (value: number) => void;
  onHot?: (on: boolean) => void;
  onHeld?: (held: boolean) => void;
  children?: ReactNode;
}) {
  const changed = !spec.off && Math.abs(spec.value - spec.saved) > spec.step / 1000;
  return (
    <Row name={spec.label} dot={dot} onHot={onHot} className={cx('lt-leverrow', changed && 'lt-leverrow--changed')}
      sub={toggle && <button type="button" className="lt-switch" onClick={toggle.run}>{toggle.label}</button>}
      values={children ?? (
        <>
          <strong className={cx('lt-leverrow__value', !!spec.off && 'muted')}>{spec.off ?? spec.format(spec.value)}</strong>
          {changed && <button type="button" className="lt-was tiny" onClick={() => onChange(spec.saved)}>was {spec.format(spec.saved)}</button>}
        </>
      )}>
      <Lever spec={spec} free={free} onChange={onChange} onHeld={onHeld} />
    </Row>
  );
}

/** The two keys that step something (a year) back and on, as the caps on their buttons. */
export function Steps({ label, onBack, onOn, back, on, children }: {
  /** What is stepped ("year"). */
  label: string;
  onBack: () => void;
  onOn: () => void;
  /** Whether there is anything before, and after. */
  back?: boolean;
  on?: boolean;
  children?: ReactNode;
}) {
  return (
    <span className="lt-steps">
      <button type="button" className="lt-step" onClick={onBack} disabled={back === false} aria-label={`The ${label} before`} aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
      <button type="button" className="lt-step" onClick={onOn} disabled={on === false} aria-label={`The ${label} after`} aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
      {children}
    </span>
  );
}
