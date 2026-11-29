import { memo, useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { PercentInput } from '../../app/plan/fields.tsx';
import { mortgageParts, mortgageSchedule, rememberedTools, rememberTools, type ToolInputs } from '../../app/plan/model.ts';
import { Calculators } from '../../core/index.ts';
import { dollars, money, share } from '../../ui/format.ts';
import { Field, MoneyInput, NumberInput } from '../../ui/forms.tsx';
import { cx, Rolling } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import { Deck, Line, Readout, Seg } from '../kit.tsx';
import { clamp } from './ease.ts';

const f2 = (n: number): string => n.toFixed(2);

/**
 * A column a year, read by the thumb: the whole column is hatched and the part inside it is solid (what was
 * put in under what it earned; the loan paid down under the interest). `onRead` gives the year under the
 * thumb, then null.
 */
function Bars({ all, inner, at, onRead, label, cost }: { all: number[]; inner: number[]; at: number; onRead: (index: number | null) => void; label: string; cost?: boolean }) {
  const n = Math.max(1, all.length);
  const shape = (values: number[]): string => {
    const pts = ['0% 100%'];
    values.forEach((v, i) => pts.push(`${f2((i / n) * 100)}% ${f2((1 - clamp(v, 0, 1) * 0.96) * 100)}%`, `${f2(((i + 1) / n) * 100)}% ${f2((1 - clamp(v, 0, 1) * 0.96) * 100)}%`));
    pts.push('100% 100%');
    return `polygon(${pts.join(',')})`;
  };
  const scrub = useScrub({ onRead: ({ fx }) => onRead(clamp(Math.floor(fx * n), 0, n - 1)), onEnd: () => onRead(null) });
  return (
    <div className={cx('ph-calc__bars', cost && 'ph-calc__bars--cost')} role="img" aria-label={label} {...scrub}>
      <span className="ph-calc__all" style={{ clipPath: shape(all) }} />
      <span className="ph-calc__in" style={{ clipPath: shape(inner) }} />
      <span className="ph-calc__at" style={{ left: `${f2((clamp(at, 0, n - 1) / n) * 100)}%`, width: `${f2(100 / n)}%` }} />
    </div>
  );
}

/** Two calculators that stand apart from the plan: what steady saving grows to, and what a mortgage costs. What's typed is kept in this browser. */
export const ToolsDecks = memo(function ToolsDecks() {
  const [v, setV] = useState(rememberedTools);
  const set = (changes: Partial<ToolInputs>) => setV((cur) => ({ ...cur, ...changes }));
  useEffect(() => rememberTools(v), [v]);
  return (
    <>
      <Growth v={v} set={set} />
      <Mortgage v={v} set={set} />
    </>
  );
});

function Growth({ v, set }: { v: ToolInputs; set: (changes: Partial<ToolInputs>) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const years = Math.min(60, Math.max(1, Math.round(v.years) || 1));
  const points = useMemo(() => Calculators.compound({ principal: v.principal, monthly: v.monthly, years, returnPct: v.returnPct }), [v.principal, v.monthly, years, v.returnPct]);
  const most = Math.max(1, ...points.map((p) => Math.max(p.balance, p.contributed)));
  const i = clamp(at ?? points.length - 1, 0, points.length - 1);
  const read = points[i]!;
  const growth = read.balance - read.contributed;
  return (
    <Deck title="Compound growth" className="ph-calc">
      <div className="fields">
        <Field label="Starting amount"><MoneyInput value={v.principal} onChange={(n) => set({ principal: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Added each month"><MoneyInput value={v.monthly} onChange={(n) => set({ monthly: Math.max(0, n ?? 0) })} /></Field>
        <Field label="For"><NumberInput value={v.years} onChange={(n) => set({ years: Math.min(60, Math.max(1, Math.round(n ?? 1))) })} suffix={years === 1 ? 'year' : 'years'} min={0} /></Field>
        <Field label="Yearly return"><PercentInput value={v.returnPct} onChange={(n) => set({ returnPct: n ?? 0 })} /></Field>
      </div>
      <Readout value={<Rolling value={read.balance} format={dollars} />} caption={`after ${read.year} ${read.year === 1 ? 'year' : 'years'}`} />
      <Bars all={points.map((p) => Math.max(0, p.balance) / most)} inner={points.map((p) => Math.min(p.contributed, Math.max(0, p.balance)) / most)}
        at={i} onRead={setAt} label="The balance by year, with what you put in inside it" />
      <div className="ph-calc__ends tiny muted num" aria-hidden="true"><span>Now</span><span>Year {years}</span></div>
      <div>
        <Line dot="var(--accent)" label="Put in" value={<Rolling value={read.contributed} format={dollars} />} />
        <Line label="Earned on top" sub={read.balance > 0.5 ? `${share(Math.max(0, growth) / read.balance)} of the balance` : undefined}
          value={<Rolling value={growth} format={dollars} />} tone={growth < -0.5 ? 'neg' : undefined} />
      </div>
    </Deck>
  );
}

function Mortgage({ v, set }: { v: ToolInputs; set: (changes: Partial<ToolInputs>) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const m = useMemo(() => Calculators.mortgage({ homePrice: v.homePrice, downPayment: v.down, ratePct: v.rate, years: v.term, taxInsuranceMonthly: v.taxIns }), [v.homePrice, v.down, v.rate, v.term, v.taxIns]);
  const paid = useMemo(() => mortgageSchedule(m.loan, v.rate, v.term, m.principalAndInterest), [m.loan, v.rate, v.term, m.principalAndInterest]);
  const { whole, interest, parts } = mortgageParts(v, m.loan, m.totalInterest);
  const most = Math.max(1, ...paid.map((p) => p.principal + p.interest));
  const i = clamp(at ?? 0, 0, Math.max(0, paid.length - 1));
  const read = paid[i];
  return (
    <Deck title="Mortgage" className="ph-calc">
      <div className="fields">
        <Field label="Home price"><MoneyInput value={v.homePrice} onChange={(n) => set({ homePrice: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Down payment"><MoneyInput value={v.down} onChange={(n) => set({ down: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Rate"><PercentInput value={v.rate} onChange={(n) => set({ rate: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Tax and insurance, a month"><MoneyInput value={v.taxIns} onChange={(n) => set({ taxIns: Math.max(0, n ?? 0) })} /></Field>
      </div>
      <Seg label="Term" value={String(v.term)} onChange={(t) => set({ term: Number(t) })} options={[{ value: '15', label: '15 years' }, { value: '20', label: '20 years' }, { value: '30', label: '30 years' }]} />
      <Readout value={<Rolling value={m.monthlyTotal} format={money} />} caption="a month, in all" />
      <div>
        <Line label="Principal and interest" value={money(m.principalAndInterest)} />
        <Line label="Tax and insurance" value={money(v.taxIns)} />
        <Line label="The loan" value={<Rolling value={m.loan} format={dollars} />} />
        <Line label={`Interest over ${v.term} years`} sub={m.loan > 0.5 ? `${share(interest / m.loan)} of the loan again` : undefined} value={<Rolling value={interest} format={dollars} />} />
      </div>
      <div className="ph-calc__split" aria-hidden="true">
        {parts.map((p) => <span key={p.label} className={cx(p.hatch && 'ph-calc__part--hatch')} style={{ '--c': p.color, flexGrow: p.value / whole } as CSSProperties} />)}
      </div>
      <div>
        {parts.map((p) => <Line key={p.label} dot={p.color} label={p.label} value={dollars(p.value)} />)}
        <Line label={<strong>Paid over {v.term} years</strong>} value={dollars(whole)} />
      </div>
      {read && (
        <>
          <Readout value={<Rolling value={read.owed} format={dollars} />} caption={`still owed after year ${read.year}; ${dollars(read.principal)} off the loan, ${dollars(read.interest)} in interest`} />
          <Bars cost all={paid.map((p) => (p.principal + p.interest) / most)} inner={paid.map((p) => p.principal / most)} at={i} onRead={setAt}
            label="Each year's payments, with the part that pays the loan down inside them" />
          <div className="ph-calc__ends tiny muted num" aria-hidden="true"><span>Year 1</span><span>Year {v.term}</span></div>
        </>
      )}
    </Deck>
  );
}
