import { LayoutGroup, motion } from '@ledger/motion';
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { dollars, plural } from '../../ui/format.ts';
import { cx, Panel } from '../../ui/kit.tsx';
import { useFocus } from '../focus.ts';
import { monthName, type MonthModel } from '../month.ts';
import { breakdown, type Narrow } from './model.ts';
import type { Hot } from './Spending.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;
const spring = { type: 'spring' as const, stiffness: 360, damping: 36 };

/**
 * Where the month's money went: every budget group as one bar on a shared scale, built from its
 * subcategories, with the group's budget as the line across it. Put a group in focus and the breakdown
 * re-stacks around it: the group rises to the top, its bar comes apart, and each subcategory's piece lands
 * as a bar of its own, measured against the group's budget. A subcategory narrows the transactions to it.
 */
export const Breakdown = memo(function Breakdown({ m, narrow, onNarrow, hot }: {
  m: MonthModel;
  narrow: Narrow;
  onNarrow: (narrow: Narrow) => void;
  /** The transaction under the pointer in the list. */
  hot: Hot | null;
}) {
  const { group, toggle, set } = useFocus();
  const [at, setAt] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const focused = group ? m.rows.find((r) => r.id === group) : undefined;

  const groups = useMemo(() => breakdown(m), [m]);

  // One scale for every group, so the bars compare; the group in focus is drawn to its own.
  const most = Math.max(1, ...m.rows.map((r) => Math.max(r.budget, r.spent)));
  const ordered = focused ? [...groups.filter((g) => g.row.id === focused.id), ...groups.filter((g) => g.row.id !== focused.id)] : groups;
  const pointed = at ?? hot?.sub ?? null;
  const read = pointed ? groups.flatMap((g) => g.subs).find((s) => s.id === pointed) : undefined;
  const s = m.summary;

  // The group in focus rises to the top; bring the top into view with it.
  useLayoutEffect(() => {
    if (focused && scroller.current) scroller.current.scrollTop = 0;
  }, [focused?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Panel title="Where it went" className="sp-where"
      detail={read ? `${read.name}: ${dollars(read.total)} in ${plural(read.count, 'purchase')}` : `${monthName(m.month)}, by subcategory`}>
      {groups.length === 0 && s.uncategorized < 0.005 ? (
        <p className="empty">No budget or spending in {monthName(m.month)} yet. Set budgets in Budget, or add a purchase.</p>
      ) : (
        <>
          <motion.div ref={scroller} layoutScroll className="sp-scroll" onPointerLeave={() => setAt(null)}>
            <LayoutGroup id="sp-where">
              <div className="sp-groups">
                {ordered.map((g) => {
                  const { row } = g;
                  const open = focused?.id === row.id;
                  const budgeted = row.budget > 0.5;
                  const over = budgeted && row.spent > row.budget + 0.5;
                  const scale = open ? Math.max(row.budget, row.spent, 1) : most;
                  return (
                    <motion.div key={row.id} layout="position" transition={spring}
                      className={cx('sp-grp', open && 'sp-grp--open', !!focused && !open && 'sp-grp--dim', hot?.group === row.id && 'sp-grp--lit')}
                      style={{ '--c': g.color } as CSSProperties}>
                      <button type="button" className="sp-grp__head" aria-pressed={open} onClick={() => toggle(row.id)}
                        title={open ? 'Show every group' : `Stack the page around ${row.category.name}`}>
                        <span className="row__dot" style={{ background: g.color }} />
                        <span className="sp-grp__name truncate">{row.category.name}</span>
                        <span className={cx('sp-grp__nums num', over && 'neg')}>
                          <strong>{dollars(row.spent)}</strong>
                          {budgeted ? ` of ${dollars(row.budget)}` : ', no budget'}
                        </span>
                      </button>
                      <div className="sp-grp__track">
                        {budgeted && <span className="sp-grp__room" style={{ width: pct(row.budget / scale) }} />}
                        <span className="sp-grp__stack" style={{ width: pct(row.spent / scale) }}>
                          {open ? <span className="sp-grp__whole" /> : g.subs.filter((sub) => sub.total > 0.005).map((sub) => (
                            <motion.span key={sub.id} layoutId={`sp-seg-${row.id}-${sub.id}`} transition={spring}
                              className={cx('sp-seg', pointed === sub.id && 'sp-seg--hot')} style={{ flexGrow: sub.total }}
                              onPointerEnter={() => setAt(sub.id)} />
                          ))}
                        </span>
                        {over && <span className="sp-grp__over" style={{ left: pct(row.budget / scale), width: pct((row.spent - row.budget) / scale) }} />}
                        {budgeted && <span className="sp-grp__line" style={{ left: pct(row.budget / scale) }} />}
                      </div>
                      <div className="sp-subs">
                        {g.subs.map((sub) => (
                          <button key={sub.id} type="button" className={cx('sp-sub', open && 'sp-sub--bar', pointed === sub.id && 'sp-sub--hot')}
                            aria-pressed={narrow === sub.id} title={narrow === sub.id ? 'Show the whole group' : `Show only ${sub.name}`}
                            onPointerEnter={() => setAt(sub.id)}
                            onClick={() => { if (!open) set(row.id); onNarrow(narrow === sub.id ? null : sub.id); }}>
                            <span className="truncate">{sub.name}</span>
                            <span className="sp-sub__count num">{sub.count}</span>
                            {open && (
                              <span className="sp-sub__slot">
                                {sub.total > 0.005 && <motion.span layoutId={`sp-seg-${row.id}-${sub.id}`} transition={spring} className="sp-seg sp-seg--own" style={{ width: pct(sub.total / scale) }} />}
                                {budgeted && <span className="sp-sub__line" style={{ left: pct(row.budget / scale) }} />}
                              </span>
                            )}
                            <span className={cx('num', sub.total < -0.005 && 'pos')}>{dollars(sub.total)}</span>
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            </LayoutGroup>
            {s.uncategorized > 0.005 && (
              <button type="button" className="sp-unsorted" aria-pressed={narrow === ''} onClick={() => { set(null); onNarrow(narrow === '' ? null : ''); }}>
                <span className="sp-grp__name">No category yet</span>
                <span className="num"><strong>{dollars(s.uncategorized)}</strong></span>
              </button>
            )}
          </motion.div>
          <div className="sp-where__total">
            <span>Total</span>
            <span className={cx('num', s.left < -0.5 && 'neg')}>
              {dollars(s.spent)} of {dollars(s.budgeted)}, {dollars(Math.abs(s.left))} {s.left < -0.5 ? 'over' : m.month.isBefore(m.today.monthKey) ? 'under' : 'left'}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
});
