//! Method 3 forecasts as stored with reports: reading them back, valuing them, the reported-year marks, and the
//! day's total return and value today.

use super::js::date_parse;
use super::method3::{self, TimedDividend};
use super::model::{InvestmentError, R, TARGET_END, YEAR_MS};
use crate::json::Value;
use crate::obj;

pub const CASE_NAMES: [&str; 3] = ["bear", "base", "bull"];

/// The stored forecast of a report (`{path, cases}`), when it has one.
pub fn stored_forecast(report: Option<&Value>) -> Option<Value> {
    let report = report?;
    let path = report.get("path")?.clone();
    let method = report.get("valuation").map(|v| v.str_or("method", "")).unwrap_or("");
    if method == "unavailable" { return None; }
    let scenario = |name: &str| -> Value {
        let row = report.get("valuation").and_then(|v| v.get(name)).cloned().unwrap_or_default();
        let mut shared = obj! {"probabilityPct" => row.get("probabilityPct").cloned().unwrap_or_default(), "definingEvent" => row.get("definingEvent").cloned().unwrap_or_default()};
        if let Some(o) = row.get("overrides") { shared.set("overrides", o.clone()); }
        if row.str_or("kind", "") == "floor" {
            shared.set("kind", "floor");
            shared.set("residual", row.get("residual").cloned().unwrap_or_default());
            shared.set("residualSourceId", row.get("residualSourceId").cloned().unwrap_or_default());
        } else {
            shared.set("kind", "operating");
            shared.set("method", method);
            shared.set("exit", row.get("exit").cloned().unwrap_or_default());
        }
        shared
    };
    Some(obj! {"path" => path, "cases" => obj! {"bear" => scenario("bear"), "base" => scenario("base"), "bull" => scenario("bull")}})
}

/// The three cases as valuation inputs (the bull case carries the base's exit for its bounds).
pub fn forecast_inputs(forecast: &Value) -> [Value; 3] {
    let path = forecast.get("path").cloned().unwrap_or_default();
    let cases = forecast.get("cases").cloned().unwrap_or_default();
    let with_path = |name: &str| { let mut c = cases.get(name).cloned().unwrap_or_default(); c.set("path", path.clone()); c };
    let bear = with_path("bear");
    let base = with_path("base");
    let mut bull = with_path("bull");
    if bull.str_or("kind", "") == "operating" {
        if base.str_or("kind", "") == "operating" { bull.set("bullBase", base.get("exit").cloned().unwrap_or_default()); }
    }
    [bear, base, bull]
}

pub struct Values { pub inputs: [Value; 3], pub cases: [method3::CaseValue; 3], pub values: [f64; 3], pub weights: [f64; 3], pub weighted: f64 }

pub fn forecast_values(forecast: &Value, exit_rate: f64, tier: i64, adr_ratio: f64) -> R<Values> {
    let inputs = forecast_inputs(forecast);
    let cases = [
        method3::case_value_m3(&inputs[0], exit_rate, tier, true, adr_ratio)?,
        method3::case_value_m3(&inputs[1], exit_rate, tier, true, adr_ratio)?,
        method3::case_value_m3(&inputs[2], exit_rate, tier, true, adr_ratio)?,
    ];
    let values = [cases[0].value, cases[1].value, cases[2].value];
    let weights = [0, 1, 2].map(|i| inputs[i].get("probabilityPct").and_then(Value::as_f64).unwrap_or(f64::NAN));
    if cases.iter().any(|c| ![c.value, c.metric2030, c.net_debt2030, c.diluted_shares2030].iter().all(|x| x.is_finite())
        || c.multiple.is_some_and(|m| !m.is_finite() || m <= 0.0 || c.value <= 0.0)) {
        return Err(InvestmentError::validation("Every case needs a valid FY2030 value."));
    }
    let weighted = values.iter().zip(weights).fold(0.0, |sum, (v, w)| sum + v * (w / 100.0));
    Ok(Values { inputs, cases, values, weights, weighted })
}

