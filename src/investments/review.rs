//! A company review's record: the items research disposed of, the outcome (initiated, revised, held…), the
//! bridge from the old to the new value in cents, the held-out effects, and the provenance of the run.

use super::format::to_cents;
use super::js;
use super::model::{InvestmentError, R};
use super::validate::{case_value, scenario_weights, weighted_value, CASES};
use crate::json::{Map, Value};
use crate::obj;

const CASE_INPUTS: [&str; 4] = ["metric2030", "multiple", "netDebt2030", "dilutedShares2030"];
const UNREGISTERED_SOURCE: &str = "A disposition cites a source that is not in the register.";
const DAY_MS: i64 = 86_400_000;

fn arr(v: Option<&Value>) -> Vec<Value> { v.and_then(Value::as_array).cloned().unwrap_or_default() }
fn f(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
/// `a[key] === b[key]` for values read from JSON (absent and null differ).
fn same(a: &Value, b: &Value, k: &str) -> bool {
    match (a.get(k), b.get(k)) {
        (Some(Value::Number(x)), Some(Value::Number(y))) => x == y,
        (x, y) => x == y && !matches!(x, Some(Value::Number(n)) if n.is_nan()),
    }
}

fn cases_equal(a: Option<&Value>, b: Option<&Value>, check_probability: bool) -> bool {
    let a = a.filter(|v| v.truthy());
    let b = b.filter(|v| v.truthy());
    let (Some(a), Some(b)) = (a, b) else { return a.is_none() && b.is_none() };
    if check_probability && !same(a, b, "probabilityPct") { return false; }
    if a.str_or("kind", "") == "floor" || b.str_or("kind", "") == "floor" {
        return same(a, b, "kind") && same(a, b, "netCash2030") && same(a, b, "residual") && same(a, b, "dilutedShares2030");
    }
    CASE_INPUTS.iter().all(|k| same(a, b, k))
}

pub fn inputs_equal(a: &Value, b: Option<&Value>, method: i64) -> bool {
    let Some(b) = b.filter(|b| !b.is_null()) else { return false };
    a.get("method") == b.get("method") && CASES.iter().all(|k| cases_equal(a.get(k), b.get(k), method == 2))
}

/// Checks a report's dispositions; relabels immaterial items worth at least 1% of the base as outside the base.
pub fn check_dispositions(report: &Value, previous_accepted: Option<&Value>, since_flagged: bool, final_attempt: bool, method3_routine: bool) -> R<(Vec<String>, Vec<String>, Vec<Value>)> {
    if since_flagged && report.get("marketMove").and_then(|m| m.get("cause")).and_then(Value::as_str).is_none_or(|c| c.trim().is_empty()) {
        return Err(InvestmentError::validation("The stock moved against SPYG; marketMove must give its cause, or say no cause was found."));
    }
    let entries = arr(report.get("dispositions"));
    let sources: Vec<String> = arr(report.get("sources")).iter().map(|s| s.str_or("id", "").to_string()).collect();
    if entries.iter().any(|e| !sources.iter().any(|s| Some(s.as_str()) == e.get("sourceId").and_then(Value::as_str))) {
        return Err(InvestmentError::validation(UNREGISTERED_SOURCE));
    }
    let mut gaps = Vec::new();
    let method = if report.str_or("entryBasis", "") == "weighted" { 2 } else { 1 };
    if !method3_routine && inputs_equal(report.get("valuation").unwrap_or(&Value::Null), previous_accepted.and_then(|p| p.get("valuation")), method)
        && entries.iter().any(|e| e.str_or("disposition", "") == "revises") {
        if !final_attempt { return Err(InvestmentError::validation("A disposition says an input was revised, but the inputs equal the prior ones.")); }
        gaps.push("Inputs did not change for an item marked as revising.".to_string());
    }
    let mut flags = Vec::new();
    let base_value = f(report, "baseTarget").or_else(|| previous_accepted.and_then(|p| f(p, "baseTarget")));
    let dispositions = entries.into_iter().map(|item| {
        let d = item.str_or("disposition", "").to_string();
        let effect = f(&item, "effectPerShare").unwrap_or(f64::NAN);
        let id = crate::json::js_string(item.get("sourceId").unwrap_or(&Value::Null));
        if effect == 0.0 && (d == "outsideBase" || d == "revises") { flags.push(format!("Source {id} has zero effectPerShare for {d}.")); }
        if d == "immaterial" && base_value.is_some_and(|b| b > 0.0 && effect.abs() >= b / 100.0) {
            flags.push(format!("Source {id} was relabelled outsideBase because its effect is at least 1% of the base value."));
            let mut x = item.clone();
            x.set("disposition", "outsideBase");
            return x;
        }
        item
    }).collect();
    Ok((gaps, flags, dispositions))
}

pub fn late_days(published: &str, cutoff_at: i64) -> f64 {
    let a = js::date_parse(&js::eastern_day(cutoff_at)).map(|x| x as f64).unwrap_or(f64::NAN);
    let b = js::date_parse(published).map(|x| x as f64).unwrap_or(f64::NAN);
    (a - b) / DAY_MS as f64
}

fn part(key: &str, per_share: f64) -> Value { obj! {"key" => key, "perShare" => per_share} }

fn base_contributions(before: &Value, after: &Value, method: &str, new_value: f64) -> Vec<Value> {
    let old_shares = f(before, "dilutedShares2030").unwrap_or(f64::NAN);
    let new_shares = f(after, "dilutedShares2030").unwrap_or(f64::NAN);
    let floor = |c: &Value| c.str_or("kind", "") == "floor";
    if floor(before) || floor(after) {
        let inputs = |c: &Value| if floor(c) {
            (f(c, "residual").unwrap_or(f64::NAN), 1.0, -f(c, "netCash2030").unwrap_or(f64::NAN), true)
        } else {
            (f(c, "metric2030").unwrap_or(f64::NAN), f(c, "multiple").unwrap_or(f64::NAN), if method == "pe" { 0.0 } else { f(c, "netDebt2030").unwrap_or(f64::NAN) }, false)
        };
        let a = inputs(before);
        let b = inputs(after);
        let equity = |metric: f64, multiple: f64, debt: f64, floor: bool| { let v = metric * multiple - debt; if floor { js_max0(v) } else { v } };
        let old_equity = equity(a.0, a.1, a.2, a.3);
        let metric = equity(b.0, a.1, a.2, a.3);
        let multiple = equity(b.0, b.1, a.2, a.3);
        let cash = equity(b.0, b.1, b.2, b.3);
        return vec![
            part("metric", (metric - old_equity) / old_shares),
            part("multiple", (multiple - metric) / old_shares),
            part(if b.2 < 0.0 { "netCash" } else { "netDebt" }, (cash - multiple) / old_shares),
            part("shares", new_value * (old_shares - new_shares) / old_shares),
        ];
    }
    let g = |c: &Value, k: &str| f(c, k).unwrap_or(f64::NAN);
    let mut parts = vec![
        part("metric", (g(after, "metric2030") - g(before, "metric2030")) * g(before, "multiple") / old_shares),
        part("multiple", g(after, "metric2030") * (g(after, "multiple") - g(before, "multiple")) / old_shares),
    ];
    if method != "pe" {
        parts.push(part(if g(after, "netDebt2030") < 0.0 { "netCash" } else { "netDebt" }, (g(before, "netDebt2030") - g(after, "netDebt2030")) / old_shares));
    }
    parts.push(part("shares", new_value * (old_shares - new_shares) / old_shares));
    parts
}

/// `Math.max(0, v)` (NaN stays NaN).
fn js_max0(v: f64) -> f64 { if v.is_nan() { v } else { v.max(0.0) } }

pub struct Bridge { pub parts: Vec<Value>, pub total: f64 }

pub fn round_bridge(contributions: Vec<Value>, old_value: f64, new_value: f64) -> Bridge {
    let per = |p: &Value| f(p, "perShare").unwrap_or(f64::NAN);
    let mut largest = 0;
    for (i, p) in contributions.iter().enumerate() { if per(p).abs() > per(&contributions[largest]).abs() { largest = i; } }
    let mut cents: Vec<f64> = contributions.iter().map(|p| to_cents(per(p))).collect();
    let total = to_cents(new_value) - to_cents(old_value);
    let sum: f64 = cents.iter().fold(0.0, |s, c| s + c);
    if !cents.is_empty() { cents[largest] += total - sum; }
    let parts = contributions.into_iter().zip(cents).map(|(mut p, c)| { p.set("perShare", (if c == 0.0 || c.is_nan() { 0.0 } else { c }) / 100.0); p }).collect();
    Bridge { parts, total: total / 100.0 }
}

fn valuation_values(v: &Value) -> Option<[f64; 3]> {
    let method = v.str_or("method", "");
    let mut out = [0.0; 3];
    for (i, k) in CASES.iter().enumerate() {
        let c = v.get(k).filter(|c| c.truthy())?;
        out[i] = case_value(c, method)?;
    }
    Some(out)
}

fn weighted_bridge(before: &Value, after: &Value) -> Option<Bridge> {
    if before.get("method") != after.get("method") || inputs_equal(before, Some(after), 2) { return None; }
    let old_w = scenario_weights(before)?;
    let new_w = scenario_weights(after)?;
    let old_v = valuation_values(before)?;
    let new_v = valuation_values(after)?;
    let base_share = old_w[1] / 100.0;
    let mut parts: Vec<Value> = base_contributions(before.get("base")?, after.get("base")?, after.str_or("method", ""), new_v[1]).into_iter()
        .map(|mut p| { let x = f(&p, "perShare").unwrap_or(f64::NAN) * base_share; p.set("perShare", x); p }).collect();
    let new_value = weighted_value(&new_v, &new_w);
    parts.push(part("bear", (new_v[0] - old_v[0]) * (old_w[0] / 100.0)));
    parts.push(part("bull", (new_v[2] - old_v[2]) * (old_w[2] / 100.0)));
    parts.push(part("weights", new_value - weighted_value(&new_v, &old_w)));
    Some(round_bridge(parts, weighted_value(&old_v, &old_w), new_value))
}

/// The bridge between two valuations (scenario-weighted).
pub fn bridge_valuations(before: Option<&Value>, after: Option<&Value>) -> Option<Bridge> {
    weighted_bridge(before.filter(|v| v.truthy())?, after.filter(|v| v.truthy())?)
}

/// The bridge between two base cases under one method.
pub fn bridge_cases(before: Option<&Value>, after: Option<&Value>, method: &str, previous_method: &str) -> Option<Bridge> {
    let before = before.filter(|v| v.truthy())?;
    let after = after.filter(|v| v.truthy())?;
    if previous_method != method || cases_equal(Some(before), Some(after), false) { return None; }
    let old_value = case_value(before, method)?;
    let new_value = case_value(after, method)?;
    Some(round_bridge(base_contributions(before, after, method, new_value), old_value, new_value))
}

pub struct Phase3Review { pub kind: &'static str, pub outcome: Option<&'static str>, pub reason: Option<Option<&'static str>>, pub bridge: Option<Bridge> }

pub struct ReviewInput<'a> {
    pub report: &'a Value,
    pub previous: Option<&'a Value>,
    pub previous_accepted: Option<&'a Value>,
    pub accepted: bool,
    pub run_id: &'a str,
    pub at: i64,
    pub cutoff_at: i64,
    pub held_out: Option<&'a Value>,
    pub attempts: Vec<Value>,
    pub flags: Vec<String>,
    pub phase3: Option<Phase3Review>,
    /// Date, title and lateness of an item from the register.
    pub register_item: Option<&'a dyn Fn(&Value) -> (Value, Value, bool)>,
    /// Routine (Method 3) deltas as applied.
    pub routine_deltas: Option<&'a [Value]>,
}

pub struct ReviewResult { pub review: Value, pub held_out: Value, pub report: Option<Value> }

pub fn review_of(input: ReviewInput) -> R<ReviewResult> {
    let report = input.report;
    let method = if report.str_or("entryBasis", "") == "weighted" { 2 } else { 1 };
    let previous_date = input.previous.map(|p| {
        let cutoff = p.get("provenance").and_then(|x| x.get("cutoffAt")).and_then(Value::as_str).unwrap_or_else(|| p.str_or("asOf", ""));
        js::date_parse(cutoff).map(js::eastern_day).unwrap_or_default()
    });
    let sources = arr(report.get("sources"));
    let mut items = Vec::new();
    for item in arr(report.get("dispositions")) {
        let source_id = item.get("sourceId").and_then(Value::as_str).unwrap_or("");
        let Some(source) = sources.iter().rev().find(|s| s.str_or("id", "") == source_id) else { return Err(InvestmentError::validation(UNREGISTERED_SOURCE)) };
        let registered = input.register_item.map(|r| r(&item));
        let date = registered.as_ref().map(|r| r.0.clone()).unwrap_or_else(|| source.get("publishedAt").cloned().unwrap_or_default());
        let date_text = date.as_str().unwrap_or("").to_string();
        let late = match &registered { Some(r) => r.2, None => !date_text.is_empty() && previous_date.as_ref().is_some_and(|p| !p.is_empty() && date_text.as_str() < p.as_str()) };
        let title = registered.as_ref().map(|r| r.1.clone()).unwrap_or_else(|| source.get("title").cloned().unwrap_or_default());
        items.push(obj! {"sourceId" => source_id, "url" => source.get("url").cloned().unwrap_or_default(), "title" => title, "date" => date,
            "disposition" => item.get("disposition").cloned().unwrap_or_default(), "case" => item.get("case").cloned().unwrap_or_default(),
            "target" => item.get("target").cloned().unwrap_or_default(), "effectPerShare" => item.get("effectPerShare").cloned().unwrap_or_default(),
            "note" => item.get("note").cloned().unwrap_or_default(), "late" => late,
            "lateDays" => if late { Value::from(late_days(&date_text, input.cutoff_at)) } else { Value::Null }});
    }
    let changed = match input.routine_deltas {
        Some(d) => d.iter().any(|x| x.get("from") != x.get("to")),
        None => !inputs_equal(report.get("valuation").unwrap_or(&Value::Null), input.previous_accepted.and_then(|p| p.get("valuation")), method),
    };
    let mut outcome = if !input.accepted { "needsEvidence" } else if input.previous_accepted.is_none() { "initiated" } else if changed { "revised" } else if !items.is_empty() { "heldOnEvidence" } else { "notReexamined" };
    if let Some(o) = input.phase3.as_ref().and_then(|p| p.outcome) { outcome = o; }
    let mut reason: Option<&str> = None;
    let mut revision_late_days = Value::Null;
    let mut revision_bridge: Option<Bridge> = None;
    if outcome == "revised" {
        if let Some(pa) = input.previous_accepted {
            let mut driver: Option<&Value> = None;
            for item in &items {
                let effect = |v: &Value| f(v, "effectPerShare").unwrap_or(f64::NAN).abs();
                if item.str_or("disposition", "") == "revises" && driver.is_none_or(|d| effect(item) > effect(d)) { driver = Some(item); }
            }
            reason = Some(match driver { Some(d) => if d.get("late").is_some_and(Value::truthy) { "lateEvidence" } else { "newEvidence" }, None => "modelCorrection" });
            revision_late_days = driver.and_then(|d| d.get("lateDays").cloned()).unwrap_or(Value::Null);
            if input.routine_deltas.is_none() && input.phase3.is_none() {
                let before = pa.get("valuation").cloned().unwrap_or_default();
                let after = report.get("valuation").cloned().unwrap_or_default();
                revision_bridge = if method == 2 { bridge_valuations(Some(&before), Some(&after)) }
                    else { bridge_cases(before.get("base"), after.get("base"), after.str_or("method", ""), before.str_or("method", "")) };
            }
        }
    }
    let mut phase3_kind = None;
    if let Some(p3) = input.phase3 {
        if let Some(r) = p3.reason { reason = r; revision_late_days = Value::Null; }
        revision_bridge = p3.bridge;
        phase3_kind = Some(p3.kind);
    }
    let sets_value = matches!(outcome, "initiated" | "revised" | "confirmedFresh" | "rates" | "methodBreak");
    let set_at = if sets_value { js::iso(input.cutoff_at) } else {
        input.held_out.and_then(|h| h.get("since")).and_then(Value::as_str).map(str::to_string)
            .or_else(|| input.previous_accepted.and_then(|p| p.get("asOf")).and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| js::iso(input.at))
    };
    let mut by_url = if sets_value { Map::new() } else { input.held_out.and_then(|h| h.get("byUrl")).and_then(Value::as_object).cloned().unwrap_or_default() };
    if !sets_value {
        for item in &items {
            if matches!(item.str_or("disposition", ""), "outsideBase" | "immaterial") {
                by_url.insert(item.str_or("url", ""), item.get("effectPerShare").cloned().unwrap_or_default());
            }
        }
    }
    let per_share = by_url.iter().fold(0.0, |s, (_, v)| s + v.as_f64().unwrap_or(f64::NAN));
    let base_value = if input.accepted { f(report, "baseTarget") } else { input.previous_accepted.and_then(|p| f(p, "baseTarget")) };
    let pct = match base_value { Some(b) if b > 0.0 => per_share / b * 100.0, _ => 0.0 };
    let (bridge_parts, bridge_total) = match revision_bridge { Some(b) => (Value::Array(b.parts), Value::from(b.total)), None => (Value::Null, Value::Null) };
    let review = obj! {"runId" => input.run_id, "kind" => phase3_kind.unwrap_or("routine"), "outcome" => outcome, "reason" => reason.map(Value::from).unwrap_or(Value::Null),
        "lateDays" => revision_late_days, "items" => Value::Array(items), "heldOut" => obj! {"perShare" => per_share, "pct" => pct, "since" => set_at.as_str()},
        "bridge" => bridge_parts, "bridgeTotal" => bridge_total, "setAt" => set_at.as_str(), "attempts" => Value::Array(input.attempts),
        "flags" => Value::Array(input.flags.into_iter().map(Value::from).collect())};
    let held_out = obj! {"since" => set_at.as_str(), "byUrl" => Value::Object(by_url)};
    if input.routine_deltas.is_none() { return Ok(ReviewResult { review, held_out, report: None }); }
    let previous = input.previous.cloned().unwrap_or_default();
    let mut written = report.clone();
    for (k, from) in [("body", "body"), ("report", "report"), ("leadership", "leadership"), ("expertViews", "expertViews"), ("market", "market")] {
        // { ...report, body, report, leadership, expertViews, market } — an absent field is written as undefined (dropped).
        match previous.get(from) { Some(v) => written.set(k, v.clone()), None => { if let Some(m) = written.as_object_mut() { m.remove(k); } } }
    }
    let underwrite = previous.get("underwriteAsOf").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| previous.get("asOf").cloned().unwrap_or_default());
    written.set("underwriteAsOf", underwrite);
    Ok(ReviewResult { review, held_out, report: Some(written) })
}

