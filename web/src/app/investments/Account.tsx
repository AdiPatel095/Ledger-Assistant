import { useState, type CSSProperties, type ReactNode } from '@ledger/view';
import type { InvestmentPortfolioAnalytics, InvestmentState, InvestmentTicket } from '../../core/index.ts';
import { dollars, money, plural, share } from '../../ui/format.ts';
import { ConfirmButton, Toggle } from '../../ui/forms.tsx';
import { cx, Icon, Panel, Pill } from '../../ui/kit.tsx';
import { beta2, BETA_BANDS as BANDS, betaBands, betOutlooks, day, perYear, rate, stamp, type Book } from './model.ts';
import { OrderReceipt } from './Order.tsx';
import { Scale } from './Scale.tsx';
import { useBusy, useInvestments, useLens } from './workspace.ts';

/**
 * What the research says it becomes, on one scale. With nothing under the pointer it is the whole
 * portfolio: what you hold now against the three 2030 cases. Rest on a security anywhere on the page and
 * it becomes that security's own scale, with the prices that would buy 15% and 20% a year.
 */
export function Outlook({ state, book }: { state: InvestmentState; book: Book }) {
  const hot = useLens((s) => s.hot);
  const h = hot ? book.bySymbol.get(hot) : undefined;
  const report = hot ? state.reports.find((r) => r.symbol === hot) : undefined;
  const price = h?.price ?? report?.currentPrice;
  const o = book.outlook;

  if (hot && (h || report)) {
    const yearly = report?.impliedCagr ?? perYear(h?.base, book.years);
    return (
      <Panel title={h && !h.security ? h.name : hot.replace('~', '')} detail={h?.security || report ? (report?.name ?? h?.name) : undefined} className="outlook">
        {h && !h.security ? null : price != null && price > 0 ? (
          <Scale id={hot} today={price} todayWord="today" format={money}
            bear={report?.bearTarget} base={report?.baseTarget} bull={report?.bullTarget}
            baseNote={yearly != null ? `${rate(yearly, 1)} a year` : undefined}
            marks={report?.buyAt15 != null && report.buyAt20 != null ? [{ value: report.buyAt15, label: 'buys 15% a year' }, { value: report.buyAt20, label: 'buys 20%' }] : []} />
        ) : <p className="muted">No price for {hot} yet.</p>}
        <dl className="outlook__facts">
          {h && (
            <Fact label="You hold">
              <strong>{dollars(h.value)}</strong>, {share(h.weight, 1)} of the allocation{h.security ? `: ${dollars(h.direct)} directly, ${dollars(h.fund)} inside SPYG` : ''}
            </Fact>
          )}
          {!h && report && <Fact label="You hold"><strong>None.</strong> {report.kind === 'stock' ? 'A candidate from the daily research.' : 'Researched as a benchmark.'}</Fact>}
          {h?.base != null && <Fact label="That position at the 2030 cases"><strong>{dollars(h.value * h.base)}</strong> base, {dollars(h.value * Math.min(h.bear!, h.bull!))} cautious, {dollars(h.value * Math.max(h.bear!, h.bull!))} hopeful</Fact>}
          {h?.security && <Fact label="Sector and bet"><strong>{h.bet}</strong>, {h.sector}</Fact>}
          {h?.beta && <Fact label="Moves with the market"><strong>{beta2(h.beta.value)}</strong> beta, {share(h.beta.annualizedVolatility)} yearly volatility</Fact>}
        </dl>
      </Panel>
    );
  }

  const yearly = perYear(o.today > 0 ? o.base / o.today : undefined, book.years);
  return (
    <Panel title="By the end of 2030" className="outlook">
      {o.today > 0 ? (
        <Scale id="portfolio" today={o.today} todayWord="held now" format={dollars} bear={o.covered > 0 ? o.bear : undefined} base={o.covered > 0 ? o.base : undefined} bull={o.covered > 0 ? o.bull : undefined}
          baseNote={yearly != null ? `${rate(yearly, 1)} a year` : undefined} />
      ) : <p className="empty">{state.connected ? 'No holdings yet. Refresh positions to read the account.' : 'Connect Robinhood.'}</p>}
      {o.today > 0 && (
        <dl className="outlook__facts">
          <Fact label="Research covers"><strong>{dollars(o.covered)}</strong> of the {dollars(o.today)} in securities</Fact>
          {book.stale && <Fact label="Out of date" tone="warn">Some research is older than 8 days. Run research before relying on a target.</Fact>}
        </dl>
      )}
      {o.today > 0 && <ByBet book={book} />}
    </Panel>
  );
}