/// The rolled path with each year marked reported (the first, the latest actual year) or not.
pub fn with_reported(rolled: &Value) -> Value {
    let years: Vec<Value> = rolled.get("years").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().enumerate()
        .map(|(i, mut y)| { y.set("reported", i == 0); y }).collect();
    obj! {"kind" => rolled.get("kind").cloned().unwrap_or_default(), "years" => Value::Array(years)}
}

/// The day's total return to the weighted value and the value today, from the forecast's dividends.
pub fn daily_valuation(report: &Value, price: Option<f64>, yield10y: Option<&Value>, at: i64) -> Value {
    let (Some(fp), Some(tier), Some(weighted)) = (report.get("forecastPath"), report.get("tier").and_then(Value::as_f64), report.get("weightedValue").and_then(Value::as_f64)) else { return Value::obj() };
    let adr = report.get("listing").and_then(|l| l.get("adrRatio")).and_then(Value::as_f64).unwrap_or(1.0);
    let years = (TARGET_END - at) as f64 / YEAR_MS;
    let path_years = fp.get("years").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut dividends = Vec::new();
    for (i, row) in path_years.iter().enumerate().skip(1) {
        let prev_end = date_parse(path_years[i - 1].str_or("fiscalYearEnd", "")).map(|x| x as f64).unwrap_or(f64::NAN);
        let end = date_parse(row.str_or("fiscalYearEnd", "")).map(|x| x as f64).unwrap_or(f64::NAN);
        let midpoint = prev_end + (end - prev_end) / 2.0;
        if midpoint > at as f64 {
            let per = row.get("dividends").and_then(Value::as_f64).unwrap_or(f64::NAN) / row.get("dilutedShares").and_then(Value::as_f64).unwrap_or(f64::NAN) * adr;
            dividends.push(TimedDividend { per_share: per, years: (midpoint - at as f64) / YEAR_MS });
        }
    }
    let total = match price { Some(p) if years > 0.0 => method3::total_return(p, &dividends, weighted, years), _ => None };
    let today = match yield10y.and_then(|y| y.get("latestPct")).and_then(Value::as_f64) {
        Some(latest) if years > 0.0 => Some(method3::value_today(&dividends, weighted, years, latest, tier as i64)),
        _ => None,
    };
    obj! {"totalReturn" => total, "valueToday" => today}
}

// ---- Reconciled forecasts: checks, values written into a report, canonical evidence IDs, the bridge, noise bands.

pub fn sorted_values(values: &[Option<f64>]) -> Vec<f64> {
    let mut v: Vec<f64> = values.iter().flatten().copied().filter(|x| x.is_finite()).collect();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v
}

pub fn median(sorted: &[f64]) -> Option<f64> {
    if sorted.is_empty() { return None; }
    let mid = sorted.len() / 2;
    Some(if sorted.len() % 2 == 1 { sorted[mid] } else { (sorted[mid - 1] + sorted[mid]) / 2.0 })
}

pub fn spread(values: &[Option<f64>]) -> Option<f64> {
    let sorted = sorted_values(values);
    let center = median(&sorted)?;
    (sorted.len() >= 2 && center != 0.0).then(|| (sorted[sorted.len() - 1] - sorted[0]) / center)
}

pub fn validate_reconciled_forecast(standing: &Value, forecast: &Value, rows: &[super::fresh::Row], exit_rate: f64, tier: i64, adr_ratio: f64) -> R<()> {
    let cases = forecast.get("cases").cloned().unwrap_or_default();
    if super::validate::scenario_weights(&cases).is_none() {
        return Err(InvestmentError::validation("Scenario probabilities must be steps of 5, at least 5 each, sum to 100, with the base the most likely."));
    }
    for r in rows {
        let before = standing.get("cases").and_then(|c| c.get(&r.case)).cloned().unwrap_or_default();
        let after = cases.get(&r.case).cloned().unwrap_or_default();
        let gl = |c: &Value| c.get("exit").and_then(|e| e.get("gL")).and_then(Value::as_f64);
        if r.row == "gL" && before.str_or("kind", "") == "operating" && after.str_or("kind", "") == "operating" && gl(&before) != gl(&after) && gl(&after).is_some_and(|g| g > exit_rate) {
            return Err(InvestmentError::validation("Long-run growth must be between zero and the exit rate."));
        }
    }
    for name in CASE_NAMES {
        let c = cases.get(name).cloned().unwrap_or_default();
        if c.str_or("kind", "") == "floor" {
            let residual = c.get("residual").and_then(Value::as_f64).unwrap_or(f64::NAN);
            if !residual.is_finite() || residual < 0.0 || (residual > 0.0 && !c.get("residualSourceId").is_some_and(Value::truthy)) {
                return Err(InvestmentError::validation("A floor case needs a nonnegative residual and a source for any positive residual."));
            }
        }
    }
    let v = forecast_values(forecast, exit_rate, tier, adr_ratio)?;
    if !(v.values[0] <= v.values[1] && v.values[1] <= v.values[2]) { return Err(InvestmentError::validation("Case values must be in bear, base and bull order.")); }
    Ok(())
}

