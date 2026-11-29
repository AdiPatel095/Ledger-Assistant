import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from '@ledger/view';
import { Account, IncomeSource, LifeEvent, LocalDate, Settings, type LedgerData, type Scenario, type SettingsInit } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, percent } from '../../ui/format.ts';
import { Actions, Dialog, Field, Fields, MoneyInput, Toggle } from '../../ui/forms.tsx';
import { columns, cx, Icon, Panel, Row } from '../../ui/kit.tsx';
import { Heading, PercentInput, Problem, useFields, YearInput } from './fields.tsx';
import {
  adjustLevers, layerColor, ownSetupNote, recordLevers, RETURN_KINDS, taxSummary, RETURN_NOUN, returnLevers, returnsOf, settingLevers, signed, useOwnSetup, validYear,
} from './model.ts';
import { keepPointer } from './motion.ts';
import { usePlanSettings, usePlanView, type Draft } from './view.ts';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * One assumption you can feel: drag it and the plan on the stage redraws as it moves. Nothing is saved
 * until the change is kept. The solid part is the saved value; the hatched stretch is the change being tried.
 */
function Lever({ label, value, saved, min, max, step, format, onChange, off, dot, onHot, children }: {
  label: string;
  value: number;
  saved: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
  /** Shown in place of the value when the assumption isn't in use ("each account's own"). */
  off?: string;
  /** The color of the chart layer this assumption moves. */
  dot?: string;
  /** The pointer or the keyboard is on the lever (true) or has left it. */
  onHot?: (on: boolean) => void;
  children?: ReactNode;
}) {
  const held = useRef(false);
  const [dragging, setDragging] = useState(false);
  const lo = Math.min(min, saved, value), hi = Math.max(max, saved, value);
  const share = (v: number): number => clamp((v - lo) / (hi - lo), 0, 1);
  const snap = (v: number): number => clamp(Math.round(v / step) * step, lo, hi);
  const read = (e: PointerEvent<HTMLDivElement>): number => {
    const box = e.currentTarget.getBoundingClientRect();
    return snap(lo + clamp((e.clientX - box.left) / box.width, 0, 1) * (hi - lo));
  };
  const changed = !off && Math.abs(value - saved) > step / 1000;
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const by = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'PageDown' ? -10 : e.key === 'PageUp' ? 10 : 0;
    if (!by) return;
    e.preventDefault();
    onChange(snap(value + by * step));
  }
  return (
    <div className={cx('pl-lever', changed && 'pl-lever--changed', dragging && 'pl-lever--held', !!off && 'pl-lever--off')}
      onPointerEnter={onHot && (() => onHot(true))} onPointerLeave={onHot && (() => onHot(false))}
      onFocus={onHot && (() => onHot(true))} onBlur={onHot && (() => onHot(false))}>
      <div className="pl-lever__line">
        {dot && <span className="pl-lever__dot" style={{ background: dot }} />}
        <span className="pl-lever__label truncate">{label}</span>
        {changed && <button type="button" className="pl-lever__was tiny" onClick={() => onChange(saved)} title="Put it back">was {format(saved)}</button>}
        {children}
        <span className="pl-lever__value figure num">{off ?? format(value)}</span>
      </div>
      <div className="pl-lever__track" role="slider" tabIndex={off ? -1 : 0} aria-label={label} aria-disabled={!!off}
        aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={value} aria-valuetext={off ?? format(value)}
        style={{ '--v': share(value), '--s': share(saved) } as CSSProperties}
        onPointerDown={(e) => {
          if (off || e.button !== 0) return;
          keepPointer(e.currentTarget, e.pointerId);
          held.current = true;
          setDragging(true);
          onChange(read(e));
        }}
        onPointerMove={(e) => {
          if (!held.current) return;
          const next = read(e);
          if (next !== value) onChange(next);
        }}
        onPointerUp={() => { held.current = false; setDragging(false); }}
        onPointerCancel={() => { held.current = false; setDragging(false); }}
        onDoubleClick={() => onChange(saved)} onKeyDown={keys}>
        <span className="pl-lever__rail" />
        <span className="pl-lever__fill" />
        <span className="pl-lever__try" />
        <span className="pl-lever__run pl-lever__run--saved"><span className="pl-lever__mark" /></span>
        <span className="pl-lever__run"><span className="pl-lever__thumb" /></span>
      </div>
    </div>
  );
}

