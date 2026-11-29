import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { Calculators } from '../../core/index.ts';
import { compact, dollars, money, share } from '../../ui/format.ts';
import { Field, MoneyInput, NumberInput } from '../../ui/forms.tsx';
import { cx, Panel, Rolling, Segmented } from '../../ui/kit.tsx';
import { PercentInput } from './fields.tsx';
import { PlanHead } from './Head.tsx';
import { mortgageParts, mortgageSchedule, rememberedTools, rememberTools, type ToolInputs } from './model.ts';

type Inputs = ToolInputs;

/** Two calculators that stand apart from the plan: what steady saving grows to, and what a mortgage costs. */
export function Tools() {
  const [v, setV] = useState(rememberedTools);
  const set = (changes: Partial<Inputs>) => setV((cur) => ({ ...cur, ...changes }));
  useEffect(() => rememberTools(v), [v]);
  return (
    <div className="pl">
      <section className="stage pl-top" aria-label="Calculators"><PlanHead dollars={false} /></section>
      <div className="band band--fill" style={{ '--cols': 'minmax(0, 1.25fr) minmax(0, 1fr)', '--min': '36rem' } as CSSProperties}>
        <Growth v={v} set={set} />
        <Mortgage v={v} set={set} />
      </div>
    </div>
  );
}

/**
 * Compound growth, a column a year: what you put in is solid, what it earned on top is hatched. The
 * columns rise in order, and the year under the pointer is read out.
 */
