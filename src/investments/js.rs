//! JavaScript's meanings for the operations the investment code was written with: what counts as a number,
//! trimmed text, dates as `Date.parse` reads them, Eastern-time days.

use crate::json::{self, Value};
use crate::util;

/// A finite number value (`typeof v === 'number' && Number.isFinite(v)`).
pub fn finite(v: Option<&Value>) -> Option<f64> { v.and_then(Value::as_f64).filter(|n| n.is_finite()) }

/// The model's `number()`: a finite number, or a non-blank string that reads as one.
pub fn number(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) if n.is_finite() => Some(*n),
        Some(Value::String(s)) if !s.trim().is_empty() => js_number_from(s).filter(|n| n.is_finite()),
        _ => None,
    }
}

/// `Number(text)` for a string: blank is 0, otherwise the whole text must be a number.
pub fn js_number_from(s: &str) -> Option<f64> {
    let t = s.trim();
    if t.is_empty() { return Some(0.0); }
    if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) { return i64::from_str_radix(h, 16).ok().map(|n| n as f64); }
    if t == "Infinity" || t == "+Infinity" { return Some(f64::INFINITY); }
    if t == "-Infinity" { return Some(f64::NEG_INFINITY); }
    if t.chars().any(|c| c.is_ascii_alphabetic() && c != 'e' && c != 'E') { return None; }
    t.parse::<f64>().ok()
}

/// `typeof v === 'string' ? v.trim().slice(0, most) : ''` (slice counts UTF-16 units).
pub fn words(v: Option<&Value>, most: usize) -> String {
    match v {
        Some(Value::String(s)) => {
            let t = s.trim();
            let units: Vec<u16> = t.encode_utf16().collect();
            if units.len() <= most { t.to_string() } else { String::from_utf16_lossy(&units[..most]) }
        }
        _ => String::new(),
    }
}

pub fn str_of(v: Option<&Value>) -> Option<&str> { v.and_then(Value::as_str) }

/// `Date.parse` for the forms the code meets: ISO dates and times. Date-only forms are UTC midnight.
pub fn date_parse(s: &str) -> Option<i64> { util::parse_iso(s) }

/// `new Date(ms).toISOString()`.
pub fn iso(ms: i64) -> String { util::iso(ms) }

/// The calendar day in New York at an instant, `YYYY-MM-DD`.
pub fn eastern_day(at: i64) -> String {
    let (y, m, d, ..) = util::eastern_parts(at);
    format!("{y:04}-{m:02}-{d:02}")
}

/// An instant from an Eastern wall-clock time, using that day's offset (as at noon UTC).
pub fn eastern_time(day: &str, hour: i64, minute: i64) -> i64 {
    let midday = date_parse(&format!("{day}T12:00:00Z")).unwrap_or(0);
    let offset = util::eastern_offset_hours(midday);
    let base = date_parse(&format!("{day}T{hour:02}:{minute:02}:00Z")).unwrap_or(0);
    base - offset * 3_600_000
}

/// A day shifted by whole days.
pub fn shift_day(day: &str, days: i64) -> String {
    let ms = date_parse(&format!("{day}T12:00:00Z")).unwrap_or(0) + days * 86_400_000;
    iso(ms)[..10].to_string()
}

/// Day of the week of a `YYYY-MM-DD` (0 = Sunday).
pub fn weekday(day: &str) -> i64 { (date_parse(&format!("{day}T12:00:00Z")).unwrap_or(0).div_euclid(86_400_000) + 4).rem_euclid(7) }

/// `YYYY-MM-DD` that is a real calendar day.
pub fn real_day(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' || !b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit()) { return false; }
    date_parse(s).is_some_and(|ms| iso(ms)[..10] == *s)
}

pub fn num_text(n: f64) -> String { json::js_number(n) }

/// `Math.round`.
pub fn round(x: f64) -> f64 { crate::plaid::js_round(x) }
