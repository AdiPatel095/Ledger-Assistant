//! The Claude research lane: one call is a Messages API conversation (streamed through `curl` from the local
//! proxy) with web search, web fetch and a `submit_report` tool. The server checks each submission and asks for at
//! most two corrections. Failures are classified for the run's fallback to the GPT lane.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::Arc;

use super::json_output::check_schema;
use super::model::{InvestmentError, Kind};
use super::register::register_url;
use crate::json::{self, Map, Value};
use crate::obj;

pub const CLAUDE_SDK_VERSION: &str = "1.8.0";
pub const SUBMIT_TOOL: &str = "submit_report";
const SUBMIT_DESCRIPTION: &str = "Submit the finished result of this call. Call it once, as the last step, with the complete object. The server checks it and replies only if something must be corrected.";
const CORRECTION_INTRO: &str = "The server did not accept this submission. Fix only what is listed, then call submit_report again with the complete object. Do not change any value the problems do not name.";
const FINISH_RESEARCH: &str = "Submit after your research is finished, as the only tool call in that step.";
const SIGN_IN: &str = "Claude sign-in on this machine needs attention.";
const UNREACHABLE: &str = "Claude could not be reached on this machine.";
const NO_SUBMISSION: &str = "The research ended without submitting a result.";
const CONTEXT_EXCEEDED: &str = "The research read more than fits in one call.";
const CONNECTION_FAILED: &str = "The Claude connection failed before the research finished.";
const ACCOUNT_CHANGED: &str = "The Claude account changed during the call.";
const QUOTA_OUT: &str = "Claude quota is out.";
const REQUEST_GRACE_MS: i64 = 60_000;
const MIN_CONTINUATION_MS: i64 = 3 * 60_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Budget { pub searches: i64, pub fetches: i64, pub page_tokens: i64 }

pub fn budget_for(kind: &str) -> Budget {
    match kind {
        "report" => Budget { searches: 30, fetches: 16, page_tokens: 25_000 },
        "routine" => Budget { searches: 16, fetches: 6, page_tokens: 25_000 },
        "fresh" => Budget { searches: 30, fetches: 8, page_tokens: 25_000 },
        "reconcile" => Budget { searches: 6, fetches: 6, page_tokens: 25_000 },
        _ => Budget { searches: 12, fetches: 4, page_tokens: 15_000 },
    }
}

pub fn lean_budget(b: Budget) -> Budget { Budget { searches: (b.searches + 1) / 2, fetches: (b.fetches + 1) / 2, page_tokens: b.page_tokens } }

/// A request that failed: HTTP status, error type and message from the body or stream, `retry-after`, whether the
/// host could not be reached, and the usage reported before the failure.
#[derive(Debug, Clone, Default)]
pub struct RequestError { pub status: Option<u16>, pub error_type: Option<String>, pub message: String, pub retry_after: Option<String>, pub unreachable: bool, pub partial: Option<Value> }

/// Sends one streamed Messages request; the assembled final message.
pub trait Transport: Send + Sync {
    fn send(&self, body: &Value, headers: &[(String, String)], timeout_ms: i64, stopped: &dyn Fn() -> bool) -> Result<Value, RequestError>;
}

/// The proxy at `LEDGER_CLAUDE_BASE_URL` with the key in `LEDGER_CLAUDE_KEY_FILE`, through `curl`.
pub struct CurlTransport { pub base_url: String, pub api_key: String }

pub fn create_client(base_url: &str, key_file: &std::path::Path) -> Result<Arc<dyn Transport>, InvestmentError> {
    let key = std::fs::read_to_string(key_file).map(|k| k.trim().to_string()).unwrap_or_default();
    if key.is_empty() { return Err(fail_plain("unavailable", SIGN_IN)); }
    Ok(Arc::new(CurlTransport { base_url: base_url.trim_end_matches('/').to_string(), api_key: key }))
}

fn fail_plain(failure: &str, message: &str) -> InvestmentError {
    let retryable = !matches!(failure, "declined" | "unavailable" | "aborted");
    let mut e = InvestmentError::of(Kind::Claude { failure: failure.into(), reset_seconds: None }, message, 502);
    if !retryable { e.status = 502; }
    e
}

/// The SDK's MessageStream: content blocks assembled from the events, usage merged from `message_start` and `message_delta`.
#[derive(Default)]
struct Assembly { message: Option<Value>, json: HashMap<usize, String>, error: Option<RequestError> }

impl Assembly {
    fn usage(&self) -> Option<Value> { self.message.as_ref().and_then(|m| m.get("usage").cloned()) }

