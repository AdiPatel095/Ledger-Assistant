import { memo, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type SyntheticEvent } from '@ledger/view';
import type { Road as RoadModel, RoadEvent } from '../../app/events/model.ts';
import { symbolIcon } from '../../app/month.ts';
import type { LifeEvent } from '../../core/index.ts';
import { compact } from '../../ui/format.ts';
import { cx, Icon, useRem, useSize } from '../../ui/kit.tsx';
import { usePressHold, useScrub } from '../gestures.ts';
import { clamp } from '../plan/ease.ts';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
/** How many rows of signs stand over the road; a sign that would overlap another goes a row higher. */
const ROWS = 4;

interface Placed { r: RoadEvent; x: number; left: number; width: number; flip: boolean; tight: boolean; row: number; order: number }

/**
 * The road ahead, in the hand, to scale. Each event is a sign planted at its year. Under the signs, three
 * lanes share the years: day-one money as blocks on the road (what comes in over it, what goes out under
 * it), each thing bought as a bar for as long as its loan runs and a line for as long as it's kept, and
 * what the events add to the budget each year, stacked by budget group. All of it is hatched, because none
 * of it has happened yet.
 *
 * It opens with the planting: the signs come down in the order they'll happen, each one rocking on its post
 * before it stands still, and its money lands on the road under it.
 *
 * A sign is carried along the road with the thumb to try the event in another year: it follows the thumb
 * exactly, the road redraws under it, and when it's let go it settles onto its year and rocks once more.
 * A touch opens the event; a press and hold says what it costs. The lanes are read by moving the thumb
 * across them (`onRead`); a press and hold there asks for the year.
 */
