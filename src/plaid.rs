//! Plaid bank connections: Hosted Link (works from a phone without an SDK), `/transactions/sync` into
//! transaction records, balances into accounts and debts, category suggestions that wait for review, card and
//! loan terms, and statements. Access tokens are encrypted at rest (AES-256-GCM, key file 0600). Plaid speaks
//! HTTPS only, which the standard library has no TLS for: requests go through `curl`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use rusqlite::{params, OptionalExtension};

use crate::db::{Db, Envelope};
use crate::http::{percent_decode, Request, Response};
use crate::json::{self, Map, Value};
use crate::statements::{self, READER_VERSION};
use crate::suggest::{Suggester, Suggestion};
use crate::{obj, util};

/// `Math.round`: halves go up.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

#[derive(Clone, Debug)]
pub struct Config { pub env: String, pub client_id: String, pub secret: String, pub client_name: String, pub user_id: String, pub days_requested: f64 }

pub fn load_config(file: &Path) -> Option<Config> {
    let text = std::fs::read_to_string(file).ok()?;
    let mut kv: HashMap<String, String> = HashMap::new();
    for line in text.split('\n') {
        let t = line.trim();
        let Some((k, v)) = t.split_once('=') else { continue };
        let k = k.trim();
        if k.is_empty() || !k.bytes().all(|b| b.is_ascii_uppercase() || b == b'_') { continue; }
        let v = v.trim();
        let v = v.strip_prefix(['"', '\'']).unwrap_or(v);
        let v = v.strip_suffix(['"', '\'']).unwrap_or(v);
        kv.insert(k.to_string(), v.to_string());
    }
    let id = kv.get("PLAID_CLIENT_ID").filter(|s| !s.is_empty())?.clone();
    let secret = kv.get("PLAID_SECRET").filter(|s| !s.is_empty())?.clone();
    let days = kv.get("PLAID_DAYS_REQUESTED").and_then(|d| d.trim().parse::<f64>().ok()).filter(|d| *d != 0.0 && !d.is_nan()).unwrap_or(730.0);
    Some(Config {
        env: kv.get("PLAID_ENV").filter(|s| !s.is_empty()).cloned().unwrap_or_else(|| "sandbox".into()),
        client_id: id, secret,
        client_name: kv.get("PLAID_CLIENT_NAME").filter(|s| !s.is_empty()).cloned().unwrap_or_else(|| "Ledger".into()),
        user_id: kv.get("PLAID_CLIENT_USER_ID").filter(|s| !s.is_empty()).cloned().unwrap_or_else(|| "ledger-user".into()),
        days_requested: days.clamp(30.0, 730.0),
    })
}

#[derive(Debug, Clone)]
pub struct PlaidError { pub code: String, pub message: String }
impl PlaidError { pub fn new(code: &str, message: &str) -> Self { PlaidError { code: code.into(), message: message.into() } } }
impl std::fmt::Display for PlaidError { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.message) } }

pub type Fetch = Arc<dyn Fn(&str, Value) -> Result<Value, PlaidError> + Send + Sync>;
pub type Download = Arc<dyn Fn(&str, &str) -> Result<Vec<u8>, PlaidError> + Send + Sync>;

/// Runs `curl` with the request body on stdin (so keys never show in the process list). Returns (status, body).
pub fn curl(method: &str, url: &str, headers: &[(&str, &str)], body: Option<&[u8]>, timeout_secs: u64) -> Result<(u16, Vec<u8>), String> {
    let mut args: Vec<String> = vec!["-sS".into(), "--max-time".into(), timeout_secs.to_string(), "-X".into(), method.into(), "-o".into(), "-".into(), "-w".into(), "\n%{http_code}".into()];
    for (k, v) in headers { args.push("-H".into()); args.push(format!("{k}: {v}")); }
    if body.is_some() { args.push("--data-binary".into()); args.push("@-".into()); }
    args.push(url.into());
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let (ok, _out, err) = (true, (), ());
    let _ = (ok, _out, err);
    let mut child = std::process::Command::new("curl").args(&refs).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().map_err(|e| format!("curl: {e}"))?;
    {
        use std::io::Write;
        let mut stdin = child.stdin.take().unwrap();
        if let Some(b) = body { let _ = stdin.write_all(b); }
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let mut stdout = output.stdout;
    let Some(nl) = stdout.iter().rposition(|b| *b == b'\n') else { return Err(String::from_utf8_lossy(&output.stderr).trim().to_string()) };
    let status: u16 = String::from_utf8_lossy(&stdout[nl + 1..]).trim().parse().unwrap_or(0);
    stdout.truncate(nl);
    if status == 0 { return Err(String::from_utf8_lossy(&output.stderr).trim().to_string()); }
    Ok((status, stdout))
}

pub fn plaid_fetch(cfg: Config) -> Fetch {
    Arc::new(move |endpoint: &str, body: Value| {
        let mut payload = obj! {"client_id" => cfg.client_id.as_str(), "secret" => cfg.secret.as_str()};
        if let Value::Object(m) = body { for (k, v) in m.0 { payload.set(k, v); } }
        let url = format!("https://{}.plaid.com{endpoint}", cfg.env);
        let (status, bytes) = curl("POST", &url, &[("Content-Type", "application/json")], Some(payload.to_json().as_bytes()), 60)
            .map_err(|e| PlaidError::new("NETWORK", &format!("fetch failed: {e}")))?;
        let out = json::parse(&String::from_utf8_lossy(&bytes)).unwrap_or(Value::obj());
        let code = out.get("error_code").filter(|v| v.truthy());
        if !(200..300).contains(&status) || code.is_some() {
            let code = code.and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("HTTP_{status}"));
            let msg = [out.get("display_message"), out.get("error_message")].into_iter().flatten().find(|v| v.truthy()).and_then(Value::as_str).map(str::to_string)
                .unwrap_or_else(|| format!("Plaid {endpoint} failed"));
            return Err(PlaidError { code, message: msg });
        }
        Ok(out)
    })
}

pub fn plaid_download(cfg: Config) -> Download {
    Arc::new(move |statement_id: &str, access: &str| {
        let body = obj! {"client_id" => cfg.client_id.as_str(), "secret" => cfg.secret.as_str(), "access_token" => access, "statement_id" => statement_id};
        let url = format!("https://{}.plaid.com/statements/download", cfg.env);
        let (status, bytes) = curl("POST", &url, &[("Content-Type", "application/json")], Some(body.to_json().as_bytes()), 60)
            .map_err(|e| PlaidError::new("NETWORK", &e))?;
        if !(200..300).contains(&status) { return Err(PlaidError::new(&format!("HTTP_{status}"), "The statement could not be downloaded.")); }
        Ok(bytes)
    })
}

// ---------------------------------------------------------------------------------------------------------
// Token encryption

fn key(file: &Path) -> [u8; 32] {
    if !file.exists() { let _ = util::write_private(file, util::base64(&util::random_bytes(32)).as_bytes()); }
    let text = std::fs::read_to_string(file).unwrap_or_default();
    util::unbase64(text.trim()).and_then(|b| b.try_into().ok()).unwrap_or([0u8; 32])
}

