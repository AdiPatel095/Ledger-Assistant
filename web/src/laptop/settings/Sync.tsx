import { notSharedWords } from '../../app/settings/model.ts';
import { BankStatements } from '../../app/settings/Statements.tsx';
import { useEffect, useMemo, useState, type CSSProperties } from '@ledger/view';
import { catColor } from '../../app/month.ts';
import { ADDRESSES, connection, eraseBrowser, exportEverything, recordCounts, useBanks, type KeptAccount } from '../../app/settings/model.ts';
import { ago, clock } from '../../app/settings/time.ts';
import { DRY, setToken } from '../../data/api.ts';
import { syncLabel, useLedger } from '../../data/store.ts';
import { ConfirmButton } from '../../ui/forms.tsx';
import { compact, dollars, money, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Axis, Channel, Gutter, Key, Ledger, Readout, Row, Scene, Tape, useKeys, useScene, Values, visit, type Piece } from '../kit.tsx';

/**
 * Sync and banks: the line the data travels. The channel draws it end to end (this browser, the Ledger
 * server, the banks behind it) and a pulse runs along the stretch that's syncing; under the line, what the
 * connected banks hold and what's owed on them, account by account on one scale. The ledger is every bank
 * with its accounts, when it last synced, whether it shares its cards' rates, and Disconnect; beside them
 * this browser (sign out, erase), the addresses for other devices, what the server holds with the export,
 * and what the category classifier has learned. Bank actions change the server, so a dry run refuses them.
 */
