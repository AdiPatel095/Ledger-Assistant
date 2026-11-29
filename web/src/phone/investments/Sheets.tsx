// What a press and hold opens in Investments: more about one holding, or about one bet.

import { useState, type CSSProperties } from '@ledger/view';
import { beta2, entryCagr, entryLabel, entryValue, fundHolding, outlookOf, perYear, rate, shares, type Book, type Group, type Holding } from '../../app/investments/model.ts';
import type { InvestmentPosition, InvestmentState } from '../../core/index.ts';
import { compact, dollars, share } from '../../ui/format.ts';
import { Icon } from '../../ui/kit.tsx';
import { AreaKey, Line, Sheet, SheetBody } from '../kit.tsx';
import { price } from './Curve.tsx';

/** What was asked about: a security (or a balance that isn't one), or a bet. */
export type Ask = { symbol: string } | { bet: string };

/** The holding a ticker names: one of the account's, or a fund shown as the position it is. */
export function holdingOf(book: Book, symbol: string): Holding | undefined {
  const position = book.positions.get(symbol);
  return book.bySymbol.get(symbol) ?? (position?.value != null ? fundHolding(position, book) : undefined);
}

/**
 * More about what the thumb held on. A security: what you hold of it and where, today's price against the
 * 2030 cases and the prices that buy 15% and 20% a year, its bet (which can be changed here), and the ways
 * on: its research, and an order. A bet: its share against the line worth a second look, what it's made of,
 * and where its base case takes it. It keeps showing the last thing while it closes.
 */
export function InvestPeek({ state, book, ask, busy, onClose, onOpen, onTrade, onEditBet, onFocus, focus }: {
  state: InvestmentState;
  book: Book;
  ask: Ask | null;
  busy: boolean;
  onClose: () => void;
  onOpen: (symbol: string) => void;
  onTrade: (symbol: string, side: 'buy' | 'sell') => void;
  onEditBet: (position: InvestmentPosition) => void;
  onFocus: (bet: string) => void;
  focus: string | null;
}) {
  const [shown, setShown] = useState(ask);
  if (ask && ask !== shown) setShown(ask);
  if (!shown) return null;
  const open = ask !== null;

  if ('bet' in shown) {
    const g = book.bets.find((b) => b.label === shown.bet);
    if (!g) return null;
    return <BetSheet g={g} book={book} open={open} focused={focus === g.label} onClose={onClose} onOpen={onOpen} onFocus={onFocus} />;
  }

  const h = holdingOf(book, shown.symbol);
  const report = state.reports.find((r) => r.symbol === shown.symbol);
  if (!h && !report) return null;
  const position = book.positions.get(shown.symbol);
  const now = h?.price ?? report?.currentPrice;
  const weighted = report?.entryBasis === 'weighted';
  const target = entryValue(report);
  const yearly = (weighted ? entryCagr(report) : report?.impliedCagr) ?? perYear(h?.base, book.years);
  const security = h ? h.security : true;
  const tradable = security && (report?.kind ?? position?.kind ?? 'stock') !== 'crypto' && shown.symbol !== 'BTC';
  const title = security ? shown.symbol : h!.name;
  return (
    <Sheet open={open} onClose={onClose} title={title} detail={h ? `${dollars(h.value)}, ${share(h.weight, 1)} of the account` : report?.name}>
      <SheetBody>
        <div>
          {h && security && (
            <>
              <Line dot="var(--accent)" label="Held directly" value={dollars(h.direct)} sub={position ? `${shares(position.quantity)} ${position.quantity === 1 ? 'share' : 'shares'}` : undefined} />
              {h.fund > 0.005 && <Line dot="color-mix(in oklch, var(--accent) 42%, transparent)" label="Inside SPYG" value={dollars(h.fund)} />}
            </>
          )}
          {now != null && <Line label="Price today" value={price(now)} />}
          {target != null && (
            <Line label={weighted ? `${entryLabel(report.entryBasis)} value` : '2030 base target'} value={price(target)} tone={yearly == null ? undefined : yearly < 0 ? 'neg' : 'pos'} sub={yearly != null ? `${rate(yearly, 1)} a year from here` : undefined} />
          )}
          {weighted && report.baseTarget != null && <Line label={entryLabel('base')} value={price(report.baseTarget)} />}
          {report?.bearTarget != null && report.bullTarget != null && <Line label="2030 range" value={`${compact(report.bearTarget)} to ${compact(report.bullTarget)}`} sub={report.isStale ? 'research older than 8 days' : undefined} tone={report.isStale ? 'warn' : undefined} />}
          {report?.buyAt15 != null && report.buyAt20 != null && <Line label="Buys 15% a year, and 20%" value={`${price(report.buyAt15)}, ${price(report.buyAt20)}`} />}
          {h && security && (
            <button type="button" className="ph-line" disabled={busy || !position || position.symbol === 'SPYG'} onClick={() => { if (position) { onClose(); onEditBet(position); } }}>
              <span className="ph-line__dot" style={{ background: h.color }} />
              <span className="ph-line__label">
                <span className="truncate">{h.bet}</span>
                <span className="ph-line__sub tiny muted truncate">{position?.bet ? (position.bet.source === 'custom' ? 'your bet' : 'suggested bet') : h.sector}</span>
              </span>
              {position && position.symbol !== 'SPYG' && <span className="ph-inv-change">Change</span>}
            </button>
          )}
          {h?.beta && <Line label="Moves with the market" value={`${beta2(h.beta.value)} beta`} sub={`${share(h.beta.annualizedVolatility)} yearly volatility`} />}
        </div>
        {tradable && (
          <div className="ph-inv-actions">
            {position && <button type="button" className="ph-btn" disabled={!state.connected || busy} onClick={() => { onClose(); onTrade(shown.symbol, 'sell'); }}>Sell</button>}
            <button type="button" className="ph-btn ph-btn--primary" disabled={!state.connected || busy} onClick={() => { onClose(); onTrade(shown.symbol, 'buy'); }}>Buy</button>
          </div>
        )}
        {security && <AreaKey to="investments" rest={[shown.symbol]} label={`${shown.symbol}'s research`} onGo={onClose} />}
      </SheetBody>
    </Sheet>
  );
}

