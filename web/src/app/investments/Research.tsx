import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import type { InvestmentChange, InvestmentDigest, InvestmentReport, InvestmentState } from '../../core/index.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon, Panel, Pill, Segmented } from '../../ui/kit.tsx';
import { byOutcome, entryAt as at, entryCagr, entryValue, laneOf, localTimes, rate, researchOrder, reviewDay, runHeading, stamp, standing, type Book } from './model.ts';
import { LaneLegend, Outcome, ReviewDetail, ReviewFacts, ReviewLane } from './Review.tsx';
import { useBusy, useInvestments, useLens } from './workspace.ts';

/**
 * What the daily research says to pay: every researched company with today's price against the prices
 * that would buy 15% and 20% a year to the 2030 base target, the candidates you don't hold, and the digest
 * of each run.
 */
export function ResearchPanel({ state, book, picked, onPick }: { state: InvestmentState; book: Book; picked: string | null; onPick: (symbol: string) => void }) {
  const [tab, setTab] = useState<'companies' | 'digests'>('companies');
  const [order, setOrder] = useState<'room' | 'name'>('room');
  const reports = useMemo(() => researchOrder(state.reports, order), [state.reports, order]);
  const held = reports.filter((r) => r.held), others = reports.filter((r) => !r.held);
  // Tracked tickers the run hasn't reached yet have no report to show.
  const waiting = state.schedule.watchlist.filter((s) => !state.reports.some((r) => r.symbol === s));

  return (
    <Panel title="Research" detail="through 2030" scroll className="res-panel"
      action={(
        <>
          {tab === 'companies' && <Segmented label="Order research by" value={order} onChange={setOrder} options={[{ value: 'room', label: 'Most room' }, { value: 'name', label: 'A to Z' }]} />}
          <Segmented label="Research shows" value={tab} onChange={setTab} options={[{ value: 'companies', label: 'Entry prices' }, { value: 'digests', label: 'Digests' }]} />
        </>
      )}>
      {tab === 'digests' ? <Digests history={state.history} onPick={onPick} /> : state.reports.length === 0 && waiting.length === 0 ? (
        <div className="empty">
          <p><strong>Research starts here.</strong></p>
          <p>Connect Robinhood, then run research.</p>
        </div>
      ) : (
        <>
          <div className="res" role="table">
            <div className="res__head label" role="row">
              <span>Company</span>
              <span className="res__axis"><span style={{ left: '50%' }}>today's price</span></span>
              <span className="res__num">Now</span>
              <span className="res__num">Buys 20%</span>
              <span className="res__num">Buys 15%</span>
              <span className="res__num">A year</span>
            </div>
            {held.map((r) => <ResearchRow key={r.symbol} r={r} on={picked === r.symbol} onPick={onPick} />)}
            {(others.length > 0 || waiting.length > 0) && <div className="res__section title">Not held</div>}
            {others.map((r) => <ResearchRow key={r.symbol} r={r} on={picked === r.symbol} tracked={state.schedule.watchlist.includes(r.symbol)} onPick={onPick} />)}
            {waiting.map((s) => (
              <div key={s} className="rrow rrow--waiting" role="row">
                <span className="rrow__name"><strong>{s}</strong><span className="tiny muted">Tracked.</span></span>
              </div>
            ))}
          </div>
          <div className="legend">
            <span className="legend__item"><span className="lane__key" />Prices that buy 15 to 20% a year</span>
            <span className="legend__item"><span className="lane__keynow" />Today's price</span>
          </div>
          <Tracking state={state} book={book} />
        </>
      )}
    </Panel>
  );
}

