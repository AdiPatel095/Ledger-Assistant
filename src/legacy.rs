//! Maps the old Ledger web app's saved plan (LedgerAutomated `app_states.planner`, version 3) to records, and
//! `ledger import-legacy [old ledger.db] [--force]` to bring it in. Its accounts and transactions were Plaid
//! sandbox data and are not imported.

use crate::db::{Db, Envelope};
use crate::json::{self, Map, Value};

fn category_symbol(k: &str) -> Option<&'static str> {
    Some(match k {
        "housing" => "house", "food" | "groceries" => "cart", "dining" => "fork.knife", "transport" | "transportation" => "car",
        "utilities" => "bolt", "healthcare" | "health" => "heart", "travel" => "airplane", "family" => "figure.and.child.holdinghands",
        "childcare" => "stroller", "insurance" => "shield", "shopping" => "bag", "entertainment" => "popcorn", "other" => "ellipsis.circle",
        _ => return None,
    })
}

fn account_kind(k: &str) -> &'static str {
    match k {
        "taxable" | "brokerage" => "brokerage", "retirement" | "401k" | "ira" => "retirement", "hsa" => "hsa",
        "home" | "property" => "property", "cash" | "savings" => "savings", "checking" => "checking", _ => "other",
    }
}

/// `Number(v)` for the old app's loosely typed values.
fn js_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => if *b { 1.0 } else { 0.0 },
        Some(Value::Number(n)) => *n,
        Some(Value::String(s)) => crate::investments::js::js_number_from(s).unwrap_or(f64::NAN),
        Some(Value::Array(a)) => if a.is_empty() { 0.0 } else if a.len() == 1 { js_number(a.first()) } else { f64::NAN },
        Some(Value::Object(_)) => f64::NAN,
    }
}

fn num(v: Option<&Value>, fallback: f64) -> f64 {
    if let Some(Value::Number(n)) = v { if n.is_finite() { return *n; } }
    let n = js_number(v);
    if n == 0.0 || n.is_nan() { fallback } else { n }
}

fn yearly(o: Option<&Value>, scale: f64) -> Option<Value> {
    let m = o?.as_object()?;
    let mut out = Map::new();
    for (k, v) in m.iter() {
        let n = js_number(Some(v));
        let empty = matches!(v, Value::Null) || v.as_str() == Some("");
        if k.len() == 4 && k.bytes().all(|b| b.is_ascii_digit()) && !empty && n.is_finite() { out.insert(k.clone(), n * scale); }
    }
    if out.is_empty() { None } else { Some(Value::Object(out)) }
}

fn year(v: Option<&Value>) -> Option<f64> {
    match v { None | Some(Value::Null) => None, Some(Value::String(s)) if s.is_empty() => None, other => { let n = js_number(other); if n.is_finite() { Some(n.trunc()) } else { None } } }
}

fn s(v: Option<&Value>, fallback: &str) -> String {
    match v { None | Some(Value::Null) => fallback.to_string(), Some(x) => json::js_string(x) }
}

