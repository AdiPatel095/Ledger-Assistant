import { useMemo, useRef, useState, type CSSProperties } from '@ledger/view';
import { catColor, monthName, relativeDate, shortDate } from '../../app/month.ts';
import { Recurrence, type Occurrence } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Ruler, Scene, Tape, useEnter, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';
import { dueModel, stepped } from './model.ts';
import { Steps } from './Month.tsx';
import type { Shared } from './Spending.tsx';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(3)}%`;

/**
 * Bills and paydays of the month, in date order along two tapes on one scale: what's been paid is solid,
 * what's still due is hatched, and today stands as a tick between them, so hatching to the left of today is
 * what's overdue. Each row's piece sits under its place on its tape. Marking one paid makes it solid and
 * adds the transaction.
 */
export function UpcomingScene({ s }: { s: Shared }) {
  const { m, real, now } = s;
  const save = useLedger((x) => x.save);
  const { on } = useScene();
  const ledger = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<string | null>(null);
  /** The row the arrow keys are on. */
  const [at, setAt] = useState<string | null>(null);
  const today = now.today;
  const thisMonth = today.monthKey;
  const running = m.month.equals(thisMonth);
  const name = monthName(m.month);
  const d = useMemo(() => dueModel(real, m.month, today), [real, m.month.key, today]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where each one sits on its tape: bills on one, paydays on the other.
  const t = useMemo(() => {
    const from = new Map<string, number>();
    const bills: Piece[] = [], pay: Piece[] = [];
    let out = 0, into = 0, byToday = 0;
    for (const o of d.items) {
      const r = o.recurring, income = r.kind === 'income';
      const late = !o.paid && o.date.isBefore(today);
      const group = real.group(r.categoryId);
      const color = income ? 'var(--accent)' : late ? 'var(--flare)' : group ? catColor(group.color) : 'var(--c9)';
      from.set(o.id, income ? into : out);
      (income ? pay : bills).push({ id: o.id, amount: r.amount, color, label: r.name, kind: o.paid ? 'solid' : 'hatch' });
      if (income) into += r.amount;
      else {
        out += r.amount;
        if (!o.date.isAfter(today)) byToday = out;
      }
    }
    return { from, bills, pay, out, into, byToday, scale: Math.max(1, out, into) * 1.05 };
  }, [d.items, real, today]);

  const read = hot ? d.items.find((o) => o.id === hot) : undefined;
  const status = (o: Occurrence): { text: string; tone: 'neg' | 'warn' | 'muted' } => {
    const income = o.recurring.kind === 'income';
    if (o.paid) return { text: `${income ? 'Received' : 'Paid'} ${shortDate(o.paid.date)}`, tone: 'muted' };
    if (o.date.isBefore(today)) return income ? { text: `Expected ${relativeDate(o.date, today)}, not marked received`, tone: 'warn' } : { text: `Overdue since ${relativeDate(o.date, today)}`, tone: 'neg' };
    return { text: `${relativeDate(o.date, today)}${o.recurring.autopay ? ', on autopay' : ''}`, tone: 'muted' };
  };
  const pay = (o: Occurrence) => { if (!o.paid) save(Recurrence.payment(o, today)); };

  const step = (by: 1 | -1) => {
    if (!d.items.length) return;
    const i = at ? d.items.findIndex((o) => o.id === at) : -1;
    const start = d.items.findIndex((o) => !o.paid);
    const next = d.items[Math.max(0, Math.min(d.items.length - 1, i < 0 ? Math.max(0, start) : i + by))].id;
    setAt(next);
    ledger.current?.querySelector(`[data-o="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  useKeys({
    '[': () => s.show(stepped(m.month, -1, thisMonth)),
    ']': () => { if (!running) s.show(stepped(m.month, 1, thisMonth)); },
    ArrowDown: () => step(1),
    ArrowUp: () => step(-1),
    Escape: () => setAt(null),
  }, on);
  useEnter(() => {
    const o = at ? d.items.find((x) => x.id === at) : undefined;
    if (o) pay(o);
  }, on);

  const open = d.items.filter((o) => !o.paid).length;
  return (
    <Scene id="upcoming" name="Still to come" className="lt-sp-upcoming" tone={read ? undefined : d.late ? 'neg' : d.items.length && !open ? 'pos' : undefined}
      figure={<Rolling value={read ? read.recurring.amount : d.due} format={dollars} />}
      caption={read ? `${read.recurring.name}, ${status(read).text.toLowerCase()}`
        : d.none ? 'No bills or paydays yet'
        : !d.items.length ? `Nothing is due in ${name}`
        : !open ? `Everything due in ${name} is paid`
        : `still due in ${name}`}
      aside={!d.none && (
        <div className="lt-facts">
          {d.late > 0 && <Fact label="Overdue" tone="neg"><strong>{d.late}</strong> {d.late === 1 ? 'bill' : 'bills'}</Fact>}
          <Fact label="Paid so far"><strong>{dollars(d.paid)}</strong> of {dollars(t.out)}</Fact>
          {t.into > 0.5 && <Fact label="Still coming in" tone={d.coming > 0.5 ? 'pos' : undefined}><strong>{dollars(d.coming)}</strong> of {dollars(t.into)}</Fact>}
          <button type="button" className="btn btn--small" onClick={() => visit('budget', 'bills')}><Icon name="event_repeat" />Bills</button>
        </div>
      )}>
      {!d.none && <Channel className="lt-sp-due">
        <Gutter title="Bills" label={running ? `${name}, in date order` : `${name} ${m.month.year}`}><Steps s={s} /></Gutter>
        <Line>
          <Ruler scale={t.scale} side="above" ticks={running && t.out > 0.5 ? [{ at: t.byToday, label: shortDate(today), on: true }] : []} />
          <Tape scale={t.scale} pieces={t.bills} labels="name" hot={hot} onHot={setHot} onPick={(id) => setAt(id)} style={{ '--tape-h': '5rem' } as CSSProperties} />
        </Line>
        <Values figure={dollars(d.due)} note={`still due, of ${dollars(t.out)}`} tone={d.late ? 'neg' : undefined} />

        {t.pay.length > 0 && (
          <>
            <Gutter title="Paydays" label="expected" />
            <Line>
              <Tape scale={t.scale} pieces={t.pay} labels="name" hot={hot} onHot={setHot} onPick={(id) => setAt(id)} style={{ '--tape-h': '2.75rem' } as CSSProperties} />
            </Line>
            <Values figure={dollars(d.coming)} note={`still to come, of ${dollars(t.into)}`} />
          </>
        )}
        <span />
        <Line><Axis scale={t.scale} /></Line>
        <div className="lt-legend lt-sp-due__legend">
          <span><span className="lt-legend__solid" />Paid</span>
          <span><span className="lt-legend__hatch lt-hatch" />Due</span>
        </div>
      </Channel>}

      <Ledger className="lt-sp-due__rows">
        {d.none || !d.items.length ? (
          <p className="empty lt-sp-none">
            {d.none ? 'No bills or paydays yet.' : `Nothing is due in ${name}.`}
            <button type="button" className="btn btn--small" onClick={() => visit('budget', 'bills')}>Open Bills</button>
          </p>
        ) : (
          <div ref={ledger} className="lt-sp-spread" onPointerLeave={() => setHot(null)}>
            <Row head name="Bills and paydays" values={<span>Amount</span>} />
            {d.items.map((o, i) => {
              const r = o.recurring, income = r.kind === 'income';
              const st = status(o);
              const piece = (income ? t.pay : t.bills).find((p) => p.id === o.id);
              return (
                <div key={o.id} data-o={o.id} className="lt-sp-due__wrap">
                  <Row name={r.name} sub={<span className={st.tone}>{st.text}</span>} hot={hot === o.id} onHot={(is) => { if (is) setHot(o.id); }} pressed={at === o.id} dim={!!o.paid && hot !== o.id}
                    values={(
                      <span className="lt-sp-due__end">
                        <strong className={cx(income && 'pos')}>{income ? '+' : ''}{money(r.amount)}</strong>
                        <button type="button" className={cx('lt-sp-check', o.paid && 'lt-sp-check--done', at === o.id && !o.paid && 'lt-sp-check--at')} disabled={!!o.paid} onClick={() => pay(o)}
                          aria-label={o.paid ? (income ? 'Received' : 'Paid') : income ? `Mark ${r.name} received` : `Mark ${r.name} paid`}>
                          <Icon name={o.paid ? 'check_circle' : 'radio_button_unchecked'} fill={!!o.paid} />
                          {!o.paid && <span>{income ? 'Received' : 'Paid'}</span>}
                          {at === o.id && !o.paid && <Key>↵</Key>}
                        </button>
                      </span>
                    )}>
                    <span className="lt-sp-due__line" style={{ '--i': Math.min(i, 16) } as CSSProperties}>
                      {piece && (
                        <span className={cx('lt-sp-due__piece', !o.paid && 'lt-sp-due__piece--open lt-hatch')}
                          style={{ left: pct((t.from.get(o.id) ?? 0) / t.scale), width: pct(r.amount / t.scale), '--c': income ? 'var(--accent)' : piece.color, '--hatch': income ? 'var(--accent)' : piece.color } as CSSProperties} />
                      )}
                    </span>
                  </Row>
                </div>
              );
            })}
          </div>
        )}
      </Ledger>

      <Readout show={on && !!read}>
        {read && (
          <>
            <span className="lt-readout__line"><strong>{read.recurring.name}</strong><span className="num">{money(read.recurring.amount)}</span></span>
            <span className="tiny">{status(read).text}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