/** What a draft changes, as short phrases: "retire in 2051", "income +10%". */
export function describeDraft(draft: Draft, current: LedgerData, scenario: Scenario | undefined): string[] {
  const out: string[] = [];
  for (const r of draft.records) {
    if (r instanceof Settings) {
      const was = current.resolvedSettings;
      const age = (born: number | undefined, y: number): string => (born !== undefined ? `at ${y - born}` : `in ${y}`);
      if (r.retirementYear !== was.retirementYear) out.push(r.retirementYear === undefined ? 'no retirement' : `retiring ${age(r.birthYear, r.retirementYear)}`);
      if (r.birthYear !== was.birthYear && r.birthYear !== undefined) out.push(`you born in ${r.birthYear}`);
      if (r.partnerBirthYear !== was.partnerBirthYear && r.partnerBirthYear !== undefined) out.push(`your partner born in ${r.partnerBirthYear}`);
      if (r.jointFilingFrom !== was.jointFilingFrom) out.push(r.jointFilingFrom === undefined ? 'filing single throughout' : `filing jointly from ${r.jointFilingFrom}`);
      if (r.partnerRetirementYear !== was.partnerRetirementYear) {
        out.push(r.partnerRetirementYear === undefined ? 'your partner retiring with you' : `your partner retiring ${age(r.partnerBirthYear, r.partnerRetirementYear)}`);
      }
      if (r.safeWithdrawalPct !== was.safeWithdrawalPct) out.push(`a ${percent(r.safeWithdrawalPct)} withdrawal rate`);
      if (r.inflationPct !== was.inflationPct) out.push(`${percent(r.inflationPct)} inflation`);
      if (r.cashReserveTarget !== was.cashReserveTarget) out.push(`a ${dollars(r.cashReserveTarget)} cash reserve`);
      if (r.cashReservePct !== was.cashReservePct && r.cashReservePct !== undefined) out.push(`a cash reserve of ${percent(r.cashReservePct)} of investments and cash`);
    } else if (r instanceof LifeEvent) {
      out.push(`${r.name.length > 28 ? `${r.name.slice(0, 27)}…` : r.name} in ${r.year}`);
    } else if (r instanceof Account) {
      const was = current.accounts.find((a) => a.id === r.id);
      if (was && was.payPct !== r.payPct) out.push(`${r.name} at ${percent(r.payPct ?? 0)} of pay`);
      else out.push(`a change to ${r.name}`);
    } else if (r instanceof IncomeSource) {
      // An income source is tried in or out of the plan from the Income area.
      const was = current.incomes.find((s) => s.id === r.id);
      const name = r.name.length > 28 ? `${r.name.slice(0, 27)}…` : r.name;
      out.push(was && was.enabled !== r.enabled ? (r.enabled ? `the plan with ${name}` : `the plan without ${name}`)
        : was && was.growthPct !== r.growthPct ? `${name} growing ${percent(r.growthPct)} a year` : `a change to ${name}`);
    }
  }
  const a = draft.adjust;
  if (a && scenario) {
    if ('incomePct' in a) out.push(`income ${signed(a.incomePct ?? 0)}`);
    if ('spendPct' in a) out.push(`spending ${signed(a.spendPct ?? 0)}`);
    if ('returns' in a || 'returnPct' in a) {
      const was = returnsOf(scenario), now = returnsOf(scenario.copy(a));
      for (const kind of RETURN_KINDS) {
        if (now[kind] !== was[kind]) out.push(now[kind] === undefined ? `${RETURN_NOUN[kind]} at each account's own return` : `${RETURN_NOUN[kind]} at ${percent(now[kind])}`);
      }
    }
  }
  return out;
}

/**
 * The yearly return of each type of account the plan holds, one lever a type: a retirement account needn't
 * earn what a brokerage account does. A type the scenario doesn't set runs on its accounts' own rates.
 * Resting on a lever lights the layer of the chart it moves.
 */
