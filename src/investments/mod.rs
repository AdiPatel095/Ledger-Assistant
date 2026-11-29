//! Investments: the Robinhood Agentic account's positions and allocation, research on held and watched
//! companies toward 2030 (twice every US market day), digests and scores, and exact limit orders that are
//! previewed, then confirmed. Kept apart from the household plan in its own `investments.sqlite`.

pub mod batch;
pub mod broker;
pub mod claude;
pub mod cutover;
pub mod claude_prompts;
pub mod companies;
pub mod deltas;
pub mod federal;
pub mod format;
pub mod fresh;
pub mod holdings;
pub mod js;
pub mod json_output;
pub mod lane;
pub mod method3;
pub mod model;
pub mod phase3;
pub mod pipeline;
pub mod prompt_text;
pub mod prompts;
pub mod register;
pub mod research;
pub mod review;
pub mod risk;
pub mod scores;
pub mod since;
pub mod stockanalysis;
pub mod store;
pub mod url;
pub mod validate;
pub mod watches;

use std::sync::{Arc, Mutex};

use crate::db::{Db, Envelope};
use crate::http::{percent_decode, Request, Response};
use crate::json::{self, Value};
use crate::{obj, util};
use broker::Robinhood;
use model::{research_window, symbol_ok, InvestmentError, R, COMPANY_LIMIT, TARGET_DATE, TARGET_END, YEAR_MS};
use store::Store;

pub struct Investments {
    pub store: Store,
    pub broker: Robinhood,
    busy: Mutex<bool>,
    on_portfolio: Option<Box<dyn Fn(&Value) + Send + Sync>>,
    pub(crate) now: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// New IDs (jobs, runs, tickets); fixed sequences in tests.
    pub(crate) ids: Arc<dyn Fn() -> String + Send + Sync>,
    /// A fair coin (which label the fresh estimate gets in a reconciliation).
    pub(crate) coin: Arc<dyn Fn() -> bool + Send + Sync>,
    /// Opens a page in Chrome on this computer (`browser: "mac"` in the connect request).
    open_browser: Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>,
    pub(crate) research: research::Options,
}

fn cagr(value: Option<f64>, price: Option<f64>, years: f64) -> Option<f64> {
    match (value, price) {
        (Some(v), Some(p)) if v != 0.0 && p != 0.0 && years > 0.0 => Some((v / p).powf(1.0 / years) - 1.0),
        _ => None,
    }
}

fn legacy_change(r: &Value) -> Value {
    let mut out = json::Map::new();
    for k in ["symbol", "baseTarget", "previousTarget", "targetChangePct", "changed", "why"] { if let Some(v) = r.get(k) { out.insert(k, v.clone()); } }
    Value::Object(out)
}

fn public_ticket(t: &Value) -> Value {
    let mut out = t.clone();
    if let Some(m) = out.as_object_mut() { for k in ["device", "account", "epoch"] { m.remove(k); } }
    out
}

/// Ends a job's hold on the service (jobs hold it from their start until their thread finishes).
pub(crate) fn release(inv: &Investments) { *inv.busy.lock().unwrap() = false; }

pub struct Busy<'a>(&'a Mutex<bool>);
impl Drop for Busy<'_> { fn drop(&mut self) { *self.0.lock().unwrap() = false; } }

impl Investments {
    pub fn new(store: Store, broker: Robinhood, on_portfolio: Option<Box<dyn Fn(&Value) + Send + Sync>>, research: research::Options) -> Arc<Investments> {
        let me = Arc::new(Investments {
            store, broker, busy: Mutex::new(false), on_portfolio, now: Arc::new(util::now_ms), ids: Arc::new(util::uuid), coin: Arc::new(|| util::random_bytes(1)[0] % 2 == 0),
            open_browser: Arc::new(|url: &str| {
                std::process::Command::new("google-chrome").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
            }),
            research,
        });
        me.startup();
        me
    }

    fn now(&self) -> i64 { (self.now)() }

