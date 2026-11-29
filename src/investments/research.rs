//! Investment jobs: a positions refresh, and research runs (twice every US market day) with their checkpoint,
//! catch-up and digest. The research pipeline itself (evidence packets, model calls, validation, reviews) is in
//! `pipeline.rs`.

use std::sync::Arc;

use super::model::{research_window, InvestmentError, R};
use super::{broker, holdings, js, risk, Investments};
use crate::json::Value;
use crate::{obj, util};

pub const CATCHUP_BACKOFF_MS: [i64; 6] = [15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000, 2 * 60 * 60_000, 2 * 60 * 60_000];
pub const SERIES_LIMIT: usize = 260;

/// How research calls are made, and the outside sources a run reads. Tests replace these.
#[derive(Clone)]
pub struct Hooks {
    /// A GPT research call: (prompt, schema, timeout ms) → the JSON it returned.
    pub research: Arc<dyn Fn(&str, &Value, i64) -> R<Value> + Send + Sync>,
    /// Opens the Claude lane's client; None when the lane isn't configured (research then runs on GPT).
    pub claude: Option<Arc<dyn Fn() -> R<Arc<dyn super::claude::Transport>> + Send + Sync>>,
    pub stock_analysis: Arc<dyn Fn(&[String], i64) -> Vec<(String, Value)> + Send + Sync>,
    pub ten_year: Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>,
    pub federal: Arc<dyn Fn(&str) -> Result<Value, String> + Send + Sync>,
    pub fund_holdings: Arc<dyn Fn(i64, Option<&Value>) -> Result<Value, String> + Send + Sync>,
    pub retry_delay_ms: i64,
}

#[derive(Clone)]
pub struct Options { pub hooks: Hooks }

impl Options {
    /// The real sources: `codex` for GPT, the local Claude proxy, Stock Analysis, FRED and the Federal Register through `curl`.
    pub fn from_env() -> Options {
        let base = std::env::var("LEDGER_CLAUDE_BASE_URL").unwrap_or_else(|_| "http://127.0.0.1:8317".into());
        let key_file: std::path::PathBuf = std::env::var_os("LEDGER_CLAUDE_KEY_FILE").map(Into::into).unwrap_or_else(|| util::home().join(".config/cliproxyapi/client-key"));
        Options { hooks: Hooks {
            research: Arc::new(|prompt, schema, timeout| super::prompts::run_public_research(prompt, schema, timeout)),
            claude: Some(Arc::new(move || super::claude::create_client(&base, &key_file))),
            stock_analysis: Arc::new(|symbols, at| super::stockanalysis::load_batch(symbols, at)),
            ten_year: Arc::new(super::since::fetch_fred),
            federal: Arc::new(super::federal::curl_json),
            fund_holdings: Arc::new(holdings::load_spyg_holdings),
            retry_delay_ms: 5_000,
        } }
    }

    /// Injected research for tests: no Claude, no outside sources, no retry delay.
    pub fn with_research(research: Arc<dyn Fn(&str, &Value, i64) -> R<Value> + Send + Sync>) -> Options {
        Options { hooks: Hooks { research, claude: None, stock_analysis: Arc::new(|_, _| Vec::new()),
            ten_year: Arc::new(|_| Err("Yield fetch is disabled for injected research.".into())),
            federal: Arc::new(|_| Err(super::federal::FEDERAL_REGISTER_ERROR.into())),
            fund_holdings: Arc::new(holdings::load_spyg_holdings), retry_delay_ms: 0 } }
    }
}

