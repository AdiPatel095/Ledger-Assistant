import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { homeAt, homeEquity, type Road, type RoadReading, type What } from '../../app/events/model.ts';
import { usePlanView } from '../../app/plan/view.ts';
import type { LifeEvent } from '../../core/index.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Tape, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';
import { RealToggle, TryBar, useTryKeys } from '../trying.tsx';
import { clamp } from '../plan/model.ts';
import { Years, type YearCol } from '../years.tsx';

/** A budget group as a key: the group's id, or '' for money filed under no group. */
const groupKey = (id: string | undefined): string => id ?? '';

/**
 * What the events add to the budget. The channel is a column a year of what's added a month, stacked by
 * budget group, with the years something begins or ends named under it; then the year the pointer is on as
 * one tape by group. The ledger is each budget group on the same years, with its amount in that year.
 */
export function AddedScene({ road, reading, colorOf, onAdd }: {
  road: Road;
  reading: RoadReading;
  colorOf: (groupId: string | undefined) => string;
  onAdd: (what?: What) => void;
}) {
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const { on } = useScene();
  const [read, setRead] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const Y = road.years.length;
  const peak = road.peakYear !== undefined ? road.peakYear - road.first : 0;
  const at = clamp(read ?? peak, 0, Y - 1);
  const y = road.years[at];
  const top = Math.max(1, road.most.added) * 1.08;
  const steps = useMemo(() => new Set(road.steps), [road]);
  const cols = useMemo(() => road.years.map((year): YearCol => ({
    label: String(year.year), tick: steps.has(year.year),
    up: year.parts.map((p) => ({ id: p.key, group: groupKey(p.groupId), amount: p.amount, color: colorOf(p.groupId) })),
  })), [road, steps, colorOf]);
  const pieces = road.groups.map((g): Piece => ({ id: groupKey(g.id), amount: y.groups.get(g.id) ?? 0, color: g.color, label: g.name, kind: 'hatch' }));
  const most = Math.max(1, ...road.years.flatMap((year) => [...year.groups.values()])) * 1.1;
  const names = new Map(road.events.map((r) => [r.event.id, r.event.name]));
  const group = hot != null ? road.groups.find((g) => groupKey(g.id) === hot) : undefined;
  const none = road.most.added <= 0.5;

  useKeys({ a: () => onAdd(), A: () => onAdd(), t: () => setReal(!real), T: () => setReal(!real) }, on);
  useTryKeys(on);

  return (
    <Scene id="budget" name="Added to the budget" className="lt-fc lt-pl lt-ev"
      figure={<Rolling value={group ? y.groups.get(group.id) ?? 0 : y.total} format={dollars} />}
      caption={none ? 'a month added to the budget by the events'
        : group ? `a month added to ${group.name} in ${y.year}`
        : read == null ? `a month added to the budget at its most, in ${y.year}` : `a month added to the budget in ${y.year}`}
      aside={(
        <>
          {draft && <TryBar />}
          <div className="lt-facts">
            {!none && read != null && <Fact label="At its most"><strong>{dollars(road.most.added)}</strong> a month, in {road.peakYear}</Fact>}
            <Fact label="Day one, in all"><strong>{compact(reading.totals.out)}</strong> out{reading.totals.in > 0.5 ? `, ${compact(reading.totals.in)} in` : ''}</Fact>
          </div>
          <RealToggle />
          <button type="button" className="btn btn--small" onClick={() => visit('budget')}><Icon name="table_chart" />Open Budget</button>
          <button type="button" className="btn btn--small btn--primary" onClick={() => onAdd()} aria-keyshortcuts="A"><Icon name="add" />Add a life event<Key>A</Key></button>
        </>
      )}>
      <Channel>
        <Gutter title={String(y.year)} label={real ? "a month, in today's dollars" : "a month, in that year's dollars"} />
        <Line>
          <Years cols={cols} top={top} at={read == null ? at : null} read={read} hot={hot} onRead={setRead} onHot={setHot} style={{ '--yrs-h': '14.5rem' } as CSSProperties} />
        </Line>
        <Values>
          <div className="lt-legend lt-pl-key lt-pl-key--one">
            {road.groups.map((g) => <span key={groupKey(g.id)}><span className="lt-legend__hatch lt-hatch" style={{ '--c': g.color } as CSSProperties} />{g.name}</span>)}
          </div>
        </Values>

        <Gutter title="Added" label={`a month in ${y.year}, by budget group`} />
        <Line>
          <Tape scale={top} pieces={pieces} labels hot={hot} dim onHot={setHot} style={{ '--tape-h': '5.25rem' } as CSSProperties} />
          <Axis scale={top} />
        </Line>
        <Values figure={dollars(y.total)} note={`${dollars(y.total * 12)} a year`} />
      </Channel>

      <Ledger spread>
        <Row head name="Budget group" values={<span>In {y.year}</span>} />
        {road.groups.map((g) => {
          const key = groupKey(g.id);
          const amount = y.groups.get(g.id) ?? 0;
          const from = y.parts.filter((p) => groupKey(p.groupId) === key).map((p) => names.get(p.eventId)).filter(Boolean);
          return (
            <Row key={key} name={g.name} dot={g.color} sub={from.length ? from.join(', ') : undefined} hot={hot === key} onHot={(is) => setHot(is ? key : null)}
              values={<span><strong>{amount > 0.5 ? dollars(amount) : '–'}</strong>{amount > 0.5 ? <span className="muted"> a month</span> : ''}</span>}>
              <Years slim cols={road.years.map((year) => ({ label: String(year.year), up: [{ id: key, amount: year.groups.get(g.id) ?? 0, color: g.color }] }))} top={most} at={at} onRead={setRead}
                style={{ '--yrs-h': '3rem' } as CSSProperties} />
            </Row>
          );
        })}
        {!none && <Row className="lt-total" name="All of it" values={<span><strong>{dollars(y.total)}</strong><span className="muted"> a month</span></span>} />}
      </Ledger>

      <Readout show={on && read != null && !none}>
        <span className="lt-readout__line"><strong>{y.year}</strong><span className="num">{dollars(y.total)} a month</span></span>
        {road.groups.filter((g) => (y.groups.get(g.id) ?? 0) > 0.5).slice(0, 6).map((g) => (
          <span key={groupKey(g.id)} className="lt-readout__line tiny"><span className="lt-swatch" style={{ '--c': g.color } as CSSProperties} />{g.name}<span className="num">{dollars(y.groups.get(g.id) ?? 0)}</span></span>
        ))}
      </Readout>
    </Scene>
  );
}

