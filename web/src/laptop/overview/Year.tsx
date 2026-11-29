import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { groupPace, monthName, monthTitle, type MonthModel } from '../../app/month.ts';
import type { MonthKey } from '../../core/index.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Ledger, Scene, Spans, Tape, useReel, Values, type Piece, type Span } from '../kit.tsx';
import { yearModel } from './model.ts';

/** A cell's amount in whole dollars; nothing where nothing was spent. */
const cash = (n: number): string => (Math.abs(n) < 0.5 ? '' : dollars(n));

/**
 * Twelve months end to end: what each month spent, group by group, as one tape, under the same months'
 * budgets as an outline, so the year's drift from its budget is the difference in their lengths. Under
 * them, the groups by month: every cell is a small tape of its own, filled with how much of that month's
 * budget the group used and capped red when it went over. A group's name lays the year around it; a month's
 * name puts that month on the month's tape.
 */
export function YearScene({ m, staged, onSelect }: { m: MonthModel; staged: MonthKey; onSelect: (month: MonthKey) => void }) {
  const { group, toggle } = useFocus();
  const reel = useReel();
  const [at, setAt] = useState<{ row: string | null; col: number } | null>(null);
  const y = useMemo(() => yearModel(m), [m]);
  const months = y.months;
  const current = m.today.monthKey;
  const focused = group ? y.rows.find((r) => r.id === group) : undefined;

  // The two tapes: the months' spending (the focused group's, when there is one) and the months' budgets.
  const t = useMemo(() => {
    const rows = focused ? [focused] : y.rows;
    const spent: (Piece & { col: number })[] = [], budgets: (Piece & { col: number })[] = [], ends: number[] = [];
    let total = 0;
    months.forEach((s, i) => {
      let first = true;
      const add = (id: string, amount: number, color: string) => {
        if (amount < 0.005) return;
        spent.push({ id: `${i}:${id}`, amount, color, first, col: i });
        first = false;
        total += amount;
      };
      for (const r of rows) add(r.id, r.cells[i].spent, r.color);
      if (!focused) add('other', y.other[i], 'var(--ink-3)');
      ends.push(total);
      const budget = focused ? focused.cells[i].budget : s.budgeted;
      if (budget > 0.5) budgets.push({ id: `b${i}`, amount: budget, color: 'var(--ink)', kind: 'line', col: i });
    });
    const budgeted = budgets.reduce((n, b) => n + b.amount, 0);
    // The month in progress is still filling: where it's headed is hatched after it.
    const last = months[months.length - 1];
    const row = focused ? m.rows.find((r) => r.id === focused.id) : undefined;
    const headed = !last?.month.equals(current) ? undefined : focused ? (row ? groupPace(m, row).headed : undefined) : m.pace.projected;
    const now = focused ? focused.cells[months.length - 1].spent : last?.spent ?? 0;
    const ahead = headed != null && headed > now + 0.5 ? total + headed - now : undefined;
    return { spent, budgets, ends, total, budgeted, ahead, scale: Math.max(1, total, ahead ?? 0, budgeted) * 1.03 };
  }, [y, months, focused, m, current]);

  const dim = at?.col;
  const spentPieces = useMemo(() => t.spent.map((p) => ({ ...p, off: dim != null && p.col !== dim })), [t.spent, dim]);
  const budgetPieces = useMemo(() => t.budgets.map((p) => ({ ...p, off: dim != null && p.col !== dim })), [t.budgets, dim]);
  const spans = useMemo<Span[]>(() => months.map((s, i) => ({
    id: String(i), from: i ? t.ends[i - 1] : 0, to: t.ends[i],
    label: `${monthName(s.month).slice(0, 3)}${s.month.month === 1 && i > 0 ? ` ${s.month.year}` : ''}`,
    on: s.month.equals(staged), read: at?.col === i,
  })).filter((s) => s.to - s.from > 0.005), [months, t.ends, staged, at?.col]);

  const pick = (i: number) => {
    onSelect(months[i].month);
    reel.go('month');
  };

  const row = at?.row ? y.rows.find((r) => r.id === at.row) : undefined;
  const cell = row && at ? row.cells[at.col] : undefined;
  const month = at ? months[at.col] : undefined;
  const value = cell ? cell.spent : month ? (focused ? focused.cells[at!.col].spent : month.spent) : focused ? focused.average : y.average;
  const caption = cell && row && month ? `${row.name}, ${monthTitle(month.month)}${cell.budget > 0.5 ? `, of ${dollars(cell.budget)}` : ''}`
    : month ? `${focused ? `${focused.name}, ` : 'spent in '}${monthTitle(month.month)}${!focused && month.budgeted > 0.5 ? `, of ${dollars(month.budgeted)}` : ''}`
    : focused ? `a month on ${focused.name}, on average` : 'a month, on average';

  return (
    <Scene id="year" name="Twelve months" figure={<Rolling value={value} format={dollars} />} caption={caption}
      aside={(
        <div className="lt-facts">
          <Fact label="Twelve months" tone={t.budgeted > 0.5 && t.total > t.budgeted + 0.5 ? 'warn' : undefined}>
            <strong>{compact(t.total)}</strong>{t.budgeted > 0.5 ? ` of ${compact(t.budgeted)}` : ''}
          </Fact>
          {!focused && y.finished > 0 && <Fact label="Over budget"><strong>{y.over}</strong> of {y.finished} months</Fact>}
          {!focused && y.highest && <Fact label="Highest"><strong>{compact(y.highest.spent)}</strong>, {monthTitle(y.highest.month)}</Fact>}
        </div>
      )}>
      <Channel className="lt-ov-year">
        <Gutter className="label">Budgeted</Gutter>
        <Tape scale={t.scale} pieces={budgetPieces} style={{ '--tape-h': '1.25rem' } as CSSProperties} className="lt-ov-year__budget" />
        <Values figure={compact(t.budgeted)} />

        <Gutter title={focused ? focused.name : 'Spent'} label={months.length ? `${monthTitle(months[0].month)} to now` : undefined} />
        <Tape size="hero" scale={t.scale} pieces={spentPieces} ahead={t.ahead} limit={t.budgeted}
          onPick={(id) => pick(Number(id.slice(0, id.indexOf(':'))))}
          onHot={(id) => setAt(id ? { row: null, col: Number(id.slice(0, id.indexOf(':'))) } : null)} />
        <Values figure={compact(t.total)} />

        <span />
        <Spans scale={t.scale} spans={spans} onPick={(id) => pick(Number(id))} onHot={(id) => setAt(id ? { row: null, col: Number(id) } : null)} />
        <span />

        <span /><Axis scale={t.scale} count={8} /><span />
      </Channel>

      <Ledger>
        <div className="lt-ov-grid" style={{ '--months': months.length, '--rows': y.rows.length + 2 } as CSSProperties} onPointerLeave={() => setAt(null)}>
          <div className="lt-ov-grid__row lt-ov-grid__row--head label">
            <span>Budget groups</span>
            {months.map((s, i) => {
              const on = s.month.equals(staged);
              return (
                <button key={s.month.key} type="button" className={cx('lt-ov-grid__month', on && 'lt-ov-grid__month--on', at?.col === i && 'lt-ov-grid__month--at')}
                  aria-pressed={on} aria-label={monthTitle(s.month)} onClick={() => pick(i)} onPointerEnter={() => setAt({ row: null, col: i })}>
                  {monthName(s.month).slice(0, 3)}
                </button>
              );
            })}
            <span className="lt-ov-grid__num">Usual</span>
            <span className="lt-ov-grid__num">Total</span>
          </div>
          {y.rows.map((r) => (
            <div key={r.id} className={cx('lt-ov-grid__row', !!group && group !== r.id && 'lt-ov-grid__row--dim', at?.row === r.id && 'lt-ov-grid__row--at')} style={{ '--c': r.color } as CSSProperties}>
              <button type="button" className="lt-ov-grid__name" aria-pressed={group === r.id} onClick={() => toggle(r.id)} onPointerEnter={() => setAt(null)}>
                <span className="lt-swatch" />
                <span className="truncate">{r.name}</span>
              </button>
              {r.cells.map((c, i) => {
                const over = c.budget > 0.5 && c.spent > c.budget + 0.5;
                const fill = c.spent < 0.5 ? 0 : c.budget > 0.5 ? Math.min(1, c.spent / c.budget) : Math.min(1, c.spent / r.most) * 0.6;
                return (
                  <span key={i} className={cx('lt-ov-cell num', over && 'lt-ov-cell--over', c.spent < 0.5 && 'lt-ov-cell--none', at?.col === i && 'lt-ov-cell--col')}
                    style={{ '--fill': fill, '--m': i } as CSSProperties} onPointerEnter={() => setAt({ row: r.id, col: i })}>
                    <span className="lt-ov-cell__fill" />
                    <span className="lt-ov-cell__n">{cash(c.spent)}</span>
                  </span>
                );
              })}
              <span className="lt-ov-grid__num num muted">{cash(r.average)}</span>
              <span className="lt-ov-grid__num num">{cash(r.total)}</span>
            </div>
          ))}
          <div className="lt-ov-grid__row lt-ov-grid__row--total">
            <span className="lt-ov-grid__name">Total</span>
            {months.map((s, i) => {
              const over = s.budgeted > 0.5 && s.spent > s.budgeted + 0.5;
              return (
                <span key={s.month.key} className={cx('lt-ov-cell lt-ov-cell--total num', over && 'lt-ov-cell--over', at?.col === i && 'lt-ov-cell--col')}
                  style={{ '--fill': s.budgeted > 0.5 ? Math.min(1, s.spent / s.budgeted) : 0, '--m': i } as CSSProperties} onPointerEnter={() => setAt({ row: null, col: i })}>
                  <span className="lt-ov-cell__fill" />
                  <span className="lt-ov-cell__n">{cash(s.spent)}</span>
                </span>
              );
            })}
            <span className="lt-ov-grid__num num">{cash(y.average)}</span>
            <span className="lt-ov-grid__num num">{cash(y.spent)}</span>
          </div>
        </div>
      </Ledger>
    </Scene>
  );
}
