//! The research pipeline: checkpoints, the shared helpers of a review (history, series, scores, register), the
//! evaluators that check each model output, the lane ladder (Claude, then a GPT fallback), and the research run.
//! The Method 3 cut-over is in `cutover.rs`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::batch::Batch;
use super::claude::{self, Evaluation};
use super::claude_prompts::{self, ClaudePacket};
use super::lane::{self, Lane, State, MIN_CLAUDE_TIME_MS, MIN_FALLBACK_TIME_MS};
use super::model::{entry_prices, research_window, symbol_ok, InvestmentError, Kind, R, COMPANY_LIMIT, TARGET_END, YEAR_MS};
use super::prompts::{self, Packet, PromptCtx};
use super::register::{self, document_id_for, register_url};
use super::review::{self, ProvenanceInput, ReviewInput};
use super::validate::{self, CASES};
use super::{broker, deltas, federal, fresh, holdings, js, method3, phase3, risk, scores, since, watches, Investments};
use crate::json::{self, Map, Value};
use crate::obj;

pub const SERIES_LIMIT: usize = 260;
pub const RESEARCH_WINDOW_MS: i64 = 30 * 60_000;
pub const MAX_RESEARCH_RETRIES: usize = 2;

fn arr(v: Option<&Value>) -> Vec<Value> { v.and_then(Value::as_array).cloned().unwrap_or_default() }
fn f(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn opt(v: Option<f64>) -> Value { v.map(Value::from).unwrap_or(Value::Null) }
/// Sets a key, or removes it for `undefined`.
fn put(v: &mut Value, k: &str, x: Option<Value>) { match x { Some(x) => v.set(k, x), None => { if let Some(m) = v.as_object_mut() { m.remove(k); } } } }
fn strings(v: &[Value]) -> Vec<String> { v.iter().filter_map(|x| x.as_str().map(str::to_string)).collect() }
fn push_unique(list: &mut Vec<String>, s: &str) { if !list.iter().any(|x| x == s) { list.push(s.to_string()); } }

pub fn seed_register_of(inv: &Investments) {
    let reports: Vec<Value> = inv.reports().0.into_iter().map(|(_, r)| r).collect();
    let _ = register::seed_from_reports(&inv.store.conn(), &reports, (inv.now)());
}

/// The run's checkpoint for a slot: continued when resuming the same slot, else new.
pub fn checkpoint_for(inv: &Investments, job: &Value, week: &str, resume: bool) -> R<Value> {
    let existing = if resume { inv.store.get("runCheckpoint").filter(|c| !c.is_null()) } else { None };
    let checkpoint = match existing.filter(|e| e.str_or("key", "") == week) {
        Some(mut cp) => { if cp.get("runId").is_none_or(|r| r.is_null()) { cp.set("runId", job.get("id").cloned().unwrap_or_default()); } cp }
        None => {
            let due = js::date_parse(&research_window((inv.now)()).due).unwrap_or(0);
            let completed: Vec<Value> = if resume {
                inv.reports().0.iter().filter(|(_, r)| js::date_parse(r.str_or("asOf", "")).is_some_and(|t| t >= due)).map(|(_, r)| r.get("symbol").cloned().unwrap_or_default()).collect()
            } else { Vec::new() };
            let mut cp = obj! {"key" => week, "runId" => job.get("id").cloned().unwrap_or_default(), "startedAt" => job.get("startedAt").cloned().unwrap_or_default(),
                "targetSymbols" => Value::Array(Vec::new()), "completedSymbols" => Value::Array(completed), "catchUpAttempts" => 0};
            if resume { cp.set("candidates", Value::Array(Vec::new())); }
            cp
        }
    };
    inv.store.transaction(|| {
        inv.store.set("job", job);
        inv.store.set("attemptedRun", &week.into());
        inv.store.set("runCheckpoint", &checkpoint);
        Ok::<(), String>(())
    }).map_err(InvestmentError::bad)?;
    Ok(checkpoint)
}

// ---- Values and digests.

pub fn cagr(value: Option<f64>, price: Option<f64>, years: f64) -> Option<f64> {
    match (value, price) { (Some(v), Some(p)) if v != 0.0 && p != 0.0 && years > 0.0 => Some((v / p).powf(1.0 / years) - 1.0), _ => None }
}

pub fn change_pct(before: Option<f64>, after: Option<f64>) -> Option<f64> {
    match (before, after) { (Some(b), Some(a)) if b != 0.0 && !b.is_nan() => Some((a / b - 1.0) * 100.0), _ => None }
}

fn legacy_change(r: &Value) -> Map {
    let mut m = Map::new();
    for k in ["symbol", "baseTarget", "previousTarget", "targetChangePct", "changed", "why"] { if let Some(v) = r.get(k) { m.insert(k, v.clone()); } }
    m
}

/// A company's line in the run digest.
pub fn digest_entry(report: &Value, since: &Value, review: &Value, quote: Option<&Value>) -> Value {
    let mut d = Value::Object(legacy_change(report));
    let set = |d: &mut Value, k: &str, v: Option<&Value>| { if let Some(v) = v { d.set(k, v.clone()); } };
    for k in ["outcome", "reason", "lateDays", "kind"] { set(&mut d, k, review.get(k)); }
    set(&mut d, "method", report.get("valuation").and_then(|v| v.get("method")));
    for k in ["entryBasis", "entryValue", "previousEntryValue", "entryChangePct", "weights", "weightedValue"] { set(&mut d, k, report.get(k)); }
    set(&mut d, "price", quote.and_then(|q| q.get("price")));
    let prev = since.get("prev").filter(|p| p.truthy());
    set(&mut d, "pricePct", prev.and_then(|p| p.get("stockPct")));
    set(&mut d, "benchPct", prev.and_then(|p| p.get("benchPct")));
    set(&mut d, "excessPct", prev.and_then(|p| p.get("excessPct")));
    for k in ["cagrThen", "cagrNow", "neededPct15"] { set(&mut d, k, since.get(k)); }
    let held = review.get("heldOut").cloned().unwrap_or_default();
    set(&mut d, "heldOutPct", held.get("pct"));
    set(&mut d, "heldOutPerShare", held.get("perShare"));
    set(&mut d, "heldOutSince", held.get("since"));
    let items: Vec<Value> = arr(review.get("items")).iter().map(|i| prompts::pick(i, &["date", "title", "url", "disposition", "effectPerShare", "late", "lateDays"])).collect();
    d.set("items", Value::Array(items));
    set(&mut d, "bridge", review.get("bridge"));
    set(&mut d, "bridgeTotal", review.get("bridgeTotal"));
    if since.get("flagged").is_some_and(Value::truthy) { set(&mut d, "marketCause", report.get("marketMove").and_then(|m| m.get("cause"))); }
    let since_set = match since.get("sinceSet") { Some(s) if s.truthy() => Some(prompts::pick(s, &["since", "stockPct", "benchPct", "excessPct"])), other => other.cloned() };
    set(&mut d, "sinceSet", since_set.as_ref());
    set(&mut d, "estimates", since.get("estimates"));
    set(&mut d, "acceptedAsOf", report.get("acceptedAsOf"));
    if let Some(p) = report.get("provenance").filter(|p| p.truthy()) {
        set(&mut d, "model", p.get("model"));
        set(&mut d, "effort", p.get("effort"));
        if let Some(r) = p.get("fallbackReason").filter(|r| r.truthy()) { d.set("fallbackReason", r.clone()); }
    }
    d
}

/// The accepted view of a report: its values and the watch state the next review starts from.
pub fn accepted_of(report: &Value, run_id: &str) -> Value {
    let mut a = obj! {"runId" => run_id};
    for k in ["asOf", "valuation", "bearTarget", "baseTarget", "bullTarget", "weights", "weightedValue", "factors"] { if let Some(v) = report.get(k) { a.set(k, v.clone()); } }
    a.set("watchState", prompts::pick(report, &["name", "market", "leadership", "sources", "watches", "watchRows", "allowances"]));
    if report.get("provenance").and_then(|p| f(p, "method")) == Some(3.0) { a.set("provenance", report.get("provenance").cloned().unwrap()); }
    a
}

fn accepted_weights(accepted: Option<&Value>) -> Map {
    let Some(a) = accepted else { return Map::new() };
    let (Some(bear), Some(base), Some(bull)) = (f(a, "bearTarget"), f(a, "baseTarget"), f(a, "bullTarget")) else { return Map::new() };
    let Some(w) = validate::scenario_weights(a.get("valuation").unwrap_or(&Value::Null)) else { return Map::new() };
    let mut m = Map::new();
    m.insert("weights", validate::weights_value(&w));
    m.insert("weightedValue", validate::weighted_value(&[bear, base, bull], &w));
    m.insert("tenPointShift", 0.10 * (bear - bull));
    m
}

pub fn documents_for(inv: &Investments, ids: &[String]) -> Vec<(String, Value)> {
    let docs = register::documents(&inv.store.conn(), ids);
    let mut out: Vec<(String, Value)> = Vec::new();
    for d in docs { let id = d.str_or("id", "").to_string(); if !out.iter().any(|(k, _)| *k == id) { out.push((id, d)); } }
    out
}

fn check_listed_items(items: &[Value], dispositions: &[Value], by_url: bool, explain: bool) -> R<()> {
    let listed: Vec<Value> = if by_url { items.iter().map(|i| obj! {"id" => i.get("url").cloned().unwrap_or_default()}).collect() } else { items.to_vec() };
    match watches::check_items(&listed, dispositions) {
        Err(e) if explain && e.validation && e.message == "Every listed item needs a disposition." => {
            let covered: Vec<&Value> = dispositions.iter().filter_map(|d| d.get("sourceId")).collect();
            let key = if by_url { "url" } else { "id" };
            let missing: Vec<String> = items.iter().filter(|i| !i.get(key).is_some_and(|k| covered.contains(&k)))
                .map(|i| format!("{} ({})", json::js_string(i.get("id").unwrap_or(&Value::Null)), json::js_string(i.get("title").unwrap_or(&Value::Null)))).collect();
            Err(InvestmentError::correction(e.message.clone(), format!("{} Missing: {}.", e.message, missing.join(", "))))
        }
        other => other,
    }
}

fn validate_review_evidence(report: &Value, packet: &Packet, watch_list: &[Value], explain: bool) -> R<()> {
    let sources = arr(report.get("sources"));
    let mapped = |id: &Value| sources.iter().rev().find(|s| s.get("id") == Some(id)).map(|s| document_id_for(&register_url(s.str_or("url", "")))).unwrap_or_default();
    let dispositions: Vec<Value> = arr(report.get("dispositions")).iter().map(|d| obj! {"sourceId" => mapped(d.get("sourceId").unwrap_or(&Value::Null))}).collect();
    check_listed_items(&packet.items, &dispositions, false, explain)?;
    watches::check_watch_rows(watch_list, &arr(report.get("watchRows")), &sources)
}

/// Per-share effects reported on the ordinary-share basis, moved to the listed (ADR) basis.
pub fn listed_review_effects(report: &Value, adr_ratio: f64) -> Value {
    if adr_ratio == 1.0 { return report.clone(); }
    let mut r = report.clone();
    if let Some(list) = report.get("dispositions").and_then(Value::as_array) {
        r.set("dispositions", Value::Array(list.iter().map(|d| { let mut x = d.clone(); x.set("effectPerShare", f(d, "effectPerShare").unwrap_or(f64::NAN) * adr_ratio); x }).collect()));
    }
    if let Some(list) = report.get("factors").and_then(Value::as_array) {
        r.set("factors", Value::Array(list.iter().map(|x| match f(x, "effectPerShare") { Some(e) => { let mut y = x.clone(); y.set("effectPerShare", e * adr_ratio); y } None => x.clone() }).collect()));
    }
    r
}

/// The listing's ADR ratio from the newest snapshot that states one (or the packet's).
pub fn stock_analysis_listing(snapshots: &Value, evidence: &Value) -> Option<Value> {
    let has = |s: &Value| f(s, "adrPriceDivisor").is_some_and(|d| d.is_finite() && d >= 1.0);
    let mut rows: Vec<(String, Value)> = snapshots.as_object().map(|m| m.iter().filter(|(_, r)| has(r)).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
    let observed = |v: &Value| js::date_parse(v.str_or("observedAt", "")).map(|t| t as f64).unwrap_or(f64::NAN);
    rows.sort_by(|(ad, a), (bd, b)| {
        let diff = observed(b) - observed(a);
        if diff.is_nan() || diff == 0.0 { bd.cmp(ad) } else if diff > 0.0 { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Less }
    });
    let snapshot = rows.into_iter().next().map(|(_, v)| v).or_else(|| (evidence.truthy() && has(evidence)).then(|| evidence.clone()))?;
    let ratio = f(&snapshot, "adrPriceDivisor").unwrap_or(1.0);
    (ratio > 1.0).then(|| obj! {"adrRatio" => ratio, "source" => "stockAnalysis", "observedAt" => snapshot.get("observedAt").cloned().unwrap_or_default()})
}

pub fn evaluate_fresh(raw: &Value, symbol: &str, packet: &Packet, tier: i64, at: i64, watch_list: &[Value], adr_ratio: f64, explain: bool) -> R<Value> {
    let ctx = validate::FreshCtx { at, items: &packet.items, watches: &packet.watches, exit_rate: packet.exit_rate.unwrap_or(f64::NAN), tier, adr_ratio };
    let validated = validate::validate_fresh(raw, symbol, &ctx)?;
    if !validated.get("forecast").is_none_or(Value::is_null) { validate_review_evidence(validated.get("report").unwrap(), packet, watch_list, explain)?; }
    Ok(validated)
}

fn packet_watch_names(packet: &Packet) -> Vec<Value> { packet.watches.iter().map(|w| obj! {"id" => w.get("id").cloned().unwrap_or_default(), "name" => w.get("id").cloned().unwrap_or_default()}).collect() }

pub struct RoutineInput {
    pub symbol: String, pub run_id: String, pub standing: Value, pub tier: i64, pub exit_rate: f64, pub adr_ratio: Option<f64>,
    pub packet: Packet, pub flagged: bool, pub history: Vec<Value>, pub accepted_factors: Vec<Value>,
}

pub struct AppliedRoutine { pub applied: deltas::Applied, pub output: Value }

pub fn apply_routine(inv: &Investments, input: &RoutineInput, output: &Value) -> R<AppliedRoutine> {
    let ids = register::register_sources(&inv.store.conn(), &input.run_id, &arr(output.get("sources")), (inv.now)());
    let reg = |id: &Value| -> Value { id.as_str().and_then(|s| ids.iter().rev().find(|(k, _)| k == s)).map(|(_, d)| Value::from(d.as_str())).unwrap_or_else(|| id.clone()) };
    let delta_list: Vec<Value> = arr(output.get("deltas")).iter().map(|d| { let mut x = d.clone(); x.set("evidenceIds", Value::Array(arr(d.get("evidenceIds")).iter().map(reg).collect())); x }).collect();
    let dispositions: Vec<Value> = arr(output.get("dispositions")).iter().map(|d| { let mut x = d.clone(); x.set("sourceId", reg(d.get("sourceId").unwrap_or(&Value::Null))); x }).collect();
    let evidence: Vec<String> = delta_list.iter().flat_map(|d| strings(&arr(d.get("evidenceIds")))).collect();
    let documents = documents_for(inv, &evidence);
    let mut stored = input.standing.clone();
    stored.set("exitRatePct", input.exit_rate);
    stored.set("tier", input.tier);
    if let Some(a) = input.adr_ratio { stored.set("adrRatio", a); }
    let applied = deltas::apply_deltas(&stored, &delta_list, &documents, &dispositions, &input.history, &input.accepted_factors)?;
    Ok(AppliedRoutine { applied, output: output.clone() })
}

/// Checks a routine review and applies its deltas in a draft (undone): the result to choose from.
pub fn evaluate_routine(inv: &Investments, input: &RoutineInput, raw: &Value, explain: bool) -> R<AppliedRoutine> {
    let validated = validate::validate_routine(raw, (inv.now)(), &input.packet.items, input.flagged)?;
    let output = listed_review_effects(&validated, input.adr_ratio.unwrap_or(1.0));
    let mut sources: Vec<Value> = input.packet.items.iter().map(|i| { let mut x = i.clone(); if x.get("publishedAt").is_none_or(Value::is_null) { x.set("publishedAt", ""); } x }).collect();
    sources.extend(arr(output.get("sources")));
    let mut check = output.clone();
    check.set("sources", Value::Array(sources));
    validate_review_evidence(&check, &input.packet, &input.packet.watches, explain)?;
    inv.store.draft(|| apply_routine(inv, input, &output))
}

pub fn evaluate_reconcile(raw: &Value, differences: &[Value], evidence: &[(String, Value)]) -> R<Vec<Value>> {
    let answers = validate::validate_reconcile(raw, differences)?;
    if answers.iter().any(|a| a.str_or("supports", "") != "unresolved" && arr(a.get("evidenceIds")).iter().any(|id| !evidence.iter().any(|(k, _)| Some(k.as_str()) == id.as_str()))) {
        return Err(InvestmentError::validation("A reconciliation answer cites a source that is not in the register."));
    }
    Ok(answers)
}

pub struct ReportInput { pub symbol: String, pub comparison: Option<Value>, pub previous_accepted: Option<Value>, pub method: i64, pub watches: Vec<Value>,
    pub items: Vec<Value>, pub flagged: bool, pub allowances: Vec<Value>, pub final_attempt: bool }

pub fn evaluate_report(input: &ReportInput, raw: &Value, at: i64, explain: bool) -> R<(Value, (Vec<String>, Vec<String>, Vec<Value>))> {
    let mut validated = validate::validate_report(raw, &input.symbol, input.comparison.as_ref(), at, input.final_attempt, Some(&input.watches))?;
    validated.set("entryBasis", if input.method == 2 && validated.str_or("kind", "") == "stock" { "weighted" } else { "base" });
    validated.set("watches", Value::Array(input.watches.clone()));
    let sources = arr(validated.get("sources"));
    let url_of = |id: &Value| sources.iter().rev().find(|s| s.get("id") == Some(id)).map(|s| register_url(s.str_or("url", ""))).unwrap_or_default();
    let dispositions: Vec<Value> = arr(validated.get("dispositions")).iter().map(|d| obj! {"sourceId" => url_of(d.get("sourceId").unwrap_or(&Value::Null))}).collect();
    check_listed_items(&input.items, &dispositions, true, explain)?;
    watches::check_watch_rows(&input.watches, &arr(validated.get("watchRows")), &sources)?;
    let checked = review::check_dispositions(&validated, input.previous_accepted.as_ref(), input.flagged, input.final_attempt, false)?;
    watches::check_triggers(&arr(validated.get("watchRows")), &checked.2)?;
    watches::check_allowances(&input.allowances, &validated)?;
    Ok((validated, checked))
}

pub fn evaluate_discovery(raw: &Value) -> R<()> {
    if raw.get("symbols").and_then(Value::as_array).is_none() { return Err(InvestmentError::validation("Invalid candidate shortlist.")); }
    Ok(())
}

pub fn failure_reason(e: &InvestmentError) -> String {
    if e.validation || e.is_execution() { return e.message.clone(); }
    if prompts::is_rate_limited(&e.message) { "The research provider rate limit was reached.".into() } else { "Research ended with an unexpected error.".into() }
}

fn was_declined(e: Option<&InvestmentError>) -> bool { e.and_then(InvestmentError::claude_failure) == Some("declined") }
fn needs_lean(e: Option<&InvestmentError>) -> bool { matches!(e.and_then(InvestmentError::claude_failure), Some("cutoff") | Some("context") | Some("timeout")) }

fn active_companies(active: &[(String, usize)]) -> String {
    if active.len() > 4 { format!("{} companies", active.len()) } else { active.iter().map(|(s, _)| s.clone()).collect::<Vec<_>>().join(", ") }
}

// ---- Calls through the lanes.

/// One model call: its prompt (GPT), packet (Claude), schema and the check its output must pass.
pub struct Call<'a> {
    pub kind: &'static str,
    pub prompt: String,
    pub schema: Value,
    pub packet: Box<dyn Fn() -> ClaudePacket + Sync + 'a>,
    pub evaluate: Option<Box<dyn Fn(&Value) -> R<()> + Sync + 'a>>,
}

/// The calls one attempt made: its lane, whether a call started, and what Claude used.
#[derive(Default)]
pub struct AttemptCalls { pub lane: &'static str, pub started: bool, pub fallback_reason: Option<String>, pub claude: Vec<(Value, Value, i64)> }

impl AttemptCalls { pub fn new(lane: &'static str, fallback: Option<String>) -> Mutex<AttemptCalls> { Mutex::new(AttemptCalls { lane, started: false, fallback_reason: fallback, claude: Vec::new() }) } }

/// The lane ladder of one company: Claude twice, then a GPT fallback when allowed.
#[derive(Default, Clone)]
pub struct Ladder { pub claude_attempts: usize, pub last_claude_error: Option<InvestmentError>, pub fallback: Option<String> }

pub struct Lanes<'a> {
    pub inv: &'a Arc<Investments>,
    pub batch: Arc<Batch>,
    pub lane: Arc<Mutex<Lane>>,
    pub deadline: i64,
}

impl Lanes<'_> {
    fn now(&self) -> i64 { (self.inv.now)() }

    pub fn call_gpt(&self, call: &Call, timeout: i64) -> R<Value> {
        let token = self.lane.lock().unwrap().start_gpt_call(&prompts::research_model());
        let result = (self.inv.research.hooks.research)(&call.prompt, &call.schema, timeout);
        self.lane.lock().unwrap().finish_gpt_call(token, result.is_err());
        result
    }

    /// `routeCall`: a GPT call through the batch, or a Claude call through the lane's queue.
    pub fn route(&self, call: &Call, calls: &Mutex<AttemptCalls>, on_start: &(dyn Fn() + Sync), retry: bool, lean: bool, check_claude_start: Option<&(dyn Fn() -> R<()> + Sync)>) -> R<Value> {
        let mark_started = || { let mut c = calls.lock().unwrap(); if !c.started { on_start(); c.started = true; } };
        let lane_name = calls.lock().unwrap().lane;
        if lane_name == "gpt" {
            return self.batch.call(retry, |timeout| {
                let (fallback, started) = { let c = calls.lock().unwrap(); (c.fallback_reason.is_some(), c.started) };
                if fallback && !started { self.batch.check_start(MIN_FALLBACK_TIME_MS, retry)?; }
                mark_started();
                self.call_gpt(call, timeout)
            });
        }
        let (model, effort) = { let l = self.lane.lock().unwrap(); (l.settings.claude_model.clone(), l.settings.claude_effort.clone()) };
        let priority = if lane::may_fall_back(call.kind) { 1 } else { 0 };
        let floor = || if calls.lock().unwrap().started { 0 } else { MIN_CLAUDE_TIME_MS };
        let work = |timeout: i64| -> R<Value> {
            if let Some(check) = check_claude_start { check()?; }
            let packet = (call.packet)();
            let normal = claude::budget_for(call.kind);
            let budget = if lean { claude::lean_budget(normal) } else { normal };
            let system = claude_prompts::system_prompt(call.kind, budget);
            mark_started();
            let client = self.lane.lock().unwrap().client.clone().ok_or_else(|| lane::lane_closed("unavailable", None))?;
            let evaluate = |raw: &Value| -> Result<(), Evaluation> {
                match call.evaluate.as_ref().map(|e| e(raw)) {
                    None | Some(Ok(())) => Ok(()),
                    Some(Err(e)) => Err(match &e.kind { Kind::Correction(c) => Evaluation::Correction { message: e.message.clone(), correction: c.clone() }, _ if e.validation => Evaluation::Rejected(e.message.clone()), _ => Evaluation::Other(e) }),
                }
            };
            let batch = self.batch.clone();
            let stopped = move || batch.claude_stopped();
            let now = self.inv.now.clone();
            let now_fn = move || now();
            let result = claude::run_call(claude::CallInput { client: client.as_ref(), model: &model, effort: &effort, kind: call.kind, system: &system,
                packet_text: &packet.text, packet_urls: &packet.urls, schema: &call.schema, budget, evaluate: Some(&evaluate),
                deadline: self.deadline.min(self.now().saturating_add(timeout)), stopped: &stopped, now: &now_fn, session_id: Some((self.inv.ids)()) });
            match result {
                Ok(r) => {
                    self.lane.lock().unwrap().record_call(&model, false, Some(&r.usage));
                    calls.lock().unwrap().claude.push((r.usage.clone(), r.trace.get("seen").cloned().unwrap_or_default(), r.corrections));
                    Ok(r.output)
                }
                Err(e) => {
                    self.lane.lock().unwrap().record_call(&model, true, Some(&e.usage));
                    let corrections = arr(e.trace.get("corrections")).len().min(2) as i64;
                    calls.lock().unwrap().claude.push((e.usage.clone(), e.trace.get("seen").cloned().unwrap_or_default(), corrections));
                    let mut error = e.error.clone();
                    if e.rejected.is_some() { error = InvestmentError::of(Kind::Rejection, error.message, 400); }
                    Err(error)
                }
            }
        };
        let result = self.batch.claude_call(priority, &floor, &work);
        self.batch.poke();
        result
    }

    /// The next rung of a company's ladder: Claude, or the GPT fallback with its reason.
    pub fn next_rung(&self, kind: &str, ladder: &Ladder) -> Option<(&'static str, Option<String>)> {
        let remaining = self.deadline.saturating_sub(self.now());
        let declined = was_declined(ladder.last_claude_error.as_ref());
        let (close_reason, fallback_none) = { let l = self.lane.lock().unwrap(); (l.close_reason.clone(), l.settings.fallback_none) };
        if close_reason.is_none() && !declined && ladder.last_claude_error.as_ref().is_none_or(InvestmentError::retryable) && ladder.claude_attempts < 2 && remaining >= MIN_CLAUDE_TIME_MS {
            return Some(("claude", None));
        }
        if (lane::may_fall_back(kind) || declined) && !fallback_none && ladder.fallback.is_none() && remaining >= MIN_FALLBACK_TIME_MS {
            return Some(("gpt", Some(if declined { "declined".into() } else { close_reason.unwrap_or_else(|| "failed".into()) })));
        }
        None
    }

    /// Probes the Claude lane once for the run.
    pub fn start_claude(&self) -> R<()> {
        let hooks = &self.inv.research.hooks;
        let create = || match &hooks.claude { Some(c) => c(), None => Err(lane::lane_closed("unavailable", None)) };
        let batch = self.batch.clone();
        Lane::probe(&self.lane, &create, &|until| batch.wait_for_claude(until), &|| self.batch.time_left(false).map(|_| ()), &|| (self.inv.ids)())?;
        self.batch.poke();
        Ok(())
    }

    /// `runLadderAttempt`: runs `work` on the next rung, moving on when a queued Claude call never started.
    pub fn ladder_attempt<T>(&self, kind: &'static str, ladder: &mut Ladder, work: &mut dyn FnMut(&Mutex<AttemptCalls>, &Ladder) -> R<T>) -> R<T> {
        if self.next_rung(kind, ladder).is_some_and(|(l, _)| l == "claude") && self.lane.lock().unwrap().state == State::Unprobed { self.start_claude()?; }
        loop {
            let Some((rung, fallback)) = self.next_rung(kind, ladder) else {
                let reason = self.lane.lock().unwrap().close_reason.clone();
                if let Some(r) = reason.filter(|_| !was_declined(ladder.last_claude_error.as_ref())) { return Err(lane::lane_closed(&r, Some(kind))); }
                return Err(ladder.last_claude_error.clone().unwrap_or_else(|| InvestmentError::window(false)));
            };
            let calls = AttemptCalls::new(rung, fallback.clone());
            let result = work(&calls, ladder);
            let started = calls.lock().unwrap().started;
            if started { if rung == "claude" { ladder.claude_attempts += 1; } else { ladder.fallback = fallback.clone(); } }
            match result {
                Ok(v) => return Ok(v),
                Err(e) => {
                    if rung == "claude" {
                        if started { ladder.last_claude_error = Some(e.clone()); }
                        else if (e.lane_closed().is_some() || e.is_window()) && !self.next_rung(kind, ladder).is_some_and(|(l, _)| l == "claude") { continue; }
                    }
                    return Err(e);
                }
            }
        }
    }

    /// The provenance fields of an attempt: Claude's model and usage, or the GPT fallback's reason.
    pub fn attempt_provenance(&self, calls: &AttemptCalls, kind: &str, sources: &[Value]) -> (Option<Value>, Option<String>) {
        if calls.lane != "claude" { return (None, calls.fallback_reason.clone()); }
        let mut usage = claude::empty_usage();
        let mut corrections = 0;
        let mut seen: Vec<(String, u8)> = Vec::new();
        let rank = |m: &str| match m { "given" => 1, "found" => 2, "read" => 3, _ => 0 };
        for (u, s, c) in &calls.claude {
            usage = claude::add_usage(&usage, u);
            corrections = corrections.max(*c);
            if let Some(m) = s.as_object() { for (url, mark) in m.iter() { let r = rank(mark.as_str().unwrap_or("")); match seen.iter_mut().find(|(k, _)| k == url) { Some(x) => x.1 = x.1.max(r), None => seen.push((url.clone(), r)) } } }
        }
        let (mut given, mut found, mut read) = (0, 0, 0);
        let mut urls: Vec<String> = Vec::new();
        for s in sources { push_unique(&mut urls, &register_url(s.str_or("url", ""))); }
        for u in urls { match seen.iter().find(|(k, _)| *k == u).map(|(_, r)| *r) { Some(1) => given += 1, Some(2) => found += 1, Some(3) => read += 1, _ => {} } }
        usage.set("sources", obj! {"given" => given, "found" => found, "read" => read});
        let l = self.lane.lock().unwrap();
        (Some(obj! {"model" => l.settings.claude_model.as_str(), "effort" => l.settings.claude_effort.as_str(), "kind" => kind, "usage" => usage, "corrections" => corrections}), None)
    }
}

/// Two draws at once (a median needs three): both finish before a failure is reported.
pub fn median_draws<T: Send>(draw: &(dyn Fn() -> R<T> + Sync)) -> R<Vec<T>> {
    let (a, b) = std::thread::scope(|s| { let x = s.spawn(draw); let y = s.spawn(draw); (x.join().unwrap_or_else(|_| Err(InvestmentError::new("draw panicked", 500))), y.join().unwrap_or_else(|_| Err(InvestmentError::new("draw panicked", 500)))) });
    let failures: Vec<&InvestmentError> = [a.as_ref().err(), b.as_ref().err()].into_iter().flatten().collect();
    let pick = failures.iter().find(|e| was_declined(Some(e))).or_else(|| failures.iter().find(|e| e.is_window() || prompts::is_rate_limited(&e.message))).or(failures.first());
    if let Some(e) = pick { return Err((*e).clone()); }
    Ok(vec![a.ok().unwrap(), b.ok().unwrap()])
}

// ---- Store helpers.

pub fn write_history(inv: &Investments, run: &Value) {
    let id = run.str_or("id", "").to_string();
    inv.store.set(&format!("history:{id}"), run);
    let ids = strings(&arr(inv.store.get("historyIndex").as_ref()));
    if ids.contains(&id) { return; }
    let mut all = vec![id];
    all.extend(ids);
    inv.store.set("historyIndex", &Value::Array(all.iter().take(SERIES_LIMIT).map(Value::from).collect()));
    for old in all.iter().skip(SERIES_LIMIT) { inv.store.delete(&format!("history:{old}")); }
}

pub fn series_for(inv: &Investments, symbol: &str) -> Vec<Value> { arr(inv.store.get(&format!("series:{symbol}")).as_ref()) }
pub fn snapshots_for(inv: &Investments, symbol: &str) -> Value { inv.store.get(&format!("snapshots:{symbol}")).filter(|v| v.is_object()).unwrap_or_else(Value::obj) }

pub fn archive_review(inv: &Investments, report: &Value, run_id: &str, quote: Option<&Value>, marker: Option<Value>) {
    let symbol = report.str_or("symbol", "").to_string();
    let mut entry = super::research::point(report, run_id, quote);
    if let Some(m) = marker { entry.set("break", m); }
    let mut series = vec![entry];
    series.extend(series_for(inv, &symbol).into_iter().filter(|p| p.str_or("run", "") != run_id));
    let (kept, dropped) = review::kept_series(series, SERIES_LIMIT);
    inv.store.set(&format!("series:{symbol}"), &Value::Array(kept));
    inv.store.set(&format!("archive:{symbol}:{run_id}"), report);
    for d in dropped { inv.store.delete(&format!("archive:{symbol}:{}", d.str_or("run", ""))); }
}

fn accepted_archives(inv: &Investments, symbol: &str, before_day: Option<&str>, excluded_run: Option<&str>) -> Vec<Value> {
    let mut out = Vec::new();
    for p in series_for(inv, symbol) {
        let run = p.str_or("run", "");
        if Some(run) == excluded_run || p.str_or("status", "") != "covered" || p.str_or("outcome", "") == "rates" { continue; }
        if let Some(day) = before_day { if register::eastern_day_of(p.str_or("asOf", "")).as_str() >= day { continue; } }
        if let Some(r) = inv.store.get(&format!("archive:{symbol}:{run}")) {
            if r.str_or("status", "") == "covered" && r.str_or("targetStatus", "") != "standing" { out.push(r); }
        }
    }
    out
}

fn save_scores(inv: &Investments, errors: &Mutex<Vec<String>>, subject: &str, write: impl FnOnce() -> Result<(), String>) {
    if let Err(e) = inv.store.transaction(write) { errors.lock().unwrap().push(format!("Could not record scores for {subject}: {e}")); }
}

pub fn write_factor_scores(inv: &Investments, errors: &Mutex<Vec<String>>, report: &Value, previous: Option<&Value>, excluded_run: Option<&str>) {
    let symbol = report.str_or("symbol", "").to_string();
    save_scores(inv, errors, &symbol, || {
        let mut earlier = accepted_archives(inv, &symbol, None, excluded_run).into_iter();
        scores::record_factor_scores(&inv.store, &symbol, report.get("factors"), previous, &mut earlier);
        Ok(())
    });
}

pub fn write_quarter_scores(inv: &Investments, errors: &Mutex<Vec<String>>, at: i64, symbols: &[String], saved: Option<&Map>, context_errors: &[String]) {
    save_scores(inv, errors, "the run", || {
        let reviewed = saved.cloned().unwrap_or_else(|| inv.reports());
        let covered: Vec<String> = symbols.iter().filter(|s| reviewed.get(s).is_some_and(|r| r.str_or("status", "") == "covered" || r.get("accepted").is_some_and(Value::truthy))).cloned().collect();
        let accepted = |symbol: &str, before_day: Option<&str>| -> Option<Value> {
            if let Some(r) = reviewed.get(symbol) {
                if r.str_or("status", "") == "covered" && r.str_or("targetStatus", "") != "standing" && r.get("review").and_then(|x| x.get("outcome")).and_then(Value::as_str) != Some("rates")
                    && before_day.is_none_or(|d| register::eastern_day_of(r.str_or("asOf", "")).as_str() < d) { return Some(r.clone()); }
            }
            accepted_archives(inv, symbol, before_day, None).into_iter().next()
        };
        scores::record_quarter_scores(&inv.store, at, &covered, &accepted, context_errors);
        Ok(())
    });
}

pub fn write_run_score(inv: &Investments, errors: &Mutex<Vec<String>>, at: i64, run: &dyn Fn() -> Value) {
    save_scores(inv, errors, "the run", || {
        let run = run();
        let late = match run.get("lateRate") {
            Some(v) => v.as_f64(),
            None => register::late_rate(&inv.store.conn(), js::date_parse(run.str_or("startedAt", "")).unwrap_or(0), at + 1),
        };
        scores::record_run_score(&inv.store, &run, late);
        Ok(())
    });
}

pub fn write_run_usage(inv: &Investments, lane: &Mutex<Lane>) {
    let mut l = lane.lock().unwrap();
    l.finish_pending_gpt();
    let usage = l.usage.clone();
    drop(l);
    let id = usage.get("runId").cloned();
    let mut runs = vec![usage];
    runs.extend(arr(inv.store.get("usage:runs").as_ref()).into_iter().filter(|r| r.get("runId") != id.as_ref()));
    runs.truncate(SERIES_LIMIT);
    inv.store.set("usage:runs", &Value::Array(runs));
}

pub fn write_aborted_run(inv: &Investments, lane: &Mutex<Lane>, errors: &Mutex<Vec<String>>, at: i64) {
    let (id, started) = { let l = lane.lock().unwrap(); (l.usage.str_or("runId", "").to_string(), l.usage.str_or("startedAt", "").to_string()) };
    let ok = inv.store.transaction(|| {
        write_run_usage(inv, lane);
        write_run_score(inv, errors, at, &|| inv.store.get(&format!("history:{id}")).filter(|r| !r.is_null()).unwrap_or_else(||
            obj! {"id" => id.as_str(), "asOf" => js::iso(at), "startedAt" => started.as_str(), "kind" => "research", "changes" => Value::Array(vec![]), "errors" => Value::Array(vec![])}));
        Ok::<(), String>(())
    });
    if ok.is_err() { errors.lock().unwrap().push("Could not save research usage.".into()); }
}

pub fn new_lane(inv: &Investments, run_id: &str, started_at: &str, kind: &str) -> Lane {
    let previous = arr(inv.store.get("usage:runs").as_ref()).into_iter().find(|r| r.str_or("runId", "") == run_id);
    Lane::new(lane::settings(), run_id, started_at, kind, inv.now.clone(), previous.as_ref())
}

/// The register lookup a review uses for an item: its title, date and whether it is late.
pub fn review_register<'a>(inv: &'a Investments, symbol: &'a str, ids: &'a [(String, String)], previous_cutoff: Option<i64>) -> impl Fn(&Value) -> (Value, Value, bool) + 'a {
    move |item: &Value| {
        let source = item.str_or("sourceId", "");
        let document = ids.iter().rev().find(|(k, _)| k == source).map(|(_, d)| d.clone()).unwrap_or_default();
        let doc = register::documents(&inv.store.conn(), std::slice::from_ref(&document)).into_iter().next().unwrap_or_default();
        let published = doc.get("publishedAt").and_then(Value::as_str).map(str::to_string);
        let date = published.as_deref().filter(|p| !p.is_empty()).map(register::eastern_day_of).unwrap_or_default();
        let late = matches!(item.str_or("disposition", ""), "revises" | "outsideBase") && register::is_late(&inv.store.conn(), &document, symbol, published.as_deref(), previous_cutoff);
        (Value::from(date), doc.get("title").cloned().unwrap_or_default(), late)
    }
}