    fn event(&mut self, data: &Value) {
        let kind = data.str_or("type", "");
        match kind {
            "message_start" => { self.message = data.get("message").cloned(); }
            "content_block_start" => {
                let index = data.get("index").and_then(Value::as_f64).unwrap_or(0.0) as usize;
                let mut block = data.get("content_block").cloned().unwrap_or_default();
                if matches!(block.str_or("type", ""), "tool_use" | "server_tool_use") && block.get("input").is_none() { block.set("input", Value::obj()); }
                if let Some(content) = self.message.as_mut().and_then(|m| m.get_mut("content")).and_then(Value::as_array_mut) {
                    while content.len() < index { content.push(Value::Null); }
                    if content.len() == index { content.push(block); } else { content[index] = block; }
                }
            }
            "content_block_delta" => {
                let index = data.get("index").and_then(Value::as_f64).unwrap_or(0.0) as usize;
                let delta = data.get("delta").cloned().unwrap_or_default();
                let Some(block) = self.message.as_mut().and_then(|m| m.get_mut("content")).and_then(Value::as_array_mut).and_then(|c| c.get_mut(index)) else { return };
                match delta.str_or("type", "") {
                    "text_delta" => { let t = format!("{}{}", block.str_or("text", ""), delta.str_or("text", "")); block.set("text", t); }
                    "citations_delta" => {
                        let mut list = block.get("citations").and_then(Value::as_array).cloned().unwrap_or_default();
                        list.push(delta.get("citation").cloned().unwrap_or_default());
                        block.set("citations", Value::Array(list));
                    }
                    "input_json_delta" => {
                        let buf = self.json.entry(index).or_default();
                        buf.push_str(delta.str_or("partial_json", ""));
                        if let Ok(v) = json::parse(buf) { block.set("input", v); }
                    }
                    "thinking_delta" => { let t = format!("{}{}", block.str_or("thinking", ""), delta.str_or("thinking", "")); block.set("thinking", t); }
                    "signature_delta" => { block.set("signature", delta.get("signature").cloned().unwrap_or_default()); }
                    _ => {}
                }
            }
            "content_block_stop" => {
                let index = data.get("index").and_then(Value::as_f64).unwrap_or(0.0) as usize;
                if let Some(buf) = self.json.remove(&index) {
                    if let Some(block) = self.message.as_mut().and_then(|m| m.get_mut("content")).and_then(Value::as_array_mut).and_then(|c| c.get_mut(index)) {
                        block.set("input", if buf.trim().is_empty() { Value::obj() } else { json::parse(&buf).unwrap_or_default() });
                    }
                }
            }
            "message_delta" => {
                let Some(m) = self.message.as_mut() else { return };
                if let Some(d) = data.get("delta").and_then(Value::as_object) { for (k, v) in d.iter() { m.set(k.as_str(), v.clone()); } }
                if let Some(u) = data.get("usage").and_then(Value::as_object) {
                    let mut usage = m.get("usage").cloned().unwrap_or_else(Value::obj);
                    for (k, v) in u.iter() { if !v.is_null() { usage.set(k.as_str(), v.clone()); } }
                    m.set("usage", usage);
                }
            }
            "error" => {
                let e = data.get("error").cloned().unwrap_or_default();
                self.error = Some(RequestError { error_type: e.get("type").and_then(Value::as_str).map(str::to_string), message: e.str_or("message", "").to_string(), ..Default::default() });
            }
            _ => {}
        }
    }
}

impl Transport for CurlTransport {
    fn send(&self, body: &Value, headers: &[(String, String)], timeout_ms: i64, stopped: &dyn Fn() -> bool) -> Result<Value, RequestError> {
        // The key goes in a private curl config file and the body in a private file, never on the command line.
        let dir = std::env::temp_dir().join(format!("ledger-claude-{}", crate::util::uuid()));
        let _ = std::fs::create_dir_all(&dir);
        let body_file = dir.join("body.json");
        let config_file = dir.join("curl.conf");
        // `messages.stream()` sends the request with `stream: true`.
        let mut streamed = body.clone();
        streamed.set("stream", true);
        let _ = crate::util::write_private(&body_file, streamed.to_json().as_bytes());
        let mut conf = format!("header = \"x-api-key: {}\"\n", self.api_key.replace('"', ""));
        for (k, v) in headers { conf.push_str(&format!("header = \"{}: {}\"\n", k, v.replace('"', ""))); }
        let _ = crate::util::write_private(&config_file, conf.as_bytes());
        let mut cmd = Command::new("curl");
        cmd.args(["-sS", "-N", "-i", "--max-time", &(((timeout_ms.max(1000) as f64) / 1000.0).ceil() as i64).to_string(), "-X", "POST", &format!("{}/v1/messages", self.base_url),
            "-H", "content-type: application/json", "-H", "anthropic-version: 2023-06-01", "-H", "accept: text/event-stream", "-K"]).arg(&config_file)
            .arg("--data-binary").arg(format!("@{}", body_file.to_string_lossy()));
        let result = stream_curl(cmd, stopped);
        let _ = std::fs::remove_dir_all(&dir);
        result
    }
}

