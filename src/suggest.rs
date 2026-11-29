//! Category suggestions for imported transactions: the classifier (trained on confirmed transactions) first.
//! At AUTO_ACCEPT or above a suggestion is accepted (reviewed: true); anything less goes to LEA in one batch
//! and waits in the review queue. Every confirmation retrains the classifier.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::categorizer::{Categorizer, Example};
use crate::db::{Db, Envelope};
use crate::json::Value;
use crate::obj;

/// At or above this a suggestion is accepted without review (the app's review queue uses the same number).
pub const AUTO_ACCEPT: f64 = 0.97;
/// The model trusts itself above this; below it, LEA decides (still reviewed unless ≥ AUTO_ACCEPT).
pub const CONFIDENT: f64 = 0.6;
/// The learned model is trusted only after this many confirmed transactions (merchant memory always is).
pub const MIN_TRAINING: usize = 30;

#[derive(Clone, Debug)]
pub struct Suggestion { pub category: Option<String>, pub confidence: f64, pub source: String, pub accepted: bool, pub role: Option<String> }

/// Ask LEA to file a batch: (transactions, [(id, "Group › Sub", role)]) → id → category.
pub type Batch = Arc<dyn Fn(&[Value], &[(String, String, Option<String>)]) -> Result<HashMap<String, Option<String>>, String> + Send + Sync>;

/// What the classifier sees: the payee, marked when money came in.
pub fn describe(t: &Value) -> String {
    let payee = match t.get("payee") { None | Some(Value::Null) => String::new(), Some(Value::String(s)) => s.clone(), Some(v) => v.to_json() };
    if t.get("kind").and_then(Value::as_str) == Some("income") { format!("{payee} (income)") } else { payee }
}

fn js_number_of(v: Option<&Value>) -> Option<f64> {
    match v { Some(Value::Number(n)) => Some(*n), Some(Value::String(s)) => Some(s.trim().parse().unwrap_or(f64::NAN)), Some(Value::Null) => Some(0.0), Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }), None => Some(f64::NAN), _ => Some(f64::NAN) }
}

/// Every confirmed, categorized transaction trains it.
pub fn training_examples(records: &[Envelope]) -> Vec<Example> {
    let mut list: Vec<&Value> = records.iter().filter(|e| e.kind == "transaction" && !e.deleted).map(|e| &e.data)
        .filter(|t| t.get("categoryId").is_some_and(Value::truthy) && t.get("reviewed") != Some(&Value::Bool(false))).collect();
    list.sort_by(|a, b| a.str_or("date", "").cmp(b.str_or("date", "")));
    list.into_iter().map(|t| Example {
        description: describe(t),
        category: match t.get("categoryId") { Some(Value::String(s)) => s.clone(), Some(v) => crate::json::js_number(v.as_f64().unwrap_or(0.0)), None => String::new() },
        amount: js_number_of(t.get("amount")),
    }).collect()
}

/// Categories a transaction can be filed under: subcategories, and groups that have none ("Group › Sub", role).
pub fn leaf_categories(records: &[Envelope]) -> Vec<(String, String, Option<String>)> {
    let cats: Vec<&Value> = records.iter().filter(|e| e.kind == "category" && !e.deleted && !e.data.get("archived").is_some_and(Value::truthy)).map(|e| &e.data).collect();
    let by_id: HashMap<String, &Value> = cats.iter().map(|c| (c.str_or("id", "").to_string(), *c)).collect();
    let parents: HashSet<String> = cats.iter().filter_map(|c| c.get("parentId").filter(|p| p.truthy()).and_then(Value::as_str).map(str::to_string)).collect();
    cats.iter().filter(|c| !parents.contains(c.str_or("id", ""))).map(|c| {
        let g = c.get("parentId").filter(|p| p.truthy()).and_then(Value::as_str).and_then(|p| by_id.get(p));
        let name = match g { Some(g) => format!("{} › {}", g.str_or("name", ""), c.str_or("name", "")), None => c.str_or("name", "").to_string() };
        let owner = g.copied().unwrap_or(c);
        let role = owner.get("role").filter(|r| !r.is_null()).and_then(Value::as_str).unwrap_or("spending").to_string();
        (c.str_or("id", "").to_string(), name, Some(role))
    }).collect()
}

pub struct Suggester {
    db: Db,
    batch: Option<Batch>,
    model: Mutex<(Arc<Categorizer>, usize)>,
    timer: Mutex<Option<Instant>>,
    log: Arc<dyn Fn(&str) + Send + Sync>,
}