/**
 * Where the growth would come from: each bet as it stands (solid) and what its base case adds (hatching),
 * all on one scale. Pressing a bet picks it out on the stage and in the table.
 */
function ByBet({ book }: { book: Book }) {
  const focus = useLens((s) => s.focus);
  const toggleFocus = useLens((s) => s.toggleFocus);
  const rows = betOutlooks(book).map((r) => ({ g: r.group, now: r.now, base: r.base, known: r.known, yearly: r.yearly }));
  const top = Math.max(1, ...rows.map((r) => Math.max(r.now, r.base)));
  return (
    <div className="bybet" role="group" aria-label="Each bet now and at its base case">
      <div className="bybet__head label"><span>Bet</span><span>Now, and what the base case adds</span><span className="tbl__num">2030 base</span><span className="tbl__num">A year</span></div>
      {rows.map(({ g, now, base, known, yearly }, i) => (
        <button key={g.key} type="button" className={cx('betrow', focus === g.label && 'betrow--on', !!focus && focus !== g.label && 'betrow--dim')} style={{ '--c': g.color, '--i': i } as CSSProperties}
          aria-pressed={focus === g.label} onClick={() => toggleFocus(g.label)}>
          <span className="betrow__name"><span className="row__dot" style={{ background: g.color }} /><span className="truncate">{g.label}</span></span>
          <span className="betrow__lane">
            <span className="betrow__now" style={{ transform: `scaleX(${now / top})` }} />
            {known && base > now && <span className="betrow__more" style={{ left: `${(now / top) * 100}%`, width: `${((base - now) / top) * 100}%` }} />}
            {known && <span className={cx('betrow__base', base < now && 'betrow__base--down')} style={{ left: `${(base / top) * 100}%` }} />}
          </span>
          <span className="tbl__num num">{known ? dollars(base) : '–'}</span>
          <span className={cx('tbl__num num betrow__rate', yearly == null ? 'muted' : yearly < 0 ? 'neg' : yearly >= 0.15 ? 'pos' : undefined)}>{yearly != null ? rate(yearly) : '–'}</span>
        </button>
      ))}
    </div>
  );
}

function Fact({ label, tone, children }: { label: string; tone?: 'warn'; children: ReactNode }) {
  return (
    <div className="ifact">
      <dt className="label">{label}</dt>
      <dd className={cx('ifact__value num', tone)}>{children}</dd>
    </div>
  );
}

/**
 * The Robinhood connection and the daily research run: whether Ledger is connected (and connecting, when
 * it isn't), when research last ran and when it's due, and the run in progress.
 */