fn stream_curl(mut cmd: Command, stopped: &dyn Fn() -> bool) -> Result<Value, RequestError> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| RequestError { message: format!("curl: {e}"), unreachable: true, ..Default::default() })?;
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let err_reader = std::thread::spawn(move || { let mut s = String::new(); let _ = std::io::Read::read_to_string(&mut stderr, &mut s); s });
    let mut reader = BufReader::new(stdout);
    let mut status: Option<u16> = None;
    let mut retry_after = None;
    let mut in_headers = true;
    let mut assembly = Assembly::default();
    let mut body = String::new();
    let mut data = String::new();
    let mut line = String::new();
    let mut killed = false;
    loop {
        if stopped() { let _ = child.kill(); killed = true; break; }
        line.clear();
        match reader.read_line(&mut line) { Ok(0) | Err(_) => break, Ok(_) => {} }
        let l = line.trim_end_matches(['\r', '\n']);
        if in_headers {
            if l.starts_with("HTTP/") { status = l.split_whitespace().nth(1).and_then(|s| s.parse().ok()); retry_after = None; continue; }
            if l.is_empty() { if status == Some(100) { continue; } in_headers = false; continue; }
            if let Some((k, v)) = l.split_once(':') { if k.trim().eq_ignore_ascii_case("retry-after") { retry_after = Some(v.trim().to_string()); } }
            continue;
        }
        if status.is_some_and(|s| s >= 400) || !body.is_empty() || l.starts_with('{') { body.push_str(&line); continue; }
        if let Some(d) = l.strip_prefix("data:") { if !data.is_empty() { data.push('\n'); } data.push_str(d.trim_start()); continue; }
        if l.is_empty() && !data.is_empty() {
            if let Ok(v) = json::parse(&data) { assembly.event(&v); }
            data.clear();
        }
    }
    if !data.is_empty() { if let Ok(v) = json::parse(&data) { assembly.event(&v); } }
    let exit = child.wait().ok().and_then(|s| s.code());
    let stderr = err_reader.join().unwrap_or_default();
    let partial = assembly.usage();
    if killed { return Err(RequestError { message: "Request was aborted.".into(), partial, ..Default::default() }); }
    if let Some(s) = status.filter(|s| *s >= 400) {
        let parsed = json::parse(body.trim()).unwrap_or_default();
        let e = parsed.get("error").cloned().unwrap_or_default();
        return Err(RequestError { status: Some(s), error_type: e.get("type").and_then(Value::as_str).map(str::to_string),
            message: e.get("message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| body.trim().to_string()), retry_after, unreachable: false, partial });
    }
    if let Some(mut e) = assembly.error.take() { e.partial = partial; return Err(e); }
    // A proxy that answers without streaming sends the final message as one JSON body.
    if assembly.message.is_none() && exit == Some(0) {
        if let Ok(m) = json::parse(body.trim()) { if m.get("content").is_some() { return Ok(m); } }
    }
    if exit != Some(0) || status.is_none() {
        // curl 6/7: name or connection failure (the host could not be reached); 28: timed out.
        let unreachable = status.is_none() && matches!(exit, Some(6) | Some(7));
        return Err(RequestError { message: if exit == Some(28) { "Request timed out.".into() } else { stderr.trim().to_string() }, unreachable, partial, ..Default::default() });
    }
    match assembly.message { Some(m) if m.get("stop_reason").is_some() || m.get("content").is_some() => Ok(m), _ => Err(RequestError { message: "request ended without sending any chunks".into(), partial, ..Default::default() }) }
}

// ---- Usage.

pub fn empty_usage() -> Value {
    obj! {"requests" => 0, "seconds" => 0, "searches" => 0, "fetches" => 0, "fetchErrors" => Value::obj(), "inputTokens" => 0, "cacheReadTokens" => 0,
        "cacheWriteTokens" => 0, "outputTokens" => 0, "sources" => obj! {"given" => 0, "found" => 0, "read" => 0}}
}

fn n(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0) }
fn add_to(v: &mut Value, k: &str, x: f64) { let cur = n(v, k); v.set(k, cur + x); }

pub fn add_usage(a: &Value, b: &Value) -> Value {
    let mut errors = a.get("fetchErrors").and_then(Value::as_object).cloned().unwrap_or_default();
    for (code, count) in b.get("fetchErrors").and_then(Value::as_object).cloned().unwrap_or_default().iter() {
        let cur = errors.get(code).and_then(Value::as_f64).unwrap_or(0.0);
        errors.insert(code.clone(), cur + count.as_f64().unwrap_or(0.0));
    }
    let s = |k: &str| n(a.get("sources").unwrap_or(&Value::Null), k) + n(b.get("sources").unwrap_or(&Value::Null), k);
    let mut u = obj! {"requests" => n(a, "requests") + n(b, "requests"), "seconds" => n(a, "seconds") + n(b, "seconds"), "searches" => n(a, "searches") + n(b, "searches"),
        "fetches" => n(a, "fetches") + n(b, "fetches"), "fetchErrors" => Value::Object(errors), "inputTokens" => n(a, "inputTokens") + n(b, "inputTokens"),
        "cacheReadTokens" => n(a, "cacheReadTokens") + n(b, "cacheReadTokens"), "cacheWriteTokens" => n(a, "cacheWriteTokens") + n(b, "cacheWriteTokens"),
        "outputTokens" => n(a, "outputTokens") + n(b, "outputTokens"), "sources" => obj! {"given" => s("given"), "found" => s("found"), "read" => s("read")}};
    if a.get("thinkingTokens").is_some() || b.get("thinkingTokens").is_some() { u.set("thinkingTokens", n(a, "thinkingTokens") + n(b, "thinkingTokens")); }
    if a.get("peakContextTokens").is_some() || b.get("peakContextTokens").is_some() { u.set("peakContextTokens", n(a, "peakContextTokens").max(n(b, "peakContextTokens"))); }
    u
}

pub fn api_equivalent_usd(usage: &Value, searches: Option<f64>) -> f64 {
    let tokens = n(usage, "inputTokens") * 4.0 + n(usage, "outputTokens") * 20.0 + n(usage, "cacheReadTokens") * 0.20 + n(usage, "cacheWriteTokens") * 5.0;
    crate::plaid::js_round((tokens / 1_000_000.0 + searches.unwrap_or_else(|| n(usage, "searches")) * 0.01) * 100.0) / 100.0
}

fn has_server_tool_call(content: Option<&Value>) -> bool {
    content.and_then(Value::as_array).is_some_and(|c| c.iter().any(|b| { let t = b.str_or("type", ""); t == "server_tool_use" || t.ends_with("_tool_result") }))
}

pub fn add_response_usage(total: &mut Value, usage: Option<&Value>, content: Option<&Value>, server_tool_called: bool) {
    let Some(u) = usage else { return };
    add_to(total, "inputTokens", n(u, "input_tokens"));
    add_to(total, "cacheReadTokens", n(u, "cache_read_input_tokens"));
    add_to(total, "cacheWriteTokens", n(u, "cache_creation_input_tokens"));
    add_to(total, "outputTokens", n(u, "output_tokens"));
    let tools = u.get("server_tool_use").cloned().unwrap_or_default();
    let (searches, fetches) = (n(&tools, "web_search_requests"), n(&tools, "web_fetch_requests"));
    add_to(total, "searches", searches);
    add_to(total, "fetches", fetches);
    let thinking = u.get("output_tokens_details").and_then(|d| d.get("thinking_tokens")).filter(|t| !t.is_null()).or_else(|| u.get("thinking_tokens")).and_then(Value::as_f64);
    if let Some(t) = thinking { add_to(total, "thinkingTokens", t); }
    let iterations: Vec<Value> = u.get("iterations").and_then(Value::as_array).cloned().unwrap_or_default().into_iter()
        .filter(|i| ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].iter().any(|k| i.get(k).and_then(Value::as_f64).is_some())).collect();
    if iterations.is_empty() && (searches > 0.0 || fetches > 0.0 || server_tool_called || has_server_tool_call(content)) { return; }
    let list = if iterations.is_empty() { vec![u.clone()] } else { iterations };
    for i in list {
        let tokens = n(&i, "input_tokens") + n(&i, "cache_read_input_tokens") + n(&i, "cache_creation_input_tokens");
        let peak = n(total, "peakContextTokens").max(tokens);
        total.set("peakContextTokens", peak);
    }
}

