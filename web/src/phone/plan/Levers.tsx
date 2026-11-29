import { memo, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import { AssumptionsEditor } from '../../app/plan/Levers.tsx';
import { adjustLevers, layerColor, recordLevers, returnLevers, taxSummary, settingLevers, yearIndex, type LeverSpec } from '../../app/plan/model.ts';
import { totalsOf } from '../../app/plan/picture.ts';
import { usePlanSettings, usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type ProjectionResult, type SettingsInit } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { percent } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Deck, Readout } from '../kit.tsx';
import { clamp } from './ease.ts';
import { Horizon } from './Horizon.tsx';

/**
 * One assumption the thumb moves. A sideways drag anywhere on its track carries the value with it (the
 * track never jumps to a touch, so a thumb scrolling past changes nothing); the block follows the thumb
 * exactly and settles onto the nearest step when it's let go. Solid is the saved value, hatching is the
 * change being tried, and the notch is where it was. The buttons at the ends move it one step.
 */
export function Lever({ spec, dot, onChange, toggle }: {
  spec: LeverSpec;
  /** The color of the chart layer this assumption moves. */
  dot?: string;
  onChange: (value: number) => void;
  /** A switch that goes with it ("Leave it out"). */
  toggle?: { label: string; onPress: () => void };
}) {
  const { label, value, saved, min, max, step, format, off } = spec;
  const drag = useRef<{ id: number; x: number; y: number; from: number; width: number; on: boolean } | null>(null);
  const [held, setHeld] = useState<number | null>(null);
  const latest = useRef(value);
  latest.current = value;
  const lo = Math.min(min, saved, value), hi = Math.max(max, saved, value);
  const share = (v: number): number => clamp((v - lo) / (hi - lo || 1), 0, 1);
  const snap = (v: number): number => clamp(Math.round(v / step) * step, lo, hi);
  const changed = !off && Math.abs(value - saved) > step / 1000;
  const end = () => {
    drag.current = null;
    setHeld(null);
  };
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const by = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'PageDown' ? -10 : e.key === 'PageUp' ? 10 : 0;
    if (!by || off) return;
    e.preventDefault();
    onChange(snap(value + by * step));
  }
  return (
    <div className={cx('ph-lever', changed && 'ph-lever--changed', held !== null && 'ph-lever--held', !!off && 'ph-lever--off')}>
      <div className="ph-lever__line">
        {dot && <span className="ph-lever__dot" style={{ background: dot }} />}
        <button type="button" className="ph-lever__name" disabled={!changed} onClick={() => onChange(saved)} aria-label={changed ? `${label}: put back to ${format(saved)}` : label}>
          <span className="ph-lever__label truncate">{label}</span>
          <span className="ph-lever__was small num">{changed ? `was ${format(saved)}` : ''}</span>
        </button>
        {toggle && <button type="button" className="ph-lever__switch" onClick={toggle.onPress}>{toggle.label}</button>}
        <span className="ph-lever__value figure num">{off ?? format(value)}</span>
      </div>
      <div className="ph-lever__row">
        <button type="button" className="ph-iconbtn" disabled={!!off || value <= lo} onClick={() => onChange(snap(value - step))} aria-label={`${label}, less`}><Icon name="remove" /></button>
        <div className="ph-lever__track" role="slider" tabIndex={off ? -1 : 0} aria-label={label} aria-disabled={!!off}
          aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={value} aria-valuetext={off ?? format(value)}
          style={{ '--v': held ?? share(value), '--s': share(saved) } as CSSProperties}
          onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
            if (off || (e.pointerType === 'mouse' && e.button !== 0)) return;
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: share(value), width: e.currentTarget.getBoundingClientRect().width, on: false };
          }}
          onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
            const d = drag.current;
            if (!d || e.pointerId !== d.id) return;
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (!d.on) {
              if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return;
              d.on = true;
              // From here the thumb has it: what it moved to get this far isn't counted twice.
              d.x = e.clientX;
              try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the drag still works over the track */ }
              return;
            }
            const raw = clamp(d.from + dx / Math.max(1, d.width), 0, 1);
            setHeld(raw);
            const next = snap(lo + raw * (hi - lo));
            if (next !== latest.current) onChange(next);
          }}
          onPointerUp={end} onPointerCancel={end} onKeyDown={keys}>
          <span className="ph-lever__rail" />
          <span className="ph-lever__fill" />
          <span className="ph-lever__try" />
          <span className="ph-lever__mark" />
          <span className="ph-lever__thumb" />
        </div>
        <button type="button" className="ph-iconbtn" disabled={!!off || value >= hi} onClick={() => onChange(snap(value + step))} aria-label={`${label}, more`}><Icon name="add" /></button>
      </div>
    </div>
  );
}

