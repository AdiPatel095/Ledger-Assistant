//! Method 3 routine reviews change the stored forecast by deltas: one row, year and case each, from its stored
//! value to a new one, on registered evidence. Applied all at once or not at all.

use super::method3::case_value_m3;
use super::model::{InvestmentError, R};
use super::register::eastern_day_of;
use super::validate::{weighted_value, CASES};
use crate::json::Value;
use crate::obj;

const PROBABILITY_BOUND: &str = "Scenario probabilities must be steps of 5, at least 5 each, sum to 100, with the base the most likely.";
const LONG_RUN_GROWTH_BOUND: &str = "Long-run growth must be between zero and the exit rate.";
const FLOOR_RESIDUAL_BOUND: &str = "A floor case needs a nonnegative residual and a source for any positive residual.";
const ACTUAL_OPERATING: [&str; 14] = ["revenue", "operatingProfit", "netIncome", "freeCashFlow", "stockComp", "capex", "ebitda", "unleveredFcf", "buybacks", "dividends", "equityRaised", "otherCashUses", "dilutedShares", "netDebt"];
const ACTUAL_BANK: [&str; 5] = ["tangibleBook", "netIncome", "dividends", "buybacks", "dilutedShares"];
const FORECAST_OPERATING: [&str; 14] = ["revenueGrowthPct", "operatingMarginPct", "netMarginPct", "fcfMarginPct", "stockCompPct", "capexPct", "ebitdaMarginPct", "unleveredFcfMarginPct", "buybacks", "dividends", "equityRaised", "equityRaisePrice", "otherCashUses", "shareChangePct"];
const FORECAST_BANK: [&str; 4] = ["rotePct", "payoutPct", "buybacks", "shareChangePct"];
const EXIT_ROWS: [&str; 5] = ["g1", "N", "gL", "adjustPct", "rotePct"];

fn v(x: &Value) -> crate::json::Map { x.as_object().cloned().unwrap_or_default() }
fn arr(x: Option<&Value>) -> Vec<Value> { x.and_then(Value::as_array).cloned().unwrap_or_default() }

fn dated_day(date: Option<&str>) -> Option<String> {
    date.filter(|d| !d.is_empty() && super::js::date_parse(d).is_some()).map(eastern_day_of)
}

pub fn row_key(d: &Value) -> String {
    Value::Array(vec![d.get("row").cloned().unwrap_or_default(), d.get("year").cloned().unwrap_or(Value::Null), d.get("case").cloned().unwrap_or_default()]).to_json()
}

fn resolutions(factors: &[Value]) -> Vec<(String, Option<String>)> {
    factors.iter().map(|f| (f.str_or("id", "").to_string(), dated_day(f.get("resolvedOn").and_then(Value::as_str)))).collect()
}
fn resolution(map: &[(String, Option<String>)], id: &str) -> Option<String> { map.iter().rev().find(|(k, _)| k == id).and_then(|(_, d)| d.clone()) }

/// The earlier allowances (deltas tied to a factor) whose factor has since resolved and that still need a response.
pub fn open_deltas(history: &[Value], factors: &[Value]) -> Vec<Value> {
    let res = resolutions(factors);
    let mut closed: Vec<String> = Vec::new();
    for d in history {
        for id in arr(d.get("restatesIds")) { if let Some(s) = id.as_str() { closed.push(s.to_string()); } }
        if let Some(r) = d.get("reversesId").and_then(Value::as_str) { closed.push(r.to_string()); }
    }
    let mut out = Vec::new();
    for d in history {
        let id = d.str_or("id", "");
        let Some(factor) = d.get("factorId").and_then(Value::as_str) else { continue };
        if closed.iter().any(|c| c == id) { continue; }
        if let Some(r) = d.get("reversesId").and_then(Value::as_str) {
            if history.iter().rev().find(|e| e.str_or("id", "") == r).and_then(|e| e.get("factorId")).and_then(Value::as_str) == Some(factor) { continue; }
        }
        let resolved = resolution(&res, factor);
        if let Some(day) = resolved.filter(|day| d.get("reviewedResolutionOn").and_then(Value::as_str) != Some(day.as_str())) {
            let mut x = d.clone();
            x.set("factorId", factor);
            x.set("resolvedOn", day);
            out.push(x);
        }
    }
    out
}

#[derive(Clone)]
enum Seg { Key(String), Idx(usize) }

#[derive(Clone)]
enum Edit { At(Vec<Seg>), Residual { case: String, source: Value }, AddOverride { case: String, row: String, year: Value } }

