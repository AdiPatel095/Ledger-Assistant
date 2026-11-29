// Small pieces both sides of the Goals area use: the keys that switch between them, and the bar that keeps
// or puts back what the thumb tried.

import { dollars } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';

/** The area has two sides: what's being filled, and what's being paid down. */
export type Face = 'goals' | 'debts';

/**
 * The two sides as keys at the bottom of the first screen, under the thumb: each carries its own figure,
 * and the one being shown is filled in.
 */
export function FaceKeys({ face, saved, owed, onFace }: { face: Face; saved: number; owed: number; onFace: (face: Face) => void }) {
  return (
    <div className="ph-faces" role="group" aria-label="Goals or debts">
      <button type="button" className="ph-face" aria-pressed={face === 'goals'} onClick={() => onFace('goals')}>
        <span className="ph-face__name">Goals</span>
        <span className="ph-face__figure figure num">{dollars(saved)}</span>
        <span className="ph-face__word">saved</span>
      </button>
      <button type="button" className="ph-face" aria-pressed={face === 'debts'} onClick={() => onFace('debts')}>
        <span className="ph-face__name">Debts</span>
        <span className="ph-face__figure figure num">{dollars(owed)}</span>
        <span className="ph-face__word">owed</span>
      </button>
    </div>
  );
}

/** What the thumb tried, to keep or to put back: at the bottom of what's being tried, in place of the keys. */
export function TryBar({ keep, back, tone, onKeep, onBack }: { keep: string; back: string; tone?: 'warn'; onKeep: () => void; onBack: () => void }) {
  return (
    <div className="ph-try" role="group" aria-label="Keep it or put it back">
      <button type="button" className="ph-btn" onClick={onBack}>{back}</button>
      <button type="button" className={cx('ph-btn ph-btn--primary', tone && 'ph-try__warn')} onClick={onKeep}>{keep}</button>
    </div>
  );
}
