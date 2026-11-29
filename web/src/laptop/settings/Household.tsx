import { HouseholdForm } from '../../app/settings/Household.tsx';
import { useLedger } from '../../data/store.ts';
import { Ledger, Scene } from '../kit.tsx';

/** The household: the figure is how much of your partner's pay is kept in a child's birth year, and under it the field. */
export function HouseholdScene() {
  const settings = useLedger((s) => s.data).resolvedSettings;
  return (
    <Scene id="household" name="Household" figure={`${settings.partnerChildPayPct}%`} caption="of your partner's pay in a child's birth year">
      <Ledger hug>
        <div className="lt-household"><HouseholdForm /></div>
      </Ledger>
    </Scene>
  );
}
