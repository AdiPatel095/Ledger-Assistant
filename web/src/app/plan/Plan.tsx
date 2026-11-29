import { useRoute } from '../router.ts';
import { Compare } from './Compare.tsx';
import { screenOf } from './Head.tsx';
import { Outlook } from './Outlook.tsx';
import { Tools } from './Tools.tsx';
import './plan.css.js';

/**
 * The long-range plan. Its front is the plan through the years with everything that shapes it; the other
 * screens are two scenarios side by side (/plan/compare) and the calculators (/plan/tools). Income and
 * Accounts have their own areas; the router sends /plan/income and /plan/accounts there.
 */
export default function Plan() {
  const rest = useRoute((s) => s.rest);
  switch (screenOf(rest)) {
    case 'compare': return <Compare />;
    case 'tools': return <Tools />;
    default: return <Outlook />;
  }
}
