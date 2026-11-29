import type { CSSProperties } from '@ledger/view';
import type {
  InvestmentBridgePart, InvestmentChange, InvestmentChangeItem, InvestmentEntryBasis, InvestmentReport, InvestmentWatch,
} from '../../core/index.ts';
import { compact, money, share } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import {
  count, entryLabel, EXIT_RATE, exitRateWords, floorParts, formatForecastRow, isMethod3, laneOf, localTimes, METHOD, neededWords, outcomeTone, outcomeWord, rate,
  reasonWord, reviewDay, reviewedBy, reviewPriceFact, reviewView, showsHeldOutPerShare, triggerName, valuationLines, valuationRows,
  type ForecastValueKind, type ReviewLaneData,
} from './model.ts';
import './review.css.js';

type LaneForm = 'row' | 'since';

export function Outcome({ change, withReason = true }: { change: InvestmentChange; withReason?: boolean }) {
  const word = outcomeWord(change);
  if (!word) return null;
  const reason = withReason && change.outcome === 'revised' ? reasonWord(change) : undefined;
  return (
    <span className={cx('rv-outcome', outcomeTone(change) ?? 'muted')}>
      {word}{reason && (change.reason === 'lateEvidence' ? <span className="warn">, {reason}</span> : `, ${reason}`)}
    </span>
  );
}

type LaneMark = 'bench' | 'price' | 'value' | 'outside';

// Distances are percentages of one half of the lane. Nonzero endpoints honor the minimum drawn width.
function markDistance(pct: number): string {
  return pct === 0 ? '0%' : `max(0.1875rem, ${Math.min(20, Math.abs(pct)) * 5}%)`;
}

function LaneBar({ mark, end, from = 0 }: { mark: LaneMark; end?: number; from?: number }) {
  if (!end) return null;
  const inner = Math.min(Math.abs(from), Math.abs(end));
  const outer = Math.max(Math.abs(from), Math.abs(end));
  const style = { '--rv-start': markDistance(inner), '--rv-end': markDistance(outer) } as CSSProperties;
  return (
    <span className={cx('rv-lane-half', end < 0 && 'rv-lane-half--negative')}>
      <span className={cx('rv-lane-bar', `rv-lane-bar--${mark}`)} style={style} />
    </span>
  );
}

export function ReviewLane({ lane, form, draw = false }: { lane?: ReviewLaneData; form: LaneForm; draw?: boolean }) {
  if (!lane) return null;
  const value = form === 'row' ? lane.value : undefined;
  const outsideFrom = value && Math.sign(value) === Math.sign(lane.outside ?? 0) ? value : 0;
  return (
    <div className={cx('rv-lane', draw && 'rv-lane--draw')} role="img"
      aria-label={lane.label || (form === 'row' ? '2030 value' : 'Outside the base')}>
      <LaneBar mark="bench" end={lane.bench} />
      <LaneBar mark="price" end={lane.price} />
      <LaneBar mark="value" end={value} />
      <LaneBar mark="outside" end={lane.outside} from={outsideFrom} />
      {form === 'since' && lane.limits && <>
        <span className="rv-lane-limit rv-lane-limit--left" />
        <span className="rv-lane-limit rv-lane-limit--right" />
      </>}
      <span className="rv-lane-zero" />
    </div>
  );
}

export function ReviewFacts({ change, form }: { change: InvestmentChange; form: LaneForm }) {
  const price = reviewPriceFact(change, form);
  const bench = form === 'since' ? change.sinceSet?.benchPct : change.benchPct;
  const now = form === 'row' && change.cagrNow != null ? rate(change.cagrNow, 1) : undefined;
  const then = now && change.cagrThen != null ? rate(change.cagrThen, 1) : undefined;
  if (price == null && bench == null && !now) return null;
  return (
    <div className="rv-review-facts tiny num">
      {price != null && <span><span className="muted">Price</span> {price}</span>}
      {bench != null && <span><span className="muted">SPYG</span> {rate(bench / 100, 1)}</span>}
      {now && <span><span className="muted">A year</span> {then && then !== now ? `${then} → ${now}` : now}</span>}
    </div>
  );
}

const DISPOSITION: Record<InvestmentChangeItem['disposition'], string> = {
  revises: 'Revised', outsideBase: 'Outside the base', inModel: 'In the model', immaterial: 'Under 1%',
};

const signedMoney = (n: number): string => `${n < 0 ? '−' : n > 0 ? '+' : ''}${money(Math.abs(n))}`;
const perShare = (n: number): string => `${signedMoney(n)} a share`;

