import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { AccountFlow, LocalDate, type Bucket, type ProjectedAccount, type ProjectionPoint, type ProjectionResult } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Grid, type GridCell, type GridColumn, type GridRow } from '../../ui/grid.tsx';
import { cx, Panel } from '../../ui/kit.tsx';
import { useRoute } from '../router.ts';
import { AccountsPanel, GrowthTable } from '../plan/Accounts.tsx';
import { GROWTH_GROUPS, LAYERS, pointLabel } from '../plan/model.ts';
import { ScenarioPick } from '../plan/Head.tsx';
import '../plan/plan.css.js';
import './accounts.css.js';

/** A kind of account's year: what went in (from you, and the employer's match), what it earned, what came out, and where it ended. */
interface KindYear { put: number; matched: number; growth: number; withdrawn: number; value: number }

/** Every account of a kind, added up for one point of the projection. */
function kindYear(p: ProjectionPoint, accounts: ProjectedAccount[]): KindYear {
  const out: KindYear = { put: 0, matched: 0, growth: 0, withdrawn: 0, value: 0 };
  for (const a of accounts) {
    const f = p.accounts.get(a.id) ?? new AccountFlow();
    out.put += f.added - f.matched;
    out.matched += f.matched;
    out.growth += f.growth;
    out.withdrawn += f.withdrawn;
    out.value += f.balance;
  }
  return out;
}

const kinds = (result: ProjectionResult): Bucket[] =>
  GROWTH_GROUPS.map((g) => g.bucket).filter((b) => result.accounts.some((a) => a.bucket === b));
const titleOf = (b: Bucket): string => GROWTH_GROUPS.find((g) => g.bucket === b)?.title ?? b;
const colorOf = (b: Bucket): string => LAYERS.find((l) => l.id === b)?.color ?? 'var(--ink-2)';

/**
 * Accounts: what each kind of account takes in, earns, pays out and is worth, year by year. The stage holds
 * today's total and a tile per kind with this year's flows (press one to open its accounts in the table at the
 * bottom); under it every kind side by side through the years, then the accounts themselves and each one's
 * own figures. `/accounts/<kind>` opens on a kind.
 */
export default function Accounts() {
  const data = useLedger((s) => s.data);
  const current = useLedger((s) => s.current);
  const projection = useLedger((s) => s.projection);
  const wanted = useRoute((s) => s.rest[0]);
  const result = useMemo(() => projection(data.activeScenario), [projection, data]);
  const year = LocalDate.today().year;
  const shown = kinds(result);
  const [bucket, setBucket] = useState<Bucket>(() => (shown.includes(wanted as Bucket) ? (wanted as Bucket) : shown[0] ?? 'retirement'));
  const thisYear = result.point(year) ?? result.end;
  const total = current.liveAccounts.filter((a) => !a.isHeld(year)).reduce((n, a) => n + a.balance, 0);

  return (
    <div className="ac">
      <section className="stage ac-top" aria-label="Accounts">
        <div className="ac-top__head">
          <div className="ac-top__lead">
            <h1 className="title">Accounts</h1>
            <div className="display ac-top__figure num">{compact(total)}</div>
            <p className="ac-top__caption">in your accounts today{data.heldTotal > 0.5 ? `, ${compact(data.heldTotal)} more not counted yet` : ''}</p>
          </div>
          <ScenarioPick />
        </div>
        <div className="ac-tiles" role="group" aria-label="Kinds of account">
          {shown.map((b, n) => {
            const k = kindYear(thisYear, result.accounts.filter((a) => a.bucket === b));
            return (
              <button key={b} type="button" className={cx('ac-tile', bucket === b && 'ac-tile--on')} style={{ '--c': colorOf(b), '--n': n } as CSSProperties}
                aria-pressed={bucket === b} onClick={() => setBucket(b)}>
                <span className="ac-tile__name">{titleOf(b)}</span>
                <span className="ac-tile__value figure num">{compact(k.value)}</span>
                <span className="ac-tile__label label">by the end of {thisYear.year}</span>
                <dl className="ac-tile__flows">
                  <div><dt>Put in</dt><dd className="num">{compact(k.put)}</dd></div>
                  {k.matched > 0.5 && <div><dt>Employer</dt><dd className="num">{compact(k.matched)}</dd></div>}
                  <div><dt>Growth</dt><dd className={cx('num', k.growth < -0.5 && 'neg')}>{compact(k.growth)}</dd></div>
                  <div><dt>Withdrawn</dt><dd className={cx('num', k.withdrawn > 0.5 && 'neg')}>{k.withdrawn > 0.5 ? `−${compact(k.withdrawn)}` : '–'}</dd></div>
                </dl>
              </button>
            );
          })}
        </div>
      </section>

      <div className="band band--fill" style={{ '--cols': 'minmax(0, 1fr)', '--min': '26rem' } as CSSProperties}>
        <KindsTable result={result} kinds={shown} />
      </div>
      <div className="band band--fill" style={{ '--cols': 'minmax(0, 0.42fr) minmax(0, 2fr)', '--min': '34rem' } as CSSProperties}>
        <AccountsPanel />
        <GrowthTable result={result} bucket={bucket} onBucket={setBucket} />
      </div>
    </div>
  );
}

