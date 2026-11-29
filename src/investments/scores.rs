//! How research scores itself: each run's outcomes and revisions, each closed quarter's reported figures against
//! Ledger's and the consensus estimates, and each resolved factor's probability (Brier score).

use super::register::eastern_day_of;
use super::store::Store;
use super::js;
use crate::json::{Map, Value};
use crate::obj;

const RUNS: &str = "scores:runs";
const QUARTERS: &str = "scores:quarters";
const FACTORS: &str = "scores:factors";
const RUN_LIMIT: usize = 260;

fn map(store: &Store, key: &str) -> Map { store.get(key).and_then(|v| v.as_object().cloned()).unwrap_or_default() }

pub fn record_run_score(store: &Store, run: &Value, late_rate: Option<f64>) {
    let mut outcomes = Map::new();
    let (mut up, mut down) = (0, 0);
    for c in run.get("changes").and_then(Value::as_array).cloned().unwrap_or_default() {
        let outcome = c.str_or("outcome", "").to_string();
        let n = outcomes.get(&outcome).and_then(Value::as_f64).unwrap_or(0.0);
        outcomes.insert(outcome.clone(), n + 1.0);
        let Some(change) = c.get("entryChangePct").and_then(Value::as_f64) else { continue };
        if outcome != "revised" { continue; }
        if change > 0.0 { up += 1; }
        if change < 0.0 { down += 1; }
    }
    let mut runs = map(store, RUNS);
    let id = run.str_or("id", "").to_string();
    runs.remove(&id);
    runs.insert(id.clone(), obj! {"runId" => id.as_str(), "asOf" => run.get("asOf").cloned().unwrap_or_default(), "kind" => run.get("kind").cloned().unwrap_or_default(),
        "outcomes" => Value::Object(outcomes), "revisions" => obj! {"up" => up, "down" => down}, "lateRate" => late_rate.map(Value::from).unwrap_or(Value::Null)});
    let mut all: Vec<Value> = runs.0.into_iter().map(|(_, v)| v).collect();
    all.reverse();
    all.sort_by(|a, b| b.str_or("asOf", "").cmp(a.str_or("asOf", "")));
    all.truncate(RUN_LIMIT);
    all.reverse();
    let mut out = Map::new();
    for s in all { out.insert(s.str_or("runId", "").to_string(), s); }
    store.set(RUNS, &Value::Object(out));
}

fn terminal(f: Option<&Value>) -> bool { f.is_some_and(|f| matches!(f.str_or("status", ""), "resolved" | "expired")) }
fn valid_probability(v: Option<&Value>) -> Option<f64> { v.and_then(Value::as_f64).filter(|p| (0.0..=100.0).contains(p)) }

