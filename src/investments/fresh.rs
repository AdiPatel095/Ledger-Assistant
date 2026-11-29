//! Method 3 fresh estimates: what triggers one, how two estimates differ row by row, how a reconciliation's
//! answers are applied, and which estimate is the median.

use super::method3::{case_value_m3, noise_band};
use super::model::{trading_day, InvestmentError, R};
use super::register::eastern_day_of;
use super::validate::CASES;
use super::js;
use crate::json::{Map, Value};
use crate::obj;

const DAY_MS: i64 = 86_400_000;

/// `/^\d{4}-\d{2}-\d{2}$/`
fn is_date_only(s: &str) -> bool { s.len() == 10 && s.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() }) }

/// A timestamp as the code received it: milliseconds or a string.
#[derive(Clone, Debug)]
pub enum Stamp { Ms(i64), Text(String) }

impl Stamp {
    pub fn of(v: &Value) -> Option<Stamp> {
        match v { Value::Number(n) => Some(Stamp::Ms(*n as i64)), Value::String(s) => Some(Stamp::Text(s.clone())), _ => None }
    }
    fn day(&self) -> String { match self { Stamp::Ms(ms) => js::eastern_day(*ms), Stamp::Text(s) => eastern_day_of(s) } }
    fn ms(&self) -> Option<i64> { match self { Stamp::Ms(ms) => Some(*ms), Stamp::Text(s) => js::date_parse(s) } }
}

fn published_after(published: &str, last: Option<&Stamp>) -> bool {
    if js::date_parse(published).is_none() { return false; }
    let Some(last) = last else { return true };
    if is_date_only(published) || matches!(last, Stamp::Text(s) if is_date_only(s)) {
        return eastern_day_of(published) > last.day();
    }
    last.ms().is_some_and(|l| js::date_parse(published).unwrap() > l)
}

fn thirty_trading_days(last: &Stamp, at: &Stamp) -> bool {
    let (Some(last), Some(today)) = (js::date_parse(&last.day()), js::date_parse(&at.day())) else { return false };
    let mut days = 0;
    let mut date = last + DAY_MS;
    while date <= today {
        if trading_day(&js::iso(date)[..10]) { days += 1; if days == 30 { return true; } }
        date += DAY_MS;
    }
    false
}

pub struct TriggerInput<'a> {
    pub symbol: &'a str,
    pub at: Stamp,
    pub last_fresh_at: Option<Stamp>,
    pub base_value: Option<f64>,
    pub issuer_items: &'a [Value],
    pub items: &'a [Value],
    pub watch_rows: &'a [Value],
    pub held_out_pct: Option<f64>,
    pub since_review: Option<&'a Value>,
    pub calendar_enabled: bool,
}

fn trigger(symbol: &str, priority: i64, reason: &str) -> Value { obj! {"symbol" => symbol, "priority" => priority, "reason" => reason} }

pub fn fresh_triggers(input: &TriggerInput) -> Vec<Value> {
    let s = input.symbol;
    let mut out = Vec::new();
    if input.issuer_items.iter().any(|i| matches!(i.str_or("kind", ""), "results" | "guidance") && i.get("publishedAt").and_then(Value::as_str).is_some_and(|p| !p.is_empty() && published_after(p, input.last_fresh_at.as_ref()))) {
        out.push(trigger(s, 1, "issuerResultsOrGuidance"));
    }
    if let Some(base) = input.base_value.filter(|b| *b > 0.0) {
        if input.items.iter().any(|i| matches!(i.str_or("disposition", ""), "revises" | "outsideBase") && i.get("effectPerShare").and_then(Value::as_f64).is_some_and(|e| e.abs() >= base * 0.05)) {
            out.push(trigger(s, 2, "thesisEvent"));
        }
    }
    if input.watch_rows.iter().any(|r| r.str_or("watchId", "").starts_with("trigger:") && matches!(r.str_or("status", ""), "met" | "missed")) { out.push(trigger(s, 3, "triggerWatch")); }
    if input.held_out_pct.unwrap_or(0.0).abs() > 5.0 { out.push(trigger(s, 4, "heldOut")); }
    if let Some(since) = input.since_review {
        let excess = since.get("sinceSet").and_then(|x| x.get("excessPct")).and_then(Value::as_f64).unwrap_or(0.0);
        if since.get("flagged").is_some_and(Value::truthy) && excess.abs() >= 15.0 { out.push(trigger(s, 5, "marketMove")); }
    }
    if input.calendar_enabled { if let Some(last) = &input.last_fresh_at { if thirty_trading_days(last, &input.at) { out.push(trigger(s, 6, "tradingDays")); } } }
    out
}

