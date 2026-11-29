//! Research output is an attributed opinion: these read and check what a model returned (company reports,
//! routine reviews, reconciliations, fresh Method 3 estimates) and recompute every value from its inputs.

use super::format;
use super::js::{self, words};
use super::method3::case_value_m3;
use super::model::{symbol_ok, InvestmentError, R, MAX_RESEARCH_SOURCES};
use super::register::register_url;
use super::url::Url;
use super::watches::register_checked;
use crate::json::{Map, Value};
use crate::obj;

pub const CASES: [&str; 3] = ["bear", "base", "bull"];
const DISPOSITION_WORDS: [&str; 4] = ["revises", "outsideBase", "inModel", "immaterial"];
const FACTOR_KINDS: [&str; 9] = ["competition", "demand", "headwind", "productDelay", "regulatory", "supply", "financing", "tailwind", "other"];

fn bad(m: impl Into<String>) -> InvestmentError { InvestmentError::validation(m) }
fn arr(v: Option<&Value>) -> Option<&Vec<Value>> { v.and_then(Value::as_array) }
fn list(v: Option<&Value>) -> Vec<Value> { arr(v).cloned().unwrap_or_default() }
fn finite(v: Option<&Value>) -> Option<f64> { js::finite(v) }
fn is_str_in(v: Option<&Value>, set: &[&str]) -> bool { v.and_then(Value::as_str).is_some_and(|s| set.contains(&s)) }
fn opt_num(v: Option<f64>) -> Value { v.map(Value::from).unwrap_or(Value::Null) }
/// Sets `key` when the value is defined (`undefined` fields are left out of the JSON).
fn put(m: &mut Map, key: &str, v: Option<Value>) { if let Some(v) = v { m.insert(key, v); } }

pub fn read_day(v: Option<&Value>) -> Option<String> {
    let s = v.and_then(Value::as_str)?;
    js::real_day(s).then(|| s.to_string())
}

fn amount(v: Option<&Value>) -> Option<f64> { finite(v).filter(|n| *n >= 0.0) }
fn read_ids(v: Option<&Value>) -> Vec<Value> { list(v).iter().map(|id| words(Some(id), 120)).filter(|s| !s.is_empty()).map(Value::from).collect() }
fn known_ids(v: Option<&Value>, known: &[String]) -> Vec<Value> {
    list(v).into_iter().filter(|id| id.as_str().is_some_and(|s| known.iter().any(|k| k == s))).collect()
}

fn read_factors(raw: Option<&Value>, known: &[String], phase2: bool) -> R<Vec<Value>> {
    let Some(raw) = arr(raw) else { return Ok(vec![]) };
    let mut out = Vec::new();
    for f in raw.iter().take(12) {
        if phase2 && !is_str_in(f.get("scenario"), &CASES) { return Err(bad("Every factor must name the scenario that carries it.")); }
        let title = words(f.get("title"), 200);
        let detail = words(f.get("detail"), 2000);
        if title.is_empty() || detail.is_empty() { continue; }
        let pick = |k: &str, set: &[&str], d: &str| -> Value { if is_str_in(f.get(k), set) { f.get(k).cloned().unwrap() } else { d.into() } };
        let mut m = Map::new();
        m.insert("id", words(f.get("id"), 120));
        m.insert("kind", pick("kind", &FACTOR_KINDS, "other"));
        m.insert("title", title);
        m.insert("detail", detail);
        m.insert("effect", words(f.get("effect"), 1200));
        m.insert("weight", pick("weight", &["low", "medium", "high"], "medium"));
        m.insert("inCase", pick("inCase", &["base", "bear", "bull", "none"], "none"));
        m.insert("sources", Value::Array(known_ids(f.get("sources"), known)));
        if phase2 {
            m.insert("scenario", f.get("scenario").cloned().unwrap_or_default());
            put(&mut m, "probabilityPct", finite(f.get("probabilityPct")).map(Value::from));
            put(&mut m, "effectPerShare", finite(f.get("effectPerShare")).map(Value::from));
            m.insert("resolvesBy", read_day(f.get("resolvesBy")).map(Value::from).unwrap_or(Value::Null));
            put(&mut m, "status", is_str_in(f.get("status"), &["open", "resolved", "expired"]).then(|| f.get("status").cloned().unwrap()));
            m.insert("agencies", Value::Array(read_ids(f.get("agencies"))));
        }
        out.push(Value::Object(m));
    }
    Ok(out)
}

fn read_dispositions(raw: Option<&Value>) -> Vec<Value> {
    let Some(raw) = arr(raw) else { return vec![] };
    raw.iter().filter_map(|row| {
        let source_id = words(row.get("sourceId"), 120);
        if source_id.is_empty() { return None; }
        let num_or_null = |k: &str| match row.get(k) { Some(Value::Null) => true, v => finite(v).is_some() };
        let case_ok = matches!(row.get("case"), Some(Value::Null)) || is_str_in(row.get("case"), &CASES);
        if !is_str_in(row.get("disposition"), &DISPOSITION_WORDS) || !case_ok || !num_or_null("before") || !num_or_null("after")
            || finite(row.get("effectPerShare")).is_none() || row.get("target").and_then(Value::as_str).is_none() || row.get("note").and_then(Value::as_str).is_none() { return None; }
        Some(obj! {"sourceId" => source_id, "disposition" => row.get("disposition").cloned().unwrap(), "case" => row.get("case").cloned().unwrap(),
            "target" => words(row.get("target"), 200), "before" => row.get("before").cloned().unwrap(), "after" => row.get("after").cloned().unwrap(),
            "effectPerShare" => row.get("effectPerShare").cloned().unwrap(), "note" => words(row.get("note"), 1200)})
    }).collect()
}

fn read_allowances(raw: Option<&Value>, phase2: bool) -> Vec<Value> {
    let Some(raw) = arr(raw) else { return vec![] };
    raw.iter().filter_map(|row| {
        let (id, cause, input, source) = (words(row.get("id"), 120), words(row.get("cause"), 1200), words(row.get("input"), 200), words(row.get("sourceId"), 120));
        if id.is_empty() || cause.is_empty() || input.is_empty() || source.is_empty() || finite(row.get("amountUsd")).is_none() { return None; }
        let mut v = obj! {"id" => id, "cause" => cause, "input" => input, "amountUsd" => row.get("amountUsd").cloned().unwrap(), "sourceId" => source};
        if phase2 { let f = words(row.get("factorId"), 120); v.set("factorId", if f.is_empty() { Value::Null } else { f.into() }); }
        Some(v)
    }).collect()
}

fn read_market_move(raw: Option<&Value>) -> Value {
    let cause = words(raw.and_then(|r| r.get("cause")), 1200);
    let Some(ids) = raw.and_then(|r| arr(r.get("sourceIds"))) else { return Value::Null };
    if cause.is_empty() { return Value::Null; }
    obj! {"cause" => cause, "sourceIds" => Value::Array(ids.iter().map(|id| words(Some(id), 120)).filter(|s| !s.is_empty()).map(Value::from).collect())}
}

fn read_market(raw: Option<&Value>, known: &[String]) -> Option<Value> {
    let raw = raw.filter(|r| r.is_object() || r.as_array().is_some())?;
    let definition = words(raw.get("definition"), 600);
    if definition.is_empty() { return None; }
    let size2030 = amount(raw.get("size2030"));
    let revenue2030 = amount(raw.get("revenue2030"));
    let pct = |v: Option<&Value>| amount(v).filter(|n| *n <= 100.0);
    let mut m = Map::new();
    m.insert("definition", definition);
    put(&mut m, "sizeYear", amount(raw.get("sizeYear")).map(Value::from));
    put(&mut m, "sizeNow", amount(raw.get("sizeNow")).map(Value::from));
    put(&mut m, "size2030", size2030.map(Value::from));
    put(&mut m, "revenueNow", amount(raw.get("revenueNow")).map(Value::from));
    put(&mut m, "revenue2030", revenue2030.map(Value::from));
    put(&mut m, "shareNowPct", pct(raw.get("shareNowPct")).map(Value::from));
    put(&mut m, "share2030Pct", pct(raw.get("share2030Pct")).map(Value::from));
    if let (Some(s), Some(r)) = (size2030.filter(|s| *s != 0.0), revenue2030) { m.insert("impliedShare2030Pct", js::round(r / s * 1000.0) / 10.0); }
    let competitors: Vec<Value> = list(raw.get("competitors")).iter().take(8).map(|c| {
        let mut x = Map::new();
        x.insert("name", words(c.get("name"), 120));
        put(&mut x, "shareNowPct", pct(c.get("shareNowPct")).map(Value::from));
        put(&mut x, "growthPct", finite(c.get("growthPct")).map(Value::from));
        x.insert("note", words(c.get("note"), 400));
        Value::Object(x)
    }).filter(|c| !c.str_or("name", "").is_empty()).collect();
    m.insert("competitors", Value::Array(competitors));
    m.insert("demand", words(raw.get("demand"), 2000));
    m.insert("supply", words(raw.get("supply"), 2000));
    m.insert("durability", words(raw.get("durability"), 2000));
    m.insert("sources", Value::Array(known_ids(raw.get("sources"), known)));
    Some(Value::Object(m))
}

