import { useMemo, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { debtPlan, extraReach, fromBank, hasTerms, monthYear, payoffDomain, rate, type DebtPlan } from '../../app/goals/model.ts';
import { DebtKind, DebtMath, DebtStrategy, type Debt, type LocalDate } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import type { Step } from '../gestures.ts';
import { AreaKey, Deck, Fact, Facts, figureFit, Head, Press, Seg, type HeadFigure } from '../kit.tsx';
import { FaceKeys, TryBar, type Face } from './parts.tsx';
import { Payoff } from './Payoff.tsx';
import { DebtPeek, type DebtAsk } from './Sheets.tsx';
import { Tape } from './Tape.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * The paying-down side. The first screen is the payoff under the figure for what's owed: the thumb reads
 * any month off it, and the tape under it sets the extra payment, the payoff redrawing as it moves; what's
 * tried is kept or put back at the bottom. Avalanche or snowball is the plan's own setting, saved as it's
 * picked. Under it, every debt in the order it's paid, then the ones with no terms yet.
 */
export function DebtsFace({ today, saved, step, onFace, onEdit }: {
  today: LocalDate;
  /** Saved across goals, for the key that leads back to them. */
  saved: number;
  step: Step;
  onFace: (face: Face) => void;
  onEdit: (debt: Debt | undefined) => void;
}) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const { toTop } = useFrame();
  const [trial, setTrial] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const [ask, setAsk] = useState<DebtAsk | null>(null);

  // The strategy and the extra payment are plan settings: the active scenario's own, when it has its own setup.
  const settings = current.resolvedSettings;
  const kept = useMemo(() => debtPlan(data, settings.debtStrategy, settings.extraDebtPayment), [data, settings.debtStrategy, settings.extraDebtPayment]);
  const plan = useMemo(() => (trial === null ? kept : debtPlan(data, settings.debtStrategy, trial)), [data, settings.debtStrategy, trial, kept]);
  const domain = useMemo(() => payoffDomain(kept), [kept]);
  const reach = useMemo(() => extraReach(kept.planned, settings.extraDebtPayment), [kept.planned, settings.extraDebtPayment]);
  // The tape runs on past the wall's slider, up to paying everything off in a month.
  const most = Math.max(reach.max, Math.ceil(kept.planned / reach.step) * reach.step);

  const extra = trial ?? settings.extraDebtPayment;
  const trying = Math.abs(extra - settings.extraDebtPayment) > 0.005;
  const count = plan.layers.length + plan.unset.length;
  const planned = plan.layers.length > 0;
  const unset = plan.unset.reduce((n, d) => n + d.balance, 0);
  const free = plan.payoff.months, only = plan.minimumsOnly.months;
  const moved = free !== undefined && kept.payoff.months !== undefined ? kept.payoff.months - free : 0;
  const less = kept.payoff.totalInterest - plan.payoff.totalInterest;
  const scenario = data.activeScenario?.plan?.settings ? data.activeScenario.name : undefined;
  const reading = at !== null && planned;
  const left = (balances: number[]) => (at !== null && at < balances.length ? balances[at] : 0);

  // The head reads what the thumb is doing: the extra payment while the tape moves, a month while the payoff is read.
  let figure: HeadFigure, caption: string, note: ReactNode = '';
  if (live && planned && free !== undefined && kept.payoff.months !== undefined) {
    // What the extra buys: the interest it takes off the plan as saved.
    figure = { value: Math.abs(less), format: dollars, word: less < -0.5 ? 'more interest' : 'less interest', tone: less < -0.5 ? 'warn' : undefined };
    caption = `${less < -0.5 ? 'more' : 'less'} interest at ${dollars(extra)} extra a month`;
  } else if (live && planned) {
    figure = { value: extra, format: dollars, word: 'extra' };
    caption = 'extra a month';
  } else if (reading) {
    figure = { value: left(plan.payoff.balances) + unset, format: dollars, word: 'owed' };
    caption = at > 0 ? `still owed in ${monthYear(today.adding({ months: at }))}` : 'owed today';
    note = plan.layers.slice(0, 2).map((l) => (
      <span key={l.debt.id} className="ph-gl-read"><i style={{ background: l.color }} /><b className="truncate">{l.debt.name}</b><span className="num">{left(l.balances) > 0.005 ? dollars(left(l.balances)) : 'paid off'}</span></span>
    ));
  } else {
    figure = { value: plan.owed, format: dollars, word: 'owed' };
    caption = count ? 'owed today' : 'owed, with no balances to bring down';
    if (count && !planned) note = <span className="warn">No debt has a rate or a minimum yet</span>;
    else if (planned && free === undefined) note = <span className="neg">The minimums don't cover the interest</span>;
    else if (plan.unset.length > 0) note = <span className="warn">Not counted: {dollars(unset)} on {plural(plan.unset.length, 'debt')} with no terms</span>;
    else if (!trying && extra > 0.005 && free !== undefined && only !== undefined && only > free) {
      note = <span className="pos">The extra {dollars(extra)} saves {dollars(plan.minimumsOnly.totalInterest - plan.payoff.totalInterest)} and {plural(only - free, 'month')}</span>;
    } else if (scenario) note = `Kept with ${scenario}`;
  }

  return (
    <>
      <section className="ph-goals stage" aria-label="Debts and their payoff" style={{ '--ph-fit': figureFit(dollars(plan.owed), figure.format(figure.value)) } as CSSProperties}>
        <Head title="Debts" step={step} detail={count ? `${count} with a balance` : undefined} figure={figure} caption={caption} note={note}>
          {count > 0 && (
            <Facts>
              {!planned ? <Fact label="Debt-free" value="Not known" tone="warn" sub="no terms yet" />
                : free === undefined ? <Fact label="Debt-free" value="Never" tone="neg" sub="as it stands" />
                : <Fact label="Debt-free" value={monthYear(today.adding({ months: free }))} tone={trying && moved > 0 ? 'pos' : trying && moved < 0 ? 'warn' : undefined}
                    sub={trying && moved !== 0 ? `${plural(Math.abs(moved), 'month')} ${moved > 0 ? 'sooner' : 'later'}` : `in ${plural(free, 'month')}`} />}
              {planned && (
                <Fact label="Interest" value={dollars(plan.payoff.totalInterest)} tone={trying && less > 0.5 ? 'pos' : trying && less < -0.5 ? 'warn' : undefined}
                  sub={trying && Math.abs(less) > 0.5 ? `${dollars(Math.abs(less))} ${less > 0 ? 'less' : 'more'}` : free === undefined ? 'and counting' : 'still to pay'} />
              )}
              {planned && <Fact label="A month" value={dollars(plan.monthly)} sub={extra > 0.005 ? `${dollars(plan.minimums)} minimums` : 'in minimums'} />}
              {!planned && <Fact label="No terms yet" value={dollars(unset)} tone="warn" sub={plural(plan.unset.length, 'debt')} />}
            </Facts>
          )}
        </Head>
        <div className="ph-goals__chart">
          {count === 0 ? (
            <div className="ph-gl-clear">
              <Icon name="celebration" fill />
              <p className="title">Nothing owed</p>
              <button type="button" className="ph-btn ph-btn--primary" onClick={() => onEdit(undefined)}><Icon name="add" />Add a debt</button>
            </div>
          ) : (
            <Payoff plan={plan} domain={domain} today={today} live={live} onRead={setAt} onHold={(month) => setAsk({ month })} onEdit={onEdit} onPeek={(debt) => setAsk({ debt })} />
          )}
          {count > 0 && !planned && (
            <div className="ph-gl-unplanned">
              <p className="title">No payoff to draw yet</p>
              <div className="ph-gl-unplanned__list">
                {plan.unset.slice(0, 4).map((d) => (
                  <button key={d.id} type="button" className="ph-chip" onClick={() => onEdit(d)}><Icon name="tune" /><span className="truncate">{d.name}</span></button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="ph-goals__work">
          {planned && (
            <>
              <div className="ph-goals__into">
                <span className="ph-goals__name">Extra a month</span>
                <span className={cx('ph-goals__extra figure num', trying && 'ph-goals__extra--trying')}><Rolling value={extra} format={dollars} /></span>
                <span className="spacer" />
                <Seg label="Payoff strategy" value={settings.debtStrategy} onChange={(debtStrategy) => savePlan(settings.copy({ debtStrategy }))}
                  options={DebtStrategy.allCases.map((s) => ({ value: s, label: DebtStrategy.label(s) }))} />
              </div>
              <Tape value={extra} step={reach.step} min={0} max={most} format={dollars} label="Extra payment each month" onLive={setLive}
                onChange={(n) => setTrial(Math.abs(n - settings.extraDebtPayment) < 0.005 ? null : n)} />
            </>
          )}
          {trying ? (
            <TryBar back={`Back to ${dollars(settings.extraDebtPayment)}`} keep={`Save ${dollars(extra)} a month`} onBack={() => setTrial(null)}
              onKeep={() => { savePlan(settings.copy({ extraDebtPayment: Math.max(0, extra) })); setTrial(null); }} />
          ) : (
            <FaceKeys face="debts" saved={saved} owed={plan.owed} onFace={onFace} />
          )}
        </div>
      </section>

      <DebtList plan={plan} today={today} onEdit={onEdit} onPeek={(debt) => setAsk({ debt })} />

      <Deck>
        <AreaKey to="goals" label="Goals" detail={saved > 0.005 ? dollars(saved) : undefined} onGo={toTop} />
        <AreaKey to="plan" />
      </Deck>

      <DebtPeek plan={plan} ask={ask} today={today} onClose={() => setAsk(null)} onEdit={onEdit} />
    </>
  );
}

/** Every debt by name: the ones in the plan in the order they're paid off, then the ones with no terms yet, then the ones with nothing owed. */
function DebtList({ plan, today, onEdit, onPeek }: { plan: DebtPlan; today: LocalDate; onEdit: (debt: Debt | undefined) => void; onPeek: (id: string) => void }) {
  const most = Math.max(1, ...plan.layers.map((l) => l.debt.balance), ...plan.unset.map((d) => d.balance));
  const add = <button type="button" className="ph-iconbtn" onClick={() => onEdit(undefined)} aria-label="Add a debt"><Icon name="add" /></button>;
  const none = plan.layers.length + plan.unset.length + plan.idle.length === 0;
  return (
    <>
      {(plan.layers.length > 0 || none) && (
        <Deck title={none ? 'Debts' : 'In the order paid'} detail={plan.planned > 0.005 ? `${dollars(plan.planned)} owed` : undefined} action={add}>
          {none ? <p className="ph-gl-none">No debts.</p> : (
            <div className="ph-drows">
              {plan.layers.map((l, i) => (
                <DebtRow key={l.debt.id} debt={l.debt} color={l.color} most={most} order={i + 1} interest={dollars(l.interest)} onEdit={onEdit} onPeek={onPeek}
                  paid={l.paidOff !== undefined ? monthYear(today.adding({ months: l.paidOff })) : <span className="neg">Not paid off</span>} />
              ))}
            </div>
          )}
        </Deck>
      )}
      {plan.unset.length > 0 && (
        <Deck title="No terms yet" detail={`${dollars(plan.unset.reduce((n, d) => n + d.balance, 0))} owed`} action={plan.layers.length === 0 ? add : undefined}>
          <div className="ph-drows">
            {plan.unset.map((d) => <DebtRow key={d.id} debt={d} color={plan.colors.get(d.id) ?? 'var(--ink-3)'} most={most} onEdit={onEdit} onPeek={onPeek} />)}
          </div>
        </Deck>
      )}
      {plan.idle.length > 0 && (
        <Deck title="Nothing owed" detail={plural(plan.idle.length, 'account')} action={plan.layers.length + plan.unset.length === 0 ? add : undefined}>
          <div className="ph-drows">
            {plan.idle.map((d) => (
              <Press key={d.id} className="ph-drow ph-drow--idle" onTap={() => onEdit(d)} onHold={() => onPeek(d.id)}>
                <span className="ph-drow__top">
                  <span className="ph-drow__name truncate">{d.name}</span>
                  <span className="small muted">{hasTerms(d) ? rate(d.aprPct) : DebtKind.label(d.kind)}</span>
                </span>
              </Press>
            ))}
          </div>
        </Deck>
      )}
    </>
  );
}

/**
 * A debt by name: what's owed (a block to the scale of the largest), its rate and its minimum, and when the
 * plan pays it off. One with a rate but no minimum on record pays the usual card minimum, which is what it
 * shows. A touch opens its editor; a press and hold says more.
 */
function DebtRow({ debt, color, most, order, paid, interest, onEdit, onPeek }: {
  debt: Debt;
  color: string;
  most: number;
  /** Its place in the order paid; none for a debt the plan leaves out. */
  order?: number;
  paid?: ReactNode;
  interest?: string;
  onEdit: (debt: Debt) => void;
  onPeek: (id: string) => void;
}) {
  const terms = hasTerms(debt);
  return (
    <Press className={cx('ph-drow', !terms && 'ph-drow--unset')} style={{ '--c': color } as CSSProperties} onTap={() => onEdit(debt)} onHold={() => onPeek(debt.id)}>
      <span className="ph-drow__top">
        {order !== undefined && <span className="ph-drow__order num">{order}</span>}
        <span className="ph-drow__name truncate">{debt.name}</span>
        <span className="ph-drow__owed figure num">{dollars(debt.balance)}</span>
      </span>
      <span className="ph-drow__lane"><span className="ph-drow__bar" style={{ width: pct(debt.balance / most) }} /></span>
      {terms ? (
        <span className="ph-drow__facts">
          <span><span className="label">Rate</span><span className="num">{rate(debt.aprPct)}</span></span>
          <span>
            <span className="label">{debt.minPayment > 0 ? 'Minimum' : 'Usual minimum'}</span>
            <span className="num">{dollars(debt.minPayment > 0 ? debt.minPayment : DebtMath.usualMinimum(debt.balance, debt.aprPct))}</span>
          </span>
          <span><span className="label">Paid off</span><span className="num">{paid}</span></span>
          <span><span className="label">Interest</span><span className="num">{interest}</span></span>
        </span>
      ) : (
        <span className="ph-drow__unset">
          <span className="small warn truncate">{fromBank(debt) ? 'From the bank at 0% and $0' : 'No rate or minimum set'}</span>
          <span className="ph-drow__set">Set terms</span>
        </span>
      )}
    </Press>
  );
}