// ---- Errors.

/// `rate` (with its reset), `transient`, `unavailable`, `accountChanged` or `context`.
pub fn classify(e: &RequestError) -> (&'static str, Option<f64>) {
    if e.status == Some(429) || e.error_type.as_deref() == Some("rate_limit_error") {
        let header = e.retry_after.as_deref().map(str::trim).filter(|h| !h.is_empty()).and_then(super::js::js_number_from).filter(|s| s.is_finite() && *s >= 0.0);
        let hint = || { let re = crate::regex::Regex::of(r"reset after (\d+)s", "i"); re.captures(&e.message).and_then(|c| c.get(1)).and_then(|s| s.parse::<f64>().ok()) };
        return ("rate", header.or_else(hint));
    }
    if e.error_type.as_deref() == Some("overloaded_error") { return ("transient", None); }
    let lower = e.message.to_lowercase();
    if e.status == Some(400) && lower.contains("invalid encrypted_content") { return ("accountChanged", None); }
    if e.status == Some(400) && crate::regex::Regex::of(r"prompt (?:is )?too long", "i").is_match(&e.message) { return ("context", None); }
    if e.status == Some(401) || e.status == Some(403) || (e.status.is_none() && e.unreachable) { return ("unavailable", None); }
    ("transient", None)
}

fn mark(seen: &mut Vec<(String, u8)>, url: &str, rank: u8) {
    let key = register_url(url);
    match seen.iter_mut().find(|(k, _)| *k == key) { Some(slot) => { if rank > slot.1 { slot.1 = rank; } } None => seen.push((key, rank)) }
}
fn mark_name(rank: u8) -> &'static str { match rank { 1 => "given", 2 => "found", _ => "read" } }

fn record_tool_evidence(content: &[Value], seen: &mut Vec<(String, u8)>, fetches: &mut Vec<(String, String)>, errors: &mut Vec<(String, f64)>) {
    let mut add_error = |code: String| match errors.iter_mut().find(|(c, _)| *c == code) { Some(slot) => slot.1 += 1.0, None => errors.push((code, 1.0)) };
    for b in content {
        if b.str_or("type", "") == "server_tool_use" && b.str_or("name", "") == "web_fetch" {
            if let Some(url) = b.get("input").and_then(|i| i.get("url")).and_then(Value::as_str) { fetches.push((b.str_or("id", "").to_string(), url.to_string())); }
        }
    }
    for b in content {
        match b.str_or("type", "") {
            "web_search_tool_result" => match b.get("content") {
                Some(Value::Array(results)) => for r in results { if r.str_or("type", "") == "web_search_result" { mark(seen, r.str_or("url", ""), 2); } },
                Some(c) => add_error(json::js_string(c.get("error_code").unwrap_or(&Value::Null))),
                None => {}
            },
            "web_fetch_tool_result" => {
                let id = b.str_or("tool_use_id", "");
                let requested = fetches.iter().position(|(k, _)| k == id).map(|i| fetches.remove(i).1);
                let c = b.get("content").cloned().unwrap_or_default();
                if c.str_or("type", "") == "web_fetch_result" {
                    if let Some(u) = requested { mark(seen, &u, 3); }
                    mark(seen, c.str_or("url", ""), 3);
                } else { add_error(json::js_string(c.get("error_code").unwrap_or(&Value::Null))); }
            }
            _ => {}
        }
    }
}