/**
 * Every kind of account side by side through the years: put in, the employer's match, growth, withdrawn, value.
 * A kind's value is all of it; the total leaves out an account held back until a later year (a 401k until
 * 2065), as net worth does, until that year.
 */
function KindsTable({ result, kinds: shown }: { result: ProjectionResult; kinds: Bucket[] }) {
  const current = useLedger((s) => s.current);
  const table = useMemo(() => {
    const sources = new Map(current.accounts.map((a) => [a.id, a]));
    const heldIn = (p: ProjectionPoint): { amount: number; until: number } => {
      let amount = 0, until = 0;
      for (const a of result.accounts) {
        const source = sources.get(a.id);
        if (!source?.isHeld(p.year)) continue;
        amount += (p.accounts.get(a.id) ?? new AccountFlow()).balance;
        until = Math.max(until, source.heldUntil ?? 0);
      }
      return { amount, until };
    };
    const groups = shown.map((b) => ({ b, accounts: result.accounts.filter((a) => a.bucket === b) }));
    const matched = (b: Bucket) => result.points.some((p) => kindYear(p, groups.find((g) => g.b === b)!.accounts).matched > 0.5);
    const columns: GridColumn[] = [];
    for (const { b } of groups) {
      const sub = titleOf(b);
      columns.push({ key: `${b}.put`, label: 'Put in', sub, divide: true });
      if (matched(b)) columns.push({ key: `${b}.matched`, label: 'Employer', sub });
      columns.push({ key: `${b}.growth`, label: 'Growth', sub }, { key: `${b}.out`, label: 'Withdrawn', sub }, { key: `${b}.value`, label: 'Value', sub });
    }
    columns.push({ key: 'total', label: 'Value', sub: 'in all', divide: true });
    const money = (v: number): string => (Math.abs(v) < 0.5 ? '–' : compact(v));
    const rows: GridRow[] = result.points.map((p) => {
      const cells = new Map<string, GridCell>();
      let total = 0;
      for (const { b, accounts } of groups) {
        const k = kindYear(p, accounts);
        total += k.value;
        if (!p.isNow) {
          cells.set(`${b}.put`, { text: money(k.put), title: dollars(k.put) });
          cells.set(`${b}.matched`, { text: money(k.matched), title: dollars(k.matched) });
          cells.set(`${b}.growth`, { text: money(k.growth), title: dollars(k.growth), tone: k.growth < -0.5 ? 'neg' : undefined });
          cells.set(`${b}.out`, { text: k.withdrawn > 0.5 ? `−${compact(k.withdrawn)}` : '–', title: dollars(k.withdrawn), tone: k.withdrawn > 0.5 ? 'neg' : undefined });
        }
        cells.set(`${b}.value`, { text: money(k.value), title: dollars(k.value), strong: true });
      }
      // What can't be used yet stays out of the total until its year.
      const held = heldIn(p);
      const counted = total - held.amount;
      cells.set('total', {
        text: money(counted), strong: true,
        title: held.amount > 0.5 ? `${dollars(counted)}; leaves out ${dollars(held.amount)} held back until as late as ${held.until}` : dollars(counted),
      });
      return {
        key: String(p.index), label: pointLabel(p),
        detail: p.isNow ? 'today' : p.months < 12 ? `${p.months} months` : p.retired ? 'retired' : undefined,
        cells: columns.map((c) => cells.get(c.key) ?? { text: '' }),
      };
    });
    return { columns, rows };
  }, [result, shown, current]);
  return (
    <Panel title="Every kind, year by year" scroll className="ac-kinds">
      <Grid columns={table.columns} rows={table.rows} first="5.25rem" width="5.5rem" corner="Year" />
    </Panel>
  );
}
