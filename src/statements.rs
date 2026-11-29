//! A bank's statement, read: what it says a card or an account stood at when the period closed, so the records
//! can be checked against it, and a card's rate and minimum taken from it when the bank reports none any other
//! way. `plaid.rs` fetches the PDFs; this reads their text (from `pdftotext`, a system program).

use crate::json::{Map, Value};
use crate::obj;
use crate::regex::Regex;

/// Raise whenever `read_statement` changes what it reads: statements kept from an earlier reader are read
/// again from their PDFs on the next sync.
pub const READER_VERSION: i64 = 2;

/// A PDF's text in reading order, from `pdftotext` (poppler).
pub fn pdf_text(file: &std::path::Path) -> Result<String, String> {
    let out = std::process::Command::new("pdftotext").args(["-layout", "-enc", "UTF-8"]).arg(file).arg("-").output().map_err(|e| e.to_string())?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_string()); }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

const MONEY: &str = r"-?\(?\$?\s?\d[\d,]*\.\d{2}\)?(?:\s?CR)?-?";
const DATE: &str = r"\d{1,2}\/\d{1,2}\/\d{2,4}";
const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// `Number.parseFloat`: the longest number at the start.
fn parse_float(s: &str) -> Option<f64> {
    let t = s.trim_start();
    let mut end = 0;
    let b = t.as_bytes();
    if end < b.len() && (b[end] == b'-' || b[end] == b'+') { end += 1; }
    let digits_start = end;
    while end < b.len() && b[end].is_ascii_digit() { end += 1; }
    if end < b.len() && b[end] == b'.' { end += 1; while end < b.len() && b[end].is_ascii_digit() { end += 1; } }
    if end == digits_start || (end == digits_start + 1 && b[digits_start] == b'.') { return None; }
    t[..end].parse().ok()
}

/// "$1,400.75", "(12.00)", "25.00 CR", "-25.00": a credit comes back negative.
fn money(raw: Option<&str>) -> Option<f64> {
    let raw = raw?;
    if raw.is_empty() { return None; }
    let s = Regex::of(r"[$,\s]", "g").replace(raw, "");
    let n = parse_float(&Regex::of(r"[()\-]|CR", "gi").replace(&s, ""))?;
    if !n.is_finite() { return None; }
    Some(if Regex::of(r"^-|^\(|-$|CR$", "i").is_match(&s) { -n } else { n })
}

fn iso(y: i64, m: i64, d: i64) -> String { format!("{y}-{m:02}-{d:02}") }

/// "11/09/26", "11/09/2026".
fn slash_date(raw: Option<&str>) -> Option<String> {
    let m = Regex::of(r"^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$", "").captures(raw?)?;
    let y: i64 = m.str(3).parse().ok()?;
    let year = if y < 100 { 2000 + y } else { y };
    Some(iso(year, m.str(1).parse().ok()?, m.str(2).parse().ok()?))
}

/// "November 9" with a year.
fn word_date(raw: &str, year: i64) -> Option<String> {
    let m = Regex::of(r"^([A-Za-z]{3,9})\.?\s+(\d{1,2})$", "").captures(raw)?;
    let month = MONTHS.iter().position(|x| *x == m.str(1)[..3].to_lowercase())?;
    Some(iso(year, month as i64 + 1, m.str(2).parse().ok()?))
}

/// A date written either way: "11/09/2026" or "November 9, 2026".
fn any_date(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim();
    if let Some(d) = slash_date(Some(text)) { return Some(d); }
    let words = Regex::of(r"^([A-Za-z]{3,9}\.?\s+\d{1,2}),?\s+(\d{4})$", "").captures(text)?;
    word_date(&words.str(1), words.str(2).parse().ok()?)
}

/// The first amount that follows a label, on its line or the next.
fn amount_after(text: &str, label: &str) -> Option<f64> {
    let re = Regex::of(&format!(r"(?:{label})[^\d$()\-\n]{{0,40}}\n?[^\d$()\-\n]{{0,24}}({MONEY})"), "i");
    let m = re.captures(text)?;
    money(m.get(1).as_deref())
}

/// The first date that follows a label.
fn date_after(text: &str, label: &str) -> Option<String> {
    let re = Regex::of(&format!(r"(?:{label})[^\dA-Za-z\n]{{0,12}}\n?\s*({DATE}|[A-Z][a-z]{{2,8}}\.? \d{{1,2}},? \d{{4}})"), "i");
    any_date(re.captures(text)?.get(1).as_deref())
}