    /// What a restart leaves: a running job is marked as interrupted; an order mid-submission becomes unknown.
    fn startup(&self) {
        research::open_register(&self.store);
        pipeline::seed_register_of(self);
        if self.store.get("method").is_none() { self.store.set("method", &obj! {"current" => 1}); }
        if let Some(mut job) = self.store.get("job").filter(|j| j.str_or("status", "") == "running") {
            let interrupted_cutover = job.str_or("kind", "") == "research" && job.get("week").is_none() && self.store.get("method3Cutover").is_some_and(|v| !v.is_null());
            job.set("status", "failed");
            job.set("finishedAt", js::iso(self.now()));
            job.set("progress", if interrupted_cutover { "The cut-over was interrupted. Completed estimates are saved for a manual retry." } else { "Interrupted by a server restart. Completed reports are saved; remaining securities will resume automatically." });
            job.set("errors", Value::Array(vec![if interrupted_cutover { "The cut-over was interrupted by a server restart." } else { "Run interrupted; automatic catch-up will finish remaining securities." }.into()]));
            self.store.set("job", &job);
            if let Some(mut cp) = self.store.get("runCheckpoint").filter(|c| !c.is_null()) {
                if job.get("week").is_some() && cp.get("key") == job.get("week") {
                    cp.set("nextCatchUpAt", self.now());
                    cp.set("nonRetryableFailure", false);
                    self.store.set("runCheckpoint", &cp);
                }
            }
        }
        let tickets = self.tickets();
        if tickets.iter().any(|t| t.str_or("status", "") == "submitting") {
            let next: Vec<Value> = tickets.into_iter().map(|mut t| { if t.str_or("status", "") == "submitting" { t.set("status", "unknown"); } t }).collect();
            self.store.set("tickets", &Value::Array(next));
        }
        if self.store.get("attemptedRun").filter(|v| !v.is_null()).is_none() && self.store.get("attemptedWeek").filter(|v| !v.is_null()).is_some() {
            let key = research_window(self.now()).key;
            self.store.set("attemptedRun", &key.as_str().into());
            self.store.set("completedRun", &key.as_str().into());
        }
        let prior = self.store.get("attemptedRun").filter(|v| !v.is_null());
        let saved = self.store.get("job");
        if self.store.get("completedRun").filter(|v| !v.is_null()).is_none() {
            if let (Some(p), Some(j)) = (&prior, &saved) {
                if j.get("week") == Some(p) && j.str_or("status", "") == "done" { self.store.set("completedRun", p); }
            }
        }
        research::build_series(self);
    }