/// The evidence register's tables (documents, dispositions, watch starts).
pub fn open_register(store: &super::store::Store) {
    let _ = store.conn().execute_batch(r#"
        CREATE TABLE IF NOT EXISTS documents (
          id TEXT PRIMARY KEY NOT NULL, url TEXT UNIQUE NOT NULL, publisher TEXT NOT NULL, title TEXT NOT NULL, publishedAt TEXT,
          publishedPrecision TEXT NOT NULL, kind TEXT NOT NULL, origin TEXT NOT NULL, firstSeenRun TEXT NOT NULL, firstSeenAt TEXT NOT NULL, agencies TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dispositions (
          documentId TEXT NOT NULL REFERENCES documents(id), symbol TEXT NOT NULL, runId TEXT NOT NULL, disposition TEXT NOT NULL, "case" TEXT,
          target TEXT NOT NULL, before REAL, after REAL, effectPerShare REAL NOT NULL, late INTEGER NOT NULL, lateDays INTEGER, note TEXT NOT NULL, at TEXT NOT NULL,
          PRIMARY KEY (documentId, symbol, runId)
        );
        CREATE INDEX IF NOT EXISTS dispositions_at ON dispositions(at);
        CREATE TABLE IF NOT EXISTS watch_starts (symbol TEXT NOT NULL, watchId TEXT NOT NULL, since TEXT NOT NULL, PRIMARY KEY (symbol, watchId));
        CREATE TABLE IF NOT EXISTS register_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    "#);
}

/// A report as a point in its security's series.
pub fn point(r: &Value, run: &str, quote: Option<&Value>) -> Value {
    let mut p = obj! {"run" => run, "asOf" => r.get("asOf").cloned().unwrap_or_default(), "status" => r.get("status").cloned().unwrap_or_default()};
    for k in ["bearTarget", "baseTarget", "bullTarget"] { if let Some(v) = r.get(k) { p.set(k, v.clone()); } }
    let valuation = r.get("valuation").cloned().unwrap_or_default();
    if let Some(m) = valuation.get("method") { p.set("method", m.clone()); }
    if let Some(b) = valuation.get("base").filter(|b| !b.is_null()) {
        if let Some(x) = b.get("metric2030") { p.set("metric2030", x.clone()); }
        if let Some(x) = b.get("multiple") { p.set("multiple", x.clone()); }
    }
    for k in ["changed", "why"] { if let Some(v) = r.get(k) { p.set(k, v.clone()); } }
    if let Some(q) = quote { p.set("price", q.get("price").cloned().unwrap_or_default()); p.set("quoteAt", q.get("quoteAt").cloned().unwrap_or_default()); }
    if let Some(l) = r.get("listing").filter(|l| l.truthy()) { p.set("listing", l.clone()); }
    if let Some(review) = r.get("review").filter(|x| x.truthy()) {
        for (k, from) in [("outcome", "outcome"), ("reason", "reason"), ("lateDays", "lateDays")] { if let Some(v) = review.get(from) { p.set(k, v.clone()); } }
        p.set("itemCount", review.get("items").and_then(Value::as_array).map(Vec::len).unwrap_or(0));
        if let Some(v) = review.get("kind") { p.set("kind", v.clone()); }
        for k in ["entryBasis", "entryValue", "previousTarget", "targetChangePct", "previousEntryValue", "entryChangePct"] { if let Some(v) = r.get(k) { p.set(k, v.clone()); } }
        let case = |n: &str| valuation.get(n).cloned().unwrap_or(Value::Null);
        p.set("cases", obj! {"bear" => case("bear"), "base" => case("base"), "bull" => case("bull")});
        for k in ["weights", "weightedValue", "provenance"] { if let Some(v) = r.get(k) { p.set(k, v.clone()); } }
        p.set("break", Value::Null);
    }
    p
}

/// Runs from before the series were kept are read into them once, oldest first.
pub fn build_series(inv: &Investments) {
    let store = &inv.store;
    if store.get("seriesBuilt").and_then(|v| v.as_f64()) == Some(1.0) { return; }
    let index: Vec<String> = store.get("historyIndex").and_then(|h| h.as_array().cloned()).unwrap_or_default().iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
    for id in index.iter().rev() {
        let reports = store.get(&format!("history:{id}")).and_then(|r| r.get("reports").and_then(Value::as_array).cloned()).unwrap_or_default();
        for r in reports {
            let symbol = r.str_or("symbol", "").to_string();
            let key = format!("series:{symbol}");
            let mut series = store.get(&key).and_then(|s| s.as_array().cloned()).unwrap_or_default();
            if series.iter().any(|x| x.str_or("run", "") == id) { continue; }
            series.insert(0, point(&r, id, None));
            series.truncate(SERIES_LIMIT);
            store.set(&key, &Value::Array(series));
        }
    }
    store.set("seriesBuilt", &1.into());
}

/// Starts a job in the background: `positions`, or `research` for a slot (`resume` continues its checkpoint).
pub fn start(inv: &Arc<Investments>, kind: &str, week: Option<String>, resume: bool) -> R<Value> {
    let busy = inv.idle()?;
    if !inv.broker.connected() { return Err(InvestmentError::new("Connect Robinhood before starting a portfolio or research refresh.", 409)); }
    std::mem::forget(busy);
    let started = (inv.now)();
    let mut job = obj! {"id" => (inv.ids)(), "kind" => kind, "status" => "running", "startedAt" => js::iso(started), "progress" => "Reading the Agentic account…", "errors" => Value::Array(Vec::new())};
    if let Some(w) = &week { job.set("week", w.as_str()); }
    let checkpoint = match &week {
        Some(w) => match super::pipeline::checkpoint_for(inv, &job, w, resume) {
            Ok(cp) => Some(cp),
            Err(e) => { super::release(inv); return Err(e); }
        },
        None => { inv.store.set("job", &job); None }
    };
    let me = inv.clone();
    let returned = job.clone();
    let kind_owned = kind.to_string();
    std::thread::spawn(move || {
        if kind_owned == "research" { super::pipeline::run_research(&me, job, started, checkpoint, resume); }
        else { run_job(&me, job, started); }
        super::release(&me);
    });
    Ok(returned)
}

/// A positions refresh: the portfolio, SPYG holdings, allocation and risk.
fn run_job(inv: &Arc<Investments>, mut job: Value, _started: i64) {
    let kind = job.str_or("kind", "").to_string();
    let mut errors: Vec<String> = Vec::new();
    let set_progress = |job: &mut Value, text: &str| { job.set("progress", text); inv.store.set("job", job); };
    let prior = inv.portfolio();
    let current = inv.broker.session(|b| broker::read_portfolio(b));
    let mut portfolio = None;
    match current {
        Ok((mut p, _account)) => {
            inv.store.set("portfolio", &p);
            inv.notify_portfolio(&p);
            if p.get("positions").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x.str_or("symbol", "") == "SPYG")) {
                set_progress(&mut job, "Reading State Street SPYG holdings…");
                match holdings::load_spyg_holdings((inv.now)(), prior.as_ref().and_then(|x| x.get("spygHoldings"))) {
                    Ok(h) => p.set("spygHoldings", h),
                    Err(_) => errors.push("SPYG holdings could not be loaded. Its allocation remains explicitly unmapped.".into()),
                }
            }
            set_progress(&mut job, "Reading sector allocation and weekly market risk…");
            let enriched = inv.broker.session(|b| { risk::enrich_portfolio(b, &mut p, (inv.now)()); Ok(()) });
            match enriched {
                Ok(()) => inv.store.set("portfolio", &p),
                Err(_) => errors.push("Allocation and risk enrichment could not finish. Positions remain available; refresh to retry.".into()),
            }
            portfolio = Some(p);
        }
        Err(e) => {
            if kind == "positions" {
                job.set("status", "failed");
                job.set("progress", if e.status == 0 { "Investment refresh failed. Previous data is preserved.".to_string() } else { e.message.clone() });
            } else {
                errors.push("The portfolio could not be read; research used the last saved positions.".into());
            }
        }
    }
    let _ = portfolio;
    if job.str_or("status", "") == "running" {
        job.set("status", if errors.is_empty() { "done" } else { "partial" });
        job.set("progress", if errors.is_empty() { "Positions refreshed." } else { "Finished with source gaps; automatic catch-up is scheduled for missing securities." });
    }
    let mut all: Vec<Value> = job.get("errors").and_then(Value::as_array).cloned().unwrap_or_default();
    all.extend(errors.into_iter().map(Value::from));
    job.set("errors", Value::Array(all));
    job.set("finishedAt", js::iso((inv.now)()));
    inv.store.set("job", &job);
    let _ = research_window;
}

/// Starts the Method 3 cut-over (see `cutover.rs`).
pub fn cutover(inv: &Arc<Investments>, dry: bool) -> R<Value> { super::cutover::start(inv, dry) }
