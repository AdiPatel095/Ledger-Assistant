import { AnimatePresence, motion } from '@ledger/motion';
import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { BETA_BANDS, beta2, betaBands, day, planAccount, stamp, type Book, type Holding } from '../../app/investments/model.ts';
import { RefreshAccount } from '../../app/investments/Refresh.tsx';
import { useBusy, useInvestments } from '../../app/investments/workspace.ts';
import type { InvestmentPortfolioAnalytics } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural, share } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Ruler, Scene, Spans, stepRow, Tabs, Tape, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';
import type { Shared } from './Investments.tsx';
import { bookLines, bookTape, fundTone, lineOf, symbolOfPiece, type Arrange, type BookLine } from './model.ts';
import { ProblemLine } from './Problem.tsx';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;
const BOOK = { '--tape-h': '7.5rem' } as CSSProperties;
const ROW = { '--tape-h': '1.375rem' } as CSSProperties;
const THIN = { '--tape-h': '0.875rem' } as CSSProperties;
const MEMBERS_SHOWN = 30;

/**
 * The account, to scale: everything it holds laid end to end as one tape. As the broker holds it, the fund
 * is one long piece; opening it sends each sliver of the fund along the tape to the company it is, so a
 * company held directly and through the fund stands as one length. The same tape regroups by sector or by
 * bet, and a stretch past the line worth a second look (10% for a company, 25% for a sector or a bet) is
 * capped in red. Under it, every holding as a row, beside how concentrated the account is.
 */