    pub fn idle(&self) -> R<Busy<'_>> {
        let mut b = self.busy.lock().unwrap();
        if *b { return Err(InvestmentError::new("An investment request is already running. Wait for it to finish.", 409)); }
        *b = true;
        Ok(Busy(&self.busy))
    }

    pub fn is_busy(&self) -> bool { *self.busy.lock().unwrap() }

    pub fn settings(&self) -> Value { self.store.get("settings").filter(|s| s.is_object()).unwrap_or_else(|| obj! {"weeklyEnabled" => true, "watchlist" => Value::Array(Vec::new())}) }
    pub fn reports(&self) -> json::Map { self.store.get("reports").and_then(|r| r.as_object().cloned()).unwrap_or_default() }
    pub fn portfolio(&self) -> Option<Value> { self.store.get("portfolio").filter(|p| !p.is_null()) }
    fn tickets(&self) -> Vec<Value> { self.store.get("tickets").and_then(|t| t.as_array().cloned()).unwrap_or_default() }
    fn epoch(&self) -> f64 { self.store.get("epoch").and_then(|e| e.as_f64()).unwrap_or(0.0) }

    /// Everything the Investments screen shows.
    pub fn state(&self) -> Value {
        let at = self.now();
        let mut p = self.portfolio();
        if let Some(p) = p.as_mut() { risk::apply_bet_overrides(p, &self.store.get_or("bets", Value::obj()), Some(at)); }
        let positions = p.as_ref().and_then(|p| p.get("positions")).and_then(Value::as_array).cloned().unwrap_or_default();
        let held: Vec<String> = positions.iter().map(|x| x.str_or("symbol", "").to_string()).collect();
        let mut prices = self.store.get("quotes").and_then(|q| q.as_object().cloned()).unwrap_or_default();
        let method = self.store.get_or("method", obj! {"current" => 1});
        let yield10y = if method.get("current").and_then(Value::as_f64) == Some(3.0) { since::yield_now(&self.store.get_or("yield10y", obj! {"points" => Value::Array(vec![]), "failures" => 0}), at) } else { None };
        for position in &positions {
            let (Some(price), Some(quote_at)) = (position.get("price").and_then(Value::as_f64), position.get("quoteAt").and_then(Value::as_str).filter(|s| !s.is_empty())) else { continue };
            let symbol = position.str_or("symbol", "");
            let newer = match prices.get(symbol) { None => true, Some(q) => js::date_parse(quote_at).unwrap_or(i64::MIN) >= js::date_parse(q.str_or("quoteAt", "")).unwrap_or(i64::MIN) };
            if newer { prices.insert(symbol, obj! {"price" => price, "quoteAt" => quote_at}); }
        }
        let mut reports: Vec<Value> = self.reports().0.into_iter().map(|(_, v)| v).collect();
        reports.sort_by(|a, b| a.str_or("symbol", "").cmp(b.str_or("symbol", "")));
        let years = (TARGET_END - at) as f64 / YEAR_MS;
        let reports: Vec<Value> = reports.into_iter().map(|r| {
            let price = prices.get(r.str_or("symbol", "")).cloned();
            let price_n = price.as_ref().and_then(|p| p.get("price")).and_then(Value::as_f64);
            let as_of = r.get("acceptedAsOf").and_then(Value::as_str).unwrap_or(r.str_or("asOf", ""));
            let stale = js::date_parse(as_of).map(|t| at - t > 8 * 86_400_000).unwrap_or(false);
            let entry_value = r.get("entryValue").and_then(Value::as_f64).or_else(|| r.get("baseTarget").and_then(Value::as_f64));
            let usable = if !stale && r.str_or("targetStatus", "") != "standing" { entry_value } else { None };
            let entry = model::entry_prices(usable.unwrap_or(0.0), at);
            let mut entry_cagr = cagr(entry_value, price_n, years);
            if r.str_or("entryBasis", "") == "weighted" {
                if let (Some(e), Some(buy15), Some(pr)) = (entry_cagr, entry.get("buyAt15").and_then(Value::as_f64), price_n) {
                    if (e >= 0.15) != (pr <= buy15) { entry_cagr = Some(if pr <= buy15 { 0.15 } else { 0.15 - f64::EPSILON }); }
                }
            }
            let daily = if r.get("path").is_some() { phase3::daily_valuation(&r, price_n, yield10y.as_ref(), at) } else { Value::obj() };
            let mut out = r.clone();
            for (k, v) in entry.as_object().unwrap().iter() { out.set(k.clone(), v.clone()); }
            for (k, v) in daily.as_object().unwrap().iter() { out.set(k.clone(), v.clone()); }
            out.set("held", held.iter().any(|h| h == r.str_or("symbol", "")));
            out.set("isStale", stale);
            out.set("currentPrice", price_n.map(Value::from).unwrap_or(Value::Null));
            out.set("quoteAt", price.as_ref().and_then(|p| p.get("quoteAt")).cloned().unwrap_or(Value::Null));
            out.set("impliedCagr", cagr(r.get("baseTarget").and_then(Value::as_f64), price_n, years).map(Value::from).unwrap_or(Value::Null));
            out.set("entryCagr", entry_cagr.map(Value::from).unwrap_or(Value::Null));
            strip_nulls_added(&mut out, &["currentPrice", "quoteAt", "impliedCagr", "entryCagr"]);
            out
        }).collect();
        let history: Vec<Value> = self.store.get("historyIndex").and_then(|h| h.as_array().cloned()).unwrap_or_default().into_iter().take(12)
            .filter_map(|id| self.store.get(&format!("history:{}", id.as_str().unwrap_or(""))).filter(|r| !r.is_null()))
            .map(|r| if r.get("changes").is_some() { r } else {
                obj! {"id" => r.get("id").cloned().unwrap_or_default(), "asOf" => r.get("asOf").cloned().unwrap_or_default(), "errors" => r.get("errors").cloned().unwrap_or_default(),
                    "changes" => Value::Array(r.get("reports").and_then(Value::as_array).cloned().unwrap_or_default().iter().map(legacy_change).collect())}
            }).collect();
        let mut schedule = self.settings();
        schedule.set("time", "Every market day at 8:30 AM & 5:00 PM America/New_York");
        schedule.set("nextRunAt", research_window(at).next);
        schedule.set("requiresMac", true);
        obj! {
            "connected" => self.broker.connected(), "targetDate" => TARGET_DATE, "companyLimit" => COMPANY_LIMIT,
            "companyCount" => model::company_count(&positions), "schedule" => schedule,
            "portfolio" => p.unwrap_or(Value::Null), "job" => self.store.get("job").unwrap_or(Value::Null),
            "reports" => Value::Array(reports), "history" => Value::Array(history),
            "tickets" => Value::Array(self.tickets().iter().take(20).map(public_ticket).collect()),
        }
    }

    pub fn scores(&self) -> Value {
        let values = |key: &str| -> Vec<Value> { self.store.get(key).and_then(|v| v.as_object().cloned()).map(|m| m.0.into_iter().map(|(_, v)| v).collect()).unwrap_or_default() };
        let mut runs = values("scores:runs");
        runs.reverse();
        runs.sort_by(|a, b| b.str_or("asOf", "").cmp(a.str_or("asOf", "")));
        let mut quarters = values("scores:quarters");
        quarters.sort_by(|a, b| b.str_or("quarter", "").cmp(a.str_or("quarter", "")).then_with(|| a.str_or("symbol", "").cmp(b.str_or("symbol", ""))));
        let mut factors = values("scores:factors");
        factors.sort_by(|a, b| b.str_or("resolvedOn", "").cmp(a.str_or("resolvedOn", "")).then_with(|| a.str_or("symbol", "").cmp(b.str_or("symbol", ""))).then_with(|| a.str_or("factorId", "").cmp(b.str_or("factorId", ""))));
        obj! {"runs" => Value::Array(runs), "quarters" => Value::Array(quarters), "factors" => Value::Array(factors)}
    }

    /// A security's research run by run, newest first.
    pub fn past(&self, symbol: &str) -> R<Value> {
        if !symbol_ok(symbol) { return Err(InvestmentError::new("Unknown security.", 404)); }
        Ok(obj! {"symbol" => symbol, "runs" => self.store.get_or(&format!("series:{symbol}"), Value::Array(Vec::new()))})
    }

    pub fn configure(&self, body: &Value) -> R<Value> {
        let _busy = self.idle()?;
        let mut s = self.settings();
        if let Some(v) = body.get("weeklyEnabled") {
            match v.as_str() { Some("true") => s.set("weeklyEnabled", true), Some("false") => s.set("weeklyEnabled", false), _ => return Err(InvestmentError::bad("Invalid weekly schedule setting.")) }
        }
        let watch = |s: &Value| -> Vec<String> { s.get("watchlist").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default() };
        if let Some(v) = body.get("addSymbol") {
            let symbol = match v { Value::String(x) => x.to_uppercase().trim().to_string(), other => crate::json::js_string(other).to_uppercase().trim().to_string() };
            if !symbol_ok(&symbol) || symbol == "SPYG" || symbol == "BTC" { return Err(InvestmentError::bad("Enter an individual company ticker.")); }
            let mut counted: Vec<String> = self.portfolio().and_then(|p| p.get("positions").and_then(Value::as_array).cloned()).unwrap_or_default().iter()
                .filter(|p| !matches!(p.str_or("kind", ""), "etf" | "crypto") && p.str_or("symbol", "") != "SPYG").map(|p| p.str_or("symbol", "").to_string()).collect();
            counted.extend(watch(&s));
            counted.push(symbol.clone());
            counted.sort();
            counted.dedup();
            if counted.len() > COMPANY_LIMIT { return Err(InvestmentError::bad("The company research list already has 25 names. Remove a candidate first.")); }
            let mut list = watch(&s);
            if !list.contains(&symbol) { list.push(symbol); }
            s.set("watchlist", Value::Array(list.into_iter().map(Value::from).collect()));
        }
        if let Some(v) = body.get("removeSymbol") {
            let list: Vec<Value> = watch(&s).into_iter().filter(|x| Some(x.as_str()) != v.as_str()).map(Value::from).collect();
            s.set("watchlist", Value::Array(list));
        }
        self.store.set("settings", &s);
        Ok(obj! {"ok" => true})
    }

    pub fn set_bet(&self, body: &Value) -> R<Value> {
        let _busy = self.idle()?;
        let symbol = body.get("symbol").and_then(Value::as_str).unwrap_or("");
        let held = self.portfolio().and_then(|p| p.get("positions").and_then(Value::as_array).cloned()).unwrap_or_default().iter().any(|p| p.str_or("symbol", "") == symbol);
        if body.get("symbol").and_then(Value::as_str).is_none() || !held { return Err(InvestmentError::bad("Choose a current holding.")); }
        let label = body.get("label").and_then(Value::as_str);
        let control = |c: char| c.is_control() || matches!(c as u32, 0xAD | 0x600..=0x605 | 0x61C | 0x6DD | 0x70F | 0x180E | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB);
        let Some(label) = label.filter(|l| l.trim().encode_utf16().count() <= 60 && !l.chars().any(control)) else { return Err(InvestmentError::bad("Enter a primary investment bet of up to 60 characters.")) };
        let mut bets = self.store.get_or("bets", Value::obj());
        let label = label.trim();
        if label.is_empty() { if let Some(m) = bets.as_object_mut() { m.remove(symbol); } }
        else { bets.set(symbol, obj! {"label" => label, "asOf" => js::iso(self.now())[..10].to_string()}); }
        self.store.set("bets", &bets);
        Ok(obj! {"ok" => true})
    }

    pub fn begin(&self, device: &str, browser: &str) -> R<Value> {
        let _busy = self.idle()?;
        if browser != "device" && browser != "mac" { return Err(InvestmentError::bad("Choose Chrome on this device or on your Mac.")); }
        let mut connection = self.broker.begin(device)?;
        if browser == "mac" && (self.open_browser)(connection.str_or("url", "")).is_err() {
            self.broker.cancel_connection(device);
            return Err(InvestmentError::new("Chrome could not open on your Mac. Open Chrome there first, or choose Chrome on this device.", 502));
        }
        connection.set("browser", browser);
        Ok(connection)
    }

    fn reconnected(&self) {
        self.store.set("epoch", &(self.epoch() + 1.0).into());
        self.store.set("portfolio", &Value::Null);
    }

    pub fn complete(&self, callback: &str, device: &str) -> R<Value> {
        let busy = self.idle()?;
        let r = self.broker.complete(callback, Some(device));
        if r.is_ok() { self.reconnected(); }
        drop(busy);
        r.map(|_| obj! {"ok" => true})
    }

    pub fn complete_local(&self, callback: &str) -> R<()> {
        let busy = self.idle()?;
        let r = self.broker.complete(callback, None);
        if r.is_ok() { self.reconnected(); }
        drop(busy);
        r
    }

    pub fn disconnect(&self) -> R<Value> {
        let _busy = self.idle()?;
        self.broker.disconnect();
        self.reconnected();
        Ok(obj! {"ok" => true})
    }

    fn save_ticket(&self, t: &Value) {
        let mut tickets: Vec<Value> = self.tickets().into_iter().filter(|x| x.get("id") != t.get("id")).collect();
        tickets.insert(0, t.clone());
        tickets.truncate(200);
        self.store.set("tickets", &Value::Array(tickets));
    }

    fn check_funds(input: &Value, p: &Value) -> R<()> {
        let q = js::js_number_from(input.str_or("quantity", "")).unwrap_or(f64::NAN);
        let l = js::js_number_from(input.str_or("limitPrice", "")).unwrap_or(f64::NAN);
        if input.str_or("side", "") == "buy" {
            let (cash, bp) = (p.get("cash").and_then(Value::as_f64), p.get("buyingPower").and_then(Value::as_f64));
            if cash.is_none() || bp.is_none() || (q * l * 100.0).ceil() / 100.0 > cash.unwrap().min(bp.unwrap()) {
                return Err(InvestmentError::bad("The limit-order cost exceeds verified USD cash/buying power, or those balances are unavailable."));
            }
        }
        let held = p.get("positions").and_then(Value::as_array).and_then(|a| a.iter().find(|x| x.str_or("symbol", "") == input.str_or("symbol", "")).cloned())
            .and_then(|x| x.get("quantity").and_then(Value::as_f64)).unwrap_or(0.0);
        if input.str_or("side", "") == "sell" && q > held { return Err(InvestmentError::bad("The sell quantity exceeds the verified holding.")); }
        Ok(())
    }

    fn check_open_orders(b: &mut broker::Session, input: &Value, account: &str) -> R<()> {
        let mut cursor: Option<String> = None;
        let mut seen: Vec<String> = Vec::new();
        for page in 0.. {
            if page >= 30 { return Err(InvestmentError::new("Open-order pagination could not be completed. Review the order in Robinhood.", 409)); }
            let mut args = obj! {"account_number" => account};
            if let Some(c) = &cursor { args.set("cursor", c.as_str()); }
            let result = b.call("get_equity_orders", args)?;
            let Some(orders) = result.get("orders").and_then(Value::as_array) else { return Err(InvestmentError::new("Open orders could not be completely verified. Review the order in Robinhood.", 409)) };
            if result.get("account_number").and_then(Value::as_str).is_some_and(|a| !a.is_empty() && a != account) { return Err(InvestmentError::new("Open orders could not be completely verified. Review the order in Robinhood.", 409)); }
            let symbol = input.str_or("symbol", "");
            if orders.iter().any(|o| (o.str_or("symbol", "") == symbol || !o.get("symbol").is_some_and(Value::truthy))
                && !["filled", "cancelled", "canceled", "rejected", "failed", "expired"].contains(&o.get("state").filter(|s| !s.is_null()).or(o.get("status")).and_then(Value::as_str).unwrap_or(""))) {
                return Err(InvestmentError::new("An open order already exists for this security. Review it in Robinhood first.", 409));
            }
            let Some(next) = result.get("next").filter(|n| n.truthy()).and_then(Value::as_str) else { return Ok(()) };
            let c = match next.split_once('?') { Some((_, q)) if next.contains("://") => crate::http::parse_query(q).into_iter().find(|(k, _)| k == "cursor").map(|(_, v)| v).unwrap_or_default(), _ => next.to_string() };
            if c.is_empty() || seen.contains(&c) { return Err(InvestmentError::new("Open-order pagination could not be verified.", 409)); }
            seen.push(c.clone());
            cursor = Some(c);
        }
        Ok(())
    }

    fn safe_review(review: &Value, account: &str) -> String {
        fn redact(v: &Value, account: &str) -> Value {
            match v {
                Value::Array(a) => Value::Array(a.iter().map(|x| redact(x, account)).collect()),
                Value::Object(m) => {
                    let re = crate::regex::Regex::of("account|token|url|secret|authorization", "i");
                    Value::Object(json::Map(m.0.iter().filter(|(k, _)| !re.is_match(k)).map(|(k, x)| (k.clone(), redact(x, account))).collect()))
                }
                Value::String(s) => Value::String(if account.is_empty() { s.clone() } else { s.split(account).collect::<Vec<_>>().join("Agentic account") }),
                other => other.clone(),
            }
        }
        let text = redact(review, account).to_json_pretty();
        let units: Vec<u16> = text.encode_utf16().collect();
        if units.len() > 16_000 { String::from_utf16_lossy(&units[..16_000]) } else { text }
    }

    pub fn preview(&self, body: &Value, device: &str) -> R<Value> {
        let _busy = self.idle()?;
        let input = validate_order(body)?;
        self.broker.session(|b| {
            let (p, account) = broker::read_portfolio(b)?;
            if self.tickets().iter().any(|t| t.str_or("account", "") == account && t.str_or("symbol", "") == input.str_or("symbol", "") && matches!(t.str_or("status", ""), "submitting" | "unknown")) {
                return Err(InvestmentError::new("An earlier order has an unconfirmed outcome. Check Robinhood Activity before trading this security again.", 409));
            }
            Self::check_funds(&input, &p)?;
            Self::check_open_orders(b, &input, &account)?;
            let id = (self.ids)();
            let review_args = b.order_args("review_equity_order", &input, &account, &id)?;
            b.order_args("place_equity_order", &input, &account, &id)?;
            let review = b.call("review_equity_order", review_args)?;
            let now = self.now();
            let mut t = input.clone();
            for (k, v) in [("id", Value::from(id.as_str())), ("device", device.into()), ("account", account.as_str().into()), ("epoch", self.epoch().into()),
                ("createdAt", js::iso(now).into()), ("expiresAt", js::iso(now + 120_000).into()), ("status", "preview".into()), ("review", Self::safe_review(&review, &account).into())] { t.set(k, v); }
            self.save_ticket(&t);
            Ok(public_ticket(&t))
        })
    }

    pub fn confirm(&self, id: &str, device: &str) -> R<Value> {
        let Some(mut ticket) = self.tickets().into_iter().find(|t| t.str_or("id", "") == id && t.str_or("device", "") == device) else { return Err(InvestmentError::new("Unknown order preview.", 404)) };
        if ticket.str_or("status", "") != "preview" { return Ok(public_ticket(&ticket)); }
        let _busy = self.idle()?;
        let expires = js::date_parse(ticket.str_or("expiresAt", "")).unwrap_or(0);
        if expires <= self.now() || ticket.get("epoch").and_then(Value::as_f64) != Some(self.epoch()) {
            ticket.set("status", "expired");
            self.save_ticket(&ticket);
            return Err(InvestmentError::new("Order preview expired. Review a fresh order.", 409));
        }
        self.broker.session(|b| {
            let (p, account) = broker::read_portfolio(b)?;
            if account != ticket.str_or("account", "") { return Err(InvestmentError::new("The connected Agentic account changed. Review a fresh order.", 409)); }
            Self::check_funds(&ticket, &p)?;
            Self::check_open_orders(b, &ticket, &account)?;
            let args = b.order_args("place_equity_order", &ticket, &account, id)?;
            let review = b.order_args("review_equity_order", &ticket, &account, id)?;
            b.call("review_equity_order", review)?;
            if expires <= self.now() { return Err(InvestmentError::new("Order preview expired during the broker check. Review again.", 409)); }
            ticket.set("status", "submitting");
            self.save_ticket(&ticket);
            match b.place(args) {
                Ok(result) => {
                    let order = result.get("order").filter(|o| o.truthy()).cloned().unwrap_or(result);
                    let order_id = order.get("id").and_then(Value::as_str).or_else(|| order.get("order_id").and_then(Value::as_str)).map(str::to_string);
                    let state = order.get("state").and_then(Value::as_str).or_else(|| order.get("status").and_then(Value::as_str)).map(str::to_string);
                    if let Some(o) = &order_id { ticket.set("orderId", o.as_str()); }
                    if let Some(s) = &state { ticket.set("brokerStatus", s.as_str()); }
                    ticket.set("status", if order_id.is_some() { "submitted" } else { "unknown" });
                }
                Err(_) => ticket.set("status", "unknown"),
            }
            self.save_ticket(&ticket);
            Ok(public_ticket(&ticket))
        })
    }

    /// Positions now (in the background).
    pub fn refresh(self: &Arc<Self>) -> R<Value> { research::start(self, "positions", None, false) }
    /// Research now, for the current slot.
    pub fn research_now(self: &Arc<Self>) -> R<Value> { let key = research_window(self.now()).key; research::start(self, "research", Some(key), false) }

    /// Called every minute: starts or resumes the due research run.
    pub fn tick(self: &Arc<Self>) {
        let now = self.now();
        let run = research_window(now);
        if self.is_busy() || !self.settings().get("weeklyEnabled").is_some_and(Value::truthy) || !self.broker.connected() || now >= TARGET_END
            || now - js::date_parse(&run.due).unwrap_or(0) > 3 * 86_400_000 { return; }
        if self.store.get("completedRun").and_then(|v| v.as_str().map(str::to_string)).as_deref() == Some(run.key.as_str()) { return; }
        let checkpoint = self.store.get("runCheckpoint").filter(|c| !c.is_null());
        if let Some(cp) = checkpoint.filter(|c| c.str_or("key", "") == run.key) {
            if cp.get("nonRetryableFailure").is_some_and(Value::truthy) || cp.get("catchUpAttempts").and_then(Value::as_f64).unwrap_or(0.0) >= research::CATCHUP_BACKOFF_MS.len() as f64 { return; }
            if cp.get("nextCatchUpAt").and_then(Value::as_f64).is_some_and(|t| t != 0.0 && (now as f64) < t) { return; }
            let _ = research::start(self, "research", Some(run.key), true);
            return;
        }
        if self.store.get("attemptedRun").and_then(|v| v.as_str().map(str::to_string)).as_deref() == Some(run.key.as_str()) {
            let _ = research::start(self, "research", Some(run.key), true);
            return;
        }
        let _ = research::start(self, "research", Some(run.key), false);
    }

    pub(crate) fn notify_portfolio(&self, p: &Value) { if let Some(f) = &self.on_portfolio { f(p); } }
}

