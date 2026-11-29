import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { flushSync } from '@ledger/view';
import { BetEditor } from '../../app/investments/BetEditor.tsx';
import { beta2, betNames, book as makeBook, perYear, planAccount, rate, stamp, symbolOf, type Book, type Holding } from '../../app/investments/model.ts';
import { OrderDialog } from '../../app/investments/Order.tsx';
import { RefreshAccount } from '../../app/investments/Refresh.tsx';
import { useBusy, useInvestments, useLive, type View } from '../../app/investments/workspace.ts';
import { useRoute } from '../../app/router.ts';
import type { InvestmentPosition, InvestmentState, InvestmentTicket } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural, share } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { still, type Step } from '../gestures.ts';
import { Fact, Facts, figureFit, Head, Press, Rail, Seg, type HeadFigure } from '../kit.tsx';
import { BrokerDeck, ConcentrationDeck, Connect, HoldingsDeck, OrdersDeck, ResearchDeck } from './Decks.tsx';
import { Field } from './Field.tsx';
import { Report } from './Report.tsx';
import { InvestPeek, type Ask } from './Sheets.tsx';
import './investments.css.js';

/** An order being written or shown: opened empty, from a company, or from one already reviewed or placed. */
type Order = { symbol?: string; side?: 'buy' | 'sell'; ticket?: InvestmentTicket };

/**
 * Investments in the hand: the Robinhood account and the daily research on it. The first screen is the
 * account's value over the account itself, as blocks to scale; under it every holding with what research
 * says to pay for it, how concentrated the account is, the research run, the connection and orders.
 * Pressing a block (or a row) opens it into that company's research, a screen of its own
 * (`/investments/ACME`): the screen grows out of what was pressed.
 */
export default function Investments() {
  const state = useInvestments((s) => s.state);
  const error = useInvestments((s) => s.error);
  const working = useInvestments((s) => s.working);
  const dismiss = useInvestments((s) => s.dismiss);
  const load = useInvestments((s) => s.load);
  const busy = useBusy();
  const rest = useRoute((s) => s.rest);
  const go = useRoute((s) => s.go);
  const { scroller } = useFrame();
  const symbol = useMemo(() => symbolOf(rest), [rest]);
  const [order, setOrder] = useState<Order | null>(null);
  const [betOf, setBetOf] = useState<InvestmentPosition | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [view, setView] = useState<View>('security');
  const [focus, setFocus] = useState<string | null>(null);
  // The company whose research was last open: its block lands back in the field.
  const [back, setBack] = useState<string | null>(null);
  useLive();

  const book = useMemo(() => (state ? makeBook(state) : undefined), [state]);
  const bets = useMemo(() => betNames(state), [state]);
  // The companies a report steps through: what's held, largest first, then what research follows.
  const companies = useMemo(() => {
    if (!state || !book) return [];
    const held = [...book.positions.values()].filter((p) => p.value != null).sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).map((p) => p.symbol);
    return [...held, ...state.reports.map((r) => r.symbol).filter((s) => !held.includes(s))];
  }, [state, book]);

  // A report opens at its top; closing it comes back to where the account was left. That place is kept as
  // the account scrolls: once the report has replaced it, the scroller has already let go of it.
  const left = useRef(0), was = useRef(symbol);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const keep = () => { if (!symbolOf(useRoute.getState().rest)) left.current = el.scrollTop; };
    el.addEventListener('scroll', keep, { passive: true });
    return () => el.removeEventListener('scroll', keep);
  }, [scroller]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && symbol !== was.current) el.scrollTop = symbol ? 0 : left.current;
    if (!symbol && was.current) setBack(was.current);
    was.current = symbol;
  }, [symbol, scroller]);
  useEffect(() => {
    if (!back) return;
    const timer = window.setTimeout(() => setBack(null), 900);
    return () => clearTimeout(timer);
  }, [back]);

  /** Opens a company's research. With `from` (what was pressed), the screen grows out of it. */
  const open = useCallback((next: string, from?: DOMRect) => {
    const root = document.documentElement;
    if (!from || still() || !document.startViewTransition) return go('investments', next);
    root.style.setProperty('--ph-open', `inset(${from.top.toFixed(0)}px ${(window.innerWidth - from.right).toFixed(0)}px ${(window.innerHeight - from.bottom).toFixed(0)}px ${from.left.toFixed(0)}px round 0.375rem)`);
    root.dataset.phOpen = '';
    const done = () => delete root.dataset.phOpen;
    document.startViewTransition(() => flushSync(() => go('investments', next))).finished.then(done, done);
  }, [go]);
  const toggleFocus = useCallback((bet: string) => setFocus((now) => (now === bet ? null : bet)), []);

  if (!state || !book) {
    return (
      <section className="ph-inv stage">
        <Head title="Investments" caption={error ? '' : 'Loading investments'} note="" />
        <div className="ph-inv__wait">
          {error ? <Problem text={error} working={working} onRetry={() => void load()} /> : <span className="spinner" />}
        </div>
      </section>
    );
  }

  const account = state.portfolio?.totalValue ?? (book.total > 0 ? book.total : undefined);
  const at = symbol ? companies.indexOf(symbol) : -1;
  const step: Step | undefined = symbol && at >= 0 ? {
    onStep: (by) => { const next = companies[at + by]; if (next) go('investments', next); },
    canPrev: at > 0, canNext: at < companies.length - 1,
    prevLabel: companies[at - 1] ?? '', nextLabel: companies[at + 1] ?? '',
  } : undefined;

  return (
    <>
      {symbol ? (
        <Report key={symbol} symbol={symbol} state={state} book={book} step={step} account={account} onTrade={(s, side) => setOrder({ symbol: s, side })} onEditBet={setBetOf} />
      ) : (
        <Account state={state} book={book} account={account} view={view} onView={setView} focus={focus} onFocus={toggleFocus} back={back} busy={busy}
          problem={error ? <Problem text={error} working={working} onRetry={() => void load()} onDismiss={dismiss} /> : null}
          onOpen={open} onAsk={setAsk} onTrade={() => setOrder({})} onTicket={(ticket) => setOrder({ ticket })} />
      )}
      <InvestPeek state={state} book={book} ask={ask} busy={busy} focus={focus} onClose={() => setAsk(null)} onOpen={(s) => open(s)}
        onTrade={(s, side) => setOrder({ symbol: s, side })} onEditBet={setBetOf} onFocus={toggleFocus} />
      <OrderDialog open={!!order} state={state} symbol={order?.symbol} side={order?.side} ticket={order?.ticket} onClose={() => { setOrder(null); void load(); }} />
      <BetEditor position={betOf} suggestions={bets} onClose={() => setBetOf(null)} />
    </>
  );
}

