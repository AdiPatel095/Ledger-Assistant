import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { mortgageParts, mortgageSchedule, type LeverSpec, type ToolInputs } from '../../app/plan/model.ts';
import { Calculators } from '../../core/index.ts';
import { compact, dollars, money, percent, plural, share } from '../../ui/format.ts';
import { MoneyInput, NumberInput } from '../../ui/forms.tsx';
import { Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Ledger, Line, Readout, Row, Scene, Tabs, Tape, useScene, Values, type Piece } from '../kit.tsx';
import { LeverRow } from '../trying.tsx';
import { clamp } from './model.ts';
import { Years, type YearCol } from '../years.tsx';

type Set = (changes: Partial<ToolInputs>) => void;

/** One of a calculator's inputs as a lever. It has no saved value to come back to. */
const input = (id: string, label: string, value: number, min: number, max: number, step: number, format: (v: number) => string): LeverSpec =>
  ({ id, label, value, saved: value, min, max: Math.max(max, value), step, format });

/**
 * Compound growth: what steady saving comes to. A column a year, what you put in solid and what it earned
 * on top hatched; the year the pointer is on is laid out under them as one tape. Each input is pulled along
 * its line, or typed.
 */
export function CompoundScene({ v, set }: { v: ToolInputs; set: Set }) {
  const { on } = useScene();
  const [read, setRead] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const years = clamp(Math.round(v.years) || 1, 1, 60);
  const points = useMemo(() => Calculators.compound({ principal: v.principal, monthly: v.monthly, years, returnPct: v.returnPct }), [v.principal, v.monthly, years, v.returnPct]);
  const last = points.length - 1;
  const at = clamp(read ?? last, 0, last);
  const p = points[at];
  const top = Math.max(1, ...points.map((x) => Math.max(x.balance, x.contributed))) * 1.06;
  const cols = useMemo(() => points.map((x): YearCol => ({
    label: String(x.year),
    up: [
      { id: 'in', amount: Math.min(x.contributed, Math.max(0, x.balance)), color: 'var(--accent)', kind: 'solid' },
      { id: 'earned', amount: Math.max(0, x.balance - x.contributed), color: 'var(--accent)', kind: 'hatch' },
    ],
  })), [points]);
  const earned = p.balance - p.contributed;
  const pieces: Piece[] = [
    { id: 'in', amount: Math.min(p.contributed, Math.max(0, p.balance)), color: 'var(--accent)', label: 'Put in' },
    { id: 'earned', amount: Math.max(0, earned), color: 'var(--accent)', label: 'Earned on top', kind: 'hatch' },
  ];
  return (
    <Scene id="tools" name="Compound growth" className="lt-fc lt-pl" figure={<Rolling value={p.balance} format={dollars} />} caption={`after ${plural(p.year, 'year')} of steady saving`}
      aside={(
        <div className="lt-facts">
          <Fact label="Put in"><strong>{dollars(p.contributed)}</strong></Fact>
          <Fact label="Earned on top" tone={earned < -0.5 ? 'neg' : undefined}><strong>{dollars(earned)}</strong>{p.balance > 0.5 ? `, ${share(Math.max(0, earned) / p.balance)} of the balance` : ''}</Fact>
        </div>
      )}>
      <Channel>
        <Gutter title={`Year ${p.year}`} label={`of ${years}`} />
        <Line>
          <Years cols={cols} top={top} at={read == null ? last : null} read={read} hot={hot} live={pulling} onRead={setRead} onHot={setHot} style={{ '--yrs-h': '21.5rem' } as CSSProperties} />
        </Line>
        <Values>
          <div className="lt-legend lt-pl-key">
            <span><span className="lt-legend__solid" />What you put in</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />What it earned</span>
          </div>
        </Values>

        <Gutter title="Balance" label={`after ${plural(p.year, 'year')}`} />
        <Line>
          <Tape scale={top} pieces={pieces} labels hot={hot} dim live={pulling} onHot={setHot} style={{ '--tape-h': '5.25rem' } as CSSProperties} />
          <Axis scale={top} />
        </Line>
        <Values figure={compact(p.balance)} note={`${compact(p.contributed)} put in`} />
      </Channel>

      <Ledger spread className="lt-pl-inputs">
        <Row head name="What goes in" values={<span>Amount</span>} />
        <LeverRow free spec={input('principal', 'Starting amount', v.principal, 0, 250_000, 1000, dollars)} onHeld={setPulling} onChange={(n) => set({ principal: n })}>
          <MoneyInput value={v.principal} onChange={(n) => set({ principal: Math.max(0, n ?? 0) })} />
        </LeverRow>
        <LeverRow free spec={input('monthly', 'Added', v.monthly, 0, 10_000, 50, dollars)} onHeld={setPulling} onChange={(n) => set({ monthly: n })}>
          <MoneyInput value={v.monthly} onChange={(n) => set({ monthly: Math.max(0, n ?? 0) })} suffix="a month" />
        </LeverRow>
        <LeverRow free spec={input('years', 'For', years, 1, 60, 1, (n) => plural(n, 'year'))} onHeld={setPulling} onChange={(n) => set({ years: n })}>
          <NumberInput value={v.years} onChange={(n) => set({ years: clamp(Math.round(n ?? 1), 1, 60) })} suffix={years === 1 ? 'year' : 'years'} min={0} />
        </LeverRow>
        <LeverRow free spec={input('return', 'Yearly return', v.returnPct, 0, 15, 0.25, percent)} onHeld={setPulling} onChange={(n) => set({ returnPct: n })}>
          <NumberInput value={v.returnPct} onChange={(n) => set({ returnPct: n ?? 0 })} suffix="%" />
        </LeverRow>
      </Ledger>

      <Readout show={read != null && on && !pulling}>
        <span className="lt-readout__line"><strong>Year {p.year}</strong><span className="num">{dollars(p.balance)}</span></span>
        <span className="tiny num">{dollars(p.contributed)} put in, {dollars(earned)} earned on top</span>
      </Readout>
    </Scene>
  );
}

