import { memo, useMemo, useState } from '@ledger/view';
import { eventAmount } from '../../app/events/model.ts';
import { symbolIcon } from '../../app/month.ts';
import { agesColumn, bucketValue, LAYERS, pointLabel, shown, yearLines } from '../../app/plan/model.ts';
import type { LayerId } from '../../app/plan/view.ts';
import type { Bucket, LifeEvent, ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { AreaKey, Deck, Line, Readout, Sheet, SheetBody } from '../kit.tsx';
import { clamp } from './ease.ts';
import { Strip } from './Strip.tsx';

/** A year's figures: what came in and went out during it, then where each kind of account ends it. */
export function YearFigures({ result, index, real }: { result: ProjectionResult; index: number; real: boolean }) {
  const settings = useLedger((s) => s.current).resolvedSettings;
  const ages = useMemo(() => agesColumn(settings), [settings]);
  const lines = useMemo(() => yearLines(result.points), [result]);
  const p = result.points[clamp(index, 0, result.points.length - 1)]!;
  const row = (l: (typeof lines)[number]) => {
    const value = shown(p, l.value(p), real);
    return <Line key={l.key} label={l.strong ? <strong>{l.label}</strong> : l.label} sub={l.sub} value={<Rolling value={value} format={compact} />} tone={l.tone?.(value)} />;
  };
  return (
    <>
      {ages && <div className="ph-yf"><Line label={ages.label} sub={ages.sub} value={ages.text(p.year)} /></div>}
      {!p.isNow && <div className="ph-yf">{lines.filter((l) => l.flow).map(row)}</div>}
      <div className="ph-yf">
        <span className="label">{p.isNow ? 'Today' : `At the end of ${p.year}`}</span>
        {lines.filter((l) => !l.flow).map(row)}
      </div>
    </>
  );
}

const FLOOR = 1000;

/**
 * Every year of the plan, one at a time: the strip is the whole plan (net worth on a log scale, so decades
 * of compounding still have a shape), the thumb runs along it, and the figures under it are the year it
 * rests on. It is the same year the chart at the top is on.
 */
export const YearsDeck = memo(function YearsDeck({ result, real, at, onAt }: { result: ProjectionResult; real: boolean; at: number; onAt: (index: number) => void }) {
  const [read, setRead] = useState<number | null>(null);
  const points = result.points;
  const heights = useMemo(() => {
    const worth = points.map((p) => shown(p, p.netWorth, real));
    const most = Math.max(FLOOR * 10, ...worth.map(Math.abs));
    return worth.map((v) => (Math.abs(v) <= FLOOR ? 0.04 : Math.sign(v) * (0.04 + 0.96 * (Math.log10(Math.abs(v) / FLOOR) / Math.log10(most / FLOOR)))));
  }, [points, real]);
  const i = clamp(read ?? at, 0, points.length - 1);
  const p = points[i]!;
  const net = shown(p, p.netWorth, real);
  return (
    <Deck title="Year by year" detail={real ? "in today's dollars" : undefined} className="ph-years">
      <Readout value={<Rolling value={net} format={compact} />} tone={net < -0.5 ? 'neg' : undefined}
        caption={p.isNow ? 'net worth today' : `net worth by the end of ${p.year}${result.fiYear === p.year ? ', independent' : p.retired ? ', retired' : ''}`}
        action={(
          <span className="ph-steps">
            <button type="button" className="ph-iconbtn" disabled={i <= 0} onClick={() => onAt(i - 1)} aria-label="The year before"><Icon name="chevron_left" /></button>
            <button type="button" className="ph-iconbtn" disabled={i >= points.length - 1} onClick={() => onAt(i + 1)} aria-label="The year after"><Icon name="chevron_right" /></button>
          </span>
        )} />
      <Strip heights={heights} solid={1} at={i} onAt={onAt} onRead={setRead} label="Net worth in every year of the plan" ends={['Now', String(points[points.length - 1]!.year)]} />
      <YearFigures result={result} index={i} real={real} />
      <AreaKey to="income" />
      <AreaKey to="events" />
    </Deck>
  );
});

/** What a press and hold asked to see more of: a year, or one kind of asset in the year the plan is on. */
export type PlanPeek = { year: number } | { layer: LayerId };

/**
 * The sheet a press and hold opens. On a year of the chart: the life events that land in it (each opens the
 * shared editor) and every figure of the year. On a layer's key: the accounts in it and what each holds
 * that year, with the way to their growth.
 */
export function PlanSheet({ peek, at, result, real, onClose, onEvent, onGrowth }: {
  peek: PlanPeek | null;
  /** The year the plan is on, for a layer. */
  at: number;
  result: ProjectionResult;
  real: boolean;
  onClose: () => void;
  onEvent: (event: LifeEvent) => void;
  onGrowth: (bucket: Bucket) => void;
}) {
  const current = useLedger((s) => s.current);
  const [was, setWas] = useState(peek);
  if (peek && peek !== was) setWas(peek);
  if (!was) return null;
  const open = peek !== null;

  if ('year' in was) {
    const p = result.points[clamp(was.year, 0, result.points.length - 1)]!;
    const events = p.isNow ? [] : current.lifeEvents.filter((e) => e.year <= p.year && e.year + Math.max(1, e.purchase ? 1 : e.years) - 1 >= p.year);
    return (
      <Sheet open={open} onClose={onClose} title={p.isNow ? 'Today' : String(p.year)} detail={`${compact(shown(p, p.netWorth, real))} net worth`}>
        <SheetBody>
          {events.length > 0 && (
            <div>
              {events.map((e) => (
                <button key={e.id} type="button" className="ph-line" onClick={() => { onClose(); onEvent(e); }}>
                  <Icon name={symbolIcon(e.symbol)} fill className="ph-line__icon" />
                  <span className="ph-line__label"><span className="truncate">{e.name}</span></span>
                  <span className="ph-line__value num">{eventAmount(e)}</span>
                </button>
              ))}
            </div>
          )}
          <YearFigures result={result} index={was.year} real={real} />
        </SheetBody>
      </Sheet>
    );
  }

  const p = result.points[clamp(at, 0, result.points.length - 1)]!;
  const layer = LAYERS.find((l) => l.id === was.layer);
  if (!layer) {
    const debt = was.layer === 'debt';
    return (
      <Sheet open={open} onClose={onClose} title={debt ? 'Debt' : 'Unfunded'} detail={`${compact(shown(p, debt ? p.debt : p.shortfall, real))} ${p.isNow ? 'today' : `by the end of ${p.year}`}`}>
        <SheetBody>
          {debt && p.loans > 0.5 && (
            <div>
              <Line label="Debts" value={dollars(shown(p, p.debt - p.loans, real))} />
              <Line label="Life events' loans" value={dollars(shown(p, p.loans, real))} />
            </div>
          )}
          {debt ? <AreaKey to="goals" onGo={onClose} /> : <AreaKey to="income" rest={['periods']} onGo={onClose} />}
          {debt && p.loans > 0.5 && <AreaKey to="events" onGo={onClose} />}
        </SheetBody>
      </Sheet>
    );
  }
  const accounts = result.accounts.filter((a) => a.bucket === layer.id);
  return (
    <Sheet open={open} onClose={onClose} title={layer.label} detail={`${compact(shown(p, bucketValue(p, layer.id), real))} ${p.isNow ? 'today' : `by the end of ${p.year}`}`}>
      <SheetBody>
        <div>
          {accounts.length === 0 && !(layer.id === 'property' && p.owned > 0.5) && <p className="ph-empty">No accounts of this kind.</p>}
          {layer.id === 'property' && p.owned > 0.5 && <Line dot={layer.color} label="Bought with life events" value={dollars(shown(p, p.owned, real))} />}
          {accounts.map((a) => {
            const source = current.accounts.find((s) => s.id === a.id);
            const held = source?.isHeld(p.year) ?? false;
            return <Line key={a.id} dot={layer.color} label={a.name} sub={held ? `left out until ${source!.heldUntil}` : undefined} value={dollars(shown(p, p.accounts.get(a.id)?.balance ?? 0, real))} />;
          })}
        </div>
        <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" onClick={() => { onClose(); onGrowth(layer.id); }}><Icon name="table_rows" />Growth of {pointLabel(p) === 'Now' ? 'these accounts' : `these accounts in ${p.year}`}</button>
      </SheetBody>
    </Sheet>
  );
}
