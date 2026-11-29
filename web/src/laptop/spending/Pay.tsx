import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { catColor, monthName, monthTitle, shortDate } from '../../app/month.ts';
import type { PaycheckCheck } from '../../core/index.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Rolling } from '../../ui/kit.tsx';
import { Axis, Callout, Channel, Fact, Gutter, Ledger, Line, Readout, Row, Scene, Tape, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';
import { payModel, stepped } from './model.ts';
import { Steps } from './Month.tsx';
import type { Shared } from './Spending.tsx';

/**
 * The pay the month was meant to run on. In the channel, what came in (each deposit a piece, hatching on to
 * what the plan expected) over what went out, on one scale, so what's left of the pay is the difference in
 * their lengths. Under it the paycheck check for every month of the year: what reached the bank and what's
 * paid straight from pay against the mark of what was expected. A month's row puts it in view.
 */
export function PayScene({ s }: { s: Shared }) {
  const { m, current, edit } = s;
  const { on } = useScene();
  const [hot, setHot] = useState<string | null>(null);
  const [row, setRow] = useState<string | null>(null);
  const thisMonth = m.today.monthKey;
  const running = m.month.equals(thisMonth);
  const name = monthName(m.month);
  const p = useMemo(() => payModel(m, current), [m, current]);

  const expected = m.expectedIncome, earned = m.earned, spent = m.summary.spent;
  const left = expected - spent;
  const waiting = expected - earned;
  const scale = Math.max(1, expected, earned, spent) * 1.05;
  const came = useMemo<Piece[]>(() => p.deposits.map((d) => ({
    id: d.t.id, amount: d.amount, label: shortDate(d.t.date), color: d.paycheck ? 'var(--accent)' : 'color-mix(in oklch, var(--accent) 52%, transparent)',
  })), [p.deposits]);
  const went = useMemo<Piece[]>(() => {
    const groups = m.rows.filter((r) => r.spent > 0.005).map((r) => ({ id: r.id, amount: r.spent, color: catColor(r.category.color), label: r.category.name }));
    const rest = spent - groups.reduce((n, g) => n + g.amount, 0);
    return rest > 0.5 ? [...groups, { id: 'rest', amount: rest, color: 'var(--ink-3)', label: 'No category' }] : groups;
  }, [m.rows, spent]);

  const deposit = hot ? p.deposits.find((d) => d.t.id === hot) : undefined;
  const group = hot ? went.find((g) => g.id === hot) : undefined;
  const check = row ? p.checks.find((c) => c.month.key === row) : undefined;
  const columns = 3 + (p.fixedNames.length ? 1 : 0) + (p.hasPretax ? 1 : 0);
  const fixedTitle = p.fixedNames.length === 1 ? p.fixedNames[0] : 'Paid from pay';

  useKeys({
    '[': () => s.show(stepped(m.month, -1, thisMonth)),
    ']': () => { if (!running) s.show(stepped(m.month, 1, thisMonth)); },
  }, on);

  return (
    <Scene id="pay" name="Pay" className={`lt-sp-pay lt-sp-pay--${columns}`} tone={!deposit && !check && earned > 0.5 ? 'pos' : undefined}
      figure={<Rolling value={deposit ? deposit.amount : check ? check.deposited : earned} format={dollars} />}
      caption={deposit ? `${deposit.t.payee || 'Deposit'}, ${shortDate(deposit.t.date)}`
        : check ? `reached the bank in ${monthName(check.month)}, of ${dollars(check.expected)} expected`
        : `arrived in ${name}${running ? ' so far' : ''}, of ${dollars(expected)} expected`}
      aside={(
        <div className="lt-facts">
          <Fact label="Expected to arrive"><strong>{dollars(expected)}</strong></Fact>
          {waiting > 0.5 && <Fact label={running ? 'Still expected' : "Didn't arrive"} tone={running ? undefined : 'warn'}><strong>{dollars(waiting)}</strong></Fact>}
          <Fact label="Left after spending" tone={left < 0 ? 'neg' : undefined}><strong>{dollars(left)}</strong></Fact>
          {p.total && <Fact label={m.month.year === thisMonth.year ? 'Unaccounted, to date' : `Unaccounted, ${m.month.year}`} tone={p.total.unaccounted > 50 ? 'warn' : p.total.unaccounted < -50 ? 'pos' : undefined}><strong>{dollars(Math.abs(p.total.unaccounted))}</strong>{p.total.unaccounted < -0.5 ? ' more' : ''}</Fact>}
        </div>
      )}>
      <Channel>
        <Gutter title="Came in" label={`${monthTitle(m.month)}${running ? ', so far' : ''}`}><Steps s={s} /></Gutter>
        <Line>
          <Tape scale={scale} pieces={came} ahead={running ? expected : undefined} limit={expected} target labels hot={hot} onHot={setHot}
            onPick={(id) => { const d = p.deposits.find((x) => x.t.id === id); if (d) edit({ transaction: d.t }); }}
            style={{ '--tape-h': '5rem' } as CSSProperties}>
            {waiting > 0.5 && waiting / scale > 0.16 && (
              <Callout scale={scale} from={earned} to={expected} tone={running ? undefined : 'neg'}>{dollars(waiting)} {running ? 'still expected' : "didn't arrive"}</Callout>
            )}
          </Tape>
        </Line>
        <Values figure={dollars(earned)} note={`of ${dollars(expected)}`} tone={earned > 0.5 ? 'pos' : undefined} />

        <Gutter title="Went out" label="by budget group" />
        <Line>
          <Tape scale={scale} pieces={went} limit={expected} labels="name" hot={hot} onHot={setHot} style={{ '--tape-h': '2.75rem' } as CSSProperties} />
          <Axis scale={scale} />
        </Line>
        <Values figure={dollars(spent)} note={`${dollars(Math.abs(left))} ${left < 0 ? 'more than the pay' : 'left of the pay'}`} tone={left < 0 ? 'neg' : undefined} />
      </Channel>

      <Ledger spread className="lt-sp-chk">
        {p.total ? (
          <>
            <Row head name="Paycheck check" values={<Cols columns={columns}><span>Expected</span><span>Reached the bank</span>{p.fixedNames.length > 0 && <span className="truncate">{fixedTitle}</span>}{p.hasPretax && <span>401k and HSA</span>}<span>Unaccounted</span></Cols>}>
              <Axis scale={p.widest * 1.04} />
            </Row>
            {p.checks.map((c) => (
              <CheckRow key={c.month.key} c={c} label={monthName(c.month)} scale={p.widest * 1.04} columns={columns} fixed={p.fixedNames.length > 0} pretax={p.hasPretax}
                running={c.month.equals(thisMonth)} on={c.month.equals(m.month)} hot={row === c.month.key} onHot={(is) => setRow(is ? c.month.key : null)} onClick={() => s.show(c.month)} />
            ))}
            <CheckRow c={p.total} label={m.month.year === thisMonth.year ? 'To date' : String(m.month.year)} columns={columns} fixed={p.fixedNames.length > 0} pretax={p.hasPretax} sum />
          </>
        ) : (
          <p className="empty lt-sp-none">
            No income has a bank deposit name.
            <button type="button" className="btn btn--small" onClick={() => visit('income')}>Open Income</button>
          </p>
        )}
      </Ledger>

      <Readout show={on && (!!deposit || !!group)}>
        {deposit ? (
          <>
            <span className="lt-readout__line"><strong className="truncate">{deposit.t.payee || 'Deposit'}</strong><span className="num">{money(deposit.amount)}</span></span>
            <span className="tiny">{shortDate(deposit.t.date)}{deposit.paycheck ? ', a paycheck' : ''}</span>
          </>
        ) : group ? (
          <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': group.color } as CSSProperties} /><strong>{group.label}</strong><span className="num">{dollars(group.amount)}</span></span>
        ) : null}
      </Readout>
    </Scene>
  );
}

/** The figure columns of the paycheck check, the same in its titles and in every row. */
function Cols({ columns, children }: { columns: number; children: React.ReactNode }) {
  return <span className="lt-sp-cols" style={{ '--n': columns } as CSSProperties}>{children}</span>;
}

/** One month of the paycheck check: what reached the bank and what's paid from pay, against what was expected. */
function CheckRow({ c, label, scale, columns, fixed, pretax, running, on, hot, sum, onHot, onClick }: {
  c: PaycheckCheck;
  label: string;
  /** The amount at the end of the row's tape; the total row has none. */
  scale?: number;
  columns: number;
  fixed: boolean;
  pretax: boolean;
  /** The month in progress: what hasn't arrived may still. */
  running?: boolean;
  on?: boolean;
  hot?: boolean;
  sum?: boolean;
  onHot?: (on: boolean) => void;
  onClick?: () => void;
}) {
  const paid = c.paidFromPayTotal, gap = c.unaccounted;
  const off = Math.abs(gap) > 50;
  const pieces: Piece[] = [
    { id: 'in', amount: c.deposited, color: 'var(--accent)' },
    { id: 'fixed', amount: paid, color: 'var(--c9)' },
  ].filter((x) => x.amount > 0.5);
  return (
    <Row name={label} onClick={onClick} pressed={on} hot={hot} onHot={onHot} className={cx(sum && 'lt-sp-chk__sum')}
      values={(
        <Cols columns={columns}>
          <span>{dollars(c.expected)}</span>
          <span>{dollars(c.deposited)}</span>
          {fixed && <span>{paid > 0.5 ? dollars(paid) : ''}</span>}
          {pretax && <span className="muted">{c.pretax > 0.5 ? dollars(c.pretax) : ''}</span>}
          <strong className={cx(gap > 50 && !running && 'warn', gap < -50 && 'pos')}>{gap < -0.5 ? `${dollars(-gap)} more` : running && off ? `${dollars(gap)} to come` : dollars(gap)}</strong>
        </Cols>
      )}>
      {scale != null && (
        <Tape scale={scale} pieces={pieces} limit={c.expected} target ahead={running && gap > 0.5 ? c.expected : undefined}
          style={{ '--tape-h': '1.5rem' } as CSSProperties} />
      )}
    </Row>
  );
}
