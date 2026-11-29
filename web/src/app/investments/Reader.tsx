import { useEffect, type CSSProperties, type ReactNode } from '@ledger/view';
import type { InvestmentPosition, InvestmentReport, InvestmentState } from '../../core/index.ts';
import { dollars, money, share } from '../../ui/format.ts';
import { cx, Icon, Panel, Pill } from '../../ui/kit.tsx';
import { beta2, day, entryAside, entryCagr, entryLabel, entryValue, entryVerdict, fundHolding, latestDigestChange, localTimes, perYear, rate, reviewDay, shares, SOURCE_KIND, stamp, standing, targetChangeDetail, totalReturnWords, underwriteWords, WITH_DIVIDENDS, type Book, type Holding } from './model.ts';
import { ReportText } from './ReportText.tsx';
import { PastResearch, usePast } from './Past.tsx';
import { Factors, MarketView } from './Prospects.tsx';
import { CaseTable, LastReview, ValuationDetails, Watching } from './Review.tsx';
import { Scale } from './Scale.tsx';
import { useBusy, useInvestments } from './workspace.ts';

/**
 * One company's research as a page to read, beside the portfolio rather than in place of it. The head is
 * the judgment: today's price, the three 2030 values and the two entry prices on one drawn scale. Under it,
 * the written underwrite, with what changed, the risks, the valuation and the sources alongside.
 */