const CASH_GAP: &str = "2030 net cash or debt outside the P/E value exceeds 10% of equity value.";

/// The report with the forecast's values: cases, targets, weights, sensitivity, and the day's total return.
pub fn value_forecast(report: &Value, forecast: &Value, exit_rate: f64, tier: i64, price: Option<f64>, yield10y: Option<&Value>, at: i64) -> R<Value> {
    let adr = report.get("listing").and_then(|l| l.get("adrRatio")).and_then(Value::as_f64).unwrap_or(1.0);
    let v = forecast_values(forecast, exit_rate, tier, adr)?;
    let display = |i: usize, name: &str| -> Value {
        let input = forecast.get("cases").and_then(|c| c.get(name)).cloned().unwrap_or_default();
        let c = &v.cases[i];
        let mut out = obj! {"value" => c.value, "metric2030" => c.metric2030, "multiple" => c.multiple.unwrap_or(0.0), "netDebt2030" => c.net_debt2030, "dilutedShares2030" => c.diluted_shares2030,
            "kind" => input.get("kind").cloned().unwrap_or_default(), "probabilityPct" => input.get("probabilityPct").cloned().unwrap_or_default()};
        for k in ["definingEvent", "overrides"] { if let Some(x) = input.get(k) { out.set(k, x.clone()); } }
        if input.str_or("kind", "") == "floor" {
            if let Some(x) = input.get("residual") { out.set("residual", x.clone()); }
            if let Some(x) = input.get("residualSourceId") { out.set("residualSourceId", x.clone()); }
            out.set("netCash2030", -c.net_debt2030);
        } else if let Some(x) = input.get("exit") { out.set("exit", x.clone()); }
        out
    };
    let base_overrides = v.inputs[1].get("overrides").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut next = report.clone();
    next.set("path", forecast.get("path").cloned().unwrap_or_default());
    next.set("tier", tier);
    next.set("exitRatePct", exit_rate);
    next.set("costOfEquityPct", method3::cost_of_equity(exit_rate, tier));
    next.set("forecastPath", with_reported(&method3::roll_forward(forecast.get("path").unwrap_or(&Value::Null), &base_overrides)?));
    let mut valuation = report.get("valuation").cloned().unwrap_or_default();
    valuation.set("bear", display(0, "bear"));
    valuation.set("base", display(1, "base"));
    valuation.set("bull", display(2, "bull"));
    next.set("valuation", valuation);
    next.set("bearTarget", v.values[0]);
    next.set("baseTarget", v.values[1]);
    next.set("bullTarget", v.values[2]);
    next.set("weights", super::validate::weights_value(&v.weights));
    next.set("weightedValue", v.weighted);
    next.set("tenPointShift", 0.10 * (v.values[0] - v.values[2]));
    next.set("entryBasis", "weighted");
    next.set("entryValue", v.weighted);
    next.set("rateSensitivity", method3::rate_sensitivity(&v.inputs, exit_rate, tier, adr)?);
    match v.cases[1].net_cash_outside { Some(n) => next.set("netCashOutside", n), None => { if let Some(m) = next.as_object_mut() { m.remove("netCashOutside"); } } }
    let mut gaps: Vec<Value> = Vec::new();
    for g in report.get("gaps").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|g| g.as_str() != Some(CASH_GAP))
        .chain(v.cases.iter().flat_map(|c| c.gaps.iter().map(Value::from))) {
        if !gaps.contains(&g) { gaps.push(g); }
    }
    next.set("gaps", Value::Array(gaps));
    let daily = daily_valuation(&next, price, yield10y, at);
    if let Some(m) = daily.as_object() { for (k, x) in m.iter() { next.set(k.as_str(), x.clone()); } }
    Ok(next)
}