function BetSheet({ g, book, open, focused, onClose, onOpen, onFocus }: {
  g: Group;
  book: Book;
  open: boolean;
  focused: boolean;
  onClose: () => void;
  onOpen: (symbol: string) => void;
  onFocus: (bet: string) => void;
}) {
  const securities = g.members.filter((h) => h.security);
  const o = outlookOf(securities);
  const known = o.covered > 0.005;
  const yearly = known ? perYear(o.base / o.covered, book.years) : undefined;
  const over = g.named && g.weight > 0.25;
  return (
    <Sheet open={open} onClose={onClose} title={g.label} detail={`${dollars(g.value)}, ${share(g.weight, 1)} of the account`}>
      <SheetBody>
        <div className="ph-conc__lane" style={{ '--c': g.color } as CSSProperties} aria-hidden="true">
          <span className="ph-conc__fill" style={{ width: `${Math.min(1, g.weight / 0.5) * 100}%` }} />
          {g.named && <span className="ph-conc__line" style={{ left: '50%' }} />}
        </div>
        <div>
          {over && <Line label="Over the line" value="25%" tone="warn" sub="of the account in one bet" />}
          <Line dot="var(--accent)" label="Held directly" value={dollars(g.direct)} />
          {g.fund > 0.005 && <Line dot="color-mix(in oklch, var(--accent) 42%, transparent)" label="Inside SPYG" value={dollars(g.fund)} />}
          {known && <Line label="At the 2030 base targets" value={dollars(o.base + o.today - o.covered)} tone={yearly != null && yearly < 0 ? 'neg' : 'pos'} sub={yearly != null ? `${rate(yearly, 1)} a year on the ${share(o.covered / Math.max(o.today, 0.01))} with research` : undefined} />}
          {g.beta != null && <Line label="Moves with the market" value={`${beta2(g.beta)} beta`} sub={g.betaCoverage != null ? `over the ${share(g.betaCoverage)} with a price history` : undefined} />}
        </div>
        {securities.length > 0 && (
          <div className="ph-inv-members">
            <span className="label">{securities.length === 1 ? '1 security' : `${securities.length} securities`}</span>
            {securities.slice(0, 8).map((h) => (
              <button key={h.symbol} type="button" className="ph-line" onClick={() => { onClose(); onOpen(h.symbol); }}>
                <span className="ph-line__label">
                  <span className="truncate"><strong>{h.symbol}</strong> {h.name === h.symbol ? '' : h.name}</span>
                </span>
                <span className="ph-line__value num">{dollars(h.value)}</span>
              </button>
            ))}
            {securities.length > 8 && <p className="tiny muted ph-inv-more">and {securities.length - 8} smaller, worth {dollars(securities.slice(8).reduce((n, h) => n + h.value, 0))} together</p>}
          </div>
        )}
        {g.named && (
          <div className="ph-inv-actions">
            <button type="button" className="ph-btn ph-btn--primary" onClick={() => { onFocus(g.label); onClose(); }}><Icon name="filter_alt" />{focused ? 'Show every bet' : 'Show only this bet'}</button>
          </div>
        )}
      </SheetBody>
    </Sheet>
  );
}