/**
 * A mortgage: everything the home costs over the term as one tape to scale (the down payment and the loan
 * repaid solid, interest and tax and insurance hatched), over each year's payments as a column, the part
 * that pays the loan down solid and the part that is interest hatched.
 */
export function MortgageScene({ v, set }: { v: ToolInputs; set: Set }) {
  const { on } = useScene();
  const [read, setRead] = useState<number | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const m = useMemo(() => Calculators.mortgage({ homePrice: v.homePrice, downPayment: v.down, ratePct: v.rate, years: v.term, taxInsuranceMonthly: v.taxIns }), [v.homePrice, v.down, v.rate, v.term, v.taxIns]);
  const paid = useMemo(() => mortgageSchedule(m.loan, v.rate, v.term, m.principalAndInterest), [m.loan, v.rate, v.term, m.principalAndInterest]);
  const whole = useMemo(() => mortgageParts(v, m.loan, m.totalInterest), [v, m.loan, m.totalInterest]);
  const scale = whole.whole * 1.04;
  const top = Math.max(1, ...paid.map((x) => x.principal + x.interest)) * 1.08;
  const cols = useMemo(() => paid.map((x): YearCol => ({
    label: String(x.year),
    up: [{ id: 'Loan repaid', amount: x.principal, color: 'var(--accent)', kind: 'solid' }, { id: 'Interest', amount: x.interest, color: 'var(--c2)', kind: 'hatch' }],
  })), [paid]);
  const year = read != null ? paid[clamp(read, 0, paid.length - 1)] : undefined;
  const pieces = whole.parts.map((x): Piece => ({ id: x.label, amount: x.value, color: x.color, label: x.label, kind: x.hatch ? 'hatch' : 'solid' }));
  const part = hot ? whole.parts.find((x) => x.label === hot) : undefined;
  return (
    <Scene id="mortgage" name="Mortgage" className="lt-fc lt-pl" figure={<Rolling value={m.monthlyTotal} format={money} />} caption="a month, in all"
      aside={(
        <>
          <div className="lt-facts">
            <Fact label="Principal and interest"><strong>{money(m.principalAndInterest)}</strong> a month</Fact>
            <Fact label="The loan"><strong>{dollars(m.loan)}</strong></Fact>
            <Fact label={`Interest over ${v.term} years`}><strong>{dollars(whole.interest)}</strong>{m.loan > 0.5 ? `, ${share(whole.interest / m.loan)} of the loan again` : ''}</Fact>
          </div>
          <Tabs label="Term" value={String(v.term)} options={[{ value: '15', label: '15 years' }, { value: '20', label: '20 years' }, { value: '30', label: '30 years' }]} onChange={(t) => set({ term: Number(t) })} />
        </>
      )}>
      <Channel>
        <Gutter title="Paid in all" label={`over ${v.term} years`} />
        <Line>
          <Tape scale={scale} pieces={pieces} labels hot={hot} dim live={pulling} onHot={setHot} style={{ '--tape-h': '5.25rem' } as CSSProperties} />
          <Axis scale={scale} />
        </Line>
        <Values figure={compact(whole.whole)} note={`${compact(v.homePrice)} home`} />

        <Gutter title={year ? `Year ${year.year}` : 'Each year'} label={year ? `${dollars(year.owed)} still owed` : `${dollars(top / 1.08)} at the most`} />
        <Line>
          <Years cols={cols} top={top} read={read} hot={hot} live={pulling} onRead={setRead} onHot={setHot} style={{ '--yrs-h': '18.75rem' } as CSSProperties} />
        </Line>
        <Values>
          <div className="lt-legend lt-pl-key">
            <span><span className="lt-legend__solid" />Off the loan</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--c2)' } as CSSProperties} />Interest</span>
          </div>
        </Values>
      </Channel>

      <Ledger spread className="lt-pl-inputs">
        <Row head name="The home" values={<span>Amount</span>} />
        <LeverRow free spec={input('price', 'Home price', v.homePrice, 0, 2_000_000, 5000, dollars)} onHeld={setPulling} onChange={(n) => set({ homePrice: n })}>
          <MoneyInput value={v.homePrice} onChange={(n) => set({ homePrice: Math.max(0, n ?? 0) })} />
        </LeverRow>
        <LeverRow free spec={input('down', 'Down payment', v.down, 0, Math.max(5000, v.homePrice), 5000, dollars)} onHeld={setPulling} onChange={(n) => set({ down: n })}>
          <MoneyInput value={v.down} onChange={(n) => set({ down: Math.max(0, n ?? 0) })} />
        </LeverRow>
        <LeverRow free spec={input('rate', 'Rate', v.rate, 0, 12, 0.125, percent)} onHeld={setPulling} onChange={(n) => set({ rate: n })}>
          <NumberInput value={v.rate} onChange={(n) => set({ rate: Math.max(0, n ?? 0) })} suffix="%" />
        </LeverRow>
        <LeverRow free spec={input('taxins', 'Tax and insurance', v.taxIns, 0, 3000, 25, dollars)} onHeld={setPulling} onChange={(n) => set({ taxIns: n })}>
          <MoneyInput value={v.taxIns} onChange={(n) => set({ taxIns: Math.max(0, n ?? 0) })} suffix="a month" />
        </LeverRow>
      </Ledger>

      <Readout show={(!!year || !!part) && on && !pulling}>
        {year ? (
          <>
            <span className="lt-readout__line"><strong>Year {year.year}</strong><span className="num">{dollars(year.principal + year.interest)}</span></span>
            <span className="tiny num">{dollars(year.principal)} off the loan, {dollars(year.interest)} in interest</span>
            <span className="tiny num">{dollars(year.owed)} still owed</span>
          </>
        ) : part && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': part.color } as CSSProperties} /><strong>{part.label}</strong><span className="num">{dollars(part.value)}</span></span>
            <span className="tiny num">{share(part.value / whole.whole)} of everything paid</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
