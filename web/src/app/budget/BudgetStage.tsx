import { type CSSProperties } from '@ledger/view';
import { useLedger } from '../../data/store.ts';
import { dollars, share } from '../../ui/format.ts';
import { cx, Rolling, Segmented, useRem, useSize } from '../../ui/kit.tsx';
import { monthName } from '../month.ts';
import type { BudgetScreen } from './Budget.tsx';
import { stageReading, type BudgetModel, type StageColumn } from './table.ts';

const pct = (v: number) => `${(Math.min(1, Math.max(0, v)) * 100).toFixed(3)}%`;

/**
 * Where the plan stands, as two bars to scale. The upper one is a month's take-home, which the budget
 * groups fill block by block; what isn't budgeted is hatched, what's over take-home is red. It shows the
 * column the table is working in (the month being edited or under the pointer; this month otherwise) and
 * re-stacks as an amount is typed or dragged. The lower one is this year's take-home filled by its months:
 * solid for what was spent, lighter for what's budgeted and still to come. A month there puts itself on
 * the upper bar, and pressing it brings its column of the table into view.
 */
export function BudgetStage({ model, column, live, screen, onScreen, hot, onHot, onPeek, onMonth, onGroup }: {
  model: BudgetModel;
  /** The column on the upper bar. */
  column: StageColumn;
  /** An amount is being dragged or typed: the bar follows without easing behind. */
  live: boolean;
  screen: BudgetScreen;
  onScreen: (screen: BudgetScreen) => void;
  /** The budget line the pointer is on, here or in the table. */
  hot: string | null;
  onHot: (id: string | null) => void;
  onPeek: (column: string | null) => void;
  onMonth: (column: string) => void;
  onGroup: (id: string) => void;
}) {
  const scenario = useLedger((s) => s.data.activeScenario);
  const { year, today } = model;
  const p = column.period;
  const { measured, free, caption } = stageReading(column, today);
  // A contribution from the bank is one block on the bar, whichever account's row the pointer is on.
  const line = hot ? model.lines.get(hot) : undefined;
  const hotPart = line?.kind === 'account' ? (line.account.isPayroll ? null : 'bank') : hot;
  const part = hotPart ? column.parts.find((x) => x.id === hotPart) : undefined;
  const yearFree = year.takeHome - year.total;

  return (
    <section className="bgs stage" aria-label="Where the budget stands">
      <div className="bgs__aside">
        <div className="bgs__when">
          <h1 className="title bgs__name">Budget</h1>
          <span className="label truncate">{scenario?.plan ? `${scenario.name}, its own setup` : scenario ? `${scenario.name}, the real plan` : 'the real plan'}</span>
        </div>
        <div className="bgs__lead">
          <div className={cx('display bgs__figure', measured && free < -0.5 && 'neg')}><Rolling value={measured ? Math.abs(free) : column.total} format={dollars} /></div>
          <p className="bgs__caption">{caption}</p>
        </div>
        <Segmented label="Budget screens" value={screen} onChange={onScreen}
          options={[{ value: 'table', label: 'Table' }, { value: 'categories', label: 'Categories' }, { value: 'bills', label: 'Bills and income' }]} />
      </div>

      <div className="bgs__bars">
        <div className="bgs__head">
          <h2 className="title">{column.title}</h2>
          <span className="bgs__read num truncate">
            {part
              ? <><strong>{part.name}</strong> {dollars(part.value)}{measured ? `, ${share(part.value / column.takeHome)} of take-home` : ''}</>
              : <><strong>{dollars(column.total)}</strong> {column.actual ? 'spent' : 'budgeted'}{p.kind === 'year' ? ' a month' : ''} of <strong>{dollars(column.takeHome)}</strong> take-home</>}
          </span>
        </div>
        <MonthBar column={column} live={live} hot={hotPart} onHot={onHot} onGroup={onGroup} />

        <div className="bgs__head bgs__head--year">
          <h2 className="title">{today.year}</h2>
          <span className="bgs__read num truncate">
            <strong>{dollars(year.total)}</strong> spent and budgeted of <strong>{dollars(year.takeHome)}</strong> take-home, <span className={yearFree < -0.5 ? 'neg' : 'pos'}>{dollars(Math.abs(yearFree))} {yearFree < -0.5 ? 'over' : 'free'}</span>
          </span>
          <span className="legend bgs__legend" aria-hidden="true">
            <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />Spent</span>
            <span className="legend__item"><span className="legend__dot bgs__soft" />Budgeted</span>
            <span className="legend__item"><span className="bgs__hatch" />Not budgeted</span>
            <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--flare)' } as CSSProperties} />Over take-home</span>
          </span>
        </div>
        <YearBar model={model} on={p.kind === 'month' && p.year === today.year ? p.id : null} onPeek={onPeek} onMonth={onMonth} />
      </div>
    </section>
  );
}

/** What's left of take-home (hatched) and what runs past it (red), as the last two layers of a bar. */
function Ends({ filled, take }: { filled: number; take: number }) {
  return (
    <>
      <span className="fill__free" style={{ '--l': pct(Math.min(filled, take)), '--r': pct(1 - take), opacity: take > filled ? 1 : 0 } as CSSProperties} />
      <span className="fill__over" style={{ '--l': pct(take > 0 ? Math.min(take, filled) : filled), '--r': pct(1 - filled), opacity: take > 0 && filled > take ? 1 : 0 } as CSSProperties} />
    </>
  );
}

