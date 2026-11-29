//! The routes: health, records sync, export, LEA (text, voice, tool), banks and categorizing, investments,
//! and the web app itself for every path outside `/api/`.

use std::path::PathBuf;
use std::sync::Arc;

use crate::db::{invalid, Db, Envelope};
use crate::http::{percent_decode, Request, Response};
use crate::json::{self, Value};
use crate::lea::{Lea, ShowQuery};
use crate::transcribe::Transcriber;
use crate::{investments, obj, plaid, suggest, util, web};

pub struct Services {
    pub db: Db,
    pub lea: Arc<Lea>,
    pub speech: Transcriber,
    pub plaid: Option<Arc<plaid::Plaid>>,
    pub suggester: Option<Arc<suggest::Suggester>>,
    pub investments: Option<Arc<investments::Investments>>,
    /// Serve the web app from this folder instead of the copy built into the program.
    pub web_root: Option<PathBuf>,
    /// Requests made on this computer, to this computer, need no token (see `from_this_machine`).
    pub trust_local: bool,
    pub data_dir: PathBuf,
    pub log_requests: bool,
}

const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_AUDIO: usize = 25 * 1024 * 1024;

pub struct HttpError(pub u16, pub String);

impl From<HttpError> for Response { fn from(e: HttpError) -> Response { Response::error(e.0, &e.1) } }

fn read_json(req: &Request) -> Result<Value, HttpError> {
    if !req.header("content-type").unwrap_or("").starts_with("application/json") { return Err(HttpError(415, "expected application/json".into())); }
    if req.too_large || req.body.len() > MAX_BODY { return Err(HttpError(413, "body too large".into())); }
    let text = std::str::from_utf8(&req.body).map_err(|_| HttpError(400, "invalid JSON".into()))?;
    json::parse(text).map_err(|_| HttpError(400, "invalid JSON".into()))
}

fn authorized(req: &Request, token: &str) -> bool {
    let header = req.header("authorization").unwrap_or("");
    let given = header.strip_prefix("Bearer ").unwrap_or("");
    util::constant_eq(given.as_bytes(), token.as_bytes())
}

fn loopback_name(host: &str) -> bool {
    let lower = host.to_lowercase();
    let mut name = lower.as_str();
    if let Some(i) = name.rfind(':') {
        if name[i + 1..].chars().all(|c| c.is_ascii_digit()) && !name[i + 1..].is_empty() { name = &name[..i]; }
    }
    let name = name.trim_start_matches('[').trim_end_matches(']');
    name == "localhost" || name == "127.0.0.1" || name == "::1"
}

/// A request made on this computer, to this computer, by this server's own page: a loopback connection with no
/// proxy headers, a loopback host name, and (from a browser) an Origin equal to the host and a same-origin fetch.
fn from_this_machine(req: &Request) -> bool {
    if !req.is_loopback() { return false; }
    if req.header("x-forwarded-for").is_some() || req.header("forwarded").is_some() || req.header("x-real-ip").is_some() { return false; }
    let host = req.header("host").unwrap_or("");
    if !loopback_name(host) { return false; }
    if let Some(origin) = req.header("origin") {
        let Some(rest) = origin.split_once("://").map(|(_, r)| r) else { return false };
        let origin_host = rest.split('/').next().unwrap_or("").to_lowercase();
        let origin_host = strip_default_port(&origin_host, origin.starts_with("https"));
        if origin_host != strip_default_port(&host.to_lowercase(), false) { return false; }
    }
    matches!(req.header("sec-fetch-site"), None | Some("same-origin") | Some("none"))
}

fn strip_default_port(host: &str, https: bool) -> String {
    let default = if https { ":443" } else { ":80" };
    host.strip_suffix(default).unwrap_or(host).to_string()
}

pub fn handler(s: Arc<Services>) -> crate::http::Handler {
    let token = s.db.access_token();
    Arc::new(move |req: Request| {
        let method = req.method.clone();
        let path = req.path.clone();
        let remote = req.remote.ip().to_string();
        let device = req.header("x-ledger-device").unwrap_or("-").chars().take(8).collect::<String>();
        let res = route(&s, &token, req);
        if s.log_requests {
            println!("{} {} {} {} {} {}", util::now_iso(), method, path, res.status, remote, device);
        }
        res
    })
}

