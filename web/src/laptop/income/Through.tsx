import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { describe, grows, leftOut, nextChange, PRESET_ORDER, PRESETS, sourceRows, type Preset, type StreamModel } from '../../app/income/model.ts';
import { giveOwnSetup, signed } from '../../app/plan/model.ts';
import { keepPointer } from '../../app/plan/motion.ts';
import { usePlanResult, usePlanView } from '../../app/plan/view.ts';
import type { IncomeSource, LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Ruler, Scene, spaced, Tape, useKeys, useScene, Values, type Tick } from '../kit.tsx';
import { RealToggle, Steps, TryBar, useTryKeys } from '../trying.tsx';
import { clamp, shade } from '../plan/model.ts';
import { Marks, Years, type YearCol, type YearMark } from '../years.tsx';
import { yearTape, type SourceSpan } from './model.ts';

/**
 * Income through the years. The channel is a column a year: what's kept from each source stacked over the
 * line, what leaves before the bank (the 401k and HSA, taxes) hanging under it; then the year the pointer
 * is on laid end to end as one tape, with the mark across where take-home ends.
 *
 * A source's stretch of the tape can be lifted off it: once it's clear of the tape the plan is tried
 * without that source (the columns close up and the independence year answers), and lowering it back puts
 * it in again. Let go above the tape and it stays out, waiting beside the line, until it's saved or discarded.
 */