/// A case's value per share from its inputs (Methods 1 and 2).
pub fn case_value(c: &Value, method: &str) -> Option<f64> {
    let g = |k: &str| c.get(k).and_then(Value::as_f64);
    if c.str_or("kind", "") == "floor" {
        let (cash, residual, shares) = (finite(c.get("netCash2030"))?, finite(c.get("residual"))?, finite(c.get("dilutedShares2030"))?);
        if shares <= 0.0 { return None; }
        let price = (cash + residual).max(0.0) / shares;
        return price.is_finite().then_some(price);
    }
    let (m, x, d, s) = (g("metric2030")?, g("multiple")?, g("netDebt2030")?, g("dilutedShares2030")?);
    if ![m, x, d, s].iter().all(|n| n.is_finite()) || m <= 0.0 || x <= 0.0 || x > 1000.0 || s <= 0.0 { return None; }
    let price = (m * x - if method == "pe" { 0.0 } else { d }) / s;
    (price > 0.0 && price.is_finite()).then_some(price)
}

/// Scenario weights in steps of 5, each at least 5, summing to 100, the base the most likely.
pub fn scenario_weights(valuation: &Value) -> Option<[f64; 3]> {
    let mut w = [0.0; 3];
    for (i, k) in CASES.iter().enumerate() {
        let p = finite(valuation.get(k).and_then(|c| c.get("probabilityPct")))?;
        if p < 5.0 || p % 5.0 != 0.0 { return None; }
        w[i] = p;
    }
    (w[0] + w[1] + w[2] == 100.0 && w[1] >= w[0] && w[1] >= w[2]).then_some(w)
}

pub fn weights_value(w: &[f64; 3]) -> Value { obj! {"bear" => w[0], "base" => w[1], "bull" => w[2]} }

pub fn weighted_value(values: &[f64; 3], weights: &[f64; 3]) -> f64 {
    (0..3).fold(0.0, |sum, i| sum + values[i] * (weights[i] / 100.0))
}

fn read_case(raw: Option<&Value>, phase2: bool) -> R<Value> {
    let Some(raw) = raw.filter(|r| r.truthy()) else { return Ok(Value::Null) };
    let mut m = Map::new();
    for k in ["metric2030", "multiple", "netDebt2030", "dilutedShares2030"] { put(&mut m, k, raw.get(k).cloned()); }
    if !phase2 { return Ok(Value::Object(m)); }
    let defining = words(raw.get("definingEvent"), 2400);
    if defining.is_empty() { return Err(bad("Every scenario needs its defining event.")); }
    if !is_str_in(raw.get("kind"), &["operating", "floor"]) { return Err(bad("Every scenario needs a valid kind.")); }
    m.insert("kind", raw.get("kind").cloned().unwrap());
    put(&mut m, "probabilityPct", raw.get("probabilityPct").cloned());
    m.insert("definingEvent", defining);
    m.insert("netCash2030", opt_num(finite(raw.get("netCash2030"))));
    m.insert("residual", opt_num(finite(raw.get("residual"))));
    let rs = words(raw.get("residualSourceId"), 120);
    m.insert("residualSourceId", if rs.is_empty() { Value::Null } else { rs.into() });
    Ok(Value::Object(m))
}

fn read_watch_rows(raw: Option<&Value>) -> Vec<Value> {
    let Some(raw) = arr(raw) else { return vec![] };
    raw.iter().filter_map(|row| {
        let watch_id = words(row.get("watchId"), 240);
        if watch_id.is_empty() { return None; }
        let next = row.get("nextEvent");
        let date = read_day(next.and_then(|n| n.get("date")));
        let what = words(next.and_then(|n| n.get("what")), 800);
        Some(obj! {"watchId" => watch_id, "sourceIds" => Value::Array(read_ids(row.get("sourceIds"))), "checkedThrough" => read_day(row.get("checkedThrough")).map(Value::from).unwrap_or(Value::Null),
            "nextEvent" => match date { Some(d) if !what.is_empty() => obj! {"date" => d, "what" => what}, _ => Value::Null },
            "status" => if is_str_in(row.get("status"), &["open", "met", "missed"]) { row.get("status").cloned().unwrap() } else { Value::Null },
            "observed" => opt_num(finite(row.get("observed")))})
    }).collect()
}

fn read_outside_view(raw: Option<&Value>) -> Value {
    let Some(raw) = raw.filter(|r| r.truthy()) else { return Value::Null };
    let keys = ["growthPct", "margin2030Pct", "ownHigh", "ownLow", "ownAverage", "ownBestFiveYearGrowthPct", "classSharePct"];
    if !keys.iter().all(|k| finite(raw.get(k)).is_some()) { return Value::Null; }
    let mut m = Map::new();
    for k in keys { m.insert(k, raw.get(k).cloned().unwrap()); }
    m.insert("className", words(raw.get("className"), 240));
    m.insert("classSource", words(raw.get("classSource"), 800));
    m.insert("argument", words(raw.get("argument"), 2400));
    m.insert("cyclePosition", words(raw.get("cyclePosition"), 800));
    Value::Object(m)
}

fn add_probability_gaps(report: &mut Value, previous: &Value, weights: &[f64; 3]) {
    let prior_valuation = previous.get("accepted").and_then(|a| a.get("valuation")).filter(|v| v.truthy()).or_else(|| previous.get("valuation"));
    let Some(prior) = prior_valuation.and_then(scenario_weights) else { return };
    if prior != *weights { return; }
    let prior_factors = match previous.get("accepted").and_then(|a| a.get("factors")).filter(|f| !f.is_null()) {
        Some(f) => Some(f.clone()),
        None if previous.str_or("status", "") == "covered" && previous.str_or("targetStatus", "") != "standing" => previous.get("factors").cloned(),
        None => None,
    };
    let probabilities: Vec<(Value, Option<Value>)> = list(prior_factors.as_ref()).iter().map(|f| (f.get("id").cloned().unwrap_or_default(), f.get("probabilityPct").cloned())).collect();
    let mut gaps = Vec::new();
    for f in list(report.get("factors")) {
        let id = f.get("id").cloned().unwrap_or_default();
        let before = probabilities.iter().rev().find(|(k, _)| *k == id).and_then(|(_, p)| p.clone()).and_then(|p| p.as_f64());
        let (Some(before), Some(now)) = (before, f.get("probabilityPct").and_then(Value::as_f64)) else { continue };
        if !id.truthy() { continue; }
        let points = (now - before).abs();
        if points >= 10.0 { gaps.push(Value::from(format!("{}: probability moved {} points with no change in scenario weights.", f.str_or("title", ""), js::num_text(points)))); }
    }
    if let Some(g) = report.get_mut("gaps").and_then(Value::as_array_mut) { g.extend(gaps); }
}

fn source_link(source: &Value) -> String {
    let id: String = source.str_or("id", "").chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')).collect();
    let label = if id.is_empty() { "Source".to_string() } else { id };
    let url = source.str_or("url", "").replace('(', "%28").replace(')', "%29");
    format!("[{label}]({url})")
}

fn trigger_test(t: &Value) -> String {
    if let Some(s) = t.as_str() { return s.to_string(); }
    let metric = t.str_or("metric", "");
    let date = format::short_date(t.str_or("byDate", ""));
    let comparator = t.str_or("comparator", "");
    let Some(threshold) = t.get("threshold").and_then(Value::as_f64).filter(|_| comparator != "happens") else { return format!("{metric} by {date}") };
    let sign = match comparator { ">=" => "≥", "<=" => "≤", c => c };
    let value = format::locale(threshold);
    let unit = t.get("unit").and_then(Value::as_str);
    let formatted = match unit {
        Some("USD") => format::compact_currency(threshold),
        Some("USD billions") => format!("${value}B"),
        Some("USD millions") => format!("${value}M"),
        Some("%") => format!("{value}%"),
        Some(u) if !u.is_empty() => format!("{value} {u}"),
        _ => value,
    };
    format!("{metric} {sign} {formatted} by {date}")
}

