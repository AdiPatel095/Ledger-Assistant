//! The ten-year Treasury yield (FRED's DGS10, read through `curl`), kept with up to 400 days of points.

use super::js::{eastern_day, shift_day};
use crate::json::Value;
use crate::obj;

fn number(text: &str) -> Option<f64> { super::js::number(Some(&Value::String(text.to_string()))) }

/// `{latestPct, latestDate, average91dPct}` from the stored points, or None.
pub fn yield_now(store: &Value, at: i64) -> Option<Value> {
    let day = eastern_day(at);
    let first = shift_day(&day, -90);
    let mut latest: Option<(String, f64)> = None;
    let (mut total, mut count) = (0.0, 0);
    for p in store.get("points").and_then(Value::as_array).cloned().unwrap_or_default() {
        let date = p.str_or("date", "").to_string();
        let pct = p.get("pct").and_then(Value::as_f64).unwrap_or(f64::NAN);
        if date > day { continue; }
        if latest.as_ref().is_none_or(|(d, _)| date > *d) { latest = Some((date.clone(), pct)); }
        if date >= first { total += pct; count += 1; }
    }
    let (date, pct) = latest?;
    Some(obj! {"latestPct" => pct, "latestDate" => date, "average91dPct" => if count > 0 { total / count as f64 } else { pct }})
}

pub fn fetch_fred(url: &str) -> Result<String, String> {
    let (status, body) = crate::plaid::curl("GET", url, &[("User-Agent", "Mozilla/5.0 (compatible; research)")], None, 15)?;
    if !(200..300).contains(&status) { return Err(format!("FRED returned HTTP {status}.")); }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

fn parse_fred(csv: &str, from: &str, through: &str) -> Vec<(String, f64)> {
    let mut lines = csv.trim().split('\n').map(|l| l.trim_end_matches('\r'));
    let header = lines.next().unwrap_or("").to_lowercase();
    if header != "date,dgs10" && header != "observation_date,dgs10" { return Vec::new(); }
    let mut out = Vec::new();
    for row in lines {
        let mut cells = row.trim().split(',');
        let (date, value) = (cells.next().unwrap_or(""), cells.next().unwrap_or(""));
        if let Some(pct) = number(value) {
            if super::js::real_day(date) || (date.len() == 10 && date.as_bytes()[4] == b'-') {
                if date >= from && date <= through { out.push((date.to_string(), pct)); }
            }
        }
    }
    out
}

/// The stored yield points brought up to date (once a day). The error after three failed days in a row.
pub fn read_ten_year(previous: &Value, at: i64, fetch: &dyn Fn(&str) -> Result<String, String>) -> (Value, Option<String>) {
    let day = eastern_day(at);
    if previous.get("fetchedOn").and_then(Value::as_str) == Some(day.as_str()) { return (previous.clone(), None); }
    let first = shift_day(&day, -399);
    let url = format!("https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd={}", shift_day(&day, -400));
    for _ in 0..3 {
        let Ok(csv) = fetch(&url) else { continue };
        let points = parse_fred(&csv, &first, &day);
        if points.is_empty() { continue; }
        let mut by_day: Vec<(String, Value)> = Vec::new();
        for p in previous.get("points").and_then(Value::as_array).cloned().unwrap_or_default() {
            let d = p.str_or("date", "").to_string();
            if d >= first && d <= day { if let Some(x) = by_day.iter_mut().find(|(k, _)| *k == d) { x.1 = p; } else { by_day.push((d, p)); } }
        }
        for (d, pct) in points {
            let point = obj! {"date" => d.as_str(), "pct" => pct};
            if let Some(x) = by_day.iter_mut().find(|(k, _)| *k == d) { x.1 = point; } else { by_day.push((d, point)); }
        }
        by_day.sort_by(|a, b| a.0.cmp(&b.0));
        return (obj! {"points" => Value::Array(by_day.into_iter().map(|(_, p)| p).collect()), "fetchedOn" => day, "failures" => 0}, None);
    }
    let failures = previous.get("failures").and_then(Value::as_f64).unwrap_or(0.0) + 1.0;
    let store = obj! {"points" => previous.get("points").cloned().unwrap_or(Value::Array(Vec::new())), "fetchedOn" => day, "failures" => failures};
    let error = if failures == 3.0 { Some("The 10-year yield could not be read; the last stored value is used.".to_string()) } else { None };
    (store, error)
}

// ---- How a security moved since its value was last set, against SPYG, and how analyst estimates moved.

pub fn keep_snapshot(all: &Value, snapshot: &Value, at: i64) -> Value {
    let mut out = if all.is_object() { all.clone() } else { Value::obj() };
    out.set(eastern_day(at), snapshot.clone());
    out
}

fn pct_change(before: f64, after: f64) -> f64 { (after - before) * 100.0 / before }

fn estimate_change(before: Option<f64>, after: Option<f64>) -> Option<f64> {
    let (b, a) = (before.filter(|b| *b != 0.0)?, after?);
    Some(pct_change(b, a)).filter(|p| p.is_finite())
}

fn iso_day(s: &str) -> bool { s.len() == 10 && s.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() }) }