export const Road = memo(function Road({ road, colorOf, was, at, onRead, onYear, onOpen, onPeek, onTry, onCarry }: {
  road: RoadModel;
  /** The fill of a budget group. */
  colorOf: (groupId: string | undefined) => string;
  /** The saved year of each event that's being tried in another one. */
  was: Map<string, number>;
  /** The year the thumb reads, as an index. */
  at: number | null;
  onRead: (index: number | null) => void;
  /** A press and hold on the lanes: more about that year. */
  onYear: (index: number) => void;
  onOpen: (event: LifeEvent) => void;
  onPeek: (event: LifeEvent) => void;
  onTry: (event: LifeEvent, year: number) => void;
  /** A sign was picked up (true) or put down. */
  onCarry: (on: boolean) => void;
}) {
  const rem = useRem();
  const [signsRef, { width: W }] = useSize<HTMLDivElement>();
  const [dayRef, { height: H }] = useSize<HTMLDivElement>();
  const [carried, setCarried] = useState<{ id: string; x: number; row: number; flip: boolean; tight: boolean } | null>(null);
  const [rocked, setRocked] = useState<string | null>(null);
  const tried = useRef<number | null>(null);
  // Where the post of the sign being carried stood when the thumb took it.
  const origin = useRef(0);
  const Y = road.years.length;
  const shown = useMemo(() => road.events.filter((r) => !r.gone), [road]);
  const xOf = (months: number): number => clamp(months / road.months, 0, 1);

  // Signs stand at their month; ones that would overlap go a row higher, and when there's no row left they
  // stand as their icon alone. The one being carried keeps its row and takes no room.
  const signs = useMemo(() => {
    // A plate takes its place at a width that leaves room for its neighbours…
    const wide = (r: RoadEvent, tight: boolean): number => (tight ? 2.75 : Math.min(was.has(r.event.id) || r.at < 0 ? 9 : 6.75, 2.5 + r.event.name.length * 0.4 + (was.has(r.event.id) || r.at < 0 ? 2.5 : 0))) * rem;
    // …and then widens into whatever room its row has left, up to the width its whole name needs.
    const whole = (r: RoadEvent): number => (2.875 + r.event.name.length * 0.46 + (was.has(r.event.id) || r.at < 0 ? 2.5 : 0)) * rem;
    const rows: [number, number][][] = [];
    const items: Placed[] = [];
    [...shown].sort((a, b) => a.at - b.at).forEach((r, order) => {
      const x = clamp((r.at + 0.5) / road.months, 0, 1) * W;
      // Its plate reaches to the right of its post, or to the left when that is where the room is.
      const place = (tight: boolean): Placed | undefined => {
        const width = wide(r, tight);
        for (let row = 0; row < ROWS; row++) {
          for (const flip of x + width > W ? [true, false] : [false, true]) {
            const left = flip ? x - width : x;
            if (left < 0 || left + width > W + 1) continue;
            if (rows[row]?.some(([l, right]) => left < right + 0.25 * rem && left + width + 0.25 * rem > l)) continue;
            return { r, x, left, width, flip, tight, row, order };
          }
        }
        return undefined;
      };
      if (carried?.id === r.event.id) {
        const width = wide(r, carried.tight);
        const flip = carried.x + width > W || (carried.flip && carried.x - width >= 0);
        items.push({ r, x: carried.x, left: flip ? carried.x - width : carried.x, width, flip, tight: carried.tight, row: carried.row, order });
        return;
      }
      const it = place(false) ?? place(true) ?? { r, x, left: Math.min(x, W - 2.75 * rem), width: 2.75 * rem, flip: false, tight: true, row: ROWS - 1, order };
      (rows[it.row] ??= []).push([it.left, it.left + it.width]);
      items.push(it);
    });
    const gap = 0.25 * rem;
    for (const it of items) {
      if (it.tight || carried?.id === it.r.event.id) continue;
      const others = items.filter((o) => o !== it && o.row === it.row && carried?.id !== o.r.event.id);
      if (it.flip) {
        const wall = Math.max(0, ...others.filter((o) => o.left < it.left).map((o) => o.left + o.width + gap));
        const left = Math.max(wall, it.x - whole(it.r));
        if (left < it.left) { it.width = it.x - left; it.left = left; }
      } else {
        const wall = Math.min(W, ...others.filter((o) => o.left > it.left).map((o) => o.left - gap));
        it.width = Math.max(it.width, Math.min(whole(it.r), wall - it.left));
      }
    }
    return { items, rows: clamp(Math.max(rows.length, carried ? carried.row + 1 : 1), 1, ROWS) };
  }, [shown, road.months, was, rem, W, carried]);

  // The day-one lane: one dollar scale on both sides of the road.
  const day = useMemo(() => {
    const half = 0.1875 * rem, room = 1.125 * rem;
    const { out, in: came } = road.most;
    const line = came > 0.005 ? clamp(came / (came + out || 1), 0.22, 0.6) * H : half + 0.25 * rem;
    const k = Math.max(0, Math.min(came > 0.005 ? (line - half - room) / came : Infinity, out > 0.005 ? (H - line - half - room) / out : Infinity));
    const scale = Number.isFinite(k) ? k : 0;
    const width = clamp((W / Math.max(1, Y)) * 0.7, 5, 1.75 * rem);
    const taken = new Map<string, number>();
    const last: Record<string, number> = {};
    const blocks = shown.flatMap((r, order) => r.dayOne.map((d) => {
      const side = d.amount > 0 ? 'out' : 'in';
      // Two events in one year stand side by side rather than on top of each other.
      const nth = taken.get(`${side}${d.year}`) ?? 0;
      taken.set(`${side}${d.year}`, nth + 1);
      const x = clamp((d.at + 0.5) / road.months, 0, 1);
      const text = `${d.sale ? 'sale ' : ''}${compact(Math.abs(d.amount))}`;
      // A label is left off when it would run into the one before it; the reading and the sheet have it.
      const px = x * W + nth * (width + 2), w = (text.length * 0.44 + 0.4) * rem;
      const label = last[side] === undefined || px - w / 2 > last[side]!;
      if (label) last[side] = px + w / 2;
      return { key: `${r.event.id}:${d.year}:${d.sale ? 's' : 'd'}`, id: r.event.id, side, x, nth, order, height: Math.max(3, Math.abs(d.amount) * scale), text, label, edge: px + w / 2 > W ? 'end' : px - w / 2 < 0 ? 'start' : '' };
    }));
    return { line, half, width, blocks };
  }, [shown, road.most, road.months, H, W, Y, rem]);

  const purchases = useMemo(() => shown.filter((r) => r.event.purchase), [shown]);
  const top = (road.most.added || 1) * 1.14;
  const every = [1, 2, 5, 10, 20].find((n) => (W / Math.max(1, Y)) * n >= 2.75 * rem) ?? 20;
  const rowH = 2.875 * rem;

  const scrub = useScrub({
    onRead: ({ fx }) => {
      const i = clamp(Math.floor(fx * Y), 0, Y - 1);
      if (i !== at) onRead(i);
    },
    onEnd: () => onRead(null),
    onHold: ({ fx }) => onYear(clamp(Math.floor(fx * Y), 0, Y - 1)),
  });

  const carry = (it: Placed, x: number) => {
    const next = clamp(x, 0, W);
    setCarried({ id: it.r.event.id, x: next, row: it.row, flip: it.flip, tight: it.tight });
    const year = road.first + clamp(Math.floor((next / Math.max(1, W)) * Y), 0, Y - 1);
    if (year === tried.current) return;
    tried.current = year;
    onTry(it.r.event, year);
  };
  const putDown = (id: string) => {
    tried.current = null;
    setCarried(null);
    onCarry(false);
    setRocked(id);
    window.setTimeout(() => setRocked((now) => (now === id ? null : now)), 800);
  };

  return (
    <div className={cx('ph-road', carried && 'ph-road--carrying')} style={{ '--years': Y, '--line': `${day.line.toFixed(1)}px`, '--bw': `${day.width.toFixed(1)}px` } as CSSProperties}
      role="group" aria-label={`Life events from ${road.first} to ${road.last}, to scale`}>
      <div className="ph-road__signs" ref={signsRef} style={{ height: signs.rows * rowH }}>
        {signs.items.map((it) => (
          <Sign key={it.r.event.id} it={it} top={(signs.rows - 1 - it.row) * rowH} post={it.row * rowH + 0.25 * rem + day.line}
            year={was.has(it.r.event.id) || carried?.id === it.r.event.id ? it.r.event.year : undefined}
            carried={carried?.id === it.r.event.id} rocked={rocked === it.r.event.id}
            onOpen={() => onOpen(it.r.event)} onPeek={() => onPeek(it.r.event)}
            onStart={() => { tried.current = it.r.event.year; origin.current = it.x; onCarry(true); }} onMove={(dx) => carry(it, origin.current + dx)} onEnd={() => putDown(it.r.event.id)} />
        ))}
      </div>
      <div className="ph-road__lanes" {...scrub}>
        <div className="ph-road__day" ref={dayRef}>
          <span className="ph-road__tag">Day one</span>
          <span className="ph-road__road" />
          {day.blocks.map((b) => (
            <span key={b.key} className={cx('ph-blk', `ph-blk--${b.side}`, was.has(b.id) && 'ph-blk--tried', b.edge && `ph-blk--${b.edge}`)}
              style={{ left: pct(b.x), '--h': `${b.height.toFixed(1)}px`, '--nth': b.nth, '--i': b.order } as CSSProperties}>
              {b.label && <span className="ph-blk__amount num">{b.text}</span>}
            </span>
          ))}
          {shown.filter((r) => was.has(r.event.id)).map((r) => (
            <span key={r.event.id} className="ph-road__was" style={{ left: pct(xOf((was.get(r.event.id)! - road.first) * 12 + (r.event.month ?? 1) - 0.5)) }}>
              <span className="ph-road__wasname num">{was.get(r.event.id)} saved</span>
            </span>
          ))}
        </div>
        {purchases.length > 0 && (
          <div className="ph-road__kept">
            {purchases.map((r) => {
              const from = xOf(r.at), paid = xOf(r.loanTo), kept = xOf(Math.min(r.keptTo, road.months));
              return (
                <div key={r.event.id} className="ph-span" style={{ '--c': colorOf(r.event.purchase?.categoryId) } as CSSProperties}>
                  <span className="ph-span__kept" style={{ left: pct(from), width: pct(Math.max(0, kept - from)) }} />
                  {paid > from && <span className="ph-span__loan" style={{ left: pct(from), width: pct(paid - from) }} />}
                  {r.schedule.sold && r.keptTo <= road.months && <span className="ph-span__sold" style={{ left: pct(kept) }} />}
                </div>
              );
            })}
          </div>
        )}
        <div className="ph-road__adds">
          <span className="ph-road__tag">Added a month{road.most.added > 0.5 ? `, up to ${compact(road.most.added)}` : ''}</span>
          {road.years.map((y, i) => {
            let below = 0;
            return (
              <span key={y.year} className="ph-road__col" style={{ left: pct(i / Y), '--i': i } as CSSProperties}>
                {y.parts.map((p) => {
                  const bottom = below;
                  below += p.amount;
                  return <span key={p.key} className="ph-road__part" style={{ '--c': colorOf(p.groupId), bottom: pct(bottom / top), height: pct(p.amount / top) } as CSSProperties} />;
                })}
              </span>
            );
          })}
        </div>
        {at !== null && (
          <div className="ph-road__at" style={{ left: pct(at / Y), width: pct(1 / Y) }}>
            <span className={cx('ph-road__year label', at / Y < 0.2 && 'ph-road__year--right')}>{road.years[at]!.year}</span>
          </div>
        )}
      </div>
      <div className="ph-road__years" aria-hidden="true">
        {road.years.map((y, i) => (i === at || (i % every === 0 && (at === null || Math.abs(i - at) * (W / Y) > 2.5 * rem))) && (
          <span key={y.year} className={cx('ph-road__yr', i === at && 'ph-road__yr--at')} style={{ left: pct(clamp((i + 0.5) / Y, 0.05, 0.95)) }}>{y.year}</span>
        ))}
      </div>
    </div>
  );
});

