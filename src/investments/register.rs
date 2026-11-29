//! The evidence register: every document research has cited or the Federal Register listed, one row per URL,
//! and each company's disposition of it per run. New items for a company's watches come from here.

use rusqlite::{params, Connection, OptionalExtension};

use super::js;
use super::url::Url;
use crate::json::{self, Value};

const ITEM_LIMIT: usize = 15;

fn iso_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

/// The Eastern calendar day of a timestamp string (`YYYY-MM-DD` stays as written).
pub fn eastern_day_of(at: &str) -> String {
    if iso_day(at) { return at.to_string(); }
    js::date_parse(at).map(js::eastern_day).unwrap_or_default()
}

pub fn document_id_for(url: &str) -> String { crate::crypto::sha256_hex(url.as_bytes()) }

pub fn federal_document_url(number: &str) -> Option<String> {
    // /^(?:[a-z0-9]+-)+\d+$/i
    let parts: Vec<&str> = number.split('-').collect();
    if parts.len() < 2 || parts.iter().any(|p| p.is_empty() || !p.chars().all(|c| c.is_ascii_alphanumeric())) { return None; }
    if !parts.last().unwrap().chars().all(|c| c.is_ascii_digit()) { return None; }
    Some(format!("https://www.federalregister.gov/d/{number}"))
}

/// One URL for every way a Federal Register document is linked; other URLs as given.
pub fn register_url(source: &str) -> String {
    let Some(url) = Url::parse(source) else { return source.to_string() };
    let path = url.pathname();
    let segment = |rest: &str| -> Option<String> { let s = rest.split('/').next().unwrap_or(""); (!s.is_empty()).then(|| s.to_string()) };
    let number = match url.hostname() {
        "www.federalregister.gov" | "federalregister.gov" => {
            if let Some(rest) = path.strip_prefix("/d/").or_else(|| path.strip_prefix("/public-inspection/")) { segment(rest) }
            else if let Some(rest) = path.strip_prefix("/documents/") {
                let b = rest.as_bytes();
                if b.len() > 11 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'/' && b[5..7].iter().all(u8::is_ascii_digit) && b[7] == b'/' && b[8..10].iter().all(u8::is_ascii_digit) && b[10] == b'/' { segment(&rest[11..]) } else { None }
            } else { None }
        }
        "public-inspection.federalregister.gov" => {
            let rest = &path[1..];
            rest.strip_suffix(".pdf").filter(|n| !n.is_empty() && !n.contains('/')).map(str::to_string)
        }
        _ => None,
    };
    number.and_then(|n| federal_document_url(&n)).unwrap_or_else(|| source.to_string())
}

pub fn host_for(url: &str) -> String {
    let host = Url::parse(url).map(|u| u.hostname().to_string()).unwrap_or_default();
    host.strip_prefix("www.").map(str::to_string).unwrap_or(host)
}

fn publication_for(date: Option<&str>) -> (Option<String>, &'static str) {
    if let Some(date) = date.filter(|d| !d.is_empty()) {
        let day = date.split('T').next().unwrap_or("");
        let time = js::date_parse(date);
        let day_time = js::date_parse(day);
        if iso_day(day) && time.is_some() && day_time.is_some_and(|t| js::iso(t)[..10] == *day) {
            return if date == day { (Some(day.to_string()), "day") } else { (Some(js::iso(time.unwrap())), "time") };
        }
    }
    (None, "day")
}

/// Maps each source ID in a review to the ID every review of its URL shares, adding new documents.
pub fn register_sources(db: &Connection, run_id: &str, sources: &[Value], at: i64) -> Vec<(String, String)> {
    let first_seen_at = js::iso(at);
    let mut ids = Vec::new();
    for source in sources {
        let federal = source.str_or("origin", "") == "federalRegister";
        let (published, precision) = publication_for(source.get("publishedAt").and_then(Value::as_str));
        let url = register_url(source.str_or("url", ""));
        let publisher = if federal { source.str_or("publisher", "").to_string() } else { host_for(&url) };
        let agencies = if federal { source.get("agencies").cloned().unwrap_or(Value::Array(vec![])) } else { Value::Array(vec![]) };
        let _ = db.execute(r#"
            INSERT INTO documents (id, url, publisher, title, publishedAt, publishedPrecision, kind, origin, firstSeenRun, firstSeenAt, agencies)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(url) DO UPDATE SET
              publisher = excluded.publisher, title = excluded.title,
              publishedAt = COALESCE(excluded.publishedAt, documents.publishedAt),
              publishedPrecision = CASE WHEN excluded.publishedAt IS NULL THEN documents.publishedPrecision ELSE excluded.publishedPrecision END,
              kind = excluded.kind, origin = excluded.origin, agencies = excluded.agencies
            WHERE documents.origin = 'model' OR excluded.origin = 'federalRegister'"#,
            params![document_id_for(&url), url, publisher, source.str_or("title", ""), published, precision, source.str_or("kind", ""),
                if federal { "federalRegister" } else { "model" }, run_id, first_seen_at, agencies.to_json()]);
        let id: String = db.query_row("SELECT id FROM documents WHERE url = ?", [&url], |r| r.get(0)).unwrap_or_default();
        ids.push((source.str_or("id", "").to_string(), id));
    }
    ids
}