fn leadership_section(raw: Option<&Value>, sources: &[Value], phase2: bool) -> R<(Value, String)> {
    let error = |field: &str| bad(format!("Research is missing valid leadership {field}."));
    let required = |v: Option<&Value>, field: &str| -> R<String> { let r = words(v, 2400); if r.is_empty() { Err(error(field)) } else { Ok(r) } };
    let raw = raw.filter(|r| r.truthy()).ok_or_else(|| error("assessment"))?;
    let (Some(track), Some(triggers)) = (arr(raw.get("trackRecord")), arr(raw.get("revisionTriggers"))) else { return Err(error("assessment")) };
    if raw.get("evidenceGaps").and_then(Value::as_str).is_none() { return Err(error("assessment")); }
    let source = |id: &str| sources.iter().rev().find(|s| s.str_or("id", "") == id);
    let citations = |ids: Option<&Value>, dated: bool| -> Option<Vec<String>> {
        let ids = arr(ids)?;
        if ids.iter().any(|id| id.as_str().is_none_or(|s| source(s).is_none())) { return None; }
        if dated && !ids.iter().any(|id| source(id.as_str().unwrap()).is_some_and(|s| !s.str_or("publishedAt", "").is_empty())) { return None; }
        let mut out: Vec<String> = Vec::new();
        for id in ids { let s = id.as_str().unwrap().to_string(); if !out.contains(&s) { out.push(s); } }
        Some(out)
    };
    let links = |ids: &[String]| ids.iter().map(|id| source_link(source(id).unwrap())).collect::<Vec<_>>().join(" ");
    let team = required(raw.get("team"), "team assessment")?;
    let governance = required(raw.get("governance"), "governance assessment")?;
    let team_sources = citations(raw.get("sources"), false).unwrap_or_default();
    let track_record: Vec<(String, String, Vec<String>)> = track.iter().filter_map(|row| {
        let commitment = words(row.get("commitment"), 2400);
        let outcome = words(row.get("outcome"), 2400);
        let ids = citations(row.get("sources"), true)?;
        (!commitment.is_empty() && !outcome.is_empty()).then_some((commitment, outcome, ids))
    }).collect();
    let mut revision_triggers = Vec::new();
    for row in triggers {
        if !phase2 { if let Some(s) = row.as_str() { revision_triggers.push(Value::from(required(Some(&Value::from(s)), "revision trigger")?)); continue; } }
        let comparator = row.get("comparator").and_then(Value::as_str).unwrap_or("");
        let threshold = row.get("threshold");
        let by_date = read_day(row.get("byDate"));
        let happens = comparator == "happens";
        let threshold_ok = if happens { matches!(threshold, Some(Value::Null)) && matches!(row.get("unit"), Some(Value::Null)) } else { finite(threshold).is_some() };
        if !["<", "<=", ">", ">=", "happens"].contains(&comparator) || !threshold_ok || by_date.is_none() || !is_str_in(row.get("direction"), &["up", "down"]) {
            return Err(error("revision trigger"));
        }
        let unit = words(row.get("unit"), 80);
        revision_triggers.push(obj! {"id" => required(row.get("id"), "revision trigger")?, "metric" => required(row.get("metric"), "revision trigger")?,
            "comparator" => comparator, "threshold" => threshold.cloned().unwrap_or_default(), "unit" => if unit.is_empty() { Value::Null } else { unit.into() },
            "byDate" => by_date.unwrap(), "direction" => row.get("direction").cloned().unwrap()});
    }
    let forecast_impact = required(raw.get("forecastImpact"), "forecast impact")?;
    let evidence_gap = words(raw.get("evidenceGaps"), 2400);
    let leadership = obj! {"team" => team.as_str(), "governance" => governance.as_str(), "forecastImpact" => forecast_impact.as_str(), "evidenceGaps" => evidence_gap.as_str(),
        "sources" => Value::Array(team_sources.iter().map(Value::from).collect()),
        "trackRecord" => Value::Array(track_record.iter().map(|(c, o, s)| obj! {"commitment" => c.as_str(), "outcome" => o.as_str(), "sources" => Value::Array(s.iter().map(Value::from).collect())}).collect()),
        "revisionTriggers" => Value::Array(revision_triggers.clone())};
    let gaps: Vec<String> = [
        evidence_gap.clone(),
        if team_sources.is_empty() { "The team and governance assessment lacks registered sources and has been omitted.".into() } else { String::new() },
        if track_record.len() < track.len() { "Some commitment comparisons could not be verified from their registered, dated sources and have been omitted.".into() } else { String::new() },
        if track_record.len() < 2 { "Fewer than two sourced commitment comparisons were available.".into() } else { String::new() },
    ].into_iter().filter(|s| !s.is_empty()).collect();
    let record: Vec<String> = track_record.iter().map(|(c, o, s)| format!("- **Commitment:** {c} **Outcome:** {o} {}", links(s))).collect();
    let mut parts = vec!["## Leadership and execution".to_string()];
    if !team_sources.is_empty() {
        parts.push(format!("**Sector expertise and responsibilities.** {team}"));
        parts.push(format!("**Incentives, capital allocation and succession.** {governance} {}", links(&team_sources)));
    }
    if !record.is_empty() { parts.push(format!("**Commitments versus results**\n{}", record.join("\n"))); }
    parts.push(format!("**Effect on the 2030 forecast.** {forecast_impact}"));
    parts.push(format!("**What would change the forecast**\n{}", revision_triggers.iter().map(|t| format!("- {}", trigger_test(t))).collect::<Vec<_>>().join("\n")));
    if !gaps.is_empty() { parts.push(format!("**Evidence limits.** {}", gaps.join(" "))); }
    Ok((leadership, parts.join("\n\n")))
}

fn expert_views_section(raw: Option<&Value>, sources: &[Value], at: i64) -> (Option<Value>, String) {
    let source = |id: &str| sources.iter().rev().find(|s| s.str_or("id", "") == id);
    let views: Vec<Value> = raw.and_then(|r| arr(r.get("views"))).map(|v| v.iter().take(4).cloned().collect()).unwrap_or_default();
    let type_label = |t: &str| match t { "consensus" => Some("Analyst consensus"), "analyst" => Some("Analyst view"), "industry" => Some("Industry forecast"), _ => None };
    let verified: Vec<Value> = views.iter().filter_map(|view| {
        let attribution = words(view.get("attribution"), 200);
        let horizon = words(view.get("horizon"), 160);
        let forecast = words(view.get("forecast"), 1000);
        let comparison = words(view.get("ledgerComparison"), 1600);
        let date = words(view.get("date"), 80);
        let timestamp = js::date_parse(&date);
        let t = view.get("type").and_then(Value::as_str)?;
        type_label(t)?;
        let basis = view.str_or("dateBasis", "");
        let ids = arr(view.get("sources"))?;
        if attribution.is_empty() || horizon.is_empty() || forecast.is_empty() || comparison.is_empty() || !js::real_day(&date) || timestamp.is_none_or(|ts| ts > at)
            || (basis != "published" && basis != "snapshot") || ids.is_empty() { return None; }
        let mut unique: Vec<String> = Vec::new();
        for id in ids { let s = crate::json::js_string(id); if !unique.contains(&s) { unique.push(s); } }
        if ids.iter().any(|id| id.as_str().is_none_or(|s| source(s).is_none())) { return None; }
        if basis == "published" && !unique.iter().any(|id| source(id).is_some_and(|s| s.str_or("publishedAt", "") == date)) { return None; }
        let rationale = words(view.get("rationale"), 1200);
        Some(obj! {"type" => t, "attribution" => attribution, "date" => date.as_str(), "dateBasis" => basis, "horizon" => horizon, "forecast" => forecast,
            "rationale" => if rationale.is_empty() { Value::Null } else { rationale.into() }, "ledgerComparison" => comparison,
            "sources" => Value::Array(unique.into_iter().map(Value::from).collect())})
    }).collect();
    let entries: Vec<String> = verified.iter().map(|v| {
        let kind = type_label(v.str_or("type", "")).unwrap_or("");
        let rationale = v.get("rationale").and_then(Value::as_str).unwrap_or("The public source did not disclose its reasoning.");
        let links = list(v.get("sources")).iter().map(|id| source_link(source(id.as_str().unwrap_or("")).unwrap())).collect::<Vec<_>>().join(" ");
        format!("### {kind} · {}\n\n**{} {} · {}.** {} {links}\n\n**Source rationale.** {rationale}\n\n**Ledger comparison.** {}",
            v.str_or("attribution", ""), if v.str_or("dateBasis", "") == "snapshot" { "Observed" } else { "Published" }, v.str_or("date", ""), v.str_or("horizon", ""), v.str_or("forecast", ""), v.str_or("ledgerComparison", ""))
    }).collect();
    let evidence_gap = words(raw.and_then(|r| r.get("evidenceGap")), 800);
    let mut parts = vec!["## Market expert comparisons".to_string()];
    parts.extend(entries.iter().cloned());
    if entries.len() < views.len() { parts.push("Some external forecasts were omitted because their sources or dates could not be verified from the report.".into()); }
    if !evidence_gap.is_empty() { parts.push(evidence_gap.clone()); } else if entries.is_empty() { parts.push("No usable public expert forecast was captured for this update.".into()); }
    let expert_views = raw.and_then(|r| arr(r.get("views"))).map(|_| obj! {"evidenceGap" => evidence_gap, "views" => Value::Array(verified)});
    (expert_views, parts.join("\n\n"))
}

fn method_label(m: &str) -> &str { match m { "pe" => "P/E", "evEbitda" => "EV/EBITDA", "evFcf" => "EV/free cash flow", "ptbv" => "P/TBV", _ => "unavailable" } }