fn at<'a>(root: &'a Value, path: &[Seg]) -> Option<&'a Value> {
    let mut cur = root;
    for s in path { cur = match s { Seg::Key(k) => cur.get(k)?, Seg::Idx(i) => cur.at(*i)? }; }
    Some(cur)
}

fn at_mut<'a>(root: &'a mut Value, path: &[Seg]) -> Option<&'a mut Value> {
    let mut cur = root;
    for s in path { cur = match s { Seg::Key(k) => cur.get_mut(k)?, Seg::Idx(i) => cur.as_array_mut()?.get_mut(*i)? }; }
    Some(cur)
}

fn number_at(root: &Value, path: Vec<Seg>) -> Option<(f64, Edit)> {
    match at(root, &path) { Some(Value::Number(n)) if n.is_finite() => Some((*n, Edit::At(path))), _ => None }
}

fn key(s: &str) -> Seg { Seg::Key(s.to_string()) }

fn year_of(day: &str) -> Option<i64> { day.get(..4).and_then(|y| y.parse().ok()) }

fn edit_row(draft: &Value, delta: &Value) -> Option<(f64, Edit)> {
    let name = delta.str_or("case", "");
    if !CASES.contains(&name) { return None; }
    let row = delta.str_or("row", "");
    let scenario = draft.get("cases")?.get(name)?;
    let case_path = vec![key("cases"), key(name)];
    let year = delta.get("year").filter(|y| !y.is_null());
    let Some(year) = year else {
        if row == "probabilityPct" { let mut p = case_path; p.push(key(row)); return number_at(draft, p); }
        if row == "residual" && scenario.str_or("kind", "") == "floor" {
            let from = scenario.get("residual").and_then(Value::as_f64).unwrap_or(f64::NAN);
            return Some((from, Edit::Residual { case: name.to_string(), source: arr(delta.get("evidenceIds")).first().cloned().unwrap_or(Value::Null) }));
        }
        if EXIT_ROWS.contains(&row) && scenario.str_or("kind", "") == "operating" {
            let mut p = case_path; p.push(key("exit")); p.push(key(row)); return number_at(draft, p);
        }
        return None;
    };
    let year_n = year.as_f64().unwrap_or(f64::NAN);
    let path = draft.get("path")?;
    let bank = path.str_or("kind", "") == "bank";
    if name == "base" {
        if let Some(id) = row.strip_prefix("driver:") {
            if let Some(i) = arr(path.get("drivers")).iter().position(|d| d.str_or("id", "") == id) {
                return number_at(draft, vec![key("path"), key("drivers"), Seg::Idx(i), key("values"), Seg::Key(crate::json::js_number(year_n))]);
            }
        }
        let actual_rows: &[&str] = if bank { &ACTUAL_BANK } else { &ACTUAL_OPERATING };
        if year_of(path.get("actual").map(|a| a.str_or("fiscalYearEnd", "")).unwrap_or("")).map(|y| y as f64) == Some(year_n) && actual_rows.contains(&row) {
            return number_at(draft, vec![key("path"), key("actual"), key(row)]);
        }
    }
    let forecast_rows: &[&str] = if bank { &FORECAST_BANK } else { &FORECAST_OPERATING };
    if !forecast_rows.contains(&row) { return None; }
    let forecasts = arr(path.get("forecasts"));
    let index = forecasts.iter().position(|f| year_of(f.str_or("fiscalYearEnd", "")).map(|y| y as f64) == Some(year_n))?;
    let inherited = number_at(draft, vec![key("path"), key("forecasts"), Seg::Idx(index), key(row)]);
    if name == "base" { return inherited; }
    let overrides = arr(scenario.get("overrides"));
    if let Some(i) = overrides.iter().position(|o| o.str_or("row", "") == row && o.get("year").and_then(Value::as_f64) == Some(year_n)) {
        let mut p = case_path; p.push(key("overrides")); p.push(Seg::Idx(i)); p.push(key("value"));
        return number_at(draft, p);
    }
    inherited.map(|(from, _)| (from, Edit::AddOverride { case: name.to_string(), row: row.to_string(), year: year.clone() }))
}

fn apply(draft: &mut Value, edit: &Edit, value: f64) {
    match edit {
        Edit::At(path) => { if let Some(slot) = at_mut(draft, path) { *slot = value.into(); } }
        Edit::Residual { case, source } => {
            if let Some(s) = draft.get_mut("cases").and_then(|c| c.get_mut(case)) {
                s.set("residual", value);
                s.set("residualSourceId", if value > 0.0 { source.clone() } else { Value::Null });
            }
        }
        Edit::AddOverride { case, row, year } => {
            if let Some(s) = draft.get_mut("cases").and_then(|c| c.get_mut(case)) {
                let mut list = arr(s.get("overrides"));
                list.push(obj! {"row" => row.as_str(), "year" => year.clone(), "value" => value});
                s.set("overrides", Value::Array(list));
            }
        }
    }
}