pub fn estimates_since(all: &Value, current: Option<&Value>, since: &str, at: i64) -> Value {
    let Some(current_rows) = current.and_then(|c| c.get("estimates")).and_then(|e| e.get("annualTable")).and_then(Value::as_array) else { return Value::Null };
    let Some(since_at) = super::js::date_parse(since) else { return Value::Null };
    let since_day = if iso_day(since) { since.to_string() } else { eastern_day(since_at) };
    let latest_baseline = shift_day(&since_day, 3);
    let current_day = eastern_day(at);
    let mut days: Vec<&String> = all.as_object().map(|m| m.keys().collect()).unwrap_or_default();
    days.sort();
    let first = days.into_iter().find(|d| **d >= since_day && **d <= latest_baseline && **d < current_day);
    let Some(old_rows) = first.and_then(|d| all.get(d)).and_then(|s| s.get("estimates")).and_then(|e| e.get("annualTable")).and_then(Value::as_array) else { return Value::Null };
    let num = |r: &Value, k: &str| r.get(k).and_then(Value::as_f64);
    let eps = |r: &Value| match r.get("eps") { Some(v) if !v.is_null() => v.as_f64(), _ => num(r, "adjustedEps") };
    let mv = |row: &Value| -> Value {
        let Some(before) = old_rows.iter().find(|o| o.get("fiscalYear") == row.get("fiscalYear")) else { return Value::Null };
        obj! {"year" => row.get("fiscalYear").cloned().unwrap_or_default(), "epsPct" => estimate_change(eps(before), eps(row)).map(Value::from).unwrap_or(Value::Null),
            "revenuePct" => estimate_change(num(before, "revenue"), num(row, "revenue")).map(Value::from).unwrap_or(Value::Null),
            "analysts" => row.get("analysts").filter(|a| !a.is_null()).cloned().unwrap_or(Value::Null)}
    };
    let forecasts: Vec<Value> = current_rows.iter().filter(|r| r.get("isForecast").is_some_and(Value::truthy)).take(2).map(mv).collect();
    obj! {"since" => since, "fy1" => forecasts.first().cloned().unwrap_or(Value::Null), "fy2" => forecasts.get(1).cloned().unwrap_or(Value::Null)}
}

/// The point where the current value was set: the latest that set it, else the oldest unbroken run of the same base.
pub fn set_point(series: &[Value], accepted_base: Option<f64>) -> Option<Value> {
    if let Some(p) = series.iter().find(|p| matches!(p.str_or("outcome", ""), "initiated" | "revised" | "confirmedFresh" | "rates")) { return Some(p.clone()); }
    let base = accepted_base?;
    let mut oldest = None;
    for p in series {
        if p.get("outcome").is_some() { continue; }
        match p.get("baseTarget").and_then(Value::as_f64) { Some(b) if b >= base - 0.005 && b <= base + 0.005 => oldest = Some(p.clone()), _ => break }
    }
    oldest
}

fn positive(v: Option<f64>) -> Option<f64> { v.filter(|x| *x > 0.0 && x.is_finite()) }

fn bench_price(point: &Value, bench: &[Value]) -> Option<f64> {
    if let Some(b) = bench.iter().find(|b| b.get("run") == point.get("run") && positive(b.get("price").and_then(Value::as_f64)).is_some()) { return b.get("price").and_then(Value::as_f64); }
    let at = super::js::date_parse(point.str_or("quoteAt", "")).map(|x| x as f64).unwrap_or(f64::NAN);
    let mut closest = None;
    let mut best = f64::INFINITY;
    for b in bench {
        let Some(price) = positive(b.get("price").and_then(Value::as_f64)) else { continue };
        let distance = (super::js::date_parse(b.str_or("quoteAt", "")).map(|x| x as f64).unwrap_or(f64::NAN) - at).abs();
        if distance <= 5.0 * 60_000.0 && distance < best { closest = Some(price); best = distance; }
    }
    closest
}

