//! Which lane each research call runs on (Claude or GPT), the Claude lane's state for one run (probed, open,
//! closed for quota or unavailability, short rate-limit waits), its usage per model, and the digest sentences.

use std::sync::Arc;

use super::claude::{self, Transport};
use super::js;
use crate::json::{Map, Value};
use crate::obj;

const KINDS: [&str; 5] = ["report", "routine", "fresh", "reconcile", "discovery"];
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
const MAX_SHORT_RESET_SECONDS: f64 = 300.0;
pub const CLAUDE_ATTEMPT_MS: i64 = 45 * 60_000;
pub const MIN_CLAUDE_TIME_MS: i64 = 15 * 60_000;
pub const MIN_FALLBACK_TIME_MS: i64 = 12 * 60_000;

#[derive(Clone, Debug)]
pub struct Settings {
    pub claude_kinds: Vec<&'static str>,
    pub claude_model: String,
    pub claude_effort: String,
    pub fallback_none: bool,
    pub claude_concurrency: usize,
    pub claude_attempt_ms: i64,
    pub claude_window_ms: i64,
}

fn positive_integer(v: Option<String>, fallback: i64) -> i64 {
    let w = v.unwrap_or_default();
    let w = w.trim();
    if !w.is_empty() && w.chars().all(|c| c.is_ascii_digit()) { if let Ok(n) = w.parse::<i64>() { if n > 0 && n <= 9_007_199_254_740_991 { return n; } } }
    fallback
}

pub fn settings_from(env: &dyn Fn(&str) -> Option<String>) -> Settings {
    let kinds_text = env("LEDGER_RESEARCH_CLAUDE_KINDS").unwrap_or_else(|| "routine,fresh,reconcile".into());
    let kinds: Vec<String> = kinds_text.split(',').map(|k| k.trim().to_lowercase()).collect();
    let attempt_ms = positive_integer(env("LEDGER_RESEARCH_ATTEMPT_MINUTES"), CLAUDE_ATTEMPT_MS / 60_000) * 60_000;
    Settings {
        claude_kinds: KINDS.iter().copied().filter(|k| kinds.iter().any(|x| x == "all" || x == k)).collect(),
        claude_model: env("LEDGER_RESEARCH_CLAUDE_MODEL").unwrap_or_else(|| "claude-opus-5-5".into()),
        claude_effort: env("LEDGER_RESEARCH_CLAUDE_EFFORT").filter(|e| EFFORTS.contains(&e.as_str())).unwrap_or_else(|| "high".into()),
        fallback_none: env("LEDGER_RESEARCH_FALLBACK").as_deref() == Some("none"),
        claude_concurrency: positive_integer(env("LEDGER_RESEARCH_CLAUDE_CONCURRENCY"), 10) as usize,
        claude_attempt_ms: attempt_ms,
        claude_window_ms: positive_integer(env("LEDGER_RESEARCH_WINDOW_MINUTES"), 3 * attempt_ms / 60_000 + 10) * 60_000,
    }
}

pub fn settings() -> Settings { settings_from(&|k| std::env::var(k).ok()) }

pub fn lane_of(kind: &str, s: &Settings, claude_available: bool) -> &'static str {
    if claude_available && s.claude_kinds.contains(&kind) { "claude" } else { "gpt" }
}

pub fn may_fall_back(kind: &str) -> bool { matches!(kind, "routine" | "report" | "discovery") }

/// `8:30 PM EST`: the clock time in New York with its zone.
pub fn eastern_time(at: i64) -> String {
    let (_, _, _, h, m, _, _) = crate::util::eastern_parts(at);
    let zone = if crate::util::eastern_offset_hours(at) == -4 { "EDT" } else { "EST" };
    let (hour, half) = if h == 0 { (12, "AM") } else if h < 12 { (h, "AM") } else if h == 12 { (12, "PM") } else { (h - 12, "PM") };
    format!("{hour}:{m:02} {half} {zone}")
}

fn capitalize(w: &str) -> String { let mut c = w.chars(); c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default() }

