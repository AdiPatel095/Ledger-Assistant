// Money and number formatting, the same forms the native app used.

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** $1,234.56 */
export const money = (n: number): string => usd.format(n);
/** $1,235 */
export const dollars = (n: number): string => usd0.format(Math.abs(n) < 0.5 ? 0 : n);

function fixed(n: number, digits: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** $1.2M, $45.3K, $820 */
export function compact(n: number): string {
  const a = Math.abs(n), sign = n < 0 ? '-' : '';
  if (a >= 1_000_000_000) return `${sign}$${fixed(a / 1_000_000_000, a >= 10_000_000_000 ? 1 : 2)}B`;
  if (a >= 1_000_000) return `${sign}$${fixed(a / 1_000_000, a >= 10_000_000 ? 1 : 2)}M`;
  if (a >= 10_000) return `${sign}$${fixed(a / 1_000, a >= 100_000 ? 0 : 1)}K`;
  return dollars(n);
}

/** 820, 1.2K, 45K: for the cells of a dense grid. */
export function brief(n: number): string {
  const a = Math.abs(n), sign = n < 0 ? '-' : '';
  if (a < 0.5) return '';
  if (a >= 1_000_000_000) return `${sign}${fixed(a / 1_000_000_000, 1)}B`;
  if (a >= 1_000_000) return `${sign}${fixed(a / 1_000_000, 1)}M`;
  if (a >= 10_000) return `${sign}${fixed(a / 1_000, 0)}K`;
  if (a >= 1_000) return `${sign}${fixed(a / 1_000, 1)}K`;
  return `${sign}${fixed(a, 0)}`;
}

/** 12.5 → "12.5%" (the value is already in percent). */
export const percent = (n: number): string => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;

/** 0.125 → "13%" */
export function share(n: number, digits = 0): string {
  return `${(n * 100).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