/// Each company's highest-priority trigger, first `cap` fresh and the rest waiting (in order).
pub fn pick_fresh(triggers: &[Value], cap: usize) -> (Vec<Value>, Vec<Value>) {
    let mut ranked = triggers.to_vec();
    let p = |v: &Value| v.get("priority").and_then(Value::as_f64).unwrap_or(0.0);
    ranked.sort_by(|a, b| p(a).partial_cmp(&p(b)).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.str_or("symbol", "").cmp(b.str_or("symbol", ""))));
    let mut seen: Vec<String> = Vec::new();
    let due: Vec<Value> = ranked.into_iter().filter(|t| { let s = t.str_or("symbol", "").to_string(); if seen.contains(&s) { false } else { seen.push(s); true } }).collect();
    let fresh = due.iter().take(cap).cloned().collect();
    let waiting = due.iter().skip(cap).cloned().collect();
    (fresh, waiting)
}

pub fn row_class(row: &str) -> Option<&'static str> {
    Some(match row {
        "revenue" | "operatingProfit" | "netIncome" | "freeCashFlow" | "stockComp" | "capex" | "ebitda" | "unleveredFcf" | "tangibleBook"
        | "revenueGrowthPct" | "operatingMarginPct" | "netMarginPct" | "fcfMarginPct" | "stockCompPct" | "capexPct" | "ebitdaMarginPct" | "unleveredFcfMarginPct" | "rotePct" => "metric",
        "g1" | "N" | "gL" | "adjustPct" => "multiple",
        "netDebt" | "buybacks" | "dividends" | "equityRaised" | "otherCashUses" | "equityRaisePrice" | "payoutPct" => "netDebt",
        "dilutedShares" | "shareChangePct" => "shares",
        _ => return None,
    })
}

fn fiscal_year(record: &Value) -> f64 { record.str_or("fiscalYearEnd", "").get(..4).and_then(|y| y.parse().ok()).unwrap_or(f64::NAN) }

/// A row of an estimate: its address, kind and the standing and fresh values.
#[derive(Clone, Debug, PartialEq)]
pub struct Row { pub row: String, pub kind: String, pub year: Option<f64>, pub case: String, pub standing: Option<f64>, pub fresh: Option<f64> }

impl Row {
    pub fn key(&self) -> String { key(&self.case, self.year, &self.row) }
    pub fn to_value(&self) -> Value {
        let n = |x: Option<f64>| x.map(Value::from).unwrap_or(Value::Null);
        obj! {"row" => self.row.as_str(), "kind" => self.kind.as_str(), "year" => n(self.year), "case" => self.case.as_str(), "standing" => n(self.standing), "fresh" => n(self.fresh)}
    }
    pub fn of(v: &Value) -> Row {
        let n = |k: &str| v.get(k).and_then(Value::as_f64);
        Row { row: v.str_or("row", "").into(), kind: v.str_or("kind", "").into(), year: n("year"), case: v.str_or("case", "").into(), standing: n("standing"), fresh: n("fresh") }
    }
}

fn key(case: &str, year: Option<f64>, row: &str) -> String {
    Value::Array(vec![case.into(), year.map(Value::from).unwrap_or(Value::Null), row.into()]).to_json()
}

pub fn address_key(v: &Value) -> String { key(v.str_or("case", ""), v.get("year").and_then(Value::as_f64), v.str_or("row", "")) }