pub fn seal(plain: &str, k: &[u8; 32]) -> String { crate::crypto::seal(k, plain.as_bytes()) }
pub fn open(sealed: &str, k: &[u8; 32]) -> Result<String, PlaidError> {
    crate::crypto::open(k, sealed).map(|b| String::from_utf8_lossy(&b).into_owned()).ok_or_else(|| PlaidError::new("DECRYPT", "Unsupported state or unable to authenticate data"))
}

// ---------------------------------------------------------------------------------------------------------
// Mapping Plaid data to records

fn s(v: Option<&Value>) -> String {
    match v { None | Some(Value::Null) => String::new(), Some(Value::String(x)) => x.clone(), Some(Value::Number(n)) => json::js_number(*n), Some(Value::Bool(b)) => b.to_string(), Some(_) => String::new() }
}
fn num(v: Option<&Value>) -> f64 {
    match v { Some(Value::Number(n)) => *n, Some(Value::String(x)) => x.trim().parse().unwrap_or(f64::NAN), Some(Value::Bool(b)) => if *b { 1.0 } else { 0.0 }, Some(Value::Null) => 0.0, None => f64::NAN, _ => f64::NAN }
}

/// A Plaid transaction as a record (amount positive; Plaid's sign gives the direction).
pub fn map_transaction(t: &Value, account_name: &str) -> Value {
    let pfc = t.get("personal_finance_category").cloned().unwrap_or(Value::obj());
    let primary = s(pfc.get("primary"));
    let detailed = s(pfc.get("detailed"));
    let amount = num(t.get("amount"));
    let income = amount < 0.0 || primary == "INCOME";
    let date = t.get("authorized_date").filter(|v| !v.is_null()).or(t.get("date"));
    let payee = [t.get("merchant_name"), t.get("name")].into_iter().flatten().find(|v| v.truthy()).map(|v| s(Some(v))).unwrap_or_else(|| "Transaction".into());
    let mut out = obj! {
        "id" => format!("plaid-{}", s(t.get("transaction_id"))),
        "date" => match date { Some(Value::String(d)) => d.clone(), Some(v) => s(Some(v)), None => "undefined".into() },
        "amount" => js_round(amount.abs() * 100.0) / 100.0,
        "kind" => if income { "income" } else { "expense" },
        "payee" => payee,
        "note" => "",
        "source" => "plaid",
        "account" => account_name,
        "plaidName" => s(t.get("name")),
        "reviewed" => false,
    };
    if t.get("pending").is_some_and(Value::truthy) { out.set("pending", true); }
    if !detailed.is_empty() || !primary.is_empty() { out.set("plaidCategory", if detailed.is_empty() { primary.clone() } else { detailed.clone() }); }
    if primary == "TRANSFER_IN" || primary == "TRANSFER_OUT" || detailed == "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" { out.set("excluded", true); }
    out
}

/// Plaid account → account (cash, investments) or debt (cards, loans).
pub fn map_account(a: &Value, institution: &str) -> (String, Value) {
    let label = [a.get("name"), a.get("official_name")].into_iter().flatten().find(|v| v.truthy()).map(|v| s(Some(v))).unwrap_or_default();
    let mask = a.get("mask").filter(|v| v.truthy()).map(|m| format!(" ••{}", s(Some(m)))).unwrap_or_default();
    let name = format!("{institution} {label}{mask}").trim().to_string();
    let current = a.get("balances").and_then(|b| b.get("current")).filter(|v| !v.is_null()).map(|v| num(Some(v))).unwrap_or(0.0);
    let id = format!("plaid-{}", s(a.get("account_id")));
    let kind_of = s(a.get("type"));
    let sub = s(a.get("subtype"));
    if kind_of == "credit" || kind_of == "loan" {
        let kind = if kind_of == "credit" { "creditCard" } else if sub.contains("student") { "student" } else if sub.contains("auto") { "auto" } else if sub.contains("mortgage") { "mortgage" } else { "other" };
        return ("debt".into(), obj! {"id" => id, "name" => name, "kind" => kind, "balance" => current.max(0.0), "aprPct" => 0, "minPayment" => 0, "archived" => false});
    }
    let retirement = ["401", "403", "457", "ira", "roth", "pension", "retirement", "sep", "simple", "keogh"].iter().any(|w| sub.contains(w));
    let kind = if kind_of == "investment" { if retirement { "retirement" } else if sub == "hsa" { "hsa" } else { "brokerage" } }
        else if sub == "savings" || sub == "money market" || sub == "cd" { "savings" } else if sub == "hsa" { "hsa" } else if kind_of == "depository" { "checking" } else { "other" };
    let ret = match kind { "checking" => 0.0, "savings" => 3.5, "brokerage" => 6.0, "retirement" => 6.0, "hsa" => 5.0, _ => 0.0 };
    ("account".into(), obj! {"id" => id, "name" => name, "kind" => kind, "balance" => current, "returnPct" => ret, "annualContribution" => 0, "contributionGrowthPct" => 0, "archived" => false, "sortOrder" => 50})
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct DebtTerms { pub apr_pct: Option<f64>, pub min_payment: Option<f64> }

fn amount(v: Option<&Value>) -> Option<f64> { v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0).map(|n| js_round(n * 100.0) / 100.0) }

/// The terms of every debt in a `/liabilities/get` answer, by Plaid account id.
pub fn debt_terms(liabilities: Option<&Value>) -> Vec<(String, DebtTerms)> {
    let mut out: Vec<(String, DebtTerms)> = Vec::new();
    let mut set = |id: String, t: DebtTerms| { if let Some(x) = out.iter_mut().find(|(k, _)| *k == id) { x.1 = t; } else { out.push((id, t)); } };
    let list = |k: &str| liabilities.and_then(|l| l.get(k)).and_then(Value::as_array).cloned().unwrap_or_default();
    for card in list("credit") {
        let aprs: Vec<Value> = card.get("aprs").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|a| amount(a.get("apr_percentage")).is_some()).collect();
        let subject = |a: &Value| a.get("balance_subject_to_apr").and_then(Value::as_f64).unwrap_or(0.0);
        let pct = |a: &Value| a.get("apr_percentage").and_then(Value::as_f64).unwrap_or(0.0);
        let carried: Vec<&Value> = aprs.iter().filter(|a| subject(a) > 0.0).collect();
        let total = carried.iter().fold(0.0, |n, a| n + subject(a));
        let rate = if total > 0.0 { Some(carried.iter().fold(0.0, |n, a| n + pct(a) * subject(a)) / total) } else {
            aprs.iter().find(|a| a.str_or("apr_type", "") == "purchase_apr").map(pct)
                .or_else(|| if aprs.is_empty() { None } else { Some(aprs.iter().map(pct).fold(f64::NEG_INFINITY, f64::max)) })
        };
        let min = amount(card.get("minimum_payment_amount")).filter(|m| *m != 0.0);
        set(s(card.get("account_id")), DebtTerms { apr_pct: amount(rate.map(Value::from).as_ref()), min_payment: min });
    }
    for loan in list("student") { set(s(loan.get("account_id")), DebtTerms { apr_pct: amount(loan.get("interest_rate_percentage")), min_payment: amount(loan.get("minimum_payment_amount")) }); }
    for loan in list("mortgage") { set(s(loan.get("account_id")), DebtTerms { apr_pct: amount(loan.get("interest_rate").and_then(|r| r.get("percentage"))), min_payment: amount(loan.get("next_monthly_payment")) }); }
    out
}

