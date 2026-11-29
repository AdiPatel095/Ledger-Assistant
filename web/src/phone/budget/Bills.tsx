import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from '@ledger/view';
import { RecurringEditor } from '../../app/budget/Bills.tsx';
import { monthName, relativeDate, shortDate } from '../../app/month.ts';
import { Cadence, LocalDate, Recurrence, type FlowKind, type Occurrence, type Recurring } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { useScrub } from '../gestures.ts';
import { Deck, Fact, Facts, Head, SwipeRow } from '../kit.tsx';

const pct = (v: number) => `${(Math.min(1, Math.max(0, v)) * 100).toFixed(3)}%`;
const perMonth = (r: Recurring) => r.amount * Cadence.perMonth(r.cadence);

/**
 * Bills and regular income in the hand. The month is a strip of days: everything due stands on its day, as
 * tall as its amount, solid once it's paid. The thumb reads along it (the head names what it's on); a row
 * of the list under it is swiped to the right to mark it paid, and then joins the paid ones. Then the bills
 * and the regular income themselves, to scale by what each comes to in a month; pressing one opens the
 * shared editor.
 */
export function Bills({ screens }: { screens: ReactNode }) {
  const data = useLedger((s) => s.data);
  const save = useLedger((s) => s.save);
  const remove = useLedger((s) => s.remove);
  const { undo } = useFrame();
  const [editing, setEditing] = useState<Recurring | FlowKind | null>(null);
  const [read, setRead] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  const today = LocalDate.today(), month = today.monthKey, days = month.dayCount;
  const due = useMemo(() => Recurrence.occurrences(data, month.first, month.last), [data, month.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const bills = data.recurring.filter((r) => r.kind === 'expense'), income = data.recurring.filter((r) => r.kind === 'income');
  const monthly = (list: Recurring[]) => list.reduce((n, r) => n + perMonth(r), 0);
  const most = Math.max(1, ...data.recurring.map(perMonth));
  const tallest = Math.max(1, ...due.map((o) => o.recurring.amount));
  const open = due.filter((o) => !o.paid), paid = due.filter((o) => o.paid);
  const unpaid = open.filter((o) => o.recurring.kind === 'expense').reduce((n, o) => n + o.recurring.amount, 0);
  const reading = read ? due.find((o) => o.id === read) : undefined;

  // Several on one day share the day's width, side by side.
  const marks = due.map((o) => {
    const same = due.filter((x) => x.date.day === o.date.day), slot = same.indexOf(o);
    return { o, left: (o.date.day - 1 + slot / same.length) / days, width: 1 / days / same.length };
  });
  const scrub = useScrub({
    onRead: ({ fx }) => {
      let best: string | null = null, gap = Infinity;
      for (const m of marks) {
        const d = Math.abs(m.left + m.width / 2 - fx);
        if (d < gap) { gap = d; best = m.o.id; }
      }
      if (best === last.current) return;
      last.current = best;
      setRead(best);
    },
    onEnd: () => {
      last.current = null;
      setRead(null);
    },
  });
  // Marking one paid adds its transaction; the frame's undo bar takes it out again.
  const pay = (o: Occurrence) => {
    const payment = Recurrence.payment(o, today);
    save(payment);
    undo(`${o.recurring.name} marked ${o.recurring.kind === 'income' ? 'received' : 'paid'}`, () => remove(payment));
  };
  const state = (o: Occurrence) => (o.paid ? (o.recurring.kind === 'income' ? 'received' : 'paid') : o.date.isBefore(today) ? 'overdue' : o.recurring.autopay ? 'autopay' : 'due');

  return (
    <>
      <section className="ph-bills stage" aria-label={`Due in ${monthName(month)}`}>
        <Head steady title="Bills" detail={monthName(month)}
          figure={{ value: reading ? reading.recurring.amount : unpaid, format: dollars, word: 'to pay', tone: reading?.recurring.kind === 'income' ? 'pos' : undefined }}
          caption={reading ? `${reading.recurring.name}, ${reading.paid ? '' : 'due '}${shortDate(reading.date)}` : due.length ? `in bills still to pay in ${monthName(month)}` : `scheduled in ${monthName(month)}`}
          note={reading ? state(reading) : ''}>
          <Facts>
            <Fact label="Bills a month" value={dollars(monthly(bills))} sub={plural(bills.length, 'bill')} />
            <Fact label="Income a month" value={dollars(monthly(income))} sub={plural(income.length, 'source')} tone={income.length ? 'pos' : undefined} />
            <Fact label="Settled" value={`${paid.length} of ${due.length}`} sub={monthName(month)} />
          </Facts>
        </Head>
        {screens}
        <div className="ph-ruler" style={{ '--days': days } as CSSProperties}>
          <div className="ph-ruler__plot" {...scrub}>
            {marks.map((m, i) => (
              <span key={m.o.id} className={cx('ph-ruler__due', m.o.recurring.kind === 'income' && 'ph-ruler__due--in', m.o.paid && 'ph-ruler__due--paid', read === m.o.id && 'ph-ruler__due--at', !!read && read !== m.o.id && 'ph-ruler__due--dim')}
                style={{ left: pct(m.left), width: `calc(${pct(m.width)} - 1px)`, height: pct(Math.max(0.05, m.o.recurring.amount / tallest)), '--i': i } as CSSProperties} />
            ))}
            <span className="ph-ruler__today" style={{ left: pct((today.day - 0.5) / days) }} />
            {reading && (
              <span className="ph-ruler__cursor" style={{ left: pct((reading.date.day - 0.5) / days) }}>
                <span className={cx('ph-ruler__flag label', reading.date.day > days * 0.66 && 'ph-ruler__flag--left')}>{shortDate(reading.date)}</span>
              </span>
            )}
          </div>
          <div className="ph-ruler__days" aria-hidden="true">
            {Array.from({ length: days }, (_, i) => i + 1).map((d) => (
              <span key={d} className={cx('ph-ruler__day', d === today.day && 'ph-ruler__day--today')}>{d === today.day || (d % 7 === 1 && Math.abs(d - today.day) > 2) ? d : ''}</span>
            ))}
          </div>
        </div>
      </section>

      <Deck title={`Due in ${monthName(month)}`} detail={due.length ? `${dollars(unpaid)} to pay` : undefined}>
        {due.length === 0 ? <p className="ph-empty">Nothing is scheduled this month.</p> : (
          <div className="ph-dues">
            {open.map((o) => {
              const r = o.recurring, incoming = r.kind === 'income', overdue = o.date.isBefore(today);
              return (
                <SwipeRow key={o.id} label={incoming ? 'Received' : 'Paid'} onCommit={() => pay(o)}>
                  <div className="ph-due">
                    <span className="ph-due__text">
                      <span className="ph-due__line"><span className="truncate">{r.name}</span><span className={cx('num', incoming && 'pos')}>{incoming ? '+' : ''}{money(r.amount)}</span></span>
                      <span className={cx('small truncate', overdue ? 'neg' : 'muted')}>{overdue ? `Overdue since ${relativeDate(o.date, today)}` : relativeDate(o.date, today)}{r.autopay ? ', autopay' : ''}</span>
                    </span>
                    <button type="button" className="ph-iconbtn ph-iconbtn--primary" onClick={() => pay(o)} aria-label={`Mark ${r.name} ${incoming ? 'received' : 'paid'}`}><Icon name="check" /></button>
                  </div>
                </SwipeRow>
              );
            })}
            {paid.map((o) => {
              const r = o.recurring, incoming = r.kind === 'income';
              return (
                <div key={o.id} className="ph-due ph-due--paid">
                  <span className="ph-due__text">
                    <span className="ph-due__line"><span className="truncate">{r.name}</span><span className={cx('num', incoming && 'pos')}>{incoming ? '+' : ''}{money(r.amount)}</span></span>
                    <span className="small muted truncate">{incoming ? 'Received' : 'Paid'}, due {relativeDate(o.date, today)}</span>
                  </span>
                  <Icon name="check_circle" fill className="ph-due__done pos" />
                </div>
              );
            })}
          </div>
        )}
      </Deck>

      <List title="Bills and subscriptions" kind="expense" list={bills} total={monthly(bills)} most={most} today={today} onEdit={setEditing} empty="No bills yet." />
      <List title="Regular income" kind="income" list={income} total={monthly(income)} most={most} today={today} onEdit={setEditing} empty="No regular income yet." />
      {editing && <RecurringEditor data={data} recurring={typeof editing === 'string' ? undefined : editing} kind={typeof editing === 'string' ? editing : editing.kind} onClose={() => setEditing(null)} />}
    </>
  );
}

/** The bills, or the regular income: each to scale by what it comes to in a month. */
function List({ title, kind, list, total, most, today, empty, onEdit }: {
  title: string;
  kind: FlowKind;
  list: Recurring[];
  total: number;
  most: number;
  today: LocalDate;
  empty: string;
  onEdit: (target: Recurring | FlowKind) => void;
}) {
  const sorted = list.slice().sort((a, b) => perMonth(b) - perMonth(a));
  return (
    <Deck title={title} detail={list.length ? `${dollars(total)} a month` : undefined}
      action={<button type="button" className="ph-iconbtn ph-iconbtn--primary" onClick={() => onEdit(kind)} aria-label={kind === 'income' ? 'Add income' : 'Add a bill'}><Icon name="add" /></button>}>
      {sorted.length === 0 ? <p className="ph-empty">{empty}</p> : (
        <div className="ph-recs">
          {sorted.map((r) => {
            const next = Recurrence.dates(r, today, today.adding({ months: 13 }))[0];
            const a = perMonth(r);
            return (
              <button key={r.id} type="button" className={cx('ph-rec', kind === 'income' && 'ph-rec--in')} onClick={() => onEdit(r)}>
                <span className="ph-rec__line">
                  <span className="ph-rec__name">
                    <span className="truncate">{r.name}</span>
                    <span className="small muted truncate">{Cadence.label(r.cadence)}{next ? `, next ${relativeDate(next, today)}` : ', ended'}{r.autopay ? ', autopay' : ''}</span>
                  </span>
                  <span className="ph-rec__amount num">{money(r.amount)}{r.cadence !== 'monthly' && <span className="small muted">{dollars(a)} a month</span>}</span>
                </span>
                <span className="ph-rec__bar" aria-hidden="true"><span style={{ transform: `scaleX(${(a / most).toFixed(4)})` }} /></span>
              </button>
            );
          })}
        </div>
      )}
    </Deck>
  );
}
