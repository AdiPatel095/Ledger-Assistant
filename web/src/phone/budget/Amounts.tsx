import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from '@ledger/view';
import { budgetModel, eventNames, eventsAdded, stageColumn, stageReading, type Line as TableLine, type Period } from '../../app/budget/table.ts';
import { monthName } from '../../app/month.ts';
import type { Account, Category } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { still } from '../gestures.ts';
import { AreaKey, Deck, Fact, Facts, Head } from '../kit.tsx';
import { CellSheet } from './CellSheet.tsx';
import { GroupPeek } from './GroupPeek.tsx';
import { Pour, type PourRow } from './Pour.tsx';
import { Run, runScale } from './Run.tsx';

/** A column of the desk's table the phone can stand on: every month, then the years that have no months. */
export interface Stop {
  period: Period;
  /** Its place among the table's columns. */
  index: number;
}

/** "November", "2031". */
const stopName = (p: Period): string => (p.kind === 'month' ? monthName(p.month) : String(p.year));

/**
 * The budget's amounts through time, one period at a time. The head says what that period's take-home
 * leaves; under it the whole run of periods is a strip the thumb reads across (every month for three years,
 * then the years; what's past is what was spent), and under that the period itself: its take-home poured
 * down through the budget groups, each taking its share, with what's left at the bottom. A row is pressed
 * to change its amount, and held for the group through time.
 */
