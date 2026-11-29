//! The Federal Register (through `curl`): rules, proposed rules and presidential documents from the agencies the
//! companies' factors name, published or on public inspection, registered as evidence; and the agency slug list.

use super::register::{document_id_for, eastern_day_of, federal_document_url};
use super::store::Store;
use super::url::Url;
use super::js;
use crate::json::{self, Value};
use crate::obj;

const API: &str = "https://www.federalregister.gov/api/v1";
const USER_AGENT: &str = "Mozilla/5.0 (compatible; research)";
const PAGE_LIMIT: usize = 5;
const DAY_MS: i64 = 86_400_000;
const AGENCY_CACHE_KEY: &str = "federalAgencies";
const TYPES: [&str; 3] = ["RULE", "PRORULE", "PRESDOCU"];

pub const FEDERAL_REGISTER_ERROR: &str = "Federal Register feed unavailable; agency watches rely on search this run.";

pub fn unknown_agency_gap(text: &str) -> String { format!("Unknown Federal Register agency: {text}.") }

/// The agencies a company's watches start with on the first Phase 2 run (`research-companies.json`, see `companies`).
pub fn seed_agencies(symbol: &str) -> Vec<String> { super::companies::agencies(symbol) }

/// Reads a JSON document from a URL.
pub type FetchJson<'a> = &'a (dyn Fn(&str) -> Result<Value, String> + Sync);

pub fn curl_json(url: &str) -> Result<Value, String> {
    let out = std::process::Command::new("curl").args(["-sS", "-L", "--max-time", "15", "-A", USER_AGENT, "-w", "\n%{http_code}", url]).output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let (body, code) = text.rsplit_once('\n').unwrap_or(("", "0"));
    let status: u16 = code.trim().parse().unwrap_or(0);
    if !out.status.success() || !(200..300).contains(&status) { return Err(format!("Federal Register returned HTTP {status}.")); }
    json::parse(body).map_err(|e| e.0)
}

/// `application/x-www-form-urlencoded`, as URLSearchParams writes it.
fn form(s: &str) -> String {
    s.bytes().map(|b| match b { b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'*' | b'-' | b'.' | b'_' => (b as char).to_string(), b' ' => "+".into(), _ => format!("%{b:02X}") }).collect()
}

fn filter_url(path: &str, agencies: &[String], extra: &[(&str, String)]) -> String {
    let mut params: Vec<(String, String)> = agencies.iter().map(|s| ("conditions[agencies][]".to_string(), s.clone())).collect();
    for t in TYPES { params.push(("conditions[type][]".into(), t.into())); }
    params.push(("per_page".into(), "100".into()));
    for (k, v) in extra { params.push((k.to_string(), v.clone())); }
    format!("{API}/{path}?{}", params.iter().map(|(k, v)| format!("{}={}", form(k), form(v))).collect::<Vec<_>>().join("&"))
}

fn read_rows(initial: &str, fetch: FetchJson) -> Result<Vec<Value>, String> {
    let invalid = || "Federal Register returned an invalid document list.".to_string();
    let origin = |u: &str| Url::parse(u).map(|x| format!("{}//{}{}", x.protocol(), x.hostname(), x.port.map(|p| format!(":{p}")).unwrap_or_default()));
    let mut rows = Vec::new();
    let mut url = initial.to_string();
    for page in 1..=PAGE_LIMIT {
        let payload = fetch(&url)?;
        let Some(results) = payload.get("results").and_then(Value::as_array) else { return Err(invalid()) };
        rows.extend(results.iter().cloned());
        let next = payload.get("next_page_url").and_then(Value::as_str).filter(|n| !n.is_empty());
        let Some(next) = next.filter(|_| page < PAGE_LIMIT) else { break };
        let resolved = if next.starts_with('/') { format!("{}{next}", origin(&url).unwrap_or_default()) } else { next.to_string() };
        if origin(&resolved).is_none() || origin(&resolved) != origin(initial) { return Err(invalid()); }
        url = Url::parse(&resolved).map(|u| u.href()).unwrap_or(resolved);
    }
    Ok(rows)
}

fn kind_of(t: &str) -> Option<&'static str> {
    match t { "Rule" | "RULE" => Some("RULE"), "Proposed Rule" | "PRORULE" => Some("PRORULE"), "Presidential Document" | "PRESDOCU" => Some("PRESDOCU"), _ => None }
}

