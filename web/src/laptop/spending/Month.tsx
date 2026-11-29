import { AnimatePresence, motion } from '@ledger/motion';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { catColor, monthName, relativeDate, shortDate } from '../../app/month.ts';
import type { Editing } from '../../app/spending/TransactionEditor.tsx';
import { BudgetMath } from '../../core/index.ts';
import { dollars, money, plural, share } from '../../ui/format.ts';
import { Badge, cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Callout, Channel, Fact, Gutter, Key, Ledger, Readout, Scene, Spans, Tabs, Tape, useEnter, useKeys, useScene, Values, visit, type Piece, type Span } from '../kit.tsx';
import { byDate, dayAt, entries, isCut, keeps, monthTape, side, stepped, stretch, type Cut, type Entry, type Show } from './model.ts';
import type { Shared } from './Spending.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;
const SHOWS: { value: Show; label: string }[] = [{ value: 'all', label: 'All' }, { value: 'out', label: 'Spending' }, { value: 'in', label: 'Income' }, { value: 'off', label: 'Left out' }];
const slide = { layout: { type: 'spring' as const, stiffness: 520, damping: 44 }, x: { type: 'spring' as const, stiffness: 420, damping: 36 }, opacity: { duration: 0.22 } };

/**
 * The month as one tape, and under it the month's transactions as that tape opened out: each row's piece
 * sits where the purchase sits on the tape, so the list steps across the month as it goes down.
 *
 * The cut: a stretch dragged along the tape (or a day pressed above it) cuts the list to those days; a
 * purchase pressed on the tape cuts it to that purchase's budget group; the search and the tabs cut it
 * further. Rows that are cut away leave by the side of the tape they sit on, and come back from it.
 */