#[derive(Clone)]
struct RowValue { row: String, kind: &'static str, year: Option<f64>, case: String, value: Option<f64>, rate: Option<bool> }

/// An ordered map by key (a JavaScript `Map`).
struct Ordered<T>(Vec<(String, T)>);
impl<T> Ordered<T> {
    fn new() -> Self { Ordered(Vec::new()) }
    fn set(&mut self, k: String, v: T) { if let Some(slot) = self.0.iter_mut().find(|(x, _)| *x == k) { slot.1 = v; } else { self.0.push((k, v)); } }
    fn get(&self, k: &str) -> Option<&T> { self.0.iter().find(|(x, _)| x == k).map(|(_, v)| v) }
    fn has(&self, k: &str) -> bool { self.get(k).is_some() }
}

fn row_values(estimate: &Value) -> Ordered<RowValue> {
    let mut rows = Ordered::new();
    let mut put = |r: RowValue| { let k = key(&r.case, r.year, &r.row); rows.set(k, r); };
    let path = estimate.get("path").cloned().unwrap_or_default();
    let spine = |kind: &'static str, record: &Value, put: &mut dyn FnMut(RowValue)| {
        let year = fiscal_year(record);
        if let Some(m) = record.as_object() {
            for (row, value) in m.iter() {
                if let (Value::Number(n), Some(_)) = (value, row_class(row)) { put(RowValue { row: row.clone(), kind, year: Some(year), case: "base".into(), value: Some(*n), rate: None }); }
            }
        }
    };
    spine("actual", path.get("actual").unwrap_or(&Value::Null), &mut put);
    for f in path.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default() { spine("forecast", &f, &mut put); }
    for d in path.get("drivers").and_then(Value::as_array).cloned().unwrap_or_default() {
        if let Some(values) = d.get("values").and_then(Value::as_object) {
            for (year, value) in values.iter() {
                put(RowValue { row: format!("driver:{}", d.str_or("id", "")), kind: "driver", year: js::js_number_from(year), case: "base".into(), value: value.as_f64(), rate: Some(d.str_or("unit", "") == "%") });
            }
        }
    }
    let cases = estimate.get("cases").cloned().unwrap_or_default();
    for scenario in CASES {
        let c = cases.get(scenario).cloned().unwrap_or_default();
        for o in c.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default() {
            put(RowValue { row: o.str_or("row", "").into(), kind: "override", year: o.get("year").and_then(Value::as_f64), case: scenario.into(), value: o.get("value").and_then(Value::as_f64), rate: None });
        }
        put(RowValue { row: "probabilityPct".into(), kind: "probability", year: None, case: scenario.into(), value: c.get("probabilityPct").and_then(Value::as_f64), rate: None });
        if c.str_or("kind", "") == "floor" {
            put(RowValue { row: "residual".into(), kind: "residual", year: None, case: scenario.into(), value: c.get("residual").and_then(Value::as_f64), rate: None });
        } else {
            let exit = c.get("exit").cloned().unwrap_or_default();
            let n = |k: &str| exit.get(k).and_then(Value::as_f64);
            // { g1, N, gL, adjustPct = 0, rotePct: rotePct ?? null }: the default applies only when adjustPct is absent.
            let adjust = match exit.get("adjustPct") { None => Some(0.0), Some(v) => v.as_f64() };
            for (row, value) in [("g1", n("g1")), ("N", n("N")), ("gL", n("gL")), ("adjustPct", adjust), ("rotePct", n("rotePct"))] {
                put(RowValue { row: row.into(), kind: "exit", year: None, case: scenario.into(), value, rate: None });
            }
        }
    }
    rows
}

fn forecast_years(path: &Value) -> Vec<f64> { path.get("forecasts").and_then(Value::as_array).map(|f| f.iter().map(fiscal_year).collect()).unwrap_or_default() }

struct Comparison { a: Ordered<RowValue>, b: Ordered<RowValue>, rows: Vec<(Row, bool)> }

fn compare(standing: &Value, fresh: &Value) -> Comparison {
    let a = row_values(standing);
    let b = row_values(fresh);
    let a_actual = fiscal_year(standing.get("path").and_then(|p| p.get("actual")).unwrap_or(&Value::Null));
    let b_actual = fiscal_year(fresh.get("path").and_then(|p| p.get("actual")).unwrap_or(&Value::Null));
    let a_years = forecast_years(standing.get("path").unwrap_or(&Value::Null));
    let b_years = forecast_years(fresh.get("path").unwrap_or(&Value::Null));
    let mut keys: Vec<String> = a.0.iter().map(|(k, _)| k.clone()).collect();
    for (k, _) in &b.0 { if !keys.contains(k) { keys.push(k.clone()); } }
    let mut rows = Vec::new();
    for k in keys {
        let before = a.get(&k);
        let after = b.get(&k);
        let r = before.or(after).unwrap();
        if let (Some(x), Some(y)) = (before, after) { if x.kind != y.kind { continue; } }
        let year = r.year;
        let has = |set: &[f64]| year.is_some_and(|y| set.contains(&y));
        match r.kind {
            "actual" if year != Some(a_actual) || year != Some(b_actual) => continue,
            "forecast" | "override" if !has(&a_years) || !has(&b_years) => continue,
            "driver" if (year != Some(a_actual) && !has(&a_years)) || (year != Some(b_actual) && !has(&b_years)) => continue,
            "exit" | "residual" if before.is_none() || after.is_none() => continue,
            _ => {}
        }
        let rate = if r.kind == "driver" { before.and_then(|x| x.rate).or(after.and_then(|x| x.rate)).unwrap_or(false) } else { r.row.ends_with("Pct") || r.row == "g1" || r.row == "gL" };
        rows.push((Row { row: r.row.clone(), kind: r.kind.into(), year, case: r.case.clone(), standing: before.and_then(|x| x.value), fresh: after.and_then(|x| x.value) }, rate));
    }
    Comparison { a, b, rows }
}