fn has_sources(kind: &str) -> bool { matches!(kind, "report" | "routine" | "fresh") }

/// A submission the server could not accept: `Correction` carries text for the model, `Rejected` a plain problem.
pub enum Evaluation { Correction { message: String, correction: String }, Rejected(String), Other(InvestmentError) }

pub type Evaluate<'a> = &'a (dyn Fn(&Value) -> Result<(), Evaluation> + Sync);

fn correction_text(problems: &[String]) -> String {
    let mut lines: Vec<String> = problems.iter().take(20).enumerate().map(|(i, p)| format!("{}. {p}", i + 1)).collect();
    if problems.len() > 20 { lines.push(format!("and {} more", problems.len() - 20)); }
    std::iter::once(CORRECTION_INTRO.to_string()).chain(lines).collect::<Vec<_>>().join("\n")
}

fn unfinished_server_tool(content: &[Value]) -> bool {
    let results: Vec<&str> = content.iter().filter(|b| b.str_or("type", "").ends_with("_tool_result") && b.get("tool_use_id").is_some()).map(|b| b.str_or("tool_use_id", "")).collect();
    content.iter().any(|b| b.str_or("type", "") == "server_tool_use" && !results.contains(&b.str_or("id", "")))
}

pub struct CallInput<'a> {
    pub client: &'a dyn Transport,
    pub model: &'a str,
    pub effort: &'a str,
    pub kind: &'a str,
    pub system: &'a str,
    pub packet_text: &'a str,
    pub packet_urls: &'a [String],
    pub schema: &'a Value,
    pub budget: Budget,
    pub evaluate: Option<Evaluate<'a>>,
    pub deadline: i64,
    pub stopped: &'a (dyn Fn() -> bool + Sync),
    pub now: &'a (dyn Fn() -> i64 + Sync),
    pub session_id: Option<String>,
}

pub struct CallResult { pub output: Value, pub corrections: i64, pub usage: Value, pub trace: Value }

/// A failed call with its usage and trace (`ClaudeCallError`, or `ClaudeRejection` after two corrections).
#[derive(Debug, Clone)]
pub struct CallError { pub error: InvestmentError, pub usage: Value, pub trace: Value, pub stop_category: Option<String>, pub rejected: Option<(Value, Vec<String>)> }

impl CallError {
    pub fn failure(&self) -> Option<&str> { self.error.claude_failure() }
    pub fn reset_seconds(&self) -> Option<f64> { if let Kind::Claude { reset_seconds, .. } = &self.error.kind { *reset_seconds } else { None } }
}

