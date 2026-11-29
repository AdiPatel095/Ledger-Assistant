import { useEffect, useMemo, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { catColor, groupPace, monthName, shortDate, type MonthModel } from '../../app/month.ts';
import { BudgetMath, type CategoryMonth, type LedgerData, type MonthKey } from '../../core/index.ts';
import { dollars, money, share } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Callout, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Ruler, Scene, Spans, Tape, useKeys, useScene, Values, type Piece, type Span } from '../kit.tsx';
import { monthTape } from '../month/tape.ts';
import { Notes, ReviewList } from './Attention.tsx';
import { monthPlan, stepped } from './model.ts';

/** What the pointer is reading on the month's tape: a day, and the purchase it's on when it's on one. */
interface Reading { day: number; dep: string | null; ahead: boolean }

/**
 * The month as one tape: every purchase laid end to end in the order it happened, so the tape's length is
 * what's been spent; the mark across it is the budget, the hatching is where the month is headed, and the
 * days are named along its top. Under it, on the same dollars, the plan: every group's budget as an outline,
 * end to end, against the mark where take-home ends. Then each budget group as its own tape on one shared
 * scale, and beside them what's waiting to be reviewed and what's worth knowing about the month.
 *
 * Resting the pointer on the tape rewinds the month to that day: the figures roll back to it and everything
 * after it stands back, on every tape. Pressing a purchase or a group re-lays the tape around that group.
 * The end of the hatching can be dragged to see what a day can take to end the month there.
 */
