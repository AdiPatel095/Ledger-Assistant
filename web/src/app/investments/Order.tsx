import { useEffect, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import type { InvestmentState, InvestmentTicket } from '../../core/index.ts';
import { parseISO8601 } from '../../core/support.ts';
import { money } from '../../ui/format.ts';
import { Dialog, Field, Fields } from '../../ui/forms.tsx';
import { cx, Icon, Segmented } from '../../ui/kit.tsx';
import { shares, stamp } from './model.ts';
import { useInvestments } from './workspace.ts';

type Side = 'buy' | 'sell';

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
const instant = (iso: string): number => parseISO8601(iso, 'fractional') ?? parseISO8601(iso, 'whole') ?? NaN;
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** "Buy 2 shares of ACME at a USD 101.25 limit, Good for Day, in your Agentic account." */
const sentence = (t: InvestmentTicket): string =>
  `${capital(t.side)} ${t.quantity} ${t.quantity === '1' ? 'share' : 'shares'} of ${t.symbol} at a USD ${t.limitPrice} limit, Good for Day, in your Agentic account.`;

/**
 * Reviewing and placing one share-based limit order. Three steps, each showing exactly what the server
 * holds: the order as typed; Robinhood's review of it, which can be confirmed for 120 seconds while a bar
 * drains; and the outcome, which says plainly when it isn't known whether the order went in. Nothing is
 * sent to Robinhood until "Submit" on the confirmation.
 */
export function OrderDialog({ open, onClose, state, symbol = '', side = 'buy', ticket: given }: {
  open: boolean;
  onClose: () => void;
  state: InvestmentState | undefined;
  /** The security to start with, when the order is opened from a company. */
  symbol?: string;
  side?: Side;
  /** An order already reviewed or placed, to show as it stands (from Recent order activity). */
  ticket?: InvestmentTicket;
}) {
  const preview = useInvestments((s) => s.preview);
  const confirm = useInvestments((s) => s.confirm);
  const [form, setForm] = useState({ symbol, side, quantity: '', price: '' });
  const [ticket, setTicket] = useState<InvestmentTicket | undefined>(given);
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState(false);
  const [asking, setAsking] = useState(false);
  // Every opening starts from what it was opened with.
  useEffect(() => {
    if (!open) return;
    setForm({ symbol, side, quantity: '', price: '' });
    setTicket(given);
    setError(undefined);
    setAsking(false);
    // A ticket is the same ticket however often the state is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, symbol, side, given?.id, given?.status]);

  const now = useClock(open && ticket?.status === 'preview');
  const expires = ticket ? instant(ticket.expiresAt) : NaN, created = ticket ? instant(ticket.createdAt) : NaN;
  const left = Number.isFinite(expires) ? Math.max(0, expires - now) : 0;
  const whole = Number.isFinite(expires) && Number.isFinite(created) && expires > created ? expires - created : 120_000;
  const live = ticket?.status === 'preview' && left > 0;
  const expired = ticket?.status === 'preview' && !live;
  useEffect(() => { if (!live) setAsking(false); }, [live]);

  const typed = form.symbol.trim().toUpperCase();
  const position = state?.portfolio?.positions.find((p) => p.symbol === typed);
  const report = state?.reports.find((r) => r.symbol === typed);
  const cost = Number(form.quantity) * Number(form.price);

  async function review() {
    setWorking(true);
    setError(undefined);
    try {
      setTicket(await preview({ symbol: typed, side: form.side, quantity: form.quantity.trim(), limitPrice: form.price.trim() }));
    } catch (e) {
      setError(words(e));
    } finally {
      setWorking(false);
    }
  }

  async function submit() {
    if (!ticket) return;
    setWorking(true);
    setError(undefined);
    setAsking(false);
    try {
      setTicket(await confirm(ticket.id));
    } catch (e) {
      setError(`${words(e)} If the request timed out, check Recent order activity and Robinhood Activity before reviewing another order.`);
    } finally {
      setWorking(false);
    }
  }

  const done = <button type="button" className="btn" onClick={onClose} disabled={working}>Done</button>;
  let footer: ReactNode;
  if (!ticket) {
    footer = (
      <>
        {working && <Checking />}
        <span className="spacer" />
        {done}
        <button type="button" className="btn btn--primary" onClick={() => void review()} disabled={working || !typed || !form.quantity.trim() || !form.price.trim()}>Review with Robinhood</button>
      </>
    );
  } else if (ticket.status !== 'preview') {
    footer = <><span className="spacer" />{done}</>;
  } else if (asking && live) {
    footer = (
      <>
        <span className="order__ask"><strong>Submit this order?</strong> <span className="small">{sentence(ticket)}</span></span>
        <button type="button" className="btn" onClick={() => setAsking(false)}>Cancel</button>
        <button type="button" className="btn btn--primary" onClick={() => void submit()}>Submit {ticket.side} order</button>
      </>
    );
  } else {
    footer = (
      <>
        {working && <Checking />}
        <button type="button" className="btn" onClick={() => { setTicket(undefined); setError(undefined); }} disabled={working}>Edit or review again</button>
        <span className="spacer" />
        {done}
        <button type="button" className="btn btn--primary" onClick={() => setAsking(true)} disabled={working || !live}>{live ? `Confirm ${ticket.side} order…` : 'Preview expired'}</button>
      </>
    );
  }

  return (
    <Dialog open={open} onClose={() => { if (!working) onClose(); }} title="Trade review" wide
      detail={!ticket ? 'A share-based limit order, good for the day, in your Robinhood Agentic account.' : undefined} footer={footer}>
      {error && <p className="order__error warn" role="alert"><Icon name="error" fill /> {error}</p>}
      {!ticket ? (
        <>
          <Fields>
            <Field label="Stock or ETF ticker">
              <input className="input" type="text" value={form.symbol} autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoFocus={!symbol}
                onChange={(e) => setForm({ ...form, symbol: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Side">
              <span><Segmented label="Order side" value={form.side} onChange={(v) => setForm({ ...form, side: v })} options={[{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }]} /></span>
            </Field>
            <Field label="Shares">
              <input className="input num" type="text" inputMode="decimal" value={form.quantity} autoFocus={!!symbol} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
            </Field>
            <Field label="USD limit price">
              <input className="input num" type="text" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
            </Field>
          </Fields>
          <dl className="order__facts">
            {Number.isFinite(cost) && cost > 0 && <Fact label={form.side === 'buy' ? 'This order would cost up to' : 'This order would bring in at least'}>{money(cost)}</Fact>}
            {state?.portfolio && <Fact label={`Cash and buying power, as of ${stamp(state.portfolio.asOf)}`}>{state.portfolio.cash != null ? money(state.portfolio.cash) : 'Unavailable'} and {state.portfolio.buyingPower != null ? money(state.portfolio.buyingPower) : 'unavailable'}</Fact>}
            {typed && state?.portfolio && <Fact label={`${typed} held`}>{position ? `${shares(position.quantity)} ${position.quantity === 1 ? 'share' : 'shares'}${position.price != null ? `, last ${money(position.price)}` : ''}` : 'None'}</Fact>}
            {report?.buyAt15 != null && report.buyAt20 != null && <Fact label="Research entry prices">{money(report.buyAt15)} for 15% a year, {money(report.buyAt20)} for 20%</Fact>}
          </dl>
        </>
      ) : (
        <>
          <section className={cx('order__exact', expired && 'order__exact--expired')} aria-label="Exact order">
            <h3 className="label">Exact order</h3>
            <dl className="order__lines">
              <Line label="Security">{ticket.symbol}</Line>
              <Line label="Side">{capital(ticket.side)}</Line>
              <Line label="Shares">{ticket.quantity}</Line>
              <Line label="Limit price">USD {ticket.limitPrice}</Line>
              <Line label="Duration">Good for Day</Line>
              <Line label="Account">Robinhood Agentic</Line>
            </dl>
            {expired && <span className="order__stamp" aria-hidden="true">Expired</span>}
          </section>
          {ticket.status === 'preview' ? (
            <div className={cx('timer', expired && 'timer--expired', live && left <= 15_000 && 'timer--late')} role="timer" aria-live="off">
              <div className="timer__line">
                <span>{live ? <>This preview can be confirmed for <strong className="num">{clock(left)}</strong></> : <strong>This preview expired. Nothing was sent.</strong>}</span>
                <span className="small muted num">{live ? 'Expires' : 'Expired'} {stamp(ticket.expiresAt, { seconds: true })}</span>
              </div>
              <span className="timer__track"><span className="timer__left" style={{ '--left': whole > 0 ? Math.min(1, left / whole) : 0 } as CSSProperties} /></span>
              {!live && <p className="small muted">Review the order again to get a fresh preview from Robinhood.</p>}
            </div>
          ) : (
            <OrderReceipt ticket={ticket} />
          )}
          <section aria-label="Broker review">
            <h3 className="label">Broker review</h3>
            <pre className="order__review">{ticket.review}</pre>
          </section>
        </>
      )}
    </Dialog>
  );
}

/** The time now, ticking four times a second while something on screen counts down. */
function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/** "1:47" */
const clock = (ms: number): string => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function Checking() {
  return <span className="order__checking small muted"><span className="spinner" /> Checking Robinhood…</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="order__fact">
      <dt className="label">{label}</dt>
      <dd className="num">{children}</dd>
    </div>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="order__line">
      <dt>{label}</dt>
      <dd className="num">{children}</dd>
    </div>
  );
}

/**
 * What became of an order. "Submitted" is what Robinhood said when it took the order, not a fill. An order
 * whose submission can't be confirmed either way says so, because trying again could place it twice.
 */
export function OrderReceipt({ ticket, onOpen }: { ticket: InvestmentTicket; onOpen?: () => void }) {
  const unknown = ticket.status === 'unknown' || ticket.status === 'submitting';
  const body = (
    <>
      <span className="receipt__what num">{capital(ticket.side)} {ticket.quantity} {ticket.symbol} at a USD {ticket.limitPrice} limit</span>
      {unknown ? (
        <span className="receipt__state warn"><Icon name="warning" fill /> Submission outcome is unconfirmed. Check Robinhood Activity before placing another order.</span>
      ) : (
        <span className="receipt__state muted">
          {ticket.status === 'submitted' ? `Submitted to Robinhood. ${ticket.brokerStatus ? `Broker status: ${ticket.brokerStatus}.` : 'Fill status unavailable.'}` : capital(ticket.status)}
        </span>
      )}
      <span className="receipt__when tiny muted num">{stamp(ticket.createdAt)}</span>
      {ticket.orderId && <span className="receipt__id tiny num">Broker order: <span className="receipt__copy">{ticket.orderId}</span></span>}
    </>
  );
  return onOpen
    ? <button type="button" className={cx('receipt receipt--press', unknown && 'receipt--unknown')} onClick={onOpen}>{body}</button>
    : <div className={cx('receipt', unknown && 'receipt--unknown')}>{body}</div>;
}
