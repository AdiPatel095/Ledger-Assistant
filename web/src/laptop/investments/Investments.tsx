import { useCallback, useEffect, useMemo, useState } from '@ledger/view';
import { BetEditor } from '../../app/investments/BetEditor.tsx';
import { betNames, book as makeBook, researchOrder, symbolOf, type Book } from '../../app/investments/model.ts';
import { OrderDialog } from '../../app/investments/Order.tsx';
import { useInvestments, useLive } from '../../app/investments/workspace.ts';
import { useRoute } from '../../app/router.ts';
import type { InvestmentPosition, InvestmentState, InvestmentTicket } from '../../core/index.ts';
import { Reel } from '../kit.tsx';
import { AccountScene } from './Account.tsx';
import { BookScene } from './Book.tsx';
import { ReportScene } from './Report.tsx';
import { ResearchScene } from './Research.tsx';
// The order dialog, the bet editor and a report's text are the shared ones; their own rules are in the desk stylesheet.
import '../../app/investments/investments.css.js';
import './investments.css.js';

/** An order to open the dialog with: a company and a side, or one already reviewed or placed. */
export interface Order { symbol?: string; side?: 'buy' | 'sell'; ticket?: InvestmentTicket }

/** What every scene of the area is given. */
export interface Shared {
  state: InvestmentState | undefined;
  book: Book | undefined;
  /** Why there is no state to show, when reading it failed. */
  problem: string | undefined;
  /** Opens a company's report: the reel travels to it and the address names it. */
  onPick: (symbol: string) => void;
  onTrade: (order: Order) => void;
  onEditBet: (position: InvestmentPosition) => void;
  onRetry: () => void;
}

/** The scenes that are not a company: any other word after /investments/ is a ticker. */
const SCREENS = ['research', 'account'];

/**
 * Investments as a reel of four scenes: the book to scale (`/investments`), the research
 * (`/investments/research`), the account (`/investments/account`), and one company's report, whose part of
 * the address is its ticker (`/investments/ACME`), so a link opens it and Back leaves it. Orders and bets
 * open the shared dialogs, as a sheet down the right edge.
 */
export default function Investments() {
  useLive();
  const state = useInvestments((s) => s.state);
  const error = useInvestments((s) => s.error);
  const load = useInvestments((s) => s.load);
  const rest = useRoute((s) => s.rest);
  const go = useRoute((s) => s.go);
  const [order, setOrder] = useState<Order | null>(null);
  const [betOf, setBetOf] = useState<InvestmentPosition | null>(null);

  const book = useMemo(() => (state ? makeBook(state) : undefined), [state]);
  const bets = useMemo(() => betNames(state), [state]);
  const raw = rest[0] ?? '';
  const asked = raw && !SCREENS.includes(raw) ? symbolOf(rest) : null;
  // The report keeps the last company it showed while the reel is on another scene.
  const [last, setLast] = useState<string | null>(asked);
  useEffect(() => { if (asked) setLast(asked); }, [asked]);
  const first = useMemo(() => (state ? researchOrder(state.reports.filter((r) => r.held), 'room')[0]?.symbol ?? state.reports[0]?.symbol ?? state.portfolio?.positions[0]?.symbol : undefined), [state]);
  const symbol = asked ?? last ?? first ?? null;
  const pick = useCallback((to: string) => go('investments', to), [go]);
  const retry = useCallback(() => void load(), [load]);

  const shared: Shared = { state, book, problem: state ? undefined : error, onPick: pick, onTrade: setOrder, onEditBet: setBetOf, onRetry: retry };
  return (
    <>
      <Reel routed>
        <BookScene {...shared} />
        <ResearchScene {...shared} />
        <AccountScene {...shared} />
        <ReportScene {...shared} symbol={symbol} id={asked ? raw : symbol ?? 'report'} />
      </Reel>
      <OrderDialog open={!!order} state={state} symbol={order?.symbol} side={order?.side} ticket={order?.ticket} onClose={() => { setOrder(null); void load(); }} />
      <BetEditor position={betOf} suggestions={bets} onClose={() => setBetOf(null)} />
    </>
  );
}