/// `claude-opus-5-5` → `Opus 5.5`; `gpt-6.2-sol` → `GPT-6.2 Sol`.
pub fn model_name(id: &str) -> String {
    let parts: Vec<&str> = id.split('-').collect();
    if parts.len() == 4 && parts[0] == "claude" && !parts[1].is_empty() && parts[1].chars().all(|c| c.is_ascii_lowercase())
        && [parts[2], parts[3]].iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
        return format!("{} {}.{}", capitalize(parts[1]), parts[2], parts[3]);
    }
    if parts.len() == 3 && parts[0] == "gpt" && !parts[2].is_empty() && parts[2].chars().all(|c| c.is_ascii_lowercase()) {
        let v = parts[1];
        let ok = { let mut s = v.splitn(2, '.'); let a = s.next().unwrap_or(""); let b = s.next(); !a.is_empty() && a.chars().all(|c| c.is_ascii_digit()) && b.is_none_or(|b| !b.is_empty() && b.chars().all(|c| c.is_ascii_digit())) };
        if ok { return format!("GPT-{v} {}", capitalize(parts[2])); }
    }
    id.to_string()
}

pub struct Summary { pub gpt_model: String, pub fallback_none: bool, pub close_reason: Option<String>, pub closed_at_preflight: bool, pub closed_at: Option<i64>,
    pub reset_at: Option<i64>, pub quota_reviews: usize, pub quota_unreviewed: usize, pub fresh_waiting: Vec<String>, pub declined: Vec<String>, pub failed_reviews: usize }

pub fn run_sentences(s: &Summary) -> Vec<String> {
    let mut lines = Vec::new();
    let model = model_name(&s.gpt_model);
    let routine = format!("Routine reviews ran on {model}.");
    let reviews = |n: usize| format!("{n} {} ran on {model}", if n == 1 { "review" } else { "reviews" });
    if s.close_reason.as_deref() == Some("quota") {
        let when = if s.closed_at_preflight { "was out at the start of this run".to_string() } else { format!("ran out at {}", eastern_time(s.closed_at.unwrap_or(0))) };
        let reset = s.reset_at.map(|r| format!(" (resets about {})", eastern_time(r))).unwrap_or_default();
        let n = s.quota_unreviewed;
        let result = if s.fallback_none { format!("{n} {} not reviewed.", if n == 1 { "company was" } else { "companies were" }) }
            else if s.closed_at_preflight { routine.clone() } else { format!("{}.", reviews(s.quota_reviews)) };
        lines.push(format!("Claude quota {when}{reset}. {result}"));
    }
    if s.close_reason.as_deref() == Some("unavailable") { lines.push(format!("Claude was unavailable for this run. {routine}")); }
    if !s.fresh_waiting.is_empty() {
        let extra = s.fresh_waiting.len() as i64 - 10;
        lines.push(format!("Fresh estimates wait for Claude: {}{}.", s.fresh_waiting.iter().take(10).cloned().collect::<Vec<_>>().join(", "), if extra > 0 { format!(" and {extra} more") } else { String::new() }));
    }
    for symbol in &s.declined { lines.push(format!("{symbol}: Claude declined this review. It ran on {model}.")); }
    if s.failed_reviews > 0 { lines.push(format!("{} after a failed Claude attempt.", reviews(s.failed_reviews))); }
    lines
}

