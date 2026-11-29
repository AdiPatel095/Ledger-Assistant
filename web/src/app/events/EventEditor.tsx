import { useMemo, type CSSProperties, type ReactNode } from '@ledger/view';
import { EventCost, LifeEvent, LocalDate, MonthKey, Purchase, type LedgerData, type PurchaseKind } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural } from '../../ui/format.ts';
import { Actions, Choice, ConfirmButton, Dialog, Field, Fields, MoneyInput, NumberInput, TextInput, Toggle } from '../../ui/forms.tsx';
import { Badge, cx, Icon } from '../../ui/kit.tsx';
import { monthName, symbolIcon } from '../month.ts';
import { PercentInput, useFields, YearInput } from '../plan/fields.tsx';
import { ownSetupNote, useOwnSetup, validYear } from '../plan/model.ts';
import { usePlanView } from '../plan/view.ts';
import {
  addedSpan, budgetGroups, CHOICES, eventsWith, groupColor, hasEarlier, isPurchase, loanGroup, roadOf, starterCosts, WHATS, whatOf,
  type What, isLoan, isLoanEvent, eventWhen,
} from './model.ts';
import './events.css.js';

/** Apple symbol names, which is what the records carry; the page draws their Material counterparts. */
const SYMBOLS = ['sparkles', 'house', 'car', 'gift', 'heart', 'figure.and.child.holdinghands', 'stroller', 'graduationcap', 'airplane', 'suitcase', 'briefcase', 'banknote', 'building.columns', 'cross.case', 'hammer', 'beach.umbrella', 'pawprint', 'star'];

/** A running cost while it's being typed. */
interface CostRow {
  key: number;
  name: string;
  monthly: number | undefined;
  categoryId: string;
  /** Empty or 0: as long as the purchase is kept, or from then on. */
  years: number | undefined;
  after: number | undefined;
}

interface EventFields {
  /** What it is; undefined until it's first chosen. */
  what: What | undefined;
  /** The choice of what it is is open (again). */
  choosing: boolean;
  name: string;
  year: number | undefined;
  month: string;
  symbol: string;
  /** A cost or a windfall: the amount, and how many years it repeats. */
  amount: number | undefined;
  years: number | undefined;
  /** A purchase. */
  price: number | undefined;
  down: number | undefined;
  ratePct: number | undefined;
  termYears: number | undefined;
  loanGroup: string;
  appreciationPct: number | undefined;
  sells: boolean;
  /** Selling the one before: paid with what that sale leaves plus `borrow`, so the price follows it. */
  equity: boolean;
  borrow: number | undefined;
  /** A home: the one kept for good, whose value isn't shown. */
  retire: boolean;
  /** A loan on its own: the money lands in your accounts on day one; years before the first payment. */
  cash: boolean;
  defer: number | undefined;
  costs: CostRow[];
  /** The running costs are still the rows the kind starts with: choosing another kind replaces them. */
  starter: boolean;
}

let keys = 0;
const rowOf = (c: EventCost): CostRow => ({ key: ++keys, name: c.name, monthly: c.monthly, categoryId: c.categoryId ?? '', years: c.years || undefined, after: c.afterYears || undefined });

type LoanFields = Pick<EventFields, 'loanGroup' | 'ratePct' | 'termYears' | 'appreciationPct'>;

/** The loan a purchase of a kind starts with: a car on five years and losing value, a home on thirty. */
const loanStart = (what: What, data: LedgerData): LoanFields => ({
  loanGroup: loanGroup(what, data) ?? '',
  ratePct: what === 'car' || what === 'carLoan' ? 7 : what === 'personalLoan' ? 11 : 6.5,
  termYears: what === 'car' || what === 'personalLoan' ? 5 : what === 'carLoan' ? 6 : what === 'studentLoan' ? 10 : 30,
  appreciationPct: what === 'car' ? -15 : 0,
});
const borrows = (what: What | undefined): boolean => !!what && (isPurchase(what) || isLoan(what));

/**
 * What choosing a kind sets: its icon, its loan and (for a new event) the rows it starts with. Whatever has
 * been changed from the last kind's starting values is kept.
 */
