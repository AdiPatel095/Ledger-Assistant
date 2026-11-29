import { AnimatePresence, motion, useReducedMotion } from '@ledger/motion';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { catColor, relativeDate } from '../../app/month.ts';
import { sign } from '../../app/spending/describe.ts';
import type { ReviewGroup } from '../../core/index.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon, Pill, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Key, Ledger, Line, Readout, Scene, Tape, useEnter, useKeys, useReel, useScene, visit, type Piece, openChoice } from '../kit.tsx';
import { flightsBetween, placesOf, span, starts, waitingBlocks, type Block, type Flight, type Places } from './model.ts';
import { Category, Sure, TableRow } from './parts.tsx';
import type { Sitting } from './Review.tsx';

const whole = (n: number): string => String(Math.round(n));
const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;

/**
 * The queue. In the channel, every merchant waiting is a hatched piece of one tape (a suggestion hasn't
 * happened yet) over the solid tape of what's been filed this sitting, on one scale that holds for the
 * sitting. Clearing the line: a merchant that's confirmed drops from the one to the other and the line closes
 * up behind it; a piece can also be taken by hand and pulled down. Undo sends the last one back up.
 *
 * Under it the queue as a table, worked from the keyboard, with the merchant the keys are on opened beside it.
 */
export function QueueScene({ r }: { r: Sitting }) {
  const { on } = useScene();
  const reel = useReel();
  const still = useReducedMotion();
  const list = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [flights, setFlights] = useState<(Flight & { y0?: number })[]>([]);
  /** A piece taken off the queue's tape by hand, and how far down it has been pulled, in px. */
  const [held, setHeld] = useState<{ id: string; dy: number } | null>(null);

  const done = r.groups.length === 0;
  const waiting = useMemo(() => waitingBlocks(r.groups, r.current), [r.groups, r.current]);
  // The lower tape: what's been filed this sitting; with nothing waiting and nothing filed, the last 30 days.
  const lately = done && !r.filed.count;
  const record = lately ? r.recent : r.filed;
  const scale = Math.max(1, r.reference, r.waiting, record.total) * 1.04;
  const from = useMemo(() => starts(waiting), [waiting]);

  // A transaction that changes tape (filed, or undone) flies between them as one piece.
  const places = useMemo(() => placesOf(waiting, r.filed.blocks), [waiting, r.filed.blocks]);
  const last = useRef<{ places: Places; scale: number } | null>(null);
  const serial = useRef(0);
  const dropped = useRef<{ piece: string; y: number } | null>(null);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { places, scale };
    const drop = dropped.current;
    dropped.current = null;
    if (!before || still || !on) return;
    const next = flightsBetween(before.places, before.scale, places, scale, ++serial.current).slice(0, 30)
      .map((f) => (drop && f.key.includes(`:${drop.piece}>`) ? { ...f, y0: drop.y } : f));
    if (next.length) setFlights((f) => [...f, ...next]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [places]);
  const landing = useMemo(() => new Set(flights.map((f) => f.lands)), [flights]);
  const land = (key: string) => setFlights((f) => f.filter((x) => x.key !== key));

  const selected = r.selected;
  const wPieces = useMemo<Piece[]>(() => waiting.map((b) => ({ id: b.id, amount: b.total, color: b.color ?? 'var(--ink-3)', label: b.merchant, kind: 'hatch', off: landing.has(b.id) || held?.id === b.id })), [waiting, landing, held?.id]);
  const fPieces = useMemo<Piece[]>(() => record.blocks.map((b) => ({ id: b.id, amount: b.total, color: b.color ?? 'var(--ink-3)', label: b.merchant, off: landing.has(b.id) })), [record.blocks, landing]);
  const read = hot ? waiting.find((b) => b.id === hot) ?? record.blocks.find((b) => b.id === hot) : undefined;
  const most = Math.max(1, ...r.shown.map((g) => g.total)) * 1.04;

  // Taking a piece by hand: pulled down far enough and let go, its merchant is confirmed.
  const press = useRef<{ id: string; x: number; y: number; moved: boolean; reach: number } | null>(null);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const piece = (e.target as Element).closest<HTMLElement>('.lt-rv-waiting [data-piece]');
    if (e.button !== 0 || !piece?.dataset.piece) return;
    const a = lines.current?.querySelector('.lt-rv-waiting')?.getBoundingClientRect(), b = lines.current?.querySelector('.lt-rv-filed')?.getBoundingClientRect();
    press.current = { id: piece.dataset.piece, x: e.clientX, y: e.clientY, moved: false, reach: a && b ? b.top - a.top : 80 };
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5)) return;
    const g = r.groups.find((x) => x.id === p.id);
    if (!p.moved) {
      p.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setHot(null);
    }
    // One with no category can't be filed: it gives a little and no more.
    const dy = Math.max(0, e.clientY - p.y);
    setHeld({ id: p.id, dy: g?.categoryId !== undefined ? Math.min(dy, p.reach * 1.15) : Math.min(p.reach * 0.2, dy * 0.2) });
  };
  const drop = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    if (!p.moved) {
      if (p.id !== 'rest') r.select(p.id);
      return;
    }
    const g = r.groups.find((x) => x.id === p.id);
    const dy = Math.max(0, e.clientY - p.y);
    setHeld(null);
    if (g && g.categoryId !== undefined && dy >= p.reach * 0.55) {
      dropped.current = { piece: p.id, y: Math.min(dy, p.reach * 1.15) };
      r.confirm(g);
    }
  };

  // The keyboard: J and K or the arrows move, Enter confirms, C opens the category, Z undoes, A confirms them all.
  const byKey = useRef(false);
  const step = (by: 1 | -1) => {
    byKey.current = true;
    r.step(by);
  };
  const choose = () => {
    const choice = list.current?.querySelector<HTMLSelectElement>('.lt-rv-row--on select');
    openChoice(choice);
  };
  useKeys({ j: () => step(1), J: () => step(1), ArrowDown: () => step(1), k: () => step(-1), K: () => step(-1), ArrowUp: () => step(-1), c: choose, C: choose, z: r.undo, Z: r.undo, a: r.confirmAll, A: r.confirmAll }, on);
  useEnter(() => { if (selected) r.confirm(selected); }, on && !done);
  useEffect(() => {
    if (!byKey.current || !selected) return;
    byKey.current = false;
    list.current?.querySelector(`[data-row="${CSS.escape(selected.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const heldBlock = held ? waiting.find((b) => b.id === held.id) : undefined;
  const suggestions = r.ready.reduce((n, g) => n + g.count, 0);

  return (
    <Scene id="queue" name="Queue" className="lt-rv" tone={done ? 'pos' : undefined}
      figure={<Rolling value={read ? read.count : r.count} format={whole} />}
      caption={read ? `${read.count === 1 ? 'transaction' : 'transactions'} from ${read.merchant}, ${read.under}`
        : done ? (r.filed.count ? `waiting. You filed ${plural(r.filed.count, 'transaction')} from ${plural(r.filed.blocks.length, 'merchant')} this sitting.` : 'waiting for a category. All reviewed.')
        : `${r.count === 1 ? 'transaction is' : 'transactions are'} waiting for a category`}
      aside={done ? (
        <div className="lt-facts">
          {r.last && <button type="button" className="btn btn--small" onClick={r.undo} aria-keyshortcuts="Z"><Icon name="undo" />Undo the last one<Key>Z</Key></button>}
          <button type="button" className="btn btn--small btn--primary" onClick={() => visit('spending')}><Icon name="credit_card" />See the month in Spending</button>
        </div>
      ) : (
        <div className="lt-facts">
          <Fact label="From"><strong>{r.groups.length}</strong> {r.groups.length === 1 ? 'merchant' : 'merchants'}</Fact>
          <Fact label="Worth"><strong><Rolling value={r.waiting} format={dollars} /></strong></Fact>
          <Fact label="No better than a guess" tone={r.unsure ? 'warn' : undefined}><strong>{r.unsure}</strong> of them</Fact>
          <span className="lt-rv-acts">
            <button type="button" className={cx('btn btn--small', r.sure && 'btn--primary')} disabled={r.ready.length === 0} onClick={r.confirmAll} aria-keyshortcuts="A">
              <Icon name="done_all" />{r.sure ? `Confirm ${plural(r.ready.length, 'merchant')} as suggested?` : `Confirm all ${plural(suggestions, 'suggestion')}`}<Key>A</Key>
            </button>
            <button type="button" className="btn btn--small" disabled={r.busy} onClick={r.resuggest}>{r.busy ? <span className="spinner" /> : <Icon name="psychology" />}Suggest again</button>
            {r.note && <span className="small muted lt-rv-note">{r.note}</span>}
          </span>
        </div>
      )}>
      <Channel className="lt-rv-lines">
        <div className="lt-gutter lt-rv-stack">
          <div className="lt-gutter--named"><h2 className="title lt-gutter__title">Waiting</h2><span className="label">{plural(r.groups.length, 'merchant')}</span></div>
          <div className="lt-gutter--named"><h2 className="title lt-rv-title">Filed</h2><span className="label">{lately ? 'the last 30 days' : 'this sitting'}</span></div>
        </div>
        <div ref={lines} className={cx('lt-line lt-rv-stack', held && 'lt-rv-holding')} onPointerDown={down} onPointerMove={drag} onPointerUp={drop} onPointerCancel={() => { press.current = null; setHeld(null); }}>
          <Tape className="lt-rv-waiting" scale={scale} pieces={wPieces} labels hot={held ? undefined : hot ?? selected?.id} onHot={(id) => { if (!press.current?.moved) setHot(id); }} style={{ '--tape-h': 'var(--rv-h1)' } as CSSProperties}>
            {selected && from.has(selected.id) && <span className="lt-rv-caret" style={{ left: pct((from.get(selected.id) ?? 0) / scale), width: pct(selected.total / scale) }} />}
            {heldBlock && held && (
              <span className={cx('lt-rv-held lt-hatch', held.dy >= (press.current?.reach ?? 80) * 0.55 && 'lt-rv-held--far')}
                style={{ left: pct((from.get(heldBlock.id) ?? 0) / scale), width: pct(heldBlock.total / scale), transform: `translateY(${held.dy}px)`, '--c': heldBlock.color ?? 'var(--ink-3)', '--hatch': heldBlock.color ?? 'var(--ink-3)' } as CSSProperties} />
            )}
            {flights.map((f) => (
              <span key={f.key} className={cx('lt-rv-fly', f.up && 'lt-rv-fly--up')} onAnimationEnd={(e) => { if (e.animationName.startsWith('lt-rv-fly-y') || e.animationName.startsWith('lt-rv-rise')) land(f.key); }}
                style={{ '--x0': pct(f.x0), '--x1': pct(f.x1), '--w': pct(f.width), '--c': f.color ?? 'var(--ink-3)', '--d': `${Math.min(f.order, 14) * 45}ms`, '--y0': `${f.y0 ?? 0}px` } as CSSProperties} />
            ))}
          </Tape>
          <Tape className="lt-rv-filed" scale={scale} pieces={fPieces} labels="name" hot={hot} onHot={setHot} style={{ '--tape-h': 'var(--rv-h2)' } as CSSProperties} />
        </div>
        <div className="lt-values num lt-rv-stack">
          <div className="lt-rv-sum"><strong className="lt-values__figure"><Rolling value={r.waiting} format={dollars} /></strong><span className="small muted">{plural(r.count, 'transaction')}</span></div>
          <div className="lt-rv-sum lt-rv-sum--side">
            <span className="lt-rv-sum"><strong className="lt-values__figure"><Rolling value={record.total} format={dollars} /></strong><span className="small muted">{plural(record.count, 'transaction')}</span></span>
            {r.last && !done && <button type="button" className="btn btn--small" onClick={r.undo} title={r.last} aria-keyshortcuts="Z"><Icon name="undo" />Undo<Key>Z</Key></button>}
          </div>
        </div>
        <div className="lt-rv-last tiny muted truncate" role="status">{r.last}</div>
        <Line><Axis scale={scale} /></Line>
        <div className="lt-legend lt-rv-legend">
          <span><span className="lt-legend__hatch lt-hatch" />Suggested</span>
          <span><span className="lt-legend__solid" style={{ '--c': 'var(--ink-2)' } as CSSProperties} />Filed</span>
        </div>
      </Channel>

      <Ledger className={cx('lt-rv-ledger', done && 'lt-rv-ledger--done')}>
        <div className="lt-rv-col">
          {done ? (
            <div className="lt-rv-row lt-rv-row--head lt-rv-row--filed label">
              <span>{lately ? 'Filed in the last 30 days' : 'Filed this sitting'}</span><span className="lt-rv-row__tape"><Axis scale={Math.max(1, ...record.blocks.map((b) => b.total)) * 1.04} count={4} /></span><span>Filed under</span><span className="lt-rv-row__total">Amount</span>
            </div>
          ) : (
            <div className="lt-rv-row lt-rv-row--head label">
              <span>The queue</span><span className="lt-rv-row__tape"><Axis scale={most} count={3} /></span><span>Suggested</span><span>How sure</span><span className="lt-rv-row__total">Amount</span><span />
            </div>
          )}
          <motion.div ref={list} layoutScroll className="lt-rv-scroll" role="listbox" aria-label="Merchants waiting" onPointerLeave={() => setHot(null)}>
            <AnimatePresence mode="popLayout" initial={false}>
              {r.shown.map((g) => <QueueRow key={g.id} g={g} r={r} scale={most} selected={selected?.id === g.id} hot={hot === g.id} onHot={setHot} onOpen={() => reel.go('one')} />)}
            </AnimatePresence>
            {r.groups.length > r.shown.length && <p className="small muted lt-rv-more">And {plural(r.groups.length - r.shown.length, 'more merchant')}.</p>}
            {done && <Filed blocks={record.blocks} hot={hot} onHot={setHot} />}
          </motion.div>
        </div>
        {!done && selected && <Opened g={selected} r={r} onOpen={(id) => { r.setAt(id); reel.go('one'); }} />}
      </Ledger>

      <Readout show={on && !!read && !held}>
        {read && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': read.color ?? 'var(--ink-3)' } as CSSProperties} /><strong className="truncate">{read.merchant}</strong><span className="num">{money(read.total)}</span></span>
            <span className="tiny">{plural(read.count, 'transaction')}, {read.under}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** One merchant of the queue: every charge of it is confirmed or moved together. */
function QueueRow({ g, r, scale, selected, hot, onHot, onOpen, ref }: {
  g: ReviewGroup;
  r: Sitting;
  scale: number;
  selected: boolean;
  hot: boolean;
  onHot: (id: string | null) => void;
  onOpen: () => void;
  ref?: React.Ref<HTMLDivElement>;
}) {
  const group = r.current.group(g.categoryId);
  const color = group ? catColor(group.color) : undefined;
  const ready = g.categoryId !== undefined;
  const income = g.kind === 'income';
  const pieces = useMemo<Piece[]>(() => [...g.transactions].reverse().map((t) => ({ id: t.id, amount: t.amount, color: color ?? 'var(--ink-3)', kind: 'hatch' })), [g.transactions, color]);
  return (
    <TableRow ref={ref} id={g.id} cursor="lt-rv-cursor-queue" selected={selected} hot={hot} ready={ready} color={color} onSelect={r.select} onHot={onHot}
      name={g.merchant} sub={g.count === 1 ? relativeDate(g.first, r.today) : span(g, r.today.year)} pieces={pieces} scale={scale}
      category={<Category data={r.current} value={g.categoryId} cap={selected} onMove={(id) => r.move(g, id)} />}
      sure={<Sure by={g.suggestedBy} confidence={g.confidence} has={ready} />}
      amount={`${sign(income)}${money(g.total)}`} income={income}
      actions={selected ? (
        <>
          <button type="button" className="iconbtn" onClick={onOpen} aria-label="One by one" aria-keyshortcuts="ArrowRight"><Icon name="arrow_forward" /></button>
          <button type="button" className="btn btn--small btn--primary" disabled={!ready} onClick={() => r.confirm(g)} aria-keyshortcuts="Enter"><Icon name="check" />{g.count > 1 ? `Confirm ${g.count}` : 'Confirm'}<Key>↵</Key></button>
        </>
      ) : (
        <button type="button" className="iconbtn" disabled={!ready} onClick={() => r.confirm(g)} aria-label={`Confirm ${g.count === 1 ? g.merchant : `${g.count} from ${g.merchant}`}`}><Icon name="check" /></button>
      )} />
  );
}

/** The merchant the keys are on, opened beside the queue: each of its charges as the bank described it. */
function Opened({ g, r, onOpen }: { g: ReviewGroup; r: Sitting; onOpen: (id: string) => void }) {
  const income = g.kind === 'income';
  return (
    <aside className="lt-rv-side" aria-label={g.merchant}>
      <header className="lt-rv-side__head">
        <h2 className="title truncate">{g.merchant}</h2>
        <button type="button" className="btn btn--small" onClick={() => onOpen(g.transactions[0].id)} aria-keyshortcuts="ArrowRight">One by one<Key>→</Key></button>
      </header>
      <div key={g.id} className="lt-rv-side__list">
        {g.transactions.map((t, i) => (
          <button key={t.id} type="button" className="lt-rv-charge" style={{ '--i': Math.min(i, 12) } as CSSProperties} onClick={() => onOpen(t.id)}>
            <span className="lt-rv-charge__what">{t.plaidName ?? t.payee}</span>
            <span className={cx('lt-rv-charge__amount num', income && 'pos')}>{sign(income)}{money(t.amount)}</span>
            <span className="lt-rv-charge__when tiny muted">
              <span className="truncate">{[relativeDate(t.date, r.today), t.account].filter(Boolean).join(', ')}</span>
              {t.pending === true && <Pill>Pending</Pill>}
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}

/** With nothing waiting: what was filed, merchant by merchant, to scale. */
function Filed({ blocks, hot, onHot }: { blocks: Block[]; hot: string | null; onHot: (id: string | null) => void }) {
  const scale = Math.max(1, ...blocks.map((b) => b.total)) * 1.04;
  if (!blocks.length) return <p className="empty lt-rv-none">Nothing is waiting for a category.</p>;
  return (
    <>
      {blocks.map((b) => (
        <div key={b.id} className={cx('lt-rv-row lt-rv-row--filed', hot === b.id && 'lt-rv-row--hot')} style={{ '--c': b.color } as CSSProperties} onPointerEnter={() => onHot(b.id)}>
          <span className="lt-rv-row__who">
            <span className="lt-rv-swatch lt-rv-swatch--solid" />
            <span className="lt-row__text"><span className="lt-row__title truncate">{b.merchant}</span><span className="lt-row__sub tiny muted">{plural(b.count, 'transaction')}</span></span>
          </span>
          <span className="lt-rv-row__tape"><Tape bare scale={scale} pieces={[{ id: b.id, amount: b.total, color: b.color ?? 'var(--ink-3)' }]} style={{ '--tape-h': '1.5rem' } as CSSProperties} /></span>
          <span className="small truncate">{b.under.replace(/^filed under /, '')}</span>
          <span className={cx('lt-rv-row__total num', b.kind === 'income' && 'pos')}>{sign(b.kind === 'income')}{money(b.total)}</span>
        </div>
      ))}
    </>
  );
}