/// Splits a newest-first series as stored: the latest 260, every week's last, the first, and value-setting points.
pub fn kept_series(series: Vec<Value>, latest: usize) -> (Vec<Value>, Vec<Value>) {
    let day_of = |p: &Value| js::date_parse(p.str_or("asOf", "")).map(js::eastern_day).unwrap_or_default();
    if series.is_empty() || day_of(&series[0]).as_str() >= "2032-01-01" {
        let mut kept = series;
        let dropped = if kept.len() > latest { kept.split_off(latest) } else { Vec::new() };
        return (kept, dropped);
    }
    let mut kept = Vec::new();
    let mut dropped = Vec::new();
    let mut weeks = std::collections::HashSet::new();
    let n = series.len();
    for (index, point) in series.into_iter().enumerate() {
        let day = js::date_parse(&day_of(&point)).unwrap_or(0);
        let weekday = (day.div_euclid(DAY_MS) + 4).rem_euclid(7);
        let monday = day - ((weekday + 6) % 7) * DAY_MS;
        let last_of_week = weeks.insert(monday);
        let keeps = matches!(point.str_or("outcome", ""), "initiated" | "revised" | "confirmedFresh" | "rates" | "methodBreak");
        if index < latest || index == n - 1 || last_of_week || keeps { kept.push(point); } else { dropped.push(point); }
    }
    (kept, dropped)
}

