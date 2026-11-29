import { useLayoutEffect } from '@ledger/view';
import { useRoute } from '../../app/router.ts';
import { useFrame } from '../frame.ts';
import { Seg } from '../kit.tsx';
import { Amounts } from './Amounts.tsx';
import { Bills } from './Bills.tsx';
import { Categories } from './Categories.tsx';
import './budget.css.js';

type Screen = 'amounts' | 'categories' | 'bills';

/**
 * The budget in the hand, as three screens at the desk's addresses: the amounts through time (`/budget`),
 * the categories (`/budget/categories[/<group>]`) and bills and regular income (`/budget/bills`). Each has
 * its own head; the choice between them sits just under it, at the top of the thumb's reach.
 */
export default function Budget() {
  const { rest, go } = useRoute();
  const { scroller } = useFrame();
  const screen: Screen = rest[0] === 'categories' ? 'categories' : rest[0] === 'bills' ? 'bills' : 'amounts';

  // Another screen opens at its top.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [screen, scroller]);

  const screens = (
    <div className="ph-bud__screens stage">
      <Seg label="Budget screens" value={screen} onChange={(next) => go('budget', ...(next === 'amounts' ? [] : [next]))}
        options={[{ value: 'amounts', label: 'Amounts' }, { value: 'categories', label: 'Categories' }, { value: 'bills', label: 'Bills and income' }]} />
    </div>
  );
  if (screen === 'categories') return <Categories selected={rest[1]} screens={screens} />;
  if (screen === 'bills') return <Bills screens={screens} />;
  return <Amounts screens={screens} />;
}