export function BookScene({ state, book, problem, onPick, onTrade, onEditBet, onRetry }: Shared) {
  const { on } = useScene();
  const busy = useBusy();
  const refresh = useInvestments((x) => x.action);
  const accounts = useLedger((s) => s.data.accounts);
  const save = useLedger((s) => s.save);
  const [arrange, setArrange] = useState<Arrange>('security');
  const [hot, setHot] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const fund = book?.fund && book.fund.status !== 'unavailable' ? book.fund : undefined;
  const shown: Arrange = arrange === 'held' && !fund ? 'security' : arrange;
  const tape = useMemo(() => (book ? bookTape(book, shown, focus, hot) : undefined), [book, shown, focus, hot]);
  const lines = useMemo(() => (book ? bookLines(book, shown, focus) : []), [book, shown, focus]);
  const most = Math.max(1, ...lines.map((l) => l.direct + l.fund)) * 1.04;
  const change = (next: Arrange) => {
    setArrange(next);
    setFocus(null);
    setOpen(null);
  };
  useKeys({
    o: () => change(shown === 'held' ? 'security' : 'held'), O: () => change(shown === 'held' ? 'security' : 'held'),
    t: () => { if (state?.connected && !busy) onTrade({}); }, T: () => { if (state?.connected && !busy) onTrade({}); },
    // The account read again from Robinhood; research is never started from here.
    r: () => { if (state?.connected && !busy) void refresh('positions/refresh'); }, R: () => { if (state?.connected && !busy) void refresh('positions/refresh'); },
    ArrowDown: () => stepRow(1), ArrowUp: () => stepRow(-1),
    Escape: () => setFocus(null),
  }, on);

  const p = state?.portfolio;
  const a = p?.analytics;
  const account = p?.totalValue ?? (book && book.total > 0 ? book.total : undefined);
  const at: Holding | undefined = hot && book ? book.bySymbol.get(hot) : undefined;
  const group = focus && book ? (shown === 'sector' ? book.sectors : book.bets).find((g) => g.key === focus) : undefined;
  const { follower, candidate } = planAccount(accounts);
  const blank = !state ? (problem ?? 'Loading investments') : !p ? (state.connected ? 'no positions read yet' : 'Robinhood is not connected') : undefined;

  const figure = blank || account == null ? '–' : <Rolling value={at ? at.value : group ? group.value : account} format={dollars} />;
  const caption = blank ?? (at ? `in ${at.security ? at.symbol : at.name}, ${share(at.weight, 1)} of the account`
    : group ? `in ${group.label}, ${share(group.weight, 1)} of the account`
    : `in Robinhood Agentic, as of ${stamp(p!.asOf)}`);

  return (
    <Scene id="book" name="The book" className="lt-inv" figure={figure} caption={caption}
      aside={(
        <div className="lt-inv-aside">
          {p && book && (
            <div className="lt-facts">
              <Fact label="In securities"><strong>{dollars(book.outlook.today)}</strong> across {plural(p.positions.length, 'position')}</Fact>
              <Fact label="Cash and buying power"><strong>{p.cash != null ? money(p.cash) : 'Unavailable'}</strong> and {p.buyingPower != null ? money(p.buyingPower) : 'unavailable'}</Fact>
              {a && a.basis === 'account' && a.reconciliation > 0.01 && <Fact label="Not matched to a position"><strong>{dollars(a.reconciliation)}</strong></Fact>}
              <Fact label="In your plan" tone={follower ? undefined : 'warn'}>
                {follower ? <button type="button" className="lt-inv-link" onClick={() => visit('plan', 'accounts')}><strong>{follower.name}</strong></button>
                  : candidate ? <button type="button" className="lt-inv-link" onClick={() => save(candidate.copy({ follows: 'robinhood' }))}><strong>Use it as {candidate.name}</strong></button>
                  : <button type="button" className="lt-inv-link" onClick={() => visit('plan', 'accounts')}><strong>Not counted</strong></button>}
              </Fact>
            </div>
          )}
          <div className="lt-inv-aside__set">
            {book && book.holdings.length > 0 && (
              <span className="lt-inv-keyed">
                <Tabs label="Lay the book out" value={shown} onChange={change}
                  options={[...(fund ? [{ value: 'held' as const, label: 'As held' }] : []), { value: 'security' as const, label: fund ? `${fund.symbol} opened` : 'Security' }, { value: 'sector' as const, label: 'Sector' }, { value: 'bet' as const, label: 'Bet' }]} />
                {fund && <Key>O</Key>}
              </span>
            )}
            <RefreshAccount className="btn" end={<Key>R</Key>} />
            <button type="button" className="btn btn--primary" disabled={!state?.connected || busy} onClick={() => onTrade({})} aria-keyshortcuts="T"><Icon name="swap_horiz" />Trade<Key>T</Key></button>
          </div>
        </div>
      )}>
      <Channel className="lt-inv-book">
        <Gutter title={shown === 'held' ? 'As held' : shown === 'security' ? 'Looked through' : shown === 'sector' ? 'By sector' : 'By bet'}
          label={book ? (shown === 'held' ? plural(p?.positions.length ?? 0, 'position') : `${plural(book.holdings.filter((h) => h.security).length, 'company', 'companies')}${fund ? `, ${fund.symbol} opened` : ''}`) : undefined} />
        <Line>
          {tape && (shown === 'sector' || shown === 'bet')
            ? <Spans scale={tape.scale} spans={tape.spans} onPick={(id) => setFocus(focus === id ? null : id)} />
            : <Ruler side="above" scale={tape?.scale ?? 1} ticks={book ? [0.1, 0.25, 0.5, 0.75].map((w) => ({ at: w * book.total, label: `${share(w)} of the account` })) : []} />}
          <Tape scale={tape?.scale ?? 1} pieces={tape?.pieces ?? []} labels="name" style={BOOK} className={cx('lt-inv-tape', shown === 'held' && 'lt-inv-tape--shut')}
            onHot={(id) => setHot(id ? symbolOfPiece(id) : null)}
            onPick={(id) => { if (shown === 'held' && id.endsWith('/f')) change('security'); else if (book?.bySymbol.get(symbolOfPiece(id))?.security) onPick(symbolOfPiece(id)); }}>
            {tape?.over.map((o) => <span key={o.id} className="lt-inv-over" style={{ left: pct(o.from / tape.scale), width: pct((o.to - o.from) / tape.scale) }} />)}
            {shown === 'held' && fund && tape?.spans[0] && (
              <button type="button" className="lt-inv-open" style={{ left: pct(tape.spans[0].from / tape.scale), width: pct((tape.spans[0].to - tape.spans[0].from) / tape.scale) }}
                onClick={() => change('security')} aria-keyshortcuts="O">
                <span className="lt-inv-open__name">{fund.symbol}</span>
                <span className="lt-inv-open__what"><Icon name="unfold_more" />Open {fund.holdingCount} holdings<Key>O</Key></span>
              </button>
            )}
          </Tape>
          <Axis scale={tape?.scale ?? 1} count={8} />
        </Line>
        <Values className="lt-values--facts">
          {a?.largestHolding && <Fact label="Largest company" tone={a.largestHolding.weight > 0.1 ? 'warn' : undefined}><strong>{a.largestHolding.symbol}</strong> {share(a.largestHolding.weight, 1)}</Fact>}
          {a && (shown === 'sector' ? a.largestSector && <Fact label={`Largest sector, ${a.largestSector.label}`} tone={a.largestSector.weight > 0.25 ? 'warn' : undefined}><strong>{share(a.largestSector.weight, 1)}</strong></Fact>
            : a.largestBet && <Fact label={`Largest bet, ${a.largestBet.label}`} tone={a.largestBet.weight > 0.25 ? 'warn' : undefined}><strong>{share(a.largestBet.weight, 1)}</strong></Fact>)}
        </Values>
      </Channel>

      <Ledger className="lt-inv-two">
        <div className="lt-inv-col lt-inv-rows">
          {blank && !p ? (
            <div className="lt-inv-blank">
              {problem ? <p className="warn" role="alert"><Icon name="error" fill /> {problem}</p> : <p className="muted">{blank}</p>}
              {problem && <button type="button" className="btn btn--small" onClick={onRetry}>Try again</button>}
            </div>
          ) : (
            <>
              <ProblemLine onRetry={onRetry} />
              <Row head name={shown === 'sector' ? 'Sector' : shown === 'bet' ? 'Bet' : shown === 'held' ? 'Position' : 'Company'}
                values={<><span>Value</span><span>Share</span><span>Beta</span><span className="lt-inv-wide">{shown === 'held' || shown === 'security' ? 'Sector' : ''}</span><span className="lt-inv-wide">{shown === 'held' || shown === 'security' ? 'Bet' : ''}</span></>}>
                <Axis scale={most} count={5} />
              </Row>
              {focus && group && (
                <div className="lt-inv-focus"><span className="lt-swatch" style={{ '--c': group.color } as CSSProperties} /><strong>{group.label}</strong><button type="button" className="btn btn--small" onClick={() => setFocus(null)}><Icon name="close" />Every {shown === 'sector' ? 'sector' : 'bet'}<Key>esc</Key></button></div>
              )}
              {lines.map((l) => {
                const expanded = !!l.members && open === l.key;
                return (
                  <div key={l.key} className="lt-inv-group">
                    <BookRow l={l} most={most} hot={!!l.one && hot === l.key} expanded={l.members ? expanded : undefined} busy={busy} onEditBet={onEditBet}
                      onHot={(is) => setHot(is && l.one ? l.key : null)}
                      onClick={() => (l.whole ? change('security') : l.members ? setOpen(expanded ? null : l.key) : l.one?.security ? onPick(l.key) : undefined)} />
                    <AnimatePresence initial={false}>
                      {expanded && (
                        <motion.div className="lt-inv-members" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
                          {l.members!.slice(0, MEMBERS_SHOWN).map((h) => (
                            <BookRow key={h.symbol} member l={lineOf(h)} most={most} hot={hot === h.symbol} busy={busy} onEditBet={onEditBet}
                              onHot={(is) => setHot(is ? h.symbol : null)} onClick={() => { if (h.security) onPick(h.symbol); }} />
                          ))}
                          {l.members!.length > MEMBERS_SHOWN && (
                            <p className="lt-inv-more tiny muted">and {plural(l.members!.length - MEMBERS_SHOWN, 'smaller holding')} worth {dollars(l.members!.slice(MEMBERS_SHOWN).reduce((n, h) => n + h.value, 0))} together</p>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
              <div className="lt-legend lt-inv-legend">
                <span><span className="lt-legend__solid" />Held directly</span>
                <span><span className="lt-legend__solid" style={{ '--c': fundTone('var(--accent)') } as CSSProperties} />Inside {fund?.symbol ?? 'the fund'}</span>
                <span><span className="lt-legend__solid" style={{ '--c': 'var(--flare)' } as CSSProperties} />Past 10% for a company, 25% for a sector or bet</span>
              </div>
            </>
          )}
        </div>
        <div className="lt-inv-col lt-inv-side">
          {a ? <Concentration a={a} /> : p ? <p className="muted small">Refresh positions.</p> : null}
          {book && <LookThrough book={book} />}
          {p?.warnings.map((w) => <p key={w} className="tiny faint">{w}</p>)}
        </div>
      </Ledger>

      <Readout show={on && !!at}>
        {at && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': at.color } as CSSProperties} /><strong>{at.security ? at.symbol : at.name}</strong>{at.security && at.name !== at.symbol && <span className="truncate">{at.name}</span>}<span className="num">{dollars(at.value)}</span></span>
            {at.security && <span className="tiny num">{dollars(at.direct)} held directly, {dollars(at.fund)} inside {fund?.symbol ?? 'the fund'}</span>}
            {at.security && <span className="tiny">{at.bet}, {at.sector}</span>}
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** One row: a position, a company, or a sector or bet that opens to show what's in it. */
function BookRow({ l, most, hot, member, expanded, busy, onHot, onClick, onEditBet }: {
  l: BookLine;
  /** The dollars the full width of the line stands for. */
  most: number;
  hot: boolean;
  member?: boolean;
  expanded?: boolean;
  busy: boolean;
  onHot: (on: boolean) => void;
  onClick: () => void;
  onEditBet: Shared['onEditBet'];
}) {
  const value = l.direct + l.fund;
  const pieces: Piece[] = [{ id: 'direct', amount: l.direct, color: l.color }, { id: 'fund', amount: l.fund, color: fundTone(l.color) }];
  const position = l.position;
  const pressable = !!l.members || l.whole || !!l.one?.security;
  return (
    <Row className={cx('lt-inv-row', member && 'lt-inv-row--member')} dot={l.color} hot={hot} onHot={onHot} onClick={pressable ? onClick : undefined}
      name={<>{l.title}{(expanded != null || l.whole) && <Icon name={l.whole ? 'unfold_more' : 'expand_more'} className={cx('lt-inv-caret', expanded && 'lt-inv-caret--open')} />}</>} sub={l.sub || undefined}
      values={(
        <>
          <strong>{dollars(value)}</strong>
          <span>{share(l.weight, 1)}</span>
          <span className={l.beta == null ? 'faint' : undefined}>{l.beta != null ? beta2(l.beta) : l.one && !l.one.security ? '' : '–'}</span>
          <span className="lt-inv-wide small truncate" title={position?.profile ? `${position.profile.sector}, ${position.profile.industry}` : undefined}>{l.sector}</span>
          <span className="lt-inv-wide lt-inv-bet">
            <span className="small truncate">{l.bet}{l.members ? plural(l.members.filter((h) => h.security).length, 'company', 'companies') : ''}</span>
            {position && !l.whole && position.symbol !== 'SPYG' && (
              <button type="button" className="iconbtn lt-inv-edit" disabled={busy} aria-label={`Change ${position.symbol}'s bet`} title={`Change ${position.symbol}'s bet${position.bet ? ` (${position.bet.source === 'custom' ? 'your assignment' : 'suggested'})` : ''}`}
                onClick={() => onEditBet(position)}><Icon name="sell" /></button>
            )}
          </span>
        </>
      )}>
      <Tape scale={most} pieces={pieces} bare style={ROW} />
    </Row>
  );
}

/**
 * How concentrated the account is and how far it moves with the market: each share as a length on a line
 * that ends at half the account, with the mark at the line worth a second look.
 */
function Concentration({ a }: { a: InvestmentPortfolioAnalytics }) {
  const beta = a.accountBeta ?? a.coveredHoldingsBeta;
  const bands = betaBands(a);
  const lane = (label: string, name: string, weight: number, line?: number) => (
    <div className="lt-inv-share">
      <span className="lt-inv-share__what"><span className="label">{label}</span><span className="truncate">{name}</span></span>
      <strong className={cx('num', line != null && weight > line && 'warn')}>{share(weight, 1)}</strong>
      <Tape scale={50} pieces={[{ id: 'w', amount: Math.min(50, weight * 100), color: 'var(--accent)' }]} limit={line != null ? line * 100 : undefined} bare style={THIN} />
    </div>
  );
  return (
    <>
      <section className="lt-inv-panel">
        <h3 className="title">Concentration</h3>
        {a.largestHolding && lane('Largest company', a.largestHolding.symbol, a.largestHolding.weight, 0.1)}
        {lane('Five largest', '', a.topFiveWeight)}
        {a.largestSector && lane('Largest sector', a.largestSector.label, a.largestSector.weight, 0.25)}
        {a.largestBet && lane('Largest bet', a.largestBet.label, a.largestBet.weight, 0.25)}
        <p className="tiny faint num">of {money(a.denominator)} in {a.basis === 'account' ? 'broker account value' : 'priced holdings plus cash'}, as of {stamp(a.asOf)}</p>
      </section>
      <section className="lt-inv-panel">
        <h3 className="title">Moves with the market</h3>
        <div className="lt-inv-beta">
          <strong className="figure num">{beta != null ? beta2(beta) : '–'}</strong>
          <span className="small muted">{a.accountBeta != null ? 'account beta' : a.coveredHoldingsBeta != null ? 'beta of the covered holdings' : 'no verified price history'}, {share(a.betaCoverage, 1)} covered, against {a.benchmark}</span>
        </div>
        <Tape scale={Math.max(1e-9, bands.reduce((n, b) => n + b.weight, 0))} bare style={THIN}
          pieces={bands.map((b) => ({ id: b.id, amount: b.weight, color: BETA_BANDS[b.id]?.tone ?? 'var(--fill-2)' }))} />
        <ul className="lt-inv-bands">
          {bands.filter((b) => BETA_BANDS[b.id]).map((b) => (
            <li key={b.id}>
              <span className="lt-swatch" style={{ '--c': BETA_BANDS[b.id].tone } as CSSProperties} />
              <span className="lt-inv-bands__name"><span>{BETA_BANDS[b.id].label}</span><span className="tiny muted truncate">{b.symbols.join(', ')}</span></span>
              <span className="num">{share(b.weight, 1)}</span>
            </li>
          ))}
        </ul>
        {a.warnings.map((w) => <p key={w} className="small warn">{w}</p>)}
        <p className="tiny faint">Source: {a.source}</p>
      </section>
    </>
  );
}

/** Where the fund's holdings come from, and how much of the fund they account for. */
function LookThrough({ book }: { book: Book }) {
  const fund = book.fund;
  if (!fund) return null;
  return (
    <section className="lt-inv-panel">
      <h3 className="title">{fund.symbol}, looked through</h3>
      {fund.status === 'unavailable' ? <p className="warn small">{fund.symbol}'s holdings could not be read.</p> : (
        <div className="lt-facts lt-inv-look">
          <Fact label="Fund entries"><strong>{fund.holdingCount}</strong></Fact>
          <Fact label="Of the fund disclosed"><strong>{share(fund.holdingsCoverage, 2)}</strong></Fact>
          <Fact label="Of the account"><strong>{share(fund.fundWeight, 1)}</strong></Fact>
        </div>
      )}
      {fund.status === 'cached' && <p className="small warn">Cached issuer holdings</p>}
      <p className="tiny faint">{fund.asOf ? `State Street holdings of ${day(fund.asOf)}` : ''}{fund.source && <>{fund.asOf ? ', ' : ''}<a href={fund.source} target="_blank" rel="noreferrer noopener">full holdings</a></>}</p>
    </section>
  );
}