/// Records each item's disposition (in the company review's transaction); the URL links it to its document.
pub fn record_dispositions(db: &Connection, symbol: &str, run_id: &str, items: &[Value], at: i64) {
    let completed = js::iso(at);
    for item in items {
        let disposition = item.str_or("disposition", "");
        let late = item.get("late").is_some_and(Value::truthy) && (disposition == "revises" || disposition == "outsideBase");
        let num = |k: &str| item.get(k).and_then(Value::as_f64);
        let _ = db.execute(r#"
            INSERT INTO dispositions (documentId, symbol, runId, disposition, "case", target, before, after, effectPerShare, late, lateDays, note, at)
            VALUES ((SELECT id FROM documents WHERE url = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(documentId, symbol, runId) DO UPDATE SET
              disposition = excluded.disposition, "case" = excluded."case", target = excluded.target, before = excluded.before, after = excluded.after,
              effectPerShare = excluded.effectPerShare, late = excluded.late, lateDays = excluded.lateDays, note = excluded.note, at = excluded.at"#,
            params![register_url(item.str_or("url", "")), symbol, run_id, disposition, item.get("case").and_then(Value::as_str), item.str_or("target", ""),
                num("before"), num("after"), num("effectPerShare").unwrap_or(0.0), late as i64, if late { num("lateDays") } else { None }, item.str_or("note", ""), completed]);
    }
}

/// Seeds the register once from the reports' sources, as already in the model.
pub fn seed_from_reports(db: &Connection, reports: &[Value], at: i64) -> rusqlite::Result<()> {
    db.execute_batch("SAVEPOINT seed_register")?;
    let changed = db.execute("INSERT INTO register_meta (key, value) VALUES ('registerSeeded', '1') ON CONFLICT DO NOTHING", []);
    match changed {
        Ok(n) => {
            if n > 0 {
                for r in reports {
                    let symbol = r.str_or("symbol", "");
                    let sources = r.get("sources").and_then(Value::as_array).cloned().unwrap_or_default();
                    register_sources(db, "registerSeeded", &sources, at);
                    let items: Vec<Value> = sources.iter().map(|s| crate::obj! {"url" => s.str_or("url", ""), "disposition" => "inModel", "case" => Value::Null,
                        "target" => "", "effectPerShare" => 0, "late" => false, "lateDays" => Value::Null, "note" => ""}).collect();
                    record_dispositions(db, symbol, "registerSeeded", &items, at);
                }
            }
            db.execute_batch("RELEASE seed_register")
        }
        Err(e) => { let _ = db.execute_batch("ROLLBACK TO seed_register; RELEASE seed_register;"); Err(e) }
    }
}

pub fn note_watches(db: &Connection, symbol: &str, watches: &[Value], at: i64) {
    let since = js::eastern_day(at);
    for w in watches {
        let _ = db.execute("INSERT INTO watch_starts (symbol, watchId, since) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", params![symbol, w.str_or("id", ""), since]);
    }
}

/// `/[\p{L}\p{N}]+/gu` over the lower-cased text.
fn words(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    lower.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

fn strip_company_suffix(name: &str) -> String {
    // /(?:\s+(?:inc\.?|corp\.?|plc\.?|s\.a\.?|co\.?))+\s*$/i
    let mut s = name.to_string();
    let mut stripped = false;
    loop {
        let t = s.trim_end();
        let Some(space) = t.rfind(char::is_whitespace) else { break };
        let token = t[space..].trim_start().to_lowercase();
        if !matches!(token.as_str(), "inc" | "inc." | "corp" | "corp." | "plc" | "plc." | "s.a" | "s.a." | "co" | "co.") { break; }
        s = t[..space].trim_end().to_string();
        stripped = true;
    }
    if stripped { s } else { name.to_string() }
}

enum Matcher { Agency(String), Competitor { first: String, phrase: String } }

impl Matcher {
    fn of(watch: &Value) -> Option<Matcher> {
        let kind = watch.str_or("kind", "");
        if kind == "agency" {
            if let Some(slug) = watch.get("slug").and_then(Value::as_str).filter(|s| !s.is_empty()) { return Some(Matcher::Agency(slug.to_string())); }
        }
        if kind != "competitor" { return None; }
        let w = words(&strip_company_suffix(watch.str_or("name", "")));
        let first = w.first()?.clone();
        Some(Matcher::Competitor { first, phrase: format!(" {} ", w.join(" ")) })
    }

    fn matches(&self, doc: &Value) -> bool {
        match self {
            Matcher::Agency(slug) => doc.get("agencies").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x.as_str() == Some(slug))),
            Matcher::Competitor { first, phrase } => host_for(doc.str_or("url", "")).contains(first.as_str()) || format!(" {} ", words(doc.str_or("title", "")).join(" ")).contains(phrase.as_str()),
        }
    }
}

fn document_row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let text = |i: usize| -> rusqlite::Result<Value> { Ok(r.get::<_, Option<String>>(i)?.map(Value::from).unwrap_or(Value::Null)) };
    let agencies: String = r.get(10)?;
    Ok(crate::obj! {"id" => text(0)?, "url" => text(1)?, "publisher" => text(2)?, "title" => text(3)?, "publishedAt" => text(4)?, "publishedPrecision" => text(5)?,
        "kind" => text(6)?, "origin" => text(7)?, "firstSeenRun" => text(8)?, "firstSeenAt" => text(9)?, "agencies" => json::parse(&agencies).unwrap_or(Value::Array(vec![]))})
}

