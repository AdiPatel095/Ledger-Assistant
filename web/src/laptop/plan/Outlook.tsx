import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { EventEditor } from '../../app/events/EventEditor.tsx';
import { eventAmount, eventYears } from '../../app/events/model.ts';
import { symbolIcon } from '../../app/month.ts';
import { AssumptionsEditor } from '../../app/plan/Levers.tsx';
import {
  adjustLevers, layerColor, layerKeys, LAYERS, pointLabel, recordLevers, taxSummary, pointWhen, returnLevers, settingLevers, shortUntil, shown, windowPresets, yearIndex,
} from '../../app/plan/model.ts';
import { usePlanResult, usePlanSettings, usePlanView, type LayerId } from '../../app/plan/view.ts';
import { LifeEvent, LocalDate, type Bucket } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, percent, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Ruler, Scene, spaced, Tabs, Tape, useKeys, useReel, useScene, Values, type Tick, Turning } from '../kit.tsx';
import { LeverRow, RealToggle, Steps, TryBar, useTryKeys } from '../trying.tsx';
import { clamp, owedPieces, ownedPieces, planStrip, WINDOW_LABEL } from './model.ts';
import { Marks, Years, type YearMark } from '../years.tsx';

const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The plan's front. The channel is the plan through the years: a column a year of what you'd own by kind
 * under the independence number, with what's owed or unfunded hanging below zero and the life events and
 * the retirement year standing along the top; under it, the year in view laid on its side as one tape. The
 * pointer reads a year anywhere on the columns; a press holds it there.
 *
 * The ledger is what the plan is made of, as levers: pull one sideways and the columns and the tape stretch
 * as it moves, with the saved plan left behind as a dotted line. Nothing is saved until Save changes.
 */
