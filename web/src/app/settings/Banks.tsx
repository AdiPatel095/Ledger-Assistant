import { ConfirmButton } from '../../ui/forms.tsx';
import { money, plural } from '../../ui/format.ts';
import { cx, Figures, Icon, Panel } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { notSharedWords, useBanks } from './model.ts';
import { BankStatements } from './Statements.tsx';
import { ago, clock } from './time.ts';

/** Bank connections, as a panel: the logic is `useBanks` in the settings model. */
export function Banks() {
  const go = useRoute((s) => s.go);
  const { status, items, problem, note, busy, listed, kept, connect, allowTerms, allowStatements, syncNow, disconnect, stopWaiting } = useBanks();
  const c = status?.classifier;
  return (
    <Panel title="Bank connections" detail={status ? `${plural(items.length, 'bank')}, ${plural(listed, 'account')}` : undefined} scroll
      action={(
        <>
          <button type="button" className="btn btn--small" onClick={() => void syncNow()} disabled={busy !== null || items.length === 0}>
            <Icon name="sync" className={cx(busy === 'sync' && 'sts__spin')} />Sync banks now
          </button>
          <button type="button" className="btn btn--small btn--primary" onClick={() => void connect()} disabled={busy !== null || status?.configured === false}>
            <Icon name="add_link" />Connect a bank
          </button>
        </>
      )}>
      {problem && <p className="small neg"><Icon name="warning" fill /> {problem}</p>}
      {note && (
        <p className="small bank__note">
          {busy === 'waiting' && <span className="spinner" />}<span>{note}</span>
          {busy === 'waiting' && <button type="button" className="btn btn--small" onClick={stopWaiting}>Stop waiting</button>}
        </p>
      )}
      {status === null && !problem && <p className="muted small" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><span className="spinner" /> Asking the Mac</p>}
      {status && items.length === 0 && <p className="empty">No banks are connected yet.</p>}

      <div className="banks">
        {items.map((item) => {
          const at = item.lastSync ? Date.parse(item.lastSync) : NaN;
          return (
            <div key={item.id} className="bank">
              <div className="bank__head">
                <Icon name="account_balance" fill className="bank__icon" />
                <span className="bank__name">
                  <span className="title truncate">{item.institution}</span>
                  <span className={cx('tiny', item.error ? 'warn' : 'muted')} title={Number.isFinite(at) ? clock(at) : undefined}>
                    {item.error ?? (Number.isFinite(at) ? `Synced ${ago(at)}, at ${clock(at)}` : 'Waiting for its first sync')}
                  </span>
                </span>
                <ConfirmButton label="Disconnect" confirm={`Disconnect ${item.institution}?`} icon="link_off" onConfirm={() => void disconnect(item.id)} />
              </div>
              {item.terms && item.terms.status !== 'ok' && item.terms.status !== 'none' && (
                <p className="bank__terms tiny">
                  {item.terms.status === 'consent' ? "Its cards' rates and minimum payments need your OK before the bank shares them."
                    : item.terms.status === 'unsupported' ? "This bank doesn't share its cards' rates and minimum payments; type them on the debt in Goals."
                    : `Its cards' rates and minimum payments couldn't be read${item.terms.message ? `: ${item.terms.message}` : '.'}`}
                </p>
              )}
              {(item.terms?.status === 'consent' || !!item.notShared?.length) && (
                <p className="bank__terms tiny">
                  {!!item.notShared?.length && <span>Not shared yet: {notSharedWords(item.notShared)}</span>}
                  <button type="button" className="btn btn--small" onClick={() => void allowTerms(item.id)}><Icon name="verified_user" />Allow everything on Plaid</button>
                </p>
              )}
              {item.terms?.status === 'ok' && <p className="bank__terms tiny muted">Card rates and minimum payments come from this bank.</p>}
              {item.statements?.status === 'consent' && (
                <p className="bank__terms tiny">
                  <button type="button" className="btn btn--small" onClick={() => void allowStatements(item.id)}><Icon name="description" />Allow statements</button>
                </p>
              )}
              <BankStatements item={item} className="bank__terms" />
              <ul className="bank__accounts">
                {item.accounts.length > 0 ? item.accounts.map((a, i) => (
                  <li key={i} className="bank__account">
                    <span className="truncate">{a.name ?? 'Account'}</span>
                    <span className="muted num">{a.mask ? `••${a.mask}` : ''}</span>
                    <span className="tiny muted">{a.type ?? ''}</span>
                  </li>
                )) : kept(item.institution).map((a, i) => (
                  <li key={i} className="bank__account bank__account--kept">
                    <span className="truncate">{a.name || item.institution}</span>
                    <span className="muted num">{a.mask}</span>
                    <span className="tiny muted">{a.type}</span>
                    <span className={cx('num', a.balance < -0.005 && 'neg')}>{money(Math.abs(a.balance) < 0.005 ? 0 : a.balance)}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      {c && (
        <div className="st__block">
          <h3 className="title st__sub">Category learning</h3>
          <Figures perRow={4} size="1.375rem" items={[
            { label: 'Confirmed transactions', value: c.trainedOn.toLocaleString('en-US') },
            { label: 'Merchants remembered', value: c.merchants.toLocaleString('en-US') },
            { label: 'Categories it knows', value: c.labels.toLocaleString('en-US') },
            { label: 'Waiting for review', value: (status?.toReview ?? 0).toLocaleString('en-US'), tone: status?.toReview ? 'warn' : undefined },
          ]} />
          {!!status?.toReview && <div><button type="button" className="btn btn--small" onClick={() => go('review')}><Icon name="checklist" />Open To review</button></div>}
        </div>
      )}
    </Panel>
  );
}
