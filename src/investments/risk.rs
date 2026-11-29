//! Portfolio allocation and market risk: weekly beta against SPY, sectors and primary bets (SPYG looked
//! through to its holdings), the bets you assign, and the background reads that fill them in.

use super::broker::Session;
use super::holdings::{usable_holdings, SPYG_HOLDINGS_URL};
use super::js::{date_parse, finite, iso, number};
use crate::json::{Map, Value};
use crate::obj;
use crate::regex::Regex;

const WEEK: i64 = 7 * 86_400_000;
pub const BETA_METHOD: &str = "Two years of completed weekly, split-adjusted price returns against SPY; OLS with an intercept, at least 52 matched consecutive weekly returns. Dividends excluded.";

/// The two years of completed weeks before this one (the current week is always left out).
pub fn history_window(at: i64) -> (i64, i64) {
    let day = super::js::eastern_day(at);
    let mut end = date_parse(&format!("{day}T00:00:00Z")).unwrap_or(0);
    let wd = (end.div_euclid(86_400_000) + 4).rem_euclid(7);
    end -= ((wd + 6) % 7) * 86_400_000;
    (end - 105 * WEEK, end)
}

fn closes(series: &Value, end: i64) -> Option<Vec<(i64, f64)>> {
    if series.str_or("interval", "") != "week" || series.str_or("bounds", "") != "regular" { return None; }
    let bars = series.get("bars").and_then(Value::as_array)?;
    let mut out: Vec<(i64, f64)> = Vec::new();
    for bar in bars {
        if bar.is_null() { continue; }
        let Some(time) = date_parse(bar.str_or("begins_at", "")) else { continue };
        let price = number(bar.get("close_price"));
        if time >= end || time < end - 105 * WEEK { continue; }
        if out.iter().any(|(t, _)| *t == time) { return None; }
        if bar.get("interpolated") == Some(&Value::Bool(true)) || price.is_none_or(|p| p <= 0.0) { continue; }
        if (time.div_euclid(86_400_000) + 4).rem_euclid(7) != 1 || time.rem_euclid(86_400_000) != 0 { return None; }
        out.push((time, price.unwrap()));
    }
    Some(out)
}

/// Beta, fit and volatility from matched weekly returns; None when the series don't line up.
pub fn estimate_beta(stock: &Value, benchmark: &Value, end: i64) -> Option<Value> {
    let s = closes(stock, end)?;
    let m = closes(benchmark, end)?;
    let get = |list: &[(i64, f64)], t: i64| list.iter().find(|(x, _)| *x == t).map(|(_, p)| *p);
    if get(&s, end - WEEK).is_none() || get(&m, end - WEEK).is_none() { return None; }
    let mut sorted = s.clone();
    sorted.sort_by_key(|(t, _)| *t);
    let mut rows: Vec<(i64, f64, f64)> = Vec::new();
    for (time, price) in sorted {
        let (Some(sp), Some(mp), Some(mn)) = (get(&s, time - WEEK), get(&m, time - WEEK), get(&m, time)) else { continue };
        let x = mn / mp - 1.0;
        let y = price / sp - 1.0;
        if !x.is_finite() || !y.is_finite() { return None; }
        rows.push((time, x, y));
    }
    if rows.len() < 52 { return None; }
    let n = rows.len() as f64;
    let mx = rows.iter().fold(0.0, |a, r| a + r.1) / n;
    let my = rows.iter().fold(0.0, |a, r| a + r.2) / n;
    let (mut xx, mut yy, mut xy) = (0.0, 0.0, 0.0);
    for r in &rows { xx += (r.1 - mx).powf(2.0); yy += (r.2 - my).powf(2.0); xy += (r.1 - mx) * (r.2 - my); }
    if xx <= 1e-12 { return None; }
    let value = xy / xx;
    let vol = (52.0 * yy / (n - 1.0)).sqrt();
    if !value.is_finite() || !vol.is_finite() { return None; }
    let close_date = |t: i64| iso(t + 4 * 86_400_000)[..10].to_string();
    Some(obj! {
        "value" => value, "rSquared" => if yy > 1e-12 { (xy.powf(2.0) / (xx * yy)).max(0.0).min(1.0) } else { 0.0 },
        "annualizedVolatility" => vol, "observations" => rows.len(), "startDate" => close_date(rows[0].0 - WEEK), "endDate" => close_date(rows[rows.len() - 1].0),
    })
}