/// `LaneClosedError`: the Claude lane closed; fresh estimates wait for it.
pub fn lane_closed(reason: &str, kind: Option<&str>) -> super::model::InvestmentError {
    let fresh = matches!(kind, Some("fresh") | Some("reconcile"));
    let message = if reason == "quota" {
        if fresh { "Claude quota is out, so the fresh estimate waits for Claude." } else { "Claude quota is out." }
    } else if fresh { "Claude was unavailable, so the fresh estimate waits for Claude." } else { "Claude was unavailable." };
    super::model::InvestmentError::of(super::model::Kind::LaneClosed(reason.into()), message, 502)
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum State { Unprobed, Open, Closed }

/// The Claude lane for one run.
pub struct Lane {
    pub state: State,
    pub close_reason: Option<String>,
    pub closed_at_preflight: bool,
    pub closed_at: Option<i64>,
    pub reset_at: Option<i64>,
    pub saw_no_hint_429: bool,
    pub usage: Value,
    pub client: Option<Arc<dyn Transport>>,
    pub settings: Settings,
    pub probed: bool,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    totals: Vec<(String, Value)>,
    pending_gpt: Vec<(usize, String)>,
    next_gpt: usize,
}

impl Lane {
    pub fn new(settings: Settings, run_id: &str, started_at: &str, kind: &str, now: Arc<dyn Fn() -> i64 + Send + Sync>, previous: Option<&Value>) -> Lane {
        let mut models = Map::new();
        let mut totals = Vec::new();
        if let Some(m) = previous.and_then(|p| p.get("models")).and_then(Value::as_object) {
            for (model, summary) in m.iter() {
                models.insert(model.clone(), summary.clone());
                let mut usage = claude::empty_usage();
                if let Some(s) = summary.as_object() { for (k, v) in s.iter() { if !matches!(k.as_str(), "calls" | "failedAttempts" | "apiEquivalentUsd") { usage.set(k.as_str(), v.clone()); } } }
                totals.push((model.clone(), usage));
            }
        }
        let usage = obj! {"runId" => run_id, "startedAt" => started_at, "kind" => kind, "models" => Value::Object(models),
            "events" => previous.and_then(|p| p.get("events")).cloned().unwrap_or(Value::Array(vec![])),
            "peakClaudeInFlight" => previous.and_then(|p| p.get("peakClaudeInFlight")).cloned().unwrap_or(0.into())};
        Lane { state: State::Unprobed, close_reason: None, closed_at_preflight: false, closed_at: None, reset_at: None, saw_no_hint_429: false, usage, client: None,
            settings, probed: false, now, totals, pending_gpt: Vec::new(), next_gpt: 0 }
    }

    pub fn record_call(&mut self, model: &str, failed: bool, usage: Option<&Value>) { self.record(model, 1.0, if failed { 1.0 } else { 0.0 }, usage); }

    /// Counts a GPT call; the returned token finishes it (a failure counts a failed attempt).
    pub fn start_gpt_call(&mut self, model: &str) -> usize {
        self.record(model, 1.0, 0.0, None);
        self.next_gpt += 1;
        self.pending_gpt.push((self.next_gpt, model.to_string()));
        self.next_gpt
    }

    pub fn finish_gpt_call(&mut self, token: usize, failed: bool) {
        if let Some(i) = self.pending_gpt.iter().position(|(t, _)| *t == token) {
            let (_, model) = self.pending_gpt.remove(i);
            if failed { self.record_failed_attempt(&model); }
        }
    }

    pub fn finish_pending_gpt(&mut self) {
        for (_, model) in std::mem::take(&mut self.pending_gpt) { self.record_failed_attempt(&model); }
    }

    pub fn record_failed_attempt(&mut self, model: &str) { self.record(model, 0.0, 1.0, None); }

    fn record(&mut self, model: &str, calls: f64, failed: f64, usage: Option<&Value>) {
        let previous = self.usage.get("models").and_then(|m| m.get(model)).cloned();
        let base = self.totals.iter().find(|(k, _)| k == model).map(|(_, v)| v.clone()).unwrap_or_else(claude::empty_usage);
        let total = claude::add_usage(&base, usage.unwrap_or(&claude::empty_usage()));
        match self.totals.iter_mut().find(|(k, _)| k == model) { Some(slot) => slot.1 = total.clone(), None => self.totals.push((model.to_string(), total.clone())) }
        let g = |k: &str| total.get(k).cloned().unwrap_or(0.into());
        let prev = |k: &str| previous.as_ref().and_then(|p| p.get(k)).and_then(Value::as_f64).unwrap_or(0.0);
        let mut summary = obj! {"calls" => prev("calls") + calls, "failedAttempts" => prev("failedAttempts") + failed, "requests" => g("requests"),
            "inputTokens" => g("inputTokens"), "cacheReadTokens" => g("cacheReadTokens"), "cacheWriteTokens" => g("cacheWriteTokens"), "outputTokens" => g("outputTokens")};
        if let Some(t) = total.get("thinkingTokens") { summary.set("thinkingTokens", t.clone()); }
        summary.set("searches", g("searches"));
        summary.set("fetches", g("fetches"));
        summary.set("apiEquivalentUsd", claude::api_equivalent_usd(&total, None));
        if let Some(models) = self.usage.get_mut("models") { models.set(model, summary); }
    }

    fn event(&mut self, mut e: Value) {
        let mut v = obj! {"at" => js::iso((self.now)())};
        if let Some(m) = e.as_object_mut() { for (k, x) in m.iter() { v.set(k.as_str(), x.clone()); } }
        if let Some(list) = self.usage.get_mut("events").and_then(Value::as_array_mut) { list.push(v); }
    }

    pub fn close(&mut self, reason: &str, reset_seconds: Option<f64>) {
        if self.state == State::Closed { return; }
        self.state = State::Closed;
        self.close_reason = Some(reason.into());
        let at = (self.now)();
        self.closed_at = Some(at);
        self.reset_at = reset_seconds.map(|s| at as f64 + s * 1000.0).filter(|r| r.is_finite() && r.abs() <= 8.64e15).map(|r| r as i64);
        let reset = self.reset_at.map(|r| Value::from(js::iso(r))).unwrap_or(Value::Null);
        self.event(obj! {"type" => "closed", "result" => reason, "resetAt" => reset});
    }

    fn short_wait(&mut self, ms: i64) -> i64 {
        let until = (self.now)() + ms;
        self.event(obj! {"type" => "shortWait", "untilAt" => js::iso(until)});
        until
    }

    /// A 429: a short wait (until the returned time), or the lane closes for quota.
    pub fn rate_limited(&mut self, reset_seconds: Option<f64>) -> Option<i64> {
        if self.state == State::Closed { return None; }
        let close = match reset_seconds { None => self.saw_no_hint_429, Some(s) => s > MAX_SHORT_RESET_SECONDS };
        if close { self.close("quota", reset_seconds); return None; }
        if reset_seconds.is_none() { self.saw_no_hint_429 = true; }
        Some(self.short_wait(match reset_seconds { None => 30_000, Some(s) => ((s + 5.0) * 1000.0) as i64 }))
    }

    pub fn reset_for_reopen(&mut self) {
        self.state = State::Unprobed;
        self.close_reason = None;
        self.closed_at = None;
        self.reset_at = None;
        self.closed_at_preflight = false;
        self.probed = false;
    }

    pub fn note_reopened(&mut self) { if self.close_reason.is_none() { self.event(obj! {"type" => "reopened", "result" => "open"}); } }

    /// Probes the lane once: open it, wait out a short rate limit and probe again, or close it.
    /// `wait_until` sleeps (and fails when the run's window ends); `check_window` fails when it has ended.
    pub fn probe(lane: &std::sync::Mutex<Lane>, create: &dyn Fn() -> Result<Arc<dyn Transport>, super::model::InvestmentError>,
        wait_until: &dyn Fn(i64) -> super::model::R<()>, check_window: &dyn Fn() -> super::model::R<()>, session: &dyn Fn() -> String) -> super::model::R<()> {
        {
            let mut l = lane.lock().unwrap();
            if l.probed { return Ok(()); }
            l.probed = true;
        }
        check_window()?;
        let model = lane.lock().unwrap().settings.claude_model.clone();
        let client = create();
        let mut response = match &client {
            Ok(c) => { lane.lock().unwrap().client = Some(c.clone()); claude::probe(c.as_ref(), &model, session()) }
            Err(e) => Err((if e.claude_failure() == Some("rate") { "rate" } else { "unavailable" }, None)),
        };
        check_window()?;
        if let (Err(("rate", Some(reset))), Ok(c)) = (&response, &client) {
            if *reset <= MAX_SHORT_RESET_SECONDS {
                let until = { let mut l = lane.lock().unwrap(); l.event(obj! {"type" => "preflight", "result" => "quota"}); l.short_wait(((reset + 5.0) * 1000.0) as i64) };
                wait_until(until)?;
                check_window()?;
                response = claude::probe(c.as_ref(), &model, session());
                check_window()?;
            }
        }
        let mut l = lane.lock().unwrap();
        match response {
            Ok(usage) => {
                l.record(&model, 0.0, 0.0, Some(&usage));
                l.state = State::Open;
                l.event(obj! {"type" => "preflight", "result" => "open"});
            }
            Err((failure, reset)) => {
                let reason = if failure == "rate" { "quota" } else { "unavailable" };
                l.event(obj! {"type" => "preflight", "result" => reason});
                l.closed_at_preflight = true;
                l.close(reason, if reason == "quota" { reset } else { None });
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_settings() {
        assert_eq!(model_name("claude-opus-5-5"), "Opus 5.5");
        assert_eq!(model_name("gpt-6.2-sol"), "GPT-6.2 Sol");
        assert_eq!(model_name("other"), "other");
        let s = settings_from(&|k| match k { "LEDGER_RESEARCH_CLAUDE_KINDS" => Some("all".into()), "LEDGER_RESEARCH_ATTEMPT_MINUTES" => Some("30".into()), _ => None });
        assert_eq!(s.claude_kinds.len(), 5);
        assert_eq!(s.claude_window_ms, 100 * 60_000);
        let d = settings_from(&|_| None);
        assert_eq!(d.claude_kinds, vec!["routine", "fresh", "reconcile"]);
        assert_eq!(d.claude_window_ms, (3 * 45 + 10) * 60_000);
        assert_eq!(eastern_time(1_764_441_000_000), "1:30 PM EST");
    }
}
