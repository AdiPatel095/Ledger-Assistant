import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { monthName, type MonthModel } from '../../app/month.ts';
import { breakdown, type Narrow } from '../../app/spending/model.ts';
import { dollars } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { stay, still } from '../gestures.ts';
import { AreaKey, Deck, Line, useRows } from '../kit.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/** Where one piece of a group's bar is, from its group's top left. */
interface Part { el: HTMLElement; x: number; y: number; w: number }

/**
 * The break. A group's bar is built from its subcategories; when the group opens, each piece drops out of
 * the bar and lands as a bar of its own on its subcategory's line, and when it closes the pieces go back
 * up into the bar. Pieces are marked `data-part="<subcategory>"` inside an element marked `data-g`.
 */
function useBreak(box: RefObject<HTMLElement | null>, open: string | null, month: string): void {
  const was = useRef<{ open: string | null; month: string; parts: Map<string, Part> } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const parts = new Map<string, Part>();
    for (const g of el.querySelectorAll<HTMLElement>('[data-g]')) {
      const frame = g.getBoundingClientRect();
      for (const p of g.querySelectorAll<HTMLElement>('[data-part]')) {
        const r = p.getBoundingClientRect();
        parts.set(`${g.dataset.g}/${p.dataset.part}`, { el: p, x: r.left - frame.left, y: r.top - frame.top, w: r.width });
      }
    }
    const before = was.current;
    was.current = { open, month, parts };
    if (!before || before.month !== month || before.open === open || still()) return;
    const tokens = getComputedStyle(el);
    let turn = 0;
    for (const [id, now] of parts) {
      const old = before.parts.get(id);
      const g = id.slice(0, id.indexOf('/'));
      if (!old || old.el === now.el || (g !== open && g !== before.open) || now.w < 0.5) continue;
      const falls = g === open;
      const frames = [{ transform: `translate(${old.x - now.x}px, ${old.y - now.y}px) scaleX(${old.w / now.w})` }, { transform: 'none' }];
      const options = { duration: falls ? 640 : 460, delay: turn++ * (falls ? 38 : 16), fill: 'backwards' as const };
      try {
        now.el.animate(frames, { ...options, easing: tokens.getPropertyValue(falls ? '--ph-land' : '--ph-settle').trim() || 'ease-out' });
      } catch {
        now.el.animate(frames, { ...options, easing: 'ease-out' });
      }
    }
  });
}

/**
 * Where the month's money went: every budget group as one bar on a shared scale, built from its
 * subcategories, with the group's budget as the line across it. A touch on a group puts it in focus (the
 * month above and the list stack around it) and breaks its bar open: the pieces drop onto lines of their
 * own, each measured against the group's budget. A subcategory narrows the transactions to it.
 */
export const Breakdown = memo(function Breakdown({ m, narrow, onNarrow }: {
  m: MonthModel;
  narrow: Narrow;
  onNarrow: (narrow: Narrow) => void;
}) {
  const { group, toggle, set } = useFocus();
  const { scroller } = useFrame();
  const groups = useMemo(() => breakdown(m), [m]);
  const focused = group ? m.rows.find((r) => r.id === group) : undefined;
  // One scale for every group, so the bars compare; the group in focus is drawn to its own.
  const most = Math.max(1, ...m.rows.map((r) => Math.max(r.budget, r.spent)));
  const s = m.summary;
  const name = monthName(m.month);
  const list = useRows<HTMLDivElement>(`${m.month.key}/${focused?.id ?? ''}/${groups.length}`);
  useBreak(list, focused?.id ?? null, m.month.key);

  return (
    <Deck title="Where it went" detail={name}>
      {groups.length === 0 && s.uncategorized < 0.005 ? (
        <p className="ph-sp-none">No budget or spending in {name} yet.</p>
      ) : (
        <div ref={list} className="ph-sp-groups">
          {groups.map((g) => {
            const { row } = g;
            const open = focused?.id === row.id;
            const budgeted = row.budget > 0.5;
            const over = budgeted && row.spent > row.budget + 0.5;
            const scale = open ? Math.max(row.budget, row.spent, 1) : most;
            return (
              <div key={row.id} data-row={row.id} data-g={row.id} className={cx('ph-sp-grp', open && 'ph-sp-grp--open', !!focused && !open && 'ph-sp-grp--dim')} style={{ '--c': g.color } as CSSProperties}>
                <button type="button" className="ph-sp-grp__head" aria-expanded={open} onClick={(e) => { stay(e.currentTarget, scroller.current); toggle(row.id); }}>
                  <span className="ph-sp-grp__top">
                    <i />
                    <span className="ph-sp-grp__name truncate">{row.category.name}</span>
                    <span className={cx('ph-sp-grp__nums num', over && 'neg')}>
                      <strong>{dollars(row.spent)}</strong>{budgeted ? ` of ${dollars(row.budget)}` : ', no budget'}
                    </span>
                  </span>
                  <span className="ph-sp-track" aria-hidden="true">
                    {budgeted && <span className="ph-sp-track__room" style={{ width: pct(row.budget / scale) }} />}
                    <span className="ph-sp-track__stack" style={{ width: pct(row.spent / scale) }}>
                      {open ? <span className="ph-sp-track__whole" /> : g.subs.filter((sub) => sub.total > 0.005).map((sub) => (
                        <span key={sub.id} data-part={sub.id} className="ph-sp-seg" style={{ flexGrow: sub.total }} />
                      ))}
                    </span>
                    {over && <span className="ph-sp-track__over" style={{ left: pct(row.budget / scale), width: pct((row.spent - row.budget) / scale) }} />}
                    {budgeted && <span className="ph-sp-track__line" style={{ left: pct(row.budget / scale) }} />}
                  </span>
                </button>
                {open && (
                  <div className="ph-sp-subs">
                    {g.subs.map((sub) => (
                      <button key={sub.id} type="button" className="ph-sp-sub" aria-pressed={narrow === sub.id} onClick={() => onNarrow(narrow === sub.id ? null : sub.id)}>
                        <span className="ph-sp-sub__top">
                          <span className="truncate">{sub.name}</span>
                          <span className="ph-sp-sub__count num">{sub.count}</span>
                          <span className={cx('ph-sp-sub__total num', sub.total < -0.005 && 'pos')}>{dollars(sub.total)}</span>
                        </span>
                        <span className="ph-sp-track ph-sp-track--sub" aria-hidden="true">
                          {sub.total > 0.005 && <span data-part={sub.id} className="ph-sp-seg ph-sp-seg--own" style={{ width: pct(sub.total / scale) }} />}
                          {budgeted && <span className="ph-sp-track__line" style={{ left: pct(row.budget / scale) }} />}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {s.uncategorized > 0.005 && (
            <button type="button" data-row="none" className="ph-sp-unsorted" aria-pressed={narrow === ''} onClick={() => { set(null); onNarrow(narrow === '' ? null : ''); }}>
              <span className="ph-sp-grp__name">No category yet</span>
              <strong className="num">{dollars(s.uncategorized)}</strong>
            </button>
          )}
        </div>
      )}
      {(groups.length > 0 || s.uncategorized > 0.005) && (
        <Line label={<strong>Total</strong>} value={`${dollars(s.spent)} of ${dollars(s.budgeted)}`} tone={s.left < -0.5 ? 'neg' : undefined}
          sub={`${dollars(Math.abs(s.left))} ${s.left < -0.5 ? 'over' : m.month.isBefore(m.today.monthKey) ? 'under' : 'left'}`} />
      )}
      <AreaKey to="budget" />
    </Deck>
  );
});