pub fn beta_band(beta: f64) -> (&'static str, &'static str) {
    if beta < 0.0 { ("negative", "Negative beta · below 0") }
    else if beta < 0.8 { ("below", "Lower sensitivity · 0–0.8") }
    else if beta <= 1.2 { ("market", "Market-like · 0.8–1.2") }
    else if beta < 1.5 { ("elevated", "Elevated sensitivity · 1.2–1.5") }
    else { ("high", "High sensitivity · 1.5+") }
}

fn utf16_slice(s: &str, n: usize) -> String { let u: Vec<u16> = s.encode_utf16().collect(); String::from_utf16_lossy(&u[..n.min(u.len())]) }

/// A suggested primary bet from a sourced business profile (never from the ticker alone).
pub fn suggest_bet(p: &Value, description: &str) -> Option<Value> {
    let as_of = p.get("profile").map(|x| x.str_or("asOf", "").to_string()).unwrap_or_default();
    let result = |label: &str, rationale: String| obj! {"label" => label, "source" => "suggested", "rationale" => rationale, "asOf" => as_of.as_str()};
    match p.str_or("kind", "") {
        "etf" => return Some(result("Core funds", "Fund holding, kept separate from direct company bets. Underlying holdings are not attributed.".into())),
        "crypto" => return Some(result("Crypto", "Verified crypto asset; no company sector is assumed.".into())),
        _ => {}
    }
    let profile = p.get("profile")?;
    let sector = profile.str_or("sector", "");
    let industry = profile.str_or("industry", "");
    let text = utf16_slice(description, 6000);
    let re = |p: &str, f: &str| Regex::of(p, f);
    let label = if re("semiconductors", "i").is_match(industry) { "Semiconductors & compute" }
        else if re("nuclear (components|reactors|fuel|steam)", "i").is_match(&text) { "Nuclear technology" }
        else if re("electric vehicles", "i").is_match(&utf16_slice(&text, 300)) { "Electric transport & storage" }
        else if re("^Health (Technology|Services)$", "i").is_match(sector) || re("provision of healthcare services", "i").is_match(&utf16_slice(&text, 250)) { "Healthcare" }
        else if re("aerospace.*defense", "i").is_match(industry) { "Aerospace & defense" }
        else if re("^Finance$", "i").is_match(sector) { "Banking & payments" }
        else if re("^Energy Minerals$", "i").is_match(sector) { "Energy supply" }
        else if re("cloud|amazon web services", "i").is_match(&text) { "Cloud & digital platforms" }
        else if re("mobility.*delivery|ride services", "i").is_match(&text) { "Mobility & delivery" }
        else if re("food|beverages", "i").is_match(industry) { "Consumer staples" }
        else { return None };
    let more = if text.encode_utf16().count() > 400 { "…" } else { "" };
    Some(result(label, format!("Suggested from Robinhood's {sector} / {industry} profile. {}{more}", utf16_slice(&text, 400))))
}

/// Your bets over the suggested ones, for direct holdings and SPYG's; analytics recomputed.
pub fn apply_bet_overrides(p: &mut Value, overrides: &Value, at: Option<i64>) {
    if let Some(positions) = p.get_mut("positions").and_then(Value::as_array_mut) {
        for position in positions.iter_mut() {
            if let Some(o) = overrides.get(position.str_or("symbol", "")) {
                let mut bet = o.clone();
                bet.set("source", "custom");
                bet.set("rationale", "Primary investment bet assigned by you.");
                position.set("bet", bet);
            }
        }
    }
    if let Some(holdings) = p.get_mut("spygHoldings").and_then(|h| h.get_mut("holdings")).and_then(Value::as_array_mut) {
        for holding in holdings.iter_mut() {
            if let Some(o) = holding.get("symbol").and_then(Value::as_str).and_then(|s| overrides.get(s)).cloned() {
                let mut bet = o;
                bet.set("source", "custom");
                bet.set("rationale", "Primary investment bet assigned by you; applied to direct and SPYG exposure.");
                holding.set("bet", bet);
            }
        }
    }
    if let Some(analytics) = p.get("analytics").cloned() {
        let as_of = analytics.str_or("asOf", "").to_string();
        let warnings: Vec<String> = analytics.get("warnings").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
        let mut next = portfolio_analytics(p, at.unwrap_or_else(|| date_parse(&as_of).unwrap_or(0)), &warnings);
        next.set("asOf", as_of);
        p.set("analytics", next);
    }
}