/// A transaction with a suggestion applied: confident ones are accepted, transfers and credits stop counting.
pub fn apply_suggestion(t: &Value, sg: &Suggestion) -> Value {
    let mut out = t.clone();
    out.set("categoryId", sg.category.clone());
    out.set("suggestedBy", sg.source.clone());
    out.set("confidence", js_round(sg.confidence * 100.0) / 100.0);
    if sg.accepted { out.set("reviewed", true); }
    match sg.role.as_deref() {
        Some("transfer") | Some("credit") => out.set("excluded", true),
        Some(_) => { if let Some(m) = out.as_object_mut() { m.remove("excluded"); } }
        None => {}
    }
    out
}

/// Everything this Plaid account can ask a bank's consent for beyond transactions.
pub const CONSENT: [&str; 5] = ["auth", "identity", "investments", "liabilities", "signal"];

/// The kinds of account each product has anything for.
pub const APPLIES: [(&str, &[&str]); 7] = [
    ("transactions", &["depository", "credit", "loan"]),
    ("liabilities", &["credit", "loan"]),
    ("investments", &["investment"]),
    ("auth", &["depository"]),
    ("identity", &["depository", "credit", "loan", "investment"]),
    ("signal", &["depository"]),
    ("statements", &["depository", "credit"]),
];

fn strings(v: Option<&Value>) -> Option<Vec<String>> { v.and_then(Value::as_array).map(|a| a.iter().map(|x| s(Some(x))).collect()) }

/// What a connected bank is asked to share: the products it offers that apply to an account held there.
pub fn wanted(consent: Option<&Value>) -> Vec<String> {
    let offered = consent.and_then(|c| strings(c.get("offered")));
    let kinds = consent.and_then(|c| strings(c.get("kinds")));
    let (Some(offered), Some(kinds)) = (offered, kinds) else { return vec!["transactions".into(), "liabilities".into()] };
    APPLIES.iter().filter(|(p, applies)| offered.iter().any(|o| o == p) && applies.iter().any(|k| kinds.iter().any(|x| x == k))).map(|(p, _)| p.to_string()).collect()
}

// ---------------------------------------------------------------------------------------------------------
// The service

pub struct Options {
    pub config_file: PathBuf,
    pub key_file: PathBuf,
    pub statements_dir: Option<PathBuf>,
    pub fetcher: Option<Fetch>,
    pub download: Option<Download>,
    pub read_pdf: Option<Arc<dyn Fn(&Path) -> Result<Value, String> + Send + Sync>>,
    pub suggester: Option<Arc<Suggester>>,
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
}

pub fn paths(data: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let config = std::env::var_os("LEDGER_PLAID_ENV").map(PathBuf::from).unwrap_or_else(|| data.join("plaid.env"));
    (config, data.join("plaid.key"), data.join("statements"))
}

#[derive(Default, Clone, Debug)]
pub struct SyncResult { pub added: usize, pub modified: usize, pub removed: usize, pub errors: Vec<String> }

impl SyncResult {
    pub fn to_value(&self) -> Value { obj! {"added" => self.added, "modified" => self.modified, "removed" => self.removed, "errors" => Value::Array(self.errors.iter().map(Value::from).collect())} }
}

#[derive(Default)]
struct SyncState { running: bool, new_items: bool, again: bool, last: Option<SyncResult>, generation: u64 }

pub struct Plaid {
    db: Db,
    cfg: Option<Config>,
    call: Option<Fetch>,
    download: Option<Download>,
    read_pdf: Arc<dyn Fn(&Path) -> Result<Value, String> + Send + Sync>,
    key_file: PathBuf,
    statements_dir: Option<PathBuf>,
    suggester: Option<Arc<Suggester>>,
    log: Arc<dyn Fn(&str) + Send + Sync>,
    pending: Mutex<HashMap<String, i64>>,
    updating: Mutex<HashSet<String>>,
    sync: Mutex<SyncState>,
    done: Condvar,
}

fn has_column(db: &Db, table: &str, column: &str) -> bool {
    let conn = db.conn();
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})")).unwrap();
    let names: Vec<String> = stmt.query_map([], |r| r.get::<_, String>(1)).unwrap().filter_map(Result::ok).collect();
    names.iter().any(|n| n == column)
}

type Row = HashMap<String, Option<String>>;

impl Plaid {
    pub fn new(db: Db, opts: Options) -> Arc<Plaid> {
        {
            let conn = db.conn();
            conn.execute_batch("CREATE TABLE IF NOT EXISTS plaid_items (
                item_id TEXT PRIMARY KEY, institution TEXT NOT NULL, access_token TEXT NOT NULL, cursor TEXT,
                created_at TEXT NOT NULL, last_sync TEXT, last_error TEXT, accounts TEXT
              );
              CREATE TABLE IF NOT EXISTS plaid_terms (debt_id TEXT PRIMARY KEY, apr REAL, min REAL);").unwrap();
        }
        for col in ["terms", "statements", "consent"] {
            if !has_column(&db, "plaid_items", col) { db.conn().execute_batch(&format!("ALTER TABLE plaid_items ADD COLUMN {col} TEXT")).unwrap(); }
        }
        db.conn().execute_batch("CREATE TABLE IF NOT EXISTS plaid_statements (
            statement_id TEXT PRIMARY KEY, item_id TEXT NOT NULL, account_id TEXT NOT NULL, mask TEXT, year INTEGER, month INTEGER,
            posted TEXT, file TEXT, read TEXT, checks TEXT, fetched_at TEXT NOT NULL
          )").unwrap();
        if !has_column(&db, "plaid_statements", "reader") { db.conn().execute_batch("ALTER TABLE plaid_statements ADD COLUMN reader INTEGER").unwrap(); }
        let cfg = load_config(&opts.config_file);
        let call = opts.fetcher.or_else(|| cfg.clone().map(plaid_fetch));
        let download = opts.download.or_else(|| cfg.clone().map(plaid_download));
        let read_pdf = opts.read_pdf.unwrap_or_else(|| Arc::new(|file: &Path| statements::pdf_text(file).map(|t| statements::read_statement(&t))));
        Arc::new(Plaid {
            db, cfg, call, download, read_pdf, key_file: opts.key_file, statements_dir: opts.statements_dir, suggester: opts.suggester, log: opts.log,
            pending: Mutex::new(HashMap::new()), updating: Mutex::new(HashSet::new()), sync: Mutex::new(SyncState::default()), done: Condvar::new(),
        })
    }

    pub fn configured(&self) -> bool { self.call.is_some() }

    fn k(&self) -> [u8; 32] { key(&self.key_file) }

    fn require(&self) -> Result<&Fetch, PlaidError> { self.call.as_ref().ok_or_else(|| PlaidError::new("NOT_CONFIGURED", "Plaid keys are missing on the Mac.")) }

    fn items(&self) -> Vec<Row> {
        let conn = self.db.conn();
        let mut stmt = conn.prepare("SELECT * FROM plaid_items ORDER BY created_at").unwrap();
        let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        stmt.query_map([], |r| {
            let mut m = HashMap::new();
            for (i, n) in names.iter().enumerate() { m.insert(n.clone(), r.get::<_, Option<String>>(i).ok().flatten()); }
            Ok(m)
        }).unwrap().filter_map(Result::ok).collect()
    }

