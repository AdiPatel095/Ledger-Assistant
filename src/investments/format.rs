//! `Intl.NumberFormat` / `toLocaleString('en-US')` as the research code used them. ICU rounds the shortest
//! decimal that reads back as the double (half away from zero), not the double's exact binary value.

/// The shortest round-trip decimal digits of `x` and the power of ten of the first digit.
fn digits(x: f64) -> (Vec<u8>, i32) {
    let s = format!("{:e}", x.abs());
    let (mantissa, exp) = s.split_once('e').unwrap_or((&s, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let digits: Vec<u8> = mantissa.bytes().filter(u8::is_ascii_digit).map(|b| b - b'0').collect();
    (digits, exp)
}

/// `x` rounded half away from zero to `frac` decimals, as integer and fraction digit strings (fraction full length).
fn rounded(x: f64, frac: usize) -> (String, String) {
    let (mut d, exp) = digits(x);
    // Position of the decimal point: digits[0] is 10^exp.
    let int_len = exp + 1;
    // Number of digits to keep = int_len + frac (may be <= 0).
    let keep = int_len + frac as i32;
    let mut int_digits: Vec<u8>;
    if keep < 0 { return ("0".into(), "0".repeat(frac)); }
    let keep = keep as usize;
    let round_up = d.len() > keep && d[keep] >= 5;
    d.truncate(keep);
    while d.len() < keep { d.push(0); }
    // Prepend leading zeros when int_len < 1.
    let mut lead = 0usize;
    if int_len < 1 { lead = (1 - int_len) as usize; }
    let mut all: Vec<u8> = std::iter::repeat_n(0u8, lead).chain(d).collect();
    if round_up {
        let mut i = all.len();
        loop {
            if i == 0 { all.insert(0, 1); break; }
            i -= 1;
            if all[i] == 9 { all[i] = 0; } else { all[i] += 1; break; }
        }
    }
    let split = all.len() - frac;
    int_digits = all[..split].to_vec();
    while int_digits.len() > 1 && int_digits[0] == 0 { int_digits.remove(0); }
    if int_digits.is_empty() { int_digits.push(0); }
    let int: String = int_digits.iter().map(|b| (b + b'0') as char).collect();
    let fraction: String = all[split..].iter().map(|b| (b + b'0') as char).collect();
    (int, fraction)
}

fn group(int: &str) -> String {
    let mut out = String::new();
    for (i, c) in int.chars().enumerate() {
        if i > 0 && (int.len() - i) % 3 == 0 { out.push(','); }
        out.push(c);
    }
    out
}

/// `Intl.NumberFormat('en-US', { minimumFractionDigits, maximumFractionDigits, useGrouping })`, without the sign.
fn body(x: f64, min_frac: usize, max_frac: usize, grouping: bool) -> String {
    let (int, mut fraction) = rounded(x, max_frac);
    while fraction.len() > min_frac && fraction.ends_with('0') { fraction.pop(); }
    let int = if grouping { group(&int) } else { int };
    if fraction.is_empty() { int } else { format!("{int}.{fraction}") }
}

pub fn number(x: f64, min_frac: usize, max_frac: usize, grouping: bool) -> String {
    if x.is_nan() { return "NaN".into(); }
    if x.is_infinite() { return if x > 0.0 { "∞".into() } else { "-∞".into() }; }
    let b = body(x, min_frac, max_frac, grouping);
    // ICU keeps the sign of a negative value that rounds to zero ("-0").
    if x.is_sign_negative() { format!("-{b}") } else { b }
}

/// `n.toLocaleString('en-US')`: grouping, up to three decimals.
pub fn locale(x: f64) -> String { number(x, 0, 3, true) }

/// `Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits })`.
pub fn currency(x: f64, min_frac: usize, max_frac: usize) -> String {
    if !x.is_finite() { return format!("{}${}", if x < 0.0 { "-" } else { "" }, if x.is_nan() { "NaN" } else { "∞" }); }
    let b = body(x, min_frac, max_frac, true);
    if x.is_sign_negative() { format!("-${b}") } else { format!("${b}") }
}

/// `Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 })`.
pub fn compact_currency(x: f64) -> String {
    if !x.is_finite() { return currency(x, 0, 2); }
    let units = [(1e12, "T"), (1e9, "B"), (1e6, "M"), (1e3, "K")];
    let a = x.abs();
    let sign = if x < 0.0 { "-" } else { "" };
    let mut pick: Option<(f64, &str)> = units.iter().copied().find(|(u, _)| a >= *u);
    // A value that rounds up to the next unit is shown in it (999,999 → $1M).
    if let Some((u, _)) = pick {
        let shown: f64 = body(a / u, 0, 2, false).parse().unwrap_or(0.0);
        if shown >= 1000.0 { if let Some(next) = units.iter().copied().rev().find(|(n, _)| *n > u) { pick = Some(next); } }
    } else if body(a, 0, 2, false).parse::<f64>().unwrap_or(0.0) >= 1000.0 { pick = Some((1e3, "K")); }
    match pick {
        Some((u, suffix)) => format!("{sign}${}{suffix}", body(a / u, 0, 2, true)),
        None => format!("{sign}${}", body(a, 0, 2, true)),
    }
}

/// The value as the USD display rounds it, in whole cents (`Math.round(Number(format(x)) * 100)`).
pub fn to_cents(x: f64) -> f64 {
    let s = number(x, 0, 2, false);
    let n: f64 = s.parse().unwrap_or(f64::NAN);
    crate::plaid::js_round(n * 100.0)
}

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// `{ month: 'short', day: 'numeric', year: 'numeric' }` in New York for a `YYYY-MM-DD` at noon UTC.
pub fn short_date(day: &str) -> String {
    let ms = super::js::date_parse(&format!("{day}T12:00:00Z")).unwrap_or(0);
    let (y, m, d, ..) = crate::util::eastern_parts(ms);
    format!("{} {d}, {y}", MONTHS[(m as usize).saturating_sub(1).min(11)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_like_icu() {
        assert_eq!(number(1.005, 0, 2, false), "1.01");
        assert_eq!(number(2.675, 0, 2, false), "2.68");
        assert_eq!(number(-0.125, 0, 2, false), "-0.13");
        assert_eq!(number(1234567.891, 0, 2, true), "1,234,567.89");
        assert_eq!(number(0.0001, 0, 2, false), "0");
        assert_eq!(number(99.999, 0, 2, false), "100");
        assert_eq!(locale(1234.5678), "1,234.568");
        assert_eq!(currency(1234.5, 2, 2), "$1,234.50");
        assert_eq!(currency(-3.0, 2, 2), "-$3.00");
        assert_eq!(compact_currency(1_500_000_000.0), "$1.5B");
        assert_eq!(compact_currency(2_345_678.0), "$2.35M");
        assert_eq!(compact_currency(950.0), "$950");
        assert_eq!(compact_currency(999_999.0), "$1M");
        assert_eq!(to_cents(1.005), 101.0);
        assert_eq!(to_cents(-12.344), -1234.0);
        assert_eq!(short_date("2026-03-05"), "Mar 5, 2026");
    }
}
