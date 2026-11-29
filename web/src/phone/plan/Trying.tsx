import { describeDraft } from '../../app/plan/Levers.tsx';
import { usePlanView } from '../../app/plan/view.ts';
import { useLedger } from '../../data/store.ts';
import { Icon } from '../../ui/kit.tsx';

/**
 * What's being tried, with the way to keep it or let it go. It stands at the bottom of the area, on the bar
 * of areas, for as long as something is being tried, wherever the area has been scrolled to: the thumb that
 * moved a lever, carried a sign or took a source out is already there. Plan, Income and Life events share
 * the one change being tried, so they share this.
 */
export function Trying() {
  const draft = usePlanView((s) => s.draft);
  const keep = usePlanView((s) => s.keep);
  const discard = usePlanView((s) => s.discard);
  const current = useLedger((s) => s.current);
  const scenario = useLedger((s) => s.data.activeScenario);
  if (!draft) return null;
  const what = describeDraft(draft, current, scenario);
  return (
    <div className="ph-trying" role="status">
      <span className="ph-trying__hatch" aria-hidden="true" />
      <strong className="ph-trying__text">Trying {what.length ? what.join(', ') : 'a change'}</strong>
      <button type="button" className="ph-btn" onClick={discard}>Discard</button>
      <button type="button" className="ph-btn ph-btn--primary" onClick={keep}>Save changes</button>
    </div>
  );
}

/** Shows every projected amount at today's prices (each year divided by the inflation up to it), or as projected. */
export function TodaysDollars() {
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  return (
    <button type="button" className="ph-chip ph-real" aria-pressed={real} onClick={() => setReal(!real)}>
      <Icon name={real ? 'check_box' : 'check_box_outline_blank'} fill={real} />Today's dollars
    </button>
  );
}
