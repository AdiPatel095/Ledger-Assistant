//! Public Stock Analysis forecast pages (through `curl`): price targets, ratings, recent analyst actions and the
//! annual estimate table, read from the page's embedded SvelteKit data without evaluating it. Paid fields are skipped.

use std::sync::{Arc, Mutex};

use super::js;
use super::model::symbol_ok;
use crate::json::{Map, Value};

const MAX_HTML_BYTES: usize = 2 * 1024 * 1024;

pub fn forecast_url(symbol: &str) -> String {
    let slug = symbol.trim().to_lowercase();
    let encoded: String = slug.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    format!("https://stockanalysis.com/stocks/{encoded}/forecast/")
}

/// The JS literal SvelteKit embeds (unquoted keys, `void 0`, leading-dot numbers) as JSON; `None` for undefined.
pub struct Literal<'a> { s: &'a [u8], i: usize }

fn ident(c: Option<&u8>) -> bool { c.is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'$') }

impl<'a> Literal<'a> {
    pub fn parse(source: &'a str, start: usize) -> Result<Option<Value>, String> { Literal { s: source.as_bytes(), i: start }.value() }

    fn skip(&mut self) { while self.i < self.s.len() && (self.s[self.i] as char).is_whitespace() { self.i += 1; } }
    fn starts(&self, w: &str) -> bool { self.s[self.i..].starts_with(w.as_bytes()) }

    fn value(&mut self) -> Result<Option<Value>, String> {
        self.skip();
        let Some(&c) = self.s.get(self.i) else { return Err("Unexpected end of literal.".into()) };
        match c {
            b'{' => return self.object().map(Some),
            b'[' => return self.array().map(Some),
            b'"' | b'\'' => return self.string(c).map(|s| Some(Value::String(s))),
            b'-' | b'.' | b'0'..=b'9' => return self.number().map(|n| Some(Value::Number(n))),
            _ => {}
        }
        for (word, v) in [("true", Some(Value::Bool(true))), ("false", Some(Value::Bool(false))), ("null", Some(Value::Null)), ("undefined", None), ("NaN", None), ("Infinity", None)] {
            if self.starts(word) && !ident(self.s.get(self.i + word.len())) { self.i += word.len(); return Ok(v); }
        }
        if self.starts("void") && self.s.get(self.i + 4).is_some_and(|c| (*c as char).is_whitespace()) { self.i += 4; self.skip(); self.value()?; return Ok(None); }
        if self.starts("new Date(") {
            self.i += 9;
            let arg = self.value()?;
            self.skip();
            if self.s.get(self.i) != Some(&b')') { return Err("Unterminated Date literal.".into()); }
            self.i += 1;
            return Ok(match arg {
                Some(Value::Number(n)) if n.is_finite() => Some(js::iso(n as i64).into()),
                Some(Value::String(s)) => js::date_parse(&s).map(|t| js::iso(t).into()),
                _ => None,
            });
        }
        Err(format!("Unexpected token at {}", self.i))
    }

    fn string(&mut self, quote: u8) -> Result<String, String> {
        self.i += 1;
        let mut out: Vec<u16> = Vec::new();
        let text = std::str::from_utf8(&self.s[self.i..]).map_err(|_| "Invalid text.".to_string())?;
        let mut chars = text.char_indices();
        while let Some((at, c)) = chars.next() {
            if c as u32 == quote as u32 { self.i += at + 1; return Ok(String::from_utf16_lossy(&out)); }
            if c == '\\' {
                let Some((_, e)) = chars.next() else { return Err("Unterminated escape.".into()) };
                let hex = |chars: &mut std::str::CharIndices, n: usize| -> Result<u16, String> {
                    let h: String = (0..n).filter_map(|_| chars.next().map(|(_, c)| c)).collect();
                    if h.len() != n || !h.chars().all(|c| c.is_ascii_hexdigit()) { return Err("Invalid escape.".into()); }
                    Ok(u16::from_str_radix(&h, 16).unwrap())
                };
                match e {
                    'n' => out.push(10), 'r' => out.push(13), 't' => out.push(9), 'b' => out.push(8), 'f' => out.push(12),
                    'u' => out.push(hex(&mut chars, 4)?), 'x' => out.push(hex(&mut chars, 2)?),
                    other => { let mut b = [0u16; 2]; out.extend_from_slice(other.encode_utf16(&mut b)); }
                }
            } else { let mut b = [0u16; 2]; out.extend_from_slice(c.encode_utf16(&mut b)); }
        }
        Err("Unterminated string.".into())
    }

    fn number(&mut self) -> Result<f64, String> {
        let start = self.i;
        let digits = |l: &mut Self| while l.i < l.s.len() && l.s[l.i].is_ascii_digit() { l.i += 1; };
        if self.s.get(self.i) == Some(&b'-') { self.i += 1; }
        digits(self);
        if self.s.get(self.i) == Some(&b'.') { self.i += 1; digits(self); }
        if matches!(self.s.get(self.i), Some(b'e') | Some(b'E')) { self.i += 1; if matches!(self.s.get(self.i), Some(b'+') | Some(b'-')) { self.i += 1; } digits(self); }
        let text = std::str::from_utf8(&self.s[start..self.i]).unwrap_or("");
        js::js_number_from(text).filter(|n| n.is_finite() && !text.is_empty()).ok_or_else(|| format!("Invalid number at {start}."))
    }

    fn array(&mut self) -> Result<Value, String> {
        self.i += 1;
        let mut out = Vec::new();
        self.skip();
        if self.s.get(self.i) == Some(&b']') { self.i += 1; return Ok(Value::Array(out)); }
        while self.i < self.s.len() {
            // `undefined` elements read as null in an array once serialized.
            out.push(self.value()?.unwrap_or(Value::Null));
            self.skip();
            match self.s.get(self.i) {
                Some(b',') => { self.i += 1; self.skip(); if self.s.get(self.i) == Some(&b']') { self.i += 1; return Ok(Value::Array(out)); } }
                Some(b']') => { self.i += 1; return Ok(Value::Array(out)); }
                _ => return Err(format!("Expected ',' or ']' at {}.", self.i)),
            }
        }
        Err("Unterminated array.".into())
    }

    fn object(&mut self) -> Result<Value, String> {
        self.i += 1;
        let mut out = Map::new();
        self.skip();
        if self.s.get(self.i) == Some(&b'}') { self.i += 1; return Ok(Value::Object(out)); }
        while self.i < self.s.len() {
            self.skip();
            let key = match self.s.get(self.i) {
                Some(&q) if q == b'"' || q == b'\'' => self.string(q)?,
                _ => {
                    let start = self.i;
                    while ident(self.s.get(self.i)) { self.i += 1; }
                    if self.i == start { return Err(format!("Expected object key at {}.", self.i)); }
                    String::from_utf8_lossy(&self.s[start..self.i]).into_owned()
                }
            };
            self.skip();
            if self.s.get(self.i) != Some(&b':') { return Err(format!("Expected ':' after key {key}.")); }
            self.i += 1;
            if let Some(v) = self.value()? { out.insert(key, v); }
            self.skip();
            match self.s.get(self.i) {
                Some(b',') => { self.i += 1; self.skip(); if self.s.get(self.i) == Some(&b'}') { self.i += 1; return Ok(Value::Object(out)); } }
                Some(b'}') => { self.i += 1; return Ok(Value::Object(out)); }
                _ => return Err(format!("Expected ',' or '}}' at {}.", self.i)),
            }
        }
        Err("Unterminated object.".into())
    }
}

fn num(v: Option<&Value>) -> Option<f64> { js::finite(v) }
fn rounded(v: Option<&Value>, digits: i32) -> Option<f64> { let f = 10f64.powi(digits); num(v).map(|n| js::round(n * f) / f) }
fn text(v: Option<&Value>, max: usize) -> Option<String> {
    let s = v?.as_str()?.trim();
    if s.is_empty() || s == "[PRO]" { return None; }
    Some(js::words(Some(&Value::from(s)), max))
}
fn iso_day(v: Option<&Value>) -> Option<String> {
    let s = text(v, 32)?;
    let day: String = s.encode_utf16().take(10).collect::<Vec<u16>>().iter().map(|u| char::from_u32(*u as u32).unwrap_or('?')).collect();
    let ok = day.len() == 10 && day.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() });
    (ok && js::date_parse(&day).is_some()).then_some(day)
}
fn put(m: &mut Map, k: &str, v: Option<impl Into<Value>>) { if let Some(v) = v { m.insert(k, v.into()); } }
fn at(v: Option<&Value>, i: usize) -> Option<&Value> { v.and_then(|a| a.at(i)) }

