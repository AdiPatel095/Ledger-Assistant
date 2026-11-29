import { useEffect, useState } from '@ledger/view';
import { useLedger } from '../../data/store.ts';
import { Field, Fields } from '../../ui/forms.tsx';
import { PercentInput, Problem } from '../plan/fields.tsx';
import './household.css.js';

/**
 * The household: how much of your partner's pay is kept in a year a child is born, the same in every scenario
 * and saved to the real settings. Birth years, filing jointly and retirement are each scenario's own, levers
 * in Plan. Shared by the settings of every design.
 */
export function HouseholdForm() {
  const settings = useLedger((s) => s.data).resolvedSettings;
  const save = useLedger((s) => s.save);
  const [pct, setPct] = useState<number | undefined>(settings.partnerChildPayPct);
  // What's saved changed (here, or synced in from another device): the form starts again from it.
  const [seen, setSeen] = useState(settings.partnerChildPayPct);
  useEffect(() => {
    if (settings.partnerChildPayPct === seen) return;
    setSeen(settings.partnerChildPayPct);
    setPct(settings.partnerChildPayPct);
  }, [settings.partnerChildPayPct, seen]);

  const changed = pct !== settings.partnerChildPayPct;
  const problem = pct === undefined || pct < 0 || pct > 100 ? "Your partner's pay in a child's birth year needs to be 0% to 100%." : undefined;

  return (
    <div className="household">
      <Fields>
        <Field label="Partner's pay in a child's birth year"><PercentInput value={pct} onChange={setPct} /></Field>
      </Fields>
      <Problem>{changed ? problem : undefined}</Problem>
      <div className="household__actions">
        <button type="button" className="btn btn--small" disabled={!changed} onClick={() => setPct(settings.partnerChildPayPct)}>Cancel</button>
        <button type="button" className="btn btn--primary btn--small" disabled={!changed || !!problem}
          onClick={() => save(settings.copy({ partnerChildPayPct: pct ?? 50 }))}>
          Save
        </button>
      </div>
    </div>
  );
}