function Growth({ v, set }: { v: Inputs; set: (changes: Partial<Inputs>) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const years = Math.min(60, Math.max(1, Math.round(v.years) || 1));
  const points = useMemo(() => Calculators.compound({ principal: v.principal, monthly: v.monthly, years, returnPct: v.returnPct }), [v.principal, v.monthly, years, v.returnPct]);
  const last = points[points.length - 1];
  const most = Math.max(1, ...points.map((p) => Math.max(p.balance, p.contributed)));
  const read = at != null && points[at] ? points[at] : last;
  const growth = read.balance - read.contributed;
  return (
    <Panel title="Compound growth">
      <div className="pl-calc__form">
        <Field label="Starting amount"><MoneyInput value={v.principal} onChange={(n) => set({ principal: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Added each month"><MoneyInput value={v.monthly} onChange={(n) => set({ monthly: Math.max(0, n ?? 0) })} /></Field>
        <Field label="For"><NumberInput value={v.years} onChange={(n) => set({ years: Math.min(60, Math.max(1, Math.round(n ?? 1))) })} suffix={years === 1 ? 'year' : 'years'} min={0} /></Field>
        <Field label="Yearly return"><PercentInput value={v.returnPct} onChange={(n) => set({ returnPct: n ?? 0 })} /></Field>
      </div>
      <div className="pl-calc__figures">
        <div>
          <div className="label">After {read.year} {read.year === 1 ? 'year' : 'years'}</div>
          <div className="figure pl-calc__big"><Rolling value={read.balance} format={dollars} /></div>
        </div>
        <div>
          <div className="label">Put in</div>
          <div className="figure pl-calc__mid"><Rolling value={read.contributed} format={dollars} /></div>
        </div>
        <div>
          <div className="label">Earned on top</div>
          <div className={cx('figure pl-calc__mid', growth < -0.5 && 'neg')}><Rolling value={growth} format={dollars} /></div>
          <div className="tiny muted">{read.balance > 0.5 ? `${share(Math.max(0, growth) / read.balance)} of the balance` : ''}</div>
        </div>
      </div>
      <div className="pl-bars" style={{ '--count': points.length } as CSSProperties} onPointerLeave={() => setAt(null)}
        role="img" aria-label={`Balance by year: ${dollars(last.balance)} after ${years} years, of which ${dollars(last.balance - last.contributed)} is growth`}>
        {points.map((p, i) => (
          <span key={p.year} className={cx('pl-bar', at === i && 'pl-bar--at')} style={{ '--n': i } as CSSProperties} onPointerEnter={() => setAt(i)}>
            <span className="pl-bar__all" style={{ '--v': Math.max(0, p.balance) / most } as CSSProperties} />
            <span className="pl-bar__in" style={{ '--v': Math.min(p.contributed, Math.max(0, p.balance)) / most } as CSSProperties} />
          </span>
        ))}
      </div>
      <div className="pl-bars__axis tiny muted num" aria-hidden="true"><span>now</span><span>the tallest is {compact(most)}</span><span>year {years}</span></div>
      <div className="legend">
        <span className="legend__item"><span className="legend__dot" style={{ '--swatch': 'var(--accent)' } as CSSProperties} />What you put in</span>
        <span className="legend__item"><span className="pl-swatch pl-swatch--accent" />What it earned</span>
      </div>
    </Panel>
  );
}

/**
 * A mortgage: the monthly cost, everything the home costs over the term to scale, and each year's payments
 * as a column, the part that pays the loan down solid and the part that is interest hatched.
 */
function Mortgage({ v, set }: { v: Inputs; set: (changes: Partial<Inputs>) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const m = useMemo(() => Calculators.mortgage({ homePrice: v.homePrice, downPayment: v.down, ratePct: v.rate, years: v.term, taxInsuranceMonthly: v.taxIns }), [v.homePrice, v.down, v.rate, v.term, v.taxIns]);
  const paid = useMemo(() => mortgageSchedule(m.loan, v.rate, v.term, m.principalAndInterest), [m.loan, v.rate, v.term, m.principalAndInterest]);
  const { whole, interest, parts } = mortgageParts(v, m.loan, m.totalInterest);
  const most = Math.max(1, ...paid.map((p) => p.principal + p.interest));
  const read = at != null ? paid[at] : undefined;
  return (
    <Panel title="Mortgage">
      <div className="pl-calc__form">
        <Field label="Home price"><MoneyInput value={v.homePrice} onChange={(n) => set({ homePrice: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Down payment"><MoneyInput value={v.down} onChange={(n) => set({ down: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Rate"><PercentInput value={v.rate} onChange={(n) => set({ rate: Math.max(0, n ?? 0) })} /></Field>
        <Field label="Tax and insurance, a month"><MoneyInput value={v.taxIns} onChange={(n) => set({ taxIns: Math.max(0, n ?? 0) })} /></Field>
      </div>
      <div className="pl-calc__term">
        <span className="label">Term</span>
        <Segmented label="Term" value={String(v.term)} onChange={(t) => set({ term: Number(t) })} options={[{ value: '15', label: '15 years' }, { value: '20', label: '20 years' }, { value: '30', label: '30 years' }]} />
      </div>
      <div className="pl-calc__figures">
        <div>
          <div className="label">A month, in all</div>
          <div className="figure pl-calc__big"><Rolling value={m.monthlyTotal} format={money} /></div>
          <div className="tiny muted num">{money(m.principalAndInterest)} principal and interest, {money(v.taxIns)} tax and insurance</div>
        </div>
        <div>
          <div className="label">The loan</div>
          <div className="figure pl-calc__mid"><Rolling value={m.loan} format={dollars} /></div>
        </div>
        <div>
          <div className="label">Interest over {v.term} years</div>
          <div className="figure pl-calc__mid"><Rolling value={interest} format={dollars} /></div>
          <div className="tiny muted">{m.loan > 0.5 ? `${share(interest / m.loan)} of the loan again` : ''}</div>
        </div>
      </div>
      <div className="pl-split pl-split--ground">
        <div className="pl-split__head"><span className="figure pl-split__total num">{dollars(whole)}</span><span className="muted">paid over {v.term} years, to scale</span></div>
        <div className="pl-split__bar" aria-hidden="true">
          {parts.map((p, n) => (
            <span key={p.label} className={cx('pl-split__part', p.hatch && 'pl-split__part--hatch')} style={{ '--c': p.color, '--n': n, flexGrow: p.value / whole } as CSSProperties} />
          ))}
        </div>
        <div className="pl-split__key">
          {parts.map((p) => (
            <span key={p.label} className="pl-split__item">
              <span className="row__dot" style={{ background: p.color }} />
              <span className="label">{p.label}</span>
              <span className="num">{dollars(p.value)}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="pl-calc__read small num">
        {read && <><strong>Year {read.year}:</strong> {dollars(read.principal)} off the loan, {dollars(read.interest)} in interest, {dollars(read.owed)} still owed</>}
      </div>
      <div className="pl-bars pl-bars--loan" style={{ '--count': paid.length } as CSSProperties} onPointerLeave={() => setAt(null)}
        role="img" aria-label={`Payments by year: interest takes ${share(paid.length ? paid[0].interest / Math.max(1, paid[0].interest + paid[0].principal) : 0)} of the first year's payments`}>
        {paid.map((p, i) => (
          <span key={p.year} className={cx('pl-bar', at === i && 'pl-bar--at')} style={{ '--n': i } as CSSProperties} onPointerEnter={() => setAt(i)}>
            <span className="pl-bar__all pl-bar__all--cost" style={{ '--v': (p.principal + p.interest) / most } as CSSProperties} />
            <span className="pl-bar__in" style={{ '--v': p.principal / most } as CSSProperties} />
          </span>
        ))}
      </div>
      <div className="pl-bars__axis tiny muted num" aria-hidden="true"><span>year 1</span><span>{dollars(most)} a year</span><span>year {v.term}</span></div>
    </Panel>
  );
}
