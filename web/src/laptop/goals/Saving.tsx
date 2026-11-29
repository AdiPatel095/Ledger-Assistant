import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent } from '@ledger/view';
import { fullDate, goalView, monthYear, type GoalView } from '../../app/goals/model.ts';
import { symbolIcon } from '../../app/month.ts';
import { GoalKind, type Goal, type LocalDate } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural } from '../../ui/format.ts';
import { ConfirmButton, MoneyInput } from '../../ui/forms.tsx';
import { cx, Icon, Rolling, useRem } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Spans, stepRow, Tabs, Tape, useKeys, useScene, Values, type Piece, type Span } from '../kit.tsx';
import { ahead, poured, pourEffect, putInBy, span, stepFor, type Pour } from './model.ts';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const TALL = { '--tape-h': '6.5rem' } as CSSProperties;
const MID = { '--tape-h': '3.75rem' } as CSSProperties;
const ROW = { '--tape-h': '2rem' } as CSSProperties;

/** The row the keyboard is on: the place of its name among the scene's rows. */
const focusedRow = (): number => {
  const at = document.activeElement?.closest('.lt-row');
  return at ? [...document.querySelectorAll('.lt-scene:not([inert]) .lt-row:not(.lt-row--head)')].indexOf(at) : -1;
};
/**
 * The width of an element from whenever it appears. The scene's lines aren't there while there are no goals,
 * so they can't be measured once when the scene is first shown.
 */
function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const watch = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    watch.current?.disconnect();
    watch.current = null;
    if (!el) return;
    watch.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.current.observe(el);
  }, []);
  useEffect(() => () => watch.current?.disconnect(), []);
  return [ref, width];
}

/**
 * A goal as pieces of a tape: what's saved, solid; what's just been poured in, brighter; then what the plan
 * still puts in, hatched, one slice a month where a slice is wide enough to see. A goal with no date has no
 * plan to hatch: what's left of it is an outline.
 */
function goalPieces(v: GoalView, was: GoalView, month: number | null, remPerDollar: number, off: boolean): Piece[] {
  const id = v.goal.id, c = v.color, out: Piece[] = [];
  const added = v.goal.saved - was.goal.saved;
  if (added > 0.005) {
    out.push({ id, amount: was.goal.saved, color: c, off }, { id: `${id}/in`, amount: added, color: `color-mix(in oklch, ${c} 52%, var(--chip))`, off });
  } else out.push({ id, amount: v.goal.saved, color: c, off });
  if (v.toGo > 0.005) {
    const monthly = v.monthly, months = v.months;
    if (monthly !== undefined && months !== undefined && monthly > 0.005) {
      if (monthly * remPerDollar >= 0.3125 && months <= 72) {
        for (let i = 1; i <= months; i++) {
          const amount = Math.min(monthly, v.toGo - monthly * (i - 1));
          if (amount > 0.005) out.push({ id: `${id}/m${i}`, amount, color: c, kind: 'hatch', first: true, off: off || (month != null && i > month) });
        }
      } else {
        const by = month != null ? putInBy(v, month) : v.toGo;
        out.push({ id: `${id}/by`, amount: by, color: c, kind: 'hatch', off }, { id: `${id}/after`, amount: v.toGo - by, color: c, kind: 'hatch', off: true });
      }
    } else out.push({ id: `${id}/go`, amount: v.toGo, color: c, kind: 'line', off: off || month != null });
  }
  out[0].first = true;
  return out;
}

/**
 * Where a goal's level is taken hold of. It lies over the goal's stretch of a tape: dragging along it sets
 * the level under the pointer (it catches on the target and on where it already is), a press without a drag
 * opens the amount for typing, and resting on it reads the month the plan reaches that point.
 */
