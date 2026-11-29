import { Factors, MarketView } from '../../app/investments/Prospects.tsx';
import { PastResearch, usePast } from '../../app/investments/Past.tsx';
import { useMemo, type CSSProperties } from '@ledger/view';
import {
  beta2, day, entryCagr, entryDetail, entryLabel, entryValue, entryVerdict, fundHolding, latestDigestChange, localTimes, perYear, rate,
  researchOrder, reviewDay, shares, SOURCE_KIND, stamp, standing, totalReturnWords, underwriteWords, WITH_DIVIDENDS,
} from '../../app/investments/model.ts';
import { CaseTable, LastReview, ValuationDetails, Watching } from '../../app/investments/Review.tsx';
import { ReportText } from '../../app/investments/ReportText.tsx';
import { useBusy, useInvestments } from '../../app/investments/workspace.ts';
import { dollars, money, share } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem, useSize } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Ruler, Scene, spaced, Tape, useKeys, useReel, useScene, Values, type Piece, type Tick } from '../kit.tsx';
import type { Shared } from './Investments.tsx';
import { fundTone } from './model.ts';
import { ProblemLine } from './Problem.tsx';

const PRICE = { '--tape-h': '4.5rem' } as CSSProperties;
const HOLD = { '--tape-h': '2.75rem' } as CSSProperties;

/**
 * One company's research, a place of its own on the reel (`/investments/ACME`). The channel is the
 * judgment drawn: a share's price today as a solid length, hatching out to the hopeful 2030 case with the
 * base target as the mark and the cautious case as the notch, the prices that would buy 15 and 20% a year
 * ticked along its top; under it, what you hold of it, on the same marks in dollars. Below, the written
 * underwrite to read, beside what changed, the risks, the valuation and the sources.
 */
