import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { groupPace, monthName, monthTitle } from '../../app/month.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Scene, Spans, Tape, useKeys, useReel, useScene, Values, type Piece, type Span } from '../kit.tsx';
import { groupHistory, shade, whole, yearTable } from './model.ts';
import type { Shared } from './Spending.tsx';

/** What the pointer is on: a month, a budget group, or one group's month. */
interface At { col?: number; row?: string }

/**
 * A calendar year. The tape is the year's spending laid group by group, each group's stretch ruled into its
 * months, against the mark of what the months so far budgeted; resting on a month in the table lights that
 * month's slice in every group. A group that's opened takes the tape for itself: its own year, month by
 * month, built from its subcategories. Under it the same year as numbers. A month's name puts that month in
 * view; a cell does that and cuts the month's list to its group.
 */
export function YearScene({ s }: { s: Shared }) {
  const { current, now, m } = s;
  const { group, toggle, set } = useFocus();
  const { on } = useScene();
  const reel = useReel();
  const [year, setYear] = useState(m.month.year);
  const [at, setAt] = useState<At | null>(null);
  useEffect(() => setYear(m.month.year), [m.month.year]);
  const thisMonth = now.today.monthKey;
  const table = useMemo(() => yearTable(current, year, thisMonth), [current, year, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const { months, gone, lines } = table;
  const focused = group ? lines.find((l) => l.id === group) : undefined;
  const staged = m.month.year === year ? m.month.month - 1 : -1;

  // The tape: every group's months end to end, or the open group's months built from its subcategories.
  const t = useMemo(() => {
    const pieces: (Piece & At)[] = [];
    const spans: Span[] = [];
    let total = 0;
    if (focused) {
      const subs = groupHistory(table.y, year, focused.id);
      months.forEach((sm, i) => {
        const from = total;
        let first = true;
        subs.forEach((x, k) => {
          const amount = x.byMonth[i];
          if (amount < 0.5) return;
          pieces.push({ id: `${i}:${x.id}`, amount, color: shade(focused.color, k), label: x.name, first, col: i, row: focused.id });
          first = false;
          total += amount;
        });
        if (total - from > 0.5) spans.push({ id: String(i), from, to: total, label: monthName(sm.month).slice(0, 3) });
      });
    } else {
      for (const l of lines) {
        const from = total;
        let first = true;
        l.cells.forEach((c, i) => {
          if (c.spent < 0.5) return;
          pieces.push({ id: `${l.id}:${i}`, amount: c.spent, color: l.color, first, col: i, row: l.id });
          first = false;
          total += c.spent;
        });
        if (total - from > 0.5) spans.push({ id: l.id, from, to: total, label: l.name });
      }
      let first = true;
      table.unsorted.forEach((v, i) => {
        if (v < 0.5) return;
        pieces.push({ id: `:${i}`, amount: v, color: 'var(--ink-3)', first, col: i, row: '' });
        first = false;
        total += v;
      });
    }
    // Where the month in progress is headed, as its months usually go.
    let ahead: number | undefined;
    if (year === thisMonth.year) {
      const row = focused ? now.rows.find((r) => r.id === focused.id) : undefined;
      const headed = focused ? (row ? groupPace(now, row).headed : undefined) : now.pace.projected;
      const spent = focused ? focused.cells[thisMonth.month - 1].spent : months[thisMonth.month - 1].spent;
      if (headed != null && headed > spent + 0.5) ahead = total + headed - spent;
    }
    const allowed = focused ? focused.allowed : table.allowed;
    return { pieces, spans, total, ahead, allowed, scale: Math.max(1, total, ahead ?? 0, allowed) * 1.04 };
  }, [table, months, lines, focused, year, now, thisMonth.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const pieces = useMemo(() => t.pieces.map((p) => ({ ...p, off: !!at && ((at.col != null && p.col !== at.col) || (at.row != null && !focused && p.row !== at.row)) })), [t.pieces, at, focused]);
  const spans = useMemo(() => t.spans.map((x) => (focused
    ? { ...x, on: Number(x.id) === staged, read: at?.col === Number(x.id) }
    : { ...x, read: at?.row === x.id })), [t.spans, focused, staged, at]);

  const pick = (i: number, row?: string | null) => {
    if (!gone[i]) return;
    if (row !== undefined) set(row);
    s.setSub(null);
    s.show(months[i].month);
    reel.go('month');
  };
  const read = (id: string | null) => {
    if (!id) return setAt(null);
    const [a, b] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    setAt(focused ? { col: Number(a), row: focused.id } : { col: Number(b), row: a });
  };

  useKeys({
    '[': () => setYear((y) => y - 1),
    ']': () => setYear((y) => Math.min(thisMonth.year, y + 1)),
    Escape: () => set(null),
  }, on);

  const line = at?.row ? lines.find((l) => l.id === at.row) : undefined;
  const cell = line && at?.col != null ? line.cells[at.col] : undefined;
  const col = at?.col;
  const spent = focused ? focused.total : table.spent;
  const value = cell ? cell.spent : col != null ? (at?.row === '' ? table.unsorted[col] : focused ? focused.cells[col].spent : months[col].spent) : line ? line.total : spent;
  const budget = cell ? cell.budget : col != null && at?.row !== '' ? (focused ? focused.cells[col].budget : months[col].budgeted) : 0;
  const caption = cell && line && col != null ? `${line.name}, ${monthName(months[col].month)}${budget > 0.5 ? `, of ${dollars(budget)}` : ''}`
    : col != null ? `${at?.row === '' ? 'with no category, ' : focused ? `${focused.name}, ` : 'spent in '}${monthTitle(months[col].month)}${!gone[col] ? ', still ahead' : budget > 0.5 ? `, of ${dollars(budget)}` : ''}`
    : line ? `${line.name} in ${year}`
    : `spent${focused ? ` on ${focused.name}` : ''} in ${year}${year === thisMonth.year ? ' so far' : ''}`;
  const average = table.elapsed ? spent / table.elapsed : 0;

  return (
    <Scene id="year" name={String(year)} figure={<Rolling value={value} format={dollars} />} caption={caption}
      aside={(
        <div className="lt-facts">
          <Fact label="A month"><strong>{dollars(average)}</strong></Fact>
          {t.allowed > 0.5 && <Fact label="Budgeted so far" tone={spent > t.allowed + 0.5 ? 'warn' : undefined}><strong>{compact(t.allowed)}</strong>, {compact(Math.abs(t.allowed - spent))} {spent > t.allowed + 0.5 ? 'over' : 'under'}</Fact>}
          {!focused && <Fact label="Income"><strong>{compact(table.income)}</strong></Fact>}
          {focused && <button type="button" className="btn btn--small" onClick={() => set(null)}><Icon name="layers" />Every group<Key>esc</Key></button>}
        </div>
      )}>
      <Channel className="lt-sp-year">
        <Gutter title={focused ? focused.name : String(year)} label={focused ? `${year}, month by month` : 'group by group'}>
          <span className="lt-sp-steps">
            <button type="button" className="lt-sp-step" onClick={() => setYear(year - 1)} aria-label="The year before" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
            <button type="button" className="lt-sp-step" onClick={() => setYear(year + 1)} disabled={year >= thisMonth.year} aria-label="The year after" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
            {year !== thisMonth.year && <button type="button" className="lt-sp-step" onClick={() => setYear(thisMonth.year)}>This year</button>}
          </span>
        </Gutter>
        <Line>
          <Spans scale={t.scale} spans={spans} onPick={(id) => (focused ? pick(Number(id)) : toggle(id))} onHot={(id) => setAt(id == null ? null : focused ? { col: Number(id), row: focused.id } : { row: id })} />
          <Tape scale={t.scale} pieces={pieces} limit={t.allowed} ahead={t.ahead} hot={at?.row != null && at.col != null ? (focused ? undefined : `${at.row}:${at.col}`) : undefined}
            onHot={read} onPick={(id) => { const p = t.pieces.find((x) => x.id === id); if (p?.col != null) pick(p.col, focused ? undefined : p.row || null); }}
            style={{ '--tape-h': '6rem' } as CSSProperties} />
          <Axis scale={t.scale} />
        </Line>
        <Values figure={compact(spent)} note={t.allowed > 0.5 ? `of ${compact(t.allowed)} budgeted so far` : undefined} tone={t.allowed > 0.5 && spent > t.allowed + 0.5 ? 'warn' : undefined} />
      </Channel>

      <Ledger>
        <div className="lt-sp-yr" onPointerLeave={() => setAt(null)}>
          <div className="lt-sp-yr__row lt-sp-yr__row--head label">
            <span>Budget groups</span>
            {months.map((sm, i) => (
              <button key={sm.month.key} type="button" className={cx('lt-sp-yr__month', staged === i && 'lt-sp-yr__month--on', at?.col === i && 'lt-sp-yr__month--at')}
                disabled={!gone[i]} aria-pressed={staged === i} aria-label={monthTitle(sm.month)} onClick={() => pick(i)} onPointerEnter={() => setAt({ col: i })}>
                {monthName(sm.month).slice(0, 3)}
              </button>
            ))}
            <span className="lt-sp-yr__num">Year</span>
          </div>
          {lines.map((l) => (
            <div key={l.id} className={cx('lt-sp-yr__row', !!focused && focused.id !== l.id && 'lt-sp-yr__row--dim', at?.row === l.id && 'lt-sp-yr__row--at')} style={{ '--c': l.color } as CSSProperties}>
              <button type="button" className="lt-sp-yr__name" aria-pressed={focused?.id === l.id} onClick={() => toggle(l.id)} onPointerEnter={() => setAt({ row: l.id })}>
                <span className="lt-swatch" /><span className="truncate">{l.name}</span>
              </button>
              {l.cells.map((x, i) => (
                <button key={i} type="button" tabIndex={-1} disabled={!gone[i]} onPointerEnter={() => setAt({ col: i, row: l.id })} onClick={() => pick(i, l.id)}
                  className={cx('lt-sp-cell num', x.budget > 0.5 && x.spent > x.budget + 0.5 && 'lt-sp-cell--over', at?.col === i && 'lt-sp-cell--col', staged === i && 'lt-sp-cell--on')}
                  style={{ '--use': x.budget > 0.5 ? Math.max(0, Math.min(1, x.spent / x.budget)) : 0, '--m': i } as CSSProperties}>
                  {whole(x.spent)}
                </button>
              ))}
              <span className={cx('lt-sp-cell lt-sp-cell--total num', l.allowed > 0.5 && l.total > l.allowed + 0.5 && 'lt-sp-cell--over')}
                style={{ '--use': l.allowed > 0.5 ? Math.max(0, Math.min(1, l.total / l.allowed)) : 0, '--m': 12 } as CSSProperties}>
                {whole(l.total)}
              </span>
            </div>
          ))}
          {table.unsorted.some((v) => v > 0.5) && (
            <div className={cx('lt-sp-yr__row', at?.row === '' && 'lt-sp-yr__row--at')} style={{ '--c': 'var(--ink-3)' } as CSSProperties}>
              <span className="lt-sp-yr__name" onPointerEnter={() => setAt({ row: '' })}><span className="lt-swatch" /><span className="truncate">No category</span></span>
              {table.unsorted.map((v, i) => <span key={i} className={cx('lt-sp-cell num', at?.col === i && 'lt-sp-cell--col', staged === i && 'lt-sp-cell--on')} onPointerEnter={() => setAt({ col: i, row: '' })}>{whole(v)}</span>)}
              <span className="lt-sp-cell lt-sp-cell--total num">{whole(table.unsorted.reduce((n, v) => n + v, 0))}</span>
            </div>
          )}
          <div className="lt-sp-yr__row lt-sp-yr__row--sum">
            <span className="lt-sp-yr__name" onPointerEnter={() => setAt(null)}>Spending</span>
            {months.map((sm, i) => (
              <button key={i} type="button" tabIndex={-1} disabled={!gone[i]} onPointerEnter={() => setAt({ col: i })} onClick={() => pick(i, null)}
                className={cx('lt-sp-cell num', sm.budgeted > 0.5 && sm.spent > sm.budgeted + 0.5 && 'lt-sp-cell--over', at?.col === i && 'lt-sp-cell--col', staged === i && 'lt-sp-cell--on')}
                style={{ '--use': sm.budgeted > 0.5 ? Math.max(0, Math.min(1, sm.spent / sm.budgeted)) : 0, '--m': i } as CSSProperties}>
                {whole(sm.spent)}
              </button>
            ))}
            <span className={cx('lt-sp-cell lt-sp-cell--total num', table.allowed > 0.5 && table.spent > table.allowed + 0.5 && 'lt-sp-cell--over')}
              style={{ '--use': table.allowed > 0.5 ? Math.max(0, Math.min(1, table.spent / table.allowed)) : 0, '--m': 12 } as CSSProperties}>
              {whole(table.spent)}
            </span>
          </div>
          <div className="lt-sp-yr__row lt-sp-yr__row--in">
            <span className="lt-sp-yr__name" onPointerEnter={() => setAt(null)}>Income</span>
            {months.map((sm, i) => <span key={i} className={cx('lt-sp-cell num', at?.col === i && 'lt-sp-cell--col', staged === i && 'lt-sp-cell--on')} onPointerEnter={() => setAt({ col: i })}>{whole(sm.income)}</span>)}
            <span className="lt-sp-cell lt-sp-cell--total num">{whole(table.income)}</span>
          </div>
        </div>
      </Ledger>

      <Readout show={on && !!cell && !!line && col != null}>
        {cell && line && col != null && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': line.color } as CSSProperties} /><strong>{line.name}</strong><span className="num">{dollars(cell.spent)}</span></span>
            <span className="tiny num">{monthTitle(months[col].month)}{cell.budget > 0.5 ? `, of ${dollars(cell.budget)}` : ''}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
