import { memo, useMemo, useState, type CSSProperties } from '@ledger/view';
import type { CardCreditEntry, LocalDate, Transaction } from '../../core/index.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { Badge, cx, Icon, useRem, useSize } from '../../ui/kit.tsx';
import { shortDate } from '../month.ts';
import { every, periodLabel, shortMonth, yearX, type PeriodCell, type Track } from './model.ts';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const LANES = 3;

/** The solid shape of a period's use: nothing until the first credit, then a step up at each one, held to the period's end. */
function stepsShape(cell: PeriodCell): string | undefined {
  if (!cell.steps.length) return undefined;
  const points: string[] = [`${cell.steps[0].x * 100}% 100%`];
  let level = 0;
  for (const s of cell.steps) {
    points.push(`${s.x * 100}% ${(1 - level) * 100}%`, `${s.x * 100}% ${(1 - s.level) * 100}%`);
    level = s.level;
  }
  points.push(`100% ${(1 - level) * 100}%`, '100% 100%');
  return `polygon(${points.join(', ')})`;
}

/**
 * The year, one track per benefit, each cut into its own periods: twelve months, four quarters, two halves
 * or the year. In a period, time runs left to right and the allowance bottom to top: a credit is a step up
 * on the day it counted. What's still open in the period running now is the window in its top right corner:
 * as wide as the time left, as tall as what's unused. It closes from the left as days pass and from below
 * as the credit is used; when the period ends, whatever is still open is gone.
 *
 * Under the tracks, the credits that counted toward the benefit under the pointer, each on its date.
 */
export function Year({ tracks, today, shown, hot, onHot, selected, onSelect, onEdit }: {
  tracks: Track[];
  today: LocalDate;
  /** The benefit whose credits are listed under the tracks. */
  shown: Track | undefined;
  hot: string | null;
  onHot: (id: string | null) => void;
  selected: string | null;
  onSelect: (id: string) => void;
  onEdit: (t: Transaction) => void;
}) {
  const [cellAt, setCellAt] = useState<string | null>(null);
  const [entryAt, setEntryAt] = useState<string | null>(null);
  const [rail, { width: railW }] = useSize<HTMLDivElement>();
  const rem = useRem();
  const todayX = yearX(today, true);

  // The shown benefit's credits this year, placed on their dates in as few lanes as keeps them apart.
  const chips = useMemo(() => {
    if (!shown || railW <= 0) return { placed: [], more: 0 };
    const width = 9.5 * rem, gap = 0.375 * rem;
    const ends = new Array<number>(LANES).fill(-Infinity);
    const placed: { entry: CardCreditEntry; left: number; lane: number; x: number }[] = [];
    let more = 0;
    for (const cell of shown.cells) {
      for (const entry of cell.entries) {
        const x = yearX(entry.benefitDate);
        const left = Math.min(railW - width, Math.max(0, x * railW));
        const lane = ends.findIndex((end) => end + gap <= left);
        if (lane < 0) {
          more += 1;
          continue;
        }
        ends[lane] = left + width;
        placed.push({ entry, left, lane, x });
      }
    }
    return { placed, more };
  }, [shown, railW, rem]);

  const cell = cellAt ? shown?.cells.find((c) => c.key === cellAt) : undefined;
  const count = shown ? shown.cells.reduce((n, c) => n + c.entries.length, 0) : 0;
  const total = shown ? shown.cells.reduce((n, c) => n + c.entries.reduce((m, e) => m + e.amount, 0), 0) : 0;
  const guide = entryAt ? chips.placed.find((c) => c.entry.id === entryAt) : undefined;
  const months = Array.from({ length: 12 }, (_, i) => i + 1);

  return (
    <div className="cc-year" style={{ '--rows': tracks.length } as CSSProperties} onPointerLeave={() => { onHot(null); setCellAt(null); }}>
      <div className="cc-year__head label" aria-hidden="true">
        <span>Benefit</span>
        <span className="cc-num">Left now</span>
        <span className="cc-months">
          {months.map((m) => <span key={m} className={cx('cc-month', m === today.month && 'cc-month--now')}>{m === today.month ? shortDate(today) : shortMonth(m)}</span>)}
        </span>
      </div>

      {tracks.map((t, i) => (
        <Row key={t.usage.id} t={t} index={i} today={today} hot={hot === t.usage.id} dim={!!hot && hot !== t.usage.id} selected={(selected ?? shown?.usage.id) === t.usage.id}
          cellAt={cellAt} entryAt={shown?.usage.id === t.usage.id ? entryAt : null} onHot={onHot} onCell={setCellAt} onSelect={onSelect} />
      ))}

      <div className="cc-year__over" aria-hidden="true">
        <span className="cc-year__today" style={{ left: pct(todayX) }} />
        {guide && <span className="cc-year__guide" style={{ left: pct(guide.x) }} />}
      </div>

      <div className="cc-rail" style={{ '--c': shown?.color, gridRow: tracks.length + 2 } as CSSProperties} onPointerEnter={() => { onHot(null); setCellAt(null); }}>
        <div className="cc-rail__title">
          {shown ? (
            <>
              <span className="label">Counted toward</span>
              <strong className="title truncate">{shown.usage.benefit.title}</strong>
              <span className="small muted num">
                {cell ? `${periodLabel(cell.period)}: ${money(cell.used)} of ${money(cell.period.limit)}`
                  : !shown.usage.benefit.automatic ? 'Not a statement credit: check it with the provider'
                  : count ? `${plural(count, 'credit')}, ${money(total)} in ${today.year}` : `Nothing recorded in ${today.year}`}
              </span>
            </>
          ) : null}
        </div>
        <div ref={rail} className="cc-rail__track">
          {shown && chips.placed.map((c, i) => {
            const t = c.entry.transaction;
            return (
              <button key={`${shown.usage.id}/${c.entry.id}`} type="button" className={cx('cc-chip', c.entry.usesPostingDate && 'cc-chip--est', cell && !cell.entries.includes(c.entry) && 'cc-chip--dim')}
                style={{ transform: `translate(${c.left.toFixed(1)}px, ${(c.lane * 2.625).toFixed(3)}rem)`, '--i': i } as CSSProperties}
                onPointerEnter={() => setEntryAt(c.entry.id)} onPointerLeave={() => setEntryAt(null)} onFocus={() => setEntryAt(c.entry.id)} onBlur={() => setEntryAt(null)}
                onClick={() => onEdit(t)} title={`${t.payee}: ${c.entry.amount < 0 ? 'reversal' : 'credit'} of ${money(Math.abs(c.entry.amount))}, counted ${shortDate(c.entry.benefitDate)}, posted ${shortDate(t.date)}`}>
                <span className="cc-chip__in">
                  <span className="cc-chip__name truncate">{t.payee}</span>
                  <span className="cc-chip__line num">
                    <span>{shortDate(c.entry.benefitDate)}</span>
                    <span className={c.entry.amount < 0 ? 'cc-chip__back' : undefined}>{c.entry.amount < 0 ? '−' : ''}{money(Math.abs(c.entry.amount))}</span>
                    {c.entry.usesPostingDate && <span className="cc-chip__est">est.</span>}
                  </span>
                </span>
              </button>
            );
          })}
          {shown && count === 0 && (
            <p className="cc-rail__none small muted">
              {shown.usage.benefit.automatic ? 'No confirmed credits recorded for it this year.' : shown.usage.benefit.detail}
            </p>
          )}
          {chips.more > 0 && <span className="cc-rail__more tiny muted">and {chips.more} more, listed below</span>}
        </div>
      </div>
    </div>
  );
}