pub fn map_legacy_planner(planner: &Value, now: i64, current_year: i64) -> Vec<Envelope> {
    let mut out: Vec<Envelope> = Vec::new();
    let mut add = |kind: &str, data: Value| out.push(Envelope { kind: kind.into(), id: s(data.get("id"), ""), data, updated_at: now, deleted: false, seq: None });
    let empty = Value::obj();
    let taxes = planner.get("taxes").unwrap_or(&empty);
    let projection = planner.get("projection").unwrap_or(&empty);
    let assets = planner.get("assets").unwrap_or(&empty);
    let scenarios = planner.get("scenarios").and_then(Value::as_array).cloned().unwrap_or_default();
    let opt = |v: Option<f64>| v.map(Value::from).unwrap_or(Value::Null);
    let pick = |a: Option<&Value>, b: Option<&Value>| -> Option<Value> { a.filter(|v| !v.is_null()).or(b).cloned() };
    add("settings", crate::obj! {
        "id" => "settings",
        "federalTaxPct" => num(taxes.get("federalEffectivePct"), 18.0),
        "stateTaxPct" => num(pick(taxes.get("stateTaxPct"), planner.get("income").and_then(|i| i.get("stateTaxPct"))).as_ref(), 0.0),
        "ficaPct" => if taxes.get("ficaEnabled") == Some(&Value::Bool(false)) { 0.0 } else { num(taxes.get("ficaPct"), 7.65) },
        "inflationPct" => num(pick(projection.get("inflationPct"), planner.get("budget").and_then(|b| b.get("inflationPct"))).as_ref(), 3.0),
        "cashReserveTarget" => num(assets.get("cashReserveTarget"), 20000.0),
        "projectionEndYear" => year(projection.get("endYear")).unwrap_or((current_year + 30) as f64),
        "retirementSpendMonthly" => num(projection.get("retirementSpendMonthly"), 5000.0),
        "safeWithdrawalPct" => num(projection.get("safeWithdrawalPct"), 4.0),
        "activeScenarioId" => pick(planner.get("activeScenarioId"), scenarios.first().and_then(|x| x.get("id"))).unwrap_or(Value::Null),
        "debtStrategy" => "avalanche", "extraDebtPayment" => 0,
    });
    for src in planner.get("income").and_then(|i| i.get("sources")).and_then(Value::as_array).cloned().unwrap_or_default() {
        add("income", crate::obj! {
            "id" => s(src.get("id"), ""), "name" => s(src.get("name"), "Income"), "annual" => num(src.get("baseAnnual"), 0.0), "growthPct" => num(src.get("growthPct"), 3.0),
            "bonus" => num(src.get("bonusAnnual"), 0.0), "startYear" => year(src.get("startYear")).unwrap_or(current_year as f64), "endYear" => opt(year(src.get("endYear"))),
            "enabled" => src.get("enabled") != Some(&Value::Bool(false)) && num(src.get("baseAnnual"), 0.0) > 0.0,
            "overrides" => yearly(src.get("overrides"), 1.0).unwrap_or(Value::Null),
        });
    }
    for (i, c) in planner.get("budget").and_then(|b| b.get("categories")).and_then(Value::as_array).cloned().unwrap_or_default().into_iter().enumerate() {
        let id = s(c.get("id"), "undefined");
        let symbol = category_symbol(&id).or_else(|| category_symbol(&s(c.get("name"), "undefined").to_lowercase())).unwrap_or("tag");
        add("category", crate::obj! {
            "id" => id.as_str(), "name" => s(c.get("name"), &id), "symbol" => symbol, "color" => i, "monthlyBudget" => num(c.get("monthly"), 0.0),
            "growthPct" => num(c.get("growthPct"), 3.0), "archived" => false, "sortOrder" => i, "overrides" => yearly(c.get("overrides"), 1.0 / 12.0).unwrap_or(Value::Null),
        });
    }
    for (i, a) in assets.get("accounts").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().enumerate() {
        add("account", crate::obj! {
            "id" => s(a.get("id"), ""), "name" => s(a.get("name"), "Account"), "kind" => account_kind(&s(a.get("type"), "undefined")),
            "balance" => num(a.get("balance"), 0.0), "returnPct" => num(a.get("returnPct"), 6.0), "annualContribution" => num(a.get("annualContribution"), 0.0),
            "contributionGrowthPct" => num(a.get("contributionGrowthPct"), 0.0), "archived" => a.get("enabled") == Some(&Value::Bool(false)), "sortOrder" => i + 10,
            "contributionOverrides" => yearly(a.get("contributionOverrides"), 1.0).unwrap_or(Value::Null),
        });
    }
    for (i, sc) in scenarios.iter().enumerate() {
        let ret = match sc.get("returnPct") { None => Value::Null, Some(Value::String(x)) if x.is_empty() => Value::Null, other => num(other, 0.0).into() };
        add("scenario", crate::obj! {"id" => s(sc.get("id"), ""), "name" => s(sc.get("name"), "Scenario"), "incomePct" => num(sc.get("incomePct"), 0.0), "spendPct" => num(sc.get("spendPct"), 0.0),
            "returnPct" => ret, "notes" => s(sc.get("notes"), ""), "sortOrder" => i});
    }
    for d in planner.get("debts").and_then(Value::as_array).cloned().unwrap_or_default() {
        let apr = pick(pick(d.get("aprPct"), d.get("apr")).as_ref(), d.get("ratePct"));
        let min = pick(d.get("minPayment"), d.get("payment"));
        add("debt", crate::obj! {"id" => s(d.get("id"), ""), "name" => s(d.get("name"), "Debt"), "kind" => "other", "balance" => num(d.get("balance"), 0.0),
            "aprPct" => num(apr.as_ref(), 0.0), "minPayment" => num(min.as_ref(), 0.0), "archived" => false});
    }
    for e in planner.get("lifeEvents").and_then(Value::as_array).cloned().unwrap_or_default() {
        let amount = num(pick(e.get("amount"), e.get("cost")).as_ref(), 0.0);
        let Some(y) = year(pick(e.get("year"), e.get("startYear")).as_ref()) else { continue };
        add("lifeEvent", crate::obj! {"id" => s(e.get("id"), ""), "name" => s(e.get("name"), "Life event"), "symbol" => "sparkles", "year" => y, "amount" => amount.abs(),
            "kind" => if amount < 0.0 || e.get("kind").and_then(Value::as_str) == Some("income") { "income" } else { "expense" },
            "years" => num(pick(e.get("years"), e.get("durationYears")).as_ref(), 1.0).max(1.0)});
    }
    for g in planner.get("goals").and_then(Value::as_array).cloned().unwrap_or_default() {
        add("goal", crate::obj! {"id" => s(g.get("id"), ""), "name" => s(g.get("name"), "Goal"), "symbol" => "star", "color" => 0, "kind" => "goal",
            "target" => num(pick(g.get("target"), g.get("amount")).as_ref(), 0.0), "saved" => num(pick(g.get("saved"), g.get("current")).as_ref(), 0.0),
            "targetDate" => g.get("targetDate").cloned().unwrap_or(Value::Null), "archived" => false});
    }
    // Nulls are dropped, as the app's records leave missing values out.
    for r in out.iter_mut() { if let Some(m) = r.data.as_object_mut() { m.0.retain(|(_, v)| !v.is_null()); } }
    out
}

