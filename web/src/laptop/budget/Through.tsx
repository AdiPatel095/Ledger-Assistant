import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from '@ledger/view';
import { CellEditor } from '../../app/budget/CellEditor.tsx';
import {
  cellEdit, cellText, periodTitle, stageColumn, stageReading, stepFor,
  type BudgetModel, type Period, type TableRow,
} from '../../app/budget/table.ts';
import { monthName } from '../../app/month.ts';
import type { Account, Category } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, share } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Callout, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Scene, Spans, Tabs, Tape, useKeys, useScene, Values, type Piece, type Span } from '../kit.tsx';
import { Trying } from '../trying.tsx';
import { eventShare, nowIndex, ownBudget, periodShort, spentNow, yearSums } from './model.ts';

/** How many columns stand before the gate: the three periods just before the one in it stay in view. */
const BEFORE = 3;
const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A budget being tried by dragging a piece's edge: nothing is saved until Save changes. */
interface Trying { key: string; column: number; amount: number; scope: 'month' | 'year' }

/**
 * The budget through time. The plan's periods (every month for three years, then years; what's past shows
 * what was spent) run across the ledger as one strip that slides under a fixed gate; the wheel moves it,
 * down is later. The channel is the period in the gate, to scale: every budget group end to end against the
 * take-home it has to fit in. A budget is an outline, what was spent is solid, what a life event adds to a
 * group is hatched after it.
 *
 * Give way: the edge of a group's piece is dragged to try a budget, and everything after it on the tape
 * gives way as it moves. The strip shows where the tried amount carries on to; Save changes keeps it.
 */