fn read_stat(raw: Option<&Value>) -> Option<Value> {
    let raw = raw.filter(|r| r.is_object())?;
    let (last, current, growth) = (num(raw.get("last")), num(raw.get("this")), rounded(raw.get("growth"), 2));
    if last.is_none() && current.is_none() && growth.is_none() { return None; }
    let mut m = Map::new();
    put(&mut m, "last", last);
    put(&mut m, "current", current);
    put(&mut m, "growthPct", growth);
    Some(Value::Object(m))
}

fn targets(t: &Value, analyst: bool, info: Option<&Value>) -> Option<Value> {
    let (avg_key, count_key) = if analyst { ("average", "count") } else { ("avg", "numPriceTargets") };
    if num(t.get(avg_key)).is_none() && num(t.get("median")).is_none() { return None; }
    let mut m = Map::new();
    let source = if analyst { "Analyst targets (via Stock Analysis)".to_string() } else {
        match text(t.get("source"), 160) { Some(s) if s == "spg" => "S&P Global (via Stock Analysis)".into(), Some(s) => s, None => "Stock Analysis".into() }
    };
    m.insert("source", source);
    m.insert("currency", text(t.get("currency"), 160).or_else(|| text(info.and_then(|i| i.get("curr")).and_then(|c| c.get("price")), 160)).unwrap_or_else(|| "USD".into()));
    put(&mut m, "avg", rounded(t.get(avg_key), 2));
    put(&mut m, "median", rounded(t.get("median"), 2));
    put(&mut m, "low", rounded(t.get("low"), 2));
    put(&mut m, "high", rounded(t.get("high"), 2));
    put(&mut m, "count", num(t.get(count_key)));
    if analyst { put(&mut m, "updated", iso_day(t.get("updated"))); }
    Some(Value::Object(m))
}

