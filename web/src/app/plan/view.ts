// What the Plan area is showing right now, shared by its chart, figures, tables and levers: whether amounts
// are in today's dollars, which layer and which other scenario the pointer is on, and a change being tried
// before it's saved.

import { create } from '@ledger/store';
import {
  Account, IncomeSource, isEqual, LifeEvent, LocalDate, Projection, Scenario, Settings,
  type LedgerData, type LedgerRecord, type ProjectionResult, type ScenarioInit,
} from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { returnsOf } from './model.ts';

/** A layer of the plan's chart: one kind of asset, or what hangs below zero. */
export type LayerId = 'invested' | 'retirement' | 'cash' | 'property' | 'debt' | 'short';

/**
 * A change being tried: the chart and every figure show the plan with it applied, and nothing is saved
 * until it's kept. `records` are plan inputs (settings, life events, accounts, incomes) as they would be
 * saved; `adjust` are the scenario's own percentages.
 */
export interface Draft {
  records: LedgerRecord[];
  adjust?: Partial<Pick<ScenarioInit, 'incomePct' | 'spendPct' | 'returnPct' | 'returns'>>;
}

interface PlanView {
  /** Amounts in today's dollars (each year divided by inflation so far). */
  real: boolean;
  setReal: (real: boolean) => void;
  /** The layer the pointer is on, in the chart or in the key under it. */
  hot: LayerId | null;
  setHot: (hot: LayerId | null) => void;
  /** A scenario whose outline is laid over the chart while the pointer is on its name. */
  ghost: string | null;
  setGhost: (id: string | null) => void;
  draft: Draft | null;
  /** The projection with the draft applied; null while there's no draft (or it hasn't been worked out yet). */
  preview: ProjectionResult | null;
  /** Tries a changed plan input (a record with the same id replaces the one being tried). */
  tryRecord: (record: LedgerRecord) => void;
  tryAdjust: (adjust: NonNullable<Draft['adjust']>) => void;
  /** Saves what's being tried. */
  keep: () => void;
  discard: () => void;
}

const REAL_KEY = 'plan.realDollars';

function storedReal(): boolean {
  try {
    return localStorage.getItem(REAL_KEY) === '1';
  } catch {
    return false;
  }
}

/** The data and scenario a draft stands for: the plan input replaced where a save would put it. */
export function withDraft(data: LedgerData, draft: Draft): { data: LedgerData; scenario: Scenario | undefined } {
  let scenario = data.activeScenario;
  let next = data;
  if (draft.adjust && scenario) scenario = scenario.copy(draft.adjust);
  if (draft.records.length) {
    if (scenario?.plan) {
      const plan = scenario.plan.copy();
      for (const r of draft.records) plan.put(r);
      scenario = scenario.copy({ plan });
    } else {
      next = data.copy();
      for (const r of draft.records) {
        if (r instanceof Settings) next.settings = r;
        else if (r instanceof LifeEvent) next.lifeEvents = replace(next.lifeEvents, r);
        else if (r instanceof Account) next.accounts = replace(next.accounts, r);
        else if (r instanceof IncomeSource) next.incomes = replace(next.incomes, r);
      }
    }
  }
  return { data: next, scenario };
}

function replace<R extends LedgerRecord>(list: R[], record: R): R[] {
  return list.some((r) => r.id === record.id) ? list.map((r) => (r.id === record.id ? record : r)) : [...list, record];
}

/** The saved record a tried one would replace. */
function savedOf(current: LedgerData, record: LedgerRecord): LedgerRecord | undefined {
  if (record instanceof Settings) return current.resolvedSettings;
  if (record instanceof LifeEvent) return current.lifeEvents.find((r) => r.id === record.id);
  if (record instanceof Account) return current.accounts.find((r) => r.id === record.id);
  if (record instanceof IncomeSource) return current.incomes.find((r) => r.id === record.id);
  return undefined;
}