pub fn write_dispositions(inv: &Investments, report: &Value, run_id: &str, review_value: &Value) {
    let dispositions = arr(report.get("dispositions"));
    let items: Vec<Value> = arr(review_value.get("items")).iter().map(|i| {
        let d = dispositions.iter().rev().find(|d| d.get("sourceId") == i.get("sourceId"));
        let mut x = i.clone();
        put(&mut x, "before", d.and_then(|d| d.get("before")).cloned());
        put(&mut x, "after", d.and_then(|d| d.get("after")).cloned());
        x
    }).collect();
    register::record_dispositions(&inv.store.conn(), report.str_or("symbol", ""), run_id, &items, js::date_parse(report.str_or("asOf", "")).unwrap_or(0));
}

pub fn stamp_factors(report: &mut Value, previous_factors: Option<&Value>, cutoff: i64) {
    let factors = arr(report.get("factors"));
    let previous = previous_factors.and_then(Value::as_array).cloned();
    let resolved = watches::resolved_on_for(previous.as_deref(), &factors, &arr(report.get("sources")), cutoff);
    let stamped: Vec<Value> = factors.into_iter().map(|mut x| { if let Some((_, d)) = resolved.iter().find(|(k, _)| k == x.str_or("id", "")) { x.set("resolvedOn", d.as_str()); } x }).collect();
    if report.get("factors").is_some() { report.set("factors", Value::Array(stamped)); }
}