/** The account: its value in the head, the field of blocks under the thumb, the bets as the key to its colors, then the decks. */
function Account({ state, book, account, view, onView, focus, onFocus, back, busy, problem, onOpen, onAsk, onTrade, onTicket }: {
  state: InvestmentState;
  book: Book;
  account: number | undefined;
  view: View;
  onView: (view: View) => void;
  focus: string | null;
  onFocus: (bet: string) => void;
  back: string | null;
  busy: boolean;
  problem: ReactNode;
  onOpen: (symbol: string, from?: DOMRect) => void;
  onAsk: (ask: Ask) => void;
  onTrade: () => void;
  onTicket: (ticket: InvestmentTicket) => void;
}) {
  const accounts = useLedger((s) => s.data.accounts);
  const [reading, setReading] = useState<string | null>(null);
  const hold = useCallback((s: string) => onAsk({ symbol: s }), [onAsk]);
  const p = state.portfolio, a = p?.analytics, o = book.outlook;
  const h: Holding | undefined = reading ? book.bySymbol.get(reading) : undefined;
  const { follower } = planAccount(accounts);
  const yearly = perYear(o.today > 0 ? o.base / o.today : undefined, book.years);
  const beta = a?.accountBeta ?? a?.coveredHoldingsBeta;

  // The head reads the block under the thumb, or the account.
  let figure: HeadFigure | undefined, caption: string, note: ReactNode = '';
  if (h) {
    const own = perYear(h.base, book.years);
    figure = { value: h.value, format: dollars, word: `in ${h.security ? h.symbol : h.name}` };
    caption = `in ${h.security ? h.symbol : h.name}, ${share(h.weight, 1)} of the account`;
    note = !h.security ? '' : h.base != null ? `${dollars(h.value * h.base)} at the 2030 base${own != null ? `, ${rate(own, 1)} a year` : ''}` : `${h.name === h.symbol ? '' : `${h.name}, `}no 2030 target yet`;
  } else {
    figure = account != null ? { value: account, format: dollars, word: 'in Robinhood' } : undefined;
    caption = p ? `in Robinhood Agentic, as of ${stamp(p.asOf)}` : state.connected ? 'Refresh positions to read the account' : 'Connect Robinhood to read your account';
    note = !p ? '' : follower ? `Counted in your plan as ${follower.name}` : <span className="warn">Not counted in your plan yet</span>;
  }

  return (
    <>
      <section className="ph-inv stage" aria-label="The account" style={{ '--ph-fit': figureFit(dollars(account ?? 0), figure ? figure.format(figure.value) : '') } as CSSProperties}>
        <Head title="Investments" detail={p ? plural(p.positions.length, 'position') : undefined} figure={figure} caption={caption} note={note}>
          {p && (
            <Facts>
              <Fact label="In securities" value={dollars(o.today)} sub={o.today > 0 ? `${share(o.covered / o.today)} covered` : undefined} />
              <Fact label="Cash" value={p.cash != null ? money(p.cash) : 'None'} sub={p.buyingPower != null ? `${money(p.buyingPower)} to buy` : undefined} />
              {o.covered > 0 && <Fact label="2030 base" value={dollars(o.base)} sub={yearly != null ? `${rate(yearly, 1)} a year` : undefined} tone={yearly != null && yearly >= 0 ? 'pos' : undefined} />}
              {beta != null && <Fact label="Beta" value={beta2(beta)} sub={`against ${a!.benchmark}`} />}
            </Facts>
          )}
        </Head>
        {problem && <div className="ph-inv__problem">{problem}</div>}
        <div className="ph-inv__field">
          {book.holdings.length > 0 ? (
            <Field book={book} view={view} focus={focus} back={back} onRead={setReading} onOpen={onOpen} onHold={hold} />
          ) : state.connected ? (
            <div className="ph-inv__wait">
              <p className="title">Nothing to draw yet</p>
              <button type="button" className="ph-btn ph-btn--primary" disabled={busy} onClick={() => void useInvestments.getState().action('positions/refresh')}><Icon name="refresh" />Refresh positions</button>
            </div>
          ) : (
            <div className="ph-inv__connect"><Connect /></div>
          )}
        </div>
        {book.holdings.length > 0 && <div className="ph-inv__work">
          <div className="ph-inv__cut">
            <Seg label="Arrange the account by" value={view} onChange={onView} options={[{ value: 'security', label: 'Security' }, { value: 'sector', label: 'Sector' }, { value: 'bet', label: 'Bet' }]} />
            {h?.security
              ? <OpenKey symbol={h.symbol} onOpen={onOpen} />
              : <button type="button" className="ph-btn ph-btn--primary" disabled={!state.connected || busy} onClick={onTrade}><Icon name="swap_horiz" />Trade</button>}
          </div>
          <RefreshAccount className="ph-btn ph-inv__refresh" />
          <Rail label="Bets" className="ph-inv__bets">
            {book.bets.map((g) => (
              <Press key={g.key} className={cx('ph-bkey', focus === g.label && 'ph-bkey--on', !!focus && focus !== g.label && 'ph-bkey--dim')} style={{ '--c': g.color } as CSSProperties}
                pressed={focus === g.label} onTap={() => onFocus(g.label)} onHold={() => onAsk({ bet: g.label })}>
                <span className="ph-bkey__name truncate">{g.label}</span>
                <span className="ph-bkey__share figure num">{share(g.weight, g.weight < 0.01 ? 2 : 1)}</span>
                <span className="ph-bkey__value num">{dollars(g.value)}</span>
              </Press>
            ))}
          </Rail>
        </div>}
      </section>

      <HoldingsDeck state={state} book={book} focus={focus} onFocus={onFocus} onOpen={onOpen} onPeek={onAsk} />
      <ConcentrationDeck book={book} analytics={a} onOpen={onOpen} onPeek={onAsk} />
      <ResearchDeck state={state} book={book} onOpen={onOpen} />
      <BrokerDeck state={state} />
      <OrdersDeck state={state} busy={busy} onTrade={onTrade} onTicket={onTicket} />
    </>
  );
}

/** Opens the block the thumb last read: for the ones too small to press. */
function OpenKey({ symbol, onOpen }: { symbol: string; onOpen: (symbol: string, from?: DOMRect) => void }) {
  return (
    <button type="button" className="ph-btn ph-btn--primary ph-inv__open"
      onClick={() => onOpen(symbol, document.querySelector<HTMLElement>(`.ph-blk[data-sym="${CSS.escape(symbol)}"]`)?.getBoundingClientRect())}>
      <Icon name="article" />Open {symbol}
    </button>
  );
}

/** What went wrong, where it can't be missed, with a way to read the state again. */
function Problem({ text, working, onRetry, onDismiss }: { text: string; working: boolean; onRetry: () => void; onDismiss?: () => void }) {
  return (
    <div className="ph-problem" role="alert">
      <Icon name="error" fill className="warn" />
      <span className="ph-problem__text">{text}</span>
      <button type="button" className="ph-btn" disabled={working} onClick={onRetry}>Try again</button>
      {onDismiss && <button type="button" className="ph-iconbtn" onClick={onDismiss} aria-label="Dismiss"><Icon name="close" /></button>}
    </div>
  );
}
