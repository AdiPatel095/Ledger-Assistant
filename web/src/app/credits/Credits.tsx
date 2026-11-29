import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { CardCreditMath, LocalDate, ReviewQueue, type CardCreditEntry, type CardCreditUsage, type Transaction } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { Actions, CategoryChoice, Dialog, Field, TextInput } from '../../ui/forms.tsx';
import { Badge, columns, cx, Icon, Panel, Pill, Rolling, Row, RowsHead, Select } from '../../ui/kit.tsx';
import { shortDate } from '../month.ts';
import { useRoute } from '../router.ts';
import { benefitIcon, every, fullDate, periodLabel, rememberAccount, rememberedAccount, resetGroups, tracksOf, useToday, when, type Track } from './model.ts';
import { Year } from './Year.tsx';
import './credits.css.js';

const pct = (n: number): string => `${(n * 100).toFixed(3)}%`;

/**
 * Card credits: what each American Express Platinum benefit has paid back, and what is about to lapse
 * unused. The stage is the year as one track per benefit, soonest reset first, with the window still open
 * in each period running now; under it, the benefit you picked in full, the ones only the provider can
 * confirm, and the credits that aren't benefit allowances.
 */
export default function Credits() {
  const data = useLedger((s) => s.data);
  const go = useRoute((s) => s.go);
  const today = useToday();
  const [picked, setPicked] = useState(rememberedAccount);
  const [hot, setHot] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);

  const accounts = useMemo(() => CardCreditMath.platinumAccounts(data), [data]);
  const account = accounts.includes(picked) ? picked : accounts[0] ?? '';
  const dashboard = useMemo(() => CardCreditMath.dashboard(data, account, today), [data, account, today]);
  const tracks = useMemo(() => tracksOf(dashboard, today), [dashboard, today]);
  const groups = useMemo(() => resetGroups(tracks), [tracks]);
  const unused = groups.reduce((n, g) => n + g.total, 0);
  const most = Math.max(1, ...groups.map((g) => g.total));
  const manual = dashboard.usages.filter((u) => !u.benefit.automatic);

  // The benefit the page is about: the one picked, or the one with the most to lose soonest.
  const lead = tracks.find((t) => (t.left ?? 0) > 0.005) ?? tracks[0];
  const chosen = dashboard.usages.find((u) => u.id === selected) ?? lead?.usage;
  const shown = tracks.find((t) => t.usage.id === (hot ?? selected)) ?? lead;
  const choose = (name: string) => {
    setPicked(name);
    rememberAccount(name);
  };

  if (!account) {
    return (
      <div className="cc">
        <section className="cc-stage cc-stage--none stage" aria-label="Card credits">
          <div className="cc-aside">
            <h1 className="title cc-name">Card credits</h1>
            <p className="cc-blank title">No Platinum card yet</p>
            <div><button type="button" className="btn btn--primary" onClick={() => go('settings')}><Icon name="account_balance" />Open bank connections</button></div>
            <Terms />
          </div>
        </section>
      </div>
    );
  }

  const text = dollars(unused);
  return (
    <div className="cc">
      <section className="cc-stage stage" aria-label="American Express Platinum benefits across the year">
        <div className="cc-aside">
          <div className="cc-when">
            <h1 className="title cc-name">Card credits</h1>
            <span className="label">{today.year}</span>
          </div>
          {accounts.length > 1
            ? <Select label="Card account" value={account} onChange={choose} options={accounts.map((a) => ({ value: a, label: a }))} />
            : <p className="small muted cc-account">{account}</p>}
          <div className="cc-lead">
            <div className="display cc-figure" style={{ fontSize: `min(4.5rem, ${(100 / (text.length * 0.84)).toFixed(1)}cqi)` }}><Rolling value={unused} format={dollars} /></div>
            <p className="cc-caption">{unused > 0.005 ? 'unused in the periods running now' : 'Every tracked allowance is used for now'}</p>
          </div>
          <div className="cc-resets">
            {groups.map((g) => (
              <div key={g.resetsOn.toString()} className="cc-reset">
                <div className="cc-reset__line">
                  <span className={cx('label', g.daysLeft <= 31 && 'cc-reset__soon')}>Resets {shortDate(g.resetsOn)}, in <Rolling value={g.daysLeft} format={(n) => plural(Math.round(n), 'day')} /></span>
                  <span className="cc-reset__sum figure num">{money(g.total)}</span>
                </div>
                <div className="cc-split" style={{ width: pct(g.total / most) }}>
                  {g.tracks.map((t) => (
                    <button key={t.usage.id} type="button" className={cx('cc-split__seg', hot === t.usage.id && 'cc-split__seg--hot')} style={{ flexGrow: t.left, background: t.color }}
                      aria-label={`${t.usage.benefit.title}: ${money(t.left ?? 0)} unused`} title={`${t.usage.benefit.title}: ${money(t.left ?? 0)} unused`}
                      onPointerEnter={() => setHot(t.usage.id)} onPointerLeave={() => setHot(null)} onClick={() => setSelected(t.usage.id)} />
                  ))}
                </div>
                <span className="tiny muted cc-reset__names">{g.tracks.map((t) => t.usage.benefit.title).join(', ')}</span>
              </div>
            ))}
          </div>
          <dl className="cc-facts">
            <div className="cc-fact">
              <dt className="label">Credits posted in {today.year}</dt>
              <dd className="num"><strong>{money(dashboard.receivedThisYear)}</strong></dd>
            </div>
          </dl>
          <Terms />
        </div>
        <div className="cc-chart">
          <Year tracks={tracks} today={today} shown={shown} hot={tracks.some((t) => t.usage.id === hot) ? hot : null} onHot={setHot}
            selected={tracks.some((t) => t.usage.id === selected) ? selected : null} onSelect={setSelected} onEdit={setEditing} />
        </div>
      </section>

      <div className="band band--fill" style={{ '--cols': 'minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr)', '--min': '26rem' } as CSSProperties}>
        {chosen && <BenefitPanel usage={chosen} track={tracks.find((t) => t.usage.id === chosen.id)} today={today} onEdit={setEditing} />}
        <Panel title="Check with the provider" detail="not measured here" scroll>
          {manual.map((u) => {
            const total = u.entries.reduce((n, e) => n + e.amount, 0);
            const latest = u.entries[0];
            return (
              <button key={u.id} type="button" className={cx('cc-manual', chosen?.id === u.id && 'cc-manual--on')} aria-pressed={chosen?.id === u.id} onClick={() => setSelected(u.id)}
                onPointerEnter={() => setHot(u.id)} onPointerLeave={() => setHot(null)}>
                <Badge icon={benefitIcon(u.benefit)} solid size="2rem" tone="var(--ink-3)" />
                <span className="cc-manual__text">
                  <span className="cc-manual__title">{u.benefit.title}</span>
                  <span className="small muted">{u.benefit.detail}</span>
                  <span className="tiny warn">Usage and eligibility unverified</span>
                  {u.entries.length > 0 && latest && (
                    <span className="tiny num">{plural(u.entries.length, 'credit')} recorded, {money(total)} in all; the latest counted {fullDate(latest.benefitDate)}</span>
                  )}
                </span>
              </button>
            );
          })}
        </Panel>
        <OtherPanel unconfirmed={dashboard.unconfirmed} other={dashboard.otherCredits} unattributed={dashboard.unattributedCount} today={today} onEdit={setEditing} />
      </div>
      {editing && <CreditDialog transaction={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Terms() {
  const checked = LocalDate.parse(CardCreditMath.termsChecked);
  return (
    <p className="tiny muted cc-terms">
      <a href={CardCreditMath.termsURL} target="_blank" rel="noreferrer">Amex benefit terms</a>
      <span>U.S. consumer Platinum preset, checked {checked ? fullDate(checked) : CardCreditMath.termsChecked}.</span>
    </p>
  );
}

function entryRow(e: CardCreditEntry, today: LocalDate, onEdit: (t: Transaction) => void) {
  const back = e.amount < 0;
  return (
    <Row key={e.id} name={e.transaction.payee} onClick={() => onEdit(e.transaction)}
      detail={back ? 'A reversal' : e.usesPostingDate ? 'No purchase is linked to it' : undefined}
      values={[{ text: when(e.benefitDate, today) }, { text: when(e.transaction.date, today), tone: 'muted' }, { text: `${back ? '−' : '+'}${money(Math.abs(e.amount))}`, tone: back ? 'warn' : 'pos', strong: true }]} />
  );
}

/** One benefit in full: where its current period stands, and every credit recorded toward it. */
function BenefitPanel({ usage, track, today, onEdit }: { usage: CardCreditUsage; track: Track | undefined; today: LocalDate; onEdit: (t: Transaction) => void }) {
  const { benefit, period } = usage;
  const measured = benefit.automatic && !!period;
  const current = measured ? usage.currentEntries : [];
  const others = usage.entries.filter((e) => !measured || !period!.contains(e.benefitDate));
  const left = usage.remaining;
  return (
    <Panel title={benefit.title} detail={measured ? `${periodLabel(period!)}, ${money(period!.limit).replace(/\.00$/, '')} ${every(benefit.reset!)}` : 'no allowance measured here'} scroll>
      <div className="cc-detail" key={usage.id}>
        {measured && left !== undefined ? (
          <div className="cc-readout">
            <span className={cx('figure cc-readout__figure num', left < 0.005 && 'pos')}>{left < 0.005 ? 'All used' : `${money(left)} left`}</span>
            <span className="muted small num">
              {money(usage.used)} recorded of {money(period!.limit)}; resets {fullDate(period!.resetsOn)}{track && left >= 0.005 ? `, in ${plural(track.daysLeft, 'day')}` : ''}
            </span>
          </div>
        ) : <p className="warn small"><Icon name="help" /> Usage and eligibility unverified</p>}
        <p>{benefit.detail}</p>
        {usage.estimatedDates && <p className="small muted"><Icon name="event" /> Some dates in this period are the days the credits posted.</p>}
        {measured && usage.used > period!.limit + 0.005 && (
          <p className="small warn"><Icon name="warning" fill /> {usage.id === 'walmart' ? 'The recorded amount includes tax or exceeds the base allowance.' : 'The recorded amount exceeds the preset; check the dates and eligibility.'}</p>
        )}
        {measured && (
          <div className="rows" style={columns(3, '6.25rem')}>
            <RowsHead label={`This period, ${periodLabel(period!)}`} columns={['Counted on', 'Posted', 'Credit']} />
            {current.length === 0 && <p className="empty cc-none">No confirmed credits recorded for this period.</p>}
            {current.map((e) => entryRow(e, today, onEdit))}
          </div>
        )}
        {others.length > 0 && (
          <div className="rows" style={columns(3, '6.25rem')}>
            <RowsHead label={measured ? 'Other recorded credits' : 'Recorded credits'} columns={['Counted on', 'Posted', 'Credit']} />
            {others.map((e) => entryRow(e, today, onEdit))}
          </div>
        )}
      </div>
    </Panel>
  );
}

/** Credits on the card that aren't benefit allowances, and the ones that don't count yet. */
function OtherPanel({ unconfirmed, other, unattributed, today, onEdit }: { unconfirmed: Transaction[]; other: Transaction[]; unattributed: number; today: LocalDate; onEdit: (t: Transaction) => void }) {
  const data = useLedger((s) => s.data);
  const line = (t: Transaction, waiting: boolean) => (
    <Row key={t.id} name={t.payee} onClick={() => onEdit(t)}
      detail={waiting ? (t.pending ? 'Pending at the bank' : 'Waiting for review') : data.category(t.categoryId)?.name ?? 'Card credit'}
      values={[{ text: when(t.date, today), tone: 'muted' }, { text: `${t.kind === 'income' ? '+' : '−'}${money(t.amount)}`, tone: waiting ? 'warn' : undefined, strong: true }]} />
  );
  return (
    <Panel title="Other credits" detail={other.length ? plural(other.length, 'statement credit') : undefined} scroll>
      {unconfirmed.length > 0 && (
        <div className="rows" style={columns(2, '6rem')}>
          <RowsHead label={`Pending or unreviewed: ${unconfirmed.length}, not counted yet`} columns={['Dated', 'Amount']} />
          {unconfirmed.map((t) => line(t, true))}
        </div>
      )}
      <div className="rows" style={columns(2, '6rem')}>
        <RowsHead label="Other statement credits" columns={['Posted', 'Amount']} />
        {other.length === 0 && <p className="empty cc-none">None on this card.</p>}
        {other.map((t) => line(t, false))}
      </div>
      {unattributed > 0 && (
        <p className="small warn"><Icon name="link_off" /> {plural(unattributed, 'card-credit record')} {unattributed === 1 ? 'has' : 'have'} no account. Assign {unattributed === 1 ? 'its' : 'their'} card in Spending to include {unattributed === 1 ? 'it' : 'them'}.</p>
      )}
    </Panel>
  );
}

/** A credit on the card: which benefit it is (its category), and a note. Saving a credit that was waiting for review confirms it. */
export function CreditDialog({ transaction, onClose }: { transaction: Transaction; onClose: () => void }) {
  const data = useLedger((s) => s.data);
  const save = useLedger((s) => s.save);
  const [categoryId, setCategoryId] = useState(transaction.categoryId);
  const [note, setNote] = useState(transaction.note);
  const waiting = transaction.needsReview;
  const done = () => {
    save(ReviewQueue.categorize(transaction.copy({ note }), categoryId, data));
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title={transaction.payee}
      detail={`${money(transaction.amount)} ${transaction.kind === 'income' ? 'credited' : 'charged'} ${fullDate(transaction.date)}${transaction.account ? `, ${transaction.account}` : ''}`}
      footer={<Actions onCancel={onClose} onSave={done} saveLabel={waiting ? 'Confirm and save' : 'Save changes'} />}>
      <div className="cc-edit__pills">
        {transaction.pending && <Pill tone="var(--warn)" icon="schedule">Pending at the bank</Pill>}
        {waiting && <Pill tone="var(--warn)" icon="checklist">Waiting for review</Pill>}
        {transaction.plaidName && <span className="tiny muted truncate">Bank description: {transaction.plaidName}</span>}
      </div>
      <Field label="Category">
        <CategoryChoice data={data} value={categoryId} onChange={setCategoryId} />
      </Field>
      <Field label="Note"><TextInput value={note} onChange={setNote} placeholder="Optional" /></Field>
    </Dialog>
  );
}