pub fn record_factor_scores(store: &Store, symbol: &str, factors: Option<&Value>, previous: Option<&Value>, earlier: &mut dyn Iterator<Item = Value>) {
    let factors = factors.and_then(Value::as_array).cloned().unwrap_or_default();
    let closed: Vec<Value> = factors.into_iter().filter(|f| f.get("id").is_some_and(Value::truthy) && terminal(Some(f)) && f.get("resolvedOn").is_some_and(Value::truthy)).collect();
    if closed.is_empty() { return; }
    let mut scores = map(store, FACTORS);
    let key = |id: &Value| Value::Array(vec![symbol.into(), id.clone()]).to_json();
    let mut prior: Vec<(Value, Value)> = previous.and_then(Value::as_array).cloned().unwrap_or_default().into_iter().map(|f| (f.get("id").cloned().unwrap_or_default(), f)).collect();
    let prior_of = |prior: &[(Value, Value)], id: &Value| prior.iter().rev().find(|(k, _)| k == id).map(|(_, f)| f.clone());
    let unscored: Vec<Value> = closed.into_iter().filter(|f| { let id = f.get("id").cloned().unwrap_or_default(); !scores.contains_key(&key(&id)) && !terminal(prior_of(&prior, &id).as_ref()) }).collect();
    let mut missing: Vec<Value> = unscored.iter().filter(|f| valid_probability(prior_of(&prior, f.get("id").unwrap()).as_ref().and_then(|p| p.get("probabilityPct"))).is_none())
        .map(|f| f.get("id").cloned().unwrap()).collect();
    missing.dedup();
    if !missing.is_empty() {
        for report in &mut *earlier {
            for f in report.get("factors").and_then(Value::as_array).cloned().unwrap_or_default() {
                let id = f.get("id").cloned().unwrap_or_default();
                if let Some(i) = missing.iter().position(|m| *m == id) {
                    if terminal(Some(&f)) || valid_probability(f.get("probabilityPct")).is_some() {
                        match prior.iter_mut().find(|(k, _)| *k == id) { Some(slot) => slot.1 = f.clone(), None => prior.push((id.clone(), f.clone())) }
                        missing.remove(i);
                    }
                }
            }
            if missing.is_empty() { break; }
        }
    }
    let mut changed = false;
    for f in unscored {
        let id = f.get("id").cloned().unwrap();
        let p = prior_of(&prior, &id);
        if terminal(p.as_ref()) { continue; }
        let Some(probability) = valid_probability(p.as_ref().and_then(|p| p.get("probabilityPct"))) else { continue };
        let k = key(&id);
        if scores.contains_key(&k) { continue; }
        let outcome = if f.str_or("status", "") == "resolved" { 1.0 } else { 0.0 };
        scores.insert(k, obj! {"symbol" => symbol, "factorId" => id, "probabilityPct" => probability, "outcome" => outcome,
            "brier" => (probability / 100.0 - outcome).powi(2), "resolvedOn" => f.get("resolvedOn").cloned().unwrap()});
        changed = true;
    }
    if changed { store.set(FACTORS, &Value::Object(scores)); }
}

/// `/(?<!\d)\d{4}(?!\d)/`: the first standalone four-digit run.
fn fiscal_year(label: &str) -> Option<String> {
    let b: Vec<char> = label.chars().collect();
    for i in 0..b.len() {
        if i + 4 <= b.len() && b[i..i + 4].iter().all(char::is_ascii_digit) && (i == 0 || !b[i - 1].is_ascii_digit()) && b.get(i + 4).is_none_or(|c| !c.is_ascii_digit()) {
            return Some(b[i..i + 4].iter().collect());
        }
    }
    None
}

fn num(v: Option<&Value>) -> Option<f64> { v.and_then(Value::as_f64).filter(|n| n.is_finite()) }
fn opt(v: Option<f64>) -> Value { v.map(Value::from).unwrap_or(Value::Null) }

fn error_pct(estimate: Option<f64>, actual: Option<f64>) -> Option<f64> {
    let (e, a) = (estimate?, actual.filter(|a| *a != 0.0)?);
    Some((e - a) / a.abs() * 100.0).filter(|x| x.is_finite())
}

struct Quarter { quarter: String, start: String, end: String }

fn closed_quarter(at: i64) -> Quarter {
    let day = js::eastern_day(at);
    let year: i64 = day[..4].parse().unwrap_or(1970);
    let index = (day[5..7].parse::<i64>().unwrap_or(1) - 1) / 3;
    let first = |y: i64, month0: i64| { let (yy, m) = (y + month0.div_euclid(12), month0.rem_euclid(12) + 1); format!("{yy:04}-{m:02}-01") };
    let end = first(year, index * 3);
    let start = first(year, (index - 1) * 3);
    Quarter { quarter: format!("{}-Q{}", &start[..4], if index == 0 { 4 } else { index }), start, end }
}

struct Period { fiscal_year: String, day: String, path: Option<Value>, snapshot: Option<Value>, currency: Option<String> }

