import { useCallback, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { IncomeEditor, type Editing } from '../../app/income/IncomeEditor.tsx';
import {
  describe, grows, lastYear, nextChange, PRESET_ORDER, PRESETS, PRETAX_COLOR, sourceRows, streamOf, TAX_COLOR, withTried, ZERO,
  type Preset, type SourceRow, type StreamModel,
} from '../../app/income/model.ts';
import { signed } from '../../app/plan/model.ts';
import { usePlanResult, usePlanView } from '../../app/plan/view.ts';
import { LocalDate, type IncomeSource } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Fact, Facts, Head, Line, Press, Rail, Sheet, SheetBody } from '../kit.tsx';
import { TodaysDollars, Trying } from '../plan/Trying.tsx';
import { PeriodsDeck } from './Periods.tsx';
import { SourcesDeck, WhereDeck } from './Sources.tsx';
import { Stream } from './Stream.tsx';
// The trying bar, the strip of periods and the small pieces are the Plan area's, and so are their styles.
import '../plan/plan.css.js';
import './income.css.js';

/** What a press and hold asked to see more of: a source, or a year of the stream. */
type Peek = { source: string } | { year: number };

/**
 * Income in the hand: every source of the active scenario, and what becomes of it. The first screen is the
 * stream through the years (what's kept at the bottom, what leaves before the bank over it) under a head
 * that reads what reaches the bank a month, in this year or the year under the thumb. The sources are the
 * keys along the bottom: a touch takes one out of the plan as a try (and puts it back), a press and hold
 * says what it brings. Under it: every source with the way to add more, where this year's pay goes, and
 * income one period at a time with amounts that can be changed.
 */
export default function Income() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const discard = usePlanView((s) => s.discard);
  const result = usePlanResult();
  const active = data.activeScenario;
  const first = useMemo(() => LocalDate.today().year, []);
  const [editing, setEditing] = useState<(Editing & { n: number }) | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [peek, setPeek] = useState<Peek | null>(null);

  // The sources as the area shows them: with one being tried in or out of the plan.
  const shown = useMemo(() => withTried(current, draft?.records), [current, draft]);
  // The stream keeps its length while a source is tried out of it, so the years stay where they are.
  const last = Math.max(lastYear(current, first), lastYear(shown, first));
  const pct = active?.incomePct ?? 0;
  const model = useMemo(() => streamOf(shown, { first, last, real, scale: 1 + pct / 100 }), [shown, first, last, real, pct]);
  const before = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  const rows = useMemo(() => sourceRows(model, current.incomes, read), [model, current.incomes, read]);

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);
  const toggle = useCallback((id: string) => {
    const source = shown.incomes.find((s) => s.id === id);
    if (source) tryRecord(source.copy({ enabled: !source.enabled }));
  }, [shown, tryRecord]);
  const open = useCallback((source: IncomeSource) => setEditing({ source, n: 0 }), []);
  const add = useCallback((preset?: Preset) => setEditing((e) => ({ preset: preset ?? 'job', n: (e?.n ?? 0) + 1 })), []);

  const y = model.years[read ?? 0]!;
  const count = shown.incomes.length;
  const reach = result.fiYear, was = before?.fiYear;
  const moved = !!before && reach !== was;
  const next = nextChange(model);
  return (
    <>
      <section className="ph-inc stage" aria-label="Income through the years">
        <Head steady="low" title="Income" detail={active?.name}
          figure={count ? { value: y.bank / 12, format: dollars, word: 'a month' } : undefined}
          caption={count ? `a month reaches the bank in ${y.year}${y.retired ? ', retired' : ''}` : 'Nothing comes in yet'}
          note={moved ? `Independent ${reach ?? 'never'}; ${was ?? 'never'} as saved` : before ? 'Independent the same year as saved' : real ? "In today's dollars" : pct !== 0 && active ? `${active.name} counts income ${signed(pct)}` : next ?? ''}>
          {count > 0 && (
            <Facts>
              <Fact label="Earned" value={<Rolling value={y.gross} format={compact} />} sub={`in ${y.year}`} />
              <Fact label="Taxes" value={<Rolling value={y.taxes} format={compact} />} sub={y.gross > 0.5 ? `${share(y.taxes / y.gross)} of it` : undefined} />
              {y.savings > 0.5
                ? <Fact label="RSU vests" value={<Rolling value={y.savings} format={compact} />} sub="to savings" />
                : <Fact label="401k and HSA" value={<Rolling value={y.pretax} format={compact} />} sub="before tax" />}
              <Fact label="Independent" value={reach ?? 'Not yet'} tone={moved ? 'warn' : undefined} sub={moved ? `${was ?? 'never'} saved` : `with ${plural(count, 'source')}`} />
            </Facts>
          )}
        </Head>
        {count === 0 ? (
          <div className="ph-inc__blank" role="group" aria-label="Add your first income source">
            {PRESET_ORDER.map((p, i) => (
              <button key={p} type="button" className="ph-inc__kind" style={{ '--i': i } as CSSProperties} onClick={() => add(p)}><Icon name={PRESETS[p].icon} fill />{PRESETS[p].label}</button>
            ))}
          </div>
        ) : (
          <>
            <div className="ph-inc__bar">
              <div className="legend">
                <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />Take-home</span>
                <span className="legend__item"><span className="legend__dot" style={{ '--swatch': PRETAX_COLOR } as CSSProperties} />401k and HSA</span>
                <span className="legend__item"><span className="legend__dot" style={{ '--swatch': TAX_COLOR } as CSSProperties} />Taxes</span>
              </div>
              <TodaysDollars />
            </div>
            <div className="ph-inc__chart">
              <Stream model={model} scene={active?.id ?? 'plan'} counted={pct !== 0} at={read} onRead={setRead}
                onHold={({ index, source }) => setPeek(source ? { source } : { year: index })} />
            </div>
            <Rail label="Income sources" className="ph-plan__keys">
              {rows.map(({ r, s, y: amounts, note, trying }) => (
                <Press key={s.id} className={cx('ph-pkey', !s.enabled && 'ph-pkey--out')} style={{ '--c': r.color } as CSSProperties}
                  label={`${s.name}: ${s.enabled ? 'try the plan without it' : 'try the plan with it'}`}
                  onTap={() => toggle(s.id)} onHold={() => setPeek({ source: s.id })}>
                  <span className="ph-pkey__name truncate">{s.name}</span>
                  <span className="ph-pkey__value figure num">{s.enabled ? <Rolling value={amounts.gross} format={compact} /> : 'Left out'}</span>
                  <span className="ph-pkey__note">{!s.enabled ? (trying ? 'as a try' : 'of the plan') : note ?? `keeps ${compact(amounts.kept)}`}</span>
                </Press>
              ))}
              <button type="button" className="ph-pkey ph-pkey--rest" onClick={() => add()}><Icon name="add" />Add a source</button>
            </Rail>
          </>
        )}
      </section>
      <SourcesDeck model={model} saved={current.incomes} onOpen={open} onAdd={add} onToggle={toggle} />
      {count > 0 && <WhereDeck data={shown} year={first} />}
      {count > 0 && <PeriodsDeck data={shown} saved={current.incomes} result={result} />}
      <Trying />
      <IncomePeek peek={peek} model={model} rows={rows} counted={pct !== 0 && active ? `Take-home with ${active.name}'s income ${signed(pct)}` : undefined}
        onClose={() => setPeek(null)} onToggle={toggle} onOpen={open} />
      {editing && <IncomeEditor key={editing.n} editing={editing} onClose={() => setEditing(null)} onAnother={add} />}
    </>
  );
}

