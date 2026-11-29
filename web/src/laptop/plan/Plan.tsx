import { useEffect, useState } from '@ledger/view';
import { GROWTH_GROUPS, rememberedTools, rememberTools, type ToolInputs } from '../../app/plan/model.ts';
import { usePlanView } from '../../app/plan/view.ts';
import { useRoute } from '../../app/router.ts';
import type { Bucket } from '../../core/index.ts';
import { Reel } from '../kit.tsx';
import { AccountsScene } from './Accounts.tsx';
import { GrowthScene } from './Growth.tsx';
import { OutlookScene } from './Outlook.tsx';
import { ScenariosScene } from './Scenarios.tsx';
import { CompoundScene, MortgageScene } from './Tools.tsx';
import { YearByYearScene } from './YearByYear.tsx';
// The shared editors (account, scenario, assumptions, a plan cell, a life event) are styled by the desk areas' stylesheets.
import '../../app/plan/plan.css.js';
import '../../app/events/events.css.js';
import './plan.css.js';

/**
 * The long-range plan as a reel of seven scenes: the plan through the years with its levers (`/plan`), a
 * year's money with every year as a row (`/plan/years`), the scenarios and two of them compared
 * (`/plan/compare`), the accounts (`/plan/accounts`), account growth by period (`/plan/growth`) and the two
 * calculators (`/plan/tools`, `/plan/mortgage`). The year held on one scene is the year the others open on,
 * and a change being tried stays tried across them until it's saved or discarded.
 */
export default function Plan() {
  const discard = usePlanView((s) => s.discard);
  const setGhost = usePlanView((s) => s.setGhost);
  const setHot = usePlanView((s) => s.setHot);
  // A link from the desk design names the kind of account after the screen: /plan/accounts/cash
  const wanted = useRoute((s) => s.rest[1]);
  const [pin, setPin] = useState<number | null>(null);
  const [bucket, setBucket] = useState<Bucket>(() => GROWTH_GROUPS.find((g) => g.bucket === wanted)?.bucket ?? 'retirement');
  const [tools, setTools] = useState<ToolInputs>(rememberedTools);
  useEffect(() => rememberTools(tools), [tools]);
  // Leaving the area lets go of whatever was being tried or pointed at.
  useEffect(() => () => {
    discard();
    setGhost(null);
    setHot(null);
  }, [discard, setGhost, setHot]);
  const set = (changes: Partial<ToolInputs>) => setTools((v) => ({ ...v, ...changes }));
  return (
    <Reel routed>
      <OutlookScene pin={pin} onPin={setPin} onBucket={setBucket} />
      <YearByYearScene pin={pin} onPin={setPin} />
      <ScenariosScene pin={pin} onPin={setPin} />
      <AccountsScene onBucket={setBucket} />
      <GrowthScene bucket={bucket} onBucket={setBucket} pin={pin} />
      <CompoundScene v={tools} set={set} />
      <MortgageScene v={tools} set={set} />
    </Reel>
  );
}
