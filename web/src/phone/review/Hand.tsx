import { useEffect, useRef, type CSSProperties, type PointerEvent } from '@ledger/view';
import { catColor, relativeDate } from '../../app/month.ts';
import { span } from '../../app/review/model.ts';
import { sign, sureness } from '../../app/spending/describe.ts';
import type { LedgerData, ReviewGroup } from '../../core/index.ts';
import { money } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { still } from '../gestures.ts';
import { Press } from '../kit.tsx';

/** How far the merchant in hand has to be swiped before letting go acts, in px. */
const MARK = 116;

/**
 * The merchant in hand: the one being decided, at the foot of the screen where the thumb is. What it is,
 * how much, when, the category suggested and how sure the classifier was. Its block in the pile above is
 * its money to scale, hatched because it is only suggested.
 *
 * Swiped to the right it is confirmed: its block's hatching turns solid as the swipe nears its mark
 * (`--rev-yes` on the block), and past it the merchant goes off to the right and is filed. Swiped to the
 * left it opens the choice of category.
 * Both are buttons too. A touch (or a press and hold) on its name shows its charges one by one. Without a
 * suggestion a swipe to the right gives a little and comes back.
 */
export function Hand({ g, data, year, onConfirm, onChoose, onCharges }: {
  g: ReviewGroup;
  data: LedgerData;
  /** This year: dates in it are written without it. */
  year: number;
  onConfirm: (g: ReviewGroup) => void;
  onChoose: () => void;
  onCharges: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const s = useRef<{ id: number; x: number; y: number; t: number; on: boolean; dx: number } | null>(null);
  const swiped = useRef(false);
  const leaving = useRef(0);
  const live = useRef({ g, onConfirm });
  live.current = { g, onConfirm };
  const ready = g.categoryId !== undefined;
  const group = data.group(g.categoryId);
  const sure = sureness(g.suggestedBy, g.confidence, ready);
  const income = g.kind === 'income';
  const word = g.count > 1 ? `Confirm ${g.count}` : 'Confirm';

  const set = (dx: number) => {
    const el = row.current;
    if (!el) return;
    const t = Math.min(1, Math.abs(dx) / MARK);
    el.style.setProperty('--x', `${dx}px`);
    el.style.setProperty('--t', String(t));
    el.dataset.side = dx > 0 ? 'yes' : dx < 0 ? 'choose' : '';
    fill(dx > 0 && ready ? t : 0);
  };
  /** How far the merchant's block in the pile has turned from hatched to solid (0…1). */
  const fill = (t: number) => row.current?.closest('.ph-rev')?.querySelector<HTMLElement>('.ph-rev-block--on')?.style.setProperty('--rev-yes', String(t));
  /** Confirmed: it goes off to the right, and is filed once it has gone. */
  const leave = () => {
    const el = row.current;
    if (!ready || leaving.current) return;
    if (still() || !el) return onConfirm(g);
    el.dataset.side = 'yes';
    el.style.setProperty('--t', '1');
    fill(1);
    el.dataset.state = 'gone';
    leaving.current = window.setTimeout(() => {
      leaving.current = 0;
      live.current.onConfirm(live.current.g);
    }, 210);
  };
  // Put away while it is still on its way out (another merchant picked, the area left): it is filed all the same.
  useEffect(() => () => {
    if (!leaving.current) return;
    clearTimeout(leaving.current);
    leaving.current = 0;
    live.current.onConfirm(live.current.g);
  }, []);

  const finish = (commit: boolean) => {
    const st = s.current, el = row.current;
    s.current = null;
    if (!st?.on || !el) return;
    const far = Math.abs(st.dx) >= MARK || (Math.abs(st.dx) > 28 && Math.abs(st.dx) / Math.max(1, performance.now() - st.t) > 0.5);
    if (commit && far && st.dx > 0 && ready) return leave();
    el.dataset.state = 'back';
    set(0);
    window.setTimeout(() => { if (el.dataset.state === 'back') delete el.dataset.state; }, 520);
    if (commit && far && st.dx < 0) onChoose();
  };

  return (
    <div ref={row} className={cx('ph-rev-hand', !ready && 'ph-rev-hand--open')} style={{ '--c': group ? catColor(group.color) : undefined } as CSSProperties}>
      <div className="ph-rev-hand__under ph-rev-hand__under--yes" aria-hidden="true"><Icon name={ready ? 'check' : 'help'} fill /><span>{ready ? 'Confirm' : 'Choose first'}</span></div>
      <div className="ph-rev-hand__under ph-rev-hand__under--choose" aria-hidden="true"><span>Choose</span><Icon name="category" fill /></div>
      <div className="ph-rev-hand__top"
        onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
          swiped.current = false;
          if (leaving.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
          s.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), on: false, dx: 0 };
        }}
        onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
          const st = s.current;
          if (!st || e.pointerId !== st.id) return;
          const dx = e.clientX - st.x, dy = e.clientY - st.y;
          if (!st.on) {
            if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return;
            st.on = true;
            swiped.current = true;
            if (row.current) row.current.dataset.state = 'drag';
          }
          // To the right it follows the thumb (or only gives, with nothing to confirm); to the left it stiffens past the mark.
          st.dx = dx > 0 ? (ready ? dx : dx * 0.2) : -Math.min(-dx, MARK + (-dx - MARK) * 0.25);
          set(st.dx);
        }}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onClickCapture={(e) => {
          if (!swiped.current) return;
          swiped.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}>
        <Press className="ph-rev-hand__what" onTap={onCharges} onHold={onCharges} label={`${g.merchant}, ${sign(income)}${money(g.total)}: see ${g.count === 1 ? 'the charge' : `the ${g.count} charges`}`}>
          <span className="ph-rev-hand__line">
            <span className="ph-rev-hand__name title truncate">{g.merchant}</span>
            <span className={cx('ph-rev-hand__total figure num', income && 'pos')}>{sign(income)}{money(g.total)}</span>
          </span>
          <span className="ph-rev-hand__line small">
            <span className="muted truncate">{g.count === 1 ? relativeDate(g.first) : span(g, year)}</span>
            <span className={cx('ph-rev-hand__sure', sure.unsure ? 'warn' : 'muted')}>{sure.text}</span>
          </span>
        </Press>
        <div className="ph-rev-hand__act">
          <button type="button" className="ph-rev-cat" onClick={onChoose} aria-label={ready ? `Filed under ${data.path(g.categoryId)}: choose another category` : 'Choose a category'}>
            <i />
            <span className="truncate">{ready ? data.path(g.categoryId) ?? 'A category' : 'Choose a category'}</span>
            <Icon name="expand_more" />
          </button>
          <button type="button" className="ph-btn ph-btn--primary" disabled={!ready} onClick={leave}><Icon name="check" />{word}</button>
        </div>
      </div>
    </div>
  );
}
