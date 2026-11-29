import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { LifeEvent, LocalDate, type ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { Badge, cx, Icon, Panel, Rolling } from '../../ui/kit.tsx';
import { symbolIcon } from '../month.ts';
import { Trying } from '../plan/Levers.tsx';
import { usePlanResult, usePlanSettings, usePlanView } from '../plan/view.ts';
import { useRoute } from '../router.ts';
import { EventEditor } from './EventEditor.tsx';
import {
  addedSpan, budgetGroups, dayOneYears, describeEvent, eventsShown, eventUntil, eventWhen, groupColor, homeAt, homeEquity, homeYears, isLoanEvent, paidInFull, roadOf,
  roadReading, stepYears, triedYears, withoutEvents,
  type Road as RoadModel, type RoadEvent, type What,
} from './model.ts';
import { groupKey, Road } from './Road.tsx';
// `Trying` (what's being tried, with Save changes and Discard) is the Plan area's, and so are its styles.
import '../plan/plan.css.js';
import './events.css.js';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * Life events: the big things ahead, and what each does to the budget. On the stage is the road from this
 * year to past the last event, with day-one money, what's bought and what's added to the budget each year
 * drawn to scale; a sign can be carried to another year to try it there. Under the stage, every event in
 * order with what it costs on day one and what it adds a month, and what the events add to each budget
 * group year by year.
 */
export default function Events() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const discard = usePlanView((s) => s.discard);
  const result = usePlanResult();
  const settings = usePlanSettings();
  const go = useRoute((s) => s.go);
  const active = data.activeScenario;
  const start = useMemo(() => LocalDate.today().monthKey, []);
  const [editing, setEditing] = useState<{ event?: LifeEvent; what?: What } | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [hotGroup, setHotGroup] = useState<string | null>(null);
  const [hold, setHold] = useState<number | undefined>(undefined);

  // The events as the area shows them: with the year being tried, where one is.
  const events = useMemo(() => eventsShown(current.lifeEvents, draft?.records), [current.lifeEvents, draft]);
  const was = useMemo(() => triedYears(current.lifeEvents, events), [current.lifeEvents, events]);
  const groups = useMemo(() => budgetGroups(current), [current]);
  const road = useMemo(
    () => roadOf({ events, groups, inflationPct: settings.inflationPct, start, endYear: settings.projectionEndYear, real, holdLast: hold }),
    [events, groups, settings.inflationPct, settings.projectionEndYear, start, real, hold],
  );
  const colorOf = useCallback((id: string | undefined) => groupColor(groups, id), [groups]);
  const saved = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  // The same plan with no life events at all: what the events cost it.
  const bare = useMemo(() => withoutEvents(data, current), [data, active, current.lifeEvents.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);
  // The road keeps its length while a sign is carried along it, so the years stay under the pointer.
  const carry = useCallback((on: boolean) => setHold(on ? road.last : undefined), [road.last]);
  const tryYear = useCallback((event: LifeEvent, year: number) => tryRecord(event.copy({ year })), [tryRecord]);
  const open = useCallback((event: LifeEvent) => setEditing({ event }), []);
  const add = useCallback((what?: What) => setEditing({ what }), []);

  const live = road.events.filter((r) => !r.gone);
  return (
    <div className="ev">
      <section className={cx('stage ev-stage', live.length === 0 && 'ev-stage--empty')} aria-label="Life events on the road ahead">
        <Reading road={road} result={result} saved={saved} bare={bare} real={real} scenario={active?.name} own={!!active?.plan} count={live.length} />
        <div className="ev-main">
          <div className="ev-bar">
            {live.length > 0 && (
              <div className="legend ev-legend">
                <span className="legend__item"><span className="ev-swatch ev-swatch--hatch" />Forecast</span>
                <span className="legend__item"><span className="ev-swatch ev-swatch--in" />Money in</span>
                <span className="legend__item"><span className="ev-swatch ev-swatch--out" />Day-one costs</span>
                {road.groups.map((g) => (
                  <span key={groupKey(g.id)} className={cx('legend__item ev-legend__group', hotGroup === groupKey(g.id) && 'ev-legend__group--on')}
                    onPointerEnter={() => setHotGroup(groupKey(g.id))} onPointerLeave={() => setHotGroup(null)}>
                    <span className="legend__dot" style={{ '--swatch': g.color } as CSSProperties} />{g.name}
                  </span>
                ))}
              </div>
            )}
            <span className="spacer" />
            <Trying compact />
            <button type="button" className="btn btn--small ev-real" aria-pressed={real} onClick={() => setReal(!real)}
              title="Shows every amount at today's prices: each year divided by the inflation up to it.">
              <Icon name={real ? 'check_box' : 'check_box_outline_blank'} fill={real} />Today's dollars
            </button>
            <button type="button" className="btn btn--small btn--primary" onClick={() => add()}><Icon name="add" />Add a life event</button>
          </div>
          <Road road={road} colorOf={colorOf} was={was} hot={hot} onHot={setHot} hotGroup={hotGroup} onOpen={open} onTry={tryYear} onCarry={carry} onAdd={add} />
        </div>
      </section>

      <div className="band band--fill" style={{ '--cols': road.groups.length ? 'minmax(0, 1.2fr) minmax(0, 1fr)' : 'minmax(0, 1fr)', '--min': '24rem' } as CSSProperties}>
        <EventList road={road} colorOf={colorOf} hot={hot} onHot={setHot} onOpen={open} onAdd={add} />
        {road.groups.length > 0 && (
          <div className="band__stack">
            <GroupTable road={road} hotGroup={hotGroup} onHotGroup={setHotGroup} onBudget={() => go('budget')} real={real} />
            <HomesTable road={road} hot={hot} onHot={setHot} real={real} />
            <DayOneTable road={road} hot={hot} onHot={setHot} real={real} />
          </div>
        )}
      </div>
      {editing && <EventEditor event={editing.event} what={editing.what} onClose={() => setEditing(null)} />}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

function Fact({ label, children, tone }: { label: string; children: ReactNode; tone?: 'pos' | 'neg' }) {
  return (
    <div className="ev-fact">
      <dt className="label">{label}</dt>
      <dd className={cx('ev-fact__value num', tone)}>{children}</dd>
    </div>
  );
}

/**
 * The figures beside the road: the most the events add to a month, what day one takes in all, and what the
 * plan makes of it (the independence year, and net worth where the road ends). The last two come from the
 * projection with the change being tried, so they move while a sign is carried.
 */
function Reading({ road, result, saved, bare, real, scenario, own, count }: {
  road: RoadModel;
  result: ProjectionResult;
  /** The plan as saved, while a change is being tried. */
  saved: ProjectionResult | undefined;
  /** The plan with no life events in it. */
  bare: ProjectionResult | undefined;
  real: boolean;
  scenario: string | undefined;
  own: boolean;
  count: number;
}) {
  const today = LocalDate.today();
  const { lead, totals, end, worth, reach, trying, reachSaved, moved, gap, next, cost, sooner } = roadReading(road, result, saved, bare, real);
  const text = dollars(lead);
  return (
    <div className="ev-aside">
      <div className="ev-aside__who">
        <h1 className="title ev-aside__name">Life events</h1>
        {scenario && <span className="label truncate" title={own ? `${scenario} has its own setup: changes here stay in it.` : `${scenario} follows your real plan.`}>{scenario}</span>}
      </div>
      {count === 0 ? (
        <div className="ev-aside__lead">
          <p className="ev-aside__blank title">Nothing on the road yet</p>
        </div>
      ) : (
        <>
          <div className="ev-aside__lead">
            <div className="display ev-aside__figure" style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.84)).toFixed(1)}cqi)` }}><Rolling value={lead} format={dollars} /></div>
            <p className="ev-aside__caption">
              {road.most.added > 0.5 ? `a month added to the budget at its most, in ${road.peakYear}` : `on day one, across ${plural(count, 'event')}`}
            </p>
          </div>
          <div className="ev-read">
            <div>
              <div className="label">Independent</div>
              <div className={cx('figure ev-read__value num', moved && 'ev-read__value--trying')}>{reach ?? 'Not reached'}</div>
              <div className={cx('tiny', moved ? (reach !== undefined && (reachSaved === undefined || reach < reachSaved) ? 'pos' : 'neg') : 'muted')}>
                {moved ? `${reachSaved ?? 'never'} as saved` : trying ? 'the same as saved' : 'with these events'}
              </div>
            </div>
            <div>
              <div className="label">Net worth by {end.year}</div>
              <div className={cx('figure ev-read__value num', trying && Math.abs(gap) > 0.5 && 'ev-read__value--trying')}><Rolling value={worth} format={compact} /></div>
              <div className={cx('tiny num', trying && Math.abs(gap) > 0.5 ? (gap > 0 ? 'pos' : 'neg') : 'muted')}>
                {trying && Math.abs(gap) > 0.5 ? `${compact(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than saved` : trying ? 'the same as saved' : real ? "in today's dollars" : `in ${end.year} dollars`}
              </div>
            </div>
          </div>
          <dl className="ev-facts">
            <Fact label="Day one, in all">
              <strong>{compact(totals.out)}</strong> out{totals.in > 0.5 ? <>, <strong>{compact(totals.in)}</strong> in from sales and windfalls</> : ''}
            </Fact>
            {bare && (
              <Fact label="With none of them">
                {bare.fiYear === undefined ? <><strong>Not independent</strong> either</> : (
                  <><strong>{bare.fiYear}</strong> independent{sooner === undefined ? '' : sooner > 0 ? `, ${plural(sooner, 'year')} sooner` : sooner < 0 ? `, ${plural(-sooner, 'year')} later` : ', the same year'}</>
                )}
                {Math.abs(cost) > 0.5 ? <>; <strong>{compact(Math.abs(cost))}</strong> {cost > 0 ? 'more' : 'less'} by {end.year}</> : ''}
              </Fact>
            )}
            {next && (
              <Fact label="Next">
                <strong>{next.event.name}</strong>, {next.event.year === today.year ? 'this year' : `in ${plural(next.event.year - today.year, 'year')}`}
              </Fact>
            )}
          </dl>
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

/** Every event in the order it comes: what it takes on day one and what it adds to the budget a month, each to one scale. */
function EventList({ road, colorOf, hot, onHot, onOpen, onAdd }: {
  road: RoadModel;
  colorOf: (id: string | undefined) => string;
  hot: string | null;
  onHot: (id: string | null) => void;
  onOpen: (event: LifeEvent) => void;
  onAdd: (what?: What) => void;
}) {
  const live = road.events.filter((r) => !r.gone), gone = road.events.filter((r) => r.gone);
  const mostDay = Math.max(1, road.most.out, road.most.in);
  const mostAdd = Math.max(1, ...live.map((r) => r.addsAtStart));
  const row = (r: RoadEvent) => {
    const e = r.event;
    const first = r.dayOne.filter((d) => !d.sale)[0], sale = r.dayOne.find((d) => d.sale);
    const repeats = r.dayOne.filter((d) => !d.sale).length > 1;
    return (
      <button key={e.id} type="button" className={cx('ev-row', hot === e.id && 'ev-row--hot', r.gone && 'ev-row--gone')} title={`Edit ${e.name}`}
        onClick={() => onOpen(e)} onPointerEnter={() => onHot(e.id)} onPointerLeave={() => onHot(null)} onFocus={() => onHot(e.id)} onBlur={() => onHot(null)}>
        <span className="ev-row__name">
          <Badge icon={symbolIcon(e.symbol)} tone={e.kind === 'income' ? 'var(--pos)' : undefined} size="2.125rem" />
          <span className="ev-row__names">
            <span className="ev-row__title truncate">{e.name}</span>
            <span className="tiny muted truncate">{describeEvent(r)}</span>
          </span>
        </span>
        <span className="ev-row__when num">{eventWhen(e)}</span>
        <span className="ev-row__day">
          {first ? (
            <>
              <span className={cx('ev-row__figure num', first.amount < 0 && 'pos')}>{first.amount < 0 ? '+' : '−'}{dollars(Math.abs(first.amount))}{repeats ? ' a year' : ''}</span>
              <span className="ev-row__bar"><span className={cx('ev-row__fill', first.amount < 0 && 'ev-row__fill--in')} style={{ width: pct(Math.abs(first.amount) / mostDay) }} /></span>
              {(e.purchase || repeats) && <span className="tiny muted truncate">{e.purchase ? (isLoanEvent(e) ? 'borrowed' : paidInFull(e) ? 'the whole price' : `down on ${dollars(r.price)}`) : `first in ${first.year}`}</span>}
            </>
          ) : <span className="faint">{r.gone || r.at < 0 ? 'already paid' : '–'}</span>}
          {sale && <span className="tiny pos truncate">+{dollars(-sale.amount)} from selling {sale.sale!.name}</span>}
        </span>
        <span className="ev-row__adds">
          {r.adds.length > 0 ? (
            <>
              <span className="ev-row__figure num">{r.addsAtStart > 0.5 ? `${dollars(r.addsAtStart)} a month` : 'later on'}</span>
              <span className="ev-row__bar ev-row__bar--stack">
                {r.adds.filter((a) => a.from === r.schedule.starts.year).map((a, i) => <span key={i} className="ev-hatch" style={{ width: pct(a.amount / mostAdd), '--c': colorOf(a.categoryId) } as CSSProperties} />)}
              </span>
              {r.adds.map((a, i) => (
                <span key={i} className="ev-row__line tiny">
                  <span className="ev-dot" style={{ background: colorOf(a.categoryId) }} />
                  <span className="truncate muted">{a.name}, {addedSpan(a)}</span>
                  <span className="num">{dollars(a.amount)}</span>
                </span>
              ))}
            </>
          ) : <span className="faint">nothing</span>}
        </span>
        <span className="ev-row__until small muted">{eventUntil(r)}</span>
      </button>
    );
  };
  return (
    <Panel title="Every event, in order" detail={road.events.length ? plural(road.events.length, 'event') : undefined} scroll
      action={<button type="button" className="btn btn--small" onClick={() => onAdd()}><Icon name="add" />Add</button>}>
      {road.events.length === 0 ? (
        <div className="ev-none">
          <p className="empty">No life events yet.</p>
          <div><button type="button" className="btn btn--primary" onClick={() => onAdd()}><Icon name="add" />Add a life event</button></div>
        </div>
      ) : (
        <div className="ev-rows ev-scroll">
          <div className="ev-rows__head label" aria-hidden="true">
            <span>Event</span><span>When</span><span>Day one</span><span>Adds to the budget</span><span>Until</span>
          </div>
          {live.map(row)}
          {gone.length > 0 && <div className="ev-rows__kind"><h3 className="title">Already behind you</h3></div>}
          {gone.map(row)}
        </div>
      )}
    </Panel>
  );
}

/** What the events add to each budget group, in every year something begins or ends. */
function GroupTable({ road, hotGroup, onHotGroup, onBudget, real }: {
  road: RoadModel;
  hotGroup: string | null;
  onHotGroup: (key: string | null) => void;
  onBudget: () => void;
  real: boolean;
}) {
  const years = stepYears(road);
  const most = Math.max(1, ...years.flatMap((y) => [...y.groups.values()]));
  const cell = (n: number): string => (n < 0.5 ? '–' : dollars(n));
  return (
    <Panel title="Added to each budget group" detail={`a month, ${real ? "in today's dollars" : "in each year's dollars"}`}
      action={<button type="button" className="btn btn--small" onClick={onBudget}><Icon name="table_chart" />Open Budget</button>}>
      <div className="ev-table__wrap">
        <div className="ev-table" style={{ '--n': years.length } as CSSProperties} role="table" aria-label="What life events add to each budget group, by year">
          <div className="ev-table__head label" role="row">
            <span role="columnheader">Budget group</span>
            {years.map((y) => <span key={y.year} role="columnheader" className="num">{y.year}</span>)}
          </div>
          {road.groups.map((g) => (
            <div key={groupKey(g.id)} role="row" className={cx('ev-table__row', hotGroup === groupKey(g.id) && 'ev-table__row--hot')}
              onPointerEnter={() => onHotGroup(groupKey(g.id))} onPointerLeave={() => onHotGroup(null)}>
              <span role="rowheader" className="ev-table__name"><span className="ev-dot" style={{ background: g.color }} /><span className="truncate">{g.name}</span></span>
              {years.map((y) => {
                const v = y.groups.get(g.id) ?? 0;
                return (
                  <span key={y.year} role="cell" className={cx('ev-table__cell num', v < 0.5 && 'faint')}>
                    {cell(v)}
                    <span className="ev-table__bar" style={{ width: pct(v / most), background: g.color }} />
                  </span>
                );
              })}
            </div>
          ))}
          <div className="ev-table__total" role="row">
            <span role="rowheader">All of it</span>
            {years.map((y) => <span key={y.year} role="cell" className="num">{cell(y.total)}</span>)}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/**
 * What the homes are worth, year by year, with what is still owed on each and what is yours after the loans.
 * A home marked as the retirement home is left out.
 */
function HomesTable({ road, hot, onHot, real }: { road: RoadModel; hot: string | null; onHot: (id: string | null) => void; real: boolean }) {
  if (!road.homes.length) return null;
  const at = homeAt;
  const years = homeYears(road);
  const most = Math.max(1, ...road.homes.flatMap((h) => years.map((y) => at(h, y)?.value ?? 0)));
  const equity = (year: number): number | undefined => homeEquity(road, year);
  return (
    <Panel title="What the homes are worth" detail={real ? "in today's dollars" : "in each year's dollars"}>
      <div className="ev-table__wrap ev-scroll">
        <div className="ev-table" style={{ '--n': years.length } as CSSProperties} role="table" aria-label="What each home is worth and what is still owed on it, by year">
          <div className="ev-table__head label" role="row">
            <span role="columnheader">Home</span>
            {years.map((y) => <span key={y} role="columnheader" className="num">{y}</span>)}
          </div>
          {road.homes.map((h) => (
            <div key={h.event.id} className={cx('ev-homes__home', hot === h.event.id && 'ev-homes__home--hot')} onPointerEnter={() => onHot(h.event.id)} onPointerLeave={() => onHot(null)}>
              <div role="row" className="ev-table__row ev-homes__worth">
                <span role="rowheader" className="ev-table__name"><span className="truncate">{h.event.name}</span></span>
                {years.map((y) => {
                  const v = at(h, y);
                  return (
                    <span key={y} role="cell" className={cx('ev-table__cell num', !v && 'faint')} title={v && h.sold?.year === y ? 'Sold that year' : undefined}>
                      {v ? dollars(v.value) : '–'}
                      {v && <span className="ev-table__bar ev-homes__bar" style={{ width: pct(v.value / most) }} />}
                    </span>
                  );
                })}
              </div>
              <div role="row" className="ev-table__row ev-homes__owed">
                <span role="rowheader" className="ev-table__name muted"><span className="truncate">still owed{h.sold ? `, sold in ${h.sold.year}` : ''}</span></span>
                {years.map((y) => {
                  const v = at(h, y);
                  return <span key={y} role="cell" className={cx('ev-table__cell num muted', !v && 'faint')}>{!v ? '–' : v.owed < 0.5 ? 'paid off' : dollars(v.owed)}</span>;
                })}
              </div>
            </div>
          ))}
          <div className="ev-table__total" role="row">
            <span role="rowheader">Yours, after the loans</span>
            {years.map((y) => {
              const e = equity(y);
              return <span key={y} role="cell" className="num">{e === undefined ? '–' : dollars(e)}</span>;
            })}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** Day-one money year by year: what has to be on hand, and what a sale or a windfall brings in the same year. */
function DayOneTable({ road, hot, onHot, real }: { road: RoadModel; hot: string | null; onHot: (id: string | null) => void; real: boolean }) {
  const rows = dayOneYears(road).map((y) => [y.year, y] as const);
  const most = Math.max(1, ...rows.map(([, y]) => Math.max(y.out, y.in)));
  if (!rows.length) return null;
  return (
    <Panel title="Day one, year by year" detail={real ? "in today's dollars" : "in each year's dollars"} scroll>
      <div className="ev-days ev-scroll">
        <div className="ev-days__head label" aria-hidden="true"><span>Year</span><span>What lands</span><span>Goes out</span><span>Comes in</span><span>To find</span></div>
        {rows.map(([year, y]) => {
          const net = y.out - y.in;
          return (
            <div key={year} className={cx('ev-days__row', y.events.some((r) => r.event.id === hot) && 'ev-days__row--hot')}
              onPointerEnter={() => onHot(y.events[0]!.event.id)} onPointerLeave={() => onHot(null)}>
              <span className="ev-days__year num">{year}</span>
              <span className="truncate">{y.events.map((r) => r.event.name).join(', ')}</span>
              <span className="ev-days__cell num">{y.out > 0.5 ? dollars(y.out) : <span className="faint">–</span>}<span className="ev-days__bar ev-row__fill" style={{ width: pct(y.out / most) }} /></span>
              <span className="ev-days__cell num pos">{y.in > 0.5 ? `+${dollars(y.in)}` : <span className="faint">–</span>}<span className="ev-days__bar ev-row__fill ev-row__fill--in" style={{ width: pct(y.in / most) }} /></span>
              <span className={cx('ev-days__net num', net < -0.5 && 'pos')}>{net < -0.5 ? `${dollars(-net)} left over` : dollars(net)}</span>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