export function RunPanel({ state }: { state: InvestmentState }) {
  const { working, connection, action, connect, finish, cancelConnection } = useInvestments();
  const busy = useBusy();
  const [address, setAddress] = useState('');
  const job = state.job;
  const last = state.history[0];

  return (
    <Panel title="Robinhood Agentic" className="run" scroll
      action={<Pill tone={state.connected ? 'var(--pos)' : undefined} icon={state.connected ? 'link' : 'link_off'}>{state.connected ? 'Connected' : 'Not connected'}</Pill>}>
      {job?.isRunning ? (
        <p className="run__now"><span className="spinner" /> <span>{job.progress.replace(' · ', ', ')}</span></p>
      ) : job?.status === 'failed' ? (
        <p className="run__now neg"><Icon name="error" fill /> <span>{job.kind === 'research' ? 'The last research run' : 'The last refresh'} failed {stamp(job.finishedAt ?? job.startedAt)}. {job.progress}</span></p>
      ) : job?.status === 'partial' ? (
        <p className="run__now warn"><Icon name="warning" fill /> <span>{job.progress}</span></p>
      ) : null}
      {job && job.errors.length > 0 && (
        <details className="fold">
          <summary className="small warn">{plural(job.errors.length, job.kind === 'research' ? 'research gap' : 'problem')} in the last {job.kind === 'research' ? 'run' : 'refresh'}</summary>
          <ul className="fold__list">{job.errors.map((e) => <li key={e} className="tiny warn">{e}</li>)}</ul>
        </details>
      )}
      {state.connected ? (
        <>
          <p className="small muted">{state.companyCount} of {state.companyLimit} companies held.</p>
          <div className="run__actions">
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => void action('positions/refresh')}><Icon name="refresh" />Refresh positions</button>
            <ConfirmButton label="Disconnect" confirm="Disconnect Robinhood?" icon="link_off" onConfirm={() => { if (!busy) void action('disconnect'); }} />
          </div>
        </>
      ) : connection ? (
        <div className="signin-steps">
          {connection.browser === 'mac' ? (
            <>
              <p><strong><Icon name="desktop_mac" /> Finish sign-in in Chrome on your Mac.</strong></p>
              <p className="small muted">Choose Allow in Robinhood.</p>
            </>
          ) : (
            <>
              <p><strong>Sign in to Robinhood in a desktop browser, then choose Allow.</strong></p>
              <div><a className="btn btn--primary" href={connection.authorizationURL} target="_blank" rel="noreferrer noopener"><Icon name="open_in_new" />Open Robinhood sign-in</a></div>
              <p className="small muted">From another device that page won't load: copy its whole 127.0.0.1 address from the address bar and paste it here.</p>
              <label className="field">
                <span className="label">Return address from the browser</span>
                <input className="input" type="password" autoComplete="off" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} />
              </label>
              <div>
                <button type="button" className="btn" disabled={working || !connection.acceptsReturnAddress(address)}
                  onClick={() => { const pasted = address; setAddress(''); void finish(pasted); }}>Finish connection</button>
              </div>
            </>
          )}
          <p className="tiny muted">Sign-in expires {stamp(connection.expiresAt)}.</p>
          <div><button type="button" className="btn btn--small" disabled={working} onClick={() => { setAddress(''); void cancelConnection(); }}>Cancel sign-in</button></div>
        </div>
      ) : (
        <>
          <div className="run__actions">
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void connect(true)}>Connect in Chrome on the Mac</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void connect(false)}>Sign in from this browser</button>
          </div>
          <p className="tiny muted">{state.companyCount} of {state.companyLimit} companies held.</p>
        </>
      )}

      <section className="run__weekly" aria-label="Daily research">
        <h3 className="title">Daily research</h3>
        <dl className="run__facts">
          <Fact label="Last ran">{last ? <><strong>{stamp(last.asOf, { weekday: true })}</strong>, {last.changes.length ? `${plural(last.changes.length, 'company', 'companies')} reviewed` : 'no company could be reviewed'}</> : 'Not yet'}</Fact>
          <Fact label="Next run">
            {state.schedule.weeklyEnabled
              ? <strong>{stamp(state.schedule.nextRunAt, { weekday: true })}</strong>
              : 'Automatic research is paused.'}
          </Fact>
        </dl>
        <Toggle label="Research every market day at 8:30 a.m. & 5 p.m. Eastern" value={state.schedule.weeklyEnabled}
          onChange={(value) => { if (!busy) void action('settings', { weeklyEnabled: String(value) }); }} />
        <div className="run__actions">
          <button type="button" className="btn" disabled={!state.connected || busy} onClick={() => void action('research')}><Icon name="refresh" />Run research now</button>
        </div>
      </section>
    </Panel>
  );
}

/**
 * How concentrated the account is and how far it moves with the market: the largest security, sector and
 * bet against the lines worth a second look (10% for a security, 25% for a sector or a bet), and the
 * holdings sorted by how sensitive they have been to the market.
 */