/// Removes keys that JavaScript would have left `undefined` (they don't appear in JSON).
fn strip_nulls_added(v: &mut Value, keys: &[&str]) {
    if let Some(m) = v.as_object_mut() { for k in keys { if m.get(k) == Some(&Value::Null) { m.remove(k); } } }
}

pub fn validate_order(body: &Value) -> R<Value> {
    let symbol = body.get("symbol").and_then(Value::as_str).unwrap_or("");
    let side = body.get("side").and_then(Value::as_str).unwrap_or("");
    let q = body.get("quantity").and_then(Value::as_str);
    let l = body.get("limitPrice").and_then(Value::as_str);
    let digits = |s: &str, int: usize, frac: usize| {
        let (a, b) = s.split_once('.').map(|(a, b)| (a, Some(b))).unwrap_or((s, None));
        !a.is_empty() && a.len() <= int && a.bytes().all(|c| c.is_ascii_digit()) && b.is_none_or(|b| !b.is_empty() && b.len() <= frac && b.bytes().all(|c| c.is_ascii_digit()))
    };
    let ok = symbol_ok(symbol) && (side == "buy" || side == "sell") && q.is_some_and(|q| digits(q, 7, 6)) && l.is_some_and(|l| digits(l, 7, 4)) && symbol != "BTC" && {
        let (qn, ln) = (q.unwrap().parse::<f64>().unwrap_or(0.0), l.unwrap().parse::<f64>().unwrap_or(0.0));
        qn > 0.0 && ln > 0.0 && qn * ln <= 10_000_000.0
    };
    if !ok { return Err(InvestmentError::bad("Enter a stock/ETF ticker, buy or sell, positive share quantity, and a USD limit price.")); }
    Ok(obj! {"symbol" => symbol, "side" => side, "quantity" => q.unwrap(), "limitPrice" => l.unwrap()})
}