export function MonthScene({ m, real, onMonth }: { m: MonthModel; real: LedgerData; onMonth: (month: MonthKey | null) => void }) {
  const { group, toggle, set } = useFocus();
  const { on } = useScene();
  const rem = useRem();
  const [line, { width }] = useSize<HTMLDivElement>();
  const [reading, setReading] = useState<Reading | null>(null);
  const [rowHot, setRowHot] = useState<string | null>(null);
  const [planHot, setPlanHot] = useState<string | null>(null);
  /** Where the month would end, while the end of the hatching is held. */
  const [landing, setLanding] = useState<number | null>(null);

  const thisMonth = m.today.monthKey;
  const current = m.month.equals(thisMonth);

  // A link can open the page already laid around a group: /?focus=Technology
  useEffect(() => {
    const wanted = new URLSearchParams(location.search).get('focus')?.toLowerCase();
    const row = wanted ? m.rows.find((r) => r.category.name.toLowerCase() === wanted) : undefined;
    if (row) set(row.id);
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The tape: the month's purchases, or the focused group's, and what they come to by the end of each day.
  const focused = group ? m.rows.find((r) => r.id === group) : undefined;
  const t = useMemo(() => monthTape(m, focused), [m, focused]);
  const days = t.days, today = t.last;
  const over = today >= days; // the month has ended

  const dayLabel = (d: number) => shortDate(m.month.first.adding({ days: d - 1 }));
  const daysLeft = Math.max(1, days - today + 1);

  function read(amount: number | null) {
    let next: Reading | null = null;
    if (amount != null && landing == null) {
      if (amount <= t.total && t.pieces.length) {
        let i = 0;
        while (i < t.ends.length - 1 && t.ends[i] < amount) i++;
        next = { day: Math.min(days, Math.max(1, t.pieces[i].day)), dep: t.pieces[i].id, ahead: false };
      } else if (t.coming && t.end != null && amount <= t.end) {
        let d = today + 1;
        while (d < days && t.coming[d] < amount) d++;
        next = { day: d, dep: null, ahead: true };
      }
    }
    setReading((was) => (was?.day === next?.day && was?.dep === next?.dep && was?.ahead === next?.ahead ? was : next));
  }

  // The plan under the purchases: the groups' budgets as outlines (the focused group's alone, when there is one).
  const plan = useMemo(() => monthPlan(m), [m]);
  const planned = planHot ? plan.parts.find((p) => p.id === planHot) : undefined;
  const lit = rowHot ?? planned?.group ?? null;
  const planPieces = useMemo<Piece[]>(() => plan.parts.filter((p) => !focused || p.group === focused.id)
    .map((p) => ({ id: p.id, amount: p.amount, color: p.color, label: p.label, kind: 'line', off: lit != null && p.group !== lit })), [plan, focused, lit]);

  const hot = reading?.dep ? t.pieces.find((d) => d.id === reading.dep) : undefined;
  const rewound = reading && !reading.ahead ? reading.day : undefined;
  const pieces = useMemo<Piece[]>(() => t.pieces.map((d) => ({
    id: d.id, amount: d.amount, color: d.color, label: d.label,
    off: (rewound != null && d.day > rewound) || (lit != null && d.group !== lit),
  })), [t.pieces, rewound, lit]);

  // The days along the top: each is the stretch its purchases cover; the days still ahead cover what's likely.
  const spans = useMemo<Span[]>(() => {
    const out: Span[] = [];
    for (let d = 1; d <= days; d++) {
      const past = d <= today;
      if (!past && !t.coming) break;
      const from = past ? t.byDay[d - 1] : t.coming![d - 1], to = past ? t.byDay[d] : t.coming![d];
      const now = current && d === today;
      if (to - from < 0.005 && !now) continue;
      out.push({ id: String(d), from, to, label: now ? dayLabel(d) : String(d), on: now, edge: now, ahead: !past, read: reading?.day === d });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, days, today, current, reading?.day, m.month.key]);

  const spent = reading ? (reading.ahead ? t.coming![reading.day] : t.byDay[reading.day]) : focused ? focused.spent : m.summary.spent;
  const hasBudget = t.budget > 0.5;
  const left = t.budget - spent;
  const name = monthName(m.month);
  const value = hasBudget ? Math.abs(left) : spent;
  const word = !hasBudget ? 'spent' : left < 0 ? 'over' : over && !reading ? 'under' : 'left';
  const caption = reading
    ? `${word} ${reading.ahead ? 'by' : 'on'} ${dayLabel(reading.day)}${reading.ahead ? ', most likely' : ''}`
    : focused ? `${word} in ${focused.category.name}`
    : !hasBudget ? `spent in ${name}` : left < 0 ? `over budget in ${name}` : over ? `under budget in ${name}` : `left to spend in ${name}`;

  // Where a usual month would be by today, named under the tape.
  const usual = current && !over && today > 0 ? t.expected?.[today] : undefined;
  // What's left, measured where it is: between the end of the tape and the budget.
  const gap = t.budget - t.total;
  const gapPx = (Math.abs(gap) / t.scale) * width;
  const canLand = current && !over && !focused && t.end != null;
  const landed = landing ?? t.end;

  const hold = (e: PointerEvent<HTMLSpanElement>) => {
    if (t.end == null) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setReading(null);
    setLanding(t.end);
  };
  const pull = (e: PointerEvent<HTMLSpanElement>) => {
    if (landing == null) return;
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    let to = Math.max(t.total, Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * t.scale);
    // It catches on the budget.
    if (hasBudget && Math.abs(to - t.budget) / t.scale * box.width < 0.5625 * rem) to = t.budget;
    setLanding(to);
  };

  useKeys({
    '[': () => onMonth(stepped(m.month, -1, thisMonth)),
    ']': () => { if (!current) onMonth(stepped(m.month, 1, thisMonth)); },
    Escape: () => set(null),
  }, on);

  // The groups' tapes share one scale, so they can be read against each other.
  const groups = useMemo(() => m.rows.map((row) => ({ row, pace: groupPace(m, row), pieces: t.all.filter((d) => d.group === row.id) })), [m, t.all]);
  const groupScale = Math.max(1, ...groups.map((g) => Math.max(g.row.budget, g.row.spent, g.pace.headed ?? 0))) * 1.04;

  return (
    <Scene id="month" name={name} tone={hasBudget && left < 0 ? 'neg' : undefined}
      figure={<Rolling value={value} format={dollars} />} caption={caption}
      aside={focused
        ? <GroupFacts m={m} row={focused} onClear={() => set(null)} />
        : <MonthFacts m={m} landing={landing != null ? { end: landing, daily: Math.max(0, landing - t.total) / daysLeft } : undefined} />}>
      <Channel className="lt-ov-month">
        <Gutter title={name} label={today > 0 && !over ? `day ${today} of ${days}` : m.month.year}>
          <span className="lt-ov-steps">
            <button type="button" className="lt-ov-step" onClick={() => onMonth(stepped(m.month, -1, thisMonth))} aria-label="The month before" aria-keyshortcuts="[">
              <Icon name="chevron_left" /><Key>[</Key>
            </button>
            <button type="button" className="lt-ov-step" onClick={() => onMonth(stepped(m.month, 1, thisMonth))} disabled={current} aria-label="The month after" aria-keyshortcuts="]">
              <Key>]</Key><Icon name="chevron_right" />
            </button>
            {!current && <button type="button" className="lt-ov-step" onClick={() => onMonth(null)}>This month</button>}
          </span>
        </Gutter>
        <Line ref={line}>
          <Spans scale={t.scale} spans={spans} />
          <Tape size="hero" scale={t.scale} pieces={pieces} ahead={landed} limit={t.budget}
            hot={reading?.dep} labels live={landing != null} onRead={read} onPick={(id) => { const d = t.pieces.find((x) => x.id === id); if (d?.group) toggle(d.group); }}>
            {hasBudget && today > 0 && Math.abs(gap) > 0.5 && gapPx >= 7.5 * rem && landing == null && (
              <Callout scale={t.scale} from={t.total} to={t.budget} tone={gap < 0 ? 'neg' : undefined}>{dollars(Math.abs(gap))} {gap < 0 ? 'over' : over ? 'under' : 'left'}</Callout>
            )}
            {canLand && landed != null && (
              <span className={cx('lt-ov-land', landing != null && 'lt-ov-land--held')} style={{ left: `${(landed / t.scale) * 100}%` }}
                role="slider" tabIndex={-1} aria-label="Where the month ends" aria-valuemin={Math.round(t.total)} aria-valuemax={Math.round(t.scale)} aria-valuenow={Math.round(landed)}
                onPointerDown={hold} onPointerMove={pull} onPointerUp={() => setLanding(null)} onPointerCancel={() => setLanding(null)} />
            )}
          </Tape>
          <Ruler side="below" scale={t.scale} ticks={usual != null ? [{ at: usual, label: `usually ${dollars(usual)} by now`, on: true }] : []} />
          <Axis scale={t.scale} />
        </Line>
        <Values className="lt-values--facts">
          {hasBudget && <Fact label={focused ? 'Its budget' : 'Budget'}><strong>{dollars(t.budget)}</strong></Fact>}
          {landed != null && (
            <Fact label={landing != null ? 'Ending at' : 'Headed for'} tone={hasBudget ? (landed > t.budget + 0.5 ? 'warn' : 'pos') : undefined}>
              <strong>{dollars(landed)}</strong>
            </Fact>
          )}
          {!focused && m.fixed.total > 0.5 && <span className="tiny faint">Leaves out {dollars(m.fixed.total)} to {m.fixed.names.join(' and ')}</span>}
        </Values>

        <Gutter className="lt-ov-under" title="The plan" label={focused ? 'its budget' : 'take-home, assigned'} />
        <Tape size="line" scale={t.scale} pieces={planPieces} limit={focused ? undefined : plan.takeHome} labels hot={planHot} onHot={setPlanHot} />
        {focused
          ? <Values figure={dollars(focused.budget)} note="a month" />
          : plan.takeHome > 0
            ? <Values figure={dollars(Math.abs(plan.unassigned))} tone={plan.unassigned < -0.5 ? 'neg' : 'pos'} note={`${plan.unassigned >= 0 ? 'unassigned' : 'over-assigned'} of ${dollars(plan.takeHome)}`} />
            : <Values note="No income yet." />}
      </Channel>

      <Ledger spread aside={<><ReviewList data={real} /><Notes m={m} real={real} /></>}>
        <Row head name="Budget groups" values={<span>Spent</span>}><Axis scale={groupScale} /></Row>
        {groups.map(({ row, pace, pieces: own }) => (
          <GroupRow key={row.id} m={m} row={row} pace={pace} scale={groupScale} on={group === row.id} dim={!!focused && group !== row.id}
            hot={lit === row.id || hot?.group === row.id} rewound={rewound} onHot={(is) => setRowHot(is ? row.id : null)} onPick={() => toggle(row.id)}
            pieces={own} />
        ))}
      </Ledger>

      <Readout show={(reading != null || landing != null || planned != null) && on}>
        {planned && !reading && landing == null ? (
          <>
            <span className="lt-readout__line">
              <span className="lt-swatch" style={{ '--c': planned.color } as CSSProperties} />
              <strong>{planned.label}</strong>
              <span className="num">{dollars(planned.amount)}</span>
            </span>
            {plan.takeHome > 0 && <span className="tiny num">{share(planned.amount / plan.takeHome)} of take-home</span>}
          </>
        ) : landing != null ? (
          <>
            <span className="lt-readout__line"><strong>{dollars(landing)}</strong> by {dayLabel(days)}</span>
            <span className="tiny num">{dollars(Math.max(0, landing - t.total) / daysLeft)} a day</span>
          </>
        ) : hot ? (
          <>
            <span className="lt-readout__line">
              <span className="lt-swatch" style={{ '--c': hot.color } as CSSProperties} />
              <strong className="truncate">{hot.label}</strong>
              <span className="num">{money(hot.amount)}</span>
            </span>
            <span className="tiny">{[hot.detail, dayLabel(hot.day)].filter(Boolean).join(', ')}</span>
            <span className="tiny num">{dollars(t.byDay[reading!.day])} spent by then</span>
          </>
        ) : reading ? (
          <>
            <span className="lt-readout__line"><strong>{dayLabel(reading.day)}</strong></span>
            <span className="tiny num">Likely {dollars(t.coming![reading.day])} spent by then</span>
          </>
        ) : null}
      </Readout>
    </Scene>
  );
}

function MonthFacts({ m, landing }: { m: MonthModel; landing?: { end: number; daily: number } }) {
  const s = m.summary, p = m.pace;
  const daily = BudgetMath.dailyAllowance(s, m.today);
  const diff = p.projected != null ? p.projected - p.budgeted : undefined;
  const current = m.month.equals(m.today.monthKey);
  return (
    <div className="lt-facts">
      <Fact label={current ? 'Spent so far' : 'Spent'}><strong>{dollars(s.spent)}</strong> of {dollars(s.budgeted)}</Fact>
      {p.projected != null && diff != null && (
        <Fact label={p.usesHistory ? 'Headed for, as months usually go' : 'Headed for'} tone={diff > 0.5 ? 'warn' : 'pos'}>
          <strong>{dollars(p.projected)}</strong>, {dollars(Math.abs(diff))} {diff > 0.5 ? 'over' : 'under'}
        </Fact>
      )}
      {current && landing
        ? <Fact label={`A day, to end at ${dollars(landing.end)}`}><strong>{dollars(landing.daily)}</strong></Fact>
        : current && daily != null && <Fact label="A day can take"><strong>{dollars(daily)}</strong> and stay on budget</Fact>}
      <Fact label="Income arrived"><strong>{dollars(m.earned)}</strong> of {dollars(m.expectedIncome)}</Fact>
    </div>
  );
}

function GroupFacts({ m, row, onClear }: { m: MonthModel; row: CategoryMonth; onClear: () => void }) {
  const pace = useMemo(() => groupPace(m, row), [m, row]);
  const top = useMemo(() => {
    const by = new Map<string, number>();
    for (const t of m.transactions) {
      if (!m.data.isSpending(t) || m.data.group(t.categoryId)?.id !== row.id) continue;
      by.set(t.categoryId ?? '', (by.get(t.categoryId ?? '') ?? 0) + m.data.spending(t));
    }
    return [...by].sort((a, b) => b[1] - a[1]).slice(0, 2);
  }, [m, row.id]);
  return (
    <div className="lt-facts">
      <Fact label="Spent"><strong>{dollars(row.spent)}</strong>{row.budget > 0.5 ? ` of ${dollars(row.budget)}` : ', no budget set'}</Fact>
      {pace.usualNow != null && pace.headed != null && <Fact label="Usually by now"><strong>{dollars(pace.usualNow)}</strong> of {dollars(pace.usualEnd ?? 0)}</Fact>}
      {pace.headed != null && (
        <Fact label="Headed for" tone={row.budget > 0.5 ? (pace.headed > row.budget + 0.5 ? 'warn' : 'pos') : undefined}>
          <strong>{dollars(pace.headed)}</strong>{row.budget > 0.5 ? `, ${dollars(Math.abs(pace.headed - row.budget))} ${pace.headed > row.budget + 0.5 ? 'over' : 'under'}` : ''}
        </Fact>
      )}
      {top.map(([id, total]) => <Fact key={id} label={m.data.category(id)?.name ?? 'Unsorted'}><strong>{dollars(total)}</strong></Fact>)}
      <button type="button" className="btn btn--small" onClick={onClear}><Icon name="layers" />Every group<Key>esc</Key></button>
    </div>
  );
}

/**
 * A budget group: its purchases end to end, its budget as the mark, where it's headed as hatching. The
 * notch under the tape is where its budget expects it by today, going by when the group's spending usually
 * lands, or an even share of the month when there's no history to go by.
 */
function GroupRow({ m, row, pace, scale, pieces, on, dim, hot, rewound, onHot, onPick }: {
  m: MonthModel;
  row: CategoryMonth;
  pace: ReturnType<typeof groupPace>;
  scale: number;
  pieces: { id: string; amount: number; day: number }[];
  on: boolean;
  dim: boolean;
  hot: boolean;
  /** The day the month is rewound to, while the pointer reads the month's tape. */
  rewound: number | undefined;
  onHot: (on: boolean) => void;
  onPick: () => void;
}) {
  const f = m.pace.fraction;
  const budgeted = row.budget > 0.5;
  const over = budgeted && row.spent > row.budget + 0.5;
  const mid = f > 0 && f < 1;
  const color = catColor(row.category.color);
  const shown = useMemo<Piece[]>(() => pieces.map((d) => ({ id: d.id, amount: d.amount, color, off: rewound != null && d.day > rewound })), [pieces, color, rewound]);
  return (
    <Row name={row.category.name} dot={color} onClick={onPick} pressed={on} dim={dim} hot={hot} onHot={onHot}
      values={(
        <>
          <span><strong>{dollars(row.spent)}</strong> <span className={over ? 'neg' : 'muted'}>{!budgeted ? 'no budget' : over ? `${dollars(row.spent - row.budget)} over ${dollars(row.budget)}` : `of ${dollars(row.budget)}`}</span></span>
          {mid && pace.usualNow != null && <span className="tiny faint">usually {dollars(pace.usualNow)} by now</span>}
        </>
      )}>
      <Tape scale={scale} pieces={shown} limit={budgeted ? row.budget : undefined} ahead={pace.headed} due={budgeted && mid ? (pace.share ?? f) * row.budget : undefined}
        size="row" />
    </Row>
  );
}
