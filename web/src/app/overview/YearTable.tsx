import { useMemo, useState, type CSSProperties } from '@ledger/view';
import type { MonthKey } from '../../core/index.ts';
import { brief, dollars } from '../../ui/format.ts';
import { cx, Panel } from '../../ui/kit.tsx';
import { useFocus } from '../focus.ts';
import { catColor, monthName, monthTitle, type MonthModel } from '../month.ts';

/**
 * Twelve months as a table: budget groups down, months across, what each spent in each. Every cell fills
 * from the bottom with how much of that month's budget the group used, and caps in red when it went over,
 * so the table reads as a pattern before it reads as numbers. A group's name stacks the page around it; a
 * month's name puts that month on the stage.
 */
export function YearTable({ m, staged, onSelect }: { m: MonthModel; staged: MonthKey; onSelect: (month: MonthKey) => void }) {
  const { group, toggle } = useFocus();
  const [at, setAt] = useState<{ row: string; col: number } | null>(null);
  const months = m.year;
  const current = m.today.monthKey;
  const complete = months.filter((s) => !s.month.equals(current));

  const rows = useMemo(() => m.data.categories.filter((c) => !c.archived).map((c) => {
    const cells = months.map((s) => {
      const row = s.categories.find((r) => r.id === c.id);
      return { spent: row?.spent ?? 0, budget: row?.budget ?? 0 };
    });
    const total = cells.reduce((n, cell) => n + cell.spent, 0);
    const past = cells.filter((_, i) => !months[i].month.equals(current));
    return {
      id: c.id, name: c.name, color: catColor(c.color), cells, total,
      average: past.length ? past.reduce((n, cell) => n + cell.spent, 0) / past.length : 0,
      most: Math.max(1, ...cells.map((cell) => cell.spent)),
      shown: cells.some((cell) => cell.budget > 0.5 || Math.abs(cell.spent) > 0.5),
    };
  }).filter((r) => r.shown).sort((a, b) => b.total - a.total), [m.data, months, current]);

  const average = complete.length ? complete.reduce((n, s) => n + s.spent, 0) / complete.length : 0;
  const hovered = at ? rows.find((r) => r.id === at.row) : undefined;
  const cell = hovered && at ? hovered.cells[at.col] : undefined;
  const detail = hovered && cell && at
    ? `${hovered.name}, ${monthTitle(months[at.col].month)}: ${dollars(cell.spent)}${cell.budget > 0.5 ? ` of ${dollars(cell.budget)}` : ''}`
    : `${dollars(average)} a month on average`;

  return (
    <Panel title="Twelve months" detail={detail} scroll>
      <div className="yt" style={{ '--months': months.length } as CSSProperties} onPointerLeave={() => setAt(null)}>
        <span />
        {months.map((s, i) => {
          const on = s.month.equals(staged);
          return (
            <button key={s.month.key} type="button" className={cx('yt__month label', on && 'yt__month--on', at?.col === i && 'yt__month--at')}
              aria-pressed={on} onClick={() => onSelect(s.month)} title={`Put ${monthTitle(s.month)} on the stage`}>
              {monthName(s.month).slice(0, 3)}
              {s.month.month === 1 && i > 0 && <span className="yt__yr">{s.month.year}</span>}
            </button>
          );
        })}
        <span className="yt__month yt__month--avg label">Usual</span>

        {rows.map((r) => (
          <div key={r.id} className={cx('yt__row', !!group && group !== r.id && 'yt__row--dim', at?.row === r.id && 'yt__row--at')} style={{ '--c': r.color } as CSSProperties}>
            <button type="button" className="yt__name" aria-pressed={group === r.id} onClick={() => toggle(r.id)}>
              <span className="row__dot" style={{ background: r.color }} />
              <span className="truncate">{r.name}</span>
            </button>
            {r.cells.map((c, i) => {
              const over = c.budget > 0.5 && c.spent > c.budget + 0.5;
              const fill = c.spent < 0.5 ? 0 : c.budget > 0.5 ? Math.min(1, c.spent / c.budget) : Math.min(1, c.spent / r.most) * 0.6;
              return (
                <span key={i} className={cx('yt__cell num', over && 'yt__cell--over', c.spent < 0.5 && 'yt__cell--none', at?.col === i && 'yt__cell--col')}
                  style={{ '--fill': fill, '--m': i } as CSSProperties}
                  onPointerEnter={() => setAt({ row: r.id, col: i })}>
                  <span className="yt__fill" />
                  <span className="yt__n">{brief(c.spent)}</span>
                </span>
              );
            })}
            <span className="yt__avg num">{brief(r.average)}</span>
          </div>
        ))}

        <div className="yt__row yt__row--total">
          <span className="yt__name yt__name--total">Total</span>
          {months.map((s, i) => {
            const over = s.budgeted > 0.5 && s.spent > s.budgeted + 0.5;
            return (
              <span key={s.month.key} className={cx('yt__cell yt__cell--total num', over && 'yt__cell--over', at?.col === i && 'yt__cell--col')}
                style={{ '--fill': s.budgeted > 0.5 ? Math.min(1, s.spent / s.budgeted) : 0, '--m': i } as CSSProperties}
                title={`${monthTitle(s.month)}: ${dollars(s.spent)}${s.budgeted > 0.5 ? ` of ${dollars(s.budgeted)}` : ''}`}>
                <span className="yt__fill" />
                <span className="yt__n">{brief(s.spent)}</span>
              </span>
            );
          })}
          <span className="yt__avg num">{brief(average)}</span>
        </div>
      </div>
    </Panel>
  );
}
