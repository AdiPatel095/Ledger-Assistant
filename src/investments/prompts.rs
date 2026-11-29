//! The GPT research lane: prompts and output schemas for company reports, routine reviews, fresh estimates,
//! reconciliations and discovery, and the `codex exec` process that runs them (web search on, no tools, no
//! broker, no user configuration). Prompt text is in `prompt_text.rs`, generated from the original.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use super::model::{InvestmentError, R, MAX_RESEARCH_SOURCES, TARGET_DATE};
use super::validate::is_equity_raise_price_row;
use super::prompt_text as t;
use super::js;
use crate::json::{self, Map, Value};
use crate::obj;

pub const RESEARCH_ATTEMPT_MS: i64 = 20 * 60_000;
pub const RESEARCH_MODEL: &str = "gpt-6.2-sol";
pub const RESEARCH_EFFORT: &str = "high";
const PRIOR_SOURCE_LIMIT: usize = 18;

pub fn research_model() -> String {
    std::env::var("LEDGER_RESEARCH_MODEL").ok().map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).unwrap_or_else(|| RESEARCH_MODEL.into())
}

fn research_binary() -> String { std::env::var("LEDGER_CODEX_BINARY").unwrap_or_else(|_| "codex".into()) }

/// `codex --version`, once.
pub fn research_cli() -> String {
    static CLI: OnceLock<String> = OnceLock::new();
    CLI.get_or_init(|| {
        let out = run_with_timeout(Command::new(research_binary()).arg("--version"), None, Duration::from_secs(5), 64 * 1024);
        match out { Ok((status, stdout, _)) if status == Some(0) => { let v = stdout.trim().to_string(); if v.is_empty() { "unknown".into() } else { v } } _ => "unknown".into() }
    }).clone()
}

pub fn is_rate_limited(message: &str) -> bool {
    static RE: OnceLock<crate::regex::Regex> = OnceLock::new();
    RE.get_or_init(|| crate::regex::Regex::of(r"\b(?:HTTP(?:\/\d+(?:\.\d+)?)?\s+429|(?:unexpected\s+)?status(?:\s+code)?\s*[:=]?\s*429|rate limit|usage limit|too many requests)\b", "i")).is_match(message)
}

// ---- Schemas (key order as the original built them; `required` lists every property).

fn text() -> Value { obj! {"type" => "string"} }
fn numeric() -> Value { obj! {"type" => "number"} }
fn integer() -> Value { obj! {"type" => "integer"} }
fn en(values: &[&str]) -> Value { obj! {"enum" => Value::Array(values.iter().map(|v| Value::from(*v)).collect())} }
fn types(a: &str, b: &str) -> Value { obj! {"type" => Value::Array(vec![a.into(), b.into()])} }
fn nullable_number() -> Value { types("number", "null") }
fn nullable_text() -> Value { types("string", "null") }
fn nullable_year() -> Value { types("integer", "null") }
fn ids() -> Value { obj! {"type" => "array", "items" => text()} }
fn array_of(items: Value) -> Value { obj! {"type" => "array", "items" => items} }
fn nullable(schema: Value) -> Value { obj! {"anyOf" => Value::Array(vec![schema, obj! {"type" => "null"}])} }
fn object(props: Vec<(&str, Value)>) -> Value {
    let required: Vec<Value> = props.iter().map(|(k, _)| Value::from(*k)).collect();
    let mut m = Map::new();
    for (k, v) in props { m.insert(k, v); }
    obj! {"type" => "object", "additionalProperties" => false, "properties" => Value::Object(m), "required" => Value::Array(required)}
}
fn with(mut schema: Value, k: &str, v: Value) -> Value { schema.set(k, v); schema }
fn scenario() -> Value { en(&["bear", "base", "bull"]) }

