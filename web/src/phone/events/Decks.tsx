import { memo, useState, type CSSProperties } from '@ledger/view';
import {
  addedSpan, dayOneYears, describeEvent, eventUntil, eventWhen, homeAt, homeEquity, isLoanEvent, paidInFull,
  type Road as RoadModel, type RoadEvent,
} from '../../app/events/model.ts';
import { symbolIcon } from '../../app/month.ts';
import type { LifeEvent } from '../../core/index.ts';
import { dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { AreaKey, Deck, Line, Press, Readout } from '../kit.tsx';
import { clamp } from '../plan/ease.ts';
import { Strip } from '../plan/Strip.tsx';

const pct = (n: number): string => `${(clamp(n, 0, 1) * 100).toFixed(2)}%`;
/** What a line of day-one money is, for an event. */
export const dayOneName = (r: RoadEvent, sale: LifeEvent | undefined): string =>
  (sale ? `Selling ${sale.name} leaves` : r.event.purchase ? (isLoanEvent(r.event) ? `${r.event.name}, borrowed` : paidInFull(r.event) ? `${r.event.name}, the whole price` : `${r.event.name}, down payment`) : r.event.name);

/**
 * Every event in the order it comes: what it takes (or brings) on day one and what it adds to the budget a
 * month, each drawn to one scale. Pressing one opens the shared editor; a press and hold says what it
 * costs and adds, line by line, and tries it in another year.
 */
export const EventsDeck = memo(function EventsDeck({ road, colorOf, onOpen, onPeek, onAdd }: {
  road: RoadModel;
  colorOf: (id: string | undefined) => string;
  onOpen: (event: LifeEvent) => void;
  onPeek: (event: LifeEvent) => void;
  onAdd: () => void;
}) {
  const live = road.events.filter((r) => !r.gone), gone = road.events.filter((r) => r.gone);
  const mostDay = Math.max(1, road.most.out, road.most.in);
  const mostAdd = Math.max(1, ...live.map((r) => r.addsAtStart));
  const row = (r: RoadEvent) => {
    const e = r.event;
    const first = r.dayOne.filter((d) => !d.sale)[0], sale = r.dayOne.find((d) => d.sale);
    const repeats = r.dayOne.filter((d) => !d.sale).length > 1;
    return (
      <Press key={e.id} className={cx('ph-evrow', r.gone && 'ph-evrow--gone')} onTap={() => onOpen(e)} onHold={() => onPeek(e)}>
        <span className="ph-evrow__line">
          <Icon name={symbolIcon(e.symbol)} fill className={cx('ph-evrow__icon', e.kind === 'income' && 'pos')} />
          <span className="ph-evrow__name truncate">{e.name}</span>
          <span className="ph-evrow__when num">{eventWhen(e)}</span>
        </span>
        <span className="small muted truncate">{describeEvent(r)}</span>
        <span className="ph-evrow__cols">
          <span className="ph-evrow__col">
            <span className="tiny muted">Day one</span>
            {first
              ? <span className={cx('ph-evrow__figure num', first.amount < 0 && 'pos')}>{first.amount < 0 ? '+' : '−'}{dollars(Math.abs(first.amount))}{repeats ? ' a year' : ''}</span>
              : <span className="ph-evrow__figure muted">{r.gone || r.at < 0 ? 'already paid' : '–'}</span>}
            <span className="ph-evrow__bar">{first && <span className={cx(first.amount < 0 && 'ph-evrow__in')} style={{ width: pct(Math.abs(first.amount) / mostDay) }} />}</span>
            {sale && <span className="tiny pos truncate">+{dollars(-sale.amount)} from selling {sale.sale!.name}</span>}
          </span>
          <span className="ph-evrow__col">
            <span className="tiny muted">Adds a month</span>
            <span className="ph-evrow__figure num">{r.adds.length === 0 ? '–' : r.addsAtStart > 0.5 ? dollars(r.addsAtStart) : 'later on'}</span>
            <span className="ph-evrow__bar ph-evrow__bar--stack">
              {r.adds.filter((a) => a.from === r.schedule.starts.year).map((a, i) => <span key={i} className="ph-evrow__hatch" style={{ width: pct(a.amount / mostAdd), '--c': colorOf(a.categoryId) } as CSSProperties} />)}
            </span>
            <span className="tiny muted truncate">{eventUntil(r)}</span>
          </span>
        </span>
      </Press>
    );
  };
  return (
    <Deck title="Every event" detail={road.events.length ? plural(road.events.length, 'event') : undefined} className="ph-evs"
      action={<button type="button" className="ph-btn" onClick={onAdd}><Icon name="add" />Add</button>}>
      {road.events.length === 0 && <p className="ph-empty">No life events yet.</p>}
      <div className="ph-evs__list">{live.map(row)}</div>
      {gone.length > 0 && (
        <div className="ph-evs__list">
          <span className="label ph-evs__h">Already behind you</span>
          {gone.map(row)}
        </div>
      )}
    </Deck>
  );
});

/** One year of the road, in full: what lands on day one, what's added to each budget group, and what the homes are worth. */
export function YearLines({ road, index }: { road: RoadModel; index: number }) {
  const y = road.years[clamp(index, 0, road.years.length - 1)]!;
  const lands = road.events.filter((r) => !r.gone).flatMap((r) => r.dayOne.filter((d) => d.year === y.year).map((d) => ({ r, d })));
  const day = dayOneYears(road).find((d) => d.year === y.year);
  const homes = road.homes.map((h) => ({ h, v: homeAt(h, y.year) })).filter((x) => x.v !== undefined);
  const equity = homeEquity(road, y.year);
  const groups = road.groups.filter((g) => (y.groups.get(g.id) ?? 0) > 0.5);
  return (
    <>
      {lands.length > 0 && (
        <div className="ph-yf">
          <span className="label">Day one</span>
          {lands.map(({ r, d }) => (
            <Line key={`${r.event.id}${d.sale ? 's' : ''}`} label={dayOneName(r, d.sale)} value={`${d.amount > 0 ? '−' : '+'}${dollars(Math.abs(d.amount))}`} tone={d.amount < 0 ? 'pos' : undefined} />
          ))}
          {day && lands.length > 1 && (
            <Line label={<strong>{day.out - day.in < -0.5 ? 'Left over' : 'To find'}</strong>} value={dollars(Math.abs(day.out - day.in))} tone={day.out - day.in < -0.5 ? 'pos' : undefined} />
          )}
        </div>
      )}
      <div className="ph-yf">
        <span className="label">Added to the budget, a month</span>
        {groups.length === 0 && <Line label="Nothing this year" value="–" />}
        {groups.map((g) => <Line key={g.id ?? ''} dot={g.color} label={g.name} value={dollars(y.groups.get(g.id) ?? 0)} />)}
        {groups.length > 1 && <Line label={<strong>All of it</strong>} value={dollars(y.total)} />}
      </div>
      {homes.length > 0 && (
        <div className="ph-yf">
          <span className="label">What the homes are worth</span>
          {homes.map(({ h, v }) => (
            <Line key={h.event.id} label={h.event.name} value={dollars(v!.value)}
              sub={h.sold?.year === y.year ? `sold; ${dollars(v!.owed)} still owed` : v!.owed < 0.5 ? 'paid off' : `${dollars(v!.owed)} still owed`} />
          ))}
          {equity !== undefined && <Line label={<strong>Yours, after the loans</strong>} value={dollars(equity)} />}
        </div>
      )}
    </>
  );
}

/**
 * The road one year at a time: the strip is what the events add to a month in every year, the thumb runs
 * along it, and under it is that year in full.
 */
export const RoadYearsDeck = memo(function RoadYearsDeck({ road, real }: { road: RoadModel; real: boolean }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const peak = road.peakYear !== undefined ? road.peakYear - road.first : 0;
  const i = clamp(read ?? picked ?? peak, 0, road.years.length - 1);
  const y = road.years[i]!;
  const most = Math.max(1, road.most.added);
  return (
    <Deck title="Year by year" detail={real ? "in today's dollars" : "in each year's dollars"}>
      <Readout value={<Rolling value={y.total} format={dollars} />} caption={`a month added to the budget in ${y.year}`}
        action={(
          <span className="ph-steps">
            <button type="button" className="ph-iconbtn" disabled={i <= 0} onClick={() => setPicked(i - 1)} aria-label="The year before"><Icon name="chevron_left" /></button>
            <button type="button" className="ph-iconbtn" disabled={i >= road.years.length - 1} onClick={() => setPicked(i + 1)} aria-label="The year after"><Icon name="chevron_right" /></button>
          </span>
        )} />
      <Strip heights={road.years.map((x) => x.total / most)} at={i} onAt={setPicked} onRead={setRead} label="What the events add to a month, year by year"
        ends={[String(road.first), String(road.last)]} />
      <YearLines road={road} index={i} />
      <AreaKey to="budget" />
      <AreaKey to="plan" />
    </Deck>
  );
});

/** A line an event adds to the budget, for its sheet. */
export function AddedLines({ r, colorOf }: { r: RoadEvent; colorOf: (id: string | undefined) => string }) {
  if (!r.adds.length) return null;
  return (
    <div className="ph-yf">
      <span className="label">Adds to the budget, a month</span>
      {r.adds.map((a, i) => <Line key={i} dot={colorOf(a.categoryId)} label={a.name} sub={addedSpan(a)} value={dollars(a.amount)} />)}
    </div>
  );
}