#[derive(Clone)]
struct Row { symbol: String, name: String, kind: String, value: f64, direct: f64, fund: f64, profile: Option<Value>, beta: Option<Value>, bet: Option<Value> }

fn allocation_positions(p: &Value, at: i64) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::new();
    let holdings = p.get("spygHoldings").filter(|h| usable_holdings(Some(h), at));
    for position in p.get("positions").and_then(Value::as_array).cloned().unwrap_or_default() {
        let Some(value) = finite(position.get("value")).filter(|v| *v >= 0.0) else { continue };
        let base = |kind: &str, direct: f64, fund: f64| Row {
            symbol: position.str_or("symbol", "").into(), name: position.str_or("name", "").into(), kind: kind.into(), value, direct, fund,
            profile: position.get("profile").cloned(), beta: position.get("beta").cloned(), bet: position.get("bet").cloned(),
        };
        if position.str_or("symbol", "") != "SPYG" { rows.push(base(position.str_or("kind", ""), value, 0.0)); continue; }
        let Some(h) = holdings else { rows.push(base("spygUnmapped", 0.0, value)); continue };
        let mut covered = 0.0;
        for holding in h.get("holdings").and_then(Value::as_array).cloned().unwrap_or_default() {
            let weight = holding.get("weight").and_then(Value::as_f64).unwrap_or(0.0);
            let v = value * weight;
            covered += weight;
            let kind = match holding.str_or("assetType", "") { "equity" => "stock", "cash" => "fundCash", _ => "fundOther" };
            rows.push(Row { symbol: holding.str_or("symbol", "").into(), name: holding.str_or("name", "").into(), kind: kind.into(), value: v, direct: 0.0, fund: v,
                profile: holding.get("profile").cloned(), beta: holding.get("beta").cloned(), bet: holding.get("bet").cloned() });
        }
        let remainder = value * (1.0 - covered).max(0.0);
        if remainder > 0.000001 { rows.push(Row { symbol: String::new(), name: "SPYG unreported remainder".into(), kind: "fundOther".into(), value: remainder, direct: 0.0, fund: remainder, profile: None, beta: None, bet: None }); }
    }
    let mut combined: Vec<Row> = Vec::new();
    let mut others: Vec<Row> = Vec::new();
    for row in rows {
        if row.symbol.is_empty() { others.push(row); continue; }
        match combined.iter_mut().find(|r| r.symbol == row.symbol) {
            None => combined.push(row),
            Some(e) => {
                e.value += row.value; e.direct += row.direct; e.fund += row.fund;
                if row.profile.is_some() { e.profile = row.profile.clone(); }
                if row.beta.is_some() { e.beta = row.beta.clone(); }
                if row.bet.is_some() { e.bet = row.bet.clone(); }
                if row.name != row.symbol { e.name = row.name.clone(); }
            }
        }
    }
    combined.extend(others);
    combined.sort_by(|a, b| b.value.partial_cmp(&a.value).unwrap_or(std::cmp::Ordering::Equal));
    combined
}

struct Bucket { id: String, label: String, value: f64, weight: f64, symbols: Vec<String>, covered_beta: Option<f64>, beta_coverage: Option<f64> }

impl Bucket {
    fn to_value(&self) -> Value {
        let mut v = obj! {"id" => self.id.as_str(), "label" => self.label.as_str(), "value" => self.value, "weight" => self.weight, "symbols" => Value::Array(self.symbols.iter().map(Value::from).collect())};
        if let Some(b) = self.covered_beta { v.set("coveredBeta", b); }
        if let Some(c) = self.beta_coverage { v.set("betaCoverage", c); }
        v
    }
}

