import { useCallback, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { EventEditor } from '../../app/events/EventEditor.tsx';
import {
  budgetGroups, STARTERS, describeEvent, eventsShown, eventUntil, eventWhen, groupColor, roadOf, roadReading, triedYears, WHATS, withoutEvents,
  type What,
} from '../../app/events/model.ts';
import { usePlanResult, usePlanSettings, usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type LifeEvent } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Fact, Facts, Head, Line, Sheet, SheetBody } from '../kit.tsx';
import { TodaysDollars, Trying } from '../plan/Trying.tsx';
import { AddedLines, dayOneName, EventsDeck, RoadYearsDeck, YearLines } from './Decks.tsx';
import { Road } from './Road.tsx';
// The trying bar, the strip of periods and the small pieces are the Plan area's, and so are their styles.
import '../plan/plan.css.js';
import './events.css.js';

/** What a press and hold asked to see more of: an event, or a year of the road. */
type Peek = { event: string } | { year: number };

/**
 * Life events in the hand: the big things ahead, and what each does to the budget. The first screen is the
 * road from this year to past the last event, under a head that reads the most the events add to a month
 * (or what they add in the year under the thumb). Each event is a sign on the road: carried along it with
 * the thumb to try another year, pressed to edit, held for what it costs. Under it: every event with what
 * it takes on day one and what it adds, and the road one year at a time.
 */
export default function Events() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const discard = usePlanView((s) => s.discard);
  const result = usePlanResult();
  const settings = usePlanSettings();
  const active = data.activeScenario;
  const start = useMemo(() => LocalDate.today().monthKey, []);
  const [editing, setEditing] = useState<{ event?: LifeEvent; what?: What } | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [peek, setPeek] = useState<Peek | null>(null);
  const [held, setHeld] = useState<number | undefined>(undefined);

  // The events as the area shows them: with the year being tried, where one is.
  const events = useMemo(() => eventsShown(current.lifeEvents, draft?.records), [current.lifeEvents, draft]);
  const was = useMemo(() => triedYears(current.lifeEvents, events), [current.lifeEvents, events]);
  const groups = useMemo(() => budgetGroups(current), [current]);
  const road = useMemo(
    () => roadOf({ events, groups, inflationPct: settings.inflationPct, start, endYear: settings.projectionEndYear, real, holdLast: held }),
    [events, groups, settings.inflationPct, settings.projectionEndYear, start, real, held],
  );
  const colorOf = useCallback((id: string | undefined) => groupColor(groups, id), [groups]);
  const before = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  // The same plan with no life events at all: what the events cost it.
  const bare = useMemo(() => withoutEvents(data, current), [data, active, current.lifeEvents.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = roadReading(road, result, before, bare, real);

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);
  // The road keeps its length while a sign is carried along it, so the years stay under the thumb.
  const carry = useCallback((on: boolean) => setHeld(on ? road.last : undefined), [road.last]);
  const tryYear = useCallback((event: LifeEvent, year: number) => tryRecord(event.copy({ year })), [tryRecord]);
  const open = useCallback((event: LifeEvent) => setEditing({ event }), []);
  const hold = useCallback((event: LifeEvent) => setPeek({ event: event.id }), []);
  const year = useCallback((index: number) => setPeek({ year: index }), []);
  const add = useCallback(() => setEditing({}), []);

  const live = road.events.filter((x) => !x.gone);
  const y = read !== null ? road.years[read] : undefined;
  const lands = y ? live.flatMap((x) => x.dayOne.filter((d) => d.year === y.year).map((d) => ({ x, d }))) : [];
  const today = LocalDate.today();
  return (
    <>
      <section className="ph-ev stage" aria-label="Life events on the road ahead">
        <Head steady="low" title="Life events" detail={active?.name}
          figure={live.length ? { value: y ? y.total : r.lead, format: dollars, word: road.most.added > 0.5 || y ? 'a month' : 'on day one' } : undefined}
          caption={live.length === 0 ? 'Nothing on the road yet'
            : y ? `a month added to the budget in ${y.year}`
            : road.most.added > 0.5 ? `a month added to the budget at its most, in ${road.peakYear}` : `on day one, across ${plural(live.length, 'event')}`}
          note={y ? (lands.length ? lands.slice(0, 2).map(({ x, d }) => `${dayOneName(x, d.sale)} ${d.amount > 0 ? '−' : '+'}${compact(Math.abs(d.amount))}`).join(', ') : '')
            : r.moved ? `Independent ${r.reach ?? 'never'}; ${r.reachSaved ?? 'never'} as saved` : r.trying ? 'Independent the same year as saved'
            : real ? "In today's dollars" : r.next ? `${r.next.event.name}, ${r.next.event.year === today.year ? 'this year' : `in ${plural(r.next.event.year - today.year, 'year')}`}` : ''}>
          {live.length > 0 && (
            <Facts>
              <Fact label="Independent" value={r.reach ?? 'Not yet'} tone={r.moved ? 'warn' : undefined} sub={r.moved ? `${r.reachSaved ?? 'never'} saved` : 'with these'} />
              <Fact label="Net worth" value={<Rolling value={r.worth} format={compact} />} tone={r.trying && Math.abs(r.gap) > 0.5 ? (r.gap > 0 ? 'pos' : 'neg') : undefined}
                sub={r.trying && Math.abs(r.gap) > 0.5 ? `${compact(Math.abs(r.gap))} ${r.gap > 0 ? 'more' : 'less'}` : `by ${r.end.year}`} />
              <Fact label="Day one" value={compact(r.totals.out)} sub={r.totals.in > 0.5 ? `${compact(r.totals.in)} back` : 'in all'} />
              {bare && (
                <Fact label="With none" value={bare.fiYear ?? 'Not yet'}
                  sub={r.sooner === undefined ? 'independent' : r.sooner > 0 ? `${plural(r.sooner, 'year')} sooner` : r.sooner < 0 ? `${plural(-r.sooner, 'year')} later` : 'the same year'} />
              )}
            </Facts>
          )}
        </Head>
        {live.length === 0 ? (
          <div className="ph-ev__blank" role="group" aria-label="Add your first life event">
            {STARTERS.map((what, i) => (
              <button key={what} type="button" className="ph-ev__kind" style={{ '--i': i } as CSSProperties} onClick={() => setEditing({ what })}><Icon name={WHATS[what].icon} fill />{WHATS[what].label}</button>
            ))}
          </div>
        ) : (
          <>
            <div className="ph-ev__bar">
              <div className="legend">
                <span className="legend__item"><span className="ph-ev__swatch ph-ev__swatch--in" />Money in</span>
                <span className="legend__item"><span className="ph-ev__swatch" />Day-one costs</span>
              </div>
              <TodaysDollars />
            </div>
            <div className="ph-ev__chart">
              <Road key={active?.id ?? 'plan'} road={road} colorOf={colorOf} was={was} at={read} onRead={setRead} onYear={year} onOpen={open} onPeek={hold} onTry={tryYear} onCarry={carry} />
            </div>
          </>
        )}
      </section>
      <EventsDeck road={road} colorOf={colorOf} onOpen={open} onPeek={hold} onAdd={add} />
      {live.length > 0 && <RoadYearsDeck road={road} real={real} />}
      <Trying />
      <EventPeek peek={peek} road={road} was={was} colorOf={colorOf} onClose={() => setPeek(null)} onOpen={open} onTry={tryYear} />
      {editing && <EventEditor event={editing.event} what={editing.what} onClose={() => setEditing(null)} />}
    </>
  );
}

