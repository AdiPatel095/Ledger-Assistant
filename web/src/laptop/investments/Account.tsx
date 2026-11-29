import { useState, type CSSProperties } from '@ledger/view';
import { planAccount, shares, stamp } from '../../app/investments/model.ts';
import { BUCKET_COLOR } from '../../app/month.ts';
import { AccountKind } from '../../core/index.ts';
import { OrderReceipt } from '../../app/investments/Order.tsx';
import { useBusy, useInvestments } from '../../app/investments/workspace.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, money, plural, share } from '../../ui/format.ts';
import { ConfirmButton } from '../../ui/forms.tsx';
import { Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Row, Scene, stepRow, Tape, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';
import type { Shared } from './Investments.tsx';
import { ProblemLine } from './Problem.tsx';

const LINE = { '--tape-h': '4.5rem' } as CSSProperties;
const ROW = { '--tape-h': '1.375rem' } as CSSProperties;

/**
 * The Robinhood account itself: whether Ledger is connected to it (and connecting, when it isn't), what the
 * broker says it's worth against what the positions add up to, the account of the plan that stands for it,
 * and the orders placed from here.
 */
export function AccountScene({ state, book, problem, onPick, onTrade, onRetry }: Shared) {
  const { on } = useScene();
  const busy = useBusy();
  const { working, connection, action, connect, finish, cancelConnection } = useInvestments();
  const accounts = useLedger((s) => s.data.accounts);
  const save = useLedger((s) => s.save);
  const [address, setAddress] = useState('');
  const refresh = () => { if (state?.connected && !busy) void action('positions/refresh'); };
  useKeys({ ArrowDown: () => stepRow(1), ArrowUp: () => stepRow(-1), Escape: () => setAddress(''), r: refresh, R: refresh, t: () => { if (state?.connected && !busy) onTrade({}); }, T: () => { if (state?.connected && !busy) onTrade({}); } }, on);

  const p = state?.portfolio;
  const a = p?.analytics;
  const { follower, candidate } = planAccount(accounts);
  const securities = book?.outlook.today ?? 0;
  const unmatched = a && a.basis === 'account' ? Math.max(0, a.reconciliation) : 0;
  const total = p?.totalValue ?? securities + (p?.cash ?? 0);
  const scale = Math.max(1, total) * 1.04;
  // Every account the plan holds, so the brokerage account is seen for the part of the plan it is.
  const held = accounts.filter((x) => !x.archived && x.balance > 0.5).sort((x, y) => y.balance - x.balance);
  const planTotal = held.reduce((n, x) => n + x.balance, 0);
  const planScale = Math.max(1, planTotal) * 1.03;
  const positions = [...(p?.positions ?? [])].sort((x, y) => (y.value ?? 0) - (x.value ?? 0));
  const most = Math.max(1, ...positions.map((x) => x.value ?? 0)) * 1.04;
  const pieces: Piece[] = [
    { id: 'securities', amount: securities, color: 'var(--accent)', label: 'Securities' },
    { id: 'cash', amount: Math.max(0, p?.cash ?? 0), color: 'var(--chip)', label: 'Cash', first: true },
    { id: 'unmatched', amount: unmatched, color: 'var(--ink-2)', kind: 'line', label: 'Not matched', first: true },
  ];
  const placed = (state?.tickets ?? []).filter((t) => t.status !== 'preview');
  const job = state?.job;

  return (
    <Scene id="account" name="Account" className="lt-inv lt-inv-account" tone={state ? (state.connected ? 'pos' : 'warn') : undefined}
      figure={!state ? '–' : state.connected ? 'Connected' : 'Not connected'}
      caption={!state ? (problem ?? 'Loading investments') : state.connected ? `to Robinhood Agentic, ${state.companyCount} of ${state.companyLimit} companies held` : connection ? 'sign-in in progress' : 'to Robinhood'}
      aside={state && (
        <div className="lt-inv-aside">
          <div className="lt-facts">
            {p && <Fact label="Positions read"><strong>{stamp(p.asOf)}</strong></Fact>}
            {p && <Fact label="Cash and buying power"><strong>{p.cash != null ? money(p.cash) : 'Unavailable'}</strong> and {p.buyingPower != null ? money(p.buyingPower) : 'unavailable'}</Fact>}
            {job?.isRunning && <Fact label="Working"><strong>{job.progress.replace(' · ', ', ')}</strong></Fact>}
            {job?.status === 'failed' && <Fact label={job.kind === 'research' ? 'Last research run' : 'Last refresh'} tone="neg"><strong>Failed</strong> {stamp(job.finishedAt ?? job.startedAt)}</Fact>}
          </div>
          {state.connected && (
            <div className="lt-inv-aside__set">
              <ConfirmButton label="Disconnect" confirm="Disconnect Robinhood?" icon="link_off" onConfirm={() => { if (!busy) void action('disconnect'); }} />
              <button type="button" className="btn" disabled={busy} onClick={refresh} aria-keyshortcuts="R"><Icon name="refresh" />Refresh positions<Key>R</Key></button>
              <button type="button" className="btn btn--primary" disabled={busy} onClick={() => onTrade({})} aria-keyshortcuts="T"><Icon name="swap_horiz" />Trade<Key>T</Key></button>
            </div>
          )}
        </div>
      )}>
      <Channel>
        <Gutter title="Robinhood" label={p ? `as of ${stamp(p.asOf)}` : undefined} />
        <Tape scale={scale} pieces={p ? pieces : []} limit={p?.totalValue} target labels style={LINE} />
        <Values figure={p ? <Rolling value={total} format={dollars} /> : '–'} note={p ? (unmatched > 0.01 ? `${dollars(unmatched)} not matched to a position` : `${plural(p.positions.length, 'position')}`) : undefined} />

        <span />{p ? <Axis scale={scale} count={8} /> : <span />}<span />

        <Gutter title="In your plan" label={follower ? `as ${follower.name}` : 'not counted yet'} />
        <Line>
          {follower ? (
            <Tape scale={planScale} labels="name" hot={follower.id} dim style={LINE} onPick={() => visit('plan', 'accounts')}
              pieces={held.map((x) => ({ id: x.id, amount: x.balance, color: BUCKET_COLOR[AccountKind.bucket(x.kind)], label: x.name }))} />
          ) : (
            <button type="button" className="lt-inv-ghost" style={LINE} disabled={!p} onClick={() => (candidate ? save(candidate.copy({ follows: 'robinhood' })) : visit('plan', 'accounts'))}>
              <Icon name="add" />{candidate ? `Use it as ${candidate.name}` : 'Add a brokerage account in Plan'}
            </button>
          )}
          {follower && <Axis scale={planScale} count={8} />}
        </Line>
        <Values figure={follower ? dollars(follower.balance) : '–'} note={follower && planTotal > 0 ? `${share(follower.balance / planTotal, 1)} of the ${compact(planTotal)} the plan's accounts hold` : undefined}>
          {follower && <button type="button" className="lt-inv-link small" onClick={() => visit('plan', 'accounts')}>Open in Plan</button>}
        </Values>
      </Channel>

      <Ledger className="lt-inv-two">
        <div className="lt-inv-col lt-inv-rows">
          <ProblemLine onRetry={onRetry} />
          <div className="lt-inv-section lt-inv-section--first"><h3 className="title">Recent order activity</h3>{placed.length > 0 && <span className="small muted">{plural(placed.length, 'order')}</span>}</div>
          {placed.length === 0
            ? <p className="lt-inv-blank small faint">No orders yet</p>
            : <div className="lt-inv-receipts">{placed.map((t) => <OrderReceipt key={t.id} ticket={t} onOpen={() => onTrade({ ticket: t })} />)}</div>}
          {positions.length > 0 && (
            <>
              <div className="lt-inv-section"><h3 className="title">Positions</h3><span className="small muted">as Robinhood reports them</span></div>
              <Row head name="Position" values={<><span>Shares</span><span>Price</span><span>Value</span></>}><Axis scale={most} count={5} /></Row>
              {positions.map((x) => (
                <Row key={x.symbol} className="lt-inv-row" name={x.symbol} sub={x.name !== x.symbol ? x.name : undefined} onClick={() => onPick(x.symbol)}
                  values={<><span>{shares(x.quantity)}</span><span>{x.price != null ? money(x.price) : '–'}</span><strong>{x.value != null ? money(x.value) : '–'}</strong></>}>
                  <Tape scale={most} pieces={[{ id: x.symbol, amount: x.value ?? 0, color: book?.bySymbol.get(x.symbol)?.color ?? 'var(--inv-neutral)' }]} bare style={ROW} />
                </Row>
              ))}
            </>
          )}
          {job && job.errors.length > 0 && (
            <details className="lt-inv-fold">
              <summary className="small warn">{plural(job.errors.length, job.kind === 'research' ? 'research gap' : 'problem')} in the last {job.kind === 'research' ? 'run' : 'refresh'}</summary>
              <ul>{job.errors.map((e) => <li key={e} className="tiny warn">{e}</li>)}</ul>
            </details>
          )}
          {p?.warnings.map((w) => <p key={w} className="small muted">{w}</p>)}
        </div>
        <div className="lt-inv-col lt-inv-side">
          {state && !state.connected && (
            <section className="lt-inv-panel">
              <h3 className="title">Connect Robinhood</h3>
              {connection ? (
                <>
                  {connection.browser === 'mac' ? (
                    <p><Icon name="desktop_mac" /> <strong>Choose Allow in Chrome on the Mac</strong></p>
                  ) : (
                    <>
                      <div><a className="btn btn--primary" href={connection.authorizationURL} target="_blank" rel="noreferrer noopener"><Icon name="open_in_new" />Open Robinhood sign-in</a></div>
                      <label className="lt-inv-field">
                        <span className="label">Return address from the browser (127.0.0.1)</span>
                        <input className="input" type="password" autoComplete="off" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} />
                      </label>
                      <div><button type="button" className="btn" disabled={working || !connection.acceptsReturnAddress(address)} onClick={() => { const pasted = address; setAddress(''); void finish(pasted); }}>Finish connection</button></div>
                    </>
                  )}
                  <p className="tiny muted">Sign-in expires {stamp(connection.expiresAt)}</p>
                  <div><button type="button" className="btn btn--small" disabled={working} onClick={() => { setAddress(''); void cancelConnection(); }}>Cancel sign-in</button></div>
                </>
              ) : (
                <div className="lt-inv-stack">
                  <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void connect(true)}>Connect in Chrome on the Mac</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => void connect(false)}>Sign in from this browser</button>
                </div>
              )}
            </section>
          )}
          {state?.connected && (
            <section className="lt-inv-panel">
              <h3 className="title">Robinhood Agentic</h3>
              <div className="lt-facts lt-inv-look">
                <Fact label="Companies held"><strong>{state.companyCount}</strong> of {state.companyLimit}</Fact>
                <Fact label="Daily research"><strong>{state.schedule.weeklyEnabled ? stamp(state.schedule.nextRunAt, { weekday: true }) : 'Paused'}</strong></Fact>
              </div>
            </section>
          )}
        </div>
      </Ledger>
    </Scene>
  );
}
