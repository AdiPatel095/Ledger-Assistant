import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from '@ledger/view';
import { debtPlan, fromBank, hasTerms, monthYear, rate } from '../../app/goals/model.ts';
import { DebtKind, DebtMath, DebtStrategy, type Debt, type LocalDate } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars } from '../../ui/format.ts';
import { cx, Icon, Rolling, useRem } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, stepRow, Tabs, Tape, useKeys, useScene, Values, type Piece } from '../kit.tsx';
import { extraReach, mask, owedAt, payoffDomain, payoffSteps, shortName, span } from './model.ts';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const PAY = { '--tape-h': '3rem' } as CSSProperties;
const NOW = { '--tape-h': '3.5rem' } as CSSProperties;
const STEP = { '--tape-h': '1.1875rem' } as CSSProperties;
const ROW = { '--tape-h': '1.625rem' } as CSSProperties;
/** How many times the payoff is drawn at: today and the steps after it. The whole composition scales with the window, so the count is fixed. */
const ROWS = 13;

/**
 * Debts. What goes to them each month is a tape, minimum by minimum, and its end is pulled out to try an
 * extra payment. Under it, what's owed today, and then the same tape again at even steps of time: each row
 * is what would still be owed then, hatched because it hasn't happened, the last debt to be paid at the
 * left, so the rows shorten down the page to the debt-free date. Pulling the payment out shortens them as it
 * moves, and the date at the head of the scene rolls with it.
 */