fn period(text: &str) -> (Option<String>, Option<String>) {
    let slash = Regex::of(&format!(r"(?:Opening\/Closing\s*Date|Statement Period|Billing (?:Cycle|Period))[^\d\n]{{0,24}}({DATE})\s*(?:-|–|to|through)\s*({DATE})"), "i");
    if let Some(m) = slash.captures(text) { return (slash_date(m.get(1).as_deref()), slash_date(m.get(2).as_deref())); }
    let words = Regex::of(r"([A-Z][a-z]{2,8}\.? \d{1,2})(?:, (\d{4}))?\s*(?:-|–|to|through)\s*([A-Z][a-z]{2,8}\.? \d{1,2}), (\d{4})", "");
    if let Some(m) = words.captures(text) {
        let y4: i64 = m.str(4).parse().unwrap_or(0);
        let closing = word_date(&m.str(3), y4);
        let first_year = m.get(2).and_then(|y| y.parse().ok()).unwrap_or(y4);
        let mut opening = word_date(&m.str(1), first_year);
        if let (Some(o), Some(c)) = (&opening, &closing) {
            if m.get(2).is_none() && o > c { opening = word_date(&m.str(1), y4 - 1); }
        }
        return (opening, closing);
    }
    let closing = date_after(text, "(?:Statement )?Closing Date");
    let days = Regex::of(r"Days in Billing (?:Cycle|Period)[^\d\n]{0,12}(\d{1,2})", "i").captures(text).map(|c| c.str(1))
        .or_else(|| Regex::of(r"(\d{1,2})\s+Days in Billing (?:Cycle|Period)", "i").captures(text).map(|c| c.str(1)))
        .and_then(|d| d.parse::<i64>().ok());
    if let (Some(c), Some(days)) = (&closing, days) {
        if days > 0 {
            let ms = crate::util::parse_iso(&format!("{c}T12:00:00Z")).unwrap_or(0) - (days - 1) * 86_400_000;
            return (Some(crate::util::iso(ms)[..10].to_string()), closing);
        }
    }
    (None, closing)
}

/// The rows of a card statement's interest table (see the notes in the Node original): a short name, a rate,
/// then only figures.
fn rates(text: &str) -> Vec<Value> {
    let heads = Regex::of(r"Interest Charge Calculation|^\s*INTEREST CHARGES\s*$|Your Annual Percentage Rate \(APR\)", "gim").captures_all(text);
    let Some(last) = heads.last() else { return Vec::new() };
    let chars: Vec<char> = text.chars().collect();
    let from = last.start();
    let rest: String = chars[from..(from + 2000).min(chars.len())].iter().collect();
    let end = Regex::of(r"Days in Billing (?:Cycle|Period)|APR Type Definitions", "i").search(&rest);
    let body: String = if end > 0 { rest.chars().take(end as usize + 40).collect() } else { rest.clone() };
    let row = Regex::of(r"^\s*([A-Za-z][A-Za-z0-9 &/'-]{2,44}?)\s+(\d{1,2}\.\d{2,4})\s?%\s*((?:\(?[vdfVDF]\)?\s*)*)(.*)$", "");
    let only_figures = Regex::of(&format!(r"^(?:(?:{MONEY}|-\s*0\s*-|{DATE})\s*)+$"), "");
    let figure = Regex::of(&format!(r"{MONEY}|-\s*0\s*-"), "g");
    let nothing = Regex::of(r"^-\s*0\s*-$", "");
    let mut out: Vec<Value> = Vec::new();
    for line in body.split('\n') {
        let Some(m) = row.captures(line) else { continue };
        let figures = m.str(4).trim().to_string();
        if !figures.is_empty() && !only_figures.is_match(&figures) { continue; }
        let amounts: Vec<Option<f64>> = figure.captures_all(&figures).iter().map(|x| { let w = x.whole(); if nothing.is_match(&w) { Some(0.0) } else { money(Some(&w)) } }).collect();
        let until = slash_date(Regex::of(DATE, "").captures(&figures).map(|c| c.whole()).as_deref());
        let mut r = Map::new();
        r.insert("name", Regex::of(r"\s+", "g").replace(&m.str(1), " ").trim());
        r.insert("aprPct", m.str(2).parse::<f64>().unwrap_or(f64::NAN));
        if let Some(Some(b)) = amounts.first() { r.insert("balance", b.abs()); }
        if let Some(Some(i)) = amounts.get(1) { r.insert("interest", i.abs()); }
        if let Some(u) = until { r.insert("until", u); }
        out.push(Value::Object(r));
    }
    let key = |v: &Value| (v.str_or("name", "").to_lowercase(), v.get("aprPct").and_then(Value::as_f64).unwrap_or(f64::NAN));
    let mut kept: Vec<Value> = Vec::new();
    for r in out {
        let (n, a) = key(&r);
        if !kept.iter().any(|x| { let (n2, a2) = key(x); n2 == n && a2 == a }) { kept.push(r); }
    }
    kept
}