/// `ledger import-legacy [path/to/old/ledger.db] [--force]`.
pub fn import_main(args: &[String]) -> i32 {
    let force = args.iter().any(|a| a == "--force");
    let source = args.iter().find(|a| !a.starts_with("--")).cloned()
        .unwrap_or_else(|| crate::util::home().join("Documents/LedgerAutomated/data/ledger.db").display().to_string());
    let old = match rusqlite::Connection::open_with_flags(&source, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) { Ok(c) => c, Err(e) => { eprintln!("{e}"); return 1 } };
    let row: Option<String> = old.query_row("SELECT value FROM app_states WHERE key = 'planner'", [], |r| r.get(0)).ok();
    let Some(row) = row else { eprintln!("No saved plan (app_states.planner) in {source}"); return 1 };
    let db = match Db::open(&crate::data_dir().join("ledger.db")) { Ok(d) => d, Err(e) => { eprintln!("{e}"); return 1 } };
    if db.cursor() > 0 && !force { eprintln!("The Ledger server already has data. Re-run with --force to overwrite matching records with the old plan."); return 1; }
    let planner = json::parse(&row).unwrap_or(Value::Null);
    let (y, ..) = crate::util::eastern_parts(crate::util::now_ms());
    let records = map_legacy_planner(&planner, crate::util::now_ms(), y);
    let (accepted, _) = db.upsert(&records, "legacy-import").unwrap_or((0, Vec::new()));
    let mut counts = Map::new();
    for r in &records { let n = counts.get(&r.kind).and_then(Value::as_f64).unwrap_or(0.0); counts.insert(r.kind.clone(), n + 1.0); }
    println!("Imported {accepted} records from {source}: {}", Value::Object(counts).to_json());
    0
}
