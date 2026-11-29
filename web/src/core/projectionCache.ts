import { cloneValue } from './codec.ts';
import { LocalDate } from './localDate.ts';
import type { Account, Category, Debt, IncomeSource, LedgerData, LifeEvent, Scenario, Settings } from './models.ts';
import { Projection } from './projection.ts';
import type { ProjectionResult } from './projection.ts';
import { isEqual } from './support.ts';

/** What `Projection.run` reads from the data: everything but transactions, subcategories, bills, goals and the scenario list. */
interface Inputs {
  accounts: Account[];
  categories: Category[];
  debts: Debt[];
  incomes: IncomeSource[];
  lifeEvents: LifeEvent[];
  /** Without `activeScenarioId`: switching the active scenario doesn't change a projection. */
  settings: Settings | undefined;
}

interface Entry {
  inputs: Inputs;
  scenario: Scenario | undefined;
  today: LocalDate;
  result: ProjectionResult;
}

/**
 * Shares projections across charts and tables. Only inputs used by `Projection.run` invalidate a result;
 * new transactions, sync status, and presentation changes do not rerun the simulation.
 *
 * It keeps its own deep copy of the inputs it last saw, so a record edited in place is still noticed.
 */
export class ProjectionCache {
  private entries = new Map<string | undefined, Entry>();
  private readonly run: (data: LedgerData, scenario: Scenario | undefined, today: LocalDate) => ProjectionResult;

  constructor(
    run: (data: LedgerData, scenario: Scenario | undefined, today: LocalDate) => ProjectionResult = (data, scenario, today) =>
      Projection.run(data, scenario, today),
  ) {
    this.run = run;
  }

  /** Swift `result(for:scenario:today:)`. */
  result(data: LedgerData, scenario: Scenario | undefined, today: LocalDate = LocalDate.today()): ProjectionResult {
    const inputs: Inputs = {
      accounts: data.accounts,
      categories: data.categories,
      debts: data.debts,
      incomes: data.incomes,
      lifeEvents: data.lifeEvents,
      settings: data.settings?.copy({ activeScenarioId: undefined }),
    };
    const entry = this.entries.get(scenario?.id);
    if (entry && isEqual(entry.inputs, inputs) && isEqual(entry.scenario, scenario) && entry.today.equals(today)) {
      return entry.result;
    }
    const result = this.run(data, scenario, today);
    // Bound memory even when scenarios are repeatedly added and removed.
    if (this.entries.size >= 16) this.entries.clear();
    this.entries.set(scenario?.id, { inputs: cloneValue(inputs), scenario: scenario?.copy(), today, result });
    return result;
  }
}
