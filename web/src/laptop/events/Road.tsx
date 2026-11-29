import { useMemo, useState, type CSSProperties } from '@ledger/view';
import {
  STARTERS, dayOneYears, describeEvent, eventUntil, eventWhen, isLoanEvent, paidInFull, WHATS,
  type Road, type RoadEvent, type RoadReading, type What,
} from '../../app/events/model.ts';
import { symbolIcon } from '../../app/month.ts';
import { usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type LifeEvent } from '../../core/index.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Tabs, Tape, useKeys, useScene, Values } from '../kit.tsx';
import { RealToggle, TryBar, useTryKeys } from '../trying.tsx';
import { clamp } from '../plan/model.ts';
import { Marks, Stretch, Years, type YearCol, type YearMark } from '../years.tsx';

type View = 'events' | 'days';

/**
 * The events along the years. Each stands as a mark at its year, over a column a year of day-one money to
 * one scale: what comes in (a sale, a windfall) over the line, what goes out (a cost, a down payment) under
 * it. The ledger is every event on the same years: a purchase from the month it's bought, its loan hatched
 * until it's paid off or the thing is sold, and under it each running cost while it runs.
 *
 * A mark is carried along the years to try the event there: the columns, every row and the plan's figures
 * follow as it moves, and it comes to rest on the year it's let go in. Nothing is saved until Save changes.
 */
