import { RefreshAccount } from './Refresh.tsx';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from '@ledger/view';
import type { InvestmentPosition, InvestmentTicket } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { Concentration, LookThrough, Orders, Outlook, RunPanel } from './Account.tsx';
import { BetEditor } from './BetEditor.tsx';
import { Field } from './Field.tsx';
import { betNames, book as makeBook, planAccount, stamp, symbolOf } from './model.ts';
import { OrderDialog } from './Order.tsx';
import { Reader } from './Reader.tsx';
import { ResearchPanel } from './Research.tsx';
import { HoldingsTable } from './Table.tsx';
import { useBusy, useInvestments, useLive } from './workspace.ts';
import './investments.css.js';

/**
 * Investments: the Robinhood account and the daily research on it. On the stage, the portfolio as blocks to
 * scale beside what research says it becomes by the end of 2030; under it, every holding with all its
 * columns, the entry prices research gives, and how concentrated the account is. Picking a company slides
 * its research in beside the portfolio (`/investments/ACME`).
 */
/**
 * Which of the plan's accounts stands for this brokerage account. The one that follows it has its balance set
 * from the account value by the server, so net worth and the plan start from what is really held.
 */
function InPlan() {
  const accounts = useLedger((s) => s.data.accounts);
  const save = useLedger((s) => s.save);
  const go = useRoute((s) => s.go);
  const { follower, candidate } = planAccount(accounts);
  if (follower) {
    return (
      <p className="inv__plan small">
        Counted in your plan as <button type="button" className="inv__planlink" onClick={() => go('accounts')}>{follower.name}</button>, whose balance follows this account.
      </p>
    );
  }
  return (
    <p className="inv__plan small">
      Not counted in your plan yet.{' '}
      {candidate
        ? <button type="button" className="inv__planlink" onClick={() => save(candidate.copy({ follows: 'robinhood' }))}>Use it as {candidate.name}</button>
        : <button type="button" className="inv__planlink" onClick={() => go('accounts')}>Add a brokerage account in Accounts</button>}
    </p>
  );
}