/**
 * The sheet a press and hold opens. On a source: what it brings in the year being read, what leaves it and
 * what's kept, how it grows, and the ways to try the plan without it or to edit it. On a year: every source
 * that pays in it, and what becomes of the whole.
 */
function IncomePeek({ peek, model, rows, counted, onClose, onToggle, onOpen }: {
  peek: Peek | null;
  model: StreamModel;
  rows: SourceRow[];
  /** What the dashed line stands for, when the scenario changes income. */
  counted: string | undefined;
  onClose: () => void;
  onToggle: (id: string) => void;
  onOpen: (source: IncomeSource) => void;
}) {
  const [was, setWas] = useState(peek);
  if (peek && peek !== was) setWas(peek);
  if (!was) return null;
  const open = peek !== null;

  if ('source' in was) {
    const row = rows.find((x) => x.s.id === was.source);
    if (!row) return null;
    const { r, s, note } = row;
    const y = row.y.gross >= 0.5 ? row.y : r.from >= 0 ? r.years[r.from]! : ZERO;
    const year = model.first + Math.max(0, r.years.indexOf(y));
    const g = grows(r, model.first);
    return (
      <Sheet open={open} onClose={onClose} title={s.name} detail={describe(s)}>
        <SheetBody>
          <div>
            <Line dot={r.color} label={`Earned in ${year}`} sub={note} value={dollars(y.gross)} />
            {y.bonus > 0.5 && <Line label="Of which, the bonus" value={dollars(y.bonus)} />}
            {y.pretax > 0.5 && <Line label="401k and HSA" value={`−${dollars(y.pretax)}`} />}
            <Line label="Taxes" value={`−${dollars(y.taxes)}`} />
            <Line label={<strong>Kept</strong>} sub={s.isRSU ? 'to savings, after tax' : `${dollars(y.kept / 12)} a month`} value={dollars(y.kept)} />
            <Line label="How it grows" sub={g.sub} value={g.head} />
          </div>
          <div className="ph-inc__acts">
            <button type="button" className="ph-btn" onClick={() => { onClose(); onOpen(s); }}><Icon name="edit" />Edit</button>
            <button type="button" className="ph-btn ph-btn--primary" onClick={() => { onToggle(s.id); onClose(); }}>{s.enabled ? 'Try without it' : 'Try with it'}</button>
          </div>
        </SheetBody>
      </Sheet>
    );
  }

  const at = Math.min(model.years.length - 1, was.year);
  const y = model.years[at]!;
  const paying = model.runs.filter((r) => r.years[at]!.gross > 0.5);
  return (
    <Sheet open={open} onClose={onClose} title={String(y.year)} detail={y.retired ? 'retired' : `${dollars(y.bank / 12)} a month to the bank`}>
      <SheetBody>
        {paying.length === 0 ? <p className="ph-empty">Nothing comes in this year.</p> : (
          <>
            <div>{paying.map((r) => <Line key={r.source.id} dot={r.color} label={r.source.name} value={dollars(r.years[at]!.gross)} />)}</div>
            <div>
              <Line label={<strong>Earned</strong>} value={dollars(y.gross)} />
              <Line label="Taxes" value={`−${dollars(y.taxes)}`} />
              {y.pretax > 0.5 && <Line label="401k and HSA" value={`−${dollars(y.pretax)}`} />}
              {y.savings > 0.5 && <Line label="RSU vests" sub="to savings, after tax" value={dollars(y.savings)} />}
              <Line label={<strong>Reaches the bank</strong>} sub={`${dollars(y.bank / 12)} a month`} value={dollars(y.bank)} />
              {model.adjusted && counted && <Line label={counted} value={dollars(model.adjusted[at]!)} />}
            </div>
          </>
        )}
      </SheetBody>
    </Sheet>
  );
}