export function OutlookScene({ pin, onPin, onBucket }: {
  /** The year held, as a place in the projection's points; null rests it where independence comes. */
  pin: number | null;
  onPin: (index: number | null) => void;
  /** Opens account growth on a kind of account. */
  onBucket: (bucket: Bucket) => void;
}) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const hot = usePlanView((s) => s.hot);
  const setHot = usePlanView((s) => s.setHot);
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const tryAdjust = usePlanView((s) => s.tryAdjust);
  const result = usePlanResult();
  const settings = usePlanSettings();
  const records = recordLevers(current, draft?.records ?? []);
  const tax = useMemo(() => taxSummary(current, LocalDate.today().year), [current]);
  const { on } = useScene();
  const reel = useReel();
  const rem = useRem();
  const [line, { width }] = useSize<HTMLDivElement>();
  const active = data.activeScenario;
  const today = LocalDate.today();
  const savedSettings = current.resolvedSettings;

  const points = result.points, M = points.length;
  const saved = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  // The years shown and the year at rest go by the plan as saved, so they stay put while a change is tried.
  const reach = yearIndex(saved ?? result, (saved ?? result).fiYear);
  const presets = useMemo(() => windowPresets(reach, M), [reach, M]);
  const [span, setSpan] = useState('reach');
  const preset = presets.find((x) => x.id === span) ?? presets[presets.length - 1];
  const end = clamp(preset.to - 1, 0, M - 1);
  const [read, setRead] = useState<number | null>(null);
  const [mark, setMark] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [editing, setEditing] = useState<LifeEvent | 'assumptions' | null>(null);

  const rest = clamp(pin ?? (reach > 0 ? reach : end), 0, end);
  const at = clamp(read ?? rest, 0, end);
  const p = points[at];
  const strip = useMemo(() => planStrip(points, end, real, saved?.points), [points, end, real, saved]);

  // Playing the years: the held year runs from today to the end of the window, and the tape grows with it.
  useEffect(() => {
    if (!playing || !on) return;
    let i = 0;
    onPin(0);
    const timer = window.setInterval(() => {
      i += 1;
      onPin(Math.min(i, end));
      if (i >= end) setPlaying(false);
    }, Math.max(45, 3600 / Math.max(1, end)));
    return () => clearInterval(timer);
    // Only when it starts or stops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, on]);
  useEffect(() => { if (!on) setPlaying(false); }, [on]);

  const hold = (i: number) => {
    setPlaying(false);
    onPin(clamp(i, 0, end));
  };

  // Life events and the retirement year stand along the years; either can be carried to another year to try it there.
  const marks = useMemo<YearMark[]>(() => {
    const out: YearMark[] = [];
    for (const was of current.lifeEvents) {
      const e = (draft?.records.find((r) => r.id === was.id && r instanceof LifeEvent) as LifeEvent | undefined) ?? was;
      const index = yearIndex(result, Math.max(e.year, today.year));
      if (index < 0 || index > end || e.year + Math.max(1, e.years) - 1 < today.year) continue;
      out.push({ id: e.id, index, icon: symbolIcon(e.symbol), name: e.name, tried: e.year !== was.year, fixed: e.year < today.year, pos: e.kind === 'income' });
    }
    const retire = yearIndex(result, settings.retirementYear);
    if (retire > 0 && retire <= end) {
      out.push({ id: 'retire', index: retire, icon: 'beach_access', name: `Retire ${settings.retirementYear}`, flag: true, tried: settings.retirementYear !== savedSettings.retirementYear });
    }
    return out;
  }, [current.lifeEvents, draft, result, end, settings.retirementYear, savedSettings.retirementYear, today.year]);
  const eventOf = (id: string): LifeEvent | undefined => {
    const was = current.lifeEvents.find((e) => e.id === id);
    return was && ((draft?.records.find((r) => r.id === id && r instanceof LifeEvent) as LifeEvent | undefined) ?? was);
  };
  const carry = (id: string, index: number) => {
    const year = points[Math.max(1, index)].year;
    if (id === 'retire') tryRecord(settings.copy({ retirementYear: year }));
    else {
      const e = eventOf(id);
      if (e) tryRecord(e.copy({ year }));
    }
  };
  const press = (id: string) => {
    const was = current.lifeEvents.find((e) => e.id === id);
    setEditing(id === 'retire' ? 'assumptions' : was ?? null);
  };

  // The tape is the year in view: its scale fits the years up to it (and no fewer than the window the scene
  // opens on), so a year stays readable when the columns show the whole plan.
  const tapeTop = useMemo(() => {
    const opening = presets.find((x) => x.id === 'reach') ?? presets[presets.length - 1];
    const far = Math.min(M - 1, Math.max(at, opening.to - 1));
    let top = 1;
    for (let i = 0; i <= far; i++) {
      const q = points[i], was = saved?.points[i];
      top = Math.max(top, shown(q, q.assets, real), shown(q, q.fiNumber, real), was ? shown(was, was.assets, real) : 0);
    }
    return Math.min(strip.top, top * 1.07);
  }, [presets, points, saved, at, M, real, strip.top]);
  const need = shown(p, p.fiNumber, real), net = shown(p, p.netWorth, real);
  const owed = shown(p, p.debt + p.shortfall, real);
  const part = p.fiNumber > 0 ? p.netWorth / p.fiNumber : 0;
  const wasAt = saved?.points[at];
  const ticks = useMemo<Tick[]>(() => {
    const all: (Tick & { must?: boolean })[] = [];
    if (need > 0.5 && need <= tapeTop) all.push({ at: need, label: `To be independent ${compact(need)}`, must: true });
    if (wasAt) all.push({ at: shown(wasAt, wasAt.assets, real), label: 'as saved', ahead: true });
    all.sort((a, b) => a.at - b.at);
    const named = spaced(all, tapeTop, width, 9 * rem, (t) => !!t.must);
    return all.map((t) => (named.has(t) ? t : { ...t, label: undefined }));
  }, [need, wasAt, real, tapeTop, width, rem]);

  const was = saved?.fiYear, now = result.fiYear;
  const moved = !!saved && was !== now;
  const away = now !== undefined ? now - today.year : 0;
  const caption = read != null && !p.isNow
    ? part >= 1 ? `independent by the end of ${p.year}` : `${share(part)} of the way to independence by the end of ${p.year}`
    : now !== undefined
      ? `financially independent, ${away <= 0 ? 'this year' : `${plural(away, 'year')} from now`}${moved ? `; ${was ?? 'never'} as saved` : ''}`
      : `net worth by ${result.end.year}; independence isn't reached${moved ? `, ${was} as saved` : ''}`;
  const until = shortUntil(result);
  const worst = Math.max(0, ...points.map((q) => shown(q, q.shortfall, real)));
  const rate = points[1]?.savingsRate;
  const keys = useMemo(() => layerKeys(result, p, real, current), [result, p, real, current]);
  const hotKey = hot ? keys.find((k) => k.id === hot) : undefined;
  const marked = mark === 'retire' ? undefined : mark ? eventOf(mark) : undefined;

  const start = savedSettings.retirementWithdrawalStartYear, first = savedSettings.retirementFirstWithdrawalYear;

  useKeys({
    '[': () => hold(rest - 1), ']': () => hold(rest + 1),
    p: () => setPlaying((x) => !x), P: () => setPlaying((x) => !x),
    t: () => setReal(!real), T: () => setReal(!real),
    e: () => setEditing('assumptions'), E: () => setEditing('assumptions'),
  }, on);
  useTryKeys(on);

  return (
    <Scene id="outlook" name="Outlook" className="lt-fc lt-pl" tone={moved ? (now !== undefined && (was === undefined || now < was) ? 'pos' : 'neg') : undefined}
      figure={now !== undefined ? <Turning value={now} format={(n) => String(Math.round(n))} /> : <Rolling value={shown(result.end, result.end.netWorth, real)} format={compact} />}
      caption={caption}
      aside={(
        <>
          {draft ? <TryBar /> : (
            <div className="lt-facts">
              <Fact label="Money runs short" tone={result.shortfallYear !== undefined ? 'neg' : 'pos'}>
                {result.shortfallYear !== undefined
                  ? <><strong>{result.shortfallYear}{until !== undefined && until > result.shortfallYear ? ` to ${until}` : ''}</strong>, up to {compact(worst)}</>
                  : <strong>Never</strong>}
              </Fact>
              <Fact label="Retire">
                {settings.retirementYear !== undefined ? <strong>{settings.retirementYear}</strong> : <strong>Not planned</strong>}
              </Fact>
              {rate !== undefined && <Fact label="Saved this year"><strong>{share(rate)}</strong> of take-home</Fact>}
            </div>
          )}
          <Tabs label="Years shown" value={preset.id} options={presets.map((x) => ({ value: x.id, label: WINDOW_LABEL[x.id] ?? x.label }))} onChange={setSpan} />
          <RealToggle />
        </>
      )}>
      <Channel className="lt-pl-out">
        <Gutter title={pointLabel(p)} label={p.isNow ? 'today' : `${plural(p.year - today.year, 'year')} on${p.retired ? ', retired' : ''}`}>
          <Steps label="year" onBack={() => hold(rest - 1)} onOn={() => hold(rest + 1)} back={rest > 0} on={rest < end}>
            {!still() && (
              <button type="button" className="lt-step" onClick={() => setPlaying((x) => !x)} aria-label={playing ? 'Pause' : 'Play the years'} aria-keyshortcuts="P">
                <Icon name={playing ? 'pause' : 'play_arrow'} fill /><Key>P</Key>
              </button>
            )}
          </Steps>
        </Gutter>
        <Line>
          {marks.length > 0 && <Marks n={end + 1} marks={marks} rows={2} hot={mark} onHot={setMark} onPress={press} onCarry={carry} onCarrying={(id) => setPulling(!!id)} />}
          <Years cols={strip.cols} top={strip.top} low={strip.low} at={rest} read={read} cut hot={hot} live={pulling} onRead={setRead} onPick={hold}
            onHot={(g) => setHot(g as LayerId | null)} style={{ '--yrs-h': '9rem' } as CSSProperties} />
        </Line>
        <Values>
          <div className="lt-legend lt-pl-key">
            {LAYERS.map((l) => (
              <span key={l.id} className={cx(hot === l.id && 'lt-pl-key--on')} onPointerEnter={() => setHot(l.id)} onPointerLeave={() => setHot(null)}>
                <span className="lt-legend__solid" style={{ '--c': l.color } as CSSProperties} />{l.label}
              </span>
            ))}
            <span><span className="lt-legend__hatch lt-hatch" />Forecast</span>
            <span><span className="lt-legend__line" />Independence</span>
            {strip.owes && <span><span className="lt-legend__solid" style={{ '--c': 'var(--flare)' } as CSSProperties} />Unfunded</span>}
            {saved && <span><span className="lt-pl-key__dots" />As saved</span>}
          </div>
        </Values>

        <Gutter title={p.isNow ? 'You own' : "You'd own"} label={pointWhen(p)} />
        <Line ref={line}>
          <Ruler side="above" scale={tapeTop} ticks={ticks} />
          <Tape scale={tapeTop} pieces={ownedPieces(p, real)} limit={need} target labels hot={hot} dim live={pulling}
            onHot={(id) => setHot(id as LayerId | null)} onPick={(id) => { onBucket(id as Bucket); reel.go('growth'); }}
            style={{ '--tape-h': '4.5rem' } as CSSProperties} />
          {strip.owes && <Tape className="lt-pl-owed" scale={tapeTop} pieces={owedPieces(p, real)} style={{ '--tape-h': '0.625rem' } as CSSProperties} />}
          <Axis scale={tapeTop} />
        </Line>
        <Values className="lt-values--facts">
          <Fact label={`Net worth ${pointWhen(p)}`} tone={net < -0.5 ? 'neg' : undefined}><strong className="lt-pl-big"><Rolling value={net} format={compact} /></strong></Fact>
          <Fact label="Independence" tone={part >= 1 ? 'pos' : undefined}><strong>{part >= 1 ? 'Reached' : share(part)}</strong>{part >= 1 ? '' : ` of ${compact(need)}`}</Fact>
          {owed > 0.5 && <Fact label={p.shortfall > 0.5 ? 'Owed or unfunded' : 'Owed'} tone="neg"><strong>{compact(owed)}</strong></Fact>}
        </Values>
      </Channel>

      <Ledger className="lt-two">
        <div className="lt-two__col">
          <Row head name="Assumptions" values={<button type="button" className="btn btn--small" onClick={() => setEditing('assumptions')} aria-keyshortcuts="E"><Icon name="tune" />Edit all<Key>E</Key></button>} />
          {settingLevers(settings, savedSettings, today.year).map((l) => (
            <LeverRow key={l.id} spec={l} onHeld={setPulling} onChange={(v) => tryRecord(settings.copy(l.change(v)))}
              toggle={l.toggle && { label: l.toggle.label, run: () => tryRecord(settings.copy(l.toggle!.changes)) }} />
          ))}
          {records.map((l) => <LeverRow key={l.id} spec={l} onHeld={setPulling} onChange={(v) => l.records(v).forEach(tryRecord)} />)}
          <Row head name="The rest" />
          <div className="lt-pl-rest">
            <button type="button" className="lt-pl-rest__item" onClick={() => setEditing('assumptions')}>
              <span className="label">Taxes on income</span>
              <span><strong>{tax.value}</strong> {tax.detail}</span>
            </button>
            <button type="button" className="lt-pl-rest__item" onClick={() => setEditing('assumptions')}>
              <span className="label">The plan runs through</span><span><strong>{savedSettings.projectionEndYear}</strong></span>
            </button>
            {start !== undefined && (
              <button type="button" className="lt-pl-rest__item" onClick={() => setEditing('assumptions')}>
                <span className="label">401k and HSA withdrawals from</span><span><strong>{start}</strong></span>
              </button>
            )}
            {first !== undefined && (
              <button type="button" className="lt-pl-rest__item" onClick={() => setEditing('assumptions')}>
                <span className="label">Use 401k and HSA first from</span><span><strong>{Math.max(first, start ?? first)}</strong></span>
              </button>
            )}
          </div>
        </div>
        {active && (
          <div className="lt-two__col">
            <Row head name={`${active.name} adjusts`} />
            {adjustLevers(active, draft?.adjust ?? {}).map((l) => (
              <LeverRow key={l.id} spec={l} onHeld={setPulling} onChange={(v) => tryAdjust({ [l.field]: v })} />
            ))}
            <Row head name="Returns a year, by account type" />
            {returnLevers(current, active, draft?.adjust).map((l) => (
              <LeverRow key={l.id} spec={l} dot={layerColor(l.bucket)} onHeld={setPulling} onHot={(is) => setHot(is ? l.bucket : null)}
                onChange={(v) => tryAdjust(l.put(l.rateFor(v)))} toggle={l.toggle && { label: l.toggle.label, run: () => tryAdjust(l.put(l.toggle!.rate)) }} />
            ))}
          </div>
        )}
      </Ledger>

      <Readout show={(read != null || mark != null) && on && !pulling}>
        {mark === 'retire' ? (
          <span className="lt-readout__line"><strong>Retire {settings.retirementYear}</strong></span>
        ) : marked ? (
          <>
            <span className="lt-readout__line"><strong>{marked.name}</strong><span className="num">{eventYears(marked)}</span></span>
            <span className="tiny num">{eventAmount(marked)}</span>
          </>
        ) : (
          <>
            <span className="lt-readout__line"><strong>{p.isNow ? 'Today' : `The end of ${p.year}`}</strong><span className="num">{compact(net)}</span></span>
            {hotKey && (
              <span className="lt-readout__line">
                <span className="lt-swatch" style={{ '--c': layerColor(hotKey.id) } as CSSProperties} />{hotKey.label}<span className="num">{compact(shown(p, hotKey.value, real))}</span>
              </span>
            )}
            {hotKey?.note && <span className="tiny">{hotKey.note}</span>}
            {!p.isNow && <span className="tiny num">{compact(shown(p, p.gross, real))} in, {compact(shown(p, p.spending + Math.max(0, p.events), real))} spent, {compact(shown(p, p.surplus, real))} left over</span>}
          </>
        )}
      </Readout>
      {editing === 'assumptions' && <AssumptionsEditor onClose={() => setEditing(null)} />}
      {editing instanceof LifeEvent && <EventEditor event={editing} onClose={() => setEditing(null)} />}
    </Scene>
  );
}