fn to_document(row: &Value, watched: &[String], inspection: bool) -> Option<Value> {
    let kind = kind_of(row.str_or("type", ""))?;
    let title = row.get("title").and_then(Value::as_str).filter(|t| !t.trim().is_empty())?;
    let list = row.get("agencies").and_then(Value::as_array)?;
    let mut agencies: Vec<String> = Vec::new();
    for a in list { if let Some(s) = a.get("slug").and_then(Value::as_str) { if !agencies.iter().any(|x| x == s) { agencies.push(s.to_string()); } } }
    if !agencies.iter().any(|s| watched.contains(s)) { return None; }
    let date = row.get(if inspection { "filed_at" } else { "publication_date" }).and_then(Value::as_str)?;
    let parsed = js::date_parse(date)?;
    if !inspection && !(date.len() == 10 && date.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() })) { return None; }
    let url = row.get("document_number").and_then(Value::as_str).and_then(federal_document_url)?;
    let mut names: Vec<String> = Vec::new();
    for a in list {
        let name = a.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).or_else(|| a.get("raw_name").and_then(Value::as_str)).filter(|n| !n.is_empty());
        if let Some(n) = name { if !names.iter().any(|x| x == n) { names.push(n.to_string()); } }
    }
    Some(obj! {"id" => document_id_for(&url), "url" => url.as_str(), "title" => title.trim(), "publisher" => names.join(", "), "kind" => kind,
        "publishedAt" => if inspection { js::iso(parsed) } else { date.to_string() }, "publishedPrecision" => if inspection { "time" } else { "day" },
        "origin" => "federalRegister", "agencies" => Value::Array(agencies.into_iter().map(Value::from).collect())})
}

/// Documents from the watched agencies since a cutoff (three days of slack), and the feed error if it failed.
pub fn read_federal_register(agencies: &[String], since: Option<i64>, fetch: FetchJson, at: i64) -> (Vec<Value>, Option<String>) {
    let mut watched: Vec<String> = Vec::new();
    for a in agencies { if !watched.contains(a) { watched.push(a.clone()); } }
    if watched.is_empty() { return (vec![], None); }
    let start = js::date_parse(&js::eastern_day(since.unwrap_or(at))).unwrap_or(0) - 3 * DAY_MS;
    let published_url = filter_url("documents.json", &watched, &[("conditions[publication_date][gte]", js::iso(start)[..10].to_string()), ("order", "newest".into())]);
    let inspection_url = filter_url("public-inspection-documents/current.json", &watched, &[]);
    let (published, inspection) = std::thread::scope(|s| {
        let a = s.spawn(|| read_rows(&published_url, fetch));
        let b = s.spawn(|| read_rows(&inspection_url, fetch));
        (a.join().unwrap_or_else(|_| Err("panic".into())), b.join().unwrap_or_else(|_| Err("panic".into())))
    });
    let (Ok(published), Ok(inspection)) = (published, inspection) else { return (vec![], Some(FEDERAL_REGISTER_ERROR.into())) };
    let mut docs: Vec<Value> = Vec::new();
    for (rows, is_inspection) in [(inspection, true), (published, false)] {
        for row in rows {
            if let Some(d) = to_document(&row, &watched, is_inspection) {
                match docs.iter_mut().find(|x| x.get("url") == d.get("url")) { Some(slot) => *slot = d, None => docs.push(d) }
            }
        }
    }
    (docs, None)
}

pub struct AgencyCheck { pub valid: Vec<String>, pub unknown: Vec<String>, pub gaps: Vec<String>, pub error: Option<String> }

impl AgencyCheck { pub fn empty() -> AgencyCheck { AgencyCheck { valid: vec![], unknown: vec![], gaps: vec![], error: None } } }

/// The known agency slugs (cached for a week); None when they could not be read.
pub fn load_agencies(store: &Store, fetch: FetchJson, at: i64, before_save: &dyn Fn() -> super::model::R<()>) -> Option<Vec<String>> {
    let mut saved = store.get(AGENCY_CACHE_KEY).filter(|v| !v.is_null());
    let stale = saved.as_ref().is_none_or(|s| { let f = s.get("fetchedAt").and_then(Value::as_f64).unwrap_or(0.0) as i64; at < f || at - f >= 7 * DAY_MS });
    if stale {
        if let Ok(Value::Array(list)) = fetch(&format!("{API}/agencies")) {
            let slugs: Vec<Value> = list.iter().filter_map(|a| a.get("slug").and_then(Value::as_str).map(Value::from)).collect();
            let fresh = obj! {"fetchedAt" => at, "slugs" => Value::Array(slugs)};
            if before_save().is_ok() { store.set(AGENCY_CACHE_KEY, &fresh); saved = Some(fresh); }
            else { saved = Some(fresh); }
        }
    }
    saved.map(|s| s.get("slugs").and_then(Value::as_array).cloned().unwrap_or_default().iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
}

pub fn check_agencies(known: Option<&[String]>, slugs: &[String]) -> AgencyCheck {
    let mut requested: Vec<String> = Vec::new();
    for s in slugs { if !requested.contains(s) { requested.push(s.clone()); } }
    let Some(known) = known else { return AgencyCheck { valid: requested, unknown: vec![], gaps: vec![], error: Some(FEDERAL_REGISTER_ERROR.into()) } };
    let unknown: Vec<String> = requested.iter().filter(|s| !known.contains(s)).cloned().collect();
    AgencyCheck { valid: requested.iter().filter(|s| known.contains(s)).cloned().collect(), gaps: unknown.iter().map(|s| unknown_agency_gap(s)).collect(), unknown, error: None }
}

/// The eastern day of a cutoff string, for the feed's start.
pub fn cutoff_day(s: &str) -> String { eastern_day_of(s) }