pub fn values_at(report: &Value, at: i64) -> Value {
    let base = f(report, "baseTarget").unwrap_or(f64::NAN);
    let mut v = obj! {"base" => base, "weighted" => f(report, "weightedValue").unwrap_or(base)};
    if let Some(m) = entry_prices(f(report, "entryValue").unwrap_or(base), at).as_object() { for (k, x) in m.iter() { v.set(k.as_str(), x.clone()); } }
    v
}

pub fn with_previous_values(report: &Value, previous: Option<&Value>) -> Value {
    let previous_target = previous.and_then(|p| f(p, "baseTarget"));
    let previous_entry = previous.and_then(|p| f(p, "weightedValue")).or(previous_target);
    let mut r = report.clone();
    put(&mut r, "previousTarget", previous_target.map(Value::from));
    put(&mut r, "previousEntryValue", previous_entry.map(Value::from));
    put(&mut r, "targetChangePct", change_pct(previous_target, f(report, "baseTarget")).map(Value::from));
    put(&mut r, "entryChangePct", change_pct(previous_entry, f(report, "entryValue")).map(Value::from));
    r
}

pub fn report_fresh(estimate: &Value, listing: Option<&Value>) -> Value {
    let report = listed_review_effects(estimate.get("report").unwrap_or(&Value::Null), listing.and_then(|l| f(l, "adrRatio")).unwrap_or(1.0));
    let mut r = report.clone();
    let mut valuation = report.get("valuation").cloned().unwrap_or_default();
    for c in CASES { valuation.set(c, Value::Null); }
    r.set("valuation", valuation);
    let sources = arr(report.get("sources"));
    r.set("pathHistory", Value::Array(phase3::canonical_history(&arr(estimate.get("history")), &sources)));
    r.set("underwriteAsOf", report.get("asOf").cloned().unwrap_or_default());
    r.set("underwriteSourceIds", Value::Array(sources.iter().map(|s| s.get("id").cloned().unwrap_or_default()).collect()));
    r
}

/// A fresh estimate through `call`, validated, with document IDs for its numeric evidence.
pub fn estimate_fresh(inv: &Investments, symbol: &str, packet: &Packet, tier: i64, listing: Option<&Value>, call: &dyn Fn(Call) -> R<Value>, retry: Option<&str>) -> R<Value> {
    let adr = listing.and_then(|l| f(l, "adrRatio")).unwrap_or(1.0);
    let names = packet_watch_names(packet);
    let now = inv.now.clone();
    let raw = call(Call { kind: "fresh", prompt: prompts::fresh_prompt(symbol, packet, retry), schema: prompts::fresh_schema(),
        packet: Box::new(move || claude_prompts::fresh_packet(symbol, packet, retry, adr)),
        evaluate: Some(Box::new(move |raw: &Value| evaluate_fresh(raw, symbol, packet, tier, now(), &names, adr, true).map(|_| ()))) })?;
    let mut validated = evaluate_fresh(&raw, symbol, packet, tier, (inv.now)(), &packet.watches, adr, false)?;
    if validated.get("forecast").is_none_or(Value::is_null) {
        let gaps = arr(validated.get("report").and_then(|r| r.get("blockingGaps")));
        return Err(InvestmentError::validation(gaps.first().and_then(Value::as_str).unwrap_or("The fresh estimate needs a dated primary-source forecast.")));
    }
    if let Some(l) = listing { if let Some(r) = validated.get_mut("report") { r.set("listing", l.clone()); } }
    let sources = arr(validated.get("report").and_then(|r| r.get("sources")));
    let forecast = phase3::canonical_forecast(validated.get("forecast").unwrap(), &sources);
    validated.set("forecast", forecast);
    Ok(validated)
}

fn prior_model(inv: &Investments, symbol: &str, previous: Option<&Value>, previous_accepted: Option<&Value>) -> Option<Value> {
    if let Some(m) = previous_accepted.and_then(|a| a.get("provenance")).and_then(|p| p.get("model")).filter(|m| !m.is_null()) { return Some(m.clone()); }
    let run = previous_accepted.and_then(|a| a.get("runId")).cloned();
    if let Some(m) = series_for(inv, symbol).into_iter().find(|p| p.get("run") == run.as_ref()).and_then(|p| p.get("provenance").and_then(|x| x.get("model")).cloned()).filter(|m| !m.is_null()) { return Some(m); }
    if previous.is_some_and(|p| p.str_or("targetStatus", "") != "standing") { return previous.and_then(|p| p.get("provenance")).and_then(|x| x.get("model")).cloned(); }
    None
}

pub fn forecast_model(inv: &Investments, symbol: &str, previous: Option<&Value>, previous_accepted: Option<&Value>) -> Value {
    inv.store.get(&format!("freshModel:{symbol}")).filter(|v| !v.is_null()).unwrap_or_else(|| {
        let mut v = Value::obj();
        put(&mut v, "model", prior_model(inv, symbol, previous, previous_accepted));
        v
    })
}

fn issuer_items(report: Option<&Value>) -> Vec<Value> {
    let Some(r) = report else { return vec![] };
    let ids = arr(arr(r.get("watchRows")).iter().find(|w| w.str_or("watchId", "") == "issuer").and_then(|w| w.get("sourceIds")));
    let guidance = crate::regex::Regex::of(r"\b(guidance|outlook)\b", "i");
    let results = crate::regex::Regex::of(r"\b(results|earnings|10-k|10-q|20-f)\b", "i");
    let annual = crate::regex::Regex::of(r"\bannual report\b", "i");
    arr(r.get("sources")).iter().filter(|s| s.get("id").is_some_and(|id| ids.contains(id))).map(|s| {
        let title = s.str_or("title", "");
        let kind = if guidance.is_match(title) { "guidance" } else if results.is_match(title) || (s.str_or("kind", "") == "filing" && annual.is_match(title)) { "results" } else { "other" };
        obj! {"kind" => kind, "publishedAt" => s.get("publishedAt").cloned().unwrap_or_default()}
    }).collect()
}

pub fn back_off(inv: &Investments, checkpoint: &Value) {
    let attempts = f(checkpoint, "catchUpAttempts").unwrap_or(0.0) as usize + 1;
    let delay = super::research::CATCHUP_BACKOFF_MS[(attempts - 1).min(super::research::CATCHUP_BACKOFF_MS.len() - 1)];
    let mut cp = checkpoint.clone();
    cp.set("catchUpAttempts", attempts);
    cp.set("nextCatchUpAt", (inv.now)() + delay);
    inv.store.set("runCheckpoint", &cp);
}

fn stored_method(inv: &Investments) -> Value { inv.store.get("method").filter(|m| m.is_object()).unwrap_or_else(|| obj! {"current" => 1}) }
fn method_current(inv: &Investments) -> i64 { stored_method(inv).get("current").and_then(Value::as_i64).unwrap_or(1) }

/// A Method 3 rates step: when the 91-day yield average moves the exit rate, every forecast is revalued.
fn rates_review(inv: &Investments, yield_store: &Value, method: &Value, quotes: &Map, score_errors: &Mutex<Vec<String>>) -> Option<Value> {
    let at = (inv.now)();
    let y = since::yield_now(yield_store, at)?;
    let last = inv.store.get("lastRatesYield").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    if f(yield_store, "failures").unwrap_or(0.0) != 0.0 || yield_store.get("fetchedOn").and_then(Value::as_str) != Some(js::eastern_day(at).as_str()) || y.str_or("latestDate", "") <= last.as_str() { return None; }
    let exit_rate = method3::rates_step(f(method, "exitRatePct"), f(&y, "average91dPct").unwrap_or(f64::NAN));
    let as_of = js::iso(at);
    let from = f(method, "exitRatePct").unwrap_or(f64::NAN);
    let mut run = (exit_rate != from).then(|| obj! {"id" => (inv.ids)(), "asOf" => as_of.as_str(), "startedAt" => as_of.as_str(), "kind" => "rates",
        "exitRate" => obj! {"from" => from, "to" => exit_rate}, "changes" => Value::Array(vec![]), "errors" => Value::Array(vec![])});
    let _ = inv.store.transaction(|| -> Result<(), String> {
        inv.store.set("lastRatesYield", &y.get("latestDate").cloned().unwrap_or_default());
        let Some(run) = run.as_mut() else { return Ok(()) };
        let id = run.str_or("id", "").to_string();
        let mut saved = inv.reports();
        let saved_quotes = inv.store.get("quotes").and_then(|q| q.as_object().cloned()).unwrap_or_default();
        let bench_series = series_for(inv, "SPYG");
        let bench_quote = quotes.get("SPYG").or(saved_quotes.get("SPYG")).cloned();
        let mut changes = Vec::new();
        let mut errors = Vec::new();
        let previous_list: Vec<Value> = saved.0.iter().map(|(_, r)| r.clone()).collect();
        for previous in previous_list {
            let symbol = previous.str_or("symbol", "").to_string();
            let Some(tier) = previous.get("tier").and_then(Value::as_i64) else { continue };
            if previous.get("path").is_none_or(|p| !p.truthy()) { continue; }
            let result = inv.store.transaction(|| -> R<Option<(Value, Value)>> {
                let Some(forecast) = phase3::stored_forecast(Some(&previous)) else { return Ok(None) };
                let quote = quotes.get(&symbol).or(saved_quotes.get(&symbol)).cloned();
                let valuation = previous.get("valuation").cloned().unwrap_or_default();
                let since_v = since::since_review(since::SinceInput { at, quote: quote.as_ref(), bench_quote: bench_quote.as_ref(), series: &series_for(inv, &symbol), bench_series: &bench_series,
                    entry_value: f(&previous, "entryValue"), base_value: f(&previous, "baseTarget"), method: valuation.str_or("method", ""), base: valuation.get("base"),
                    adr_ratio: previous.get("listing").and_then(|l| f(l, "adrRatio")).unwrap_or(1.0), snapshots: &snapshots_for(inv, &symbol), snapshot: None, yield10y: y.clone() });
                let mut input = previous.clone();
                input.set("asOf", as_of.as_str());
                input.set("sinceReview", since_v.clone());
                input.set("dispositions", Value::Array(vec![]));
                input.set("changed", "The exit rate stepped.");
                input.set("why", "The standing forecast was valued at the new exit rate.");
                let valued = phase3::value_forecast(&input, &forecast, exit_rate, tier, quote.as_ref().and_then(|q| f(q, "price")), Some(&y), at)?;
                let mut report = with_previous_values(&valued, Some(&previous));
                let kind = previous.get("review").and_then(|r| r.get("kind")).and_then(Value::as_str).map(|k| if k == "fresh" { "fresh" } else { "routine" }).unwrap_or("routine");
                let result = review::review_of(ReviewInput { report: &report, previous: Some(&previous), previous_accepted: previous.get("accepted").filter(|a| a.truthy()), accepted: true,
                    run_id: &id, at, cutoff_at: at, held_out: None, attempts: vec![], flags: vec![], phase3: Some(review::Phase3Review { kind, outcome: Some("rates"), reason: None, bridge: None }),
                    register_item: None, routine_deltas: None })?;
                report.set("review", result.review.clone());
                let mut accepted = previous.get("accepted").filter(|a| a.truthy()).cloned().unwrap_or_else(|| accepted_of(&previous, previous.str_or("asOf", "")));
                for k in ["valuation", "bearTarget", "baseTarget", "bullTarget", "weights", "weightedValue"] { put(&mut accepted, k, report.get(k).cloned()); }
                report.set("accepted", accepted);
                let before = values_at(&previous, at);
                let mut change = digest_entry(&report, &since_v, &result.review, quote.as_ref());
                change.set("before", before.clone());
                change.set("after", values_at(&report, at));
                inv.store.set(&format!("heldout:{symbol}"), &result.held_out);
                archive_review(inv, &report, &id, quote.as_ref(), Some(obj! {"type" => "rates", "from" => from, "to" => exit_rate, "oldValues" => before}));
                Ok(Some((report, change)))
            });
            match result {
                Ok(Some((report, change))) => { saved.insert(symbol.clone(), report); changes.push(change); }
                Ok(None) => {}
                Err(e) => errors.push(Value::from(format!("{symbol}: {}", e.message))),
            }
        }
        changes.sort_by(|a, b| validate::js_compare(a.str_or("symbol", ""), b.str_or("symbol", "")));
        run.set("changes", Value::Array(changes));
        run.set("errors", Value::Array(errors));
        inv.store.set("reports", &Value::Object(saved));
        let mut m = method.clone();
        m.set("exitRatePct", exit_rate);
        inv.store.set("method", &m);
        write_history(inv, run);
        let snapshot = run.clone();
        write_run_score(inv, score_errors, at, &|| snapshot.clone());
        Ok(())
    });
    run
}

// ---- The research run.

/// The job as the run updates it: progress (or the Claude wait), errors.
pub struct JobState { pub value: Value, regular: String, claude_wait: Option<i64> }

impl JobState {
    pub fn new(value: Value) -> JobState { let regular = value.str_or("progress", "").to_string(); JobState { value, regular, claude_wait: None } }
    pub fn errors(&self) -> Vec<String> { strings(&arr(self.value.get("errors"))) }
    pub fn push_error(&mut self, e: impl Into<String>) { let mut list = arr(self.value.get("errors")); list.push(Value::from(e.into())); self.value.set("errors", Value::Array(list)); }
    pub fn has_error(&self, e: &str) -> bool { self.errors().iter().any(|x| x == e) }
}

struct Failure { reason: String, last_reason: String, retryable: bool, retry_count: usize, retry_skipped: bool, defer_retry: bool, held_by: Option<String> }

#[derive(Clone)]
struct Context {
    previous: Option<Value>, series: Vec<Value>, previous_point: Option<Value>, previous_accepted: Option<Value>, accepted_factors: Option<Value>,
    previous_cutoff: Option<String>, accepted_watch_report: Option<Value>,
}

#[derive(Clone)]
struct ReviewCtx { ctx: Context, since: Value, watches: Vec<Value>, cutoff: i64, packet: Option<Packet> }

struct Run<'a> {
    inv: &'a Arc<Investments>,
    lanes: Lanes<'a>,
    job: Arc<Mutex<JobState>>,
    run_id: String,
    checkpoint: Mutex<Option<Value>>,
    method: i64,
    claude_available: bool,
    prior: Mutex<Map>,
    positions: Vec<Value>,
    already_done: Mutex<Vec<String>>,
    quotes: Map,
    yield_store: Value,
    stock_analysis: Map,
    context_errors: Mutex<Vec<(String, InvestmentError)>>,
    unknown_slugs: Vec<String>,
    agencies_known: Mutex<Option<Option<Vec<String>>>>,
    feed_at: i64,
    seed_agencies: bool,
    rates_run_id: Option<String>,
    exit_rate: Option<f64>,
    noise_bands: Option<Value>,
    phase3_stocks: Vec<String>,
    fresh_symbols: Vec<String>,
    waiting: Vec<String>,
    active_method_current: i64,
    bench_series: Vec<Value>,
    symbols: Vec<String>,
    completed: Mutex<usize>,
    failures: Mutex<HashMap<String, Failure>>,
    attempts: Mutex<HashMap<String, Vec<Value>>>,
    ladders: Mutex<HashMap<String, Ladder>>,
    queue_by_symbol: Mutex<HashMap<String, usize>>,
    phase3_contexts: Mutex<HashMap<String, ReviewCtx>>,
    score_errors: Mutex<Vec<String>>,
    active: Mutex<Vec<(String, usize)>>,
}