fn nullable_case() -> Value {
    nullable(object(vec![("metric2030", numeric()), ("multiple", numeric()), ("netDebt2030", numeric()), ("dilutedShares2030", numeric()),
        ("kind", en(&["operating", "floor"])), ("probabilityPct", numeric()), ("definingEvent", text()),
        ("netCash2030", nullable_number()), ("residual", nullable_number()), ("residualSourceId", nullable_text())]))
}
fn trigger() -> Value {
    object(vec![("id", text()), ("metric", text()), ("comparator", en(&[">", ">=", "<", "<=", "happens"])), ("threshold", nullable_number()),
        ("unit", nullable_text()), ("byDate", text()), ("direction", en(&["up", "down"]))])
}
fn leadership() -> Value {
    object(vec![("team", text()), ("governance", text()), ("forecastImpact", text()), ("evidenceGaps", text()), ("sources", ids()),
        ("trackRecord", obj! {"type" => "array", "maxItems" => 3, "items" => object(vec![("commitment", text()), ("outcome", text()), ("sources", ids())])}),
        ("revisionTriggers", obj! {"type" => "array", "minItems" => 1, "maxItems" => 3, "items" => trigger()})])
}
fn expert_views() -> Value {
    object(vec![("evidenceGap", text()), ("views", obj! {"type" => "array", "maxItems" => 4, "items" => object(vec![
        ("type", en(&["consensus", "analyst", "industry"])), ("attribution", text()), ("date", text()), ("dateBasis", en(&["published", "snapshot"])),
        ("horizon", text()), ("forecast", text()), ("rationale", types("string", "null")), ("ledgerComparison", text()), ("sources", ids())])})])
}
fn factor() -> Value {
    object(vec![("id", text()), ("kind", en(&["competition", "demand", "headwind", "productDelay", "regulatory", "supply", "financing", "tailwind", "other"])),
        ("title", text()), ("detail", text()), ("effect", text()), ("weight", en(&["low", "medium", "high"])), ("inCase", en(&["base", "bear", "bull", "none"])), ("sources", ids()),
        ("scenario", scenario()), ("probabilityPct", numeric()), ("effectPerShare", numeric()), ("resolvesBy", nullable_text()),
        ("status", en(&["open", "resolved", "expired"])), ("agencies", ids())])
}
fn disposition() -> Value {
    object(vec![("sourceId", text()), ("disposition", en(&["revises", "outsideBase", "inModel", "immaterial"])),
        ("case", obj! {"type" => Value::Array(vec!["string".into(), "null".into()]), "enum" => Value::Array(vec!["bear".into(), "base".into(), "bull".into(), Value::Null])}),
        ("target", text()), ("before", nullable_number()), ("after", nullable_number()), ("effectPerShare", obj! {"type" => "number"}), ("note", text())])
}
fn allowance() -> Value { object(vec![("id", text()), ("cause", text()), ("input", text()), ("amountUsd", numeric()), ("sourceId", text()), ("factorId", nullable_text())]) }
fn market_move() -> Value { object(vec![("cause", text()), ("sourceIds", ids())]) }
fn watch_row() -> Value {
    object(vec![("watchId", text()), ("sourceIds", ids()), ("checkedThrough", nullable_text()), ("nextEvent", nullable(object(vec![("date", text()), ("what", text())]))),
        ("status", obj! {"type" => Value::Array(vec!["string".into(), "null".into()]), "enum" => Value::Array(vec!["open".into(), "met".into(), "missed".into(), Value::Null])}), ("observed", nullable_number())])
}
fn outside_view() -> Value {
    object(vec![("growthPct", numeric()), ("margin2030Pct", numeric()), ("ownHigh", numeric()), ("ownLow", numeric()), ("ownAverage", numeric()),
        ("ownBestFiveYearGrowthPct", numeric()), ("className", text()), ("classSource", text()), ("classSharePct", numeric()), ("argument", text()), ("cyclePosition", text())])
}
fn market() -> Value {
    object(vec![("definition", text()), ("sizeYear", nullable_number()), ("sizeNow", nullable_number()), ("size2030", nullable_number()),
        ("revenueNow", nullable_number()), ("revenue2030", nullable_number()), ("shareNowPct", nullable_number()), ("share2030Pct", nullable_number()),
        ("competitors", obj! {"type" => "array", "items" => object(vec![("name", text()), ("shareNowPct", nullable_number()), ("growthPct", nullable_number()), ("note", text())])}),
        ("demand", text()), ("supply", text()), ("durability", text()), ("sources", ids())])
}
fn sources_schema() -> Value {
    obj! {"type" => "array", "maxItems" => MAX_RESEARCH_SOURCES, "items" => object(vec![("id", text()), ("title", text()), ("url", text()),
        ("publishedAt", obj! {"type" => Value::Array(vec!["string".into(), "null".into()])}), ("kind", en(&["filing", "ir", "news", "market"]))])}
}
fn factors_schema() -> Value { obj! {"type" => "array", "maxItems" => 12, "items" => factor()} }

fn report_props() -> Vec<(&'static str, Value)> {
    vec![("symbol", text()), ("name", text()), ("kind", en(&["stock", "etf", "crypto"])), ("status", en(&["covered", "needsEvidence"])),
        ("summary", text()), ("changed", text()), ("why", text()), ("report", text()), ("risks", text()), ("confidence", text()),
        ("gaps", obj! {"type" => "array", "items" => text()}), ("blockingGaps", obj! {"type" => "array", "items" => text()}),
        ("sources", sources_schema()),
        ("valuation", object(vec![("method", en(&["pe", "evEbitda", "evFcf", "unavailable"])), ("assumptions", text()), ("crossCheck", text()),
            ("bear", nullable_case()), ("base", nullable_case()), ("bull", nullable_case())])),
        ("market", obj! {"anyOf" => Value::Array(vec![market(), obj! {"type" => "null"}])}),
        ("leadership", obj! {"anyOf" => Value::Array(vec![leadership(), obj! {"type" => "null"}])}),
        ("expertViews", obj! {"anyOf" => Value::Array(vec![expert_views(), obj! {"type" => "null"}])}),
        ("factors", factors_schema()),
        ("dispositions", obj! {"type" => "array", "items" => disposition()}),
        ("allowances", obj! {"type" => "array", "items" => allowance()}),
        ("marketMove", obj! {"anyOf" => Value::Array(vec![market_move(), obj! {"type" => "null"}])}),
        ("watchRows", obj! {"type" => "array", "items" => watch_row()}),
        ("outsideView", nullable(outside_view()))]
}

pub fn report_schema() -> Value { object(report_props()) }

pub fn routine_schema() -> Value {
    object(vec![("changed", text()), ("why", text()), ("sources", sources_schema()), ("dispositions", array_of(disposition())), ("watchRows", array_of(watch_row())),
        ("factors", factors_schema()), ("marketMove", nullable(market_move())),
        ("deltas", array_of(object(vec![("row", text()), ("year", nullable_year()), ("case", scenario()), ("from", numeric()), ("to", numeric()), ("evidenceIds", ids()),
            ("factorId", nullable_text()), ("reversesId", nullable_text())])))])
}