export function MonthScene({ s }: { s: Shared }) {
  const { m, real, days, setDays, sub, setSub, edit } = s;
  const { group, toggle, set } = useFocus();
  const { on } = useScene();
  const rem = useRem();
  const [line, { width }] = useSize<HTMLDivElement>();
  const [words, setWords] = useState('');
  const [show, setShow] = useState<Show>('all');
  /** The purchase the pointer is on, on the tape or in the list. */
  const [hot, setHot] = useState<{ id: string; tape: boolean } | null>(null);
  /** The stretch being cut, while the pointer is held along the tape. */
  const [pull, setPull] = useState<[number, number] | null>(null);
  /** The row the arrow keys are on. */
  const [at, setAt] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const windowMark = useRef<HTMLSpanElement>(null);

  const tape = useMemo(() => monthTape(m), [m]);
  const all = useMemo(() => entries(m, real, tape), [m, real, tape]);
  const thisMonth = m.today.monthKey;
  const current = m.month.equals(thisMonth);
  const over = tape.last >= tape.days;
  const name = monthName(m.month);
  const focused = group ? m.rows.find((r) => r.id === group) : undefined;
  const dayLabel = (d: number) => shortDate(m.month.first.adding({ days: d - 1 }));

  const cut = useMemo<Cut>(() => ({ days, group: focused?.id ?? null, sub, words, show }), [days, focused?.id, sub, words, show]);
  const cutting = isCut(cut);
  // The cut the rows now on screen were last held to: the ones coming back come from the side they left by.
  const before = useRef<Cut | null>(null);
  const was = before.current;
  useEffect(() => { before.current = cut; }, [cut]);

  const kept = useMemo(() => {
    const live = new Set(m.data.categories.filter((c) => !c.archived).map((c) => c.id));
    return (show === 'off' ? all.leftOut : all.counted).filter((e) => keeps(cut, e, m, real, live));
  }, [all, cut, m, real, show]);
  const groups = useMemo(() => byDate(kept, m), [kept, m]);

  // The tape: purchases outside the cut (or outside the stretch being pulled) stand back.
  const held = pull ?? days;
  const pieces = useMemo<Piece[]>(() => {
    const ids = !pull && cutting ? new Set(kept.map((e) => e.t.id)) : undefined;
    return tape.pieces.map((d) => ({ id: d.id, amount: d.amount, color: d.color, label: d.label, off: pull ? d.day < pull[0] || d.day > pull[1] : ids ? !ids.has(d.id) : false }));
  }, [tape, kept, cutting, pull]);

  const read = hot ? all.counted.find((e) => e.t.id === hot.id) : undefined;
  const spans = useMemo<Span[]>(() => {
    const out: Span[] = [];
    for (let d = 1; d <= tape.days; d++) {
      const past = d <= tape.last;
      if (!past && !tape.coming) break;
      const from = past ? tape.byDay[d - 1] : tape.coming![d - 1], to = past ? tape.byDay[d] : tape.coming![d];
      const today = current && d === tape.last;
      if (to - from < 0.005 && !today) continue;
      out.push({ id: String(d), from, to, label: today ? dayLabel(d) : String(d), edge: today, ahead: !past, read: read?.day === d, on: held ? d >= held[0] && d <= held[1] : today });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tape, current, held, read?.day, m.month.key]);

  // The figure: what's left of the month; what the cut comes to; or the purchase the pointer is on.
  const total = show === 'in' ? kept.reduce((n, e) => n + m.data.income(e.t), 0) : show === 'off' ? kept.reduce((n, e) => n + e.t.amount, 0) : kept.reduce((n, e) => n + m.data.spending(e.t), 0);
  const hasBudget = tape.budget > 0.5;
  const left = tape.budget - m.summary.spent;
  const pulled = pull ? tape.byDay[pull[1]] - tape.byDay[pull[0] - 1] : 0;
  const what = sub === '' ? undefined : (sub ? real.category(sub)?.name : undefined) ?? focused?.category.name;
  const value = pull ? pulled : read && hot?.tape ? read.amount : cutting ? total : hasBudget ? Math.abs(left) : m.summary.spent;
  const caption = pull ? `spent ${stretch(m.month, pull)}`
    : read && hot?.tape ? `${read.t.payee || read.seen.what}, ${dayLabel(read.day)}`
    : cutting ? `${show === 'in' ? 'arrived' : show === 'off' ? 'left out' : 'spent'}${what ? ` on ${what}` : sub === '' ? ' with no category' : ''}${days ? `${what ? ',' : ''} ${stretch(m.month, days)}` : ` in ${name}`}${words.trim() ? `, matching “${words.trim()}”` : ''}`
    : !hasBudget ? `spent in ${name}` : left < 0 ? `over budget in ${name}` : over ? `under budget in ${name}` : `left to spend in ${name}`;

  // Holding the pointer along the tape cuts a stretch of days; a press that doesn't move picks a purchase.
  const press = useRef<{ x: number; day: number; moved: boolean } | null>(null);
  const cutAt = useRef(0);
  const amountAt = (x: number) => {
    const box = line.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - box.left) / Math.max(1, box.width))) * tape.scale;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !(e.target as Element).closest('.lt-tape')) return;
    press.current = { x: e.clientX, day: dayAt(tape, amountAt(e.clientX)), moved: false };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || (!p.moved && Math.abs(e.clientX - p.x) < 5)) return;
    if (!p.moved) {
      p.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setHot(null);
    }
    const day = dayAt(tape, amountAt(e.clientX));
    setPull((was) => { const next: [number, number] = [Math.min(p.day, day), Math.max(p.day, day)]; return was && was[0] === next[0] && was[1] === next[1] ? was : next; });
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (!p?.moved) return;
    const day = dayAt(tape, amountAt(e.clientX));
    cutAt.current = performance.now();
    setDays([Math.min(p.day, day), Math.max(p.day, day)]);
    setPull(null);
  };
  const pick = (id: string) => {
    if (performance.now() - cutAt.current < 250) return;
    const d = tape.pieces.find((x) => x.id === id);
    if (!d?.group) return;
    setSub(null);
    toggle(d.group);
  };
  const pickDay = (id: string) => {
    const d = Number(id);
    if (d > tape.last) return;
    setDays(days && days[0] === d && days[1] === d ? null : [d, d]);
  };

  const whole = useCallback(() => {
    setDays(null);
    setSub(null);
    set(null);
    setWords('');
    setShow('all');
  }, [setDays, setSub, set]);
  const date = current ? undefined : m.month.last;
  const order = useMemo(() => kept.map((e) => e.t.id), [kept]);
  const step = (by: 1 | -1) => {
    if (!order.length) return;
    const i = at ? order.indexOf(at) : -1;
    const next = order[Math.max(0, Math.min(order.length - 1, i < 0 ? (by > 0 ? 0 : order.length - 1) : i + by))];
    setAt(next);
    // The keys take over from a row that was pressed: Enter opens the one they're on.
    if (document.activeElement instanceof HTMLElement && scroller.current?.contains(document.activeElement)) document.activeElement.blur();
    scroller.current?.querySelector(`[data-id="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  useKeys({
    '[': () => s.show(stepped(m.month, -1, thisMonth)),
    ']': () => { if (!current) s.show(stepped(m.month, 1, thisMonth)); },
    Escape: () => { if (cutting) whole(); else setAt(null); },
    f: () => search.current?.focus(),
    F: () => search.current?.focus(),
    n: () => edit({ add: 'expense', date }),
    N: () => edit({ add: 'expense', date }),
    ArrowDown: () => step(1),
    ArrowUp: () => step(-1),
  }, on);
  useEnter(() => {
    const e = at ? kept.find((x) => x.t.id === at) : undefined;
    if (e) edit({ transaction: e.t });
  }, on);
  useEffect(() => setAt(null), [m.month.key]);

  // The stretch of the tape the rows now in the window cover, marked under it as the list scrolls.
  const mark = useCallback(() => {
    const box = scroller.current, el = windowMark.current;
    if (!box || !el) return;
    const top = box.scrollTop, bottom = top + box.clientHeight;
    let lo = Infinity, hi = -Infinity;
    if (box.scrollHeight > box.clientHeight + 1) {
      for (const row of box.querySelectorAll<HTMLElement>('[data-from]')) {
        if (row.offsetTop + row.offsetHeight <= top + 2 * rem || row.offsetTop >= bottom) continue;
        lo = Math.min(lo, Number(row.dataset.from));
        hi = Math.max(hi, Number(row.dataset.to));
      }
    }
    el.style.opacity = lo < hi ? '1' : '0';
    if (lo < hi) {
      el.style.left = pct(lo / tape.scale);
      el.style.width = pct((hi - lo) / tape.scale);
    }
  }, [tape.scale, rem]);
  const frame = useRef(0);
  const scrolled = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(mark);
  };
  useLayoutEffect(mark, [mark, groups]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const gap = tape.budget - tape.total;
  const gapPx = (Math.abs(gap) / tape.scale) * width;
  const review = useMemo(() => real.transactions.reduce((n, t) => n + (t.needsReview ? 1 : 0), 0), [real]);
  const listed = show === 'off' ? all.leftOut.length : all.counted.length;
  let index = 0;

  return (
    <Scene id="month" name={name} className="lt-sp-month" tone={!cutting && !pull && !(read && hot?.tape) && hasBudget && left < 0 ? 'neg' : undefined}
      figure={<Rolling value={value} format={dollars} />} caption={caption}
      aside={(
        <div className="lt-facts">
          {cutting ? <CutFacts kept={kept} total={total} s={s} show={show} /> : <MonthFacts s={s} />}
          <span className="lt-sp-acts">
            <button type="button" className="btn btn--small btn--primary" onClick={() => edit({ add: 'expense', date })} aria-keyshortcuts="N"><Icon name="add" />Add a purchase<Key>N</Key></button>
            <button type="button" className="btn btn--small" onClick={() => edit({ add: 'income', date })}>Add income</button>
          </span>
        </div>
      )}>
      <Channel className="lt-sp-tape">
        <Gutter title={name} label={tape.last > 0 && !over ? `day ${tape.last} of ${tape.days}` : m.month.year}>
          <Steps s={s} />
        </Gutter>
        <div ref={line} className={cx('lt-line', pull && 'lt-sp-pulling')} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { press.current = null; setPull(null); }}>
          <Spans scale={tape.scale} spans={spans} onPick={pickDay} />
          <Tape scale={tape.scale} pieces={pieces} ahead={tape.end} limit={tape.budget} due={!over && tape.last > 0 ? tape.expected?.[tape.last] : undefined}
            hot={hot?.id} labels onHot={(id) => { if (!press.current?.moved) setHot(id ? { id, tape: true } : null); }} onPick={pick}
            style={{ '--tape-h': '6rem' } as CSSProperties}>
            {hasBudget && tape.last > 0 && Math.abs(gap) > 0.5 && gapPx >= 6.25 * rem && !held && (
              <Callout scale={tape.scale} from={tape.total} to={tape.budget} tone={gap < 0 ? 'neg' : undefined}>{dollars(Math.abs(gap))} {gap < 0 ? 'over' : over ? 'under' : 'left'}</Callout>
            )}
            {held && (
              <span className={cx('lt-sp-kept', pull && 'lt-sp-kept--live')} style={{ left: pct(tape.byDay[held[0] - 1] / tape.scale), width: pct((tape.byDay[held[1]] - tape.byDay[held[0] - 1]) / tape.scale) }} />
            )}
            <span ref={windowMark} className="lt-sp-window" />
          </Tape>
          <Axis scale={tape.scale} />
        </div>
        <Values className="lt-values--facts">
          {hasBudget && <Fact label="Budget"><strong>{dollars(tape.budget)}</strong></Fact>}
          {tape.end != null && <Fact label="Headed for" tone={hasBudget ? (tape.end > tape.budget + 0.5 ? 'warn' : 'pos') : undefined}><strong>{dollars(tape.end)}</strong></Fact>}
          {m.fixed.total > 0.5 && <span className="tiny faint">Leaves out {dollars(m.fixed.total)} to {m.fixed.names.join(' and ')}</span>}
        </Values>
      </Channel>

      <Ledger className="lt-sp-ledger">
        <div className="lt-row lt-row--head label lt-sp-tools">
          <span className="lt-gutter lt-sp-tools__name">Transactions <span className="num">{kept.length === listed ? listed : `${kept.length} of ${listed}`}</span></span>
          <span className="lt-sp-tools__line">
            <label className="lt-sp-search">
              <Icon name="search" />
              <input ref={search} type="search" value={words} placeholder={`Search ${name}`} aria-label={`Search ${name}'s transactions`} aria-keyshortcuts="F"
                onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setWords(''); e.currentTarget.blur(); } }} />
              <Key>F</Key>
            </label>
            <Tabs label="Which transactions" value={show} options={SHOWS} onChange={setShow} />
            {days && <button type="button" className="lt-sp-chip" onClick={() => setDays(null)}><span className="truncate">{stretch(m.month, days)}</span><Icon name="close" /></button>}
            {focused && (
              <button type="button" className="lt-sp-chip lt-sp-chip--group" style={{ '--c': catColor(focused.category.color) } as CSSProperties} onClick={() => set(null)}>
                <span className="truncate">{focused.category.name}</span><Icon name="close" />
              </button>
            )}
            {sub !== null && <button type="button" className="lt-sp-chip" onClick={() => setSub(null)}><span className="truncate">{sub === '' ? 'No category' : real.category(sub)?.name}</span><Icon name="close" /></button>}
            {cutting && <button type="button" className="lt-sp-step" onClick={whole}>All of {name}<Key>esc</Key></button>}
            <span className="spacer" />
            {review > 0 && <button type="button" className="lt-sp-review" onClick={() => visit('review')}><Icon name="checklist" />{review} to review</button>}
          </span>
          <span className="lt-values">Amount</span>
        </div>
        <motion.div key={m.month.key} ref={scroller} layoutScroll className="lt-sp-scroll" onScroll={scrolled}>
          {kept.length === 0 ? (
            <p className="empty lt-sp-none">
              {words.trim() ? `Nothing in ${name} matches “${words.trim()}”.`
                : show === 'off' ? `Nothing is left out of ${name}.`
                : days ? `Nothing ${stretch(m.month, days)}.`
                : focused ? `Nothing in ${what ?? focused.category.name} here.`
                : sub === '' ? 'Every purchase has a category.'
                : show === 'in' ? `No income has arrived in ${name} yet.`
                : `Nothing in ${name} yet.`}
              {cutting && <button type="button" className="btn btn--small" onClick={whole}>Show all of {name}</button>}
            </p>
          ) : (
            <AnimatePresence mode="popLayout" initial={false} custom={cut} onExitComplete={mark}>
              {groups.flatMap((g) => [
                <motion.div key={g.key} layout="position" className="lt-row lt-sp-day"
                  variants={{ out: (c: Cut | null) => ({ opacity: 0, x: side(c, g.day) * 6 * rem, transition: { duration: 0.2 } }) }}
                  initial={{ opacity: 0, x: side(was, g.day) * 6 * rem }} animate={{ opacity: 1, x: 0 }} exit="out" transition={slide}>
                  <span className="lt-gutter title">{relativeDate(g.date, m.today)}</span>
                  <span className="lt-row__line"><span className="lt-sp-day__run" style={{ left: pct(tape.byDay[g.day - 1] / tape.scale), width: pct((tape.byDay[g.day] - tape.byDay[g.day - 1]) / tape.scale) }} /></span>
                  <span className={cx('lt-values num small', g.net > 0.005 ? 'pos' : 'muted')}>{show === 'off' ? '' : `${g.net > 0.005 ? '+' : g.net < -0.005 ? '−' : ''}${money(Math.abs(g.net))}`}</span>
                </motion.div>,
                ...g.items.map((e) => (
                  <TxRow key={e.t.id} e={e} scale={tape.scale} index={index++} from={side(was, e.day) * 6 * rem} far={6 * rem}
                    hot={hot?.id === e.t.id} at={at === e.t.id} onEdit={edit} onHot={setHot} />
                )),
              ])}
            </AnimatePresence>
          )}
        </motion.div>
      </Ledger>

      <Readout show={on && (!!pull || (!!read && !!hot?.tape))}>
        {pull ? (
          <>
            <span className="lt-readout__line"><strong>{stretch(m.month, pull)}</strong><span className="num">{dollars(pulled)}</span></span>
            <span className="tiny num">{plural(tape.pieces.filter((d) => d.day >= pull[0] && d.day <= pull[1]).length, 'purchase')}</span>
          </>
        ) : read ? (
          <>
            <span className="lt-readout__line">
              <span className="lt-swatch" style={{ '--c': read.seen.color } as CSSProperties} />
              <strong className="truncate">{read.t.payee || 'Purchase'}</strong>
              <span className="num">{money(read.amount)}</span>
            </span>
            <span className="tiny">{read.seen.what}, {dayLabel(read.day)}</span>
            {read.share && <span className="tiny num">{share(read.share.part)} of {read.share.name}{read.share.budget > 0.5 ? `’s ${dollars(read.share.budget)}` : ''}</span>}
          </>
        ) : null}
      </Readout>
    </Scene>
  );
}

