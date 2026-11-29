import { useEffect, useState, type CSSProperties } from '@ledger/view';
import { InvestmentPastRun as PastRun } from '../../core/investments.ts';
import { api } from '../../data/api.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { breakWord, breakWords, entryValue, localTimes, outcomeWord, rate, rateMoveWords, separateReview, stamp } from './model.ts';
import './past.css.js';

/**
 * A security's research through its runs, newest first. Asked for again when its latest research changes
 * (`latest` is that research's time), so a run that just finished shows up without leaving the screen.
 */
export function usePast(symbol: string, latest: string | undefined): PastRun[] {
  const [past, setPast] = useState<{ symbol: string; runs: PastRun[] }>({ symbol, runs: [] });
  useEffect(() => {
    if (!symbol) return undefined;
    let live = true;
    api<{ runs?: unknown[] }>('GET', `/api/investments/history/${encodeURIComponent(symbol)}`)
      .then((r) => {
        if (live) setPast({ symbol, runs: Array.isArray(r?.runs) ? r.runs.map((run, i) => PastRun.decode(run, `$.runs[${i}]`)) : [] });
      })
      .catch(() => { if (live) setPast({ symbol, runs: [] }); });
    return () => { live = false; };
  }, [symbol, latest]);
  return past.symbol === symbol ? past.runs : [];
}

const METHOD: Record<string, string> = { pe: 'earnings', evEbitda: 'EBITDA', evFcf: 'free cash flow' };

/** How the entry value moved from the run before: "−$36 (−8.5%)". */
function moved(now: PastRun, before: PastRun | undefined): { text: string; tone: 'pos' | 'neg' | undefined } | undefined {
  if (now.break?.type === 'method') return undefined;
  const value = entryValue(now), previous = entryValue(before);
  if (value == null || previous == null || previous <= 0) return undefined;
  const by = value - previous;
  if (now.break?.type === 'rates' || now.outcome === 'rates') {
    return { text: rateMoveWords(by / previous), tone: by === 0 ? undefined : by > 0 ? 'pos' : 'neg' };
  }
  if (Math.abs(by) < 0.5) return { text: 'no change', tone: undefined };
  return { text: `${by > 0 ? '+' : '−'}${dollars(Math.abs(by))} (${rate(by / previous, 1)})`, tone: by > 0 ? 'pos' : 'neg' };
}

/**
 * A security's research run by run: its three 2030 values drawn through time with the price at each run, then
 * every run as a row with how the entry value moved and what that run said had changed.
 * Shown by every design under what the latest research says.
 */
