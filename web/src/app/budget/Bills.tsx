import { motion } from '@ledger/motion';
import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { Cadence, LocalDate, Recurrence, Recurring, type FlowKind, type LedgerData, type Occurrence } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { Actions, CategoryChoice, Choice, ConfirmButton, DateInput, Dialog, Field, Fields, MoneyInput, TextInput, Toggle } from '../../ui/forms.tsx';
import { cx, Icon, Panel, Segmented } from '../../ui/kit.tsx';
import { monthName, relativeDate, shortDate } from '../month.ts';

const pct = (v: number) => `${(Math.min(1, Math.max(0, v)) * 100).toFixed(3)}%`;

/**
 * Bills and regular income: what's due this month laid along the month (each one stands on its day, as
 * tall as its amount; a paid one is solid), then the bills and the regular income themselves, each drawn
 * to scale by what it comes to in a month.
 */
export function Bills() {
  const data = useLedger((s) => s.data);
  const [editing, setEditing] = useState<Recurring | FlowKind | null>(null);
  const today = LocalDate.today(), month = today.monthKey;
  const due = useMemo(() => Recurrence.occurrences(data, month.first, month.last), [data, month.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const bills = data.recurring.filter((r) => r.kind === 'expense'), income = data.recurring.filter((r) => r.kind === 'income');
  const monthly = (list: Recurring[]) => list.reduce((n, r) => n + r.amount * Cadence.perMonth(r.cadence), 0);
  const most = Math.max(1, ...data.recurring.map((r) => r.amount * Cadence.perMonth(r.cadence)));

  return (
    <div className="band band--fill bills" style={{ '--cols': 'minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, 1fr)', '--min': '30rem' } as CSSProperties}>
      <DuePanel due={due} today={today} />
      <ListPanel title="Bills and subscriptions" kind="expense" list={bills} total={monthly(bills)} most={most} today={today} onEdit={setEditing}
        empty="No bills yet." />
      <ListPanel title="Regular income" kind="income" list={income} total={monthly(income)} most={most} today={today} onEdit={setEditing}
        empty="No regular income yet." />
      {editing && <RecurringEditor data={data} recurring={typeof editing === 'string' ? undefined : editing} kind={typeof editing === 'string' ? editing : editing.kind} onClose={() => setEditing(null)} />}
    </div>
  );
}

/** This month's occurrences, on the days they fall, and as a list to mark paid. */
function DuePanel({ due, today }: { due: Occurrence[]; today: LocalDate }) {
  const save = useLedger((s) => s.save);
  const [at, setAt] = useState<string | null>(null);
  const month = today.monthKey, days = month.dayCount;
  const tallest = Math.max(1, ...due.map((o) => o.recurring.amount));
  const unpaid = due.filter((o) => !o.paid && o.recurring.kind === 'expense').reduce((n, o) => n + o.recurring.amount, 0);
  return (
    <Panel title={`Due in ${monthName(month)}`} detail={due.length ? `${dollars(unpaid)} in bills still to pay` : undefined} scroll>
      {due.length === 0 ? (
        <p className="empty">Nothing is scheduled this month.</p>
      ) : (
        <>
          <div className="ruler" style={{ '--days': days } as CSSProperties} onPointerLeave={() => setAt(null)}>
            {due.map((o, i) => {
              // Several on one day share the day's width, side by side.
              const same = due.filter((x) => x.date.day === o.date.day), slot = same.indexOf(o);
              return (
              <span key={o.id} className={cx('ruler__due', o.recurring.kind === 'income' && 'ruler__due--in', o.paid && 'ruler__due--paid', at === o.id && 'ruler__due--at')}
                style={{ left: pct((o.date.day - 1 + slot / same.length) / days), width: pct(1 / days / same.length), '--h': o.recurring.amount / tallest, '--i': i } as CSSProperties}
                onPointerEnter={() => setAt(o.id)} title={`${o.recurring.name}, ${money(o.recurring.amount)}, ${shortDate(o.date)}`} />
              );
            })}
            <span className="ruler__today" style={{ left: pct((today.day - 0.5) / days) }}><span className="label">today</span></span>
            <span className="ruler__days label"><span>1</span><span>{Math.round(days / 2)}</span><span>{days}</span></span>
          </div>
          <div className="dues">
            {due.map((o) => {
              const r = o.recurring, incoming = r.kind === 'income';
              const overdue = !o.paid && o.date.isBefore(today);
              return (
                <div key={o.id} className={cx('due', at === o.id && 'due--at')} onPointerEnter={() => setAt(o.id)} onPointerLeave={() => setAt(null)}>
                  <span className="due__name">
                    <span className="truncate">{r.name}</span>
                    <span className={cx('tiny', overdue ? 'neg' : 'muted')}>{overdue ? `Overdue since ${relativeDate(o.date, today)}` : relativeDate(o.date, today)}{r.autopay ? ', autopay' : ''}</span>
                  </span>
                  <span className={cx('num', incoming && 'pos')}>{incoming ? '+' : ''}{money(r.amount)}</span>
                  <button type="button" className={cx('btn btn--small', !o.paid && 'btn--primary')} disabled={!!o.paid} onClick={() => save(Recurrence.payment(o, today))}>
                    <Icon name={o.paid ? 'check_circle' : 'radio_button_unchecked'} fill={!!o.paid} />
                    {o.paid ? (incoming ? 'Received' : 'Paid') : incoming ? 'Mark received' : 'Mark paid'}
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Panel>
  );
}

function ListPanel({ title, kind, list, total, most, today, empty, onEdit }: {
  title: string;
  kind: FlowKind;
  list: Recurring[];
  total: number;
  most: number;
  today: LocalDate;
  empty: string;
  onEdit: (target: Recurring | FlowKind) => void;
}) {
  const sorted = list.slice().sort((a, b) => b.amount * Cadence.perMonth(b.cadence) - a.amount * Cadence.perMonth(a.cadence));
  return (
    <Panel title={title} detail={list.length ? `${dollars(total)} a month, ${plural(list.length, kind === 'income' ? 'source' : 'bill')}` : undefined} scroll
      action={<button type="button" className="btn btn--small btn--primary" onClick={() => onEdit(kind)}><Icon name="add" />{kind === 'income' ? 'Add income' : 'Add a bill'}</button>}>
      {sorted.length === 0 && <p className="empty">{empty}</p>}
      <div className="recs">
        {sorted.map((r) => {
          const next = Recurrence.dates(r, today, today.adding({ months: 13 }))[0];
          const a = r.amount * Cadence.perMonth(r.cadence);
          return (
            <motion.button layout="position" key={r.id} type="button" className={cx('rec', kind === 'income' && 'rec--in')} onClick={() => onEdit(r)}>
              <span className="rec__line">
                <span className="rec__name">
                  <span className="truncate">{r.name}</span>
                  <span className="tiny muted truncate">{Cadence.label(r.cadence)}{next ? `, next ${relativeDate(next, today)}` : ', ended'}{r.autopay ? ', autopay' : ''}</span>
                </span>
                <span className="rec__amount num">{money(r.amount)}{r.cadence !== 'monthly' && <span className="tiny muted">{dollars(a)} a month</span>}</span>
              </span>
              <span className="rec__bar" aria-hidden="true"><span style={{ transform: `scaleX(${(a / most).toFixed(4)})` }} /></span>
            </motion.button>
          );
        })}
      </div>
    </Panel>
  );
}

/** A bill or a regular income: what it's called, how much, how often, when it's next due and when it ends. */
export function RecurringEditor({ data, recurring, kind: initial, onClose }: { data: LedgerData; recurring?: Recurring; kind: FlowKind; onClose: () => void }) {
  const { save, remove } = useLedger.getState();
  const [kind, setKind] = useState<FlowKind>(initial);
  const [name, setName] = useState(recurring?.name ?? '');
  const [amount, setAmount] = useState<number | undefined>(recurring?.amount);
  const [cadence, setCadence] = useState<Cadence>(recurring?.cadence ?? 'monthly');
  const [anchor, setAnchor] = useState<LocalDate | undefined>(recurring?.anchor ?? LocalDate.today());
  const [endDate, setEndDate] = useState<LocalDate | undefined>(recurring?.endDate);
  const [autopay, setAutopay] = useState(recurring?.autopay ?? false);
  const [categoryId, setCategoryId] = useState<string | undefined>(recurring?.categoryId);
  const ends = endDate !== undefined && anchor !== undefined && endDate.isBefore(anchor);
  const valid = name.trim() !== '' && amount !== undefined && amount > 0 && anchor !== undefined && !ends;

  const submit = () => {
    if (!valid || amount === undefined || !anchor) return;
    const fields = { name: name.trim(), amount, kind, cadence, anchor, endDate, autopay, categoryId: kind === 'income' ? undefined : categoryId };
    save(recurring ? recurring.copy(fields) : new Recurring(fields));
    onClose();
  };

  return (
    <Dialog open onClose={onClose} wide title={recurring ? `Edit ${recurring.name}` : kind === 'income' ? 'New regular income' : 'New bill'}
      footer={<Actions onCancel={onClose} onSave={submit} saveLabel={recurring ? 'Save changes' : kind === 'income' ? 'Add income' : 'Add bill'} disabled={!valid}
        danger={recurring && <ConfirmButton label="Delete" confirm="Delete it for good?" onConfirm={() => { remove(recurring); onClose(); }} />} />}>
      <div><Segmented label="Bill or income" value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Bill' }, { value: 'income', label: 'Income' }]} /></div>
      <Fields>
        <Field label="Name"><TextInput value={name} onChange={setName} placeholder={kind === 'income' ? 'Paycheck' : 'Rent'} autoFocus={!recurring} /></Field>
        <Field label="Amount" hint={amount !== undefined && amount <= 0 ? 'Enter an amount above zero.' : undefined}><MoneyInput value={amount} onChange={setAmount} /></Field>
        <Field label="Repeats"><Choice value={cadence} onChange={setCadence} options={Cadence.allCases.map((c) => ({ value: c, label: Cadence.label(c) }))} /></Field>
        <Field label="Next due"><DateInput value={anchor} onChange={setAnchor} /></Field>
        <Field label="Ends" hint={ends ? 'The end is before the next due date.' : undefined}><DateInput value={endDate} onChange={setEndDate} /></Field>
        {kind === 'expense' && (
          <Field label="Category">
            <CategoryChoice data={data} value={categoryId} onChange={setCategoryId} roles={['spending']} groups none="None" />
          </Field>
        )}
        <Field label="Autopay" span={2}><Toggle value={autopay} onChange={setAutopay} label="Paid automatically" /></Field>
      </Fields>
    </Dialog>
  );
}