/// The snapshot from a forecast page's HTML.
pub fn parse_html(html: &str, symbol: &str, at_ms: i64) -> Option<Value> {
    let upper = symbol.trim().to_uppercase();
    let re = crate::regex::Regex::of(r"<script[^>]*>([\s\S]*?)<\/script>", "gi");
    let payload = re.captures_all(html).into_iter().map(|c| c.str(1)).find(|s| s.contains("priceTargets:") || s.contains("estimates:"))?;
    let data = crate::regex::Regex::of(r"data\s*:\s*\[", "").captures(&payload)?;
    let start_char = data.end() - 1;
    let start = payload.char_indices().nth(start_char).map(|(b, _)| b)?;
    let parsed = Literal::parse(&payload, start).ok().flatten()?;
    let nodes = parsed.as_array()?;
    let (mut info, mut forecast) = (None, None);
    for node in nodes {
        let Some(d) = node.get("data").filter(|d| d.is_object()) else { continue };
        if let Some(i) = d.get("info").filter(|i| i.truthy()) { info = Some(i.clone()); }
        if ["priceTargets", "targets", "estimates", "currentRatings", "ratings"].iter().any(|k| d.get(k).is_some_and(Value::truthy)) { forecast = Some(d.clone()); }
    }
    let forecast = forecast?;
    let price_targets = forecast.get("priceTargets").filter(|t| t.truthy()).and_then(|t| targets(t, false, info.as_ref()));
    let analyst_targets = forecast.get("targets").filter(|t| t.truthy()).and_then(|t| targets(t, true, info.as_ref()));
    let latest_chart = forecast.get("ratingsChart").and_then(Value::as_array).and_then(|a| a.last()).cloned();
    let consensus = forecast.get("currentRatings").filter(|c| c.truthy()).and_then(|cr| {
        if text(cr.get("consensus"), 160).is_none() && num(cr.get("count")).is_none() { return None; }
        let mut m = Map::new();
        put(&mut m, "consensus", text(cr.get("consensus"), 160));
        for k in ["count", "strongBuy", "buy", "hold", "sell", "strongSell"] { put(&mut m, k, num(cr.get(k))); }
        let updated = latest_chart.as_ref().and_then(|l| l.get("updated").filter(|u| !u.is_null()).or_else(|| l.get("date")));
        put(&mut m, "updated", iso_day(updated));
        Some(Value::Object(m))
    });
    let actions: Vec<Value> = forecast.get("ratings").and_then(Value::as_array).cloned().unwrap_or_default().iter().take(5).filter_map(|r| {
        let (date, firm, action) = (iso_day(r.get("date"))?, text(r.get("firm"), 120)?, text(r.get("action_rt"), 60)?);
        let mut m = Map::new();
        m.insert("date", date);
        m.insert("firm", firm);
        m.insert("action", action);
        put(&mut m, "analyst", text(r.get("analyst"), 120));
        put(&mut m, "ratingNew", text(r.get("rating_new"), 60));
        put(&mut m, "ratingOld", text(r.get("rating_old"), 60));
        put(&mut m, "targetNow", rounded(r.get("pt_now"), 2));
        put(&mut m, "targetOld", rounded(r.get("pt_old"), 2));
        put(&mut m, "currency", text(r.get("curr"), 16));
        Some(Value::Object(m))
    }).collect();
    let estimates = forecast.get("estimates");
    let stats = estimates.and_then(|e| e.get("stats")).and_then(|s| s.get("annual"));
    let raw = estimates.and_then(|e| e.get("table")).and_then(|t| t.get("annual")).filter(|t| t.truthy());
    let mut table = Vec::new();
    if let Some(raw) = raw {
        if let Some(years) = raw.get("fiscalYear").and_then(Value::as_array) {
            let last_actual = raw.get("lastDate").and_then(Value::as_f64).unwrap_or(-1.0);
            for (idx, y) in years.iter().enumerate() {
                let Some(fy) = text(Some(y), 16) else { continue };
                let col = |k: &str| at(raw.get(k), idx);
                let revenue = num(col("revenue"));
                let eps = rounded(col("eps"), 3);
                let adjusted = rounded(col("adjustedEps"), 3);
                if revenue.is_none() && eps.is_none() && adjusted.is_none() { continue; }
                let mut m = Map::new();
                m.insert("fiscalYear", fy);
                put(&mut m, "periodEnd", iso_day(col("dates")));
                m.insert("isForecast", last_actual >= 0.0 && idx as f64 > last_actual);
                put(&mut m, "revenue", revenue);
                put(&mut m, "revenueGrowthPct", rounded(col("revenueGrowth"), 2));
                put(&mut m, "operatingIncome", num(col("operatingIncome")));
                put(&mut m, "netIncome", num(col("netIncome")));
                put(&mut m, "freeCashFlow", num(col("freeCashFlow")));
                put(&mut m, "eps", eps);
                put(&mut m, "adjustedEps", adjusted);
                put(&mut m, "grossMarginPct", rounded(col("grossMargin"), 2));
                put(&mut m, "analysts", num(col("analysts")));
                table.push(Value::Object(m));
            }
        }
    }
    let compact: Vec<Value> = table.iter().skip(table.len().saturating_sub(3)).cloned().collect();
    let stat = |k: &str| read_stat(stats.and_then(|s| s.get(k)));
    let (rt, rn, et, en) = (stat("revenueThis"), stat("revenueNext"), stat("epsThis"), stat("epsNext"));
    let has_estimates = rt.is_some() || rn.is_some() || et.is_some() || en.is_some() || !compact.is_empty();
    if price_targets.is_none() && analyst_targets.is_none() && consensus.is_none() && actions.is_empty() && !has_estimates { return None; }
    let mut m = Map::new();
    m.insert("symbol", upper.as_str());
    m.insert("url", forecast_url(&upper));
    m.insert("observedAt", js::iso(at_ms)[..10].to_string());
    let curr = info.as_ref().and_then(|i| i.get("curr"));
    put(&mut m, "priceCurrency", text(curr.and_then(|c| c.get("price")), 16));
    put(&mut m, "financialCurrency", text(curr.and_then(|c| c.get("financial")), 16));
    put(&mut m, "exchangeRate", num(forecast.get("meta").and_then(|x| x.get("exchangeRate"))));
    put(&mut m, "adrPriceDivisor", num(forecast.get("meta").and_then(|x| x.get("adrPriceDivisor"))));
    put(&mut m, "priceTargets", price_targets);
    put(&mut m, "analystTargets", analyst_targets);
    put(&mut m, "consensusRating", consensus);
    m.insert("recentActions", Value::Array(actions));
    if has_estimates {
        let mut e = Map::new();
        put(&mut e, "revenueThis", rt);
        put(&mut e, "revenueNext", rn);
        put(&mut e, "epsThis", et);
        put(&mut e, "epsNext", en);
        e.insert("annualTable", Value::Array(compact));
        m.insert("estimates", Value::Object(e));
    }
    Some(Value::Object(m))
}

