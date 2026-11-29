import type { CSSProperties } from '@ledger/view';
import type { InvestmentFactor, InvestmentMarket, InvestmentSource } from '../../core/index.ts';
import { compact } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { day, rate } from './model.ts';
import './prospects.css.js';

// What the research says about a company's prospects beyond its own numbers: the market it sells into and its
// place in it now and in 2030 (`MarketView`), and every force the research weighed on the 2030 outcome
// (`Factors`). Shown by all three designs in a ticker's research; both are absent on research from before
// 2026-11-13, and then nothing is drawn.

/** "$1.20T", "$46.5B", "$830.0M". */
const big = (n: number): string => (Math.abs(n) >= 1e12 ? `$${(n / 1e12).toFixed(Math.abs(n) >= 1e13 ? 1 : 2)}T` : compact(n));
const pct = (n: number): string => `${n >= 10 || Number.isInteger(n) ? Math.round(n) : n.toFixed(1)}%`;
/** Growth a year between two amounts some years apart. */
const yearly = (from: number | undefined, to: number | undefined, years: number): number | undefined =>
  from && to && from > 0 && to > 0 && years > 0 ? Math.pow(to / from, 1 / years) - 1 : undefined;

/** A report's sources named by their IDs, as links. */
function Cited({ ids, sources }: { ids: string[]; sources: InvestmentSource[] }) {
  const found = ids.map((id) => sources.find((s) => s.id === id)).filter((s): s is InvestmentSource => !!s && s.url.startsWith('https://'));
  if (!found.length) return null;
  return (
    <span className="pros__cited tiny">
      {found.map((s) => <a key={s.id} href={s.url} target="_blank" rel="noreferrer noopener" title={s.title} className="num">{s.id}</a>)}
    </span>
  );
}

/**
 * The market to scale: the latest year's and 2030's as two bars on one scale, the company's part of each
 * filled (2030 hatched, being a forecast), then who else is in it, what demand rests on, what the company
 * depends on upstream, and whether it can hold its place.
 */
export function MarketView({ market, sources, className }: { market: InvestmentMarket; sources: InvestmentSource[]; className?: string }) {
  const year = market.sizeYear ? Math.round(market.sizeYear) : undefined;
  // The 2030 share is the one the forecast's own revenue needs, when both figures are there.
  const share2030 = market.impliedShare2030Pct ?? market.share2030Pct;
  const shareNow = market.shareNowPct ?? (market.revenueNow && market.sizeNow ? (market.revenueNow / market.sizeNow) * 100 : undefined);
  const full = Math.max(market.sizeNow ?? 0, market.size2030 ?? 0);
  const span = year ? 2030 - year : 0;
  const marketGrowth = yearly(market.sizeNow, market.size2030, span), ownGrowth = yearly(market.revenueNow, market.revenue2030, span);
  const bars = [
    { key: 'now', label: year ? String(year) : 'Now', size: market.sizeNow, share: shareNow, revenue: market.revenueNow, forecast: false },
    { key: '2030', label: '2030', size: market.size2030, share: share2030, revenue: market.revenue2030, forecast: true },
  ].filter((b) => b.size);

  return (
    <div className={cx('pros', className)}>
      <p className="pros__lead">{market.definition}</p>

      {bars.length > 0 && (
        <div className="pros__bars">
          {bars.map((b) => (
            <div key={b.key} className="pros__bar">
              <span className="pros__year num">{b.label}</span>
              <span className="pros__track">
                <span className={cx('pros__size', b.forecast && 'pros__size--forecast')} style={{ width: `${(b.size! / full) * 100}%` } as CSSProperties}>
                  {b.share != null && <span className={cx('pros__own', b.forecast && 'pros__own--forecast')} style={{ width: `${Math.min(100, b.share)}%` } as CSSProperties} />}
                </span>
              </span>
              <span className="pros__says num">
                <strong>{big(b.size!)}</strong> market{b.share != null ? <>, <strong>{pct(b.share)}</strong> theirs</> : ''}{b.revenue ? ` (${big(b.revenue)})` : ''}
              </span>
            </div>
          ))}
        </div>
      )}

      {(marketGrowth != null || ownGrowth != null) && (
        <p className="pros__growth num">
          {marketGrowth != null && <span>Market <strong>{rate(marketGrowth, 1)}</strong> a year</span>}
          {ownGrowth != null && <span className={cx(marketGrowth != null && ownGrowth > marketGrowth ? 'pos' : marketGrowth != null && ownGrowth < marketGrowth ? 'warn' : undefined)}>Company <strong>{rate(ownGrowth, 1)}</strong> a year</span>}
        </p>
      )}

      {market.competitors.length > 0 && (
        <div className="pros__rivals" role="table" aria-label="Competitors">
          <div className="pros__rival pros__rival--head tiny" role="row">
            <span role="columnheader">Competitor</span><span role="columnheader">Share</span><span role="columnheader">Growing</span>
          </div>
          {market.competitors.map((c) => (
            <div key={c.name} className="pros__rivalrow" role="row">
              <div className="pros__rival">
                <strong role="cell">{c.name}</strong>
                <span role="cell" className="num">{c.shareNowPct != null ? pct(c.shareNowPct) : '–'}</span>
                <span role="cell" className="num">{c.growthPct != null ? `${rate(c.growthPct / 100, 0)} a year` : '–'}</span>
              </div>
              {c.note && <p className="tiny muted">{c.note}</p>}
            </div>
          ))}
        </div>
      )}

      {market.demand && <div className="pros__block"><h4 className="label">Demand</h4><p className="small">{market.demand}</p></div>}
      {market.supply && <div className="pros__block"><h4 className="label">Upstream supply</h4><p className="small">{market.supply}</p></div>}
      {market.durability && <div className="pros__block"><h4 className="label">Holding its place</h4><p className="small">{market.durability}</p></div>}
      <Cited ids={market.sources} sources={sources} />
    </div>
  );
}

