//! What a company review must check: the issuer, its competitors, agencies, open factors and revision
//! triggers (its watches), and the checks on the rows research returns for them.

use super::js;
use super::model::{InvestmentError, R};
use super::register::eastern_day_of;
use crate::json::Value;
use crate::obj;

fn arr(v: Option<&Value>) -> Vec<Value> { v.and_then(Value::as_array).cloned().unwrap_or_default() }

fn dated_day(date: Option<&str>) -> Option<String> {
    date.filter(|d| !d.is_empty() && js::date_parse(d).is_some()).map(eastern_day_of)
}

fn source_days(sources: &[Value]) -> Vec<(String, Option<String>)> {
    sources.iter().map(|s| (s.str_or("id", "").to_string(), dated_day(s.get("publishedAt").and_then(Value::as_str)))).collect()
}

fn lookup<'a>(dates: &'a [(String, Option<String>)], id: &str) -> Option<&'a Option<String>> {
    // Later entries win, as a Map built from the list would keep the last.
    dates.iter().rev().find(|(k, _)| k == id).map(|(_, d)| d)
}

fn newest_source_date(ids: &[Value], dates: &[(String, Option<String>)], previous: Option<String>) -> Option<String> {
    let mut newest = previous;
    for id in ids.iter().filter_map(Value::as_str) {
        if let Some(Some(date)) = lookup(dates, id) {
            if newest.as_ref().is_none_or(|n| date > n) { newest = Some(date.clone()); }
        }
    }
    newest
}

/// `previous_cutoff` is a timestamp as stored (an ISO time or a `YYYY-MM-DD` day).
pub fn build_watches(report: Option<&Value>, previous_cutoff: Option<&str>, at: i64) -> Vec<Value> {
    let Some(report) = report.filter(|r| !r.is_null()) else { return vec![] };
    let previous_day = previous_cutoff.map(eastern_day_of);
    let today = js::eastern_day(at);
    let passed = |date: Option<&str>| dated_day(date).is_some_and(|day| day < today && previous_day.as_ref().is_none_or(|p| &day >= p));
    let prior_watches = arr(report.get("watches"));
    let prior_rows = arr(report.get("watchRows"));
    let prior_watch = |id: &str| prior_watches.iter().rev().find(|w| w.str_or("id", "") == id).cloned();
    let prior_row = |id: &str| prior_rows.iter().rev().find(|w| w.str_or("watchId", "") == id).cloned();
    let dates = source_days(&arr(report.get("sources")));
    let mut watches: Vec<Value> = Vec::new();
    let mut add = |mut watch: Value| {
        let id = watch.str_or("id", "").to_string();
        if watches.iter().any(|w| w.str_or("id", "") == id) { return; }
        let row = prior_row(&id);
        let prior = prior_watch(&id);
        let next_event = match &row { Some(r) => r.get("nextEvent").cloned().unwrap_or(Value::Null), None => prior.as_ref().and_then(|p| p.get("nextEvent").cloned()).unwrap_or(Value::Null) };
        let last = newest_source_date(&arr(row.as_ref().and_then(|r| r.get("sourceIds"))), &dates, dated_day(prior.as_ref().and_then(|p| p.get("lastItemDate")).and_then(Value::as_str)));
        let due = passed(next_event.get("date").and_then(Value::as_str)) || passed(watch.get("trigger").and_then(|t| t.get("byDate")).and_then(Value::as_str));
        // { ...watch, lastItemDate, nextEvent, due }
        watch.set("lastItemDate", last.map(Value::from).unwrap_or(Value::Null));
        watch.set("nextEvent", next_event);
        watch.set("due", due);
        watches.push(watch);
    };
    add(obj! {"id" => "issuer", "kind" => "issuer", "name" => report.get("name").cloned().unwrap_or_default()});
    for c in arr(report.get("market").and_then(|m| m.get("competitors"))) {
        let name = c.get("name").cloned().unwrap_or_default();
        add(obj! {"id" => format!("competitor:{}", crate::json::js_string(&name)), "kind" => "competitor", "name" => name});
    }
    let factors = arr(report.get("factors"));
    let mut agencies: Vec<String> = Vec::new();
    for f in &factors { for a in arr(f.get("agencies")) { if let Some(s) = a.as_str() { if !agencies.iter().any(|x| x == s) { agencies.push(s.to_string()); } } } }
    for slug in agencies { add(obj! {"id" => format!("agency:{slug}"), "kind" => "agency", "name" => slug.as_str(), "slug" => slug.as_str()}); }
    for f in &factors {
        if f.str_or("status", "") == "open" {
            let id = crate::json::js_string(f.get("id").unwrap_or(&Value::Null));
            add(obj! {"id" => format!("factor:{id}"), "kind" => "factor", "name" => f.get("title").cloned().unwrap_or_default(), "factorId" => f.get("id").cloned().unwrap_or_default(),
                "resolvesBy" => f.get("resolvesBy").cloned().unwrap_or(Value::Null)});
        }
    }
    for t in arr(report.get("leadership").and_then(|l| l.get("revisionTriggers"))) {
        if t.as_str().is_some() { continue; }
        let id = format!("trigger:{}", crate::json::js_string(t.get("id").unwrap_or(&Value::Null)));
        let status = prior_row(&id).map(|r| r.str_or("status", "").to_string()).unwrap_or_default();
        if status != "met" && status != "missed" {
            add(obj! {"id" => id.as_str(), "kind" => "trigger", "name" => t.get("metric").cloned().unwrap_or_default(), "trigger" => t.clone()});
        }
    }
    watches
}