fn reported_period(report: Option<&Value>, snapshots: &Value, q: &Quarter) -> Option<Period> {
    let mut periods: Vec<Period> = Vec::new();
    let path = report.and_then(|r| r.get("path")).and_then(|p| p.get("actual")).filter(|a| a.truthy()).cloned();
    if let (Some(r), Some(actual)) = (report, &path) {
        if let Some(year) = fiscal_year(actual.str_or("fiscalYearEnd", "")) {
            let ids: Vec<Value> = actual.get("sourceIds").and_then(Value::as_array).cloned().unwrap_or_default();
            let fye = actual.str_or("fiscalYearEnd", "");
            let mut days: Vec<String> = r.get("sources").and_then(Value::as_array).cloned().unwrap_or_default().iter()
                .filter(|s| s.get("id").is_some_and(|id| ids.contains(id)) && matches!(s.str_or("kind", ""), "filing" | "ir") && js::date_parse(s.str_or("publishedAt", "")).is_some())
                .map(|s| eastern_day_of(s.str_or("publishedAt", ""))).filter(|d| d.as_str() >= fye).collect();
            days.sort();
            if let Some(day) = days.into_iter().next() { if day < q.end { periods.push(Period { fiscal_year: year, day, path: Some(actual.clone()), snapshot: None, currency: None }); } }
        }
    }
    let mut forecasts: Vec<String> = Vec::new();
    let mut days: Vec<String> = snapshots.as_object().map(|m| m.keys().filter(|d| d.as_str() < q.end.as_str()).cloned().collect()).unwrap_or_default();
    days.sort();
    let mut observed: Vec<String> = Vec::new();
    for day in days {
        let snap = snapshots.get(&day).cloned().unwrap_or_default();
        let currency = snap.get("financialCurrency").and_then(Value::as_str).map(str::to_string);
        for row in snap.get("estimates").and_then(|e| e.get("annualTable")).and_then(Value::as_array).cloned().unwrap_or_default() {
            let Some(year) = fiscal_year(row.str_or("fiscalYear", "")) else { continue };
            if row.get("isForecast").is_some_and(Value::truthy) { if !forecasts.contains(&year) { forecasts.push(year); } }
            else if !observed.contains(&year) {
                observed.push(year.clone());
                let known = periods.iter().position(|p| p.fiscal_year == year);
                if known.is_some() || forecasts.contains(&year) {
                    let had_forecast = forecasts.contains(&year);
                    let (kday, kpath) = known.map(|i| (Some(periods[i].day.clone()), periods[i].path.clone())).unwrap_or((None, None));
                    let use_known = kday.as_ref().is_some_and(|k| *k < day || !had_forecast);
                    let p = Period { fiscal_year: year.clone(), day: if use_known { kday.unwrap() } else { day.clone() }, path: kpath, snapshot: Some(row.clone()), currency: currency.clone() };
                    match known { Some(i) => periods[i] = p, None => periods.push(p) }
                }
            }
        }
    }
    let mut kept: Vec<Period> = periods.into_iter().filter(|p| p.day >= q.start).collect();
    kept.sort_by(|a, b| b.day.cmp(&a.day).then_with(|| b.fiscal_year.cmp(&a.fiscal_year)));
    kept.into_iter().next()
}

