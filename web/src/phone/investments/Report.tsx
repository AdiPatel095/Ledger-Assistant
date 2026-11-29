import { Factors, MarketView } from '../../app/investments/Prospects.tsx';
import { PastResearch, usePast } from '../../app/investments/Past.tsx';
import { useState, type CSSProperties, type ReactNode } from '@ledger/view';
import {
  beta2, caseExitGrowth, change, count, day, entryCagr, entryDetail, entryLabel, entryValue, entryVerdict, floorParts, formatForecastRow,
  isMethod3, latestDigestChange, localTimes,
  METHOD, perYear, rate, reviewDay, shares, SOURCE_KIND, stamp, standing, totalReturnWords, underwriteWords, valuationRows, WITH_DIVIDENDS, type Book,
} from '../../app/investments/model.ts';
import { ReportText } from '../../app/investments/ReportText.tsx';
import { LastReview, ValuationDetails, Watching } from '../../app/investments/Review.tsx';
import { useBusy, useInvestments } from '../../app/investments/workspace.ts';
import type { InvestmentPosition, InvestmentReport, InvestmentState } from '../../core/index.ts';
import { compact, dollars, money, share } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import type { Step } from '../gestures.ts';
import { AreaKey, Deck, Fact, Facts, figureFit, Head, Line, type HeadFigure } from '../kit.tsx';
import { Curve, price, type PriceReading } from './Curve.tsx';
import { holdingOf } from './Sheets.tsx';

/**
 * One company's research as a screen of its own (`/investments/ACME`). The head is today's price; under it,
 * what a price buys: the thumb moves along the price and the head says what yearly return that price would
 * earn to the 2030 base target, with the buy-below prices where the line crosses 15% and 20%. Then what you
 * hold of it, the judgment, the risks, the valuation, the written underwrite and its sources. A swipe
 * across the head steps to the next company.
 */
