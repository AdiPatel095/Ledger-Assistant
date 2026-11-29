import { useCallback, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { EventEditor } from '../../app/events/EventEditor.tsx';
import { layerColor, layerKeys, pointLabel, shortUntil, shown, windowPresets, yearIndex } from '../../app/plan/model.ts';
import { usePlanResult, usePlanSettings, usePlanView, type LayerId } from '../../app/plan/view.ts';
import { LocalDate, type Bucket, type LifeEvent } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { still } from '../gestures.ts';
import { Fact, Facts, Head, Press, Rail, Seg } from '../kit.tsx';
import { AccountsDeck, GrowthDeck } from './Accounts.tsx';
import { clamp } from './ease.ts';
import { Horizon } from './Horizon.tsx';
import { Assumptions } from './Levers.tsx';
import { CompareDeck, ScenariosDeck } from './Scenarios.tsx';
import { ToolsDecks } from './Tools.tsx';
import { TodaysDollars, Trying } from './Trying.tsx';
import { PlanSheet, YearsDeck, type PlanPeek } from './Years.tsx';
import './plan.css.js';

/**
 * The long-range plan in the hand. The first screen is the plan through the years: the head reads one year
 * (what you'd be worth by its end), the chart under it stands the years up against the independence line,
 * and the key along the bottom splits that year into what you'd own. The year is the plan's period: the
 * thumb moves it across the chart, a swipe across the head steps it, and every deck below reads the same
 * year. Under it: the assumptions as levers (tried before they're saved), the scenarios, two of them
 * compared, the year's figures, the accounts and their growth, and the calculators.
 */
export default function Plan() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const draft = usePlanView((s) => s.draft);
  const discard = usePlanView((s) => s.discard);
  const result = usePlanResult();
  const settings = usePlanSettings();
  const { toTop } = useFrame();
  const active = data.activeScenario;
  const today = useMemo(() => LocalDate.today(), []);
  const M = result.points.length;
  const reach = yearIndex(result, result.fiYear);

  const [picked, setPicked] = useState<number | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [view, setView] = useState('reach');
  const [hot, setHot] = useState<LayerId | null>(null);
  const [peek, setPeek] = useState<PlanPeek | null>(null);
  const [event, setEvent] = useState<LifeEvent | null>(null);
  const [bucket, setBucket] = useState<Bucket>('retirement');

  const presets = useMemo(() => windowPresets(reach, M), [reach, M]);
  const to = Math.min(M, (presets.find((p) => p.id === view) ?? presets[presets.length - 1]!).to);
  // The year the plan rests on is the year it becomes independent; a plan that never does rests on its last year.
  const rest = Math.min(reach > 0 ? reach : M - 1, to - 1);
  const at = clamp(picked ?? rest, 0, to - 1);
  const p = result.points[clamp(read ?? at, 0, M - 1)]!;

  // Leaving the area lets go of whatever was being tried.
  useEffect(() => () => discard(), [discard]);

  const move = useCallback((index: number) => {
    const next = clamp(index, 0, M - 1);
    if (next >= to) setView('all');
    setPicked(next);
  }, [M, to]);
  const growth = useCallback((kind: Bucket) => {
    setBucket(kind);
    document.querySelector('.ph-growth')?.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' });
  }, []);

  const before = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  const outline = useMemo(() => before?.points.map((q) => shown(q, q.assets, real)), [before, real]);
  const events = useMemo(() => current.lifeEvents
    .filter((e) => e.year + Math.max(1, e.years) - 1 >= today.year)
    .map((e) => yearIndex(result, Math.max(e.year, today.year))).filter((i) => i > 0), [current, result, today]);
  const retire = settings.retirementYear !== undefined ? yearIndex(result, settings.retirementYear) : undefined;

  const net = shown(p, p.netWorth, real), need = shown(p, p.fiNumber, real);
  const part = p.fiNumber > 0 ? p.netWorth / p.fiNumber : 0;
  const until = shortUntil(result);
  const was = before?.fiYear, moved = !!before && was !== result.fiYear;
  const keys = layerKeys(result, p, real, current);
  const label = (id: string): string => {
    const preset = presets.find((x) => x.id === id)!;
    return id === 'all' ? 'All' : id === 'reach' && reach > 0 ? `To ${result.points[Math.min(M, preset.to) - 1]!.year}` : preset.label;
  };

  return (
    <>
      <section className="ph-plan stage" aria-label={`The plan through the years, ${active?.name ?? 'your plan'}`}>
        <Head steady="low" title={pointLabel(p)} detail={active?.name}
          step={{
            onStep: (by) => move(at + by), canPrev: at > 0, canNext: at < M - 1,
            prevLabel: at > 0 ? pointLabel(result.points[at - 1]!) : 'The year before', nextLabel: at < M - 1 ? pointLabel(result.points[at + 1]!) : 'The year after',
          }}
          figure={{ value: net, format: compact, word: 'net worth', tone: net < -0.5 ? 'neg' : undefined }}
          caption={p.isNow ? 'net worth today' : `net worth by the end of ${p.year}${result.fiYear === p.year ? ', independent' : p.retired ? ', retired' : ''}`}
          note={moved ? `Independent ${result.fiYear ?? 'never'}; ${was ?? 'never'} as saved` : before ? 'Independent the same year as saved' : real ? "In today's dollars" : ''}>
          <Facts>
            <Fact label="Independent" value={result.fiYear ?? 'Not yet'} tone={moved ? 'warn' : undefined}
              sub={result.fiYear !== undefined ? (result.fiYear <= today.year ? 'this year' : `in ${result.fiYear - today.year} years`) : `by ${result.end.year}`} />
            <Fact label="Runs short" value={result.shortfallYear ?? 'Never'} tone={result.shortfallYear !== undefined ? 'neg' : 'pos'}
              sub={result.shortfallYear !== undefined ? (until !== undefined && until > result.shortfallYear ? `to ${until}` : 'unfunded') : 'in this plan'} />
            <Fact label="Target" value={<Rolling value={need} format={compact} />} sub={part >= 1 ? 'reached' : `${share(part)} there`} tone={undefined} />
            <Fact label="Left over" value={p.isNow ? '–' : <Rolling value={shown(p, p.surplus, real)} format={compact} />} tone={p.surplus < -0.5 ? 'neg' : undefined}
              sub={p.isNow ? 'this year' : `of ${compact(shown(p, p.gross, real))}`} />
          </Facts>
        </Head>
        <div className="ph-plan__bar">
          <Seg label="Years shown" value={presets.some((x) => x.id === view) ? view : 'all'} options={presets.map((x) => ({ value: x.id, label: label(x.id) }))}
            onChange={(id) => { setView(id); setPicked(null); }} />
          <TodaysDollars />
        </div>
        <div className="ph-plan__chart">
          <Horizon result={result} real={real} scene={active?.id ?? 'plan'} to={to} at={at} onRead={setRead} onAt={move} onHold={(year) => setPeek({ year })}
            hot={hot} saved={outline} retire={retire} events={events} />
        </div>
        <Rail label="What you'd own that year" className="ph-plan__keys">
          {picked !== null && picked !== rest && (
            <button type="button" className="ph-pkey ph-pkey--rest" onClick={() => setPicked(null)}>
              <Icon name="flag" fill />
              {reach > 0 && rest === reach ? `Independent ${result.fiYear}` : pointLabel(result.points[rest]!)}
            </button>
          )}
          {keys.map((k) => (
            <Press key={k.id} className={cx('ph-pkey', hot === k.id && 'ph-pkey--on', !!hot && hot !== k.id && 'ph-pkey--dim')} style={{ '--c': layerColor(k.id) } as CSSProperties}
              pressed={hot === k.id} onTap={() => setHot(hot === k.id ? null : k.id)} onHold={() => setPeek({ layer: k.id })}>
              <span className="ph-pkey__name truncate">{k.label}</span>
              <span className="ph-pkey__value figure num"><Rolling value={shown(p, k.value, real)} format={compact} /></span>
              <span className="ph-pkey__note">{k.note}</span>
            </Press>
          ))}
        </Rail>
      </section>
      <Assumptions result={result} to={to} />
      <ScenariosDeck result={result} year={result.points[at]!.year} />
      <CompareDeck at={at} to={to} onAt={move} />
      <YearsDeck result={result} real={real} at={at} onAt={move} />
      <AccountsDeck />
      <GrowthDeck result={result} at={at} onAt={move} bucket={bucket} onBucket={setBucket} />
      <ToolsDecks />
      <Trying />
      <PlanSheet peek={peek} at={at} result={result} real={real} onClose={() => setPeek(null)} onEvent={setEvent} onGrowth={growth} />
      {event && <EventEditor event={event} onClose={() => { setEvent(null); toTop(); }} />}
    </>
  );
}