fn review_window(from: Option<&Value>, to: Option<&Value>, bench_quote: Option<&Value>, bench: &[Value]) -> Value {
    let (Some(from), Some(to)) = (from, to) else { return Value::Null };
    let from_at = from.get("quoteAt").and_then(Value::as_str).filter(|q| !q.is_empty() && super::js::date_parse(q).is_some());
    let (Some(from_at), Some(fp), Some(tp), Some(bp)) = (from_at, positive(from.get("price").and_then(Value::as_f64)), positive(to.get("price").and_then(Value::as_f64)), positive(bench_quote.and_then(|b| b.get("price")).and_then(Value::as_f64))) else { return Value::Null };
    if super::js::date_parse(to.str_or("quoteAt", "")).is_none() { return Value::Null; }
    let Some(benchmark) = bench_price(from, bench) else { return Value::Null };
    let stock = pct_change(fp, tp);
    let b = pct_change(benchmark, bp);
    obj! {"from" => from_at, "to" => to.get("quoteAt").cloned().unwrap_or_default(), "stockPct" => stock, "benchPct" => b, "excessPct" => stock - b}
}

fn cagr(value: Option<f64>, price: Option<f64>, years: f64) -> Option<f64> {
    let (v, p) = (positive(value)?, positive(price)?);
    if !(years > 0.0) { return None; }
    Some((v / p).powf(1.0 / years) - 1.0).filter(|r| r.is_finite())
}

fn needed_share(price: Option<f64>, years: f64, method: &str, base_value: Option<f64>, base: Option<&Value>, adr: f64) -> Option<f64> {
    let price = positive(price)?;
    if !(years > 0.0) { return None; }
    let target = price * 1.15f64.powf(years);
    if method == "pe" { return positive(base_value).map(|b| target / b * 100.0); }
    let base = base.filter(|b| b.truthy())?;
    if method != "evEbitda" && method != "evFcf" { return None; }
    let n = |k: &str| base.get(k).and_then(Value::as_f64);
    let (m, x, s) = (positive(n("metric2030"))?, positive(n("multiple"))?, positive(n("dilutedShares2030"))?);
    let d = n("netDebt2030").filter(|d| d.is_finite())?;
    Some((target * (s / adr) + d) / (m * x) * 100.0)
}

pub struct SinceInput<'a> {
    pub at: i64, pub quote: Option<&'a Value>, pub bench_quote: Option<&'a Value>, pub series: &'a [Value], pub bench_series: &'a [Value],
    pub entry_value: Option<f64>, pub base_value: Option<f64>, pub method: &'a str, pub base: Option<&'a Value>, pub adr_ratio: f64,
    pub snapshots: &'a Value, pub snapshot: Option<&'a Value>, pub yield10y: Value,
}

pub fn since_review(i: SinceInput) -> Value {
    let quote_at = i.quote.and_then(|q| super::js::date_parse(q.str_or("quoteAt", ""))).map(|x| x as f64).unwrap_or(f64::NAN);
    let earlier = i.series.iter().find(|p| positive(p.get("price").and_then(Value::as_f64)).is_some()
        && super::js::date_parse(p.str_or("quoteAt", "")).is_some_and(|t| (t as f64) < quote_at - 1000.0));
    let prev = review_window(earlier, i.quote, i.bench_quote, i.bench_series);
    let set = set_point(i.series, i.base_value);
    let set_window = review_window(set.as_ref(), i.quote, i.bench_quote, i.bench_series);
    let since_set = match (&set, set_window.is_null()) { (Some(s), false) => { let mut w = set_window.clone(); w.set("since", s.get("asOf").cloned().unwrap_or_default()); w } _ => Value::Null };
    let years = (super::model::TARGET_END - i.at) as f64 / super::model::YEAR_MS;
    let excess = |w: &Value| w.get("excessPct").and_then(Value::as_f64).unwrap_or(0.0).abs();
    let opt = |x: Option<f64>| x.map(Value::from).unwrap_or(Value::Null);
    obj! {"prev" => prev.clone(), "sinceSet" => since_set.clone(), "bench" => "SPYG", "flagged" => excess(&prev) >= 10.0 || excess(&since_set) >= 15.0,
        "yield10y" => i.yield10y,
        "estimates" => match &set { Some(s) => estimates_since(i.snapshots, i.snapshot, s.str_or("asOf", ""), i.at), None => Value::Null },
        "cagrThen" => if prev.is_null() { Value::Null } else { opt(cagr(i.entry_value, earlier.and_then(|e| e.get("price")).and_then(Value::as_f64), years)) },
        "cagrNow" => opt(cagr(i.entry_value, i.quote.and_then(|q| q.get("price")).and_then(Value::as_f64), years)),
        "neededPct15" => opt(needed_share(i.quote.and_then(|q| q.get("price")).and_then(Value::as_f64), years, i.method, i.base_value, i.base, i.adr_ratio))}
}