pub fn run_call(input: CallInput) -> Result<CallResult, CallError> {
    let now = input.now;
    let started = now();
    let limit_ms = input.deadline - started;
    let mut usage = empty_usage();
    let mut trace = obj! {"pauseTurns" => 0, "nudges" => 0, "resends" => 0, "stopReasons" => Value::Array(vec![]), "corrections" => Value::Array(vec![]), "seen" => Value::obj()};
    let mut seen: Vec<(String, u8)> = Vec::new();
    let mut fetch_requests: Vec<(String, String)> = Vec::new();
    let mut fetch_errors: Vec<(String, f64)> = Vec::new();
    let headers = vec![("X-Claude-Code-Session-Id".to_string(), input.session_id.clone().unwrap_or_else(crate::util::uuid))];
    let mut messages: Vec<Value> = vec![obj! {"role" => "user", "content" => input.packet_text}];
    let ephemeral = || obj! {"type" => "ephemeral"};
    let request = obj! {"model" => input.model, "max_tokens" => 128_000, "thinking" => obj! {"type" => "adaptive"}, "output_config" => obj! {"effort" => input.effort},
        "system" => Value::Array(vec![obj! {"type" => "text", "text" => input.system, "cache_control" => ephemeral()}]),
        "tools" => Value::Array(vec![
            obj! {"type" => "web_search_20250305", "name" => "web_search", "max_uses" => input.budget.searches},
            obj! {"type" => "web_fetch_20260309", "name" => "web_fetch", "max_uses" => input.budget.fetches, "max_content_tokens" => input.budget.page_tokens, "use_cache" => false, "allowed_callers" => Value::Array(vec!["direct".into()])},
            obj! {"name" => SUBMIT_TOOL, "description" => SUBMIT_DESCRIPTION, "input_schema" => input.schema.clone()}]),
        "cache_control" => ephemeral()};
    let mut corrections = 0i64;
    let mut pending: Vec<String> = Vec::new();

    let finalize = |usage: &mut Value, trace: &mut Value, seen: &[(String, u8)], errors: &[(String, f64)]| {
        usage.set("seconds", ((now() - started).max(0) as f64) / 1000.0);
        let mut e = Map::new();
        for (k, c) in errors { e.insert(k.clone(), *c); }
        usage.set("fetchErrors", Value::Object(e));
        let mut s = Map::new();
        for (k, r) in seen { s.insert(k.clone(), mark_name(*r)); }
        trace.set("seen", Value::Object(s));
    };
    macro_rules! fail {
        ($failure:expr, $message:expr) => { fail!($failure, $message, None, None) };
        ($failure:expr, $message:expr, $reset:expr, $category:expr) => {{
            finalize(&mut usage, &mut trace, &seen, &fetch_errors);
            let retryable = !matches!($failure, "declined" | "unavailable" | "aborted");
            let mut error = InvestmentError::of(Kind::Claude { failure: $failure.to_string(), reset_seconds: $reset }, $message, 502);
            let _ = retryable;
            error.status = 502;
            return Err(CallError { error, usage: usage.clone(), trace: trace.clone(), stop_category: $category, rejected: None });
        }};
    }
    let check_time = |another: bool| -> Result<i64, (&'static str, String)> {
        if (input.stopped)() && now() < input.deadline { return Err(("aborted", "The research call was stopped.".into())); }
        let remaining = input.deadline - now();
        if (input.stopped)() || remaining <= 0 || (another && remaining < MIN_CONTINUATION_MS) {
            return Err(("timeout", format!("Research timed out after {} seconds.", crate::plaid::js_round(limit_ms as f64 / 1000.0))));
        }
        Ok(remaining)
    };
    for url in input.packet_urls { mark(&mut seen, url, 1); }
    loop {
        let timeout = match check_time(n(&usage, "requests") > 0.0) { Ok(r) => r + REQUEST_GRACE_MS, Err((f, m)) => fail!(f, m) };
        if !pending.is_empty() {
            corrections = if corrections == 0 { 1 } else { 2 };
            if let Some(c) = trace.get_mut("corrections").and_then(Value::as_array_mut) { c.extend(pending.drain(..).map(Value::from)); }
        }
        let mut body = request.clone();
        body.set("messages", Value::Array(messages.clone()));
        // respond(): resend on an account change (twice), else classify the failure.
        let mut resends = 0;
        let mut timeout = timeout;
        let response = loop {
            add_to(&mut usage, "requests", 1.0);
            match input.client.send(&body, &headers, timeout, input.stopped) {
                Ok(m) => break m,
                Err(e) => {
                    let partial_server_tool = e.partial.is_some();
                    add_response_usage(&mut usage, e.partial.as_ref(), None, false);
                    if let Err((f, m)) = check_time(false) { fail!(f, m); }
                    let (failure, reset) = classify(&e);
                    match failure {
                        "accountChanged" => {
                            if resends == 2 { fail!("accountChanged", ACCOUNT_CHANGED); }
                            timeout = match check_time(true) { Ok(r) => r + REQUEST_GRACE_MS, Err((f, m)) => fail!(f, m) };
                            resends += 1;
                            add_to(&mut trace, "resends", 1.0);
                        }
                        "rate" => fail!("rate", QUOTA_OUT, reset, None),
                        "context" => fail!("context", CONTEXT_EXCEEDED),
                        "unavailable" => {
                            if matches!(e.status, Some(401) | Some(403)) { fail!("unavailable", SIGN_IN); }
                            if partial_server_tool { fail!("transient", CONNECTION_FAILED); }
                            fail!("unavailable", UNREACHABLE);
                        }
                        _ => fail!("transient", CONNECTION_FAILED),
                    }
                }
            }
        };
        let content: Vec<Value> = response.get("content").and_then(Value::as_array).cloned().unwrap_or_default();
        add_response_usage(&mut usage, response.get("usage"), response.get("content"), false);
        record_tool_evidence(&content, &mut seen, &mut fetch_requests, &mut fetch_errors);
        let stop = response.get("stop_reason").and_then(Value::as_str).unwrap_or("").to_string();
        if !stop.is_empty() { if let Some(s) = trace.get_mut("stopReasons").and_then(Value::as_array_mut) { s.push(stop.as_str().into()); } }
        if let Err((f, m)) = check_time(false) { fail!(f, m); }
        let assistant = obj! {"role" => "assistant", "content" => Value::Array(content.clone())};
        match stop.as_str() {
            "pause_turn" => {
                add_to(&mut trace, "pauseTurns", 1.0);
                if n(&trace, "pauseTurns") > 40.0 { fail!("format", "The research paused too many times."); }
                messages.push(assistant);
            }
            "end_turn" => {
                if n(&trace, "nudges") > 0.0 { fail!("format", NO_SUBMISSION); }
                if let Err((f, m)) = check_time(true) { fail!(f, m); }
                add_to(&mut trace, "nudges", 1.0);
                messages.push(assistant);
                messages.push(obj! {"role" => "user", "content" => "Call submit_report now with the complete result."});
            }
            "max_tokens" => fail!("cutoff", "The research reply was cut off."),
            "model_context_window_exceeded" => fail!("context", CONTEXT_EXCEEDED),
            "refusal" => {
                let category = response.get("stop_details").and_then(|d| d.get("category")).and_then(Value::as_str).map(str::to_string);
                fail!("declined", "Claude declined this review.", None, category);
            }
            "tool_use" => {
                let submissions: Vec<&Value> = content.iter().filter(|b| b.str_or("type", "") == "tool_use" && b.str_or("name", "") == SUBMIT_TOOL).collect();
                if submissions.is_empty() { fail!("format", NO_SUBMISSION); }
                let append = |messages: &mut Vec<Value>, text: &str| {
                    messages.push(obj! {"role" => "user", "content" => Value::Array(submissions.iter().map(|b| obj! {"type" => "tool_result", "tool_use_id" => b.get("id").cloned().unwrap_or_default(), "is_error" => true, "content" => text}).collect())});
                };
                if unfinished_server_tool(&content) {
                    messages.push(assistant);
                    append(&mut messages, FINISH_RESEARCH);
                    continue;
                }
                let output = submissions[0].get("input").cloned().unwrap_or_default();
                // submissionProblems: schema, then sources seen in this call, then the caller's checks.
                let mut problems: Option<(Vec<String>, Option<String>)> = None;
                let schema_problems = check_schema(input.schema, &output);
                if !schema_problems.is_empty() {
                    problems = Some((schema_problems.iter().map(|p| format!("{}: {}", if p.path.is_empty() { "(root)" } else { &p.path }, p.message)).collect(), None));
                } else if has_sources(input.kind) {
                    let list: Vec<String> = output.get("sources").and_then(Value::as_array).cloned().unwrap_or_default().iter().enumerate()
                        .filter(|(_, s)| !seen.iter().any(|(k, _)| *k == register_url(s.str_or("url", ""))))
                        .map(|(i, s)| format!("sources[{i}].url was not given to you or returned by a search or page read in this call: {}", json::js_string(s.get("url").unwrap_or(&Value::Null)))).collect();
                    if !list.is_empty() { problems = Some((list, None)); }
                }
                if problems.is_none() {
                    if let Some(evaluate) = input.evaluate {
                        match evaluate(&output) {
                            Ok(()) => {}
                            Err(Evaluation::Correction { message, correction }) => problems = Some((vec![correction], Some(message))),
                            Err(Evaluation::Rejected(m)) => problems = Some((vec![m], None)),
                            Err(Evaluation::Other(e)) => {
                                finalize(&mut usage, &mut trace, &seen, &fetch_errors);
                                return Err(CallError { error: e, usage: usage.clone(), trace: trace.clone(), stop_category: None, rejected: None });
                            }
                        }
                    }
                }
                if let Some((list, reason)) = problems {
                    let reason = reason.unwrap_or_else(|| list[0].clone());
                    let rejected = obj! {"submission" => output.clone(), "problems" => Value::Array(list.iter().map(Value::from).collect())};
                    let mut all = trace.get("rejectedSubmissions").and_then(Value::as_array).cloned().unwrap_or_default();
                    all.push(rejected);
                    trace.set("rejectedSubmissions", Value::Array(all));
                    if corrections == 2 {
                        finalize(&mut usage, &mut trace, &seen, &fetch_errors);
                        return Err(CallError { error: InvestmentError::validation(reason), usage: usage.clone(), trace: trace.clone(), stop_category: None, rejected: Some((output, list)) });
                    }
                    let text = correction_text(&list);
                    pending = submissions.iter().map(|_| text.clone()).collect();
                    messages.push(assistant);
                    append(&mut messages, &text);
                    continue;
                }
                if has_sources(input.kind) {
                    for s in output.get("sources").and_then(Value::as_array).cloned().unwrap_or_default() {
                        let key = register_url(s.str_or("url", ""));
                        if let Some((_, r)) = seen.iter().find(|(k, _)| *k == key) {
                            let name = mark_name(*r);
                            if let Some(src) = usage.get_mut("sources") { add_to(src, name, 1.0); }
                        }
                    }
                }
                finalize(&mut usage, &mut trace, &seen, &fetch_errors);
                return Ok(CallResult { output, corrections, usage, trace });
            }
            _ => fail!("format", NO_SUBMISSION),
        }
    }
}