/// Allocation by the account total when it reconciles; exposure that can't be classified stays visible.
pub fn portfolio_analytics(p: &Value, at: i64, warnings: &[String]) -> Value {
    let valid = |v: Option<&Value>| finite(v).filter(|x| *x >= 0.0);
    let positions = p.get("positions").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut priced: Vec<Value> = positions.iter().filter(|x| valid(x.get("value")).is_some()).cloned().collect();
    priced.sort_by(|a, b| b.get("value").and_then(Value::as_f64).partial_cmp(&a.get("value").and_then(Value::as_f64)).unwrap_or(std::cmp::Ordering::Equal));
    let priced_value = priced.iter().fold(0.0, |a, x| a + x.get("value").and_then(Value::as_f64).unwrap_or(0.0));
    let cash = valid(p.get("cash")).unwrap_or(0.0);
    let account = valid(p.get("totalValue")).filter(|x| *x > 0.0);
    let reconciliation = account.map(|a| a - priced_value - cash).unwrap_or(0.0);
    let basis = if account.is_some() && reconciliation >= -0.01 { "account" } else { "pricedAssets" };
    let denominator = if basis == "account" { account.unwrap() } else { priced_value + cash };
    let weight = |v: f64| if denominator > 0.0 { v / denominator } else { 0.0 };
    let mut sectors: Vec<Bucket> = Vec::new();
    let mut bands: Vec<Bucket> = Vec::new();
    let mut bets: Vec<Bucket> = Vec::new();
    let add = |map: &mut Vec<Bucket>, id: &str, label: &str, value: f64, symbol: Option<&str>| {
        let i = match map.iter().position(|b| b.id == id) { Some(i) => i, None => { map.push(Bucket { id: id.into(), label: label.into(), value: 0.0, weight: 0.0, symbols: Vec::new(), covered_beta: None, beta_coverage: None }); map.len() - 1 } };
        let b = &mut map[i];
        b.value += value;
        b.weight = weight(b.value);
        if let Some(s) = symbol { b.symbols.push(s.to_string()); }
    };
    let (mut classified, mut bet_value, mut beta_value, mut weighted_beta) = (0.0, 0.0, 0.0, 0.0);
    for position in &priced {
        let value = position.get("value").and_then(Value::as_f64).unwrap_or(0.0);
        let symbol = position.str_or("symbol", "");
        match position.get("beta").and_then(|b| b.get("value")).and_then(Value::as_f64).filter(|b| b.is_finite()) {
            Some(beta) => { let (id, label) = beta_band(beta); add(&mut bands, id, label, value, Some(symbol)); beta_value += value; weighted_beta += value * beta; }
            None => add(&mut bands, "unknown", "Beta unavailable", value, Some(symbol)),
        }
    }
    let exposures = allocation_positions(p, at);
    for x in &exposures {
        let (v, s) = (x.value, Some(x.symbol.as_str()));
        match x.kind.as_str() {
            "spygUnmapped" => add(&mut sectors, "spyg:unmapped", "SPYG holdings unavailable", v, s),
            "fundCash" => add(&mut sectors, "fundCash", "SPYG cash & equivalents", v, None),
            "fundOther" => add(&mut sectors, "fundOther", "SPYG other / unmapped", v, None),
            "etf" => add(&mut sectors, "funds", "Other funds / ETFs", v, s),
            "crypto" => add(&mut sectors, "crypto", "Crypto", v, s),
            _ => match x.profile.as_ref().map(|p| p.str_or("sector", "")).filter(|s| !s.is_empty()) {
                Some(sector) => { add(&mut sectors, &format!("sector:{sector}"), sector, v, s); classified += v; }
                None => add(&mut sectors, "unknown", "Sector unavailable", v, s),
            },
        }
        match x.kind.as_str() {
            "spygUnmapped" => add(&mut bets, "spyg:unmapped", "SPYG holdings unavailable", v, s),
            "fundCash" => add(&mut bets, "fundCash", "SPYG cash & equivalents", v, None),
            "fundOther" => add(&mut bets, "fundOther", "SPYG other / unmapped", v, None),
            _ => match &x.bet {
                Some(bet) => { let label = bet.str_or("label", ""); add(&mut bets, &format!("bet:{}", label.to_lowercase()), label, v, s); bet_value += v; }
                None => add(&mut bets, "unknown", "Unassigned bet", v, s),
            },
        }
    }
    for map in [&mut sectors, &mut bands, &mut bets] {
        if cash > 0.0 { add(map, "cash", "Cash", cash, None); }
        if basis == "account" && reconciliation > 0.01 { add(map, "unreconciled", "Unreconciled balance", reconciliation, None); }
    }
    let unpriced: Vec<String> = positions.iter().filter(|x| valid(x.get("value")).is_none()).map(|x| x.str_or("symbol", "").to_string()).collect();
    let mut all: Vec<String> = warnings.to_vec();
    let held_spyg = positions.iter().find(|x| x.str_or("symbol", "") == "SPYG");
    let holdings = p.get("spygHoldings").filter(|h| usable_holdings(Some(h), at));
    if held_spyg.is_some() && holdings.is_none() { all.push("SPYG holdings are unavailable or older than 8 days; its value is unmapped rather than treated as a company sector.".into()); }
    if let (Some(_), Some(w)) = (held_spyg, holdings.and_then(|h| h.get("warning")).and_then(Value::as_str)) { all.push(w.to_string()); }
    if account.is_none() { all.push("Account total unavailable; weights use priced holdings plus verified cash.".into()); }
    else if basis == "pricedAssets" { all.push("Quotes plus cash exceed the broker account total; weights use priced holdings plus cash. Refresh to reconcile.".into()); }
    if valid(p.get("cash")).is_none() { all.push("Cash is unavailable; the account remainder may include cash.".into()); }
    if basis == "account" && reconciliation > 0.01 { all.push("The account remainder is unclassified and may reflect quote timing or missing positions.".into()); }
    if !unpriced.is_empty() { all.push(format!("Unpriced holdings: {}. Their weights and risk cannot be established.", unpriced.join(", "))); }
    let mut unique: Vec<String> = Vec::new();
    for w in all { if !unique.contains(&w) { unique.push(w); } }
    let sort = |map: &mut Vec<Bucket>| map.sort_by(|a, b| b.value.partial_cmp(&a.value).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.id.cmp(&b.id)));
    sort(&mut sectors);
    sort(&mut bands);
    sort(&mut bets);
    let largest_sector = sectors.iter().find(|x| x.id.starts_with("sector:")).map(|b| obj! {"label" => b.label.as_str(), "weight" => b.weight});
    for map in [&mut sectors, &mut bets] {
        for row in map.iter_mut() {
            let covered: Vec<&Row> = exposures.iter().filter(|x| row.symbols.contains(&x.symbol) && x.kind != "spygUnmapped" && x.beta.as_ref().and_then(|b| b.get("value")).and_then(Value::as_f64).is_some_and(f64::is_finite)).collect();
            let value = covered.iter().fold(0.0, |s, x| s + x.value);
            if value > 0.0 {
                row.covered_beta = Some(covered.iter().fold(0.0, |s, x| s + x.value * x.beta.as_ref().unwrap().get("value").and_then(Value::as_f64).unwrap()) / value);
                row.beta_coverage = Some(if row.value > 0.0 { value / row.value } else { 0.0 });
            }
        }
    }
    let largest_bet = bets.iter().find(|x| x.id.starts_with("bet:")).map(|b| obj! {"label" => b.label.as_str(), "weight" => b.weight});
    let securities: Vec<&Row> = exposures.iter().filter(|x| !x.symbol.is_empty() && x.kind != "spygUnmapped").collect();
    let mut out = Map::new();
    out.insert("asOf", iso(at));
    out.insert("source", if held_spyg.is_some() { "State Street SPYG holdings; Robinhood fundamentals and price history" } else { "Robinhood fundamentals and price history" });
    out.insert("benchmark", "SPY");
    out.insert("method", BETA_METHOD);
    out.insert("basis", basis);
    out.insert("denominator", denominator);
    out.insert("pricedValue", priced_value);
    out.insert("unpricedSymbols", Value::Array(unpriced.iter().map(Value::from).collect()));
    out.insert("reconciliation", reconciliation);
    out.insert("warnings", Value::Array(unique.into_iter().map(Value::from).collect()));
    out.insert("sectors", Value::Array(sectors.iter().map(Bucket::to_value).collect()));
    out.insert("betaBands", Value::Array(bands.iter().map(Bucket::to_value).collect()));
    out.insert("sectorCoverage", weight(classified));
    out.insert("betaCoverage", weight(beta_value));
    out.insert("bets", Value::Array(bets.iter().map(Bucket::to_value).collect()));
    out.insert("betCoverage", weight(bet_value));
    if let Some(b) = largest_bet { out.insert("largestBet", b); }
    if beta_value > 0.0 { out.insert("coveredHoldingsBeta", weighted_beta / beta_value); }
    if basis == "account" && unpriced.is_empty() && reconciliation.abs() <= 0.01 && beta_value >= priced_value - 0.01 && valid(p.get("cash")).is_some() {
        out.insert("accountBeta", if denominator > 0.0 { weighted_beta / denominator } else { 0.0 });
    }
    if let Some(first) = securities.first() { out.insert("largestHolding", obj! {"symbol" => first.symbol.as_str(), "weight" => weight(first.value)}); }
    out.insert("topFiveWeight", weight(securities.iter().take(5).fold(0.0, |a, x| a + x.value)));
    if let Some(spyg) = held_spyg {
        let status = match holdings { Some(h) => if h.get("warning").and_then(Value::as_str).is_some_and(|w| w.contains("cached")) { "cached" } else { "current" }, None => "unavailable" };
        let mut look = obj! {"symbol" => "SPYG", "status" => status};
        if let Some(a) = holdings.and_then(|h| h.get("asOf")).or_else(|| p.get("spygHoldings").and_then(|h| h.get("asOf"))) { look.set("asOf", a.clone()); }
        look.set("sourceURL", SPYG_HOLDINGS_URL);
        let list = holdings.and_then(|h| h.get("holdings")).and_then(Value::as_array);
        look.set("holdingCount", list.map(Vec::len).unwrap_or(0));
        look.set("fundWeight", weight(spyg.get("value").and_then(Value::as_f64).unwrap_or(0.0)));
        look.set("holdingsCoverage", list.map(|l| l.iter().fold(0.0, |s, x| s + x.get("weight").and_then(Value::as_f64).unwrap_or(0.0))).unwrap_or(0.0));
        look.set("exposures", Value::Array(securities.iter().map(|x| {
            let mut e = obj! {"symbol" => x.symbol.as_str(), "name" => x.name.as_str(), "value" => x.value, "weight" => weight(x.value), "directValue" => x.direct, "fundValue" => x.fund};
            if let Some(s) = x.profile.as_ref().and_then(|p| p.get("sector")) { e.set("sector", s.clone()); }
            if let Some(b) = x.bet.as_ref().and_then(|b| b.get("label")) { e.set("bet", b.clone()); }
            if let Some(b) = &x.beta { e.set("beta", b.clone()); }
            e
        }).collect()));
        out.insert("lookThrough", look);
    }
    if let Some(s) = largest_sector { out.insert("largestSector", s); }
    Value::Object(out)
}

