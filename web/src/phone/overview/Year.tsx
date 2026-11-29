import { useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { catColor, monthName, monthTitle, type MonthModel } from '../../app/month.ts';
import type { MonthKey } from '../../core/index.ts';
import { dollars } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { useScrub, type ScrubPoint } from '../gestures.ts';
import { Deck, Readout } from '../kit.tsx';

/**
 * Twelve months as a pattern: budget groups down, months across. Every cell fills from the bottom with how
 * much of that month's budget the group used, and caps in red when it went over. There is no room for a
 * number in a cell and no pointer to rest on one, so the thumb reads them: touch a cell (or run across
 * them) and the readout above says what it holds; "Open" then puts that month on the stage, stacked
 * around that group.
 */
export function Year({ m, staged, onSelect }: { m: MonthModel; staged: MonthKey; onSelect: (month: MonthKey) => void }) {
  const { set } = useFocus();
  const { toTop } = useFrame();
  const [at, setAt] = useState<{ row: string; col: number } | null>(null);
  const last = useRef<string>('');
  const fade = useRef(0);
  const months = m.year;
  const current = m.today.monthKey;
  const complete = months.filter((s) => !s.month.equals(current));

  const rows = useMemo(() => m.data.categories.filter((c) => !c.archived).map((c) => {
    const cells = months.map((s) => {
      const row = s.categories.find((r) => r.id === c.id);
      return { spent: row?.spent ?? 0, budget: row?.budget ?? 0 };
    });
    const past = cells.filter((_, i) => !months[i].month.equals(current));
    return {
      id: c.id, name: c.name, color: catColor(c.color), cells,
      total: cells.reduce((n, cell) => n + cell.spent, 0),
      average: past.length ? past.reduce((n, cell) => n + cell.spent, 0) / past.length : 0,
      most: Math.max(1, ...cells.map((cell) => cell.spent)),
      shown: cells.some((cell) => cell.budget > 0.5 || Math.abs(cell.spent) > 0.5),
    };
  }).filter((r) => r.shown).sort((a, b) => b.total - a.total), [m.data, months, current]);

  useEffect(() => () => clearTimeout(fade.current), []);

  const average = complete.length ? complete.reduce((n, s) => n + s.spent, 0) / complete.length : 0;
  const TOTAL = 'total';
  const row = at && at.row !== TOTAL ? rows.find((r) => r.id === at.row) : undefined;
  const month = at ? months[at.col] : undefined;
  const cell = row && at ? row.cells[at.col] : month ? { spent: month.spent, budget: month.budgeted } : undefined;

  const where = (p: ScrubPoint) => {
    const el = document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>('[data-c]');
    return el ? { row: el.dataset.r!, col: Number(el.dataset.c) } : null;
  };
  const scrub = useScrub({
    onRead: (p) => {
      const now = where(p);
      if (!now || `${now.row}/${now.col}` === last.current) return;
      last.current = `${now.row}/${now.col}`;
      clearTimeout(fade.current);
      setAt(now);
    },
    // The reading stays a while after the thumb lifts, so "Open" can be reached.
    onEnd: () => {
      clearTimeout(fade.current);
      fade.current = window.setTimeout(() => { last.current = ''; setAt(null); }, 9000);
    },
  });

  return (
    <Deck title="Twelve months" className="ph-year">
      <Readout
        value={dollars(cell ? cell.spent : average)}
        tone={cell && cell.budget > 0.5 && cell.spent > cell.budget + 0.5 ? 'neg' : undefined}
        caption={cell && month
          ? `${row ? row.name : 'Everything'}, ${monthTitle(month.month)}${cell.budget > 0.5 ? `, of ${dollars(cell.budget)}` : ''}${row ? `; usually ${dollars(row.average)}` : ''}`
          : 'a month on average'}
        action={month && (
          <button type="button" className="ph-btn ph-btn--primary"
            onClick={() => { onSelect(month.month); set(row ? row.id : null); toTop(); }}>
            Open
          </button>
        )}
      />
      <div className="ph-yr" style={{ '--months': months.length } as CSSProperties} {...scrub}>
        <span />
        {months.map((s, i) => (
          <span key={s.month.key} className={cx('ph-yr__month label', s.month.equals(staged) && 'ph-yr__month--on', at?.col === i && 'ph-yr__month--at', s.month.month === 1 && i > 0 && 'ph-yr__month--jan')}>
            {monthName(s.month).slice(0, 1)}
          </span>
        ))}
        {rows.map((r) => (
          <div key={r.id} className={cx('ph-yr__row', at?.row === r.id && 'ph-yr__row--at')} style={{ '--c': r.color } as CSSProperties}>
            <span className="ph-yr__name"><i style={{ background: r.color }} /><span className="truncate">{r.name}</span></span>
            {r.cells.map((c, i) => {
              const over = c.budget > 0.5 && c.spent > c.budget + 0.5;
              const fill = c.spent < 0.5 ? 0 : c.budget > 0.5 ? Math.min(1, c.spent / c.budget) : Math.min(1, c.spent / r.most) * 0.6;
              return (
                <span key={i} data-r={r.id} data-c={i}
                  className={cx('ph-yr__cell', over && 'ph-yr__cell--over', c.spent < 0.5 && 'ph-yr__cell--none', at?.col === i && 'ph-yr__cell--col', at?.row === r.id && at.col === i && 'ph-yr__cell--at')}
                  style={{ '--fill': fill, '--m': i } as CSSProperties}>
                  <span className="ph-yr__fill" />
                </span>
              );
            })}
          </div>
        ))}
        <div className={cx('ph-yr__row ph-yr__row--total', at?.row === TOTAL && 'ph-yr__row--at')}>
          <span className="ph-yr__name">Total</span>
          {months.map((s, i) => {
            const over = s.budgeted > 0.5 && s.spent > s.budgeted + 0.5;
            return (
              <span key={s.month.key} data-r={TOTAL} data-c={i}
                className={cx('ph-yr__cell', over && 'ph-yr__cell--over', at?.col === i && 'ph-yr__cell--col', at?.row === TOTAL && at.col === i && 'ph-yr__cell--at')}
                style={{ '--fill': s.budgeted > 0.5 ? Math.min(1, s.spent / s.budgeted) : 0, '--m': i } as CSSProperties}>
                <span className="ph-yr__fill" />
              </span>
            );
          })}
        </div>
      </div>
    </Deck>
  );
}