function ReturnLevers({ scenario }: { scenario: Scenario }) {
  const current = useLedger((s) => s.current);
  const adjust = usePlanView((s) => s.draft?.adjust);
  const tryAdjust = usePlanView((s) => s.tryAdjust);
  const setHot = usePlanView((s) => s.setHot);
  const levers = returnLevers(current, scenario, adjust);
  if (!levers.length) return null;
  return (
    <>
      <Heading detail="a year">Returns by account type</Heading>
      <div className="pl-levers">
        {levers.map((l) => (
          <Lever key={l.kind} label={l.label} dot={layerColor(l.bucket)} value={l.value} saved={l.saved}
            min={l.min} max={l.max} step={l.step} format={l.format} off={l.off}
            onHot={(on) => setHot(on ? l.bucket : null)} onChange={(v) => tryAdjust(l.put(l.rateFor(v)))}>
            {l.toggle && <button type="button" className="pl-lever__switch tiny" onClick={() => tryAdjust(l.put(l.toggle!.rate))}>{l.toggle.label}</button>}
          </Lever>
        ))}
      </div>
    </>
  );
}

/** Says what's being tried, and keeps it or lets it go. */
export function Trying({ compact }: { compact?: boolean }) {
  const draft = usePlanView((s) => s.draft);
  const keep = usePlanView((s) => s.keep);
  const discard = usePlanView((s) => s.discard);
  const current = useLedger((s) => s.current);
  const scenario = useLedger((s) => s.data.activeScenario);
  if (!draft) return null;
  const what = describeDraft(draft, current, scenario);
  return (
    <div className={cx('pl-trying', compact && 'pl-trying--compact')} role="status">
      <span className="pl-trying__hatch" aria-hidden="true" />
      <strong className="pl-trying__text">Trying {what.length ? what.join(', ') : 'a change'}.</strong>
      <span className="pl-trying__acts">
        <button type="button" className="btn btn--small btn--primary" onClick={keep}>Save changes</button>
        <button type="button" className="btn btn--small" onClick={discard}>Discard</button>
      </span>
    </div>
  );
}

/**
 * The plan's assumptions. The ones that move the picture most are levers: drag one and the stage redraws
 * while you drag. The rest open the full editor.
 */