const Row = memo(function Row({ t, index, today, hot, dim, selected, cellAt, entryAt, onHot, onCell, onSelect }: {
  t: Track;
  index: number;
  today: LocalDate;
  hot: boolean;
  dim: boolean;
  selected: boolean;
  cellAt: string | null;
  entryAt: string | null;
  onHot: (id: string | null) => void;
  onCell: (key: string | null) => void;
  onSelect: (id: string) => void;
}) {
  const { benefit } = t.usage;
  const period = t.usage.period!;
  const done = t.left !== undefined && t.left < 0.005;
  const soon = !done && t.left !== undefined && t.daysLeft <= 31;
  return (
    <div className={cx('cc-row', hot && 'cc-row--hot', dim && 'cc-row--dim', selected && 'cc-row--on', !benefit.automatic && 'cc-row--outside')}
      style={{ '--c': t.color, '--i': index, gridRow: index + 2 } as CSSProperties} onPointerEnter={() => onHot(t.usage.id)}>
      <button type="button" className="cc-row__name" aria-pressed={selected} onClick={() => onSelect(t.usage.id)} onFocus={() => onHot(t.usage.id)}>
        <Badge icon={t.icon} tone={t.color} solid size="1.875rem" />
        <span className="cc-row__names">
          <span className="cc-row__title truncate">{benefit.title}</span>
          <span className="tiny muted truncate num">{benefit.automatic ? `${money(period.limit).replace(/\.00$/, '')} ${every(benefit.reset!)}` : 'in the Uber app, not on the card'}</span>
        </span>
      </button>
      <span className="cc-row__left">
        {t.left === undefined ? <span className="tiny muted">not tracked here</span> : done ? (
          <>
            <span className="cc-row__figure pos"><Icon name="check_circle" fill />All used</span>
            <span className="tiny muted num">resets {shortDate(period.resetsOn)}</span>
          </>
        ) : (
          <>
            <span className="cc-row__figure figure num">{money(t.left)}</span>
            <span className={cx('tiny num', soon ? 'warn' : 'muted')}>{plural(t.daysLeft, 'day')} left</span>
          </>
        )}
      </span>
      <div className="cc-row__track" onPointerLeave={() => onCell(null)}>
        {t.cells.map((cell) => <Cell key={cell.key} cell={cell} t={t} today={today} at={cellAt === cell.key} entryAt={entryAt} onCell={onCell} onSelect={onSelect} />)}
      </div>
    </div>
  );
});

