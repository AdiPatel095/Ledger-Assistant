import { useMemo, useState } from '@ledger/view';
import { CreditDialog } from '../../app/credits/Credits.tsx';
import { fullDate, rememberAccount, rememberedAccount, resetGroups, tracksOf, useToday, when } from '../../app/credits/model.ts';
import { shortDate } from '../../app/month.ts';
import { CardCreditMath, LocalDate, ReviewQueue, type Transaction } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useFrame } from '../frame.ts';
import { AreaKey, Deck, Fact, Facts, Head, Rail, SwipeRow } from '../kit.tsx';
import { BenefitSheet, type Showing } from './BenefitSheet.tsx';
import { Windows, type Ahead } from './Windows.tsx';
import { YearGrid } from './YearGrid.tsx';
import './credits.css.js';

/**
 * Card credits in the hand: what each American Express Platinum benefit still has open, and how long for.
 * The first screen is the windows running now, one per benefit, soonest reset first: what's been used is
 * solid, and a shutter has come down over the rest as far as the period has run. Moving the thumb sideways
 * runs time forward (the shutters come down, and the head counts what's still open on that day). Under it,
 * the year as a grid the thumb reads, what only the provider can confirm, and the credits that aren't
 * allowances.
 */
export default function Credits() {
  const data = useLedger((s) => s.data);
  const save = useLedger((s) => s.save);
  const { undo } = useFrame();
  const today = useToday();
  const [picked, setPicked] = useState(rememberedAccount);
  const [ahead, setAhead] = useState<Ahead | null>(null);
  const [showing, setShowing] = useState<Showing | null>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);

  const accounts = useMemo(() => CardCreditMath.platinumAccounts(data), [data]);
  const account = accounts.includes(picked) ? picked : accounts[0] ?? '';
  const dashboard = useMemo(() => CardCreditMath.dashboard(data, account, today), [data, account, today]);
  const tracks = useMemo(() => tracksOf(dashboard, today), [dashboard, today]);
  const groups = useMemo(() => resetGroups(tracks), [tracks]);
  const unused = groups.reduce((n, g) => n + g.total, 0);
  const manual = dashboard.usages.filter((u) => !u.benefit.automatic);
  const checked = LocalDate.parse(CardCreditMath.termsChecked);
  const terms = (
    <p className="ph-cr__terms small muted">
      <a className="ph-btn ph-btn--wide" href={CardCreditMath.termsURL} target="_blank" rel="noreferrer noopener"><Icon name="open_in_new" />Amex benefit terms</a>
      <span>U.S. consumer Platinum preset, checked {checked ? fullDate(checked) : CardCreditMath.termsChecked}</span>
    </p>
  );

  if (!account) {
    return (
      <>
        <Head title="Card credits" detail={today.year} caption="No Platinum card yet" note="" />
        <Deck>
          <AreaKey to="settings" label="Bank connections" />
          {terms}
        </Deck>
      </>
    );
  }

  const line = (t: Transaction, waiting: boolean) => (
    <button type="button" className="ph-cr__text" onClick={() => setEditing(t)}>
      <span className="ph-cr__line">
        <span className="truncate">{t.payee}</span>
        <span className={cx('num', waiting && 'warn')}>{t.kind === 'income' ? '+' : '−'}{money(t.amount)}</span>
      </span>
      <span className="small muted truncate">
        {when(t.date, today)}, {waiting ? (t.pending ? 'pending at the bank' : 'waiting for review') : data.category(t.categoryId)?.name ?? 'Card credit'}
      </span>
    </button>
  );

  return (
    <>
      <section className="ph-cr stage" aria-label="American Express Platinum benefits running now">
        <Head steady title="Card credits" detail={today.year}
          figure={{ value: ahead ? ahead.open : unused, format: dollars, word: ahead ? 'open' : 'unused' }}
          caption={ahead ? `still open on ${shortDate(ahead.date)}` : unused > 0.005 ? 'unused in the periods running now' : 'Every tracked allowance is used for now'}
          note={ahead && ahead.lapsed > 0.005 ? <span className="warn">{money(ahead.lapsed)} lapsed unused by then</span> : ''}>
          <Facts>
            {groups.slice(0, 2).map((g) => (
              <Fact key={g.resetsOn.toString()} label={`Resets ${shortDate(g.resetsOn)}`} value={money(g.total)} sub={`in ${plural(g.daysLeft, 'day')}`} tone={g.daysLeft <= 31 ? 'warn' : undefined} />
            ))}
            <Fact label={`Posted in ${today.year}`} value={money(dashboard.receivedThisYear)} />
          </Facts>
        </Head>
        <Windows tracks={tracks} groups={groups} today={today} onAhead={setAhead}
          onOpen={(id) => setShowing({ id, mode: 'credits' })} onRules={(id) => setShowing({ id, mode: 'rules' })} />
      </section>

      <YearGrid tracks={tracks} today={today} received={dashboard.receivedThisYear} onOpen={(id) => setShowing({ id, mode: 'credits' })} />

      <Deck title="Check with the provider">
        <div>
          {manual.map((u) => {
            const total = u.entries.reduce((n, e) => n + e.amount, 0);
            return (
              <button key={u.id} type="button" className="ph-cr__manual" onClick={() => setShowing({ id: u.id, mode: 'credits' })}>
                <span className="ph-cr__manualname">{u.benefit.title}</span>
                <span className="small muted">{u.benefit.detail}</span>
                <span className="small warn">Usage and eligibility unverified</span>
                {u.entries.length > 0 && <span className="small num">{plural(u.entries.length, 'credit')} recorded, {money(total)} in all</span>}
              </button>
            );
          })}
        </div>
      </Deck>

      <Deck title="Other credits" detail={dashboard.otherCredits.length ? plural(dashboard.otherCredits.length, 'statement credit') : undefined}>
        {dashboard.unconfirmed.length > 0 && (
          <div className="ph-cr__list">
            <span className="label ph-cr__label">Not counted yet: {dashboard.unconfirmed.length}</span>
            {dashboard.unconfirmed.map((t) => {
              // One waiting for review that already has its category is confirmed as it stands; one still pending at the bank can't be.
              const can = !t.pending && t.needsReview && !!t.categoryId;
              const confirm = () => {
                save(ReviewQueue.categorize(t, t.categoryId, data));
                undo(`Confirmed ${t.payee || 'the credit'}`, () => save(t));
              };
              return (
                <SwipeRow key={t.id} label="Confirm" can={can} onCommit={confirm}>
                  <div className="ph-cr__row">
                    {line(t, true)}
                    <button type="button" className="ph-iconbtn ph-iconbtn--primary" disabled={!can} onClick={confirm} aria-label={`Confirm ${t.payee}`}><Icon name="check" /></button>
                  </div>
                </SwipeRow>
              );
            })}
          </div>
        )}
        <div className="ph-cr__list">
          <span className="label ph-cr__label">Other statement credits</span>
          {dashboard.otherCredits.length === 0 && <p className="ph-empty ph-cr__none">None on this card.</p>}
          {dashboard.otherCredits.map((t) => <div key={t.id} className="ph-cr__row">{line(t, false)}</div>)}
        </div>
        {dashboard.unattributedCount > 0 && (
          <>
            <p className="small warn">{plural(dashboard.unattributedCount, 'card-credit record')} with no account</p>
            <AreaKey to="spending" />
          </>
        )}
      </Deck>

      <Deck title="Card">
        {accounts.length > 1 ? (
          <Rail label="Card account" className="ph-cr__cards">
            {accounts.map((a) => (
              <button key={a} type="button" className="ph-chip" aria-pressed={a === account} onClick={() => { setPicked(a); rememberAccount(a); }}>{a}</button>
            ))}
          </Rail>
        ) : <p className="ph-cr__account">{account}</p>}
        {terms}
      </Deck>

      <BenefitSheet dashboard={dashboard} tracks={tracks} today={today} showing={showing} onClose={() => setShowing(null)} onEdit={setEditing} />
      {editing && <CreditDialog transaction={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
