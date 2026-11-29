//! Ported from server/tests/plaid.test.ts and statements.test.ts.

use super::*;
use crate::categorizer::{normalize_merchant, Categorizer, Example, Prediction};
use crate::statements::{check_statement, read_statement, statement_terms};
use crate::suggest::{leaf_categories, training_examples};

fn j(t: &str) -> Value { json::parse(t).unwrap() }
fn env(kind: &str, id: &str, data: Value) -> Envelope { Envelope { kind: kind.into(), id: id.into(), data, updated_at: 1, deleted: false, seq: None } }
fn cat(id: &str, name: &str) -> Envelope { env("category", id, obj! {"id" => id, "name" => name, "symbol" => "tag", "color" => 0, "monthlyBudget" => 100, "growthPct" => 3, "archived" => false, "sortOrder" => 0}) }
fn tx(id: &str, payee: &str, category: &str, extra: Value) -> Envelope {
    let mut d = obj! {"id" => id, "date" => "2026-10-01", "amount" => 10, "kind" => "expense", "payee" => payee, "note" => "", "categoryId" => category};
    if let Some(m) = extra.as_object() { for (k, v) in m.iter() { d.set(k.clone(), v.clone()); } }
    env("transaction", id, d)
}
fn ex(d: &str, c: &str) -> Example { Example { description: d.into(), category: c.into(), amount: None } }
fn quiet() -> Arc<dyn Fn(&str) + Send + Sync> { Arc::new(|_| {}) }
fn tmp() -> PathBuf { let d = std::env::temp_dir().join(format!("ledger-plaid-{}", util::uuid())); std::fs::create_dir_all(&d).unwrap(); d }

#[test]
fn categorizer_memory_family_and_model() {
    assert_eq!(normalize_merchant("WHOLE FOODS MARKET #10265 SEATTLE WA 98101"), "whole foods market seattle wa");
    let c = Categorizer::new(&[ex("Whole Foods Market", "food"), ex("Trader Joes", "food"), ex("Safeway Grocery", "food"), ex("Shell Oil 1234", "gas"),
        ex("Chevron Station", "gas"), ex("Exxon Mobil", "gas"), ex("Uber Trip", "transport"), ex("Uber Ride", "transport")]);
    assert_eq!(c.predict("Trader Joes", None), Some(Prediction { category: "food".into(), confidence: 0.99, source: "merchant-memory" }));
    assert_eq!(c.predict("UBER EATS", None).unwrap().source, "merchant-family");
    assert_eq!(c.predict("Whole Foods Mkt Downtown", None).unwrap().category, "food");
    assert!(Categorizer::new(&[]).predict("anything", None).is_none());
}

