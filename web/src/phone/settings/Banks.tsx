import { notSharedWords } from '../../app/settings/model.ts';
import { BankStatements } from '../../app/settings/Statements.tsx';
import { useBanks } from '../../app/settings/model.ts';
import { ago, clock } from '../../app/settings/time.ts';
import { money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { AreaKey, Confirm, Deck } from '../kit.tsx';

/**
 * Bank connections in the hand (Plaid, on the Mac): each bank with its accounts, when it last synced and
 * whether it shares what its cards cost; connecting one through Plaid's own page, syncing now, and
 * disconnecting (which asks once more first). The logic is the desk's, from the settings model; a dry run
 * refuses everything but reading.
 */
export function Banks() {
  const { status, items, problem, note, busy, listed, kept, connect, allowTerms, allowStatements, syncNow, disconnect, stopWaiting } = useBanks();
  const c = status?.classifier;
  return (
    <Deck title="Banks" detail={status ? `${plural(items.length, 'bank')}, ${plural(listed, 'account')}` : undefined}>
      <div className="ph-set__pair">
        <button type="button" className="ph-btn ph-btn--primary" onClick={() => void connect()} disabled={busy !== null || status?.configured === false}><Icon name="add_link" />Connect a bank</button>
        <button type="button" className="ph-btn" onClick={() => void syncNow()} disabled={busy !== null || items.length === 0}><Icon name="sync" className={cx(busy === 'sync' && 'ph-set__spin')} />Sync banks</button>
      </div>
      {problem && <p className="small neg ph-set__result"><Icon name="warning" fill /> {problem}</p>}
      {note && (
        <div className="ph-bank__note small">
          {busy === 'waiting' && <span className="spinner" />}<span>{note}</span>
          {busy === 'waiting' && <button type="button" className="ph-btn" onClick={stopWaiting}>Stop waiting</button>}
        </div>
      )}
      {status === null && !problem && <p className="ph-empty"><span className="spinner" /> Asking the Mac</p>}
      {status && items.length === 0 && <p className="ph-empty">No banks are connected yet.</p>}

      {items.length > 0 && (
        <div className="ph-banks">
          {items.map((item) => {
            const at = item.lastSync ? Date.parse(item.lastSync) : NaN;
            const terms = item.terms?.status;
            const own = item.accounts.length > 0;
            return (
              <div key={item.id} className="ph-bank">
                <div className="ph-bank__head">
                  <Icon name="account_balance" fill className="ph-bank__icon" />
                  <span className="ph-bank__name">
                    <span className="title truncate">{item.institution}</span>
                    <span className={cx('small', item.error ? 'warn' : 'muted')}>
                      {item.error ?? (Number.isFinite(at) ? `Synced ${ago(at)}, at ${clock(at)}` : 'Waiting for its first sync')}
                    </span>
                  </span>
                </div>
                <ul className="ph-bank__accounts">
                  {own ? item.accounts.map((a, i) => (
                    <li key={i} className="ph-bank__account">
                      <span className="ph-bank__what"><span className="truncate">{a.name ?? 'Account'}</span><span className="small muted">{a.type ?? ''}</span></span>
                      <span className="muted num">{a.mask ? `••${a.mask}` : ''}</span>
                    </li>
                  )) : kept(item.institution).map((a, i) => (
                    <li key={i} className="ph-bank__account">
                      <span className="ph-bank__what"><span className="truncate">{a.name || item.institution}</span><span className="small muted">{a.type} {a.mask}</span></span>
                      <span className={cx('num', a.balance < -0.005 && 'neg')}>{money(Math.abs(a.balance) < 0.005 ? 0 : a.balance)}</span>
                    </li>
                  ))}
                </ul>
                {terms && terms !== 'none' && (
                  <p className={cx('ph-bank__terms small', terms === 'ok' ? 'muted' : 'warn')}>
                    {terms === 'ok' ? 'Card rates and minimum payments come from this bank'
                      : terms === 'consent' ? 'Card rates and minimum payments need your OK'
                      : terms === 'unsupported' ? 'This bank doesn’t share card rates and minimum payments'
                      : `Card rates and minimum payments couldn’t be read${item.terms?.message ? `: ${item.terms.message}` : ''}`}
                  </p>
                )}
                {!!item.notShared?.length && <p className="ph-bank__terms small muted">Not shared yet: {notSharedWords(item.notShared)}</p>}
                <BankStatements item={item} className="ph-bank__terms" size="small" />
                <div className="ph-set__pair">
                  {(terms === 'consent' || !!item.notShared?.length) && <button type="button" className="ph-btn" onClick={() => void allowTerms(item.id)}><Icon name="verified_user" />Allow everything</button>}
                  {item.statements?.status === 'consent' && <button type="button" className="ph-btn" onClick={() => void allowStatements(item.id)}><Icon name="description" />Allow statements</button>}
                  <Confirm label="Disconnect" confirm={`Disconnect ${item.institution}?`} icon="link_off" onConfirm={() => void disconnect(item.id)} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {c && (
        <div className="ph-learn">
          <span className="label ph-learn__title">Category learning</span>
          <dl className="ph-learn__figures">
            <div><dt className="label">Confirmed</dt><dd className="figure num">{c.trainedOn.toLocaleString('en-US')}</dd></div>
            <div><dt className="label">Merchants</dt><dd className="figure num">{c.merchants.toLocaleString('en-US')}</dd></div>
            <div><dt className="label">Categories</dt><dd className="figure num">{c.labels.toLocaleString('en-US')}</dd></div>
          </dl>
          <AreaKey to="review" detail={status?.toReview ? status.toReview : undefined} />
        </div>
      )}
    </Deck>
  );
}