fn score_quarter(symbol: &str, quarter: &str, period: Option<&Period>, baseline: Option<&Value>, snapshots: &Value) -> Value {
    let fy = period.map(|p| p.fiscal_year.clone());
    let baseline_row = baseline.and_then(|b| b.get("forecastPath")).and_then(|f| f.get("years")).and_then(Value::as_array)
        .and_then(|years| years.iter().find(|r| !r.get("reported").is_some_and(Value::truthy) && fiscal_year(r.str_or("fiscalYearEnd", "")) == fy).cloned());
    let same_day = baseline.and_then(|b| snapshots.get(&eastern_day_of(b.str_or("asOf", "")))).cloned();
    let estimate = same_day.as_ref().and_then(|s| s.get("estimates")).and_then(|e| e.get("annualTable")).and_then(Value::as_array)
        .and_then(|rows| rows.iter().find(|r| r.get("isForecast").is_some_and(Value::truthy) && fiscal_year(r.str_or("fiscalYear", "")) == fy).cloned());
    let path = period.and_then(|p| p.path.as_ref());
    let snapshot = period.and_then(|p| p.snapshot.as_ref());
    let path_revenue = num(path.and_then(|p| p.get("revenue")));
    let path_income = num(path.and_then(|p| p.get("netIncome")));
    let reported = (path_revenue.or(num(snapshot.and_then(|s| s.get("revenue")))), path_income.or(num(snapshot.and_then(|s| s.get("netIncome")))), num(snapshot.and_then(|s| s.get("eps"))));
    let ledger = (num(baseline_row.as_ref().and_then(|r| r.get("revenue"))), num(baseline_row.as_ref().and_then(|r| r.get("netIncome"))));
    let consensus = (num(estimate.as_ref().and_then(|r| r.get("revenue"))), num(estimate.as_ref().and_then(|r| r.get("eps"))));
    let consensus_currency = same_day.as_ref().and_then(|s| s.get("financialCurrency")).and_then(Value::as_str).unwrap_or("USD").to_string();
    let earnings_currency = period.and_then(|p| p.currency.clone()).unwrap_or_else(|| "USD".into());
    let revenue_currency = if path_revenue.is_none() { earnings_currency.clone() } else { "USD".into() };
    let income_currency = if path_income.is_none() { earnings_currency.clone() } else { "USD".into() };
    obj! {"quarter" => quarter, "symbol" => symbol, "fiscalYear" => fy.as_ref().and_then(|y| y.parse::<f64>().ok()).map(Value::from).unwrap_or(Value::Null),
        "reported" => obj! {"revenue" => opt(reported.0), "netIncome" => opt(reported.1), "eps" => opt(reported.2)},
        "ledger" => obj! {"revenue" => opt(ledger.0), "netIncome" => opt(ledger.1)},
        "consensus" => obj! {"revenue" => opt(consensus.0), "eps" => opt(consensus.1)},
        "errorPct" => obj! {
            "ledger" => obj! {"revenue" => opt(error_pct(ledger.0, if revenue_currency == "USD" { reported.0 } else { None })),
                "netIncome" => opt(error_pct(ledger.1, if income_currency == "USD" { reported.1 } else { None }))},
            "consensus" => obj! {"revenue" => opt(error_pct(consensus.0, if consensus_currency == revenue_currency { reported.0 } else { None })),
                "eps" => opt(error_pct(consensus.1, if earnings_currency == consensus_currency { reported.2 } else { None }))}}}
}

/// Scores the last closed quarter for each company. `accepted(symbol, before_day)` is its accepted report then.
pub fn record_quarter_scores(store: &Store, at: i64, symbols: &[String], accepted: &dyn Fn(&str, Option<&str>) -> Option<Value>, context_errors: &[String]) {
    let q = closed_quarter(at);
    let mut scores = map(store, QUARTERS);
    let mut changed = false;
    for symbol in symbols {
        let key = format!("{}:{symbol}", q.quarter);
        let mut score = None;
        if !context_errors.contains(symbol) {
            let snapshots = store.get(&format!("snapshots:{symbol}")).unwrap_or_else(Value::obj);
            if let Some(actual) = reported_period(accepted(symbol, None).as_ref(), &snapshots, &q) {
                score = Some(score_quarter(symbol, &q.quarter, Some(&actual), accepted(symbol, Some(&actual.day)).as_ref(), &snapshots));
            }
        }
        if score.is_none() && scores.contains_key(&key) { continue; }
        let score = score.unwrap_or_else(|| score_quarter(symbol, &q.quarter, None, None, &Value::obj()));
        if scores.get(&key).map(Value::to_json) != Some(score.to_json()) { scores.insert(key, score); changed = true; }
    }
    if changed { store.set(QUARTERS, &Value::Object(scores)); }
}