pub struct RoutineValues { pub cases: [Value; 3], pub base_value: f64, pub weighted_value: f64 }

pub fn validated_values(stored: &Value) -> R<RoutineValues> {
    let cases = stored.get("cases").cloned().unwrap_or_default();
    let path = stored.get("path").cloned().unwrap_or_default();
    let exit_rate = stored.get("exitRatePct").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let tier = stored.get("tier").and_then(Value::as_i64).unwrap_or(0);
    let adr = stored.get("adrRatio").and_then(Value::as_f64).unwrap_or(1.0);
    let weights: Vec<f64> = CASES.iter().map(|n| cases.get(n).and_then(|c| c.get("probabilityPct")).and_then(Value::as_f64).unwrap_or(f64::NAN)).collect();
    if weights.iter().any(|w| !w.is_finite() || *w < 5.0 || w % 5.0 != 0.0) || weights[0] + weights[1] + weights[2] != 100.0 || weights[1] < weights[0].max(weights[2]) {
        return Err(InvestmentError::validation(PROBABILITY_BOUND));
    }
    let base = cases.get("base").cloned().unwrap_or_default();
    let bull_base = if base.str_or("kind", "") == "operating" { base.get("exit").cloned() } else { None };
    let with_path = |c: &Value| { let mut x = c.clone(); x.set("path", path.clone()); x };
    let bear = case_value_m3(&with_path(&cases.get("bear").cloned().unwrap_or_default()), exit_rate, tier, true, adr)?;
    let base_v = case_value_m3(&with_path(&base), exit_rate, tier, true, adr)?;
    let mut bull_case = with_path(&cases.get("bull").cloned().unwrap_or_default());
    if bull_case.str_or("kind", "") == "operating" { bull_case.set("bullBase", bull_base.unwrap_or(Value::Null)); }
    let bull = case_value_m3(&bull_case, exit_rate, tier, true, adr)?;
    let results = [bear, base_v, bull];
    if results.iter().any(|r| ![r.value, r.metric2030, r.net_debt2030, r.diluted_shares2030].iter().all(|x| x.is_finite())
        || r.multiple.is_some_and(|m| !m.is_finite() || m <= 0.0 || r.value <= 0.0)) {
        return Err(InvestmentError::validation("Every case needs a valid FY2030 value."));
    }
    let values = [results[0].value, results[1].value, results[2].value];
    if !(values[0] <= values[1] && values[1] <= values[2]) { return Err(InvestmentError::validation("Case values must be in bear, base and bull order.")); }
    let w = [weights[0], weights[1], weights[2]];
    Ok(RoutineValues { cases: [results[0].to_value(), results[1].to_value(), results[2].to_value()], base_value: values[1], weighted_value: weighted_value(&values, &w) })
}

pub struct Applied { pub stored: Value, pub applied: Vec<Value>, pub before: RoutineValues, pub after: RoutineValues }

