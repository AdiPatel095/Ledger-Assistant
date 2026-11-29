import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { catColor, relativeDate } from '../../app/month.ts';
import { queueBlocks, useReviewQueue } from '../../app/review/model.ts';
import { sign } from '../../app/spending/describe.ts';
import { TransactionEditor, type Editing } from '../../app/spending/TransactionEditor.tsx';
import type { ReviewGroup } from '../../core/index.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { AreaKey, Deck, Fact, Facts, Head, Line, SwipeRow } from '../kit.tsx';
import { Hand } from './Hand.tsx';
import { Pile } from './Pile.tsx';
import { Charges, Choices } from './Sheets.tsx';
import './review.css.js';

const whole = (n: number): string => String(Math.round(n));

/**
 * To review in the hand. The head counts what's waiting; under it the queue stands as a pile of blocks to
 * scale, and at the foot of the screen, where the thumb is, lies the merchant in hand. Swipe it to the
 * right to confirm it (its block goes, the pile drops, the next merchant falls into the hand), to the left
 * to choose another category; touch it for its charges. The thumb reads the pile by moving across it, and
 * a touch on a block takes that merchant in hand. Further down: the whole queue as a list, what has been
 * filed this sitting, and undo. When nothing is waiting, the pile is what was filed, solid.
 */