export default function Investments() {
  const state = useInvestments((s) => s.state);
  const error = useInvestments((s) => s.error);
  const working = useInvestments((s) => s.working);
  const dismiss = useInvestments((s) => s.dismiss);
  const load = useInvestments((s) => s.load);
  const busy = useBusy();
  const rest = useRoute((s) => s.rest);
  const go = useRoute((s) => s.go);
  const picked = useMemo(() => symbolOf(rest), [rest]);
  const [order, setOrder] = useState<{ symbol?: string; side?: 'buy' | 'sell'; ticket?: InvestmentTicket } | null>(null);
  const [betOf, setBetOf] = useState<InvestmentPosition | null>(null);

  useLive();

  const book = useMemo(() => (state ? makeBook(state) : undefined), [state]);
  const pick = useCallback((symbol: string) => go('investments', symbol), [go]);
  const close = useCallback(() => go('investments'), [go]);

  // The research stays in place while its panel slides away.
  const [shown, setShown] = useState(picked);
  // The research drawer covers the whole area, or stands beside the portfolio; the choice is kept.
  const [wide, setWide] = useState(() => {
    try { return localStorage.getItem('ledger.reader.wide') !== '0'; } catch { return true; }
  });
  const widen = (next: boolean) => {
    setWide(next);
    try { localStorage.setItem('ledger.reader.wide', next ? '1' : '0'); } catch { /* not kept */ }
  };
  useEffect(() => {
    if (picked) {
      setShown(picked);
      return;
    }
    const timer = window.setTimeout(() => setShown(null), 650);
    return () => clearTimeout(timer);
  }, [picked]);

  const bets = useMemo(() => betNames(state), [state]);

  if (!state || !book) {
    return (
      <div className="inv-wrap">
        <div className="inv inv--waiting stage">
          {error
            ? <Problem text={error} working={working} onRetry={() => void load()} />
            : <p className="muted inv__loading"><span className="spinner" /> Loading investments</p>}
        </div>
      </div>
    );
  }

  const p = state.portfolio;
  const account = p?.totalValue ?? (book.total > 0 ? book.total : undefined);
  const a = p?.analytics;
  const text = account != null ? dollars(account) : '';

  return (
    <div className="inv-wrap">
      <div className={cx('inv', picked && 'inv--reading')}>
        {error && <div className="inv__error stage"><Problem text={error} working={working} onRetry={() => void load()} onDismiss={dismiss} /></div>}

        <section className="inv__stage stage" aria-label="The portfolio">
          <div className="inv__aside">
            <h1 className="title inv__title">Investments</h1>
            <div className="inv__lead">
              {account != null ? (
                <div className="display inv__figure" style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.9)).toFixed(1)}cqi)` }}><Rolling value={account} format={dollars} /></div>
              ) : <div className="display inv__figure inv__figure--none">No account yet</div>}
              <p className="inv__caption">{p ? `in Robinhood Agentic, as of ${stamp(p.asOf)}` : state.connected ? 'Refresh positions to read the account.' : 'Connect Robinhood to read your account.'}</p>
              {p && <InPlan />}
              <RefreshAccount />
            </div>
            {p && (
              <dl className="ifacts">
                <Fact label="In securities"><strong>{dollars(book.outlook.today)}</strong> across {plural(p.positions.length, 'position')}</Fact>
                <Fact label="Cash and buying power"><strong>{p.cash != null ? money(p.cash) : 'Unavailable'}</strong> and {p.buyingPower != null ? money(p.buyingPower) : 'unavailable'}</Fact>
                {a && a.basis === 'account' && a.reconciliation > 0.01 && <Fact label="Not matched to a position"><strong>{dollars(a.reconciliation)}</strong> of the broker's total</Fact>}
              </dl>
            )}
            {p?.warnings.map((w) => <p key={w} className="tiny faint">{w}</p>)}
            <div className="inv__actions">
              <button type="button" className="btn btn--primary" disabled={!state.connected || busy} onClick={() => setOrder({})}
                title={state.connected ? 'Review a limit order with Robinhood' : 'Connect Robinhood to trade.'}>
                <Icon name="swap_horiz" />Trade
              </button>
            </div>
          </div>
          {book.holdings.length > 0
            ? <Field book={book} picked={picked} onPick={pick} />
            : <div className="field field--empty">{state.connected && <p className="empty">Nothing to draw yet. Refresh positions to read what the account holds.</p>}</div>}
        </section>

        <section className="inv__stage2 stage" aria-label="Research and connection">
          <Outlook state={state} book={book} />
          <RunPanel state={state} />
        </section>

        <div className="inv__left">
          <HoldingsTable book={book} analytics={a} picked={picked} onPick={pick} onEditBet={setBetOf} />
        </div>
        <div className="inv__right">
          <ResearchPanel state={state} book={book} picked={picked} onPick={pick} />
          <div className="inv__stack">
            <Concentration analytics={a} />
            <LookThrough book={book} />
            <Orders tickets={state.tickets} onOpen={(ticket) => setOrder({ ticket })} />
          </div>
        </div>

        <aside className={cx('reader', picked && 'reader--open', wide && 'reader--wide')} inert={!picked} aria-label={shown ? `${shown} research` : undefined}>
          {shown && <Reader symbol={shown} state={state} book={book} wide={wide} onWide={widen} onClose={close} onTrade={(symbol, side) => setOrder({ symbol, side })} onEditBet={setBetOf} />}
        </aside>
      </div>

      <OrderDialog open={!!order} state={state} symbol={order?.symbol} side={order?.side} ticket={order?.ticket}
        onClose={() => { setOrder(null); void load(); }} />
      <BetEditor position={betOf} suggestions={bets} onClose={() => setBetOf(null)} />
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ifact">
      <dt className="label">{label}</dt>
      <dd className="ifact__value num">{children}</dd>
    </div>
  );
}

/** What went wrong, where it can't be missed, with a way to read the state again. */
function Problem({ text, working, onRetry, onDismiss }: { text: string; working: boolean; onRetry: () => void; onDismiss?: () => void }) {
  return (
    <div className="problem" role="alert">
      <Icon name="error" fill className="warn" />
      <span className="problem__text">{text}</span>
      <button type="button" className="btn btn--small" disabled={working} onClick={onRetry}>Try again</button>
      {onDismiss && <button type="button" className="iconbtn" onClick={onDismiss} aria-label="Dismiss"><Icon name="close" /></button>}
    </div>
  );
}
