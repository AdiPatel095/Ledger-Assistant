import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { RecurringEditor } from '../../app/budget/Bills.tsx';
import type { BudgetModel } from '../../app/budget/table.ts';
import { monthName, relativeDate, shortDate } from '../../app/month.ts';
import { Cadence, Recurrence, type FlowKind, type Occurrence, type Recurring } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Spans, Tape, useKeys, useScene, Values, type Piece, type Span } from '../kit.tsx';
import { billsModel, type BillRow } from './model.ts';

/** A month's occurrences end to end in date order: what's paid is solid, what's still due is hatched. */
function lay(list: Occurrence[], color: (o: Occurrence) => string, hot: string | null): { pieces: Piece[]; spans: Span[]; total: number; done: number } {
  const pieces: Piece[] = [], spans: Span[] = [];
  let at = 0, done = 0;
  for (const o of list) {
    const from = at;
    at += o.recurring.amount;
    if (o.paid) done += o.recurring.amount;
    pieces.push({ id: o.id, amount: o.recurring.amount, color: color(o), label: o.recurring.name, kind: o.paid ? 'solid' : 'hatch', off: hot != null && hot !== o.recurring.id });
    const day = spans[spans.length - 1];
    if (day && day.id === String(o.date.day)) day.to = at;
    else spans.push({ id: String(o.date.day), from, to: at, label: String(o.date.day) });
  }
  return { pieces, spans, total: at, done };
}

/**
 * Bills and regular income. The channel is this month on one scale: the bills end to end in the order they
 * fall due, their days named along the top, and the regular income under them. What's paid is solid, what's
 * still to come is hatched; the notch is where today falls. Under it, every bill and every income with what
 * it comes to in a month; an occurrence is marked paid from its row.
 */
export function BillsScene({ model }: { model: BudgetModel }) {
  const data = useLedger((s) => s.data);
  const save = useLedger((s) => s.save);
  const { on } = useScene();
  const [editing, setEditing] = useState<Recurring | FlowKind | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const today = model.today, month = today.monthKey;
  const b = useMemo(() => billsModel(data, today), [data, today]);
  const colors = useMemo(() => new Map([...b.bills, ...b.income].map((r) => [r.r.id, r.color])), [b]);
  const color = (o: Occurrence) => colors.get(o.recurring.id) ?? 'var(--accent)';
  const out = useMemo(() => lay(b.out, color, hot), [b, hot]); // eslint-disable-line react-hooks/exhaustive-deps
  const came = useMemo(() => lay(b.in, color, hot), [b, hot]); // eslint-disable-line react-hooks/exhaustive-deps
  const scale = Math.max(1, out.total, came.total) * 1.04;
  const most = Math.max(1, ...[...b.bills, ...b.income].map((r) => Math.max(r.monthly, r.due.reduce((n, o) => n + o.recurring.amount, 0)))) * 1.04;
  // Where today falls on each line: what was due up to and including today.
  const dueBy = (list: Occurrence[]) => list.filter((o) => !o.date.isAfter(today)).reduce((n, o) => n + o.recurring.amount, 0);
  const read = at ? [...b.out, ...b.in].find((o) => o.id === at) : undefined;
  const pick = (id: string) => { const o = [...b.out, ...b.in].find((x) => x.id === id); if (o) setEditing(o.recurring); };
  const point = (id: string | null) => {
    setAt(id);
    setHot(id ? id.slice(0, id.lastIndexOf('@')) : null);
  };

  useKeys({ n: () => setEditing('expense'), N: () => setEditing('expense'), i: () => setEditing('income'), I: () => setEditing('income') }, on);

  const empty = data.recurring.length === 0;
  return (
    <Scene id="bills" name="Bills and income" className="lt-bb" figure={empty ? '–' : <Rolling value={b.unpaid} format={dollars} />}
      caption={empty ? 'No bills or regular income yet.' : b.out.length === 0 ? `Nothing is due in ${monthName(month)}.` : b.unpaid < 0.5 ? `Every bill in ${monthName(month)} is paid.` : `in bills still to pay in ${monthName(month)}`}
      aside={(
        <>
          <div className="lt-facts">
            <Fact label={plural(b.bills.length, 'bill')}><strong>{dollars(b.billsMonthly)}</strong> a month</Fact>
            <Fact label="Regular income"><strong>{dollars(b.incomeMonthly)}</strong> a month</Fact>
          </div>
          <button type="button" className="btn btn--small btn--primary" onClick={() => setEditing('expense')} aria-keyshortcuts="N"><Icon name="add" />Add a bill<Key>N</Key></button>
          <button type="button" className="btn btn--small" onClick={() => setEditing('income')} aria-keyshortcuts="I"><Icon name="add" />Add income<Key>I</Key></button>
        </>
      )}>
      {(
        <Channel className="lt-bb-channel">
          <Gutter title="Bills" label={`due in ${monthName(month)}`} />
          <Line>
            <Spans scale={scale} spans={out.spans} />
            <Tape className="lt-bg-tape" scale={scale} pieces={out.pieces} due={dueBy(b.out)} labels="name" onHot={point} onPick={pick} style={{ '--tape-h': '4.25rem' } as CSSProperties} />
          </Line>
          <Values figure={dollars(out.total)} note={`${dollars(out.done)} paid`} />

          <Gutter title="Income" label={`expected in ${monthName(month)}`} />
          <Line>
            <Tape className="lt-bg-tape" scale={scale} pieces={came.pieces} due={dueBy(b.in)} labels="name" onHot={point} onPick={pick} style={{ '--tape-h': '3.25rem' } as CSSProperties} />
            <Spans scale={scale} spans={came.spans} />
          </Line>
          <Values figure={dollars(came.total)} note={`${dollars(came.done)} received`} />

          <span />{out.total + came.total > 0.5 ? <Axis scale={scale} /> : <span />}<span />
          <span />
          <div className="lt-legend">
            <span><span className="lt-legend__solid" />Paid or received</span>
            <span><span className="lt-legend__hatch lt-hatch" style={{ '--c': 'var(--accent)' } as CSSProperties} />Still to come</span>
            <span><span className="lt-bb-today" />{shortDate(today)}</span>
          </div>
          <span />
        </Channel>
      )}

      <Ledger className="lt-bb-two">
        <section className="lt-bb-col" aria-label="Bills and subscriptions">
          <Row head name="Bills and subscriptions" values={<span>A month</span>}>{b.bills.length > 0 && <Axis scale={most} count={4} />}</Row>
          {b.bills.length === 0 && <p className="lt-bc-none small muted">No bills yet.</p>}
          {b.bills.map((r) => <BillLine key={r.r.id} row={r} most={most} hot={hot === r.r.id} onHot={(is) => setHot(is ? r.r.id : null)} onEdit={() => setEditing(r.r)} onPaid={(o) => save(Recurrence.payment(o, today))} today={today} />)}
        </section>
        <section className="lt-bb-col" aria-label="Regular income">
          <Row head name="Regular income" values={<span>A month</span>}>{b.income.length > 0 && <Axis scale={most} count={4} />}</Row>
          {b.income.length === 0 && <p className="lt-bc-none small muted">No regular income yet.</p>}
          {b.income.map((r) => <BillLine key={r.r.id} row={r} most={most} hot={hot === r.r.id} onHot={(is) => setHot(is ? r.r.id : null)} onEdit={() => setEditing(r.r)} onPaid={(o) => save(Recurrence.payment(o, today))} today={today} />)}
        </section>
      </Ledger>

      {editing && <RecurringEditor data={data} recurring={typeof editing === 'string' ? undefined : editing} kind={typeof editing === 'string' ? editing : editing.kind} onClose={() => setEditing(null)} />}

      <Readout show={on && !!read && !editing}>
        {read && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': color(read) } as CSSProperties} /><strong>{read.recurring.name}</strong><span className="num">{money(read.recurring.amount)}</span></span>
            <span className="tiny">
              {read.paid ? (read.recurring.kind === 'income' ? 'Received' : 'Paid') : read.date.isBefore(today) ? 'Overdue since' : 'Due'} {shortDate(read.paid ? read.paid.date : read.date)}{read.recurring.autopay ? ', autopay' : ''}
            </span>
          </>
        )}
      </Readout>
    </Scene>
  );
}