/** A draft without the parts that are back at their saved values; null when nothing differs any more. */
function pruned(draft: Draft): Draft | null {
  const { data, current } = useLedger.getState();
  const scenario = data.activeScenario;
  const records = draft.records.filter((r) => !isEqual(r, savedOf(current, r)));
  const adjust: NonNullable<Draft['adjust']> = {};
  if (draft.adjust && scenario) {
    if ('incomePct' in draft.adjust && draft.adjust.incomePct !== scenario.incomePct) adjust.incomePct = draft.adjust.incomePct;
    if ('spendPct' in draft.adjust && draft.adjust.spendPct !== scenario.spendPct) adjust.spendPct = draft.adjust.spendPct;
    // Returns are tried as the list by type (with the one market rate cleared); they count as a change only
    // when some type's rate ends up different.
    if ('returns' in draft.adjust || 'returnPct' in draft.adjust) {
      const { returnPct = undefined, returns = undefined } = { returnPct: scenario.returnPct, returns: scenario.returns, ...draft.adjust };
      if (!isEqual(returnsOf({ returnPct, returns }), returnsOf(scenario))) Object.assign(adjust, { returnPct, returns });
    }
  }
  const adjusted = Object.keys(adjust).length > 0;
  return records.length || adjusted ? { records, adjust: adjusted ? adjust : undefined } : null;
}

// A drag can change the draft many times a frame; the projection runs once per frame, on the latest.
let frame = 0;
function schedule(): void {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const { draft } = usePlanView.getState();
    if (!draft) return;
    const { data, scenario } = withDraft(useLedger.getState().data, draft);
    usePlanView.setState({ preview: Projection.run(data, scenario, LocalDate.today()) });
  });
}

export const usePlanView = create<PlanView>((set, get) => ({
  real: storedReal(),
  setReal: (real) => {
    try {
      localStorage.setItem(REAL_KEY, real ? '1' : '0');
    } catch {
      // Private browsing: the choice lasts for this page only.
    }
    set({ real });
  },
  hot: null,
  setHot: (hot) => set({ hot }),
  ghost: null,
  setGhost: (ghost) => set({ ghost }),
  draft: null,
  preview: null,

  tryRecord: (record) => {
    const draft = get().draft ?? { records: [] };
    const next = pruned({ ...draft, records: replace(draft.records, record) });
    set(next ? { draft: next } : { draft: null, preview: null });
    schedule();
  },
  tryAdjust: (adjust) => {
    const draft = get().draft ?? { records: [] };
    const next = pruned({ ...draft, adjust: { ...draft.adjust, ...adjust } });
    set(next ? { draft: next } : { draft: null, preview: null });
    schedule();
  },
  keep: () => {
    const { draft } = get();
    if (!draft) return;
    const ledger = useLedger.getState();
    const scenario = ledger.data.activeScenario;
    if (draft.adjust && scenario) ledger.save(scenario.copy(draft.adjust));
    if (draft.records.length) useLedger.getState().savePlan(...draft.records);
    set({ draft: null, preview: null });
  },
  discard: () => set({ draft: null, preview: null }),
}));

// New records from the server, or another scenario made active, while something is being tried.
useLedger.subscribe((state, before) => {
  if (state.data === before.data || !usePlanView.getState().draft) return;
  if (state.data.activeScenario?.id !== before.data.activeScenario?.id) usePlanView.getState().discard();
  else schedule();
});

/** The plan's projection as the area shows it: with the change being tried, when there is one. */
export function usePlanResult(): ProjectionResult {
  const data = useLedger((s) => s.data);
  const projection = useLedger((s) => s.projection);
  const preview = usePlanView((s) => (s.draft ? s.preview : null));
  return preview ?? projection(data.activeScenario);
}

/** The plan's settings as the area shows them: the ones being tried, else the active scenario's. */
export function usePlanSettings(): Settings {
  const current = useLedger((s) => s.current);
  const draft = usePlanView((s) => s.draft);
  return (draft?.records.find((r) => r instanceof Settings) as Settings | undefined) ?? current.resolvedSettings;
}
