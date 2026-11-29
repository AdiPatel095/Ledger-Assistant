import { LocalDate } from './localDate.ts';
import { Account, Category, Scenario, Settings } from './models.ts';

/** Starter data for "Start fresh". Mirrors `server/src/legacy.ts` defaults. */
export const Defaults = {
  starter(today: LocalDate = LocalDate.today()): {
    settings: Settings;
    categories: Category[];
    scenarios: Scenario[];
    accounts: Account[];
  } {
    const cats: [string, string, number][] = [
      ['Housing', 'house', 2_000],
      ['Groceries', 'cart', 600],
      ['Dining out', 'fork.knife', 300],
      ['Transportation', 'car', 400],
      ['Utilities', 'bolt', 250],
      ['Health', 'heart', 200],
      ['Shopping', 'bag', 250],
      ['Entertainment', 'popcorn', 150],
      ['Travel', 'airplane', 300],
      ['Other', 'ellipsis.circle', 200],
    ];
    const categories = cats.map(
      ([name, symbol, monthlyBudget], i) => new Category({ name, symbol, color: i, monthlyBudget, growthPct: 3, sortOrder: i }),
    );
    const scenarios = [
      new Scenario({ id: 'baseline', name: 'Baseline', notes: 'Current assumptions.', sortOrder: 0 }),
      new Scenario({
        id: 'conservative',
        name: 'Conservative',
        incomePct: -5,
        spendPct: 8,
        returnPct: 4,
        notes: 'Lower income, higher spending, lower returns.',
        sortOrder: 1,
      }),
      new Scenario({
        id: 'stretch',
        name: 'Stretch',
        incomePct: 8,
        spendPct: -5,
        returnPct: 7,
        notes: 'More income and tighter spending.',
        sortOrder: 2,
      }),
    ];
    const accounts = [
      new Account({ name: 'Checking', kind: 'checking', sortOrder: 0 }),
      new Account({ name: 'Savings', kind: 'savings', sortOrder: 1 }),
    ];
    const settings = new Settings({ projectionEndYear: today.year + 30, activeScenarioId: 'baseline' });
    return { settings, categories, scenarios, accounts };
  },

  /** Symbols offered when picking a category or goal icon (SF Symbol names, as stored in records). */
  symbols: [
    'house', 'cart', 'fork.knife', 'cup.and.saucer', 'car', 'fuelpump', 'tram', 'bolt', 'drop', 'wifi',
    'phone', 'heart', 'cross.case', 'pills', 'figure.run', 'bag', 'tshirt', 'gift', 'popcorn', 'gamecontroller',
    'music.note', 'book', 'graduationcap', 'airplane', 'suitcase', 'beach.umbrella', 'pawprint', 'leaf',
    'wrench.and.screwdriver', 'hammer', 'creditcard', 'banknote', 'dollarsign.circle', 'chart.line.uptrend.xyaxis',
    'building.columns', 'briefcase', 'person.2', 'figure.and.child.holdinghands', 'stroller', 'sparkles', 'star',
    'shield', 'umbrella', 'tag', 'ellipsis.circle',
  ] as readonly string[],
};
