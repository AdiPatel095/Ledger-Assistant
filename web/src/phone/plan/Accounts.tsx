import { memo, useMemo, useState } from '@ledger/view';
import { AccountEditor } from '../../app/plan/Accounts.tsx';
import { CellEditor } from '../../app/plan/CellEditor.tsx';
import {
  cell, contributionEdit, describeAccount, GROWTH_GROUPS, LAYERS, periods, periodTitle, plannedContribution, thisYear, type Period,
} from '../../app/plan/model.ts';
import { AccountFlow, AccountKind, LocalDate, type Account, type Bucket, type ProjectionPoint, type ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, percent } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { AreaKey, Deck, Line, Readout, Seg } from '../kit.tsx';
import { clamp } from './ease.ts';
import { Strip } from './Strip.tsx';

/**
 * The accounts the plan starts from, by kind, each balance to the same scale. Pressing one opens the shared
 * account editor (where one is held back until a year, or set to follow the Robinhood account).
 */
export const AccountsDeck = memo(function AccountsDeck() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  const [archived, setArchived] = useState(false);
  const year = thisYear();
  const accounts = current.accounts.filter((a) => archived || !a.archived);
  const most = Math.max(1, ...accounts.map((a) => a.balance));
  const hidden = current.accounts.length - current.liveAccounts.length;
  return (
    <Deck title="Accounts" detail={`${dollars(data.assetsTotal)} today`} className="ph-accts"
      action={<button type="button" className="ph-btn" onClick={() => setEditing('new')}><Icon name="add" />Add</button>}>
      {accounts.length === 0 && <p className="ph-empty">No accounts yet.</p>}
      {LAYERS.map((layer) => {
        const items = accounts.filter((a) => AccountKind.bucket(a.kind) === layer.id);
        if (!items.length) return null;
        return (
          <div key={layer.id} className="ph-accts__kind">
            <div className="ph-accts__head"><h3 className="title">{layer.label}</h3><span className="num">{dollars(items.filter((a) => !a.archived && !a.isHeld(year)).reduce((n, a) => n + a.balance, 0))}</span></div>
            {items.map((a) => (
              <button key={a.id} type="button" className={cx('ph-acct', (a.archived || a.isHeld(year)) && 'ph-acct--out')} onClick={() => setEditing(a)}>
                <span className="ph-acct__line"><span className="ph-acct__name truncate">{a.name}</span><span className="ph-acct__value num">{dollars(a.balance)}</span></span>
                <span className="ph-acct__what small muted">{describeAccount(a, current, year)}</span>
                <span className="ph-acct__bar"><span style={{ width: `${(Math.max(0, a.balance) / most) * 100}%`, background: layer.color }} /></span>
              </button>
            ))}
          </div>
        );
      })}
      <div>
        {data.heldTotal > 0.5 && <Line label="In accounts that don't count yet" value={dollars(data.heldTotal)} />}
        {current.ownedTotal > 0.5 && <Line label="Bought with life events" value={dollars(current.ownedTotal)} />}
        {data.debtTotal > 0.5 && <Line label="Debts" value={`−${dollars(data.debtTotal)}`} tone="neg" />}
        {current.loansTotal > 0.5 && <Line label="Loans" value={`−${dollars(current.loansTotal)}`} tone="neg" />}
        {(data.debtTotal > 0.5 || current.loansTotal > 0.5 || current.ownedTotal > 0.5) && <Line label={<strong>Net worth</strong>} value={dollars(current.netWorth)} tone={current.netWorth < 0 ? 'neg' : undefined} />}
      </div>
      {hidden > 0 && (
        <button type="button" className="ph-chip ph-accts__more" aria-pressed={archived} onClick={() => setArchived(!archived)}>
          <Icon name={archived ? 'check_box' : 'check_box_outline_blank'} fill={archived} />Show {hidden} archived
        </button>
      )}
      {data.debtTotal > 0.5 && <AreaKey to="goals" label="Debts, in Goals" />}
      {current.loansTotal > 0.5 && <AreaKey to="events" label="Loans, in Life events" />}
      {editing && <AccountEditor account={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Deck>
  );
});

/**
 * Account growth, one period at a time and one kind of account at a time: where each account stands at the
 * end of the period, what went in, what it earned and what was drawn. What the plan puts in can be pressed
 * to change it for that period (a year from then on, or one month). By year it follows the year the plan
 * is on; by month it runs through the months the plan works out one by one.
 */
export const GrowthDeck = memo(function GrowthDeck({ result, at, onAt, bucket, onBucket }: {
  result: ProjectionResult;
  at: number;
  onAt: (index: number) => void;
  bucket: Bucket;
  onBucket: (bucket: Bucket) => void;
}) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const [by, setBy] = useState<'years' | 'months'>('years');
  const [month, setMonth] = useState(0);
  const [read, setRead] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ account: Account; period: Period } | null>(null);
  const today = LocalDate.today();
  const base = today.year;
  const end = data.resolvedSettings.projectionEndYear;
  const groups = GROWTH_GROUPS.filter((g) => g.bucket !== 'property' || result.accounts.some((a) => a.bucket === 'property'));
  const group = groups.find((g) => g.bucket === bucket) ?? groups[0]!;
  const accounts = useMemo(() => result.accounts.filter((a) => a.bucket === group.bucket), [result, group.bucket]);
  const sources = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data]);
  // The months the plan works out one by one: from this month to the end of the year after next.
  const months = useMemo(() => periods(base, end).filter((p) => p.month && !p.month.isBefore(today.monthKey)), [base, end, today.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = (p: ProjectionPoint | undefined): number =>
    (p ? accounts.reduce((n, a) => n + (sources.get(a.id)?.isHeld(p.year) ? 0 : p.accounts.get(a.id)?.balance ?? 0), 0) : 0);
  const heights = useMemo(() => {
    const values = by === 'years' ? result.points.map(total) : months.map((m) => total(result.point(m.month!)));
    const most = Math.max(1, ...values);
    return values.map((v) => v / most);
  }, [result, accounts, sources, months, by]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = by === 'years' ? result.points.length : months.length;
  const i = clamp(read ?? (by === 'years' ? at : month), 0, Math.max(0, count - 1));
  const period: Period | undefined = by === 'years' ? (i === 0 ? undefined : { year: result.points[i]!.year }) : months[i];
  const point = by === 'years' ? result.points[i] : period?.month ? result.point(period.month) : undefined;
  const drawn = point && !point.isNow ? point.withdrawnFrom(accounts) : 0;
  return (
    <Deck title="Account growth" className="ph-growth">
      <Seg label="Kind of account" value={group.bucket} onChange={onBucket} options={groups.map((g) => ({ value: g.bucket, label: g.title }))} />
      <Readout value={<Rolling value={total(point)} format={compact} />}
        caption={`in ${group.title === '401k and HSA' ? 'the 401k and HSA' : group.title.toLowerCase()} ${!period ? 'today' : period.month ? `at the end of ${periodTitle(period)}` : `by the end of ${period.year}`}`}
        action={<Seg label="Growth periods" value={by} onChange={setBy} options={[{ value: 'years', label: 'Years' }, { value: 'months', label: 'Months' }]} />} />
      {count > 0 && (
        <Strip heights={heights} solid={by === 'years' ? 1 : 0} at={i} onRead={setRead} onAt={by === 'years' ? onAt : setMonth}
          label={`${group.title} by ${by === 'years' ? 'year' : 'month'}`}
          ends={by === 'years' ? ['Now', String(result.points[count - 1]!.year)] : [periodTitle(months[0]!), periodTitle(months[count - 1]!)]} />
      )}
      {accounts.length === 0 && <p className="ph-empty">No accounts of this kind.</p>}
      {point && accounts.map((a) => {
        const flow = point.accounts.get(a.id) ?? new AccountFlow();
        const source = sources.get(a.id);
        const held = source?.isHeld(point.year) ?? false;
        const planned = source && period ? plannedContribution(data, source, period, base) : undefined;
        return (
          <div key={a.id} className="ph-growth__acct">
            <Line label={<strong>{a.name}</strong>} value={dollars(flow.balance)} tone={undefined}
              sub={held ? `left out until ${source!.heldUntil}` : point.isNow ? undefined
                : `added ${compact(flow.added)}, grew ${compact(flow.growth)}${flow.withdrawn > 0.5 ? `, drew ${compact(flow.withdrawn)}` : ''}`} />
            {planned && planned.amount !== undefined && (planned.editable ? (
              <button type="button" className="ph-line" onClick={() => setEditing({ account: source!, period: period! })}>
                <span className="ph-line__label"><span className="truncate">The plan puts in</span></span>
                {planned.changed && <span className="ph-growth__changed" aria-label="changed for this period" />}
                <span className="ph-line__value num">{cell(planned.amount)}</span>
                <Icon name="edit" className="ph-line__go" />
              </button>
            ) : <Line label="The plan puts in" sub={`${percent(planned.payPct ?? 0)} of gross pay`} value={cell(planned.amount)} />)}
          </div>
        );
      })}
      {point && accounts.length > 1 && (
        <div>
          <Line label={<strong>In all</strong>} value={dollars(total(point))} />
          {drawn > 0.5 && <Line label="Withdrawn in all" value={`−${dollars(drawn)}`} tone="neg" />}
        </div>
      )}
      {editing && <CellEditor edit={contributionEdit(data, editing.account, editing.period, base, savePlan)} onClose={() => setEditing(null)} />}
    </Deck>
  );
});