impl Suggester {
    pub fn new(db: Db, batch: Option<Batch>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Arc<Suggester> {
        Arc::new(Suggester { db, batch, model: Mutex::new((Arc::new(Categorizer::new(&[])), 0)), timer: Mutex::new(None), log })
    }

    pub fn retrain(&self) {
        let examples = training_examples(&self.db.all());
        let started = Instant::now();
        let model = Categorizer::new(&examples);
        let n = examples.len();
        *self.model.lock().unwrap() = (Arc::new(model), n);
        if n > 0 { (self.log)(&format!("Classifier retrained on {n} confirmed transactions in {} ms", started.elapsed().as_millis())); }
    }

    pub fn suggest(&self, txs: &[Value]) -> HashMap<String, Suggestion> {
        let cats = leaf_categories(&self.db.all());
        let roles: HashMap<String, Option<String>> = cats.iter().map(|(id, _, r)| (id.clone(), r.clone())).collect();
        let ids: HashSet<String> = cats.iter().map(|(id, _, _)| id.clone()).collect();
        let (model, trained_on) = { let m = self.model.lock().unwrap(); (m.0.clone(), m.1) };
        let make = |category: &str, confidence: f64, source: &str| Suggestion {
            category: Some(category.to_string()), confidence, source: source.into(), accepted: confidence >= AUTO_ACCEPT, role: roles.get(category).cloned().flatten(),
        };
        let mut out: HashMap<String, Suggestion> = HashMap::new();
        let mut unsure: Vec<Value> = Vec::new();
        for t in txs {
            let id = t.str_or("id", "").to_string();
            let p = model.predict(&describe(t), js_number_of(t.get("amount")).filter(|n| !n.is_nan()).or(Some(f64::NAN)));
            let trusted = p.as_ref().is_some_and(|p| p.source != "linear-model" || (trained_on >= MIN_TRAINING && model.label_count() >= 2));
            match &p {
                Some(pr) if trusted && ids.contains(&pr.category) && pr.confidence >= CONFIDENT => {
                    out.insert(id, make(&pr.category, pr.confidence, if pr.source == "linear-model" { "classifier" } else { "memory" }));
                }
                _ => {
                    unsure.push(t.clone());
                    if let Some(pr) = &p { if ids.contains(&pr.category) { out.insert(id, make(&pr.category, pr.confidence.min(AUTO_ACCEPT - 0.01), "classifier")); } }
                }
            }
        }
        if !unsure.is_empty() && !cats.is_empty() {
            if let Some(batch) = &self.batch {
                for chunk in unsure.chunks(120) {
                    match batch(chunk, &cats) {
                        Ok(answers) => for (id, category) in answers {
                            if let Some(c) = category.filter(|c| ids.contains(c)) { out.insert(id, make(&c, 0.75, "luna")); }
                        },
                        Err(e) => { (self.log)(&format!("LEA categorizing failed, keeping classifier guesses: {e}")); break; }
                    }
                }
            }
        }
        out
    }

    /// Re-suggests every transaction still waiting for review.
    pub fn resuggest(&self) -> usize {
        self.retrain();
        let waiting: Vec<Envelope> = self.db.all().into_iter().filter(|e| e.kind == "transaction" && e.data.get("reviewed") == Some(&Value::Bool(false))).collect();
        if waiting.is_empty() { return 0; }
        let s = self.suggest(&waiting.iter().map(|e| e.data.clone()).collect::<Vec<_>>());
        let mut stamp = crate::util::now_ms();
        let mut changed = Vec::new();
        for e in &waiting {
            let Some(sug) = s.get(&e.id) else { continue };
            let Some(category) = &sug.category else { continue };
            let current = e.data.get("categoryId").and_then(Value::as_str);
            if Some(category.as_str()) == current && Some(sug.source.as_str()) == e.data.get("suggestedBy").and_then(Value::as_str) && !sug.accepted { continue; }
            let had = e.data.get("confidence").and_then(Value::as_f64).unwrap_or(0.0);
            if Some(category.as_str()) != current && !sug.accepted && had >= sug.confidence { continue; }
            stamp = (stamp + 1).max(e.updated_at + 1);
            let mut next = e.clone();
            next.data = crate::plaid::apply_suggestion(&e.data, sug);
            next.updated_at = stamp;
            changed.push(next);
        }
        if !changed.is_empty() { let _ = self.db.upsert(&changed, "classifier"); }
        changed.len()
    }

    /// Retrains a few seconds after the user confirms or changes categories.
    pub fn schedule_retrain(self: &Arc<Self>) {
        let due = Instant::now() + Duration::from_secs(5);
        let mut t = self.timer.lock().unwrap();
        let first = t.is_none();
        *t = Some(due);
        drop(t);
        if !first { return; }
        let me = self.clone();
        std::thread::spawn(move || loop {
            let due = { *me.timer.lock().unwrap() };
            let Some(due) = due else { return };
            let now = Instant::now();
            if now >= due {
                *me.timer.lock().unwrap() = None;
                me.retrain();
                return;
            }
            std::thread::sleep(due - now);
        });
    }

    pub fn status(&self) -> Value {
        let m = self.model.lock().unwrap();
        obj! {"trainedOn" => m.1, "merchants" => m.0.merchants(), "labels" => m.0.label_count()}
    }
}