fn canonical_ids(sources: &[Value]) -> Vec<(String, String)> {
    sources.iter().map(|s| (s.str_or("id", "").to_string(), super::register::document_id_for(&super::register::register_url(s.str_or("url", ""))))).collect()
}
fn canon(ids: &[(String, String)], id: &Value) -> Value {
    match id.as_str().and_then(|s| ids.iter().rev().find(|(k, _)| k == s)) { Some((_, d)) => d.as_str().into(), None => id.clone() }
}

/// Persisted numeric evidence cites document IDs (written underwrites keep their own labels).
pub fn canonical_forecast(forecast: &Value, sources: &[Value]) -> Value {
    let ids = canonical_ids(sources);
    let mut out = forecast.clone();
    if let Some(actual) = out.get_mut("path").and_then(|p| p.get_mut("actual")) {
        let mapped: Vec<Value> = actual.get("sourceIds").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|id| canon(&ids, id)).collect();
        actual.set("sourceIds", Value::Array(mapped));
    }
    let mut cases = crate::json::Map::new();
    for name in CASE_NAMES {
        let mut c = forecast.get("cases").and_then(|x| x.get(name)).cloned().unwrap_or_default();
        if c.str_or("kind", "") == "floor" {
            let r = c.get("residualSourceId").filter(|r| r.truthy()).map(|r| canon(&ids, r)).unwrap_or(Value::Null);
            c.set("residualSourceId", r);
        } else {
            let mut exit = c.get("exit").cloned().unwrap_or_default();
            match exit.get("adjustSourceIds").and_then(Value::as_array).cloned() {
                Some(list) => exit.set("adjustSourceIds", Value::Array(list.iter().map(|id| canon(&ids, id)).collect())),
                None => { if let Some(m) = exit.as_object_mut() { m.remove("adjustSourceIds"); } }
            }
            c.set("exit", exit);
        }
        cases.insert(name, c);
    }
    out.set("cases", Value::Object(cases));
    out
}

pub fn canonical_history(history: &[Value], sources: &[Value]) -> Vec<Value> {
    let ids = canonical_ids(sources);
    history.iter().map(|row| {
        let mut r = row.clone();
        let mapped: Vec<Value> = row.get("sourceIds").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|id| canon(&ids, id)).collect();
        r.set("sourceIds", Value::Array(mapped));
        r
    }).collect()
}