export function ThroughScene({ model, onGroup }: { model: BudgetModel; onGroup: (id: string) => void }) {
  const { on } = useScene();
  const savePlan = useLedger((s) => s.savePlan);
  const scenario = useLedger((s) => s.data.activeScenario);
  const rem = useRem();
  const [line, { width: tapeWidth }] = useSize<HTMLDivElement>();
  const [head, { width: stripWidth }] = useSize<HTMLDivElement>();
  const table = useRef<HTMLDivElement>(null);
  const last = model.periods.length - 1;
  const now = useMemo(() => nowIndex(model), [model]);

  const [gate, setGate] = useState(now);
  const [at, setAt] = useState<{ row: string; column: number } | null>(null);
  const [peek, setPeek] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  /** The pointer is on the tape (not on the strip, and not the keyboard moving through rows). */
  const [onTape, setOnTape] = useState(false);
  const [editing, setEditing] = useState<{ row: string; column: number; anchor: HTMLElement } | null>(null);
  const [typed, setTyped] = useState<Category | Account | undefined>(undefined);
  const [trying, setTrying] = useState<Trying | null>(null);
  const [held, setHeld] = useState(false);
  const drag = useRef<{ x: number; start: number; was: number; width: number; scale: number; step: number } | null>(null);
  const at0 = Math.min(last, gate);

  // The columns the strip has room for, and the ones drawn: those in view and one more either side.
  const count = Math.max(6, Math.floor(stripWidth / (6 * rem)) || 15);
  const col = stripWidth > 0 ? stripWidth / count : 0;
  const lo = Math.max(0, at0 - BEFORE - 1), hi = Math.min(last, at0 - BEFORE + count);

  // The strip follows the wheel exactly while it turns, and comes to rest on a period.
  const pos = useRef(at0);
  const rolling = useRef(false);
  const place = useCallback((eased: boolean) => {
    const el = table.current;
    if (!el) return;
    el.classList.toggle('lt-bg-table--rolling', !eased);
    el.style.setProperty('--bg-x', `${((BEFORE - pos.current) * col).toFixed(2)}px`);
  }, [col]);
  useLayoutEffect(() => {
    if (rolling.current) return;
    pos.current = at0;
    place(true);
  }, [at0, place]);

  const step = useCallback((to: number) => {
    setAt(null);
    setPeek(null);
    setGate(Math.max(0, Math.min(last, to)));
  }, [last]);

  // The wheel moves through time: down is later. Over the names it scrolls the rows instead.
  useEffect(() => {
    const strip = table.current, channel = line.current?.closest<HTMLElement>('.lt-channel');
    if (!strip || !channel || !col) return;
    let idle = 0;
    const wheel = (e: WheelEvent) => {
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (e.ctrlKey || e.metaKey || dy === 0 || Math.abs(dy) <= Math.abs(e.deltaX)) return;
      if (e.currentTarget === strip && !(e.target as Element).closest('.lt-bg-row__strip')) return;
      e.preventDefault();
      // A wheel that turns in clicks moves a period a click.
      const by = Math.abs(dy) >= 80 && Number.isInteger(dy) ? Math.sign(dy) : dy / col;
      rolling.current = !still();
      pos.current = Math.max(0, Math.min(last, pos.current + by));
      if (rolling.current) place(false);
      setAt(null);
      setPeek(null);
      setGate(Math.round(pos.current));
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        rolling.current = false;
        pos.current = Math.round(pos.current);
        place(true);
      }, 140);
    };
    strip.addEventListener('wheel', wheel, { passive: false });
    channel.addEventListener('wheel', wheel, { passive: false });
    return () => {
      strip.removeEventListener('wheel', wheel);
      channel.removeEventListener('wheel', wheel);
      window.clearTimeout(idle);
      rolling.current = false;
    };
  }, [col, last, place, line]);

  // The channel follows the column the pointer rests on, a beat behind, so a sweep across the strip doesn't make it flicker.
  useEffect(() => {
    const column = at?.column ?? null;
    if (column === peek) return;
    const timer = window.setTimeout(() => setPeek(column), column == null ? 0 : 120);
    return () => clearTimeout(timer);
  }, [at?.column, peek]);

  // The period on the tape: the one being edited, else the one the pointer rests on, else the one in the gate.
  const shown = editing?.column ?? (held ? trying?.column : undefined) ?? peek ?? at0;
  const period = model.periods[shown];
  const tryLine = trying ? model.lines.get(trying.key) : undefined;
  const tryEdit = useMemo(() => (trying && tryLine ? cellEdit(model, tryLine, model.periods[trying.column], trying.scope) : undefined), [model, trying?.key, trying?.column, trying?.scope, tryLine]); // eslint-disable-line react-hooks/exhaustive-deps
  const tried = tryEdit && trying ? tryEdit.set(tryEdit.key, trying.amount) : undefined;
  const draft = typed ?? tried;
  const column = useMemo(() => stageColumn(model, period.id, draft), [model, period.id, draft]);
  const reading = stageReading(column, model.today);
  const events = useMemo(() => eventShare(model), [model]);
  const spent = useMemo(() => spentNow(model), [model]);
  const isNow = shown === now;

  // The tape: budget groups end to end. A budget is an outline, with what its life events add hatched after it.
  const live = useRef(1);
  const t = useMemo(() => {
    const pieces: (Piece & { group: string })[] = [];
    const marks: { id: string; name: string; from: number; own: number; value: number }[] = [];
    let from = 0;
    for (const part of column.parts) {
      const group = model.lines.get(part.id)?.kind === 'group';
      if (column.actual || !group) {
        pieces.push({
          id: part.id, group: part.id, amount: part.value, color: part.color, label: part.id === 'bank' ? 'Contributions' : part.name,
          kind: column.actual && part.id !== 'bank' ? 'solid' : part.id === 'events' ? 'hatch' : 'line',
        });
      } else {
        const e = events(part.id, shown);
        const added = Math.min(part.value, e.added), own = part.value - added;
        pieces.push({ id: part.id, group: part.id, amount: own, color: part.color, label: part.name, kind: 'line' });
        pieces.push({ id: `${part.id}+`, group: part.id, amount: added, color: part.color, label: e.names.join(', ') || 'Life events', kind: 'hatch' });
        marks.push({ id: part.id, name: part.name, from, own, value: part.value });
      }
      from += part.value;
    }
    return { pieces, marks, total: from, scale: Math.max(1, column.takeHome, from) * 1.05 };
  }, [column, model, events, shown]);
  // The tape's scale holds still while an edge is dragged along it.
  const scale = held && drag.current ? drag.current.scale : t.scale;
  live.current = scale;
  const pieces = useMemo(() => t.pieces.map((p) => ({ ...p, off: hot != null && p.group !== hot })), [t.pieces, hot]);
  const free = column.takeHome - column.total;
  const gapPx = (Math.abs(free) / scale) * tapeWidth;

  // Give way.
  const hold = (id: string) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    const target = model.lines.get(id);
    if (e.button !== 0 || !target || column.actual) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const edit = cellEdit(model, target, period, period.kind);
    const start = trying?.key === id && trying.column === shown ? trying.amount : edit.value;
    drag.current = { x: e.clientX, start, was: edit.value, width: e.currentTarget.parentElement!.getBoundingClientRect().width, scale: t.scale, step: stepFor(edit.value) };
    setEditing(null);
    setHot(id);
    setHeld(true);
    setTrying({ key: id, column: shown, amount: start, scope: trying?.key === id && trying.column === shown ? trying.scope : period.kind });
  };
  const pull = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const d = drag.current;
    if (!d) return;
    const amount = Math.max(0, Math.round((d.start + ((e.clientX - d.x) / Math.max(1, d.width)) * d.scale) / d.step) * d.step);
    setTrying((was) => (was && was.amount !== amount ? { ...was, amount } : was));
  };
  const release = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setHeld(false);
    // A press that moved nothing tries nothing.
    setTrying((was) => (was && Math.abs(was.amount - d.was) < 0.005 ? null : was));
  };
  const keep = () => {
    if (!tryEdit || !trying) return;
    savePlan(tryEdit.saved(trying.amount));
    setTrying(null);
  };

  const close = useCallback(() => {
    setEditing(null);
    setTyped(undefined);
  }, []);
  const open = (row: string, at: number, anchor: HTMLElement) => {
    setTrying(null);
    setEditing({ row, column: at, anchor });
  };

  // Rows: the budget groups first, then what lands on no group, then the contributions; the totals stay at the foot.
  const rows = useMemo(() => {
    const find = (key: string) => model.rows.find((r) => r.key === key);
    const of = (kind: 'group' | 'account') => model.rows.filter((r) => model.lines.get(r.key)?.kind === kind);
    return { groups: of('group'), accounts: of('account'), extra: ['events', 'loose'].map(find).filter((r): r is TableRow => !!r), total: find('total'), take: find('takehome'), left: find('left') };
  }, [model]);
  const keys = useMemo(() => [...rows.groups, ...rows.accounts].map((r) => r.key), [rows]);
  const year = useMemo(() => yearSums(model, period.year), [model, period.year]);

  // What the amount being tried does to every column it reaches: the group's own row, the total it's part of,
  // and the year those columns add up to.
  const triedGroup = draft && model.lines.get(draft.id)?.kind === 'group' ? (draft as Category) : undefined;
  const delta = useMemo(() => {
    const out = new Map<number, number>();
    if (!triedGroup) return out;
    const gi = model.groups.findIndex((c) => c.id === triedGroup.id);
    model.periods.forEach((p, j) => {
      if (model.figures[j].actual) return;
      const by = ownBudget(triedGroup, p, model.today.year, model.data) + events(triedGroup.id, j).added - model.figures[j].values[gi];
      if (Math.abs(by) >= 0.005) out.set(j, by);
    });
    return out;
  }, [triedGroup, model, events]);
  const yearTry = useMemo(() => {
    let add = 0, months = 0;
    model.periods.forEach((p, j) => {
      if (p.kind !== 'month' || p.year !== period.year) return;
      months += 1;
      add += delta.get(j) ?? 0;
    });
    // A year with no months of its own is twelve of its one column.
    return months ? add : (delta.get(model.periods.findIndex((p) => p.kind === 'year' && p.year === period.year)) ?? 0) * 12;
  }, [delta, model, period.year]);

  // The year the period is in, month by month on its own scale: what was spent is solid, what's budgeted an outline.
  const y = useMemo(() => {
    const pieces: Piece[] = [], spans: Span[] = [];
    const tone = (i: number) => (i % 2 ? 'color-mix(in oklch, var(--accent) 72%, transparent)' : 'var(--accent)');
    let from = 0, i = 0;
    model.periods.forEach((p, j) => {
      if (p.kind !== 'month' || p.year !== period.year) return;
      const f = model.figures[j];
      // With what's being tried in it.
      const total = Math.max(0, f.total + (delta.get(j) ?? 0));
      // This month is part spent, part still budgeted.
      const done = f.actual ? total : j === now ? Math.min(total, model.year.months.find((m) => m.id === p.id)?.spent ?? 0) : 0;
      pieces.push({ id: String(j), amount: done, color: tone(i), first: i > 0 }, { id: `${j}+`, amount: total - done, color: tone(i), kind: 'line', first: i > 0 && done < 0.005 });
      spans.push({ id: String(j), from, to: from + total, label: periodShort(p), on: j === shown, ahead: !f.actual && j !== now });
      from += total;
      i += 1;
    });
    // A year with no months of its own is one stretch.
    if (!spans.length) pieces.push({ id: String(shown), amount: Math.max(0, year.total + yearTry), color: 'var(--accent)', kind: 'line' });
    return { pieces, spans, scale: Math.max(1, year.total, year.total + yearTry, year.takeHome) * 1.04 };
  }, [model, period.year, shown, now, year, delta, yearTry]);

  useKeys({
    '[': () => step(at0 - 1),
    ']': () => step(at0 + 1),
    t: () => step(now),
    T: () => step(now),
    ArrowDown: () => setHot((was) => keys[Math.min(keys.length - 1, keys.indexOf(was ?? '') + 1)] ?? null),
    ArrowUp: () => setHot((was) => keys[Math.max(0, (was ? keys.indexOf(was) : keys.length) - 1)] ?? null),
    Enter: () => {
      if (trying) return keep();
      const cell = hot ? table.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(hot)}"] button[data-j="${at0}"]`) : null;
      if (hot && cell) open(hot, at0, cell);
    },
    Escape: () => (trying ? setTrying(null) : setHot(null)),
  }, on);

  // The pointer on the strip: the row and the column it's on.
  const point = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.target as Element;
    const row = el.closest<HTMLElement>('[data-row]')?.dataset.row ?? null;
    const j = el.closest<HTMLElement>('[data-j]')?.dataset.j;
    const line = row && model.lines.has(row) ? row : null;
    if (line !== hot) setHot(line);
    const next = row && j != null ? { row, column: Number(j) } : null;
    setAt((was) => (was?.row === next?.row && was?.column === next?.column ? was : next));
  };
  const leave = () => {
    setHot(null);
    setAt(null);
  };

  const cell = at ? model.rows.find((r) => r.key === at.row)?.cells?.[at.column] : undefined;
  const cellLine = at ? model.lines.get(at.row) : undefined;
  const hotMark = hot && !at ? t.marks.find((m) => m.id === hot) : undefined;
  const hotPart = hot && onTape ? column.parts.find((p) => p.id === hot && p.value >= 0.5) : undefined;
  const where = period.kind === 'year' ? String(period.year) : monthName(period.month);
  const scopes = trying && model.periods[trying.column].kind === 'month' ? model.periods[trying.column] : undefined;
  const editLine = editing ? model.lines.get(editing.row) : undefined;

  return (
    <Scene id="through" name="Through time" className="lt-bg" tone={reading.measured && reading.free < -0.5 ? 'neg' : undefined}
      figure={<Rolling value={reading.measured ? Math.abs(reading.free) : column.total} format={dollars} />} caption={reading.caption}
      aside={(
        <div className="lt-facts">
          <Fact label={`${period.year}, ${year.takeHome - year.total < -0.5 ? 'over take-home' : 'left of take-home'}`} tone={year.takeHome - year.total < -0.5 ? 'neg' : 'pos'}><strong>{compact(Math.abs(year.takeHome - year.total))}</strong></Fact>
          <Fact label="Plan">{scenario ? `${scenario.name}, ${scenario.plan ? 'its own setup' : 'the real plan'}` : 'The real plan'}</Fact>
        </div>
      )}>
      <Channel className="lt-bg-channel">
        <Gutter title={where} label={period.kind === 'year' ? (column.actual ? 'spent, an average month' : 'an average month') : `${period.year}${column.actual ? ', spent' : isNow ? ', now' : ''}`}>
          <span className="lt-bg-steps">
            <button type="button" className="lt-bg-step" onClick={() => step(0)} disabled={at0 === 0} aria-label="The earliest period" title="Earliest"><Icon name="first_page" /></button>
            <button type="button" className="lt-bg-step" onClick={() => step(at0 - 1)} disabled={at0 === 0} aria-label="The period before" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
            <button type="button" className="lt-bg-step" onClick={() => step(at0 + 1)} disabled={at0 === last} aria-label="The period after" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
            {model.firstYearOnly && <button type="button" className="lt-bg-step" onClick={() => step(model.periods.findIndex((p) => p.id === model.firstYearOnly))} aria-label="The later years" title="Later years"><Icon name="last_page" /></button>}
            <button type="button" className="lt-bg-step" onClick={() => step(now)} disabled={at0 === now} aria-keyshortcuts="T">This month<Key>T</Key></button>
          </span>
        </Gutter>
        <Line ref={line}>
          <Tape className="lt-bg-tape" scale={scale} pieces={pieces} limit={column.takeHome} labels live={held}
            onHot={(id) => { setOnTape(id != null); if (!held) setHot(id ? id.replace(/\+$/, '') : null); }}
            onPick={(id) => {
              const key = id.replace(/\+$/, '');
              const piece = line.current?.querySelector<HTMLElement>(`[data-piece="${CSS.escape(key)}"]`);
              if (piece && model.lines.get(key)?.kind === 'group' && !column.actual) open(key, shown, piece);
            }}
            style={{ '--tape-h': '5.5rem' } as CSSProperties}>
            {isNow && !column.actual && t.marks.map((m) => {
              const used = spent.get(m.id) ?? 0;
              return used > 0.5 && (
                <span key={m.id} className={cx('lt-bg-spent', used > m.value + 0.5 && 'lt-bg-spent--over', hot != null && hot !== m.id && 'lt-bg-spent--dim')}
                  style={{ left: pct(m.from / scale), width: pct(Math.min(used, m.value) / scale), '--c': model.groups.find((c) => c.id === m.id) ? column.parts.find((p) => p.id === m.id)?.color : undefined } as CSSProperties} />
              );
            })}
            {reading.measured && Math.abs(free) > 0.5 && gapPx >= 7.5 * rem && !held && (
              <Callout scale={scale} from={Math.min(column.total, column.takeHome)} to={Math.max(column.total, column.takeHome)} tone={free < 0 ? 'neg' : undefined}>
                {dollars(Math.abs(free))} {free < 0 ? 'over' : column.actual ? 'unspent' : 'unassigned'}
              </Callout>
            )}
            {!column.actual && t.marks.map((m) => (
              <span key={m.id} data-piece={m.id} className={cx('lt-bg-grip', hot === m.id && 'lt-bg-grip--hot', held && trying?.key === m.id && 'lt-bg-grip--held')}
                style={{ left: pct((m.from + m.own) / scale) }} role="slider" tabIndex={-1} aria-label={`${m.name}, budget`} aria-valuemin={0} aria-valuenow={Math.round(m.own)} aria-valuetext={dollars(m.own)}
                onPointerDown={hold(m.id)} onPointerMove={pull} onPointerUp={release} onPointerCancel={release} />
            ))}
          </Tape>
          <Axis scale={scale} />
        </Line>
        <Values className="lt-values--facts">
          <Fact label="Take-home"><strong>{dollars(column.takeHome)}</strong></Fact>
          <Fact label={column.actual ? 'Spent' : 'Budgeted'} tone={free < -0.5 ? 'neg' : undefined}><strong>{dollars(column.total)}</strong></Fact>
        </Values>

        <Gutter title={String(period.year)} label={period.year < model.today.year ? 'spent' : period.year === model.today.year ? 'spent and budgeted' : 'budgeted'} className="lt-bg-year" />
        <Line className="lt-bg-year">
          <Tape className="lt-bg-tape" scale={y.scale} pieces={y.pieces} limit={year.takeHome} onPick={(id) => step(Number(id.replace(/\+$/, '')))} style={{ '--tape-h': '2.25rem' } as CSSProperties} />
          {y.spans.length > 0 ? <Spans scale={y.scale} spans={y.spans} onPick={(id) => step(Number(id))} /> : <Axis scale={y.scale} />}
        </Line>
        <Values className="lt-bg-year" figure={compact(year.total + yearTry)} tone={year.takeHome - year.total - yearTry < -0.5 ? 'neg' : undefined} note={`of ${compact(year.takeHome)}`} />

        <span />
        {trying && tryEdit ? (
          <Trying color={column.parts.find((p) => p.id === trying.key)?.color} onKeep={keep} onDiscard={() => setTrying(null)}
            what={<><span className="num">{tryEdit.name} {dollars(trying.amount)} {tryEdit.unit}</span><span className="muted lt-bg-was">, was {dollars(tryEdit.value)}</span></>}>
            {scopes && scopes.kind === 'month' && (
              <Tabs label="What the amount applies to" value={trying.scope} onChange={(scope) => setTrying({ ...trying, scope })}
                options={[{ value: 'month', label: `${monthName(scopes.month)} ${scopes.month.month < 12 ? 'on' : 'only'}` }, { value: 'year', label: `From ${scopes.year} on` }]} />
            )}
          </Trying>
        ) : (
          <div className="lt-legend lt-bg-legend">
            <span><span className="lt-legend__solid" />Spent</span>
            <span><span className="lt-bg-legend__box" />Budget</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />Life events add</span>
            <span><span className="lt-legend__line" />Take-home</span>
          </div>
        )}
        <span />
      </Channel>

      <Ledger className="lt-bg-ledger">
        {model.groups.length === 0 ? <p className="empty lt-bg-empty">No budget groups yet.</p> : (
          <div ref={table} className={cx('lt-bg-table', (held || !!typed) && 'lt-bg-table--live')} style={{ '--col': `${col.toFixed(3)}px`, '--before': BEFORE, '--g': at0 } as CSSProperties}
            onPointerMove={point} onPointerLeave={leave}>
            <div className="lt-bg-row lt-bg-row--head label">
              <span className="lt-bg-row__name">Budget groups</span>
              <div ref={head} className="lt-bg-row__strip">
                <div className="lt-bg-run">
                  {col > 0 && model.columns.slice(lo, hi + 1).map((c, i) => {
                    const j = lo + i, p = model.periods[j];
                    return (
                      <button key={c.key} type="button" data-j={j} style={{ '--j': j } as CSSProperties} aria-label={periodTitle(p)} aria-pressed={j === at0} onClick={() => step(j)}
                        className={cx('lt-bg-when', p.kind === 'year' && 'lt-bg-when--year', c.tone === 'past' && 'lt-bg-when--past', j === now && 'lt-bg-when--now', j === at0 && 'lt-bg-when--gate', j === at?.column && 'lt-bg-when--at')}>
                        <span>{periodShort(p)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <span className="lt-bg-row__value">In {period.year}</span>
            </div>

            {rows.groups.map((r, gi) => (
              <StripRow key={r.key} model={model} row={r} kind="group" group={gi} lo={lo} hi={hi} gate={at0} now={now} hot={hot === r.key} keyed={hot === r.key && !at}
                tried={triedGroup?.id === r.key ? delta : undefined} spent={spent.get(r.key) ?? 0} events={events} value={compact(year.values[gi] + (triedGroup?.id === r.key ? yearTry : 0))}
                onName={onGroup} onCell={open} />
            ))}
            {rows.extra.map((r) => <StripRow key={r.key} model={model} row={r} kind="plain" lo={lo} hi={hi} gate={at0} now={now} hot={false} events={events} />)}
            {rows.accounts.length > 0 && <div className="lt-bg-row lt-bg-row--section label"><span className="lt-bg-row__name">Contributions</span></div>}
            {rows.accounts.map((r) => {
              const account = model.lines.get(r.key);
              return (
                <StripRow key={r.key} model={model} row={r} kind="account" lo={lo} hi={hi} gate={at0} now={now} hot={hot === r.key} keyed={hot === r.key && !at} events={events}
                  value={account?.kind === 'account' ? compact(model.data.contribution(account.account, period.year, model.today.year)) : undefined} onCell={open} />
              );
            })}

            <div className="lt-bg-foot">
              {rows.total && <StripRow model={model} row={rows.total} kind="total" lo={lo} hi={hi} gate={at0} now={now} hot={false} tried={delta.size ? delta : undefined} events={events} value={compact(year.total + yearTry)} />}
              {rows.take && <StripRow model={model} row={rows.take} kind="plain" lo={lo} hi={hi} gate={at0} now={now} hot={false} events={events} value={compact(year.takeHome)} />}
              {rows.left && <StripRow model={model} row={rows.left} kind="left" lo={lo} hi={hi} gate={at0} now={now} hot={false} tried={delta.size ? delta : undefined} events={events}
                value={compact(year.takeHome - year.total - yearTry)} tone={year.takeHome - year.total - yearTry < -0.5 ? 'neg' : 'pos'} />}
            </div>
            <span className="lt-bg-gate" aria-hidden="true" />
          </div>
        )}
      </Ledger>

      {editing && editLine && (
        <CellEditor key={`${editing.row}/${editing.column}`} model={model} line={editLine} period={model.periods[editing.column]} anchor={editing.anchor}
          onDraft={setTyped} onClose={close} onSave={(record) => { savePlan(record); close(); }} />
      )}

      <Readout show={on && !editing && (held || !!cell || !!hotPart)}>
        {held && trying && tryEdit ? (
          <>
            <span className="lt-readout__line"><strong>{tryEdit.name}</strong><span className="num">{dollars(trying.amount)}</span></span>
            <span className="tiny num">{trying.amount >= tryEdit.value ? '+' : '−'}{dollars(Math.abs(trying.amount - tryEdit.value))} {tryEdit.unit}</span>
            {reading.measured && <span className="tiny num">{dollars(Math.abs(free))} {free < 0 ? 'over take-home' : 'left unassigned'}</span>}
          </>
        ) : cell && at ? (
          <>
            <span className="lt-readout__line">
              {model.rows.find((r) => r.key === at.row)?.dot && <span className="lt-swatch" style={{ '--c': model.rows.find((r) => r.key === at.row)?.dot } as CSSProperties} />}
              <strong>{model.rows.find((r) => r.key === at.row)?.label}</strong>
              <span className="num">{cell.text || '–'}</span>
            </span>
            <span className="tiny">{periodTitle(model.periods[at.column])}{model.figures[at.column].actual ? ', spent' : model.periods[at.column].kind === 'year' ? ', a month' : ''}</span>
            {cellLine?.kind === 'group' && model.figures[at.column].actual && (
              <span className="tiny num">budget {dollars(ownBudget(cellLine.category, model.periods[at.column], model.today.year, model.data))}</span>
            )}
            {cell.title && <span className="tiny">{cell.title}</span>}
            {cell.changed && !cell.title && <span className="tiny">Set by hand</span>}
          </>
        ) : hotPart ? (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': hotPart.color } as CSSProperties} /><strong>{hotPart.name}</strong><span className="num">{dollars(hotPart.value)}</span></span>
            {column.takeHome > 0.5 && <span className="tiny num">{share(hotPart.value / column.takeHome)} of take-home</span>}
            {hotMark && hotMark.value - hotMark.own >= 0.5 && <span className="tiny num">{events(hotMark.id, shown).names.join(', ') || 'Life events'} {events(hotMark.id, shown).names.length > 1 ? 'add' : 'adds'} {dollars(hotMark.value - hotMark.own)}</span>}
            {hotMark && isNow && <span className="tiny num">{dollars(spent.get(hotMark.id) ?? 0)} spent so far</span>}
          </>
        ) : null}
      </Readout>
    </Scene>
  );
}

/** One cell of the strip, as its row draws it. */
interface CellView {
  j: number;
  text: string;
  /** How much of the cell is filled: what was spent of the budget (a past month, or this one so far). */
  fill: number;
  /** How much of the budget life events add: hatched at the cell's end. */
  added: number;
  kind: 'past' | 'now' | 'plan';
  over: boolean;
  changed: boolean;
  editable: boolean;
  trying: boolean;
  tone?: string;
  year: boolean;
}

/**
 * A row of the strip: one line of the budget through the periods in view. A past month is filled with how
 * much of its budget was spent (capped red when it went over), this month is an outline filling up, a month
 * of the plan is an outline, with what life events add hatched at its end.
 */
const StripRow = memo(function StripRow({ model, row, kind, group = -1, lo, hi, gate, now, hot, keyed, tried, spent = 0, events, value, tone, onName, onCell }: {
  model: BudgetModel;
  row: TableRow;
  kind: 'group' | 'account' | 'total' | 'left' | 'plain';
  /** A budget group's place among the groups. */
  group?: number;
  lo: number;
  hi: number;
  gate: number;
  now: number;
  hot: boolean;
  /** The row the keyboard is on: its cell in the gate shows the key that opens it. */
  keyed?: boolean;
  /** What an amount being tried adds to each column in view. */
  tried?: Map<number, number>;
  spent?: number;
  events: (group: string, column: number) => { added: number; names: string[] };
  value?: string;
  tone?: 'pos' | 'neg';
  onName?: (id: string) => void;
  onCell?: (row: string, column: number, anchor: HTMLElement) => void;
}) {
  const line = model.lines.get(row.key);
  const cells: CellView[] = [];
  for (let j = lo; j <= hi; j++) {
    const f = model.figures[j], p: Period = model.periods[j], c = row.cells?.[j];
    const by = tried?.get(j) ?? 0;
    const view: CellView = {
      j, text: c?.text ?? '', fill: 0, added: 0, over: false, changed: !!c?.changed, editable: !!c?.editable, trying: Math.abs(by) >= 0.5, tone: c?.tone,
      kind: f.actual ? 'past' : j === now ? 'now' : 'plan', year: p.kind === 'year',
    };
    if (kind === 'group' && line?.kind === 'group') {
      const amount = f.values[group] + by;
      if (by) view.text = cellText(amount);
      if (f.actual) {
        const budget = ownBudget(line.category, p, model.today.year, model.data);
        view.fill = amount < 0.5 ? 0 : budget > 0.5 ? Math.min(1, amount / budget) : 0.6;
        view.over = budget > 0.5 && amount > budget + 0.5;
      } else {
        view.added = amount > 0.5 ? Math.min(1, events(row.key, j).added / amount) : 0;
        if (j === now) {
          view.fill = amount > 0.5 ? Math.min(1, spent / amount) : 0;
          view.over = amount > 0.5 && spent > amount + 0.5;
        }
      }
    } else if (kind === 'total') {
      const total = f.total + by;
      if (by) view.text = cellText(total);
      view.fill = f.takeHome > 0.5 ? Math.min(1, total / f.takeHome) : 0;
      view.over = f.takeHome > 0.5 && total > f.takeHome + 0.5;
    } else if (kind === 'left' && by) {
      const left = f.takeHome - f.total - by;
      view.text = Math.abs(left) < 0.5 ? '–' : dollars(left);
      view.tone = left < -0.5 ? 'neg' : 'pos';
    }
    cells.push(view);
  }
  const drawn = kind === 'group' || kind === 'total';
  return (
    <div className={cx('lt-bg-row', `lt-bg-row--${kind}`, hot && 'lt-bg-row--hot')} data-row={row.key} style={{ '--c': row.dot } as CSSProperties}>
      {onName
        ? <button type="button" className="lt-bg-row__name" onClick={() => onName(row.key)}>{row.dot && <span className="lt-swatch" />}<span className="truncate">{row.label}</span></button>
        : <span className="lt-bg-row__name">{row.dot && <span className="lt-swatch" />}<span className="truncate">{row.label}</span>{row.detail && <span className="tiny faint truncate">{row.detail}</span>}</span>}
      <div className="lt-bg-row__strip">
        <div className="lt-bg-run">
          {cells.map((v) => {
            const className = cx('lt-bg-cell num', `lt-bg-cell--${v.kind}`, drawn && 'lt-bg-cell--drawn', v.year && 'lt-bg-cell--year', v.over && 'lt-bg-cell--over', v.changed && 'lt-bg-cell--changed',
              v.trying && 'lt-bg-cell--trying', v.added > 0.4 && 'lt-bg-cell--added', v.text === '' || v.text === '–' ? 'lt-bg-cell--none' : undefined, v.tone);
            const style = { '--j': v.j, '--o': v.j - lo, '--fill': v.fill.toFixed(4), '--added': v.added.toFixed(4) } as CSSProperties;
            const inner = (
              <>
                {drawn && v.fill > 0 && <span className="lt-bg-cell__fill" />}
                {v.added > 0 && <span className="lt-bg-cell__added lt-hatch" />}
                <span key={v.text} className="lt-bg-cell__n">{v.text}</span>
                {keyed && v.j === gate && v.editable && <kbd className="lt-key lt-bg-cell__key" aria-hidden="true">↵</kbd>}
              </>
            );
            return v.editable && onCell
              ? <button key={v.j} type="button" data-j={v.j} className={className} style={style} onClick={(e) => onCell(row.key, v.j, e.currentTarget)}>{inner}</button>
              : <span key={v.j} data-j={v.j} className={className} style={style}>{inner}</span>;
          })}
        </div>
      </div>
      <span className={cx('lt-bg-row__value num', tone)}>{value}</span>
    </div>
  );
});