fn valuation_revision(previous: &Value, current: &Value) -> String {
    let pv = previous.get("valuation").cloned().unwrap_or_default();
    let cv = current.get("valuation").cloned().unwrap_or_default();
    let (Some(before), Some(after)) = (pv.get("base").filter(|b| b.truthy()), cv.get("base").filter(|b| b.truthy())) else { return String::new() };
    if previous.get("baseTarget").is_none() || current.get("baseTarget").is_none() { return String::new(); }
    let (pm, cm) = (pv.str_or("method", ""), cv.str_or("method", ""));
    if pm != cm { return format!("The base valuation method changed from {} to {}.", method_label(pm), method_label(cm)); }
    let floor = |c: &Value| c.str_or("kind", "") == "floor";
    if floor(before) != floor(after) {
        return format!("The base valuation changed from an {} to an {}.", if floor(before) { "asset floor" } else { "operating case" }, if floor(after) { "asset floor" } else { "operating case" });
    }
    let title = |k: &str| match k {
        "metric2030" => match cm { "pe" => "2030 net income", "evEbitda" => "2030 EBITDA", _ => "2030 unlevered free cash flow" },
        "multiple" => "valuation multiple", "netDebt2030" => "2030 net debt", "dilutedShares2030" => "2030 diluted shares", "netCash2030" => "2030 net cash", _ => "residual asset value",
    };
    let keys: &[&str] = if floor(after) { &["netCash2030", "residual", "dilutedShares2030"] } else if cm == "pe" { &["metric2030", "multiple", "dilutedShares2030"] } else { &["metric2030", "multiple", "netDebt2030", "dilutedShares2030"] };
    let changed: Vec<&str> = keys.iter().copied().filter(|k| before.get(k) != after.get(k) || before.get(k).and_then(Value::as_f64).is_some_and(f64::is_nan)).collect();
    if changed.is_empty() { return "The inputs to the 2030 base target were unchanged.".into(); }
    let fmt = |k: &str, n: f64| match k { "multiple" => format!("{}×", js::num_text(n)), "dilutedShares2030" => format::number(n, 0, 2, true), _ => format::currency(n, 0, 2) };
    let num = |c: &Value, k: &str| c.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
    format!("Inputs that changed in the 2030 base target: {}.", changed.iter().map(|k| format!("{} from {} to {}", title(k), fmt(k, num(before, k)), fmt(k, num(after, k)))).collect::<Vec<_>>().join(", "))
}

/// Source IDs that a report's structured fields or bracketed prose citations refer to: (all, structured, required).
fn referenced_source_ids(raw: &Value, known: &[String]) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut required: Vec<String> = Vec::new();
    let push = |set: &mut Vec<String>, id: &str| { if known.iter().any(|k| k == id) && !set.iter().any(|x| x == id) { set.push(id.to_string()); } };
    for d in read_dispositions(raw.get("dispositions")) { push(&mut required, d.str_or("sourceId", "")); }
    for id in list(read_market_move(raw.get("marketMove")).get("sourceIds")) { push(&mut required, id.as_str().unwrap_or("")); }
    let mut structured = required.clone();
    let add_list = |set: &mut Vec<String>, l: Option<&Value>| { for id in list(l) { if let Some(s) = id.as_str() { push(set, s); } } };
    let leadership = raw.get("leadership");
    add_list(&mut structured, leadership.and_then(|l| l.get("sources")));
    for row in list(leadership.and_then(|l| l.get("trackRecord"))) { add_list(&mut structured, row.get("sources")); }
    for v in list(raw.get("expertViews").and_then(|e| e.get("views"))) { add_list(&mut structured, v.get("sources")); }
    add_list(&mut structured, raw.get("market").and_then(|m| m.get("sources")));
    for f in list(raw.get("factors")) { add_list(&mut structured, f.get("sources")); }
    for r in list(raw.get("watchRows")) { add_list(&mut structured, r.get("sourceIds")); }
    for n in CASES { add_list(&mut structured, Some(&Value::Array(vec![raw.get("valuation").and_then(|v| v.get(n)).and_then(|c| c.get("residualSourceId")).cloned().unwrap_or_default()]))); }
    add_list(&mut structured, Some(&Value::Array(vec![raw.get("outsideView").and_then(|o| o.get("classSource")).cloned().unwrap_or_default()])));
    let mut all = structured.clone();
    let prose: Vec<&str> = [raw.get("summary"), raw.get("changed"), raw.get("why"), raw.get("report"), raw.get("risks"),
        raw.get("valuation").and_then(|v| v.get("assumptions")), raw.get("valuation").and_then(|v| v.get("crossCheck"))]
        .into_iter().filter_map(|v| v.and_then(Value::as_str)).collect();
    let prose = prose.join("\n");
    for id in known {
        if all.contains(id) { continue; }
        if cited_in_brackets(&prose, id) { all.push(id.clone()); }
    }
    (all, structured, required)
}

/// `\[(?:[^\]]*,\s*)?ID(?:\s*,[^\]]*)?\]`: the ID alone in brackets or as one of a comma-separated list.
fn cited_in_brackets(prose: &str, id: &str) -> bool {
    let escaped: String = id.chars().map(|c| if ".*+?^${}()|[]\\".contains(c) { format!("\\{c}") } else { c.to_string() }).collect();
    crate::regex::Regex::new(&format!(r"\[(?:[^\]]*,\s*)?{escaped}(?:\s*,[^\]]*)?\]"), "").is_ok_and(|r| r.is_match(prose))
}

/// Deduplicates, and trims when allowed or lossless, an oversized source register.
fn resolve_raw_sources(raw: &Value, at: i64, prune: bool) -> R<(Vec<Value>, Option<String>)> {
    let original = list(raw.get("sources"));
    if original.len() <= MAX_RESEARCH_SOURCES { return Ok((original, None)); }
    let mut deduped: Vec<Value> = Vec::new();
    for s in &original {
        let Some(id) = s.get("id").and_then(Value::as_str).filter(|i| !i.is_empty()) else { continue };
        if !deduped.iter().any(|d| d.str_or("id", "") == id) { deduped.push(s.clone()); }
    }
    if deduped.len() <= MAX_RESEARCH_SOURCES { return Ok((deduped, None)); }
    let known: Vec<String> = deduped.iter().map(|s| s.str_or("id", "").to_string()).collect();
    let (cited, structured, required) = referenced_source_ids(raw, &known);
    if !cited.is_empty() && cited.len() <= MAX_RESEARCH_SOURCES {
        let kept: Vec<Value> = deduped.iter().filter(|s| cited.iter().any(|c| c == s.str_or("id", ""))).cloned().collect();
        if !kept.is_empty() && kept.len() <= MAX_RESEARCH_SOURCES { return Ok((kept, None)); }
    }
    if !prune || required.len() > MAX_RESEARCH_SOURCES { return Err(bad(format!("The report exceeded the {MAX_RESEARCH_SOURCES}-source limit."))); }
    let score = |s: &Value| -> i64 {
        let published = s.get("publishedAt").and_then(Value::as_str).map(|p| p.chars().take(10).collect::<String>()).unwrap_or_default();
        let ts = if published.len() == 10 && published.as_bytes()[4] == b'-' && published.as_bytes()[7] == b'-' && published.chars().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit()) { js::date_parse(&published) } else { None };
        let recent = ts.is_some_and(|t| t <= at && at - t <= 14 * 86_400_000);
        let primary = matches!(s.str_or("kind", ""), "filing" | "ir") && ts.is_some();
        let id = s.str_or("id", "");
        let has = |set: &[String]| set.iter().any(|x| x == id);
        (if has(&required) { 32 } else { 0 }) + (if has(&structured) { 16 } else { 0 }) + (if has(&cited) { 8 } else { 0 }) + (if primary { 4 } else { 0 }) + (if recent { 2 } else { 0 }) + (if ts.is_some() { 1 } else { 0 })
    };
    let mut ranked = deduped.clone();
    let published = |s: &Value| match s.get("publishedAt") { None | Some(Value::Null) => String::new(), Some(v) => crate::json::js_string(v) };
    ranked.sort_by(|a, b| score(b).cmp(&score(a)).then_with(|| js_compare(&published(b), &published(a))));
    let keep: Vec<String> = ranked.iter().take(MAX_RESEARCH_SOURCES).map(|s| s.str_or("id", "").to_string()).collect();
    let list: Vec<Value> = deduped.iter().filter(|s| keep.iter().any(|k| k == s.str_or("id", ""))).cloned().collect();
    let note = format!("Trimmed {} older secondary sources to stay within the {MAX_RESEARCH_SOURCES}-source limit.", deduped.len() - keep.len());
    Ok((list, Some(note)))
}

/// `a.localeCompare(b)` for the dates and IDs compared here (ASCII): case-insensitive first, lower before upper.
pub fn js_compare(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| b.cmp(a))
}

pub struct Evidence { pub ids: Vec<String>, pub issues: Vec<String>, pub sources: Vec<Value>, pub new_sources: Vec<Value> }

fn read_research_sources(raw: &[Value], at: i64) -> Evidence {
    let mut ids: Vec<String> = Vec::new();
    let mut issues = Vec::new();
    let mut sources = Vec::new();
    for s in raw {
        let Some(url) = s.get("url").and_then(Value::as_str).and_then(Url::parse) else {
            issues.push("An invalid source URL requires review.".to_string()); continue;
        };
        let id = s.get("id");
        let id_text = id.map(crate::json::js_string).unwrap_or_default();
        if url.protocol() != "https:" || !url.username.is_empty() || !url.password.is_empty() || !id.is_some_and(Value::truthy) || ids.contains(&id_text)
            || s.get("title").and_then(Value::as_str).is_none_or(|t| t.trim().is_empty()) || !is_str_in(s.get("kind"), &["filing", "ir", "news", "market"]) {
            issues.push("An unsafe, duplicated or incomplete source requires review.".to_string()); continue;
        }
        ids.push(id_text);
        let mut date = s.get("publishedAt").and_then(Value::as_str).unwrap_or("").to_string();
        // /^\d{4}-\d{2}-\d{2}T/ with a parseable date reads as its UTC day.
        let b = date.as_bytes();
        if b.len() > 10 && b[10] == b'T' && b[..10].iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() }) {
            if let Some(t) = js::date_parse(&date) { date = js::iso(t)[..10].to_string(); }
        }
        if !js::real_day(&date) { date = String::new(); }
        // The ID stays taken even when the source is dropped as future-dated.
        if !date.is_empty() && js::date_parse(&date).is_some_and(|t| t > at) { issues.push(format!("Future-dated source {} requires review.", crate::json::js_string(id.unwrap()))); continue; }
        sources.push(obj! {"id" => id.cloned().unwrap(), "title" => s.get("title").cloned().unwrap(), "url" => url.href(), "kind" => s.get("kind").cloned().unwrap(), "publishedAt" => date});
    }
    Evidence { ids, issues, new_sources: sources.clone(), sources }
}