/// One symbol's snapshot, or None on any error.
pub fn fetch_forecast(symbol: &str, at: i64) -> Option<Value> {
    let upper = symbol.trim().to_uppercase();
    if !symbol_ok(&upper) || upper == "SPYG" || upper == "BTC" { return None; }
    let out = std::process::Command::new("curl").args(["-sSfL", "--max-time", "15", "--max-filesize", &MAX_HTML_BYTES.to_string(), "-A", "Ledger/1.0 (personal investment research)", &forecast_url(&upper)]).output().ok()?;
    if !out.status.success() || out.stdout.len() > MAX_HTML_BYTES { return None; }
    parse_html(&String::from_utf8_lossy(&out.stdout), &upper, at)
}

/// Snapshots for many symbols, five at a time.
pub fn load_batch(symbols: &[String], at: i64) -> Vec<(String, Value)> {
    let mut eligible: Vec<String> = Vec::new();
    for s in symbols { let u = s.trim().to_uppercase(); if symbol_ok(&u) && u != "SPYG" && u != "BTC" && !eligible.contains(&u) { eligible.push(u); } }
    let queue = Arc::new(Mutex::new(eligible.clone().into_iter()));
    let results = Arc::new(Mutex::new(Vec::new()));
    let workers: Vec<_> = (0..eligible.len().min(5)).map(|_| {
        let (queue, results) = (queue.clone(), results.clone());
        std::thread::spawn(move || loop {
            let Some(symbol) = queue.lock().unwrap().next() else { break };
            if let Some(data) = fetch_forecast(&symbol, at) { results.lock().unwrap().push((symbol, data)); }
        })
    }).collect();
    for w in workers { let _ = w.join(); }
    let out = results.lock().unwrap().clone();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_embedded_literal() {
        let html = r#"<html><script>const x = 1;</script><script>kit.start(app, { data: [null,{type:"data",data:{info:{curr:{price:"USD",financial:"TWD"}},priceTargets:{avg:250.456,median:.5e3,low:void 0,source:"spg",numPriceTargets:31},meta:{adrPriceDivisor:5},estimates:{table:{annual:{fiscalYear:["2024","2025","2026","2027"],lastDate:1,revenue:[1,2,3,"[PRO]"],eps:[1.23456,2,3,4]}},stats:{annual:{epsThis:{last:1,this:2,growth:12.3456}}}},ratings:[{date:"2026-11-02T00:00:00",firm:"Firm",action_rt:"Upgrades",pt_now:300}]},uses:{}}] });</script></html>"#;
        let v = parse_html(html, "acme", 1_764_441_000_000).unwrap();
        assert_eq!(v.to_json(), r#"{"symbol":"ACME","url":"https://stockanalysis.com/stocks/acme/forecast/","observedAt":"2025-11-29","priceCurrency":"USD","financialCurrency":"TWD","adrPriceDivisor":5,"priceTargets":{"source":"S&P Global (via Stock Analysis)","currency":"USD","avg":250.46,"median":500,"count":31},"recentActions":[{"date":"2026-11-02","firm":"Firm","action":"Upgrades","targetNow":300}],"estimates":{"epsThis":{"last":1,"current":2,"growthPct":12.35},"annualTable":[{"fiscalYear":"2025","isForecast":false,"revenue":2,"eps":2},{"fiscalYear":"2026","isForecast":true,"revenue":3,"eps":3},{"fiscalYear":"2027","isForecast":true,"eps":4}]}}"#);
    }
}