export function Concentration({ analytics }: { analytics: InvestmentPortfolioAnalytics | undefined }) {
  if (!analytics) {
    return <Panel title="Concentration"><p className="empty">Refresh positions.</p></Panel>;
  }
  const a = analytics;
  const beta = a.accountBeta ?? a.coveredHoldingsBeta;
  const bands = betaBands(a);
  return (
    <Panel title="Concentration" detail={`as of ${stamp(a.asOf)}`}>
      <div className="conc">
        {a.largestHolding && <Share label="Largest security" name={a.largestHolding.symbol} weight={a.largestHolding.weight} line={0.1} />}
        <Share label="Five largest securities" name="" weight={a.topFiveWeight} />
        {a.largestSector && <Share label="Largest sector" name={a.largestSector.label} weight={a.largestSector.weight} line={0.25} />}
        {a.largestBet && <Share label="Largest bet" name={a.largestBet.label} weight={a.largestBet.weight} line={0.25} />}
      </div>
      <p className="tiny muted">Weights use {money(a.denominator)} in {a.basis === 'account' ? 'broker account value' : 'priced holdings plus cash'}.</p>

      <div className="sens">
        <div className="sens__head">
          <span className="figure sens__figure num">{beta != null ? beta2(beta) : 'none'}</span>
          <span className="small muted">
            {a.accountBeta != null ? 'account beta' : a.coveredHoldingsBeta != null ? 'beta of the covered holdings, not the whole account' : 'no beta: not enough verified price history'}; {share(a.betaCoverage, 1)} of the allocation covered, against {a.benchmark}
          </span>
        </div>
        <div className="sens__bar" aria-hidden="true">
          {bands.map((b) => <span key={b.id} style={{ flex: `${b.weight} 0 0`, background: BANDS[b.id]?.tone ?? 'var(--fill-2)' }} title={`${BANDS[b.id]?.label ?? b.label}: ${share(b.weight, 1)}`} />)}
        </div>
        <ul className="sens__list">
          {bands.filter((b) => BANDS[b.id]).map((b) => (
            <li key={b.id}>
              <span className="row__dot" style={{ background: BANDS[b.id].tone }} />
              <span className="sens__name">
                <span>{BANDS[b.id].label}</span>
                <span className="tiny muted truncate">{b.symbols.join(', ')}</span>
              </span>
              <span className="num">{share(b.weight, 1)}</span>
            </li>
          ))}
        </ul>
      </div>
      {a.warnings.map((w) => <p key={w} className="small warn">{w}</p>)}
      <p className="tiny muted">Source: {a.source}.</p>
    </Panel>
  );
}

/** A share of the allocation as a bar on a 0 to 50% lane, with the line worth a second look marked on it. */
function Share({ label, name, weight, line }: { label: string; name: string; weight: number; line?: number }) {
  const over = line != null && weight > line;
  return (
    <div className={cx('conc__row', over && 'conc__row--over')}>
      <span className="conc__what">
        <span className="label">{label}</span>
        <span className="truncate">{name}</span>
      </span>
      <span className="conc__n figure num">{share(weight, 1)}</span>
      <span className="conc__lane" aria-hidden="true">
        <span className="conc__fill" style={{ transform: `scaleX(${Math.min(1, weight / 0.5)})` }} />
        {line != null && <span className="conc__line" style={{ left: `${(line / 0.5) * 100}%` }} />}
      </span>
      {over && <span className="conc__flag tiny warn"><Icon name="warning" fill /> {name} exceeds {share(line)} of the allocation.</span>}
    </div>
  );
}

/** Where SPYG's holdings come from, and how much of the fund they account for. */
export function LookThrough({ book }: { book: Book }) {
  const fund = book.fund;
  if (!fund) return null;
  return (
    <Panel title={`${fund.symbol}, looked through`} detail={fund.asOf ? `State Street holdings of ${day(fund.asOf)}` : undefined}>
      {fund.status === 'unavailable' ? (
        <p className="warn">{fund.symbol}'s allocation is unmapped. Refresh positions to retry its holdings download.</p>
      ) : (
        <>
          <dl className="look">
            <div><dt className="label">Fund entries</dt><dd className="figure num">{fund.holdingCount}</dd></div>
            <div><dt className="label">Of the fund disclosed</dt><dd className="figure num">{share(fund.holdingsCoverage, 2)}</dd></div>
            <div><dt className="label">Of your allocation</dt><dd className="figure num">{share(fund.fundWeight, 1)}</dd></div>
          </dl>
          {fund.status === 'cached' && <p className="small warn">Using cached issuer holdings.</p>}
        </>
      )}
      {fund.source && <div><a className="small" href={fund.source} target="_blank" rel="noreferrer noopener">State Street full holdings</a></div>}
    </Panel>
  );
}

/** Orders that went past the preview: what was asked for and what became of it. */
export function Orders({ tickets, onOpen }: { tickets: InvestmentTicket[]; onOpen: (ticket: InvestmentTicket) => void }) {
  const placed = tickets.filter((t) => t.status !== 'preview');
  return (
    <Panel title="Recent order activity" detail={placed.length ? plural(placed.length, 'order') : undefined}>
      {placed.length === 0
        ? <p className="empty">No orders yet.</p>
        : <div className="receipts" style={{ '--n': placed.length } as CSSProperties}>{placed.map((t) => <OrderReceipt key={t.id} ticket={t} onOpen={() => onOpen(t)} />)}</div>}
    </Panel>
  );
}
