import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { byOutcome, entryAside, entryCagr, entryLabel, entryValue, hasEntryMove, laneOf, localTimes, perYear, rate, researchOrder, reviewDay, runHeading, stamp, standing, type Book } from '../../app/investments/model.ts';
import { LaneLegend, Outcome, ReviewDetail, ReviewFacts, ReviewLane } from '../../app/investments/Review.tsx';
import { useBusy, useInvestments } from '../../app/investments/workspace.ts';
import type { InvestmentChange, InvestmentDigest, InvestmentReport, InvestmentState } from '../../core/index.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { Toggle } from '../../ui/forms.tsx';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Spans, stepRow, Tabs, Tape, useKeys, useScene, Values } from '../kit.tsx';
import type { Shared } from './Investments.tsx';
import { LANE_TICKS, laneAt, roomTape } from './model.ts';
import { ProblemLine } from './Problem.tsx';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const ROOM = { '--tape-h': '5.5rem' } as CSSProperties;

/**
 * What the daily research says. The channel is the securities again, in order of the room research sees in
 * them: the most a year first, so its stretches say how much of the money is priced for 20%, for 15%, for
 * less, or for a loss, and what has no research is an outline at the end. Under it every researched company
 * on one line of prices measured against today's: the 2030 range hatched with its base target marked, and
 * the band of prices that would buy 15 to 20% a year. Beside them, the daily run, the companies it follows
 * and what each run changed.
 */