const DOCUMENT_COLUMNS: &str = "d.id, d.url, d.publisher, d.title, d.publishedAt, d.publishedPrecision, d.kind, d.origin, d.firstSeenRun, d.firstSeenAt, d.agencies";

/// New documents for a company's watches since each watch began: up to 15 listed, the rest counted as queued.
pub fn items_for(db: &Connection, symbol: &str, watches: &[Value]) -> (Vec<Value>, usize) {
    let mut starts = std::collections::HashMap::new();
    if let Ok(mut st) = db.prepare("SELECT watchId, since FROM watch_starts WHERE symbol = ?") {
        if let Ok(rows) = st.query_map([symbol], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) { for (w, s) in rows.flatten() { starts.insert(w, s); } }
    }
    let matchers: Vec<(String, Matcher)> = watches.iter().filter_map(|w| {
        let since = starts.get(w.str_or("id", ""))?.clone();
        Matcher::of(w).map(|m| (since, m))
    }).collect();
    let mut items = Vec::new();
    let mut queued = 0;
    if matchers.is_empty() { return (items, queued); }
    let earliest = matchers.iter().map(|(s, _)| s.clone()).min().unwrap();
    let sql = format!("SELECT {DOCUMENT_COLUMNS} FROM documents d WHERE d.firstSeenAt >= ? AND NOT EXISTS (SELECT 1 FROM dispositions p WHERE p.documentId = d.id AND p.symbol = ?)
        ORDER BY COALESCE(NULLIF(d.publishedAt, ''), d.firstSeenAt) DESC, d.firstSeenAt DESC, d.id");
    let Ok(mut st) = db.prepare(&sql) else { return (items, queued) };
    let Ok(rows) = st.query_map(params![earliest, symbol], document_row) else { return (items, queued) };
    for doc in rows.flatten() {
        let day_seen = eastern_day_of(doc.str_or("firstSeenAt", ""));
        if !matchers.iter().any(|(since, m)| day_seen.as_str() >= since.as_str() && m.matches(&doc)) { continue; }
        if items.len() < ITEM_LIMIT { items.push(doc); } else { queued += 1; }
    }
    (items, queued)
}

/// The documents with these IDs, as listed to research.
pub fn documents(db: &Connection, ids: &[String]) -> Vec<Value> {
    let Ok(mut st) = db.prepare(&format!("SELECT {DOCUMENT_COLUMNS} FROM documents d WHERE d.id = ?")) else { return vec![] };
    ids.iter().filter_map(|id| st.query_row([id], document_row).optional().ok().flatten()).collect()
}

/// A `revises` or `outsideBase` item published before the previous cutoff and never seen for this company.
pub fn is_late(db: &Connection, document_id: &str, symbol: &str, published_at: Option<&str>, previous_cutoff: Option<i64>) -> bool {
    let (Some(cutoff), Some(published)) = (previous_cutoff, published_at.filter(|p| !p.is_empty())) else { return false };
    let Some(published_ms) = js::date_parse(published) else { return false };
    let before = if iso_day(published) { published < js::eastern_day(cutoff).as_str() } else { published_ms < cutoff };
    if !before { return false; }
    db.query_row("SELECT 1 FROM dispositions WHERE documentId = ? AND symbol = ? LIMIT 1", params![document_id, symbol], |_| Ok(())).optional().ok().flatten().is_none()
}

pub fn late_rate(db: &Connection, from: i64, to: i64) -> Option<f64> {
    let (total, late): (i64, Option<f64>) = db.query_row(
        "SELECT COUNT(*) AS total, SUM(late) AS late FROM dispositions WHERE at >= ? AND at < ? AND disposition IN ('revises', 'outsideBase')",
        params![js::iso(from), js::iso(to)], |r| Ok((r.get(0)?, r.get(1)?))).unwrap_or((0, None));
    if total > 0 { Some(late.unwrap_or(0.0) / total as f64) } else { None }
}