export function Report({ symbol, state, book, step, account, onTrade, onEditBet }: {
  symbol: string;
  state: InvestmentState;
  book: Book;
  /** Steps to the company before or after, in the order of the list. */
  step: Step | undefined;
  /** The account's value, on the key that leads back to it. */
  account: number | undefined;
  onTrade: (symbol: string, side: 'buy' | 'sell') => void;
  onEditBet: (position: InvestmentPosition) => void;
}) {
  const action = useInvestments((s) => s.action);
  const busy = useBusy();
  const [reading, setReading] = useState<PriceReading | null>(null);
  const report = state.reports.find((r) => r.symbol === symbol);
  const past = usePast(symbol, report?.asOf);
  const position = book.positions.get(symbol);
  const h = holdingOf(book, symbol);
  const tracked = state.schedule.watchlist.includes(symbol);
  const kind = report?.kind ?? position?.kind ?? 'stock';
  const tradable = kind !== 'crypto' && symbol !== 'BTC';
  const now = position?.price ?? report?.currentPrice;
  const name = report?.name ?? h?.name ?? symbol;
  const yearly = entryCagr(report) ?? perYear(h?.base, book.years);
  const withDividends = totalReturnWords(report?.totalReturn);
  const target = entryValue(report);
  const weighted = report?.entryBasis === 'weighted';
  const drawn = report && target != null && now != null && now > 0;
  const standingValue = report?.targetStatus === 'standing';
  const targetDate = standingValue ? reviewDay(report.acceptedAsOf ?? report.accepted?.asOf ?? report.asOf) : undefined;
  const verdict = report && !standingValue ? entryVerdict(report, now) : undefined;
  const latestReview = latestDigestChange(state.history, symbol);
  const latest = latestReview?.change.outcome === 'failed' ? latestReview : undefined;
  const candidate = (!report || (!report.held && report.kind === 'stock')) && kind === 'stock';

  let figure: HeadFigure | undefined, caption: string, note: ReactNode = '';
  if (reading && now != null) {
    figure = { value: reading.price, format: price, word: 'a share' };
    caption = reading.yearly != null ? `a share would buy ${rate(reading.yearly, 1)} a year to 2030` : 'a share';
    note = `${change(reading.price / now)} from today's price`;
  } else {
    figure = now != null ? { value: now, format: price, word: 'a share' } : undefined;
    caption = now == null ? 'No price yet' : yearly != null ? `a share today, ${rate(yearly, 1)} a year to ${weighted ? '2030' : 'the 2030 base'}` : 'a share today';
    note = targetDate ? <span className="ph-rep__standing warn">Needs evidence: target of {targetDate}, no purchase price</span>
      : report?.isStale ? <span className="warn">Research older than 8 days</span> : verdict ? <span className={verdict.tone}>{verdict.text}</span>
      : report && report.baseTarget == null ? (report.kind === 'stock' ? 'Needs evidence: no target, no purchase price' : 'Benchmark research, no target') : '';
  }

  return (
    <>
      <section className={cx('ph-rep stage', weighted && 'ph-rep--weighted')} style={{ '--c': h?.color ?? 'var(--inv-neutral)', '--ph-fit': figureFit(now != null ? price(now) : '', figure ? figure.format(figure.value) : '') } as CSSProperties} aria-label={`${symbol} research`}>
        <Head title={symbol} step={step} detail={name === symbol ? undefined : <span className="ph-rep__name truncate">{name}</span>} figure={figure} caption={caption} note={note}>
          <Facts>
            <Fact label="You hold" value={h ? dollars(h.value) : 'None'} sub={h ? `${share(h.weight, 1)} of total` : report ? standing(report) : undefined} />
            {report && target != null && (
              <Fact label={entryLabel(report.entryBasis)} value={price(target)}
                sub={entryDetail(report, price)} />
            )}
            {!standingValue && report?.buyAt20 != null && <Fact label="Buys 20%" value={price(report.buyAt20)} tone={now != null && now <= report.buyAt20 ? 'pos' : undefined} sub="a year" />}
            {!standingValue && report?.buyAt15 != null && <Fact label="Buys 15%" value={price(report.buyAt15)} tone={now != null && now <= report.buyAt15 ? 'pos' : undefined} sub="a year" />}
          </Facts>
          {withDividends && <p className="ph-rep__return tiny muted">{WITH_DIVIDENDS} <strong className="num">{withDividends}</strong></p>}
        </Head>
        <div className="ph-rep__chart">
          {drawn ? <Curve key={symbol} report={report} today={now} years={book.years} color={h?.color ?? 'var(--accent)'} onRead={setReading} /> : (
            <div className="ph-rep__none">
              <p className="title">{report ? 'No 2030 target' : 'No research yet'}</p>
              {!report && kind === 'stock' && state.schedule.weeklyEnabled && <p className="muted">Next run {stamp(state.schedule.nextRunAt, { weekday: true })}</p>}
            </div>
          )}
        </div>
        <div className="ph-rep__work">
          {(tradable || candidate) && (
            <div className="ph-inv-actions">
              {candidate && (tracked
                ? <button type="button" className="ph-btn" disabled={busy} onClick={() => void action('settings', { removeSymbol: symbol })}>Stop tracking</button>
                : <button type="button" className="ph-btn" disabled={busy} onClick={() => void action('settings', { addSymbol: symbol })}><Icon name="add" />Track</button>)}
              {tradable && position && <button type="button" className="ph-btn" disabled={!state.connected || busy} onClick={() => onTrade(symbol, 'sell')}>Sell</button>}
              {tradable && <button type="button" className="ph-btn ph-btn--primary" disabled={!state.connected || busy} onClick={() => onTrade(symbol, 'buy')}>Buy</button>}
            </div>
          )}
          <div className="ph-rep__back"><AreaKey to="investments" label="All holdings" detail={account != null ? dollars(account) : undefined} /></div>
        </div>
      </section>

      {h && (
        <Deck title="Your position" className="ph-invd">
          <div>
            <Line label="You hold" value={dollars(h.value)} sub={`${share(h.weight, 1)} of the account`} />
            <Line dot="var(--accent)" label="Held directly" value={position ? money(h.direct) : 'None'} sub={position ? `${shares(position.quantity)} ${position.quantity === 1 ? 'share' : 'shares'}` : undefined} />
            {h.fund > 0.005 && <Line dot="color-mix(in oklch, var(--accent) 42%, transparent)" label="Inside SPYG" value={money(h.fund)} />}
            {h.base != null && (
              <Line label="At the 2030 base target" value={dollars(h.value * h.base)} tone={h.base < 1 ? 'neg' : 'pos'}
                sub={`${dollars(h.value * Math.min(h.bear!, h.bull!))} cautious to ${dollars(h.value * Math.max(h.bear!, h.bull!))} hopeful`} />
            )}
            <button type="button" className="ph-line" disabled={busy || !position || position.symbol === 'SPYG'} onClick={() => { if (position) onEditBet(position); }}>
              <span className="ph-line__dot" style={{ background: h.color }} />
              <span className="ph-line__label">
                <span className="truncate">{h.bet}</span>
                <span className="ph-line__sub tiny muted truncate">
                  {position?.profile ? `${position.profile.sector}, ${position.profile.industry}` : h.sector}{position?.bet ? `; ${position.bet.source === 'custom' ? 'your bet' : 'suggested bet'}` : ''}
                </span>
              </span>
              {position && position.symbol !== 'SPYG' && <span className="ph-inv-change">Change</span>}
            </button>
            {h.beta
              ? <Line label="Moves with the market" value={`${beta2(h.beta.value)} beta`} sub={`${share(h.beta.annualizedVolatility, 1)} yearly volatility; ${h.beta.observations} weekly returns to ${day(h.beta.endDate)}`} />
              : <Line label="Moves with the market" value="No beta" sub="no verified price history" />}
          </div>
        </Deck>
      )}

      {report && (
        <>
          {(report.review || latest) && (
            <Deck title="Last review" detail={stamp(latest?.asOf ?? report.asOf)} className="ph-invd">
              <LastReview report={report} latest={latest} />
            </Deck>
          )}
          <Deck title="The judgment" detail={stamp(report.asOf)} className="ph-invd ph-rep__text">
            <p className="ph-rep__lead">{localTimes(report.summary, report.asOf)}</p>
            <div>
              <h3 className="ph-rrows__section title">What changed and why</h3>
              <p>{localTimes(report.changed, report.asOf)}</p>
              <p className="muted">{localTimes(report.why, report.asOf)}</p>
            </div>
            {past.length > 0 && (
              <div>
                <h3 className="ph-rrows__section title">Run by run</h3>
                <PastResearch symbol={symbol} runs={past} />
              </div>
            )}
            {report.market && (
              <div>
                <h3 className="ph-rrows__section title">Market and share</h3>
                <MarketView market={report.market} sources={report.sources} />
              </div>
            )}
            {!!report.factors?.length && (
              <div>
                <h3 className="ph-rrows__section title">What weighs on the outlook</h3>
                <Factors factors={report.factors} sources={report.sources} />
              </div>
            )}
            {!!report.watches?.length && (
              <div>
                <h3 className="ph-rrows__section title">Watching</h3>
                <Watching report={report} />
              </div>
            )}
            <div>
              <h3 className="ph-rrows__section title">Evidence confidence</h3>
              <p className="muted">{localTimes(report.confidence, report.asOf)}</p>
            </div>
            {report.quoteAt && <div><Line label="Quote" value={stamp(report.quoteAt)} /></div>}
          </Deck>
          <Deck title="Risks and missing evidence" className="ph-invd ph-rep__text">
            <p>{localTimes(report.risks, report.asOf)}</p>
            {report.gaps.length > 0 && <ul className="ph-rep__gaps">{report.gaps.map((g) => <li key={g} className="small warn">{localTimes(g, report.asOf)}</li>)}</ul>}
          </Deck>
          <Deck title="Valuation" className="ph-invd ph-rep__text">
            <Cases report={report} />
            <ValuationDetails report={report} />
            {report.valuation.assumptions && <p>{localTimes(report.valuation.assumptions, report.asOf)}</p>}
            {report.valuation.crossCheck && <p className="muted">{localTimes(report.valuation.crossCheck, report.asOf)}</p>}
          </Deck>
          <Deck title="Company underwrite" detail={underwriteWords(report.underwriteAsOf)} className="ph-invd">
            <ReportText text={report.report} on={report.underwriteAsOf ?? report.asOf} />
          </Deck>
          <Deck title="Sources" detail={`${report.sources.length}`} className="ph-invd">
            <div className="ph-sources">
              {report.sources.filter((s) => s.url.startsWith('https://')).map((s) => (
                <a key={s.id} href={s.url} target="_blank" rel="noreferrer noopener" className="ph-source">
                  <span className="ph-source__id num">{s.id}</span>
                  <span className="ph-source__text">
                    <span>{s.title}</span>
                    <span className="tiny muted">{SOURCE_KIND[s.kind] ?? s.kind}, {s.publishedAt ? day(s.publishedAt) : 'undated background'}</span>
                  </span>
                </a>
              ))}
            </div>
          </Deck>
        </>
      )}
      <Deck className="ph-invd">
        <AreaKey to="investments" label="All holdings" detail={account != null ? dollars(account) : undefined} />
      </Deck>
    </>
  );
}