/** The month's name is stepped with the bracket keys, in every scene that follows the month. */
export function Steps({ s }: { s: Shared }) {
  const { m } = s;
  const thisMonth = m.today.monthKey;
  const current = m.month.equals(thisMonth);
  return (
    <span className="lt-sp-steps">
      <button type="button" className="lt-sp-step" onClick={() => s.show(stepped(m.month, -1, thisMonth))} aria-label="The month before" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
      <button type="button" className="lt-sp-step" onClick={() => s.show(stepped(m.month, 1, thisMonth))} disabled={current} aria-label="The month after" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
      {!current && <button type="button" className="lt-sp-step" onClick={() => s.show(thisMonth)}>This month</button>}
    </span>
  );
}

function MonthFacts({ s }: { s: Shared }) {
  const { m } = s;
  const sum = m.summary, p = m.pace;
  const daily = BudgetMath.dailyAllowance(sum, m.today);
  const diff = p.projected != null ? p.projected - p.budgeted : undefined;
  const current = m.month.equals(m.today.monthKey);
  return (
    <>
      <Fact label={current ? 'Spent so far' : 'Spent'}><strong>{dollars(sum.spent)}</strong> of {dollars(sum.budgeted)}</Fact>
      {p.projected != null && diff != null && (
        <Fact label={p.usesHistory ? 'Headed for, as months usually go' : 'Headed for'} tone={diff > 0.5 ? 'warn' : 'pos'}>
          <strong>{dollars(p.projected)}</strong>, {dollars(Math.abs(diff))} {diff > 0.5 ? 'over' : 'under'}
        </Fact>
      )}
      {current && daily != null && <Fact label="A day can take"><strong>{dollars(daily)}</strong></Fact>}
    </>
  );
}