/**
 * One event's sign: a plate on a post that reaches down to the road. It answers three things: a touch
 * (open the event), a press and hold (what it costs), and a sideways carry (try another year). One that
 * began before the road can't be carried.
 */
function Sign({ it, top, post, year, carried, rocked, onOpen, onPeek, onStart, onMove, onEnd }: {
  it: Placed;
  top: number;
  /** How far the post reaches down from the plate to the road, in px. */
  post: number;
  /** The year to show on the plate: while it's carried, or tried somewhere else than saved. */
  year: number | undefined;
  carried: boolean;
  rocked: boolean;
  onOpen: () => void;
  onPeek: () => void;
  onStart: () => void;
  onMove: (dx: number) => void;
  onEnd: () => void;
}) {
  const e = it.r.event, fixed = it.r.at < 0;
  const drag = useRef<{ id: number; x: number; y: number; on: boolean } | null>(null);
  const moved = useRef(false);
  const hold = usePressHold(() => {
    drag.current = null;
    onPeek();
  });
  const end = (ev: PointerEvent<HTMLElement>, up: boolean) => {
    if (up) hold.onPointerUp(ev);
    else hold.onPointerCancel(ev);
    if (drag.current?.on) onEnd();
    drag.current = null;
  };
  return (
    <button type="button" className={cx('ph-sign', it.flip && 'ph-sign--flip', it.tight && 'ph-sign--tight', fixed && 'ph-sign--fixed', carried && 'ph-sign--carried', rocked && 'ph-sign--rock', e.kind === 'income' && 'ph-sign--in')}
      style={{ left: it.left, top, width: it.width, '--i': it.order, '--post': `${post.toFixed(1)}px` } as CSSProperties}
      aria-label={`${e.name}, ${e.year}`} onClick={onOpen}
      {...hold}
      onPointerDown={(ev: PointerEvent<HTMLElement>) => {
        moved.current = false;
        hold.onPointerDown(ev);
        if (fixed || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
        drag.current = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, on: false };
      }}
      onPointerMove={(ev: PointerEvent<HTMLElement>) => {
        hold.onPointerMove(ev);
        const d = drag.current;
        if (!d || ev.pointerId !== d.id) return;
        const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
        if (!d.on) {
          if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return;
          d.on = true;
          moved.current = true;
          try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch { /* the carry still works over the sign */ }
          onStart();
        }
        onMove(dx);
      }}
      onPointerUp={(ev: PointerEvent<HTMLElement>) => end(ev, true)}
      onPointerCancel={(ev: PointerEvent<HTMLElement>) => end(ev, false)}
      onPointerLeave={(ev: PointerEvent<HTMLElement>) => { if (!drag.current?.on) hold.onPointerLeave(ev); }}
      onClickCapture={(ev: SyntheticEvent) => {
        // Putting a sign down after carrying it isn't a touch on it.
        if (moved.current) {
          moved.current = false;
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        hold.onClickCapture(ev);
      }}>
      <span className="ph-sign__plate">
        <Icon name={symbolIcon(e.symbol)} fill />
        {!it.tight && <span className="ph-sign__name truncate">{e.name}</span>}
        {!it.tight && (year !== undefined || fixed) && <span className="ph-sign__year num">{fixed ? `since ${e.year}` : year}</span>}
      </span>
      <span className="ph-sign__post" />
    </button>
  );
}
