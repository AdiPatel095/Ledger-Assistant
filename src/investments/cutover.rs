//! The Method 3 cut-over: three fresh estimates per covered company (on a day the market is closed), saved as
//! they arrive so a stopped cut-over resumes; then the median of each becomes its Method 3 value at once.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::batch::Batch;
use super::lane::{self, State};
use super::model::{trading_day, InvestmentError, Kind, R};
use super::pipeline::{self as p, AttemptCalls, Call, JobState, Lanes, MAX_RESEARCH_RETRIES, RESEARCH_WINDOW_MS};
use super::prompts::{self, Packet};
use super::register::{self, document_id_for, register_url};
use super::review::{self, ProvenanceInput, ReviewInput};
use super::{js, method3, phase3, since, watches, Investments};
use crate::json::{Map, Value};
use crate::obj;

const CUTOVER_MAX_QUOTA_WAIT_MS: i64 = 6 * 60 * 60_000;
const CUTOVER_ESTIMATE_MAX_AGE_MS: i64 = 72 * 60 * 60_000;
pub const CUTOVER_EXPIRY_NOTE: &str = "The cut-over's saved estimates were more than three days old and were discarded.";

fn arr(v: Option<&Value>) -> Vec<Value> { v.and_then(Value::as_array).cloned().unwrap_or_default() }
fn f(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn strings(v: &[Value]) -> Vec<String> { v.iter().filter_map(|x| x.as_str().map(str::to_string)).collect() }

fn expired(setup: &Value, at: i64) -> bool {
    setup.get("companies").and_then(Value::as_object).is_some_and(|m| m.iter().any(|(_, c)| !arr(c.get("estimates")).is_empty()
        && at - c.get("packet").and_then(|p| f(p, "cutoffAt")).unwrap_or(0.0) as i64 > CUTOVER_ESTIMATE_MAX_AGE_MS))
}

fn expired_error() -> InvestmentError { InvestmentError::of(Kind::CutoverExpired, "The cut-over's saved estimates expired.", 409) }

struct Draw { symbol: String, done: bool, retryable: bool, attempts_used: usize, reason: String, lean: bool }

fn make_draws(setup: &Value, symbol: &str) -> Vec<Draw> {
    let have = arr(setup.get("companies").and_then(|c| c.get(symbol)).and_then(|c| c.get("estimates"))).len();
    (0..3usize.saturating_sub(have)).map(|_| Draw { symbol: symbol.into(), done: false, retryable: true, attempts_used: 0, reason: "The cut-over ran out of time.".into(), lean: false }).collect()
}

pub fn start(inv: &Arc<Investments>, dry: bool) -> R<Value> {
    let busy = inv.idle()?;
    let previous_job = inv.store.get("job").filter(|j| !j.is_null());
    if previous_job.as_ref().is_some_and(|j| j.str_or("status", "") == "running") { return Err(InvestmentError::new("An investment request is already running. Wait for it to finish.", 409)); }
    if dry { return Err(InvestmentError::bad("The Method 3 cut-over requires a live request.")); }
    let method = inv.store.get("method").unwrap_or_else(|| obj! {"current" => 1});
    if method.get("current").and_then(Value::as_i64) != Some(2) { return Err(InvestmentError::new("The Method 3 cut-over requires Method 2.", 409)); }
    let started = (inv.now)();
    if trading_day(&js::eastern_day(started)) { return Err(InvestmentError::new("Start the Method 3 cut-over on a day the market is closed.", 409)); }
    let portfolio = inv.portfolio();
    let watched = strings(&arr(inv.settings().get("watchlist")));
    let mut tracked: Vec<String> = Vec::new();
    for s in arr(portfolio.as_ref().and_then(|p| p.get("positions"))).iter().filter(|x| !matches!(x.str_or("kind", ""), "etf" | "crypto")).map(|x| x.str_or("symbol", "").to_string()).chain(watched.iter().cloned()) {
        if s != "SPYG" && s != "BTC" && !tracked.contains(&s) { tracked.push(s); }
    }
    let before = inv.reports();
    let mut candidates = strings(&arr(inv.store.get("researchCandidates").as_ref()));
    candidates.extend(strings(&arr(inv.store.get("runCheckpoint").as_ref().and_then(|c| c.get("candidates")))));
    let mut companies: Vec<String> = if portfolio.is_some() || !watched.is_empty() { tracked } else {
        before.iter().filter(|(_, r)| !candidates.iter().any(|c| c == r.str_or("symbol", "")) && r.str_or("kind", "") == "stock"
            && (r.str_or("status", "") == "covered" || r.get("accepted").is_some_and(Value::truthy))).map(|(_, r)| r.str_or("symbol", "").to_string()).collect()
    };
    companies.sort();
    if companies.is_empty() { return Err(InvestmentError::new("The cut-over needs covered companies with accepted Method 2 values.", 409)); }
    let missing: Vec<String> = companies.iter().filter(|s| before.get(s).is_none_or(|r| r.str_or("kind", "") != "stock" || r.get("baseTarget").is_none() || r.get("weightedValue").is_none()
        || (r.str_or("status", "") != "covered" && !r.get("accepted").is_some_and(Value::truthy)))).cloned().collect();
    if !missing.is_empty() { return Err(InvestmentError::new(format!("The cut-over needs accepted Method 2 values for {}.", missing.join(", ")), 409)); }
    let yield10y = since::yield_now(&inv.store.get("yield10y").unwrap_or_else(|| obj! {"points" => Value::Array(vec![]), "failures" => 0}), started);
    let mut pending = inv.store.get("method3Cutover").filter(|v| !v.is_null());
    let mut note = String::new();
    if let Some(saved) = &pending {
        let first_cutoff = saved.get("companies").and_then(Value::as_object).map(|m| m.iter().filter_map(|(_, c)| c.get("packet").and_then(|p| f(p, "cutoffAt"))).fold(f64::INFINITY, f64::min)).unwrap_or(f64::INFINITY);
        let last_finished = inv.store.get("lastMethod2ResearchFinishedAt").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        let after = |s: &str| js::date_parse(s).is_some_and(|t| t as f64 > first_cutoff);
        let research_finished = after(&last_finished)
            || previous_job.as_ref().is_some_and(|j| j.get("week").is_some_and(Value::truthy) && after(j.str_or("finishedAt", "")))
            || (last_finished.is_empty() && strings(&arr(inv.store.get("historyIndex").as_ref())).iter().any(|id| inv.store.get(&format!("history:{id}"))
                .is_some_and(|r| r.str_or("kind", "") == "research" && r.get("attempts").is_none() && after(r.str_or("asOf", "")))));
        let is_expired = expired(saved, started);
        if research_finished || is_expired {
            note = if is_expired { format!(" {CUTOVER_EXPIRY_NOTE}") } else { " Discarded saved estimates because a Method 2 research run finished after the first evidence packet.".into() };
            pending = None;
        } else { note = " Reused saved cut-over progress.".into(); }
    }
    if pending.is_none() && yield10y.is_none() { return Err(InvestmentError::new("The cut-over needs a stored 91-day yield average.", 409)); }
    let mut setup = pending.unwrap_or_else(|| { let y = yield10y.clone().unwrap(); obj! {"exitRatePct" => method3::rates_step(None, f(&y, "average91dPct").unwrap_or(f64::NAN)), "yieldDate" => y.get("latestDate").cloned().unwrap_or_default(), "companies" => Value::obj()} });
    let id = (inv.ids)();
    let started_at = js::iso(started);
    let job = obj! {"id" => id.as_str(), "kind" => "research", "status" => "running", "startedAt" => started_at.as_str(), "progress" => format!("Preparing Method 3 estimates…{note}"), "errors" => Value::Array(vec![])};
    inv.store.transaction(|| -> R<()> {
        let exit_rate = f(&setup, "exitRatePct");
        for symbol in &companies {
            if setup.get("companies").and_then(|c| c.get(symbol)).is_some() { continue; }
            let report = before.get(symbol).cloned().unwrap_or_default();
            let series = p::series_for(inv, symbol);
            let accepted = report.get("accepted").filter(|a| a.truthy()).cloned();
            let earlier = match accepted.as_ref().and_then(|a| a.get("watchState").filter(|w| w.truthy()).cloned()) {
                Some(w) => Some(w),
                None => if accepted.is_some() && report.str_or("targetStatus", "") == "standing" { inv.store.get(&format!("archive:{symbol}:{}", accepted.as_ref().unwrap().str_or("runId", ""))).filter(|v| !v.is_null()) } else { Some(report.clone()) },
            };
            let earlier = earlier.map(|mut e| { e.set("factors", accepted.as_ref().and_then(|a| a.get("factors").filter(|x| !x.is_null()).cloned()).or_else(|| report.get("factors").cloned()).unwrap_or(Value::Null)); e });
            let cutoff = report.get("provenance").and_then(|x| x.get("cutoffAt")).and_then(Value::as_str).map(str::to_string)
                .or_else(|| series.first().and_then(|s| s.get("asOf")).and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| report.str_or("asOf", "").to_string());
            let list = watches::build_watches(earlier.as_ref(), Some(&cutoff), started);
            register::note_watches(&inv.store.conn(), symbol, &list, started);
            let (items, _) = register::items_for(&inv.store.conn(), symbol, &list);
            let snapshots = p::snapshots_for(inv, symbol);
            let mut days: Vec<(String, Value)> = snapshots.as_object().map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
            days.sort_by(|a, b| b.0.cmp(&a.0));
            let snapshot = days.into_iter().next().map(|(_, v)| v);
            let tier = method3::tier_of(symbol).unwrap_or_else(|| method3::tier_for_new(portfolio.as_ref().and_then(|p| arr(p.get("positions")).into_iter().find(|x| x.str_or("symbol", "") == symbol)).and_then(|x| x.get("profile").and_then(|pr| pr.get("industry")).and_then(Value::as_str).map(str::to_string)).as_deref()));
            let packet = prompts::build_packet(started, items, list, snapshot.as_ref(), exit_rate);
            if let Some(c) = setup.get_mut("companies") { c.set(symbol.as_str(), obj! {"packet" => packet.to_value(), "tier" => tier, "estimates" => Value::Array(vec![])}); }
        }
        inv.store.set("method3Cutover", &setup);
        inv.store.set("job", &job);
        Ok(())
    })?;
    std::mem::forget(busy);
    let me = inv.clone();
    let returned = job.clone();
    std::thread::spawn(move || {
        run(&me, job, setup, companies, before, started, yield10y, note);
        super::release(&me);
    });
    Ok(returned)
}

#[allow(clippy::too_many_arguments)]
fn run(inv: &Arc<Investments>, job: Value, setup: Value, companies: Vec<String>, before: Map, started: i64, yield10y: Option<Value>, note: String) {
    let id = job.str_or("id", "").to_string();
    let started_at = job.str_or("startedAt", "").to_string();
    let hooks = inv.research.hooks.clone();
    let lane_arc = Arc::new(Mutex::new(p::new_lane(inv, &id, &started_at, "cutover")));
    let uses_claude = lane::lane_of("fresh", &lane_arc.lock().unwrap().settings, hooks.claude.is_some()) == "claude";
    let deadline = if uses_claude { i64::MAX } else { started + RESEARCH_WINDOW_MS };
    let total = companies.len() * 3;
    let setup = Arc::new(Mutex::new(setup));
    let saved_count = { let setup = setup.clone(); let companies = companies.clone(); move || { let s = setup.lock().unwrap(); companies.iter().map(|c| arr(s.get("companies").and_then(|x| x.get(c)).and_then(|x| x.get("estimates"))).len()).sum::<usize>() } };
    let job_state = Arc::new(Mutex::new(JobState::new(job)));
    let regular = Arc::new(Mutex::new(job_state.lock().unwrap().value.str_or("progress", "").to_string()));
    let quota_wait: Arc<Mutex<Option<i64>>> = Arc::new(Mutex::new(None));
    let show_quota_wait = {
        let (job_state, regular, quota_wait, store, saved_count) = (job_state.clone(), regular.clone(), quota_wait.clone(), inv.store.clone(), saved_count.clone());
        Arc::new(move |until: Option<i64>| {
            *quota_wait.lock().unwrap() = until;
            let mut j = job_state.lock().unwrap();
            let text = match until { None => regular.lock().unwrap().clone(), Some(u) => format!("Cut-over: {} of {total} estimates saved. Waiting for Claude quota until {}…", saved_count(), lane::eastern_time(u)) };
            j.value.set("progress", text);
            store.set("job", &j.value);
        })
    };
    let check_expiry = { let setup = setup.clone(); let now = inv.now.clone(); Arc::new(move || -> R<()> { if expired(&setup.lock().unwrap(), now()) { Err(expired_error()) } else { Ok(()) } }) };
    let batch = Batch::new(deadline, inv.now.clone(), uses_claude.then(|| lane_arc.clone()), Some(show_quota_wait.clone()), Some(check_expiry.clone()));
    let lanes = Lanes { inv, batch: batch.clone(), lane: lane_arc.clone(), deadline };
    let attempts: Mutex<HashMap<String, Vec<Value>>> = Mutex::new(HashMap::new());
    let failures: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
    let score_errors = Mutex::new(Vec::new());
    let push = |list: &Mutex<Vec<(String, String)>>, s: &str, r: String| { let mut l = list.lock().unwrap(); match l.iter_mut().find(|(k, _)| k == s) { Some(x) => x.1 = r, None => l.push((s.into(), r)) } };
    let finish_partial = |at: i64, pause: Option<String>, is_expired: bool| -> R<()> {
        let mut j = job_state.lock().unwrap();
        if let Some(pz) = &pause { j.push_error(pz.clone()); }
        let mut list = failures.lock().unwrap().clone();
        list.sort_by(|a, b| a.0.cmp(&b.0));
        let mut changes = Vec::new();
        for (symbol, reason) in &list {
            let have = arr(setup.lock().unwrap().get("companies").and_then(|c| c.get(symbol)).and_then(|c| c.get("estimates"))).len();
            if pause.is_none() { j.push_error(format!("{symbol}: {reason} ({have} of 3 estimates accepted.)")); }
            let b = before.get(symbol).cloned().unwrap_or_default();
            let mut c = obj! {"symbol" => symbol.as_str(), "outcome" => "failed", "kind" => "fresh", "changed" => "", "why" => "", "failureReason" => reason.as_str(),
                "attempts" => Value::Array(attempts.lock().unwrap().get(symbol).cloned().unwrap_or_default())};
            if let Some(v) = b.get("baseTarget") { c.set("baseTarget", v.clone()); }
            if let Some(v) = b.get("acceptedAsOf") { c.set("acceptedAsOf", v.clone()); }
            changes.push(c);
        }
        let mut attempts_map = Map::new();
        for (k, v) in attempts.lock().unwrap().iter() { attempts_map.insert(k.clone(), Value::Array(v.clone())); }
        let run = obj! {"id" => id.as_str(), "kind" => "research", "startedAt" => started_at.as_str(), "asOf" => js::iso(at), "changes" => Value::Array(changes),
            "errors" => j.value.get("errors").cloned().unwrap_or_default(), "attempts" => Value::Object(attempts_map)};
        drop(j);
        inv.store.transaction(|| -> Result<(), String> {
            if is_expired { inv.store.delete("method3Cutover"); }
            p::write_history(inv, &run);
            p::write_run_usage(inv, &lane_arc);
            p::write_run_score(inv, &score_errors, at, &|| run.clone());
            p::write_quarter_scores(inv, &score_errors, at, &companies, None, &[]);
            Ok(())
        }).map_err(InvestmentError::bad)?;
        let mut j = job_state.lock().unwrap();
        j.value.set("status", "partial");
        j.value.set("progress", format!("{}{note}", if is_expired { "Method 2 remains active." } else { "Method 2 remains active. Completed estimates are saved for the next cut-over." }));
        Ok(())
    };
    let outcome: R<()> = (|| {
        let mut draws: Vec<Draw> = { let s = setup.lock().unwrap(); companies.iter().flat_map(|c| make_draws(&s, c)).collect() };
        let start_order: Mutex<HashMap<String, usize>> = Mutex::new(HashMap::new());
        let declines: Mutex<Vec<(String, InvestmentError)>> = Mutex::new(Vec::new());
        let declined = |symbol: &str| setup.lock().unwrap().get("companies").and_then(|c| c.get(symbol)).and_then(|c| c.get("declined")).is_some_and(Value::truthy);
        if uses_claude && draws.iter().any(|d| !declined(&d.symbol)) { lanes.start_claude()?; }
        let mut pass = 0usize;
        while uses_claude || pass <= MAX_RESEARCH_RETRIES {
            let wave: Vec<usize> = draws.iter().enumerate().filter(|(_, d)| !d.done && d.retryable).map(|(i, _)| i).collect();
            let mut resumed = false;
            loop {
                let (reason, reset_at) = { let l = lane_arc.lock().unwrap(); (l.close_reason.clone(), l.reset_at) };
                let Some(reason) = reason else { break };
                if reason == "quota" && reset_at.is_some_and(|r| r - (inv.now)() <= CUTOVER_MAX_QUOTA_WAIT_MS && !trading_day(&js::eastern_day(r))) {
                    let r = reset_at.unwrap();
                    show_quota_wait(Some(r));
                    batch.wait_to_retry((r + 60_000 - (inv.now)()).max(0))?;
                    check_expiry()?;
                    show_quota_wait(None);
                    lane_arc.lock().unwrap().reset_for_reopen();
                    lanes.start_claude()?;
                    lane_arc.lock().unwrap().note_reopened();
                    check_expiry()?;
                    resumed = true;
                } else {
                    let why = if reason == "unavailable" { "Claude was unavailable".to_string() } else { match reset_at { None => "Claude quota is out".into(), Some(r) => format!("Claude quota is out until about {}", lane::eastern_time(r)) } };
                    let pause = format!("The cut-over paused: {why}. {} of {total} estimates are saved. Start it again to continue.", saved_count());
                    for d in draws.iter().filter(|d| !d.done) { push(&failures, &d.symbol, if d.retryable { format!("{why}.") } else { d.reason.clone() }); }
                    return finish_partial((inv.now)(), Some(pause), false);
                }
            }
            if wave.is_empty() { break; }
            let retry = if uses_claude { wave.iter().map(|i| draws[*i].attempts_used).max().unwrap_or(0) } else { pass };
            if !resumed && retry > 0 && !batch.wait_to_retry(hooks.retry_delay_ms * retry as i64)? { break; }
            if !resumed && retry > 0 && hooks.retry_delay_ms > 0 { check_expiry()?; }
            let mut wave_symbols: Vec<String> = Vec::new();
            for i in &wave { if !wave_symbols.contains(&draws[*i].symbol) { wave_symbols.push(draws[*i].symbol.clone()); } }
            batch.begin_pass(wave_symbols.len());
            let active: Mutex<Vec<(String, usize)>> = Mutex::new(Vec::new());
            let label = if retry > 0 { format!("retrying ({retry}/{MAX_RESEARCH_RETRIES})") } else { "researching".into() };
            let update_progress = || {
                let a = active.lock().unwrap().clone();
                if !a.is_empty() {
                    let s = setup.lock().unwrap();
                    let complete = companies.iter().filter(|c| arr(s.get("companies").and_then(|x| x.get(*c)).and_then(|x| x.get("estimates"))).len() == 3).count();
                    drop(s);
                    let names = if a.len() > 4 { format!("{} companies", a.len()) } else { a.iter().map(|(s, _)| s.clone()).collect::<Vec<_>>().join(", ") };
                    *regular.lock().unwrap() = format!("Reviewed {complete} of {} · {label} {names}…{note}", companies.len());
                }
                let waiting = *quota_wait.lock().unwrap();
                if waiting.is_some() { show_quota_wait(waiting); }
                else if !a.is_empty() { let mut j = job_state.lock().unwrap(); j.value.set("progress", regular.lock().unwrap().clone()); inv.store.set("job", &j.value); }
            };
            let draw_cells: Vec<Mutex<Draw>> = draws.drain(..).map(Mutex::new).collect();
            let commit_lock = Mutex::new(());
            let results: Vec<R<()>> = std::thread::scope(|s| {
                let handles: Vec<_> = wave.iter().map(|i| {
                    let cell = &draw_cells[*i];
                    let (setup, attempts, declines, start_order, active, update_progress, lanes, lane_arc, check_expiry, commit_lock) = (&setup, &attempts, &declines, &start_order, &active, &update_progress, &lanes, &lane_arc, &check_expiry, &commit_lock);
                    s.spawn(move || -> R<()> {
                        let symbol = cell.lock().unwrap().symbol.clone();
                        let (packet, tier, is_declined) = {
                            let st = setup.lock().unwrap();
                            let c = st.get("companies").and_then(|x| x.get(&symbol)).cloned().unwrap_or_default();
                            (Packet::of(c.get("packet").unwrap_or(&Value::Null)), c.get("tier").and_then(Value::as_i64).unwrap_or(2), c.get("declined").is_some_and(Value::truthy))
                        };
                        let calls = AttemptCalls::new(if uses_claude && !is_declined { "claude" } else { "gpt" }, is_declined.then(|| "declined".to_string()));
                        let order = Mutex::new(0usize);
                        let mark_active = || {
                            let mut so = start_order.lock().unwrap();
                            let n = so.get(&symbol).copied().unwrap_or(0) + 1;
                            so.insert(symbol.clone(), n);
                            drop(so);
                            *order.lock().unwrap() = n;
                            { let mut a = active.lock().unwrap(); match a.iter_mut().find(|(k, _)| *k == symbol) { Some(x) => x.1 += 1, None => a.push((symbol.clone(), 1)) } }
                            update_progress();
                        };
                        let lane_name = calls.lock().unwrap().lane;
                        let next_attempt = || if uses_claude { attempts.lock().unwrap().get(&symbol).map(Vec::len).unwrap_or(0) + 1 } else { *order.lock().unwrap() };
                        let record = |outcome: &str, reason: &str| {
                            let attempt = next_attempt();
                            cell.lock().unwrap().attempts_used += 1;
                            let mut a = attempts.lock().unwrap();
                            let list = a.entry(symbol.clone()).or_default();
                            while list.len() < attempt { list.push(Value::Null); }
                            list[attempt - 1] = obj! {"attempt" => attempt, "outcome" => outcome, "reason" => reason, "lane" => lane_name};
                        };
                        let (attempts_used, reason, lean) = { let d = cell.lock().unwrap(); (d.attempts_used, d.reason.clone(), d.lean) };
                        let retrying = if uses_claude { attempts_used > 0 } else { retry > 0 };
                        let check_decline = || -> R<()> { if let Some((_, e)) = declines.lock().unwrap().iter().find(|(k, _)| *k == symbol) { return Err(e.clone()); } Ok(()) };
                        let call = |c: Call| -> R<Value> {
                            if lane_name == "gpt" { return lanes.batch.call(retrying, |timeout| { mark_active(); lanes.call_gpt(&c, timeout) }); }
                            lanes.route(&c, &calls, &mark_active, retrying, lean, Some(&check_decline))
                        };
                        let listing = p::stock_analysis_listing(&p::snapshots_for(inv, &symbol), &packet.stock_analysis);
                        // From an estimate's arrival to its saving, nothing else runs (one await-free section in the original).
                        let mut commit: Option<std::sync::MutexGuard<'_, ()>> = None;
                        let attempt_result = (|| -> R<Option<(Value, Value)>> {
                            let estimate = p::estimate_fresh(inv, &symbol, &packet, tier, listing.as_ref(), &call, retrying.then_some(reason.as_str()));
                            commit = Some(commit_lock.lock().unwrap_or_else(|e| e.into_inner()));
                            let estimate = estimate?;
                            let declined_now = setup.lock().unwrap().get("companies").and_then(|c| c.get(&symbol)).and_then(|c| c.get("declined")).is_some_and(Value::truthy);
                            if lane_name == "claude" && declined_now { return Ok(None); }
                            let (claude_prov, fallback) = lanes.attempt_provenance(&calls.lock().unwrap(), "fresh", &arr(estimate.get("report").and_then(|r| r.get("sources"))));
                            let model = review::provenance(ProvenanceInput { attempt: next_attempt() as i64, cutoff_at: packet.cutoff_at, completed_at: (inv.now)(), method: 3, kind: Some("fresh"), claude: claude_prov, fallback_reason: fallback.as_deref() });
                            lanes.batch.time_left(false)?;
                            Ok(Some((estimate, model)))
                        })();
                        let finish = || {
                            if *order.lock().unwrap() > 0 {
                                let mut a = active.lock().unwrap();
                                if let Some(i) = a.iter().position(|(k, _)| *k == symbol) { if a[i].1 <= 1 { a.remove(i); } else { a[i].1 -= 1; } }
                                drop(a);
                                update_progress();
                            }
                        };
                        let started_order = *order.lock().unwrap();
                        let _commit = commit;
                        match attempt_result {
                            Ok(None) => { finish(); Ok(()) }
                            Ok(Some((estimate, model))) => {
                                record("ok", "");
                                let mut st = setup.lock().unwrap();
                                if let Some(c) = st.get_mut("companies").and_then(|c| c.get_mut(&symbol)) {
                                    let mut list = arr(c.get("estimates"));
                                    // Saved in start order (median ties keep it).
                                    let later = list.iter().position(|e| f(e, "order").unwrap_or(0.0) as usize > started_order);
                                    let entry = obj! {"estimate" => estimate, "provenance" => model, "order" => started_order};
                                    match later { Some(i) => list.insert(i, entry), None => list.push(entry) }
                                    c.set("estimates", Value::Array(list));
                                }
                                inv.store.set("method3Cutover", &saved_setup(&st));
                                drop(st);
                                cell.lock().unwrap().done = true;
                                finish();
                                Ok(())
                            }
                            Err(error) => {
                                finish();
                                if error.kind == Kind::CutoverExpired { return Err(error); }
                                if error.lane_closed().is_some() || error.retry_skipped() { return Ok(()); }
                                if lane_name == "claude" {
                                    if error.claude_failure() == Some("rate") || declines.lock().unwrap().iter().any(|(k, e)| *k == symbol && e.message == error.message && e.kind == error.kind) { return Ok(()); }
                                    if error.claude_failure() == Some("declined") {
                                        if started_order > 0 { record("error", &error.message); }
                                        let mut st = setup.lock().unwrap();
                                        let already = st.get("companies").and_then(|c| c.get(&symbol)).and_then(|c| c.get("declined")).is_some_and(Value::truthy);
                                        if !already {
                                            if let Some(c) = st.get_mut("companies").and_then(|c| c.get_mut(&symbol)) { c.set("declined", true); c.set("estimates", Value::Array(vec![])); }
                                            declines.lock().unwrap().push((symbol.clone(), error.clone()));
                                            inv.store.set("method3Cutover", &saved_setup(&st));
                                        }
                                        return Ok(());
                                    }
                                }
                                let why = p::failure_reason(&error);
                                if started_order > 0 {
                                    record(if error.validation { "rejected" } else { "error" }, &why);
                                    if error.validation && error.kind != Kind::Rejection {
                                        let model = if lane_name == "claude" { lane_arc.lock().unwrap().settings.claude_model.clone() } else { prompts::research_model() };
                                        lane_arc.lock().unwrap().record_failed_attempt(&model);
                                    }
                                }
                                let mut d = cell.lock().unwrap();
                                d.reason = why;
                                d.retryable = d.attempts_used <= MAX_RESEARCH_RETRIES && error.retryable();
                                d.lean = matches!(error.claude_failure(), Some("cutoff") | Some("context") | Some("timeout"));
                                let _ = check_expiry;
                                Ok(())
                            }
                        }
                    })
                }).collect();
                handles.into_iter().map(|h| h.join().unwrap_or_else(|_| Err(InvestmentError::new("A cut-over thread failed.", 500)))).collect()
            });
            draws = draw_cells.into_iter().map(|c| c.into_inner().unwrap()).collect();
            for r in results { r?; }
            let declined_now: Vec<String> = declines.lock().unwrap().drain(..).map(|(s, _)| s).collect();
            if !declined_now.is_empty() {
                let st = setup.lock().unwrap().clone();
                draws.retain(|d| !declined_now.contains(&d.symbol));
                for s in &declined_now { draws.extend(make_draws(&st, s)); }
            }
            pass += 1;
            let _ = State::Open;
        }
        for d in draws.iter().filter(|d| !d.done) { push(&failures, &d.symbol, d.reason.clone()); }
        let at = (inv.now)();
        if !failures.lock().unwrap().is_empty() { return finish_partial(at, None, false); }
        if expired(&setup.lock().unwrap(), at) { return Err(expired_error()); }
        finish(inv, &setup.lock().unwrap(), &companies, &id, &started_at, started, at, yield10y.as_ref(), &attempts, &score_errors, &lane_arc)?;
        let mut j = job_state.lock().unwrap();
        j.value.set("status", "done");
        j.value.set("progress", format!("Method 3 is active for every covered company.{note}"));
        Ok(())
    })();
    if let Err(mut error) = outcome {
        let mut handled = false;
        if error.kind == Kind::CutoverExpired {
            match finish_partial((inv.now)(), Some(format!("{CUTOVER_EXPIRY_NOTE} Start it again.")), true) { Ok(()) => handled = true, Err(e) => error = e }
        }
        if !handled {
            let mut j = job_state.lock().unwrap();
            j.value.set("status", "failed");
            j.value.set("progress", format!("The Method 3 cut-over could not finish. Method 2 values are preserved.{note}"));
            j.push_error(if uses_claude { "The Method 3 cut-over could not finish.".to_string() } else { format!("{}: {}", if error.validation { "ResearchValidationError" } else if error.is_execution() { "ResearchExecutionError" } else { "InvestmentError" }, error.message) });
            drop(j);
            p::write_aborted_run(inv, &lane_arc, &score_errors, (inv.now)());
        }
    }
    batch.close();
    let mut j = job_state.lock().unwrap();
    j.value.set("finishedAt", js::iso((inv.now)()));
    for e in score_errors.lock().unwrap().drain(..) { j.push_error(e); }
    inv.store.set("job", &j.value);
}

/// The saved progress without the in-memory start order of each estimate.
fn saved_setup(setup: &Value) -> Value {
    let mut out = setup.clone();
    if let Some(companies) = out.get_mut("companies").and_then(Value::as_object_mut) {
        for (_, c) in companies.0.iter_mut() {
            let list: Vec<Value> = arr(c.get("estimates")).into_iter().map(|mut e| { if let Some(m) = e.as_object_mut() { m.remove("order"); } e }).collect();
            c.set("estimates", Value::Array(list));
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn finish(inv: &Arc<Investments>, setup: &Value, companies: &[String], id: &str, started_at: &str, started: i64, at: i64, yield10y: Option<&Value>,
    attempts: &Mutex<HashMap<String, Vec<Value>>>, score_errors: &Mutex<Vec<String>>, lane_arc: &Mutex<lane::Lane>) -> R<()> {
    let as_of = js::iso(at);
    let mut attempts_map = Map::new();
    for (k, v) in attempts.lock().unwrap().iter() { attempts_map.insert(k.clone(), Value::Array(v.clone())); }
    let exit_rate = f(setup, "exitRatePct").unwrap_or(f64::NAN);
    inv.store.transaction(|| -> R<()> {
        let mut saved = inv.reports();
        let quotes = inv.store.get("quotes").and_then(|q| q.as_object().cloned()).unwrap_or_default();
        let bench_series = p::series_for(inv, "SPYG");
        let mut queue = inv.store.get("freshQueue").and_then(|q| q.as_object().cloned()).unwrap_or_default();
        let mut queue_changed = false;
        let mut samples: Vec<(i64, f64, Vec<(Value, f64, f64)>)> = Vec::new();
        let mut changes = Vec::new();
        for symbol in companies {
            let previous = saved.get(symbol).cloned().unwrap_or_default();
            let company = setup.get("companies").and_then(|c| c.get(symbol)).cloned().unwrap_or_default();
            let packet = Packet::of(company.get("packet").unwrap_or(&Value::Null));
            let tier = company.get("tier").and_then(Value::as_i64).unwrap_or(2);
            let snapshots = p::snapshots_for(inv, symbol);
            let listing = p::stock_analysis_listing(&snapshots, &packet.stock_analysis);
            let adr = listing.as_ref().and_then(|l| f(l, "adrRatio")).unwrap_or(1.0);
            let mut valued: Vec<(Value, Value, f64, f64)> = Vec::new();
            for e in arr(company.get("estimates")) {
                let estimate = e.get("estimate").cloned().unwrap_or_default();
                let provenance = e.get("provenance").cloned().unwrap_or_default();
                let forecast = estimate.get("forecast").cloned().unwrap_or_default();
                if estimate.get("report").and_then(|r| r.get("listing")).and_then(|l| f(l, "adrRatio")).unwrap_or(1.0) == adr {
                    let (b, w) = (f(&estimate, "baseValue").unwrap_or(f64::NAN), f(&estimate, "weightedValue").unwrap_or(f64::NAN));
                    valued.push((estimate, provenance, b, w));
                } else {
                    let v = phase3::forecast_values(&forecast, exit_rate, tier, adr)?;
                    valued.push((estimate, provenance, v.values[1], v.weighted));
                }
            }
            let chosen = super::fresh::median_estimate(&valued.iter().map(|(e, pv, _, w)| (*w, (e.clone(), pv.clone()))).collect::<Vec<_>>())?;
            let (estimate, model) = chosen;
            samples.push((tier, adr, valued.iter().map(|(e, _, b, w)| (e.get("forecast").cloned().unwrap_or_default(), *b, *w)).collect()));
            let quote = quotes.get(symbol).cloned();
            let valuation = previous.get("valuation").cloned().unwrap_or_default();
            let since_v = since::since_review(since::SinceInput { at, quote: quote.as_ref(), bench_quote: quotes.get("SPYG"), series: &p::series_for(inv, symbol), bench_series: &bench_series,
                entry_value: f(&previous, "entryValue"), base_value: f(&previous, "baseTarget"), method: valuation.str_or("method", ""), base: valuation.get("base").filter(|b| !b.is_null()),
                adr_ratio: 1.0, snapshots: &snapshots, snapshot: None, yield10y: yield10y.cloned().unwrap_or(Value::Null) });
            let mut fresh = p::report_fresh(&estimate, listing.as_ref());
            match &listing { Some(l) => fresh.set("listing", l.clone()), None => { if let Some(m) = fresh.as_object_mut() { m.remove("listing"); } } }
            let numeric = phase3::forecast_evidence(estimate.get("forecast").unwrap_or(&Value::Null), &arr(fresh.get("pathHistory")));
            let mut sources: Vec<(String, Value)> = arr(fresh.get("sources")).into_iter().map(|s| (s.str_or("id", "").to_string(), s)).collect();
            for s in arr(fresh.get("sources")) {
                let did = document_id_for(&register_url(s.str_or("url", "")));
                if numeric.contains(&did) { let mut x = s.clone(); x.set("id", did.as_str()); match sources.iter_mut().find(|(k, _)| *k == did) { Some(slot) => slot.1 = x, None => sources.push((did, x)) } }
            }
            fresh.set("asOf", as_of.as_str());
            fresh.set("acceptedAsOf", as_of.as_str());
            fresh.set("targetStatus", "current");
            fresh.set("provenance", model.clone());
            fresh.set("watches", Value::Array(packet.watches.clone()));
            fresh.set("sinceReview", since_v.clone());
            fresh.set("sources", Value::Array(sources.into_iter().map(|(_, v)| v).collect()));
            let valued_report = phase3::value_forecast(&fresh, estimate.get("forecast").unwrap_or(&Value::Null), exit_rate, tier, quote.as_ref().and_then(|q| f(q, "price")), yield10y, at)?;
            let mut report = p::with_previous_values(&valued_report, Some(&previous));
            let previous_factors = previous.get("accepted").and_then(|a| a.get("factors")).filter(|x| !x.is_null()).cloned().or_else(|| previous.get("factors").cloned());
            p::stamp_factors(&mut report, previous_factors.as_ref(), packet.cutoff_at);
            p::write_factor_scores(inv, score_errors, &report, previous_factors.as_ref(), None);
            let ids = register::register_sources(&inv.store.conn(), id, &arr(report.get("sources")), at);
            let previous_cutoff = previous.get("provenance").and_then(|x| x.get("cutoffAt")).and_then(Value::as_str).or_else(|| previous.get("asOf").and_then(Value::as_str)).and_then(js::date_parse);
            let lookup = p::review_register(inv, symbol, &ids, previous_cutoff);
            let result = review::review_of(ReviewInput { report: &report, previous: Some(&previous), previous_accepted: previous.get("accepted").filter(|a| a.truthy()), accepted: true, run_id: id, at, cutoff_at: at,
                held_out: None, attempts: attempts.lock().unwrap().get(symbol).cloned().unwrap_or_default(), flags: vec![],
                phase3: Some(review::Phase3Review { kind: "fresh", outcome: Some("methodBreak"), reason: None, bridge: None }), register_item: Some(&lookup), routine_deltas: None })?;
            report.set("review", result.review.clone());
            report.set("accepted", p::accepted_of(&report, id));
            saved.insert(symbol.clone(), report.clone());
            p::write_dispositions(inv, &report, id, &result.review);
            let previous_model = previous.get("provenance").and_then(|x| x.get("model")).and_then(Value::as_str).map(str::to_string);
            let mut marker = obj! {"type" => "method", "from" => 2, "to" => 3, "oldValues" => p::values_at(&previous, at)};
            if let Some(pm) = previous_model.filter(|pm| !pm.is_empty() && Some(pm.as_str()) != model.get("model").and_then(Value::as_str)) {
                marker.set("model", obj! {"from" => pm, "to" => model.get("model").cloned().unwrap_or_default()});
            }
            p::archive_review(inv, &report, id, quote.as_ref(), Some(marker));
            changes.push(p::digest_entry(&report, &since_v, &result.review, quote.as_ref()));
            inv.store.set(&format!("heldout:{symbol}"), &result.held_out);
            inv.store.set(&format!("lastFresh:{symbol}"), &model.get("cutoffAt").cloned().unwrap_or_default());
            let mut fm = obj! {"model" => model.get("model").cloned().unwrap_or_default()};
            if let Some(r) = model.get("fallbackReason") { fm.set("fallbackReason", r.clone()); }
            inv.store.set(&format!("freshModel:{symbol}"), &fm);
            if queue.get(symbol).is_some_and(|q| q.str_or("reason", "") == "modelBreak") { queue.remove(symbol); queue_changed = true; }
        }
        if queue_changed { inv.store.set("freshQueue", &Value::Object(queue)); }
        inv.store.set("reports", &Value::Object(saved.clone()));
        inv.store.set("method", &obj! {"current" => 3, "since" => id, "exitRatePct" => exit_rate});
        inv.store.set("lastRatesYield", &setup.get("yieldDate").cloned().unwrap_or_default());
        let bands = phase3::cutover_noise_bands(&samples, exit_rate)?;
        inv.store.set("method3NoiseBands", &bands);
        inv.store.delete("method3Cutover");
        let run = obj! {"id" => id, "kind" => "methodBreak", "startedAt" => started_at, "asOf" => as_of.as_str(), "changes" => Value::Array(changes), "errors" => Value::Array(vec![]),
            "attempts" => Value::Object(attempts_map.clone()), "noiseBands" => bands, "lateRate" => register::late_rate(&inv.store.conn(), started, at + 1).map(Value::from).unwrap_or(Value::Null)};
        p::write_history(inv, &run);
        p::write_run_usage(inv, lane_arc);
        p::write_run_score(inv, score_errors, at, &|| run.clone());
        p::write_quarter_scores(inv, score_errors, at, companies, Some(&saved), &[]);
        Ok(())
    })
}