/// Sets every account that follows the brokerage to its value. Returns how many changed.
pub fn follow_brokerage(db: &Db, brokerage: &str, portfolio: Option<&Value>) -> usize {
    let Some(value) = portfolio.and_then(|p| p.get("totalValue")).and_then(Value::as_f64).filter(|v| v.is_finite() && *v >= 0.0) else { return 0 };
    let balance = crate::plaid::js_round(value * 100.0) / 100.0;
    let now = util::now_ms();
    let changed: Vec<Envelope> = db.of_type("account").into_iter()
        .filter(|e| e.data.get("follows").and_then(Value::as_str) == Some(brokerage) && e.data.get("balance").and_then(Value::as_f64) != Some(balance))
        .map(|e| { let mut n = e.clone(); n.data.set("balance", balance); n.updated_at = now.max(e.updated_at + 1); n.deleted = false; n.seq = None; n }).collect();
    if !changed.is_empty() { let _ = db.upsert(&changed, "investments"); }
    changed.len()
}

fn err(e: InvestmentError) -> Response { Response::error(e.status, &e.message) }

/// `/api/investments…` (already authorized).
pub fn route(inv: &Arc<Investments>, req: &Request, device: &str, bearer: bool) -> Response {
    let path = &req.path["/api/investments".len()..];
    let result: R<Response> = (|| {
        if req.method == "GET" && path.is_empty() { return Ok(Response::json(200, &inv.state())); }
        if req.method == "GET" && path == "/scores" { return Ok(Response::json(200, &inv.scores())); }
        if req.method == "GET" && path.starts_with("/history/") {
            let symbol = percent_decode(&path["/history/".len()..]).ok_or_else(|| InvestmentError::new("Unknown security.", 404))?.to_uppercase();
            return Ok(Response::json(200, &inv.past(&symbol)?));
        }
        if req.method == "GET" && path == "/connect/status" {
            if device.is_empty() { return Err(InvestmentError::new("Pair this device before checking sign-in.", 401)); }
            return Ok(Response::json(200, &inv.broker.connection_status(device)));
        }
        if req.method == "POST" {
            if device.is_empty() { return Err(InvestmentError::new("Pair this device before using Investments.", 401)); }
            if path == "/research/cutover" {
                if !bearer { return Ok(Response::error(401, "unauthorized")); }
                return Ok(Response::json(202, &research::cutover(inv, req.param("dry") == Some("1"))?));
            }
            if !req.header("content-type").unwrap_or("").starts_with("application/json") { return Ok(Response::error(415, "expected application/json")); }
            let body = json::parse(std::str::from_utf8(&req.body).unwrap_or("")).map_err(|_| InvestmentError::bad("invalid JSON"))?;
            if !body.is_object() { return Err(InvestmentError::bad("Expected an investment request.")); }
            return match path {
                "/connect" => Ok(Response::json(200, &inv.begin(device, body.get("browser").and_then(Value::as_str).unwrap_or("device"))?)),
                "/connect/cancel" => { inv.broker.cancel_connection(device); Ok(Response::json(200, &obj! {"ok" => true})) }
                "/connect/complete" => Ok(Response::json(200, &inv.complete(&crate::json::js_string(body.get("callback").unwrap_or(&Value::String(String::new()))), device)?)),
                "/disconnect" => Ok(Response::json(200, &inv.disconnect()?)),
                "/settings" => Ok(Response::json(200, &inv.configure(&body)?)),
                "/positions/refresh" => Ok(Response::json(202, &inv.refresh()?)),
                "/positions/bet" => Ok(Response::json(200, &inv.set_bet(&body)?)),
                "/research" => Ok(Response::json(202, &inv.research_now()?)),
                "/orders/preview" => Ok(Response::json(200, &inv.preview(&body, device)?)),
                "/orders/confirm" => Ok(Response::json(200, &inv.confirm(&crate::json::js_string(body.get("id").unwrap_or(&Value::String(String::new()))), device)?)),
                _ => Ok(Response::error(404, "Unknown investment request.")),
            };
        }
        Ok(Response::error(404, "Unknown investment request."))
    })();
    match result {
        Ok(r) => r,
        Err(e) if e.status == 0 => Response::error(502, "The investment connection could not complete this request. Reconnect Robinhood or check Codex sign-in on the Mac."),
        Err(e) => err(e),
    }
}

/// The browser's return from Robinhood sign-in, on this computer.
pub fn oauth_callback(inv: Option<&Arc<Investments>>, req: &Request) -> Response {
    let mut status = 200;
    let mut message = "Robinhood connected. Return to Ledger; this tab can be closed.";
    let outcome = match inv {
        None => Err(InvestmentError::new("Update the Ledger server before connecting Robinhood.", 503)),
        Some(i) => i.complete_local(&format!("{}{}", model::oauth_redirect(), req.search())),
    };
    if let Err(e) = outcome {
        status = e.status;
        message = "Robinhood sign-in did not finish. Return to Ledger and start a new connection.";
    }
    Response::text(status, message, &[("Cache-Control", "no-store"), ("Referrer-Policy", "no-referrer"), ("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"), ("X-Content-Type-Options", "nosniff")])
}

#[cfg(test)]
mod tests_method3;
#[cfg(test)]
mod tests_pipeline;