export function ReviewItems({ items }: { items?: InvestmentChangeItem[] | null }) {
  if (!items?.length) return null;
  return (
    <div className="rv-review-items">
      <p className="label">Weighed <span className="num">{items.length}</span></p>
      <ul>
        {items.map((item, index) => {
          const date = reviewDay(item.date);
          return (
            <li key={`${item.url}:${index}`} className="rv-review-item">
              <a href={item.url} target="_blank" rel="noreferrer noopener">{item.title}</a>
              <div className="rv-review-item-info tiny num muted">
                {date && <span>{date}</span>}
                <span>{DISPOSITION[item.disposition]}</span>
                <span>{perShare(item.effectPerShare)}</span>
                {item.late && item.lateDays != null && <span className="warn">{item.lateDays} days late</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ReviewLine({ label, value, sub, warn = false }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="rv-line">
      <span className="muted">{label}</span>
      <span className={cx('rv-line-value', 'num', warn && 'warn')}>
        {value}
        {sub && <span className={cx('tiny', warn ? 'warn' : 'muted')}>{sub}</span>}
      </span>
    </div>
  );
}

const BRIDGE_METRIC: Record<string, string> = {
  pe: '2030 net income', evEbitda: '2030 EBITDA', evFcf: '2030 free cash flow',
};
const BRIDGE_PART: Record<Exclude<InvestmentBridgePart['key'], 'metric'>, string> = {
  multiple: 'Multiple', netDebt: '2030 net debt', netCash: '2030 net cash', shares: '2030 shares',
  bear: 'Bear case', bull: 'Bull case', weights: 'Weights', exitRate: EXIT_RATE,
};

const WATCH_KIND: Record<InvestmentWatch['kind'], string> = {
  issuer: 'Issuer', competitor: 'Competitor', agency: 'Agency', factor: 'Factor', trigger: 'Trigger',
};

export function Watching({ report }: { report: InvestmentReport }) {
  const rows = new Map(report.watchRows?.map((row) => [row.watchId, row]));
  return (
    <ul className="rv-watches">
      {report.watches?.map((watch) => {
        const row = rows.get(watch.id);
        const last = reviewDay(watch.lastItemDate);
        const since = reviewDay(row?.checkedThrough ?? report.provenance?.cutoffAt ?? report.asOf);
        const due = reviewDay((row ? row.nextEvent : watch.nextEvent)?.date);
        return (
          <li key={watch.id}>
            <strong>{watch.trigger ? triggerName(watch.trigger) : watch.name}</strong>
            <span className="tiny muted num">
              <span>{WATCH_KIND[watch.kind]}</span>
              {last ? <span>{last}</span> : since && <span>nothing since {since}</span>}
              {due && <span className={watch.due ? 'warn' : undefined}>due {due}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function CaseTable({ report, className, baseClassName, empty }: {
  report: InvestmentReport; className: string; baseClassName: string; empty: string;
}) {
  const method = report.valuation.method;
  const rows = valuationRows(report);
  const method3 = isMethod3(report);
  const metric = METHOD[method]?.metric ?? (method3 && method === 'ptbv' ? 'Tangible book' : undefined);
  if (!metric || rows.every((row) => !row.value)) return <p className="small muted">{empty}</p>;
  const weighted = method3 || rows.some((row) => row.weight != null);
  const summary = [
    { label: 'Weighted', value: report.weightedValue },
    { label: '10 points bull to bear', value: report.tenPointShift },
  ];
  const table = (
    <table className={cx(className, 'num', weighted && 'rv-cases--weighted', method3 && 'rv-cases--method3')}>
      <thead>
        <tr>
          <th>Case</th>{weighted && <th>Weight</th>}<th>{metric}</th>
          {method3 && <><th>2031 growth</th><th>Fade</th><th>Long run</th></>}
          <th>{method3 ? 'Multiple' : METHOD[method]?.multiple}</th><th>Net debt</th><th>Shares</th><th>Per share</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, label, value, weight, target }) => {
          if (!value) return null;
          const floor = value.kind === 'floor' ? floorParts(value) : undefined;
          const exit = floor ? undefined : value.exit;
          return (
            <tr key={key} className={key === 'base' ? baseClassName : undefined}>
              <th>{label}</th>
              {weighted && <td>{weight != null ? `${weight}%` : '–'}</td>}
              <td>{floor?.metric ?? compact(value.metric2030)}</td>
              {method3 && <>
                <td>{exit?.growth2031Pct == null ? '–' : exitRateWords(exit.growth2031Pct)}</td>
                <td>{exit?.fadeYears == null ? '–' : exit.fadeYears}</td>
                <td>{exit?.longRunGrowthPct == null ? '–' : exitRateWords(exit.longRunGrowthPct)}</td>
              </>}
              <td>{floor?.multiple ?? (value.multiple == null ? '–' : `${value.multiple.toLocaleString('en-US', { maximumFractionDigits: 1 })}×`)}</td>
              <td>{floor?.debt ?? (!method3 && method === 'pe' ? <span className="faint">not used</span> : compact(value.netDebt2030))}</td>
              <td>{count(value.dilutedShares2030)}</td>
              <td><strong>{target != null ? money(target) : 'none'}</strong></td>
            </tr>
          );
        })}
        {summary.map(({ label, value }) => value != null && (
          <tr key={label}>
            <th colSpan={method3 ? 9 : weighted ? 6 : 5}>{label}</th>
            <td><strong>{money(value).replace('-', '−')}</strong></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      {method3 ? <div className="rv-table-scroll" role="region" aria-label="Valuation assumptions" tabIndex={0}>{table}</div> : table}
      {METHOD[method] && <p className="tiny muted">Valued on {METHOD[method].name}.</p>}
    </>
  );
}

type ForecastYear = NonNullable<InvestmentReport['forecastPath']>['years'][number];
type ForecastRow = { label: string; value: (year: ForecastYear) => number | undefined; kind?: ForecastValueKind };
const COMMON_FORECAST_ROWS: ForecastRow[] = [
  { label: 'Net income', value: (year) => year.netIncome },
  { label: 'Buybacks', value: (year) => year.buybacks },
  { label: 'Dividends', value: (year) => year.dividends },
  { label: 'Shares', value: (year) => year.dilutedShares, kind: 'shares' },
];

function ForecastPath({ path }: { path: NonNullable<InvestmentReport['forecastPath']> }) {
  const { years } = path;
  if (!years.length) return null;
  const cash = years.every((year) => year.netDebt == null || year.netDebt <= 0);
  const [income, buybacks, dividends, shares] = COMMON_FORECAST_ROWS;
  const rows: ForecastRow[] = path.kind === 'bank'
    ? [{ label: 'Tangible book', value: (year) => year.tangibleBook }, income, dividends, buybacks, shares]
    : [
      { label: 'Revenue', value: (year) => year.revenue },
      { label: 'Operating margin', kind: 'percent',
        value: (year) => year.revenue && year.operatingProfit != null ? year.operatingProfit / year.revenue : undefined },
      income,
      { label: 'Free cash flow', value: (year) => year.freeCashFlow },
      buybacks, dividends, shares,
      { label: cash ? 'Net cash' : 'Net debt', value: (year) => year.netDebt == null || !cash ? year.netDebt : -year.netDebt },
    ];
  return (
    <div className="rv-forecast">
      <h4 className="title">Forecast path</h4>
      <div className="rv-table-scroll" role="region" aria-label="Forecast path" tabIndex={0}>
        <table className="rv-forecast-table small num" aria-label="Forecast path">
          <thead>
            <tr><td />{years.map((year) => (
              <th key={year.fiscalYearEnd} scope="col" className={year.reported ? undefined : 'muted'}>{year.fiscalYearEnd.slice(0, 4)}</th>
            ))}</tr>
          </thead>
          <tbody>
            {rows.map(({ label, value, kind }) => {
              const cells = formatForecastRow(years.map(value), kind);
              return (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {years.map((year, index) => <td key={year.fiscalYearEnd}>{cells[index]}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ValuationDetails({ report }: { report: InvestmentReport }) {
  const lines = valuationLines(report);
  if (!lines.length && !report.forecastPath?.years.length) return null;
  return (
    <div className="rv-valuation small">
      {lines.length > 0 && <div className="rv-valuation-lines">{lines.map((line) => <ReviewLine key={line.label} {...line} />)}</div>}
      {report.forecastPath && <ForecastPath path={report.forecastPath} />}
    </div>
  );
}

export function Bridge({ parts, total, method, basis }: {
  parts?: InvestmentBridgePart[] | null; total?: number | null; method?: string; basis?: InvestmentEntryBasis;
}) {
  if (!parts?.length && total == null) return null;
  return (
    <div className={cx('rv-bridge', total != null && 'rv-bridge--total')}>
      {parts?.map(({ key, perShare: amount }) => {
        const label = key === 'metric' ? BRIDGE_METRIC[method ?? 'pe'] : BRIDGE_PART[key];
        return label && <ReviewLine key={key} label={label} value={signedMoney(amount)} />;
      })}
      {total != null && <ReviewLine label={entryLabel(basis)} value={signedMoney(total)} />}
    </div>
  );
}

const LANE_LEGEND: [LaneMark, string][] = [
  ['price', 'Price'], ['bench', 'SPYG'], ['value', '2030 value'], ['outside', 'Outside the base'],
];

export function LaneLegend() {
  return (
    <div className="legend rv-lane-legend">
      {LANE_LEGEND.map(([mark, label]) => (
        <span key={mark} className="legend__item">
          <span className={`legend__swatch rv-lane-swatch rv-lane-bar--${mark}`} aria-hidden="true" />
          {label}
        </span>
      ))}
    </div>
  );
}

function ReviewBody({ change, on, yield10y, exitRatePct }: {
  change: InvestmentChange; on?: string; yield10y?: NonNullable<InvestmentReport['sinceReview']>['yield10y']; exitRatePct?: number;
}) {
  const since = reviewDay(change.sinceSet?.since);
  const estimatesSince = reviewDay(change.estimates?.since);
  const fy1 = change.estimates?.fy1;
  const estimate = fy1?.epsPct != null ? fy1 : change.estimates?.fy2;
  const needed = neededWords(change.method, change.neededPct15);
  const heldOutSince = reviewDay(change.heldOutSince);
  const { heldOutPerShare, heldOutPct } = change;
  const by = reviewedBy(change);
  return (
    <>
      {since && (
        <div className="rv-review-lanes">
          <p className="label">Since {since}</p>
          <ReviewLane lane={laneOf(change, 'since')} form="since" draw />
          <ReviewFacts change={change} form="since" />
        </div>
      )}
      {change.marketCause && <p className="rv-market-cause">{localTimes(change.marketCause, on)}</p>}
      {needed && <ReviewLine label="For 15% a year" value={needed} />}
      {estimatesSince && estimate?.epsPct != null && (
        <ReviewLine label={`Estimates since ${estimatesSince}`}
          value={`${estimate.year} EPS ${rate(estimate.epsPct / 100, 1)}`}
          sub={estimate.analysts == null ? undefined : `${estimate.analysts} analysts`} />
      )}
      {yield10y && <ReviewLine label="10-year yield" value={share(yield10y.latestPct / 100, 2)}
        sub={`${share(yield10y.average91dPct / 100, 2)} over three months`} />}
      {exitRatePct != null && <ReviewLine label={EXIT_RATE} value={exitRateWords(exitRatePct)} />}
      {by && <ReviewLine label="Reviewed by" value={by.value} sub={by.sub} />}
      <ReviewItems items={change.items} />
      {heldOutSince && heldOutPerShare != null && heldOutPct != null && showsHeldOutPerShare(heldOutPerShare) && (
        <ReviewLine label={`Outside the base since ${heldOutSince}`} value={perShare(heldOutPerShare)}
          sub={heldOutPct === 0 ? share(0, 1) : rate(heldOutPct / 100, 1)} warn={Math.abs(heldOutPct) > 5} />
      )}
      {(change.outcome === 'revised' || change.outcome === 'rates') && <Bridge parts={change.bridge} total={change.bridgeTotal} method={change.method} basis={change.entryBasis} />}
    </>
  );
}

/** The shared part of an opened digest row. The digest date anchors times quoted in the market cause. */
export function ReviewDetail({ change, on }: { change: InvestmentChange; on?: string }) {
  if (!change.outcome) return null;
  return (
    <div className="rv-review">
      <div className="rv-review-stack small">
        {change.outcome === 'failed' ? change.failureReason && <p>{change.failureReason}</p> : <ReviewBody change={change} on={on} />}
      </div>
    </div>
  );
}

/** The report section's body. Each design supplies the section title and time. */
export function LastReview({ report, latest }: { report: InvestmentReport; latest?: { change: InvestmentChange; asOf: string } }) {
  if (latest?.change.outcome === 'failed' && outcomeWord(latest.change)) {
    const failed = reviewDay(latest.asOf);
    const accepted = reviewDay(latest.change.acceptedAsOf ?? report.acceptedAsOf ?? report.accepted?.asOf
      ?? (report.baseTarget != null ? report.asOf : undefined));
    return (
      <div className="rv-review">
        <p className="rv-review-lead warn">No review{failed && ` ${failed}`}.{accepted && ` Target of ${accepted}.`}</p>
      </div>
    );
  }
  const change = reviewView(report);
  if (!change) return null;
  return (
    <div className="rv-review">
      <div className="rv-review-stack small">
        {outcomeWord(change) && <p className="rv-review-lead"><Outcome change={change} /></p>}
        <div className="rv-review-lanes">
          <ReviewLane lane={laneOf(change, 'row')} form="row" draw />
          <ReviewFacts change={change} form="row" />
        </div>
        <ReviewBody change={change} on={report.asOf} yield10y={report.sinceReview?.yield10y} exitRatePct={report.exitRatePct} />
      </div>
    </div>
  );
}