export function DebtScene({ today, onEdit }: { today: LocalDate; onEdit: (debt: Debt | undefined) => void }) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const { on } = useScene();
  const rem = useRem();
  const [hot, setHot] = useState<string | null>(null);
  /** The month being read (0 is today). */
  const [at, setAt] = useState<number | null>(null);
  const [trial, setTrial] = useState<number | null>(null);
  const [held, setHeld] = useState(false);

  // The strategy and the extra payment are plan settings: the active scenario's own, when it has its own setup.
  const settings = current.resolvedSettings;
  const savedExtra = settings.extraDebtPayment;
  const extra = trial ?? savedExtra;
  const kept = useMemo(() => debtPlan(data, settings.debtStrategy, savedExtra), [data, settings.debtStrategy, savedExtra]);
  const plan = useMemo(() => (trial === null ? kept : debtPlan(data, settings.debtStrategy, trial)), [data, settings.debtStrategy, trial, kept]);
  const domain = useMemo(() => payoffDomain(kept), [kept]);
  const steps = useMemo(() => payoffSteps(domain, ROWS, today), [domain, today]);
  const reach = useMemo(() => extraReach(kept, savedExtra), [kept, savedExtra]);

  const live = plan.layers.length + plan.unset.length;
  const planned = plan.layers.length > 0;
  const unsetTotal = plan.unset.reduce((n, d) => n + d.balance, 0);
  const free = plan.payoff.months, only = plan.minimumsOnly.months;
  const trying = Math.abs(extra - savedExtra) > 0.005;
  const moved = free !== undefined && kept.payoff.months !== undefined ? kept.payoff.months - free : 0;
  const try_ = (value: number | null) => setTrial(value === null || Math.abs(value - savedExtra) < 0.005 ? null : Math.max(0, Math.min(reach.max, value)));
  const keep = () => {
    if (trial !== null) savePlan(settings.copy({ extraDebtPayment: Math.max(0, trial) }));
    setTrial(null);
  };

  // Reading a row and leaving it for the next one shouldn't flash back to today in between.
  const clearing = useRef(0);
  const read = (month: number | null) => {
    clearTimeout(clearing.current);
    if (month != null) setAt(month);
    else clearing.current = window.setTimeout(() => setAt(null), 90);
  };
  useEffect(() => () => clearTimeout(clearing.current), []);
  useEffect(() => { if (!on) setAt(null); }, [on]);

  // What goes to the debts each month: every minimum, then the extra payment, whose end is the grip.
  const minimumOf = (d: Debt) => (d.minPayment > 0 ? d.minPayment : d.aprPct > 0 ? DebtMath.usualMinimum(d.balance, d.aprPct) : 0);
  const stack = useMemo(() => [...plan.layers].reverse(), [plan.layers]);
  const payScale = (kept.minimums + reach.max) * 1.04;
  const payPieces = useMemo<Piece[]>(() => {
    const out: Piece[] = stack.map((l) => ({ id: l.debt.id, amount: minimumOf(l.debt), color: l.color, label: shortName(l.debt.name) }));
    const base = Math.min(extra, savedExtra);
    if (base > 0.005) out.push({ id: 'extra', amount: base, color: 'var(--chip)', label: 'Extra', first: true });
    if (extra > savedExtra + 0.005) out.push({ id: 'extra/more', amount: extra - savedExtra, color: 'var(--chip)', kind: 'hatch', first: base <= 0.005 });
    if (extra < savedExtra - 0.005) out.push({ id: 'extra/less', amount: savedExtra - extra, color: 'var(--chip)', kind: 'line', off: true });
    return out;
  }, [stack, extra, savedExtra]);
  const hold = (e: PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setHeld(true);
    setAt(null);
  };
  const pull = (e: PointerEvent<HTMLSpanElement>) => {
    if (!held) return;
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    const raw = Math.max(0, Math.min(1, (e.clientX - box.left) / Math.max(1, box.width))) * payScale - kept.minimums;
    // It catches on what's saved.
    const to = Math.abs(raw - savedExtra) / payScale * box.width < 0.4375 * rem ? savedExtra : Math.round(raw / reach.step) * reach.step;
    try_(to);
  };

  // What's owed, at each time the payoff is drawn at. One scale for all of them.
  const scale = useMemo(() => {
    let mostOwed = plan.owed;
    for (const s of steps) mostOwed = Math.max(mostOwed, plan.layers.reduce((n, l) => n + owedAt(l.balances, s.month), 0));
    return Math.max(1, mostOwed) * 1.04;
  }, [plan, steps]);
  const freeStep = free !== undefined ? steps.find((s) => s.month >= free) : undefined;
  const readStep = at != null ? [...steps].reverse().find((s) => s.month <= at) : undefined;
  const dotted = extra > 0.005 && plan.minimumsOnly.balances.length > 1;

  const reading = at !== null && planned;
  const owedThen = reading ? owedAt(plan.payoff.balances, at) + unsetTotal : plan.owed;
  const hotDebt = hot ? data.debts.find((d) => d.id === hot) : undefined;
  const hotLayer = hot ? plan.layers.find((l) => l.debt.id === hot) : undefined;

  // The debts as rows: what's owed to scale, and the interest still to come after it.
  const most = Math.max(1, ...plan.layers.map((l) => l.debt.balance + l.interest), ...plan.unset.map((d) => d.balance)) * 1.04;
  const none = plan.layers.length + plan.unset.length + plan.idle.length === 0;

  const stepMonth = (by: 1 | -1) => { if (planned) { clearTimeout(clearing.current); setAt((was) => Math.max(0, Math.min(domain, (was ?? 0) + by))); } };
  useKeys({
    n: () => onEdit(undefined), N: () => onEdit(undefined),
    t: () => savePlan(settings.copy({ debtStrategy: settings.debtStrategy === 'avalanche' ? 'snowball' : 'avalanche' })),
    T: () => savePlan(settings.copy({ debtStrategy: settings.debtStrategy === 'avalanche' ? 'snowball' : 'avalanche' })),
    '=': () => try_(extra + reach.step), '+': () => try_(extra + reach.step), '-': () => try_(extra - reach.step),
    '[': () => stepMonth(-1), ']': () => stepMonth(1),
    ArrowDown: () => stepRow(1), ArrowUp: () => stepRow(-1),
    Escape: () => { if (trying) setTrial(null); else setAt(null); },
    ...(trying ? { Enter: keep } : {}),
  }, on);

  const figure = live === 0 ? '$0'
    : !planned || reading ? <Rolling key="owed" value={owedThen} format={dollars} />
    : free === undefined ? 'Never'
    : <Rolling key="free" value={free} format={(n) => monthYear(today.adding({ months: Math.round(n) }))} />;
  const caption = live === 0 ? 'owed'
    : !planned ? 'owed; no debt has a rate or a minimum yet'
    : reading ? (at > 0 ? `still owed in ${monthYear(today.adding({ months: at }))}` : 'owed today')
    : free === undefined ? 'debt-free, as it stands'
    : trying && moved !== 0 ? `debt-free, ${span(Math.abs(moved))} ${moved > 0 ? 'sooner' : 'later'}`
    : `debt-free, in ${span(free)}`;

  const row = (debt: Debt, color: string, cells: { balance: number; paid: ReactNode; interest: ReactNode; order?: number; note?: string; ahead?: number; dim?: boolean }) => (
    <Row key={debt.id} className="lt-gl-debt" dot={color} hot={hot === debt.id} dim={cells.dim} onHot={(is) => setHot(is ? debt.id : null)} onClick={() => onEdit(debt)}
      name={<span title={debt.name}>{cells.order !== undefined && <span className="lt-gl-order num">{cells.order}</span>}{shortName(debt.name)}</span>}
      sub={<>{[DebtKind.label(debt.kind), mask(debt.name)].filter(Boolean).join(' ')}{cells.note && <span className="warn">, {cells.note}</span>}</>}
      values={(
        <>
          <strong>{cells.balance > 0.005 ? dollars(cells.balance) : debt.balance > 0.005 ? 'paid off' : '$0'}</strong>
          <span>{hasTerms(debt) ? rate(debt.aprPct) : <span className="faint">not set</span>}</span>
          <span>{!hasTerms(debt) ? <span className="faint">not set</span> : debt.minPayment > 0 ? dollars(debt.minPayment) : <span className="muted">{dollars(DebtMath.usualMinimum(debt.balance, debt.aprPct))} usual</span>}</span>
          <span>{cells.paid}</span>
          <span>{cells.interest}</span>
        </>
      )}>
      {debt.balance > 0.005 && (
        <Tape scale={most} ahead={cells.ahead} live={held} style={ROW}
          pieces={[
            { id: 'owed', amount: cells.balance, color, kind: hasTerms(debt) ? 'solid' : 'line' },
            ...(debt.balance - cells.balance > 0.005 ? [{ id: 'paid', amount: debt.balance - cells.balance, color, kind: 'line' as const, off: true }] : []),
          ]} />
      )}
    </Row>
  );

  /** A debt the plan leaves out: nothing to plan with yet, or nothing owed. Pressing it opens its terms. */
  const outside = (debt: Debt, color: string, note?: string) => (
    <Row key={debt.id} className="lt-gl-debt" dot={color} hot={hot === debt.id} dim={!(debt.balance > 0.005)} onHot={(is) => setHot(is ? debt.id : null)} onClick={() => onEdit(debt)}
      name={<span title={debt.name}>{shortName(debt.name)}</span>}
      sub={<>{[DebtKind.label(debt.kind), mask(debt.name)].filter(Boolean).join(' ')}{note && <span className="warn">, {note}</span>}</>}
      values={<strong>{dollars(debt.balance)}</strong>}>
      {debt.balance > 0.005 && <Tape scale={most} pieces={[{ id: 'owed', amount: debt.balance, color, kind: 'line' }]} style={ROW} />}
    </Row>
  );

  return (
    <Scene id="debts" name="Debts" className={cx('lt-gl lt-gl-debts', held && 'lt-gl--held')} figure={figure} caption={caption}
      tone={planned && !reading && free === undefined ? 'neg' : trying && !reading && moved > 0 ? 'pos' : undefined}
      aside={(
        <div className="lt-gl-aside">
          {live > 0 && (
            <div className="lt-facts">
              <Fact label="Owed today"><strong>{dollars(plan.owed)}</strong>{planned && plan.unset.length > 0 ? <span className="warn">, {dollars(unsetTotal)} not in the plan</span> : ''}</Fact>
              {planned && <Fact label="Interest still to pay"><strong>{dollars(plan.payoff.totalInterest)}</strong>{free === undefined ? ' and counting' : ''}</Fact>}
              {planned && extra > 0.005 && free !== undefined && only !== undefined && only > free && (
                <Fact label={`The extra ${dollars(extra)} saves`} tone="pos"><strong>{dollars(plan.minimumsOnly.totalInterest - plan.payoff.totalInterest)}</strong> and {span(only - free)}</Fact>
              )}
              {planned && free === undefined && <Fact label="Minimums" tone="neg"><strong>Under the interest</strong></Fact>}
            </div>
          )}
          {trying ? (
            <div className="lt-gl-aside__set">
              <button type="button" className="btn btn--primary" onClick={keep}>Save {dollars(extra)} a month<Key>↵</Key></button>
              <button type="button" className="btn" onClick={() => setTrial(null)}>Back to {dollars(savedExtra)}<Key>esc</Key></button>
            </div>
          ) : (
            <div className="lt-gl-aside__set">
              {planned && (
                <span className="lt-gl-keyed">
                  <Tabs label="Payoff strategy" value={settings.debtStrategy} onChange={(debtStrategy) => savePlan(settings.copy({ debtStrategy }))}
                    options={DebtStrategy.allCases.map((s) => ({ value: s, label: DebtStrategy.label(s) }))} />
                  <Key>T</Key>
                </span>
              )}
              <button type="button" className="btn btn--primary" onClick={() => onEdit(undefined)} aria-keyshortcuts="N"><Icon name="add" />Add a debt<Key>N</Key></button>
            </div>
          )}
        </div>
      )}>
      <Channel className="lt-gl-payoff">
        {planned && (
          <>
            <Gutter title="Each month" label="minimums, then extra">
              <span className="lt-gl-stepper">
                <button type="button" className="lt-gl-step" onClick={() => try_(extra - reach.step)} disabled={extra <= 0.005} aria-label="Less extra" aria-keyshortcuts="-"><Icon name="remove" /><Key>−</Key></button>
                <button type="button" className="lt-gl-step" onClick={() => try_(extra + reach.step)} disabled={extra >= reach.max} aria-label="More extra" aria-keyshortcuts="="><Key>+</Key><Icon name="add" /></button>
              </span>
            </Gutter>
            <Line>
              <Tape scale={payScale} pieces={payPieces} labels="name" hot={hot} dim onHot={(id) => setHot(id && !id.startsWith('extra') ? id : null)} live={held} style={PAY}>
                <span className={cx('lt-gl-pull', held && 'lt-gl-pull--held', trying && 'lt-gl-pull--trying')} style={{ left: pct((kept.minimums + extra) / payScale) }}
                  role="slider" tabIndex={-1} aria-label="Extra each month" aria-valuemin={0} aria-valuemax={reach.max} aria-valuenow={Math.round(extra)} aria-valuetext={`${dollars(extra)} extra each month`}
                  onPointerDown={hold} onPointerMove={pull} onPointerUp={() => setHeld(false)} onPointerCancel={() => setHeld(false)}>
                  <span className="lt-gl-pull__tag num">{extra > 0.005 ? `+${dollars(extra)}` : 'Extra'}</span>
                </span>
              </Tape>
              <Axis scale={payScale} />
            </Line>
            <Values figure={<Rolling value={plan.monthly} format={dollars} />} tone={trying ? 'warn' : undefined}
              note={extra > 0.005 ? `${dollars(plan.minimums)} minimums, ${dollars(extra)} extra` : 'in minimums'} />
            <span className="lt-gl-rule" />
          </>
        )}

        {live > 0 && steps.slice(0, planned ? steps.length : 1).flatMap((s, k) => {
          const now = k === 0;
          const isRead = reading && readStep === s;
          const pieces: Piece[] = [
            ...stack.map((l) => ({ id: l.debt.id, amount: owedAt(l.balances, s.month), color: l.color, kind: now ? 'solid' as const : 'hatch' as const, label: now ? shortName(l.debt.name) : undefined })),
            ...(now ? plan.unset.map((d) => ({ id: d.id, amount: d.balance, color: plan.colors.get(d.id) ?? 'var(--ink-3)', kind: 'line' as const, label: shortName(d.name) })) : []),
          ];
          const owed = plan.layers.reduce((n, l) => n + owedAt(l.balances, s.month), 0);
          return [
            now
              ? <Gutter key={`${s.month}g`} title="Owed" label="today" />
              : <Gutter key={`${s.month}g`} className={cx('lt-gl-when label', isRead && 'lt-gl-when--read')}>{s.label}</Gutter>,
            <Tape key={s.month} scale={scale} pieces={pieces} labels={now ? 'name' : undefined} hot={hot} dim onHot={setHot} onRead={(a) => read(a == null ? null : s.month)} live={held}
              due={!now && dotted ? owedAt(plan.minimumsOnly.balances, s.month) : undefined}
              className={cx('lt-gl-then', !now && 'lt-gl-then--ahead', isRead && 'lt-gl-then--read')} style={{ ...(now ? NOW : STEP), '--i': k } as CSSProperties}>
              {freeStep === s && <span className="lt-gl-free label">Debt-free {monthYear(today.adding({ months: free! }))}</span>}
            </Tape>,
            now
              ? <Values key={`${s.month}v`} figure={dollars(plan.owed)} note={plan.unset.length > 0 && planned ? `${dollars(unsetTotal)} with no rate or minimum` : undefined} />
              : <Values key={`${s.month}v`} className={cx('lt-gl-thenv small', isRead ? 'lt-gl-thenv--read' : 'muted')}>{owed > 0.005 ? dollars(owed) : ''}</Values>,
          ];
        })}
        {live === 0 && <><Gutter title="Owed" label="today" /><Tape scale={1} pieces={[]} style={NOW} /><Values figure="$0" /></>}
        <span />
        {live > 0 ? <Axis scale={scale} /> : <span />}
        {planned ? (
          <div className="lt-legend lt-gl-payoff__legend">
            <span><span className="lt-legend__solid" />Owed</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />Still owed then</span>
            {dotted && <span><span className="lt-gl-dots" />On minimums only</span>}
          </div>
        ) : <span />}
      </Channel>

      <Ledger className={none ? undefined : 'lt-gl-two lt-gl-two--debts'}>
        {none ? (
          <div className="lt-gl-kind"><span className="muted">No debts</span></div>
        ) : (
          <>
            <div className="lt-gl-col lt-gl-plan">
              <div className="lt-gl-kind"><h3 className="title">In the order they're paid</h3></div>
              <Row head name="Debt" values={<><span>{reading && at > 0 ? 'Owed then' : 'Owed'}</span><span>Rate</span><span>Minimum</span><span>Paid off</span><span>Interest</span></>}><Axis scale={most} count={4} /></Row>
              {plan.layers.length === 0 && <p className="lt-gl-nothing small faint">None</p>}
              {plan.layers.map((l, i) => {
                const balance = reading && at > 0 ? owedAt(l.balances, at) : l.debt.balance;
                return row(l.debt, l.color, {
                  balance, order: i + 1, ahead: reading && at > 0 ? undefined : l.debt.balance + l.interest,
                  paid: l.paidOff !== undefined ? monthYear(today.adding({ months: l.paidOff })) : <span className="neg">never</span>,
                  interest: dollars(l.interest),
                });
              })}
              {plan.layers.length > 0 && (
                <Row className="lt-gl-debt lt-gl-total" name="Total" values={(
                  <>
                    <strong>{dollars(reading && at > 0 ? owedAt(plan.payoff.balances, at) : plan.planned)}</strong>
                    <span />
                    <span>{plan.minimums > 0 ? dollars(plan.minimums) : ''}</span>
                    <span>{free !== undefined ? monthYear(today.adding({ months: free })) : ''}</span>
                    <span>{dollars(plan.payoff.totalInterest)}</span>
                  </>
                )}>
                  <div className="lt-legend">
                    <span><span className="lt-legend__solid" />Owed</span>
                    <span><span className="lt-legend__hatch lt-hatch" />Interest to come</span>
                  </div>
                </Row>
              )}
            </div>
            <div className="lt-gl-col lt-gl-out">
              <div className="lt-gl-kind"><h3 className="title">No rate or minimum yet</h3>{plan.unset.length > 0 && <span className="small warn num">{dollars(unsetTotal)}</span>}</div>
              <Row head name="Debt" values={<span>Owed</span>}><Axis scale={most} count={2} /></Row>
              {plan.unset.length === 0 && <p className="lt-gl-nothing small faint">None</p>}
              {plan.unset.map((d) => outside(d, plan.colors.get(d.id) ?? 'var(--ink-3)', fromBank(d) ? 'from the bank at 0% and $0' : undefined))}
              {plan.idle.length > 0 && <div className="lt-gl-kind"><h3 className="title">Nothing owed right now</h3></div>}
              {plan.idle.map((d) => outside(d, 'var(--ink-3)'))}
            </div>
          </>
        )}
      </Ledger>

      <Readout show={on && !held && (reading || !!hotDebt)}>
        {reading ? (
          <>
            <span className="lt-readout__line"><strong>{at === 0 ? 'Today' : monthYear(today.adding({ months: at }))}</strong><span className="num">{dollars(owedAt(plan.payoff.balances, at))}</span></span>
            {plan.layers.map((l) => {
              const left = owedAt(l.balances, at);
              return (
                <span key={l.debt.id} className="lt-readout__line tiny">
                  <span className="lt-swatch" style={{ '--c': l.color } as CSSProperties} /><span className="truncate">{shortName(l.debt.name)}</span><span className="num">{left > 0.005 ? dollars(left) : 'paid off'}</span>
                </span>
              );
            })}
            {dotted && <span className="tiny num">On minimums only: {dollars(owedAt(plan.minimumsOnly.balances, at))}</span>}
          </>
        ) : hotDebt ? (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': plan.colors.get(hotDebt.id) ?? 'var(--ink-3)' } as CSSProperties} /><strong className="truncate">{shortName(hotDebt.name)}</strong><span className="num">{dollars(hotDebt.balance)}</span></span>
            {hasTerms(hotDebt)
              ? <span className="tiny num">{rate(hotDebt.aprPct)}, {hotDebt.minPayment > 0 ? `${dollars(hotDebt.minPayment)} minimum` : `${dollars(DebtMath.usualMinimum(hotDebt.balance, hotDebt.aprPct))} usual minimum`}</span>
              : <span className="tiny">No rate or minimum yet</span>}
            {hotLayer && <span className="tiny num">{hotLayer.paidOff !== undefined ? `paid off ${monthYear(today.adding({ months: hotLayer.paidOff }))}` : 'never paid off'}, {dollars(hotLayer.interest)} interest</span>}
          </>
        ) : null}
      </Readout>
    </Scene>
  );
}