/** The three cases the targets are computed from: the 2030 metric, the multiple put on it, debt and share count. */
function Cases({ report }: { report: InvestmentReport }) {
  const v = report.valuation;
  const method3 = isMethod3(report);
  const m = METHOD[v.method] ?? (v.method === 'ptbv' && method3
    ? { metric: 'Tangible book', multiple: undefined } : undefined);
  const rows = valuationRows(report);
  if (!m || rows.every((row) => !row.value)) return <p className="muted">No valuation model: the evidence didn't support one.</p>;
  const formatMoney = method3 ? (amount: number) => formatForecastRow([amount])[0] : compact;
  return (
    <div className="ph-cases">
      {rows.map(({ key, label, value, weight, target }) => {
        if (!value) return null;
        const floor = value.kind === 'floor' ? floorParts(value) : undefined;
        const exit = value.exit && caseExitGrowth(value.exit);
        const multiple = value.multiple == null ? undefined
          : `${value.multiple.toLocaleString('en-US', { maximumFractionDigits: 1 })}×${m.multiple ? ` ${m.multiple}` : ''}`;
        const shareCount = method3 ? formatForecastRow([value.dilutedShares2030], 'shares')[0] : count(value.dilutedShares2030);
        const metric = `${m.metric} ${formatMoney(value.metric2030)}${multiple ? ` at ${multiple}` : ''}`;
        const detail = exit ?? (v.method === 'pe' ? undefined : `net debt ${formatMoney(value.netDebt2030)}`);
        const inputs = floor ? `${floor.metric}, ${floor.multiple}, ${floor.debt}` : detail ? `${metric}, ${detail}` : metric;
        return (
          <div key={key} className="ph-case">
            <span className="ph-case__top">
              <strong>{label}{weight != null && <span className="tiny muted num"> {weight}%</span>}</strong>
              <span className="num">{target != null ? `${price(target)} a share` : 'None'}</span>
            </span>
            <span className="small muted num">
              {inputs}, {shareCount} shares
            </span>
          </div>
        );
      })}
      {report.weightedValue != null && <Line label="Weighted" value={price(report.weightedValue)} />}
      {report.tenPointShift != null && <Line label="10 points bull to bear" value={money(report.tenPointShift).replace('-', '−')} />}
    </div>
  );
}