/// Applies one review's deltas to the stored forecast. Every `from` refers to the stored rows before the review.
/// `documents` are the registered documents by ID (with this review's new sources).
pub fn apply_deltas(stored: &Value, deltas: &[Value], documents: &[(String, Value)], dispositions: &[Value], history: &[Value], factors: &[Value]) -> R<Applied> {
    let cited: Vec<Value> = deltas.iter().flat_map(|d| arr(d.get("evidenceIds"))).collect();
    if dispositions.iter().any(|d| d.str_or("disposition", "") == "revises" && !d.get("sourceId").is_some_and(|s| cited.contains(s))) {
        return Err(InvestmentError::validation("A disposition says an input was revised, but no delta cites its item."));
    }
    let open = open_deltas(history, factors);
    let res = resolutions(factors);
    let mut draft = stored.clone();
    let mut seen: Vec<String> = Vec::new();
    let mut addressed: Vec<String> = Vec::new();
    let mut edits: Vec<(Edit, f64)> = Vec::new();
    let doc = |id: &str| documents.iter().rev().find(|(k, _)| k == id).map(|(_, d)| d);
    let exit_rate = stored.get("exitRatePct").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let mut applied = Vec::new();
    for delta in deltas {
        let k = row_key(delta);
        let Some((from, edit)) = edit_row(&draft, delta) else { return Err(InvestmentError::validation("A delta must name a stored numeric row, year and case.")) };
        let d_from = delta.get("from").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let to = delta.get("to").and_then(Value::as_f64).unwrap_or(f64::NAN);
        if from != d_from { return Err(InvestmentError::validation("A delta’s from value did not match the stored value.")); }
        if !to.is_finite() { return Err(InvestmentError::validation("A delta needs a finite number for its new value.")); }
        if seen.contains(&k) { return Err(InvestmentError::validation("Two deltas name the same row, year and case.")); }
        seen.push(k.clone());
        let evidence = arr(delta.get("evidenceIds"));
        if evidence.is_empty() { return Err(InvestmentError::validation("A delta needs at least one registered evidence ID.")); }
        if evidence.iter().any(|id| doc(id.as_str().unwrap_or("")).is_none()) { return Err(InvestmentError::validation("A delta cites a source that is not in the register.")); }
        let year_null = delta.get("year").is_none_or(Value::is_null);
        let row = delta.str_or("row", "");
        if year_null && row == "gL" && from != to && (to < 0.0 || to > exit_rate) { return Err(InvestmentError::validation(LONG_RUN_GROWTH_BOUND)); }
        if year_null && row == "residual" && to < 0.0 { return Err(InvestmentError::validation(FLOOR_RESIDUAL_BOUND)); }
        let mut evidence_on: Option<String> = None;
        for id in &evidence {
            let day = doc(id.as_str().unwrap_or("")).and_then(|d| dated_day(d.get("publishedAt").and_then(Value::as_str)));
            if let Some(day) = day { if evidence_on.as_ref().is_none_or(|e| &day > e) { evidence_on = Some(day); } }
        }
        let reverses = delta.get("reversesId").and_then(Value::as_str);
        if let Some(r) = reverses {
            let Some(reversed) = history.iter().rev().find(|h| h.str_or("id", "") == r) else { return Err(InvestmentError::validation("A delta names no earlier delta to reverse.")) };
            if row_key(reversed) != k { return Err(InvestmentError::validation("A reversal must name the same row, year and case as the earlier delta.")); }
        }
        let factor = delta.get("factorId").and_then(Value::as_str);
        let on = evidence_on.clone().unwrap_or_default();
        let restates: Vec<String> = open.iter().filter(|p| Some(p.str_or("id", "")) != reverses && p.get("factorId").and_then(Value::as_str) == factor
            && row_key(p) == k && on.as_str() > p.str_or("resolvedOn", "")).map(|p| p.str_or("id", "").to_string()).collect();
        if from == to {
            if restates.is_empty() || reverses.is_some() {
                return Err(InvestmentError::validation("A delta must change its stored value unless it restates an open delta with newer evidence."));
            }
        } else { edits.push((edit, to)); }
        if let Some(r) = reverses { addressed.push(r.to_string()); }
        addressed.extend(restates.iter().cloned());
        let resolved_on = factor.and_then(|f| resolution(&res, f));
        let mut out = v(delta);
        out.insert("evidenceIds", Value::Array(evidence.clone()));
        out.insert("evidenceOn", evidence_on.clone().map(Value::from).unwrap_or(Value::Null));
        out.insert("restatesIds", Value::Array(restates.into_iter().map(Value::from).collect()));
        if let (Some(r), Some(e)) = (&resolved_on, &evidence_on) { if e > r { out.insert("reviewedResolutionOn", r.as_str()); } }
        applied.push(Value::Object(out));
    }
    if open.iter().any(|d| !addressed.iter().any(|a| a == d.str_or("id", ""))) {
        return Err(InvestmentError::validation("An open delta must be reversed or restated with evidence from a later Eastern day."));
    }
    let changes = deltas.iter().any(|d| d.get("from") != d.get("to"));
    let before = validated_values(stored)?;
    for (edit, to) in &edits { apply(&mut draft, edit, *to); }
    let after = if !changes { RoutineValues { cases: before.cases.clone(), base_value: before.base_value, weighted_value: before.weighted_value } } else { validated_values(&draft)? };
    Ok(Applied { stored: if changes { draft } else { stored.clone() }, applied, before, after })
}

pub fn needs_median(before: f64, after: f64) -> bool {
    let limit = before.abs() / 10.0;
    let tolerance = f64::EPSILON * before.abs().max(after.abs());
    (after - before).abs() - limit > tolerance
}

/// The middle of three reviews by base value (ties keep their order).
pub fn median_review<T: Clone>(reviews: &[(f64, T)]) -> R<T> {
    if reviews.len() != 3 || reviews.iter().any(|(b, _)| !b.is_finite()) {
        return Err(InvestmentError::validation("The routine median needs three reviews with valid base values."));
    }
    let mut sorted: Vec<&(f64, T)> = reviews.iter().collect();
    sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(sorted[1].1.clone())
}