/// The weighted value change attributed by replaying accepted rows (grouped by class) against the standing forecast.
pub fn method3_bridge(before: &Value, after: &Value, changed: &[super::fresh::Row], exit_rate: f64, tier: i64, adr_ratio: f64, accepted_adr_ratio: f64) -> R<Option<super::review::Bridge>> {
    use super::fresh::{bridge_forecast, row_class, Row};
    let mut groups: Vec<(String, Vec<Row>)> = Vec::new();
    let mut add = |key: &str, row: Row| { match groups.iter_mut().find(|(k, _)| k == key) { Some((_, g)) => g.push(row), None => groups.push((key.to_string(), vec![row])) } };
    for r in changed {
        let key = row_class(&r.row).unwrap_or(if r.row == "probabilityPct" { "weights" } else if r.row == "residual" { "netCash" } else { "metric" });
        add(key, Row { row: r.row.clone(), kind: r.kind.clone(), year: r.year, case: r.case.clone(), standing: None, fresh: None });
    }
    let ratio_changed = adr_ratio != accepted_adr_ratio;
    if ratio_changed { add("shares", Row { row: "adrRatio".into(), kind: String::new(), year: None, case: "base".into(), standing: None, fresh: None }); }
    if groups.is_empty() { return Ok(None); }
    let first = forecast_values(before, exit_rate, tier, adr_ratio)?;
    let last_final = forecast_values(after, exit_rate, tier, accepted_adr_ratio)?;
    let mut parts = Vec::new();
    let mut last = (first.weighted, first.values);
    let mut draft = before.clone();
    let mut pending: Vec<Row> = Vec::new();
    let mut pending_key: Option<String> = None;
    let mut remaining = changed.len() + ratio_changed as usize;
    let mut current_ratio = adr_ratio;
    for (key, rows) in groups {
        if key == "shares" { current_ratio = accepted_adr_ratio; }
        if pending_key.is_none() { pending_key = Some(key.clone()); }
        remaining -= rows.len();
        pending.extend(rows);
        let candidate = bridge_forecast(&draft, after, &pending);
        let next = if remaining > 0 {
            match forecast_values(&candidate, exit_rate, tier, current_ratio) { Ok(v) => (v.weighted, v.values), Err(e) if e.validation => continue, Err(e) => return Err(e) }
        } else { (last_final.weighted, last_final.values) };
        let w = |v: [f64; 3]| obj! {"bear" => v[0], "base" => v[1], "bull" => v[2]};
        parts.push(obj! {"key" => pending_key.take().unwrap(), "rows" => Value::Array(pending.iter().map(|r| obj! {"row" => r.row.as_str(), "year" => r.year.map(Value::from).unwrap_or(Value::Null), "case" => r.case.as_str()}).collect()),
            "perShare" => next.0 - last.0, "before" => w(last.1), "after" => w(next.1)});
        last = next;
        draft = candidate;
        pending.clear();
    }
    Ok(Some(super::review::round_bridge(parts, first.weighted, last_final.weighted)))
}

/// Every evidence ID a forecast and its history cite.
pub fn forecast_evidence(forecast: &Value, history: &[Value]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |v: &Value| { if let Some(s) = v.as_str() { if !out.iter().any(|x| x == s) { out.push(s.to_string()); } } };
    for id in forecast.get("path").and_then(|p| p.get("actual")).and_then(|a| a.get("sourceIds")).and_then(Value::as_array).cloned().unwrap_or_default() { add(&id); }
    for row in history { for id in row.get("sourceIds").and_then(Value::as_array).cloned().unwrap_or_default() { add(&id); } }
    for name in CASE_NAMES {
        let c = forecast.get("cases").and_then(|x| x.get(name)).cloned().unwrap_or_default();
        if c.str_or("kind", "") == "floor" { if let Some(r) = c.get("residualSourceId").filter(|r| r.truthy()) { add(r); } }
        else { for id in c.get("exit").and_then(|e| e.get("adjustSourceIds")).and_then(Value::as_array).cloned().unwrap_or_default() { add(&id); } }
    }
    out
}

/// Each class's noise band: the median spread across companies of base values with that class's rows swapped in.
pub fn cutover_noise_bands(companies: &[(i64, f64, Vec<(Value, f64, f64)>)], exit_rate: f64) -> R<Value> {
    // (tier, adrRatio, estimates as (forecast, baseValue, weightedValue))
    let mut samples = Vec::new();
    for (tier, adr, estimates) in companies {
        let median_forecast = super::fresh::median_estimate(&estimates.iter().map(|(f, _, w)| (*w, f.clone())).collect::<Vec<_>>())?;
        samples.push((*tier, *adr, median_forecast, estimates));
    }
    let band = |kind: &str| -> f64 {
        let spreads: Vec<Option<f64>> = samples.iter().map(|(tier, adr, forecast, estimates)| {
            let ctx = super::fresh::ValueCtx { exit_rate, tier: *tier, adr_ratio: *adr };
            let values: Vec<Option<f64>> = estimates.iter().map(|(f, _, _)| super::fresh::base_value_with_class_rows(forecast, f, kind, &ctx)).collect();
            if values.iter().all(Option::is_some) { spread(&values) } else { None }
        }).collect();
        let measured = median(&sorted_values(&spreads));
        let baseline = method3::noise_band(kind);
        match measured { Some(m) if m.is_finite() => (baseline / 2.0).max(m.min(baseline * 2.0)), _ => baseline }
    };
    let metric = band("metric");
    Ok(obj! {"metric" => metric, "multiple" => band("multiple"), "netDebt" => metric, "shares" => band("shares")})
}