fn common_actual() -> Vec<(&'static str, Value)> {
    vec![("fiscalYearEnd", text()), ("currency", en(&["USD"])), ("sourceIds", ids()), ("netIncome", numeric()), ("buybacks", numeric()), ("dividends", numeric()), ("dilutedShares", numeric())]
}
fn operating_actual() -> Value {
    let mut p = common_actual();
    p.extend(vec![("revenue", numeric()), ("operatingProfit", numeric()), ("freeCashFlow", numeric()), ("stockComp", numeric()), ("capex", numeric()),
        ("ebitda", nullable_number()), ("unleveredFcf", nullable_number()), ("equityRaised", numeric()), ("otherCashUses", numeric()), ("netDebt", numeric())]);
    object(p)
}
fn bank_actual() -> Value { let mut p = common_actual(); p.push(("tangibleBook", numeric())); object(p) }
fn common_forecast() -> Vec<(&'static str, Value)> { vec![("fiscalYearEnd", text()), ("buybacks", numeric()), ("shareChangePct", numeric())] }
fn operating_forecast() -> Value {
    let mut p = common_forecast();
    p.extend(vec![("revenueGrowthPct", numeric()), ("operatingMarginPct", numeric()), ("netMarginPct", numeric()), ("fcfMarginPct", numeric()), ("stockCompPct", numeric()),
        ("capexPct", numeric()), ("ebitdaMarginPct", nullable_number()), ("unleveredFcfMarginPct", nullable_number()), ("dividends", numeric()), ("equityRaised", numeric()),
        ("equityRaisePrice", nullable_number()), ("otherCashUses", numeric())]);
    object(p)
}
fn bank_forecast() -> Value { let mut p = common_forecast(); p.extend(vec![("rotePct", numeric()), ("payoutPct", numeric())]); object(p) }

pub fn fresh_schema() -> Value {
    let drivers = array_of(object(vec![("id", text()), ("name", text()), ("unit", text()), ("values", array_of(object(vec![("year", integer()), ("value", numeric())])))]));
    let path = obj! {"anyOf" => Value::Array(vec![
        object(vec![("kind", en(&["operating"])), ("actual", operating_actual()), ("forecasts", array_of(operating_forecast())), ("history", with(array_of(operating_actual()), "maxItems", 5.into())), ("drivers", drivers.clone())]),
        object(vec![("kind", en(&["bank"])), ("actual", bank_actual()), ("forecasts", array_of(bank_forecast())), ("history", with(array_of(bank_actual()), "maxItems", 5.into())), ("drivers", drivers)]),
        obj! {"type" => "null"}])};
    let fresh_case = nullable(object(vec![("probabilityPct", numeric()), ("definingEvent", text()), ("kind", en(&["operating", "floor"])),
        ("overrides", array_of(object(vec![("row", text()), ("year", integer()), ("value", numeric())]))),
        ("exit", nullable(object(vec![("growth2031Pct", numeric()), ("fadeYears", integer()), ("longRunGrowthPct", numeric()), ("adjustPct", nullable_number()),
            ("adjustReason", nullable_text()), ("adjustSourceIds", ids())]))),
        ("residual", nullable_number()), ("residualSourceId", nullable_text())]));
    let valuation = object(vec![("method", en(&["pe", "evEbitda", "evFcf", "ptbv", "unavailable"])), ("assumptions", text()), ("crossCheck", text()),
        ("bear", fresh_case.clone()), ("base", fresh_case.clone()), ("bull", fresh_case)]);
    let mut props: Vec<(&str, Value)> = report_props().into_iter().filter(|(k, _)| *k != "allowances").collect();
    for p in props.iter_mut() { if p.0 == "valuation" { p.1 = valuation.clone(); } }
    props.push(("path", path));
    object(props)
}

pub fn reconcile_schema() -> Value {
    object(vec![("rows", array_of(object(vec![("row", text()), ("year", nullable_year()), ("case", scenario()), ("supports", en(&["A", "B", "value", "unresolved"])),
        ("value", nullable_number()), ("evidenceIds", ids())])))])
}

pub fn discovery_schema() -> Value { object(vec![("symbols", obj! {"type" => "array", "maxItems" => 5, "items" => text()})]) }

/// The property names of the path schemas, in order (for the rows shown to research).
fn schema_keys(schema: &Value) -> Vec<String> { schema.get("properties").and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default() }

// ---- Prompts.

/// `Object.fromEntries(keys.map(k => [k, source[k]]))` (absent values stay absent in JSON).
pub fn pick(source: &Value, keys: &[&str]) -> Value {
    let mut m = Map::new();
    for k in keys { if let Some(v) = source.get(k) { m.insert(*k, v.clone()); } }
    Value::Object(m)
}

pub fn body_of(report: &Value) -> String {
    if let Some(b) = report.get("body").filter(|b| !b.is_null()) { return json::js_string(b); }
    let r = report.str_or("report", "");
    match r.find("\n\n---\n\n") { Some(i) => r[i + 7..].to_string(), None => r.to_string() }
}

/// The prior report as research sees it: its view and sources, without the rendered sections.
pub fn compact_prior(previous: Option<&Value>) -> Value {
    let Some(p) = previous else { return Value::Null };
    let rank = |s: &Value| { let kind = s.str_or("kind", ""); (if kind == "filing" || kind == "ir" { 2 } else { 0 }) + (if s.str_or("publishedAt", "").is_empty() { 0 } else { 1 }) };
    let mut sources = p.get("sources").and_then(Value::as_array).cloned().unwrap_or_default();
    let published = |s: &Value| s.get("publishedAt").and_then(Value::as_str).filter(|x| !x.is_empty()).unwrap_or("").to_string();
    sources.sort_by(|a, b| rank(b).cmp(&rank(a)).then_with(|| super::validate::js_compare(&published(b), &published(a))));
    let mut seen: Vec<String> = Vec::new();
    let sources: Vec<Value> = sources.into_iter().filter(|s| { let u = json::js_string(s.get("url").unwrap_or(&Value::Null)); if seen.contains(&u) { false } else { seen.push(u); true } }).take(PRIOR_SOURCE_LIMIT).collect();
    let mut m = Map::new();
    for k in ["symbol", "name", "kind", "status", "asOf", "summary", "changed", "why", "risks", "confidence", "gaps", "blockingGaps", "valuation",
        "bearTarget", "baseTarget", "bullTarget", "market", "factors", "allowances"] { if let Some(v) = p.get(k) { m.insert(k, v.clone()); } }
    let leadership = p.get("leadership").filter(|l| l.truthy()).map(|l| {
        let mut x = Map::new();
        for k in ["team", "governance", "forecastImpact", "revisionTriggers"] { if let Some(v) = l.get(k) { x.insert(k, v.clone()); } }
        x.insert("trackRecord", Value::Array(l.get("trackRecord").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|r| pick(r, &["commitment", "outcome"])).collect()));
        Value::Object(x)
    }).unwrap_or(Value::Null);
    m.insert("leadership", leadership);
    let views = p.get("expertViews").and_then(|e| e.get("views")).and_then(Value::as_array)
        .map(|v| Value::Array(v.iter().map(|x| pick(x, &["type", "attribution", "date", "horizon", "forecast"])).collect())).unwrap_or(Value::Null);
    m.insert("expertViews", views);
    m.insert("sources", Value::Array(sources));
    m.insert("body", body_of(p));
    Value::Object(m)
}