/// A one-word request to see whether the lane works: Ok(usage) or (failure, reset seconds).
pub fn probe(client: &dyn Transport, model: &str, session_id: String) -> Result<Value, (&'static str, Option<f64>)> {
    let start = crate::util::now_ms();
    let body = obj! {"model" => model, "max_tokens" => 16, "thinking" => obj! {"type" => "adaptive"}, "output_config" => obj! {"effort" => "low"},
        "messages" => Value::Array(vec![obj! {"role" => "user", "content" => "Reply with one word: ok"}])};
    match client.send(&body, &[("X-Claude-Code-Session-Id".into(), session_id)], REQUEST_GRACE_MS, &|| false) {
        Ok(m) => {
            let mut usage = empty_usage();
            usage.set("requests", 1);
            usage.set("seconds", (crate::util::now_ms() - start) as f64 / 1000.0);
            add_response_usage(&mut usage, m.get("usage"), m.get("content"), false);
            Ok(usage)
        }
        Err(e) => { let (f, r) = classify(&e); Err((if f == "accountChanged" || f == "context" { "transient" } else { f }, r)) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// A one-request HTTP server on localhost that answers with `status` and `body`.
    fn serve(status: &str, content_type: &str, body: String) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (status, content_type) = (status.to_string(), content_type.to_string());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buf = [0u8; 65536];
            loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                request.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&request).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let length: usize = text.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0))).unwrap_or(0);
                    if request.len() >= end + 4 + length { break; }
                }
                if n == 0 { break; }
            }
            let _ = write!(stream, "HTTP/1.1 {status}\r\ncontent-type: {content_type}\r\nretry-after: 7\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            String::from_utf8_lossy(&request).into_owned()
        });
        (url, handle)
    }

    fn sse(events: &[Value]) -> String { events.iter().map(|e| format!("event: {}\ndata: {}\n\n", e.str_or("type", ""), e.to_json())).collect() }

    #[test]
    fn streamed_events_assemble_into_the_final_message() {
        let events = vec![
            obj! {"type" => "message_start", "message" => obj! {"id" => "m", "type" => "message", "role" => "assistant", "model" => "claude-opus-5-5", "content" => Value::Array(vec![]),
                "stop_reason" => Value::Null, "stop_sequence" => Value::Null, "usage" => obj! {"input_tokens" => 10, "output_tokens" => 1}}},
            obj! {"type" => "content_block_start", "index" => 0, "content_block" => obj! {"type" => "thinking", "thinking" => "", "signature" => ""}},
            obj! {"type" => "content_block_delta", "index" => 0, "delta" => obj! {"type" => "thinking_delta", "thinking" => "Look"}},
            obj! {"type" => "content_block_delta", "index" => 0, "delta" => obj! {"type" => "thinking_delta", "thinking" => " closer."}},
            obj! {"type" => "content_block_delta", "index" => 0, "delta" => obj! {"type" => "signature_delta", "signature" => "sig"}},
            obj! {"type" => "content_block_stop", "index" => 0},
            obj! {"type" => "ping"},
            obj! {"type" => "content_block_start", "index" => 1, "content_block" => obj! {"type" => "tool_use", "id" => "submit", "name" => "submit_report", "input" => Value::obj()}},
            obj! {"type" => "content_block_delta", "index" => 1, "delta" => obj! {"type" => "input_json_delta", "partial_json" => "{\"symbols\": [\"AC"}},
            obj! {"type" => "content_block_delta", "index" => 1, "delta" => obj! {"type" => "input_json_delta", "partial_json" => "ME\"]}"}},
            obj! {"type" => "content_block_stop", "index" => 1},
            obj! {"type" => "message_delta", "delta" => obj! {"stop_reason" => "tool_use", "stop_sequence" => Value::Null}, "usage" => obj! {"output_tokens" => 42, "server_tool_use" => obj! {"web_search_requests" => 2}}},
            obj! {"type" => "message_stop"},
        ];
        let (url, server) = serve("200 OK", "text/event-stream", sse(&events));
        let transport = CurlTransport { base_url: url, api_key: "test-key".into() };
        let body = obj! {"model" => "claude-opus-5-5", "max_tokens" => 16, "messages" => Value::Array(vec![obj! {"role" => "user", "content" => "hi"}])};
        let message = transport.send(&body, &[("X-Claude-Code-Session-Id".into(), "session".into())], 30_000, &|| false).unwrap();
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/messages "));
        assert!(request.to_lowercase().contains("x-api-key: test-key"));
        assert!(request.contains("X-Claude-Code-Session-Id: session"));
        let mut streamed = body.clone();
        streamed.set("stream", true);
        assert!(request.ends_with(&streamed.to_json()));
        assert_eq!(message.to_json(), obj! {"id" => "m", "type" => "message", "role" => "assistant", "model" => "claude-opus-5-5",
            "content" => Value::Array(vec![obj! {"type" => "thinking", "thinking" => "Look closer.", "signature" => "sig"},
                obj! {"type" => "tool_use", "id" => "submit", "name" => "submit_report", "input" => obj! {"symbols" => Value::Array(vec!["ACME".into()])}}]),
            "stop_reason" => "tool_use", "stop_sequence" => Value::Null,
            "usage" => obj! {"input_tokens" => 10, "output_tokens" => 42, "server_tool_use" => obj! {"web_search_requests" => 2}}}.to_json());
    }

    #[test]
    fn errors_classify_like_the_sdk() {
        let (url, server) = serve("429 Too Many Requests", "application/json", obj! {"type" => "error", "error" => obj! {"type" => "rate_limit_error", "message" => "slow down"}}.to_json());
        let e = CurlTransport { base_url: url, api_key: "k".into() }.send(&Value::obj(), &[], 30_000, &|| false).unwrap_err();
        server.join().unwrap();
        assert_eq!(classify(&e), ("rate", Some(7.0)));
        let (url, server) = serve("400 Bad Request", "application/json", obj! {"type" => "error", "error" => obj! {"type" => "invalid_request_error", "message" => "prompt is too long: 300000 tokens"}}.to_json());
        let e = CurlTransport { base_url: url, api_key: "k".into() }.send(&Value::obj(), &[], 30_000, &|| false).unwrap_err();
        server.join().unwrap();
        assert_eq!(classify(&e).0, "context");
        // Nothing listening: the host could not be reached.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let e = CurlTransport { base_url: format!("http://127.0.0.1:{port}"), api_key: "k".into() }.send(&Value::obj(), &[], 5_000, &|| false).unwrap_err();
        assert_eq!(classify(&e).0, "unavailable");
    }
}

#[cfg(test)]
mod live {
    /// The lane's probe against the real local proxy (`LEDGER_CLAUDE_LIVE_PROBE=1`): one 16-token request.
    #[test]
    #[ignore]
    fn probe_reaches_the_local_proxy() {
        if std::env::var("LEDGER_CLAUDE_LIVE_PROBE").as_deref() != Ok("1") { return; }
        let base = std::env::var("LEDGER_CLAUDE_BASE_URL").unwrap_or_else(|_| "http://127.0.0.1:8317".into());
        let key = crate::util::home().join(".config/cliproxyapi/client-key");
        let client = super::create_client(&base, &key).expect("client");
        let usage = super::probe(client.as_ref(), "claude-opus-5-5", crate::util::uuid()).expect("probe");
        eprintln!("probe usage: {}", usage.to_json());
    }
}
