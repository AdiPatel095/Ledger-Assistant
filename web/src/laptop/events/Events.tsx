import { useCallback, useEffect, useMemo, useState } from '@ledger/view';
import { EventEditor } from '../../app/events/EventEditor.tsx';
import { budgetGroups, eventsShown, groupColor, roadOf, roadReading, triedYears, withoutEvents, type What } from '../../app/events/model.ts';
import { usePlanResult, usePlanSettings, usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type LifeEvent } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Reel } from '../kit.tsx';
import { AddedScene, HomesScene } from './Added.tsx';
import { RoadScene } from './Road.tsx';
// The shared event editor is styled by the desk areas' stylesheets.
import '../../app/plan/plan.css.js';
import '../../app/events/events.css.js';
import '../plan/plan.css.js';
import './events.css.js';

/**
 * Life events as a reel: the events along the years with their day-one money (`/events`), what they add to
 * the budget by group (`/events/budget`) and, when the events buy homes, what those are worth
 * (`/events/homes`). An event tried in another year stays tried across them until it's saved or discarded.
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
  const [hot, setHot] = useState<string | null>(null);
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
  const reading = useMemo(() => roadReading(road, result, saved, bare, real), [road, result, saved, bare, real]);

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);
  // The years keep their length while a mark is carried along them, so they stay under the pointer.
  const carry = useCallback((on: boolean) => setHold(on ? road.last : undefined), [road.last]);
  const tryYear = useCallback((event: LifeEvent, year: number) => tryRecord(event.copy({ year })), [tryRecord]);
  const open = useCallback((event: LifeEvent) => setEditing({ event }), []);
  const add = useCallback((what?: What) => setEditing({ what }), []);

  return (
    <>
      <Reel routed>
        <RoadScene road={road} reading={reading} was={was} colorOf={colorOf} hot={hot} onHot={setHot} onOpen={open} onAdd={add} onTry={tryYear} onCarry={carry} />
        <AddedScene road={road} reading={reading} colorOf={colorOf} onAdd={add} />
        {road.homes.length > 0 && <HomesScene road={road} onOpen={open} />}
      </Reel>
      {editing && <EventEditor event={editing.event} what={editing.what} onClose={() => setEditing(null)} />}
    </>
  );
}
