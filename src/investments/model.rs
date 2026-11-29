//! The investment model's fixed points: the 2030 horizon, entry prices, the US market calendar and when research
//! runs, and the error type every investment request returns.

use super::js::{self, eastern_day, eastern_time, iso, shift_day, weekday};
use crate::json::Value;
use crate::obj;

pub const MCP_URL: &str = "https://agent.robinhood.com/mcp/trading";
pub const TARGET_DATE: &str = "2030-12-31";
/// 2031-01-01T00:00:00-05:00.
pub const TARGET_END: i64 = 1_925_010_000_000;
pub const YEAR_MS: f64 = 365.25 * 86_400_000.0;
pub const COMPANY_LIMIT: usize = 25;
pub const MAX_RESEARCH_SOURCES: usize = 40;

/// The Robinhood sign-in returns here (localhost clients are what the broker supports).
pub fn oauth_redirect() -> String {
    format!("http://127.0.0.1:{}/api/investments/oauth/callback", std::env::var("PORT").unwrap_or_else(|_| "4790".into()))
}

/// `^[A-Z][A-Z0-9.-]{0,9}$`
pub fn symbol_ok(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 10 && b[0].is_ascii_uppercase() && b[1..].iter().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == b'.' || *c == b'-')
}

#[derive(Debug, Clone)]
pub struct InvestmentError { pub message: String, pub status: u16, pub validation: bool, pub kind: Kind }

/// What kind of failure, for the research run's retry and fallback decisions.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Kind {
    #[default]
    Plain,
    /// Research output that failed validation (`ResearchValidationError`).
    Validation,
    /// A research process failed (`ResearchExecutionError`); controlled message.
    Execution { retryable: bool },
    /// The run's time window ended (`ResearchWindowError`).
    Window { retry_skipped: bool },
    /// The Claude lane closed (`LaneClosedError`): quota, unavailable…
    LaneClosed(String),
    /// A Claude call failed (`ClaudeCallError`): rate, unavailable, declined, cutoff, context, timeout, failed…
    Claude { failure: String, reset_seconds: Option<f64> },
    /// The cut-over's saved estimates expired.
    CutoverExpired,
    /// A submission the model can fix: the message, and the correction to send it (`ClaudeCorrectionError`).
    Correction(String),
    /// The second rejected correction (`ClaudeRejection`): a validation failure with the call's usage.
    Rejection,
}

impl InvestmentError {
    pub fn new(message: impl Into<String>, status: u16) -> Self { InvestmentError { message: message.into(), status, validation: false, kind: Kind::Plain } }
    pub fn bad(message: impl Into<String>) -> Self { Self::new(message, 400) }
    /// A research output that failed validation (its message is controlled text, fit for a retry or digest).
    pub fn validation(message: impl Into<String>) -> Self { InvestmentError { message: message.into(), status: 400, validation: true, kind: Kind::Validation } }
    pub fn of(kind: Kind, message: impl Into<String>, status: u16) -> Self {
        let validation = matches!(kind, Kind::Validation | Kind::Correction(_) | Kind::Rejection);
        InvestmentError { message: message.into(), status, validation, kind }
    }
    pub fn correction(message: impl Into<String>, correction: impl Into<String>) -> Self { Self::of(Kind::Correction(correction.into()), message, 400) }
    /// `instanceof ResearchExecutionError` (window, lane-closed and Claude call errors are execution errors too).
    pub fn is_execution(&self) -> bool { matches!(self.kind, Kind::Execution { .. } | Kind::Window { .. } | Kind::LaneClosed(_) | Kind::Claude { .. }) }
    /// `retryableResearch`: anything but an execution error marked not retryable.
    pub fn retryable(&self) -> bool {
        match &self.kind {
            Kind::Execution { retryable } => *retryable,
            Kind::LaneClosed(_) => super::prompts::is_rate_limited(&self.message),
            Kind::Claude { failure, .. } => !matches!(failure.as_str(), "declined" | "unavailable" | "aborted") || super::prompts::is_rate_limited(&self.message),
            _ => true,
        }
    }
    pub fn lane_closed(&self) -> Option<&str> { if let Kind::LaneClosed(r) = &self.kind { Some(r) } else { None } }
    pub fn retry_skipped(&self) -> bool { matches!(self.kind, Kind::Window { retry_skipped: true }) }
    /// `ResearchExecutionError`: retryable unless said otherwise, and always when it reads as a rate limit.
    pub fn execution(message: impl Into<String>, retryable: bool) -> Self {
        let message = message.into();
        let retryable = retryable || super::prompts::is_rate_limited(&message);
        Self::of(Kind::Execution { retryable }, message, 502)
    }
    pub fn window(retry_skipped: bool) -> Self {
        Self::of(Kind::Window { retry_skipped }, if retry_skipped { "The batch had too little time to retry." } else { "The batch ran out of time during this review." }, 502)
    }
    pub fn is_window(&self) -> bool { matches!(self.kind, Kind::Window { .. }) }
    pub fn claude_failure(&self) -> Option<&str> { if let Kind::Claude { failure, .. } = &self.kind { Some(failure) } else { None } }
}

impl From<String> for InvestmentError { fn from(message: String) -> Self { InvestmentError::new(message, 500) } }

impl std::fmt::Display for InvestmentError { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.message) } }