impl Run<'_> {
    fn now(&self) -> i64 { (self.inv.now)() }
    fn store(&self) -> &super::store::Store { &self.inv.store }

    fn progress(&self, text: &str) {
        let mut j = self.job.lock().unwrap();
        j.regular = text.to_string();
        if j.claude_wait.is_none() { j.value.set("progress", text); self.inv.store.set("job", &j.value); }
    }

    fn claude_selected(&self, kind: &str) -> bool { lane::lane_of(kind, &self.lanes.lane.lock().unwrap().settings, self.claude_available) == "claude" }

    fn context_error(&self, symbol: &str) -> Option<InvestmentError> { self.context_errors.lock().unwrap().iter().find(|(s, _)| s == symbol).map(|(_, e)| e.clone()) }
    fn set_context_error(&self, symbol: &str, e: InvestmentError) { let mut c = self.context_errors.lock().unwrap(); if !c.iter().any(|(s, _)| s == symbol) { c.push((symbol.into(), e)); } }
    fn done(&self, symbol: &str) -> bool { self.already_done.lock().unwrap().iter().any(|s| s == symbol) }

    fn prior_review(&self, symbol: &str) -> Context {
        let previous = self.prior.lock().unwrap().get(symbol).cloned();
        let series: Vec<Value> = series_for(self.inv, symbol).into_iter().filter(|p| p.str_or("run", "") != self.run_id).collect();
        let previous_point = series.iter().find(|p| p.str_or("status", "") == "covered" && p.get("baseTarget").is_some()).cloned();
        let previous_accepted = previous.as_ref().and_then(|p| p.get("accepted").filter(|a| a.truthy()).cloned()).or_else(|| {
            let p = previous.as_ref()?;
            p.get("baseTarget")?;
            let run = match &previous_point { Some(pp) if pp.get("asOf") == p.get("asOf") => pp.str_or("run", "").to_string(), _ => p.str_or("asOf", "").to_string() };
            Some(accepted_of(p, &run))
        });
        let standing = previous.as_ref().is_some_and(|p| p.str_or("targetStatus", "") == "standing");
        let archived = previous_accepted.as_ref().filter(|a| a.get("watchState").is_none_or(|w| !w.truthy()) && standing)
            .and_then(|a| self.store().get(&format!("archive:{symbol}:{}", a.str_or("runId", "")))).filter(|v| !v.is_null());
        let watch_report = previous_accepted.as_ref().and_then(|a| a.get("watchState").filter(|w| w.truthy()).cloned()).or(archived.clone()).or_else(|| if standing { None } else { previous.clone() });
        let accepted_factors = previous_accepted.as_ref().and_then(|a| a.get("factors").filter(|f| !f.is_null()).cloned())
            .or_else(|| archived.as_ref().and_then(|a| a.get("factors").filter(|f| !f.is_null()).cloned()))
            .or_else(|| if standing { None } else { previous.as_ref().and_then(|p| p.get("factors").cloned()) });
        let previous_cutoff = previous.as_ref().and_then(|p| p.get("provenance").and_then(|x| x.get("cutoffAt")).and_then(Value::as_str).map(str::to_string).or_else(|| p.get("asOf").and_then(Value::as_str).map(str::to_string)));
        let accepted_watch_report = watch_report.map(|mut w| { put(&mut w, "factors", accepted_factors.clone()); w });
        Context { previous, series, previous_point, previous_accepted, accepted_factors, previous_cutoff, accepted_watch_report }
    }

    fn watches_for(&self, symbol: &str, at: i64, ctx: &Context) -> Vec<Value> {
        let mut list = watches::build_watches(ctx.accepted_watch_report.as_ref(), ctx.previous_cutoff.as_deref(), at);
        if self.seed_agencies {
            for slug in federal::seed_agencies(symbol) {
                if !list.iter().any(|w| w.str_or("slug", "") == slug) {
                    list.push(obj! {"id" => format!("agency:{slug}"), "kind" => "agency", "name" => slug.as_str(), "slug" => slug.as_str(), "lastItemDate" => Value::Null, "due" => false});
                }
            }
        }
        list
    }

    fn filtered_watches(&self, symbol: &str, at: i64, ctx: &Context) -> Vec<Value> {
        self.watches_for(symbol, at, ctx).into_iter().filter(|w| w.get("slug").and_then(Value::as_str).is_none_or(|s| !self.unknown_slugs.iter().any(|u| u == s))).collect()
    }

    fn review_context(&self, symbol: &str, cutoff: i64, before_rate_step: bool) -> ReviewCtx {
        let ctx = self.prior_review(symbol);
        let accepted = ctx.previous_accepted.clone();
        let series: Vec<Value> = ctx.series.iter().filter(|p| !before_rate_step || Some(p.str_or("run", "")) != self.rates_run_id.as_deref())
            .map(|p| if p.str_or("outcome", "") == "methodBreak" { let mut x = p.clone(); x.set("outcome", "initiated"); x } else { p.clone() }).collect();
        let valuation = accepted.as_ref().and_then(|a| a.get("valuation")).cloned().unwrap_or_default();
        let since_v = since::since_review(since::SinceInput { at: cutoff, quote: self.quotes.get(symbol), bench_quote: self.quotes.get("SPYG"), series: &series, bench_series: &self.bench_series,
            entry_value: accepted.as_ref().and_then(|a| f(a, "weightedValue").or(f(a, "baseTarget"))), base_value: accepted.as_ref().and_then(|a| f(a, "baseTarget")),
            method: valuation.get("method").and_then(Value::as_str).unwrap_or("unavailable"), base: valuation.get("base").filter(|b| !b.is_null()),
            adr_ratio: ctx.previous.as_ref().and_then(|p| p.get("listing")).and_then(|l| f(l, "adrRatio")).unwrap_or(1.0),
            snapshots: &snapshots_for(self.inv, symbol), snapshot: self.stock_analysis.get(symbol), yield10y: opt_value(since::yield_now(&self.yield_store, cutoff)) });
        let list = self.filtered_watches(symbol, cutoff, &ctx);
        ReviewCtx { ctx, since: since_v, watches: list, cutoff, packet: None }
    }

    fn phase3_context(&self, symbol: &str) -> ReviewCtx {
        if let Some(c) = self.phase3_contexts.lock().unwrap().get(symbol) { return c.clone(); }
        let mut c = self.review_context(symbol, self.now(), false);
        register::note_watches(&self.store().conn(), symbol, &c.watches, c.cutoff);
        let (items, queued) = register::items_for(&self.store().conn(), symbol, &c.watches);
        self.queue_by_symbol.lock().unwrap().insert(symbol.into(), queued);
        c.packet = Some(prompts::build_packet(c.cutoff, items, c.watches.clone(), self.stock_analysis.get(symbol), self.exit_rate));
        self.phase3_contexts.lock().unwrap().insert(symbol.into(), c.clone());
        c
    }

    fn checked_agencies(&self, slugs: &[String]) -> R<federal::AgencyCheck> {
        if slugs.is_empty() { return Ok(federal::AgencyCheck::empty()); }
        let known = {
            let mut cached = self.agencies_known.lock().unwrap();
            if cached.is_none() {
                let fetch = &*self.inv.research.hooks.federal;
                let batch = self.lanes.batch.clone();
                *cached = Some(federal::load_agencies(&self.inv.store, fetch, self.feed_at, &|| batch.time_left(false).map(|_| ())));
            }
            cached.clone().unwrap()
        };
        self.lanes.batch.time_left(false)?;
        let checked = federal::check_agencies(known.as_deref(), slugs);
        if let Some(e) = &checked.error { let mut j = self.job.lock().unwrap(); if !j.has_error(e) { j.push_error(e.clone()); } }
        Ok(checked)
    }

    fn write_digest(&self, entry: Value) {
        let as_of = js::iso(self.now());
        let started = self.checkpoint.lock().unwrap().as_ref().and_then(|c| c.get("startedAt").cloned()).unwrap_or_else(|| self.job.lock().unwrap().value.get("startedAt").cloned().unwrap_or_default());
        let mut run = self.store().get(&format!("history:{}", self.run_id)).filter(|r| !r.is_null()).unwrap_or_else(|| obj! {"id" => self.run_id.as_str(), "asOf" => as_of.as_str(), "startedAt" => started,
            "kind" => "research", "errors" => Value::Array(vec![]), "changes" => Value::Array(vec![])});
        let symbol = entry.str_or("symbol", "").to_string();
        let mut changes: Vec<Value> = arr(run.get("changes")).into_iter().filter(|c| c.str_or("symbol", "") != symbol).collect();
        let attempts_entry = entry.get("attempts").cloned();
        changes.push(entry);
        changes.sort_by(|a, b| validate::js_compare(a.str_or("symbol", ""), b.str_or("symbol", "")));
        let mut queued_items = run.get("queuedItems").and_then(Value::as_object).cloned().unwrap_or_default();
        match self.queue_by_symbol.lock().unwrap().get(&symbol).copied() { Some(0) => { queued_items.remove(&symbol); } Some(n) => queued_items.insert(symbol.clone(), n), None => {} }
        run.set("asOf", as_of.as_str());
        run.set("changes", Value::Array(changes));
        put(&mut run, "queuedItems", (!queued_items.is_empty()).then_some(Value::Object(queued_items)));
        if self.active_method_current == 3 {
            run.set("waitingFresh", self.waiting.len());
            let mut attempts = run.get("attempts").and_then(Value::as_object).cloned().unwrap_or_default();
            let list = attempts_entry.unwrap_or_else(|| Value::Array(self.attempts.lock().unwrap().get(&symbol).cloned().unwrap_or_default()));
            attempts.insert(symbol, list);
            run.set("attempts", Value::Object(attempts));
        }
        write_history(self.inv, &run);
    }

    fn save_quotes(&self, symbol: &str) {
        let quote = self.quotes.get(symbol);
        let spyg = self.quotes.get("SPYG");
        if quote.is_none() && spyg.is_none() { return; }
        let mut saved = self.store().get("quotes").and_then(|q| q.as_object().cloned()).unwrap_or_default();
        if let Some(q) = quote { saved.insert(symbol, q.clone()); }
        if let Some(q) = spyg { saved.insert("SPYG", q.clone()); }
        self.store().set("quotes", &Value::Object(saved));
    }

    fn mark_completed(&self, symbol: &str) {
        let mut done = self.already_done.lock().unwrap();
        push_unique(&mut done, symbol);
        *self.completed.lock().unwrap() += 1;
    }

    fn checkpoint_with_done(&self, extra: &str) {
        let cp = self.checkpoint.lock().unwrap().clone();
        if let Some(mut cp) = cp {
            let mut done = self.already_done.lock().unwrap().clone();
            push_unique(&mut done, extra);
            cp.set("completedSymbols", Value::Array(done.iter().map(Value::from).collect()));
            self.store().set("runCheckpoint", &cp);
        }
    }

    /// Records a Method 1/2 report and its review.
    fn write_review(&self, mut report: Value, since_v: &Value, flags: Vec<String>, attempts: Vec<Value>, cutoff: i64) -> R<()> {
        let symbol = report.str_or("symbol", "").to_string();
        let c = self.prior_review(&symbol);
        let covered: Vec<&Value> = c.series.iter().filter(|p| p.str_or("status", "") == "covered").collect();
        let newest = covered.first().copied();
        let has_fallback = |p: &Value| p.get("provenance").and_then(|x| x.get("fallbackReason")).is_some_and(Value::truthy);
        let earlier_point = if newest.is_some_and(|p| has_fallback(p)) { covered.iter().copied().find(|p| !has_fallback(p)) } else { newest };
        let legacy = c.previous_accepted.as_ref().and_then(|a| a.get("provenance")).filter(|p| p.truthy()).cloned()
            .or_else(|| c.previous.as_ref().filter(|p| p.str_or("targetStatus", "") != "standing").and_then(|p| p.get("provenance").cloned()));
        let same_point = match (earlier_point, newest) { (Some(a), Some(b)) => std::ptr::eq(a, b), (None, None) => true, _ => false };
        let earlier_model = earlier_point.and_then(|p| p.get("provenance")).and_then(|x| x.get("model")).filter(|m| !m.is_null()).cloned()
            .or_else(|| if same_point && !legacy.as_ref().is_some_and(|l| l.get("fallbackReason").is_some_and(Value::truthy)) { legacy.as_ref().and_then(|l| l.get("model").cloned()) } else { None });
        let own_model = report.get("provenance").and_then(|p| p.get("model")).cloned();
        let marker = (report.str_or("status", "") == "covered" && !report.get("provenance").and_then(|p| p.get("fallbackReason")).is_some_and(Value::truthy)
            && earlier_model.as_ref().is_some_and(|m| m.truthy() && Some(m) != own_model.as_ref())).then(|| obj! {"type" => "model"});
        let quote = self.quotes.get(&symbol).cloned();
        let previous_cutoff = c.previous_cutoff.as_deref().and_then(js::date_parse);
        self.store().transaction(|| -> R<()> {
            let ids = register::register_sources(&self.store().conn(), &self.run_id, &arr(report.get("sources")), js::date_parse(report.str_or("asOf", "")).unwrap_or(0));
            let lookup = review_register(self.inv, &symbol, &ids, previous_cutoff);
            let held = self.store().get(&format!("heldout:{symbol}")).filter(|h| !h.is_null());
            let result = review::review_of(ReviewInput { report: &report, previous: c.previous.as_ref(), previous_accepted: c.previous_accepted.as_ref(), accepted: report.str_or("status", "") == "covered",
                run_id: &self.run_id, at: js::date_parse(report.str_or("asOf", "")).unwrap_or(0), cutoff_at: cutoff, held_out: held.as_ref(), attempts: attempts.clone(), flags: flags.clone(),
                phase3: None, register_item: Some(&lookup), routine_deltas: None })?;
            write_dispositions(self.inv, &report, &self.run_id, &result.review);
            if report.str_or("status", "") == "covered" { write_factor_scores(self.inv, &self.score_errors, &report, c.accepted_factors.as_ref(), Some(&self.run_id)); }
            report.set("review", result.review.clone());
            let mut reports = self.inv.reports();
            reports.insert(symbol.clone(), report.clone());
            self.store().set("reports", &Value::Object(reports));
            archive_review(self.inv, &report, &self.run_id, quote.as_ref(), marker.clone());
            self.write_digest(digest_entry(&report, since_v, &result.review, quote.as_ref()));
            self.save_quotes(&symbol);
            self.store().set(&format!("heldout:{symbol}"), &result.held_out);
            self.checkpoint_with_done(&symbol);
            Ok(())
        })?;
        self.mark_completed(&symbol);
        Ok(())
    }
}

fn opt_value(v: Option<Value>) -> Value { v.unwrap_or(Value::Null) }