/** A month's take-home as one bar, filled by the budget groups in the table's order. */
function MonthBar({ column, live, hot, onHot, onGroup }: {
  column: StageColumn;
  live: boolean;
  hot: string | null;
  onHot: (id: string | null) => void;
  onGroup: (id: string) => void;
}) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const drawn = column.parts.reduce((n, x) => n + x.value, 0);
  const widest = Math.max(column.takeHome, drawn, 1);
  const take = column.takeHome / widest;
  let x = 0;
  const blocks = column.parts.map((b, i) => {
    const from = x / widest;
    x += b.value;
    return { ...b, i, from, to: x / widest };
  });
  return (
    <div ref={ref} className={cx('fill fill--month', live && 'fill--live')} onPointerLeave={() => onHot(null)}>
      <span className="fill__track" style={{ '--r': pct(1 - take) } as CSSProperties} />
      {blocks.map((b) => (
        <button key={b.id} type="button" tabIndex={b.value > 0.5 ? 0 : -1}
          className={cx('fill__block', hot === b.id && 'fill__block--hot', !!hot && hot !== b.id && 'fill__block--dim')}
          style={{ '--l': pct(b.from), '--r': pct(1 - b.to), '--i': b.i, background: b.color } as CSSProperties}
          aria-label={`${b.name}, ${dollars(b.value)}`}
          onPointerEnter={() => onHot(b.id)} onFocus={() => onHot(b.id)} onBlur={() => onHot(null)}
          onClick={b.id === 'bank' || b.id === 'loose' ? undefined : () => onGroup(b.id)} />
      ))}
      <Ends filled={drawn / widest} take={take} />
      {blocks.map((b) => {
        const px = (b.to - b.from) * width;
        if (px < 5.5 * rem) return null;
        return (
          <span key={b.id} className="fill__label truncate" style={{ transform: `translateX(${(b.from * width).toFixed(1)}px)`, maxWidth: px, '--i': b.i } as CSSProperties}>
            {b.name}{px >= 9.5 * rem && <span className="num"> {dollars(b.value)}</span>}
          </span>
        );
      })}
      {take > 0 && (
        <span className={cx('fill__mark', take > 0.8 && 'fill__mark--left')} style={{ transform: `translateX(${(take * width).toFixed(1)}px)` }}>
          <span className="fill__tag label num">take-home {dollars(column.takeHome)}</span>
        </span>
      )}
    </div>
  );
}

/** This year's take-home as one bar, filled by its months. */
function YearBar({ model, on, onPeek, onMonth }: { model: BudgetModel; on: string | null; onPeek: (column: string | null) => void; onMonth: (column: string) => void }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const { year } = model;
  const widest = Math.max(year.takeHome, year.total, 1);
  const take = year.takeHome / widest;
  let x = 0;
  const blocks = year.months.map((m, i) => {
    const from = x / widest, mid = (x + m.spent) / widest;
    x += m.spent + m.ahead;
    return { m, i, from, mid, to: x / widest };
  });
  return (
    <div ref={ref} className="fill fill--year" onPointerLeave={() => onPeek(null)}>
      <span className="fill__track" style={{ '--r': pct(1 - take) } as CSSProperties} />
      {blocks.map((b) => (
        <button key={b.m.month.key} type="button" className={cx('fill__block fill__block--month', on === b.m.id && 'fill__block--hot')}
          style={{ '--l': pct(b.from), '--r': pct(1 - b.to), '--i': b.i } as CSSProperties}
          aria-label={`${monthName(b.m.month)}: ${dollars(b.m.spent + b.m.ahead)} ${b.m.when === 'past' ? 'spent' : 'spent and budgeted'}, ${dollars(b.m.takeHome)} take-home. Show it in the table.`}
          onPointerEnter={() => onPeek(b.m.id)} onFocus={() => onPeek(b.m.id)} onBlur={() => onPeek(null)} onClick={() => onMonth(b.m.id)}>
          {/* The spent part of the month, solid, inside its lighter block. */}
          <span className="fill__spent" style={{ transform: `scaleX(${b.to > b.from ? ((b.mid - b.from) / (b.to - b.from)).toFixed(4) : 0})`, left: pct(b.from), width: pct(b.to - b.from) }} />
        </button>
      ))}
      <Ends filled={year.total / widest} take={take} />
      {blocks.map((b) => (b.to - b.from) * width >= 2.4 * rem && (
        <span key={b.m.month.key} className={cx('fill__label fill__label--under label', b.m.when === 'now' && 'fill__label--now')}
          style={{ transform: `translateX(${(b.from * width).toFixed(1)}px)`, '--i': b.i } as CSSProperties}>
          {monthName(b.m.month).slice(0, 3)}
        </span>
      ))}
      {take > 0 && <span className="fill__mark" style={{ transform: `translateX(${(take * width).toFixed(1)}px)` }} />}
    </div>
  );
}