export function PastResearch({ symbol, runs, className }: { symbol: string; runs: PastRun[]; className?: string }) {
  if (!runs.length) return null;
  const latest = runs[0]!;
  const latestValue = entryValue(latest);
  const basis = latest.entryBasis === 'weighted' ? 'weighted' : 'base';
  const weighted = runs.some((r) => r.weightedValue != null || r.entryBasis === 'weighted');
  const change = moved(latest, runs[1]);
  const separate = separateReview(symbol);
  const drawn = [...runs].reverse().flatMap((run) => {
    const value = entryValue(run);
    return value == null ? [] : [{ ...run, value }];
  });
  const values = drawn.flatMap((r) => [r.value, r.price]).filter((v): v is number => v != null && (weighted ? v >= 0 : v > 0));
  const high = Math.max(1, ...values), low = Math.min(...values, high);
  const room = Math.max((high - low) * 0.22, high * 0.02);
  const top = high + room, floor = Math.max(0, low - room);
  const x = (i: number): number => (drawn.length > 1 ? (i / (drawn.length - 1)) * 100 : 50);
  const y = (v: number): number => 100 - ((v - floor) / (top - floor)) * 100;
  const point = (i: number, v: number): string => `${x(i).toFixed(2)},${y(v).toFixed(2)}`;
  const valueLine = drawn.map((r, i) => `${i && !r.break ? 'L' : 'M'}${point(i, r.value)}`).join(' ');
  const first = drawn[0], ends = drawn[drawn.length - 1];
  const firstBasis = first?.entryBasis === 'weighted' ? 'weighted' : 'base';
  const priced = drawn.filter((r) => r.price != null);
  const lastBreakAt: number[] = [];
  const breaks = drawn.flatMap((run, index) => {
    if (!run.break) return [];
    const at = x(index);
    // Keep each rule on its own point and give nearby labels separate vertical positions.
    const free = lastBreakAt.findIndex((previousAt) => at - previousAt >= 32);
    const level = free < 0 ? lastBreakAt.length : free;
    lastBreakAt[level] = at;
    return [{ run: run.run, type: run.break.type, at, first: index === 0, level }];
  });
  const stacked = lastBreakAt.length > 1;

  return (
    <div className={cx('past', className)}>
      <div className="past__in">
      <p className="past__now">
        <strong className="num">{latestValue != null ? dollars(latestValue) : 'No value'}</strong>
        <span className="muted"> {basis} value for 2030</span>
        {change && runs[1] && <span className={cx('num', change.tone)}>, {change.text} since {stamp(runs[1].asOf)}</span>}
      </p>

      {drawn.length > 1 && first && ends && (
        <div className={cx('past__chart', stacked && 'past__chart--stacked')} role="img"
          style={stacked ? { '--past-break-offset': `${lastBreakAt.length - 1}rem` } as CSSProperties : undefined}
          aria-label={`${drawn.length} research runs from ${stamp(first.asOf)} to ${stamp(ends.asOf)}: ${firstBasis} value from ${dollars(first.value)} to ${dollars(ends.value)}${firstBasis === basis ? '' : ` ${basis}`}`}>
          {breaks.map(({ run, type, at, first, level }) => (
            <span key={run} className={cx('past__break', first && 'past__break--first')} style={{ left: `${at}%`, top: level ? `-${level}rem` : undefined }}>
              <span className="tiny">{breakWord(type)}</span>
            </span>
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="past__base" d={valueLine} />
            <path className="past__price" d={priced.map((r, i) => `${i ? 'L' : 'M'}${point(drawn.indexOf(r), r.price!)}`).join(' ')} />
          </svg>
          {drawn.map((r, i) => (
            <span key={r.run} className="past__dot" style={{ left: `${x(i)}%`, top: `${y(r.value)}%` } as CSSProperties} />
          ))}
          {priced.map((r) => (
            <span key={`p${r.run}`} className="past__dot past__dot--price" style={{ left: `${x(drawn.indexOf(r))}%`, top: `${y(r.price!)}%` } as CSSProperties} />
          ))}
          <span className="past__first tiny num" aria-hidden="true" style={{ top: `${y(first.value)}%` }}>{dollars(first.value)}</span>
          <div className="past__ends tiny num" aria-hidden="true">
            <span className="past__ends-base" style={{ top: `${y(ends.value)}%` }}>{basis === 'weighted' ? 'Weighted' : 'Base'} {dollars(ends.value)}</span>
            {ends.price != null && <span style={{ top: `${y(ends.price)}%` }}>Price {money(ends.price)}</span>}
          </div>
        </div>
      )}

      <div className={cx('past__rows', weighted && 'past__rows--weighted')} role="table" aria-label="Research run by run">
        <div className="past__row past__row--head tiny" role="row">
          <span role="columnheader">Researched</span><span role="columnheader">Bear</span><span role="columnheader">Base</span>
          <span role="columnheader">Bull</span>
          {weighted && <span role="columnheader" className="past__weighted">Weighted</span>}
          <span role="columnheader" className="past__moved">{weighted ? 'Moved' : 'Base moved'}</span>
        </div>
        {runs.map((r, i) => {
          const m = moved(r, runs[i + 1]);
          const outcome = outcomeWord({ ...r, symbol });
          const multiple = r.provenance?.method === 3 ? r.multiple?.toLocaleString('en-US', { maximumFractionDigits: 1 }) : r.multiple;
          const note = [
            outcome,
            r.price != null ? `${outcome ? 'price' : 'Price'} then ${money(r.price)}` : '',
            multiple != null && METHOD[r.method] ? `${multiple}× 2030 ${METHOD[r.method]}` : '',
            r.status === 'needsEvidence' ? 'evidence missing' : '',
          ].filter(Boolean).join(', ');
          return (
            <div key={r.run} className="past__run" role="row">
              {r.break && <p className="past__break-note tiny muted num">{breakWords(r.break)}</p>}
              <div className="past__row num">
                <span role="cell">{stamp(r.asOf)}</span>
                <span role="cell">{r.bearTarget != null ? dollars(r.bearTarget) : '–'}</span>
                {r.entryBasis === 'weighted'
                  ? <span role="cell">{r.baseTarget != null ? dollars(r.baseTarget) : '–'}</span>
                  : <strong role="cell">{r.baseTarget != null ? dollars(r.baseTarget) : '–'}</strong>}
                <span role="cell">{r.bullTarget != null ? dollars(r.bullTarget) : '–'}</span>
                {weighted && <span role="cell" className="past__weighted">
                  <span className="past__mobile-label tiny muted" aria-hidden="true">Weighted </span>
                  {r.weightedValue != null ? (r.entryBasis === 'weighted' ? <strong>{dollars(r.weightedValue)}</strong> : dollars(r.weightedValue)) : '–'}
                </span>}
                <span role="cell" className={cx('past__moved', r.break?.type === 'method' ? 'muted' : m?.tone)}>
                  {r.break?.type === 'method' ? 'new method' : m ? m.text : i === runs.length - 1 ? 'first run' : '–'}
                </span>
              </div>
              {note && <p className="past__note tiny muted">{note}</p>}
              <p className="past__changed small">{localTimes(r.changed, r.asOf)}</p>
            </div>
          );
        })}
      </div>
      </div>
    </div>
  );
}