pub struct ProvenanceInput<'a> {
    pub attempt: i64,
    pub cutoff_at: i64,
    pub completed_at: i64,
    pub method: i64,
    pub kind: Option<&'a str>,
    pub claude: Option<Value>,
    pub fallback_reason: Option<&'a str>,
}

pub fn provenance(input: ProvenanceInput) -> Value {
    let mut p = obj! {"method" => input.method, "attempt" => input.attempt, "cutoffAt" => js::iso(input.cutoff_at), "completedAt" => js::iso(input.completed_at)};
    if let Some(c) = input.claude {
        p.set("model", c.get("model").cloned().unwrap_or_default());
        p.set("cli", format!("@anthropic-ai/sdk {}", super::claude::CLAUDE_SDK_VERSION));
        p.set("effort", c.get("effort").cloned().unwrap_or_default());
        p.set("promptHash", super::claude_prompts::prompt_hash(c.str_or("kind", "")));
        p.set("output", "tool");
        p.set("corrections", c.get("corrections").cloned().unwrap_or_default());
        p.set("usage", c.get("usage").cloned().unwrap_or_default());
        return p;
    }
    p.set("model", super::prompts::research_model());
    p.set("cli", super::prompts::research_cli());
    p.set("promptHash", match input.kind { Some(k) => super::prompts::prompt_hash_of(k), None => super::prompts::prompt_hash() });
    p.set("effort", super::prompts::RESEARCH_EFFORT);
    p.set("output", "schema");
    if let Some(r) = input.fallback_reason { p.set("fallbackReason", r); }
    p
}