/**
 * The plan's assumptions, each one something the thumb moves. The plan itself stays in sight above them
 * while they move (it holds its place under the status bar as the levers scroll beneath it) and redraws
 * with every step: the year of independence, what you'd own, and a dashed line for the plan as saved.
 * Nothing is saved until the change is kept. The rest of the assumptions are typed in the full editor.
 */
export const Assumptions = memo(function Assumptions({ result, to }: { result: ProjectionResult; to: number }) {
  const current = useLedger((s) => s.current);
  const scenario = useLedger((s) => s.data.activeScenario);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const tryAdjust = usePlanView((s) => s.tryAdjust);
  const settings = usePlanSettings();
  const [editing, setEditing] = useState(false);
  const saved = current.resolvedSettings;
  const year = LocalDate.today().year;
  const set = (changes: Partial<SettingsInit>) => tryRecord(settings.copy(changes));
  const records = recordLevers(current, draft?.records ?? []);
  const before = useMemo(() => (draft ? projection(scenario) : undefined), [draft, projection, scenario]);
  const outline = useMemo(() => (before ? totalsOf(before, real) : undefined), [before, real]);
  const reach = result.fiYear, was = before?.fiYear;
  const moved = !!before && reach !== was;
  const sooner = moved && reach !== undefined && (was === undefined || reach < was);
  const start = saved.retirementWithdrawalStartYear, first = saved.retirementFirstWithdrawalYear;
  const rest: [string, string][] = [
    ['Taxes on income', taxSummary(current, year).value], ['The plan runs through', String(saved.projectionEndYear)],
    ...(start !== undefined ? [['401k and HSA withdrawals from', String(start)] as [string, string]] : []),
    ...(first !== undefined ? [['Use 401k and HSA first from', String(Math.max(first, start ?? first))] as [string, string]] : []),
  ];
  return (
    <Deck title="Assumptions" stage className="ph-levers"
      action={<button type="button" className="ph-btn" onClick={() => setEditing(true)}><Icon name="tune" />Edit all</button>}>
      <div className="ph-levers__live">
        <Readout value={reach ?? 'Not reached'} tone={moved ? (sooner ? 'pos' : 'neg') : undefined}
          caption={reach === undefined ? (before ? `independence; ${was ?? 'never'} as saved` : 'independence in this plan') : before ? `independent; ${was ?? 'never'} as saved` : 'independent, as saved'} />
        <Horizon mini result={result} real={real} scene={scenario?.id ?? 'plan'} to={to} at={0} saved={outline}
          retire={settings.retirementYear !== undefined ? yearIndex(result, settings.retirementYear) : undefined} />
      </div>
      {settingLevers(settings, saved, year).map((l) => (
        <Lever key={l.id} spec={l} onChange={(v) => set(l.change(v))} toggle={l.toggle && { label: l.toggle.label, onPress: () => set(l.toggle!.changes) }} />
      ))}
      {records.map((l) => <Lever key={l.id} spec={l} onChange={(v) => l.records(v).forEach(tryRecord)} />)}
      {scenario && (
        <>
          <h3 className="ph-levers__h title truncate">{scenario.name} adjusts</h3>
          {adjustLevers(scenario, draft?.adjust ?? {}).map((l) => <Lever key={l.id} spec={l} onChange={(v) => tryAdjust({ [l.field]: v })} />)}
          {returnLevers(current, scenario, draft?.adjust).length > 0 && <h3 className="ph-levers__h title">Returns a year</h3>}
          {returnLevers(current, scenario, draft?.adjust).map((l) => (
            <Lever key={l.id} spec={l} dot={layerColor(l.bucket)} onChange={(v) => tryAdjust(l.put(l.rateFor(v)))}
              toggle={l.toggle && { label: l.toggle.label, onPress: () => tryAdjust(l.put(l.toggle!.rate)) }} />
          ))}
        </>
      )}
      <div className="ph-levers__rest">
        {rest.map(([name, value]) => (
          <button key={name} type="button" className="ph-line" onClick={() => setEditing(true)}>
            <span className="ph-line__label"><span className="truncate">{name}</span></span>
            <span className="ph-line__value num">{value}</span>
            <Icon name="edit" className="ph-line__go" />
          </button>
        ))}
      </div>
      {editing && <AssumptionsEditor onClose={() => setEditing(false)} />}
    </Deck>
  );
});
