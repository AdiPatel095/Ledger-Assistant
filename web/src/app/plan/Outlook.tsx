import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { LifeEvent, LocalDate, type ProjectionResult, type Scenario, type Settings } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, share } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { EventEditor } from '../events/EventEditor.tsx';
import { eventAmount, eventYears } from '../events/model.ts';
import { symbolIcon } from '../month.ts';
import { useRoute } from '../router.ts';
import { PlanHead } from './Head.tsx';
import { Horizon, type Mark, type Preset } from './Horizon.tsx';
import { Levers } from './Levers.tsx';
import { layerColor, layerKeys, shortUntil, shown, windowPresets, yearIndex } from './model.ts';
import { columnsOf, pictureOf, totalsOf } from './picture.ts';
import { Roll } from './Roll.tsx';
import { ScenarioRail } from './Scenarios.tsx';
import { usePlanResult, usePlanSettings, usePlanView } from './view.ts';
import { Years } from './Years.tsx';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// The bands under the stage redraw only when what they show changes, not each time the playhead moves.
const YearRows = memo(Years);
const Assumptions = memo(Levers);

/**
 * The plan's front. On the stage, the years build left to right up to a playhead: drag it and the figures
 * beside the chart, the key under it and the year table all follow that year. Beside the chart are the
 * scenarios; under the stage, every year as a row and the assumptions (the accounts are on Account growth). Income and life
 * events have their own areas: the income figure beside the chart opens Income, and life events are the
 * marks under their years (press one to edit it, drag it to try another year).
 */