fn material_difference(row: &Row, rate: bool) -> bool {
    let (Some(s), Some(f)) = (row.standing, row.fresh) else { return row.standing != row.fresh };
    let threshold = if rate { 0.5 } else { s.abs() * 0.02 };
    f > s + threshold || f < s - threshold
}

const FINANCING_ROWS: [&str; 2] = ["equityRaised", "equityRaisePrice"];
fn is_financing(r: &Row) -> bool { (r.kind == "forecast" || r.kind == "override") && FINANCING_ROWS.contains(&r.row.as_str()) }
fn group_key(r: &Row) -> String { if is_financing(r) { key(&r.case, r.year, "equityFinancing") } else { r.key() } }

fn financing_rows(r: &Row, a: &Ordered<RowValue>, b: &Ordered<RowValue>) -> Vec<Row> {
    FINANCING_ROWS.iter().map(|name| {
        let k = key(&r.case, r.year, name);
        Row { row: name.to_string(), kind: r.kind.clone(), year: r.year, case: r.case.clone(), standing: a.get(&k).and_then(|x| x.value), fresh: b.get(&k).and_then(|x| x.value) }
    }).collect()
}

fn material_groups(c: &Comparison) -> Ordered<Vec<Row>> {
    let mut groups = Ordered::new();
    for (row, rate) in &c.rows {
        let k = group_key(row);
        if !groups.has(&k) && material_difference(row, *rate) {
            groups.set(k, if is_financing(row) { financing_rows(row, &c.a, &c.b) } else { vec![row.clone()] });
        }
    }
    groups
}

/// The rows that differ materially between a standing and a fresh estimate (financing rows in pairs).
pub fn diff_rows(standing: &Value, fresh: &Value) -> Vec<Row> {
    material_groups(&compare(standing, fresh)).0.into_iter().flat_map(|(_, g)| g).collect()
}

fn with_number(record: &Value, row: &str, value: Option<f64>) -> Value {
    let mut next = record.clone();
    if !next.is_object() { next = Value::obj(); }
    match value { None => { next.as_object_mut().unwrap().remove(row); } Some(v) => next.set(row, v) }
    next
}

fn with_case(estimate: &Value, scenario: &str, data: Value) -> Value {
    let mut next = estimate.clone();
    let mut cases = next.get("cases").cloned().unwrap_or_default();
    cases.set(scenario, data);
    next.set("cases", cases);
    next
}

fn write_row(estimate: &Value, row: &Row, value: Option<f64>, donor: &Value, evidence: Option<&[Value]>) -> Value {
    let path = estimate.get("path").cloned().unwrap_or_default();
    let name = row.row.as_str();
    let set_path = |p: Value| { let mut e = estimate.clone(); e.set("path", p); e };
    match row.kind.as_str() {
        "actual" => { let mut p = path.clone(); p.set("actual", with_number(path.get("actual").unwrap_or(&Value::Null), name, value)); return set_path(p); }
        "forecast" => {
            let forecasts: Vec<Value> = path.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default().into_iter()
                .map(|f| if Some(fiscal_year(&f)) == row.year { with_number(&f, name, value) } else { f }).collect();
            let mut p = path.clone(); p.set("forecasts", Value::Array(forecasts)); return set_path(p);
        }
        "driver" => {
            let id = &name["driver:".len().min(name.len())..];
            let mut drivers = path.get("drivers").and_then(Value::as_array).cloned().unwrap_or_default();
            let index = drivers.iter().position(|d| d.str_or("id", "") == id);
            let existing = index.map(|i| drivers[i].clone());
            let template = existing.clone().or_else(|| donor.get("path").and_then(|p| p.get("drivers")).and_then(Value::as_array).and_then(|d| d.iter().find(|x| x.str_or("id", "") == id).cloned()));
            let Some(template) = template else { return estimate.clone() };
            let year = row.year.map(js::num_text).unwrap_or_else(|| "null".into());
            let values = with_number(existing.as_ref().and_then(|e| e.get("values")).unwrap_or(&Value::obj()), &year, value);
            let mut t = template.clone();
            match index {
                None => { t.set("values", values); drivers.push(t); }
                Some(i) if values.as_object().is_some_and(|m| !m.is_empty()) => { t.set("values", values); drivers[i] = t; }
                Some(i) => { drivers.remove(i); }
            }
            let mut p = path.clone(); p.set("drivers", Value::Array(drivers)); return set_path(p);
        }
        _ => {}
    }
    let data = estimate.get("cases").and_then(|c| c.get(&row.case)).cloned().unwrap_or_default();
    match row.kind.as_str() {
        "override" => {
            let mut overrides = data.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default();
            let index = overrides.iter().position(|o| o.str_or("row", "") == name && o.get("year").and_then(Value::as_f64) == row.year);
            match value {
                None => { let Some(i) = index else { return estimate.clone() }; overrides.remove(i); }
                Some(v) => {
                    let o = obj! {"row" => name, "year" => row.year.map(Value::from).unwrap_or(Value::Null), "value" => v};
                    match index { None => overrides.push(o), Some(i) => overrides[i] = o }
                }
            }
            let mut d = data.clone(); d.set("overrides", Value::Array(overrides)); return with_case(estimate, &row.case, d);
        }
        "probability" if value.is_some() => { let mut d = data.clone(); d.set("probabilityPct", value.unwrap()); return with_case(estimate, &row.case, d); }
        _ => {}
    }
    let source = donor.get("cases").and_then(|c| c.get(&row.case)).cloned().unwrap_or_default();
    if row.kind == "residual" && data.str_or("kind", "") == "floor" && value.is_some() && evidence.is_some_and(|e| !e.is_empty()) {
        let evidence = evidence.unwrap();
        let source_id = if source.str_or("kind", "") == "floor" { source.get("residualSourceId").filter(|s| s.truthy()).cloned() } else { None };
        let residual_source = match source_id { Some(s) if evidence.contains(&s) => s, _ => evidence[0].clone() };
        let mut d = data.clone(); d.set("residual", value.unwrap()); d.set("residualSourceId", residual_source);
        return with_case(estimate, &row.case, d);
    }
    if row.kind == "exit" && data.str_or("kind", "") == "operating" {
        let mut exit = with_number(data.get("exit").unwrap_or(&Value::Null), name, value);
        if name == "adjustPct" && source.str_or("kind", "") == "operating" {
            let se = source.get("exit").cloned().unwrap_or_default();
            exit.set("adjustReason", se.get("adjustReason").cloned().unwrap_or(Value::Null));
            match evidence { Some(e) => exit.set("adjustSourceIds", Value::Array(e.to_vec())), None => match se.get("adjustSourceIds") { Some(x) => exit.set("adjustSourceIds", x.clone()), None => { exit.set("adjustSourceIds", Value::Null); exit.as_object_mut().unwrap().remove("adjustSourceIds"); } } }
        }
        let mut d = data.clone(); d.set("exit", exit); return with_case(estimate, &row.case, d);
    }
    estimate.clone()
}