/** One company: where today's price sits against its two entry prices, and the prices themselves. */
const ResearchRow = memo(function ResearchRow({ r, on, tracked, onPick }: { r: InvestmentReport; on: boolean; tracked?: boolean; onPick: (symbol: string) => void }) {
  const hot = useLens((s) => s.hot === r.symbol);
  const fromElsewhere = useLens((s) => s.hot === r.symbol && s.hotFrom !== 'research');
  const setHot = useLens((s) => s.setHot);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!fromElsewhere) return;
    const timer = window.setTimeout(() => {
      const row = ref.current, scroller = row?.closest('.panel__body');
      if (!row || !scroller) return;
      const box = row.getBoundingClientRect(), frame = scroller.getBoundingClientRect();
      if (box.top < frame.top + 40 || box.bottom > frame.bottom) scroller.scrollBy({ top: box.top - frame.top - frame.height / 2 + box.height / 2, behavior: 'smooth' });
    }, 320);
    return () => clearTimeout(timer);
  }, [fromElsewhere]);

  const price = r.currentPrice;
  const yearly = entryCagr(r);
  const entry = price != null && price > 0 && r.buyAt15 != null && r.buyAt20 != null ? { lo: r.buyAt20 / price, hi: r.buyAt15 / price } : undefined;
  const within = entry ? (entry.lo >= 1 ? 2 : entry.hi >= 1 ? 1 : 0) : 0;
  const targetDay = r.targetStatus === 'standing' ? reviewDay(r.acceptedAsOf ?? r.accepted?.asOf) : undefined;
  const note = r.isStale ? 'Research is older than 8 days. Refresh before using an entry price.'
    : targetDay ? `Target of ${targetDay}, no purchase price`
    : r.baseTarget == null ? (r.kind === 'stock' ? 'Needs evidence, no purchase price' : 'Benchmark research, outside the 25-company goal')
    : r.name;
  return (
    <button ref={ref} type="button" role="row" className={cx('rrow', hot && 'rrow--hot', on && 'rrow--on')} aria-current={on ? 'true' : undefined}
      onPointerEnter={() => setHot(r.symbol, 'research')} onPointerLeave={() => setHot(null)} onClick={() => onPick(r.symbol)}>
      <span className="rrow__name">
        <span className="rrow__title">
          <strong>{r.symbol}</strong>
          {!r.held && <Pill tone={tracked ? 'var(--accent)' : undefined}>{tracked ? 'Tracked' : standing(r)}</Pill>}
        </span>
        <span className={cx('tiny', (!targetDay || r.isStale) && 'truncate', r.isStale || targetDay ? 'warn' : 'muted')}>{note}</span>
      </span>
      <span className="lane" title={entry ? `${money(r.buyAt20!)} buys 20% a year and ${money(r.buyAt15!)} buys 15%, against ${money(price!)} today` : undefined}>
        {entry && (
          <span className={cx('lane__band', within > 0 && 'lane__band--in')}
            style={{ left: `${at(entry.lo) * 100}%`, width: `${Math.max(0.6, (at(entry.hi) - at(entry.lo)) * 100)}%`, '--from': entry.hi < 1 ? '100%' : '0%' } as CSSProperties} />
        )}
      </span>
      <span className="res__num num">{price != null ? money(price) : '–'}</span>
      <span className={cx('res__num num', within === 2 && 'pos rrow__strong')}>{r.buyAt20 != null ? money(r.buyAt20) : '–'}</span>
      <span className={cx('res__num num', within >= 1 && 'pos rrow__strong')}>{r.buyAt15 != null ? money(r.buyAt15) : '–'}</span>
      <span className={cx('res__num num rrow__strong', yearly == null ? 'muted' : yearly < 0 ? 'neg' : yearly >= 0.15 ? 'pos' : undefined)}>
        {yearly != null ? rate(yearly) : '–'}
      </span>
    </button>
  );
});

