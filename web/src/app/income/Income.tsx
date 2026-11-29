import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { LocalDate, type IncomeSource, type LedgerData, type ProjectionResult, type Scenario } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Segmented } from '../../ui/kit.tsx';
import { ScenarioPick } from '../plan/Head.tsx';
import { Trying } from '../plan/Levers.tsx';
import { signed } from '../plan/model.ts';
import { Roll } from '../plan/Roll.tsx';
import { usePlanResult, usePlanView } from '../plan/view.ts';
import { useRoute } from '../router.ts';
import { IncomeEditor, type Editing } from './IncomeEditor.tsx';
import {
  briefOf, lastYear, leftOut, nextChange, PRESET_ORDER, PRESETS, PRETAX_COLOR, streamOf, TAX_COLOR, withTried, type LeftOut, type Preset, type StreamModel,
} from './model.ts';
import { Periods } from './Periods.tsx';
import { Sources } from './Sources.tsx';
import { Stream } from './Stream.tsx';
// `Trying` (what's being tried, with Save changes and Discard) and the editors' small pieces are the Plan area's, and so are their styles.
import '../plan/plan.css.js';
import './income.css.js';

const SCREENS = [{ value: 'stream', label: 'Through the years' }, { value: 'periods', label: 'By period' }];

/**
 * Income: every source of the active scenario, and what becomes of it. On the stage, income runs through
 * the years as a stream, a ribbon for each source, with what leaves before it reaches the bank (taxes, the
 * 401k and HSA) under the line and what's kept over it. Under the stage, each source with what it brings in
 * and how it grows, a way to add another, and the table of income by period, whose pay cells can be changed.
 * `/income/periods` gives the table the height: the stage shrinks to this year's pay and where it goes.
 */