fn roll_to_reported_year(standing: &Value, fresh: &Value, register: &dyn Fn(&str) -> Option<String>) -> Option<Value> {
    let a = standing.get("path").cloned().unwrap_or_default();
    let b = fresh.get("path").cloned().unwrap_or_default();
    let b_actual = b.get("actual").cloned().unwrap_or_default();
    let filed = b_actual.get("sourceIds").and_then(Value::as_array).is_some_and(|ids| ids.iter().any(|id| register(id.as_str().unwrap_or("")).as_deref() == Some("filing")));
    if a.get("kind") != b.get("kind") || !(fiscal_year(&b_actual) > fiscal_year(a.get("actual").unwrap_or(&Value::Null))) || !filed { return None; }
    let year = fiscal_year(&b_actual);
    let forecasts: Vec<Value> = a.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|f| fiscal_year(f) > year).collect();
    let mut next = standing.clone();
    let mut p = a.clone();
    p.set("actual", b_actual);
    p.set("forecasts", Value::Array(forecasts));
    next.set("path", p);
    for scenario in CASES {
        let c = standing.get("cases").and_then(|x| x.get(scenario)).cloned().unwrap_or_default();
        if let Some(list) = c.get("overrides").and_then(Value::as_array) {
            let kept: Vec<Value> = list.iter().filter(|o| o.get("year").and_then(Value::as_f64).is_some_and(|y| y > year)).cloned().collect();
            if kept.len() != list.len() { let mut x = c.clone(); x.set("overrides", Value::Array(kept)); next = with_case(&next, scenario, x); }
        }
    }
    Some(next)
}

#[derive(Clone, Copy)]
pub struct ValueCtx { pub exit_rate: f64, pub tier: i64, pub adr_ratio: f64 }

fn case_value(estimate: &Value, scenario: &str, ctx: &ValueCtx) -> Option<f64> {
    let cases = estimate.get("cases").cloned().unwrap_or_default();
    let data = cases.get(scenario).cloned().unwrap_or_default();
    let base = cases.get("base").cloned().unwrap_or_default();
    let mut input = data.clone();
    input.set("path", estimate.get("path").cloned().unwrap_or_default());
    if scenario == "bull" && data.str_or("kind", "") == "operating" && base.str_or("kind", "") == "operating" { input.set("bullBase", base.get("exit").cloned().unwrap_or_default()); }
    case_value_m3(&input, ctx.exit_rate, ctx.tier, true, ctx.adr_ratio).ok().map(|v| v.value).filter(|v| v.is_finite())
}