/** One bill or one regular income: this month's occurrences to scale, under the mark of what it comes to in an average month. */
function BillLine({ row, most, hot, onHot, onEdit, onPaid, today }: {
  row: BillRow;
  most: number;
  hot: boolean;
  onHot: (on: boolean) => void;
  onEdit: () => void;
  onPaid: (o: Occurrence) => void;
  today: BudgetModel['today'];
}) {
  const { r } = row;
  const incoming = r.kind === 'income';
  const open = row.due.find((o) => !o.paid);
  const overdue = !!open && open.date.isBefore(today);
  return (
    <Row name={r.name} dot={row.color} onClick={onEdit} hot={hot} onHot={onHot} className="lt-bb-row"
      sub={<span className={cx(overdue && 'neg')}>{overdue ? `Overdue since ${relativeDate(open!.date, today)}` : `${Cadence.label(r.cadence)}${row.next ? `, next ${relativeDate(row.next, today)}` : ', ended'}`}{r.autopay ? ', autopay' : ''}</span>}
      values={(
        <>
          <span className="lt-bb-amount num"><strong>{dollars(row.monthly)}</strong>{r.cadence !== 'monthly' && <span className="tiny muted">{money(r.amount)} {Cadence.label(r.cadence).toLowerCase()}</span>}</span>
          {row.due.length > 0 && (
            <button type="button" className={cx('btn btn--small lt-bb-pay', open && 'btn--primary')} disabled={!open} onClick={() => open && onPaid(open)}>
              <Icon name={open ? 'radio_button_unchecked' : 'check_circle'} fill={!open} />
              {open ? (incoming ? 'Mark received' : 'Mark paid') : incoming ? 'Received' : 'Paid'}
            </button>
          )}
        </>
      )}>
      <Tape scale={most} limit={row.monthly} target style={{ '--tape-h': '1.625rem' } as CSSProperties}
        pieces={row.due.map((o) => ({ id: o.id, amount: o.recurring.amount, color: row.color, kind: o.paid ? 'solid' : 'hatch' }))} />
    </Row>
  );
}