/** What the cut holds: how many, the largest, and its share of the month. */
function CutFacts({ kept, total, s, show }: { kept: Entry[]; total: number; s: Shared; show: Show }) {
  // The largest of what the figure adds up: a purchase, a deposit, or something left out.
  const size = (e: Entry) => (show === 'in' ? s.m.data.income(e.t) : show === 'off' ? e.t.amount : s.m.data.spending(e.t));
  const most = kept.reduce<Entry | undefined>((best, e) => (size(e) > 0.005 && (!best || size(e) > size(best)) ? e : best), undefined);
  const of = show === 'in' ? s.m.earned : s.m.summary.spent;
  return (
    <>
      <Fact label="In the cut"><strong>{kept.length}</strong> {kept.length === 1 ? 'transaction' : 'transactions'}</Fact>
      {most && <Fact label="Largest"><strong>{dollars(size(most))}</strong> <span className="lt-sp-fit truncate">{most.t.payee || most.seen.what}</span></Fact>}
      {show !== 'off' && of > 0.5 && <Fact label={show === 'in' ? 'Of what arrived' : 'Of the month'}><strong>{share(Math.max(0, total) / of)}</strong></Fact>}
    </>
  );
}

/**
 * One transaction. Its piece is the purchase where it sits on the month's tape, straight under it; money in
 * and what the month leaves out are set where the month's spending stood that day.
 */