/// The median base case revalued with one class of rows taken from another estimate.
pub fn base_value_with_class_rows(baseline: &Value, donor: &Value, kind: &str, ctx: &ValueCtx) -> Option<f64> {
    let base = baseline.get("cases").and_then(|c| c.get("base")).cloned().unwrap_or_default();
    let source = donor.get("cases").and_then(|c| c.get("base")).cloned().unwrap_or_default();
    let operating = |c: &Value| c.str_or("kind", "") == "operating";
    if kind == "multiple" && (!operating(&base) || !operating(&source)) { return None; }
    let belongs = |row: &str| row_class(row) == Some(kind);
    let replace = |standing: &Value, fresh: &Value| -> Value {
        let mut m = Map::new();
        for (k, v) in standing.as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect::<Vec<_>>()).unwrap_or_default() { if !belongs(&k) { m.insert(k, v); } }
        for (k, v) in fresh.as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect::<Vec<_>>()).unwrap_or_default() { if belongs(&k) { m.insert(k, v); } }
        Value::Object(m)
    };
    let path = baseline.get("path").cloned().unwrap_or_default();
    let mut mixed_path = path.clone();
    if kind != "multiple" {
        let dp = donor.get("path").cloned().unwrap_or_default();
        if path.get("kind") != dp.get("kind") || fiscal_year(path.get("actual").unwrap_or(&Value::Null)) != fiscal_year(dp.get("actual").unwrap_or(&Value::Null)) { return None; }
        let donor_rows = dp.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default();
        let find = |y: f64| donor_rows.iter().rev().find(|r| fiscal_year(r) == y).cloned();
        let forecasts = path.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default();
        if forecasts.iter().any(|r| find(fiscal_year(r)).is_none()) { return None; }
        mixed_path.set("actual", replace(path.get("actual").unwrap_or(&Value::Null), dp.get("actual").unwrap_or(&Value::Null)));
        mixed_path.set("forecasts", Value::Array(forecasts.iter().map(|r| replace(r, &find(fiscal_year(r)).unwrap())).collect()));
    }
    let mut overrides: Vec<Value> = base.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|o| !belongs(o.str_or("row", ""))).collect();
    overrides.extend(source.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|o| belongs(o.str_or("row", ""))));
    let mut mixed_base = base.clone();
    mixed_base.set("overrides", Value::Array(overrides));
    if operating(&base) && operating(&source) { mixed_base.set("exit", replace(base.get("exit").unwrap_or(&Value::Null), source.get("exit").unwrap_or(&Value::Null))); }
    let mut cases = baseline.get("cases").cloned().unwrap_or_default();
    cases.set("base", mixed_base);
    let value = case_value(&obj! {"path" => mixed_path, "cases" => cases}, "base", ctx);
    value.filter(|v| *v >= 0.0)
}

#[derive(Clone)]
struct Edit { row: Row, value: Option<f64>, donor_fresh: bool, evidence: Option<Vec<Value>>, id: usize }

fn apply_edits(path: &Value, edits: &[Edit], standing: &Value, fresh: &Value) -> Value {
    edits.iter().fold(path.clone(), |cur, e| write_row(&cur, &e.row, e.value, if e.donor_fresh { fresh } else { standing }, e.evidence.as_deref()))
}

pub struct ReconciliationCtx<'a> { pub fresh_label: &'a str, pub register: &'a dyn Fn(&str) -> Option<String>, pub values: ValueCtx, pub noise_bands: Option<&'a Value> }

pub struct Reconciliation { pub path: Value, pub changed: Vec<Row>, pub need_more: Vec<Row>, pub supported: Vec<Row> }