export function Amounts({ screens }: { screens: ReactNode }) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const { scroller } = useFrame();
  const model = useMemo(() => budgetModel(data), [data]);
  const stops = useMemo(() => model.periods.map((period, index): Stop => ({ period, index })).filter((s) => s.period.kind === 'month' || !s.period.monthly), [model]);

  // The period the screen stands on, and the one the thumb is passing over on the strip.
  const [at, setAt] = useState(model.nowMonth);
  const [reading, setReading] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ row: string; column: string } | null>(null);
  const [draft, setDraft] = useState<Category | Account | undefined>(undefined);
  const [peek, setPeek] = useState<string | null>(null);
  const pour = useRef<HTMLDivElement>(null);

  const shownId = edit?.column ?? reading ?? at;
  const place = Math.max(0, stops.findIndex((s) => s.period.id === shownId));
  const stop = stops[place];
  const p = stop.period;
  const column = useMemo(() => stageColumn(model, p.id, draft), [model, p.id, draft]);
  const { measured, free, caption } = stageReading(column, model.today);
  const now = p.id === model.nowMonth;

  // The rows of the pour: every part of the period's total, with what life events add to a group by name.
  const rows = useMemo((): PourRow[] => column.parts.map((part) => {
    const line = model.lines.get(part.id);
    const cell = model.rows.find((r) => r.key === part.id)?.cells?.[stop.index];
    const added = line?.kind === 'group' && !column.actual ? eventsAdded(model.events, part.id, p) : 0;
    const names = added >= 0.5 ? eventNames(model.events, part.id, p) : [];
    return {
      ...part, group: line?.kind === 'group', editable: !!cell?.editable, changed: !!cell?.changed,
      added: Math.min(added, part.value),
      note: added >= 0.5 ? `${names.length ? names.join(', ') : 'Life events'} ${names.length > 1 ? 'add' : 'adds'} ${dollars(added)}` : undefined,
    };
  }).filter((r) => r.group || r.value >= 0.5), [column, model, stop.index, p]);

  const step = (by: -1 | 1) => {
    const next = stops[place + by];
    if (next) setAt(next.period.id);
  };
  const year = model.years.get(p.year);
  const yearFree = year ? year.takeHome - year.total : 0;
  // The head's amounts are the ones typed and saved (each year's own dollars); the strip under it draws
  // every period in today's dollars, or the last decades would dwarf the months. For a later year the head
  // says what its total comes to at today's prices, so the two can be read against each other.
  const atToday = useMemo(() => runScale(model, stops).real[place] ?? 1, [model, stops, place]);
  const todays = p.year > model.today.year && !column.actual ? `${dollars(column.total * atToday)} in today's dollars` : '';

  // Opening a row's editor brings the row up clear of the sheet, so the pour can be watched as the amount moves.
  const open = useCallback((row: string) => {
    setEdit({ row, column: p.id });
    const el = pour.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`), root = scroller.current;
    if (!el || !root) return;
    const top = root.scrollTop + el.getBoundingClientRect().top - root.getBoundingClientRect().top - root.clientHeight * 0.2;
    root.scrollTo({ top: Math.max(0, top), behavior: still() ? 'auto' : 'smooth' });
  }, [p.id, scroller]);
  const close = useCallback(() => {
    setEdit(null);
    setDraft(undefined);
  }, []);
  useEffect(() => { if (!edit) setDraft(undefined); }, [edit]);

  const line: TableLine | undefined = edit ? model.lines.get(edit.row) : undefined;
  const editing = edit ? model.periods.find((x) => x.id === edit.column) : undefined;
  const lines = model.rows.filter((r) => r.key.startsWith('pay:'));

  return (
    <>
      <section className="ph-bud stage" aria-label={`The budget in ${column.title}`}>
        <Head steady title={stopName(p)}
          detail={p.kind === 'month' ? `${p.year}${now ? ', now' : column.actual ? ', spent' : ''}` : 'a month'}
          step={{
            onStep: step, canPrev: place > 0, canNext: place < stops.length - 1,
            prevLabel: place > 0 ? stopName(stops[place - 1].period) : 'Earlier', nextLabel: place < stops.length - 1 ? stopName(stops[place + 1].period) : 'Later',
          }}
          figure={{
            value: measured ? Math.abs(free) : column.total, format: dollars,
            word: !measured ? (column.actual ? 'spent' : 'budgeted') : free < -0.5 ? 'over' : 'free', tone: measured && free < -0.5 ? 'neg' : undefined,
          }}
          caption={caption} note={todays}>
          <Facts>
            <Fact label="Take-home" value={dollars(column.takeHome)} sub={p.kind === 'year' ? 'a month' : undefined} />
            <Fact label={column.actual ? 'Spent' : 'Budgeted'} value={dollars(column.total)} sub={p.kind === 'year' ? 'a month' : undefined} />
            {year && (year.takeHome > 0.5
              ? <Fact label={`All of ${p.year}`} value={dollars(Math.abs(yearFree))} tone={yearFree < -0.5 ? 'neg' : undefined} sub={`${yearFree < -0.5 ? 'over' : 'free'} of ${compact(year.takeHome)}`} />
              : <Fact label={`All of ${p.year}`} value={compact(year.total)} sub={p.year < model.today.year ? 'spent' : 'budgeted'} />)}
          </Facts>
        </Head>
        {screens}
        <Run model={model} stops={stops} at={place} live={reading !== null} onRead={setReading} onPick={setAt} />
        <div ref={pour} className={cx('ph-bud__pour', (reading !== null || draft) && 'ph-bud__pour--live')}>
          <Pour column={column} rows={rows} editing={edit?.row ?? null}
            onEdit={(id) => (rows.find((r) => r.id === id)?.editable ? open(id) : setPeek(id))} onPeek={setPeek} />
        </div>
      </section>

      {lines.length > 0 && (
        <Deck title="Contributions" detail={column.title}>
          <div>
            {lines.map((r) => {
              const cell = r.cells?.[stop.index];
              const body = (
                <>
                  <span className="ph-line__label">
                    <span className="truncate">{r.label}</span>
                    <span className="ph-line__sub tiny muted truncate">{r.detail}{cell?.changed ? ', set by hand' : ''}</span>
                  </span>
                  <span className="ph-line__value num">{cell?.text ?? ''}</span>
                </>
              );
              return cell?.editable
                ? <button key={r.key} type="button" className="ph-line" onClick={() => setEdit({ row: r.key, column: p.id })}>{body}</button>
                : <div key={r.key} className="ph-line">{body}</div>;
            })}
          </div>
          <AreaKey to="income" detail={dollars(column.takeHome)} />
        </Deck>
      )}
      {lines.length === 0 && <Deck><AreaKey to="income" detail={dollars(column.takeHome)} /></Deck>}

      <CellSheet model={model} line={line} period={editing} note={edit ? model.rows.find((r) => r.key === edit.row)?.cells?.[model.periods.findIndex((x) => x.id === edit.column)]?.title : undefined}
        onDraft={setDraft} onClose={close}
        onSave={(record) => {
          savePlan(record);
          close();
        }} />
      <GroupPeek model={model} stops={stops} at={place} group={peek} onClose={() => setPeek(null)}
        onEdit={(id) => { setPeek(null); open(id); }} onStop={setAt} />
    </>
  );
}
