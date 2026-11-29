//! The research pipeline against the original server: `tests/fixtures/research/*.json` holds a scenario run
//! through the TypeScript service (a Method 2 run, the Method 3 cut-over, a routine run, a fresh estimate with
//! reconciliation and median draws), with every model response keyed by the hash of its prompt and the store
//! after each step. Here the same steps run with the same responses, clock, IDs and broker; the store must match.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::broker::{Robinhood, Vault};
use super::research::Options;
use super::store::Store;
use super::{research, Investments};
use crate::json::{self, Value};
use crate::obj;

fn fixture(name: &str) -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/research").join(name);
    json::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The fake MCP endpoint: the four reads the fixture's broker answers.
fn broker_http(symbols: Vec<String>, now: Arc<Mutex<i64>>) -> super::broker::Http {
    Arc::new(move |_method, _url, _headers, body| {
        let request = json::parse(&String::from_utf8_lossy(body.unwrap_or(b""))).unwrap_or_default();
        let id = request.get("id").cloned();
        let method = request.str_or("method", "");
        let tool = |name: &str, props: &[&str]| { let mut p = crate::json::Map::new(); for k in props { p.insert(*k, obj! {"type" => "string"}); } obj! {"name" => name, "inputSchema" => obj! {"type" => "object", "properties" => Value::Object(p)}} };
        let result = match method {
            "initialize" => obj! {"protocolVersion" => "2025-06-18", "capabilities" => Value::obj()},
            "notifications/initialized" => return Ok((202, vec![], vec![])),
            "tools/list" => obj! {"tools" => Value::Array(vec![tool("get_accounts", &[]), tool("get_portfolio", &["account_number"]), tool("get_equity_positions", &["account_number", "cursor"]), tool("get_equity_quotes", &["symbols"])])},
            "tools/call" => {
                let params = request.get("params").cloned().unwrap_or_default();
                let args = params.get("arguments").cloned().unwrap_or_default();
                let data = match params.str_or("name", "") {
                    "get_accounts" => obj! {"accounts" => Value::Array(vec![obj! {"account_number" => "account", "agentic_allowed" => true}])},
                    "get_portfolio" => obj! {"currency" => "USD", "total_value" => "1000"},
                    "get_equity_positions" => obj! {"positions" => Value::Array(symbols.iter().map(|s| obj! {"symbol" => s.as_str(), "type" => "stock", "quantity" => 1}).collect())},
                    "get_equity_quotes" => {
                        let at = super::js::iso(*now.lock().unwrap());
                        obj! {"results" => Value::Array(args.get("symbols").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|s| obj! {"symbol" => s.clone(), "last_trade_price" => 40, "venue_last_trade_time" => at.as_str()}).collect())}
                    }
                    other => panic!("unexpected broker call {other}"),
                };
                obj! {"structuredContent" => data}
            }
            other => panic!("unexpected MCP method {other}"),
        };
        let reply = obj! {"jsonrpc" => "2.0", "id" => id.unwrap_or(Value::Null), "result" => result};
        Ok((200, vec![("content-type".into(), "application/json".into())], reply.to_json().into_bytes()))
    })
}

/// The store as the reference runner dumped it: state rows and the register tables.
fn dump(store: &Store) -> Value {
    let conn = store.conn();
    let mut state = crate::json::Map::new();
    let mut st = conn.prepare("SELECT key, value FROM state ORDER BY key").unwrap();
    for row in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).unwrap().flatten() { state.insert(row.0, row.1); }
    let table = |sql: &str| -> Value {
        let mut st = conn.prepare(sql).unwrap();
        let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
        let rows = st.query_map([], |r| {
            let mut m = crate::json::Map::new();
            for (i, n) in names.iter().enumerate() {
                let v = match r.get_ref(i)? {
                    rusqlite::types::ValueRef::Null => Value::Null,
                    rusqlite::types::ValueRef::Integer(x) => Value::from(x),
                    rusqlite::types::ValueRef::Real(x) => Value::from(x),
                    rusqlite::types::ValueRef::Text(t) => Value::from(String::from_utf8_lossy(t).into_owned()),
                    rusqlite::types::ValueRef::Blob(_) => Value::Null,
                };
                m.insert(n.clone(), v);
            }
            Ok(Value::Object(m))
        }).unwrap().flatten().collect();
        Value::Array(rows)
    };
    obj! {"state" => Value::Object(state), "documents" => table("SELECT * FROM documents ORDER BY id"),
        "dispositions" => table("SELECT * FROM dispositions ORDER BY documentId, symbol, runId"),
        "watchStarts" => table("SELECT * FROM watch_starts ORDER BY symbol, watchId"), "registerMeta" => table("SELECT * FROM register_meta ORDER BY key")}
}