fn route(s: &Services, token: &str, req: Request) -> Response {
    let path = req.path.clone();
    if req.method == "GET" && path == "/api/health" {
        return Response::json(200, &obj! {
            "ok" => true, "name" => "ledger", "cursor" => s.db.cursor(), "busy" => s.lea.busy(),
            "features" => obj! {"leaAttachments" => true, "investments" => s.investments.is_some()},
        });
    }
    if !path.starts_with("/api/") {
        if req.method != "GET" && req.method != "HEAD" { return Response::error(405, "method not allowed"); }
        return web::serve(s.web_root.as_deref(), &path, &req);
    }

    // Robinhood sign-in returns to this computer; one-use OAuth state + PKCE authenticate it, loopback only.
    if path == "/api/investments/oauth/callback" {
        if !req.is_loopback() { return Response::error(403, "Robinhood callbacks must return on the Mac. Use Ledger to paste a return address from another device."); }
        if req.method != "GET" { return Response::error(405, "method not allowed"); }
        return investments::oauth_callback(s.investments.as_ref(), &req);
    }

    // LEA's tool: loopback only, the conversation's key, only while a request runs.
    if path == "/api/lea/tool/apply" || path == "/api/lea/tool/show" {
        if !req.is_loopback() { return Response::error(403, "local only"); }
        let key = req.header("x-lea-key").unwrap_or("").to_string();
        if path.ends_with("/apply") && req.method == "POST" {
            let body = match read_json(&req) { Ok(b) => b, Err(e) => return e.into() };
            return match s.lea.apply(&key, &body) { Ok(v) => Response::json(200, &v), Err(e) => Response::error(400, &e.0) };
        }
        if path.ends_with("/show") && req.method == "GET" {
            let q = ShowQuery {
                since: req.param("since").map(str::to_string), until: req.param("until").map(str::to_string),
                search: req.param("search").map(str::to_string), category: req.param("category").map(str::to_string),
                limit: if req.has_param("limit") { Some(js_number_of(req.param("limit").unwrap_or(""))) } else { None },
            };
            return match s.lea.show(&key, req.param("type").unwrap_or(""), &q) { Ok(v) => Response::json(200, &v), Err(e) => Response::error(400, &e.0) };
        }
        return Response::error(405, "method not allowed");
    }

    if !(s.trust_local && from_this_machine(&req)) && !authorized(&req, token) { return Response::error(401, "unauthorized"); }
    let device: String = req.header("x-ledger-device").unwrap_or("").chars().take(64).collect();

    if path == "/api/investments" || path.starts_with("/api/investments/") {
        let Some(inv) = &s.investments else { return Response::error(503, "Investments needs the updated Ledger server on your Mac.") };
        return investments::route(inv, &req, &device, authorized(&req, token));
    }

    match run(s, &req, &device) {
        Ok(r) => r,
        Err(e) => e.into(),
    }
}

