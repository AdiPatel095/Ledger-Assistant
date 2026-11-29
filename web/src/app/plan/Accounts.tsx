import { useMemo, useState } from '@ledger/view';
import {
  Account, AccountFlow, AccountKind, LocalDate, Owner,
  type Bucket, type LedgerData, type ProjectedAccount, type ProjectionPoint, type ProjectionResult,
} from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, percent } from '../../ui/format.ts';
import { Actions, Choice, ConfirmButton, Dialog, Field, Fields, MoneyInput, TextInput, Toggle } from '../../ui/forms.tsx';
import { Grid, type GridCell, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { columns, cx, Icon, Panel, Row, RowsTotal, Segmented } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { CellEditor, type CellEdit } from './CellEditor.tsx';
import { Heading, PercentInput, Problem, useFields, YearInput } from './fields.tsx';
import {
  cell, contributionEdit, describeAccount, GROWTH_GROUPS, LAYERS, periodId, periodLabel, periods, plannedContribution, validYear, type Period,
  growthTable,
} from './model.ts';

/**
 * An account's balance, name, kind, whether it's archived and the year it counts from are facts, the same in every scenario. Its
 * return, contributions and whose pay it comes from are plan inputs, which a scenario with its own setup
 * keeps its own copy of. So a save writes the plan's side where plan edits go, and the facts for real.
 */
function saveAccount(next: Account): void {
  const { data, save, savePlan } = useLedger.getState();
  const real = data.accounts.find((a) => a.id === next.id);
  if (!real && !data.activeScenario?.plan?.accounts.some((a) => a.id === next.id)) {
    // A new account is a real one; scenarios with their own setup pick it up from there.
    save(next.copy({ sortOrder: Math.max(0, ...data.accounts.map((a) => a.sortOrder)) + 1 }));
    return;
  }
  savePlan(next);
  if (data.activeScenario?.plan && real && (real.balance !== next.balance || real.name !== next.name || real.kind !== next.kind || real.archived !== next.archived
    || real.availableFromYear !== next.availableFromYear || real.follows !== next.follows)) {
    save(real.copy({ balance: next.balance, name: next.name, kind: next.kind, archived: next.archived, availableFromYear: next.availableFromYear, follows: next.follows }));
  }
}

function deleteAccount(account: Account): void {
  const { data, remove, removePlan } = useLedger.getState();
  const real = data.accounts.find((a) => a.id === account.id);
  if (!data.activeScenario?.plan) return remove(account);
  removePlan(account);
  if (real) remove(real);
}

/** The accounts the plan starts from, by kind, each balance to the same scale. */
export function AccountsPanel() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const go = useRoute((s) => s.go);
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  const [archived, setArchived] = useState(false);
  const year = LocalDate.today().year;
  const accounts = current.accounts.filter((a) => archived || !a.archived);
  const most = Math.max(1, ...accounts.map((a) => a.balance));
  const hidden = current.accounts.length - current.liveAccounts.length;
  return (
    <Panel title="Accounts" scroll
      action={(
        <>
          <button type="button" className="btn btn--small" onClick={() => setEditing('new')}><Icon name="add" />Add</button>
        </>
      )}>
      {accounts.length === 0 && <p className="empty">No accounts yet. Add what you have in the bank, invested and set aside for retirement.</p>}
      {LAYERS.map((layer) => {
        const items = accounts.filter((a) => AccountKind.bucket(a.kind) === layer.id);
        if (!items.length) return null;
        return (
          <div key={layer.id} className="pl-group">
            <Heading detail={dollars(items.filter((a) => !a.archived && !a.isHeld(year)).reduce((n, a) => n + a.balance, 0))}>{layer.label}</Heading>
            <div className="rows" style={columns(1, '6.5rem')}>
              {items.map((a) => (
                <Row key={a.id} dot={layer.color} name={<span className={cx(a.archived && 'muted')}>{a.name}</span>} detail={describeAccount(a, current, year)}
                  values={[{ text: dollars(a.balance), strong: true, tone: a.archived || a.isHeld(year) ? 'muted' : undefined }]}
                  fraction={Math.max(0, a.balance) / most} barTone={layer.color} onClick={() => setEditing(a)} />
              ))}
            </div>
          </div>
        );
      })}
      {(data.debtTotal > 0.5 || current.loansTotal > 0.5 || current.ownedTotal > 0.5) && (
        <div className="rows" style={columns(1, '6.5rem')}>
          {current.ownedTotal > 0.5 && <Row name="Bought with life events" values={[{ text: dollars(current.ownedTotal), strong: true }]} onClick={() => go('events')} />}
          {data.debtTotal > 0.5 && <Row name="Debts" values={[{ text: `−${dollars(data.debtTotal)}`, tone: 'neg', strong: true }]} onClick={() => go('goals')} />}
          {current.loansTotal > 0.5 && <Row name="Loans" values={[{ text: `−${dollars(current.loansTotal)}`, tone: 'neg', strong: true }]} onClick={() => go('events')} />}
          <RowsTotal label="Net worth" values={[{ text: dollars(current.netWorth), tone: current.netWorth < 0 ? 'neg' : undefined }]} />
        </div>
      )}
      {hidden > 0 && <Toggle value={archived} onChange={setArchived} label={`Show ${hidden} archived`} />}
      <p className="tiny muted">{dollars(data.assetsTotal)} in all today{data.heldTotal > 0.5 ? `, with ${dollars(data.heldTotal)} more in accounts that don't count yet` : ''}.</p>
      {editing && <AccountEditor account={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

interface AccountFields {
  name: string;
  kind: AccountKind;
  balance: number | undefined;
  returnPct: number | undefined;
  owner: Owner;
  payPct: number | undefined;
  /** A 401k: the employer's match, as a percent of what's put in. */
  matchPct: number | undefined;
  /** An HSA: put in the IRS family limit, shared by pay. */
  maxOut: boolean;
  annualContribution: number | undefined;
  contributionGrowthPct: number | undefined;
  availableFromYear: number | undefined;
  /** The balance follows the Robinhood account's value instead of being typed. */
  follows: boolean;
}

export function AccountEditor({ account, onClose }: { account: Account | undefined; onClose: () => void }) {
  const [f, set] = useFields<AccountFields>(() => ({
    name: account?.name ?? '', kind: account?.kind ?? 'checking', balance: account?.balance ?? 0,
    returnPct: account?.returnPct ?? AccountKind.defaultReturnPct('checking'), owner: account?.resolvedOwner ?? 'me',
    payPct: account?.payPct, matchPct: account?.matchPct, maxOut: account?.maxOut ?? false, annualContribution: account?.annualContribution ?? 0, contributionGrowthPct: account?.contributionGrowthPct ?? 0,
    availableFromYear: account?.availableFromYear, follows: account?.follows === 'robinhood',
  }));
  // Only an investment account can stand for the brokerage, and only one at a time.
  const canFollow = AccountKind.bucket(f.kind) === 'invested';
  const following = canFollow && f.follows;
  const payroll = f.kind === 'retirement' || f.kind === 'hsa';
  // Left blank, it counts from the year its owner can take money out without penalty (60 for a 401k, 65 for an HSA).
  const settings = useLedger((s) => s.data).resolvedSettings;
  const born = f.owner === 'partner' ? settings.partnerBirthYear : settings.birthYear;
  const access = payroll && born !== undefined ? born + (f.kind === 'hsa' ? 65 : 60) : undefined;
  const maxed = f.kind === 'hsa' && f.maxOut;
  const fromPay = payroll && (maxed || (f.payPct ?? 0) > 0);
  const problem = !f.name.trim() ? 'Give it a name.'
    : (f.annualContribution ?? 0) < 0 || (f.payPct ?? 0) < 0 ? "A contribution can't be negative."
    : (f.payPct ?? 0) > 100 ? "More than 100% of pay can't go in."
    : (f.matchPct ?? 0) < 0 || (f.matchPct ?? 0) > 300 ? 'The match needs to be 0% to 300%.'
    : payroll && f.availableFromYear !== undefined && validYear(f.availableFromYear) === undefined ? 'The year it counts from needs to be a year, or blank.'
    : undefined;
  const build = (): Account => (account ?? new Account({ name: '', kind: f.kind })).copy({
    name: f.name.trim(), kind: f.kind, balance: f.balance ?? 0, returnPct: f.returnPct ?? 0,
    owner: payroll && f.owner === 'partner' ? 'partner' : undefined, payPct: payroll && !maxed && (f.payPct ?? 0) > 0 ? f.payPct : undefined,
    matchPct: f.kind === 'retirement' && (f.payPct ?? 0) > 0 && (f.matchPct ?? 0) > 0 ? f.matchPct : undefined, maxOut: maxed ? true : undefined,
    annualContribution: f.annualContribution ?? 0, contributionGrowthPct: f.contributionGrowthPct ?? 0,
    availableFromYear: payroll ? f.availableFromYear : undefined, follows: following ? 'robinhood' : undefined,
  });
  const saveIt = () => {
    const next = build();
    // The brokerage's value belongs to one account: another that followed it lets go.
    if (following) for (const other of useLedger.getState().data.accounts) if (other.id !== next.id && other.follows === 'robinhood') saveAccount(other.copy({ follows: undefined }));
    saveAccount(next);
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title={account ? account.name : 'New account'} wide
      footer={(
        <Actions onCancel={onClose} onSave={saveIt} saveLabel={account ? 'Save changes' : 'Add account'} disabled={!!problem}
          danger={account && (
            <>
              <ConfirmButton label="Delete" confirm="Delete this account for good?" onConfirm={() => { deleteAccount(account); onClose(); }} />
              <button type="button" className="btn btn--quiet" onClick={() => { saveAccount(account.copy({ archived: !account.archived })); onClose(); }}>
                <Icon name={account.archived ? 'unarchive' : 'archive'} />{account.archived ? 'Restore' : 'Archive'}
              </button>
            </>
          )} />
      )}>
      <Fields>
        <Field label="Name" span={2}><TextInput value={f.name} onChange={(name) => set({ name })} autoFocus={!account} placeholder="Savings" /></Field>
        <Field label="Kind">
          <Choice value={f.kind} options={AccountKind.allCases.map((k) => ({ value: k, label: AccountKind.label(k) }))}
            onChange={(kind) => set(account ? { kind } : { kind, returnPct: AccountKind.defaultReturnPct(kind) })} />
        </Field>
        <Field label="Balance today">
          {following ? <p className="pl-follows figure num">{dollars(f.balance ?? 0)}</p> : <MoneyInput value={f.balance} onChange={(balance) => set({ balance })} />}
        </Field>
      </Fields>
      {canFollow && <Toggle value={f.follows} onChange={(follows) => set({ follows })} label="Follow my Robinhood account" />}
      <Heading>In the projection</Heading>
      <Fields>
        <Field label={f.kind === 'property' ? 'Appreciation a year' : 'Expected return a year'}><PercentInput value={f.returnPct} onChange={(returnPct) => set({ returnPct })} /></Field>
        {payroll && (
          <Field label="From whose paycheck"><Choice value={f.owner} onChange={(owner) => set({ owner })} options={Owner.allCases.map((o) => ({ value: o, label: Owner.label(o) }))} /></Field>
        )}
        {payroll && !maxed && <Field label="From each paycheck"><PercentInput value={f.payPct} onChange={(payPct) => set({ payPct })} /></Field>}
        {f.kind === 'retirement' && (f.payPct ?? 0) > 0 && (
          <Field label="Employer match"><PercentInput value={f.matchPct} onChange={(matchPct) => set({ matchPct })} /></Field>
        )}
        {!fromPay && <Field label="Yearly contribution"><MoneyInput value={f.annualContribution} onChange={(annualContribution) => set({ annualContribution })} /></Field>}
        {!fromPay && (f.annualContribution ?? 0) > 0 && (
          <Field label="Contribution grows each year"><PercentInput value={f.contributionGrowthPct} onChange={(contributionGrowthPct) => set({ contributionGrowthPct })} /></Field>
        )}
        {payroll && (
          <Field label="Counts from the year">
            <YearInput value={f.availableFromYear} onChange={(availableFromYear) => set({ availableFromYear })} placeholder={access !== undefined ? String(access) : 'Year'} />
          </Field>
        )}
      </Fields>
      {f.kind === 'hsa' && <Toggle value={f.maxOut} onChange={(maxOut) => set({ maxOut })} label="Put in the IRS limit" />}
      <Problem>{problem}</Problem>
    </Dialog>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

interface Editing { account: Account; period: Period }

/**
 * Account growth by period, one kind of account at a time: what the plan puts in, everything that went in,
 * what it earned, what was drawn out, and where the balance ends. The planned contribution of a period can
 * be pressed to change it.
 */
export function GrowthTable({ result, bucket: chosen, onBucket }: {
  result: ProjectionResult;
  /** The kind of account shown, when the screen chooses it; else the table keeps its own. */
  bucket?: Bucket;
  onBucket?: (bucket: Bucket) => void;
}) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const [own, setOwn] = useState<Bucket>('retirement');
  const bucket = chosen ?? own;
  const setBucket = onBucket ?? setOwn;
  const [editing, setEditing] = useState<Editing | null>(null);
  const today = LocalDate.today();
  const base = today.year;
  const s = data.resolvedSettings;
  const shownGroups = GROWTH_GROUPS.filter((g) => g.bucket !== 'property' || result.accounts.some((a) => a.bucket === 'property'));
  const group = shownGroups.find((g) => g.bucket === bucket) ?? shownGroups[0];
  const list = useMemo(() => periods(base, s.projectionEndYear), [base, s.projectionEndYear]);
  const accounts = useMemo(() => result.accounts.filter((a) => a.bucket === group.bucket), [result, group.bucket]);
  const table = useMemo(() => build(data, result, accounts, list, today), [data, result, accounts, list, today.toString()]); // eslint-disable-line react-hooks/exhaustive-deps

  function open(row: GridRow, column: GridColumn) {
    const period = list.find((p) => periodId(p) === row.key);
    const account = data.accounts.find((a) => `${a.id}.plan` === column.key);
    if (period && account) setEditing({ account, period });
  }
  const edit = ({ account, period }: Editing): CellEdit => contributionEdit(data, account, period, base, savePlan);

  return (
    <Panel title="Account growth by period" detail={`${today.year} to ${s.projectionEndYear}`} scroll className="pl-table"
      action={<Segmented label="Kind of account" value={group.bucket} onChange={setBucket} options={shownGroups.map((g) => ({ value: g.bucket, label: g.title }))} />}>
      {accounts.length === 0
        ? <p className="empty">No {group.title.toLowerCase()} accounts in this plan. Add one in Accounts, or tell LEA about it.</p>
        : <Grid columns={table.columns} rows={table.rows} first="6.75rem" width="6.5rem" corner="Period" onCell={open} />}
      {editing && <CellEditor edit={edit(editing)} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

/** The table's columns and rows, from the shared model. */
const build = growthTable;