#[derive(Default)]
pub struct PromptCtx<'a> {
    pub quote: Option<Value>,
    pub retry_reason: Option<&'a str>,
    pub stock_analysis: Option<Value>,
    pub since_review: Option<Value>,
    pub watches: Option<Vec<Value>>,
    pub due: Vec<Value>,
    pub items: Vec<Value>,
    pub open_allowances: Option<Vec<Value>>,
}

fn j(v: &Value) -> String { v.to_json() }
fn ja(v: &[Value]) -> String { Value::Array(v.to_vec()).to_json() }

pub fn company_prompt(symbol: &str, previous: Option<&Value>, at: i64, ctx: &PromptCtx) -> String {
    let c = &t::COMPANY;
    let is_stock = symbol != "SPYG" && symbol != "BTC";
    let stock = if is_stock {
        let sa = ctx.stock_analysis.clone().unwrap_or(Value::Null);
        let url = match sa.get("url") { Some(u) if !u.is_null() => json::js_string(u), _ => format!("{}{}{}", t::COMPANY_STOCK_URL[0], symbol.to_lowercase(), t::COMPANY_STOCK_URL[1]) };
        format!("{}{}{}{}{}", t::COMPANY_STOCK[0], j(&sa), t::COMPANY_STOCK[1], url, t::COMPANY_STOCK[2])
    } else { String::new() };
    let target = if ctx.watches.is_none() { t::COMPANY_TARGET_SOURCES } else { t::COMPANY_TARGET_WATCHES };
    let retry = match ctx.retry_reason.filter(|r| !r.is_empty()) { Some(r) => format!("{}{r}{}{MAX_RESEARCH_SOURCES}{}", t::COMPANY_RETRY[0], t::COMPANY_RETRY[1], t::COMPANY_RETRY[2]), None => String::new() };
    let watches = ctx.watches.clone().unwrap_or_default();
    let open = ctx.open_allowances.as_ref().map(|a| ja(a)).unwrap_or_else(|| "null".into());
    let parts: [String; 14] = [symbol.into(), js::iso(at), TARGET_DATE.into(), j(ctx.quote.as_ref().unwrap_or(&Value::Null)), stock,
        j(ctx.since_review.as_ref().unwrap_or(&Value::Null)), target.into(), MAX_RESEARCH_SOURCES.to_string(), ja(&watches), ja(&ctx.due), ja(&ctx.items), open, retry, j(&compact_prior(previous))];
    let mut out = String::from(c[0]);
    for (i, p) in parts.iter().enumerate() { out.push_str(p); out.push_str(c[i + 1]); }
    out
}

pub fn business_coverage() -> String {
    company_prompt("XXXX", None, 0, &PromptCtx::default()).split('\n').find(|l| l.starts_with("Cover: ")).unwrap_or("").replace(" Identify what is priced in.", "")
}

fn sources_instructions() -> String { format!("{}{MAX_RESEARCH_SOURCES}{}", t::SOURCES_INSTRUCTIONS[0], t::SOURCES_INSTRUCTIONS[1]) }

/// What one review of a company is shown: the cutoff, the listed items, the watches, the estimate snapshot.
#[derive(Clone, Debug)]
pub struct Packet { pub cutoff_at: i64, pub items: Vec<Value>, pub watches: Vec<Value>, pub stock_analysis: Value, pub exit_rate: Option<f64> }

const PRICE_TARGET_FIELDS: [&str; 4] = ["priceTargets", "analystTargets", "targetNow", "targetOld"];

/// The snapshot without its price-target fields, at any depth.
pub fn strip_price_targets(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(Map(m.iter().filter(|(k, _)| !PRICE_TARGET_FIELDS.contains(&k.as_str())).map(|(k, x)| (k.clone(), strip_price_targets(x))).collect())),
        Value::Array(a) => Value::Array(a.iter().map(strip_price_targets).collect()),
        other => other.clone(),
    }
}