/// Values the two implementations may legitimately differ in: the research CLI's version string, and which of a
/// cut-over's three concurrent draws for a company finished first (the chosen draw's attempt number).
fn normalize(text: &str) -> String {
    let cli = crate::regex::Regex::of(r#""cli":"[^"]*""#, "g");
    let draw = crate::regex::Regex::of(r#""attempt":\d+,"cutoffAt":"2026-11-28T15:00:00\.000Z""#, "g");
    draw.replace(&cli.replace(text, r#""cli":"<cli>""#), r#""attempt":"<draw>","cutoffAt":"2026-11-28T15:00:00.000Z""#)
}

fn first_difference(path: &str, a: &Value, b: &Value, out: &mut Vec<String>) {
    if out.len() > 12 { return; }
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            let xk: Vec<&String> = x.keys().collect();
            let yk: Vec<&String> = y.keys().collect();
            if xk != yk { out.push(format!("{path}: keys {:?} vs {:?}", xk, yk)); }
            for (k, v) in x.iter() { if let Some(w) = y.get(k) { first_difference(&format!("{path}.{k}"), v, w, out); } }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() { out.push(format!("{path}: length {} vs {}", x.len(), y.len())); }
            for (i, (v, w)) in x.iter().zip(y.iter()).enumerate() { first_difference(&format!("{path}[{i}]"), v, w, out); }
        }
        (Value::String(x), Value::String(y)) if x != y => {
            match (json::parse(x), json::parse(y)) {
                (Ok(p), Ok(q)) if (p.is_object() || p.as_array().is_some()) => first_difference(path, &p, &q, out),
                _ => out.push(format!("{path}: {:?} vs {:?}", x.chars().take(300).collect::<String>(), y.chars().take(300).collect::<String>())),
            }
        }
        _ => if a != b { out.push(format!("{path}: {} vs {}", a.to_json().chars().take(300).collect::<String>(), b.to_json().chars().take(300).collect::<String>())); },
    }
}

/// Keys written as each company finishes (quotes, a run's attempts) follow completion order, which depends on
/// the timing of concurrent reviews in either implementation; they are compared sorted.
fn sort_keys(v: &mut Value) { if let Some(m) = v.as_object_mut() { m.0.sort_by(|a, b| a.0.cmp(&b.0)); } }

fn completion_order_free(mut dump: Value) -> Value {
    let Some(state) = dump.get_mut("state").and_then(Value::as_object_mut) else { return dump };
    for (key, text) in state.0.iter_mut() {
        // Stored values are JSON text: normalize inside them.
        if let Some(t) = text.as_str() { *text = Value::from(normalize(t)); }
        let Some(mut v) = text.as_str().and_then(|t| json::parse(t).ok()) else { continue };
        if key == "quotes" || key == "reports" { sort_keys(&mut v); }
        else if key.starts_with("history:") { if let Some(a) = v.get_mut("attempts") { sort_keys(a); } }
        else { continue }
        *text = Value::from(v.to_json());
    }
    dump
}

/// The portfolio's read time is the wall clock in both implementations.
fn without_read_time(mut dump: Value) -> Value {
    if let Some(p) = dump.get("state").and_then(|s| s.get("portfolio")).and_then(Value::as_str).and_then(|t| json::parse(t).ok()) {
        let mut p = p;
        p.set("asOf", "<read time>");
        if let Some(s) = dump.get_mut("state") { s.set("portfolio", p.to_json()); }
    }
    dump
}

fn compare(step: &str, expected: &Value, actual: &Value) -> Vec<String> {
    let mut problems = Vec::new();
    let e = completion_order_free(without_read_time(json::parse(&normalize(&expected.to_json())).unwrap()));
    let a = completion_order_free(without_read_time(json::parse(&normalize(&actual.to_json())).unwrap()));
    let mut out = Vec::new();
    first_difference(step, &e, &a, &mut out);
    problems.extend(out);
    problems
}

/// The fake Claude proxy: replies recorded from the original, keyed by the exact request body.
struct FakeClaude { replies: Arc<Mutex<HashMap<String, Vec<Value>>>>, misses: Arc<Mutex<Vec<String>>>, arrivals: Arc<Mutex<u64>> }

impl super::claude::Transport for FakeClaude {
    fn send(&self, body: &Value, _headers: &[(String, String)], _timeout: i64, _stopped: &dyn Fn() -> bool) -> Result<Value, super::claude::RequestError> {
        let text = body.to_json();
        let h = crate::crypto::sha256_hex(text.as_bytes());
        *self.arrivals.lock().unwrap() += 1;
        let mut r = self.replies.lock().unwrap();
        let reply = match r.get_mut(&h) {
            Some(list) if list.len() > 1 => Some(list.remove(0)),
            Some(list) if list.len() == 1 => Some(list[0].clone()),
            _ => None,
        };
        match reply {
            Some(v) if v.get("error").is_some() => {
                let e = v.get("error").cloned().unwrap();
                Err(super::claude::RequestError { status: e.get("status").and_then(Value::as_f64).map(|s| s as u16), error_type: e.get("type").and_then(Value::as_str).map(str::to_string),
                    message: e.str_or("message", "").to_string(), retry_after: e.get("retryAfter").and_then(Value::as_str).map(str::to_string), unreachable: false, partial: None })
            }
            Some(v) => Ok(v.get("response").cloned().unwrap()),
            None => {
                let file = std::env::temp_dir().join(format!("ledger-claude-body-{h}.json"));
                let _ = std::fs::write(&file, &text);
                self.misses.lock().unwrap().push(format!("no Claude reply for request {h} (saved to {})", file.display()));
                Err(super::claude::RequestError { status: Some(500), message: "missing".into(), ..Default::default() })
            }
        }
    }
}

fn run_scenario(name: &str) -> Vec<String> {
    let fx = fixture(name);
    let symbols: Vec<String> = fx.get("symbols").and_then(Value::as_array).unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect();
    let store = Store::memory();
    for (k, v) in fx.get("initial").and_then(Value::as_object).unwrap().iter() {
        store.conn().execute("INSERT INTO state(key,value) VALUES(?,?)", rusqlite::params![k, v.as_str().unwrap()]).unwrap();
    }
    let clock = Arc::new(Mutex::new(0i64));
    let ids = Arc::new(Mutex::new(0u64));
    let coins = Arc::new(Mutex::new(0usize));
    let average = Arc::new(Mutex::new(5.0f64));
    let days: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let responses: Arc<Mutex<HashMap<String, Vec<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let misses: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let dir = std::env::temp_dir().join(format!("ledger-pipeline-test-{}", crate::util::uuid()));
    let vault = Vault::open(&dir.join("robinhood.enc"));
    vault.set("tokens", Some(obj! {"access_token" => "test"}));
    let broker = Robinhood::new(vault, broker_http(symbols.clone(), clock.clone()));
    let mut options = Options::with_research({
        let (responses, misses) = (responses.clone(), misses.clone());
        Arc::new(move |prompt: &str, _schema: &Value, _timeout: i64| {
            let h = crate::crypto::sha256_hex(prompt.as_bytes());
            let mut r = responses.lock().unwrap();
            let reply = match r.get_mut(&h) {
                Some(list) if list.len() > 1 => Some(list.remove(0)),
                Some(list) if list.len() == 1 => Some(list[0].clone()),
                _ => None,
            };
            match reply {
                Some(v) if v.get("error").is_some() => Err(super::model::InvestmentError::execution(v.str_or("error", ""), true)),
                Some(v) => Ok(v.get("response").cloned().unwrap()),
                None => {
                    let file = std::env::temp_dir().join(format!("ledger-prompt-{h}.txt"));
                    let _ = std::fs::write(&file, prompt);
                    misses.lock().unwrap().push(format!("no response for prompt {h} (saved to {})", file.display()));
                    Err(super::model::InvestmentError::execution("The research process exited before returning a usable report.", true))
                }
            }
        })
    });
    {
        let (days, average, clock) = (days.clone(), average.clone(), clock.clone());
        options.hooks.ten_year = Arc::new(move |_url| {
            let mut d = days.lock().unwrap();
            for day in ["2026-11-24".to_string(), super::js::iso(*clock.lock().unwrap())[..10].to_string()] { if !d.contains(&day) { d.push(day); } }
            let avg = super::js::num_text(*average.lock().unwrap());
            Ok(format!("observation_date,DGS10\n{}\n", d.iter().map(|day| format!("{day},{avg}")).collect::<Vec<_>>().join("\n")))
        });
        options.hooks.federal = Arc::new(|url| Ok(if url.ends_with("/agencies") { Value::Array(vec![]) } else { obj! {"results" => Value::Array(vec![])} }));
    }
    let claude_replies: Arc<Mutex<HashMap<String, Vec<Value>>>> = Arc::new(Mutex::new(HashMap::new()));
    let arrivals = Arc::new(Mutex::new(0u64));
    if matches!(fx.str_or("name", ""), "claude" | "faults") {
        let fake: Arc<dyn super::claude::Transport> = Arc::new(FakeClaude { replies: claude_replies.clone(), misses: misses.clone(), arrivals: arrivals.clone() });
        options.hooks.claude = Some(Arc::new(move || Ok(fake.clone())));
    }
    let coin_list = [true, false, false, true, false, true, true, false];
    let inv = {
        let (clock, ids, coins) = (clock.clone(), ids.clone(), coins.clone());
        Arc::new(Investments { store, broker, busy: Mutex::new(false), on_portfolio: None,
            now: Arc::new(move || *clock.lock().unwrap()),
            ids: Arc::new(move || { let mut n = ids.lock().unwrap(); *n += 1; format!("00000000-0000-4000-8000-{:012}", *n) }),
            coin: Arc::new(move || { let mut n = coins.lock().unwrap(); let v = coin_list[*n % coin_list.len()]; *n += 1; v }),
            open_browser: Arc::new(|_| Ok(())), research: options })
    };
    let first_at = fx.get("steps").and_then(|s| s.at(0)).and_then(|s| s.get("at")).and_then(Value::as_f64).unwrap() as i64;
    *clock.lock().unwrap() = first_at;
    inv.startup();
    let mut problems = compare("startup", fx.get("startup").unwrap(), &dump(&inv.store));
    for step in fx.get("steps").and_then(Value::as_array).unwrap() {
        let name = step.str_or("name", "");
        *clock.lock().unwrap() = step.get("at").and_then(Value::as_f64).unwrap() as i64;
        *ids.lock().unwrap() = step.get("uuidStart").and_then(Value::as_f64).unwrap() as u64;
        *coins.lock().unwrap() = step.get("coinStart").and_then(Value::as_f64).unwrap() as usize;
        *average.lock().unwrap() = step.get("average").and_then(Value::as_f64).unwrap();
        // The lane settings the original read at this step.
        unsafe { match step.get("kinds").and_then(Value::as_str) { Some(k) => std::env::set_var("LEDGER_RESEARCH_CLAUDE_KINDS", k), None => std::env::remove_var("LEDGER_RESEARCH_CLAUDE_KINDS") } }
        if let Some(set) = step.get("set").and_then(Value::as_object) { for (k, v) in set.iter() { inv.store.set(k, v); } }
        let mut table: HashMap<String, Vec<Value>> = HashMap::new();
        let mut claude: HashMap<String, Vec<Value>> = HashMap::new();
        for c in step.get("calls").and_then(Value::as_array).unwrap() {
            let target = if c.get("claude").is_some_and(Value::truthy) { &mut claude } else { &mut table };
            target.entry(c.str_or("hash", "").to_string()).or_default().push(c.clone());
        }
        *responses.lock().unwrap() = table;
        *claude_replies.lock().unwrap() = claude;
        *arrivals.lock().unwrap() = 0;
        let started = match step.str_or("action", "") { "cutover" => research::cutover(&inv, false), _ => inv.research_now() };
        if let Err(e) = started { problems.push(format!("{name}: could not start: {}", e.message)); continue; }
        for _ in 0..6000 { if !inv.is_busy() { break; } std::thread::sleep(std::time::Duration::from_millis(5)); }
        problems.extend(misses.lock().unwrap().drain(..).map(|m| format!("{name}: {m}")));
        problems.extend(compare(name, step.get("after").unwrap(), &dump(&inv.store)));
    }
    let _ = std::fs::remove_dir_all(&dir);
    problems
}

fn with_lane_env<T>(kinds: Option<&str>, work: impl FnOnce() -> T) -> T {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    unsafe {
        std::env::set_var("LEDGER_CODEX_BINARY", "/nonexistent/codex");
        for k in ["CLAUDE_CONCURRENCY", "CLAUDE_MODEL", "CLAUDE_EFFORT", "WINDOW_MINUTES", "ATTEMPT_MINUTES", "FALLBACK", "CONCURRENCY", "MODEL"] { std::env::remove_var(format!("LEDGER_RESEARCH_{k}")); }
        match kinds { Some(k) => std::env::set_var("LEDGER_RESEARCH_CLAUDE_KINDS", k), None => std::env::remove_var("LEDGER_RESEARCH_CLAUDE_KINDS") }
    }
    work()
}

#[test]
fn claude_scenario_matches_the_original_server() {
    let problems = with_lane_env(Some("all"), || run_scenario("scenario-claude.json"));
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

#[test]
fn failure_scenario_matches_the_original_server() {
    let problems = with_lane_env(None, || run_scenario("scenario-faults.json"));
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

#[test]
fn gpt_scenario_matches_the_original_server() {
    let problems = with_lane_env(None, || run_scenario("scenario-gpt.json"));
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}