export function Levers() {
  const current = useLedger((s) => s.current);
  const scenario = useLedger((s) => s.data.activeScenario);
  const settings = usePlanSettings();
  const draft = usePlanView((s) => s.draft);
  const tryRecord = usePlanView((s) => s.tryRecord);
  const tryAdjust = usePlanView((s) => s.tryAdjust);
  const [editing, setEditing] = useState(false);
  const saved = current.resolvedSettings;
  const year = LocalDate.today().year;
  const set = (changes: Partial<SettingsInit>) => tryRecord(settings.copy(changes));
  const records = recordLevers(current, draft?.records ?? []);
  const tax = taxSummary(current, year);
  // The years that govern drawing on the 401k and HSA are set in the editor; here they're read.
  const start = saved.retirementWithdrawalStartYear, first = saved.retirementFirstWithdrawalYear;

  return (
    <Panel title="Assumptions" scroll
      action={<button type="button" className="btn btn--small" onClick={() => setEditing(true)}><Icon name="tune" />Edit all</button>}>
      <Trying />
      <div className="pl-levers">
        {settingLevers(settings, saved, year).map((l) => (
          <Lever key={l.id} label={l.label} value={l.value} saved={l.saved} min={l.min} max={l.max} step={l.step} format={l.format} off={l.off} onChange={(v) => set(l.change(v))}>
            {l.toggle && <button type="button" className="pl-lever__switch tiny" onClick={() => set(l.toggle!.changes)}>{l.toggle.label}</button>}
          </Lever>
        ))}
        {records.map((l) => (
          <Lever key={l.id} label={l.label} value={l.value} saved={l.saved} min={l.min} max={l.max} step={l.step} format={l.format}
            onChange={(v) => l.records(v).forEach(tryRecord)} />
        ))}
      </div>

      {scenario && (
        <>
          <Heading>{scenario.name} adjusts</Heading>
          <div className="pl-levers">
            {adjustLevers(scenario, draft?.adjust ?? {}).map((l) => (
              <Lever key={l.id} label={l.label} value={l.value} saved={l.saved} min={l.min} max={l.max} step={l.step} format={l.format} onChange={(v) => tryAdjust({ [l.field]: v })} />
            ))}
          </div>
          <ReturnLevers scenario={scenario} />
        </>
      )}

      <Heading>The rest</Heading>
      <div className="rows" style={columns(1, '9rem')}>
        <Row name="Taxes on income" detail={tax.detail} values={[{ text: tax.value, strong: true }]} onClick={() => setEditing(true)} />
        <Row name="The plan runs through" values={[{ text: String(saved.projectionEndYear), strong: true }]} onClick={() => setEditing(true)} />
        {start !== undefined && <Row name="401k and HSA withdrawals from" values={[{ text: String(start), strong: true }]} onClick={() => setEditing(true)} />}
        {first !== undefined && <Row name="Use 401k and HSA first from" values={[{ text: String(Math.max(first, start ?? first)), strong: true }]} onClick={() => setEditing(true)} />}
      </div>
      {editing && <AssumptionsEditor onClose={() => setEditing(false)} />}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------------------- */

interface AssumptionFields {
  brackets: boolean;
  federalTaxPct: number | undefined;
  stateTaxPct: number | undefined;
  ficaPct: number | undefined;
  projectionEndYear: number | undefined;
  inflationPct: number | undefined;
  cashReserveTarget: number | undefined;
  cashReservePct: number | undefined;
  retire: boolean;
  retirementYear: number | undefined;
  safeWithdrawalPct: number | undefined;
  limitGrowthPct: number | undefined;
  limit: boolean;
  retirementWithdrawalStartYear: number | undefined;
  first: boolean;
  retirementFirstWithdrawalYear: number | undefined;
}

/** Every assumption, typed exactly: taxes, the horizon, retirement and the rules for drawing on retirement accounts. */
export function AssumptionsEditor({ onClose }: { onClose: () => void }) {
  const current = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const discard = usePlanView((s) => s.discard);
  const own = useOwnSetup();
  const s = current.resolvedSettings;
  const year = LocalDate.today().year;
  const [f, set] = useFields<AssumptionFields>(() => ({
    brackets: s.taxBrackets, federalTaxPct: s.federalTaxPct, stateTaxPct: s.stateTaxPct, ficaPct: s.ficaPct, projectionEndYear: s.projectionEndYear,
    inflationPct: s.inflationPct, cashReserveTarget: s.cashReserveTarget, cashReservePct: s.cashReservePct, retire: s.retirementYear !== undefined, retirementYear: s.retirementYear,
    safeWithdrawalPct: s.safeWithdrawalPct, limitGrowthPct: s.limitGrowth,
    limit: s.retirementWithdrawalStartYear !== undefined, retirementWithdrawalStartYear: s.retirementWithdrawalStartYear,
    first: s.retirementFirstWithdrawalYear !== undefined, retirementFirstWithdrawalYear: s.retirementFirstWithdrawalYear,
  }));
  const total = f.brackets ? (f.stateTaxPct ?? 0) : (f.federalTaxPct ?? 0) + (f.stateTaxPct ?? 0) + (f.ficaPct ?? 0);
  const end = validYear(f.projectionEndYear);
  const problem = [f.federalTaxPct, f.stateTaxPct, f.ficaPct, f.inflationPct, f.cashReserveTarget, f.cashReservePct, f.safeWithdrawalPct, f.limitGrowthPct].some((v) => (v ?? 0) < 0) ? "Rates and amounts can't be negative."
    : total >= 100 ? (f.brackets ? 'The state rate needs to be under 100%.' : 'The three tax rates add up to 100% or more.')
    : end === undefined || end < year ? `The plan's last year needs to be ${year} or later.`
    : end > year + 150 ? `The plan can run ${year + 150} at the latest.`
    : f.retire && validYear(f.retirementYear) === undefined ? 'The retirement year needs to be a year.'
    : f.limit && validYear(f.retirementWithdrawalStartYear) === undefined ? 'The year withdrawals are allowed from needs to be a year.'
    : f.first && validYear(f.retirementFirstWithdrawalYear) === undefined ? 'The year retirement accounts are used first from needs to be a year.'
    : undefined;
  const save = () => {
    discard();
    savePlan(s.copy({
      taxBrackets: f.brackets, federalTaxPct: f.federalTaxPct ?? 0, stateTaxPct: f.stateTaxPct ?? 0, ficaPct: f.ficaPct ?? 0, projectionEndYear: end ?? s.projectionEndYear,
      inflationPct: f.inflationPct ?? 0, cashReserveTarget: f.cashReserveTarget ?? 0, cashReservePct: s.cashReservePct !== undefined ? Math.min(100, f.cashReservePct ?? 0) : undefined, retirementYear: f.retire ? f.retirementYear : undefined,
      safeWithdrawalPct: f.safeWithdrawalPct ?? 0, limitGrowthPct: f.limitGrowthPct ?? 2,
      retirementWithdrawalStartYear: f.limit ? f.retirementWithdrawalStartYear : undefined,
      retirementFirstWithdrawalYear: f.first ? f.retirementFirstWithdrawalYear : undefined,
    }));
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title="Assumptions" wide detail={ownSetupNote(own)}
      footer={<Actions onCancel={onClose} onSave={save} saveLabel="Save changes" disabled={!!problem} />}>
      <Heading detail={f.brackets ? `${percent(Math.round(current.taxRate(year) * 1000) / 10)} of pay in ${year}` : `${percent(Math.round(total * 100) / 100)} in all`}>Taxes</Heading>
      <Toggle value={f.brackets} onChange={(brackets) => set({ brackets })} label="Income tax by the brackets" />
      <Fields>
        {!f.brackets && <Field label="Federal, effective"><PercentInput value={f.federalTaxPct} onChange={(v) => set({ federalTaxPct: v })} /></Field>}
        <Field label="State"><PercentInput value={f.stateTaxPct} onChange={(v) => set({ stateTaxPct: v })} /></Field>
        {!f.brackets && <Field label="FICA"><PercentInput value={f.ficaPct} onChange={(v) => set({ ficaPct: v })} /></Field>}
      </Fields>
      <Heading>The projection</Heading>
      <Fields>
        <Field label="The plan runs through"><YearInput value={f.projectionEndYear} onChange={(v) => set({ projectionEndYear: v })} /></Field>
        <Field label="Inflation a year"><PercentInput value={f.inflationPct} onChange={(v) => set({ inflationPct: v })} /></Field>
        {s.cashReservePct !== undefined
          ? <Field label="Cash reserve, of investments and cash"><PercentInput value={f.cashReservePct} onChange={(v) => set({ cashReservePct: v })} /></Field>
          : <Field label="Cash reserve to keep"><MoneyInput value={f.cashReserveTarget} onChange={(v) => set({ cashReserveTarget: v })} /></Field>}
      </Fields>
      <Heading>Retirement</Heading>
      <Toggle value={f.retire} onChange={(retire) => set({ retire, retirementYear: retire ? f.retirementYear ?? year + 25 : f.retirementYear })} label="Plan for retirement" />
      <Fields>
        {f.retire && <Field label="Retire in"><YearInput value={f.retirementYear} onChange={(v) => set({ retirementYear: v })} /></Field>}
        <Field label="Safe withdrawal rate"><PercentInput value={f.safeWithdrawalPct} onChange={(v) => set({ safeWithdrawalPct: v })} /></Field>
        <Field label="401k and HSA limits grow, a year"><PercentInput value={f.limitGrowthPct} onChange={(v) => set({ limitGrowthPct: v })} /></Field>
      </Fields>
      <Toggle value={f.limit} label="Hold retirement accounts back until a year"
        onChange={(limit) => set({ limit, retirementWithdrawalStartYear: limit ? f.retirementWithdrawalStartYear ?? f.retirementYear ?? year : f.retirementWithdrawalStartYear })} />
      {f.limit && <Fields><Field label="401k and HSA withdrawals from"><YearInput value={f.retirementWithdrawalStartYear} onChange={(v) => set({ retirementWithdrawalStartYear: v })} /></Field></Fields>}
      <Toggle value={f.first} label="Use retirement accounts first from a year"
        onChange={(first) => set({ first, retirementFirstWithdrawalYear: first ? f.retirementFirstWithdrawalYear ?? f.retirementWithdrawalStartYear ?? f.retirementYear ?? year : f.retirementFirstWithdrawalYear })} />
      {f.first && <Fields><Field label="Use 401k and HSA first from"><YearInput value={f.retirementFirstWithdrawalYear} onChange={(v) => set({ retirementFirstWithdrawalYear: v })} /></Field></Fields>}
      <Problem>{problem}</Problem>
    </Dialog>
  );
}