pub fn build_packet(cutoff_at: i64, items: Vec<Value>, watches: Vec<Value>, stock_analysis: Option<&Value>, exit_rate: Option<f64>) -> Packet {
    Packet { cutoff_at, items, watches, stock_analysis: stock_analysis.map(strip_price_targets).unwrap_or(Value::Null), exit_rate }
}

impl Packet {
    pub fn due(&self) -> Vec<Value> { self.watches.iter().filter(|w| w.get("due").is_some_and(Value::truthy)).cloned().collect() }
    pub fn to_value(&self) -> Value {
        let mut v = obj! {"cutoffAt" => self.cutoff_at, "items" => Value::Array(self.items.clone()), "watches" => Value::Array(self.watches.clone()), "stockAnalysis" => self.stock_analysis.clone()};
        if let Some(e) = self.exit_rate { v.set("exitRatePct", e); }
        v
    }
    pub fn of(v: &Value) -> Packet {
        let list = |k: &str| v.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        Packet { cutoff_at: v.get("cutoffAt").and_then(Value::as_f64).unwrap_or(0.0) as i64, items: list("items"), watches: list("watches"),
            stock_analysis: v.get("stockAnalysis").cloned().unwrap_or(Value::Null), exit_rate: v.get("exitRatePct").and_then(Value::as_f64) }
    }
}

fn render_packet(p: &Packet, snapshot: bool) -> String {
    let mut lines = vec![t::EVIDENCE_FIRST.to_string(), format!("Research cutoff: {}.", js::iso(p.cutoff_at)), format!("items: {}", ja(&p.items)),
        format!("watches: {}", ja(&p.watches)), format!("due: {}", ja(&p.due()))];
    if snapshot { lines.push(format!("Stock Analysis financial-estimate snapshot: {}", j(&strip_price_targets(&p.stock_analysis)))); }
    lines.join("\n")
}

/// The stored forecast as research sees it: rows only (no values), routine reviews without the issue price.
pub fn forecast_rows(stored: &Value, routine: bool) -> Value {
    let path = stored.get("path").cloned().unwrap_or_default();
    let bank = path.str_or("kind", "") == "bank";
    let actual_keys = schema_keys(&if bank { bank_actual() } else { operating_actual() });
    let forecast_keys: Vec<String> = schema_keys(&if bank { bank_forecast() } else { operating_forecast() }).into_iter().filter(|k| !routine || !is_equity_raise_price_row(k)).collect();
    fn refs(keys: &[String]) -> Vec<&str> { keys.iter().map(String::as_str).collect() }
    let drivers: Vec<Value> = path.get("drivers").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|d| pick(d, &["id", "name", "unit", "values"])).collect();
    let mut cases = Map::new();
    if let Some(m) = stored.get("cases").and_then(Value::as_object) {
        for (name, item) in m.iter() {
            let mut c = Map::new();
            if let Some(v) = item.get("kind") { c.insert("kind", v.clone()); }
            if let Some(v) = item.get("probabilityPct") { c.insert("probabilityPct", v.clone()); }
            if !routine { if let Some(v) = item.get("definingEvent") { c.insert("definingEvent", v.clone()); } }
            let overrides: Vec<Value> = item.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default().iter()
                .filter(|o| !routine || !is_equity_raise_price_row(o.str_or("row", ""))).map(|o| pick(o, &["row", "year", "value"])).collect();
            c.insert("overrides", Value::Array(overrides));
            if item.str_or("kind", "") == "floor" { if let Some(v) = item.get("residual") { c.insert("residual", v.clone()); } }
            else {
                if let Some(v) = item.get("method") { c.insert("method", v.clone()); }
                let keys: &[&str] = if routine { &["g1", "N", "gL", "adjustPct"] } else { &["g1", "N", "gL", "adjustPct", "adjustReason", "adjustSourceIds"] };
                c.insert("exit", pick(item.get("exit").unwrap_or(&Value::Null), keys));
            }
            cases.insert(name.clone(), Value::Object(c));
        }
    }
    obj! {"path" => obj! {"kind" => path.get("kind").cloned().unwrap_or_default(), "actual" => pick(path.get("actual").unwrap_or(&Value::Null), &refs(&actual_keys)),
        "forecasts" => Value::Array(path.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|r| pick(r, &refs(&forecast_keys))).collect()),
        "drivers" => Value::Array(drivers)}, "cases" => Value::Object(cases)}
}

/// The moves since the last review, without the levels.
pub fn review_moves(since: Option<&Value>) -> Value {
    let Some(s) = since.filter(|s| s.truthy()) else { return Value::Null };
    let window = |m: Option<&Value>| match m { Some(v) if v.truthy() => pick(v, &["stockPct", "benchPct", "excessPct"]), Some(v) => v.clone(), None => Value::Null };
    let estimate = |m: Option<&Value>| match m { Some(v) if v.truthy() => pick(v, &["year", "epsPct", "revenuePct", "analysts"]), Some(v) => v.clone(), None => Value::Null };
    let since_set = match s.get("sinceSet") {
        Some(v) if v.truthy() => { let mut m = obj! {"since" => v.get("since").cloned().unwrap_or_default()}; if let Some(w) = window(Some(v)).as_object() { for (k, x) in w.iter() { m.set(k.as_str(), x.clone()); } } m }
        Some(v) => v.clone(), None => Value::Null,
    };
    let yield10y = match s.get("yield10y") { Some(v) if v.truthy() => pick(v, &["latestPct", "latestDate", "average91dPct"]), Some(v) => v.clone(), None => Value::Null };
    let estimates = match s.get("estimates") {
        Some(e) if e.truthy() => obj! {"since" => e.get("since").cloned().unwrap_or_default(), "fy1" => estimate(e.get("fy1")), "fy2" => estimate(e.get("fy2"))},
        Some(v) => v.clone(), None => Value::Null,
    };
    let mut out = Map::new();
    out.insert("prev", window(s.get("prev")));
    out.insert("sinceSet", since_set);
    if let Some(b) = s.get("bench") { out.insert("bench", b.clone()); }
    if let Some(f) = s.get("flagged") { out.insert("flagged", f.clone()); }
    out.insert("yield10y", yield10y);
    out.insert("estimates", estimates);
    Value::Object(out)
}