    fn col(row: &Row, k: &str) -> Option<String> { row.get(k).cloned().flatten() }
    fn col_json(row: &Row, k: &str) -> Option<Value> { Self::col(row, k).and_then(|s| json::parse(&s).ok()).filter(|v| !v.is_null()) }

    /// A Hosted Link session: a new bank, or (with `item_id`) a connected one re-opened to share more.
    pub fn create_link(self: &Arc<Self>, item_id: Option<&str>, ask_statements: bool) -> Result<Value, PlaidError> {
        let item = match item_id {
            Some(id) => Some(self.items().into_iter().find(|i| Self::col(i, "item_id").as_deref() == Some(id)).ok_or_else(|| PlaidError::new("NOT_FOUND", "That bank is not connected."))?),
            None => None,
        };
        let consent = item.as_ref().and_then(|i| Self::col_json(i, "consent"));
        let applies = if item.is_some() { wanted(consent.as_ref()) } else { Vec::new() };
        let now = util::now_ms();
        let (y, m, d) = util::civil_from_days(now.div_euclid(86_400_000));
        let (sy, sm) = if m <= 3 { (y - 1, m + 9) } else { (y, m - 3) };
        let since = util::iso(util::days_from_civil(sy, sm, d) * 86_400_000 + now.rem_euclid(86_400_000));
        let mut base = obj! {"client_name" => self.cfg.as_ref().map(|c| c.client_name.clone()).unwrap_or_else(|| "Ledger".into()), "user" => obj! {"client_user_id" => self.cfg.as_ref().map(|c| c.user_id.clone()).unwrap_or_else(|| "ledger-user".into())}};
        match &item {
            Some(i) => base.set("access_token", open(&Self::col(i, "access_token").unwrap_or_default(), &self.k())?),
            None => {
                base.set("products", Value::Array(vec!["transactions".into()]));
                base.set("transactions", obj! {"days_requested" => self.cfg.as_ref().map(|c| c.days_requested).unwrap_or(730.0)});
            }
        }
        if item.is_some() && ask_statements && applies.iter().any(|p| p == "statements") {
            base.set("products", Value::Array(vec!["statements".into()]));
            base.set("statements", obj! {"start_date" => since[..10].to_string(), "end_date" => util::iso(now)[..10].to_string()});
        }
        let create = |products: Vec<String>| -> Result<Value, PlaidError> {
            let mut body = base.clone();
            body.set("additional_consented_products", Value::Array(products.into_iter().map(Value::from).collect()));
            body.set("country_codes", Value::Array(vec!["US".into()]));
            body.set("language", "en");
            body.set("hosted_link", Value::obj());
            self.require()?("/link/token/create", body)
        };
        let asking: Vec<String> = if item.is_some() { applies.iter().filter(|p| *p != "statements").cloned().collect() } else { CONSENT.iter().map(|s| s.to_string()).collect() };
        let out = match create(asking) {
            Ok(o) => o,
            Err(e) if e.code == "INVALID_PRODUCT" => create(if item.is_some() { vec!["transactions".into(), "liabilities".into()] } else { vec!["liabilities".into()] })?,
            Err(e) => return Err(e),
        };
        let token = s(out.get("link_token"));
        if item.is_some() { self.updating.lock().unwrap().insert(token.clone()); }
        self.pending.lock().unwrap().insert(token.clone(), util::now_ms() + 30 * 60_000);
        let me = self.clone();
        let watched = token.clone();
        std::thread::spawn(move || me.watch_link(&watched));
        Ok(obj! {"url" => out.get("hosted_link_url").cloned().unwrap_or_default(), "linkToken" => token})
    }

    fn watch_link(self: &Arc<Self>, token: &str) {
        loop {
            let alive = self.pending.lock().unwrap().get(token).is_some_and(|t| *t > util::now_ms());
            if !alive { break; }
            std::thread::sleep(Duration::from_secs(4));
            match self.complete_link(token) {
                Ok(true) => return,
                Ok(false) => {}
                Err(e) => (self.log)(&format!("Plaid link check failed: {}", e.message)),
            }
        }
        self.pending.lock().unwrap().remove(token);
    }

    /// Exchanges a finished Hosted Link session's public tokens. True once a bank was added.
    pub fn complete_link(self: &Arc<Self>, token: &str) -> Result<bool, PlaidError> {
        let out = self.require()?("/link/token/get", obj! {"link_token" => token})?;
        let sessions = out.get("link_sessions").and_then(Value::as_array).cloned().unwrap_or_default();
        if self.updating.lock().unwrap().contains(token) {
            if !sessions.iter().any(|s| s.get("finished_at").is_some_and(Value::truthy) || s.get("on_success").is_some_and(Value::truthy) || s.get("results").is_some_and(Value::truthy)) { return Ok(false); }
            self.updating.lock().unwrap().remove(token);
            self.pending.lock().unwrap().remove(token);
            self.sync_in_background();
            return Ok(true);
        }
        let mut added = false;
        for session in sessions {
            let mut results: Vec<Value> = session.get("results").and_then(|r| r.get("item_add_results")).and_then(Value::as_array).cloned().unwrap_or_default();
            if let Some(ok) = session.get("on_success").filter(|o| o.get("public_token").is_some_and(Value::truthy)) {
                results.push(obj! {"public_token" => ok.get("public_token").cloned().unwrap_or_default(), "institution" => ok.get("metadata").and_then(|m| m.get("institution")).cloned().unwrap_or_default()});
            }
            for r in results {
                if !r.get("public_token").is_some_and(Value::truthy) || !self.pending.lock().unwrap().contains_key(token) { continue; }
                let ex = self.require()?("/item/public_token/exchange", obj! {"public_token" => r.get("public_token").cloned().unwrap_or_default()})?;
                let institution = r.get("institution").and_then(|i| i.get("name")).filter(|v| !v.is_null()).map(|v| s(Some(v))).unwrap_or_else(|| "Bank".into());
                self.db.conn().execute("INSERT OR REPLACE INTO plaid_items (item_id, institution, access_token, created_at) VALUES (?, ?, ?, ?)",
                    params![s(ex.get("item_id")), institution, seal(&s(ex.get("access_token")), &self.k()), util::now_iso()]).ok();
                (self.log)(&format!("Plaid: connected {institution}"));
                added = true;
            }
        }
        if added {
            self.sync.lock().unwrap().new_items = true;
            self.pending.lock().unwrap().remove(token);
            self.sync_in_background();
        }
        Ok(added)
    }

    fn sync_in_background(self: &Arc<Self>) {
        let me = self.clone();
        std::thread::spawn(move || { me.sync(); });
    }

