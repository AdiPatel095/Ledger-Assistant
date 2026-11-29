import { AnimatePresence, MotionConfig, motion } from '@ledger/motion';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import type { ReviewGroup } from '../../core/index.ts';
import { dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Panel, Rolling } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { TransactionEditor, type Editing } from '../spending/TransactionEditor.tsx';
import { Merchant } from './Merchant.tsx';
import { queueBlocks, useReviewQueue, type Block } from './model.ts';
import { Pile } from './Pile.tsx';
import { QueueRow } from './Queue.tsx';
import './review.css.js';

const whole = (n: number): string => String(Math.round(n));

/**
 * To review: the bank transactions the classifier wasn't sure about, as a pile drawn to scale beside the
 * queue it stands for. A merchant's charges are confirmed or moved together, with a press, with Enter, or
 * by dragging its row to the right; its block leaves the pile and the rest close up. Opening a merchant
 * shows its transactions one by one. When the pile is gone, the page says so.
 */
export default function Review() {
  const go = useRoute((s) => s.go);
  const root = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<{ id: string; index: number } | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [sure, setSure] = useState(false);
  // The queue and the sitting; anything filed disarms "Confirm all".
  const { current, today, groups, shown, count, waiting, ready, unsure, reference, filed, recent, log, confirm, move, confirmOne, moveOne, confirmAll, undo, busy, note, resuggest } = useReviewQueue(() => setSure(false));

  const blocks = useMemo(() => queueBlocks(groups, shown, current), [shown, groups, current]);

  // The open merchant. When it leaves the queue, the one that takes its place is opened.
  let index = picked ? shown.findIndex((g) => g.id === picked.id) : -1;
  if (index < 0) index = Math.min(picked?.index ?? 0, shown.length - 1);
  const selected: ReviewGroup | undefined = shown[index];
  useEffect(() => {
    if (selected && (picked?.id !== selected.id || picked.index !== index)) setPicked({ id: selected.id, index });
  }, [selected, index, picked]);

  const select = useCallback((id: string) => setPicked((p) => (p?.id === id ? p : { id, index: 0 })), []);

  // Asking twice before confirming everything: the first press arms the button for a few seconds.
  useEffect(() => {
    if (!sure) return;
    const timer = window.setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(timer);
  }, [sure]);

  // The keyboard: J and K or the arrows move, Enter confirms, C opens the category, Z undoes.
  const keys = useRef({ shown, index, selected, confirm, undo });
  keys.current = { shown, index, selected, confirm, undo };
  const byKey = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      const k = keys.current;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const step = key === 'ArrowDown' || key === 'j' ? 1 : key === 'ArrowUp' || key === 'k' ? -1 : 0;
      if (step) {
        const next = k.shown[Math.min(k.shown.length - 1, Math.max(0, k.index + step))];
        if (next) {
          byKey.current = true;
          setPicked({ id: next.id, index: 0 });
        }
      } else if (key === 'Enter') {
        if (el?.closest('button, a') || !k.selected) return;
        k.confirm(k.selected);
      } else if (key === 'c') {
        const choice = root.current?.querySelector<HTMLSelectElement>('.rv-row--on select');
        choice?.focus();
        try { choice?.showPicker(); } catch { /* the browser opens it on the next key instead */ }
      } else if (key === 'z') k.undo();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // A merchant reached with the keyboard is brought into view.
  useEffect(() => {
    if (!byKey.current || !selected) return;
    byKey.current = false;
    root.current?.querySelector(`[data-g="${CSS.escape(selected.id)}"][role="option"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  // The merchant under the pointer lights up in both places: its row and its block.
  useEffect(() => {
    if (!hot) return;
    const lit = root.current?.querySelectorAll(`[data-g="${CSS.escape(hot)}"]`);
    lit?.forEach((el) => el.classList.add('is-hot'));
    return () => lit?.forEach((el) => el.classList.remove('is-hot'));
  }, [hot, groups]);

  // Rows that are here when the queue first appears come in one after another; later ones just arrive.
  const born = useRef<number | null>(null);
  if (born.current === null && shown.length) born.current = performance.now();
  const pouring = born.current !== null && performance.now() - born.current < 400;

  // The page waits a moment after the last one is confirmed, so its block is seen leaving.
  const [done, setDone] = useState(groups.length === 0);
  const cleared = useRef(false);
  useEffect(() => {
    if (groups.length > 0) {
      setDone(false);
      return;
    }
    if (done) return;
    cleared.current = true;
    const timer = window.setTimeout(() => setDone(true), 520);
    return () => clearTimeout(timer);
  }, [groups.length, done]);

  const read = hot ? blocks.find((b) => b.id === hot) : undefined;
  const last = log[log.length - 1];

  return (
    <MotionConfig reducedMotion="user">
      <div ref={root} className={cx('band band--fill rv', done && 'rv--done')}
        style={{ '--cols': 'minmax(22rem, 0.9fr) minmax(0, 1.75fr) minmax(0, 1.05fr)', '--min': '34rem' } as CSSProperties}>
        {done ? (
          <section className={cx('rv-done stage', cleared.current && 'rv-done--flood')} aria-label="Nothing is waiting">
            <div className="rv-done__words">
              <Icon name="verified" fill className="rv-done__mark" />
              <h1 className="display rv-done__title">All reviewed</h1>
              <p className="rv-done__lead">
                {filed.count
                  ? `You filed ${plural(filed.count, 'transaction')} from ${plural(filed.blocks.length, 'merchant')} this sitting. Nothing else is waiting.`
                  : 'Nothing is waiting for a category.'}
              </p>
              <div className="rv-done__act">
                {last && <button type="button" className="btn" onClick={undo}><Icon name="undo" />Undo the last one</button>}
                <button type="button" className="btn btn--primary" onClick={() => go('spending')}><Icon name="credit_card" />See the month in Spending</button>
              </div>
            </div>
            <div className="rv-done__pile">
              <div className="rv-readout">
                <span className="label">{filed.count ? 'Filed this sitting, to scale' : `What counted in the last 30 days, as it was filed, to scale: ${plural(recent.count, 'transaction')}, ${dollars(recent.total)}`}</span>
                <span className="rv-readout__now small">{hotBlock(hot, filed.count ? filed.blocks : recent.blocks)}</span>
              </div>
              <Pile blocks={filed.count ? filed.blocks : recent.blocks} solid onHot={setHot}
                reference={(filed.count ? filed.blocks : recent.blocks).reduce((n, b) => n + b.total, 0)} />
            </div>
          </section>
        ) : (
          <>
            <section className="rv-stage stage" aria-label="How much is waiting">
              <header className="rv-stage__head">
                <div className="display rv-count"><Rolling value={count} format={whole} /></div>
                <p className="rv-caption">{count === 1 ? 'transaction is' : 'transactions are'} waiting for a category</p>
                <dl className="rv-facts">
                  <div><dt className="label">From</dt><dd><strong className="num">{groups.length}</strong> {groups.length === 1 ? 'merchant' : 'merchants'}</dd></div>
                  <div><dt className="label">Worth</dt><dd><strong><Rolling value={waiting} format={dollars} /></strong></dd></div>
                  <div><dt className="label">No better than a guess</dt><dd className={unsure ? 'warn' : undefined}><strong className="num">{unsure}</strong> of them</dd></div>
                </dl>
              </header>
              <div className="rv-readout">
                <span className="label">The queue, to scale</span>
                <span className="rv-readout__now small">{read ? `${read.merchant}: ${plural(read.count, 'transaction')}, ${dollars(read.total)}, ${read.under}` : ''}</span>
              </div>
              <Pile blocks={blocks} reference={reference} selected={selected?.id} onHot={setHot} onPick={select} />
              <footer className="rv-stage__foot">
                <div className="legend">
                  <span className="legend__item"><span className="rv-key rv-key--hatch" />Suggested, waiting for you</span>
                  <span className="legend__item"><span className="rv-key rv-key--none" />No suggestion yet</span>
                </div>
                <div className="rv-stage__act">
                  <button type="button" className={cx('btn', sure && 'btn--primary')} disabled={ready.length === 0} onClick={() => (sure ? confirmAll() : setSure(true))}>
                    <Icon name="done_all" />
                    {sure ? `Confirm ${plural(ready.length, 'merchant')} as suggested?` : `Confirm all ${plural(ready.reduce((n, g) => n + g.count, 0), 'suggestion')}`}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => void resuggest()} title="Runs the classifier again over what's waiting, with everything confirmed since">
                    {busy ? <span className="spinner" /> : <Icon name="psychology" />}Suggest again
                  </button>
                </div>
                {note && <p className="small muted">{note}</p>}
              </footer>
            </section>

            <Panel title="The queue" className="rv-queue">
              <div className="rv-bar">
                <AnimatePresence mode="popLayout" initial={false}>
                  {last && (
                    <motion.div key={log.length} className="rv-last" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }}>
                      <span className="small truncate">{last.label}</span>
                      <button type="button" className="btn btn--small" onClick={undo}><Icon name="undo" />Undo</button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
              <motion.div className="rv-scroll" layoutScroll role="listbox" aria-label="Merchants waiting">
                <AnimatePresence mode="popLayout">
                  {shown.map((g, i) => (
                    <QueueRow key={g.id} g={g} data={current} year={today.year} selected={selected?.id === g.id} index={i} pouring={pouring}
                      onSelect={select} onHot={setHot} onConfirm={confirm} onMove={move} />
                  ))}
                </AnimatePresence>
                {groups.length > shown.length && <p className="small muted rv-more">And {plural(groups.length - shown.length, 'more merchant')}.</p>}
              </motion.div>
            </Panel>

            <Merchant g={selected} data={current} onConfirm={confirmOne} onMove={moveOne} onEdit={(t) => setEditing({ transaction: t })} />
          </>
        )}
        <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
      </div>
    </MotionConfig>
  );
}

function hotBlock(hot: string | null, blocks: Block[]): string {
  const b = hot ? blocks.find((x) => x.id === hot) : undefined;
  return b ? `${b.merchant}: ${plural(b.count, 'transaction')}, ${dollars(b.total)}, ${b.under}` : '';
}