const UNDERWRITE_FIELDS: [&str; 7] = ["name", "summary", "changed", "why", "report", "risks", "confidence"];

fn check_underwrite(raw: &Value, symbol: &str) -> R<()> {
    if raw.get("symbol").and_then(Value::as_str) != Some(symbol) || !symbol_ok(symbol) { return Err(bad("Research returned the wrong security.")); }
    for k in UNDERWRITE_FIELDS {
        let ok = raw.get(k).and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 40_000);
        if !ok { return Err(bad(format!("Research is missing {k}."))); }
    }
    if !is_str_in(raw.get("kind"), &["stock", "etf", "crypto"]) || !is_str_in(raw.get("status"), &["covered", "needsEvidence"])
        || !arr(raw.get("gaps")).is_some_and(|g| g.iter().all(|x| x.as_str().is_some())) || arr(raw.get("sources")).is_none() {
        return Err(bad("Research has an invalid evidence register."));
    }
    Ok(())
}

fn check_blocking_gaps(raw: &Value) -> R<()> {
    match raw.get("blockingGaps") {
        None => Ok(()),
        Some(v) if arr(Some(v)).is_some_and(|g| g.iter().all(|x| x.as_str().is_some())) => Ok(()),
        _ => Err(bad("Research has invalid material evidence gaps.")),
    }
}

fn model_blocking_gaps(raw: &Value) -> Vec<Value> {
    match raw.get("blockingGaps") {
        Some(v) if !v.is_null() => list(Some(v)),
        _ => if raw.str_or("status", "") == "needsEvidence" { list(raw.get("gaps")) } else { vec![] },
    }
}

fn read_underwrite(raw: &Value, symbol: &str, at: i64, evidence: &Evidence, phase2: bool, trimmed: Option<&str>) -> R<Map> {
    let mut r = Map::new();
    for k in UNDERWRITE_FIELDS { r.insert(k, raw.get(k).cloned().unwrap_or_default()); }
    let mut blocking = model_blocking_gaps(raw);
    blocking.extend(evidence.issues.iter().map(Value::from));
    let mut base_gaps = list(raw.get("gaps"));
    if let Some(t) = trimmed { base_gaps.push(t.into()); }
    base_gaps.extend(blocking.iter().cloned());
    let mut gaps: Vec<Value> = Vec::new();
    for g in base_gaps { if !gaps.contains(&g) { gaps.push(g); } }
    r.insert("symbol", symbol);
    r.insert("kind", raw.get("kind").cloned().unwrap_or_default());
    r.insert("status", raw.get("status").cloned().unwrap_or_default());
    r.insert("gaps", Value::Array(gaps));
    r.insert("blockingGaps", Value::Array(blocking));
    r.insert("sources", Value::Array(evidence.sources.clone()));
    r.insert("asOf", js::iso(at));
    r.insert("body", r.get("report").cloned().unwrap_or_default());
    let market = read_market(raw.get("market"), &evidence.ids);
    if let Some(m) = &market { r.insert("market", m.clone()); }
    r.insert("factors", Value::Array(read_factors(raw.get("factors"), &evidence.ids, phase2)?));
    r.insert("dispositions", Value::Array(read_dispositions(raw.get("dispositions"))));
    r.insert("allowances", Value::Array(read_allowances(raw.get("allowances"), phase2)));
    r.insert("marketMove", read_market_move(raw.get("marketMove")));
    if phase2 {
        r.insert("watchRows", Value::Array(read_watch_rows(raw.get("watchRows"))));
        r.insert("outsideView", read_outside_view(raw.get("outsideView")));
    }
    if let Some(m) = &market {
        if let (Some(implied), Some(stated)) = (m.get("impliedShare2030Pct").and_then(Value::as_f64), m.get("share2030Pct").and_then(Value::as_f64)) {
            if (implied - stated).abs() > 5.0 {
                if let Some(g) = r.get_mut("gaps").and_then(Value::as_array_mut) { g.push(format!("The 2030 forecast needs {}% of its market, not the {}% stated.", js::num_text(implied), js::num_text(stated)).into()); }
            }
        }
    }
    if symbol == "SPYG" { r.insert("kind", "etf"); }
    if symbol == "BTC" { r.insert("kind", "crypto"); }
    Ok(r)
}

fn render_underwrite(r: &mut Map, raw: &Value, at: i64, phase2: bool) -> R<()> {
    let leadership = raw.get("leadership");
    let track = leadership.and_then(|l| arr(l.get("trackRecord")));
    let triggers = leadership.and_then(|l| arr(l.get("revisionTriggers")));
    if track.is_some_and(|t| t.len() > 3) || triggers.is_some_and(|t| t.is_empty() || t.len() > 3) {
        return Err(bad("Research is missing valid leadership assessment."));
    }
    if r.get("kind").and_then(Value::as_str) != Some("stock") { return Ok(()); }
    let sources = list(r.get("sources"));
    let (lead, lead_md) = leadership_section(leadership, &sources, phase2)?;
    let (experts, experts_md) = expert_views_section(raw.get("expertViews"), &sources, at);
    r.insert("leadership", lead);
    if let Some(e) = experts { r.insert("expertViews", e); }
    let report = r.get("report").and_then(Value::as_str).unwrap_or("").to_string();
    r.insert("report", format!("{lead_md}\n\n{experts_md}\n\n---\n\n{report}"));
    Ok(())
}

/// A company report (Methods 1 and 2). Targets are recomputed from the stated inputs.
pub fn validate_report(raw: &Value, symbol: &str, previous: Option<&Value>, at: i64, prune: bool, watches: Option<&[Value]>) -> R<Value> {
    check_underwrite(raw, symbol)?;
    let (raw_sources, trimmed) = resolve_raw_sources(raw, at, prune)?;
    check_blocking_gaps(raw)?;
    let evidence = read_research_sources(&raw_sources, at);
    let model = raw.get("valuation").filter(|m| m.truthy());
    let Some(model) = model.filter(|m| is_str_in(m.get("method"), &["pe", "evEbitda", "evFcf", "unavailable"]) && m.get("assumptions").and_then(Value::as_str).is_some() && m.get("crossCheck").and_then(Value::as_str).is_some())
        else { return Err(bad("Research is missing its valuation model.")) };
    let phase2 = raw.get("watchRows").is_some() || raw.get("outsideView").is_some()
        || CASES.iter().any(|n| model.get(n).is_some_and(|c| c.get("kind").is_some() || c.get("probabilityPct").is_some()));
    let method = model.str_or("method", "").to_string();
    let valuation = obj! {"method" => method.as_str(), "assumptions" => model.get("assumptions").cloned().unwrap(), "crossCheck" => model.get("crossCheck").cloned().unwrap(),
        "bear" => read_case(model.get("bear"), phase2)?, "base" => read_case(model.get("base"), phase2)?, "bull" => read_case(model.get("bull"), phase2)?};
    let mut r = read_underwrite(raw, symbol, at, &evidence, phase2, trimmed.as_deref())?;
    r.insert("valuation", valuation.clone());
    let stock = r.get("kind").and_then(Value::as_str) == Some("stock");
    let weights = if phase2 && stock { scenario_weights(&valuation) } else { None };
    if phase2 && stock && weights.is_none() && (model_blocking_gaps(raw).is_empty() || CASES.iter().any(|n| !valuation.get(n).is_some_and(Value::is_null))) {
        return Err(bad("Scenario probabilities must be steps of 5, at least 5 each, sum to 100, with the base the most likely."));
    }
    render_underwrite(&mut r, raw, at, phase2)?;
    let sources = list(r.get("sources"));
    let primary = sources.iter().any(|s| !s.str_or("publishedAt", "").is_empty() && matches!(s.str_or("kind", ""), "filing" | "ir"));
    let recent = match watches {
        None => sources.iter().any(|s| { let p = s.str_or("publishedAt", ""); !p.is_empty() && js::date_parse(p).is_some_and(|t| at - t <= 14 * 86_400_000) }),
        Some(w) => register_checked(w, &list(r.get("watchRows"))),
    };
    let value = |n: &str| valuation.get(n).filter(|c| c.truthy()).and_then(|c| case_value(c, &method));
    let (bear, base, bull) = (value("bear"), value("base"), value("bull"));
    let blocking_empty = r.get("blockingGaps").and_then(Value::as_array).is_some_and(Vec::is_empty);
    let covered = r.get("status").and_then(Value::as_str) == Some("covered");
    let filled = |k: &str| valuation.get(k).and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    match (bear, base, bull) {
        (Some(lo), Some(mid), Some(hi)) if covered && stock && primary && recent && method != "unavailable" && filled("assumptions") && filled("crossCheck") && blocking_empty && lo <= mid && mid <= hi => {
            r.insert("bearTarget", lo);
            r.insert("baseTarget", mid);
            r.insert("bullTarget", hi);
            if let Some(w) = weights {
                r.insert("weights", weights_value(&w));
                r.insert("weightedValue", weighted_value(&[lo, mid, hi], &w));
                r.insert("tenPointShift", 0.10 * (lo - hi));
                if let Some(p) = previous {
                    let mut v = Value::Object(r);
                    add_probability_gaps(&mut v, p, &w);
                    r = v.as_object().cloned().unwrap();
                }
            }
        }
        _ => {
            r.insert("status", "needsEvidence");
            if r.get("gaps").and_then(Value::as_array).is_some_and(Vec::is_empty) {
                r.insert("gaps", Value::Array(vec!["A current primary-source underwrite and ordered, cross-checked valuation are required for a price target.".into()]));
            }
        }
    }
    let mut out = Value::Object(r);
    if let (Some(p), Some(now)) = (previous.and_then(|p| p.get("baseTarget")).and_then(Value::as_f64), out.get("baseTarget").and_then(Value::as_f64)) {
        out.set("previousTarget", p);
        if p > 0.0 { out.set("targetChangePct", (now / p - 1.0) * 100.0); }
        let revision = valuation_revision(previous.unwrap(), &out);
        if !revision.is_empty() { let why = format!("{}\n\n{revision}", out.str_or("why", "")); out.set("why", why); }
    }
    Ok(out)
}