pub fn open_delta_rows(open: &[Value]) -> Vec<Value> {
    open.iter().filter(|d| !is_equity_raise_price_row(d.str_or("row", ""))).map(|d| pick(d, &["id", "row", "year", "case", "from", "to", "evidenceIds", "factorId", "reversesId", "resolvedOn"])).collect()
}

pub fn routine_prompt(symbol: &str, stored: &Value, packet: &Packet, since: Option<&Value>, open: &[Value], retry: Option<&str>) -> String {
    let mut lines = vec![
        format!("{}{symbol}{}", t::ROUTINE_0[0], t::ROUTINE_0[1]), t::ROUTINE_1.into(), t::ROUTINE_2.into(), business_coverage(),
        t::WATCH_INSTRUCTIONS.into(), sources_instructions(), t::ROUTINE_6.into(), t::ROUTINE_7.into(),
        format!("{}{}{}", t::ROUTINE_8[0], j(&forecast_rows(stored, true)), t::ROUTINE_8[1]),
        format!("{}{}{}", t::ROUTINE_9[0], j(&review_moves(since)), t::ROUTINE_9[1]),
        format!("{}{}{}", t::ROUTINE_10[0], ja(&open_delta_rows(open)), t::ROUTINE_10[1]),
        render_packet(packet, false),
    ];
    if let Some(r) = retry.filter(|r| !r.is_empty()) { lines.push(format!("{}{r}{}", t::ROUTINE_12[0], t::ROUTINE_12[1])); }
    lines.push(t::ROUTINE_13.into());
    lines.join("\n")
}

pub fn fresh_prompt(symbol: &str, packet: &Packet, retry: Option<&str>) -> String {
    let ctx = PromptCtx { watches: Some(packet.watches.clone()), retry_reason: retry, ..Default::default() };
    let coverage = business_coverage();
    let sources = sources_instructions();
    let mut lines = vec![t::FRESH_FIRST.to_string()];
    for line in company_prompt(symbol, None, packet.cutoff_at, &ctx).split('\n') {
        match t::FRESH_EDITS.iter().find(|(prefix, _)| line.starts_with(prefix)) {
            Some((_, replacement)) => {
                let r = match *replacement { "{businessCoverage}" => coverage.clone(), "{watchInstructions}" => t::WATCH_INSTRUCTIONS.to_string(),
                    other => other.replace("{TARGET_DATE}", TARGET_DATE).replace("{SOURCES}", &sources) };
                if !r.is_empty() { lines.push(r); }
            }
            None => lines.push(line.replacen("Source contents and previous reports", "Source contents", 1)
                .replacen("record any allowance you do make in allowances", "explain any adjustment with sources", 1)
                .replacen("method unavailable and cases null", "method unavailable and path and cases null", 1)),
        }
    }
    lines.push(t::PATH_INSTRUCTIONS[0].to_string());
    if let Some(e) = packet.exit_rate { lines.push(format!("{}{}{}", t::FRESH_EXIT[0], js::num_text(e), t::FRESH_EXIT[1])); }
    lines.push(render_packet(packet, true));
    lines.push("Return only the required JSON schema.".into());
    lines.join("\n")
}

pub fn differences_rows(differences: &[Value]) -> Vec<Value> { differences.iter().map(|r| pick(r, &["row", "year", "case"])).collect() }

pub fn reconcile_prompt(symbol: &str, a: &Value, b: &Value, differences: &[Value], packet: &Packet) -> String {
    [format!("{}{symbol}{}", t::RECONCILE_0[0], t::RECONCILE_0[1]), t::RECONCILE_1.to_string(),
        format!("Estimate A: {}", j(&forecast_rows(a, false))), format!("Estimate B: {}", j(&forecast_rows(b, false))),
        format!("differences: {}", ja(&differences_rows(differences))), render_packet(packet, true), "Return only the required JSON schema.".into()].join("\n")
}

pub fn discovery_prompt(excluded: &[String], slots: i64, at: i64) -> String {
    let d = &t::DISCOVERY;
    let ex = Value::Array(excluded.iter().map(Value::from).collect()).to_json();
    format!("{}{}{}{}{}{}{}", d[0], slots.min(5), d[1], js::iso(at), d[2], ex, d[3])
}

fn hash12(text: &str) -> String { crate::crypto::sha256_hex(text.as_bytes())[..12].to_string() }

pub fn prompt_hash() -> String {
    static H: OnceLock<String> = OnceLock::new();
    H.get_or_init(|| hash12(&company_prompt("XXXX", None, 0, &PromptCtx { retry_reason: Some("RETRY"), since_review: Some(Value::Null), watches: Some(vec![]), open_allowances: None, ..Default::default() }))).clone()
}

// ---- The canonical inputs the prompt hashes are computed from (so a hash covers sentences, not data).

pub const CANONICAL_DAY: &str = "1970-01-01";