export function SyncScene() {
  const { on } = useScene();
  const status = useLedger((s) => s.status);
  const sync = useLedger((s) => s.sync);
  const data = useLedger((s) => s.data);
  const bank = useBanks();
  const { items, problem, note, busy, listed, kept } = bank;
  const [running, setRunning] = useState(0);
  const [exported, setExported] = useState<{ text: string; bad?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const label = syncLabel(status);
  // The pulse makes a full trip even when the sync itself takes a few milliseconds.
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setRunning(0), 1500);
    return () => clearTimeout(timer);
  }, [running]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const syncing = running > 0 || status.kind === 'syncing';
  const now = () => {
    setRunning((n) => n + 1);
    void sync();
  };
  const save = async () => {
    setSaving(true);
    setExported(null);
    setExported(await exportEverything());
    setSaving(false);
  };
  const canBanks = busy === null && items.length > 0, canConnect = busy === null && bank.status?.configured !== false;
  useKeys({
    y: now, Y: now, x: () => void save(), X: () => void save(),
    b: () => { if (canBanks) void bank.syncNow(); }, B: () => { if (canBanks) void bank.syncNow(); },
    n: () => { if (canConnect) void bank.connect(); }, N: () => { if (canConnect) void bank.connect(); },
  }, on);

  const banks = useMemo(() => items.map((item, i) => ({ item, color: catColor(i), accounts: kept(item.institution) })), [items, data]); // eslint-disable-line react-hooks/exhaustive-deps
  // What the banks hold and what's owed on them, as Ledger keeps it.
  const t = useMemo(() => {
    type Part = Piece & { bank: string; account: KeptAccount };
    const held: Part[] = [], owed: Part[] = [];
    for (const b of banks) {
      b.accounts.forEach((a, i) => {
        const piece: Part = { id: `${b.item.id}/${i}`, amount: Math.abs(a.balance), color: b.color, label: a.name || b.item.institution, first: i === 0, bank: b.item.id, account: a };
        if (a.balance >= 0.005) held.push(piece);
        else if (a.balance <= -0.005) owed.push(piece);
      });
    }
    const sum = (list: Piece[]) => list.reduce((n, p) => n + p.amount, 0);
    return { held, owed, heldTotal: sum(held), owedTotal: sum(owed), scale: Math.max(1, sum(held), sum(owed)) * 1.04 };
  }, [banks]);
  const most = Math.max(1, ...banks.flatMap((b) => b.accounts.map((a) => Math.abs(a.balance)))) * 1.04;
  const lit = hot?.split('/')[0];
  const dim = <T extends Piece & { bank: string }>(list: T[]): T[] => list.map((p) => ({ ...p, off: lit != null && p.bank !== lit }));
  const at = hot ? [...t.held, ...t.owed].find((p) => p.id === hot) : undefined;
  const counts = recordCounts(data).filter(([, n]) => n > 0);
  const mostCount = Math.max(1, ...counts.map(([, n]) => n)) * 1.04;
  const where = connection(location.host);
  const c = bank.status?.classifier;

  return (
    <Scene id="banks" name="Sync and banks" tone={label.tone === 'bad' ? 'neg' : undefined}
      figure={status.kind === 'synced' ? clock(status.at) : label.text}
      caption={status.kind === 'synced' ? `last synced with the Ledger server, through ${where}` : `the Ledger server, through ${where}`}
      aside={(
        <>
          <button type="button" className="btn" onClick={now} aria-keyshortcuts="Y"><Icon name="sync" className={cx(syncing && 'lt-st-spin')} />Sync now<Key>Y</Key></button>
          <button type="button" className="btn" onClick={() => void bank.syncNow()} disabled={!canBanks} aria-keyshortcuts="B"><Icon name="account_balance" className={cx(busy === 'sync' && 'lt-st-spin')} />Sync banks now<Key>B</Key></button>
          <button type="button" className="btn btn--primary" onClick={() => void bank.connect()} disabled={!canConnect} aria-keyshortcuts="N"><Icon name="add_link" />Connect a bank<Key>N</Key></button>
        </>
      )}>
      <Channel className="lt-st-chain">
        <Gutter title="This browser" label={DRY ? 'dry run: reads, never sends' : 'reads and sends'} />
        <div className="lt-st-wire" aria-hidden="true">
          <span className="lt-st-wire__end"><Icon name="laptop_mac" fill /></span>
          <span className={cx('lt-st-wire__line', syncing && 'lt-st-wire__line--busy')} key={`s${running}`}><span className="lt-st-wire__pulse" /><span className="lt-st-wire__pulse lt-st-wire__pulse--back" /></span>
          <span className="lt-st-wire__end lt-st-wire__end--named"><Icon name="dns" fill /><span className="lt-st-wire__name"><strong>Ledger server</strong><span className="label">on your Mac</span></span></span>
          <span className={cx('lt-st-wire__line', busy === 'sync' && 'lt-st-wire__line--busy lt-st-wire__line--loop')}><span className="lt-st-wire__pulse" /><span className="lt-st-wire__pulse lt-st-wire__pulse--back" /></span>
          <span className="lt-st-wire__end"><Icon name="account_balance" fill /></span>
        </div>
        <Values figure={bank.status ? plural(items.length, 'bank') : 'Banks'} note={bank.status ? plural(listed, 'account') : problem ? 'not reached' : 'asking the Mac'} />

        {t.heldTotal + t.owedTotal > 0.5 && (
          <>
            <Gutter title="Held" label="in the connected accounts" className="lt-st-chain__row" />
            <Tape scale={t.scale} pieces={dim(t.held)} labels="name" hot={hot} onHot={setHot} style={{ '--tape-h': '3.25rem' } as CSSProperties} className="lt-st-chain__row" />
            <Values figure={compact(t.heldTotal)} className="lt-st-chain__row" />

            <Gutter title="Owed" label="on the connected cards" />
            <Tape scale={t.scale} pieces={dim(t.owed)} labels="name" hot={hot} onHot={setHot} style={{ '--tape-h': '3.25rem' } as CSSProperties} />
            <Values figure={compact(t.owedTotal)} />

            <span /><Axis scale={t.scale} /><span />
          </>
        )}
      </Channel>

      <Ledger className="lt-st-three">
        <section className="lt-st-col lt-st-col--banks" aria-label="Connected banks">
          {(problem || note) && (
            <p className={cx('lt-st-note small', problem && 'neg')}>
              {problem ? <Icon name="warning" fill /> : busy === 'waiting' ? <span className="spinner" /> : <Icon name="info" />}
              <span>{problem ?? note}</span>
              {busy === 'waiting' && <button type="button" className="btn btn--small" onClick={bank.stopWaiting}>Stop waiting</button>}
            </p>
          )}
          {bank.status === null && !problem && <p className="lt-st-note small muted"><span className="spinner" /> Asking the Mac</p>}
          {bank.status && items.length === 0 && <p className="lt-st-note empty">No banks are connected yet.</p>}
          {banks.map(({ item, color, accounts }) => {
            const when = item.lastSync ? Date.parse(item.lastSync) : NaN;
            const terms = item.terms?.status;
            return (
              <div key={item.id} className="lt-st-bank" style={{ '--c': color } as CSSProperties} onPointerEnter={() => setHot(`${item.id}/`)} onPointerLeave={() => setHot(null)}>
                <header className="lt-st-bank__head">
                  <span className="lt-swatch" />
                  <span className="lt-st-bank__name">
                    <span className="title truncate">{item.institution}</span>
                    <span className={cx('tiny', item.error ? 'warn' : 'muted')}>{item.error ?? (Number.isFinite(when) ? `Synced ${ago(when)}, at ${clock(when)}` : 'Waiting for its first sync')}</span>
                  </span>
                  {terms && terms !== 'none' && (
                    <span className={cx('lt-st-bank__terms tiny', terms === 'ok' ? 'muted' : 'warn')}>
                      {terms === 'ok' ? 'Shares its card rates' : terms === 'consent' ? 'Card rates need your OK' : terms === 'unsupported' ? "Doesn't share card rates" : `Card rates unread${item.terms?.message ? `: ${item.terms.message}` : ''}`}
                    </span>
                  )}
                  {!!item.notShared?.length && <span className="lt-st-bank__terms tiny muted">Not shared yet: {notSharedWords(item.notShared)}</span>}
                  {(terms === 'consent' || !!item.notShared?.length) && <button type="button" className="btn btn--small" onClick={() => void bank.allowTerms(item.id)}><Icon name="verified_user" />Allow everything on Plaid</button>}
                  {item.statements?.status === 'consent' && <button type="button" className="btn btn--small" onClick={() => void bank.allowStatements(item.id)}><Icon name="description" />Allow statements</button>}
                  <ConfirmButton label="Disconnect" confirm={`Disconnect ${item.institution}?`} icon="link_off" onConfirm={() => void bank.disconnect(item.id)} />
                </header>
                <BankStatements item={item} className="lt-st-bank__statements" />
                {accounts.length > 0 ? accounts.map((a, i) => (
                  <Row key={i} name={a.name || item.institution} sub={[a.mask, a.type].filter(Boolean).join(', ')} className="lt-st-account" hot={hot === `${item.id}/${i}`} onHot={(is) => setHot(is ? `${item.id}/${i}` : `${item.id}/`)}
                    values={<strong className={cx(a.balance < -0.005 && 'neg')}>{money(Math.abs(a.balance) < 0.005 ? 0 : a.balance)}</strong>}>
                    <Tape scale={most} bare pieces={[{ id: 'b', amount: Math.abs(a.balance), color: a.balance < 0 ? 'var(--flare)' : color }]} style={{ '--tape-h': '1.125rem' } as CSSProperties} />
                  </Row>
                )) : item.accounts.map((a, i) => (
                  <Row key={i} name={a.name ?? 'Account'} sub={[a.mask ? `••${a.mask}` : '', a.type ?? ''].filter(Boolean).join(', ')} className="lt-st-account" values={<span />} />
                ))}
              </div>
            );
          })}
        </section>

        <section className="lt-st-col" aria-label="This browser and other devices">
          <header className="lt-st-set__head"><h2 className="title">This browser</h2></header>
          <dl className="lt-st-kv">
            <div><dt className="label">Status</dt><dd className={cx(label.tone === 'bad' && 'neg')}>{label.text}</dd></div>
            <div><dt className="label">Connected through</dt><dd>{where} <span className="muted">({location.host})</span></dd></div>
            {status.kind === 'synced' && <div><dt className="label">Last synced</dt><dd className="num">{clock(status.at)}</dd></div>}
          </dl>
          <div className="lt-st-act">
            <button type="button" className="btn" onClick={() => { setToken(null); void sync(); }}><Icon name="logout" />Sign this browser out</button>
            <ConfirmButton label="Erase Ledger from this browser" confirm="Erase it from this browser for good?" onConfirm={eraseBrowser} icon="delete_forever" />
          </div>
          <header className="lt-st-set__head lt-st-set__head--next"><h2 className="title">Open Ledger on another device</h2></header>
          {ADDRESSES.map((a) => (
            <button key={a.address} type="button" className="lt-st-address" onClick={() => void navigator.clipboard?.writeText(a.address).then(() => setCopied(a.address), () => setCopied(null))}>
              <span className="lt-st-address__text">
                <span className="label">{a.where}</span>
                <span className="lt-st-address__url truncate">{a.address}</span>
              </span>
              <span className={cx('lt-st-address__copy', copied === a.address && 'pos')}><Icon name={copied === a.address ? 'check' : 'content_copy'} />{copied === a.address ? 'Copied' : 'Copy'}</span>
            </button>
          ))}
        </section>

        <section className="lt-st-col" aria-label="What the server holds">
          <header className="lt-st-set__head"><h2 className="title">The server holds</h2></header>
          {counts.map(([name, n]) => (
            <Row key={name} name={name[0].toUpperCase() + name.slice(1)} className="lt-st-count" values={<strong>{n.toLocaleString('en-US')}</strong>}>
              <Tape scale={mostCount} pieces={[{ id: name, amount: n, color: 'var(--accent)' }]} style={{ '--tape-h': '1.125rem' } as CSSProperties} />
            </Row>
          ))}
          <div className="lt-st-act">
            <button type="button" className="btn" onClick={() => void save()} disabled={saving} aria-keyshortcuts="X"><Icon name={saving ? 'hourglass_top' : 'download'} />Export everything<Key>X</Key></button>
            {exported && <p className={cx('small', exported.bad ? 'neg' : 'pos')}><Icon name={exported.bad ? 'warning' : 'check_circle'} fill /> {exported.text}</p>}
          </div>
          {c && (
            <>
              <header className="lt-st-set__head lt-st-set__head--next"><h2 className="title">Category learning</h2></header>
              <dl className="lt-st-kv">
                <div><dt className="label">Confirmed transactions</dt><dd className="num"><strong>{c.trainedOn.toLocaleString('en-US')}</strong></dd></div>
                <div><dt className="label">Merchants remembered</dt><dd className="num"><strong>{c.merchants.toLocaleString('en-US')}</strong></dd></div>
                <div><dt className="label">Categories it knows</dt><dd className="num"><strong>{c.labels.toLocaleString('en-US')}</strong></dd></div>
                <div><dt className="label">Waiting for review</dt><dd className={cx('num', bank.status?.toReview ? 'warn' : undefined)}><strong>{(bank.status?.toReview ?? 0).toLocaleString('en-US')}</strong></dd></div>
              </dl>
              {!!bank.status?.toReview && <div className="lt-st-act"><button type="button" className="btn" onClick={() => visit('review')}><Icon name="checklist" />Open To review</button></div>}
            </>
          )}
        </section>
      </Ledger>

      <Readout show={on && !!at}>
        {at && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': at.color } as CSSProperties} /><strong>{at.label}</strong><span className="num">{dollars(at.amount)}</span></span>
            <span className="tiny">{[items.find((i) => i.id === at.bank)?.institution, at.account.mask, at.account.type].filter(Boolean).join(', ')}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
