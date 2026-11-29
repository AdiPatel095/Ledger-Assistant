import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { useFocus } from '../../app/focus.ts';
import { groupPace, monthName } from '../../app/month.ts';
import { dollars, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Spans, Tape, useEnter, useKeys, useReel, useScene, Values, visit, type Piece, type Span } from '../kit.tsx';
import { groupSubs, shade, stepped, type GroupSubs, type SubTotal } from './model.ts';
import { Steps } from './Month.tsx';
import type { Shared } from './Spending.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;
const UNSORTED = '/';

/**
 * Where the month's money went, as one tape cut by subcategory: each budget group is a stretch, named above
 * it. A group that's opened takes the tape for itself, to its own scale against its own budget, and its row
 * opens into its subcategories, each set where it sits in the group. A subcategory cuts the month's list of
 * transactions to it and travels there.
 */
export function BreakdownScene({ s }: { s: Shared }) {
  const { m, setSub } = s;
  const { group, toggle, set } = useFocus();
  const { on } = useScene();
  const reel = useReel();
  const ledger = useRef<HTMLDivElement>(null);
  /** The piece the pointer is on: "group/subcategory". */
  const [hot, setHot] = useState<string | null>(null);
  /** The group whose row the pointer or the arrow keys are on. */
  const [at, setAt] = useState<string | null>(null);

  const groups = useMemo(() => groupSubs(m), [m]);
  const sum = m.summary;
  const name = monthName(m.month);
  const thisMonth = m.today.monthKey;
  const running = m.month.equals(thisMonth);
  const focused = group ? groups.find((g) => g.row.id === group) : undefined;
  const pace = useMemo(() => (focused ? groupPace(m, focused.row) : undefined), [m, focused]);

  // The tape: every group's subcategories end to end, or the open group's alone to its own scale.
  const t = useMemo(() => {
    const pieces: (Piece & { group: string })[] = [];
    const spans: Span[] = [];
    let total = 0;
    for (const g of focused ? [focused] : groups) {
      const from = total;
      g.subs.filter((x) => x.total > 0.005).forEach((x, j) => {
        pieces.push({ id: `${g.row.id}/${x.id}`, group: g.row.id, amount: x.total, color: shade(g.color, j), label: x.name, first: j === 0 });
        total += x.total;
      });
      if (total - from > 0.005) spans.push({ id: g.row.id, from, to: total, label: g.row.category.name });
    }
    if (!focused && sum.uncategorized > 0.005) {
      pieces.push({ id: UNSORTED, group: '', amount: sum.uncategorized, color: 'var(--ink-3)', label: 'No category', first: true });
      total += sum.uncategorized;
    }
    const budget = focused ? focused.row.budget : sum.budgeted;
    const headed = focused ? pace?.headed : m.pace.projected;
    const spent = focused ? focused.row.spent : sum.spent;
    const ahead = headed != null && headed > spent + 0.5 ? total + headed - spent : undefined;
    return { pieces, spans, total, budget, ahead, headed, scale: Math.max(1, budget, total, ahead ?? 0) * 1.05 };
  }, [groups, focused, pace, sum, m.pace.projected]);

  const pieces = useMemo(() => t.pieces.map((p) => ({ ...p, off: at != null && !hot && p.group !== at })), [t.pieces, at, hot]);
  const spans = useMemo(() => t.spans.map((x) => ({ ...x, on: x.id === focused?.row.id, read: x.id === at || (!!hot && hot.startsWith(`${x.id}/`)) })), [t.spans, focused, at, hot]);
  const most = Math.max(1, ...groups.map((g) => Math.max(g.row.budget, g.row.spent, groupPace(m, g.row).headed ?? 0))) * 1.04;

  const read = useMemo(() => {
    if (!hot || hot === UNSORTED) return undefined;
    const [gid, sid] = [hot.slice(0, hot.indexOf('/')), hot.slice(hot.indexOf('/') + 1)];
    const g = groups.find((x) => x.row.id === gid);
    const sub = g?.subs.find((x) => x.id === sid);
    return g && sub ? { g, sub } : undefined;
  }, [hot, groups]);

  const open = (id: string) => {
    setSub(null);
    toggle(id);
  };
  // A subcategory (or what has no category) cuts the month's transactions to it.
  const cutTo = (g: GroupSubs | undefined, sub: string) => {
    set(g ? g.row.id : null);
    setSub(sub);
    reel.go('month');
  };
  const pick = (id: string) => {
    if (id === UNSORTED) return cutTo(undefined, '');
    const gid = id.slice(0, id.indexOf('/'));
    if (focused) cutTo(focused, id.slice(id.indexOf('/') + 1));
    else open(gid);
  };

  const step = (by: 1 | -1) => {
    if (!groups.length) return;
    const i = at ? groups.findIndex((g) => g.row.id === at) : -1;
    const next = groups[Math.max(0, Math.min(groups.length - 1, i < 0 ? (by > 0 ? 0 : groups.length - 1) : i + by))].row.id;
    setAt(next);
    ledger.current?.querySelector(`.lt-sp-g-${CSS.escape(next)}`)?.scrollIntoView({ block: 'nearest' });
  };
  useKeys({
    '[': () => s.show(stepped(m.month, -1, thisMonth)),
    ']': () => { if (!running) s.show(stepped(m.month, 1, thisMonth)); },
    Escape: () => set(null),
    ArrowDown: () => step(1),
    ArrowUp: () => step(-1),
  }, on);
  useEnter(() => { if (at) open(at); }, on);
  // The opened group's rows are brought into view.
  useEffect(() => {
    if (focused && on) ledger.current?.querySelector(`.lt-sp-g-${CSS.escape(focused.row.id)}`)?.scrollIntoView({ block: 'nearest' });
  }, [focused?.row.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const spent = focused ? focused.row.spent : sum.spent;
  const left = t.budget - spent;
  const none = groups.length === 0 && sum.uncategorized < 0.005;

  return (
    <Scene id="breakdown" name="Where it went"
      figure={<Rolling value={read ? read.sub.total : hot === UNSORTED ? sum.uncategorized : spent} format={dollars} />}
      caption={read ? `${read.sub.name}, ${plural(read.sub.count, 'purchase')} in ${read.g.row.category.name}`
        : hot === UNSORTED ? `with no category yet in ${name}`
        : focused ? `spent on ${focused.row.category.name} in ${name}` : `spent in ${name}`}
      aside={(
        <div className="lt-facts">
          {t.budget > 0.5
            ? <Fact label={focused ? 'Its budget' : 'Budget'} tone={left < -0.5 ? 'neg' : undefined}><strong>{dollars(t.budget)}</strong>, {dollars(Math.abs(left))} {left < -0.5 ? 'over' : running ? 'left' : 'under'}</Fact>
            : <Fact label="Budget">none set</Fact>}
          {t.headed != null && <Fact label="Headed for" tone={t.budget > 0.5 ? (t.headed > t.budget + 0.5 ? 'warn' : 'pos') : undefined}><strong>{dollars(t.headed)}</strong></Fact>}
          {focused && pace?.usualNow != null && <Fact label="Usually by now"><strong>{dollars(pace.usualNow)}</strong> of {dollars(pace.usualEnd ?? 0)}</Fact>}
          {focused && <button type="button" className="btn btn--small" onClick={() => set(null)}><Icon name="layers" />Every group<Key>esc</Key></button>}
        </div>
      )}>
      <Channel className="lt-sp-where">
        <Gutter title={focused ? focused.row.category.name : 'Groups'} label={focused ? 'by subcategory' : `${name}, by subcategory`}><Steps s={s} /></Gutter>
        <Line>
          <Spans scale={t.scale} spans={spans} onPick={open} onHot={(id) => setAt(id)} />
          <Tape scale={t.scale} pieces={pieces} limit={t.budget} ahead={t.ahead} labels={focused ? true : 'name'} hot={hot} onHot={setHot} onPick={pick}
            style={{ '--tape-h': '6rem' } as CSSProperties} />
          <Axis scale={t.scale} />
        </Line>
        <Values figure={dollars(spent)} note={t.budget > 0.5 ? `of ${dollars(t.budget)}` : 'no budget'} tone={left < -0.5 && t.budget > 0.5 ? 'neg' : undefined} />
      </Channel>

      <Ledger className="lt-sp-groups">
        {none ? (
          <p className="empty lt-sp-none">
            No budget or spending in {name} yet.
            <button type="button" className="btn btn--small" onClick={() => visit('budget')}>Open Budget</button>
          </p>
        ) : (
          <div ref={ledger} className="lt-sp-groups__rows" onPointerLeave={() => { setAt(null); setHot(null); }}>
            <Row head name="Budget groups" values={<span>Spent</span>}><Axis scale={most} /></Row>
            {groups.map((g) => {
              const { row } = g;
              const isOpen = focused?.row.id === row.id;
              const budgeted = row.budget > 0.5;
              const out = budgeted && row.spent > row.budget + 0.5;
              const gp = groupPace(m, row);
              let offset = 0;
              return (
                <Fragment key={row.id}>
                  <Row className={`lt-sp-g-${row.id}`} name={row.category.name} dot={g.color} onClick={() => open(row.id)} pressed={isOpen} dim={!!focused && !isOpen} hot={at === row.id} onHot={(is) => { if (is) setAt(row.id); }}
                    sub={g.subs.length ? plural(g.subs.length, 'subcategory', 'subcategories') : undefined}
                    values={<span><strong>{dollars(row.spent)}</strong> <span className={out ? 'neg' : 'muted'}>{!budgeted ? 'no budget' : out ? `${dollars(row.spent - row.budget)} over ${dollars(row.budget)}` : `of ${dollars(row.budget)}`}</span></span>}>
                    <Tape scale={most} limit={budgeted ? row.budget : undefined} ahead={gp.headed} hot={hot} onHot={setHot} onPick={(id) => cutTo(g, id.slice(id.indexOf('/') + 1))}
                      pieces={g.subs.filter((x) => x.total > 0.005).map((x, j) => ({ id: `${row.id}/${x.id}`, amount: x.total, color: shade(g.color, j) }))}
                      style={{ '--tape-h': '1.75rem' } as CSSProperties} />
                  </Row>
                  {isOpen && g.subs.map((x, j) => {
                    const from = offset;
                    offset += Math.max(0, x.total);
                    return <SubRow key={x.id} sub={x} color={shade(g.color, j)} from={from} scale={most} of={row.spent} index={j} hot={hot === `${row.id}/${x.id}`}
                      onHot={(is) => setHot(is ? `${row.id}/${x.id}` : null)} onPick={() => cutTo(g, x.id)} />;
                  })}
                </Fragment>
              );
            })}
            {sum.uncategorized > 0.005 && (
              <Row name="No category yet" dot="var(--ink-3)" onClick={() => cutTo(undefined, '')} hot={hot === UNSORTED} onHot={(is) => setHot(is ? UNSORTED : null)} values={<strong>{dollars(sum.uncategorized)}</strong>}>
                <Tape scale={most} pieces={[{ id: UNSORTED, amount: sum.uncategorized, color: 'var(--ink-3)' }]} style={{ '--tape-h': '1.75rem' } as CSSProperties} />
              </Row>
            )}
            <Row name="Total" className="lt-sp-total"
              values={(
                <>
                  <span><strong>{dollars(sum.spent)}</strong> <span className="muted">of {dollars(sum.budgeted)}</span></span>
                  <span className={cx('tiny', sum.left < -0.5 ? 'neg' : 'muted')}>{dollars(Math.abs(sum.left))} {sum.left < -0.5 ? 'over' : m.month.isBefore(thisMonth) ? 'under' : 'left'}</span>
                </>
              )} />
          </div>
        )}
      </Ledger>

      <Readout show={on && !!read}>
        {read && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': read.g.color } as CSSProperties} /><strong>{read.sub.name}</strong><span className="num">{dollars(read.sub.total)}</span></span>
            <span className="tiny num">{plural(read.sub.count, 'purchase')}{read.g.row.spent > 0.5 ? `, ${share(Math.max(0, read.sub.total) / read.g.row.spent)} of ${read.g.row.category.name}` : ''}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** A subcategory of the open group: its piece sits where it sits in the group's tape, in the row above. */
function SubRow({ sub, color, from, scale, of, index, hot, onHot, onPick }: {
  sub: SubTotal;
  color: string;
  from: number;
  scale: number;
  /** What the whole group spent. */
  of: number;
  index: number;
  hot: boolean;
  onHot: (on: boolean) => void;
  onPick: () => void;
}) {
  return (
    <Row name={sub.name} className="lt-sp-sub" onClick={onPick} hot={hot} onHot={onHot}
      values={<span><strong className={cx(sub.total < -0.005 && 'pos')}>{dollars(sub.total)}</strong> <span className="muted">{of > 0.5 && sub.total > 0 ? share(sub.total / of) : ''}</span></span>}
      sub={plural(sub.count, 'purchase')}>
      <span className="lt-sp-sub__line" style={{ '--i': index } as CSSProperties}>
        {sub.total > 0.005 && <span className="lt-sp-sub__piece" style={{ left: pct(from / scale), width: pct(sub.total / scale), '--c': color } as CSSProperties} />}
      </span>
    </Row>
  );
}
