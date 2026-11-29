import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { IncomeKind, IncomeSource, LocalDate, MonthKey, Owner, Plan, type Overrides } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars } from '../../ui/format.ts';
import { Actions, Choice, ConfirmButton, Dialog, Field, Fields, MoneyInput, TextInput, Toggle } from '../../ui/forms.tsx';
import { cx, Icon, Segmented } from '../../ui/kit.tsx';
import { Heading, PercentInput, Problem, useFields, YearInput } from '../plan/fields.tsx';
import { giveOwnSetup, ownSetupNote, validYear } from '../plan/model.ts';
import { usePlanView } from '../plan/view.ts';
import { PRESET_ORDER, PRESETS, PRETAX_COLOR, sourceColor, TAX_COLOR, withTried, type Preset } from './model.ts';

/** What the editor is open on: a source to change, or the kind of source to add. */
export interface Editing { source?: IncomeSource; preset?: Preset }

const SCHEDULES: { label: string; values: number[] }[] = [
  { label: '4 years, even', values: [25, 25, 25, 25] }, { label: '5, 15, 40, 40', values: [5, 15, 40, 40] },
  { label: '3 years, even', values: [33.34, 33.33, 33.33] }, { label: '1 year', values: [100] },
];
const VEST_MONTHS: { label: string; months: number[] }[] = [
  { label: 'Quarterly', months: [3, 6, 9, 12] }, { label: 'Twice a year', months: [6, 12] },
  { label: 'Yearly', months: [12] }, { label: 'Monthly', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
];

/** How long a salary runs: until the plan retires you, until a last year, or one year only. */
type Span = 'open' | 'until' | 'once';
const SPANS: { value: Span; label: string }[] = [
  { value: 'open', label: 'Until retirement' }, { value: 'until', label: 'Until a last year' }, { value: 'once', label: 'One year only' },
];
type AmountMode = 'fixed' | 'salary';

function keepOverridesBefore(overrides: Overrides | undefined, year: number): Overrides | undefined {
  const kept = Object.entries(overrides ?? {}).filter(([key]) => Number(key.slice(0, 4)) < year);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

interface IncomeFields {
  preset: Preset;
  rsu: boolean;
  name: string;
  owner: Owner;
  annual: number | undefined;
  bonus: number | undefined;
  bonusMode: AmountMode;
  bonusPct: number | undefined;
  bonusStartYear: number | undefined;
  growthPct: number | undefined;
  enabled: boolean;
  startYear: number | undefined;
  span: Span;
  endYear: number | undefined;
  depositMatch: string;
  grant: number | undefined;
  grantMode: AmountMode;
  grantPct: number | undefined;
  grantSalaryId: string;
  replaceOverrides: boolean;
  vesting: (number | undefined)[];
  vestMonths: number[];
  depositAccountId: string;
}

/** What choosing a kind of source sets; what's already typed (the name, the amounts) stays. */
function presetFields(preset: Preset): Partial<IncomeFields> {
  switch (preset) {
    case 'job': return { preset, rsu: false, owner: 'me', growthPct: 3, span: 'open' };
    case 'partner': return { preset, rsu: false, owner: 'partner', growthPct: 3, span: 'open' };
    case 'side': return { preset, rsu: false, owner: 'me', growthPct: 0, span: 'open' };
    case 'once': return { preset, rsu: false, owner: 'me', growthPct: 0, span: 'once' };
    case 'rsu': return { preset, rsu: true, growthPct: 3 };
  }
}

function initial(source: IncomeSource | undefined, preset: Preset, year: number): IncomeFields {
  if (source) {
    return {
      preset: source.isRSU ? 'rsu' : source.resolvedOwner === 'partner' ? 'partner' : 'job', rsu: source.isRSU, name: source.name, owner: source.resolvedOwner,
      annual: source.annual, bonus: source.bonus, growthPct: source.growthPct, enabled: source.enabled, startYear: source.startYear,
      bonusMode: source.bonusPct === undefined ? 'fixed' : 'salary', bonusPct: source.bonusPct, bonusStartYear: source.bonusStartYear ?? source.startYear,
      span: source.endYear === undefined ? 'open' : source.endYear === source.startYear ? 'once' : 'until', endYear: source.endYear,
      depositMatch: source.depositMatch ?? '', grant: source.grant ?? 0, vesting: source.vesting ?? [25, 25, 25, 25],
      grantMode: source.grantPct === undefined ? 'fixed' : 'salary', grantPct: source.grantPct, grantSalaryId: source.grantSalaryId ?? '', replaceOverrides: false,
      vestMonths: Plan.vestMonths(source), depositAccountId: source.depositAccountId ?? '',
    };
  }
  return {
    preset, rsu: false, name: '', owner: 'me', annual: undefined, bonus: undefined, growthPct: 3, enabled: true, startYear: year, span: 'open', endYear: undefined,
    bonusMode: 'fixed', bonusPct: undefined, bonusStartYear: undefined,
    grantMode: 'fixed', grantPct: undefined, grantSalaryId: '', replaceOverrides: false,
    depositMatch: '', grant: undefined, vesting: [25, 25, 25, 25], vestMonths: Plan.defaultVestMonths.slice(), depositAccountId: '',
    ...presetFields(preset),
  };
}

/**
 * **The one income source editor.** A salary with its bonus and raises, a partner's pay, a side income, a
 * one-year income or an RSU grant with its vesting schedule: all the same record. It says where a save goes:
 * into the active scenario's own setup when it has one; otherwise into the real plan, or, if you choose so,
 * into a setup of its own that the scenario is given first.
 */
export function IncomeEditor({ editing, onClose, onAnother }: {
  editing: Editing;
  onClose: () => void;
  /** After "Add and add another": opens a fresh editor for the same kind. */
  onAnother: (preset: Preset) => void;
}) {
  const source = editing.source;
  const current = useLedger((s) => s.current);
  const scenario = useLedger((s) => s.data.activeScenario);
  const year = LocalDate.today().year;
  const [f, set] = useFields<IncomeFields>(() => initial(source, editing.preset ?? 'job', year));
  // A scenario that follows the real plan can be given its own setup first, so the source is its alone.
  const follows = scenario !== undefined && !scenario.plan;
  const [where, setWhere] = useState<'real' | 'own'>('real');
  const rsu = f.rsu;
  const start = validYear(f.startYear);
  const end = f.span === 'open' ? undefined : f.span === 'once' ? start : validYear(f.endYear);
  const fresh = !source;
  // A side or one-year income is an amount; a bonus on top of it is for salaries. A source being changed shows every field it has.
  const plain = fresh && (f.preset === 'side' || f.preset === 'once');
  const bonusFromSalary = !plain && f.bonusMode === 'salary';
  const annualGrants = f.grantMode === 'salary';
  const bonusStart = validYear(f.bonusStartYear);
  const lastGrant = validYear(f.endYear);
  const salaries = current.incomes.filter((s) => !s.isRSU && s.id !== source?.id);
  const linkedSalary = salaries.find((s) => s.id === f.grantSalaryId);
  const replaced = rsu ? source?.overrides : source?.bonusOverrides;
  const replaceFrom = rsu ? start : bonusStart;
  const hasOverridesToReplace = replaceFrom !== undefined && Object.keys(replaced ?? {}).some((key) => Number(key.slice(0, 4)) >= replaceFrom);

  /** The record these fields make. */
  const build = (): IncomeSource => {
    const base = source ?? new IncomeSource({ name: '', annual: 0, startYear: year });
    if (rsu) {
      const usual = f.vestMonths.join() === Plan.defaultVestMonths.join();
      return base.copy({
        name: f.name.trim(), kind: 'rsu', grant: f.grant ?? 0, growthPct: f.growthPct ?? 0, enabled: f.enabled, startYear: start ?? year,
        annual: 0, bonus: 0, bonusPct: undefined, bonusStartYear: undefined,
        grantPct: annualGrants ? f.grantPct : undefined, grantSalaryId: annualGrants ? linkedSalary?.id : undefined,
        owner: annualGrants ? linkedSalary?.owner : base.owner,
        endYear: annualGrants ? lastGrant : source?.isRSU && source.grantPct === undefined ? source.endYear : undefined,
        overrides: annualGrants && f.replaceOverrides && start !== undefined ? keepOverridesBefore(base.overrides, start) : base.overrides,
        vesting: f.vesting.map((v) => v ?? 0), vestMonths: usual ? undefined : f.vestMonths,
        depositAccountId: f.depositAccountId || undefined,
      });
    }
    return base.copy({
      name: f.name.trim(), kind: undefined, owner: f.owner === 'me' ? undefined : f.owner, annual: f.annual ?? 0, bonus: plain ? 0 : f.bonus ?? 0,
      bonusPct: bonusFromSalary ? f.bonusPct : undefined, bonusStartYear: bonusFromSalary ? bonusStart : undefined,
      bonusOverrides: bonusFromSalary && f.replaceOverrides && bonusStart !== undefined ? keepOverridesBefore(base.bonusOverrides, bonusStart) : base.bonusOverrides,
      grantPct: undefined, grantSalaryId: undefined,
      growthPct: f.growthPct ?? 0, enabled: f.enabled, startYear: start ?? year, endYear: end,
      depositMatch: f.depositMatch.trim() || undefined,
    });
  };
  const preview = build();
  const total = f.vesting.reduce<number>((n, v) => n + (v ?? 0), 0);
  const problem = !f.name.trim() ? 'Give it a name.'
    : start === undefined ? `Enter a start year, like ${year}.`
    : !rsu && f.span === 'until' && end === undefined ? 'The last year needs to be a year.'
    : !rsu && f.span === 'until' && end! < start ? 'The last year is before the start year.'
    : [f.annual, f.bonus, f.grant].some((v) => (v ?? 0) < 0) ? "Amounts can't be negative."
    : rsu && annualGrants && !linkedSalary ? 'Choose the salary that determines the grant.'
    : rsu && annualGrants && (f.grantPct === undefined || !Number.isFinite(f.grantPct) || f.grantPct < 0) ? 'Enter a non-negative grant percentage.'
    : rsu && annualGrants && f.endYear !== undefined && (lastGrant === undefined || lastGrant < start) ? 'Enter a last grant year on or after the first grant year.'
    : !rsu && bonusFromSalary && (f.bonusPct === undefined || !Number.isFinite(f.bonusPct) || f.bonusPct < 0) ? 'Enter a non-negative bonus percentage.'
    : !rsu && bonusFromSalary && (bonusStart === undefined || bonusStart < start || (end !== undefined && bonusStart > end)) ? 'Enter a year when this salary is active.'
    : rsu && f.vesting.length === 0 ? 'Add at least one vesting year.'
    : undefined;
  const months = VEST_MONTHS.find((v) => v.months.join() === f.vestMonths.join());
  const schedule = SCHEDULES.find((s) => s.values.join() === f.vesting.map((v) => v ?? 0).join());
  const accounts = current.liveAccounts.filter((a) => a.kind !== 'property');

  // What it comes to in its first year in the plan, with the other sources as they are.
  const sum = useMemo(() => {
    const first = Math.max(year, preview.startYear);
    const counted = preview.copy({ enabled: true });
    const settings = current.resolvedSettings;
    const data = withTried(current, [counted]);
    if (counted.isRSU) {
      for (let at = year; at <= Math.max(first, settings.projectionEndYear); at++) {
        const gross = data.grossIncome(counted, at, year);
        if (gross <= 0.5) continue;
        const taxes = gross * data.rsuTaxRate(Plan.rsuOwner(counted, data), at, year);
        return { year: at, gross, pretax: 0, taxes, kept: gross - taxes, retired: false };
      }
      return { year: first, gross: 0, pretax: 0, taxes: 0, kept: 0, retired: false };
    }
    let gross = 0, pretax = 0, taxes = 0;
    for (let m = 1; m <= 12; m++) {
      const pay = data.pay(new MonthKey(first, m), { baseYear: year, sources: [counted] });
      gross += pay.gross;
      pretax += pay.pretax;
      taxes += pay.taxes;
    }
    return { year: first, gross, pretax, taxes, kept: gross - pretax - taxes, retired: settings.isRetired(counted.resolvedOwner, first) };
  }, [current, preview, year]);
  const index = source ? current.incomes.findIndex((s) => s.id === source.id) : current.incomes.length;
  const color = sourceColor(index < 0 ? current.incomes.length : index);

  /** Saves it where it was said to go. A try of the same source is let go first, so the save is what shows. */
  const commit = (): void => {
    usePlanView.getState().discard();
    if (follows && where === 'own') giveOwnSetup(scenario);
    useLedger.getState().savePlan(build());
  };
  const remove = (): void => {
    if (!source) return;
    usePlanView.getState().discard();
    useLedger.getState().removePlan(source);
    onClose();
  };
  const own = scenario?.plan ? scenario : undefined;
  const counts = sum.gross > 0.5 && !sum.retired;
  const saveLabel = follows && where === 'own' ? (fresh ? `Add to ${scenario.name} only` : `Save in ${scenario.name} only`)
    : fresh ? (own ? `Add to ${own.name}` : follows ? 'Add to your real plan' : 'Add income') : 'Save changes';

  return (
    <Dialog open onClose={onClose} title={source ? source.name : `New income: ${PRESETS[f.preset].label.toLowerCase()}`} wide
      detail={ownSetupNote(own)}
      footer={(
        <Actions onCancel={onClose} onSave={() => { commit(); onClose(); }} saveLabel={saveLabel} disabled={!!problem}
          danger={source ? (
            <ConfirmButton label="Delete" onConfirm={remove}
              confirm={own ? `Delete it from ${own.name}?` : follows ? 'Delete it from your real plan?' : 'Delete this income for good?'} />
          ) : (
            <button type="button" className="btn btn--quiet" disabled={!!problem} onClick={() => { commit(); onAnother(f.preset); }}
              title="Saves this one and opens a new one, for a scenario with several sources.">
              <Icon name="add" />Add and add another
            </button>
          )} />
      )}>
      <div className="inc-ed">
        <div className="inc-ed__form">
          <div className="inc-ed__kind">
            {fresh
              ? <Segmented label="Kind of income" value={f.preset} onChange={(preset) => set(presetFields(preset))} options={PRESET_ORDER.map((p) => ({ value: p, label: PRESETS[p].label }))} />
              : <Segmented label="Kind of income" value={rsu ? 'rsu' : 'salary'} onChange={(kind) => set({ rsu: kind === 'rsu' })} options={IncomeKind.allCases.map((k) => ({ value: k, label: IncomeKind.label(k) }))} />}
          </div>
          <Fields>
            <Field label="Name" span={2}><TextInput value={f.name} onChange={(name) => set({ name })} autoFocus={fresh} placeholder={PRESETS[f.preset].placeholder} /></Field>
            {rsu ? (
              <>
                <Field label="Grant type">
                  <Choice value={f.grantMode} onChange={(grantMode) => set({ grantMode, replaceOverrides: false })}
                    options={[{ value: 'fixed', label: 'One fixed grant' }, { value: 'salary', label: 'Annual % of base salary' }]} />
                </Field>
                {annualGrants ? (
                  <>
                    <Field label="Salary for grants">
                      <Choice value={linkedSalary?.id ?? ''} onChange={(grantSalaryId) => set({ grantSalaryId })}
                        options={[{ value: '', label: 'Choose salary' }, ...salaries.map((s) => ({ value: s.id, label: s.name }))]} />
                    </Field>
                    <Field label="Annual grant (% of base salary)"><PercentInput value={f.grantPct} onChange={(grantPct) => set({ grantPct })} /></Field>
                  </>
                ) : <Field label="Grant value"><MoneyInput value={f.grant} onChange={(grant) => set({ grant })} /></Field>}
                <Field label="Expected stock growth a year"><PercentInput value={f.growthPct} onChange={(growthPct) => set({ growthPct })} /></Field>
              </>
            ) : (
              <>
                <Field label={plain ? (f.span === 'once' ? 'Amount, before tax' : 'Amount a year, before tax') : 'Yearly salary'}><MoneyInput value={f.annual} onChange={(annual) => set({ annual })} /></Field>
                {f.span !== 'once' && <Field label={plain ? 'Change each year' : 'Raise each year'}><PercentInput value={f.growthPct} onChange={(growthPct) => set({ growthPct })} /></Field>}
                <Field label="Whose income"><Choice value={f.owner} onChange={(owner) => set({ owner })} options={Owner.allCases.map((o) => ({ value: o, label: Owner.label(o) }))} /></Field>
                {!plain && (
                  <>
                    <Field label="Bonus type">
                      <Choice value={f.bonusMode} onChange={(bonusMode) => set({ bonusMode, bonusStartYear: f.bonusStartYear ?? Math.max(year, start ?? year), replaceOverrides: false })}
                        options={[{ value: 'fixed', label: 'Fixed amount' }, { value: 'salary', label: '% of base salary' }]} />
                    </Field>
                    {bonusFromSalary ? (
                      <>
                        <Field label="Yearly bonus (% of base salary)"><PercentInput value={f.bonusPct} onChange={(bonusPct) => set({ bonusPct })} /></Field>
                        <Field label="Percentage starts"><YearInput value={f.bonusStartYear} onChange={(bonusStartYear) => set({ bonusStartYear, replaceOverrides: false })} /></Field>
                      </>
                    ) : <Field label="Yearly bonus"><MoneyInput value={f.bonus} onChange={(bonus) => set({ bonus })} /></Field>}
                  </>
                )}
              </>
            )}
          </Fields>

          {rsu ? (
            <>
              <Heading detail={`${total.toLocaleString('en-US', { maximumFractionDigits: 2 })}% in all`}>Vesting</Heading>
              <Fields>
                <Field label={annualGrants ? 'First grant year' : 'First vest year'}><YearInput value={f.startYear} onChange={(startYear) => set({ startYear, replaceOverrides: false })} /></Field>
                {annualGrants && (
                  <Field label="Last grant year (optional)" hint="Vesting starts in the grant year. New grants stop when the linked salary ends or its owner retires.">
                    <YearInput value={f.endYear} onChange={(endYear) => set({ endYear })} />
                  </Field>
                )}
                <Field label="Schedule">
                  <Choice value={schedule?.label ?? 'custom'} onChange={(label) => { const s = SCHEDULES.find((x) => x.label === label); if (s) set({ vesting: s.values.slice() }); }}
                    options={[...SCHEDULES.map((s) => ({ value: s.label, label: s.label })), ...(schedule ? [] : [{ value: 'custom', label: 'Your own' }])]} />
                </Field>
              </Fields>
              <div className="inc-vest">
                {f.vesting.map((v, i) => (
                  <div key={i} className="inc-vest__row">
                    <span className="num">{(start ?? year) + i}</span>
                    <PercentInput value={v} onChange={(next) => set({ vesting: f.vesting.map((x, j) => (j === i ? next : x)) })} />
                    <span className="num muted">{compact(Plan.vest(preview.copy({ enabled: true }), (start ?? year) + i, year, current))}</span>
                    <button type="button" className="iconbtn" aria-label={`Remove ${(start ?? year) + i}`} title="Remove this year"
                      onClick={() => set({ vesting: f.vesting.filter((_, j) => j !== i) })}><Icon name="close" /></button>
                  </div>
                ))}
                <div><button type="button" className="btn btn--small" onClick={() => set({ vesting: [...f.vesting, 0] })}><Icon name="add" />Add a year</button></div>
              </div>
              {Math.abs(total - 100) > 0.05 && <p className="small warn"><Icon name="warning" fill /> The schedule adds up to {total.toLocaleString('en-US', { maximumFractionDigits: 2 })}%, not 100%.</p>}
              <Fields>
                <Field label="Shares vest">
                  <Choice value={months?.label ?? 'custom'} onChange={(label) => { const m = VEST_MONTHS.find((x) => x.label === label); if (m) set({ vestMonths: m.months.slice() }); }}
                    options={[...VEST_MONTHS.map((m) => ({ value: m.label, label: m.label })), ...(months ? [] : [{ value: 'custom', label: 'In its own months' }])]} />
                </Field>
                <Field label="Shares go into">
                  <Choice value={f.depositAccountId} onChange={(depositAccountId) => set({ depositAccountId })}
                    options={[{ value: '', label: 'The first brokerage account' }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]} />
                </Field>
              </Fields>
            </>
          ) : (
            <>
              <Heading>The years it runs</Heading>
              <Fields>
                <Field label="How long"><Choice value={f.span} onChange={(span) => set({ span, endYear: span === 'until' ? f.endYear ?? (start ?? year) + 5 : f.endYear })} options={SPANS} /></Field>
                <Field label={f.span === 'once' ? 'The year' : 'Starts'}><YearInput value={f.startYear} onChange={(startYear) => set({ startYear })} /></Field>
                {f.span === 'until' && <Field label="Last year"><YearInput value={f.endYear} onChange={(endYear) => set({ endYear })} /></Field>}
              </Fields>
              <Field label="Bank deposit name">
                <TextInput value={f.depositMatch} onChange={(depositMatch) => set({ depositMatch: depositMatch.toUpperCase() })} placeholder="ACME PAYROLL" />
              </Field>
            </>
          )}
          {(rsu ? annualGrants : bonusFromSalary) && hasOverridesToReplace && (
            <Toggle value={f.replaceOverrides} onChange={(replaceOverrides) => set({ replaceOverrides })}
              label={`Replace manual ${rsu ? 'vest' : 'bonus'} amounts from ${replaceFrom}`}
              hint="Manual amounts take precedence until you replace them." />
          )}
          <Toggle value={f.enabled} onChange={(enabled) => set({ enabled })} label="Included in the plan" />
          <Problem>{problem}</Problem>
        </div>

        <aside className="inc-ed__side">
          <div className="inc-sum" style={{ '--c': color } as CSSProperties}>
            <div className="inc-sum__head">
              <h3 className="title">What it comes to</h3>
              {counts && <span className="small muted num">in {sum.year}{sum.year > year ? ', its first year' : ''}</span>}
            </div>
            {counts ? (
              <>
                <div className="inc-sum__bar" aria-hidden="true">
                  <span className="inc-hatch" style={{ flexGrow: sum.kept }} />
                  {sum.pretax > 0.5 && <span className="inc-hatch" style={{ flexGrow: sum.pretax, '--c': PRETAX_COLOR } as CSSProperties} />}
                  <span className="inc-hatch" style={{ flexGrow: sum.taxes, '--c': TAX_COLOR } as CSSProperties} />
                </div>
                <dl className="inc-sum__lines">
                  <div className="inc-sum__line"><dt>{rsu ? 'Vests' : 'Earned, before anything leaves'}</dt><dd className="num">{dollars(sum.gross)}</dd></div>
                  <div className="inc-sum__line"><dt><span className="inc-dot" style={{ background: TAX_COLOR }} />Taxes</dt><dd className="num">−{dollars(sum.taxes)}</dd></div>
                  {sum.pretax > 0.5 && <div className="inc-sum__line"><dt><span className="inc-dot" style={{ background: PRETAX_COLOR }} />Its share of the 401k and HSA</dt><dd className="num">−{dollars(sum.pretax)}</dd></div>}
                  <div className="inc-sum__line inc-sum__line--strong"><dt><span className="inc-dot" style={{ background: color }} />{rsu ? 'Goes to savings' : 'Reaches the bank'}</dt><dd className="num">{dollars(sum.kept)}</dd></div>
                  {!rsu && <div className="inc-sum__line"><dt>which is, a month</dt><dd className="num">{dollars(sum.kept / 12)}</dd></div>}
                </dl>
              </>
            ) : (
              <p className="small muted">
                {sum.retired ? `The plan retires you before ${sum.year}, so this pays nothing.`
                  : rsu ? 'No vests are projected with these settings.' : 'Type an amount.'}
              </p>
            )}
            {!f.enabled && <p className="small warn"><Icon name="visibility_off" /> Left out of the plan.</p>}
          </div>

          {follows && (
            <div className="inc-where" role="radiogroup" aria-label="Where this income goes">
              <div className="inc-where__head"><h3 className="title">Where it goes</h3></div>
              <button type="button" role="radio" aria-checked={where === 'real'} className={cx('inc-where__opt', where === 'real' && 'inc-where__opt--on')} onClick={() => setWhere('real')}>
                <Icon name={where === 'real' ? 'radio_button_checked' : 'radio_button_unchecked'} fill={where === 'real'} />
                <strong>Your real plan</strong>
              </button>
              <button type="button" role="radio" aria-checked={where === 'own'} className={cx('inc-where__opt', where === 'own' && 'inc-where__opt--on')} onClick={() => setWhere('own')}>
                <Icon name={where === 'own' ? 'radio_button_checked' : 'radio_button_unchecked'} fill={where === 'own'} />
                <strong>{scenario.name} only</strong>
              </button>
            </div>
          )}
        </aside>
      </div>
    </Dialog>
  );
}