/// `Number(text)` for a query parameter.
fn js_number_of(text: &str) -> f64 {
    let t = text.trim();
    if t.is_empty() { return 0.0; }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

fn param_number(req: &Request, name: &str, fallback: f64) -> f64 {
    let n = req.param(name).map(js_number_of).unwrap_or(fallback);
    if n.is_nan() || n == 0.0 { fallback } else { n }
}

fn run(s: &Services, req: &Request, device: &str) -> Result<Response, HttpError> {
    let path = req.path.as_str();
    let method = req.method.as_str();
    if method == "GET" && path == "/api/records" {
        let since = req.param("after").map(js_number_of).filter(|n| !n.is_nan()).unwrap_or(0.0).max(0.0).trunc() as i64;
        let limit = param_number(req, "limit", 1000.0).clamp(1.0, 5000.0).trunc() as i64;
        let (records, cursor, more) = s.db.after(since, limit);
        return Ok(Response::json(200, &obj! {"records" => Value::Array(records.iter().map(Envelope::to_value).collect()), "cursor" => cursor, "more" => more}));
    }
    if method == "POST" && path == "/api/records" {
        let body = read_json(req)?;
        let Some(list) = body.get("records").and_then(Value::as_array) else { return Err(HttpError(400, "records must be an array".into())) };
        for (i, r) in list.iter().enumerate() {
            if let Some(err) = invalid(r) { return Err(HttpError(400, format!("record {i}: {err}"))); }
        }
        let records: Vec<Envelope> = list.iter().filter_map(Envelope::from_value).collect();
        let (accepted, conflicts) = s.db.upsert(&records, device).map_err(|e| HttpError(500, e.to_string()))?;
        if records.iter().any(|r| r.kind == "transaction" || r.kind == "category") {
            if let Some(sg) = &s.suggester { sg.schedule_retrain(); }
        }
        // An account just told to follow the brokerage takes its value straight away.
        if let Some(inv) = &s.investments {
            if records.iter().any(|r| r.kind == "account" && r.data.get("follows").and_then(Value::as_str) == Some("robinhood")) {
                investments::follow_brokerage(&s.db, "robinhood", inv.portfolio().as_ref());
            }
        }
        return Ok(Response::json(200, &obj! {"accepted" => accepted, "conflicts" => Value::Array(conflicts.iter().map(Envelope::to_value).collect()), "cursor" => s.db.cursor()}));
    }
    if method == "POST" && path == "/api/lea" {
        let body = read_json(req)?;
        let text = body.get("text").and_then(Value::as_str).map(|t| t.trim().chars().take(2000).collect::<String>()).unwrap_or_default();
        let context: String = body.get("context").and_then(Value::as_str).map(|c| c.chars().take(200).collect()).unwrap_or_default();
        let has_attachments = body.get("attachments").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
        if text.is_empty() && !has_attachments { return Err(HttpError(400, "text or attachments required".into())); }
        let attachments = crate::lea::save_attachments(body.get("attachments"), &s.data_dir).map_err(|e| HttpError(400, e.0))?;
        let text = if text.is_empty() { "Please review the attached files.".to_string() } else { text };
        return Ok(Response::json(202, &s.lea.submit(&text, &context, attachments)));
    }
    if method == "POST" && path == "/api/diagnostics" {
        let body = read_json(req)?;
        let device = match body.get("device") { None | Some(Value::Null) => "unknown device".to_string(), Some(v) => js_string(v) };
        let message = match body.get("message") { None | Some(Value::Null) => String::new(), Some(v) => js_string(v) };
        println!("App problem ({}): {}", device.chars().take(80).collect::<String>(), message.chars().take(1000).collect::<String>());
        return Ok(Response::json(200, &obj! {"ok" => true}));
    }
    if method == "POST" && path == "/api/lea/audio" {
        if !req.header("content-type").unwrap_or("").starts_with("audio/") { return Err(HttpError(415, "expected audio".into())); }
        if req.too_large || req.body.len() > MAX_AUDIO { return Err(HttpError(413, "recording too long".into())); }
        let audio = &req.body;
        if audio.len() < 2000 { return Err(HttpError(422, "That was too short. Hold on a moment and try again.".into())); }
        let vocabulary: Vec<String> = s.db.all().iter().filter_map(|e| match (e.data.get("name"), e.data.get("payee")) {
            (Some(Value::String(n)), _) => Some(n.clone()),
            (_, Some(Value::String(p))) if !p.is_empty() => Some(p.clone()),
            _ => None,
        }).collect();
        let text = (s.speech)(audio, &vocabulary).map_err(|e| HttpError(503, e.0))?;
        // Kept for diagnosing transcription problems: the last recording and what Whisper heard.
        let _ = std::fs::write(s.data_dir.join("last-voice.m4a"), audio);
        println!("Voice: {} bytes → \"{}\"", audio.len(), text.chars().take(120).collect::<String>());
        if text.chars().all(|c| c.is_whitespace() || is_punctuation(c)) {
            return Err(HttpError(422, "I didn't catch anything. Try again a little closer to the mic.".into()));
        }
        let context: String = req.param("context").unwrap_or("").chars().take(200).collect();
        return Ok(Response::json(202, &s.lea.submit(&text, &context, Vec::new())));
    }
    if method == "GET" && path == "/api/lea" {
        let limit = param_number(req, "limit", 20.0).clamp(1.0, 200.0) as usize;
        return Ok(Response::json(200, &obj! {"jobs" => Value::Array(s.lea.recent(limit)), "thread" => s.lea.thread()}));
    }
    if method == "POST" && path == "/api/lea/reset" {
        s.lea.reset_thread();
        return Ok(Response::json(200, &obj! {"ok" => true}));
    }
    if method == "POST" && path.starts_with("/api/lea/") && path.ends_with("/retry") {
        let id = &path["/api/lea/".len()..path.len() - "/retry".len()];
        if !id.is_empty() && !id.contains('/') {
            let original = s.lea.get(id);
            let Some(original) = original.filter(|o| o.str_or("status", "") == "failed") else { return Err(HttpError(400, "Only a failed request can be retried.".into())) };
            let body = read_json(req)?;
            let context: String = body.get("context").and_then(Value::as_str).map(|c| c.chars().take(200).collect()).unwrap_or_default();
            let attachments = original.get("attachments").and_then(Value::as_array).cloned().unwrap_or_default();
            return Ok(Response::json(202, &s.lea.submit(original.str_or("text", ""), &context, attachments)));
        }
    }
    if method == "GET" && path.starts_with("/api/lea/") {
        let id = percent_decode(&path["/api/lea/".len()..]).ok_or_else(|| HttpError(500, "internal error".into()))?;
        return Ok(match s.lea.get(&id) { Some(job) => Response::json(200, &job), None => Response::error(404, "unknown request") });
    }
    if path.starts_with("/api/plaid") || path.starts_with("/api/categorize") {
        let (Some(p), Some(sg)) = (&s.plaid, &s.suggester) else { return Ok(Response::error(503, "Bank connections are not set up on this server.")) };
        return Ok(plaid::route(p, sg, &s.db, req));
    }
    if method == "GET" && path == "/api/export" {
        return Ok(Response::json(200, &obj! {"exportedAt" => util::now_iso(), "records" => Value::Array(s.db.all().iter().map(Envelope::to_value).collect())}));
    }
    Ok(Response::error(404, "not found"))
}

/// `String(value)` as an error message shows it.
fn js_string(v: &Value) -> String {
    match v { Value::String(s) => s.clone(), Value::Number(n) => json::js_number(*n), Value::Bool(b) => b.to_string(), Value::Object(_) => "[object Object]".into(), Value::Null => "null".into(), Value::Array(a) => a.iter().map(js_string).collect::<Vec<_>>().join(",") }
}

/// Unicode punctuation (`\p{P}`).
fn is_punctuation(c: char) -> bool {
    c.is_ascii_punctuation() && !"$+<=>^`|~".contains(c)
        || matches!(c, '¡' | '§' | '«' | '¶' | '·' | '»' | '¿' | '‐'..='‧' | '‰'..='⁞' | '、'..='〃' | '〈'..='】' | '〔'..='〟')
}

#[cfg(test)]
mod tests {
    //! Ported from server/tests/server.test.ts and web.test.ts (the Vite development proxy has no
    //! counterpart: the page is always the build).
    use super::*;
    use crate::lea::tests::{request, services};

    fn rec(id: &str, at: i64, name: &str) -> Envelope { Envelope { kind: "category".into(), id: id.into(), data: obj! {"id" => id, "name" => name}, updated_at: at, deleted: false, seq: None } }

    fn h(trust_local: bool, web_root: Option<PathBuf>) -> (Db, crate::http::Handler) {
        let db = Db::memory();
        let lea = Lea::new(db.clone(), Arc::new(|_| Err(crate::lea::LeaError("no".into()))), None);
        let mut s = Arc::try_unwrap(services(db.clone(), lea)).ok().unwrap();
        s.trust_local = trust_local;
        s.web_root = web_root;
        (db, handler(Arc::new(s)))
    }

    #[test]
    fn upsert_is_last_writer_wins_and_reports_conflicts() {
        let db = Db::memory();
        assert_eq!(db.upsert(&[rec("a", 10, "a"), rec("b", 10, "b")], "p").unwrap().0, 2);
        let (n, conflicts) = db.upsert(&[rec("a", 5, "older"), rec("b", 20, "newer"), rec("a", 10, "a")], "p").unwrap();
        assert_eq!(n, 1);
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].data.str_or("name", ""), "a");
        let (page, cursor, _) = db.after(0, 10);
        let names: Vec<(String, String)> = page.iter().map(|x| (x.id.clone(), x.data.str_or("name", "").to_string())).collect();
        assert_eq!(names, vec![("a".into(), "a".into()), ("b".into(), "newer".into())]);
        assert_eq!(cursor, 3);
    }

    #[test]
    fn after_pages_by_seq() {
        let db = Db::memory();
        db.upsert(&[rec("a", 1, "a"), rec("b", 1, "b"), rec("c", 1, "c")], "p").unwrap();
        let (_, c1, more) = db.after(0, 2);
        assert!(more);
        let (p2, c2, more) = db.after(c1, 2);
        assert_eq!(p2.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["c"]);
        assert!(!more);
        assert_eq!(db.after(c2, 2).1, c2);
    }

    #[test]
    fn validation() {
        assert_eq!(invalid(&rec("a", 1, "a").to_value()), None);
        let with = |k: &str, v: Value| { let mut r = rec("a", 1, "a").to_value(); r.set(k, v); invalid(&r).unwrap() };
        assert!(with("type", "nope".into()).contains("unknown type"));
        assert!(with("data", obj! {"id" => "b"}).contains("match"));
        assert!(with("updatedAt", 1.5.into()).contains("updatedAt"));
    }

    #[test]
    fn http_api_requires_the_token_and_round_trips_records() {
        let (db, h) = h(false, None);
        let token = format!("Bearer {}", db.access_token());
        assert_eq!(request(&h, "GET", "/api/health", &[], b"").0, 200);
        assert_eq!(request(&h, "GET", "/api/records", &[], b"").0, 401);
        assert_eq!(request(&h, "GET", "/api/records", &[("Authorization", "Bearer wrong")], b"").0, 401);
        let auth = [("Authorization", token.as_str()), ("Content-Type", "application/json")];
        assert_eq!(request(&h, "POST", "/api/records", &auth, br#"{"records":[{"type":"x"}]}"#).0, 400);
        let body = obj! {"records" => Value::Array(vec![rec("a", 1, "a").to_value()])}.to_json();
        let (_, out) = request(&h, "POST", "/api/records", &auth, body.as_bytes());
        assert_eq!(out.to_json(), r#"{"accepted":1,"conflicts":[],"cursor":1}"#);
        let (_, pull) = request(&h, "GET", "/api/records?after=0", &auth, b"");
        assert_eq!(pull.get("records").unwrap().at(0).unwrap().str_or("id", ""), "a");
        assert_eq!(pull.get("records").unwrap().at(0).unwrap().get("seq").unwrap().as_f64(), Some(1.0));
    }

    #[test]
    fn legacy_planner_maps_to_records_the_app_can_decode() {
        let planner = json::parse(r#"{
          "activeScenarioId": "baseline",
          "income": {"sources": [{"id":"me","name":"My salary","baseAnnual":120000,"growthPct":3,"bonusAnnual":0,"startYear":2026,"endYear":2066,"enabled":true},
            {"id":"partner","name":"Partner","baseAnnual":0,"enabled":false,"startYear":2026,"endYear":""}]},
          "taxes": {"federalEffectivePct":18,"stateTaxPct":0,"ficaPct":7.65,"ficaEnabled":true},
          "budget": {"categories": [{"id":"housing","name":"Housing","monthly":2400,"growthPct":3,"endYear":"","overrides":{"2028":36000,"x":1}}]},
          "assets": {"cashReserveTarget":20000,"accounts":[{"id":"taxable","name":"Taxable","type":"taxable","balance":0,"returnPct":6,"annualContribution":0,"contributionGrowthPct":3,"enabled":true}]},
          "projection": {"endYear":2056,"retirementSpendMonthly":5000,"safeWithdrawalPct":4,"inflationPct":3},
          "scenarios": [{"id":"baseline","name":"Baseline","incomePct":0,"spendPct":0,"returnPct":6,"notes":""}],
          "debts": [], "lifeEvents": []}"#).unwrap();
        let out = crate::legacy::map_legacy_planner(&planner, 1000, 2026);
        for r in &out { assert_eq!(invalid(&r.to_value()), None, "{}:{}", r.kind, r.id); }
        let by = |t: &str| out.iter().filter(|r| r.kind == t).collect::<Vec<_>>();
        assert_eq!(by("settings")[0].data.get("ficaPct").unwrap().as_f64(), Some(7.65));
        assert_eq!(by("settings")[0].data.get("projectionEndYear").unwrap().as_f64(), Some(2056.0));
        assert_eq!(by("income").len(), 2);
        assert_eq!(by("income")[1].data.get("enabled"), Some(&Value::Bool(false)));
        assert!(by("income")[1].data.get("endYear").is_none());
        assert_eq!(by("category")[0].data.to_json(), r#"{"id":"housing","name":"Housing","symbol":"house","color":0,"monthlyBudget":2400,"growthPct":3,"archived":false,"sortOrder":0,"overrides":{"2028":3000}}"#);
        assert!(by("income")[0].data.get("overrides").is_none());
        assert_eq!(by("account")[0].data.str_or("kind", ""), "brokerage");
        assert_eq!(by("scenario")[0].data.get("returnPct").unwrap().as_f64(), Some(6.0));
    }

    fn build() -> PathBuf {
        let root = std::env::temp_dir().join(format!("ledger-web-{}", util::uuid())).join("dist");
        std::fs::create_dir_all(root.join("lib")).unwrap();
        std::fs::write(root.join("index.html"), "<!doctype html><title>Ledger</title>").unwrap();
        std::fs::write(root.join("lib").join("view.js"), "console.log(1)").unwrap();
        std::fs::write(root.parent().unwrap().join("outside.txt"), "secret").unwrap();
        root
    }

    fn raw(h: &crate::http::Handler, method: &str, path: &str, headers: &[(&str, &str)]) -> crate::http::Response {
        h(Request { method: method.into(), path: path.into(), query: vec![], headers: headers.iter().map(|(k, v)| (k.to_lowercase(), v.to_string())).collect(),
            body: vec![], remote: "127.0.0.1:1".parse().unwrap(), too_large: false })
    }

    fn header<'a>(r: &'a crate::http::Response, k: &str) -> &'a str { r.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).map(|(_, v)| v.as_str()).unwrap_or("") }

    #[test]
    fn serves_the_web_app_its_files_and_the_page_for_in_app_routes() {
        let (_, h) = h(false, Some(build()));
        let page = raw(&h, "GET", "/", &[]);
        assert_eq!(page.status, 200);
        assert!(header(&page, "content-type").contains("text/html"));
        assert_eq!(header(&page, "cache-control"), "no-cache");
        let file = raw(&h, "GET", "/lib/view.js", &[]);
        assert_eq!(file.status, 200);
        assert!(header(&file, "content-type").contains("javascript"));
        let route = raw(&h, "GET", "/spending", &[]);
        assert_eq!(route.status, 200);
        assert!(String::from_utf8_lossy(&route.body).contains("Ledger"));
        assert_eq!(raw(&h, "GET", "/lib/missing.js", &[]).status, 404);
        // The built-in copy revalidates by version.
        let (_, built) = super::tests::h(false, None);
        let first = raw(&built, "GET", "/main.js", &[]);
        assert_eq!(first.status, 200);
        let etag = header(&first, "etag").to_string();
        assert_eq!(raw(&built, "GET", "/main.js", &[("If-None-Match", &etag)]).status, 304);
        assert!(String::from_utf8_lossy(&raw(&built, "GET", "/sw.js", &[]).body).contains(crate::web::VERSION));
    }

    #[test]
    fn never_serves_files_outside_the_build_and_the_data_still_needs_the_token() {
        let (_, h) = h(false, Some(build()));
        for path in ["/../outside.txt", "/%2e%2e/outside.txt", "/lib/../../outside.txt"] {
            assert_ne!(String::from_utf8_lossy(&raw(&h, "GET", path, &[]).body), "secret", "{path}");
        }
        assert_eq!(raw(&h, "GET", "/api/records", &[]).status, 401);
        assert_eq!(raw(&h, "POST", "/", &[]).status, 405);
    }

    #[test]
    fn on_this_computer_the_data_needs_no_token_but_nothing_that_only_looks_local_gets_in() {
        let (_, h) = h(true, Some(build()));
        let get = |headers: &[(&str, &str)]| raw(&h, "GET", "/api/records", headers).status;
        assert_eq!(get(&[("Host", "127.0.0.1:4790")]), 200, "a local program");
        assert_eq!(get(&[("Host", "localhost:4790")]), 200, "by name");
        assert_eq!(get(&[("Host", "127.0.0.1:4790"), ("Origin", "http://127.0.0.1:4790"), ("Sec-Fetch-Site", "same-origin")]), 200, "the web app itself");
        assert_eq!(get(&[("Host", "127.0.0.1:4790"), ("Origin", "https://example.com"), ("Sec-Fetch-Site", "cross-site")]), 401);
        assert_eq!(get(&[("Host", "127.0.0.1:4790"), ("Origin", "http://localhost:3000"), ("Sec-Fetch-Site", "same-site")]), 401);
        assert_eq!(get(&[("Host", "127.0.0.1:4790"), ("Sec-Fetch-Site", "cross-site")]), 401);
        assert_eq!(get(&[("Host", "127.0.0.1:4790"), ("X-Forwarded-For", "203.0.113.9")]), 401);
        assert_eq!(get(&[("Host", "ledger.example.com")]), 401);
    }

    #[test]
    fn says_so_when_the_web_app_has_not_been_built() {
        let (_, h) = h(false, Some(std::env::temp_dir().join("ledger-web-missing")));
        let res = raw(&h, "GET", "/", &[]);
        assert_eq!(res.status, 404);
        assert!(String::from_utf8_lossy(&res.body).contains("not been built"));
    }
}