pub fn is_equity_raise_price_row(row: &str) -> bool { row == "equityRaisePrice" || row == "override:equityRaisePrice" }

/// The register a review may cite: listed items plus the review's own new sources.
fn phase3_sources(raw: Option<&Value>, items: &[Value], at: i64) -> R<Evidence> {
    let Some(raw) = arr(raw).filter(|r| r.len() <= MAX_RESEARCH_SOURCES) else { return Err(bad("Research has an invalid evidence register.")) };
    let mut evidence = read_research_sources(raw, at);
    let mut sources: Vec<Value> = items.iter().map(|i| obj! {"id" => i.get("id").cloned().unwrap_or_default(), "url" => i.get("url").cloned().unwrap_or_default(),
        "title" => i.get("title").cloned().unwrap_or_default(), "kind" => i.get("kind").cloned().unwrap_or_default(),
        "publishedAt" => i.get("publishedAt").filter(|p| !p.is_null()).cloned().unwrap_or_else(|| "".into())}).collect();
    // A Map keyed by ID: a later item with the same ID replaces an earlier one in place.
    let mut dedup: Vec<Value> = Vec::new();
    for s in sources.drain(..) {
        if let Some(slot) = dedup.iter_mut().find(|d| d.get("id") == s.get("id")) { *slot = s; } else { dedup.push(s); }
    }
    for s in &evidence.sources {
        match dedup.iter().find(|d| d.get("id") == s.get("id")) {
            Some(item) if register_url(item.str_or("url", "")) != register_url(s.str_or("url", "")) => evidence.issues.push("A source ID was reused for a different document.".into()),
            Some(_) => {}
            None => dedup.push(s.clone()),
        }
    }
    evidence.ids = dedup.iter().map(|s| crate::json::js_string(s.get("id").unwrap_or(&Value::Null))).collect();
    evidence.sources = dedup;
    Ok(evidence)
}

fn phase3_text(v: Option<&Value>, error: &str) -> R<String> {
    match v.and_then(Value::as_str) { Some(s) if !s.trim().is_empty() && s.encode_utf16().count() <= 40_000 => Ok(s.to_string()), _ => Err(bad(error)) }
}

fn phase3_ids(v: Option<&Value>, error: &str) -> R<Vec<Value>> {
    let Some(a) = arr(v) else { return Err(bad(error)) };
    if a.iter().any(|id| id.as_str().is_none_or(|s| s.trim().is_empty() || s.encode_utf16().count() > 120)) { return Err(bad(error)); }
    let mut out: Vec<Value> = Vec::new();
    for id in a { if !out.contains(id) { out.push(id.clone()); } }
    Ok(out)
}

fn read_row_address(raw: &Value, error: &str) -> R<Map> {
    let row = raw.get("row");
    let year = raw.get("year");
    let ok_row = row.and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    let ok_year = matches!(year, Some(Value::Null)) || year.and_then(Value::as_f64).is_some_and(|y| y.fract() == 0.0 && y.is_finite());
    if !ok_row || !is_str_in(raw.get("case"), &CASES) || !ok_year { return Err(bad(error)); }
    let mut m = Map::new();
    m.insert("row", row.cloned().unwrap());
    m.insert("year", year.cloned().unwrap());
    m.insert("case", raw.get("case").cloned().unwrap());
    Ok(m)
}

/// A Method 3 routine review. Deltas are checked against the stored rows by `deltas::apply_deltas`.
pub fn validate_routine(raw: &Value, at: i64, items: &[Value], flagged: bool) -> R<Value> {
    let evidence = phase3_sources(raw.get("sources"), items, at)?;
    if let Some(issue) = evidence.issues.first() { return Err(bad(issue.clone())); }
    let changed = phase3_text(raw.get("changed"), "Research is missing changed.")?;
    let why = phase3_text(raw.get("why"), "Research is missing why.")?;
    let dispositions = read_dispositions(raw.get("dispositions"));
    let watch_rows = read_watch_rows(raw.get("watchRows"));
    let factors = read_factors(raw.get("factors"), &evidence.ids, true)?;
    let market_move = read_market_move(raw.get("marketMove"));
    let len = |k: &str| arr(raw.get(k)).map(Vec::len);
    if len("dispositions") != Some(dispositions.len()) || len("watchRows") != Some(watch_rows.len()) || len("factors") != Some(factors.len()) {
        return Err(bad("A routine review needs valid dispositions, watch rows and factors."));
    }
    if flagged && market_move.is_null() { return Err(bad("A flagged market move needs an explanation.")); }
    if !matches!(raw.get("marketMove"), Some(Value::Null)) && market_move.is_null() { return Err(bad("A routine review needs a valid market move or null.")); }
    let error = "A routine delta needs a row, year, case, numeric from and to values, and registered source IDs.";
    let Some(raw_deltas) = arr(raw.get("deltas")) else { return Err(bad(error)) };
    let mut deltas = Vec::new();
    for d in raw_deltas {
        let mut m = read_row_address(d, error)?;
        if is_equity_raise_price_row(m.get("row").and_then(Value::as_str).unwrap_or("")) { return Err(bad("A routine delta cannot change the equity issue price.")); }
        let evidence_ids = phase3_ids(d.get("evidenceIds"), error)?;
        let id_ok = |k: &str| match d.get(k) { Some(Value::Null) => true, Some(Value::String(s)) => !s.trim().is_empty(), _ => false };
        if finite(d.get("from")).is_none() || finite(d.get("to")).is_none() || evidence_ids.is_empty() || !id_ok("factorId") || !id_ok("reversesId") { return Err(bad(error)); }
        m.insert("from", d.get("from").cloned().unwrap());
        m.insert("to", d.get("to").cloned().unwrap());
        m.insert("evidenceIds", Value::Array(evidence_ids));
        m.insert("factorId", d.get("factorId").cloned().unwrap());
        m.insert("reversesId", d.get("reversesId").cloned().unwrap());
        deltas.push(Value::Object(m));
    }
    Ok(obj! {"changed" => changed, "why" => why, "sources" => Value::Array(evidence.new_sources), "dispositions" => Value::Array(dispositions),
        "watchRows" => Value::Array(watch_rows), "factors" => Value::Array(factors), "marketMove" => market_move, "deltas" => Value::Array(deltas)})
}

/// One answer for every listed row difference between two estimates.
pub fn validate_reconcile(raw: &Value, differences: &[Value]) -> R<Vec<Value>> {
    let error = "Reconciliation needs one answer for every listed row.";
    let Some(rows) = raw.get("rows").and_then(Value::as_array) else { return Err(bad(error)) };
    let key = |r: &Value| Value::Array(vec![r.get("row").cloned().unwrap_or_default(), r.get("year").cloned().unwrap_or_default(), r.get("case").cloned().unwrap_or_default()]).to_json();
    let mut missing: Vec<String> = Vec::new();
    for d in differences { let k = key(d); if !missing.contains(&k) { missing.push(k); } }
    let mut out = Vec::new();
    for item in rows {
        let mut address = read_row_address(item, error)?;
        let k = key(&Value::Object(address.clone()));
        let Some(i) = missing.iter().position(|m| *m == k) else { return Err(bad(error)) };
        missing.remove(i);
        let invalid = "Reconciliation needs an A, B, value or unresolved answer with the required evidence.";
        let evidence = phase3_ids(item.get("evidenceIds"), invalid)?;
        let supports = item.get("supports").and_then(Value::as_str).unwrap_or("");
        let value = item.get("value");
        let value_ok = if supports == "value" { finite(value).is_some() } else { matches!(value, Some(Value::Null)) };
        if !["A", "B", "value", "unresolved"].contains(&supports) || !value_ok || (supports != "unresolved" && evidence.is_empty()) { return Err(bad(invalid)); }
        address.insert("supports", supports);
        address.insert("value", value.cloned().unwrap());
        address.insert("evidenceIds", Value::Array(evidence));
        out.push(Value::Object(address));
    }
    if !missing.is_empty() { return Err(bad(error)); }
    Ok(out)
}

