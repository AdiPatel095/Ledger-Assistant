import { AnimatePresence, motion, useReducedMotion } from '@ledger/motion';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { catColor, relativeDate, shortDate } from '../../app/month.ts';
import { sign } from '../../app/spending/describe.ts';
import type { Transaction } from '../../core/index.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Scene, Spans, Tape, useEnter, useKeys, useReel, useScene, Values, visit, type Piece, type Span, openChoice } from '../kit.tsx';
import { filedBefore, span } from './model.ts';
import { Category, Sure, TableRow } from './parts.tsx';
import type { Sitting } from './Review.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;

/** A charge that has just been filed, falling off the merchant's tape from where it sat. */
interface Fall { key: string; x: number; width: number; color: string }

/**
 * One merchant's charges one by one: end to end in the order they came, each named by its date, so one can
 * be confirmed, moved or edited without touching the rest. A charge that's filed falls off the tape and the
 * tape closes up. Beside the rows, what this merchant's earlier charges were filed under; one of those can
 * be used for the charge the keys are on. When the merchant is done, the next in the queue takes its place.
 */
export function OneScene({ r }: { r: Sitting }) {
  const { on } = useScene();
  const reel = useReel();
  const still = useReducedMotion();
  const list = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [falls, setFalls] = useState<Fall[]>([]);
  const g = r.selected;
  const income = g?.kind === 'income';
  const charges = useMemo(() => g?.transactions ?? [], [g]);
  const group = r.current.group(g?.categoryId);
  const color = group ? catColor(group.color) : 'var(--ink-3)';

  // The charge the keys are on. When it's filed, the one that takes its place is next.
  const place = useRef({ group: '', index: 0 });
  if (place.current.group !== (g?.id ?? '')) place.current = { group: g?.id ?? '', index: 0 };
  let index = charges.findIndex((t) => t.id === r.at);
  if (index < 0) index = Math.min(place.current.index, charges.length - 1);
  place.current.index = Math.max(0, index);
  const cursor: Transaction | undefined = charges[index];
  useEffect(() => {
    if (cursor && r.at !== cursor.id) r.setAt(cursor.id);
  }, [cursor?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The tape: the charges oldest first, to a scale that holds while the merchant is worked through.
  const most = useRef({ group: '', total: 0 });
  if (most.current.group !== (g?.id ?? '')) most.current = { group: g?.id ?? '', total: 0 };
  most.current.total = Math.max(most.current.total, g?.total ?? 0);
  const scale = Math.max(1, most.current.total) * 1.05;
  const t = useMemo(() => {
    const pieces: Piece[] = [], spans: Span[] = [];
    const from = new Map<string, number>();
    let at = 0;
    for (const c of [...charges].reverse()) {
      from.set(c.id, at);
      pieces.push({ id: c.id, amount: c.amount, color, kind: 'hatch', label: money(c.amount) });
      spans.push({ id: c.id, from: at, to: at + c.amount, label: shortDate(c.date) });
      at += c.amount;
    }
    return { pieces, spans, from };
  }, [charges, color]);
  const spans = useMemo(() => t.spans.map((x) => ({ ...x, on: x.id === cursor?.id, read: x.id === hot })), [t.spans, cursor?.id, hot]);

  // A charge that leaves the queue falls off the tape from where it sat.
  const last = useRef<{ from: Map<string, number>; amounts: Map<string, number>; scale: number; color: string } | null>(null);
  const serial = useRef(0);
  const waiting = useMemo(() => new Set(r.groups.flatMap((x) => x.transactions.map((c) => c.id))), [r.groups]);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { from: t.from, amounts: new Map(charges.map((c) => [c.id, c.amount])), scale, color };
    if (!before || still || !on) return;
    const gone = [...before.from].filter(([id]) => !waiting.has(id));
    if (gone.length) setFalls((f) => [...f, ...gone.slice(0, 12).map(([id, from]) => ({ key: `${++serial.current}:${id}`, x: from / before.scale, width: (before.amounts.get(id) ?? 0) / before.scale, color: before.color }))]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.from]);

  const before = useMemo(() => (g ? filedBefore(r.data, r.current, g) : []), [r.data, r.current, g?.merchant, g?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const beforeScale = Math.max(1, ...before.map((b) => b.total)) * 1.04;
  const rowScale = Math.max(1, ...charges.map((c) => c.amount)) * 1.04;

  const byKey = useRef(false);
  const step = (by: 1 | -1) => {
    const next = charges[Math.max(0, Math.min(charges.length - 1, index + by))];
    if (!next) return;
    byKey.current = true;
    r.setAt(next.id);
  };
  const choose = () => {
    const choice = list.current?.querySelector<HTMLSelectElement>('.lt-rv-row--on select');
    openChoice(choice);
  };
  const edit = () => { if (cursor) r.edit(cursor); };
  useKeys({
    j: () => step(1), J: () => step(1), ArrowDown: () => step(1), k: () => step(-1), K: () => step(-1), ArrowUp: () => step(-1),
    c: choose, C: choose, e: edit, E: edit, z: r.undo, Z: r.undo, '[': () => r.step(-1), ']': () => r.step(1),
  }, on);
  useEnter(() => { if (cursor) r.confirmOne(cursor); }, on);
  useEffect(() => {
    if (!byKey.current || !cursor) return;
    byKey.current = false;
    list.current?.querySelector(`[data-row="${CSS.escape(cursor.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cursor?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // With the queue cleared there is nothing left to go through: back to the queue, once the last piece has fallen.
  useEffect(() => {
    if (!on || r.groups.length > 0) return;
    const timer = window.setTimeout(() => reel.go(0), 700);
    return () => clearTimeout(timer);
  }, [on, r.groups.length, reel]);

  const read = hot ? charges.find((c) => c.id === hot) : undefined;
  return (
    <Scene id="one" name="One by one" className="lt-rv" tone={!g ? 'pos' : undefined}
      figure={<Rolling value={read ? read.amount : g?.total ?? 0} format={dollars} />}
      caption={read ? `${read.plaidName ?? read.payee}, ${relativeDate(read.date, r.today).toLowerCase()}`
        : g ? `${g.count === 1 ? 'one charge' : `${g.count} charges`} from ${g.merchant} waiting`
        : 'waiting. All reviewed.'}
      aside={g ? (
        <div className="lt-facts">
          <Fact label="Suggested" tone={g.categoryId ? undefined : 'warn'}><strong>{g.categoryId ? r.current.path(g.categoryId) ?? 'A category' : 'Nothing yet'}</strong></Fact>
          <Fact label="In the queue"><strong>{r.index + 1}</strong> of {r.shown.length}</Fact>
          <span className="lt-rv-acts">
            <button type="button" className="btn btn--small" disabled={g.categoryId === undefined} onClick={() => r.confirm(g)}><Icon name="done_all" />{g.count > 1 ? `Confirm all ${g.count}` : 'Confirm it'}</button>
            {r.last && <button type="button" className="btn btn--small" onClick={r.undo} title={r.last} aria-keyshortcuts="Z"><Icon name="undo" />Undo<Key>Z</Key></button>}
          </span>
        </div>
      ) : (
        <div className="lt-facts">
          {r.last && <button type="button" className="btn btn--small" onClick={r.undo} aria-keyshortcuts="Z"><Icon name="undo" />Undo the last one<Key>Z</Key></button>}
          <button type="button" className="btn btn--small btn--primary" onClick={() => visit('spending')}><Icon name="credit_card" />See the month in Spending</button>
        </div>
      )}>
      {g && (
        <Channel className="lt-rv-one">
          <Gutter title={<span className="lt-rv-one__name">{g.merchant}</span>} label={g.count === 1 ? relativeDate(g.first, r.today) : span(g, r.today.year)}>
            <span className="lt-rv-steps">
              <button type="button" className="lt-rv-step" onClick={() => r.step(-1)} disabled={r.index <= 0} aria-label="The merchant before" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
              <button type="button" className="lt-rv-step" onClick={() => r.step(1)} disabled={r.index >= r.shown.length - 1} aria-label="The merchant after" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
            </span>
          </Gutter>
          <Line>
            <Spans scale={scale} spans={spans} onPick={(id) => r.setAt(id)} onHot={setHot} />
            <Tape className="lt-rv-charges" scale={scale} pieces={t.pieces} labels="name" hot={hot ?? cursor?.id} onHot={setHot} onPick={(id) => r.setAt(id)} style={{ '--tape-h': '6rem' } as CSSProperties}>
              {cursor && <span className="lt-rv-caret" style={{ left: pct((t.from.get(cursor.id) ?? 0) / scale), width: pct(cursor.amount / scale) }} />}
              {falls.map((f) => (
                <span key={f.key} className="lt-rv-fall lt-hatch" onAnimationEnd={() => setFalls((all) => all.filter((x) => x.key !== f.key))}
                  style={{ left: pct(f.x), width: pct(f.width), '--c': f.color, '--hatch': f.color } as CSSProperties} />
              ))}
            </Tape>
            <Axis scale={scale} />
          </Line>
          <Values figure={`${sign(!!income)}${money(g.total)}`} note={`${plural(g.count, 'charge')} waiting`} tone={income ? 'pos' : undefined} />
        </Channel>
      )}

      <Ledger className={cx('lt-rv-ledger', !g && 'lt-rv-ledger--done')}>
        {!g ? (
          <p className="empty lt-rv-none">Nothing is waiting for a category.</p>
        ) : (
          <>
            <div className="lt-rv-col lt-rv-col--one">
              <div className="lt-rv-row lt-rv-row--head label">
                <span>Charges</span><span className="lt-rv-row__tape"><Axis scale={rowScale} count={3} /></span><span>Suggested</span><span>How sure</span><span className="lt-rv-row__total">Amount</span><span />
              </div>
              <motion.div ref={list} layoutScroll className="lt-rv-scroll" role="listbox" aria-label={`Charges from ${g.merchant}`} onPointerLeave={() => setHot(null)}>
                <AnimatePresence mode="popLayout" initial={false}>
                  {charges.map((c) => {
                    const selected = cursor?.id === c.id;
                    const ready = c.categoryId !== undefined;
                    const own = r.current.group(c.categoryId);
                    return (
                      <TableRow key={c.id} id={c.id} cursor="lt-rv-cursor-one" selected={selected} hot={hot === c.id} ready={ready} color={own ? catColor(own.color) : undefined} onSelect={r.setAt} onHot={setHot}
                        name={c.plaidName ?? c.payee} sub={[relativeDate(c.date, r.today), c.account, c.pending === true ? 'pending' : ''].filter(Boolean).join(', ')}
                        pieces={[{ id: c.id, amount: c.amount, color: own ? catColor(own.color) : 'var(--ink-3)', kind: 'hatch' }]} scale={rowScale}
                        category={<Category data={r.current} value={c.categoryId} cap={selected} onMove={(id) => r.moveOne(c, id)} />}
                        sure={<Sure by={c.suggestedBy} confidence={c.confidence} has={ready} />}
                        amount={`${sign(!!income)}${money(c.amount)}`} income={!!income}
                        actions={(
                          <>
                            <button type="button" className="iconbtn lt-rv-edit" onClick={() => r.edit(c)} aria-label="Edit this transaction" aria-keyshortcuts="E"><Icon name="edit" />{selected && <Key>E</Key>}</button>
                            {selected
                              ? <button type="button" className="btn btn--small btn--primary" disabled={!ready} onClick={() => r.confirmOne(c)} aria-keyshortcuts="Enter"><Icon name="check" />Confirm<Key>↵</Key></button>
                              : <button type="button" className="iconbtn" disabled={!ready} onClick={() => r.confirmOne(c)} aria-label="Confirm this one"><Icon name="check" /></button>}
                          </>
                        )} />
                    );
                  })}
                </AnimatePresence>
              </motion.div>
            </div>
            <aside className="lt-rv-side" aria-label="Filed before">
              <header className="lt-rv-side__head">
                <h2 className="title">Filed before</h2>
                <span className="small muted num">{plural(before.reduce((n, b) => n + b.count, 0), 'charge')}</span>
              </header>
              <div key={g.id} className="lt-rv-side__list">
                {before.length === 0 && <p className="empty">Nothing from {g.merchant} has been filed before.</p>}
                {before.map((b, i) => (
                  <div key={b.id ?? ''} className="lt-rv-before" style={{ '--c': b.color ?? 'var(--ink-3)', '--i': Math.min(i, 12) } as CSSProperties}>
                    <span className="lt-rv-before__text">
                      <span className="truncate">{b.path}</span>
                      <span className="tiny muted num">{plural(b.count, 'charge')}, last {shortDate(b.last)}{b.last.year !== r.today.year ? `, ${b.last.year}` : ''}</span>
                    </span>
                    <span className="num">{money(b.total)}</span>
                    <button type="button" className="btn btn--small" disabled={!cursor || !b.id} onClick={() => { if (cursor && b.id) r.moveOne(cursor, b.id); }}
                      aria-label={`File this charge under ${b.path}`}>Use</button>
                    <span className="lt-rv-before__bar"><span style={{ width: pct(b.total / beforeScale) }} /></span>
                  </div>
                ))}
              </div>
            </aside>
          </>
        )}
      </Ledger>

      <Readout show={on && !!read}>
        {read && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': color } as CSSProperties} /><strong className="truncate">{read.plaidName ?? read.payee}</strong><span className="num">{money(read.amount)}</span></span>
            <span className="tiny">{[relativeDate(read.date, r.today), read.account].filter(Boolean).join(', ')}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