export function ReportScene({ state, book, problem, symbol, id, onPick, onTrade, onEditBet, onRetry }: Shared & {
  /** The company on show, and the scene's part of the address (the ticker as it was typed). */
  symbol: string | null;
  id: string;
}) {
  const { on } = useScene();
  const reel = useReel();
  const rem = useRem();
  const [line, { width }] = useSize<HTMLDivElement>();
  const busy = useBusy();
  const action = useInvestments((s) => s.action);
  const report = symbol ? state?.reports.find((r) => r.symbol === symbol) : undefined;
  const past = usePast(symbol ?? '', report?.asOf);
  const latestReview = state && symbol ? latestDigestChange(state.history, symbol) : undefined;
  const latest = latestReview?.change.outcome === 'failed' ? latestReview : undefined;
  const reviewAsOf = latest?.asOf ?? (report?.review ? report.asOf : undefined);
  const accepted = report?.targetStatus === 'standing' ? reviewDay(report.acceptedAsOf ?? report.accepted?.asOf) : undefined;
  const position = symbol && book ? book.positions.get(symbol) : undefined;
  // A fund that is opened up into its holdings isn't a holding of its own; here it is shown as the position it is.
  const holding = symbol && book ? book.bySymbol.get(symbol) ?? (position?.value != null ? fundHolding(position, book) : undefined) : undefined;
  const tracked = !!symbol && !!state?.schedule.watchlist.includes(symbol);
  const kind = report?.kind ?? position?.kind ?? 'stock';
  const tradable = !!symbol && kind !== 'crypto' && symbol !== 'BTC';
  const price = position?.price ?? report?.currentPrice;
  const name = report?.name ?? holding?.name ?? symbol ?? '';
  const color = holding?.color ?? 'var(--accent)';

  // The companies in the order they're read: the most room first.
  const list = useMemo(() => (state ? researchOrder(state.reports, 'room').map((r) => r.symbol) : []), [state]);
  const step = (by: 1 | -1) => {
    if (!list.length) return;
    const at = symbol ? list.indexOf(symbol) : -1;
    onPick(list[(Math.max(0, at) + by + list.length) % list.length]);
  };
  const buy = () => { if (tradable && state?.connected && !busy) onTrade({ symbol: symbol!, side: 'buy' }); };
  const sell = () => { if (tradable && position && state?.connected && !busy) onTrade({ symbol: symbol!, side: 'sell' }); };
  // Escape leaves the report for the book, as closing it does on the desk.
  useKeys({ '[': () => step(-1), ']': () => step(1), b: buy, B: buy, x: sell, X: sell, Escape: () => reel.go(0) }, on);

  const base = report?.baseTarget;
  const target = entryValue(report);
  const weighted = report?.entryBasis === 'weighted';
  const standingValue = weighted && report.targetStatus === 'standing';
  const buy15 = standingValue ? undefined : report?.buyAt15;
  const buy20 = standingValue ? undefined : report?.buyAt20;
  const lo = report?.bearTarget != null && report.bullTarget != null ? Math.min(report.bearTarget, report.bullTarget) : undefined;
  const hi = report?.bearTarget != null && report.bullTarget != null ? Math.max(report.bearTarget, report.bullTarget) : undefined;
  const scale = Math.max(1e-9, price ?? 0, hi ?? 0, target ?? 0, buy15 ?? 0) * 1.07;
  const named = (ticks: Tick[]): Tick[] => {
    const sorted = [...ticks].sort((a, b) => a.at - b.at);
    const keep = spaced(sorted, scale, width, 8.5 * rem, (t) => !!t.on || !!t.read);
    return sorted.map((t) => (keep.has(t) ? t : { ...t, label: undefined }));
  };
  const entry = named([
    ...(price != null ? [{ at: price, label: `${money(price)} today`, on: true }] : []),
    ...(buy20 != null ? [{ at: buy20, label: `${money(buy20)} buys 20%` }] : []),
    ...(buy15 != null ? [{ at: buy15, label: `${money(buy15)} buys 15%` }] : []),
  ]);
  const weights = report?.weights;
  const weight = (key: 'bear' | 'base' | 'bull') => weights ? ` ${weights[key]}%` : '';
  const caseTicks = [
    ...(lo != null ? [{ at: lo, label: `${money(lo)} cautious${weight('bear')}`, ahead: true }] : []),
    ...(base != null ? [{ at: base, label: `${money(base)} base${weight('base')}`, read: !weighted }] : []),
    ...(weighted && target != null ? [{ at: target, label: `${money(target)} weighted`, read: true }] : []),
    ...(hi != null ? [{ at: hi, label: `${money(hi)} hopeful${weight('bull')}`, ahead: true }] : []),
  ];
  const cases = weighted ? caseTicks : named(caseTicks);

  const h = holding;
  const yearly = entryCagr(report) ?? (h && book ? perYear(h.base, book.years) : undefined);
  const holdPieces: Piece[] = h ? [{ id: 'direct', amount: h.direct, color, label: 'Held directly' }, { id: 'fund', amount: h.fund, color: fundTone(color), label: 'Inside the fund' }] : [];
  const holdScale = h ? Math.max(1, h.value, h.value * Math.max(h.bear ?? 1, h.bull ?? 1, h.base ?? 1)) * 1.07 : 1;
  const verdict = report && !standingValue ? entryVerdict(report, price) : undefined;
  const targetDetail = report && entryDetail(report);
  const withDividends = totalReturnWords(report?.totalReturn);
  const blank = !state ? (problem ?? 'Loading investments') : !symbol ? 'no company picked' : undefined;

  return (
    <Scene id={id} name={symbol ?? 'Report'} className="lt-inv lt-inv-report" tone={yearly != null ? (yearly < 0 ? 'neg' : yearly >= 0.15 ? 'pos' : undefined) : undefined}
      figure={blank ? '–' : yearly != null ? <Rolling key="yearly" value={yearly} format={(n) => rate(n, 1)} /> : price != null ? <Rolling key="price" value={price} format={money} /> : '–'}
      caption={blank ?? (yearly != null && price != null && target != null ? `a year for ${name}, from ${money(price)} today to ${money(target)} at the end of 2030`
        : price != null ? `a share of ${name} today; no 2030 target` : `${name}: no price yet`)}
      aside={state && symbol && (
        <div className="lt-inv-aside">
          <div className="lt-facts">
            <Fact label={report ? `Researched ${stamp(report.asOf)}` : 'Research'} tone={accepted || report?.isStale ? 'warn' : undefined}>
              {accepted ? `Needs evidence: target of ${accepted}, no purchase price` : <>
                <strong>{report ? standing(report) : h ? (h.direct > 0.005 ? 'Held' : 'Inside the fund only') : 'Not held'}</strong>{report?.isStale ? ', older than 8 days' : !report ? ', none yet' : ''}
              </>}
            </Fact>
            {report && target != null && (
              <Fact label={weighted ? `${entryLabel(report.entryBasis)} value` : '2030 base target'}><strong>{money(target)}</strong>{targetDetail && `, ${targetDetail}`}</Fact>
            )}
            {verdict && <Fact label="Today's price" tone={verdict.tone}><strong>{price != null && report?.buyAt20 != null && price <= report.buyAt20 ? 'Under the 20% price' : price != null && report?.buyAt15 != null && price <= report.buyAt15 ? 'Buys 15 to 20%' : `${share((price ?? 0) / (report?.buyAt15 || 1) - 1)} above the 15% price`}</strong></Fact>}
            {withDividends && <Fact label={WITH_DIVIDENDS}><strong>{withDividends}</strong></Fact>}
          </div>
          <div className="lt-inv-aside__set">
            <span className="lt-inv-steps">
              <button type="button" className="lt-inv-step" onClick={() => step(-1)} disabled={list.length < 2} aria-label="The company before" aria-keyshortcuts="["><Icon name="chevron_left" /><Key>[</Key></button>
              <button type="button" className="lt-inv-step" onClick={() => step(1)} disabled={list.length < 2} aria-label="The company after" aria-keyshortcuts="]"><Key>]</Key><Icon name="chevron_right" /></button>
            </span>
            {(!report || (!report.held && report.kind === 'stock')) && kind === 'stock' && (tracked
              ? <button type="button" className="btn" disabled={busy} onClick={() => void action('settings', { removeSymbol: symbol })}>Stop tracking</button>
              : <button type="button" className="btn" disabled={busy} onClick={() => void action('settings', { addSymbol: symbol })}><Icon name="add" />Track {symbol}</button>)}
            {tradable && position && <button type="button" className="btn" disabled={!state.connected || busy} onClick={sell} aria-keyshortcuts="X">Sell<Key>X</Key></button>}
            {tradable && <button type="button" className="btn btn--primary" disabled={!state.connected || busy} onClick={buy} aria-keyshortcuts="B">Buy<Key>B</Key></button>}
          </div>
        </div>
      )}>
      <Channel>
        <Gutter title="A share" label={target != null ? 'today, and the end of 2030' : 'today'} />
        <Line ref={line}>
          <Ruler side="above" scale={scale} ticks={entry} />
          <Tape key={symbol ?? ''} scale={scale} pieces={price != null ? [{ id: 'today', amount: price, color }] : []} ahead={hi} limit={target} target due={lo} style={PRICE} />
          {weighted
            ? <div className="lt-inv-ruler--weighted"><Ruler side="below" scale={scale} ticks={cases} /></div>
            : <Ruler side="below" scale={scale} ticks={cases} />}
        </Line>
        <Values className="lt-values--facts">
          {buy20 != null && buy15 != null && <Fact label="Buys 20% and 15% a year"><strong>{money(buy20)}</strong> and {money(buy15)}</Fact>}
          {lo != null && hi != null && <Fact label="2030 range"><strong>{money(lo)}</strong> to {money(hi)}</Fact>}
          {report?.quoteAt && <span className="tiny faint">Quote {stamp(report.quoteAt)}</span>}
        </Values>

        {h && (
          <>
            <Gutter title="You hold" label={position ? `${shares(position.quantity)} ${position.quantity === 1 ? 'share' : 'shares'}` : 'inside the fund only'} />
            <Line>
              <Tape key={symbol ?? ''} scale={holdScale} pieces={holdPieces} labels="name" style={HOLD}
                ahead={h.base != null ? h.value * Math.max(h.bear!, h.bull!) : undefined} limit={h.base != null ? h.value * h.base : undefined} target
                due={h.base != null ? h.value * Math.min(h.bear!, h.bull!) : undefined} />
              <Axis scale={holdScale} count={8} />
            </Line>
            <Values figure={dollars(h.value)} note={`${share(h.weight, 1)} of the account${h.base != null ? `, ${dollars(h.value * h.base)} at the base target` : ''}`} />
          </>
        )}
      </Channel>

      <Ledger className="lt-inv-two lt-inv-two--read">
        <div className="lt-inv-col lt-inv-read">
          <ProblemLine onRetry={onRetry} />
          {report ? (
            <>
              {report.underwriteAsOf && <p className="small muted">{underwriteWords(report.underwriteAsOf)}</p>}
              <p className="lt-inv-summary">{localTimes(report.summary, report.asOf)}</p>
              <ReportText text={report.report} on={report.underwriteAsOf ?? report.asOf} />
            </>
          ) : state && symbol ? (
            <p className="lt-inv-blank muted">No research for {symbol} yet{kind === 'stock' && state.schedule.weeklyEnabled && tracked ? `; the next run is ${stamp(state.schedule.nextRunAt, { weekday: true })}` : ''}</p>
          ) : null}
        </div>
        <div className="lt-inv-col lt-inv-side">
          {h && (
            <section className="lt-inv-panel">
              <h3 className="title">Where it counts</h3>
              <div className="lt-inv-betline">
                <span className="lt-swatch" style={{ '--c': h.color } as CSSProperties} /><strong>{h.bet}</strong>
                {position && position.symbol !== 'SPYG' && (
                  <button type="button" className="iconbtn" disabled={busy} aria-label={`Change ${position.symbol}'s bet`} title={`Change ${position.symbol}'s bet`} onClick={() => onEditBet(position)}><Icon name="sell" /></button>
                )}
              </div>
              <p className="small muted">{position?.profile ? `${position.profile.sector}, ${position.profile.industry}` : h.sector}{position?.bet ? `; bet ${position.bet.source === 'custom' ? 'assigned by you' : 'suggested'}` : ''}</p>
              <p className="small num">{position ? `${money(h.direct)} held directly` : 'None held directly'}{h.fund > 0.005 ? `, ${money(h.fund)} inside the fund` : ''}</p>
              {h.base != null && <p className="small num">{dollars(h.value * h.base)} at the 2030 base target; {dollars(h.value * Math.min(h.bear!, h.bull!))} cautious, {dollars(h.value * Math.max(h.bear!, h.bull!))} hopeful</p>}
              {h.beta
                ? <p className="small num"><strong>{beta2(h.beta.value)}</strong> beta against SPY, {share(h.beta.annualizedVolatility, 1)} yearly volatility; {h.beta.observations} weekly returns to {day(h.beta.endDate)}, R² {h.beta.rSquared.toFixed(2)}</p>
                : <p className="small muted">No verified price history, so no beta</p>}
            </section>
          )}
          {report && (
            <>
              <section className="lt-inv-panel">
                {reviewAsOf ? (
                  <>
                    <div className="lt-inv-review-heading">
                      <h3 className="title">Last review</h3>
                      <time className="small muted num" dateTime={reviewAsOf}>{stamp(reviewAsOf)}</time>
                    </div>
                    <LastReview key={`${report.symbol}:${reviewAsOf}`} report={report} latest={latest} />
                  </>
                ) : <h3 className="title">What changed and why</h3>}
                <p>{localTimes(report.changed, report.asOf)}</p>
                <p className="muted">{localTimes(report.why, report.asOf)}</p>
                <p className="small muted"><strong>Evidence confidence.</strong> {localTimes(report.confidence, report.asOf)}</p>
              </section>
              {past.length > 0 && (
                <section className="lt-inv-panel">
                  <h3 className="title">Run by run</h3>
                  <PastResearch symbol={report.symbol} runs={past} />
                </section>
              )}
              {report.market && (
                <section className="lt-inv-panel">
                  <h3 className="title">Market and share</h3>
                  <MarketView market={report.market} sources={report.sources} />
                </section>
              )}
              {!!report.factors?.length && (
                <section className="lt-inv-panel">
                  <h3 className="title">What weighs on the outlook</h3>
                  <Factors factors={report.factors} sources={report.sources} />
                </section>
              )}
              {!!report.watches?.length && (
                <section className="lt-inv-panel">
                  <h3 className="title">Watching</h3>
                  <Watching report={report} />
                </section>
              )}
              <section className="lt-inv-panel">
                <h3 className="title">Risks and missing evidence</h3>
                <p>{localTimes(report.risks, report.asOf)}</p>
                {report.gaps.length > 0 && <ul className="lt-inv-gaps">{report.gaps.map((g) => <li key={g} className="small warn">{localTimes(g, report.asOf)}</li>)}</ul>}
              </section>
              <section className="lt-inv-panel">
                <h3 className="title">Valuation assumptions</h3>
                <CaseTable report={report} className="lt-inv-cases" baseClassName="lt-inv-cases__base" empty="No valuation model" />
                <ValuationDetails report={report} />
                {report.valuation.assumptions && <p className="small">{localTimes(report.valuation.assumptions, report.asOf)}</p>}
                {report.valuation.crossCheck && <p className="small muted">{localTimes(report.valuation.crossCheck, report.asOf)}</p>}
              </section>
              <section className="lt-inv-panel">
                <h3 className="title">Research sources</h3>
                <ul className="lt-inv-sources">
                  {report.sources.filter((s) => s.url.startsWith('https://')).map((s) => (
                    <li key={s.id}>
                      <a href={s.url} target="_blank" rel="noreferrer noopener">
                        <span className="lt-inv-sources__id num">{s.id}</span>
                        <span className="lt-inv-sources__text"><span>{s.title}</span><span className="tiny muted">{SOURCE_KIND[s.kind] ?? s.kind}, {s.publishedAt ? day(s.publishedAt) : 'undated background'}</span></span>
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      </Ledger>
    </Scene>
  );
}
