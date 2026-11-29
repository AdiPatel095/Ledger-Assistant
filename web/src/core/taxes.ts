// Federal income tax by bracket and the payroll taxes (Social Security, Medicare), from the 2026 figures. Later
// years move the brackets, the standard deduction and the Social Security wage base with the plan's inflation;
// the additional Medicare thresholds are set by law and don't move.

/** The year the figures below are for. */
const BASE = 2026;

/** [top of the bracket, rate %], lowest first; the last runs on without a top. */
type Brackets = readonly (readonly [number, number])[];

export const TAX_2026 = {
  single: {
    brackets: [[12_400, 10], [50_400, 12], [105_700, 22], [201_775, 24], [256_225, 32], [640_600, 35], [Infinity, 37]] as Brackets,
    standardDeduction: 16_100,
    /** Wages over this pay the additional 0.9% Medicare tax. */
    medicareExtraFrom: 200_000,
  },
  joint: {
    brackets: [[24_800, 10], [100_800, 12], [211_400, 22], [403_550, 24], [512_450, 32], [768_700, 35], [Infinity, 37]] as Brackets,
    standardDeduction: 32_200,
    medicareExtraFrom: 250_000,
  },
  /** Social Security: 6.2% of each person's wages up to the wage base. */
  socialSecurityPct: 6.2,
  socialSecurityWageBase: 184_500,
  medicarePct: 1.45,
  medicareExtraPct: 0.9,
} as const;

const grown = (year: number, inflationPct: number): number => (year <= BASE ? 1 : Math.pow(1 + inflationPct / 100, year - BASE));

export const Taxes = {
  /** Federal income tax on a year's income (before the standard deduction), filed single or jointly. */
  federal(income: number, joint: boolean, year: number, inflationPct: number): number {
    const t = joint ? TAX_2026.joint : TAX_2026.single;
    const k = grown(year, inflationPct);
    let taxable = Math.max(0, income - t.standardDeduction * k);
    let tax = 0, floor = 0;
    for (const [top, rate] of t.brackets) {
      const width = top * k - floor;
      const inBracket = Math.min(taxable, width);
      tax += (inBracket * rate) / 100;
      taxable -= inBracket;
      floor = top * k;
      if (taxable <= 0) break;
    }
    return tax;
  },

  /** Social Security on one person's wages for a year. */
  socialSecurity(wages: number, year: number, inflationPct: number): number {
    return (Math.min(Math.max(0, wages), TAX_2026.socialSecurityWageBase * grown(year, inflationPct)) * TAX_2026.socialSecurityPct) / 100;
  },

  /** Medicare on wages for a year: 1.45%, and 0.9% more on what's over the threshold (theirs single, the couple's jointly). */
  medicare(wages: number, joint: boolean): number {
    const from = joint ? TAX_2026.joint.medicareExtraFrom : TAX_2026.single.medicareExtraFrom;
    const w = Math.max(0, wages);
    return (w * TAX_2026.medicarePct) / 100 + (Math.max(0, w - from) * TAX_2026.medicareExtraPct) / 100;
  },
};