pub fn apply_reconciliation(standing: &Value, fresh: &Value, answers: &[Value], ctx: &ReconciliationCtx) -> Reconciliation {
    let comparison = compare(standing, fresh);
    let mut groups = material_groups(&comparison);
    let mut candidates: Ordered<Row> = Ordered::new();
    for (r, _) in &comparison.rows { candidates.set(r.key(), r.clone()); }
    for (_, g) in &groups.0 { for r in g { candidates.set(r.key(), r.clone()); } }
    let mut supplied: Ordered<&Value> = Ordered::new();
    for a in answers { supplied.set(address_key(a), a); }
    let mut supported = Vec::new();
    let mut edits: Vec<Edit> = Vec::new();
    for (_, row) in &candidates.0 {
        let Some(answer) = supplied.get(&row.key()) else { continue };
        let supports = answer.str_or("supports", "");
        let evidence = answer.get("evidenceIds").and_then(Value::as_array).cloned().unwrap_or_default();
        if supports == "unresolved" || evidence.is_empty() || !evidence.iter().all(|id| (ctx.register)(id.as_str().unwrap_or("\u{0}")).is_some()) { continue; }
        let answer_value = answer.get("value").and_then(Value::as_f64);
        if supports == "value" && answer_value.is_none_or(|v| !v.is_finite()) { continue; }
        let use_standing = supports != "value" && supports != ctx.fresh_label;
        let value = if supports == "value" { answer_value } else if use_standing { row.standing } else { row.fresh };
        supported.push(row.clone());
        if value != row.standing { edits.push(Edit { row: row.clone(), value, donor_fresh: !use_standing, evidence: Some(evidence), id: 0 }); }
    }
    let reported = roll_to_reported_year(standing, fresh, ctx.register);
    let mut changed: Vec<Row> = edits.iter().map(|e| Row { fresh: e.value, ..e.row.clone() }).collect();
    if let Some(r) = &reported {
        let y = fiscal_year(r.get("path").and_then(|p| p.get("actual")).unwrap_or(&Value::Null));
        changed.insert(0, Row { row: "actualYear".into(), kind: "actualYear".into(), year: Some(y), case: "base".into(),
            standing: Some(fiscal_year(standing.get("path").and_then(|p| p.get("actual")).unwrap_or(&Value::Null))), fresh: Some(y) });
    }
    let mut need_more = Vec::new();
    let supported_keys: Vec<String> = supported.iter().map(Row::key).collect();
    for e in &edits {
        if is_financing(&e.row) && !groups.has(&group_key(&e.row)) { groups.set(group_key(&e.row), financing_rows(&e.row, &comparison.a, &comparison.b)); }
    }
    for (k, group) in &groups.0 {
        let Some(class) = row_class(&group[0].row) else { continue };
        let unresolved: Vec<Row> = group.iter().filter(|r| !supported_keys.contains(&r.key())).cloned().collect();
        if unresolved.is_empty() { continue; }
        let scenario = group[0].case.clone();
        let own: Vec<Edit> = edits.iter().filter(|e| group_key(&e.row) == *k).cloned().collect();
        let baseline = apply_edits(standing, &own, standing, fresh);
        let extra: Vec<Edit> = unresolved.iter().filter(|r| r.standing != r.fresh).map(|r| Edit { row: r.clone(), value: r.fresh, donor_fresh: true, evidence: None, id: 0 }).collect();
        let candidate = apply_edits(&baseline, &extra, standing, fresh);
        let before = case_value(&baseline, &scenario, &ctx.values);
        let after = case_value(&candidate, &scenario, &ctx.values);
        let band = ctx.noise_bands.and_then(|b| b.get(class)).and_then(Value::as_f64).unwrap_or_else(|| noise_band(class));
        match (before, after) { (Some(b), Some(a)) if (a - b).abs() <= b.abs() * band => {} _ => need_more.extend(unresolved) }
    }
    let path = apply_edits(reported.as_ref().unwrap_or(standing), &edits, standing, fresh);
    Reconciliation { path, changed, need_more, supported }
}

/// The estimate in the middle by base (or weighted) value; ties keep their order.
pub fn median_estimate<T: Clone>(estimates: &[(f64, T)]) -> R<T> {
    if estimates.len() % 2 != 1 || estimates.iter().any(|(v, _)| !v.is_finite()) {
        return Err(InvestmentError::validation("Median selection needs an odd number of estimates with finite values."));
    }
    let mut sorted: Vec<&(f64, T)> = estimates.iter().collect();
    sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(sorted[estimates.len() / 2].1.clone())
}

pub struct Adoption { pub path: Value, pub changed: Vec<Row>, pub overridden: Vec<Row> }