/// Runs a research job for a slot: positions, evidence, discovery, the company reviews with retries, the digest.
pub fn run_research(inv: &Arc<Investments>, job: Value, started: i64, checkpoint: Option<Value>, is_resume: bool) {
    let hooks = inv.research.hooks.clone();
    let job_state = Arc::new(Mutex::new(JobState::new(job.clone())));
    let week = job.get("week").and_then(Value::as_str).map(str::to_string);
    let run_id = checkpoint.as_ref().and_then(|c| c.get("runId").and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| job.str_or("id", "").to_string());
    let lane_started = checkpoint.as_ref().and_then(|c| c.get("startedAt").and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| job.str_or("startedAt", "").to_string());
    let lane_value = new_lane(inv, &run_id, &lane_started, "research");
    let claude_available = hooks.claude.is_some();
    let method = method_current(inv);
    let lane_settings = lane_value.settings.clone();
    let selected = |k: &str| lane::lane_of(k, &lane_settings, claude_available) == "claude";
    let uses_claude = selected("report") || selected("discovery") || (method == 3 && (selected("routine") || selected("fresh") || selected("reconcile")));
    let deadline = started + if uses_claude { lane_value.settings.claude_window_ms } else { RESEARCH_WINDOW_MS };
    let lane_arc = Arc::new(Mutex::new(lane_value));
    let progress_job = job_state.clone();
    let progress_store = inv.store.clone();
    let on_wait: super::batch::Wait = Arc::new(move |until: Option<i64>| {
        let mut j = progress_job.lock().unwrap();
        j.claude_wait = until;
        let text = match until { None => j.regular.clone(), Some(u) => format!("Waiting for Claude quota until {}…", lane::eastern_time(u)) };
        j.value.set("progress", text);
        progress_store.set("job", &j.value);
    });
    let batch = Batch::new(deadline, inv.now.clone(), uses_claude.then(|| lane_arc.clone()), Some(on_wait), None);
    let timer_batch = batch.clone();
    let timer_now = inv.now.clone();
    let timer = std::thread::spawn(move || {
        // The window's expiry: wakes waiting calls when the deadline passes.
        loop {
            let left = deadline.saturating_sub(timer_now());
            if left <= 0 { timer_batch.expire(); break; }
            if timer_batch.claude_stopped() { break; }
            std::thread::sleep(std::time::Duration::from_millis(left.clamp(1, 1000) as u64));
        }
    });
    let score_errors = Mutex::new(Vec::new());
    let mut run_finalized = false;
    let mut lane_sentences: Vec<String> = Vec::new();
    let checkpoint = Mutex::new(checkpoint);
    let outcome: R<()> = (|| {
        let set_progress = |text: &str| { let mut j = job_state.lock().unwrap(); j.regular = text.into(); if j.claude_wait.is_none() { j.value.set("progress", text); inv.store.set("job", &j.value); } };
        let push_error = |e: &str| job_state.lock().unwrap().push_error(e);
        let prior_portfolio = inv.portfolio();
        let current = match inv.broker.session(broker::read_portfolio) {
            Ok((p, _)) => Some(p),
            Err(e) => {
                if batch.time_left(false).is_err() { push_error("The research window closed while reading the portfolio."); None }
                else { return Err(if e.status == 0 { InvestmentError::new("Investment refresh failed. Previous data is preserved.", 0) } else { e }); }
            }
        };
        let mut current = current;
        if let Some(p) = current.as_mut() {
            inv.store.set("portfolio", p);
            inv.notify_portfolio(p);
            if arr(p.get("positions")).iter().any(|x| x.str_or("symbol", "") == "SPYG") {
                set_progress("Reading State Street SPYG holdings…");
                match (hooks.fund_holdings)((inv.now)(), prior_portfolio.as_ref().and_then(|x| x.get("spygHoldings"))) {
                    Ok(h) if batch.time_left(false).is_ok() => p.set("spygHoldings", h),
                    _ => push_error("SPYG holdings could not be loaded. Its allocation remains explicitly unmapped."),
                }
            }
            set_progress("Reading sector allocation and weekly market risk…");
            match inv.broker.session(|b| { risk::enrich_portfolio(b, p, (inv.now)()); Ok(()) }) {
                Ok(()) if batch.time_left(false).is_ok() => inv.store.set("portfolio", p),
                _ => push_error("Allocation and risk enrichment could not finish. Positions remain available; refresh to retry."),
            }
        }
        let lanes = Lanes { inv, batch: batch.clone(), lane: lane_arc.clone(), deadline };
        let mut prior = inv.reports();
        let available = current.clone().or(prior_portfolio.clone());
        let positions = arr(available.as_ref().and_then(|p| p.get("positions")));
        let held: Vec<String> = if available.is_some() { positions.iter().map(|p| p.str_or("symbol", "").to_string()).collect() } else { prior.keys().cloned().collect() };
        let watched = strings(&arr(inv.settings().get("watchlist")));
        let mut company_symbols: Vec<String> = Vec::new();
        for s in positions.iter().filter(|p| !matches!(p.str_or("kind", ""), "etf" | "crypto")).map(|p| p.str_or("symbol", "").to_string()).chain(watched.iter().cloned()) {
            if s != "SPYG" && s != "BTC" { push_unique(&mut company_symbols, &s); }
        }
        let first_phase2 = inv.store.get("firstPhase2Run").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        if first_phase2.is_empty() { inv.store.set("firstPhase2Run", &run_id.as_str().into()); }
        let seed_agencies = first_phase2.is_empty() || first_phase2 == run_id;
        let cp_now = checkpoint.lock().unwrap().clone();
        let mut already_done: Vec<String> = strings(&arr(cp_now.as_ref().and_then(|c| c.get("completedSymbols"))));
        already_done.dedup();
        let slots = COMPANY_LIMIT.saturating_sub(company_symbols.len());
        let mut candidates = strings(&arr(cp_now.as_ref().and_then(|c| c.get("candidates"))));
        let target_empty = cp_now.as_ref().is_none_or(|c| arr(c.get("targetSymbols")).is_empty());
        let no_candidates = cp_now.as_ref().is_none_or(|c| c.get("candidates").is_none());
        if (!is_resume || (target_empty && no_candidates)) && slots > 0 {
            set_progress("Screening additional companies…");
            let mut excluded: Vec<String> = held.clone();
            excluded.extend(watched.iter().cloned());
            excluded.push("SPYG".into());
            excluded.push("BTC".into());
            let discovered = (|| -> R<Value> {
                let make = |at: i64, retry: Option<String>| -> Call {
                    let ex = excluded.clone();
                    let ex2 = excluded.clone();
                    Call { kind: "discovery", prompt: prompts::discovery_prompt(&ex, slots as i64, at), schema: prompts::discovery_schema(),
                        packet: Box::new(move || claude_prompts::discovery_packet(&ex2, slots as i64, at, retry.as_deref())), evaluate: Some(Box::new(evaluate_discovery)) }
                };
                let checked = |raw: Value, model: &str| -> R<Value> { if let Err(e) = evaluate_discovery(&raw) { lane_arc.lock().unwrap().record_failed_attempt(model); return Err(e); } Ok(raw) };
                if !selected("discovery") {
                    let call = make((inv.now)(), None);
                    let out = batch.call(false, |timeout| lanes.call_gpt(&call, timeout))?;
                    return checked(out, &prompts::research_model());
                }
                let mut ladder = Ladder::default();
                let mut retry = 0;
                loop {
                    let result = lanes.ladder_attempt("discovery", &mut ladder, &mut |calls, ladder| {
                        let lane_name = calls.lock().unwrap().lane;
                        let reason = if lane_name == "claude" { ladder.last_claude_error.as_ref().map(failure_reason) } else { None };
                        let out = lanes.route(&make((inv.now)(), reason), calls, &|| {}, retry > 0, needs_lean(ladder.last_claude_error.as_ref()), None)?;
                        let model = if lane_name == "claude" { lane_arc.lock().unwrap().settings.claude_model.clone() } else { prompts::research_model() };
                        checked(out, &model)
                    });
                    match result {
                        Ok(v) => return Ok(v),
                        Err(e) => {
                            if retry >= MAX_RESEARCH_RETRIES || lanes.next_rung("discovery", &ladder).is_none() || !batch.wait_to_retry(hooks.retry_delay_ms * (retry as i64 + 1))? { return Err(e); }
                            retry += 1;
                        }
                    }
                }
            })();
            match discovered {
                Ok(raw) => {
                    let mut list: Vec<String> = Vec::new();
                    for s in arr(raw.get("symbols")).iter().filter_map(Value::as_str) {
                        if symbol_ok(s) && !held.iter().any(|h| h == s) && !watched.iter().any(|w| w == s) && s != "SPYG" && s != "BTC" { push_unique(&mut list, s); }
                    }
                    list.truncate(slots.min(5));
                    candidates = list;
                }
                Err(_) => push_error("New-opportunity screening did not finish; held securities will still be researched."),
            }
        }
        let mut all_symbols: Vec<String> = Vec::new();
        for s in held.iter().chain(watched.iter()).cloned().chain(["SPYG".to_string(), "BTC".to_string()]).chain(candidates.iter().cloned())
            .chain(strings(&arr(cp_now.as_ref().and_then(|c| c.get("targetSymbols"))))) { push_unique(&mut all_symbols, &s); }
        let symbols: Vec<String> = all_symbols.iter().filter(|s| !already_done.contains(s)).cloned().collect();
        let current_cp = checkpoint.lock().unwrap().clone();
        if let Some(mut cp) = current_cp {
            cp.set("candidates", Value::Array(candidates.iter().map(Value::from).collect()));
            cp.set("targetSymbols", Value::Array(all_symbols.iter().map(Value::from).collect()));
            let mut discovered = strings(&arr(inv.store.get("researchCandidates").as_ref()));
            for c in &candidates { push_unique(&mut discovered, c); }
            discovered.retain(|s| !company_symbols.contains(s));
            let _ = inv.store.transaction(|| {
                inv.store.set("runCheckpoint", &cp);
                inv.store.set("researchCandidates", &Value::Array(discovered.iter().map(Value::from).collect()));
                Ok::<(), String>(())
            });
            *checkpoint.lock().unwrap() = Some(cp);
        }

        let mut quotes = Map::new();
        let mut yield_store = inv.store.get("yield10y").filter(|v| v.is_object()).unwrap_or_else(|| obj! {"points" => Value::Array(vec![]), "failures" => 0});
        if !symbols.is_empty() {
            set_progress("Checking reference prices for company research…");
            let crypto: Vec<String> = positions.iter().filter(|p| p.str_or("kind", "") == "crypto").map(|p| p.str_or("symbol", "").to_string()).collect();
            let mut quote_symbols: Vec<String> = Vec::new();
            for s in symbols.iter().cloned().chain(["SPYG".to_string()]) { if s != "BTC" && !crypto.contains(&s) { push_unique(&mut quote_symbols, &s); } }
            match inv.broker.session(|b| broker::read_quotes(b, &quote_symbols)) {
                Ok(q) if batch.time_left(false).is_ok() => quotes = q,
                _ => push_error("Current company quotes are unavailable; no new candidates will be added to tracking."),
            }
            if batch.time_left(false).is_ok() {
                let (store_value, error) = since::read_ten_year(&yield_store, (inv.now)(), &*hooks.ten_year);
                yield_store = store_value;
                inv.store.set("yield10y", &yield_store);
                if let Some(e) = error { push_error(&e); }
            }
        }
        let mut context_errors: Vec<(String, InvestmentError)> = Vec::new();
        let mut stock_analysis = Map::new();
        let stock_targets: Vec<String> = symbols.iter().filter(|s| *s != "SPYG" && *s != "BTC").cloned().collect();
        if !stock_targets.is_empty() {
            set_progress("Checking public Stock Analysis forecasts…");
            let fetched_at = (inv.now)();
            if batch.time_left(false).is_ok() { for (s, v) in (hooks.stock_analysis)(&stock_targets, fetched_at) { stock_analysis.insert(s, v); } }
            for (symbol, forecast) in stock_analysis.iter() {
                let all = snapshots_for(inv, symbol);
                inv.store.set(&format!("snapshots:{symbol}"), &since::keep_snapshot(&all, forecast, fetched_at));
            }
        }
        let feed_at = (inv.now)();
        let previous_feed_error = cp_now.as_ref().and_then(|c| c.get("federalRegister")).and_then(|f| f.get("error")).and_then(Value::as_str).map(str::to_string);
        if let Some(e) = &previous_feed_error { push_error(e); }

        // The run's shared state (reviews run on their own threads).
        let rates_quotes = quotes.clone();
        let mut run = Run { inv, lanes, job: job_state.clone(), run_id: run_id.clone(), checkpoint: Mutex::new(checkpoint.lock().unwrap().clone()), method, claude_available,
            prior: Mutex::new(prior.clone()), positions: positions.clone(), already_done: Mutex::new(already_done.clone()), quotes, yield_store: yield_store.clone(), stock_analysis,
            context_errors: Mutex::new(Vec::new()), unknown_slugs: Vec::new(), agencies_known: Mutex::new(None), feed_at, seed_agencies, rates_run_id: None, exit_rate: None,
            noise_bands: None, phase3_stocks: Vec::new(), fresh_symbols: Vec::new(), waiting: Vec::new(), active_method_current: 1, bench_series: Vec::new(), symbols: symbols.clone(),
            completed: Mutex::new(0), failures: Mutex::new(HashMap::new()), attempts: Mutex::new(HashMap::new()), ladders: Mutex::new(HashMap::new()), queue_by_symbol: Mutex::new(HashMap::new()),
            phase3_contexts: Mutex::new(HashMap::new()), score_errors: Mutex::new(Vec::new()), active: Mutex::new(Vec::new()) };
        let mut exposures: Vec<(Vec<String>, i64)> = Vec::new();
        for symbol in &stock_targets {
            let c = run.prior_review(symbol);
            let slugs: Vec<String> = run.watches_for(symbol, feed_at, &c).iter().filter_map(|w| w.get("slug").and_then(Value::as_str).map(str::to_string)).collect();
            exposures.push((slugs, c.previous_cutoff.as_deref().and_then(js::date_parse).unwrap_or(feed_at)));
        }
        let all_slugs: Vec<String> = exposures.iter().flat_map(|(s, _)| s.clone()).collect();
        let agencies = match run.checked_agencies(&all_slugs) { Ok(a) => a, Err(e) if e.is_window() => federal::AgencyCheck::empty(), Err(e) => return Err(e) };
        run.unknown_slugs = agencies.unknown.clone();
        let has_feed = cp_now.as_ref().is_some_and(|c| c.get("federalRegister").is_some_and(|f| !f.is_null()));
        if !symbols.is_empty() && !has_feed && batch.time_left(false).is_ok() {
            let earliest = exposures.iter().filter(|(s, _)| s.iter().any(|x| !agencies.unknown.contains(x))).map(|(_, c)| *c).fold(feed_at, i64::min);
            let (documents, error) = federal::read_federal_register(&agencies.valid, Some(earliest), &*hooks.federal, feed_at);
            let feed_error = error.or(agencies.error.clone());
            if let Some(e) = &feed_error { let mut j = job_state.lock().unwrap(); if !j.has_error(e) { j.push_error(e.clone()); } }
            if batch.time_left(false).is_ok() {
                let _ = inv.store.transaction(|| {
                    register::register_sources(&inv.store.conn(), &run_id, &documents, feed_at);
                    let cp = run.checkpoint.lock().unwrap().clone();
                    if let Some(mut cp) = cp {
                        let mut fr = Value::obj();
                        put(&mut fr, "error", feed_error.clone().map(Value::from));
                        cp.set("federalRegister", fr);
                        inv.store.set("runCheckpoint", &cp);
                        *run.checkpoint.lock().unwrap() = Some(cp);
                    }
                    Ok::<(), String>(())
                });
            }
        }

        let before_rates = prior.clone();
        let initial_method = stored_method(inv);
        let rates_run = if initial_method.get("current").and_then(Value::as_i64) == Some(3) && (inv.now)() < deadline { rates_review(inv, &yield_store, &initial_method, &rates_quotes, &score_errors) } else { None };
        if let Some(r) = &rates_run {
            for e in strings(&arr(r.get("errors"))) { push_error(&e); }
            prior = inv.reports();
            *run.prior.lock().unwrap() = prior.clone();
            run.rates_run_id = r.get("id").and_then(Value::as_str).map(str::to_string);
        }
        let active_method = stored_method(inv);
        run.active_method_current = active_method.get("current").and_then(Value::as_i64).unwrap_or(1);
        run.exit_rate = if run.active_method_current == 3 { f(&active_method, "exitRatePct") } else { None };
        run.noise_bands = run.exit_rate.and_then(|_| inv.store.get("method3NoiseBands")).filter(|v| !v.is_null());
        if run.exit_rate.is_some() { for s in company_symbols.iter().chain(candidates.iter()) { push_unique(&mut run.phase3_stocks, s); } }
        run.bench_series = series_for(inv, "SPYG").into_iter().filter(|p| p.str_or("run", "") != run_id).collect();
        for (s, e) in context_errors.drain(..) { run.set_context_error(&s, e); }

        // Method 3: which companies get a fresh estimate this run.
        let (fresh_list, waiting_list) = if run.active_method_current != 3 { (vec![], vec![]) } else if let Some(p3) = cp_now.as_ref().and_then(|c| c.get("phase3")).filter(|p| p.truthy()) {
            (strings(&arr(p3.get("fresh"))), strings(&arr(p3.get("waiting"))))
        } else {
            let mut queue = inv.store.get("freshQueue").and_then(|q| q.as_object().cloned()).unwrap_or_default();
            let configured = if run.claude_selected("fresh") { lane_arc.lock().unwrap().settings.claude_model.clone() } else { prompts::research_model() };
            let mut triggers = Vec::new();
            for symbol in run.phase3_stocks.clone() {
                if run.done(&symbol) || run.context_error(&symbol).is_some() { continue; }
                let rc = run.review_context(&symbol, (inv.now)(), true);
                let earlier = before_rates.get(&symbol).cloned();
                let observations = earlier.filter(|e| e.get("review").is_some_and(|r| r.str_or("kind", "") == "routine" && r.str_or("outcome", "") != "rates"));
                let last_fresh = inv.store.get(&format!("lastFresh:{symbol}")).and_then(|v| fresh::Stamp::of(&v));
                let items = arr(observations.as_ref().and_then(|o| o.get("review")).and_then(|r| r.get("items")));
                let rows = arr(observations.as_ref().and_then(|o| o.get("watchRows")));
                let mut due = fresh::fresh_triggers(&fresh::TriggerInput { symbol: &symbol, at: fresh::Stamp::Ms((inv.now)()), last_fresh_at: last_fresh,
                    base_value: rc.ctx.previous_accepted.as_ref().and_then(|a| f(a, "baseTarget")), issuer_items: &issuer_items(observations.as_ref()), items: &items, watch_rows: &rows,
                    held_out_pct: observations.as_ref().and_then(|o| o.get("review")).and_then(|r| r.get("heldOut")).and_then(|h| f(h, "pct")), since_review: Some(&rc.since), calendar_enabled: true });
                let standing = phase3::stored_forecast(rc.ctx.previous.as_ref());
                let model = standing.as_ref().map(|_| forecast_model(inv, &symbol, rc.ctx.previous.as_ref(), rc.ctx.previous_accepted.as_ref()));
                let changed_model = model.as_ref().is_some_and(|m| m.get("model").and_then(Value::as_str).is_some_and(|x| !x.is_empty() && x != configured) && m.str_or("fallbackReason", "") != "declined");
                if queue.get(&symbol).is_some_and(|q| q.str_or("reason", "") == "modelBreak") && !changed_model { queue.remove(&symbol); }
                if let Some(q) = queue.get(&symbol) { due.push(q.clone()); }
                if standing.is_none() { due.push(obj! {"symbol" => symbol.as_str(), "priority" => 7, "reason" => "firstForecast"}); }
                if changed_model { due.push(obj! {"symbol" => symbol.as_str(), "priority" => 7, "reason" => "modelBreak"}); }
                triggers.extend(due);
            }
            let (fresh_t, waiting_t) = fresh::pick_fresh(&triggers, 6);
            let selection = (fresh_t.iter().map(|t| t.str_or("symbol", "").to_string()).collect::<Vec<_>>(), waiting_t.iter().map(|t| t.str_or("symbol", "").to_string()).collect::<Vec<_>>());
            let _ = inv.store.transaction(|| {
                for t in fresh_t.iter().chain(waiting_t.iter()) { queue.insert(t.str_or("symbol", "").to_string(), t.clone()); }
                inv.store.set("freshQueue", &Value::Object(queue.clone()));
                let cp = run.checkpoint.lock().unwrap().clone();
                if let Some(mut cp) = cp {
                    cp.set("phase3", obj! {"fresh" => Value::Array(selection.0.iter().map(Value::from).collect()), "waiting" => Value::Array(selection.1.iter().map(Value::from).collect())});
                    inv.store.set("runCheckpoint", &cp);
                    *run.checkpoint.lock().unwrap() = Some(cp);
                }
                Ok::<(), String>(())
            });
            selection
        };
        run.fresh_symbols = fresh_list.clone();
        run.waiting = waiting_list.clone();
        let deferred: Vec<String> = waiting_list.iter().filter(|s| !run.done(s) && run.context_error(s).is_none() && phase3::stored_forecast(prior.get(*s)).is_none()).cloned().collect();
        for s in &deferred { push_unique(&mut run.already_done.lock().unwrap(), s); }
        if !deferred.is_empty() {
            let cp = run.checkpoint.lock().unwrap().clone();
            if let Some(mut cp) = cp {
                cp.set("completedSymbols", Value::Array(run.already_done.lock().unwrap().iter().map(Value::from).collect()));
                inv.store.set("runCheckpoint", &cp);
                *run.checkpoint.lock().unwrap() = Some(cp);
            }
        }
        let mut review_order: Vec<String> = fresh_list.iter().filter(|s| !run.done(s)).cloned().collect();
        review_order.extend(symbols.iter().filter(|s| !fresh_list.contains(s) && !deferred.contains(s)).cloned());

        run.research_pass(&review_order, 0)?;
        for attempt in 1..=MAX_RESEARCH_RETRIES {
            let retry_list: Vec<String> = review_order.iter().filter(|s| run.failures.lock().unwrap().get(*s).is_some_and(|f| f.retryable && !f.defer_retry)).cloned().collect();
            if retry_list.is_empty() { break; }
            if !batch.wait_to_retry(hooks.retry_delay_ms * attempt as i64)? {
                for s in &retry_list { if let Some(f) = run.failures.lock().unwrap().get_mut(s) { f.retry_skipped = true; } }
                break;
            }
            run.research_pass(&retry_list, attempt)?;
        }

        for symbol in &symbols {
            let Some((reason, last_reason, retry_count, retry_skipped)) = run.failures.lock().unwrap().get(symbol).map(|f| (f.reason.clone(), f.last_reason.clone(), f.retry_count, f.retry_skipped)) else { continue };
            let retry = if retry_count == 1 { " One retry was attempted.".to_string() } else if retry_count > 1 { format!(" {retry_count} retries were attempted.") } else if retry_skipped { " The batch had too little time to retry.".into() } else { String::new() };
            let previous = prior.get(symbol).cloned();
            let fallback = if previous.is_some() { " The previous dated report is preserved." } else { " There is no previous report." };
            push_error(&format!("{symbol}: {reason}{retry}{fallback}"));
            let previous_accepted = previous.as_ref().and_then(|p| p.get("accepted").filter(|a| a.truthy()).cloned())
                .or_else(|| previous.as_ref().filter(|p| f(p, "baseTarget").is_some_and(|b| b != 0.0)).map(|p| accepted_of(p, p.str_or("asOf", ""))));
            let phase3_stock = run.phase3_stocks.contains(symbol);
            let kind = if run.fresh_symbols.contains(symbol) { "fresh" } else { "routine" };
            let written = inv.store.transaction(|| -> Result<(), String> {
                let mut entry = obj! {"symbol" => symbol.as_str(), "outcome" => "failed", "failureReason" => last_reason.as_str(), "changed" => "", "why" => ""};
                put(&mut entry, "acceptedAsOf", previous_accepted.as_ref().and_then(|a| a.get("asOf").cloned()));
                put(&mut entry, "baseTarget", previous_accepted.as_ref().and_then(|a| a.get("baseTarget").cloned()));
                put(&mut entry, "previousTarget", previous_accepted.as_ref().and_then(|a| a.get("baseTarget").cloned()));
                if phase3_stock { entry.set("kind", kind); entry.set("attempts", Value::Array(run.attempts.lock().unwrap().get(symbol).cloned().unwrap_or_default())); }
                run.write_digest(entry);
                if phase3_stock {
                    let series: Vec<Value> = series_for(inv, symbol).into_iter().filter(|p| p.str_or("run", "") != run_id).collect();
                    let failed = obj! {"run" => run_id.as_str(), "asOf" => js::iso((inv.now)()), "status" => "failed", "kind" => kind, "outcome" => "failed",
                        "method" => previous.as_ref().and_then(|p| p.get("valuation")).and_then(|v| v.get("method")).cloned().unwrap_or_else(|| "unavailable".into()), "changed" => "", "why" => last_reason.as_str()};
                    let mut all = vec![failed];
                    all.extend(series);
                    let (kept, dropped) = review::kept_series(all, SERIES_LIMIT);
                    inv.store.set(&format!("series:{symbol}"), &Value::Array(kept));
                    for row in dropped { inv.store.delete(&format!("archive:{symbol}:{}", row.str_or("run", ""))); }
                    if kind == "fresh" { run.checkpoint_with_done(symbol); }
                }
                Ok(())
            });
            match written {
                Ok(()) => { if phase3_stock && kind == "fresh" { push_unique(&mut run.already_done.lock().unwrap(), symbol); } }
                Err(e) => push_error(&format!("{symbol}: Could not write the failed review to the digest. {e}")),
            }
        }

        let (close_reason, closed_at_preflight, closed_at, reset_at, fallback_none) = { let l = lane_arc.lock().unwrap(); (l.close_reason.clone(), l.closed_at_preflight, l.closed_at, l.reset_at, l.settings.fallback_none) };
        let changes = arr(inv.store.get(&format!("history:{run_id}")).as_ref().and_then(|r| r.get("changes")));
        let failures = run.failures.lock().unwrap();
        let ladders = run.ladders.lock().unwrap();
        lane_sentences = lane::run_sentences(&lane::Summary { gpt_model: prompts::research_model(), fallback_none, close_reason, closed_at_preflight, closed_at, reset_at,
            quota_reviews: changes.iter().filter(|c| c.str_or("fallbackReason", "") == "quota").count(),
            quota_unreviewed: review_order.iter().filter(|s| !run.fresh_symbols.contains(s) && failures.get(*s).and_then(|f| f.held_by.as_deref()) == Some("quota")).count(),
            fresh_waiting: review_order.iter().filter(|s| run.fresh_symbols.contains(s) && failures.get(*s).is_some_and(|f| f.held_by.is_some())).cloned().collect(),
            declined: review_order.iter().filter(|s| ladders.get(*s).and_then(|l| l.fallback.as_deref()) == Some("declined")).cloned().collect(),
            failed_reviews: changes.iter().filter(|c| c.str_or("fallbackReason", "") == "failed").count() });
        let non_retryable = !failures.is_empty() && failures.values().all(|f| !f.retryable);
        drop(failures);
        drop(ladders);

        let at = (inv.now)();
        let years = (TARGET_END - at) as f64 / YEAR_MS;
        let mut saved_reports = inv.reports();
        let covered: Vec<String> = company_symbols.iter().filter(|s| !candidates.contains(s)).cloned().collect();
        let can_switch = method == 1 && !covered.is_empty() && covered.iter().all(|s| saved_reports.get(s).is_some_and(|r| r.str_or("status", "") == "covered"
            && r.get("accepted").and_then(|a| a.get("runId")).and_then(Value::as_str) == Some(run_id.as_str()) && r.get("baseTarget").is_some() && r.get("weightedValue").is_some()
            && validate::scenario_weights(r.get("valuation").unwrap_or(&Value::Null)).is_some()));
        let job_errors = job_state.lock().unwrap().errors();
        let done_now = run.already_done.lock().unwrap().clone();
        let cp_final = run.checkpoint.lock().unwrap().clone();
        inv.store.transaction(|| -> Result<(), String> {
            let mut stored = inv.store.get(&format!("history:{run_id}")).filter(|r| !r.is_null());
            if can_switch {
                if let Some(r) = stored.as_mut() {
                    let new_changes: Vec<Value> = arr(r.get("changes")).into_iter().map(|change| {
                        let symbol = change.str_or("symbol", "").to_string();
                        let Some(report) = saved_reports.get(&symbol).cloned() else { return change };
                        let (Some(base), Some(weighted)) = (f(&report, "baseTarget"), f(&report, "weightedValue")) else { return change };
                        if report.get("accepted").and_then(|a| a.get("runId")).and_then(Value::as_str) != Some(run_id.as_str()) { return change; }
                        let is_break = covered.contains(&symbol);
                        let marker = is_break.then(|| { let mut old = obj! {"base" => base, "weighted" => weighted}; if let Some(m) = entry_prices(base, at).as_object() { for (k, v) in m.iter() { old.set(k.as_str(), v.clone()); } } obj! {"type" => "method", "from" => 1, "to" => 2, "oldValues" => old} });
                        let previous_entry = if is_break { Some(base) } else { f(&report, "previousEntryValue") };
                        let entry_change = change_pct(previous_entry, Some(weighted));
                        let held = obj! {"since" => report.get("asOf").cloned().unwrap_or_default(), "perShare" => 0, "pct" => 0};
                        let mut review_v = report.get("review").cloned().unwrap_or_default();
                        if is_break {
                            for (k, v) in [("outcome", Value::from("methodBreak")), ("reason", Value::Null), ("lateDays", Value::Null), ("bridge", Value::Null), ("bridgeTotal", Value::Null), ("setAt", held.get("since").cloned().unwrap_or_default()), ("heldOut", held.clone())] { review_v.set(k, v); }
                        }
                        let mut next = report.clone();
                        next.set("entryBasis", "weighted");
                        next.set("entryValue", weighted);
                        put(&mut next, "previousEntryValue", previous_entry.map(Value::from));
                        put(&mut next, "entryChangePct", entry_change.map(Value::from));
                        let mut prov = report.get("provenance").cloned().unwrap_or_default();
                        prov.set("method", 2);
                        next.set("provenance", prov.clone());
                        next.set("review", review_v.clone());
                        saved_reports.insert(symbol.clone(), next.clone());
                        if is_break { inv.store.set(&format!("heldout:{symbol}"), &obj! {"since" => held.get("since").cloned().unwrap_or_default(), "byUrl" => Value::obj()}); }
                        inv.store.set(&format!("archive:{symbol}:{run_id}"), &next);
                        let series: Vec<Value> = series_for(inv, &symbol).into_iter().map(|mut p| {
                            if p.str_or("run", "") == run_id {
                                for k in ["outcome", "reason", "lateDays"] { p.set(k, review_v.get(k).cloned().unwrap_or(Value::Null)); }
                                p.set("entryBasis", "weighted");
                                p.set("entryValue", weighted);
                                put(&mut p, "previousEntryValue", previous_entry.map(Value::from));
                                put(&mut p, "entryChangePct", entry_change.map(Value::from));
                                p.set("provenance", prov.clone());
                                p.set("break", marker.clone().unwrap_or(Value::Null));
                            }
                            p
                        }).collect();
                        inv.store.set(&format!("series:{symbol}"), &Value::Array(series));
                        let mut c = change.clone();
                        for k in ["outcome", "reason", "lateDays", "bridge", "bridgeTotal"] { c.set(k, review_v.get(k).cloned().unwrap_or(Value::Null)); }
                        let h = review_v.get("heldOut").cloned().unwrap_or_default();
                        c.set("heldOutPerShare", h.get("perShare").cloned().unwrap_or_default());
                        c.set("heldOutPct", h.get("pct").cloned().unwrap_or_default());
                        c.set("heldOutSince", h.get("since").cloned().unwrap_or_default());
                        c.set("entryBasis", "weighted");
                        c.set("entryValue", weighted);
                        put(&mut c, "previousEntryValue", previous_entry.map(Value::from));
                        put(&mut c, "entryChangePct", entry_change.map(Value::from));
                        c
                    }).collect();
                    inv.store.set("reports", &Value::Object(saved_reports.clone()));
                    inv.store.set("method", &obj! {"current" => 2, "since" => run_id.as_str()});
                    r.set("kind", "methodBreak");
                    r.set("changes", Value::Array(new_changes));
                }
            }
            if let Some(r) = stored.as_mut() {
                let mut errors: Vec<String> = strings(&arr(r.get("errors")));
                for e in job_errors.iter().chain(lane_sentences.iter()) { push_unique(&mut errors, e); }
                r.set("errors", Value::Array(errors.into_iter().map(Value::from).collect()));
                r.set("lateRate", opt(register::late_rate(&inv.store.conn(), js::date_parse(r.str_or("startedAt", "")).unwrap_or(0), at + 1)));
                inv.store.set(&format!("history:{run_id}"), r);
            }
            write_run_usage(inv, &lane_arc);
            let started_at = cp_final.as_ref().and_then(|c| c.get("startedAt").cloned()).unwrap_or_else(|| job.get("startedAt").cloned().unwrap_or_default());
            let fallback_run = obj! {"id" => run_id.as_str(), "asOf" => js::iso(at), "startedAt" => started_at, "kind" => "research", "changes" => Value::Array(vec![]), "errors" => Value::Array(vec![])};
            let snapshot = stored.clone().unwrap_or(fallback_run);
            write_run_score(inv, &score_errors, at, &|| snapshot.clone());
            let method_now = method;
            let qualified: Vec<String> = candidates.iter().filter(|s| {
                if !done_now.contains(s) { return false; }
                let Some(report) = saved_reports.get(*s) else { return false };
                let point = series_for(inv, s).into_iter().find(|p| p.str_or("run", "") == run_id);
                let (Some(price), Some(quote_at)) = (point.as_ref().and_then(|p| f(p, "price")), point.as_ref().and_then(|p| p.get("quoteAt")).and_then(Value::as_str).filter(|q| !q.is_empty())) else { return false };
                if report.str_or("kind", "") != "stock" || report.str_or("status", "") != "covered" { return false; }
                let age = at - js::date_parse(quote_at).unwrap_or(i64::MIN / 2);
                if !(-60_000..=7 * 86_400_000).contains(&age) { return false; }
                if method_now >= 2 || can_switch { return price <= entry_prices(f(report, "entryValue").unwrap_or(0.0), at).get("buyAt15").and_then(Value::as_f64).unwrap_or(0.0); }
                cagr(f(report, "baseTarget"), Some(price), years).unwrap_or(0.0) >= 0.15
            }).cloned().collect();
            let mut settings = inv.settings();
            let mut list = strings(&arr(settings.get("watchlist")));
            for q in &qualified { push_unique(&mut list, q); }
            settings.set("watchlist", Value::Array(list.iter().map(Value::from).collect()));
            inv.store.set("settings", &settings);
            let mut score_symbols = company_symbols.clone();
            for q in &qualified { push_unique(&mut score_symbols, q); }
            let ctx_errors: Vec<String> = run.context_errors.lock().unwrap().iter().map(|(s, _)| s.clone()).collect();
            write_quarter_scores(inv, &score_errors, at, &score_symbols, Some(&saved_reports), &ctx_errors);
            if let (Some(w), Some(cp)) = (&week, &cp_final) {
                if all_symbols.iter().all(|s| done_now.contains(s)) {
                    inv.store.set("completedRun", &w.as_str().into());
                    inv.store.set("runCheckpoint", &Value::Null);
                } else {
                    let mut next = cp.clone();
                    next.set("completedSymbols", Value::Array(done_now.iter().map(Value::from).collect()));
                    next.set("nonRetryableFailure", non_retryable);
                    back_off(inv, &next);
                }
            }
            Ok(())
        }).map_err(InvestmentError::bad)?;
        run_finalized = true;
        score_errors.lock().unwrap().extend(run.score_errors.lock().unwrap().drain(..));
        if !symbols.is_empty() && *run.completed.lock().unwrap() == 0 { return Err(InvestmentError::new("No reports were completed. See the run details for the failure reasons.", 502)); }
        Ok(())
    })();
    let mut j = job_state.lock().unwrap();
    match outcome {
        Ok(()) => {
            let partial = !j.errors().is_empty();
            j.value.set("status", if partial { "partial" } else { "done" });
            j.value.set("progress", if partial { "Finished with source gaps; automatic catch-up is scheduled for missing securities." } else { "Research digest ready." });
        }
        Err(e) => {
            if !run_finalized && week.is_some() && method_current(inv) == 3 {
                if let Some(saved) = inv.store.get("runCheckpoint").filter(|c| c.get("key").and_then(Value::as_str) == week.as_deref()) { back_off(inv, &saved); }
            }
            j.value.set("status", "failed");
            j.value.set("progress", if e.status == 0 || e.message.is_empty() { "Investment refresh failed. Previous data is preserved.".to_string() } else { e.message.clone() });
        }
    }
    batch.close();
    let _ = timer.join();
    let at = (inv.now)();
    j.value.set("finishedAt", js::iso(at));
    drop(j);
    if !run_finalized { write_aborted_run(inv, &lane_arc, &score_errors, at); }
    let mut j = job_state.lock().unwrap();
    for e in lane_sentences.iter().cloned().chain(score_errors.lock().unwrap().drain(..)) { j.push_error(e); }
    let value = j.value.clone();
    drop(j);
    if week.is_some() && method_current(inv) == 2 {
        let _ = inv.store.transaction(|| {
            inv.store.set("lastMethod2ResearchFinishedAt", &value.get("finishedAt").cloned().unwrap_or_default());
            inv.store.set("job", &value);
            Ok::<(), String>(())
        });
    } else { inv.store.set("job", &value); }
}