    fn sync_item(&self, item: &Row, result: &mut SyncResult) -> Result<(), PlaidError> {
        let item_id = Self::col(item, "item_id").unwrap_or_default();
        let institution = Self::col(item, "institution").unwrap_or_default();
        let access = open(&Self::col(item, "access_token").unwrap_or_default(), &self.k())?;
        let mut cursor: Option<String> = Self::col(item, "cursor");
        let (mut added, mut modified, mut removed, mut accounts): (Vec<Value>, Vec<Value>, Vec<String>, Vec<Value>) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for _attempt in 0..3 {
            let pass: Result<(), PlaidError> = (|| {
                let mut more = true;
                while more {
                    let mut body = obj! {"access_token" => access.as_str()};
                    if let Some(c) = &cursor { body.set("cursor", c.as_str()); }
                    body.set("count", 500);
                    body.set("options", obj! {"include_personal_finance_category" => true});
                    let page = self.require()?("/transactions/sync", body)?;
                    added.extend(page.get("added").and_then(Value::as_array).cloned().unwrap_or_default());
                    modified.extend(page.get("modified").and_then(Value::as_array).cloned().unwrap_or_default());
                    removed.extend(page.get("removed").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|r| s(r.get("transaction_id"))));
                    if let Some(a) = page.get("accounts").and_then(Value::as_array).filter(|a| !a.is_empty()) { accounts = a.clone(); }
                    cursor = page.get("next_cursor").filter(|v| !v.is_null()).map(|v| s(Some(v)));
                    more = page.get("has_more").is_some_and(Value::truthy);
                }
                Ok(())
            })();
            match pass {
                Ok(()) => break,
                Err(e) if e.code == "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" => {
                    added.clear(); modified.clear(); removed.clear();
                    cursor = Self::col(item, "cursor");
                }
                Err(e) => return Err(e),
            }
        }

        // What the bank's cards and loans cost; a bank that won't share it never fails the sync.
        let mut terms: Vec<(String, DebtTerms)> = Vec::new();
        let mut sharing: Option<Value> = Self::col_json(item, "terms");
        let asked = sharing.as_ref().and_then(|v| v.get("at")).and_then(Value::as_str).and_then(util::parse_iso);
        let recently_unsupported = sharing.as_ref().is_some_and(|v| v.str_or("status", "") == "unsupported") && asked.is_some_and(|a| util::now_ms() - a < 7 * 86_400_000);
        if !recently_unsupported {
            let at = util::now_iso();
            match self.require().and_then(|f| f("/liabilities/get", obj! {"access_token" => access.as_str()})) {
                Ok(out) => {
                    terms = debt_terms(out.get("liabilities"));
                    for a in out.get("accounts").and_then(Value::as_array).cloned().unwrap_or_default() {
                        let t = s(a.get("type"));
                        if (t == "credit" || t == "loan") && !accounts.iter().any(|x| s(x.get("account_id")) == s(a.get("account_id"))) { accounts.push(a); }
                    }
                    sharing = Some(obj! {"status" => if terms.is_empty() { "none" } else { "ok" }, "at" => at});
                }
                Err(e) => {
                    let status = match e.code.as_str() {
                        "ADDITIONAL_CONSENT_REQUIRED" | "ITEM_LOGIN_REQUIRED" => "consent",
                        "PRODUCTS_NOT_SUPPORTED" | "NO_LIABILITY_ACCOUNTS" => "unsupported",
                        _ => "unavailable",
                    };
                    sharing = Some(obj! {"status" => status, "message" => e.message.as_str(), "code" => e.code.as_str(), "at" => at});
                }
            }
        }
        let mut item = item.clone();
        self.read_consent(&mut item, &access);
        self.fetch_statements(&item, &access);
        for row in self.latest_statements(&item_id) {
            let read = row.get("read").and_then(|r| r.as_deref()).and_then(|r| json::parse(r).ok()).unwrap_or_default();
            let (apr, min) = statements::statement_terms(&read);
            let account = row.get("account_id").cloned().flatten().unwrap_or_default();
            let have = terms.iter().find(|(k, _)| *k == account).map(|(_, t)| t.clone()).unwrap_or_default();
            if apr.is_some() || min.is_some() {
                let merged = DebtTerms { apr_pct: have.apr_pct.or(apr), min_payment: have.min_payment.or(min) };
                if let Some(x) = terms.iter_mut().find(|(k, _)| *k == account) { x.1 = merged; } else { terms.push((account, merged)); }
            }
        }

        let existing: HashMap<String, Envelope> = self.db.all().into_iter().map(|e| (format!("{}:{}", e.kind, e.id), e)).collect();
        let mut account_names: HashMap<String, String> = HashMap::new();
        let mut records: Vec<Envelope> = Vec::new();
        let mut stamp = util::now_ms();
        let mut put = |records: &mut Vec<Envelope>, kind: &str, data: Value, deleted: bool| {
            let id = data.str_or("id", "").to_string();
            let prior = existing.get(&format!("{kind}:{id}"));
            stamp = (stamp + 1).max(prior.map(|p| p.updated_at).unwrap_or(0) + 1);
            records.push(Envelope { kind: kind.into(), id, data, updated_at: stamp, deleted, seq: None });
        };

        for a in &accounts {
            let (kind, mapped) = map_account(a, &institution);
            let id = mapped.str_or("id", "").to_string();
            account_names.insert(s(a.get("account_id")), mapped.str_or("name", "").to_string());
            let prior = existing.get(&format!("{kind}:{id}"));
            let kept = prior.filter(|p| !p.deleted).map(|p| p.data.clone());
            let mut next = match &kept { Some(k) => { let mut n = k.clone(); n.set("balance", mapped.get("balance").cloned().unwrap_or_default()); n } None => mapped.clone() };
            let said = if kind == "debt" { terms.iter().find(|(k, _)| *k == s(a.get("account_id"))).map(|(_, t)| t.clone()) } else { None };
            if let Some(said) = said {
                let last: Option<(Option<f64>, Option<f64>)> = self.db.conn().query_row("SELECT apr, min FROM plaid_terms WHERE debt_id = ?", [&id], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten();
                let cur_apr = next.get("aprPct").and_then(Value::as_f64);
                if let Some(apr) = said.apr_pct {
                    if !cur_apr.is_some_and(|x| x != 0.0 && !x.is_nan()) || cur_apr == last.and_then(|l| l.0) { next.set("aprPct", apr); }
                }
                let cur_min = next.get("minPayment").and_then(Value::as_f64);
                if let Some(min) = said.min_payment {
                    if !cur_min.is_some_and(|x| x != 0.0 && !x.is_nan()) || cur_min == last.and_then(|l| l.1) { next.set("minPayment", min); }
                }
                self.db.conn().execute("INSERT OR REPLACE INTO plaid_terms (debt_id, apr, min) VALUES (?, ?, ?)", params![id, said.apr_pct, said.min_payment]).ok();
            }
            let changed = match &kept {
                None => true,
                Some(k) => k.get("balance") != next.get("balance") || k.get("aprPct") != next.get("aprPct") || k.get("minPayment") != next.get("minPayment"),
            };
            if changed { put(&mut records, &kind, next, false); }
        }

        let mut fresh: Vec<Value> = Vec::new();
        for t in added.iter().chain(modified.iter()) {
            let data = map_transaction(t, account_names.get(&s(t.get("account_id"))).map(String::as_str).unwrap_or(&institution));
            let id = data.str_or("id", "").to_string();
            match existing.get(&format!("transaction:{id}")).filter(|p| !p.deleted) {
                Some(prior) => {
                    let keep = &prior.data;
                    let mut d = data.clone();
                    d.set("categoryId", keep.get("categoryId").cloned().unwrap_or_default());
                    d.set("note", keep.get("note").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| "".into()));
                    d.set("reviewed", keep.get("reviewed").filter(|v| !v.is_null()).cloned().unwrap_or(Value::Bool(false)));
                    if keep.get("creditId").is_some_and(Value::truthy) {
                        d.set("creditId", keep.get("creditId").cloned().unwrap_or_default());
                        d.set("creditAmount", keep.get("creditAmount").cloned().unwrap_or_default());
                    }
                    if let Some(x) = keep.get("excluded") { d.set("excluded", x.clone()); }
                    if keep.get("suggestedBy").is_some_and(Value::truthy) {
                        d.set("suggestedBy", keep.get("suggestedBy").cloned().unwrap_or_default());
                        d.set("confidence", keep.get("confidence").cloned().unwrap_or_default());
                    }
                    // `categoryId: undefined` is left out of JSON, like the original.
                    if keep.get("categoryId").is_none() { if let Some(m) = d.as_object_mut() { m.remove("categoryId"); } }
                    put(&mut records, "transaction", d, false);
                    result.modified += 1;
                }
                None => fresh.push(data),
            }
        }
        for t in &added {
            if let Some(p) = t.get("pending_transaction_id").filter(|v| v.truthy()) {
                if let Some(e) = existing.get(&format!("transaction:plaid-{}", s(Some(p)))).filter(|e| !e.deleted) { put(&mut records, "transaction", e.data.clone(), true); }
            }
        }
        for id in &removed {
            if let Some(e) = existing.get(&format!("transaction:plaid-{id}")).filter(|e| !e.deleted) {
                put(&mut records, "transaction", e.data.clone(), true);
                result.removed += 1;
            }
        }
        if !fresh.is_empty() {
            if let Some(sg) = &self.suggester {
                let suggestions = sg.suggest(&fresh);
                for t in fresh.iter_mut() {
                    if let Some(sug) = suggestions.get(t.str_or("id", "")) { if sug.category.is_some() { *t = apply_suggestion(t, sug); } }
                }
            }
        }
        result.added += fresh.len();
        for t in fresh { put(&mut records, "transaction", t, false); }