/// What a statement's text states (`StatementRead`; undefined fields are left out).
pub fn read_statement(text: &str) -> Value {
    let card = Regex::of(r"Minimum Payment Due|Interest Charge Calculation|Credit (?:Line|Limit)", "i").is_match(text);
    let (opening, closing) = period(text);
    let mut out = Map::new();
    out.insert("kind", if card { "card" } else { "account" });
    if let Some(o) = opening { out.insert("opening", o); }
    if let Some(c) = closing { out.insert("closing", c); }
    let mut put = |k: &str, v: Option<f64>| if let Some(v) = v { out.insert(k, v); };
    if !card {
        put("previousBalance", amount_after(text, r"Beginning balance(?: on [A-Za-z]+ \d{1,2}, \d{4})?"));
        put("newBalance", amount_after(text, r"Ending balance(?: on [A-Za-z]+ \d{1,2}, \d{4})?"));
        out.insert("rates", Value::Array(Vec::new()));
        return Value::Object(out);
    }
    put("previousBalance", amount_after(text, "Previous Balance"));
    put("newBalance", amount_after(text, "New Balance(?: Total)?"));
    put("payments", amount_after(text, "Payments? (?:and|,) (?:Other )?Credits|Payment, Credits").map(f64::abs));
    put("purchases", amount_after(text, "Purchases(?: and Adjustments)?").map(f64::abs));
    put("fees", amount_after(text, "Fees Charged").map(f64::abs));
    put("interest", amount_after(text, "Interest Charged").map(f64::abs));
    put("minimumDue", amount_after(text, "(?:Total )?Minimum Payment Due").map(f64::abs));
    if let Some(d) = date_after(text, "Payment Due Date") { out.insert("dueDate", d); }
    out.insert("rates", Value::Array(rates(text)));
    Value::Object(out)
}

fn round2(n: f64) -> f64 { crate::plaid::js_round(n * 100.0) / 100.0 }

/// The rate and minimum a card statement gives a debt: rates weighted by the balance each applied to, else the
/// one on purchases; the minimum when it's more than nothing.
pub fn statement_terms(read: &Value) -> (Option<f64>, Option<f64>) {
    if read.str_or("kind", "") != "card" { return (None, None); }
    let rates = read.get("rates").and_then(Value::as_array).cloned().unwrap_or_default();
    let bal = |r: &Value| r.get("balance").and_then(Value::as_f64).unwrap_or(0.0);
    let apr = |r: &Value| r.get("aprPct").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let carried: Vec<&Value> = rates.iter().filter(|r| bal(r) > 0.0).collect();
    let total = carried.iter().fold(0.0, |n, r| n + bal(r));
    let rate = if total > 0.0 { Some(carried.iter().fold(0.0, |n, r| n + apr(r) * bal(r)) / total) } else {
        rates.iter().find(|r| Regex::of("purchase", "i").is_match(r.str_or("name", ""))).map(apr).or_else(|| rates.first().map(apr))
    };
    let min = read.get("minimumDue").and_then(Value::as_f64).filter(|m| *m > 0.0);
    (rate.map(round2), min)
}

/// A statement's figures beside the same figures from the records: the balance when the period closed, and for
/// a card the period's payments, purchases and interest.
pub fn check_statement(read: &Value, owed: bool, balance: f64, transactions: &[Value]) -> Value {
    let mut out = Vec::new();
    let Some(closing) = read.get("closing").and_then(Value::as_str) else { return Value::Array(out) };
    let spent = |t: &Value| t.str_or("kind", "") == "expense";
    let amount = |t: &Value| t.get("amount").and_then(Value::as_f64).unwrap_or(0.0);
    let date = |t: &Value| t.str_or("date", "").to_string();
    let row = |what: &str, statement: f64, ledger: f64| obj! {"what" => what, "statement" => round2(statement), "ledger" => ledger};
    if let Some(nb) = read.get("newBalance").and_then(Value::as_f64) {
        let mut then = balance;
        for t in transactions { if date(t).as_str() > closing { then += (if spent(t) { -1.0 } else { 1.0 }) * (if owed { 1.0 } else { -1.0 }) * amount(t); } }
        out.push(row("balance", nb, round2(then)));
    }
    let opening = read.get("opening").and_then(Value::as_str);
    if read.str_or("kind", "") != "card" || opening.is_none() { return Value::Array(out); }
    let opening = opening.unwrap();
    let within: Vec<&Value> = transactions.iter().filter(|t| { let d = date(t); d.as_str() >= opening && d.as_str() <= closing }).collect();
    let words = |t: &Value| format!("{} {} {}", t.str_or("payee", ""), t.str_or("plaidName", ""), t.str_or("plaidCategory", ""));
    let charge = |t: &Value| Regex::of("interest", "i").is_match(&words(t)) && spent(t);
    let fee = |t: &Value| Regex::of(r"\bfees?\b|BANK_FEES", "i").is_match(&words(t)) && spent(t) && !charge(t);
    let sum = |rows: Vec<&&Value>| round2(rows.iter().fold(0.0, |n, t| n + amount(t)));
    if let Some(p) = read.get("payments").and_then(Value::as_f64) { out.push(row("payments", p, sum(within.iter().filter(|t| !spent(t)).collect()))); }
    if let Some(p) = read.get("purchases").and_then(Value::as_f64) { out.push(row("purchases", p, sum(within.iter().filter(|t| spent(t) && !charge(t) && !fee(t)).collect()))); }
    if let Some(i) = read.get("interest").and_then(Value::as_f64) { out.push(row("interest", i, sum(within.iter().filter(|t| charge(t)).collect()))); }
    Value::Array(out)
}