export function ResearchScene({ state, book, problem, onPick, onRetry }: Shared) {
  const { on } = useScene();
  const busy = useBusy();
  const action = useInvestments((s) => s.action);
  const [order, setOrder] = useState<'room' | 'name'>('room');
  const [hot, setHot] = useState<string | null>(null);

  const tape = useMemo(() => (book ? roomTape(book, hot) : undefined), [book, hot]);
  const reports = useMemo(() => (state ? researchOrder(state.reports, order) : []), [state, order]);
  const held = reports.filter((r) => r.held), others = reports.filter((r) => !r.held);
  const waiting = state ? state.schedule.watchlist.filter((s) => !state.reports.some((r) => r.symbol === s)) : [];
  const o = book?.outlook;
  const yearly = o && book ? perYear(o.today > 0 && o.covered > 0 ? o.base / o.today : undefined, book.years) : undefined;
  const at = hot ? state?.reports.find((r) => r.symbol === hot) : undefined;
  const weighted = reports.some((r) => r.entryBasis === 'weighted');
  const target = entryValue(at);
  const readoutCase = at?.entryBasis === 'weighted' && at.baseTarget != null ? `${money(at.baseTarget)} base` : entryAside(at);
  const run = () => { if (state?.connected && !busy) void action('research'); };
  useKeys({ r: run, R: run, ArrowDown: () => stepRow(1), ArrowUp: () => stepRow(-1), Escape: () => setHot(null) }, on);

  const shown = at ? entryCagr(at) : yearly;
  const blank = !state ? (problem ?? 'Loading investments') : state.reports.length === 0 ? 'no research yet' : undefined;
  const caption = blank ?? (at
    ? shown != null && at.currentPrice != null && target != null ? `a year for ${at.symbol}, from ${money(at.currentPrice)} to its ${entryLabel(at.entryBasis)}${at.entryBasis === 'weighted' ? ' value' : ''} of ${money(target)}` : `${at.symbol} has no 2030 target`
    : o && o.today > 0.5 ? `a year to the 2030 base targets, on ${dollars(o.today)} in securities` : 'no holdings read yet');

  return (
    <Scene id="research" name="Research" className={cx('lt-inv lt-inv-research', weighted && 'lt-inv-research--weighted')} tone={shown != null ? (shown < 0 ? 'neg' : shown >= 0.15 ? 'pos' : undefined) : undefined}
      figure={blank || shown == null ? '–' : <Rolling value={shown} format={(n) => rate(n, 1)} />} caption={caption}
      aside={state && (
        <div className="lt-inv-aside">
          <div className="lt-facts">
            {tape && o && <Fact label="Priced for 15% a year or more" tone={tape.roomy > 0.5 ? 'pos' : undefined}><strong>{dollars(tape.roomy)}</strong> in {plural(tape.roomyCount, 'company', 'companies')}</Fact>}
            {o && <Fact label="Research covers"><strong>{dollars(o.covered)}</strong> of {dollars(o.today)}</Fact>}
            {o && o.covered > 0 && <Fact label="At the 2030 base targets"><strong>{dollars(o.base)}</strong>, {dollars(o.bear)} to {dollars(o.bull)}</Fact>}
            {book?.stale && <Fact label="Out of date" tone="warn"><strong>Older than 8 days</strong></Fact>}
          </div>
          <div className="lt-inv-aside__set">
            <Tabs label="Order research by" value={order} onChange={setOrder} options={[{ value: 'room', label: 'Most room' }, { value: 'name', label: 'A to Z' }]} />
            <button type="button" className="btn btn--primary" disabled={!state.connected || busy} onClick={run} aria-keyshortcuts="R"><Icon name="refresh" />Run research now<Key>R</Key></button>
          </div>
        </div>
      )}>
      <Channel>
        <Gutter title="By room" label="the most a year first" />
        <Line>
          {tape ? <Spans scale={tape.scale} spans={tape.spans} /> : <div className="lt-spans" />}
          <Tape scale={tape?.scale ?? 1} pieces={tape?.pieces ?? []} labels="name" style={ROOM} className="lt-inv-tape" onHot={setHot}
            onPick={(id) => onPick(id)} />
          <Axis scale={tape?.scale ?? 1} count={8} />
        </Line>
        <Values figure={tape ? dollars(tape.roomy) : '–'} note="priced for 15% a year or more" tone={tape && tape.roomy > 0.5 ? 'pos' : undefined} />
      </Channel>

      <Ledger className="lt-inv-two">
        <div className="lt-inv-col lt-inv-rows">
          <ProblemLine onRetry={onRetry} />
          {state && reports.length + waiting.length > 0 && (
            <>
              <Row head name="Company" values={<><span>Now</span><span>Buys 20%</span><span>Buys 15%</span><span>{entryLabel(weighted ? 'weighted' : 'base')}</span><span>A year</span></>}>
                <div className="lt-ruler lt-ruler--axis" aria-hidden="true">
                  {LANE_TICKS.map((t) => <span key={t.m} className="lt-tick" style={{ left: pct(laneAt(t.m)) }}><span>{t.label}</span></span>)}
                </div>
              </Row>
              {held.map((r) => <ResearchRow key={r.symbol} r={r} hot={hot === r.symbol} onHot={(is) => setHot(is ? r.symbol : null)} onPick={onPick} />)}
              {(others.length > 0 || waiting.length > 0) && <div className="lt-inv-section"><h3 className="title">Not held</h3></div>}
              {others.map((r) => <ResearchRow key={r.symbol} r={r} tracked={state.schedule.watchlist.includes(r.symbol)} hot={hot === r.symbol} onHot={(is) => setHot(is ? r.symbol : null)} onPick={onPick} />)}
              {waiting.map((s) => <Row key={s} className="lt-inv-row" name={s} sub="Tracked, not researched yet" onClick={() => onPick(s)} />)}
              <div className="lt-legend lt-inv-legend">
                <span><span className="lt-legend__hatch lt-hatch" />2030 range</span>
                <span><span className="lt-legend__mark" />{weighted ? 'Weighted value' : 'Base target'}</span>
                {weighted && <span><span className="lt-inv-legend__case" />Base case</span>}
                <span><span className="lt-legend__solid" />Prices that buy 15 to 20% a year</span>
                <span><span className="lt-legend__line" />Today's price</span>
              </div>
            </>
          )}
          {state && reports.length + waiting.length === 0 && <p className="lt-inv-blank muted">No research yet</p>}
        </div>
        <div className="lt-inv-col lt-inv-side">
          {state && <Weekly state={state} />}
          {state && book && <Tracking state={state} book={book} onPick={onPick} />}
          {state && <Digests history={state.history} onPick={onPick} />}
        </div>
      </Ledger>

      <Readout show={on && !!at}>
        {at && (
          <>
            <span className="lt-readout__line"><strong>{at.symbol}</strong><span className="truncate">{at.name}</span>{at.currentPrice != null && <span className="num">{money(at.currentPrice)}</span>}</span>
            {target != null
              ? <span className="tiny num">2030: {money(target)} {at.entryBasis === 'weighted' ? 'weighted' : 'base'}{readoutCase && `, ${readoutCase}`}{at.bearTarget != null && at.bullTarget != null ? `, ${money(Math.min(at.bearTarget, at.bullTarget))} to ${money(Math.max(at.bearTarget, at.bullTarget))}` : ''}</span>
              : <span className="tiny">No 2030 target</span>}
            {at.buyAt15 != null && at.buyAt20 != null && <span className="tiny num">{money(at.buyAt20)} buys 20% a year, {money(at.buyAt15)} buys 15%</span>}
            {at.isStale && <span className="tiny">Research older than 8 days</span>}
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** One company: its 2030 range and its entry prices against today's price, and the prices themselves. */
function ResearchRow({ r, tracked, hot, onHot, onPick }: { r: InvestmentReport; tracked?: boolean; hot: boolean; onHot: (on: boolean) => void; onPick: (symbol: string) => void }) {
  const price = r.currentPrice;
  const target = entryValue(r);
  const otherValue = entryAside(r);
  const priced = price != null && price > 0;
  const at = (v: number) => laneAt(v / (price || 1));
  const yearly = entryCagr(r);
  const within = priced && r.buyAt15 != null && r.buyAt20 != null ? (price <= r.buyAt20 ? 2 : price <= r.buyAt15 ? 1 : 0) : 0;
  const lo = r.bearTarget != null && r.bullTarget != null ? Math.min(r.bearTarget, r.bullTarget) : undefined, hi = r.bearTarget != null && r.bullTarget != null ? Math.max(r.bearTarget, r.bullTarget) : undefined;
  const accepted = r.targetStatus === 'standing' ? reviewDay(r.acceptedAsOf ?? r.accepted?.asOf) : undefined;
  const note = accepted ? `Target of ${accepted}, no purchase price` : r.isStale ? 'Research older than 8 days'
    : r.baseTarget == null ? (r.kind === 'stock' ? 'Needs evidence, no purchase price' : 'Benchmark, outside the company count') : r.name;
  return (
    <Row className={cx('lt-inv-row', accepted && 'lt-inv-row--standing')} hot={hot} onHot={onHot} onClick={() => onPick(r.symbol)}
      name={<>{r.symbol}{!r.held && <span className={cx('lt-inv-pill', tracked && 'lt-inv-pill--on')}>{tracked ? 'Tracked' : standing(r)}</span>}</>}
      sub={<span className={accepted || r.isStale ? 'warn' : undefined}>{note}</span>}
      values={(
        <>
          <span>{price != null ? money(price) : '–'}</span>
          <span className={cx(within === 2 && 'pos lt-inv-strong')}>{r.buyAt20 != null ? money(r.buyAt20) : '–'}</span>
          <span className={cx(within >= 1 && 'pos lt-inv-strong')}>{r.buyAt15 != null ? money(r.buyAt15) : '–'}</span>
          <span>{target != null ? money(target) : '–'}{otherValue && <small className="lt-inv-entry-aside tiny muted">{otherValue}</small>}</span>
          <strong className={yearly == null ? 'muted' : yearly < 0 ? 'neg' : yearly >= 0.15 ? 'pos' : undefined}>{yearly != null ? rate(yearly) : '–'}</strong>
        </>
      )}>
      <div className="lt-inv-lane">
        {priced && lo != null && hi != null && <span className={cx('lt-inv-lane__range lt-hatch', hot && 'lt-hatch--live')} style={{ left: pct(at(lo)), width: pct(at(hi) - at(lo)) }} />}
        {priced && target != null && <span className={cx('lt-inv-lane__base', target < price && 'lt-inv-lane__base--down')} style={{ left: pct(at(target)) }} />}
        {priced && r.entryBasis === 'weighted' && r.baseTarget != null && <span className="lt-inv-lane__case" style={{ left: pct(at(r.baseTarget)) }} />}
        {priced && r.buyAt15 != null && r.buyAt20 != null && <span className={cx('lt-inv-lane__buy', within > 0 && 'lt-inv-lane__buy--in')} style={{ left: pct(at(r.buyAt20)), width: `max(0.25rem, ${pct(at(r.buyAt15) - at(r.buyAt20))})` }} />}
        {priced && <span className="lt-inv-lane__today" />}
      </div>
    </Row>
  );
}

/** The daily run: what it's doing, when it last ran and when it's due, and whether it runs by itself. */
function Weekly({ state }: { state: InvestmentState }) {
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  const job = state.job, last = state.history[0];
  return (
    <section className="lt-inv-panel">
      <h3 className="title">Daily research</h3>
      {job?.isRunning ? <p className="lt-inv-now"><span className="spinner" /> <span>{job.progress.replace(' · ', ', ')}</span></p>
        : job?.status === 'failed' ? <p className="lt-inv-now neg"><Icon name="error" fill /> <span>{job.kind === 'research' ? 'The last research run' : 'The last refresh'} failed {stamp(job.finishedAt ?? job.startedAt)}. {job.progress}</span></p>
        : job?.status === 'partial' ? <p className="lt-inv-now warn"><Icon name="warning" fill /> <span>{job.progress}</span></p> : null}
      {job && job.errors.length > 0 && (
        <details className="lt-inv-fold">
          <summary className="small warn">{plural(job.errors.length, job.kind === 'research' ? 'research gap' : 'problem')} in the last {job.kind === 'research' ? 'run' : 'refresh'}</summary>
          <ul>{job.errors.map((e) => <li key={e} className="tiny warn">{e}</li>)}</ul>
        </details>
      )}
      <div className="lt-inv-list">
        <Fact label="Last ran">{last ? <><strong>{stamp(last.asOf, { weekday: true })}</strong></> : <strong>Not yet</strong>}</Fact>
        <Fact label="Next run"><strong>{state.schedule.weeklyEnabled ? stamp(state.schedule.nextRunAt, { weekday: true }) : 'Paused'}</strong></Fact>
      </div>
      {last && <p className="small muted">{last.changes.length ? `${plural(last.changes.length, 'company', 'companies')} reviewed` : 'No company could be reviewed'}; {state.companyCount} of {state.companyLimit} companies held</p>}
      <Toggle label="Every market day, 8:30 AM & 5 PM Eastern" value={state.schedule.weeklyEnabled} onChange={(value) => { if (!busy) void action('settings', { weeklyEnabled: String(value) }); }} />
    </section>
  );
}

/** The companies the daily run follows beyond what's held: add one by its ticker, or let one go. */
function Tracking({ state, book, onPick }: { state: InvestmentState; book: Book; onPick: (symbol: string) => void }) {
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  const [symbol, setSymbol] = useState('');
  const typed = symbol.trim().toUpperCase();
  const list = state.schedule.watchlist;
  const track = async () => { if (!(await action('settings', { addSymbol: typed }))) setSymbol(''); };
  return (
    <section className="lt-inv-panel">
      <h3 className="title">Tracked candidates</h3>
      {list.length === 0 && <p className="small faint">None</p>}
      {list.map((s) => (
        <div key={s} className="lt-inv-tracked">
          <button type="button" className="lt-inv-link" onClick={() => onPick(s)}><strong>{s}</strong></button>
          <span className="tiny muted truncate">{book.bySymbol.get(s)?.name ?? state.reports.find((r) => r.symbol === s)?.name ?? ''}</span>
          <button type="button" className="btn btn--small" disabled={busy} onClick={() => void action('settings', { removeSymbol: s })}>Remove</button>
        </div>
      ))}
      <form className="lt-inv-track" onSubmit={(e) => { e.preventDefault(); if (typed && !busy) void track(); }}>
        <input className="input" type="text" value={symbol} placeholder="Ticker" aria-label="Track a company by ticker" autoCapitalize="characters" autoCorrect="off" spellCheck={false} onChange={(e) => setSymbol(e.target.value.toUpperCase())} />
        <button type="submit" className="btn" disabled={!typed || busy}>Track</button>
      </form>
    </section>
  );
}

/** Each finished run: what it couldn't establish, and every target with what moved it. */
function Digests({ history, onPick }: { history: InvestmentDigest[]; onPick: (symbol: string) => void }) {
  return (
    <section className="lt-inv-panel">
      <h3 className="title">Digests</h3>
      {history.length === 0 && <p className="small faint">None</p>}
      {history.map((d) => {
        const reviewed = d.changes.some((c) => c.outcome);
        const heading = reviewed || d.kind === 'methodBreak' || d.kind === 'rates' ? runHeading(d) : d.changes.length ? plural(d.changes.length, 'company', 'companies') : 'none reviewed';
        const changes = reviewed ? byOutcome(d.changes) : d.changes;
        return (
          <details key={d.id} className="lt-inv-fold lt-inv-fold--run">
            <summary><strong>{stamp(d.asOf, { weekday: true })}</strong><span className="small muted">{heading}{d.errors.length ? `, ${plural(d.errors.length, 'gap')}` : ''}</span></summary>
            {d.errors.length > 0 && <ul>{d.errors.map((e) => <li key={e} className="tiny warn">{e}</li>)}</ul>}
            {changes.map((c, i) => (
              <details key={c.symbol} className={cx('lt-inv-fold', c.outcome && 'lt-inv-fold--review')}
                style={c.outcome ? { '--rv-i': i } as CSSProperties : undefined}>
                {c.outcome ? <DigestSummary change={c} /> : (
                  <summary>
                    <strong>{c.symbol}</strong>
                    {c.baseTarget != null
                      ? <span className="small num">{money(c.baseTarget)}<span className="muted">{c.previousTarget != null ? `, was ${money(c.previousTarget)}${c.targetChangePct != null ? ` (${rate(c.targetChangePct / 100, 1)})` : ''}` : ', first target'}</span></span>
                      : <span className="small muted">no target</span>}
                  </summary>
                )}
                {c.outcome && <ReviewDetail change={c} on={d.asOf} />}
                {(!c.outcome || c.changed) && <p className="small">{localTimes(c.changed, d.asOf)}</p>}
                {(!c.outcome || c.why) && <p className="small muted">{localTimes(c.why, d.asOf)}</p>}
                <div><button type="button" className="btn btn--small" onClick={() => onPick(c.symbol)}><Icon name="article" />Read {c.symbol}</button></div>
              </details>
            ))}
            {reviewed && <LaneLegend />}
          </details>
        );
      })}
    </section>
  );
}

function DigestSummary({ change }: { change: InvestmentChange }) {
  const value = entryValue(change);
  const previous = change.previousEntryValue ?? change.previousTarget;
  const move = change.entryChangePct ?? change.targetChangePct;
  const moved = hasEntryMove(change.outcome) && move != null && move !== 0 && previous != null;
  return (
    <summary>
      <div className="lt-inv-review-summary">
        <div className="lt-inv-review-line">
          <strong>{change.symbol}</strong>
          <span className="small"><Outcome change={change} /></span>
          {value != null && <span className="lt-inv-review-value small num">
            {(moved || change.outcome === 'methodBreak' || change.outcome === 'rates') && previous != null && `${money(previous)} → `}{money(value)}{moved && ` (${rate(move / 100, 1)})`}
          </span>}
        </div>
        <ReviewLane lane={laneOf(change, 'row')} form="row" draw />
        <ReviewFacts change={change} form="row" />
      </div>
    </summary>
  );
}