const KIND: Record<string, string> = {
  competition: 'Competition', demand: 'Demand', headwind: 'Headwind', productDelay: 'Product delay', regulatory: 'Regulatory',
  supply: 'Supply', financing: 'Financing', tailwind: 'Tailwind', other: 'Other',
};
const WEIGHT: Record<string, number> = { low: 1, medium: 2, high: 3 };
const CARRIED: Record<string, string> = { base: 'In the base case', bear: 'In the bear case only', bull: 'In the bull case only', none: 'Not in the model yet' };
const SCENARIO = { bear: 'In the bear case', base: 'In the base case', bull: 'In the bull case' };

/**
 * Every force the research weighed on the 2030 outcome, the heaviest first as the research listed them: what
 * kind it is, how heavy (three marks), what it does to the model, and which case carries it. One that is
 * heavy and in no case yet is called out.
 */
export function Factors({ factors, sources, className }: { factors: InvestmentFactor[]; sources: InvestmentSource[]; className?: string }) {
  return (
    <ul className={cx('pros pros__factors', className)}>
      {factors.map((f) => {
        const weight = WEIGHT[f.weight] ?? 2, lift = f.kind === 'tailwind', resolved = f.status === 'resolved';
        return (
          <li key={f.id ?? `${f.kind}${f.title}`} className={cx('pros__factor', lift && 'pros__factor--lift', `pros__factor--w${weight}`, resolved && 'muted')}>
            <p className="pros__tag">
              <span className="pros__weight" role="img" aria-label={`${f.weight} weight`}>
                {[1, 2, 3].map((n) => <span key={n} className={cx(n <= weight && 'on')} />)}
              </span>
              <span className="label">{KIND[f.kind] ?? 'Other'}</span>
              {f.probabilityPct != null && <strong className="tiny num">{pct(f.probabilityPct)}</strong>}
              <span className={cx('tiny', !f.scenario && f.inCase === 'none' && weight === 3 ? 'warn' : 'muted')}>
                {f.scenario ? SCENARIO[f.scenario] : CARRIED[f.inCase] ?? CARRIED.none}
              </span>
              {f.resolvesBy && <span className="tiny muted num">by {day(f.resolvesBy)}</span>}
              {resolved && <span className="tiny muted" title={f.resolvedOn ? day(f.resolvedOn) : undefined}>Resolved</span>}
            </p>
            <strong className="pros__title">{f.title}</strong>
            <p className="small">{f.detail}</p>
            {f.effect && <p className="small pros__effect"><span className="muted">On the 2030 model: </span>{f.effect}</p>}
            <Cited ids={f.sources} sources={sources} />
          </li>
        );
      })}
    </ul>
  );
}