/// Adopts the unresolved rows from the median, keeping supported financing rows where the case still values.
pub fn adopt_rows(standing: &Value, median: &Value, rows: &[Row], supported: &[Row], ctx: &ValueCtx) -> Adoption {
    let c = compare(standing, median);
    let eligible: Vec<String> = c.rows.iter().map(|(r, _)| r.key()).collect();
    // Each edit is its own object: a group is removed by identity (`Array#includes`).
    let next_id = std::cell::Cell::new(0usize);
    let edit_for = |row: &Row| -> Vec<Edit> {
        let k = row.key();
        if !eligible.contains(&k) || row.kind == "residual" { return vec![]; }
        let value = c.b.get(&k).and_then(|x| x.value);
        next_id.set(next_id.get() + 1);
        if value == c.a.get(&k).and_then(|x| x.value) { vec![] } else { vec![Edit { row: row.clone(), value, donor_fresh: true, evidence: None, id: next_id.get() }] }
    };
    let mut edits: Vec<Edit> = rows.iter().flat_map(edit_for).collect();
    let mut path = apply_edits(standing, &edits, standing, median);
    let mut overridden = Vec::new();
    let requested: Vec<String> = rows.iter().filter(|r| is_financing(r)).map(group_key).collect();
    let mut mixed: Ordered<Vec<Edit>> = Ordered::new();
    for row in supported {
        let k = group_key(row);
        if !is_financing(row) || !requested.contains(&k) { continue; }
        let replacements = edit_for(row);
        if !replacements.is_empty() {
            let mut list = mixed.get(&k).cloned().unwrap_or_default();
            list.extend(replacements);
            mixed.set(k, list);
        }
    }
    let mut invalid: Vec<String> = Vec::new();
    for (_, group) in &mixed.0 {
        let scenario = group[0].row.case.clone();
        if case_value(&path, &scenario, ctx).is_none() && !invalid.contains(&scenario) { invalid.push(scenario); }
    }
    let fallbacks: Vec<Vec<Edit>> = mixed.0.iter().filter(|(_, g)| invalid.contains(&g[0].row.case)).map(|(_, g)| g.clone()).collect();
    for g in &fallbacks { edits.extend(g.iter().cloned()); }
    path = apply_edits(standing, &edits, standing, median);
    for group in &fallbacks {
        let keep: Vec<Edit> = edits.iter().filter(|e| !group.iter().any(|g| g.id == e.id)).cloned().collect();
        let candidate = apply_edits(standing, &keep, standing, median);
        if case_value(&candidate, &group[0].row.case, ctx).is_some() { edits = keep; path = candidate; }
        else { overridden.extend(group.iter().map(|e| Row { standing: c.a.get(&e.row.key()).and_then(|x| x.value), fresh: e.value, ..e.row.clone() })); }
    }
    let changed = edits.iter().map(|e| Row { standing: c.a.get(&e.row.key()).and_then(|x| x.value), fresh: e.value, ..e.row.clone() }).collect();
    Adoption { path, changed, overridden }
}

/// `confirmedFresh` when no row ends changed, else `revised` (reason `freshEstimate`).
pub fn fresh_outcome(changes: &[&[Row]]) -> (&'static str, Option<&'static str>) {
    let mut last: Ordered<Row> = Ordered::new();
    for row in changes.iter().flat_map(|c| c.iter()) {
        let k = row.key();
        let merged = match last.get(&k) { Some(first) => Row { standing: first.standing, ..row.clone() }, None => row.clone() };
        last.set(k, merged);
    }
    if last.0.iter().any(|(_, r)| r.standing != r.fresh) { ("revised", Some("freshEstimate")) } else { ("confirmedFresh", None) }
}

/// Replays the adopted rows onto the old forecast, for the valuation bridge.
pub fn bridge_forecast(before: &Value, after: &Value, addresses: &[Row]) -> Value {
    let mut next = before.clone();
    if addresses.iter().any(|r| r.row == "actualYear") {
        let year = fiscal_year(after.get("path").and_then(|p| p.get("actual")).unwrap_or(&Value::Null));
        let mut p = before.get("path").cloned().unwrap_or_default();
        p.set("actual", after.get("path").and_then(|x| x.get("actual")).cloned().unwrap_or_default());
        let forecasts: Vec<Value> = p.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|f| fiscal_year(f) > year).collect();
        p.set("forecasts", Value::Array(forecasts));
        let mut cases = Map::new();
        for n in CASES {
            let mut c = before.get("cases").and_then(|x| x.get(n)).cloned().unwrap_or_default();
            match c.get("overrides").and_then(Value::as_array).cloned() {
                Some(list) => c.set("overrides", Value::Array(list.into_iter().filter(|o| o.get("year").and_then(Value::as_f64).is_some_and(|y| y > year)).collect())),
                // `overrides: undefined` drops the field.
                None => { if let Some(m) = c.as_object_mut() { m.remove("overrides"); } }
            }
            cases.insert(n, c);
        }
        next = obj! {"path" => p, "cases" => Value::Object(cases)};
    }
    let keys: Vec<String> = addresses.iter().map(Row::key).collect();
    let rows = compare(&next, after).rows;
    rows.into_iter().fold(next, |draft, (row, _)| {
        if !keys.contains(&row.key()) { return draft; }
        let source = after.get("cases").and_then(|c| c.get(&row.case)).cloned().unwrap_or_default();
        let evidence = (row.kind == "residual" && source.str_or("kind", "") == "floor").then(|| vec![source.get("residualSourceId").filter(|s| !s.is_null()).cloned().unwrap_or_else(|| "".into())]);
        write_row(&draft, &row, row.fresh, after, evidence.as_deref())
    })
}