const HOME_COLORS = ['var(--c2)', 'var(--c10)', 'var(--c8)', 'var(--c3)', 'var(--c5)'];

/**
 * What the homes are worth. The channel is a column a year: each home's value, the part that is yours
 * hatched and the part still owed on it an outline; then the year the pointer is on as one tape. The ledger
 * is each home on the same years. A home marked as the retirement home isn't shown; none of it is in net worth.
 */
export function HomesScene({ road, onOpen }: { road: Road; onOpen: (event: LifeEvent) => void }) {
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const { on } = useScene();
  const [read, setRead] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const homes = road.homes;
  const Y = road.years.length;
  const color = (n: number): string => HOME_COLORS[n % HOME_COLORS.length];

  const strip = useMemo(() => {
    let top = 1, last = 0;
    const cols = road.years.map((year, i): YearCol => {
      let sum = 0;
      const up = homes.flatMap((h, n) => {
        // A home sold that year has already become the money for the next one, so it isn't stacked with it.
        const v = h.years.get(year.year);
        if (!v) return [];
        sum += v.value;
        last = i;
        return [
          { id: `${h.event.id}:yours`, group: h.event.id, amount: Math.max(0, v.value - v.owed), color: color(n) },
          { id: `${h.event.id}:owed`, group: h.event.id, amount: Math.min(v.owed, v.value), color: color(n), kind: 'line' as const },
        ];
      });
      top = Math.max(top, sum);
      return { label: String(year.year), up };
    });
    return { cols, top: top * 1.08, last };
  }, [road, homes]);
  const at = clamp(read ?? strip.last, 0, Y - 1);
  const year = road.years[at].year;
  const pieces = homes.flatMap((h, n): Piece[] => {
    const v = h.years.get(year);
    return v ? [
      { id: h.event.id, amount: Math.max(0, v.value - v.owed), color: color(n), label: h.event.name, kind: 'hatch' },
      { id: `${h.event.id}:owed`, amount: Math.min(v.owed, v.value), color: color(n), label: 'Still owed', kind: 'line' },
    ] : [];
  });
  const worth = homes.reduce((n, h) => n + (h.years.get(year)?.value ?? 0), 0);
  const yours = homeEquity(road, year) ?? 0;
  const most = Math.max(1, ...homes.flatMap((h) => road.years.map((x) => homeAt(h, x.year)?.value ?? 0))) * 1.1;

  useKeys({ t: () => setReal(!real), T: () => setReal(!real) }, on);
  useTryKeys(on);

  return (
    <Scene id="homes" name="Homes" className="lt-fc lt-pl lt-ev" figure={<Rolling value={yours} format={compact} />}
      caption={`yours in the ${homes.length === 1 ? 'home' : 'homes'} after ${homes.length === 1 ? 'its loan' : 'their loans'}, by the end of ${year}${real ? ", in today's dollars" : ''}`}
      aside={(
        <>
          {draft && <TryBar />}
          <div className="lt-facts">
            <Fact label={`Worth in ${year}`}><strong>{compact(worth)}</strong></Fact>
            <Fact label="Still owed"><strong>{worth - yours > 0.5 ? compact(worth - yours) : 'Nothing'}</strong></Fact>
          </div>
          <RealToggle />
        </>
      )}>
      <Channel>
        <Gutter title={String(year)} label={`${plural(homes.length, 'home')}, by year`} />
        <Line>
          <Years cols={strip.cols} top={strip.top} at={read == null ? at : null} read={read} hot={hot} onRead={setRead} onHot={setHot} style={{ '--yrs-h': '14.5rem' } as CSSProperties} />
        </Line>
        <Values>
          <div className="lt-legend lt-pl-key lt-pl-key--one">
            <span><span className="lt-legend__hatch lt-hatch" />Yours</span>
            <span><span className="lt-pl-key__box" />Still owed</span>
          </div>
        </Values>

        <Gutter title="Worth" label={`by the end of ${year}`} />
        <Line>
          <Tape scale={strip.top} pieces={pieces} labels hot={hot} dim onHot={(id) => setHot(id ? id.replace(/:owed$/, '') : null)} style={{ '--tape-h': '5.25rem' } as CSSProperties} />
          <Axis scale={strip.top} />
        </Line>
        <Values figure={compact(worth)} note={`${compact(yours)} yours`} />
      </Channel>

      <Ledger spread>
        <Row head name="Home" values={<span>In {year}</span>} />
        {homes.map((h, n) => {
          const v = homeAt(h, year);
          const owned = [...h.years.keys()];
          return (
            <Row key={h.event.id} name={h.event.name} dot={color(n)} sub={`bought ${owned[0] ?? h.event.year}${h.sold ? `, sold in ${h.sold.year}` : ''}`}
              hot={hot === h.event.id} onHot={(is) => setHot(is ? h.event.id : null)} onClick={() => onOpen(h.event)}
              values={v ? (
                <>
                  <span><strong>{dollars(v.value)}</strong></span>
                  <span className="tiny muted">{v.owed < 0.5 ? 'paid off' : `${dollars(v.owed)} still owed`}{h.sold?.year === year ? ', sold that year' : ''}</span>
                </>
              ) : <span className="faint">–</span>}>
              <Years slim top={most} at={at} onRead={setRead} style={{ '--yrs-h': '3rem' } as CSSProperties}
                cols={road.years.map((x) => {
                  const w = homeAt(h, x.year);
                  return { label: String(x.year), up: w ? [{ id: 'yours', amount: Math.max(0, w.value - w.owed), color: color(n) }, { id: 'owed', amount: Math.min(w.owed, w.value), color: color(n), kind: 'line' as const }] : [] };
                })} />
            </Row>
          );
        })}
        <Row className="lt-total" name="Yours, after the loans" values={<strong>{dollars(yours)}</strong>} />
      </Ledger>

      <Readout show={on && read != null}>
        <span className="lt-readout__line"><strong>{year}</strong><span className="num">{dollars(worth)}</span></span>
        {homes.map((h, n) => {
          const v = homeAt(h, year);
          return v && (
            <span key={h.event.id} className="lt-readout__line tiny">
              <span className="lt-swatch" style={{ '--c': color(n) } as CSSProperties} />{h.event.name}<span className="num">{dollars(v.value)}, {v.owed < 0.5 ? 'paid off' : `${dollars(v.owed)} owed`}</span>
            </span>
          );
        })}
      </Readout>
    </Scene>
  );
}