export function Outlook() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const hot = usePlanView((s) => s.hot);
  const setHot = usePlanView((s) => s.setHot);
  const ghost = usePlanView((s) => s.ghost);
  const setGhost = usePlanView((s) => s.setGhost);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const discard = usePlanView((s) => s.discard);
  const result = usePlanResult();
  const settings = usePlanSettings();
  const active = data.activeScenario;
  const today = LocalDate.today();
  const still = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const [event, setEvent] = useState<LifeEvent | null>(null);

  const M = result.points.length;
  const columns = useMemo(() => columnsOf(result), [result]);
  const picture = useMemo(() => pictureOf(result, real, active?.id ?? 'plan', active?.name ?? 'Your plan'), [result, real, active?.id, active?.name]);
  const pictures = useMemo(() => [picture], [picture]);

  // How many years to show. The default runs a little past independence, so the approach to the line is what you see.
  const reach = picture.independent;
  const presets = useMemo<Preset[]>(() => windowPresets(reach, M), [reach, M]);
  const opening = presets.find((p) => p.id === 'reach') ?? presets[presets.length - 1];

  // The playhead: null rests it at the right edge of the window. The page opens by playing the years in.
  const [end, setEnd] = useState(() => clamp(opening.to - 1, 0, M - 1));
  const [start, setStart] = useState(0);
  const [head, setHead] = useState<number | null>(still ? null : 0);
  const [play, setPlay] = useState<{ from: number; total: number } | null>(still ? null : { from: 0, total: 1700 });
  const last = useRef(end);
  last.current = end;
  useEffect(() => {
    if (!play) return;
    let i = play.from;
    setHead(i);
    const timer = window.setInterval(() => {
      i += 1;
      if (i >= last.current) {
        setHead(null);
        setPlay(null);
      } else setHead(i);
    }, Math.max(24, play.total / Math.max(1, last.current - play.from)));
    return () => clearInterval(timer);
  }, [play]);
  // Leaving the screen lets go of whatever was being tried or pointed at.
  useEffect(() => () => {
    discard();
    setGhost(null);
    setHot(null);
  }, [discard, setGhost, setHot]);

  const at = clamp(head ?? end, Math.min(start, end), Math.min(end, M - 1));
  const scrub = useCallback((i: number) => {
    setPlay(null);
    setHead(i >= last.current ? null : i);
  }, []);
  // While an assumption is being dragged the chart and the figures come first; the table of years follows.
  const tabled = useDeferredValue(result);

  const saved = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  const savedTotals = useMemo(() => (saved ? totalsOf(saved, real) : undefined), [saved, real]);
  const other = ghost ? data.scenarios.find((s) => s.id === ghost) : undefined;
  const outline = useMemo(() => (other ? { name: other.name, totals: totalsOf(projection(other), real) } : undefined), [other, projection, real]);

  const retireAt = yearIndex(result, settings.retirementYear);
  const retire = retireAt > 0 ? {
    index: retireAt, label: `Retire ${settings.retirementYear}`,
    onDrag: (i: number) => tryRecord(settings.copy({ retirementYear: result.points[i].year })),
  } : undefined;

  // Life events, marked under their years. One can be dragged to another year to try it there.
  const marks = useMemo<Mark[]>(() => {
    const taken = new Map<number, number>();
    const out: Mark[] = [];
    for (const saved of current.lifeEvents) {
      const e = (draft?.records.find((r) => r.id === saved.id && r instanceof LifeEvent) as LifeEvent | undefined) ?? saved;
      const index = yearIndex(result, Math.max(e.year, today.year));
      if (index < 0 || e.year + Math.max(1, e.years) - 1 < today.year) continue;
      const nth = taken.get(index) ?? 0;
      taken.set(index, nth + 1);
      out.push({
        id: e.id, index, nth, icon: symbolIcon(e.symbol),
        title: `${e.name}: ${eventAmount(e)}, ${eventYears(e)}. Press to edit it, or drag it to another year to try it there.`,
        onPress: () => setEvent(saved), onDrag: (i) => tryRecord(e.copy({ year: result.points[i].year })),
      });
    }
    return out;
  }, [current, draft, result, today.year, tryRecord]);

  const caption = (i: number): ReactNode => {
    const p = result.points[i];
    if (!p) return null;
    const owed = p.debt + p.shortfall;
    const part = p.fiNumber > 0 ? p.netWorth / p.fiNumber : 0;
    return (
      <>
        <strong>{p.isNow ? 'Today' : `The end of ${p.year}`}</strong>
        <span className="tiny num">Net worth {compact(shown(p, p.netWorth, real))}{owed > 0.5 ? `, after ${compact(shown(p, owed, real))} owed or unfunded` : ''}</span>
        <span className="tiny num">{part >= 1 ? 'Independent' : `${share(part)} of the way to independence`}</span>
      </>
    );
  };

  const playing = !!play;
  return (
    <div className="pl">
      <section className="stage pl-top" aria-label={`The plan through the years, ${active?.name ?? 'your plan'}`}>
        <PlanHead />
        <div className="pl-stage">
          <Reading result={result} saved={saved} settings={settings} scenario={active} at={at} real={real} />
          <div className="pl-chart">
            <Horizon columns={columns} pictures={pictures} head={at} onHead={scrub} outline={outline} saved={savedTotals}
              hot={hot} onHot={setHot} retire={retire} marks={marks} presets={presets} initial={opening.id} onWindow={(to, from) => { setEnd(to); setStart(from); }} caption={caption}
              label="The year the playhead is on. Arrow keys move it through the years."
              legend={(
                <div className="legend">
                  <span className="legend__item"><span className="pl-swatch pl-swatch--hatch" />What you'd own</span>
                  <span className="legend__item"><span className="legend__swatch" style={{ '--swatch': 'var(--ink)' } as CSSProperties} />Independence number</span>
                  {picture.short && <span className="legend__item"><span className="pl-swatch pl-swatch--short" />Spending the plan can't fund</span>}
                  {savedTotals && <span className="legend__item"><span className="legend__swatch legend__swatch--dash" style={{ '--swatch': 'var(--ink-2)' } as CSSProperties} />As saved</span>}
                  {outline && <span className="legend__item"><span className="legend__swatch legend__swatch--dash" style={{ '--swatch': 'var(--chip)' } as CSSProperties} />{outline.name}</span>}
                </div>
              )}
              actions={(
                <button type="button" className="btn btn--small" onClick={() => (playing ? setPlay(null) : setPlay({ from: 0, total: clamp(end * 150, 3000, 9000) }))}>
                  <Icon name={playing ? 'pause' : 'play_arrow'} fill />{playing ? 'Pause' : 'Play the years'}
                </button>
              )} />
          </div>
          <LayerRail result={result} at={at} real={real} />
          <div className="pl-side"><ScenarioRail result={result} year={result.points[at]?.year ?? today.year} /></div>
        </div>
      </section>
      <div className="band band--fill" style={{ '--cols': 'minmax(0, 3fr) minmax(0, 1fr)', '--min': '30rem' } as CSSProperties}>
        <YearRows result={tabled} real={real} at={at} onAt={scrub} following={playing} />
        <Assumptions />
      </div>
      {event && <EventEditor event={event} onClose={() => setEvent(null)} />}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

function Fact({ label, children, tone }: { label: string; children: ReactNode; tone?: 'pos' | 'neg' | 'warn' }) {
  return (
    <div className="pl-fact">
      <dt className="label">{label}</dt>
      <dd className={cx('pl-fact__value num', tone)}>{children}</dd>
    </div>
  );
}

/** The figures beside the chart: when independence comes, and the year the playhead is on. */
function Reading({ result, saved, settings, scenario, at, real }: {
  result: ProjectionResult;
  /** The saved plan, while a change is being tried. */
  saved: ProjectionResult | undefined;
  settings: Settings;
  scenario: Scenario | undefined;
  at: number;
  real: boolean;
}) {
  const go = useRoute((s) => s.go);
  const today = LocalDate.today();
  const p = result.points[at] ?? result.end;
  const reach = result.fiYear, was = saved?.fiYear;
  const until = shortUntil(result);
  const worst = Math.max(0, ...result.points.map((q) => shown(q, q.shortfall, real)));
  const rate = result.points[1]?.savingsRate;
  const net = shown(p, p.netWorth, real), need = shown(p, p.fiNumber, real);
  const part = p.fiNumber > 0 ? p.netWorth / p.fiNumber : 0;
  const figure = reach !== undefined ? String(reach) : compact(shown(result.end, result.end.netWorth, real));
  const changed = saved && was !== reach;
  return (
    <div className="pl-aside">
      <div className="pl-aside__who">
        <h1 className="title pl-aside__name truncate">{scenario?.name ?? 'Your plan'}</h1>
        <span className="label truncate">{scenario?.plan ? 'has its own setup' : scenario ? 'follows your real plan' : ''}</span>
      </div>
      <div className="pl-aside__lead">
        <div className={cx('display pl-aside__figure', changed && 'pl-aside__figure--trying')} style={{ fontSize: `min(4.75rem, ${(100 / (figure.length * 0.84)).toFixed(1)}cqi)` }}>
          {figure}
        </div>
        <p className="pl-aside__caption">
          {reach !== undefined
            ? `financially independent, ${reach - today.year <= 0 ? 'this year' : `${reach - today.year} years from now`}`
            : `net worth by ${result.end.year}; independence isn't reached in this plan`}
          {changed && <span className="pl-aside__was">{was !== undefined ? `, ${was} as saved` : ', never as saved'}</span>}
        </p>
      </div>

      <div className="pl-read">
        <div className="label">{p.isNow ? 'Today' : `By the end of ${p.year}`}{p.retired && !p.isNow ? ', retired' : ''}</div>
        <div className="pl-read__worth">
          <span className={cx('figure', net < -0.5 && 'neg')}><Roll value={net} format={compact} /></span>
          <span className="muted">net worth</span>
        </div>
        <dl className="pl-read__flows">
          <div>
            <dt className="label">
              <button type="button" className="pl-read__link" onClick={() => go('income')} title="Open Income: every source of this scenario, and what reaches the bank">Income</button>
            </dt>
            <dd className="num">{p.isNow ? '–' : <Roll value={shown(p, p.gross, real)} format={compact} />}</dd>
          </div>
          <div><dt className="label">Spending</dt><dd className="num">{p.isNow ? '–' : <Roll value={shown(p, p.spending + Math.max(0, p.events), real)} format={compact} />}</dd></div>
          <div><dt className="label">Left over</dt><dd className={cx('num', p.surplus < -0.5 && 'neg')}>{p.isNow ? '–' : <Roll value={shown(p, p.surplus, real)} format={compact} />}</dd></div>
          <div><dt className="label">To be independent</dt><dd className="num"><Roll value={need} format={compact} /> <span className={cx('tiny', part >= 1 ? 'pos' : 'muted')}>{part >= 1 ? 'reached' : share(part)}</span></dd></div>
        </dl>
      </div>

      <dl className="pl-facts">
        <Fact label="Money runs short" tone={result.shortfallYear !== undefined ? 'neg' : 'pos'}>
          {result.shortfallYear !== undefined
            ? <><strong>{result.shortfallYear}{until !== undefined && until > result.shortfallYear ? ` to ${until}` : ''}</strong>, up to {compact(worst)} unfunded</>
            : <><strong>Never</strong> in this plan</>}
        </Fact>
        <Fact label="Retirement">
          {settings.retirementYear !== undefined
            ? <><strong>{settings.retirementYear}</strong>; the budget carries on</>
            : <><strong>Not planned</strong>; pay runs to the end</>}
        </Fact>
        <Fact label="Saved this year">
          {rate !== undefined ? <><strong>{share(rate)}</strong> of take-home</> : <><strong>–</strong> no take-home this year</>}
        </Fact>
      </dl>
    </div>
  );
}

/**
 * The key under the chart: each layer's color and what it holds in the year the playhead is on. Resting on
 * one brings its layer forward in the chart (and the chart does the same for the key); pressing one opens
 * its accounts.
 */
function LayerRail({ result, at, real }: { result: ProjectionResult; at: number; real: boolean }) {
  const hot = usePlanView((s) => s.hot);
  const setHot = usePlanView((s) => s.setHot);
  const go = useRoute((s) => s.go);
  const current = useLedger((s) => s.current);
  const p = result.points[at] ?? result.end;
  const keys = layerKeys(result, p, real, current).map((k) => ({
    ...k, open: k.id === 'debt' ? () => go('goals') : k.id === 'short' ? () => go('income', 'periods') : () => go('accounts', k.id),
  }));
  return (
    <div className="pl-rail" role="group" aria-label="What the layers are">
      {keys.map((k) => (
        <button key={k.id} type="button" className={cx('pl-key', hot === k.id && 'pl-key--on', !!hot && hot !== k.id && 'pl-key--dim')}
          style={{ '--c': layerColor(k.id) } as CSSProperties} onClick={k.open}
          onPointerEnter={() => setHot(k.id)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(k.id)} onBlur={() => setHot(null)}>
          <span className="pl-key__name truncate">{k.label}</span>
          <span className="pl-key__value figure num"><Roll value={shown(p, k.value, real)} format={compact} /></span>
          <span className="pl-key__note small truncate">{k.note}</span>
        </button>
      ))}
    </div>
  );
}