export function RoadScene({ road, reading, was, colorOf, hot, onHot, onOpen, onAdd, onTry, onCarry }: {
  road: Road;
  /** What the plan makes of the events. */
  reading: RoadReading;
  /** The saved year of each event that's being tried in another one. */
  was: Map<string, number>;
  colorOf: (groupId: string | undefined) => string;
  hot: string | null;
  onHot: (id: string | null) => void;
  onOpen: (event: LifeEvent) => void;
  onAdd: (what?: What) => void;
  onTry: (event: LifeEvent, year: number) => void;
  /** A mark was picked up (true) or put down. */
  onCarry: (on: boolean) => void;
}) {
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const { on } = useScene();
  const [read, setRead] = useState<number | null>(null);
  const [view, setView] = useState<View>('events');
  const [carrying, setCarrying] = useState(false);
  const today = LocalDate.today();
  const Y = road.years.length;
  const live = useMemo(() => road.events.filter((r) => !r.gone), [road]);
  const gone = useMemo(() => road.events.filter((r) => r.gone), [road]);
  const days = useMemo(() => dayOneYears(road), [road]);

  // Day-one money as columns: in over the line, out under it, a part an event.
  const strip = useMemo(() => {
    const cols: YearCol[] = road.years.map((y) => ({ label: String(y.year), up: [], down: [] }));
    for (const r of live) for (const d of r.dayOne) {
      const col = cols[d.year - road.first];
      if (!col) continue;
      const part = { id: `${r.event.id}:${d.sale ? 's' : 'd'}:${d.at}`, group: r.event.id, amount: Math.abs(d.amount), color: d.amount > 0 ? 'var(--accent)' : 'var(--c1)' };
      if (d.amount > 0) col.down!.push(part);
      else col.up.push(part);
    }
    const sum = (list: { amount: number }[]): number => list.reduce((n, x) => n + x.amount, 0);
    const came = Math.max(0, ...cols.map((c) => sum(c.up))), out = Math.max(0, ...cols.map((c) => sum(c.down!)));
    const most = Math.max(came, out, 1);
    return { cols, top: Math.max(came * 1.12, most * 0.1), low: Math.max(out * 1.12, most * 0.1) };
  }, [road, live]);

  const marks = useMemo<YearMark[]>(() => live.map((r) => ({
    id: r.event.id, index: clamp(Math.floor(r.at / 12), 0, Y - 1), icon: symbolIcon(r.event.symbol), name: r.event.name,
    note: was.has(r.event.id) ? `${was.get(r.event.id)} as saved` : r.at < 0 ? `since ${r.event.year}` : undefined,
    tried: was.has(r.event.id), fixed: r.at < 0, pos: r.event.kind === 'income',
  })), [live, was, Y]);
  const byId = (id: string | null): RoadEvent | undefined => (id ? road.events.find((r) => r.event.id === id) : undefined);
  const carry = (id: string, index: number) => {
    const r = byId(id);
    if (r) onTry(r.event, road.first + index);
  };
  const step = (by: number) => {
    const r = byId(hot);
    if (r && r.at >= 0) onTry(r.event, clamp(r.event.year + by, road.first, road.last));
  };

  const at = read != null ? road.years[read] : undefined;
  const day = at ? days.find((d) => d.year === at.year) : undefined;
  const focus = byId(hot);
  const first = focus?.dayOne.filter((d) => !d.sale)[0];
  const net = day ? day.out - day.in : 0;
  const t = reading.totals;
  const value = focus ? Math.abs(first?.amount ?? 0) : at ? Math.abs(net) : t.out;
  const caption = focus
    ? first ? `${first.amount < 0 ? 'comes in' : paidInFull(focus.event) ? 'paid in full' : focus.event.purchase ? 'down' : 'goes out'} on day one of ${focus.event.name}, ${eventWhen(focus.event)}` : `${focus.event.name}: nothing lands on day one`
    : at ? (!day ? `nothing lands on day one in ${at.year}` : net < -0.5 ? `left over on day one in ${at.year}` : `to find on day one in ${at.year}`)
    : `goes out on day one, across ${plural(live.length, 'event')}`;
  const most = Math.max(1, ...days.map((d) => Math.max(d.out, d.in))) * 1.05;
  const xMonth = (months: number): number => clamp(months / road.months, 0, 1);
  const xYear = (year: number): number => clamp((year - road.first) / Y, 0, 1);

  useKeys({
    a: () => onAdd(), A: () => onAdd(), t: () => setReal(!real), T: () => setReal(!real),
    '[': () => step(-1), ']': () => step(1),
  }, on);
  useTryKeys(on);

  const row = (r: RoadEvent) => {
    const e = r.event, p = e.purchase;
    const own = r.dayOne.filter((d) => !d.sale), sale = r.dayOne.find((d) => d.sale);
    const lead = own[0], repeats = own.length > 1;
    const color = colorOf(p?.categoryId);
    const costs = r.adds.filter((a) => !a.loan).slice(0, 3);
    return (
      <Row key={e.id} name={e.name} sub={`${eventWhen(e)}, ${describeEvent(r)}`} dim={r.gone} hot={hot === e.id} onHot={(is) => onHot(is ? e.id : null)} onClick={() => onOpen(e)}
        className={cx(was.has(e.id) && 'lt-ev-row--tried')}
        values={(
          <>
            <span>
              {lead ? <strong className={cx(lead.amount < 0 && 'pos')}>{lead.amount < 0 ? '+' : '−'}{dollars(Math.abs(lead.amount))}</strong> : <span className="faint">{r.gone || r.at < 0 ? 'already paid' : '–'}</span>}
              {lead && <span className="muted">{repeats ? ' a year' : p ? (isLoanEvent(e) ? ' borrowed' : paidInFull(e) ? ' in full' : ' down') : ''}</span>}
            </span>
            <span className="tiny muted lt-ev-more">
              {sale ? <span className="pos">+{dollars(-sale.amount)} from selling {sale.sale!.name}. </span> : ''}
              {r.adds.length > 0 ? `${r.addsAtStart > 0.5 ? `${dollars(r.addsAtStart)} a month added` : 'Adds later on'}, ${eventUntil(r)}` : eventUntil(r)}
            </span>
          </>
        )}>
        <div className="lt-ev-span">
          {p && <Stretch className="lt-ev-span__kept" from={xMonth(r.at)} to={xMonth(Math.min(r.keptTo, road.months))} color={color} kind="line" />}
          {p && r.loanTo > r.at && <Stretch className="lt-ev-span__loan" from={xMonth(r.at)} to={xMonth(r.loanTo)} color={color} kind="hatch" />}
          {!p && own.map((d) => <Stretch key={d.at} className="lt-ev-span__day" from={xYear(d.year)} to={xYear(d.year + 1)} color={d.amount < 0 ? 'var(--c1)' : 'var(--accent)'} kind="hatch" />)}
          {costs.map((a, i) => (
            <Stretch key={i} className="lt-ev-span__cost" from={xYear(a.from)} to={xYear((a.to ?? road.last) + 1)} color={colorOf(a.categoryId)} kind="solid" />
          ))}
          {read != null && <span className="lt-ev-span__at" style={{ left: `${(read / Y) * 100}%`, width: `${100 / Y}%` }} />}
        </div>
      </Row>
    );
  };

  return (
    <Scene id="events" name="Events" className="lt-fc lt-pl lt-ev" figure={<Rolling value={value} format={compact} />} caption={caption}
      tone={focus && first && first.amount < 0 ? 'pos' : undefined}
      aside={(
        <>
          {draft && <TryBar />}
          {live.length > 0 && (
            <div className="lt-facts">
              <Fact label="Independent" tone={reading.moved ? (reading.reach !== undefined && (reading.reachSaved === undefined || reading.reach < reading.reachSaved) ? 'pos' : 'neg') : undefined}>
                <strong>{reading.reach ?? 'Not reached'}</strong>{reading.moved ? `, ${reading.reachSaved ?? 'never'} as saved` : ''}
              </Fact>
              <Fact label={`Net worth by ${reading.end.year}`} tone={reading.trying && Math.abs(reading.gap) > 0.5 ? (reading.gap > 0 ? 'pos' : 'neg') : undefined}>
                <strong>{compact(reading.worth)}</strong>{reading.trying && Math.abs(reading.gap) > 0.5 ? `, ${compact(Math.abs(reading.gap))} ${reading.gap > 0 ? 'more' : 'less'} than saved` : ''}
              </Fact>
              {!draft && reading.sooner !== undefined && (
                <Fact label="With none of them">
                  <strong>{reading.reach !== undefined ? reading.reach - reading.sooner : 'Not reached'}</strong>
                  {Math.abs(reading.cost) > 0.5 ? `, ${compact(Math.abs(reading.cost))} ${reading.cost > 0 ? 'more' : 'less'}` : ''}
                </Fact>
              )}
            </div>
          )}
          <RealToggle />
          {!draft && <button type="button" className="btn btn--small btn--primary" onClick={() => onAdd()} aria-keyshortcuts="A"><Icon name="add" />Add a life event<Key>A</Key></button>}
        </>
      )}>
      {live.length === 0 ? (
        <Channel>
          <Gutter title="The years" label="nothing stands on them yet" />
          <div className="lt-ev-add" role="group" aria-label="Add a life event">
            {STARTERS.map((what) => <button key={what} type="button" className="lt-ev-add__kind" onClick={() => onAdd(what)}><Icon name={WHATS[what].icon} />{WHATS[what].label}</button>)}
          </div>
          <span />
        </Channel>
      ) : (
        <Channel className="lt-ev-ch">
          <Gutter title={at ? String(at.year) : 'Day one'} label={at ? (at.year === today.year ? 'this year' : `${plural(at.year - today.year, 'year')} on`) : `${road.first} to ${road.last}`}>
            <span className="lt-steps">
              <button type="button" className="lt-step" onClick={() => step(-1)} disabled={!focus || focus.at < 0} aria-label="Try it a year earlier" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
              <button type="button" className="lt-step" onClick={() => step(1)} disabled={!focus || focus.at < 0} aria-label="Try it a year later" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
            </span>
          </Gutter>
          <Line>
            <Marks n={Y} marks={marks} rows={4} hot={hot} onHot={onHot} onPress={(id) => { const r = byId(id); if (r) onOpen(r.event); }} onCarry={carry}
              onCarrying={(id) => { setCarrying(!!id); onCarry(!!id); }} />
            <Years cols={strip.cols} top={strip.top} low={strip.low} read={read} hot={hot} live={carrying} onRead={setRead} onHot={onHot}
              style={{ '--yrs-h': '11rem' } as CSSProperties} />
          </Line>
          <Values className="lt-values--facts">
            <div className="lt-legend lt-pl-key">
              <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--c1)' } as CSSProperties} />Comes in</span>
              <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />Goes out</span>
            </div>
            <Fact label={day ? `Goes out in ${day.year}` : 'Goes out, in all'}><strong>{compact(day ? day.out : t.out)}</strong></Fact>
            {(day ? day.in : t.in) > 0.5 && <Fact label="Comes in" tone="pos"><strong>{compact(day ? day.in : t.in)}</strong></Fact>}
            {reading.next && !at && (
              <Fact label="Next"><span className="lt-ev-next">{reading.next.event.name}, {reading.next.event.year === today.year ? 'this year' : `in ${plural(reading.next.event.year - today.year, 'year')}`}</span></Fact>
            )}
          </Values>
        </Channel>
      )}

      {view === 'days' && days.length > 0 ? (
        <Ledger>
          <Row head name={<Tabs label="What the rows are" value={view} options={[{ value: 'events', label: 'Events' }, { value: 'days', label: 'Day one by year' }]} onChange={setView} />} values={<span>To find</span>}><Axis scale={most} /></Row>
          {days.map((d) => {
            const find = d.out - d.in;
            return (
              <Row key={d.year} name={String(d.year)} sub={d.events.map((r) => r.event.name).join(', ')} hot={d.events.some((r) => r.event.id === hot)}
                onHot={(is) => onHot(is ? d.events[0].event.id : null)}
                values={(
                  <>
                    <span className={cx(find < -0.5 && 'pos')}><strong>{dollars(Math.abs(find))}</strong>{find < -0.5 ? ' left over' : ''}</span>
                    <span className="tiny muted">{dollars(d.out)} out{d.in > 0.5 ? <span className="pos">, +{dollars(d.in)} in</span> : ''}</span>
                  </>
                )}>
                <Tape scale={most} limit={d.out} target style={{ '--tape-h': '1.5rem' } as CSSProperties} pieces={[
                  { id: 'in', amount: Math.min(d.in, d.out), color: 'var(--c1)', kind: 'hatch' },
                  { id: 'find', amount: Math.max(0, d.out - d.in), color: 'var(--accent)', kind: 'hatch' },
                  { id: 'over', amount: Math.max(0, d.in - d.out), color: 'var(--c1)', kind: 'line' },
                ]} />
              </Row>
            );
          })}
        </Ledger>
      ) : (
        <Ledger>
          <Row head name={days.length > 0 ? <Tabs label="What the rows are" value={view} options={[{ value: 'events', label: 'Events' }, { value: 'days', label: 'Day one by year' }]} onChange={setView} /> : 'Every event, in order'} values={<span>Day one</span>}>
            <div className="lt-ev-axis" aria-hidden="true"><span>{road.first}</span><span>{road.last}</span></div>
          </Row>
          {road.events.length === 0 && (
            <div className="lt-none"><button type="button" className="btn btn--primary" onClick={() => onAdd()}><Icon name="add" />Add a life event</button></div>
          )}
          {live.map(row)}
          {gone.length > 0 && <Row className="lt-sect__head" name="Already behind you" />}
          {gone.map(row)}
        </Ledger>
      )}

      <Readout show={on && !carrying && (!!focus || !!at)}>
        {focus ? (
          <>
            <span className="lt-readout__line"><strong>{focus.event.name}</strong><span className="num">{eventWhen(focus.event)}</span></span>
            <span className="tiny">{describeEvent(focus)}</span>
            {focus.adds.slice(0, 4).map((a, i) => (
              <span key={i} className="lt-readout__line tiny"><span className="lt-swatch" style={{ '--c': colorOf(a.categoryId) } as CSSProperties} />{a.name}<span className="num">{dollars(a.amount)} a month</span></span>
            ))}
          </>
        ) : at && (
          <>
            <span className="lt-readout__line"><strong>{at.year}</strong>{day && <span className="num">{dollars(Math.abs(net))} {net < -0.5 ? 'left over' : 'to find'}</span>}</span>
            {live.flatMap((r) => r.dayOne.filter((d) => d.year === at.year).map((d) => (
              <span key={`${r.event.id}${d.sale ? 's' : ''}`} className="lt-readout__line tiny">
                <span className="truncate">{d.sale ? `Selling ${d.sale.name} leaves` : r.event.purchase ? `${r.event.name}, down payment` : r.event.name}</span>
                <span className="num">{d.amount > 0 ? '−' : '+'}{dollars(Math.abs(d.amount))}</span>
              </span>
            ))).slice(0, 6)}
            {at.total > 0.5 && <span className="tiny num">{dollars(at.total)} a month added to the budget</span>}
          </>
        )}
      </Readout>
    </Scene>
  );
}