export function ThroughScene({ shown, model, was, onEdit, onAdd, onToggle, onOut }: {
  /** The plan inputs as the area shows them: with a source tried in or out. */
  shown: LedgerData;
  model: StreamModel;
  /** What each year earns as saved, while a source is tried in or out. */
  was: number[] | undefined;
  onEdit: (source: IncomeSource) => void;
  onAdd: (preset?: Preset) => void;
  /** Tries a source out of the plan, or back in it. */
  onToggle: (id: string) => void;
  /** Tries a source out of the plan (true) or in it. */
  onOut: (id: string, out: boolean) => void;
}) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const real = usePlanView((s) => s.real);
  const setReal = usePlanView((s) => s.setReal);
  const draft = usePlanView((s) => s.draft);
  const result = usePlanResult();
  const { on } = useScene();
  const rem = useRem();
  const [line, { width }] = useSize<HTMLDivElement>();
  const active = data.activeScenario;
  const [read, setRead] = useState<number | null>(null);
  const [pin, setPin] = useState(0);
  const [pointed, setHot] = useState<string | null>(null);
  const [lift, setLift] = useState<(SourceSpan & { dy: number; out: boolean; scale: number }) | null>(null);
  const held = useRef<{ id: string; y: number; moved: boolean; out: boolean } | null>(null);
  // While a source is held off the tape, nothing else stands back for it.
  const hot = lift ? null : pointed;

  const N = model.years.length;
  const rest = clamp(pin, 0, N - 1);
  const at = clamp(read ?? rest, 0, N - 1);
  const y = model.years[at];
  const pct = active?.incomePct ?? 0;
  const counted = pct !== 0 && active ? `Take-home with ${active.name}'s income ${signed(pct)}` : undefined;

  const cols = useMemo(() => model.years.map((t, i): YearCol => ({
    label: String(t.year),
    up: model.kept.map((l) => ({ id: l.id, group: l.sourceId ?? l.id, amount: l.values[i], color: l.kind === 'bonus' ? shade(l.color, 1) : l.color })),
    down: model.leaves.map((l) => ({ id: l.id, amount: l.values[i], color: l.color })),
    line: model.adjusted?.[i], shade: t.retired,
  })), [model]);
  // The tape is the year in view, at that year's own length (as saved, while a source is tried out of it).
  const scale = Math.max(1, y.gross, was?.[at] ?? 0) * 1.04;
  const t = useMemo(() => yearTape(model, at, hot), [model, at, hot]);
  const ticks = useMemo<Tick[]>(() => {
    const all: (Tick & { must?: boolean })[] = [];
    if (t.bank > 0.5) all.push({ at: t.bank, label: `Reaches the bank ${compact(t.bank)}`, must: true });
    if (t.gross > 0.5) all.push({ at: t.gross, label: `Earned ${compact(t.gross)}` });
    const named = spaced(all, scale, width, 10 * rem, (x) => !!x.must);
    return all.map((x) => (named.has(x) ? x : { ...x, label: undefined }));
  }, [t.bank, t.gross, scale, width, rem]);

  const rows = useMemo(() => sourceRows(model, current.incomes, read ?? (rest > 0 ? rest : null)), [model, current.incomes, read, rest]);
  const most = Math.max(1, ...rows.map((r) => r.y.gross)) * 1.04;
  const out = useMemo(() => leftOut(shown, current), [shown, current]);
  const marks = useMemo<YearMark[]>(() => (model.retire !== undefined ? [{ id: 'retire', index: model.retire, icon: 'beach_access', name: `Retired from ${model.first + model.retire}`, flag: true, fixed: true }] : []), [model]);

  const saved = useMemo(() => (draft ? projection(active) : undefined), [draft, projection, active]);
  const reach = result.fiYear, was_ = saved?.fiYear;
  const moved = !!saved && reach !== was_;
  const peak = model.years.reduce((best, x) => (x.bank > best.bank ? x : best), model.years[0]);
  const next = nextChange(model);
  const run = hot ? model.runs.find((r) => r.source.id === hot) : undefined;
  const one = run?.years[at];
  const leaves = hot === 'pretax' ? y.pretax : hot === 'taxes' ? y.taxes : undefined;

  // Lifting a source off the tape. It's out of the plan while it's clear of the tape, and back in when it's lowered again.
  const reachUp = 2.5 * rem;
  const grip = (span: SourceSpan) => ({
    onPointerDown: (e: PointerEvent<HTMLSpanElement>) => {
      if (e.button !== 0) return;
      keepPointer(e.currentTarget, e.pointerId);
      held.current = { id: span.id, y: e.clientY, moved: false, out: false };
    },
    onPointerMove: (e: PointerEvent<HTMLSpanElement>) => {
      const h = held.current;
      if (!h || h.id !== span.id || (e.buttons & 1) === 0) return;
      const dy = Math.min(0, e.clientY - h.y);
      // A press that wobbles a little is still a press.
      if (!h.moved && dy > -0.375 * rem) return;
      h.moved = true;
      const away = dy < -reachUp;
      if (away !== h.out) {
        h.out = away;
        onOut(span.id, away);
      }
      setLift((l) => ({ ...(l ?? { ...span, scale }), dy, out: away }));
    },
    onPointerUp: putDown, onPointerCancel: putDown, onLostPointerCapture: putDown,
    onClick: () => {
      // A press opens the source; letting go after lifting it doesn't.
      const carried = held.current?.id === span.id && held.current.moved;
      held.current = null;
      const source = shown.incomes.find((s) => s.id === span.id);
      if (!carried && source) onEdit(source);
    },
  });
  function putDown() {
    const h = held.current;
    if (!h?.moved) return;
    setLift(null);
    window.setTimeout(() => { if (held.current === h) held.current = null; }, 0);
  }

  useKeys({
    '[': () => setPin(clamp(rest - 1, 0, N - 1)), ']': () => setPin(clamp(rest + 1, 0, N - 1)),
    a: () => onAdd(), A: () => onAdd(), t: () => setReal(!real), T: () => setReal(!real),
  }, on);
  useTryKeys(on);

  const empty = shown.incomes.length === 0;
  const lead = one && run ? (run.source.isRSU ? one.kept : one.kept / 12) : leaves ?? y.bank / 12;
  const caption = one && run ? (run.source.isRSU ? `kept from ${run.source.name} in ${y.year}, to savings after tax` : `a month kept from ${run.source.name} in ${y.year}`)
    : leaves !== undefined ? `${hot === 'taxes' ? 'in taxes' : 'to the 401k and HSA'} in ${y.year}, before the bank`
    : empty ? 'a month reaches the bank'
    : `a month reaches the bank in ${y.year}${y.retired ? ', retired' : ''}${real ? ", in today's dollars" : ''}`;

  return (
    <Scene id="years" name="Through the years" className="lt-fc lt-pl lt-inc" figure={<Rolling value={lead} format={dollars} />} caption={caption}
      aside={(
        <>
          {draft && <TryBar />}
          {!empty && (
            <div className="lt-facts">
              {!draft && <Fact label={`Earned in ${y.year}`}><strong>{compact(y.gross)}</strong></Fact>}
              {!draft && <Fact label="At its most"><strong>{compact(peak.bank)}</strong> to the bank, in {peak.year}</Fact>}
              <Fact label="Independent" tone={moved ? (reach !== undefined && (was_ === undefined || reach < was_) ? 'pos' : 'neg') : undefined}>
                <strong>{reach ?? 'Not reached'}</strong>{moved ? `, ${was_ ?? 'never'} as saved` : ''}
              </Fact>
            </div>
          )}
          <RealToggle />
          {!draft && <button type="button" className="btn btn--small btn--primary" onClick={() => onAdd()} aria-keyshortcuts="A"><Icon name="add" />Add a source<Key>A</Key></button>}
        </>
      )}>
      {empty ? (
        <Channel>
          <Gutter title="Income" label="nothing comes in yet" />
          <div className="lt-inc-add lt-inc-add--stage" role="group" aria-label="Add an income source">
            {PRESET_ORDER.map((p) => <button key={p} type="button" className="lt-inc-add__kind" onClick={() => onAdd(p)}><Icon name={PRESETS[p].icon} />{PRESETS[p].label}</button>)}
          </div>
          <span />
        </Channel>
      ) : (
        <Channel className="lt-inc-ch">
          <Gutter title={String(y.year)} label={y.retired ? 'retired' : at === 0 ? 'this year' : `${plural(at, 'year')} on`}>
            <Steps label="year" onBack={() => setPin(clamp(rest - 1, 0, N - 1))} onOn={() => setPin(clamp(rest + 1, 0, N - 1))} back={rest > 0} on={rest < N - 1} />
          </Gutter>
          <Line>
            {marks.length > 0 && <Marks n={N} marks={marks} rows={1} />}
            <Years cols={cols} top={model.most.kept * 1.08} low={model.most.leaves * 1.08} at={rest} read={read} hot={hot} onRead={setRead} onPick={(i) => setPin(i)}
              onHot={setHot} style={{ '--yrs-h': '14.5rem' } as CSSProperties} />
          </Line>
          <Values className="lt-values--facts">
            <div className="lt-legend lt-pl-key">
              <span><span className="lt-legend__hatch lt-hatch" />Kept</span>
              <span className={cx(hot === 'pretax' && 'lt-pl-key--on')} onPointerEnter={() => setHot('pretax')} onPointerLeave={() => setHot(null)}>
                <span className="lt-legend__solid" style={{ '--c': model.leaves[0].color } as CSSProperties} />401k and HSA
              </span>
              <span className={cx(hot === 'taxes' && 'lt-pl-key--on')} onPointerEnter={() => setHot('taxes')} onPointerLeave={() => setHot(null)}>
                <span className="lt-legend__solid" style={{ '--c': model.leaves[1].color } as CSSProperties} />Taxes
              </span>
              {counted && <span><span className="lt-legend__line" />Take-home, income {signed(pct)}</span>}
            </div>
            {next && <Fact label="Next change"><span className="lt-inc-next">{next}</span></Fact>}
          </Values>

          <Gutter title="Earned" label={`in ${y.year}, end to end`} />
          <Line ref={line}>
            <Ruler side="above" scale={scale} ticks={ticks} />
            <Tape scale={scale} pieces={t.pieces} limit={t.bank} target labels onHot={(id) => setHot(id ? id.replace(/\.bonus$/, '') : null)}
              className={cx('lt-inc-tape', lift && 'lt-inc-tape--lifting')} style={{ '--tape-h': '5.25rem' } as CSSProperties}>
              {t.spans.map((s) => (
                <span key={s.id} data-piece={s.id} className="lt-inc-grip" role="button" tabIndex={-1} aria-label={s.name}
                  style={{ left: `${(s.from / scale) * 100}%`, width: `${((s.to - s.from) / scale) * 100}%` }} {...grip(s)} />
              ))}
              {lift && (
                <span className={cx('lt-inc-lifted', lift.out && 'lt-inc-lifted--out')}
                  style={{ left: `${(lift.from / lift.scale) * 100}%`, width: `${((lift.to - lift.from) / lift.scale) * 100}%`, transform: `translateY(${lift.dy.toFixed(1)}px)`, '--c': lift.color } as CSSProperties}>
                  <span className="lt-hatch lt-hatch--live" /><strong className="truncate">{lift.name}</strong>
                </span>
              )}
            </Tape>
            <Axis scale={scale} />
          </Line>
          <Values className="lt-values--facts">
            <Fact label="Reaches the bank"><strong className="lt-pl-big"><Rolling value={y.bank} format={compact} /></strong></Fact>
            {y.savings > 0.5 && <Fact label="RSU vests, to savings"><strong>{compact(y.savings)}</strong></Fact>}
            {out.length > 0 && (
              <div className="lt-inc-outs">
                <span className="label">Left out</span>
                {out.map((o) => (
                  <button key={o.id} type="button" className={cx('lt-inc-out', o.trying && 'lt-inc-out--trying')} onClick={() => onToggle(o.id)}>
                    <Icon name="south" /><span className="truncate">{o.name}</span>
                  </button>
                ))}
              </div>
            )}
          </Values>
        </Channel>
      )}

      <Ledger>
        <Row head name="Sources" values={<span>In {model.first + (read ?? rest)}</span>}><Axis scale={most} /></Row>
        {rows.map(({ r, s, y: sy, note, trying }) => {
          const g = grows(r, model.first);
          return (
            <Row key={s.id} name={s.name} sub={[describe(s), note ?? g.sub].filter(Boolean).join('; ')} dot={r.color} dim={!s.enabled}
              hot={hot === s.id} onHot={(is) => setHot(is ? s.id : null)} onClick={() => onEdit(s)} className={cx(trying && 'lt-inc-row--trying')}
              values={(
                <>
                  <span><strong>{sy.gross >= 0.5 ? dollars(sy.gross) : '–'}</strong></span>
                  {sy.gross >= 0.5 && <span className="tiny muted">{s.isRSU ? `${compact(sy.kept)} to savings, after tax` : `${dollars(sy.kept / 12)} a month kept`}</span>}
                </>
              )}>
              <div className="lt-pl-scn lt-inc-src">
                <Tape scale={most} style={{ '--tape-h': '1.5rem' } as CSSProperties} pieces={[
                  { id: 'kept', amount: sy.kept, color: r.color, kind: 'hatch' }, { id: 'pretax', amount: sy.pretax, color: model.leaves[0].color, kind: 'hatch' },
                  { id: 'taxes', amount: sy.taxes, color: model.leaves[1].color, kind: 'hatch' },
                ]} />
                <button type="button" className="lt-switch" aria-pressed={trying} onClick={() => onToggle(s.id)}>{s.enabled ? 'Try without' : 'Try with'}</button>
              </div>
            </Row>
          );
        })}
        {!empty && (
          <Row className="lt-total" name={`All of it, in ${y.year}`}
            values={<><span><strong>{dollars(y.gross)}</strong></span><span className="tiny muted">{dollars(y.bank / 12)} a month to the bank</span></>} />
        )}
        <div className="lt-inc-foot">
          <div className="lt-inc-add" role="group" aria-label="Add an income source">
            <span className="label">Add</span>
            {PRESET_ORDER.map((p) => <button key={p} type="button" className="lt-inc-add__kind" onClick={() => onAdd(p)}><Icon name={PRESETS[p].icon} />{PRESETS[p].label}</button>)}
          </div>
          {active && (
            <div className="lt-pl-setup">
              <span><strong>{active.name}</strong> {active.plan ? 'has its own setup' : 'follows your real plan'}</span>
              {!active.plan && <button type="button" className="btn btn--small" onClick={() => giveOwnSetup(active)}><Icon name="content_copy" />Give {active.name} its own setup</button>}
            </div>
          )}
        </div>
      </Ledger>

      <Readout show={on && !lift && !empty && (read != null || hot != null)}>
        <span className="lt-readout__line"><strong>{y.year}{y.retired ? ', retired' : ''}</strong><span className="num">{dollars(y.gross)}</span></span>
        {run && one && one.gross > 0.5 ? (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': run.color } as CSSProperties} />{run.source.name}<span className="num">{dollars(one.gross)}</span></span>
            <span className="tiny num">{dollars(one.kept)} kept, {dollars(one.taxes)} in taxes{one.pretax > 0.5 ? `, ${dollars(one.pretax)} to the 401k and HSA` : ''}</span>
          </>
        ) : (
          <>
            <span className="tiny num">{dollars(y.bank)} reaches the bank, {dollars(y.bank / 12)} a month</span>
            <span className="tiny num">{dollars(y.taxes)} in taxes{y.pretax > 0.5 ? `, ${dollars(y.pretax)} to the 401k and HSA` : ''}</span>
            {model.adjusted && counted && <span className="tiny num">{counted}: {dollars(model.adjusted[at])}</span>}
          </>
        )}
      </Readout>
    </Scene>
  );
}