/** The companies the daily run follows beyond what you hold: add one by its ticker, or let one go. */
function Tracking({ state, book }: { state: InvestmentState; book: Book }) {
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  const [symbol, setSymbol] = useState('');
  const typed = symbol.trim().toUpperCase();
  const list = state.schedule.watchlist;
  async function track() {
    if (!(await action('settings', { addSymbol: typed }))) setSymbol('');
  }
  return (
    <section className="tracking" aria-label="Tracked candidates">
      <h3 className="title">Tracked candidates</h3>
      {list.length === 0 && <p className="small muted">None yet.</p>}
      {list.length > 0 && (
        <ul className="tracking__list">
          {list.map((s) => (
            <li key={s} className="tracking__item">
              <strong>{s}</strong>
              <span className="tiny muted truncate">{book.bySymbol.get(s)?.name ?? state.reports.find((r) => r.symbol === s)?.name ?? ''}</span>
              <button type="button" className="btn btn--small" disabled={busy} onClick={() => void action('settings', { removeSymbol: s })}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form className="tracking__add" onSubmit={(e) => { e.preventDefault(); if (typed && !busy) void track(); }}>
        <input className="input" type="text" value={symbol} placeholder="Track a company by ticker" aria-label="Track a company by ticker" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          onChange={(e) => setSymbol(e.target.value.toUpperCase())} />
        <button type="submit" className="btn" disabled={!typed || busy}>Track</button>
      </form>
    </section>
  );
}

/** Each finished run: what it couldn't establish, and every target with what moved it. */
function Digests({ history, onPick }: { history: InvestmentDigest[]; onPick: (symbol: string) => void }) {
  if (!history.length) {
    return <div className="empty"><p><strong>No digests yet.</strong></p></div>;
  }
  return (
    <div className="digests">
      {history.map((d) => {
        const hasReviews = d.changes.some((c) => c.outcome);
        const changes = hasReviews ? byOutcome(d.changes) : d.changes;
        const heading = hasReviews || d.kind === 'methodBreak' || d.kind === 'rates' ? runHeading(d)
          : d.changes.length ? `${plural(d.changes.length, 'company', 'companies')} reviewed` : 'No company could be reviewed';
        return (
          <section key={d.id} className="digest">
            <h3 className="digest__when title">{stamp(d.asOf, { weekday: true })}</h3>
            <p className="small muted">{heading}{d.errors.length ? `, ${plural(d.errors.length, 'gap')}` : ''}</p>
            {d.errors.length > 0 && (
              <details className="fold">
                <summary className="small warn">{plural(d.errors.length, 'research gap')}</summary>
                <ul className="fold__list">{d.errors.map((e) => <li key={e} className="tiny warn">{e}</li>)}</ul>
              </details>
            )}
            {changes.map((c, i) => (
              <details key={c.symbol} className="fold fold--change">
                {c.outcome ? <ReviewSummary change={c} index={i} /> : (
                  <summary>
                    <strong>{c.symbol}</strong>
                    {c.baseTarget != null ? (
                      <span className="small num">
                        2030 base {money(c.baseTarget)}
                        <span className="muted">{c.previousTarget != null ? `, was ${money(c.previousTarget)}${c.targetChangePct != null ? ` (${rate(c.targetChangePct / 100, 1)})` : ''}` : ', first target'}</span>
                      </span>
                    ) : <span className="small muted">Evidence review, no target</span>}
                  </summary>
                )}
                {c.outcome && <ReviewDetail change={c} on={d.asOf} />}
                <p className="small">{localTimes(c.changed, d.asOf)}</p>
                <p className="small muted">{localTimes(c.why, d.asOf)}</p>
                <div><button type="button" className="btn btn--small" onClick={() => onPick(c.symbol)}><Icon name="article" />Read {c.symbol}'s research</button></div>
              </details>
            ))}
            {hasReviews && <LaneLegend />}
          </section>
        );
      })}
    </div>
  );
}

function ReviewSummary({ change, index }: { change: InvestmentChange; index: number }) {
  const value = entryValue(change);
  const previous = change.previousEntryValue ?? change.previousTarget;
  const pct = change.entryChangePct;
  return (
    <summary className="digest__review" style={{ '--rv-i': index } as CSSProperties}>
      <strong>{change.symbol}</strong>
      <span className="digest__outcome small"><Outcome change={change} /></span>
      {value != null && <span className="digest__value small num">
        {previous != null && (pct || change.outcome === 'methodBreak' || change.outcome === 'rates')
          ? `${money(previous)} → ${money(value)}${pct ? ` (${rate(pct / 100, 1)})` : ''}` : money(value)}
      </span>}
      <ReviewLane lane={laneOf(change, 'row')} form="row" draw />
      <ReviewFacts change={change} form="row" />
    </summary>
  );
}