fn path_numbers(raw: &Value, fields: &[&str], error: &str, into: &mut Map) -> R<()> {
    for k in fields { let n = finite(raw.get(k)).ok_or_else(|| bad(error))?; into.insert(*k, n); }
    Ok(())
}

fn optional_number(v: Option<&Value>, error: &str) -> R<Option<f64>> {
    match v { None | Some(Value::Null) => Ok(None), Some(x) => finite(Some(x)).map(Some).ok_or_else(|| bad(error)) }
}

fn actual_m3(raw: &Value, filings: &[String]) -> R<Map> {
    let error = "A reported fiscal year needs dated primary evidence and valid, USD-denominated actuals.";
    let Some(fye) = read_day(raw.get("fiscalYearEnd")) else { return Err(bad(error)) };
    if raw.get("currency").and_then(Value::as_str) != Some("USD") { return Err(bad(error)); }
    let ids = phase3_ids(raw.get("sourceIds"), error)?;
    if !ids.iter().any(|id| filings.iter().any(|f| Some(f.as_str()) == id.as_str())) { return Err(bad(error)); }
    let mut m = Map::new();
    m.insert("fiscalYearEnd", fye);
    m.insert("currency", "USD");
    m.insert("sourceIds", Value::Array(ids));
    path_numbers(raw, &["netIncome", "buybacks", "dividends", "dilutedShares"], error, &mut m)?;
    if m.get("dilutedShares").and_then(Value::as_f64).unwrap_or(0.0) <= 0.0 { return Err(bad(error)); }
    Ok(m)
}

fn operating_actual(raw: &Value, filings: &[String]) -> R<Map> {
    let error = "An operating actual needs valid financial rows.";
    let mut m = actual_m3(raw, filings)?;
    path_numbers(raw, &["revenue", "operatingProfit", "freeCashFlow", "stockComp", "capex", "equityRaised", "otherCashUses", "netDebt"], error, &mut m)?;
    put(&mut m, "ebitda", optional_number(raw.get("ebitda"), error)?.map(Value::from));
    put(&mut m, "unleveredFcf", optional_number(raw.get("unleveredFcf"), error)?.map(Value::from));
    Ok(m)
}

fn bank_actual(raw: &Value, filings: &[String]) -> R<Map> {
    let mut m = actual_m3(raw, filings)?;
    path_numbers(raw, &["tangibleBook"], "A bank actual needs tangible book.", &mut m)?;
    Ok(m)
}

fn fiscal_year(day: &str) -> f64 { day.get(..4).and_then(|y| y.parse().ok()).unwrap_or(f64::NAN) }

fn forecast_m3(raw: &Value, expected: f64) -> R<Map> {
    let error = "Forecast years must run consecutively from the last reported fiscal year through FY2030.";
    let fye = read_day(raw.get("fiscalYearEnd")).filter(|d| fiscal_year(d) == expected).ok_or_else(|| bad(error))?;
    let mut m = Map::new();
    m.insert("fiscalYearEnd", fye);
    path_numbers(raw, &["buybacks", "shareChangePct"], "A forecast needs buybacks and share change.", &mut m)?;
    Ok(m)
}

fn read_drivers(raw: Option<&Value>) -> R<Vec<Value>> {
    let error = "A driver needs a unique ID, a name, a unit and numeric observations for unique years.";
    let Some(raw) = arr(raw) else { return Err(bad(error)) };
    let mut ids: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for d in raw {
        let id = phase3_text(d.get("id"), error)?;
        let name = phase3_text(d.get("name"), error)?;
        let unit = phase3_text(d.get("unit"), error)?;
        let Some(values) = arr(d.get("values")) else { return Err(bad(error)) };
        if ids.contains(&id) { return Err(bad(error)); }
        ids.push(id.clone());
        let mut map = Map::new();
        for e in values {
            let year = e.get("year").and_then(Value::as_f64).filter(|y| y.fract() == 0.0 && y.is_finite());
            let value = finite(e.get("value"));
            let (Some(y), Some(v)) = (year, value) else { return Err(bad(error)) };
            let k = js::num_text(y);
            if map.contains_key(&k) { return Err(bad(error)); }
            map.insert(k, v);
        }
        out.push(obj! {"id" => id, "name" => name, "unit" => unit, "values" => Value::Object(map)});
    }
    Ok(out)
}

const INVALID_FRESH_PATH: &str = "The estimate needs an operating or bank path through FY2030.";

fn read_path_m3(raw: Option<&Value>, sources: &[Value], at: i64) -> R<(Value, Vec<Value>)> {
    let error = INVALID_FRESH_PATH;
    let raw = raw.filter(|r| r.truthy()).ok_or_else(|| bad(error))?;
    let (Some(forecasts), Some(history)) = (arr(raw.get("forecasts")), arr(raw.get("history"))) else { return Err(bad(error)) };
    let primary: Vec<&Value> = sources.iter().filter(|s| !s.str_or("publishedAt", "").is_empty() && matches!(s.str_or("kind", ""), "filing" | "ir")).collect();
    let primary_ids: Vec<String> = primary.iter().map(|s| crate::json::js_string(s.get("id").unwrap_or(&Value::Null))).collect();
    let filing_ids: Vec<String> = primary.iter().filter(|s| s.str_or("kind", "") == "filing").map(|s| crate::json::js_string(s.get("id").unwrap_or(&Value::Null))).collect();
    let drivers = read_drivers(raw.get("drivers"))?;
    let actual_year = |actual: &Map| -> R<f64> {
        let fye = actual.get("fiscalYearEnd").and_then(Value::as_str).unwrap_or("");
        let year = fiscal_year(fye);
        if js::date_parse(fye).is_none_or(|t| t > at) || forecasts.len() as f64 != 2030.0 - year || year >= 2030.0 { return Err(bad(error)); }
        Ok(year)
    };
    let read_history = |bank: bool, year: f64| -> R<Vec<Value>> {
        let mut seen: Vec<f64> = Vec::new();
        let mut rows = Vec::new();
        for row in history {
            let mut a = if bank { bank_actual(row, &filing_ids)? } else { operating_actual(row, &filing_ids)? };
            let reported = fiscal_year(a.get("fiscalYearEnd").and_then(Value::as_str).unwrap_or(""));
            if reported >= year || seen.contains(&reported) { return Err(bad("History must contain distinct fiscal years earlier than the last reported year.")); }
            seen.push(reported);
            a.insert("unverified", true);
            rows.push(Value::Object(a));
        }
        rows.sort_by(|a, b| a.str_or("fiscalYearEnd", "").cmp(b.str_or("fiscalYearEnd", "")));
        Ok(rows)
    };
    let kind = raw.str_or("kind", "");
    if kind == "bank" {
        let actual = bank_actual(raw.get("actual").unwrap_or(&Value::Null), &primary_ids)?;
        let year = actual_year(&actual)?;
        let mut rows = Vec::new();
        for (i, row) in forecasts.iter().enumerate() {
            let mut m = forecast_m3(row, year + i as f64 + 1.0)?;
            path_numbers(row, &["rotePct", "payoutPct"], "A bank forecast needs ROTE and payout.", &mut m)?;
            rows.push(Value::Object(m));
        }
        let path = obj! {"kind" => "bank", "actual" => Value::Object(actual), "forecasts" => Value::Array(rows), "drivers" => Value::Array(drivers)};
        return Ok((path, read_history(true, year)?));
    }
    if kind != "operating" { return Err(bad(error)); }
    let actual = operating_actual(raw.get("actual").unwrap_or(&Value::Null), &primary_ids)?;
    let year = actual_year(&actual)?;
    let mut rows = Vec::new();
    for (i, row) in forecasts.iter().enumerate() {
        let mut m = forecast_m3(row, year + i as f64 + 1.0)?;
        path_numbers(row, &["revenueGrowthPct", "operatingMarginPct", "netMarginPct", "fcfMarginPct", "stockCompPct", "capexPct", "dividends", "equityRaised", "otherCashUses"], error, &mut m)?;
        put(&mut m, "ebitdaMarginPct", Some(opt_or_undefined(optional_number(row.get("ebitdaMarginPct"), error)?)).flatten());
        put(&mut m, "unleveredFcfMarginPct", Some(opt_or_undefined(optional_number(row.get("unleveredFcfMarginPct"), error)?)).flatten());
        put(&mut m, "equityRaisePrice", Some(opt_or_undefined(optional_number(row.get("equityRaisePrice"), error)?)).flatten());
        rows.push(Value::Object(m));
    }
    let path = obj! {"kind" => "operating", "actual" => Value::Object(actual), "forecasts" => Value::Array(rows), "drivers" => Value::Array(drivers)};
    Ok((path, read_history(false, year)?))
}

fn opt_or_undefined(v: Option<f64>) -> Option<Value> { v.map(Value::from) }