function chosen(what: What, f: Pick<EventFields, 'what' | 'symbol' | 'starter' | 'costs'> & LoanFields, data: LedgerData): Partial<EventFields> {
  const was = borrows(f.what) ? loanStart(f.what!, data) : undefined;
  const untyped = !was || (f.loanGroup === was.loanGroup && f.ratePct === was.ratePct && f.termYears === was.termYears && f.appreciationPct === was.appreciationPct);
  return {
    what, choosing: false,
    symbol: !f.what || f.symbol === WHATS[f.what].symbol ? WHATS[what].symbol : f.symbol,
    costs: f.starter ? starterCosts(what, data).map(rowOf) : f.costs,
    ...(borrows(what) && untyped ? loanStart(what, data) : {}),
    // A personal loan's money comes to you; a student loan waits while you study.
    ...(isLoan(what) ? { cash: what === 'personalLoan', defer: what === 'studentLoan' ? 4 : undefined } : {}),
  };
}

/**
 * A life event, typed. A new one starts with what it is (a home, a car, a child, a one-off cost, a
 * windfall); that decides the fields and the running costs it starts with. Beside the fields, what it comes
 * to: worked out by the core on the plan's events with this one swapped in.
 */
export function EventEditor({ event, what, onClose }: {
  event: LifeEvent | undefined;
  /** For a new event: the kind already chosen. */
  what?: What;
  onClose: () => void;
}) {
  const current = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const removePlan = useLedger((s) => s.removePlan);
  const own = useOwnSetup();
  const today = LocalDate.today();
  const next = today.year + 1;
  const groups = useMemo(() => budgetGroups(current), [current]);
  const [f, set] = useFields<EventFields>(() => {
    const p = event?.purchase;
    const base: EventFields = {
      what: event ? whatOf(event) : undefined, choosing: !event && !what, name: event?.name ?? '', year: event?.year ?? next, month: String(event?.month ?? 1), symbol: event?.symbol ?? 'sparkles',
      amount: p ? undefined : event?.amount, years: event?.years ?? 1,
      price: p?.price, down: p ? event?.amount : undefined, ratePct: p?.ratePct ?? 6.5, termYears: p?.termYears ?? 30,
      loanGroup: p?.categoryId ?? '', appreciationPct: p?.appreciationPct ?? 0, sells: p?.sellsPrevious ?? false,
      equity: p?.borrow !== undefined, borrow: p?.borrow, retire: p?.retirementHome ?? false, cash: p?.cash ?? false, defer: p?.deferYears,
      costs: (event?.costs ?? []).map(rowOf), starter: !event,
    };
    return what && !event ? { ...base, ...chosen(what, base, current) } : base;
  });
  const info = f.what ? WHATS[f.what] : undefined;
  const buying = !!f.what && isPurchase(f.what);
  const borrowing = !!f.what && isLoan(f.what);
  const kind = f.what === 'home' ? 'home' : f.what === 'car' ? 'car' : 'other';
  const year = validYear(f.year);
  const term = f.termYears ?? 0;
  const canSell = buying && hasEarlier(current.lifeEvents, kind, year ?? next, Number(f.month), event?.id);
  // Paid with the equity of the one it sells plus a loan: the price and the down payment are worked out.
  const equity = f.equity && f.sells && canSell && term > 0;
  const setCost = (key: number, changes: Partial<CostRow>) => set({ starter: false, costs: f.costs.map((c) => (c.key === key ? { ...c, ...changes } : c)) });

  const problem = !f.what ? undefined
    : !f.name.trim() ? 'Give it a name.'
    : year === undefined ? `The year needs to be a year, like ${next}.`
    : borrowing && !((f.price ?? 0) > 0) ? 'The amount borrowed needs to be more than zero.'
    : borrowing && (f.termYears === undefined || term <= 0 || term > 50) ? 'The loan can run from 1 to 50 years.'
    : borrowing && ((f.ratePct ?? 0) < 0 || (f.ratePct ?? 0) >= 100) ? 'The loan rate needs to be between 0% and 100%.'
    : borrowing && ((f.defer ?? 0) < 0 || (f.defer ?? 0) > 30) ? 'Payments can begin from 0 to 30 years later.'
    : equity && (f.borrow === undefined || f.borrow < 0) ? 'Type what will be borrowed, or 0.'
    : buying && !equity && !((f.price ?? 0) > 0) ? 'The price needs to be more than zero.'
    : buying && (f.termYears === undefined || term < 0 || term > 50) ? 'The loan can run from 0 to 50 years; 0 means it is paid in full.'
    : buying && !equity && term > 0 && (f.down ?? 0) < 0 ? "The down payment can't be negative."
    : buying && !equity && term > 0 && (f.down ?? 0) > (f.price ?? 0) ? "The down payment can't be more than the price."
    : buying && term > 0 && ((f.ratePct ?? 0) < 0 || (f.ratePct ?? 0) >= 100) ? 'The loan rate needs to be between 0% and 100%.'
    : buying && ((f.appreciationPct ?? 0) <= -100 || (f.appreciationPct ?? 0) > 100) ? 'The yearly change in value needs to be between −100% and 100%.'
    : !buying && !borrowing && (f.amount ?? 0) < 0 ? "The amount can't be negative. Choose a windfall for money that comes in."
    : !buying && !borrowing && !((f.amount ?? 0) > 0) && f.costs.length === 0 ? 'The amount needs to be more than zero, unless it has running costs.'
    : !buying && !borrowing && (!Number.isInteger(f.years ?? 1) || (f.years ?? 1) < 1 || (f.years ?? 1) > 40) ? 'It can last from 1 to 40 years.'
    : f.costs.some((c) => !c.name.trim()) ? 'Name each running cost, or remove the row.'
    : f.costs.some((c) => !((c.monthly ?? 0) > 0)) ? 'Each running cost needs an amount a month, or remove the row.'
    : f.costs.some((c) => (c.years ?? 0) < 0 || (c.years ?? 0) > 100 || (c.after ?? 0) < 0 || (c.after ?? 0) > 100) ? 'A running cost can last, or wait, from 0 to 100 years.'
    : undefined;

  // The event as it would be saved. While a field is still wrong, what's typed so far stands in, for the summary.
  const built = useMemo((): LifeEvent => (event ?? new LifeEvent({ name: '', year: next, amount: 0 })).copy({
    name: f.name.trim(), kind: f.what === 'windfall' ? 'income' : 'expense', year: year ?? event?.year ?? next,
    month: f.month === '1' ? undefined : Number(f.month), symbol: f.symbol,
    // The amount of a purchase is its down payment; paid in full, that's the whole price.
    // A loan on its own has no day-one amount of its own: what's borrowed is the purchase's price.
    // Paid with a sale's equity, the down payment is worked out; with nothing to sell it would all be borrowed.
    amount: borrowing || equity ? 0 : buying ? (term > 0 ? Math.min(Math.max(0, f.down ?? 0), f.price ?? 0) : f.price ?? 0) : Math.max(0, f.amount ?? 0),
    years: buying || borrowing ? 1 : Math.max(1, Math.round(f.years ?? 1)),
    purchase: borrowing ? new Purchase({
      kind: f.what as PurchaseKind, price: Math.max(0, f.price ?? 0), ratePct: f.ratePct ?? 0, termYears: Math.max(0, term), categoryId: f.loanGroup || undefined,
      appreciationPct: 0, sellsPrevious: false, cash: f.cash ? true : undefined, deferYears: (f.defer ?? 0) > 0 ? f.defer : undefined,
    }) : buying ? new Purchase({
      kind, price: Math.max(0, (equity ? f.borrow : f.price) ?? 0), ratePct: f.ratePct ?? 0, termYears: Math.max(0, term), categoryId: f.loanGroup || undefined,
      appreciationPct: f.appreciationPct ?? 0, sellsPrevious: f.sells && canSell, retirementHome: kind === 'home' && f.retire ? true : undefined,
      borrow: equity ? Math.max(0, f.borrow ?? 0) : undefined,
    }) : undefined,
    costs: f.costs.length ? f.costs.map((c) => new EventCost({ name: c.name.trim(), monthly: Math.max(0, c.monthly ?? 0), categoryId: c.categoryId || undefined, years: Math.max(0, c.years ?? 0), afterYears: c.after || undefined })) : undefined,
  }), [event, next, f, year, buying, borrowing, term, kind, canSell, equity]);

  const save = () => {
    savePlan(built);
    // A year of this event that was being tried is settled by what's saved here.
    const view = usePlanView.getState();
    if (view.draft?.records.some((r) => r.id === built.id)) view.tryRecord(built);
    onClose();
  };
  const remove = () => {
    if (!event) return;
    const view = usePlanView.getState();
    if (view.draft?.records.some((r) => r.id === event.id)) view.discard();
    removePlan(event);
    onClose();
  };
  const groupOptions = [{ value: '', label: 'No budget group' }, ...groups.map((g) => ({ value: g.id, label: g.name }))];

  return (
    <Dialog open onClose={onClose} wide title={event ? event.name : info && !f.choosing ? `New life event: ${info.label.toLowerCase()}` : 'New life event'}
      detail={f.what && !f.choosing ? ownSetupNote(own) : undefined}
      footer={f.what && !f.choosing && (
        <Actions onCancel={onClose} onSave={save} saveLabel={event ? 'Save changes' : 'Add event'} disabled={!!problem}
          danger={event && <ConfirmButton label="Delete" confirm="Delete this event for good?" onConfirm={remove} />} />
      )}>
      {f.choosing || !f.what || !info ? (
        <div className="ev-kinds" role="group" aria-label="What kind of event">
          {CHOICES.map((id, i) => (
            <button key={id} type="button" className="ev-kind" style={{ '--i': i } as CSSProperties} onClick={() => set(chosen(id, f, current))}>
              <Badge icon={WHATS[id].icon} size="2.75rem" solid />
              <span className="ev-kind__text">
                <span className="title">{WHATS[id].label}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="ev-ed">
          <div className="ev-ed__form">
            <div className="ev-ed__what">
              <Badge icon={info.icon} size="2.25rem" solid />
              <span className="title">{info.label}</span>
              <button type="button" className="btn btn--small" onClick={() => set({ choosing: true })}>Change what it is</button>
            </div>
            <Field label="Name"><TextInput value={f.name} onChange={(name) => set({ name })} autoFocus={!event} placeholder={info.example} /></Field>
            <Fields>
              <Field label="Year"><YearInput value={f.year} onChange={(y) => set({ year: y })} /></Field>
              <Field label={borrowing ? 'Begins in' : buying ? 'Bought in' : 'Lands in'}>
                <Choice value={f.month} onChange={(month) => set({ month })}
                  options={Array.from({ length: 12 }, (_, m) => ({ value: String(m + 1), label: monthName(new MonthKey(2000, m + 1)) }))} />
              </Field>
            </Fields>

            {borrowing ? (
              <>
                <Heading>The loan</Heading>
                <Fields>
                  <Field label="Amount borrowed"><MoneyInput value={f.price} onChange={(price) => set({ price })} /></Field>
                  <Field label="Rate a year"><PercentInput value={f.ratePct} onChange={(ratePct) => set({ ratePct })} /></Field>
                  <Field label="Runs for">
                    <NumberInput value={f.termYears} onChange={(termYears) => set({ termYears })} suffix={f.termYears === 1 ? 'year' : 'years'} />
                  </Field>
                  <Field label="Payments begin after">
                    <NumberInput value={f.defer} onChange={(defer) => set({ defer })} suffix={f.defer === 1 ? 'year' : 'years'} placeholder="0" min={0} />
                  </Field>
                  <Field label="The payment goes on">
                    <Choice value={f.loanGroup} onChange={(group) => set({ loanGroup: group })} options={groupOptions} />
                  </Field>
                </Fields>
                <Toggle value={f.cash} onChange={(cash) => set({ cash })} label="The money comes to me" />
              </>
            ) : buying ? (
              <>
                <Heading>The {info.noun} and its loan</Heading>
                <Fields>
                  {equity
                    ? <Field label="Borrowed"><MoneyInput value={f.borrow} onChange={(borrow) => set({ borrow })} placeholder="0" /></Field>
                    : <Field label="Price"><MoneyInput value={f.price} onChange={(price) => set({ price })} /></Field>}
                  <Field label="Loan runs for">
                    <NumberInput value={f.termYears} onChange={(termYears) => set({ termYears })} suffix={f.termYears === 1 ? 'year' : 'years'} />
                  </Field>
                  {term > 0 && !equity && <Field label="Down payment"><MoneyInput value={f.down} onChange={(down) => set({ down })} placeholder="0" /></Field>}
                  {term > 0 && <Field label="Loan rate a year"><PercentInput value={f.ratePct} onChange={(ratePct) => set({ ratePct })} /></Field>}
                  <Field label="The loan payment goes on">
                    <Choice value={f.loanGroup} onChange={(group) => set({ loanGroup: group })} options={groupOptions} />
                  </Field>
                  <Field label="Its value changes, a year">
                    <PercentInput value={f.appreciationPct} onChange={(appreciationPct) => set({ appreciationPct })} />
                  </Field>
                </Fields>
                {canSell && (
                  <Toggle value={f.sells} onChange={(sells) => set({ sells })} label={`Sell the previous ${info.noun} when this one is bought`} />
                )}
                {canSell && f.sells && term > 0 && (
                  <Toggle value={f.equity} label="Pay with the equity from the sale, plus a loan"
                    onChange={(on) => set({ equity: on, borrow: on ? f.borrow ?? Math.max(0, (f.price ?? 0) - (f.down ?? 0)) : f.borrow })} />
                )}
                {f.what === 'home' && (
                  <Toggle value={f.retire} onChange={(retire) => set({ retire })} label="This is the retirement home" />
                )}
              </>
            ) : (
              <Fields>
                <Field label={f.what === 'child' ? 'Cost when they arrive' : 'Amount'} hint="In today's dollars.">
                  <MoneyInput value={f.amount} onChange={(amount) => set({ amount })} placeholder="0" />
                </Field>
                <Field label="Lasts">
                  <NumberInput value={f.years} onChange={(years) => set({ years })} suffix={f.years === 1 ? 'year' : 'years'} min={0} />
                </Field>
              </Fields>
            )}

            <Heading detail="in today's dollars">Running costs</Heading>
            {f.costs.length === 0 ? (
              <p className="small muted">None.</p>
            ) : (
              <div className="ev-costs">
                {f.costs.map((c) => (
                  <div key={c.key} className="ev-cost">
                    <label className="ev-cost__cell"><span className="label">What</span><TextInput value={c.name} onChange={(name) => setCost(c.key, { name })} placeholder="Insurance" /></label>
                    <label className="ev-cost__cell"><span className="label">A month</span><MoneyInput value={c.monthly} onChange={(monthly) => setCost(c.key, { monthly })} /></label>
                    <label className="ev-cost__cell"><span className="label">Budget group</span><Choice value={c.categoryId} onChange={(categoryId) => setCost(c.key, { categoryId })} options={groupOptions} /></label>
                    <label className="ev-cost__cell"><span className="label">For</span><NumberInput value={c.years} onChange={(years) => setCost(c.key, { years })} suffix="years" placeholder="all" min={0} /></label>
                    <label className="ev-cost__cell"><span className="label">Begins after</span><NumberInput value={c.after} onChange={(after) => setCost(c.key, { after })} suffix="years" placeholder="0" min={0} /></label>
                    <button type="button" className="iconbtn ev-cost__remove" aria-label={`Remove ${c.name || 'this running cost'}`} title="Remove"
                      onClick={() => set({ starter: false, costs: f.costs.filter((o) => o.key !== c.key) })}><Icon name="close" /></button>
                  </div>
                ))}
              </div>
            )}
            <div className="ev-ed__more">
              <button type="button" className="btn btn--small" onClick={() => set({ starter: false, costs: [...f.costs, { key: ++keys, name: '', monthly: undefined, categoryId: f.loanGroup, years: undefined, after: undefined }] })}>
                <Icon name="add" />Add a running cost
              </button>
              {f.costs.length === 0 && starterCosts(f.what, current).length > 0 && (
                <button type="button" className="btn btn--small" onClick={() => set({ costs: starterCosts(f.what!, current).map(rowOf) })}>Start with the usual ones for {info.label.toLowerCase()}</button>
              )}
            </div>

            <div className="field">
              <span className="label">Icon</span>
              <div className="ev-symbols" role="group" aria-label="Icon">
                {SYMBOLS.map((symbol) => (
                  <button key={symbol} type="button" className="ev-symbol" aria-pressed={f.symbol === symbol} aria-label={symbolIcon(symbol).replace(/_/g, ' ')} onClick={() => set({ symbol })}>
                    <Icon name={symbolIcon(symbol)} fill={f.symbol === symbol} />
                  </button>
                ))}
              </div>
            </div>
            {problem && <p className="small warn ev-problem" role="alert"><Icon name="error" fill /> {problem}</p>}
          </div>
          <Summary event={built} data={current} />
        </div>
      )}
    </Dialog>
  );
}

function Heading({ children, detail }: { children: ReactNode; detail?: ReactNode }) {
  return (
    <div className="ev-heading">
      <h3 className="title">{children}</h3>
      {detail != null && <span className="small muted">{detail}</span>}
    </div>
  );
}

function Line({ label, children, tone, strong }: { label: ReactNode; children: ReactNode; tone?: 'pos' | 'neg'; strong?: boolean }) {
  return (
    <div className={cx('ev-sum__line', strong && 'ev-sum__line--strong')}>
      <dt>{label}</dt>
      <dd className={cx('num', tone)}>{children}</dd>
    </div>
  );
}

/** A line the event adds to the budget: its color, its name, and where or when it lands. */
function What({ color, name, where }: { color: string; name: string; where: string }) {
  return (
    <>
      <span className="ev-dot" style={{ background: color }} />
      <span className="ev-sum__what"><span>{name}</span><span className="tiny muted">{where}</span></span>
    </>
  );
}

/**
 * What the event comes to, as it's typed: the core's own working on the plan's events with this one swapped
 * in. Amounts are in the dollars of the year it happens, which is what the plan pays.
 */
function Summary({ event, data }: { event: LifeEvent; data: LedgerData }) {
  const settings = data.resolvedSettings;
  const groups = useMemo(() => budgetGroups(data), [data]);
  const road = useMemo(() => roadOf({
    events: eventsWith(data.lifeEvents, event), groups, inflationPct: settings.inflationPct, start: LocalDate.today().monthKey,
    endYear: settings.projectionEndYear, real: false,
  }), [data.lifeEvents, event, groups, settings.inflationPct, settings.projectionEndYear]);
  const r = road.events.find((x) => x.event.id === event.id);
  if (!r) return null;
  const s = r.schedule, year = s.starts.year;
  const sold = s.sells;
  const net = r.dayOne.reduce((n, d) => n + d.amount, 0);
  const first = r.dayOne.find((d) => !d.sale);
  const repeats = r.dayOne.filter((d) => !d.sale).length;
  const now = r.adds.filter((a) => a.from === year), later = r.adds.filter((a) => a.from !== year);
  const color = (id: string | undefined): string => groupColor(groups, id);
  return (
    <aside className="ev-sum" aria-label="What it comes to">
      <h3 className="title ev-sum__head">What it comes to</h3>

      {isLoanEvent(event) ? (
        s.price > 0.005 ? (
          <dl className="ev-sum__lines">
            <Line label="Borrowed" tone={s.received > 0.005 ? 'pos' : undefined} strong={s.received > 0.005}>{s.received > 0.005 ? `+${dollars(s.received)} on day one` : dollars(s.price)}</Line>
            {s.defer > 0 && <Line label="Owed when payments begin">{dollars(s.loan)}</Line>}
            <Line label="Payment a month" strong>{dollars(s.payment)}</Line>
            {s.defer > 0 && <Line label="First payment">{eventWhen(event.copy({ year: s.starts.adding({ months: s.defer }).year, month: s.starts.adding({ months: s.defer }).month }))}</Line>}
            <Line label="Paid off">{s.paidOff ? `${monthName(s.paidOff)} ${s.paidOff.year}` : '–'}</Line>
            <Line label="Interest in all">{dollars(Math.max(0, s.payment * s.months - s.price))}</Line>
          </dl>
        ) : <p className="small muted">Type an amount.</p>
      ) : event.purchase ? (
        s.price > 0.005 ? (
          <>
            <div className="ev-sum__bar" aria-hidden="true">
              {s.down > 0.005 && <span className="ev-hatch ev-sum__down" style={{ flexGrow: s.down }} />}
              {s.loan > 0.005 && <span className="ev-hatch" style={{ flexGrow: s.loan, '--c': color(event.purchase.categoryId) } as CSSProperties} />}
            </div>
            <dl className="ev-sum__lines">
              <Line label="Price">{dollars(s.price)}</Line>
              <Line label={s.loan > 0.005 ? 'Down payment, on day one' : 'Paid in full on day one'} strong>{dollars(s.down)}</Line>
              {s.loan > 0.005 && (
                <>
                  <Line label="Loan">{dollars(s.loan)}</Line>
                  <Line label="Payment a month" strong>{dollars(s.payment)}</Line>
                  <Line label={s.sold ? 'Paid until it is sold, in' : 'Paid off'}>{s.sold ? s.sold.year : s.paidOff ? `${monthName(s.paidOff)} ${s.paidOff.year}` : '–'}</Line>
                  {s.sold && <Line label="Still owed then">{dollars(s.owed)}</Line>}
                </>
              )}
            </dl>
            {sold && (
              <>
                <h4 className="ev-sum__sub title">Selling {sold.event.name}</h4>
                <dl className="ev-sum__lines">
                  <Line label="Sells for">{dollars(sold.saleValue)}</Line>
                  <Line label="Still owed on it">{sold.owed > 0.5 ? `−${dollars(sold.owed)}` : 'nothing'}</Line>
                  <Line label="Left in hand" tone={sold.proceeds >= 0 ? 'pos' : 'neg'} strong>{sold.proceeds >= 0 ? '+' : '−'}{dollars(Math.abs(sold.proceeds))}</Line>
                  <Line label="Day one, after the sale" tone={net <= 0 ? 'pos' : undefined}>{net > 0 ? `${dollars(net)} to find` : `${dollars(-net)} left over`}</Line>
                </dl>
              </>
            )}
          </>
        ) : <p className="small muted">Type a price.</p>
      ) : (
        <dl className="ev-sum__lines">
          {first ? (
            <Line label={repeats > 1 ? `Each year for ${plural(repeats, 'year')}, from` : 'On day one'} tone={first.amount < 0 ? 'pos' : undefined} strong>
              {first.amount < 0 ? '+' : ''}{dollars(Math.abs(first.amount))}{repeats > 1 ? ` in ${first.year}` : ''}
            </Line>
          ) : <Line label="On day one">{r.gone || r.at < 0 ? 'already in the past' : 'nothing'}</Line>}
        </dl>
      )}

      <h4 className="ev-sum__sub title">Added to the budget a month</h4>
      {r.adds.length === 0 ? <p className="small muted">Nothing.</p> : (
        <>
          {r.addsAtStart > 0.5 && (
            <div className="ev-sum__stack" aria-hidden="true">
              {now.map((a, i) => <span key={i} className="ev-hatch" style={{ flexGrow: a.amount, '--c': color(a.categoryId) } as CSSProperties} />)}
            </div>
          )}
          <dl className="ev-sum__lines">
            {now.map((a, i) => (
              <Line key={i} label={<What color={color(a.categoryId)} name={a.name} where={groups.find((g) => g.id === a.categoryId)?.name ?? 'no budget group'} />}>{dollars(a.amount)}</Line>
            ))}
            {now.length > 0 && <Line label={`When it starts, in ${year}`} strong>{dollars(r.addsAtStart)}</Line>}
            {later.map((a, i) => (
              <Line key={`l${i}`} label={<What color={color(a.categoryId)} name={a.name} where={`${addedSpan(a)}, in ${a.from} dollars`} />}>{dollars(a.amount)}</Line>
            ))}
          </dl>
        </>
      )}
    </aside>
  );
}