export default function Income() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const discard = usePlanView((s) => s.discard);
  const result = usePlanResult();
  const rest = useRoute((s) => s.rest);
  const go = useRoute((s) => s.go);
  const active = data.activeScenario;
  const first = useMemo(() => LocalDate.today().year, []);
  const table = rest[0] === 'periods';
  const [editing, setEditing] = useState<(Editing & { n: number }) | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);

  // The sources as the area shows them: with one being tried in or out of the plan.
  const shown = useMemo(() => withTried(current, draft?.records), [current, draft]);
  // The stream keeps its length while a source is tried out of it, so the years stay where they are.
  const last = Math.max(lastYear(current, first), lastYear(shown, first));
  const pct = active?.incomePct ?? 0;
  const model = useMemo(() => streamOf(shown, { first, last, real: real && !table, scale: 1 + pct / 100 }), [shown, first, last, real, table, pct]);
  const saved = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  const out = useMemo<LeftOut[]>(() => leftOut(shown, current), [shown, current]);

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);
  const toggle = useCallback((id: string) => {
    const source = shown.incomes.find((s) => s.id === id);
    if (source) tryRecord(source.copy({ enabled: !source.enabled }));
  }, [shown, tryRecord]);
  const open = useCallback((source: IncomeSource) => setEditing({ source, n: 0 }), []);
  const openId = useCallback((id: string) => {
    const source = shown.incomes.find((s) => s.id === id);
    if (source) setEditing({ source, n: 0 });
  }, [shown]);
  const add = useCallback((preset?: Preset) => setEditing((e) => ({ preset: preset ?? 'job', n: (e?.n ?? 0) + 1 })), []);

  const counted = pct !== 0 && active ? `Take-home with ${active.name}'s income ${signed(pct)}` : undefined;
  const empty = shown.incomes.length === 0;
  const bar = (
    <div className="inc-bar">
      <Segmented label="Income screens" value={table ? 'periods' : 'stream'} options={SCREENS} onChange={(id) => go('income', ...(id === 'periods' ? ['periods'] : []))} />
      <ScenarioPick />
      {!table && !empty && (
        <div className="legend inc-legend">
          <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />Take-home</span>
          {counted && <span className="legend__item"><span className="legend__swatch legend__swatch--dash" style={{ '--swatch': 'var(--chip)' } as CSSProperties} />{counted}</span>}
          {(['pretax', 'taxes'] as const).map((id) => (
            <span key={id} className={cx('legend__item inc-legend__key', hot === id && 'inc-legend__key--on')} onPointerEnter={() => setHot(id)} onPointerLeave={() => setHot(null)}>
              <span className="legend__dot" style={{ '--swatch': id === 'pretax' ? PRETAX_COLOR : TAX_COLOR } as CSSProperties} />{id === 'pretax' ? '401k and HSA' : 'Taxes'}
            </span>
          ))}
        </div>
      )}
      <span className="spacer" />
      <Trying compact />
      {!table && (
        <button type="button" className="btn btn--small inc-real" aria-pressed={real} onClick={() => setReal(!real)}
          title="Shows every year at today's prices: each year divided by the inflation up to it.">
          <Icon name={real ? 'check_box' : 'check_box_outline_blank'} fill={real} />Today's dollars
        </button>
      )}
      <button type="button" className="btn btn--small btn--primary" onClick={() => add()}><Icon name="add" />Add an income source</button>
    </div>
  );

  return (
    <div className={cx('inc', table && 'inc--table')}>
      {table ? (
        <section className="stage inc-top" aria-label={`Income in ${first}, and where it goes`}>
          {bar}
          <Brief data={shown} year={first} />
        </section>
      ) : (
        <section className={cx('stage inc-stage', empty && 'inc-stage--empty')} aria-label="Income through the years">
          <Reading model={model} at={at} result={result} saved={saved} scenario={active} count={shown.incomes.length} real={real} />
          <div className="inc-main">
            {bar}
            {empty ? (
              <div className="inc-blank" role="group" aria-label="Add your first income source">
                {PRESET_ORDER.map((p, i) => (
                  <button key={p} type="button" className="inc-tile inc-tile--stage" style={{ '--i': i } as CSSProperties} onClick={() => add(p)}>
                    <span className="inc-tile__plate"><Icon name={PRESETS[p].icon} />{PRESETS[p].label}</span>
                  </button>
                ))}
              </div>
            ) : <Stream model={model} counted={counted} hot={hot} onHot={setHot} at={at} onAt={setAt} out={out} onOpen={openId} onToggle={toggle} />}
          </div>
        </section>
      )}

      <div className="band band--fill inc-band">
        <Sources model={model} saved={current.incomes} at={table ? null : at} hot={hot} onHot={setHot} onOpen={open} onAdd={add} onToggle={toggle} />
        <Periods data={shown} saved={current.incomes} result={result}
          action={(
            <button type="button" className="btn btn--small" onClick={() => go('income', ...(table ? [] : ['periods']))}
              title={table ? 'Back to the stream of income through the years' : 'Gives the table the height of the page'}>
              <Icon name={table ? 'close_fullscreen' : 'open_in_full'} />{table ? 'Show the stream' : 'More rows'}
            </button>
          )} />
      </div>
      {editing && <IncomeEditor key={editing.n} editing={editing} onClose={() => setEditing(null)} onAnother={add} />}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="inc-fact">
      <dt className="label">{label}</dt>
      <dd className="inc-fact__value num">{children}</dd>
    </div>
  );
}

/**
 * The figures beside the stream. They read the year the pointer is on (this year when it's on none): what
 * reaches the bank a month, what was earned and what left first. The year of independence comes from the
 * projection with the change being tried, so it moves when a source is lifted out.
 */