export function Reader({ symbol, state, book, wide, onWide, onClose, onTrade, onEditBet }: {
  symbol: string;
  state: InvestmentState;
  book: Book;
  /** The drawer covers the whole area instead of standing beside the portfolio. */
  wide: boolean;
  onWide: (wide: boolean) => void;
  onClose: () => void;
  onTrade: (symbol: string, side: 'buy' | 'sell') => void;
  onEditBet: (position: InvestmentPosition) => void;
}) {
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  const report = state.reports.find((r) => r.symbol === symbol);
  const latestReview = latestDigestChange(state.history, symbol);
  const latest = latestReview?.change.outcome === 'failed' ? latestReview : undefined;
  const hasReview = report && (latest || report.review?.outcome);
  const past = usePast(symbol, report?.asOf);
  const position = book.positions.get(symbol);
  // A fund that is opened up into its holdings isn't a block of its own; here it is shown as the position it is.
  const holding = book.bySymbol.get(symbol) ?? (position?.value != null ? fundHolding(position, book) : undefined);
  const tracked = state.schedule.watchlist.includes(symbol);
  const kind = report?.kind ?? position?.kind ?? 'stock';
  const tradable = kind !== 'crypto' && symbol !== 'BTC';
  const price = position?.price ?? report?.currentPrice;
  const yearly = entryCagr(report);
  const target = entryValue(report);
  const weighted = report?.entryBasis === 'weighted';
  const standingValue = weighted && report.targetStatus === 'standing';
  const name = report?.name ?? holding?.name ?? symbol;

  // Escape closes the reading view, unless a dialog over it is using the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.dialog')) return;
      if (e.key === 'Escape') onClose();
      // W widens the drawer over the portfolio, or brings it back beside it; never while typing.
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === 'w' || e.key === 'W') && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) onWide(!wide);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onWide, wide]);

  return (
    <div key={symbol} className="reader__page" style={{ '--c': holding?.color ?? 'var(--inv-neutral)' } as CSSProperties}>
      <header className="reader__head stage">
        <div className="reader__bar">
          <button type="button" className="iconbtn" onClick={onClose} aria-label="Close the research" title="Close (Esc)"><Icon name="close" /></button>
          <button type="button" className="iconbtn reader__widen" aria-pressed={wide} onClick={() => onWide(!wide)}
            aria-label={wide ? 'Stand the research beside the portfolio' : 'Widen the research over the portfolio'} title={wide ? 'Narrow (W)' : 'Widen (W)'}>
            <Icon name={wide ? 'close_fullscreen' : 'open_in_full'} />
          </button>
          <h2 className="reader__symbol display">{symbol}</h2>
          <span className="reader__name truncate">{name === symbol ? '' : name}</span>
          {report && <Pill tone={report.held ? 'var(--pos)' : undefined}>{standing(report)}</Pill>}
          {!report && holding && <Pill>{holding.direct > 0.005 ? 'Held' : 'Inside SPYG only'}</Pill>}
          {report?.isStale && <Pill tone="var(--warn)" icon="history">Older than 8 days</Pill>}
          <span className="spacer" />
          {tradable && (
            <>
              <button type="button" className="btn btn--primary" disabled={!state.connected || busy} title={state.connected ? undefined : 'Connect Robinhood to trade.'} onClick={() => onTrade(symbol, 'buy')}>Buy</button>
              {position && <button type="button" className="btn" disabled={!state.connected || busy} onClick={() => onTrade(symbol, 'sell')}>Sell</button>}
            </>
          )}
        </div>

        {report ? <p className="reader__summary">{localTimes(report.summary, report.asOf)}</p> : (
          <p className="reader__summary muted">No research for {symbol} yet.</p>
        )}

        {price != null && price > 0 ? (
          <Scale id={symbol} large quiet today={price} todayWord="today" format={money}
            bear={report?.bearTarget} base={report?.baseTarget} bull={report?.bullTarget}
            weighted={weighted ? target : undefined} weights={report?.weights}
            baseNote={yearly != null ? `${rate(yearly, 1)} a year from today's price` : undefined}
            marks={!standingValue && report?.buyAt15 != null && report.buyAt20 != null ? [{ value: report.buyAt15, label: 'buys 15% a year' }, { value: report.buyAt20, label: 'buys 20% a year' }] : []} />
        ) : target != null ? (
          <p className="small muted">{weighted ? `${entryLabel(report.entryBasis)} value` : '2030 base target'} {money(target)}. No current price to measure it against.</p>
        ) : null}

        {report && <Verdict report={report} price={price} />}
        {holding && <Position holding={holding} position={position} years={book.years} busy={busy} onEditBet={onEditBet} />}

        {(!report || (!report.held && report.kind === 'stock')) && kind === 'stock' && (
          <div className="reader__track">
            {tracked ? (
              <>
                <span className="small muted">{symbol} is tracked.</span>
                <button type="button" className="btn btn--small" disabled={busy} onClick={() => void action('settings', { removeSymbol: symbol })}>Stop tracking {symbol}</button>
              </>
            ) : (
              <>
                {report && <span className="small muted">{symbol} was a new idea in a daily run and isn't tracked.</span>}
                <button type="button" className="btn btn--small" disabled={busy} onClick={() => void action('settings', { addSymbol: symbol })}><Icon name="add" />Track {symbol}</button>
              </>
            )}
          </div>
        )}
      </header>

      {!report && (
        <div className="reader__body reader__body--none">
          <Panel title="Nothing to read yet">
            {kind === 'stock' && (
              <p className="empty">Track {symbol} and the next daily run{state.schedule.weeklyEnabled ? `, ${stamp(state.schedule.nextRunAt, { weekday: true })},` : ''} writes its underwrite.</p>
            )}
          </Panel>
        </div>
      )}
      {report && (
        <div className="reader__rest">
        {/* How the judgment has moved, across the reader's whole width: it needs the room for its chart and rows. */}
        {past.length > 0 && (
          <section className="reader__past" aria-label="Research run by run">
            <h3 className="title">Run by run</h3>
            <PastResearch symbol={symbol} runs={past} />
          </section>
        )}
        <div className="reader__body">
          <Panel title="Company underwrite" detail={underwriteWords(report.underwriteAsOf) ?? `researched ${stamp(report.asOf)}`} scroll className="reader__report">
            <ReportText text={report.report} on={report.underwriteAsOf ?? report.asOf} />
          </Panel>
          <div className="reader__side">
            <Section title={hasReview ? 'Last review' : 'What changed and why'}
              detail={hasReview ? stamp(latest?.asOf ?? report.asOf) : undefined}>
              {hasReview && <LastReview report={report} latest={latest} />}
              <p>{localTimes(report.changed, report.asOf)}</p>
              <p className="muted">{localTimes(report.why, report.asOf)}</p>
              <p className="small muted"><strong>Evidence confidence.</strong> {localTimes(report.confidence, report.asOf)}</p>
            </Section>
            {report.market && <Section title="Market and share"><MarketView market={report.market} sources={report.sources} /></Section>}
            {!!report.factors?.length && <Section title="What weighs on the outlook"><Factors factors={report.factors} sources={report.sources} /></Section>}
            {!!report.watches?.length && <Section title="Watching"><Watching report={report} /></Section>}
            <Section title="Risks and missing evidence">
              <p>{localTimes(report.risks, report.asOf)}</p>
              {report.gaps.length > 0 && (
                <ul className="reader__gaps">
                  {report.gaps.map((g) => <li key={g} className="small warn">{localTimes(g, report.asOf)}</li>)}
                </ul>
              )}
            </Section>
            <Section title="Valuation assumptions">
              <CaseTable report={report} className="cases" baseClassName="cases__base" empty="No valuation model: the evidence didn't support one." />
              <ValuationDetails report={report} />
              {report.valuation.assumptions && <p className="small">{localTimes(report.valuation.assumptions, report.asOf)}</p>}
              {report.valuation.crossCheck && <p className="small muted">{localTimes(report.valuation.crossCheck, report.asOf)}</p>}
            </Section>
            <Section title="Research sources">
              <ul className="reader__sources">
                {report.sources.filter((s) => s.url.startsWith('https://')).map((s) => (
                  <li key={s.id}>
                    <a href={s.url} target="_blank" rel="noreferrer noopener" className="source">
                      <span className="source__id num">{s.id}</span>
                      <span className="source__text">
                        <span>{s.title}</span>
                        <span className="tiny muted">{SOURCE_KIND[s.kind] ?? s.kind}, {s.publishedAt ? day(s.publishedAt) : 'undated background'}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <section className="reader__section">
      {detail ? (
        <header className="reader__section-head">
          <h3 className="title">{title}</h3>
          <span className="small muted num">{detail}</span>
        </header>
      ) : <h3 className="title">{title}</h3>}
      {children}
    </section>
  );
}

/** The figures behind the scale, and how today's price sits against the entry prices. */
function Verdict({ report, price }: { report: InvestmentReport; price: number | undefined }) {
  const target = entryValue(report);
  const weighted = report.entryBasis === 'weighted';
  if (target == null) {
    return <p className="small muted">{report.kind === 'stock' ? 'Needs evidence, so there is no target and no purchase price.' : 'Benchmark research, outside the 25-company goal. No target is set for it.'} Researched {stamp(report.asOf)}.</p>;
  }
  const standingValue = weighted && report.targetStatus === 'standing';
  const buy15 = standingValue ? undefined : report.buyAt15, buy20 = standingValue ? undefined : report.buyAt20;
  const entry = standingValue ? undefined : entryVerdict(report, price);
  const withDividends = totalReturnWords(report.totalReturn);
  const targetDay = report.targetStatus === 'standing' ? reviewDay(report.acceptedAsOf ?? report.accepted?.asOf) : undefined;
  return (
    <dl className="reader__figures">
      <Figure label={weighted ? `${entryLabel(report.entryBasis)} value` : '2030 base target'} value={money(target)}
        detail={weighted ? entryAside(report) : targetDay ?? targetChangeDetail(report, money)} />
      <Figure label="Buy for 20% a year" value={buy20 != null ? money(buy20) : targetDay ? '–' : 'Unavailable'} />
      <Figure label="Buy for 15% a year" value={buy15 != null ? money(buy15) : targetDay ? '–' : 'Unavailable'} />
      <div className="reader__words">
        {withDividends && <span className="small">{WITH_DIVIDENDS} <strong className="num">{withDividends}</strong></span>}
        {entry && <span className={cx('small', entry.tone)}>{entry.text}</span>}
        {targetDay && <span className="small warn">Needs evidence: target of {targetDay}, no purchase price</span>}
        {report.isStale && <span className="small warn">Research is older than 8 days. Refresh before using an entry price.</span>}
        <span className="tiny muted">
          {report.quoteAt ? `Quote ${stamp(report.quoteAt)}. ` : ''}Research {stamp(report.asOf)}.
        </span>
      </div>
    </dl>
  );
}

function Figure({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="reader__figure">
      <dt className="label">{label}</dt>
      <dd className="figure num">{value}</dd>
      {detail && <dd className="tiny muted num">{detail}</dd>}
    </div>
  );
}

/** What you hold of it: how much, where it counts, and how it has moved with the market. */
function Position({ holding: h, position, years, busy, onEditBet }: { holding: Holding; position: InvestmentPosition | undefined; years: number; busy: boolean; onEditBet: (position: InvestmentPosition) => void }) {
  const yearly = perYear(h.base, years);
  return (
    <dl className="reader__position">
      <div>
        <dt className="label">You hold</dt>
        <dd className="num">
          <strong>{dollars(h.value)}</strong>, {share(h.weight, 1)} of the allocation
          <span className="tiny muted">
            {position ? `${shares(position.quantity)} ${position.quantity === 1 ? 'share' : 'shares'} worth ${money(h.direct)}` : 'none directly'}{h.fund > 0.005 ? `, ${money(h.fund)} inside SPYG` : ''}
          </span>
        </dd>
      </div>
      {h.base != null && (
        <div>
          <dt className="label">At the 2030 base target</dt>
          <dd className="num">
            <strong>{dollars(h.value * h.base)}</strong>{yearly != null ? `, ${rate(yearly, 1)} a year` : ''}
            <span className="tiny muted">{dollars(h.value * Math.min(h.bear!, h.bull!))} cautious to {dollars(h.value * Math.max(h.bear!, h.bull!))} hopeful</span>
          </dd>
        </div>
      )}
      <div>
        <dt className="label">Sector and bet</dt>
        <dd>
          <span className="reader__bet">
            <span className="row__dot" style={{ background: h.color }} />
            <strong>{h.bet}</strong>
            {position && position.symbol !== 'SPYG' && (
              <button type="button" className="iconbtn reader__edit" disabled={busy} aria-label={`Change ${position.symbol}'s bet`} title={`Change ${position.symbol}'s bet`} onClick={() => onEditBet(position)}><Icon name="sell" /></button>
            )}
          </span>
          <span className="tiny muted">{position?.profile ? `${position.profile.sector}, ${position.profile.industry}` : h.sector}{position?.bet ? `; bet ${position.bet.source === 'custom' ? 'assigned by you' : 'suggested'}` : ''}</span>
        </dd>
      </div>
      <div>
        <dt className="label">Moves with the market</dt>
        <dd className="num">
          {h.beta ? (
            <>
              <strong>{beta2(h.beta.value)}</strong> beta against SPY
              <span className="tiny muted">yearly volatility {share(h.beta.annualizedVolatility, 1)}; {h.beta.observations} weekly returns to {day(h.beta.endDate)}, R² {h.beta.rSquared.toFixed(2)}</span>
            </>
          ) : <span className="muted">No verified price history, so no beta</span>}
        </dd>
      </div>
    </dl>
  );
}
