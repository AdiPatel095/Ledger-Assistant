import { memo, useMemo, useState } from '@ledger/view';
import { payEdit, periodContext, periodFigures, type PayAmount } from '../../app/income/model.ts';
import { CellEditor } from '../../app/plan/CellEditor.tsx';
import { cell, periods, periodTitle, type Period } from '../../app/plan/model.ts';
import { LocalDate, type IncomeSource, type LedgerData, type ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars } from '../../ui/format.ts';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { AreaKey, Deck, Line, Readout, Seg } from '../kit.tsx';
import { clamp } from '../plan/ease.ts';
import { Strip } from '../plan/Strip.tsx';

/**
 * Income one period at a time: the strip is take-home in every year of the plan (or every month the plan
 * works out one by one), the thumb runs along it, and under it is that period: each source's pay, which can
 * be pressed to change it for the period, then what's left after tax and after the budget, and what the
 * plan draws from savings.
 */
export const PeriodsDeck = memo(function PeriodsDeck({ data, saved, result }: {
  /** The plan inputs as the area shows them: with a source being tried in or out. */
  data: LedgerData;
  /** The sources as saved: a change to an amount is made to these. */
  saved: IncomeSource[];
  result: ProjectionResult;
}) {
  const savePlan = useLedger((s) => s.savePlan);
  const [by, setBy] = useState<'years' | 'months'>('years');
  const [picked, setPicked] = useState({ years: 0, months: 0 });
  const [read, setRead] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ source: IncomeSource; period: Period; bonus: boolean } | null>(null);
  const today = LocalDate.today();
  const base = today.year;
  const end = data.resolvedSettings.projectionEndYear;
  const sources = useMemo(() => data.incomes.filter((i) => i.enabled), [data]);
  const ctx = useMemo(() => periodContext(data, result, sources, today), [data, result, sources, today.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const figures = useMemo(() => {
    const all = periods(base, end);
    const list = by === 'years' ? all.filter((p) => !p.month) : all.filter((p) => p.month && !p.month.isBefore(today.monthKey));
    return list.map((p) => periodFigures(ctx, p));
  }, [ctx, by, base, end]); // eslint-disable-line react-hooks/exhaustive-deps
  const heights = useMemo(() => {
    const most = Math.max(1, ...figures.map((f) => f.net));
    return figures.map((f) => f.net / most);
  }, [figures]);
  if (!figures.length) return null;

  const i = clamp(read ?? picked[by], 0, figures.length - 1);
  const f = figures[i]!;
  const left = f.net - f.budget;
  const pay = (c: PayAmount) => {
    const name = `${c.source.name}${c.bonus ? ', bonus' : c.source.isRSU ? ', vesting' : f.period.month ? '' : ', salary'}`;
    if (!c.editable) return <Line key={c.key} label={name} value={c.amount === undefined ? '–' : cell(c.amount)} />;
    return (
      <button key={c.key} type="button" className="ph-line" onClick={() => setEditing({ source: c.source, period: f.period, bonus: c.bonus })}>
        <span className="ph-line__label"><span className="truncate">{name}</span></span>
        {c.changed && <span className="ph-growth__changed" aria-label="changed for this period" />}
        <span className="ph-line__value num">{c.amount === undefined ? '–' : cell(c.amount)}</span>
        <Icon name="edit" className="ph-line__go" />
      </button>
    );
  };
  return (
    <Deck title="By period" className="ph-growth">
      <Readout value={<Rolling value={f.net} format={dollars} />} caption={`take-home in ${periodTitle(f.period)}${f.gone ? ', retired' : ''}`}
        action={<Seg label="Income periods" value={by} onChange={(next) => { setBy(next); setRead(null); }} options={[{ value: 'years', label: 'Years' }, { value: 'months', label: 'Months' }]} />} />
      <Strip heights={heights} at={i} onRead={setRead} onAt={(index) => setPicked((p) => ({ ...p, [by]: index }))} label={`Take-home by ${by === 'years' ? 'year' : 'month'}`}
        ends={[periodTitle(figures[0]!.period), periodTitle(figures[figures.length - 1]!.period)]} />
      <div>
        {f.pay.map(pay)}
        {ctx.payroll && <Line label="401k and HSA" sub="before tax" value={cell(f.pretax)} />}
        <Line label={<strong>Take-home</strong>} value={cell(f.net)} />
        <Line label="Budget" sub="after tax" value={cell(f.budget)} />
        <Line label={<strong>Left over</strong>} value={dollars(left)} tone={left < -0.5 ? 'neg' : undefined} />
        {ctx.grants.length > 0 && <Line label="RSUs" sub="to savings" value={cell(f.rsu)} />}
      </div>
      {f.withdrawn && (
        <div className="ph-yf">
          <span className="label">Drawn from savings</span>
          <Line label={<strong>In all</strong>} value={dollars(f.withdrawn.all)} />
          {ctx.retirement.length > 0 && <Line label="From the 401k" value={dollars(f.withdrawn.retirement)} />}
          {ctx.hsa.length > 0 && <Line label="From the HSA" value={dollars(f.withdrawn.hsa)} />}
          <Line label="From other savings" value={dollars(f.withdrawn.other)} />
        </div>
      )}
      <AreaKey to="budget" />
      <AreaKey to="plan" />
      {editing && <CellEditor edit={payEdit(data, editing.source, editing.period, editing.bonus, base, saved, savePlan)} onClose={() => setEditing(null)} />}
    </Deck>
  );
});