        if !records.is_empty() { self.db.upsert(&records, "plaid").map_err(|e| PlaidError::new("DB", &e.to_string()))?; }
        let listed_accounts = if accounts.is_empty() { Self::col(&item, "accounts").unwrap_or_else(|| "[]".into()) } else {
            let named: Vec<Value> = accounts.iter().map(|a| {
                let mut o = Map::new();
                if let Some(n) = account_names.get(&s(a.get("account_id"))) { o.insert("name", n.as_str()); }
                let t = a.get("subtype").filter(|v| !v.is_null()).or(a.get("type"));
                if let Some(t) = t.filter(|v| !v.is_null()) { o.insert("type", t.clone()); }
                if let Some(m) = a.get("mask") { o.insert("mask", m.clone()); }
                Value::Object(o)
            }).collect();
            Value::Array(listed(&item, named)).to_json()
        };
        self.db.conn().execute("UPDATE plaid_items SET cursor = ?, last_sync = ?, last_error = NULL, accounts = ?, terms = ? WHERE item_id = ?",
            params![cursor, util::now_iso(), listed_accounts, sharing.map(|v| v.to_json()), item_id]).ok();
        self.recheck_statements(&item_id);
        Ok(())
    }

    /// What the bank has agreed to share, what it offers, and the kinds of account held there.
    fn read_consent(&self, item: &mut Row, access: &str) {
        let was = Self::col_json(item, "consent");
        let Ok(call) = self.require() else { return };
        let Ok(got) = call("/item/get", obj! {"access_token" => access}) else { return };
        let mut offered = was.as_ref().and_then(|w| w.get("offered")).cloned();
        let mut offered_at = was.as_ref().and_then(|w| w.get("offeredAt")).cloned();
        let stale = offered_at.as_ref().and_then(Value::as_str).and_then(util::parse_iso).is_none_or(|t| util::now_ms() - t > 7 * 86_400_000);
        if offered.is_none() || stale {
            let institution = got.get("item").and_then(|i| i.get("institution_id")).cloned().unwrap_or_default();
            let Ok(bank) = call("/institutions/get_by_id", obj! {"institution_id" => institution, "country_codes" => Value::Array(vec!["US".into()])}) else { return };
            offered = Some(bank.get("institution").and_then(|i| i.get("products")).cloned().unwrap_or(Value::Array(Vec::new())));
            offered_at = Some(util::now_iso().into());
        }
        let mut kinds = was.as_ref().and_then(|w| w.get("kinds")).cloned();
        if let Ok(held) = call("/accounts/get", obj! {"access_token" => access}) {
            let mut list: Vec<String> = held.get("accounts").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(|a| s(a.get("type"))).collect();
            list.sort();
            list.dedup();
            kinds = Some(Value::Array(list.into_iter().map(Value::from).collect()));
        }
        let mut state = obj! {"consented" => got.get("item").and_then(|i| i.get("consented_products")).cloned().unwrap_or(Value::Array(Vec::new()))};
        if let Some(o) = offered { state.set("offered", o); }
        if let Some(o) = offered_at { state.set("offeredAt", o); }
        if let Some(k) = kinds { state.set("kinds", k); }
        state.set("at", util::now_iso());
        let text = state.to_json();
        self.db.conn().execute("UPDATE plaid_items SET consent = ? WHERE item_id = ?", params![text, Self::col(item, "item_id")]).ok();
        item.insert("consent".into(), Some(text));
    }

    fn statement_rows(&self, sql: &str, p: &[&dyn rusqlite::ToSql]) -> Vec<HashMap<String, Option<String>>> {
        let conn = self.db.conn();
        let mut stmt = conn.prepare(sql).unwrap();
        let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        stmt.query_map(p, |r| {
            let mut m = HashMap::new();
            for (i, n) in names.iter().enumerate() {
                let v: rusqlite::types::Value = r.get(i)?;
                m.insert(n.clone(), match v { rusqlite::types::Value::Null => None, rusqlite::types::Value::Integer(x) => Some(x.to_string()), rusqlite::types::Value::Real(x) => Some(json::js_number(x)), rusqlite::types::Value::Text(t) => Some(t), rusqlite::types::Value::Blob(_) => None });
            }
            Ok(m)
        }).unwrap().filter_map(Result::ok).collect()
    }

    /// The latest statement read for each of a bank's accounts.
    fn latest_statements(&self, item_id: &str) -> Vec<HashMap<String, Option<String>>> {
        let rows = self.statement_rows("SELECT * FROM plaid_statements WHERE item_id = ? AND read IS NOT NULL ORDER BY year DESC, month DESC, posted DESC", &[&item_id]);
        let mut seen = HashSet::new();
        rows.into_iter().filter(|r| seen.insert(r.get("account_id").cloned().flatten())).collect()
    }

    fn fetch_statements(&self, item: &Row, access: &str) {
        let (Some(dir), Some(download)) = (&self.statements_dir, &self.download) else { return };
        let item_id = Self::col(item, "item_id").unwrap_or_default();
        let institution = Self::col(item, "institution").unwrap_or_default();
        for row in self.statement_rows("SELECT statement_id, file FROM plaid_statements WHERE item_id = ? AND (reader IS NULL OR reader <> ?)", &[&item_id, &READER_VERSION]) {
            let file = row.get("file").cloned().flatten();
            if let Some(f) = file.filter(|f| Path::new(f).exists()) {
                match (self.read_pdf)(Path::new(&f)) {
                    Ok(read) => { self.db.conn().execute("UPDATE plaid_statements SET read = ?, reader = ? WHERE statement_id = ?", params![read.to_json(), READER_VERSION, row.get("statement_id").cloned().flatten()]).ok(); }
                    Err(e) => (self.log)(&format!("A {institution} statement could not be read again: {e}")),
                }
            }
        }
        let state = Self::col_json(item, "statements");
        let asked = state.as_ref().and_then(|v| v.get("at")).and_then(Value::as_str).and_then(util::parse_iso);
        let consent = Self::col_json(item, "consent");
        let wants = wanted(consent.as_ref()).iter().any(|p| p == "statements");
        let status = state.as_ref().map(|v| v.str_or("status", "").to_string()).unwrap_or_default();
        let wait = if status == "unsupported" && !wants { 7 * 86_400_000 } else if status == "ok" { 12 * 3_600_000 } else { 0 };
        if let Some(a) = asked { if util::now_ms() - a < wait { return; } }
        let at = util::now_iso();
        let Ok(call) = self.require() else { return };
        let next_state = match call("/statements/list", obj! {"access_token" => access}) {
            Ok(list) => {
                let seen: HashSet<String> = self.statement_rows("SELECT statement_id FROM plaid_statements WHERE item_id = ?", &[&item_id]).into_iter().filter_map(|r| r.get("statement_id").cloned().flatten()).collect();
                let folder = dir.join(crate::regex::Regex::of("[^A-Za-z0-9]+", "g").replace(&institution, "-"));
                let accounts = list.get("accounts").and_then(Value::as_array).cloned().unwrap_or_default();
                for account in &accounts {
                    let mut newest = account.get("statements").and_then(Value::as_array).cloned().unwrap_or_default();
                    newest.sort_by(|a, b| {
                        let (ay, by) = (num(a.get("year")), num(b.get("year")));
                        let (am, bm) = (num(a.get("month")), num(b.get("month")));
                        (by - ay).partial_cmp(&0.0).unwrap().then((bm - am).partial_cmp(&0.0).unwrap()).then(s(b.get("date_posted")).cmp(&s(a.get("date_posted"))))
                    });
                    newest.truncate(3);
                    for st in newest {
                        let sid = s(st.get("statement_id"));
                        if seen.contains(&sid) { continue; }
                        let mask = account.get("account_mask").filter(|v| !v.is_null()).map(|v| s(Some(v))).unwrap_or_else(|| { let id = s(account.get("account_id")); id.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect() });
                        let file = folder.join(format!("{mask}-{}-{:02}.pdf", json::js_number(num(st.get("year"))), num(st.get("month")) as i64));
                        let read: Option<Value> = (|| {
                            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
                            let bytes = download(&sid, access).map_err(|e| e.message)?;
                            util::write_private(&file, &bytes).map_err(|e| e.to_string())?;
                            (self.read_pdf)(&file)
                        })().map_err(|e| (self.log)(&format!("A {institution} statement could not be read: {e}"))).ok();
                        self.db.conn().execute("INSERT OR REPLACE INTO plaid_statements (statement_id, item_id, account_id, mask, year, month, posted, file, read, fetched_at, reader) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                            params![sid, item_id, s(account.get("account_id")), account.get("account_mask").and_then(Value::as_str), st.get("year").and_then(Value::as_f64), st.get("month").and_then(Value::as_f64), st.get("date_posted").and_then(Value::as_str), file.display().to_string(), read.map(|r| r.to_json()), at, READER_VERSION]).ok();
                    }
                }
                let mut posted: Vec<String> = accounts.iter().flat_map(|a| a.get("statements").and_then(Value::as_array).cloned().unwrap_or_default())
                    .map(|x| x.get("date_posted").filter(|v| v.truthy()).map(|v| s(Some(v))).unwrap_or_else(|| format!("{}-{:02}-28", json::js_number(num(x.get("year"))), num(x.get("month")) as i64))).collect();
                posted.sort();
                let mut refreshed = state.as_ref().and_then(|v| v.get("refreshed")).and_then(Value::as_str).map(str::to_string);
                if let Some(newest) = posted.last() {
                    let newest_ms = util::parse_iso(newest).unwrap_or(0);
                    let refreshed_ms = util::parse_iso(refreshed.as_deref().unwrap_or("1970-01-01")).unwrap_or(0);
                    if util::now_ms() - newest_ms > 35 * 86_400_000 && util::now_ms() - refreshed_ms > 7 * 86_400_000 {
                        let from = util::iso(newest_ms + 86_400_000)[..10].to_string();
                        match call("/statements/refresh", obj! {"access_token" => access, "start_date" => from, "end_date" => at[..10].to_string()}) {
                            Ok(_) => refreshed = Some(at.clone()),
                            Err(e) => (self.log)(&format!("{institution}'s newer statements could not be asked for: {}", e.message)),
                        }
                    }
                }
                let mut st = obj! {"status" => "ok", "at" => at.as_str()};
                if let Some(r) = refreshed { st.set("refreshed", r); }
                st
            }
            Err(e) => {
                if e.code == "ADDITIONAL_CONSENT_REQUIRED" || e.code == "ITEM_LOGIN_REQUIRED" {
                    obj! {"status" => if wants { "consent" } else { "unsupported" }, "at" => at.as_str()}
                } else {
                    let status = if e.code == "PRODUCTS_NOT_SUPPORTED" || e.code == "INVALID_PRODUCT" { "unsupported" } else { "unavailable" };
                    obj! {"status" => status, "message" => e.message.as_str(), "code" => e.code.as_str(), "at" => at.as_str()}
                }
            }
        };
        self.db.conn().execute("UPDATE plaid_items SET statements = ? WHERE item_id = ?", params![next_state.to_json(), item_id]).ok();
    }

    /// Sets each account's latest statement beside what the records say now.
    fn recheck_statements(&self, item_id: &str) {
        let rows = self.latest_statements(item_id);
        if rows.is_empty() { return; }
        let records = self.db.all();
        for row in rows {
            let account = row.get("account_id").cloned().flatten().unwrap_or_default();
            let Some(record) = records.iter().find(|e| (e.kind == "debt" || e.kind == "account") && e.id == format!("plaid-{account}")) else { continue };
            let name = record.data.str_or("name", "");
            let own: Vec<Value> = records.iter().filter(|e| e.kind == "transaction" && e.data.get("account").and_then(Value::as_str) == Some(name)).map(|e| e.data.clone()).collect();
            let read = row.get("read").cloned().flatten().and_then(|r| json::parse(&r).ok()).unwrap_or_default();
            let checks = statements::check_statement(&read, record.kind == "debt", record.data.get("balance").and_then(Value::as_f64).unwrap_or(0.0), &own);
            self.db.conn().execute("UPDATE plaid_statements SET checks = ? WHERE statement_id = ?", params![checks.to_json(), row.get("statement_id").cloned().flatten()]).ok();
        }
    }

    fn run_sync(&self) -> SyncResult {
        let mut result = SyncResult::default();
        for item in self.items() {
            if let Err(e) = self.sync_item(&item, &mut result) {
                let msg = format!("{}: {}", e.code, e.message);
                result.errors.push(format!("{}: {msg}", Self::col(&item, "institution").unwrap_or_default()));
                self.db.conn().execute("UPDATE plaid_items SET last_error = ? WHERE item_id = ?", params![msg, Self::col(&item, "item_id")]).ok();
            }
        }
        (self.log)(&format!("Plaid sync: +{} ~{} -{}{}", result.added, result.modified, result.removed, if result.errors.is_empty() { String::new() } else { format!(" errors: {}", result.errors.join("; ")) }));
        result
    }

    /// Syncs every connected bank, one sync at a time; a bank linked during a sync gets a sync of its own after.
    pub fn sync(&self) -> SyncResult {
        let mut st = self.sync.lock().unwrap();
        if st.running {
            if st.new_items { st.again = true; }
            let round = st.generation;
            while st.running && st.generation == round { st = self.done.wait(st).unwrap(); }
            if st.running || st.again { drop(st); return self.sync(); }
            return st.last.clone().unwrap_or_default();
        }
        st.running = true;
        st.new_items = false;
        st.again = false;
        drop(st);
        let result = self.run_sync();
        let mut st = self.sync.lock().unwrap();
        st.running = false;
        st.generation += 1;
        st.last = Some(result.clone());
        let again = st.again;
        drop(st);
        self.done.notify_all();
        if again { return self.sync(); }
        result
    }

    pub fn remove(&self, item_id: &str) -> Result<(), PlaidError> {
        let item = self.items().into_iter().find(|i| Self::col(i, "item_id").as_deref() == Some(item_id)).ok_or_else(|| PlaidError::new("NOT_FOUND", "That bank connection no longer exists."))?;
        let result = open(&Self::col(&item, "access_token").unwrap_or_default(), &self.k()).and_then(|access| self.require()?("/item/remove", obj! {"access_token" => access}));
        self.db.conn().execute("DELETE FROM plaid_items WHERE item_id = ?", [item_id]).ok();
        result.map(|_| ())
    }

    pub fn status(&self) -> Value {
        let items: Vec<Value> = self.items().iter().map(|i| {
            let consent = Self::col_json(i, "consent");
            let not_shared: Vec<Value> = match &consent {
                Some(c) => { let consented = strings(c.get("consented")).unwrap_or_default(); wanted(Some(c)).into_iter().filter(|p| p != "statements" && !consented.contains(p)).map(Value::from).collect() }
                None => Vec::new(),
            };
            let item_id = Self::col(i, "item_id").unwrap_or_default();
            let statements = Self::col_json(i, "statements").map(|mut st| {
                let latest: Vec<Value> = self.latest_statements(&item_id).iter().map(|r| {
                    let n = |k: &str| r.get(k).cloned().flatten().and_then(|x| x.parse::<f64>().ok()).map(Value::from).unwrap_or(Value::Null);
                    obj! {
                        "mask" => r.get("mask").cloned().flatten().map(Value::from).unwrap_or(Value::Null), "year" => n("year"), "month" => n("month"),
                        "read" => r.get("read").cloned().flatten().and_then(|x| json::parse(&x).ok()).unwrap_or(Value::Null),
                        "checks" => r.get("checks").cloned().flatten().and_then(|x| json::parse(&x).ok()).unwrap_or(Value::Array(Vec::new())),
                    }
                }).collect();
                st.set("latest", Value::Array(latest));
                st
            });
            obj! {
                "id" => item_id.as_str(), "institution" => Self::col(i, "institution"), "lastSync" => Self::col(i, "last_sync"), "error" => Self::col(i, "last_error"),
                "accounts" => Self::col_json(i, "accounts").unwrap_or(Value::Array(Vec::new())),
                "terms" => Self::col_json(i, "terms").unwrap_or(Value::Null),
                "notShared" => Value::Array(not_shared),
                "statements" => statements.unwrap_or(Value::Null),
            }
        }).collect();
        obj! {"configured" => self.call.is_some(), "env" => self.cfg.as_ref().map(|c| c.env.clone()), "linking" => !self.pending.lock().unwrap().is_empty(), "items" => Value::Array(items)}
    }
}