fn read_fresh_case(raw: Option<&Value>, method: &str, known: &[String], name: &str) -> R<Value> {
    let error = "Every scenario needs a valid kind, defining event, probability and overrides.";
    let raw = raw.cloned().unwrap_or(Value::Null);
    let defining = phase3_text(raw.get("definingEvent"), error)?;
    let probability = finite(raw.get("probabilityPct"));
    let overrides_raw = arr(raw.get("overrides"));
    let (Some(probability), Some(overrides_raw)) = (probability, overrides_raw) else { return Err(bad(error)) };
    if name == "base" && !overrides_raw.is_empty() { return Err(bad(error)); }
    let mut overrides = Vec::new();
    for e in overrides_raw {
        let year_ok = e.get("year").and_then(Value::as_f64).is_some_and(|y| y.fract() == 0.0 && y.is_finite());
        if e.get("row").and_then(Value::as_str).is_none() || !year_ok || finite(e.get("value")).is_none() {
            return Err(bad("An override must name a forecast year and a numeric input row."));
        }
        overrides.push(obj! {"row" => e.get("row").cloned().unwrap(), "year" => e.get("year").cloned().unwrap(), "value" => e.get("value").cloned().unwrap()});
    }
    let kind = raw.str_or("kind", "");
    if kind == "floor" {
        let residual = finite(raw.get("residual"));
        let source = raw.get("residualSourceId");
        let source_ok = match source { Some(Value::Null) => true, Some(Value::String(s)) => known.iter().any(|k| k == s), _ => false };
        let has_source = source.is_some_and(Value::truthy);
        if !matches!(raw.get("exit"), Some(Value::Null)) || residual.is_none_or(|r| r < 0.0) || !source_ok || (residual.unwrap() > 0.0 && !has_source) {
            return Err(bad("A floor case needs a nonnegative residual and a source for any positive residual."));
        }
        return Ok(obj! {"kind" => "floor", "probabilityPct" => probability, "definingEvent" => defining, "overrides" => Value::Array(overrides),
            "residual" => residual.unwrap(), "residualSourceId" => source.cloned().unwrap()});
    }
    if kind != "operating" { return Err(bad(error)); }
    let exit_error = "An operating case needs numeric exit-growth inputs and registered adjustment sources.";
    let exit = raw.get("exit").filter(|e| e.truthy());
    let present = |k: &str| raw.get(k).is_some_and(|v| !v.is_null());
    let Some(exit) = exit.filter(|_| !present("residual") && !present("residualSourceId")) else { return Err(bad(exit_error)) };
    let mut nums = Map::new();
    path_numbers(exit, &["growth2031Pct", "fadeYears", "longRunGrowthPct"], exit_error, &mut nums)?;
    let adjust_ids = phase3_ids(exit.get("adjustSourceIds"), exit_error)?;
    if adjust_ids.iter().any(|id| !known.iter().any(|k| Some(k.as_str()) == id.as_str())) { return Err(bad(exit_error)); }
    let adjust = optional_number(exit.get("adjustPct"), exit_error)?.unwrap_or(0.0);
    let reason = words(exit.get("adjustReason"), 2400);
    let exit_m3 = obj! {"g1" => nums.get("growth2031Pct").cloned().unwrap(), "N" => nums.get("fadeYears").cloned().unwrap(), "gL" => nums.get("longRunGrowthPct").cloned().unwrap(),
        "adjustPct" => adjust, "adjustReason" => if reason.is_empty() { Value::Null } else { reason.into() }, "adjustSourceIds" => Value::Array(adjust_ids)};
    Ok(obj! {"kind" => "operating", "method" => method, "probabilityPct" => probability, "definingEvent" => defining, "overrides" => Value::Array(overrides), "exit" => exit_m3})
}

pub struct FreshCtx<'a> { pub at: i64, pub items: &'a [Value], pub watches: &'a [Value], pub exit_rate: f64, pub tier: i64, pub adr_ratio: f64 }

/// A fresh Method 3 estimate: `{report, forecast: null}` when it lacks the evidence for one, else the forecast with its
/// case values, weights, base and weighted values (all computed here from the inputs).
pub fn validate_fresh(raw: &Value, symbol: &str, ctx: &FreshCtx) -> R<Value> {
    let at = ctx.at;
    check_underwrite(raw, symbol)?;
    check_blocking_gaps(raw)?;
    let evidence = phase3_sources(raw.get("sources"), ctx.items, at)?;
    let mut underwrite = read_underwrite(raw, symbol, at, &evidence, true, None)?;
    underwrite.remove("allowances");
    let v = raw.get("valuation");
    let method = v.and_then(|v| v.get("method")).and_then(Value::as_str).unwrap_or("");
    let (assumptions, cross_check) = (v.and_then(|v| v.get("assumptions")).and_then(Value::as_str), v.and_then(|v| v.get("crossCheck")).and_then(Value::as_str));
    if !["pe", "evEbitda", "evFcf", "ptbv", "unavailable"].contains(&method) || assumptions.is_none() || cross_check.is_none() {
        return Err(bad("Research is missing its valuation model."));
    }
    underwrite.insert("valuation", obj! {"method" => method, "assumptions" => assumptions.unwrap(), "crossCheck" => cross_check.unwrap()});
    render_underwrite(&mut underwrite, raw, at, true)?;
    if raw.get("path").and_then(|p| arr(p.get("history"))).is_some_and(|h| h.len() > 5) { return Err(bad(INVALID_FRESH_PATH)); }
    let status_covered = underwrite.get("status").and_then(Value::as_str) == Some("covered");
    let stock = underwrite.get("kind").and_then(Value::as_str) == Some("stock");
    let blocking = underwrite.get("blockingGaps").and_then(Value::as_array).is_some_and(|b| !b.is_empty());
    if !status_covered || !stock || blocking || method == "unavailable" {
        underwrite.insert("status", "needsEvidence");
        return Ok(obj! {"report" => Value::Object(underwrite), "forecast" => Value::Null});
    }
    if assumptions.unwrap().trim().is_empty() || cross_check.unwrap().trim().is_empty() || !register_checked(ctx.watches, &list(underwrite.get("watchRows"))) {
        return Err(bad("An estimate needs assumptions, a cross-check and one row for every watch."));
    }
    let (path, history) = read_path_m3(raw.get("path"), &evidence.sources, at)?;
    let cites_unknown = |row: &Value| list(row.get("sourceIds")).iter().any(|id| !evidence.ids.iter().any(|k| Some(k.as_str()) == id.as_str()));
    if cites_unknown(path.get("actual").unwrap_or(&Value::Null)) || history.iter().any(cites_unknown) {
        return Err(bad("A reported fiscal year cites a source that is not registered."));
    }
    if (path.str_or("kind", "") == "bank") != (method == "ptbv") { return Err(bad("The valuation method must match the path kind.")); }
    let valuation = v.unwrap();
    let mut cases = Map::new();
    for n in CASES { cases.insert(n, read_fresh_case(valuation.get(n), method, &evidence.ids, n)?); }
    let cases_v = Value::Object(cases.clone());
    let Some(weights) = scenario_weights(&cases_v) else { return Err(bad("Scenario probabilities must be steps of 5, at least 5 each, sum to 100, with the base the most likely.")) };
    let with_path = |c: &Value| { let mut x = c.clone(); x.set("path", path.clone()); x };
    let bear = case_value_m3(&with_path(cases.get("bear").unwrap()), ctx.exit_rate, ctx.tier, false, ctx.adr_ratio)?;
    let base = case_value_m3(&with_path(cases.get("base").unwrap()), ctx.exit_rate, ctx.tier, false, ctx.adr_ratio)?;
    let mut bull_case = with_path(cases.get("bull").unwrap());
    if bull_case.str_or("kind", "") == "operating" && cases.get("base").unwrap().str_or("kind", "") == "operating" {
        bull_case.set("bullBase", cases.get("base").unwrap().get("exit").cloned().unwrap_or_default());
    }
    let bull = case_value_m3(&bull_case, ctx.exit_rate, ctx.tier, false, ctx.adr_ratio)?;
    let results = [bear, base, bull];
    if results.iter().any(|r| ![r.value, r.metric2030, r.net_debt2030, r.diluted_shares2030].iter().all(|x| x.is_finite())
        || r.multiple.is_some_and(|m| !m.is_finite() || m <= 0.0 || r.value <= 0.0)) {
        return Err(bad("Every case needs a valid FY2030 value."));
    }
    let values = [results[0].value, results[1].value, results[2].value];
    if !(values[0] <= values[1] && values[1] <= values[2]) { return Err(bad("Case values must be in bear, base and bull order.")); }
    for n in CASES {
        let c = cases.get_mut(n).unwrap();
        if c.str_or("kind", "") == "operating" {
            let exit = c.get("exit").cloned().unwrap_or_default();
            let has_reason = exit.get("adjustReason").is_some_and(Value::truthy) && exit.get("adjustSourceIds").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
            if !has_reason { if let Some(e) = c.get_mut("exit") { e.set("adjustPct", 0); } }
        }
    }
    let case_values = obj! {"bear" => results[0].to_value(), "base" => results[1].to_value(), "bull" => results[2].to_value()};
    Ok(obj! {"report" => Value::Object(underwrite), "forecast" => obj! {"path" => path, "cases" => Value::Object(cases)}, "history" => Value::Array(history),
        "caseValues" => case_values, "weights" => weights_value(&weights), "baseValue" => values[1], "weightedValue" => weighted_value(&values, &weights)})
}
