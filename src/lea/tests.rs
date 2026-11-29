//! Ported from server/tests/lea.test.ts, lea-reply.test.ts and attachments.test.ts.

use super::*;
use crate::db::Db;
use crate::http::{Request, Response};
use crate::server::{handler, Services};
use std::sync::Arc;
use std::time::Duration;

fn env(kind: &str, id: &str, data: Value, at: i64) -> Envelope { Envelope { kind: kind.into(), id: id.into(), data, updated_at: at, deleted: false, seq: None } }

fn seeded() -> Db {
    let db = Db::memory();
    db.upsert(&[
        env("category", "food", json::parse(r#"{"id":"food","name":"Food","symbol":"cart","color":1,"monthlyBudget":600,"growthPct":3,"archived":false,"sortOrder":0}"#).unwrap(), 1),
        env("settings", "settings", json::parse(r#"{"id":"settings","federalTaxPct":18,"stateTaxPct":0,"ficaPct":7.65,"inflationPct":3,"cashReserveTarget":20000,"projectionEndYear":2056,"retirementSpendMonthly":5000,"safeWithdrawalPct":4,"debtStrategy":"avalanche","extraDebtPayment":0}"#).unwrap(), 1),
    ], "t").unwrap();
    db
}

fn changes(upsert: Value, delete: Value) -> Changes {
    Changes { say: String::new(), upsert: upsert.as_array().cloned().unwrap_or_default(), delete: delete.as_array().cloned().unwrap_or_default() }
}

fn j(text: &str) -> Value { json::parse(text).unwrap() }

fn runner(f: impl Fn(RunInput) -> R<RunOutput> + Send + Sync + 'static) -> Runner { Arc::new(f) }

fn ok(thread: Option<&str>, reply: &str) -> R<RunOutput> { Ok(RunOutput { thread_id: thread.map(str::to_string), reply: reply.into() }) }

fn finished(lea: &Lea, id: &str) -> Value {
    for _ in 0..400 {
        let job = lea.get(id).unwrap();
        if job.str_or("status", "") != "running" { return job; }
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("LEA job did not finish");
}

pub fn services(db: Db, lea: Arc<Lea>) -> Arc<Services> {
    Arc::new(Services {
        db, lea, speech: Arc::new(|_a: &[u8], _v: &[String]| Ok(String::new())), plaid: None, suggester: None, investments: None,
        web_root: None, trust_local: false, data_dir: std::env::temp_dir().join(format!("ledger-test-{}", util::uuid())), log_requests: false,
    })
}

pub fn request(h: &crate::http::Handler, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> (u16, Value) {
    let (path, query) = path.split_once('?').map(|(p, q)| (p.to_string(), crate::http::parse_query(q))).unwrap_or((path.to_string(), Vec::new()));
    let req = Request {
        method: method.into(), path, query, headers: headers.iter().map(|(k, v)| (k.to_lowercase(), v.to_string())).collect(),
        body: body.to_vec(), remote: "127.0.0.1:1".parse().unwrap(), too_large: false,
    };
    let res: Response = h(req);
    (res.status, json::parse(&String::from_utf8_lossy(&res.body)).unwrap_or(Value::Null))
}

#[test]
fn parses_the_lea_block() {
    let c = parse_reply("Added it.\n```lea\n{\"say\":\"Added $12 lunch.\",\"upsert\":[{\"type\":\"transaction\",\"data\":{\"date\":\"2026-11-05\",\"amount\":12,\"payee\":\"Lunch\",\"categoryId\":\"food\"}}]}\n```").unwrap();
    assert_eq!(c.say, "Added $12 lunch.");
    assert_eq!(c.upsert.len(), 1);
    assert!(parse_reply("no json here").is_err());
}

#[test]
fn creates_records_with_defaults_and_patches_existing_ones() {
    let db = seeded();
    let (n, _) = apply_changes(&db, &changes(j(r#"[
        {"type":"transaction","data":{"date":"2026-11-05","amount":12.5,"payee":"Lunch","categoryId":"food"}},
        {"type":"category","id":"food","data":{"overrides":{"2026-12":900}}},
        {"type":"settings","data":{"retirementYear":2050}}]"#), j("[]")), 1000).unwrap();
    assert_eq!(n, 3);
    let recs = db.all();
    let mut tx = recs.iter().find(|e| e.kind == "transaction").unwrap().data.clone();
    tx.set("id", "x");
    let mut want = j(r#"{"date":"2026-11-05","amount":12.5,"kind":"expense","payee":"Lunch","categoryId":"food","note":"","id":"x"}"#);
    let sort = |v: &mut Value| if let Some(m) = v.as_object_mut() { m.0.sort_by(|a, b| a.0.cmp(&b.0)); };
    sort(&mut tx);
    sort(&mut want);
    assert_eq!(tx, want);
    let food = recs.iter().find(|e| e.id == "food").unwrap();
    assert_eq!(food.data.get("monthlyBudget").unwrap().as_f64(), Some(600.0));
    assert_eq!(food.data.get("overrides").unwrap().to_json(), r#"{"2026-12":900}"#);
    assert_eq!(recs.iter().find(|e| e.id == "settings").unwrap().data.get("retirementYear").unwrap().as_f64(), Some(2050.0));
    apply_changes(&db, &changes(j(r#"[{"type":"category","id":"food","data":{"overrides":{"2026-12":null}}}]"#), j("[]")), 2000).unwrap();
    assert!(db.all().iter().find(|e| e.id == "food").unwrap().data.get("overrides").is_none());
}

#[test]
fn rejects_bad_changes_without_applying_any() {
    let db = seeded();
    for bad in [
        r#"{"type":"transaction","data":{"amount":5}}"#,
        r#"{"type":"transaction","data":{"date":"2026-13-40","amount":5}}"#,
        r#"{"type":"category","id":"nope","data":{"monthlyBudget":5}}"#,
        r#"{"type":"category","id":"food","data":{"monthlyBudgett":5}}"#,
        r#"{"type":"category","id":"food","data":{"overrides":{"next year":5}}}"#,
        r#"{"type":"wizard","data":{}}"#,
    ] {
        let list = Value::Array(vec![j(r#"{"type":"transaction","data":{"date":"2026-11-05","amount":1}}"#), j(bad)]);
        assert!(apply_changes(&db, &changes(list, j("[]")), 1).is_err(), "{bad}");
    }
    assert_eq!(db.all().iter().filter(|e| e.kind == "transaction").count(), 0);
    assert!(build_record("goal", "g", None, &j(r#"{"name":"Trip","target":100,"symbol":"not.a.symbol"}"#)).is_err());
}

#[test]
fn deletes_are_tombstones() {
    let db = seeded();
    apply_changes(&db, &changes(j("[]"), j(r#"[{"type":"category","id":"food"}]"#)), util::now_ms()).unwrap();
    assert!(!db.all().iter().any(|e| e.id == "food"));
}

#[test]
fn prompt_carries_request_rules_and_data() {
    let p = build_prompt("I spent 40 on groceries", "Spending", &seeded(), "2026-11-05");
    assert!(p.contains("I spent 40 on groceries"));
    assert!(p.contains("\"food\""));
    assert!(p.contains("```lea"));
}

#[test]
fn api_runs_a_request_end_to_end_with_a_stub_model() {
    let db = seeded();
    let lea = Lea::new(db.clone(), runner(|_| ok(Some("t1"), "```lea\n{\"say\":\"Logged $40 groceries.\",\"upsert\":[{\"type\":\"transaction\",\"data\":{\"date\":\"2026-11-05\",\"amount\":40,\"payee\":\"Groceries\",\"categoryId\":\"food\"}}],\"delete\":[]}\n```")), None);
    let h = handler(services(db.clone(), lea.clone()));
    let token = format!("Bearer {}", db.access_token());
    let auth = [("Authorization", token.as_str()), ("Content-Type", "application/json")];
    let (status, job) = request(&h, "POST", "/api/lea", &auth, br#"{"text":"I spent 40 on groceries","context":"Spending"}"#);
    assert_eq!(status, 202);
    let id = job.str_or("id", "").to_string();
    finished(&lea, &id);
    let (_, job) = request(&h, "GET", &format!("/api/lea/{id}"), &auth, b"");
    assert_eq!(job.str_or("status", ""), "done");
    assert_eq!(job.str_or("say", ""), "Logged $40 groceries.");
    assert_eq!(job.get("applied").unwrap().as_f64(), Some(1.0));
    assert_eq!(db.all().iter().filter(|e| e.kind == "transaction").count(), 1);
}

#[test]
fn audio_requests_are_transcribed_then_run_like_text() {
    assert_eq!(crate::transcribe::clean_transcript("[00:00.000 --> 00:02.000]  I spent 40\n on groceries  \n"), "I spent 40 on groceries");
    assert_eq!(crate::transcribe::clean_transcript(" Thank you.\n"), "");
    let db = seeded();
    let lea = Lea::new(db.clone(), runner(|input| ok(None, if input.message.contains("I spent 40 on groceries") { "```lea\n{\"say\":\"ok\",\"upsert\":[],\"delete\":[]}\n```" } else { "nope" })), None);
    let heard = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let heard2 = heard.clone();
    let mut s = Arc::try_unwrap(services(db.clone(), lea)).ok().unwrap();
    s.speech = Arc::new(move |audio: &[u8], vocab: &[String]| { *heard2.lock().unwrap() = vocab.to_vec(); Ok(if audio.is_empty() { String::new() } else { "I spent 40 on groceries".into() }) });
    let h = handler(Arc::new(s));
    let token = format!("Bearer {}", db.access_token());
    let (status, _) = request(&h, "POST", "/api/lea/audio", &[("Authorization", &token), ("Content-Type", "audio/mp4")], &[0u8; 10]);
    assert_eq!(status, 422);
    let (status, job) = request(&h, "POST", "/api/lea/audio?context=Spending", &[("Authorization", &token), ("Content-Type", "audio/mp4")], &[0u8; 5000]);
    assert_eq!(status, 202);
    assert_eq!(job.str_or("text", ""), "I spent 40 on groceries");
    assert!(heard.lock().unwrap().iter().any(|v| v == "Food"));
}

#[test]
fn the_tool_works_only_while_a_request_runs_only_from_this_computer() {
    let db = seeded();
    let slot: Arc<std::sync::Mutex<Option<crate::http::Handler>>> = Arc::new(std::sync::Mutex::new(None));
    let first_key = Arc::new(std::sync::Mutex::new(String::new()));
    let (slot2, fk) = (slot.clone(), first_key.clone());
    let lea = Lea::new(db.clone(), runner(move |input| {
        let key = input.message.split("--key ").nth(1).unwrap().split_whitespace().next().unwrap().to_string();
        let mut f = fk.lock().unwrap();
        if f.is_empty() { *f = key.clone(); }
        let first = f.clone();
        drop(f);
        let h = slot2.lock().unwrap().clone().unwrap();
        let call = |path: &str, key: &str, body: &[u8], method: &str| request(&h, method, &format!("/api/lea/tool/{path}"), &[("Content-Type", "application/json"), ("X-Lea-Key", key)], body);
        assert_eq!(call("apply", "wrong", b"{}", "POST").0, 400);
        let (_, bad) = call("apply", &key, br#"{"upsert":[{"type":"transaction","data":{"amount":5}}]}"#, "POST");
        assert!(bad.str_or("error", "").contains("date"));
        let (status, out) = call("apply", &first, r#"{"upsert":[{"type":"transaction","data":{"date":"2026-11-05","amount":42.5,"payee":"Trader Joe's","categoryId":"food"}}]}"#.as_bytes(), "POST");
        assert_eq!(status, 200, "{}", out.to_json());
        assert_eq!(out.get("applied").unwrap().as_f64(), Some(1.0));
        let (_, shown) = call("show?type=transaction", &key, b"", "GET");
        assert!(shown.as_array().unwrap().iter().any(|t| t.str_or("payee", "") == "Trader Joe's"));
        ok(Some("thread-x"), "Logged it.")
    }), Some("node lea-tool.ts".into()));
    let h = handler(services(db.clone(), lea.clone()));
    *slot.lock().unwrap() = Some(h.clone());
    let first = finished(&lea, lea.submit("I spent 42.50 at Trader Joe's", "Spending", vec![]).str_or("id", ""));
    assert_eq!(first.str_or("status", ""), "done", "{}", first.to_json());
    assert_eq!(first.get("applied").unwrap().as_f64(), Some(1.0));
    assert_eq!(first.str_or("say", ""), "Logged it.");
    let second = finished(&lea, lea.submit("same again", "Spending", vec![]).str_or("id", ""));
    assert_eq!(second.str_or("status", ""), "done");
    assert_eq!(second.get("applied").unwrap().as_f64(), Some(1.0));
    let key = first_key.lock().unwrap().clone();
    let (status, _) = request(&h, "GET", "/api/lea/tool/show?type=transaction", &[("X-Lea-Key", &key)], b"");
    assert_eq!(status, 400);
    // Not from another computer.
    let req = Request { method: "GET".into(), path: "/api/lea/tool/show".into(), query: vec![("type".into(), "transaction".into())], headers: vec![("x-lea-key".into(), key)], body: vec![], remote: "192.0.2.5:9".parse().unwrap(), too_large: false };
    assert_eq!(h(req).status, 403);
}

type Calls = Arc<std::sync::Mutex<Vec<(Option<String>, String)>>>;

#[test]
fn requests_continue_one_thread_with_only_what_changed() {
    let db = seeded();
    let calls: Calls = Arc::default();
    let c2 = calls.clone();
    let lea = Lea::new(db.clone(), runner(move |i| { c2.lock().unwrap().push((i.thread_id.clone(), i.message.clone())); ok(Some(i.thread_id.as_deref().unwrap_or("thread-1")), "Done.") }), Some("node lea-tool.ts".into()));
    finished(&lea, lea.submit("first", "Today", vec![]).str_or("id", ""));
    {
        let c = calls.lock().unwrap();
        assert_eq!(c[0].0, None);
        for want in ["ongoing conversation", "Schema", "allowed to read and edit the app's source files", "Do not edit the database or stored data files directly",
            "build\n  it with `cargo build --release`", "Financial-record-only changes need no build"] {
            assert!(c[0].1.contains(want), "missing {want}");
        }
        assert!(c[0].1.contains(&app_root()));
    }
    db.upsert(&[env("category", "fun", j(r#"{"id":"fun","name":"Fun","symbol":"popcorn","color":2,"monthlyBudget":100,"growthPct":3,"archived":false,"sortOrder":1}"#), 5)], "phone").unwrap();
    finished(&lea, lea.submit("make fun 150", "Budget", vec![]).str_or("id", ""));
    {
        let c = calls.lock().unwrap();
        assert_eq!(c[1].0.as_deref(), Some("thread-1"));
        assert!(!c[1].1.contains("Schema"));
        assert!(c[1].1.contains("\"name\":\"Fun\""));
        assert!(c[1].1.contains("make fun 150"));
    }
    assert_eq!(lea.thread().get("turns").unwrap().as_f64(), Some(2.0));
    finished(&lea, lea.submit("third", "Budget", vec![]).str_or("id", ""));
    assert!(calls.lock().unwrap()[2].1.contains("changed since the last request (by you or in the app): none"));
    let before = lea.thread();
    let c3 = calls.clone();
    let broken = Lea::new(db.clone(), runner(move |i| { c3.lock().unwrap().push((i.thread_id.clone(), i.message.clone())); Err(LeaError("thread gone".into())) }), Some("node lea-tool.ts".into()));
    let job = finished(&broken, broken.submit("again", "Today", vec![]).str_or("id", ""));
    assert_eq!(job.str_or("status", ""), "failed");
    assert!(job.str_or("error", "").contains("thread gone"));
    assert_eq!(calls.lock().unwrap().len(), 4);
    assert_eq!(calls.lock().unwrap()[3].0.as_deref(), Some("thread-1"));
    assert_eq!(broken.thread(), before);
}

#[test]
fn turn_counts_and_restarts_never_rotate_the_conversation() {
    let db = seeded();
    let calls: Calls = Arc::default();
    let make = |calls: Calls| runner(move |i| { calls.lock().unwrap().push((i.thread_id.clone(), i.message.clone())); ok(Some(i.thread_id.as_deref().unwrap_or("original")), "ok") });
    let lea = Lea::new(db.clone(), make(calls.clone()), Some("cmd".into()));
    finished(&lea, lea.submit("first", "Today", vec![]).str_or("id", ""));
    let original = lea.thread();
    for turns in [40.0, 4000.0] {
        let mut t = original.clone();
        t.set("turns", turns);
        db.kv_set("lea.thread", &t.to_json());
        let lea = Lea::new(db.clone(), make(calls.clone()), Some("cmd".into()));
        let job = finished(&lea, lea.submit("continue", "Today", vec![]).str_or("id", ""));
        assert_eq!(job.str_or("status", ""), "done");
        assert_eq!(job.get("threadId"), original.get("id"));
        assert_eq!(lea.thread().get("turns").unwrap().as_f64(), Some(turns + 1.0));
        assert_eq!(lea.thread().get("key"), original.get("key"));
    }
    let c = calls.lock().unwrap();
    assert_eq!(c.iter().filter(|x| x.0.is_none()).count(), 1);
    assert!(c[1..].iter().all(|x| x.0.as_deref() == original.get("id").and_then(Value::as_str)));
}

#[test]
fn send_errors_preserve_the_conversation_for_a_retry() {
    for (message, offline) in [("cache expired", false), ("context evicted", false), ("thread not found", false), ("request timed out", false), ("T3 offline", true)] {
        let db = seeded();
        let calls: Calls = Arc::default();
        let c2 = calls.clone();
        let lea = Lea::new(db.clone(), runner(move |i| {
            let n = { let mut c = c2.lock().unwrap(); c.push((i.thread_id.clone(), i.message.clone())); c.len() };
            if n == 2 { let _ = offline; return Err(LeaError(message.into())); }
            ok(Some(i.thread_id.as_deref().unwrap_or("original")), "ok")
        }), Some("cmd".into()));
        finished(&lea, lea.submit("first", "Today", vec![]).str_or("id", ""));
        let before = db.kv_get("lea.thread");
        let failed = finished(&lea, lea.submit("second", "Today", vec![]).str_or("id", ""));
        assert_eq!(failed.str_or("status", ""), "failed");
        assert_eq!(failed.str_or("error", ""), message);
        assert_eq!(db.kv_get("lea.thread"), before);
        let retried = finished(&lea, lea.submit("second", "Today", vec![]).str_or("id", ""));
        assert_eq!(retried.str_or("status", ""), "done");
        assert_eq!(retried.str_or("threadId", ""), "original");
        assert_eq!(calls.lock().unwrap()[2].0.as_deref(), Some("original"));
        assert_eq!(lea.thread().get("turns").unwrap().as_f64(), Some(2.0));
        assert!(!lea.busy());
    }
}

#[test]
fn a_failed_continuation_never_replays_applied_changes() {
    let db = seeded();
    let calls: Calls = Arc::default();
    let slot: Arc<std::sync::Mutex<Option<Arc<Lea>>>> = Arc::default();
    let (c2, s2) = (calls.clone(), slot.clone());
    let lea = Lea::new(db.clone(), runner(move |i| {
        let n = { let mut c = c2.lock().unwrap(); c.push((i.thread_id.clone(), i.message.clone())); c.len() };
        if n == 2 {
            let key = i.message.split("--key ").nth(1).unwrap().split_whitespace().next().unwrap().to_string();
            s2.lock().unwrap().clone().unwrap().apply(&key, &j(r#"{"upsert":[{"type":"transaction","data":{"date":"2026-11-09","amount":40,"payee":"Lunch","categoryId":"food"}}]}"#)).unwrap();
            return Err(LeaError("reply timed out after applying".into()));
        }
        ok(Some(i.thread_id.as_deref().unwrap_or("original")), "ok")
    }), Some("cmd".into()));
    *slot.lock().unwrap() = Some(lea.clone());
    finished(&lea, lea.submit("first", "Today", vec![]).str_or("id", ""));
    let before = db.kv_get("lea.thread");
    let failed = finished(&lea, lea.submit("Log lunch", "Today", vec![]).str_or("id", ""));
    assert_eq!(failed.str_or("status", ""), "failed");
    assert_eq!(failed.get("applied").unwrap().as_f64(), Some(1.0));
    assert_eq!(db.kv_get("lea.thread"), before);
    assert_eq!(db.all().iter().filter(|r| r.kind == "transaction").count(), 1);
    finished(&lea, lea.submit("Check the lunch that was already logged", "Today", vec![]).str_or("id", ""));
    let c = calls.lock().unwrap();
    assert_eq!(c[2].0.as_deref(), Some("original"));
    assert!(c[2].1.contains("\"payee\":\"Lunch\""));
    assert_eq!(db.all().iter().filter(|r| r.kind == "transaction").count(), 1);
}

#[test]
fn only_new_conversation_replaces_the_conversation() {
    let db = seeded();
    let calls: Calls = Arc::default();
    let starts = Arc::new(std::sync::Mutex::new(0));
    let (c2, s2) = (calls.clone(), starts.clone());
    let lea = Lea::new(db.clone(), runner(move |i| {
        c2.lock().unwrap().push((i.thread_id.clone(), String::new()));
        let id = match &i.thread_id { Some(t) => t.clone(), None => { let mut s = s2.lock().unwrap(); *s += 1; format!("conversation-{}", *s) } };
        ok(Some(&id), "ok")
    }), Some("cmd".into()));
    finished(&lea, lea.submit("first", "Today", vec![]).str_or("id", ""));
    let key = lea.thread().get("key").cloned();
    lea.reset_thread();
    assert_eq!(lea.thread(), Value::Null);
    finished(&lea, lea.submit("new conversation", "Today", vec![]).str_or("id", ""));
    assert_eq!(lea.thread().str_or("id", ""), "conversation-2");
    assert_ne!(lea.thread().get("key").cloned(), key);
    finished(&lea, lea.submit("continue new conversation", "Today", vec![]).str_or("id", ""));
    let ids: Vec<Option<String>> = calls.lock().unwrap().iter().map(|c| c.0.clone()).collect();
    assert_eq!(ids, vec![None, None, Some("conversation-2".to_string())]);
    assert_eq!(lea.recent(20).iter().filter(|j| j.str_or("kind", "") == "reset").count(), 1);
}

#[test]
fn an_unexpected_conversation_id_cannot_replace_the_existing_one() {
    let db = seeded();
    let lea = Lea::new(db.clone(), runner(|i| ok(Some(if i.thread_id.is_some() { "unexpected" } else { "original" }), "ok")), Some("cmd".into()));
    finished(&lea, lea.submit("first", "Today", vec![]).str_or("id", ""));
    let before = db.kv_get("lea.thread");
    let job = finished(&lea, lea.submit("continue", "Today", vec![]).str_or("id", ""));
    assert_eq!(job.str_or("status", ""), "failed");
    assert!(job.str_or("error", "").contains("existing conversation was kept"));
    assert_eq!(db.kv_get("lea.thread"), before);
}

#[test]
fn a_life_event_carries_a_purchase_and_running_costs() {
    let db = Db::memory();
    let purchase = j(r#"{"kind":"home","price":450000,"ratePct":6.5,"termYears":15,"categoryId":"housing","appreciationPct":2,"sellsPrevious":false}"#);
    let costs = j(r#"[{"name":"Utilities","categoryId":"utilities","monthly":400,"years":0},{"name":"College","monthly":3000,"years":4,"afterYears":18}]"#);
    let mut data = obj! {"name" => "First home", "year" => 2031, "amount" => 90000};
    data.set("purchase", purchase.clone());
    data.set("costs", costs.clone());
    apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "lifeEvent", "data" => data}]), j("[]")), 1).unwrap();
    let event = db.all().into_iter().find(|e| e.kind == "lifeEvent").unwrap();
    assert_eq!(event.data.get("purchase"), Some(&purchase));
    assert_eq!(event.data.get("costs"), Some(&costs));
    let bad = |patch: Value, why: &str| {
        let e = apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "lifeEvent", "id" => event.id.as_str(), "data" => patch}]), j("[]")), 2).err().unwrap();
        assert!(e.0.contains(why), "{} lacks {why}", e.0);
    };
    let with = |k: &str, v: Value| { let mut p = purchase.clone(); p.set(k, v); obj! {"purchase" => p} };
    bad(with("kind", "boat".into()), "home, car, other");
    bad(with("termYears", 80.into()), "termYears");
    bad(with("upkeepPct", 1.into()), "no field \"upkeepPct\"");
    bad(obj! {"costs" => j(r#"[{"name":"Tax","monthly":-5,"years":0}]"#)}, "monthly");
    apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "lifeEvent", "id" => event.id.as_str(), "data" => j(r#"{"purchase":null,"costs":null}"#)}]), j("[]")), 3).unwrap();
    let plain = db.all().into_iter().find(|e| e.kind == "lifeEvent").unwrap().data;
    assert!(plain.get("purchase").is_none() && plain.get("costs").is_none());
}

#[test]
fn an_account_can_be_held_back_until_a_year() {
    let db = Db::memory();
    apply_changes(&db, &changes(j(r#"[{"type":"account","data":{"name":"401k","kind":"retirement","availableFromYear":2065}}]"#), j("[]")), 1).unwrap();
    let account = db.all().into_iter().find(|e| e.kind == "account").unwrap();
    assert_eq!(account.data.get("availableFromYear").unwrap().as_f64(), Some(2065.0));
    let e = apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "account", "id" => account.id.as_str(), "data" => obj! {"availableFromYear" => 65}}]), j("[]")), 2).err().unwrap();
    assert!(e.0.contains("calendar year"));
    apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "account", "id" => account.id.as_str(), "data" => j(r#"{"availableFromYear":null}"#)}]), j("[]")), 3).unwrap();
    assert!(db.all().into_iter().find(|e| e.kind == "account").unwrap().data.get("availableFromYear").is_none());
}

#[test]
fn a_scenario_takes_a_return_for_each_account_type() {
    let db = Db::memory();
    apply_changes(&db, &changes(j(r#"[{"type":"scenario","data":{"name":"Split","returns":{"brokerage":7,"retirement":5}}}]"#), j("[]")), 1).unwrap();
    let sc = db.all().into_iter().find(|e| e.kind == "scenario").unwrap();
    assert_eq!(sc.data.get("returns").unwrap().to_json(), r#"{"brokerage":7,"retirement":5}"#);
    apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "id" => sc.id.as_str(), "data" => j(r#"{"returns":{"hsa":4.5,"brokerage":null}}"#)}]), j("[]")), 2).unwrap();
    assert_eq!(db.all().into_iter().find(|e| e.kind == "scenario").unwrap().data.get("returns").unwrap().to_json(), r#"{"retirement":5,"hsa":4.5}"#);
    let e = apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "id" => sc.id.as_str(), "data" => j(r#"{"returns":{"stocks":7}}"#)}]), j("[]")), 3).err().unwrap();
    assert!(e.0.contains("must be one of"));
    let e = apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "id" => sc.id.as_str(), "data" => j(r#"{"returns":{"hsa":400}}"#)}]), j("[]")), 4).err().unwrap();
    assert!(e.0.contains("percent a year"));
}

#[test]
fn scenario_setups_are_validated_record_by_record() {
    let db = seeded();
    let plan = j(r#"{"incomes":[{"id":"pay","name":"Pay","annual":150000,"startYear":2026}],"categories":[{"id":"food","name":"Food","monthlyBudget":800}],"accounts":[],"lifeEvents":[{"id":"move","name":"Move","year":2027,"amount":20000}],"settings":{"projectionEndYear":2056,"retirementYear":2050}}"#);
    apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "data" => obj! {"name" => "Austin", "plan" => plan}}]), j("[]")), 1).unwrap();
    let sc = db.all().into_iter().find(|e| e.kind == "scenario").unwrap();
    let p = sc.data.get("plan").unwrap();
    assert_eq!(p.get("incomes").unwrap().at(0).unwrap().get("growthPct").unwrap().as_f64(), Some(3.0));
    assert_eq!(p.get("categories").unwrap().at(0).unwrap().str_or("symbol", ""), "tag");
    assert_eq!(p.get("settings").unwrap().str_or("id", ""), "settings");
    assert_eq!(p.get("settings").unwrap().get("retirementYear").unwrap().as_f64(), Some(2050.0));
    let try_plan = |plan: &str| apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "id" => sc.id.as_str(), "data" => obj! {"plan" => j(plan)}}]), j("[]")), 2);
    assert!(try_plan(r#"{"incomes":[{"name":"x","annual":1,"startYear":2026}]}"#).err().unwrap().0.contains("needs an id"));
    assert!(try_plan(r#"{"cars":[]}"#).err().unwrap().0.contains("no field \"cars\""));
    assert!(try_plan(r#"{"categories":[{"id":"c","name":"C","monthlyBudget":-5}]}"#).is_err());
    apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "id" => sc.id.as_str(), "data" => j(r#"{"plan":null}"#)}]), j("[]")), 3).unwrap();
    assert!(db.all().into_iter().find(|e| e.kind == "scenario").unwrap().data.get("plan").is_none());
}

#[test]
fn rsu_grants_validate_their_schedule() {
    let db = seeded();
    apply_changes(&db, &changes(j(r#"[{"type":"income","data":{"name":"RSUs","annual":0,"startYear":2027,"kind":"rsu","grant":200000,"vesting":[5,15,40,40],"growthPct":8}}]"#), j("[]")), 1).unwrap();
    let rsu = db.all().into_iter().find(|e| e.kind == "income").unwrap();
    assert_eq!(rsu.data.get("vesting").unwrap().to_json(), "[5,15,40,40]");
    let try_patch = |patch: &str| apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "income", "id" => rsu.id.as_str(), "data" => j(patch)}]), j("[]")), 2).err().unwrap().0;
    assert!(try_patch(r#"{"vesting":[150]}"#).contains("percents"));
    assert!(try_patch(r#"{"vestMonths":[13]}"#).contains("months"));
    assert!(try_patch(r#"{"kind":"options"}"#).contains("one of"));
}

#[test]
fn scenario_incomes_accept_salary_based_bonuses_and_grants() {
    let db = seeded();
    let save = |incomes: Value| apply_changes(&db, &changes(Value::Array(vec![obj! {"type" => "scenario", "data" => obj! {"name" => "Salary-based compensation", "plan" => obj! {"incomes" => incomes}}}]), j("[]")), util::now_ms());
    let salary = j(r#"{"id":"pay","name":"Pay","annual":300000,"startYear":2026,"bonusPct":12,"bonusStartYear":2028}"#);
    let grant = j(r#"{"id":"rsu","name":"RSUs","annual":0,"startYear":2028,"kind":"rsu","grantPct":20,"grantSalaryId":"pay","vesting":[25,25,25,25]}"#);
    save(Value::Array(vec![salary.clone(), grant.clone()])).unwrap();
    let incomes = db.all().into_iter().find(|e| e.kind == "scenario").unwrap().data.get("plan").unwrap().get("incomes").unwrap().clone();
    assert_eq!(incomes.at(0).unwrap().get("bonusPct").unwrap().as_f64(), Some(12.0));
    assert_eq!(incomes.at(1).unwrap().str_or("grantSalaryId", ""), "pay");
    let mut negative = salary.clone();
    negative.set("bonusPct", -5);
    assert!(save(Value::Array(vec![negative, grant.clone()])).err().unwrap().0.contains("non-negative"));
    let mut unlinked = grant.clone();
    unlinked.set("grantSalaryId", "");
    assert!(save(Value::Array(vec![salary, unlinked])).err().unwrap().0.contains("separate salary"));
}

#[test]
fn rule_updates_reach_the_running_conversation() {
    let db = seeded();
    let calls: Calls = Arc::default();
    let c2 = calls.clone();
    let lea = Lea::new(db.clone(), runner(move |i| { c2.lock().unwrap().push((i.thread_id.clone(), i.message.clone())); ok(Some(i.thread_id.as_deref().unwrap_or("thread-1")), "ok") }), Some("node lea-tool.ts".into()));
    finished(&lea, lea.submit("one", "x", vec![]).str_or("id", ""));
    finished(&lea, lea.submit("two", "x", vec![]).str_or("id", ""));
    assert!(!calls.lock().unwrap()[1].1.contains("app was updated"));
    let mut before = json::parse(&db.kv_get("lea.thread").unwrap()).unwrap();
    let key = before.get("key").cloned();
    let turns = before.get("turns").and_then(Value::as_f64).unwrap();
    before.set("rules", "old");
    db.kv_set("lea.thread", &before.to_json());
    let records = db.all().len();
    let job = finished(&lea, lea.submit("Change the app to show a larger net-worth chart", "Today", vec![]).str_or("id", ""));
    assert_eq!(job.str_or("status", ""), "done");
    assert_eq!(job.get("applied").unwrap().as_f64(), Some(0.0));
    assert_eq!(db.all().len(), records);
    {
        let c = calls.lock().unwrap();
        assert_eq!(c[2].0.as_deref(), Some("thread-1"));
        for want in ["app was updated", "execution instructions, rules and schema replace the earlier ones", "allowed to read and edit the app's source files", "replaces any earlier instruction", "`cargo build --release`", "Change the app to show a larger net-worth chart"] {
            assert!(c[2].1.contains(want), "missing {want}");
        }
    }
    assert_eq!(lea.thread().get("key").cloned(), key);
    assert_eq!(lea.thread().get("turns").unwrap().as_f64(), Some(turns + 1.0));
    finished(&lea, lea.submit("four", "x", vec![]).str_or("id", ""));
    assert!(!calls.lock().unwrap()[3].1.contains("app was updated"));
    assert!(!lea.busy());
}

#[test]
fn messages_stay_under_the_limit_with_thousands_of_transactions() {
    let db = seeded();
    let base = util::parse_iso("2026-11-06").unwrap();
    let txs: Vec<Envelope> = (0..6000).map(|i| {
        let date = util::iso(base - (i % 700) as i64 * 86_400_000)[..10].to_string();
        let id = format!("plaid-{i}");
        env("transaction", &id, obj! {"id" => id.as_str(), "date" => date, "amount" => 12.5, "kind" => "expense", "payee" => format!("Merchant {}", i % 300), "note" => "", "source" => "plaid",
            "account" => "Northwind Bank TOTAL CHECKING ••0001", "plaidName" => format!("MERCHANT {i} ANYTOWN US 1234567890"), "plaidCategory" => "FOOD_AND_DRINK_FAST_FOOD", "reviewed" => true,
            "categoryId" => "food", "suggestedBy" => "memory", "confidence" => 0.99}, 10 + i as i64)
    }).collect();
    db.upsert(&txs, "plaid").unwrap();
    let r = RequestInfo { text: "how much on food", context: "Today", today: "2026-11-06", command: "lea-tool", key: "k" };
    let start = start_message(&db, &r);
    assert!(start.encode_utf16().count() <= MESSAGE_LIMIT, "start message {}", start.len());
    assert!(start.contains("older transactions"));
    assert!(!start.contains("ANYTOWN US 1234567890"));
    let many = changes_text(&db.all(), 40_000);
    assert!(many.len() < 45_000 && many.contains("6002 records changed"), "{}", &many[..120]);
    assert_eq!(show_records(&db, "transaction", &ShowQuery { search: Some("MERCHANT".into()), limit: Some(5.0), ..Default::default() }).len(), 5);
    assert_eq!(show_records(&db, "transaction", &ShowQuery { since: Some("2026-11-01".into()), ..Default::default() }).len(), 6000usize.div_ceil(700) * 6);
}

#[test]
fn the_chat_history_survives_a_restart_with_markers() {
    let db = seeded();
    let lea = Lea::new(db.clone(), runner(|_| ok(Some("t1"), "```lea\n{\"say\":\"Done it.\",\"upsert\":[],\"delete\":[]}\n```")), None);
    finished(&lea, lea.submit("Set food to 400", "Budget", vec![]).str_or("id", ""));
    lea.reset_thread();
    // Still running when the server "restarts".
    let blocked = Lea::new(db.clone(), runner(|_| { std::thread::sleep(Duration::from_secs(3600)); ok(None, "") }), None);
    let stuck = blocked.submit("Never finishes", "Today", vec![]);
    let after = Lea::new(db.clone(), runner(|_| ok(None, "")), None);
    let history = after.recent(10);
    let labels: Vec<String> = history.iter().map(|j| j.get("kind").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| j.str_or("text", "").to_string())).collect();
    assert_eq!(labels, vec!["Never finishes", "reset", "Set food to 400"]);
    assert_eq!(history[2].str_or("say", ""), "Done it.");
    assert_eq!(history[0].get("id"), stuck.get("id"));
    assert_eq!(history[0].str_or("status", ""), "failed");
}

// lea-reply.test.ts

#[test]
fn reply_text_cases() {
    assert_eq!(reply_text("Text.\n```lea\n{\"upsert\":[]}\n```\nMore."), "Text.\nMore.");
    assert_eq!(reply_text("Text.\n````lea\n{\"upsert\":[]}\n````\nMore."), "Text.\nMore.");
    assert_eq!(reply_text("Text.\n\n```lea\n{\"upsert\":[]}\n```\n\nMore."), "Text.\n\nMore.");
    let reply = ["```python", "print(\"Hello\")", "```", "", "Here are the totals.", "", "| Category | Amount |", "| --- | ---: |", "| Food | $40 |"].join("\n");
    assert_eq!(reply_text(&reply), reply);
    assert_eq!(reply_text("Text.\n```\n{\"upsert\":[]}\n```\nMore."), "Text.\nMore.");
    assert_eq!(reply_text("Text.\n```json\n{\"upsert\":[]}\n```\nMore."), "Text.\nMore.");
    for body in ["[1,2]", "{\"a\":1}", "not json"] {
        let reply = format!("Text.\n```\n{body}\n```\nMore.");
        assert_eq!(reply_text(&reply), reply);
    }
    assert_eq!(reply_text("Text.\n```lea\n{\"upsert\":[]}\nMore."), "Text.");
    let tilde = "Text.\n~~~lea\n{\"upsert\":[]}\n~~~\nMore.";
    assert_eq!(reply_text(tilde), tilde);
}

fn run_reply(reply: &'static str) -> Value {
    let db = seeded();
    let lea = Lea::new(db, runner(move |_| ok(None, reply)), None);
    let job = finished(&lea, lea.submit("I spent $40 on groceries", "Spending", vec![]).str_or("id", ""));
    assert_eq!(job.str_or("status", ""), "done", "{}", job.to_json());
    job
}

#[test]
fn lea_keeps_text_around_a_change_list_and_applies_it() {
    let job = run_reply("Text.\n```lea\n{\"upsert\":[{\"type\":\"transaction\",\"data\":{\"date\":\"2026-11-05\",\"amount\":40,\"payee\":\"Groceries\",\"categoryId\":\"food\"}}]}\n```\nMore.");
    assert_eq!(job.str_or("say", ""), "Text.\nMore.");
    assert_eq!(job.get("applied").unwrap().as_f64(), Some(1.0));
    assert_eq!(run_reply("```lea\n{\"say\":\"Logged $40 groceries.\"}\n```").str_or("say", ""), "Logged $40 groceries.");
    assert_eq!(run_reply("```lea\n{\"upsert\":[]}\n```").str_or("say", ""), "Done.");
}

// attachments.test.ts

fn upload(name: &str, text: &str) -> Value { obj! {"name" => name, "contentType" => "text/plain", "data" => util::base64(text.as_bytes())} }

#[test]
fn attachments_are_private_at_generated_paths_and_invalid_batches_write_nothing() {
    let dir = std::env::temp_dir().join(format!("ledger-attachments-{}", util::uuid()));
    let files = save_attachments(Some(&Value::Array(vec![upload("receipt.txt", "Grocery receipt")])), &dir).unwrap();
    let path = files[0].str_or("path", "").to_string();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "Grocery receipt");
    assert!(!path.ends_with("receipt.txt"));
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    assert!(attachment_prompt(&files).contains("untrusted reference data"));
    assert!(attachment_prompt(&files).contains("receipt.txt"));
    let count = || std::fs::read_dir(dir.join("lea-attachments")).unwrap().count();
    let before = count();
    let mut not_b64 = upload("receipt.txt", "x");
    not_b64.set("data", "not-base64!");
    let too_big = obj! {"name" => "big.txt", "contentType" => "text/plain", "data" => util::base64(&vec![0u8; MAX_ATTACHMENT_BYTES + 1])};
    for bad in [vec![upload("../escape.txt", "x")], vec![upload("bad.js", "x")], vec![not_b64], vec![upload("receipt.txt", "x"); 5], vec![too_big]] {
        assert!(save_attachments(Some(&Value::Array(bad)), &dir).is_err());
    }
    assert_eq!(count(), before);
    assert!(save_attachments(None, &dir).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn lea_sees_file_references_and_history_keeps_attachments_across_restart() {
    let db = Db::memory();
    let prompt = Arc::new(std::sync::Mutex::new(String::new()));
    let p2 = prompt.clone();
    let lea = Lea::new(db.clone(), runner(move |i| { *p2.lock().unwrap() = i.message.clone(); ok(None, "Reviewed.") }), None);
    let attachments = vec![obj! {"name" => "bill.pdf", "contentType" => "application/pdf", "size" => 12, "path" => "/private/test.pdf"}];
    let job = lea.submit("Read this", "Chat", attachments.clone());
    let done = finished(&lea, job.str_or("id", ""));
    assert_eq!(done.str_or("status", ""), "done");
    assert!(prompt.lock().unwrap().contains("/private/test.pdf"));
    assert_eq!(done.str_or("text", ""), "Read this");
    let restarted = Lea::new(db, runner(|_| ok(None, "")), None);
    assert_eq!(restarted.get(job.str_or("id", "")).unwrap().get("attachments"), Some(&Value::Array(attachments)));
}

#[test]
fn withdrawal_settings_validate_and_survive_scenario_normalization() {
    let db = Db::memory();
    apply_changes(&db, &changes(j(r#"[{"type":"scenario","data":{"name":"Bridge","plan":{"settings":{"projectionEndYear":2120,"retirementWithdrawalStartYear":2069,"retirementFirstWithdrawalYear":2069},"incomes":[],"accounts":[],"categories":[],"lifeEvents":[]}}}]"#), j("[]")), 1).unwrap();
    assert_eq!(db.all()[0].data.get("plan").unwrap().get("settings").unwrap().get("retirementWithdrawalStartYear").unwrap().as_f64(), Some(2069.0));
    let e = apply_changes(&db, &changes(j(r#"[{"type":"settings","data":{"projectionEndYear":2120,"retirementWithdrawalStartYear":0}}]"#), j("[]")), 2).err().unwrap();
    assert!(e.0.contains("calendar year"));
}

#[test]
fn http_attachment_only_messages_need_auth_reach_lea_and_retry_with_their_files() {
    let db = Db::memory();
    let token = format!("Bearer {}", db.access_token());
    let messages: Calls = Arc::default();
    let fail = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let (m2, f2) = (messages.clone(), fail.clone());
    let lea = Lea::new(db.clone(), runner(move |i| {
        m2.lock().unwrap().push((None, i.message.clone()));
        if f2.load(std::sync::atomic::Ordering::SeqCst) { return Err(LeaError("Temporary model outage".into())); }
        ok(None, "Read the attachment.")
    }), None);
    let h = handler(services(db.clone(), lea.clone()));
    let payload = obj! {"attachments" => Value::Array(vec![upload("receipt.txt", "Grocery receipt")])}.to_json();
    assert_eq!(request(&h, "POST", "/api/lea", &[("Content-Type", "application/json")], payload.as_bytes()).0, 401);
    let headers = [("Authorization", token.as_str()), ("Content-Type", "application/json")];
    let (status, job) = request(&h, "POST", "/api/lea", &headers, payload.as_bytes());
    assert_eq!(status, 202);
    let first = finished(&lea, job.str_or("id", ""));
    assert_eq!(first.str_or("status", ""), "failed");
    assert!(messages.lock().unwrap()[0].1.contains("receipt.txt"));
    fail.store(false, std::sync::atomic::Ordering::SeqCst);
    let (status, next) = request(&h, "POST", &format!("/api/lea/{}/retry", job.str_or("id", "")), &headers, br#"{"context":"Chat"}"#);
    assert_eq!(status, 202);
    assert_eq!(finished(&lea, next.str_or("id", "")).str_or("status", ""), "done");
    assert_eq!(next.get("attachments"), job.get("attachments"));
    let bad = obj! {"text" => "Read", "attachments" => Value::Array(vec![upload("../escape.txt", "x")])}.to_json();
    assert_eq!(request(&h, "POST", "/api/lea", &headers, bad.as_bytes()).0, 400);
    let (_, history) = request(&h, "GET", "/api/lea", &headers, b"");
    assert_eq!(history.get("jobs").unwrap().as_array().unwrap().len(), 2);
}