export default function Review() {
  const [sure, setSure] = useState(false);
  // The queue and the sitting; anything filed disarms "Confirm all".
  const { current, today, groups, shown, count, waiting, ready, unsure, reference, filed, recent, log, confirm, move, confirmOne, confirmAll, undo, busy, note, resuggest } = useReviewQueue(() => setSure(false));
  const { toTop } = useFrame();
  const [picked, setPicked] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [charges, setCharges] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);

  const blocks = useMemo(() => queueBlocks(groups, shown, current), [groups, shown, current]);
  // The merchant in hand: the one picked, else the first in the queue.
  const hand: ReviewGroup | undefined = shown.find((g) => g.id === picked) ?? shown[0];
  const done = groups.length === 0;
  const kept = done ? (filed.count ? filed.blocks : recent.blocks) : [];
  const read = reading ? (done ? kept : blocks).find((b) => b.id === reading) : undefined;
  const last = log[log.length - 1];

  // A sheet about a merchant closes for good once that merchant has left the queue.
  useEffect(() => {
    if (charges && !shown.some((g) => g.id === charges)) setCharges(null);
    if (choosing && !shown.some((g) => g.id === choosing)) setChoosing(null);
  }, [shown, charges, choosing]);

  // Asking twice before confirming everything: the first press arms the button for a few seconds.
  useEffect(() => {
    if (!sure) return;
    const timer = window.setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(timer);
  }, [sure]);

  const take = (id: string) => {
    setPicked(id);
    toTop();
  };
  const file = (g: ReviewGroup, id: string) => {
    setChoosing(null);
    if (id === g.categoryId) confirm(g);
    else move(g, id);
  };

  return (
    <>
      <section className={cx('ph-rev stage', done && 'ph-rev--done')} aria-label={done ? 'Nothing is waiting' : 'The queue'}>
        <Head title="To review"
          figure={{ value: read ? read.count : count, format: whole, word: 'waiting', tone: done && !read ? 'pos' : undefined }}
          caption={<span className="ph-rev__caption">{read ? `from ${read.merchant}` : done ? 'left to review' : 'waiting for a category'}</span>}
          note={read ? `${dollars(read.total)}, ${read.under}` : ''}>
          {done ? (
            <Facts>
              {filed.count > 0
                ? <><Fact label="Filed this sitting" value={filed.count} sub={filed.count === 1 ? 'transaction' : 'transactions'} /><Fact label="From" value={filed.blocks.length} sub={filed.blocks.length === 1 ? 'merchant' : 'merchants'} /></>
                : <><Fact label="Last 30 days" value={recent.count} sub="counted" /><Fact label="Worth" value={dollars(recent.total)} /></>}
            </Facts>
          ) : (
            <Facts>
              <Fact label="From" value={groups.length} sub={groups.length === 1 ? 'merchant' : 'merchants'} />
              <Fact label="Worth" value={<Rolling value={waiting} format={dollars} />} />
              <Fact label="Only a guess" value={unsure} sub={unsure === 1 ? 'merchant' : 'merchants'} tone={unsure ? 'warn' : undefined} />
            </Facts>
          )}
        </Head>
        {done ? (
          <>
            <Pile key="filed" blocks={kept} solid reference={kept.reduce((n, b) => n + b.total, 0)} reading={reading} onRead={setReading} />
            <div className="ph-rev__after">
              {last && <button type="button" className="ph-btn" onClick={undo}><Icon name="undo" />Undo the last one</button>}
              <AreaKey to="spending" />
            </div>
          </>
        ) : (
          <>
            <Pile key="queue" blocks={blocks} reference={reference} selected={hand?.id} reading={reading} onRead={setReading} onPick={setPicked} onHold={setCharges} />
            {hand && <Hand key={hand.id} g={hand} data={current} year={today.year} onConfirm={confirm} onChoose={() => setChoosing(hand.id)} onCharges={() => setCharges(hand.id)} />}
            <div className="ph-rev__floor">
              {last ? (
                <>
                  <span className="small truncate" role="status">{last.label}</span>
                  <button type="button" className="ph-btn" onClick={undo}><Icon name="undo" />Undo</button>
                </>
              ) : (
                <div className="legend">
                  <span className="legend__item"><span className="ph-rev-key" />Suggested</span>
                  <span className="legend__item"><span className="ph-rev-key ph-rev-key--none" />No suggestion</span>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {!done && (
        <Deck title="The queue" detail={`${plural(groups.length, 'merchant')}, ${dollars(waiting)}`}>
          <div className="ph-rev-list">
            {shown.map((g) => {
              const group = current.group(g.categoryId);
              const income = g.kind === 'income';
              return (
                <SwipeRow key={g.id} label="Confirm" can={g.categoryId !== undefined} onCommit={() => confirm(g)}>
                  <div className={cx('ph-rev-row', hand?.id === g.id && 'ph-rev-row--on')} style={{ '--c': group ? catColor(group.color) : undefined } as CSSProperties}>
                    <button type="button" className="ph-rev-row__text" onClick={() => take(g.id)}>
                      <span className="ph-rev-row__line">
                        <span className="truncate">{g.merchant}</span>
                        <span className={cx('num', income && 'pos')}>{sign(income)}{money(g.total)}</span>
                      </span>
                      <span className="ph-rev-row__under small muted">
                        <i />
                        <span className="truncate">{g.categoryId ? current.path(g.categoryId) : 'No suggestion yet'}</span>
                        <span className="ph-rev-row__when">{g.count === 1 ? relativeDate(g.first) : `${g.count} charges`}</span>
                      </span>
                    </button>
                    <button type="button" className="ph-iconbtn ph-iconbtn--primary" disabled={g.categoryId === undefined} onClick={() => confirm(g)} aria-label={`Confirm ${g.merchant}`}>
                      <Icon name="check" />
                    </button>
                  </div>
                </SwipeRow>
              );
            })}
          </div>
          {groups.length > shown.length && <p className="small muted">And {plural(groups.length - shown.length, 'more merchant')}.</p>}
          <div className="ph-rev-acts">
            <button type="button" className={cx('ph-btn', sure && 'ph-btn--primary')} disabled={ready.length === 0} onClick={() => (sure ? confirmAll() : setSure(true))}>
              <Icon name="done_all" />
              {sure ? `Confirm ${plural(ready.length, 'merchant')} as suggested?` : `Confirm all ${plural(ready.reduce((n, g) => n + g.count, 0), 'suggestion')}`}
            </button>
            <button type="button" className="ph-btn" disabled={busy} onClick={() => void resuggest()}>
              {busy ? <span className="spinner" /> : <Icon name="psychology" />}Suggest again
            </button>
          </div>
          {note && <p className="small muted" role="status">{note}</p>}
        </Deck>
      )}

      {filed.count > 0 && (
        <Deck title="Filed this sitting" detail={plural(filed.count, 'transaction')}>
          <div>
            {filed.blocks.map((b) => <Line key={b.id} dot={b.color ?? 'var(--ink-3)'} label={b.merchant} sub={b.under} value={dollars(b.total)} />)}
          </div>
          {last && <button type="button" className="ph-btn ph-btn--wide" onClick={undo}><Icon name="undo" />Undo the last one</button>}
          {!done && <AreaKey to="spending" />}
        </Deck>
      )}
      {!done && filed.count === 0 && <Deck><AreaKey to="spending" /></Deck>}

      <Choices g={choosing ? shown.find((g) => g.id === choosing) : undefined} data={current} onClose={() => setChoosing(null)} onPick={file} />
      <Charges g={charges ? shown.find((g) => g.id === charges) : undefined} data={current} onClose={() => setCharges(null)}
        onConfirm={confirmOne} onEdit={(t) => setEditing({ transaction: t })} />
      <TransactionEditor editing={editing} onClose={() => setEditing(null)} />
    </>
  );
}
