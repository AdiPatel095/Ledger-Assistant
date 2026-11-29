import type { ReactNode } from '@ledger/view';
import { useLedger } from '../../data/store.ts';
import { Icon, Segmented, Select } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { Trying } from './Levers.tsx';
import { switchScenario } from './model.ts';
import { usePlanView } from './view.ts';

const SCREENS = [
  { value: 'outlook', label: 'Outlook' },
  { value: 'compare', label: 'Compare' }, { value: 'tools', label: 'Calculators' },
];

/** The screen of the Plan area the address names. */
export function screenOf(rest: string[]): string {
  return SCREENS.some((s) => s.value === rest[0]) ? rest[0] : 'outlook';
}

/**
 * The strip across the top of every Plan screen, on the stage: the screens of the area, a change that's
 * being tried, and whether amounts are in today's dollars (where the screen shows projected amounts).
 */
export function PlanHead({ children, dollars = true }: { children?: ReactNode; dollars?: boolean }) {
  const rest = useRoute((s) => s.rest);
  const go = useRoute((s) => s.go);
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  return (
    <div className="pl-head">
      <Segmented label="Plan screens" value={screenOf(rest)} options={SCREENS} onChange={(id) => go('plan', ...(id === 'outlook' ? [] : [id]))} />
      {children}
      <span className="spacer" />
      <Trying compact />
      {dollars && (
        <button type="button" className="btn btn--small pl-head__real" aria-pressed={real} onClick={() => setReal(!real)}
          title="Shows every projected amount at today's prices: each year divided by the inflation up to it.">
          <Icon name={real ? 'check_box' : 'check_box_outline_blank'} fill={real} />Today's dollars
        </button>
      )}
    </div>
  );
}

/** The scenario the app is showing, as a choice: for the screens that don't have the scenarios beside them. */
export function ScenarioPick() {
  const scenarios = useLedger((s) => s.data.scenarios);
  const active = useLedger((s) => s.data.activeScenario);
  if (scenarios.length < 2 || !active) return null;
  const options = scenarios.map((s) => ({ value: s.id, label: s.name }));
  const tabs = options.length <= 4 && options.reduce((n, o) => n + o.label.length, 0) <= 44;
  return tabs
    ? <Segmented label="Scenario" value={active.id} options={options} onChange={switchScenario} />
    : <Select label="Scenario" value={active.id} options={options} onChange={switchScenario} />;
}