impl Run<'_> {
    fn update_progress(&self, label: &str) {
        let active = self.active.lock().unwrap().clone();
        if active.is_empty() { return; }
        let completed = *self.completed.lock().unwrap();
        self.progress(&format!("Reviewed {completed} of {} · {label} {}…", self.symbols.len(), active_companies(&active)));
    }

    fn set_active(&self, symbol: &str, on: bool, label: &str) {
        let changed = {
            let mut a = self.active.lock().unwrap();
            if on { if a.iter().any(|(s, _)| s == symbol) { false } else { a.push((symbol.into(), 1)); true } }
            else { let before = a.len(); a.retain(|(s, _)| s != symbol); before != a.len() }
        };
        if changed { self.update_progress(label); }
    }

    /// One pass over the companies, each on its own thread.
    fn research_pass(&self, names: &[String], retry_attempt: usize) -> R<()> {
        self.lanes.batch.begin_pass(names.len());
        let label = if retry_attempt > 0 { format!("retrying ({retry_attempt}/{MAX_RESEARCH_RETRIES})") } else { "researching".into() };
        let results: Vec<R<()>> = std::thread::scope(|s| {
            let handles: Vec<_> = names.iter().map(|symbol| { let label = label.clone(); s.spawn(move || self.review_company(symbol, retry_attempt, &label)) }).collect();
            handles.into_iter().map(|h| h.join().unwrap_or_else(|_| Err(InvestmentError::new("A review thread failed.", 500)))).collect()
        });
        for r in results { r?; }
        Ok(())
    }

    fn review_company(&self, symbol: &str, retry_attempt: usize, label: &str) -> R<()> {
        let is_retry = retry_attempt > 0;
        let prev_failure = if is_retry { self.failures.lock().unwrap().get(symbol).map(|f| (f.reason.clone(), f.last_reason.clone())) } else { None };
        let mut attempts = self.attempts.lock().unwrap().get(symbol).cloned().unwrap_or_default();
        let phase3_stock = self.phase3_stocks.iter().any(|s| s == symbol);
        let fresh = self.fresh_symbols.iter().any(|s| s == symbol);
        let review_kind: &'static str = if phase3_stock { if fresh { "fresh" } else { "routine" } } else { "report" };
        let mut ladder = if self.claude_selected(review_kind) { Some(self.ladders.lock().unwrap().get(symbol).cloned().unwrap_or_default()) } else { None };
        let attempt = (if ladder.is_some() { attempts.len() } else { retry_attempt }) + 1;
        let final_attempt = attempt > MAX_RESEARCH_RETRIES;
        let started_flag = Mutex::new(false);
        let wrote = Mutex::new(false);
        let last_calls_lane: Mutex<&'static str> = Mutex::new("gpt");
        let mark_active = || { self.set_active(symbol, true, label); };
        let result: R<()> = (|| {
            self.lanes.batch.time_left(is_retry)?;
            if let Some(e) = self.context_error(symbol) { return Err(e); }
            let mut review = |calls: &Mutex<AttemptCalls>, ladder_now: Option<&Ladder>| -> R<()> {
                *last_calls_lane.lock().unwrap() = calls.lock().unwrap().lane;
                let lean = needs_lean(ladder_now.and_then(|l| l.last_claude_error.as_ref()));
                let lane_name = calls.lock().unwrap().lane;
                let retry_reason: Option<String> = match ladder_now {
                    Some(l) => if lane_name == "claude" { l.last_claude_error.as_ref().map(failure_reason) } else { None },
                    None => prev_failure.as_ref().map(|(_, last)| last.clone()),
                };
                let r = if phase3_stock {
                    self.review_m3(symbol, attempt, &mut attempts, calls, ladder_now.is_some(), is_retry, lean, retry_reason.as_deref(), &mark_active)
                } else {
                    self.review_report(symbol, attempt, &mut attempts, calls, ladder_now, is_retry, lean, retry_reason.as_deref(), prev_failure.as_ref().map(|(r, _)| r.as_str()), final_attempt, &mark_active, &wrote)
                };
                *started_flag.lock().unwrap() = calls.lock().unwrap().started;
                r
            };
            match ladder.as_mut() {
                Some(l) => self.lanes.ladder_attempt(review_kind, l, &mut |calls, now_ladder| { let snapshot = now_ladder.clone(); review(calls, Some(&snapshot)) }),
                None => { let calls = AttemptCalls::new("gpt", None); review(&calls, None) }
            }
        })();
        let outcome = match result {
            Ok(()) => { self.failures.lock().unwrap().remove(symbol); Ok(()) }
            Err(error) => {
                let started = *started_flag.lock().unwrap();
                let lane_name = *last_calls_lane.lock().unwrap();
                if error.retry_skipped() && prev_failure.is_some() && (ladder.is_none() || !started) {
                    if let Some(f) = self.failures.lock().unwrap().get_mut(symbol) { f.retry_skipped = true; }
                } else {
                    let attempting = started && !*wrote.lock().unwrap();
                    let (close_reason, claude_model) = { let l = self.lanes.lane.lock().unwrap(); (l.close_reason.clone(), l.settings.claude_model.clone()) };
                    let held_by = ladder.as_ref().filter(|l| l.fallback.is_none() && !was_declined(l.last_claude_error.as_ref()) && (error.lane_closed().is_some()
                        || (started && lane_name == "claude" && (matches!(error.claude_failure(), Some("rate") | Some("unavailable")) || (l.claude_attempts < 2 && error.retryable()))))).and(close_reason.clone());
                    let reason = if held_by.is_some() && review_kind == "fresh" { lane::lane_closed(held_by.as_deref().unwrap(), Some(review_kind)).message }
                        else if attempting || ladder.is_some() || error.is_execution() { failure_reason(&error) } else { error.message.clone() };
                    if attempting {
                        if error.lane_closed().is_some() || (error.validation && error.kind != Kind::Rejection) {
                            let model = if lane_name == "claude" { claude_model.clone() } else { prompts::research_model() };
                            self.lanes.lane.lock().unwrap().record_failed_attempt(&model);
                        }
                        attempts.push(obj! {"attempt" => attempt, "outcome" => if error.validation { "rejected" } else { "error" }, "reason" => reason.as_str(), "lane" => lane_name});
                    }
                    let retryable = match &ladder { Some(l) => attempting && self.lanes.next_rung(review_kind, l).is_some(), None => !attempting || error.retryable() };
                    let combined = match &prev_failure { Some((p, _)) if *p != reason => format!("{p} Retry: {reason}"), _ => reason.clone() };
                    self.failures.lock().unwrap().insert(symbol.into(), Failure { reason: combined, last_reason: reason, retryable, retry_count: attempts.len().saturating_sub(1),
                        retry_skipped: false, defer_retry: !attempting, held_by });
                }
                Ok(())
            }
        };
        self.set_active(symbol, false, label);
        self.attempts.lock().unwrap().insert(symbol.into(), attempts);
        if let Some(l) = ladder { self.ladders.lock().unwrap().insert(symbol.into(), l); }
        outcome
    }

    #[allow(clippy::too_many_arguments)]
    fn review_report(&self, symbol: &str, attempt: usize, attempts: &mut Vec<Value>, calls: &Mutex<AttemptCalls>, ladder: Option<&Ladder>, is_retry: bool, lean: bool,
        retry_reason: Option<&str>, prev_reason: Option<&str>, final_attempt: bool, mark_active: &(dyn Fn() + Sync), wrote: &Mutex<bool>) -> R<()> {
        let inv = self.inv;
        let prepare = || {
            let c = self.prior_review(symbol);
            let cutoff = self.now();
            let accepted = c.previous_accepted.clone();
            let previous_base = accepted.as_ref().and_then(|a| f(a, "baseTarget"));
            let previous_weighted = accepted_weights(accepted.as_ref()).get("weightedValue").and_then(Value::as_f64);
            let series: Vec<Value> = c.series.iter().map(|p| if p.str_or("outcome", "") == "methodBreak" { let mut x = p.clone(); x.set("outcome", "initiated"); x } else { p.clone() }).collect();
            let valuation = accepted.as_ref().and_then(|a| a.get("valuation")).cloned().unwrap_or_default();
            let since_v = since::since_review(since::SinceInput { at: cutoff, quote: self.quotes.get(symbol), bench_quote: self.quotes.get("SPYG"), series: &series, bench_series: &self.bench_series,
                entry_value: if self.method == 2 { previous_weighted.or(previous_base) } else { previous_base }, base_value: previous_base,
                method: valuation.get("method").and_then(Value::as_str).unwrap_or("unavailable"), base: valuation.get("base").filter(|b| !b.is_null()), adr_ratio: 1.0,
                snapshots: &snapshots_for(inv, symbol), snapshot: self.stock_analysis.get(symbol), yield10y: opt_value(since::yield_now(&self.yield_store, cutoff)) });
            let list = self.filtered_watches(symbol, cutoff, &c);
            register::note_watches(&inv.store.conn(), symbol, &list, cutoff);
            let (items, queued) = register::items_for(&inv.store.conn(), symbol, &list);
            self.queue_by_symbol.lock().unwrap().insert(symbol.into(), queued);
            let allowances = watches::open_allowances(c.accepted_watch_report.as_ref(), &arr(c.accepted_factors.as_ref()));
            let retry_note: Option<String> = if ladder.is_some() { retry_reason.map(str::to_string) } else { prev_reason.map(|p| if final_attempt { format!("{p} Final retry: keep the report concise and within {} sources.", super::model::MAX_RESEARCH_SOURCES) } else { p.to_string() }) };
            let comparison = match (&c.previous, &c.previous_accepted) {
                (Some(p), Some(a)) => { let mut x = p.clone(); let mut acc = a.clone(); put(&mut acc, "factors", c.accepted_factors.clone()); x.set("accepted", acc); x.set("valuation", a.get("valuation").cloned().unwrap_or_default());
                    put(&mut x, "baseTarget", c.previous_point.as_ref().and_then(|pp| pp.get("baseTarget").cloned())); Some(x) }
                _ => None,
            };
            let input = ReportInput { symbol: symbol.into(), comparison, previous_accepted: c.previous_accepted.clone(), method: self.method, watches: list.clone(), items: items.clone(),
                flagged: since_v.get("flagged").is_some_and(Value::truthy), allowances: allowances.clone(), final_attempt };
            (c, cutoff, since_v, list, items, allowances, retry_note, input)
        };
        let run_call = |work_call: &dyn Fn(Call) -> R<Value>| -> R<(Context, i64, Value, Value, ReportInput)> {
            let (c, cutoff, since_v, list, items, allowances, retry_note, input) = prepare();
            let ctx = PromptCtx { quote: self.quotes.get(symbol).cloned(), retry_reason: retry_note.as_deref(), stock_analysis: self.stock_analysis.get(symbol).cloned(),
                since_review: Some(since_v.clone()), due: list.iter().filter(|w| w.get("due").is_some_and(Value::truthy)).cloned().collect(), watches: Some(list), items, open_allowances: Some(allowances) };
            let previous = c.previous.clone();
            let prompt = prompts::company_prompt(symbol, previous.as_ref(), cutoff, &ctx);
            let packet_ctx = &ctx;
            let packet_prev = previous.clone();
            let evaluate_input = &input;
            let raw = work_call(Call { kind: "report", prompt, schema: prompts::report_schema(),
                packet: Box::new(move || claude_prompts::report_packet(symbol, packet_prev.as_ref(), cutoff, packet_ctx)),
                evaluate: Some(Box::new(move |raw: &Value| evaluate_report(evaluate_input, raw, (inv.now)(), true).map(|_| ()))) })?;
            Ok((c, cutoff, since_v, raw, input))
        };
        let (c, cutoff, since_v, raw, input) = if ladder.is_some() {
            run_call(&|call: Call| self.lanes.route(&call, calls, mark_active, is_retry, lean, None))?
        } else {
            self.lanes.batch.call(is_retry, |timeout| {
                mark_active();
                calls.lock().unwrap().started = false;
                run_call(&|call: Call| {
                    let remaining = self.lanes.batch.time_left(is_retry)?;
                    calls.lock().unwrap().started = true;
                    self.lanes.call_gpt(&call, timeout.min(remaining))
                })
            })?
        };
        let at = self.now();
        let (mut validated, checked) = evaluate_report(&input, &raw, at, false)?;
        let entry_basis = validated.str_or("entryBasis", "").to_string();
        let mut gaps: Vec<String> = strings(&arr(validated.get("gaps")));
        for g in &checked.0 { push_unique(&mut gaps, g); }
        validated.set("dispositions", Value::Array(checked.2.clone()));
        let accepted_now = validated.str_or("status", "") == "covered";
        let reported: Vec<String> = arr(validated.get("factors")).iter().flat_map(|x| strings(&arr(x.get("agencies")))).collect();
        let slugs = self.checked_agencies(&reported)?;
        self.lanes.batch.time_left(false)?;
        if !slugs.unknown.is_empty() {
            let factors: Vec<Value> = arr(validated.get("factors")).into_iter().map(|mut x| { if let Some(a) = x.get("agencies").and_then(Value::as_array).cloned() { x.set("agencies", Value::Array(a.into_iter().filter(|s| s.as_str().is_some_and(|s| slugs.valid.iter().any(|v| v == s))).collect())); } x }).collect();
            if validated.get("factors").is_some() { validated.set("factors", Value::Array(factors)); }
            gaps.extend(slugs.gaps.iter().cloned());
        }
        validated.set("gaps", Value::Array(gaps.into_iter().map(Value::from).collect()));
        if accepted_now { stamp_factors(&mut validated, c.accepted_factors.as_ref(), cutoff); }
        let accepted_value = if accepted_now { Some(accepted_of(&validated, &self.run_id)) } else { c.previous_accepted.clone() };
        if let Some(a) = &accepted_value { for k in ["valuation", "bearTarget", "baseTarget", "bullTarget"] { put(&mut validated, k, a.get(k).cloned()); } }
        if !accepted_now { for (k, v) in accepted_weights(accepted_value.as_ref()).iter() { validated.set(k.as_str(), v.clone()); } }
        let previous_target = c.previous_point.as_ref().and_then(|p| f(p, "baseTarget"));
        let entry_value = if entry_basis == "weighted" { f(&validated, "weightedValue") } else { f(&validated, "baseTarget") };
        let previous_entry = c.previous_point.as_ref().and_then(|p| f(p, "entryValue")).or(previous_target);
        put(&mut validated, "previousTarget", previous_target.map(Value::from));
        let target_change = change_pct(previous_target, f(&validated, "baseTarget"));
        put(&mut validated, "targetChangePct", target_change.map(Value::from));
        put(&mut validated, "entryValue", entry_value.map(Value::from));
        put(&mut validated, "previousEntryValue", previous_entry.map(Value::from));
        put(&mut validated, "entryChangePct", change_pct(previous_entry, entry_value).map(Value::from));
        put(&mut validated, "accepted", accepted_value.clone());
        validated.set("targetStatus", if accepted_now { "current" } else { "standing" });
        put(&mut validated, "acceptedAsOf", accepted_value.as_ref().and_then(|a| a.get("asOf").cloned()));
        validated.set("sinceReview", since_v.clone());
        let (claude_prov, fallback) = self.lanes.attempt_provenance(&calls.lock().unwrap(), "report", &arr(validated.get("sources")));
        validated.set("provenance", review::provenance(ProvenanceInput { attempt: attempt as i64, cutoff_at: cutoff, completed_at: at, method: self.method, kind: None, claude: claude_prov, fallback_reason: fallback.as_deref() }));
        self.lanes.batch.time_left(false)?;
        let lane_name = calls.lock().unwrap().lane;
        attempts.push(obj! {"attempt" => attempt, "outcome" => "ok", "reason" => "", "lane" => lane_name});
        *wrote.lock().unwrap() = true;
        // The digest reads the company's attempts (the same list the run keeps).
        self.attempts.lock().unwrap().insert(symbol.into(), attempts.clone());
        self.write_review(validated, &since_v, checked.1, attempts.clone(), cutoff)
    }

    #[allow(clippy::too_many_arguments)]
    fn review_m3(&self, symbol: &str, attempt: usize, attempts: &mut Vec<Value>, calls: &Mutex<AttemptCalls>, laddered: bool, is_retry: bool, lean: bool, retry_reason: Option<&str>, mark_active: &(dyn Fn() + Sync)) -> R<()> {
        let inv = self.inv;
        let history = arr(inv.store.get(&format!("deltas:{symbol}")).as_ref());
        let fresh = self.fresh_symbols.iter().any(|s| s == symbol);
        let exit_rate = self.exit_rate.unwrap_or(f64::NAN);
        // A call through the ladder, or through the batch (marking the company active and started).
        let call_in = |call: Call, on_start: &(dyn Fn() + Sync), first: bool| -> R<Value> {
            if laddered { return self.lanes.route(&call, calls, on_start, is_retry && first, lean, None); }
            self.lanes.route(&call, calls, &|| {}, false, lean, None)
        };
        let first_call = |call: Call| -> R<Value> {
            if laddered { return call_in(call, mark_active, true); }
            self.lanes.batch.call(is_retry, |timeout| {
                mark_active();
                calls.lock().unwrap().started = true;
                let remaining = self.lanes.batch.time_left(is_retry)?;
                self.lanes.call_gpt(&call, timeout.min(remaining))
            })
        };
        let later_call = |call: Call| -> R<Value> { call_in(call, &|| {}, false) };
        let rc = self.phase3_context(symbol);
        let packet = rc.packet.clone().unwrap();
        let c = rc.ctx.clone();
        let previous = c.previous.clone();
        let tier = previous.as_ref().and_then(|p| p.get("tier")).and_then(Value::as_i64).or_else(|| method3::tier_of(symbol))
            .unwrap_or_else(|| method3::tier_for_new(self.positions.iter().find(|p| p.str_or("symbol", "") == symbol).and_then(|p| p.get("profile")).and_then(|x| x.get("industry")).and_then(Value::as_str)));
        let standing = phase3::stored_forecast(previous.as_ref());
        let accepted_factors = arr(c.accepted_factors.as_ref());
        let since_v = rc.since.clone();
        let mut next_report: Value;
        let mut routine_applied: Option<(RoutineInput, Value)> = None;
        let mut bridge: Option<review::Bridge> = None;
        let mut result: Option<(&'static str, Option<&'static str>)> = None;
        if !fresh {
            let (Some(standing), Some(prev)) = (standing.clone(), previous.clone()) else { return Err(InvestmentError::validation("A routine review needs a standing Method 3 forecast.")) };
            let open = deltas::open_deltas(&history, &accepted_factors);
            let adr = prev.get("listing").and_then(|l| f(l, "adrRatio"));
            let input = RoutineInput { symbol: symbol.into(), run_id: self.run_id.clone(), standing: standing.clone(), tier, exit_rate, adr_ratio: adr, packet: packet.clone(),
                flagged: since_v.get("flagged").is_some_and(Value::truthy), history: history.clone(), accepted_factors: accepted_factors.clone() };
            let prompt = prompts::routine_prompt(symbol, &standing, &packet, Some(&since_v), &open, retry_reason);
            let standing_sources = arr(prev.get("sources"));
            let make = || Call { kind: "routine", prompt: prompt.clone(), schema: prompts::routine_schema(),
                packet: Box::new(|| claude_prompts::routine_packet(symbol, &standing, &packet, Some(&since_v), &open, retry_reason, &standing_sources, adr.unwrap_or(1.0))),
                evaluate: Some(Box::new(|raw: &Value| evaluate_routine(inv, &input, raw, true).map(|_| ()))) };
            let first_raw = first_call(make())?;
            let first = evaluate_routine(inv, &input, &first_raw, false)?;
            let chosen = if deltas::needs_median(first.applied.before.base_value, first.applied.after.base_value) {
                let draw = || -> R<AppliedRoutine> { let raw = later_call(make())?; evaluate_routine(inv, &input, &raw, false) };
                let mut all = vec![first];
                all.extend(median_draws(&draw)?);
                let keyed: Vec<(f64, usize)> = all.iter().enumerate().map(|(i, a)| (a.applied.after.base_value, i)).collect();
                let i = deltas::median_review(&keyed)?;
                all.swap_remove(i)
            } else { first };
            let routine = chosen.output.clone();
            let aliases: Vec<(String, String)> = arr(routine.get("sources")).iter().map(|s| (s.str_or("id", "").to_string(), document_id_for(&register_url(s.str_or("url", ""))))).collect();
            let id = |s: &str| aliases.iter().rev().find(|(k, _)| k == s).map(|(_, d)| d.clone()).unwrap_or_else(|| s.to_string());
            let cite_re = crate::regex::Regex::of(r"\[([^\[\]]+)\]", "g");
            let cite = |text: &str| cite_re.replace_with(text, |m| {
                let ids: Vec<String> = m.str(1).split(',').map(|x| x.trim().to_string()).collect();
                if ids.iter().any(|x| aliases.iter().any(|(k, _)| k == x)) { format!("[{}]", ids.iter().map(|x| id(x)).collect::<Vec<_>>().join(", ")) } else { m.whole() }
            });
            let mut retained = phase3::forecast_evidence(&chosen.applied.stored, &arr(prev.get("pathHistory")));
            let underwrite = prev.get("underwriteSourceIds").and_then(Value::as_array).map(|a| strings(a)).unwrap_or_else(|| arr(prev.get("sources")).iter().map(|s| s.str_or("id", "").to_string()).collect());
            for s in underwrite { push_unique(&mut retained, &s); }
            let mut merged: Vec<(String, Value)> = arr(prev.get("sources")).into_iter().filter(|s| retained.iter().any(|r| r == s.str_or("id", ""))).map(|s| (s.str_or("id", "").to_string(), s)).collect();
            let mut set_merged = |k: String, v: Value| match merged.iter_mut().find(|(x, _)| *x == k) { Some(slot) => slot.1 = v, None => merged.push((k, v)) };
            for item in &packet.items { let mut x = item.clone(); if x.get("publishedAt").is_none_or(Value::is_null) { x.set("publishedAt", ""); } set_merged(item.str_or("id", "").to_string(), x); }
            for s in arr(routine.get("sources")) { let nid = id(s.str_or("id", "")); let mut x = s.clone(); x.set("id", nid.as_str()); set_merged(nid, x); }
            let mut base = prev.clone();
            base.set("changed", cite(routine.str_or("changed", "")));
            base.set("why", cite(routine.str_or("why", "")));
            base.set("sources", Value::Array(merged.into_iter().map(|(_, v)| v).collect()));
            base.set("dispositions", Value::Array(arr(routine.get("dispositions")).into_iter().map(|mut d| { let x = id(d.str_or("sourceId", "")); d.set("sourceId", x); d }).collect()));
            base.set("factors", Value::Array(arr(routine.get("factors")).into_iter().map(|mut x| { let s: Vec<Value> = arr(x.get("sources")).iter().map(|v| Value::from(id(v.as_str().unwrap_or("")))).collect(); x.set("sources", Value::Array(s)); x }).collect()));
            base.set("watchRows", Value::Array(arr(routine.get("watchRows")).into_iter().map(|mut r| { let s: Vec<Value> = arr(r.get("sourceIds")).iter().map(|v| Value::from(id(v.as_str().unwrap_or("")))).collect(); r.set("sourceIds", Value::Array(s)); r }).collect()));
            base.set("marketMove", match routine.get("marketMove") { Some(m) if m.truthy() => { let mut x = m.clone(); x.set("sourceIds", Value::Array(arr(m.get("sourceIds")).iter().map(|v| Value::from(id(v.as_str().unwrap_or("")))).collect())); x } other => other.cloned().unwrap_or(Value::Null) });
            next_report = phase3::value_forecast(&base, &chosen.applied.stored, exit_rate, tier, self.quotes.get(symbol).and_then(|q| f(q, "price")), since_v.get("yield10y").filter(|y| !y.is_null()), self.now())?;
            let changed_rows: Vec<fresh::Row> = chosen.applied.applied.iter().filter(|d| d.get("from") != d.get("to"))
                .map(|d| fresh::Row { row: d.str_or("row", "").into(), kind: String::new(), year: f(d, "year"), case: d.str_or("case", "").into(), standing: None, fresh: None }).collect();
            let adr_v = adr.unwrap_or(1.0);
            bridge = phase3::method3_bridge(&standing, &chosen.applied.stored, &changed_rows, exit_rate, tier, adr_v, adr_v)?;
            routine_applied = Some((input, routine));
        } else {
            let listing = stock_analysis_listing(&snapshots_for(inv, symbol), &packet.stock_analysis);
            let first = estimate_fresh(inv, symbol, &packet, tier, listing.as_ref(), &|call| first_call(call), retry_reason)?;
            let listing_now = first.get("report").and_then(|r| r.get("listing")).cloned();
            let mut forecast = first.get("forecast").cloned().unwrap();
            let mut adopted_sources: Vec<Value> = Vec::new();
            if let (Some(standing), Some(prev)) = (standing.clone(), previous.clone()) {
                let adr = prev.get("listing").and_then(|l| f(l, "adrRatio")).unwrap_or(1.0);
                let differences: Vec<Value> = fresh::diff_rows(&standing, &forecast).iter().map(fresh::Row::to_value).collect();
                let fresh_label = if !differences.is_empty() && (inv.coin)() { "A" } else { "B" };
                let lane_name = calls.lock().unwrap().lane;
                let (evidence, reconcile_register) = inv.store.draft(|| {
                    let at = self.now();
                    let ids = register::register_sources(&inv.store.conn(), &self.run_id, &arr(first.get("report").and_then(|r| r.get("sources"))), at);
                    let previous_ids: Vec<String> = arr(prev.get("sources")).iter().map(|s| document_id_for(&register_url(s.str_or("url", "")))).collect();
                    let mut wanted: Vec<String> = packet.items.iter().map(|i| i.str_or("id", "").to_string()).collect();
                    wanted.extend(ids.iter().map(|(_, d)| d.clone()));
                    wanted.extend(previous_ids);
                    let evidence = documents_for(inv, &wanted);
                    if differences.is_empty() || lane_name != "claude" { return (evidence.clone(), evidence); }
                    let urls: Vec<String> = evidence.iter().map(|(_, d)| register_url(d.str_or("url", ""))).collect();
                    let mut missing: Vec<(String, Value)> = Vec::new();
                    for s in arr(prev.get("sources")) { let u = register_url(s.str_or("url", "")); if !urls.contains(&u) && !missing.iter().any(|(k, _)| *k == u) { missing.push((u, s)); } }
                    if missing.is_empty() { return (evidence.clone(), evidence); }
                    let added = register::register_sources(&inv.store.conn(), &self.run_id, &missing.iter().map(|(_, s)| s.clone()).collect::<Vec<_>>(), at);
                    let mut reg = evidence.clone();
                    for (id, mut doc) in documents_for(inv, &added.iter().map(|(_, d)| d.clone()).collect::<Vec<_>>()) {
                        if let Some((_, s)) = missing.iter().find(|(u, _)| Some(u.as_str()) == doc.get("url").and_then(Value::as_str)) { doc.set("url", s.get("url").cloned().unwrap_or_default()); }
                        match reg.iter_mut().find(|(k, _)| *k == id) { Some(slot) => slot.1 = doc, None => reg.push((id, doc)) }
                    }
                    (evidence, reg)
                });
                let mut answers: Vec<Value> = Vec::new();
                if !differences.is_empty() {
                    let (a, b) = if fresh_label == "A" { (forecast.clone(), standing.clone()) } else { (standing.clone(), forecast.clone()) };
                    let reconcile_packet = prompts::build_packet(packet.cutoff_at, evidence.iter().map(|(_, d)| d.clone()).collect(), packet.watches.clone(), self.stock_analysis.get(symbol), packet.exit_rate);
                    let mut claude_packet = reconcile_packet.clone();
                    claude_packet.items = reconcile_register.iter().map(|(_, d)| d.clone()).collect();
                    let raw = later_call(Call { kind: "reconcile", prompt: prompts::reconcile_prompt(symbol, &a, &b, &differences, &reconcile_packet), schema: prompts::reconcile_schema(),
                        packet: Box::new(|| {
                            let p = claude_prompts::reconcile_packet(symbol, &a, &b, &differences, &claude_packet, adr);
                            let Some(r) = retry_reason else { return p };
                            let last = p.text.rfind("\n\n").unwrap_or(p.text.len());
                            let text = format!("{}\n\n<retry>\n{r}\n</retry>{}", &p.text[..last], &p.text[last..]);
                            let urls = claude_prompts::packet_urls(&text);
                            ClaudePacket { text, urls }
                        }),
                        evaluate: Some(Box::new(|raw: &Value| evaluate_reconcile(raw, &differences, &reconcile_register).map(|_| ()))) })?;
                    answers = evaluate_reconcile(&raw, &differences, &reconcile_register)?;
                }
                let register_kind = |id: &str| reconcile_register.iter().find(|(k, _)| k == id).map(|(_, d)| d.str_or("kind", "").to_string());
                let values = fresh::ValueCtx { exit_rate, tier, adr_ratio: adr };
                let reconciled = fresh::apply_reconciliation(&standing, &forecast, &answers, &fresh::ReconciliationCtx { fresh_label, register: &register_kind, values, noise_bands: self.noise_bands.as_ref() });
                let mut adopted: Option<fresh::Adoption> = None;
                if !reconciled.need_more.is_empty() {
                    let draw = || estimate_fresh(inv, symbol, &packet, tier, listing_now.as_ref(), &|call| later_call(call), retry_reason);
                    let mut all = vec![first.clone()];
                    all.extend(median_draws(&draw)?);
                    let median = fresh::median_estimate(&all.iter().map(|e| (f(e, "baseValue").unwrap_or(f64::NAN), e.clone())).collect::<Vec<_>>())?;
                    adopted = Some(fresh::adopt_rows(&reconciled.path, median.get("forecast").unwrap(), &reconciled.need_more, &reconciled.supported, &values));
                    adopted_sources = arr(median.get("report").and_then(|r| r.get("sources")));
                }
                forecast = adopted.as_ref().map(|a| a.path.clone()).unwrap_or(reconciled.path.clone());
                let adopted_changed = adopted.as_ref().map(|a| a.changed.clone()).unwrap_or_default();
                let mut changes = reconciled.changed.clone();
                changes.extend(adopted_changed.iter().cloned());
                phase3::validate_reconciled_forecast(&standing, &forecast, &changes, exit_rate, tier, adr)?;
                let outcome = fresh::fresh_outcome(&[&reconciled.changed, &adopted_changed]);
                result = Some(outcome);
                let mut unique: Vec<fresh::Row> = Vec::new();
                for r in changes { let key = Value::Array(vec![r.row.as_str().into(), r.year.map(Value::from).unwrap_or(Value::Null), r.case.as_str().into()]).to_json();
                    match unique.iter().position(|u| Value::Array(vec![u.row.as_str().into(), u.year.map(Value::from).unwrap_or(Value::Null), u.case.as_str().into()]).to_json() == key) { Some(i) => unique[i] = r, None => unique.push(r) } }
                let listing_ratio = listing_now.as_ref().and_then(|l| f(l, "adrRatio")).unwrap_or(1.0);
                bridge = phase3::method3_bridge(&standing, &forecast, if outcome.0 == "revised" { &unique } else { &[] }, exit_rate, tier, adr, listing_ratio)?;
            }
            let mut fresh_report = report_fresh(&first, listing_now.as_ref());
            if let (Some(_), Some(prev)) = (&standing, &previous) {
                if let Some(v) = fresh_report.get_mut("valuation") { v.set("method", prev.get("valuation").and_then(|x| x.get("method")).cloned().unwrap_or_default()); }
            }
            let actual_end = forecast.get("path").and_then(|p| p.get("actual")).map(|a| a.str_or("fiscalYearEnd", "").to_string()).unwrap_or_default();
            let history_rows: Vec<Value> = arr(fresh_report.get("pathHistory")).into_iter().filter(|r| r.str_or("fiscalYearEnd", "") < actual_end.as_str()).collect();
            fresh_report.set("pathHistory", Value::Array(history_rows.clone()));
            let numeric = phase3::forecast_evidence(&forecast, &history_rows);
            let mut sources: Vec<(String, Value)> = arr(fresh_report.get("sources")).into_iter().map(|s| (s.str_or("id", "").to_string(), s)).collect();
            let mut all_sources = arr(previous.as_ref().and_then(|p| p.get("sources")));
            all_sources.extend(adopted_sources);
            all_sources.extend(arr(fresh_report.get("sources")));
            for s in all_sources {
                let did = document_id_for(&register_url(s.str_or("url", "")));
                if numeric.contains(&did) { let mut x = s.clone(); x.set("id", did.as_str()); match sources.iter_mut().find(|(k, _)| *k == did) { Some(slot) => slot.1 = x, None => sources.push((did, x)) } }
            }
            fresh_report.set("sources", Value::Array(sources.into_iter().map(|(_, v)| v).collect()));
            next_report = phase3::value_forecast(&fresh_report, &forecast, exit_rate, tier, self.quotes.get(symbol).and_then(|q| f(q, "price")), since_v.get("yield10y").filter(|y| !y.is_null()), self.now())?;
        }
        let checked = review::check_dispositions(&next_report, c.previous_accepted.as_ref(), !fresh && since_v.get("flagged").is_some_and(Value::truthy), attempt > MAX_RESEARCH_RETRIES, true)?;
        let reported: Vec<String> = arr(next_report.get("factors")).iter().flat_map(|x| strings(&arr(x.get("agencies")))).collect();
        let slugs = self.checked_agencies(&reported)?;
        if !slugs.unknown.is_empty() {
            let factors: Vec<Value> = arr(next_report.get("factors")).into_iter().map(|mut x| { if let Some(a) = x.get("agencies").and_then(Value::as_array).cloned() { x.set("agencies", Value::Array(a.into_iter().filter(|s| s.as_str().is_some_and(|s| slugs.valid.iter().any(|v| v == s))).collect())); } x }).collect();
            if next_report.get("factors").is_some() { next_report.set("factors", Value::Array(factors)); }
        }
        let at = self.now();
        self.lanes.batch.time_left(false)?;
        let mut gaps = strings(&arr(next_report.get("gaps")));
        for g in checked.0.iter().chain(slugs.gaps.iter()) { push_unique(&mut gaps, g); }
        next_report.set("asOf", js::iso(at));
        next_report.set("watches", Value::Array(rc.watches.clone()));
        next_report.set("sinceReview", since_v.clone());
        next_report.set("dispositions", Value::Array(checked.2.clone()));
        next_report.set("gaps", Value::Array(gaps.into_iter().map(Value::from).collect()));
        let kind = if fresh { "fresh" } else { "routine" };
        let (claude_prov, fallback) = self.lanes.attempt_provenance(&calls.lock().unwrap(), kind, &arr(next_report.get("sources")));
        next_report.set("provenance", review::provenance(ProvenanceInput { attempt: attempt as i64, cutoff_at: rc.cutoff, completed_at: at, method: 3, kind: Some(kind), claude: claude_prov, fallback_reason: fallback.as_deref() }));
        next_report.set("targetStatus", "current");
        next_report.set("acceptedAsOf", js::iso(at));
        next_report = with_previous_values(&next_report, c.previous_accepted.as_ref());
        stamp_factors(&mut next_report, c.accepted_factors.as_ref(), rc.cutoff);
        let earlier_model = if fresh && standing.is_some() { forecast_model(inv, symbol, previous.as_ref(), c.previous_accepted.as_ref()).get("model").cloned().filter(|m| m.truthy()) } else { None };
        let model_break = earlier_model.as_ref().is_some_and(|m| Some(m) != next_report.get("provenance").and_then(|p| p.get("model")));
        self.lanes.batch.time_left(false)?;
        let lane_name = calls.lock().unwrap().lane;
        let previous_cutoff = c.previous_cutoff.as_deref().and_then(js::date_parse);
        let (bridge_parts, bridge_total) = match bridge { Some(b) => (Some(b.parts), Some(b.total)), None => (None, None) };
        inv.store.transaction(|| -> R<()> {
            let applied = match &routine_applied { Some((input, output)) => Some(apply_routine(inv, input, output)?), None => None };
            let ids = register::register_sources(&inv.store.conn(), &self.run_id, &arr(next_report.get("sources")), at);
            let lookup = review_register(inv, symbol, &ids, previous_cutoff);
            let held = inv.store.get(&format!("heldout:{symbol}")).filter(|h| !h.is_null());
            let mut all_attempts = attempts.clone();
            all_attempts.push(obj! {"attempt" => attempt, "outcome" => "ok", "reason" => "", "lane" => lane_name});
            let bridge_now = bridge_parts.clone().map(|parts| review::Bridge { parts, total: bridge_total.unwrap_or(0.0) });
            let (outcome, reason) = match result { Some((o, r)) => (Some(o), Some(r)), None => (None, None) };
            let applied_list: Option<Vec<Value>> = applied.as_ref().map(|a| a.applied.applied.clone());
            let reviewed = review::review_of(ReviewInput { report: &next_report, previous: previous.as_ref(), previous_accepted: c.previous_accepted.as_ref(), accepted: true, run_id: &self.run_id, at,
                cutoff_at: rc.cutoff, held_out: held.as_ref(), attempts: all_attempts, flags: checked.1.clone(),
                phase3: Some(review::Phase3Review { kind, outcome, reason, bridge: bridge_now }), register_item: Some(&lookup), routine_deltas: applied_list.as_deref() })?;
            let mut report = reviewed.report.clone().unwrap_or_else(|| next_report.clone());
            let mut review_value = reviewed.review.clone();
            report.set("review", review_value.clone());
            let accepted = accepted_of(&report, &self.run_id);
            report.set("accepted", accepted);
            write_dispositions(inv, &report, &self.run_id, &review_value);
            write_factor_scores(inv, &self.score_errors, &report, c.accepted_factors.as_ref(), Some(&self.run_id));
            if let Some(a) = applied.as_ref().filter(|a| !a.applied.applied.is_empty()) {
                let recorded: Vec<Value> = a.applied.applied.iter().enumerate().map(|(i, d)| { let mut x = d.clone(); x.set("id", format!("{}:{}", self.run_id, i + 1)); x }).collect();
                review_value.set("deltas", Value::Array(recorded.clone()));
                report.set("review", review_value.clone());
                let mut all = history.clone();
                all.extend(recorded);
                inv.store.set(&format!("deltas:{symbol}"), &Value::Array(all));
            }
            if fresh {
                if standing.is_none() { inv.store.set(&format!("deltas:{symbol}"), &Value::Array(vec![])); }
                let prov = report.get("provenance").cloned().unwrap_or_default();
                let mut m = obj! {"model" => prov.get("model").cloned().unwrap_or_default()};
                put(&mut m, "fallbackReason", prov.get("fallbackReason").cloned());
                inv.store.set(&format!("freshModel:{symbol}"), &m);
                inv.store.set(&format!("lastFresh:{symbol}"), &prov.get("cutoffAt").cloned().unwrap_or_default());
                let mut queue = inv.store.get("freshQueue").and_then(|q| q.as_object().cloned()).unwrap_or_default();
                queue.remove(symbol);
                inv.store.set("freshQueue", &Value::Object(queue));
            }
            let quote = self.quotes.get(symbol).cloned();
            let mut reports = inv.reports();
            reports.insert(symbol, report.clone());
            inv.store.set("reports", &Value::Object(reports));
            archive_review(inv, &report, &self.run_id, quote.as_ref(), model_break.then(|| obj! {"type" => "model"}));
            let mut entry = digest_entry(&report, &since_v, &review_value, quote.as_ref());
            entry.set("attempts", review_value.get("attempts").cloned().unwrap_or_default());
            self.write_digest(entry);
            self.save_quotes(symbol);
            inv.store.set(&format!("heldout:{symbol}"), &reviewed.held_out);
            self.checkpoint_with_done(symbol);
            Ok(())
        })?;
        attempts.push(obj! {"attempt" => attempt, "outcome" => "ok", "reason" => "", "lane" => lane_name});
        self.mark_completed(symbol);
        Ok(())
    }
}

// The unused helpers' imports.
#[allow(unused_imports)]
use holdings as _holdings;