/**
 * The sheet a press and hold opens. On an event: its day-one money, what it adds to the budget line by
 * line, what a home is worth, and the way to try it a year earlier or later. On a year of the road:
 * everything that year holds.
 */
function EventPeek({ peek, road, was, colorOf, onClose, onOpen, onTry }: {
  peek: Peek | null;
  road: ReturnType<typeof roadOf>;
  was: Map<string, number>;
  colorOf: (id: string | undefined) => string;
  onClose: () => void;
  onOpen: (event: LifeEvent) => void;
  onTry: (event: LifeEvent, year: number) => void;
}) {
  const [last, setLast] = useState(peek);
  if (peek && peek !== last) setLast(peek);
  if (!last) return null;
  const open = peek !== null;

  if ('year' in last) {
    const y = road.years[Math.min(road.years.length - 1, last.year)]!;
    return (
      <Sheet open={open} onClose={onClose} title={String(y.year)} detail={`${dollars(y.total)} a month added`}>
        <SheetBody><YearLines road={road} index={last.year} /></SheetBody>
      </Sheet>
    );
  }

  const r = road.events.find((x) => x.event.id === last.event);
  if (!r) return null;
  const e = r.event;
  const movable = !r.gone && r.at >= 0;
  const saved = was.get(e.id);
  return (
    <Sheet open={open} onClose={onClose} title={e.name} detail={`${eventWhen(e)}, ${eventUntil(r)}`}>
      <SheetBody>
        <p className="small muted">{describeEvent(r)}</p>
        {r.dayOne.length > 0 && (
          <div className="ph-yf">
            <span className="label">Day one</span>
            {r.dayOne.slice(0, 6).map((d, i) => (
              <Line key={i} label={d.sale ? `Selling ${d.sale.name} leaves` : e.purchase ? 'Down payment' : e.kind === 'income' ? 'Comes in' : 'Goes out'} sub={String(d.year)}
                value={`${d.amount > 0 ? '−' : '+'}${dollars(Math.abs(d.amount))}`} tone={d.amount < 0 ? 'pos' : undefined} />
            ))}
          </div>
        )}
        <AddedLines r={r} colorOf={colorOf} />
        {r.worth && <div><Line label={r.worth.sold ? `Worth when sold in ${r.worth.year}` : `Worth by ${r.worth.year}`} value={dollars(r.worth.value)} /></div>}
        {movable && (
          <div className="ph-ev__try">
            <span className="ph-ev__trywhat"><strong>Try it in</strong><span className="small muted num">{saved !== undefined ? `${saved} as saved` : ''}</span></span>
            <button type="button" className="ph-iconbtn" disabled={e.year <= road.first} onClick={() => onTry(e, e.year - 1)} aria-label="A year earlier"><Icon name="remove" /></button>
            <span className="ph-ev__tryyear figure num">{e.year}</span>
            <button type="button" className="ph-iconbtn" disabled={e.year >= road.last} onClick={() => onTry(e, e.year + 1)} aria-label="A year later"><Icon name="add" /></button>
          </div>
        )}
        <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" onClick={() => { onClose(); onOpen(e); }}><Icon name="edit" />Edit</button>
      </SheetBody>
    </Sheet>
  );
}