#[test]
fn only_confirmed_transactions_train_the_classifier() {
    let ex = training_examples(&[tx("a", "Costco", "food", Value::obj()), tx("b", "Costco", "shopping", j(r#"{"reviewed":false}"#)),
        tx("c", "Transfer", "other", j(r#"{"excluded":true}"#)), tx("d", "Payroll", "other", j(r#"{"kind":"income"}"#))]);
    let got: Vec<(String, String, Option<f64>)> = ex.into_iter().map(|e| (e.description, e.category, e.amount)).collect();
    assert_eq!(got, vec![("Costco".into(), "food".into(), Some(10.0)), ("Transfer".into(), "other".into(), Some(10.0)), ("Payroll (income)".into(), "other".into(), Some(10.0))]);
}

#[test]
fn subcategories_are_the_targets_sure_suggestions_skip_review_transfers_stop_counting() {
    let sub = |id: &str, name: &str, parent: &str| { let mut c = cat(id, name); c.data.set("parentId", parent); c };
    let mut transfers = cat("transfers", "Transfers");
    transfers.data.set("role", "transfer");
    let leaves = leaf_categories(&[cat("food", "Food"), sub("food.fast", "Fast food", "food"), transfers, sub("transfers.card", "Credit card payment", "transfers"), cat("misc", "Misc")]);
    let got: Vec<(String, String, String)> = leaves.into_iter().map(|(a, b, c)| (a, b, c.unwrap())).collect();
    assert_eq!(got, vec![("food.fast".into(), "Food › Fast food".into(), "spending".into()), ("transfers.card".into(), "Transfers › Credit card payment".into(), "transfer".into()), ("misc".into(), "Misc".into(), "spending".into())]);
    let t = j(r#"{"id":"x","payee":"Northwind Bank card","kind":"expense","reviewed":false}"#);
    let s = Suggestion { category: Some("transfers.card".into()), confidence: 0.99, source: "memory".into(), accepted: true, role: Some("transfer".into()) };
    assert_eq!(apply_suggestion(&t, &s).to_json(), r#"{"id":"x","payee":"Northwind Bank card","kind":"expense","reviewed":true,"categoryId":"transfers.card","suggestedBy":"memory","confidence":0.99,"excluded":true}"#);
    let mut excluded = t.clone();
    excluded.set("excluded", true);
    let s2 = Suggestion { category: Some("food.fast".into()), confidence: 0.9, source: "memory".into(), accepted: false, role: Some("spending".into()) };
    assert!(apply_suggestion(&excluded, &s2).get("excluded").is_none());
}

#[test]
fn tokens_are_encrypted_at_rest() {
    let k = [7u8; 32];
    let sealed = seal("access-production-abc", &k);
    assert!(!sealed.contains("access"));
    assert_eq!(open(&sealed, &k).unwrap(), "access-production-abc");
}

#[test]
fn maps_transactions_and_accounts() {
    let t = map_transaction(&j(r#"{"transaction_id":"x1","amount":12.345,"date":"2026-11-03","authorized_date":"2026-11-02","merchant_name":"Starbucks","name":"STARBUCKS 123","pending":true,"personal_finance_category":{"primary":"FOOD_AND_DRINK","detailed":"FOOD_AND_DRINK_COFFEE"}}"#), "Northwind Bank ••1234");
    assert_eq!(t.to_json(), r#"{"id":"plaid-x1","date":"2026-11-02","amount":12.35,"kind":"expense","payee":"Starbucks","note":"","source":"plaid","account":"Northwind Bank ••1234","plaidName":"STARBUCKS 123","reviewed":false,"pending":true,"plaidCategory":"FOOD_AND_DRINK_COFFEE"}"#);
    assert_eq!(map_transaction(&j(r#"{"transaction_id":"p","amount":-2500,"date":"2026-11-01","name":"PAYROLL"}"#), "x").str_or("kind", ""), "income");
    assert_eq!(map_transaction(&j(r#"{"transaction_id":"c","amount":500,"date":"2026-11-01","name":"CARD PAYMENT","personal_finance_category":{"primary":"LOAN_PAYMENTS","detailed":"LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"}}"#), "x").get("excluded"), Some(&Value::Bool(true)));
    assert_eq!(map_account(&j(r#"{"account_id":"a","type":"investment","subtype":"401k","name":"401k","balances":{"current":5000}}"#), "Fidelity").1.str_or("kind", ""), "retirement");
    assert_eq!(map_account(&j(r#"{"account_id":"b","type":"credit","subtype":"credit card","name":"Travel Card","mask":"4242","balances":{"current":900}}"#), "Northwind Bank").0, "debt");
}

type Fake = Arc<dyn Fn(&str, Value) -> Result<Value, PlaidError> + Send + Sync>;

fn plaid_with(db: &Db, dir: &Path, fake: Fake, suggester: Option<Arc<Suggester>>, statements: Option<(Download, Arc<dyn Fn(&Path) -> Result<Value, String> + Send + Sync>)>) -> Arc<Plaid> {
    let (download, read) = match statements { Some((d, r)) => (Some(d), Some(r)), None => (None, None) };
    Plaid::new(db.clone(), Options { config_file: dir.join("plaid.env"), key_file: dir.join("plaid.key"), statements_dir: read.as_ref().map(|_| dir.join("statements")),
        fetcher: Some(fake), download, read_pdf: read, suggester, log: quiet() })
}

#[test]
fn link_sync_review_preserving_updates_removals_and_retraining() {
    let dir = tmp();
    std::fs::write(dir.join("plaid.env"), "PLAID_ENV=sandbox\nPLAID_CLIENT_ID=id\nPLAID_SECRET=secret\nPLAID_DAYS_REQUESTED=90\n").unwrap();
    assert_eq!(load_config(&dir.join("plaid.env")).unwrap().days_requested, 90.0);
    let db = Db::memory();
    db.upsert(&[cat("food", "Food"), cat("fun", "Fun"), tx("old", "Trader Joes", "food", Value::obj())], "t").unwrap();
    let page = Arc::new(std::sync::Mutex::new(0));
    let calls = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let (p2, c2) = (page.clone(), calls.clone());
    let fake: Fake = Arc::new(move |endpoint: &str, body: Value| {
        c2.lock().unwrap().push(endpoint.into());
        Ok(match endpoint {
            "/link/token/create" => j(r#"{"link_token":"link-1","hosted_link_url":"https://hosted.plaid.com/link/abc"}"#),
            "/link/token/get" => j(r#"{"link_sessions":[{"results":{"item_add_results":[{"public_token":"public-1","institution":{"name":"Northwind Bank"}}]}}]}"#),
            "/item/public_token/exchange" => j(r#"{"item_id":"item-1","access_token":"access-1"}"#),
            "/transactions/sync" => {
                assert_eq!(body.str_or("access_token", ""), "access-1");
                let mut p = p2.lock().unwrap();
                *p += 1;
                if *p == 1 {
                    j(r#"{"added":[{"transaction_id":"t1","account_id":"acc","amount":40,"date":"2026-11-01","merchant_name":"Trader Joes","name":"TRADER JOES"},
                        {"transaction_id":"t2","account_id":"acc","amount":15,"date":"2026-11-02","merchant_name":"Cinema City","name":"CINEMA"}],
                        "modified":[],"removed":[],"next_cursor":"c1","has_more":false,
                        "accounts":[{"account_id":"acc","type":"depository","subtype":"checking","name":"Checking","mask":"1111","balances":{"current":1200}}]}"#)
                } else {
                    j(r#"{"added":[],"removed":[{"transaction_id":"t2"}],"next_cursor":"c2","has_more":false,
                        "modified":[{"transaction_id":"t1","account_id":"acc","amount":41,"date":"2026-11-01","merchant_name":"Trader Joes","name":"TRADER JOES"}],
                        "accounts":[{"account_id":"acc","type":"depository","subtype":"checking","name":"Checking","mask":"1111","balances":{"current":1100}}]}"#)
                }
            }
            "/item/remove" => Value::obj(),
            _ => return Err(PlaidError::new("UNEXPECTED", &format!("unexpected {endpoint}"))),
        })
    });
    let asked = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let a2 = asked.clone();
    let batch: crate::suggest::Batch = Arc::new(move |txs: &[Value], _| {
        a2.lock().unwrap().extend(txs.iter().map(|t| t.str_or("payee", "").to_string()));
        Ok(txs.iter().map(|t| (t.str_or("id", "").to_string(), if t.str_or("payee", "") == "Cinema City" { Some("fun".to_string()) } else { None })).collect())
    });
    let suggester = Suggester::new(db.clone(), Some(batch), quiet());
    suggester.retrain();
    let plaid = plaid_with(&db, &dir, fake, Some(suggester.clone()), None);
    let link = plaid.create_link(None, false).unwrap();
    assert_eq!(link.str_or("url", ""), "https://hosted.plaid.com/link/abc");
    assert!(plaid.complete_link("link-1").unwrap());
    plaid.sync();
    let stored: String = db.conn().query_row("SELECT access_token FROM plaid_items", [], |r| r.get(0)).unwrap();
    assert!(!stored.contains("access-1"));
    let find = |id: &str| db.all().into_iter().find(|e| e.id == id).map(|e| e.data);
    let t1 = find("plaid-t1").unwrap();
    assert_eq!(t1.str_or("categoryId", ""), "food");
    assert_eq!(t1.str_or("suggestedBy", ""), "memory");
    assert_eq!(t1.get("reviewed"), Some(&Value::Bool(true)));
    let t2 = find("plaid-t2").unwrap();
    assert_eq!(t2.str_or("categoryId", ""), "fun");
    assert_eq!(t2.str_or("suggestedBy", ""), "luna");
    assert_eq!(t2.get("reviewed"), Some(&Value::Bool(false)));
    assert_eq!(*asked.lock().unwrap(), vec!["Cinema City".to_string()]);
    assert_eq!(find("plaid-acc").unwrap().get("balance").unwrap().as_f64(), Some(1200.0));
    // The user confirms t1 under Fun and renames the account; the next sync keeps both.
    let mut e1 = db.get("transaction", "plaid-t1").unwrap();
    e1.data.set("categoryId", "fun");
    e1.data.set("reviewed", true);
    e1.updated_at = util::now_ms() + 10;
    let mut acc = db.get("account", "plaid-acc").unwrap();
    acc.data.set("name", "Everyday checking");
    acc.updated_at = util::now_ms() + 10;
    db.upsert(&[e1, acc], "phone").unwrap();
    plaid.sync();
    let after = find("plaid-t1").unwrap();
    assert_eq!(after.get("amount").unwrap().as_f64(), Some(41.0));
    assert_eq!(after.str_or("categoryId", ""), "fun");
    assert_eq!(after.get("reviewed"), Some(&Value::Bool(true)));
    assert!(find("plaid-t2").is_none());
    let acc2 = find("plaid-acc").unwrap();
    assert_eq!(acc2.str_or("name", ""), "Everyday checking");
    assert_eq!(acc2.get("balance").unwrap().as_f64(), Some(1100.0));
    suggester.retrain();
    assert!(suggester.status().get("trainedOn").unwrap().as_f64().unwrap() >= 2.0);
    let s = suggester.suggest(&[j(r#"{"id":"z","payee":"Trader Joes","kind":"expense"}"#)]);
    assert_eq!(s.get("z").unwrap().category.as_deref(), Some("fun"));
    assert_eq!(plaid.status().get("items").unwrap().as_array().unwrap().len(), 1);
    plaid.remove("item-1").unwrap();
    assert_eq!(plaid.status().get("items").unwrap().as_array().unwrap().len(), 0);
    assert!(calls.lock().unwrap().iter().any(|c| c == "/item/remove"));
}

#[test]
fn a_merchant_split_by_amount_is_decided_by_amount() {
    let qt = |a: f64, c: &str| Example { description: "GasMart".into(), category: c.into(), amount: Some(a) };
    let mut list: Vec<Example> = [4.0, 6.0, 3.0, 8.0, 5.0].iter().map(|a| qt(*a, "snacks")).collect();
    list.extend([32.0, 41.0, 28.0, 35.0].iter().map(|a| qt(*a, "fuel")));
    list.push(Example { description: "Chipotle".into(), category: "food".into(), amount: Some(12.0) });
    list.extend([10.0, 900.0, 15.0, 1200.0].iter().enumerate().map(|(i, a)| Example { description: "Mixed Shop".into(), category: if i % 2 == 1 { "big" } else { "small" }.into(), amount: Some(*a) }));
    list.push(Example { description: "Mixed Shop".into(), category: "big".into(), amount: Some(11.0) });
    let c = Categorizer::new(&list);
    assert_eq!(c.predict("GasMart #88", Some(4.5)), Some(Prediction { category: "snacks".into(), confidence: 0.99, source: "merchant-memory" }));
    assert_eq!(c.predict("GasMart", Some(38.0)).unwrap().category, "fuel");
    assert_eq!(c.predict("Chipotle", Some(99.0)).unwrap().confidence, 0.99);
    assert!(c.predict("Mixed Shop", Some(12.0)).unwrap().confidence < 0.97);
}

#[test]
fn a_cards_rate_and_minimum_come_from_the_bank_and_what_you_typed_is_kept() {
    let carried = debt_terms(Some(&j(r#"{"credit":[{"account_id":"c","minimum_payment_amount":35,"aprs":[{"apr_type":"purchase_apr","apr_percentage":24,"balance_subject_to_apr":1000},{"apr_type":"balance_transfer_apr","apr_percentage":0,"balance_subject_to_apr":3000},{"apr_type":"cash_apr","apr_percentage":29.99,"balance_subject_to_apr":0}]}]}"#)));
    assert_eq!(carried[0].1, DebtTerms { apr_pct: Some(6.0), min_payment: Some(35.0) });
    let clean = debt_terms(Some(&j(r#"{"credit":[{"account_id":"c","minimum_payment_amount":0,"aprs":[{"apr_type":"cash_apr","apr_percentage":29.99},{"apr_type":"purchase_apr","apr_percentage":21.24}]}]}"#)));
    assert_eq!(clean[0].1, DebtTerms { apr_pct: Some(21.24), min_payment: None });
    let dir = tmp();
    let db = Db::memory();
    let state = Arc::new(std::sync::Mutex::new((24.99f64, true)));
    let s2 = state.clone();
    let fake: Fake = Arc::new(move |endpoint: &str, _body: Value| {
        let (apr, consent) = *s2.lock().unwrap();
        Ok(match endpoint {
            "/link/token/create" => j(r#"{"link_token":"link-1","hosted_link_url":"https://hosted.plaid.com/link/abc"}"#),
            "/link/token/get" => j(r#"{"link_sessions":[{"results":{"item_add_results":[{"public_token":"public-1","institution":{"name":"Northwind Bank"}}]}}]}"#),
            "/item/public_token/exchange" => j(r#"{"item_id":"item-1","access_token":"access-1"}"#),
            "/transactions/sync" => j(r#"{"added":[],"modified":[],"removed":[],"next_cursor":"c","has_more":false,"accounts":[{"account_id":"card","type":"credit","subtype":"credit card","name":"Travel Card","mask":"0002","balances":{"current":900}}]}"#),
            "/liabilities/get" => {
                if !consent { return Err(PlaidError::new("ADDITIONAL_CONSENT_REQUIRED", "The user has not consented to this product.")); }
                let mut out = j(r#"{"accounts":[{"account_id":"card","type":"credit","subtype":"credit card","name":"Travel Card","mask":"0002","balances":{"current":900}},{"account_id":"ira","type":"investment","subtype":"roth","name":"Roth IRA","mask":"0004","balances":{"current":5000}}],"liabilities":{"credit":[{"account_id":"card","minimum_payment_amount":40,"aprs":[{"apr_type":"purchase_apr","apr_percentage":0,"balance_subject_to_apr":900}]}]}}"#);
                out.get_mut("liabilities").unwrap().get_mut("credit").unwrap().as_array_mut().unwrap()[0].get_mut("aprs").unwrap().as_array_mut().unwrap()[0].set("apr_percentage", apr);
                out
            }
            _ => return Err(PlaidError::new("UNEXPECTED", "unexpected")),
        })
    });
    let plaid = plaid_with(&db, &dir, fake, None, None);
    plaid.create_link(None, false).unwrap();
    plaid.complete_link("link-1").unwrap();
    plaid.sync();
    let debt = || db.all().into_iter().find(|e| e.kind == "debt").unwrap();
    assert_eq!(debt().data.get("aprPct").unwrap().as_f64(), Some(24.99));
    assert_eq!(debt().data.get("minPayment").unwrap().as_f64(), Some(40.0));
    assert_eq!(plaid.status().get("items").unwrap().at(0).unwrap().get("terms").unwrap().str_or("status", ""), "ok");
    assert_eq!(db.all().iter().filter(|e| e.kind == "account").count(), 0);
    let mut d = debt();
    d.data.set("minPayment", 100);
    d.updated_at = util::now_ms() + 10_000;
    db.upsert(&[d], "web").unwrap();
    state.lock().unwrap().0 = 26.24;
    plaid.sync();
    assert_eq!(debt().data.get("aprPct").unwrap().as_f64(), Some(26.24));
    assert_eq!(debt().data.get("minPayment").unwrap().as_f64(), Some(100.0));
    state.lock().unwrap().1 = false;
    let result = plaid.sync();
    assert!(result.errors.is_empty());
    assert_eq!(plaid.status().get("items").unwrap().at(0).unwrap().get("terms").unwrap().str_or("status", ""), "consent");
    assert_eq!(debt().data.get("aprPct").unwrap().as_f64(), Some(26.24));
}

// statements.test.ts

// Two banks' statement wording with invented figures (the same texts the original server's tests read).
const SUMMARY_CARD: &str = include_str!("../../tests/fixtures/statement-texts/card-summary.txt");
const TABLE_CARD: &str = include_str!("../../tests/fixtures/statement-texts/card-table.txt");
const CHECKING: &str = include_str!("../../tests/fixtures/statement-texts/checking.txt");

#[test]
fn a_card_statement_is_read() {
    let summary = read_statement(SUMMARY_CARD);
    let n = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64);
    assert_eq!(summary.str_or("kind", ""), "card");
    assert_eq!(summary.str_or("closing", ""), "2026-11-09");
    assert_eq!(summary.str_or("opening", ""), "2026-10-10");
    assert_eq!(n(&summary, "previousBalance"), Some(1200.0));
    assert_eq!(n(&summary, "newBalance"), Some(1050.25));
    assert_eq!(n(&summary, "payments"), Some(500.0));
    assert_eq!(n(&summary, "purchases"), Some(350.25));
    assert_eq!(n(&summary, "interest"), Some(0.0));
    assert_eq!(n(&summary, "minimumDue"), Some(30.0));
    assert_eq!(summary.str_or("dueDate", ""), "2026-12-06");
    let rates = summary.get("rates").unwrap().as_array().unwrap();
    assert_eq!(rates[0].to_json(), r#"{"name":"Purchases","aprPct":0,"balance":1000,"interest":0,"until":"2027-08-31"}"#);
    assert_eq!(rates.iter().map(|r| n(r, "aprPct").unwrap()).collect::<Vec<_>>(), vec![0.0, 0.0, 26.99, 28.99]);
    assert_eq!(statement_terms(&summary), (Some(0.0), Some(30.0)));
    let table = read_statement(TABLE_CARD);
    assert_eq!(table.str_or("opening", ""), "2026-10-05");
    assert_eq!(table.str_or("closing", ""), "2026-11-04");
    assert_eq!(n(&table, "newBalance"), Some(1500.0));
    assert_eq!(n(&table, "payments"), Some(300.0));
    assert_eq!(n(&table, "purchases"), Some(385.5));
    assert_eq!(n(&table, "interest"), Some(14.5));
    assert_eq!(n(&table, "minimumDue"), Some(45.0));
    assert_eq!(table.str_or("dueDate", ""), "2026-12-01");
    let rates = table.get("rates").unwrap().as_array().unwrap();
    assert_eq!(rates[0].to_json(), r#"{"name":"Purchases","aprPct":22.49,"balance":900,"interest":14.5}"#);
    let rows: Vec<(String, f64, f64)> = rates.iter().map(|r| (r.str_or("name", "").to_string(), n(r, "aprPct").unwrap(), n(r, "balance").unwrap())).collect();
    assert_eq!(rows, vec![("Purchases".into(), 22.49, 900.0), ("Cash Advances".into(), 28.49, 0.0), ("Balance Transfers".into(), 22.49, 0.0), ("My Card Loan".into(), 22.49, 0.0)]);
    assert_eq!(statement_terms(&table), (Some(22.49), Some(45.0)));
}

#[test]
fn an_account_statement_is_read() {
    let read = read_statement(CHECKING);
    assert_eq!(read.str_or("kind", ""), "account");
    assert_eq!(read.str_or("opening", ""), "2026-10-16");
    assert_eq!(read.str_or("closing", ""), "2026-11-14");
    assert_eq!(read.get("previousBalance").unwrap().as_f64(), Some(2000.0));
    assert_eq!(read.get("newBalance").unwrap().as_f64(), Some(1900.0));
    assert_eq!(statement_terms(&read), (None, None));
}

#[test]
fn a_statements_figures_are_set_beside_the_records() {
    let read = read_statement(TABLE_CARD);
    let t = |date: &str, amount: f64, kind: &str, payee: &str, cat: &str| obj! {"date" => date, "amount" => amount, "kind" => kind, "payee" => payee, "plaidCategory" => cat};
    let own = vec![t("2026-10-10", 370.0, "expense", "Shop", ""), t("2026-10-20", 15.5, "expense", "Shop", ""), t("2026-10-25", 300.0, "income", "Payment", ""),
        t("2026-11-04", 14.5, "expense", "PURCHASE INTEREST CHARGE", "BANK_FEES_INTEREST_CHARGE"), t("2026-11-08", 50.0, "expense", "Shop", ""), t("2026-11-10", 100.0, "income", "Payment", "")];
    assert_eq!(check_statement(&read, true, 1450.0, &own).to_json(),
        r#"[{"what":"balance","statement":1500,"ledger":1500},{"what":"payments","statement":300,"ledger":300},{"what":"purchases","statement":385.5,"ledger":385.5},{"what":"interest","statement":14.5,"ledger":14.5}]"#);
    let fewer: Vec<Value> = own.iter().filter(|x| x.get("amount").unwrap().as_f64() != Some(15.5)).cloned().collect();
    let short = check_statement(&read, true, 1450.0 - 15.5, &fewer);
    assert_eq!(short.at(0).unwrap().get("ledger").unwrap().as_f64(), Some(1484.5));
    assert_eq!(short.at(2).unwrap().get("ledger").unwrap().as_f64(), Some(370.0));
}

fn statement_fake(institution: &'static str, cards_only: bool, consent: Arc<std::sync::Mutex<bool>>, asked: Arc<std::sync::Mutex<Value>>) -> Fake {
    Arc::new(move |endpoint: &str, body: Value| {
        Ok(match endpoint {
            "/link/token/create" => {
                *asked.lock().unwrap() = body.clone();
                let statements = body.get("products").and_then(Value::as_array).is_some_and(|p| p.iter().any(|x| x.as_str() == Some("statements")));
                obj! {"link_token" => if statements { "link-statements" } else { "link-1" }, "hosted_link_url" => "https://plaid.example/hosted"}
            }
            "/link/token/get" => if body.str_or("link_token", "") == "link-1" {
                obj! {"link_sessions" => Value::Array(vec![obj! {"results" => obj! {"item_add_results" => Value::Array(vec![obj! {"public_token" => "public-1", "institution" => obj! {"name" => institution}}])}}])}
            } else { j(r#"{"link_sessions":[{"finished_at":"now"}]}"#) },
            "/item/public_token/exchange" => j(r#"{"access_token":"access-1","item_id":"item-1"}"#),
            "/transactions/sync" => if cards_only {
                j(r#"{"added":[],"modified":[],"removed":[],"next_cursor":"c","has_more":false,"accounts":[{"account_id":"card","type":"credit","subtype":"credit card","name":"Cash Card","mask":"0003","balances":{"current":1050.25}}]}"#)
            } else {
                j(r#"{"added":[],"modified":[],"removed":[],"next_cursor":"c","has_more":false,"accounts":[{"account_id":"checking","type":"depository","subtype":"checking","name":"Total Checking","mask":"0001","balances":{"current":1900}},{"account_id":"card","type":"credit","subtype":"credit card","name":"Travel Card","mask":"0002","balances":{"current":900}}]}"#)
            },
            "/liabilities/get" => j(r#"{"accounts":[],"liabilities":{"credit":[{"account_id":"card","minimum_payment_amount":0,"aprs":[]}]}}"#),
            "/statements/list" => {
                if !*consent.lock().unwrap() { return Err(PlaidError::new("ADDITIONAL_CONSENT_REQUIRED", "client does not have user consent")); }
                j(r#"{"accounts":[{"account_id":"checking","account_mask":"0001","account_name":"Total Checking","account_type":"depository","statements":[{"statement_id":"s-oct","year":2099,"month":10,"date_posted":"2099-10-15"},{"statement_id":"s-nov","year":2099,"month":11,"date_posted":"2099-11-15"}]}]}"#)
            }
            "/item/get" => j(r#"{"item":{"institution_id":"ins_1","consented_products":["transactions","liabilities"]}}"#),
            "/institutions/get_by_id" => j(r#"{"institution":{"products":["transactions","liabilities","statements","auth","investments"]}}"#),
            "/accounts/get" => if cards_only { j(r#"{"accounts":[{"account_id":"card","type":"credit","subtype":"credit card"}]}"#) } else { j(r#"{"accounts":[{"account_id":"checking","type":"depository","subtype":"checking"},{"account_id":"card","type":"credit","subtype":"credit card"}]}"#) },
            _ => return Err(PlaidError::new("UNEXPECTED", &format!("unexpected {endpoint}"))),
        })
    })
}

#[test]
fn a_bank_with_a_checking_account_is_asked_for_statements_fetched_once_and_checked() {
    let dir = tmp();
    std::fs::write(dir.join("plaid.env"), "PLAID_CLIENT_ID=x\nPLAID_SECRET=y\nPLAID_ENV=sandbox\n").unwrap();
    let db = Db::open(&dir.join("ledger.db")).unwrap();
    let consent = Arc::new(std::sync::Mutex::new(false));
    let asked = Arc::new(std::sync::Mutex::new(Value::Null));
    let downloads = Arc::new(std::sync::Mutex::new(0));
    let d2 = downloads.clone();
    let download: Download = Arc::new(move |_, _| { *d2.lock().unwrap() += 1; Ok(b"%PDF".to_vec()) });
    let read: Arc<dyn Fn(&Path) -> Result<Value, String> + Send + Sync> = Arc::new(|_| Ok(read_statement(CHECKING)));
    let plaid = plaid_with(&db, &dir, statement_fake("Northwind Bank", false, consent.clone(), asked.clone()), None, Some((download, read)));
    plaid.create_link(None, false).unwrap();
    assert_eq!(asked.lock().unwrap().get("products").unwrap().to_json(), r#"["transactions"]"#);
    assert_eq!(asked.lock().unwrap().get("additional_consented_products").unwrap().to_json(), r#"["auth","identity","investments","liabilities","signal"]"#);
    plaid.complete_link("link-1").unwrap();
    plaid.sync();
    let row = || plaid.status().get("items").unwrap().at(0).unwrap().clone();
    assert_eq!(row().get("statements").unwrap().str_or("status", ""), "consent");
    assert_eq!(*downloads.lock().unwrap(), 0);
    assert_eq!(row().get("notShared").unwrap().to_json(), r#"["auth"]"#);
    let mut masks: Vec<String> = row().get("accounts").unwrap().as_array().unwrap().iter().map(|a| a.str_or("mask", "").to_string()).collect();
    masks.sort();
    assert_eq!(masks, vec!["0001", "0002"]);
    let link = plaid.create_link(Some("item-1"), true).unwrap();
    assert_eq!(link.str_or("linkToken", ""), "link-statements");
    let a = asked.lock().unwrap().clone();
    assert_eq!(a.get("products").unwrap().to_json(), r#"["statements"]"#);
    assert!(a.get("statements").unwrap().str_or("start_date", "") < a.get("statements").unwrap().str_or("end_date", ""));
    assert_eq!(a.get("additional_consented_products").unwrap().to_json(), r#"["transactions","liabilities","auth"]"#);
    *consent.lock().unwrap() = true;
    plaid.sync();
    assert_eq!(row().get("statements").unwrap().str_or("status", ""), "ok");
    assert_eq!(*downloads.lock().unwrap(), 2);
    assert!(dir.join("statements").join("Northwind-Bank").join("0001-2099-11.pdf").exists());
    let latest = row().get("statements").unwrap().get("latest").unwrap().clone();
    assert_eq!(latest.as_array().unwrap().len(), 1);
    assert_eq!(latest.at(0).unwrap().get("month").unwrap().as_f64(), Some(11.0));
    assert_eq!(latest.at(0).unwrap().get("checks").unwrap().to_json(), r#"[{"what":"balance","statement":1900,"ledger":1900}]"#);
    plaid.sync();
    assert_eq!(*downloads.lock().unwrap(), 2);
}

#[test]
fn a_bank_with_only_cards_is_asked_for_statements_when_it_offers_them() {
    let dir = tmp();
    std::fs::write(dir.join("plaid.env"), "PLAID_CLIENT_ID=x\nPLAID_SECRET=y\nPLAID_ENV=sandbox\n").unwrap();
    let db = Db::open(&dir.join("ledger.db")).unwrap();
    let download: Download = Arc::new(|_, _| Ok(Vec::new()));
    let read: Arc<dyn Fn(&Path) -> Result<Value, String> + Send + Sync> = Arc::new(|_| Ok(read_statement(CHECKING)));
    let plaid = plaid_with(&db, &dir, statement_fake("Harbor Bank", true, Arc::new(std::sync::Mutex::new(false)), Arc::default()), None, Some((download, read)));
    plaid.create_link(None, false).unwrap();
    plaid.complete_link("link-1").unwrap();
    plaid.sync();
    let row = plaid.status().get("items").unwrap().at(0).unwrap().clone();
    assert_eq!(row.get("statements").unwrap().str_or("status", ""), "consent");
    assert_eq!(row.get("notShared").unwrap().to_json(), "[]");
}

#[test]
fn a_connected_bank_is_asked_for_what_it_offers_for_the_accounts_held_there() {
    assert_eq!(wanted(None), vec!["transactions", "liabilities"]);
    assert_eq!(wanted(Some(&j(r#"{"offered":["transactions","liabilities","investments","auth","identity"],"kinds":["credit","depository","investment"]}"#))), vec!["transactions", "liabilities", "investments", "auth", "identity"]);
    assert_eq!(wanted(Some(&j(r#"{"offered":["transactions","liabilities","investments","auth","statements"],"kinds":["credit"]}"#))), vec!["transactions", "liabilities", "statements"]);
    assert_eq!(wanted(Some(&j(r#"{"offered":["transactions"],"kinds":["credit","depository"]}"#))), vec!["transactions"]);
}