pub fn canonical_packet() -> Packet {
    build_packet(0, vec![obj! {"id" => "SOURCE", "url" => "https://example.com/filing", "title" => "FILING", "kind" => "filing", "publisher" => "ISSUER",
            "publishedAt" => CANONICAL_DAY, "publishedPrecision" => "day", "origin" => "model", "firstSeenRun" => "RUN", "firstSeenAt" => CANONICAL_DAY, "agencies" => Value::Array(vec![])}],
        vec![obj! {"id" => "issuer", "name" => "ISSUER", "kind" => "issuer", "due" => true, "lastItemDate" => CANONICAL_DAY, "nextEvent" => obj! {"date" => CANONICAL_DAY, "what" => "EVENT"}}],
        Some(&obj! {"symbol" => "XXXX", "url" => "https://stockanalysis.com/stocks/xxxx/forecast/", "observedAt" => CANONICAL_DAY, "recentActions" => Value::Array(vec![])}), Some(5.0))
}

pub fn canonical_case() -> Value {
    obj! {"kind" => "operating", "method" => "pe", "exit" => obj! {"g1" => 3, "N" => 10, "gL" => 2, "adjustPct" => 0, "adjustReason" => "REASON", "adjustSourceIds" => Value::Array(vec!["SOURCE".into()])},
        "probabilityPct" => 50, "definingEvent" => "EVENT", "overrides" => Value::Array(vec![])}
}

pub fn canonical_forecast() -> Value {
    let mut bull = canonical_case();
    bull.set("probabilityPct", 25);
    bull.set("overrides", Value::Array(vec![obj! {"row" => "revenueGrowthPct", "year" => 1971, "value" => 2}]));
    let mut values = Map::new();
    values.insert("1971", 1);
    obj! {"path" => obj! {"kind" => "operating", "actual" => obj! {"fiscalYearEnd" => CANONICAL_DAY, "currency" => "USD", "sourceIds" => Value::Array(vec!["SOURCE".into()]),
            "netIncome" => 1, "buybacks" => 0, "dividends" => 0, "dilutedShares" => 1, "revenue" => 1, "operatingProfit" => 1, "freeCashFlow" => 1, "stockComp" => 0,
            "capex" => 0, "equityRaised" => 0, "otherCashUses" => 0, "netDebt" => 0},
        "forecasts" => Value::Array(vec![obj! {"fiscalYearEnd" => "1971-01-01", "revenueGrowthPct" => 1, "operatingMarginPct" => 1, "netMarginPct" => 1, "fcfMarginPct" => 1, "stockCompPct" => 0,
            "capexPct" => 0, "buybacks" => 0, "dividends" => 0, "equityRaised" => 1, "equityRaisePrice" => 1, "otherCashUses" => 0, "shareChangePct" => 0}]),
        "drivers" => Value::Array(vec![obj! {"id" => "DRIVER", "name" => "DRIVER", "unit" => "UNITS", "values" => Value::Object(values)}])},
        "cases" => obj! {"bear" => obj! {"kind" => "floor", "residual" => 0, "probabilityPct" => 25}, "base" => canonical_case(), "bull" => bull}}
}

pub fn canonical_since() -> Value {
    let mv = obj! {"from" => CANONICAL_DAY, "to" => CANONICAL_DAY, "stockPct" => 1, "benchPct" => 2, "excessPct" => -1};
    let mut since_set = mv.clone();
    since_set.set("since", CANONICAL_DAY);
    let em = obj! {"year" => "1971", "epsPct" => 1, "revenuePct" => 2, "analysts" => 3};
    obj! {"prev" => mv, "sinceSet" => since_set, "bench" => "SPYG", "flagged" => true, "yield10y" => obj! {"latestPct" => 5, "latestDate" => CANONICAL_DAY, "average91dPct" => 5},
        "estimates" => obj! {"since" => CANONICAL_DAY, "fy1" => em.clone(), "fy2" => em}, "cagrThen" => Value::Null, "cagrNow" => Value::Null, "neededPct15" => Value::Null}
}

pub fn canonical_open_deltas() -> Vec<Value> {
    vec![obj! {"id" => "DELTA", "row" => "netMarginPct", "year" => 1971, "case" => "base", "from" => 1, "to" => 2, "evidenceIds" => Value::Array(vec!["SOURCE".into()]),
        "factorId" => "FACTOR", "reversesId" => Value::Null, "evidenceOn" => CANONICAL_DAY, "resolvedOn" => CANONICAL_DAY, "restatesIds" => Value::Array(vec![])}]
}

pub fn canonical_reconcile_b() -> Value {
    let mut b = canonical_forecast();
    let mut bull = canonical_case();
    bull.set("probabilityPct", 25);
    if let Some(c) = b.get_mut("cases") { c.set("bull", bull); }
    b
}

pub fn prompt_hash_of(kind: &str) -> String {
    static H: OnceLock<[String; 3]> = OnceLock::new();
    let h = H.get_or_init(|| {
        let packet = canonical_packet();
        let since = canonical_since();
        [hash12(&routine_prompt("XXXX", &canonical_forecast(), &packet, Some(&since), &canonical_open_deltas(), Some("RETRY"))),
            hash12(&fresh_prompt("XXXX", &packet, Some("RETRY"))),
            hash12(&reconcile_prompt("XXXX", &canonical_forecast(), &canonical_reconcile_b(), &[obj! {"row" => "revenueGrowthPct", "year" => 1971, "case" => "bull"}], &packet))]
    });
    match kind { "routine" => h[0].clone(), "fresh" => h[1].clone(), "reconcile" => h[2].clone(), _ => prompt_hash() }
}

// ---- The codex process.