pub type R<T> = Result<T, InvestmentError>;

/// Prices that give 20% and 15% a year to the 2030 target.
pub fn entry_prices(target: f64, at: i64) -> Value {
    let years = (TARGET_END - at) as f64 / YEAR_MS;
    if !(target > 0.0) || !target.is_finite() || !(years > 0.0) { return Value::obj(); }
    obj! {"buyAt20" => target / 1.2f64.powf(years), "buyAt15" => target / 1.15f64.powf(years)}
}

fn iso_ymd(year: i64, month: i64, day: i64) -> String {
    // Date.UTC with overflow, like the original.
    let (mut y, mut m) = (year, month);
    while m > 12 { m -= 12; y += 1; }
    while m < 1 { m += 12; y -= 1; }
    let ms = crate::util::days_from_civil(y, m as u32, 1) * 86_400_000 + (day - 1) * 86_400_000 + 12 * 3_600_000;
    iso(ms)[..10].to_string()
}

fn easter(year: i64) -> String {
    let a = year % 19;
    let b = year / 100;
    let c = year % 100;
    let d = b / 4;
    let e = b % 4;
    let f = (b + 8) / 25;
    let g = (b - f + 1) / 3;
    let h = (19 * a + b - d - g + 15) % 30;
    let i = c / 4;
    let k = c % 4;
    let l = (32 + 2 * e + 2 * i - h - k) % 7;
    let m = (a + 11 * h + 22 * l) / 451;
    iso_ymd(year, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1)
}

/// The days the US stock market is closed all day in a year.
pub fn market_holidays(year: i64) -> Vec<String> {
    let nth = |month: i64, day: i64, n: i64| iso_ymd(year, month, 1 + (day - weekday(&iso_ymd(year, month, 1)) + 7) % 7 + 7 * (n - 1));
    let last = |month: i64, day: i64| { let end = iso_ymd(year, month + 1, 0); shift_day(&end, -((weekday(&end) - day + 7) % 7)) };
    let kept = |month: i64, day: i64, on_saturday: bool| -> Option<String> {
        let date = iso_ymd(year, month, day);
        match weekday(&date) { 0 => Some(shift_day(&date, 1)), 6 => if on_saturday { Some(shift_day(&date, -1)) } else { None }, _ => Some(date) }
    };
    [kept(1, 1, false), Some(nth(1, 1, 3)), Some(nth(2, 1, 3)), Some(shift_day(&easter(year), -2)), Some(last(5, 1)), kept(6, 19, true), kept(7, 4, true), Some(nth(9, 1, 1)), Some(nth(11, 4, 4)), kept(12, 25, true)]
        .into_iter().flatten().collect()
}

pub fn trading_day(day: &str) -> bool {
    let w = weekday(day);
    w != 0 && w != 6 && !market_holidays(day[..4].parse().unwrap_or(0)).iter().any(|d| d == day)
}

pub struct Window { pub key: String, pub due: String, pub next: String }

/// Research runs twice every US market day: 8:30 a.m. and 5:00 p.m. Eastern. `key` is the latest slot that has
/// come, `next` the first one ahead.
pub fn research_window(at: i64) -> Window {
    let slots = |day: &str| vec![(format!("{day}-open"), eastern_time(day, 8, 30)), (format!("{day}-close"), eastern_time(day, 17, 0))];
    let mut day = eastern_day(at);
    let due = loop {
        if trading_day(&day) {
            if let Some(s) = slots(&day).into_iter().filter(|s| s.1 <= at).last() { break s; }
        }
        day = shift_day(&day, -1);
    };
    let mut ahead = eastern_day(at);
    let next = loop {
        if trading_day(&ahead) {
            if let Some(s) = slots(&ahead).into_iter().find(|s| s.1 > at) { break s; }
        }
        ahead = shift_day(&ahead, 1);
    };
    Window { key: due.0, due: iso(due.1), next: iso(next.1) }
}

/// Companies counted toward the research limit: held stocks, not funds or crypto.
pub fn company_count(positions: &[Value]) -> usize {
    let mut seen: Vec<String> = Vec::new();
    for p in positions {
        let symbol = p.str_or("symbol", "");
        let kind = p.str_or("kind", "");
        if js::finite(p.get("quantity")).is_some_and(|q| q > 0.0) && symbol != "SPYG" && symbol != "BTC" && kind != "etf" && kind != "crypto" && !seen.iter().any(|s| s == symbol) {
            seen.push(symbol.to_string());
        }
    }
    seen.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holidays_and_windows() {
        let h = market_holidays(2026);
        for d in ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"] {
            assert!(h.iter().any(|x| x == d), "{d} in {h:?}");
        }
        assert!(!trading_day("2026-11-26"));
        assert!(trading_day("2026-11-27"));
        // Sunday 2026-11-29 10:00 EST: the last slot was Friday's close, the next is Monday's open.
        let w = research_window(crate::util::parse_iso("2026-11-29T15:00:00Z").unwrap());
        assert_eq!(w.key, "2026-11-27-close");
        assert_eq!(w.due, "2026-11-27T22:00:00.000Z");
        assert_eq!(w.next, "2026-11-30T13:30:00.000Z");
        assert_eq!(TARGET_END, crate::util::parse_iso("2031-01-01T00:00:00-05:00").unwrap());
    }
}