const TxRow = memo(function TxRow({ e, scale, index, from, far, hot, at, onEdit, onHot, ref }: {
  e: Entry;
  scale: number;
  index: number;
  /** Where it comes in from when a cut lets it back, in px. */
  from: number;
  far: number;
  hot: boolean;
  at: boolean;
  onEdit: (editing: Editing) => void;
  onHot: (hot: { id: string; tape: boolean } | null) => void;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const { t, seen } = e;
  const credited = t.creditAmount ?? 0;
  const off = e.kind === 'off' || t.excluded === true;
  return (
    <motion.button ref={ref} type="button" layout="position" data-id={t.id} data-from={e.kind === 'spend' ? e.from : undefined} data-to={e.kind === 'spend' ? e.from + e.amount : undefined}
      className={cx('lt-row lt-sp-tx', off && 'lt-sp-tx--off', hot && 'lt-row--hot', at && 'lt-row--on')} style={{ '--c': seen.color } as CSSProperties}
      variants={{ out: (c: Cut | null) => ({ opacity: 0, x: side(c, e.day) * far, transition: { duration: 0.24, ease: [0.4, 0, 0.9, 0.5] } }) }}
      initial={{ opacity: 0, x: from }} animate={{ opacity: 1, x: 0 }} exit="out" transition={slide}
      onClick={() => onEdit({ transaction: t })} onPointerEnter={() => onHot({ id: t.id, tape: false })} onPointerLeave={() => onHot(null)}>
      <span className="lt-row__name lt-gutter">
        <Badge icon={seen.icon} tone={seen.color} solid size="1.75rem" />
        <span className="lt-row__text">
          <span className="lt-row__title truncate">{t.payee || seen.group?.name || 'Transaction'}</span>
          <span className="lt-row__sub tiny muted truncate">{seen.what}</span>
        </span>
      </span>
      <span className="lt-row__line lt-sp-tx__line" aria-hidden="true" style={{ '--i': Math.min(index, 16) } as CSSProperties}>
        <span className="lt-sp-tx__before" style={{ width: pct(e.from / scale) }} />
        <span className={cx('lt-sp-tx__piece', `lt-sp-tx__piece--${e.kind}`)} style={{ left: pct(e.from / scale), width: pct(e.amount / scale) }} />
      </span>
      <span className="lt-row__values lt-values num">
        <span className={cx('lt-sp-tx__amount', (seen.moneyIn || seen.refund) && !off && 'pos')}>{t.kind === 'income' ? '+' : ''}{money(t.amount)}</span>
        {(credited > 0.005 || t.needsReview || t.pending === true) && (
          <span className="tiny muted">
            {[credited > 0.005 ? `${money(credited)} credited` : '', t.pending === true ? 'pending' : ''].filter(Boolean).join(', ')}
            {t.needsReview && <span className="warn">{credited > 0.005 || t.pending === true ? ', ' : ''}to review</span>}
          </span>
        )}
      </span>
    </motion.button>
  );
});