/// A bank's accounts for its row: the ones this sync named, and the ones it already listed that weren't.
fn listed(item: &Row, named: Vec<Value>) -> Vec<Value> {
    let before: Vec<Value> = Plaid::col_json(item, "accounts").and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let mut out = named.clone();
    for b in before {
        if !named.iter().any(|n| n.get("mask") == b.get("mask") && n.get("type") == b.get("type")) { out.push(b); }
    }
    out
}

/// `/api/plaid…` and `/api/categorize…`.
pub fn route(plaid: &Arc<Plaid>, suggester: &Arc<Suggester>, db: &Db, req: &Request) -> Response {
    let path = req.path.as_str();
    let method = req.method.as_str();
    let result: Result<Response, PlaidError> = (|| {
        if method == "GET" && path == "/api/plaid" {
            let waiting = db.of_type("transaction").iter().filter(|e| e.data.get("reviewed") == Some(&Value::Bool(false))).count();
            let mut st = plaid.status();
            st.set("classifier", suggester.status());
            st.set("toReview", waiting);
            return Ok(Response::json(200, &st));
        }
        if method == "POST" && path == "/api/plaid/link" {
            let body = json::parse(std::str::from_utf8(&req.body).unwrap_or("")).unwrap_or(Value::obj());
            let item = body.get("item").and_then(Value::as_str).map(str::to_string);
            return Ok(Response::json(200, &plaid.create_link(item.as_deref(), body.get("statements") == Some(&Value::Bool(true)))?));
        }
        if method == "POST" && path.starts_with("/api/plaid/link/") && path.ends_with("/complete") {
            let token = &path["/api/plaid/link/".len()..path.len() - "/complete".len()];
            if !token.is_empty() && !token.contains('/') {
                let token = percent_decode(token).unwrap_or_default();
                return Ok(Response::json(200, &obj! {"added" => plaid.complete_link(&token)?}));
            }
        }
        if method == "POST" && path == "/api/plaid/sync" { return Ok(Response::json(200, &plaid.sync().to_value())); }
        if method == "DELETE" && path.starts_with("/api/plaid/items/") {
            let id = &path["/api/plaid/items/".len()..];
            if !id.is_empty() && !id.contains('/') {
                plaid.remove(&percent_decode(id).unwrap_or_default())?;
                return Ok(Response::json(200, &obj! {"ok" => true}));
            }
        }
        if method == "POST" && path == "/api/categorize/resuggest" { return Ok(Response::json(200, &obj! {"changed" => suggester.resuggest()})); }
        Ok(Response::error(404, "not found"))
    })();
    match result {
        Ok(r) => r,
        Err(e) => Response::json(if e.code == "NOT_CONFIGURED" { 503 } else { 502 }, &obj! {"error" => e.message.as_str(), "code" => e.code.as_str()}),
    }
}

#[cfg(test)]
mod tests;