/// Sector profiles, suggested bets and weekly betas, read in the background (never on the order path).
pub fn enrich_portfolio(b: &mut Session, p: &mut Value, at: i64) {
    let mut warnings: Vec<String> = Vec::new();
    let positions = p.get("positions").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut securities: Vec<Value> = positions.iter().filter(|x| x.str_or("kind", "") != "crypto").cloned().collect();
    if let Some(h) = p.get("spygHoldings").filter(|h| usable_holdings(Some(h), at)) {
        for holding in h.get("holdings").and_then(Value::as_array).cloned().unwrap_or_default() {
            let Some(symbol) = holding.get("symbol").and_then(Value::as_str) else { continue };
            if holding.str_or("assetType", "") == "equity" && !securities.iter().any(|s| s.str_or("symbol", "") == symbol) {
                let mut s = obj! {"symbol" => symbol, "name" => holding.get("name").cloned().unwrap_or_default(), "kind" => "stock", "quantity" => 0};
                for k in ["profile", "bet", "beta"] { if let Some(v) = holding.get(k) { s.set(k, v.clone()); } }
                securities.push(s);
            }
        }
    }
    let profile_at = |x: &Value| x.get("profile").and_then(|p| p.get("asOf")).and_then(Value::as_str).and_then(date_parse);
    let mut needs: Vec<String> = securities.iter().filter(|x| x.get("profile").is_none() || profile_at(x).is_none_or(|t| at - t > 2 * 86_400_000)).map(|x| x.str_or("symbol", "").to_string()).collect();
    for s in securities.iter_mut() {
        if s.get("profile").is_some() {
            let t = profile_at(s);
            if t.is_none_or(|t| t > at || at - t > 8 * 86_400_000) {
                if let Some(m) = s.as_object_mut() { m.remove("profile"); m.remove("bet"); }
                let sym = s.str_or("symbol", "").to_string();
                if !needs.contains(&sym) { needs.push(sym); }
            }
        }
    }
    if b.has("get_equity_fundamentals") {
        for chunk in needs.chunks(10) {
            let symbols: Vec<Value> = chunk.iter().map(Value::from).collect();
            let result: Result<(), String> = (|| {
                let data = b.call("get_equity_fundamentals", obj! {"symbols" => Value::Array(symbols.clone())}).map_err(|e| e.message)?;
                let rows = data.get("results").and_then(Value::as_array).ok_or("Invalid fundamentals")?;
                let mut seen: Vec<String> = Vec::new();
                for row in rows {
                    let sym = row.str_or("symbol", "").to_string();
                    if row.is_null() || !chunk.contains(&sym) || seen.contains(&sym) { return Err("Ambiguous fundamentals".into()); }
                    seen.push(sym);
                }
                for row in rows {
                    let sym = row.str_or("symbol", "");
                    let Some(position) = securities.iter_mut().find(|s| s.str_or("symbol", "") == sym) else { continue };
                    if row.str_or("industry", "") == "Investment Trusts Or Mutual Funds" && position.str_or("kind", "") == "unknown" { position.set("kind", "etf"); }
                    let sector = row.get("sector").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    let date = row.str_or("market_date", "");
                    let fresh = super::js::real_day(date) || (date.len() == 10 && date.as_bytes()[4] == b'-');
                    if !sector.is_empty() && row.str_or("sector", "").encode_utf16().count() <= 120 && fresh && date_parse(date).is_some_and(|t| t <= at && at - t <= 8 * 86_400_000) {
                        let industry: String = row.get("industry").and_then(Value::as_str).map(|i| utf16_slice(i, 160)).unwrap_or_default();
                        position.set("profile", obj! {"sector" => sector, "industry" => industry, "asOf" => date});
                        let description = row.get("description").and_then(Value::as_str).unwrap_or("").to_string();
                        match suggest_bet(position, &description) { Some(bet) => position.set("bet", bet), None => { if let Some(m) = position.as_object_mut() { m.remove("bet"); } } }
                    }
                }
                Ok(())
            })();
            if result.is_err() { warnings.push("Some sector classifications are unavailable. Refresh positions to retry.".into()); }
        }
    } else {
        warnings.push("This Robinhood connection does not expose sector classifications.".into());
    }
    // Write the profiles back to the direct positions.
    if let Some(list) = p.get_mut("positions").and_then(Value::as_array_mut) {
        for position in list.iter_mut() {
            if let Some(s) = securities.iter().find(|s| s.str_or("symbol", "") == position.str_or("symbol", "")) {
                for k in ["kind", "profile", "bet"] { match s.get(k) { Some(v) => position.set(k, v.clone()), None => { if let Some(m) = position.as_object_mut() { m.remove(k); } } } }
            }
            let kind = position.str_or("kind", "").to_string();
            if position.get("bet").is_none() && (kind == "etf" || kind == "crypto") {
                if let Some(mut bet) = suggest_bet(position, "") {
                    if bet.str_or("asOf", "").is_empty() { bet.set("asOf", iso(at)[..10].to_string()); }
                    position.set("bet", bet);
                }
            }
        }
    }
    let (start, end) = history_window(at);
    let last_week = iso(end - 3 * 86_400_000)[..10].to_string();
    let needs_beta: Vec<String> = securities.iter().filter(|x| x.get("beta").and_then(|b| b.get("endDate")).and_then(Value::as_str) != Some(last_week.as_str())).map(|x| x.str_or("symbol", "").to_string()).collect();
    for s in securities.iter_mut() { if needs_beta.contains(&s.str_or("symbol", "").to_string()) { if let Some(m) = s.as_object_mut() { m.remove("beta"); } } }
    let mut series: Vec<(String, Value)> = Vec::new();
    if b.has("get_equity_historicals") {
        let mut symbols: Vec<String> = Vec::new();
        if !needs_beta.is_empty() { for s in std::iter::once("SPY".to_string()).chain(needs_beta.iter().cloned()) { if !symbols.contains(&s) { symbols.push(s); } } }
        for chunk in symbols.chunks(10) {
            let args = obj! {"symbols" => Value::Array(chunk.iter().map(Value::from).collect()), "start_time" => iso(start), "end_time" => iso(end), "interval" => "week", "bounds" => "regular", "adjustment_type" => "split"};
            let result: Result<(), String> = (|| {
                let data = b.call("get_equity_historicals", args).map_err(|e| e.message)?;
                let rows = data.get("results").and_then(Value::as_array).ok_or("Invalid price history")?;
                let mut seen: Vec<String> = Vec::new();
                for row in rows {
                    let sym = row.str_or("symbol", "").to_string();
                    if row.is_null() || !chunk.contains(&sym) || seen.contains(&sym) { return Err("Ambiguous price history".into()); }
                    seen.push(sym);
                }
                for row in rows { series.push((row.str_or("symbol", "").to_string(), row.clone())); }
                Ok(())
            })();
            if result.is_err() { warnings.push("Some weekly price histories are unavailable. Refresh positions to retry.".into()); }
        }
        if let Some((_, bench)) = series.iter().find(|(s, _)| s == "SPY").cloned() {
            for s in securities.iter_mut() {
                let sym = s.str_or("symbol", "").to_string();
                if !needs_beta.contains(&sym) { continue; }
                if let Some((_, stock)) = series.iter().find(|(x, _)| *x == sym) {
                    match estimate_beta(stock, &bench, end) { Some(beta) => s.set("beta", beta), None => { if let Some(m) = s.as_object_mut() { m.remove("beta"); } } }
                }
            }
        }
    } else {
        warnings.push("This Robinhood connection does not expose the history required for beta.".into());
    }
    if let Some(list) = p.get_mut("positions").and_then(Value::as_array_mut) {
        for position in list.iter_mut() {
            if let Some(s) = securities.iter().find(|s| s.str_or("symbol", "") == position.str_or("symbol", "")) {
                match s.get("beta") { Some(v) => position.set("beta", v.clone()), None => { if let Some(m) = position.as_object_mut() { m.remove("beta"); } } }
            }
        }
    }
    let usable = p.get("spygHoldings").is_some_and(|h| usable_holdings(Some(h), at));
    if usable {
        if let Some(holdings) = p.get_mut("spygHoldings").and_then(|h| h.get_mut("holdings")).and_then(Value::as_array_mut) {
            for holding in holdings.iter_mut() {
                let Some(sym) = holding.get("symbol").and_then(Value::as_str).map(str::to_string) else { continue };
                if let Some(s) = securities.iter().find(|s| s.str_or("symbol", "") == sym) {
                    for k in ["profile", "bet", "beta"] { match s.get(k) { Some(v) => holding.set(k, v.clone()), None => { if let Some(m) = holding.as_object_mut() { m.remove(k); } } } }
                }
            }
        }
    }
    let analytics = portfolio_analytics(p, at, &warnings);
    p.set("analytics", analytics);
}