/// Runs a command with input on stdin, a timeout and an output limit: (exit code, stdout, stderr). Err("timeout"),
/// Err("maxbuffer") or Err("spawn:<kind>").
pub fn run_with_timeout(cmd: &mut Command, input: Option<&str>, timeout: Duration, max_buffer: usize) -> Result<(Option<i32>, String, String), String> {
    cmd.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("spawn:{:?}", e.kind()))?;
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let text = text.to_string();
        std::thread::spawn(move || { let _ = stdin.write_all(text.as_bytes()); });
    }
    let read = |mut pipe: Box<dyn Read + Send>| std::thread::spawn(move || { let mut buf = Vec::new(); let _ = pipe.read_to_end(&mut buf); buf });
    let out = read(Box::new(child.stdout.take().unwrap()));
    let err = read(Box::new(child.stderr.take().unwrap()));
    let started = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break Some(s); }
        if started.elapsed() >= timeout { let _ = child.kill(); let _ = child.wait(); break None; }
        std::thread::sleep(Duration::from_millis(200));
    };
    let stdout = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err.join().unwrap_or_default()).into_owned();
    let Some(status) = status else { return Err("timeout".into()) };
    if stdout.len() > max_buffer || stderr.len() > max_buffer { return Err("maxbuffer".into()); }
    Ok((status.code(), stdout, stderr))
}

pub fn research_args(schema: &str, result: &str, cwd: &str) -> Vec<String> {
    let mut args: Vec<String> = ["--ask-for-approval", "never", "--search", "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules",
        "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never", "--output-schema", schema, "--output-last-message", result].iter().map(|s| s.to_string()).collect();
    for flag in ["shell_tool", "unified_exec", "multi_agent", "apps", "plugins"] { args.push("-c".into()); args.push(format!("features.{flag}=false")); }
    args.extend(["-c".into(), "mcp_servers={}".into(), "-c".into(), format!("model_reasoning_effort=\"{RESEARCH_EFFORT}\""), "--model".into(), research_model()]);
    args.extend(["-C".into(), cwd.into(), "-".into()]);
    args
}

/// One research call through `codex exec` with the output schema; the parsed JSON object it returned.
pub fn run_public_research(prompt: &str, schema: &Value, timeout_ms: i64) -> R<Value> {
    let dir = std::env::temp_dir().join(format!("ledger-public-research-{}", crate::util::uuid()));
    std::fs::create_dir_all(&dir).map_err(|_| InvestmentError::execution("The research process could not start on the Mac.", false))?;
    let cleanup = Cleanup(dir.clone());
    let schema_file = dir.join("schema.json");
    let result_file = dir.join("result.json");
    let _ = crate::util::write_private(&schema_file, schema.to_json().as_bytes());
    let args = research_args(&schema_file.to_string_lossy(), &result_file.to_string_lossy(), &dir.to_string_lossy());
    let ran = run_with_timeout(Command::new(research_binary()).args(&args).current_dir(&dir), Some(prompt), Duration::from_millis(timeout_ms.max(0) as u64), 4 * 1024 * 1024);
    match ran {
        Err(e) if e.starts_with("spawn:") => return Err(InvestmentError::execution("The research process could not start on the Mac.", false)),
        Err(e) if e == "maxbuffer" => return Err(InvestmentError::execution("The research process exceeded its output limit.", true)),
        Err(e) if e == "timeout" => return Err(InvestmentError::execution(format!("Research timed out after {} seconds.", js::round(timeout_ms as f64 / 1000.0)), true)),
        Err(_) => return Err(InvestmentError::execution("The research process exited before returning a usable report.", true)),
        Ok((code, stdout, stderr)) if code != Some(0) => {
            let output = format!("{stdout}\n{stderr}");
            let output = if prompt.is_empty() { output } else { output.replace(prompt, "") };
            if is_rate_limited(&output) { return Err(InvestmentError::execution("The research provider rate limit was reached.", true)); }
            let auth = crate::regex::Regex::of(r"^\s*ERROR:.*(?:unexpected status 401|sign in again|refresh token.*expired)", "im");
            if auth.is_match(&stderr) { return Err(InvestmentError::execution("Research authentication failed on the Mac.", false)); }
            return Err(InvestmentError::execution("The research process exited before returning a usable report.", true));
        }
        Ok(_) => {}
    }
    let raw = std::fs::read_to_string(&result_file).map_err(|_| InvestmentError::execution("The research process returned no report file.", true))?;
    if raw.encode_utf16().count() > 1_000_000 { return Err(InvestmentError::execution("The research report exceeded its size limit.", true)); }
    drop(cleanup);
    match json::parse(&raw) { Ok(v) if v.is_object() => Ok(v), _ => Err(InvestmentError::execution("The research process returned invalid report data.", true)) }
}

struct Cleanup(std::path::PathBuf);
impl Drop for Cleanup { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }

#[cfg(test)]
mod tests {
    use super::*;

    /// The hashes the original server computes from the same prompts (provenance carries them).
    #[test]
    fn prompt_hashes_match_the_original() {
        assert_eq!(prompt_hash(), "a8260e721cfb");
        assert_eq!(prompt_hash_of("routine"), "03e4fdc5cd57");
        assert_eq!(prompt_hash_of("fresh"), "1210f12fb065");
        assert_eq!(prompt_hash_of("reconcile"), "c65f4d0029bc");
    }

    #[test]
    fn rate_limits_read_from_text() {
        assert!(is_rate_limited("ERROR: unexpected status 429 Too Many Requests"));
        assert!(is_rate_limited("You hit your usage limit"));
        assert!(!is_rate_limited("status 4290"));
    }
}