function FillZone({ v, was, start, scale, held, onPour, onHeld, onHot, onRead }: {
  /** The goal as it stands with the pour, and as it's saved. */
  v: GoalView;
  was: GoalView;
  /** Where the goal begins on the tape, and the amount at the tape's right end. */
  start: number;
  scale: number;
  held: boolean;
  onPour: (pour: Pour) => void;
  onHeld: (on: boolean) => void;
  onHot: (id: string | null) => void;
  /** The month ahead under the pointer, or null. */
  onRead: (month: number | null) => void;
}) {
  const { goal } = was;
  const rem = useRem();
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const ceiling = Math.max(goal.target, goal.saved, 1e-9);
  const level = v.goal.saved;
  const under = (e: PointerEvent<HTMLSpanElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    return { amount: Math.max(0, Math.min(1, (e.clientX - b.left) / Math.max(1, b.width))) * ceiling, perPx: ceiling / Math.max(1, b.width) };
  };
  const down = (e: PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, moved: false };
  };
  const move = (e: PointerEvent<HTMLSpanElement>) => {
    const d = drag.current, { amount: raw, perPx } = under(e);
    if (!d) {
      const monthly = v.monthly;
      onRead(raw > level && monthly !== undefined && monthly > 0.005 && !v.funded ? Math.max(1, Math.ceil((raw - level) / monthly - 1e-6)) : null);
      return;
    }
    if (!d.moved && Math.abs(e.clientX - d.x) < 0.25 * rem) return;
    if (!d.moved) {
      d.moved = true;
      onHeld(true);
      onRead(null);
    }
    const near = (value: number, px: number) => Math.abs(raw - value) < perPx * px * (rem / 16);
    const step = stepFor(perPx * (rem / 16));
    const to = near(goal.target, 7) ? goal.target : near(goal.saved, 5) ? goal.saved : Math.round(raw / step) * step;
    onPour({ id: goal.id, amount: Math.round((Math.min(ceiling, Math.max(0, to)) - goal.saved) * 100) / 100 });
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    onHeld(false);
    // A press without a drag opens the amount for typing.
    if (d && !d.moved) onPour({ id: goal.id, amount: v.goal.saved - goal.saved, typed: true });
  };
  return (
    <span className={cx('lt-gl-zone', held && 'lt-gl-zone--held')} style={{ left: pct(start / scale), width: pct(ceiling / scale) }}
      role="slider" tabIndex={-1} aria-label={`${goal.name}, saved`} aria-valuemin={0} aria-valuemax={Math.round(ceiling)} aria-valuenow={Math.round(level)}
      aria-valuetext={`${dollars(level)} of ${dollars(goal.target)}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onPointerEnter={() => onHot(goal.id)} onPointerLeave={() => { if (!drag.current) { onHot(null); onRead(null); } }}>
      <span className="lt-gl-grip" style={{ left: pct(level / ceiling) }} />
      <span className="lt-gl-mark" style={{ left: pct(goal.target / ceiling) }} />
    </span>
  );
}

/**
 * Goals and sinking funds. Every goal lies on its side, end to end on one line: solid is what's saved,
 * hatching is what the plan still puts in (a slice a month), and the mark at its end is the target. Under
 * it, the same hatched money in the order the plan puts it in, month by month. A goal's level is dragged to
 * pour money in or take it out; nothing is saved until the amount is confirmed at the head of the scene.
 */
export function SavingScene({ today, onEdit }: { today: LocalDate; onEdit: (goal: Goal | undefined, kind?: GoalKind) => void }) {
  const goals = useLedger((s) => s.data.goals);
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const { on } = useScene();
  const rem = useRem();
  const [line, width] = useWidth();
  /** The width of a row's line: the rows are in two columns, narrower than the channel's. */
  const [rowLine, rowWidth] = useWidth();
  const [hot, setHot] = useState<string | null>(null);
  const [pour, setPour] = useState<Pour | null>(null);
  const [held, setHeld] = useState(false);
  /** The month ahead being read (months from today). */
  const [month, setMonth] = useState<number | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  // Soonest due first, so the line reads left to right as what comes next.
  const kept = useMemo(() => goals.filter((g) => !g.archived)
    .sort((a, b) => (a.targetDate?.epochDay ?? Infinity) - (b.targetDate?.epochDay ?? Infinity) || a.name.localeCompare(b.name))
    .map((g) => goalView(g, today)), [goals, today]);
  const archived = useMemo(() => goals.filter((g) => g.archived).sort((a, b) => a.name.localeCompare(b.name)), [goals]);
  // The pour in play, unless its goal has since gone (archived or deleted from its editor).
  const pouring = pour && kept.some((v) => v.goal.id === pour.id) ? pour : null;
  const views = useMemo(() => kept.map((v) => poured(v, pouring, today)), [kept, pouring, today]);
  const plan = useMemo(() => ahead(views, today), [views, today]);

  const pending = useRef(pouring);
  pending.current = pouring;
  const commit = useCallback(() => {
    const now = pending.current;
    const goal = now ? useLedger.getState().data.goals.find((g) => g.id === now.id) : undefined;
    if (goal && now && Math.abs(now.amount) > 0.005) save(goal.copy({ saved: Math.max(0, goal.saved + now.amount) }));
    setPour(null);
  }, [save]);

  const saved = views.reduce((n, v) => n + v.goal.saved, 0), target = views.reduce((n, v) => n + v.goal.target, 0);
  const toGo = views.reduce((n, v) => n + v.toGo, 0);
  const open = views.filter((v) => !v.funded);
  const late = open.filter((v) => v.late);
  const next = open.find((v) => v.goal.targetDate && !v.late);
  // One scale for the channel (every goal end to end) and one for the rows (the largest goal).
  const length = views.reduce((n, v) => n + Math.max(v.goal.target, v.goal.saved), 0);
  const scale = Math.max(1, length) * 1.03;
  // The months ahead are a line of their own: a month is too short to read on the scale of everything saved.
  const aheadScale = Math.max(1, plan.total + plan.undated) * 1.03;
  const most = Math.max(1, ...views.map((v) => Math.max(v.goal.target, v.goal.saved))) * 1.04;
  const starts = useMemo(() => {
    let at = 0;
    return new Map(views.map((v) => {
      const from = at;
      at += Math.max(v.goal.target, v.goal.saved);
      return [v.goal.id, from];
    }));
  }, [views]);

  const dimmed = (id: string) => (pouring ? pouring.id !== id : hot != null && hot !== id);
  const pieces = useMemo(() => views.flatMap((v, i) => goalPieces(v, kept[i], month, width / rem / scale, dimmed(v.goal.id))),
    [views, kept, month, width, rem, scale, hot, pouring]); // eslint-disable-line react-hooks/exhaustive-deps
  const names = useMemo<Span[]>(() => views.map((v) => {
    const from = starts.get(v.goal.id) ?? 0;
    return { id: v.goal.id, from, to: from + Math.max(v.goal.target, v.goal.saved), label: v.goal.name, read: hot === v.goal.id, on: pouring?.id === v.goal.id };
  }), [views, starts, hot, pouring]);

  // The months ahead: what each has to put in, by goal, on the same scale as the line above.
  const reading = month != null ? plan.stretches.find((s) => s.end >= month) ?? plan.stretches[plan.stretches.length - 1] : undefined;
  const aheadPieces = useMemo<Piece[]>(() => {
    const out: Piece[] = plan.stretches.flatMap((s) => s.parts.map((p, k) => ({
      id: `${s.id}|${p.goal}`, amount: p.amount, color: p.color, kind: 'hatch' as const, first: k === 0,
      off: (reading != null && s.end > reading.end) || (hot != null && p.goal !== hot),
    })));
    if (plan.undated > 0.005) out.push({ id: 'undated', amount: plan.undated, color: 'var(--ink-3)', kind: 'line', label: 'No date', first: true, off: reading != null });
    return out;
  }, [plan, reading, hot]);
  const aheadSpans = useMemo<Span[]>(() => {
    let at = 0;
    return plan.stretches.map((s) => {
      const from = at;
      at += s.total;
      return { id: s.id, from, to: at, label: s.label, ahead: true, read: reading?.id === s.id };
    });
  }, [plan, reading]);
  const readAhead = (id: string | null) => {
    const s = id ? plan.stretches.find((x) => id.startsWith(`${x.id}|`)) : undefined;
    setMonth(s ? s.end : null);
  };

  const order = useMemo(() => GoalKind.allCases.flatMap((kind) => views.filter((v) => v.goal.kind === kind)), [views]);
  /** The goal the keys act on: the one being poured, the row the keyboard is on, or the one under the pointer. */
  const aim = (): GoalView | undefined => (pouring ? views.find((v) => v.goal.id === pouring.id) : order[focusedRow()] ?? views.find((v) => v.goal.id === hot));
  const nudge = (way: 1 | -1) => {
    const v = aim();
    if (!v) return;
    const was = kept.find((k) => k.goal.id === v.goal.id)!;
    const step = stepFor((most / Math.max(1, rowWidth)) * (rem / 16));
    const to = Math.min(Math.max(was.goal.target, was.goal.saved), Math.max(0, Math.round((v.goal.saved + way * step) / step) * step));
    setPour({ id: v.goal.id, amount: Math.round((to - was.goal.saved) * 100) / 100 });
  };
  useKeys({
    n: () => onEdit(undefined, 'goal'), N: () => onEdit(undefined, 'goal'),
    f: () => onEdit(undefined, 'sinkingFund'), F: () => onEdit(undefined, 'sinkingFund'),
    ArrowDown: () => stepRow(1), ArrowUp: () => stepRow(-1),
    a: () => { const v = aim(); if (v) setPour({ id: v.goal.id, amount: pouring?.amount ?? 0, typed: true }); },
    '=': () => nudge(1), '+': () => nudge(1), '-': () => nudge(-1),
    Escape: () => { setPour(null); setMonth(null); },
    ...(pouring ? { Enter: commit } : {}),
  }, on);

  const pouringView = pouring ? kept.find((v) => v.goal.id === pouring.id) : undefined;
  const effect = pouring && pouringView ? pourEffect(pouringView, pouring, today) : undefined;
  const at = hot ? views.find((v) => v.goal.id === hot) : undefined;
  const none = views.length === 0;

  // The figure follows what's in hand: a pour, the month being read, the goal under the pointer, or everything.
  const byThen = month != null ? toGo - views.reduce((n, v) => n + putInBy(v, month), 0) : undefined;
  const figure = effect
    ? <>{effect.out ? '−' : '+'}<Rolling value={Math.abs(effect.amount)} format={dollars} /></>
    : <Rolling value={byThen ?? (at ? at.toGo : toGo)} format={dollars} />;
  const caption = effect && pouringView ? `${effect.out ? 'out of' : 'into'} ${pouringView.goal.name}`
    : byThen != null ? `still to save after ${monthYear(today.adding({ months: month! }))}`
    : at ? (at.funded ? `${at.goal.name} is funded` : `still to save for ${at.goal.name}`)
    : none ? 'no goals yet' : open.length === 0 ? 'every goal funded' : 'still to save';

  return (
    <Scene id="goals" name="Goals" className={cx('lt-gl', held && 'lt-gl--held')} figure={figure} caption={caption}
      tone={effect?.out && effect.moved ? 'warn' : !none && open.length === 0 && !effect ? 'pos' : undefined}
      aside={effect && pouring && pouringView ? (
        <PourBar v={pouringView} pour={pouring} effect={effect} today={today} onPour={setPour} onCommit={commit} />
      ) : (
        <>
          {!none && (
            <div className="lt-facts">
              <Fact label="Saved"><strong>{dollars(saved)}</strong> of {dollars(target)}</Fact>
              {plan.monthly > 0.5 && <Fact label="A month has to put in"><strong>{dollars(plan.monthly)}</strong></Fact>}
              {next && <Fact label="Next due"><strong>{next.goal.name}</strong>, {monthYear(next.goal.targetDate!)}</Fact>}
              {late.length > 0 && <Fact label="Past its date" tone="warn"><strong>{late.length === 1 ? late[0].goal.name : plural(late.length, 'goal')}</strong>, {dollars(late.reduce((n, v) => n + v.toGo, 0))} short</Fact>}
            </div>
          )}
          <button type="button" className="btn btn--primary" onClick={() => onEdit(undefined, 'goal')} aria-keyshortcuts="N"><Icon name="add" />New goal<Key>N</Key></button>
        </>
      )}>
      {none ? (
        <Channel fill className="lt-gl-blank">
          {GoalKind.allCases.map((kind) => [
            <Gutter key={`${kind}-g`} title={kind === 'goal' ? 'Savings goal' : 'Sinking fund'} />,
            <button key={kind} type="button" className="lt-gl-ghost" onClick={() => onEdit(undefined, kind)} aria-keyshortcuts={kind === 'goal' ? 'N' : 'F'}>
              <span className="lt-gl-ghost__plus"><Icon name="add" /></span>
              <span className="title">{kind === 'goal' ? 'New savings goal' : 'New sinking fund'}</span>
              <Key>{kind === 'goal' ? 'N' : 'F'}</Key>
            </button>,
            <span key={`${kind}-v`} />,
          ])}
        </Channel>
      ) : (
        <Channel>
          <Gutter title="Saved" label={`${plural(views.length, 'goal')}${views.length - open.length > 0 ? `, ${views.length - open.length} funded` : ''}`} />
          <Line ref={line}>
            <Spans scale={scale} spans={names} onPick={(id) => onEdit(kept.find((v) => v.goal.id === id)?.goal)} onHot={setHot} />
            <Tape scale={scale} pieces={pieces} live={held} style={TALL}>
              {views.map((v, i) => (
                <FillZone key={v.goal.id} v={v} was={kept[i]} start={starts.get(v.goal.id) ?? 0} scale={scale} held={held && pouring?.id === v.goal.id}
                  onPour={setPour} onHeld={setHeld} onHot={setHot} onRead={setMonth} />
              ))}
            </Tape>
            <Axis scale={scale} />
          </Line>
          <Values figure={dollars(saved)} note={`of ${dollars(target)}`} />

          <Gutter title="Ahead" label={plan.months > 0 ? `to ${monthYear(today.adding({ months: plan.months }))}` : 'no dates set'} />
          <Line>
            <Spans scale={aheadScale} spans={aheadSpans} />
            <Tape scale={aheadScale} pieces={aheadPieces} labels="name" onHot={readAhead} style={MID} />
            <Axis scale={aheadScale} />
          </Line>
          <Values figure={reading ? dollars(reading.total) : plan.monthly > 0.5 ? dollars(plan.monthly) : '–'}
            note={reading ? `in ${reading.label}` : plan.monthly > 0.5 ? `a month now, over ${span(plan.months)}` : undefined} />
        </Channel>
      )}

      <Ledger hug={none && archived.length === 0} className={none ? undefined : 'lt-gl-two'}>
        {!none && GoalKind.allCases.map((kind, k) => {
          const rows = views.filter((v) => v.goal.kind === kind);
          const need = rows.reduce((n, v) => n + (v.funded ? 0 : v.monthly ?? 0), 0);
          return (
            <div key={kind} className="lt-gl-col">
              <div className="lt-gl-kind">
                <h3 className="title">{kind === 'goal' ? 'Savings goals' : 'Sinking funds'}</h3>
                {need > 0.5 && <span className="small muted num">{dollars(need)} a month</span>}
                <button type="button" className="btn btn--small" onClick={() => onEdit(undefined, kind)} aria-keyshortcuts={kind === 'goal' ? 'N' : 'F'}>
                  <Icon name="add" />{kind === 'goal' ? 'New savings goal' : 'New sinking fund'}<Key>{kind === 'goal' ? 'N' : 'F'}</Key>
                </button>
              </div>
              <Row head name={kind === 'goal' ? 'Goal' : 'Fund'} values={<span>Saved</span>}><div ref={k === 0 ? rowLine : undefined}><Axis scale={most} count={4} /></div></Row>
              {rows.length === 0 && <p className="lt-gl-nothing small faint">None</p>}
              {rows.map((v) => {
                const was = kept.find((x) => x.goal.id === v.goal.id)!;
                const { goal } = v;
                const mine = pouring?.id === goal.id;
                return (
                  <Row key={goal.id} className="lt-gl-row" name={<><Icon name={symbolIcon(goal.symbol)} className="lt-gl-sym" />{goal.name}</>} dot={v.color}
                    sub={goal.targetDate ? <span title={fullDate(goal.targetDate)}>due {monthYear(goal.targetDate)}</span> : 'no date'}
                    hot={hot === goal.id} dim={!!pouring && !mine} pressed={mine} onHot={(is) => { if (!held) setHot(is ? goal.id : null); }} onClick={() => onEdit(goal)}
                    values={(
                      <>
                        <span className="lt-gl-row__figs">
                          <span><strong>{dollars(v.goal.saved)}</strong> <span className="muted">of {dollars(goal.target)}</span></span>
                          <span className={cx('tiny', v.funded ? 'pos' : v.late ? 'warn' : 'faint')}>
                            {v.funded ? 'Funded' : v.late ? `past due, ${dollars(v.toGo)} short` : v.monthly !== undefined ? `${dollars(v.monthly)} a month, ${plural(v.months ?? 0, 'month')}` : `${dollars(v.toGo)} to go`}
                          </span>
                        </span>
                        <span className="lt-gl-row__acts">
                          <Key>A</Key>
                          <button type="button" className="iconbtn" onClick={() => setPour({ id: goal.id, amount: mine ? pouring.amount : 0, typed: true })} aria-keyshortcuts="A" aria-label={`Add money to ${goal.name}`} title="Add money"><Icon name="add" /></button>
                          <button type="button" className="iconbtn" onClick={() => onEdit(goal)} aria-label={`Edit ${goal.name}`} title="Edit, archive or delete"><Icon name="edit" /></button>
                        </span>
                      </>
                    )}>
                    <Tape scale={most} pieces={goalPieces(v, was, month, rowWidth / rem / most, false)} live={held} style={ROW}>
                      <FillZone v={v} was={was} start={0} scale={most} held={held && mine} onPour={setPour} onHeld={setHeld} onHot={setHot} onRead={setMonth} />
                    </Tape>
                  </Row>
                );
              })}
            </div>
          );
        })}
        {!none && (
          <div className="lt-legend lt-gl-legend">
            <span><span className="lt-legend__solid" />Saved</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />A month of the plan</span>
            <span><span className="lt-legend__line" />Target</span>
          </div>
        )}
        {archived.length > 0 && (
          <div className="lt-gl-archived">
            <button type="button" className="btn btn--small btn--quiet" aria-expanded={showArchived} onClick={() => setShowArchived((is) => !is)}>
              <Icon name={showArchived ? 'expand_less' : 'expand_more'} />{plural(archived.length, 'archived goal')}
            </button>
            {showArchived && archived.map((goal) => (
              <div key={goal.id} className="lt-gl-archived__row">
                <span className="truncate">{goal.name}</span>
                <span className="small muted num">{dollars(goal.saved)} of {dollars(goal.target)}</span>
                <span className="spacer" />
                <button type="button" className="btn btn--small" onClick={() => save(goal.copy({ archived: false }))}>Restore</button>
                <ConfirmButton label="Delete" confirm="Delete for good?" onConfirm={() => remove(goal)} />
              </div>
            ))}
          </div>
        )}
      </Ledger>

      <Readout show={on && !pouring && (!!reading || !!at)}>
        {reading ? (
          <>
            <span className="lt-readout__line"><strong>{reading.label}</strong><span className="num">{dollars(reading.total)}</span></span>
            {reading.parts.map((p) => (
              <span key={p.goal} className="lt-readout__line tiny">
                <span className="lt-swatch" style={{ '--c': p.color } as CSSProperties} /><span className="truncate">{p.name}</span><span className="num">{dollars(p.amount)}</span>
              </span>
            ))}
            {byThen != null && <span className="tiny num">{dollars(byThen)} still to save after it</span>}
          </>
        ) : at ? (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': at.color } as CSSProperties} /><strong>{at.goal.name}</strong><span className="num">{dollars(at.goal.saved)}</span></span>
            <span className="tiny num">of {dollars(at.goal.target)}{at.funded ? ', funded' : `, ${dollars(at.toGo)} to go`}</span>
            {!at.funded && <span className="tiny num">{at.late ? `past due since ${monthYear(at.goal.targetDate!)}` : at.monthly !== undefined && at.goal.targetDate ? `${dollars(at.monthly)} a month to ${monthYear(at.goal.targetDate)}` : 'no date'}</span>}
          </>
        ) : null}
      </Readout>
    </Scene>
  );
}

/**
 * Money on its way into a goal, before it's confirmed: how much, where it takes the goal, and what it does
 * to the finish.
 */
function PourBar({ v, pour, effect: e, today, onPour, onCommit }: {
  v: GoalView;
  pour: Pour;
  effect: ReturnType<typeof pourEffect>;
  today: LocalDate;
  onPour: (pour: Pour | null) => void;
  onCommit: () => void;
}) {
  const { goal } = v;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (e.moved) onCommit();
  };
  return (
    <form className="lt-gl-pour" onSubmit={submit} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onPour(null); } }}>
      <div className="lt-facts">
        <Fact label="Takes it to" tone={e.toGo < 0.005 ? 'pos' : undefined}><strong>{dollars(e.saved)}</strong> of {dollars(goal.target)}{e.toGo < 0.005 ? ', funded' : ''}</Fact>
        {e.toGo >= 0.005 && e.pace !== undefined && e.doneIn !== undefined && (
          <Fact label={`At ${dollars(e.pace)} a month`} tone={e.sooner > 0 ? 'pos' : e.sooner < 0 ? 'warn' : undefined}>
            <strong>Done {monthYear(today.adding({ months: e.doneIn }))}</strong>{e.sooner !== 0 ? `, ${plural(Math.abs(e.sooner), 'month')} ${e.sooner > 0 ? 'sooner' : 'later'}` : ''}
          </Fact>
        )}
        {e.toGo >= 0.005 && e.keepDate !== undefined && goal.targetDate && <Fact label={`To keep ${monthYear(goal.targetDate)}`}><strong>{dollars(e.keepDate)}</strong> a month</Fact>}
        {e.toGo >= 0.005 && e.keepDate === undefined && <Fact label="Still to go"><strong>{dollars(e.toGo)}</strong></Fact>}
      </div>
      <div className="lt-gl-pour__set">
      <Tabs label="Add or take out" value={e.out ? 'out' : 'in'} onChange={(way) => onPour({ ...pour, amount: way === 'out' ? -Math.abs(e.amount) : Math.abs(e.amount) })}
        options={[{ value: 'in', label: 'Add' }, { value: 'out', label: 'Take out' }]} />
      <span className="lt-gl-pour__amount">
        <MoneyInput key={pour.typed ? 'typed' : 'dragged'} value={e.moved ? Math.abs(e.amount) : undefined} placeholder="0" autoFocus={pour.typed}
          onChange={(n) => onPour({ ...pour, amount: Math.min(e.out ? goal.saved : Infinity, Math.max(0, n ?? 0)) * (e.out ? -1 : 1) })} />
      </span>
      <button type="submit" className="btn btn--primary" disabled={!e.moved}>{e.out ? 'Take out' : 'Add'} {dollars(Math.abs(e.amount))}<Key>↵</Key></button>
      <button type="button" className="btn" onClick={() => onPour(null)}>Cancel<Key>esc</Key></button>
      </div>
    </form>
  );
}