pub fn register_checked(watches: &[Value], rows: &[Value]) -> bool {
    watches.iter().all(|w| rows.iter().any(|r| r.str_or("watchId", "") == w.str_or("id", "")))
}

pub fn check_watch_rows(watches: &[Value], rows: &[Value], sources: &[Value]) -> R<()> {
    for w in watches {
        if !rows.iter().any(|r| r.str_or("watchId", "") == w.str_or("id", "")) {
            return Err(InvestmentError::validation(format!("A watch was not checked: {}.", crate::json::js_string(w.get("name").unwrap_or(&Value::Null)))));
        }
    }
    let known: Vec<&str> = sources.iter().map(|s| s.str_or("id", "")).collect();
    for r in rows {
        let ids = arr(r.get("sourceIds"));
        if ids.is_empty() && !r.get("checkedThrough").is_some_and(Value::truthy) {
            return Err(InvestmentError::validation("A watch row needs its sources or the date checked through."));
        }
        if ids.iter().any(|id| !known.contains(&id.as_str().unwrap_or("\u{0}"))) {
            return Err(InvestmentError::validation("A disposition cites a source that is not in the register."));
        }
    }
    Ok(())
}

pub fn check_triggers(rows: &[Value], dispositions: &[Value]) -> R<()> {
    let closed = rows.iter().any(|r| r.str_or("watchId", "").starts_with("trigger:") && matches!(r.str_or("status", ""), "met" | "missed"));
    if closed && !dispositions.iter().any(|d| d.str_or("disposition", "") == "revises") {
        return Err(InvestmentError::validation("A trigger was met or missed but no input was revised."));
    }
    Ok(())
}

pub fn check_items(items: &[Value], dispositions: &[Value]) -> R<()> {
    if items.iter().any(|i| !dispositions.iter().any(|d| d.get("sourceId") == i.get("id"))) {
        return Err(InvestmentError::validation("Every listed item needs a disposition."));
    }
    Ok(())
}

/// The day each resolved or expired factor resolved: carried from before, else its newest source, else the cutoff.
pub fn resolved_on_for(previous_factors: Option<&[Value]>, factors: &[Value], sources: &[Value], cutoff_at: i64) -> Vec<(String, String)> {
    let dates = source_days(sources);
    let mut out: Vec<(String, String)> = Vec::new();
    for f in factors {
        let id = f.str_or("id", "").to_string();
        let carried = previous_factors.and_then(|p| p.iter().rev().find(|x| x.str_or("id", "") == id)).and_then(|x| dated_day(x.get("resolvedOn").and_then(Value::as_str)));
        let value = match carried {
            Some(c) => Some(c),
            None if matches!(f.str_or("status", ""), "resolved" | "expired") => Some(newest_source_date(&arr(f.get("sources")), &dates, None).unwrap_or_else(|| js::eastern_day(cutoff_at))),
            None => None,
        };
        if let Some(v) = value {
            if let Some(slot) = out.iter_mut().find(|(k, _)| *k == id) { slot.1 = v; } else { out.push((id, v)); }
        }
    }
    out
}

pub fn open_allowances(previous_accepted: Option<&Value>, factors: &[Value]) -> Vec<Value> {
    let mut open = Vec::new();
    for a in arr(previous_accepted.and_then(|p| p.get("allowances"))) {
        let Some(factor_id) = a.get("factorId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string) else { continue };
        let resolved = factors.iter().rev().find(|f| f.str_or("id", "") == factor_id).and_then(|f| dated_day(f.get("resolvedOn").and_then(Value::as_str)));
        if let Some(day) = resolved {
            let mut x = a.clone();
            x.set("factorId", factor_id.as_str());
            x.set("resolvedOn", day);
            open.push(x);
        }
    }
    open
}

pub fn check_allowances(open: &[Value], report: &Value) -> R<()> {
    let kept = arr(report.get("allowances"));
    if open.is_empty() || kept.is_empty() { return Ok(()); }
    let dates = source_days(&arr(report.get("sources")));
    let factors = arr(report.get("factors"));
    for a in open {
        let resolved_on = eastern_day_of(a.str_or("resolvedOn", ""));
        let factor_id = a.str_or("factorId", "");
        let factor_sources = factors.iter().rev().find(|f| f.str_or("id", "") == factor_id).map(|f| arr(f.get("sources"))).unwrap_or_default();
        if newest_source_date(&factor_sources, &dates, None).is_some_and(|d| d > resolved_on) { continue; }
        for k in &kept {
            let matches = k.get("id") == a.get("id") || (k.get("factorId").and_then(Value::as_str) == Some(factor_id) && k.get("input") == a.get("input"));
            let date = lookup(&dates, k.str_or("sourceId", "")).cloned().flatten().unwrap_or_default();
            if matches && date <= resolved_on {
                return Err(InvestmentError::validation("An allowance whose cause resolved was kept without newer evidence."));
            }
        }
    }
    Ok(())
}