function Reading({ model, at, result, saved, scenario, count, real }: {
  model: StreamModel;
  at: number | null;
  result: ProjectionResult;
  /** The plan as saved, while a change is being tried. */
  saved: ProjectionResult | undefined;
  scenario: Scenario | undefined;
  count: number;
  real: boolean;
}) {
  const y = model.years[at ?? 0]!;
  const reach = result.fiYear, reachSaved = saved?.fiYear;
  const trying = !!saved, moved = trying && reach !== reachSaved;
  const peak = model.years.reduce((best, t) => (t.bank > best.bank ? t : best), model.years[0]!);
  const next = nextChange(model);
  const lead = y.bank / 12;
  const text = dollars(Math.max(lead, model.years[0]!.bank / 12));
  return (
    <div className="inc-aside">
      <div className="inc-aside__who">
        <h1 className="title inc-aside__name">Income</h1>
        {scenario && <span className="label truncate" title={scenario.plan ? `${scenario.name} has its own setup: its income is its own.` : `${scenario.name} follows your real plan.`}>{scenario.name}</span>}
      </div>
      {count === 0 ? (
        <div className="inc-aside__lead">
          <p className="inc-aside__blank title">Nothing comes in yet</p>
          <p className="inc-aside__caption">Add a salary, your partner's pay, a side income, a one-year income or an RSU grant.</p>
        </div>
      ) : (
        <>
          <div className="inc-aside__lead">
            <div className="display inc-aside__figure" style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.84)).toFixed(1)}cqi)` }}><Roll value={lead} format={dollars} /></div>
            <p className="inc-aside__caption">a month reaches the bank in {y.year}{y.retired ? ', retired' : ''}{real ? ", in today's dollars" : ''}</p>
          </div>
          <div className="inc-read">
            <div>
              <div className="label">Earned in {y.year}</div>
              <div className="figure inc-read__value num"><Roll value={y.gross} format={compact} /></div>
              <div className="tiny muted">before anything leaves</div>
            </div>
            <div>
              <div className="label">Independent</div>
              <div className={cx('figure inc-read__value num', moved && 'inc-read__value--trying')}>{reach ?? 'Not reached'}</div>
              <div className={cx('tiny', moved ? (reach !== undefined && (reachSaved === undefined || reach < reachSaved) ? 'pos' : 'neg') : 'muted')}>
                {moved ? `${reachSaved ?? 'never'} as saved` : trying ? 'the same as saved' : `with ${plural(count, 'source')}`}
              </div>
            </div>
          </div>
          <dl className="inc-facts">
            <Fact label={`Leaves first, in ${y.year}`}>
              <strong>{compact(y.taxes)}</strong> in taxes{y.pretax > 0.5 ? <>, <strong>{compact(y.pretax)}</strong> to the 401k and HSA</> : ''}
            </Fact>
            {y.savings > 0.5 && <Fact label="RSU vests"><strong>{compact(y.savings)}</strong> to savings after tax</Fact>}
            <Fact label="At its most"><strong>{compact(peak.bank)}</strong> a year reaches the bank, in {peak.year}</Fact>
            {next && <Fact label="Next change"><strong>{next}</strong></Fact>}
          </dl>
        </>
      )}
    </div>
  );
}

/** The slim stage over the table: this year's gross salary as one bar to scale, split into where it goes. */
function Brief({ data, year }: { data: LedgerData; year: number }) {
  const split = useMemo(() => briefOf(data, year), [data, year]);
  const whole = Math.max(1, split.parts.reduce((n, p) => n + p.value, 0));
  return (
    <div className="inc-brief">
      <div className="inc-brief__head">
        <span className="figure inc-brief__total num">{dollars(split.gross)}</span>
        <span className="muted">gross salary in {year}, and where it goes</span>
        {split.left < -0.5 && <span className="neg">The budget is {dollars(-split.left)} more than the take-home.</span>}
      </div>
      <div className="inc-brief__bar" aria-hidden="true">
        {split.parts.map((p, n) => (
          <span key={p.label} className={cx('inc-brief__part', p.hatch && 'inc-brief__part--hatch')} style={{ '--c': p.color, '--n': n, flexGrow: p.value / whole } as CSSProperties} />
        ))}
      </div>
      <div className="inc-brief__key">
        {split.parts.map((p) => (
          <span key={p.label} className="inc-brief__item">
            <span className="inc-dot" style={{ background: p.color }} />
            <span className="label">{p.label}</span>
            <span className="num">{dollars(p.value)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