function Cell({ cell, t, today, at, entryAt, onCell, onSelect }: {
  cell: PeriodCell;
  t: Track;
  today: LocalDate;
  at: boolean;
  entryAt: string | null;
  onCell: (key: string | null) => void;
  onSelect: (id: string) => void;
}) {
  const [box, { width, height }] = useSize<HTMLButtonElement>();
  const rem = useRem();
  const { benefit } = t.usage;
  const now = cell.state === 'now';
  const tracked = benefit.automatic;
  // How far through the period today is, on the same twelve equal months the track is drawn on.
  const gone = now ? Math.min(1, Math.max(0, (yearX(today) - cell.from) / (cell.to - cell.from))) : cell.state === 'past' ? 1 : 0;
  const left = now && tracked ? Math.max(0, cell.period.limit - cell.used) : 0;
  const open = now && tracked && left > 0.005 && gone < 1;
  const shape = stepsShape(cell);
  // The window's own size decides how much it can say.
  const gapW = width * (1 - gone), gapH = height * (1 - cell.level);
  const words = gapW >= 5.25 * rem && gapH >= 1.25 * rem;
  const over = cell.over && benefit.id !== 'walmart';
  // Where a finished period's figure goes: inside its fill when the fill is tall and wide enough to hold it,
  // else above the fill, else (a tall, narrow fill at the period's end) beside it.
  const hold = cell.steps.find((s) => height * s.level >= 1.2 * rem);
  const inFill = cell.state === 'past' && tracked && !!hold && (1 - hold.x) * width >= 3.75 * rem;
  const above = height * (1 - cell.level) >= 1.2 * rem;
  const start = cell.steps.length ? cell.steps[0].x : 1;
  const figure = cell.state === 'ahead' || !tracked ? money(cell.period.limit).replace(/\.00$/, '') : `${cell.estimated ? '~' : ''}${money(cell.used).replace(/\.00$/, '')}`;
  const fits = (figure.length * 0.5 + 0.75) * rem <= width;
  const label = `${benefit.title}, ${periodLabel(cell.period)}: ${tracked ? `${money(cell.used)} recorded of ${money(cell.period.limit)}` : `${money(cell.period.limit)} in the Uber app`}`
    + (open ? `, ${money(left)} left for ${plural(t.daysLeft, 'day')}` : '');
  return (
    <button ref={box} type="button" className={cx('cc-cell', `cc-cell--${cell.state}`, at && 'cc-cell--at', over && 'cc-cell--over', !tracked && 'cc-cell--outside')}
      style={{ left: `calc(${pct(cell.from)} + 1px)`, width: `calc(${pct(cell.to - cell.from)} - 2px)`, '--from': cell.from.toFixed(3), '--sx': (1 / Math.max(0.02, 1 - gone)).toFixed(3), '--sy': (1 / Math.max(0.02, 1 - cell.level)).toFixed(3) } as CSSProperties}
      tabIndex={-1} aria-label={label} title={label} onPointerEnter={() => onCell(cell.key)} onClick={() => onSelect(t.usage.id)}>
      {gone > 0 && <span className={cx('cc-cell__gone', !now && 'cc-cell__gone--past')} style={{ width: pct(gone) }} />}
      {shape && <span className="cc-cell__used" style={{ clipPath: shape }} />}
      {now && cell.level > 0 && gone < 1 && <span className="cc-cell__ahead" style={{ left: pct(gone), height: pct(cell.level) }} />}
      {open && <span className="cc-cell__gap" style={{ left: pct(gone), bottom: pct(cell.level) }} />}
      {open && words && (
        <span className="cc-cell__gaptext" style={{ left: pct(gone), bottom: pct(cell.level) }}>
          <span className="figure num">{left >= 100 ? dollars(left) : money(left)}</span>
          {gapH >= 2.375 * rem && <span className="label num">{plural(t.daysLeft, 'day')}</span>}
        </span>
      )}
      {cell.steps.map((s) => (
        <span key={s.entry.id} className={cx('cc-dot', s.entry.usesPostingDate && 'cc-dot--est', s.entry.amount < 0 && 'cc-dot--back', entryAt === s.entry.id && 'cc-dot--at')}
          style={{ left: pct(s.x), bottom: `min(${pct(s.level)}, calc(100% - 0.3125rem))` }} />
      ))}
      {!now && fits && (cell.used > 0.005 || cell.state === 'ahead' || !tracked) && (
        <span className={cx('cc-cell__text tiny num', inFill && 'cc-cell__text--on')}
          style={cell.state !== 'past' || !tracked || inFill ? undefined : above ? { bottom: `calc(${pct(cell.level)} + 0.125rem)` } : { right: `calc(${pct(1 - start)} + 0.3125rem)` }}>
          {figure}
        </span>
      )}
      {now && !tracked && width >= 6 * rem && <span className="cc-cell__text tiny num">{figure}, in Uber</span>}
    </button>
  );
}
