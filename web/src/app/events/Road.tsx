import { scaleLinear } from '@ledger/scale';
import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import type { LifeEvent } from '../../core/index.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx, Icon, useRem, useSize } from '../../ui/kit.tsx';
import { symbolIcon } from '../month.ts';
import { keepPointer } from '../plan/motion.ts';
import { STARTERS, WHATS, type Road as RoadModel, type RoadEvent, type What } from './model.ts';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
/** A budget group as a key: the group's id, or '' for money filed under no group. */
export const groupKey = (id: string | undefined): string => id ?? '';

const SIGN_ROWS = 4;

/**
 * The road ahead, to scale. Each event is a sign standing at its year. Under the signs, three lanes share
 * the years: day-one money as blocks on the road (what comes in above it, what goes out below), each thing
 * bought as a span from the month it's bought until it's sold or paid off, and what the events add to the
 * budget each year, stacked by budget group. All of it is hatched, because none of it has happened yet.
 *
 * A sign can be picked up and carried along the road to try the event in another year: everything on the
 * road follows it, and nothing is saved until the change is kept. A press opens the event.
 */
export function Road({ road, colorOf, was, hot, onHot, hotGroup, onOpen, onTry, onCarry, onAdd }: {
  road: RoadModel;
  /** The fill of a budget group. */
  colorOf: (groupId: string | undefined) => string;
  /** The saved year of each event that's being tried in another one. */
  was: Map<string, number>;
  /** The event the pointer is on, here or in the list under the stage. */
  hot: string | null;
  onHot: (id: string | null) => void;
  /** The budget group the pointer is on (`groupKey`), when it is on one. */
  hotGroup: string | null;
  onOpen: (event: LifeEvent) => void;
  onTry: (event: LifeEvent, year: number) => void;
  /** A sign was picked up (true) or put down. */
  onCarry: (on: boolean) => void;
  onAdd: (what: What) => void;
}) {
  const rem = useRem();
  const frame = useRef<HTMLDivElement>(null);
  const [signsRef, { width: W }] = useSize<HTMLDivElement>();
  const [dayRef, { height: H }] = useSize<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const [carrying, setCarrying] = useState<string | null>(null);
  const carried = useRef<{ id: string; year: number; from: number; grip: number; moved: boolean; down?: boolean } | null>(null);

  const Y = road.years.length;
  const shown = useMemo(() => road.events.filter((r) => !r.gone), [road]);
  const xOf = (months: number): number => clamp(months / road.months, 0, 1);

  // Signs stand at their month; ones that would overlap go a row lower.
  const signs = useMemo(() => {
    const items = shown.map((r) => {
      const x = clamp((r.at + 0.5) / road.months, 0, 1);
      const width = Math.min(13.5, 2.6 + r.event.name.length * 0.46 + (was.has(r.event.id) || r.at < 0 ? 2.75 : 0)) * rem;
      const flip = W > 0 && x * W + width > W;
      return { r, x, flip, left: flip ? x * W - width : x * W, width, row: 0 };
    });
    const rows: [number, number][][] = [];
    for (const it of [...items].sort((a, b) => a.left - b.left)) {
      let row = 0;
      while (row < SIGN_ROWS - 1 && rows[row]?.some(([l, r]) => it.left < r + 0.375 * rem && it.left + it.width + 0.375 * rem > l)) row++;
      (rows[row] ??= []).push([it.left, it.left + it.width]);
      it.row = row;
    }
    return { items, rows: Math.max(1, rows.length) };
  }, [shown, road.months, was, rem, W]);

  // The day-one lane: one dollar scale on both sides of the road.
  const day = useMemo(() => {
    const half = 0.25 * rem, room = 1.375 * rem;
    const { out, in: came } = road.most;
    const line = came > 0.005 ? clamp(came / (came + out || 1), 0.2, 0.62) * H : half + 0.375 * rem;
    const k = Math.max(0, Math.min(came > 0.005 ? (line - half - room) / came : Infinity, out > 0.005 ? (H - line - half - room) / out : Infinity));
    const scale = Number.isFinite(k) ? k : 0;
    const width = clamp((W / Math.max(1, Y)) * 0.68, 5, 2.5 * rem);
    const taken = new Map<string, { x: number; n: number }>();
    const blocks = shown.flatMap((r) => r.dayOne.map((d, i) => {
      const side = d.amount > 0 ? 'out' : 'in';
      // Two events in one year stand side by side rather than on top of each other.
      const slot = taken.get(`${side}${d.year}`) ?? { x: (d.at + 0.5) / road.months, n: 0 };
      taken.set(`${side}${d.year}`, { x: slot.x, n: slot.n + 1 });
      const text = `${d.sale ? 'sale ' : ''}${compact(Math.abs(d.amount))}${!d.sale && i === 0 && r.dayOne.filter((o) => !o.sale).length > 1 ? ' a year' : ''}`;
      return { key: `${r.event.id}:${d.year}:${d.sale ? 's' : 'd'}`, r, d, side, x: clamp(slot.x, 0, 1), nth: slot.n, height: Math.max(3, Math.abs(d.amount) * scale), text, label: d.sale !== undefined || i === 0 };
    }));
    // A label is left off when it would run into the one before it; the readout under the pointer has it.
    const last: Record<string, { right: number; y: number }> = {};
    const labelled = new Set<string>();
    for (const b of [...blocks].sort((a, c) => a.x - c.x)) {
      if (!b.label) continue;
      const w = (b.text.length * 0.5 + 0.5) * rem, left = b.x * W + b.nth * (width + 2) - w / 2;
      const before = last[b.side];
      if (before && left < before.right && Math.abs(b.height - before.y) < 1.1 * rem) continue;
      last[b.side] = { right: left + w, y: b.height };
      labelled.add(b.key);
    }
    const ticks = (most: number): number[] => (most * scale > 3.5 * rem ? scaleLinear().domain([0, most]).ticks(2).filter((t) => t > 0 && t <= most) : []);
    return { line, half, scale, width, blocks, labelled, out: ticks(out), came: ticks(came) };
  }, [shown, road.most, road.months, H, W, Y, rem]);

  const purchases = useMemo(() => shown.filter((r) => r.event.purchase), [shown]);
  const top = (road.most.added || 1) * 1.14;
  const addTicks = useMemo(() => (road.most.added > 0.5 ? scaleLinear().domain([0, top]).ticks(3).filter((t) => t > 0 && t < top * 0.8) : []), [road.most.added, top]);
  const every = [1, 2, 5, 10, 20].find((n) => (W / Math.max(1, Y)) * n >= 3.1 * rem) ?? 20;

  if (shown.length === 0) {
    return (
      <div className="ev-blank" role="group" aria-label="Add your first life event">
        <span className="ev-blank__road" aria-hidden="true" />
        {STARTERS.map((what, i) => (
          <button key={what} type="button" className="ev-blank__sign" style={{ '--i': i } as CSSProperties} onClick={() => onAdd(what)}>
            <span className="ev-blank__plate"><Icon name={WHATS[what].icon} />{WHATS[what].label}</span>
          </button>
        ))}
      </div>
    );
  }

  const yearAt = (clientX: number): number => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return road.first;
    return road.first + clamp(Math.floor(((clientX - box.left) / box.width) * Y), 0, Y - 1);
  };
  // The pointer anywhere over the lanes reads the year it's over; the frame itself lets presses through.
  const read = (e: PointerEvent<HTMLDivElement>) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || carried.current?.moved) return;
    const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    frame.current!.style.setProperty('--py', String(Math.round(e.clientY - box.top)));
    const i = inside ? yearAt(e.clientX) - road.first : null;
    if (i !== at) setAt(i);
  };
  // Putting a sign down, however the carry ends. The press that follows a carry is told apart by `moved`,
  // which is cleared once that press has had its turn.
  const putDown = () => {
    const c = carried.current;
    if (!c?.moved || c.down) return;
    c.down = true;
    setCarrying(null);
    onCarry(false);
    window.setTimeout(() => { if (carried.current === c) carried.current = null; }, 0);
  };
  const dim = (r: RoadEvent): boolean => hot !== null && hot !== r.event.id;
  const reading = at !== null && !carrying ? road.years[at] : undefined;

  return (
    <div className={cx('ev-road', carrying && 'ev-road--carrying')} style={{ '--years': Y, '--line': `${day.line.toFixed(1)}px`, '--bw': `${day.width.toFixed(1)}px` } as CSSProperties}
      role="group" aria-label={`Life events from ${road.first} to ${road.last}, to scale`} onPointerMove={read} onPointerLeave={() => setAt(null)}>
      <span />
      <div className="ev-signs" ref={signsRef} style={{ '--rows': signs.rows } as CSSProperties}>
        {signs.items.map(({ r, x, flip, row }) => {
          const e = r.event, fixed = r.at < 0;
          const tried = was.has(e.id);
          const title = `${e.name}, ${e.year}. Press to edit it${fixed ? '' : ', or carry it along the road to try another year'}.`;
          return (
            <span key={e.id} className="ev-at" style={{ '--x': x } as CSSProperties}>
              <span className="ev-sign__post" style={{ '--row': row } as CSSProperties} />
              <button type="button" title={title} aria-label={title} style={{ '--row': row, '--x': x } as CSSProperties}
                className={cx('ev-sign', flip && 'ev-sign--flip', !fixed && 'ev-sign--carry', tried && 'ev-sign--tried', carrying === e.id && 'ev-sign--carried', hot === e.id && 'ev-sign--hot', dim(r) && 'ev-sign--dim')}
                onPointerEnter={() => onHot(e.id)} onPointerLeave={() => onHot(null)} onFocus={() => onHot(e.id)} onBlur={() => onHot(null)}
                onPointerDown={(p) => {
                  if (fixed || p.button !== 0) return;
                  keepPointer(p.currentTarget, p.pointerId);
                  const box = frame.current?.getBoundingClientRect();
                  carried.current = { id: e.id, year: e.year, from: p.clientX, grip: box ? p.clientX - (box.left + x * box.width) : 0, moved: false };
                }}
                onPointerMove={(p) => {
                  const c = carried.current;
                  if (!c || c.id !== e.id) return;
                  // A press that wobbles a little is still a press.
                  if (!c.moved && Math.abs(p.clientX - c.from) < 5) return;
                  if (!c.moved) {
                    c.moved = true;
                    setCarrying(e.id);
                    setAt(null);
                    onCarry(true);
                  }
                  const year = yearAt(p.clientX - c.grip);
                  if (year === c.year) return;
                  c.year = year;
                  onTry(e, year);
                }}
                onPointerUp={putDown}
                onPointerCancel={putDown}
                onLostPointerCapture={putDown}
                onClick={() => {
                  // A press opens it; putting it down after carrying it doesn't.
                  const moved = carried.current?.id === e.id && carried.current.moved;
                  carried.current = null;
                  if (!moved) onOpen(e);
                }}
                onKeyDown={(k) => {
                  const by = k.key === 'ArrowLeft' ? -1 : k.key === 'ArrowRight' ? 1 : 0;
                  if (!by || fixed) return;
                  k.preventDefault();
                  onTry(e, clamp(e.year + by, road.first, road.last));
                }}>
                <Icon name={symbolIcon(e.symbol)} fill />
                <span className="ev-sign__name truncate">{e.name}</span>
                {(tried || fixed) && <span className="ev-sign__year num">{fixed ? `since ${e.year}` : e.year}</span>}
              </button>
            </span>
          );
        })}
      </div>
      <span />

      <div className="ev-gutter">
        <span className="label ev-gutter__cap">Day one</span>
        {day.came.map((t) => <span key={`i${t}`} className="ev-tick" style={{ top: day.line - day.half - t * day.scale }}>{compact(t)}</span>)}
        {day.out.map((t) => <span key={`o${t}`} className="ev-tick" style={{ top: day.line + day.half + t * day.scale }}>{compact(t)}</span>)}
      </div>
      <div className="ev-day" ref={dayRef}>
        {day.came.map((t) => <span key={`i${t}`} className="ev-rule" style={{ top: day.line - day.half - t * day.scale }} />)}
        {day.out.map((t) => <span key={`o${t}`} className="ev-rule" style={{ top: day.line + day.half + t * day.scale }} />)}
        {signs.items.map(({ r, x }) => (
          <span key={r.event.id} className="ev-at" style={{ '--x': x } as CSSProperties}><span className={cx('ev-day__post', dim(r) && 'ev-day__post--dim')} /></span>
        ))}
        <span className="ev-day__road" />
        {day.blocks.map((b) => (
          <span key={b.key} className="ev-at" style={{ '--x': b.x } as CSSProperties}>
            <span className={cx('ev-block', `ev-block--${b.side}`, hot === b.r.event.id && 'ev-block--hot', dim(b.r) && 'ev-block--dim', was.has(b.r.event.id) && 'ev-block--tried')}
              style={{ '--h': `${b.height.toFixed(1)}px`, '--nth': b.nth, '--x': b.x } as CSSProperties}
              onPointerEnter={() => onHot(b.r.event.id)} onPointerLeave={() => onHot(null)}>
              {(day.labelled.has(b.key) || hot === b.r.event.id) && b.label && <span className="ev-block__amount num">{b.text}</span>}
            </span>
          </span>
        ))}
        {shown.filter((r) => was.has(r.event.id)).map((r) => {
          const year = was.get(r.event.id)!;
          return (
            <span key={r.event.id} className="ev-at" style={{ '--x': xOf((year - road.first) * 12 + (r.event.month ?? 1) - 0.5) } as CSSProperties}>
              <span className="ev-was"><span className="ev-was__text tiny num">{year} as saved</span></span>
            </span>
          );
        })}
      </div>
      <span />

      <div className="ev-gutter">{purchases.length > 0 && <span className="label ev-gutter__cap">What's bought</span>}</div>
      <div className="ev-kept">
        {purchases.map((r) => {
          const s = r.schedule, loan = r.adds.find((a) => a.loan);
          const from = xOf(r.at), paid = xOf(r.loanTo), kept = xOf(Math.min(r.keptTo, road.months));
          // A home says what it's worth when it leaves, or by the end of the road; a retirement home doesn't.
          const worth = r.worth ? `, worth ${compact(r.worth.value)} ${r.worth.sold ? `when sold in ${r.worth.year}` : `by ${r.worth.year}`}` : s.sold ? `, sold in ${s.sold.year}` : '';
          const words = `${r.event.name}, ${loan ? `${dollars(loan.amount)} a month` : 'paid in full'}${!s.sold && s.paidOff ? ` until ${s.paidOff.year}` : ''}${worth}`;
          // The words go on the loan when it's long enough to hold them, else after it; with no room there, before it.
          const wide = (words.length * 0.43 + 1.5) * rem;
          const place = (paid - from) * W >= wide ? 'on' : paid * W + wide <= W ? 'after' : from * W >= wide ? 'before' : 'on';
          return (
            <div key={r.event.id} className={cx('ev-span', hot === r.event.id && 'ev-span--hot', (dim(r) || (hotGroup !== null && hotGroup !== groupKey(r.event.purchase?.categoryId))) && 'ev-span--dim')}
              style={{ '--c': colorOf(r.event.purchase?.categoryId), '--from': from, '--paid': paid, '--kept': kept, '--x': from } as CSSProperties}
              onPointerEnter={() => onHot(r.event.id)} onPointerLeave={() => onHot(null)}>
              <span className="ev-span__kept" />
              {paid > from && <span className="ev-span__loan" />}
              {s.sold && r.keptTo <= road.months && <span className="ev-span__sold" />}
              <span className={cx('ev-span__name tiny num', `ev-span__name--${place}`)}>{words}</span>
            </div>
          );
        })}
      </div>
      <span />

      <div className="ev-gutter">
        <span className="label ev-gutter__cap">Added a month</span>
        {addTicks.map((t) => <span key={t} className="ev-tick" style={{ bottom: pct(t / top), top: 'auto', translate: '0 50%' }}>{compact(t)}</span>)}
      </div>
      <div className="ev-adds">
        {addTicks.map((t) => <span key={t} className="ev-rule" style={{ bottom: pct(t / top), top: 'auto' }} />)}
        {road.most.added <= 0.5 && <p className="ev-adds__none small muted">Nothing is added to the budget.</p>}
        {road.years.map((y, i) => {
          let below = 0;
          return (
            <span key={y.year} className="ev-col" style={{ '--x': i / Y } as CSSProperties}>
              {y.parts.map((p) => {
                const bottom = below;
                below += p.amount;
                const off = (hot !== null && hot !== p.eventId) || (hotGroup !== null && hotGroup !== groupKey(p.groupId));
                return <span key={p.key} className={cx('ev-part', off && 'ev-part--dim')} style={{ '--c': colorOf(p.groupId), bottom: pct(bottom / top), height: pct(p.amount / top) } as CSSProperties} />;
              })}
            </span>
          );
        })}
      </div>
      <span />

      <span />
      <div className="ev-years" aria-hidden="true">
        {road.years.map((y, i) => (i % every === 0 || i === at) && (
          <span key={y.year} className={cx('ev-year num', i === at && 'ev-year--at')} style={{ left: pct((i + 0.5) / Y) }}>{y.year}</span>
        ))}
      </div>
      <span />

      {/* What the pointer reads: the year it's over, across every lane. */}
      <div className="ev-road__frame" ref={frame}>
        {Array.from({ length: Math.floor((Y - 1) / 5) }, (_, n) => <span key={n} className="ev-road__five" style={{ left: pct(((n + 1) * 5) / Y) }} />)}
        {reading && at !== null && (
          <>
            <span className="ev-road__at" style={{ left: pct(at / Y), width: pct(1 / Y) }} />
            <div className={cx('ev-tag', at / Y > 0.62 && 'ev-tag--flip')} style={at / Y > 0.62 ? { right: pct(1 - at / Y) } : { left: pct((at + 1) / Y) }}>
              <strong className="num">{reading.year}</strong>
              {shown.flatMap((r) => r.dayOne.filter((d) => d.year === reading.year).map((d) => (
                <span key={`${r.event.id}${d.sale ? 's' : ''}`} className="ev-tag__line small">
                  <span className="truncate">{d.sale ? `Selling ${d.sale.name} leaves` : r.event.purchase ? `${r.event.name}, down payment` : r.event.name}</span>
                  <span className="num">{d.amount > 0 ? '−' : '+'}{dollars(Math.abs(d.amount))}</span>
                </span>
              ))).slice(0, 5)}
              {reading.total > 0.5 ? (
                <>
                  <span className="ev-tag__line ev-tag__line--sum small"><span>Added to the budget, a month</span><span className="num">{dollars(reading.total)}</span></span>
                  {road.groups.filter((g) => (reading.groups.get(g.id) ?? 0) > 0.5).slice(0, 5).map((g) => (
                    <span key={groupKey(g.id)} className="ev-tag__line tiny">
                      <span className="ev-tag__name"><span className="ev-dot" style={{ background: g.color }} /><span className="truncate">{g.name}</span></span>
                      <span className="num">{dollars(reading.groups.get(g.id) ?? 0)}</span>
                    </span>
                  ))}
                </>
              ) : <span className="tiny">Nothing is added to the budget this year.</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
