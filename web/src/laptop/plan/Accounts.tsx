import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { AccountEditor } from '../../app/plan/Accounts.tsx';
import { describeAccount, LAYERS } from '../../app/plan/model.ts';
import { usePlanResult } from '../../app/plan/view.ts';
import { AccountKind, LocalDate, type Account, type Bucket } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Line, Readout, Row, Scene, Tape, useKeys, useReel, useScene, Values, visit, type Piece } from '../kit.tsx';
import { shade } from './model.ts';

/**
 * What the plan starts from. The channel is every account end to end, to scale, by kind: solid, because it
 * is what you have; an account held back until a later year is an outline at the end, because it isn't
 * counted yet. The ledger is the accounts by kind, each on one scale with a year of the plan hatched after
 * it; a name opens the account's editor.
 */
export function AccountsScene({ onBucket }: { onBucket: (bucket: Bucket) => void }) {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const result = usePlanResult();
  const { on } = useScene();
  const reel = useReel();
  const [hot, setHot] = useState<string | null>(null);
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  const year = LocalDate.today().year;
  const hidden = current.accounts.length - current.liveAccounts.length;

  // The tape: what counts, by kind, then what waits.
  const t = useMemo(() => {
    const live = current.liveAccounts.filter((a) => a.balance > 0.5);
    const colors = new Map<string, string>();
    const pieces: Piece[] = [];
    for (const l of LAYERS) {
      live.filter((a) => AccountKind.bucket(a.kind) === l.id).forEach((a, n) => {
        colors.set(a.id, shade(l.color, n));
        if (!a.isHeld(year)) pieces.push({ id: a.id, amount: a.balance, color: shade(l.color, n), label: a.name });
      });
    }
    for (const a of live) if (a.isHeld(year)) pieces.push({ id: a.id, amount: a.balance, color: colors.get(a.id) ?? 'var(--ink-2)', label: a.name, kind: 'line' });
    return { pieces, colors, scale: Math.max(1, pieces.reduce((n, x) => n + x.amount, 0)) * 1.04 };
  }, [current, year]);

  const next = result.points[1];
  const groups = LAYERS.map((l) => ({ layer: l, items: current.accounts.filter((a) => (archived || !a.archived) && AccountKind.bucket(a.kind) === l.id) })).filter((g) => g.items.length);
  const ahead = (a: Account): number | undefined => {
    const to = next?.accounts.get(a.id)?.balance;
    return !a.archived && to !== undefined && to > a.balance + 0.5 ? to : undefined;
  };
  const most = Math.max(1, ...groups.flatMap((g) => g.items.map((a) => Math.max(a.balance, ahead(a) ?? 0)))) * 1.04;
  const at = hot ? current.accounts.find((a) => a.id === hot) : undefined;

  useKeys({ a: () => setEditing('new'), A: () => setEditing('new') }, on);

  return (
    <Scene id="accounts" name="Accounts" className="lt-fc lt-pl lt-pl-accts"
      figure={<Rolling value={at ? at.balance : data.assetsTotal} format={dollars} />}
      caption={at ? `in ${at.name}${at.isHeld(year) ? `, left out until ${at.heldUntil}` : ''}`
        : `in your accounts today${data.heldTotal > 0.5 ? `, with ${dollars(data.heldTotal)} more that doesn't count yet` : ''}`}
      aside={(
        <>
          <div className="lt-facts">
            {data.debtTotal + current.loansTotal > 0.5 && <Fact label="Owed" tone="neg"><strong>{dollars(data.debtTotal + current.loansTotal)}</strong></Fact>}
            <Fact label="Net worth" tone={current.netWorth < 0 ? 'neg' : undefined}><strong>{dollars(current.netWorth)}</strong></Fact>
          </div>
          {hidden > 0 && (
            <button type="button" className="btn btn--small" aria-pressed={archived} onClick={() => setArchived(!archived)}>
              <Icon name={archived ? 'check_box' : 'check_box_outline_blank'} fill={archived} />{hidden} archived
            </button>
          )}
          <button type="button" className="btn btn--small" onClick={() => reel.go('growth')}><Icon name="table_rows" />Growth by period</button>
          <button type="button" className="btn btn--small btn--primary" onClick={() => setEditing('new')} aria-keyshortcuts="A"><Icon name="add" />Add an account<Key>A</Key></button>
        </>
      )}>
      <Channel>
        <Gutter title="Today" label="every account, by kind" />
        <Line>
          <Tape scale={t.scale} pieces={t.pieces} labels hot={hot} dim onHot={setHot} onPick={(id) => setEditing(current.accounts.find((a) => a.id === id) ?? null)}
            style={{ '--tape-h': '6.25rem' } as CSSProperties} />
          <Axis scale={t.scale} />
        </Line>
        <Values className="lt-values--facts">
          <div className="lt-legend lt-pl-key">
            {LAYERS.filter((l) => groups.some((g) => g.layer.id === l.id)).map((l) => <span key={l.id}><span className="lt-legend__solid" style={{ '--c': l.color } as CSSProperties} />{l.label}</span>)}
            {data.heldTotal > 0.5 && <span><span className="lt-pl-key__box" />Not counted yet</span>}
            <span><span className="lt-legend__hatch lt-hatch" />A year on</span>
          </div>
        </Values>
      </Channel>

      <Ledger>
        <Row head name="Accounts" values={<span>Balance today</span>}><Axis scale={most} /></Row>
        {groups.length === 0 && (
          <div className="lt-none"><button type="button" className="btn btn--primary" onClick={() => setEditing('new')}><Icon name="add" />Add an account</button></div>
        )}
        {groups.map(({ layer, items }) => (
          <div key={layer.id} className="lt-sect">
            <Row className="lt-sect__head" name={layer.label} onClick={() => { onBucket(layer.id); reel.go('growth'); }}
              values={<strong>{dollars(items.filter((a) => !a.archived && !a.isHeld(year)).reduce((n, a) => n + a.balance, 0))}</strong>} />
            {items.map((a, n) => {
              const held = a.isHeld(year), to = ahead(a);
              return (
                <Row key={a.id} name={a.name} sub={describeAccount(a, current, year)} dot={shade(layer.color, n)} dim={a.archived}
                  hot={hot === a.id} onHot={(is) => setHot(is ? a.id : null)} onClick={() => setEditing(a)}
                  values={(
                    <>
                      <span className={cx((held || a.archived) && 'muted')}><strong>{dollars(a.balance)}</strong></span>
                      {to !== undefined && <span className="tiny muted">{dollars(to)} by the end of {next.year}</span>}
                    </>
                  )}>
                  <Tape scale={most} ahead={to} style={{ '--tape-h': '1.5rem' } as CSSProperties}
                    pieces={[{ id: a.id, amount: Math.max(0, a.balance), color: shade(layer.color, n), kind: held ? 'line' : 'solid' }]} />
                </Row>
              );
            })}
          </div>
        ))}
        {(data.debtTotal > 0.5 || current.loansTotal > 0.5 || current.ownedTotal > 0.5) && (
          <div className="lt-sect">
            {current.ownedTotal > 0.5 && <Row name="Bought with life events" values={<strong>{dollars(current.ownedTotal)}</strong>} onClick={() => visit('events')} />}
            {data.debtTotal > 0.5 && <Row name="Debts" values={<strong className="neg">−{dollars(data.debtTotal)}</strong>} onClick={() => visit('goals')} />}
            {current.loansTotal > 0.5 && <Row name="Loans" values={<strong className="neg">−{dollars(current.loansTotal)}</strong>} onClick={() => visit('events')} />}
            <Row className="lt-total" name="Net worth" values={<strong className={cx(current.netWorth < 0 && 'neg')}>{dollars(current.netWorth)}</strong>} />
          </div>
        )}
      </Ledger>

      <Readout show={!!at && on}>
        {at && (
          <>
            <span className="lt-readout__line">
              <span className="lt-swatch" style={{ '--c': t.colors.get(at.id) ?? 'var(--ink-2)' } as CSSProperties} /><strong>{at.name}</strong><span className="num">{dollars(at.balance)}</span>
            </span>
            <span className="tiny">{describeAccount(at, current, year)}</span>
          </>
        )}
      </Readout>
      {editing && <AccountEditor account={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Scene>
  );
}
