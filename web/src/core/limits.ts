// The IRS limits on what goes into a 401k and an HSA in a year. The 2026 figures are the published ones; later
// years rise at `Settings.limitGrowth` (2% unless set), rounded down the way the IRS rounds them ($500 for the
// 401k, $50 for the HSA). The HSA catch-up is set by law and doesn't rise.

/** The year the figures below are for. */
const BASE = 2026;

export const IRS_2026 = {
  /** What an employee can defer into a 401k. */
  deferral: 24_500,
  /** Added to the deferral from the year you turn 50. */
  catchUp50: 8_000,
  /** In place of the 50+ catch-up, the years you turn 60 to 63. */
  catchUp60: 11_250,
  hsaSelf: 4_400,
  hsaFamily: 8_750,
  /** Added to an HSA from the year you turn 55. */
  hsaCatchUp: 1_000,
} as const;

function indexed(amount: number, year: number, inflationPct: number, step: number): number {
  if (year <= BASE) return amount;
  // Rounded down to the step, but never below the published figure.
  return Math.max(amount, Math.floor((amount * Math.pow(1 + inflationPct / 100, year - BASE)) / step) * step);
}

export const Limits = {
  /** The most you can defer into a 401k in `year`, at `age` (the age you turn that year; undefined = no catch-up). */
  deferral(year: number, age: number | undefined, inflationPct: number): number {
    const base = indexed(IRS_2026.deferral, year, inflationPct, 500);
    if (age === undefined || age < 50) return base;
    const catchUp = age >= 60 && age <= 63 ? IRS_2026.catchUp60 : IRS_2026.catchUp50;
    return base + indexed(catchUp, year, inflationPct, 500);
  },

  /** The self-only HSA limit in `year`: one person's own. */
  hsaSelf(year: number, inflationPct: number): number {
    return indexed(IRS_2026.hsaSelf, year, inflationPct, 50);
  },

  /** The family HSA limit in `year`, shared by everyone on the plan. */
  hsaFamily(year: number, inflationPct: number): number {
    return indexed(IRS_2026.hsaFamily, year, inflationPct, 50);
  },

  /** What one person adds to the HSA limit at `age` (55 and over). */
  hsaCatchUp(age: number | undefined): number {
    return age !== undefined && age >= 55 ? IRS_2026.hsaCatchUp : 0;
  },
};
