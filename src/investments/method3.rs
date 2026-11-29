//! Method 3: a company's forecast path rolled forward year by year to fiscal 2030, an exit multiple from growth,
//! fade and the discount rate (cost of equity = exit rate + tier × equity risk premium), the value per share,
//! its sensitivity to rates, and the total return and value today from dividends along the way.

use super::js::{date_parse, finite};
use super::model::{InvestmentError, R, YEAR_MS};
use crate::json::{Map, Value};
use crate::obj;

pub const EQUITY_RISK_PREMIUM: f64 = 4.5;

pub fn tier_factor(tier: i64) -> f64 { match tier { 1 => 0.67, 2 => 1.00, 3 => 1.44, 4 => 2.00, _ => f64::NAN } }

/// A company's tier when it is set by hand (`research-companies.json` in the data folder, see `companies`).
pub fn tier_of(symbol: &str) -> Option<i64> { super::companies::tier(symbol) }

/// A new company's tier from a description of its industry or financing.
pub fn tier_for_new(hint: Option<&str>) -> i64 {
    use crate::regex::Regex;
    let hint = hint.map(|h| h.to_lowercase().replace(['-', '–', '—'], " ")).unwrap_or_default();
    if Regex::of(r"\b(?:persistent cash burn|without sustained profits)\b", "").is_match(&hint) && Regex::of(r"\b(?:outside|external) financ", "").is_match(&hint) { return 4; }
    if Regex::of(r"\bpayment networks?\b", "").is_match(&hint) { return 1; }
    if Regex::of(r"\b(?:semiconductors?|automakers?|auto manufacturers?|emerging markets? (?:finance|commerce)|banks? (?:in|under) restructuring)\b", "").is_match(&hint) { return 3; }
    2
}

const OPERATING_ROWS: [&str; 14] = ["revenueGrowthPct", "operatingMarginPct", "netMarginPct", "fcfMarginPct", "stockCompPct", "capexPct", "ebitdaMarginPct", "unleveredFcfMarginPct", "buybacks", "dividends", "equityRaised", "equityRaisePrice", "otherCashUses", "shareChangePct"];
const BANK_ROWS: [&str; 4] = ["rotePct", "payoutPct", "buybacks", "shareChangePct"];

fn year_of(end: &str) -> i64 { end.get(..4).and_then(|y| y.parse().ok()).unwrap_or(0) }
fn fraction(pct: f64) -> f64 { pct / 100.0 }
fn f(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN) }
fn fo(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }

fn implied_buyback_price(buybacks: f64, opening: f64, change: f64) -> Option<f64> {
    if buybacks > 0.0 && change < 0.0 { Some(buybacks / (-opening * fraction(change))) } else { None }
}

fn put(m: &mut Map, k: &str, v: Option<f64>) { if let Some(v) = v { m.insert(k, v); } }

fn operating_year(previous: &Value, forecast: &Value) -> R<Value> {
    let equity_raised = f(forecast, "equityRaised");
    let price = fo(forecast, "equityRaisePrice");
    if equity_raised > 0.0 && !price.is_some_and(|p| p.is_finite() && p > 0.0) {
        return Err(InvestmentError::validation("A positive equity raise needs a positive issue price."));
    }
    let issued = if equity_raised > 0.0 { equity_raised / price.unwrap() } else { 0.0 };
    let revenue = f(previous, "revenue") * (1.0 + fraction(f(forecast, "revenueGrowthPct")));
    let free_cash_flow = revenue * fraction(f(forecast, "fcfMarginPct"));
    let buybacks = f(forecast, "buybacks");
    let dividends = f(forecast, "dividends");
    let other = f(forecast, "otherCashUses");
    let change = f(forecast, "shareChangePct");
    let mut m = Map::new();
    m.insert("fiscalYearEnd", forecast.get("fiscalYearEnd").cloned().unwrap_or_default());
    m.insert("revenue", revenue);
    m.insert("freeCashFlow", free_cash_flow);
    m.insert("buybacks", buybacks);
    m.insert("dividends", dividends);
    m.insert("equityRaised", equity_raised);
    m.insert("otherCashUses", other);
    m.insert("operatingProfit", revenue * fraction(f(forecast, "operatingMarginPct")));
    m.insert("netIncome", revenue * fraction(f(forecast, "netMarginPct")));
    m.insert("stockComp", revenue * fraction(f(forecast, "stockCompPct")));
    m.insert("capex", revenue * fraction(f(forecast, "capexPct")));
    put(&mut m, "ebitda", fo(forecast, "ebitdaMarginPct").map(|x| revenue * fraction(x)));
    put(&mut m, "unleveredFcf", fo(forecast, "unleveredFcfMarginPct").map(|x| revenue * fraction(x)));
    m.insert("dilutedShares", f(previous, "dilutedShares") * (1.0 + fraction(change)) + issued);
    m.insert("netDebt", f(previous, "netDebt") - free_cash_flow + buybacks + dividends + other - equity_raised);
    put(&mut m, "impliedBuybackPrice", implied_buyback_price(buybacks, f(previous, "dilutedShares"), change));
    Ok(Value::Object(m))
}

fn bank_year(previous: &Value, forecast: &Value) -> Value {
    let opening = f(previous, "tangibleBook");
    let rote = fraction(f(forecast, "rotePct"));
    let payout = fraction(f(forecast, "payoutPct"));
    let buybacks = f(forecast, "buybacks");
    let change = f(forecast, "shareChangePct");
    let with_dividends = rote * opening / (1.0 - rote * (1.0 - payout) / 2.0);
    let net_income = if payout * with_dividends > buybacks { with_dividends } else { rote * (opening - buybacks / 2.0) / (1.0 - rote / 2.0) };
    let dividends = (payout * net_income - buybacks).max(0.0);
    let mut m = Map::new();
    m.insert("fiscalYearEnd", forecast.get("fiscalYearEnd").cloned().unwrap_or_default());
    m.insert("rotePct", forecast.get("rotePct").cloned().unwrap_or_default());
    m.insert("buybacks", buybacks);
    m.insert("dividends", dividends);
    m.insert("netIncome", net_income);
    m.insert("tangibleBook", opening + net_income - dividends - buybacks);
    m.insert("dilutedShares", f(previous, "dilutedShares") * (1.0 + fraction(change)));
    put(&mut m, "impliedBuybackPrice", implied_buyback_price(buybacks, f(previous, "dilutedShares"), change));
    Value::Object(m)
}

/// The path rolled forward: `{kind, years}` with the actual year first. Overrides change forecast inputs only.
pub fn roll_forward(path: &Value, overrides: &[Value]) -> R<Value> {
    let forecasts = path.get("forecasts").and_then(Value::as_array).cloned().unwrap_or_default();
    let years_set: Vec<i64> = forecasts.iter().map(|r| year_of(r.str_or("fiscalYearEnd", ""))).collect();
    let bank = path.str_or("kind", "") == "bank";
    let allowed: &[&str] = if bank { &BANK_ROWS } else { &OPERATING_ROWS };
    let mut changes: Vec<(i64, Map)> = Vec::new();
    for o in overrides {
        let year = o.get("year").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let row = o.str_or("row", "");
        let value = o.get("value").and_then(Value::as_f64);
        if !years_set.iter().any(|y| *y as f64 == year) || !allowed.contains(&row) || !value.is_some_and(f64::is_finite) {
            return Err(InvestmentError::validation("An override must name a forecast year and a numeric input row."));
        }
        let y = year as i64;
        let entry = match changes.iter_mut().find(|(k, _)| *k == y) { Some(e) => e, None => { changes.push((y, Map::new())); changes.last_mut().unwrap() } };
        if entry.1.contains_key(row) { return Err(InvestmentError::validation("A forecast row has two overrides for the same year.")); }
        entry.1.insert(row, value.unwrap());
    }
    let mut years: Vec<Value> = vec![path.get("actual").cloned().unwrap_or_default()];
    for forecast in &forecasts {
        let mut merged = forecast.clone();
        if let Some((_, c)) = changes.iter().find(|(k, _)| *k == year_of(forecast.str_or("fiscalYearEnd", ""))) {
            for (k, v) in c.iter() { merged.set(k.clone(), v.clone()); }
        }
        let next = if bank { bank_year(years.last().unwrap(), &merged) } else { operating_year(years.last().unwrap(), &merged)? };
        years.push(next);
    }
    Ok(obj! {"kind" => if bank { "bank" } else { "operating" }, "years" => Value::Array(years)})
}

pub fn calendar_metric(m: f64, g1: f64, months_before: f64) -> f64 { m * (1.0 + fraction(g1)).powf(months_before / 12.0) }

fn months_before_dec31(end: &str) -> f64 {
    let dec31 = date_parse(&format!("{}-12-31", &end[..4.min(end.len())])).unwrap_or(0) as f64;
    super::js::round((dec31 - date_parse(end).map(|x| x as f64).unwrap_or(f64::NAN)) / (YEAR_MS / 12.0))
}

pub fn cost_of_equity(exit_rate: f64, tier: i64) -> f64 { exit_rate + tier_factor(tier) * EQUITY_RISK_PREMIUM }

pub fn cash_share(method: &str, g: f64, g30: f64, conv30: f64) -> f64 {
    if method == "evFcf" { return 1.0; }
    if method == "evEbitda" { return conv30; }
    (if g30 > 0.0 && conv30 < 1.0 { 1.0 - (g / g30) * (1.0 - conv30) } else { conv30 }).min(1.0)
}

pub fn exit_multiple(g1: f64, n: f64, gl: f64, r: f64, c: &dyn Fn(f64) -> f64) -> R<f64> {
    if !(r > gl) { return Err(InvestmentError::validation("The discount rate must exceed long-run growth.")); }
    let mut discounted = 1.0;
    let mut multiple = 0.0;
    let mut t = 1.0;
    while t <= n {
        let growth = g1 + (gl - g1) * (t - 1.0) / n;
        discounted *= (1.0 + fraction(growth)) / (1.0 + fraction(r));
        multiple += c(growth) * discounted;
        t += 1.0;
    }
    Ok(multiple + c(gl) * discounted * (1.0 + fraction(gl)) / fraction(r - gl))
}

pub fn ev_discount(ke: f64, exit_rate: f64, d: f64, m: &dyn Fn(f64) -> R<f64>, metric: f64) -> R<f64> {
    if d <= 0.0 { return Ok(ke); }
    let after_tax = (exit_rate + 1.5) * 0.79;
    let mut r = ke;
    for _ in 0..5 {
        let ev = m(r)? * metric;
        if !(ev > 0.0) { return Err(InvestmentError::validation("Debt weighting needs a positive enterprise value.")); }
        let w = d / ev;
        r = ke * (1.0 - w) + after_tax * w;
    }
    Ok(r)
}

pub const BULL_G1_MAX_ABOVE_BASE: f64 = 10.0;
pub const BULL_N_MAX_ABOVE_BASE: f64 = 3.0;
const BULL_GAP: &str = "Bull case growth beyond the base by more than the bound.";

/// Hard bounds fail as retryable validation; supported bull exceptions come back as a gap.
pub fn check_bounds(exit: &Value, gl: f64, g30: f64, exit_rate: f64, base: Option<&Value>) -> R<(f64, Vec<String>)> {
    let g1 = f(exit, "g1");
    let n = f(exit, "N");
    let adjust = fo(exit, "adjustPct").unwrap_or(0.0);
    let reason = exit.get("adjustReason").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let ids = exit.get("adjustSourceIds").and_then(Value::as_array);
    let supported = !reason.is_empty() && ids.is_some_and(|a| a.iter().any(|id| id.as_str().is_some_and(|s| !s.trim().is_empty())));
    if !g1.is_finite() || !g30.is_finite() || (g1 - g30 > 1e-10 && !supported) {
        return Err(InvestmentError::validation("Growth in 2031 above growth in 2030 needs a reason and source IDs."));
    }
    if n.fract() != 0.0 || !n.is_finite() || n < 5.0 || n > 15.0 { return Err(InvestmentError::validation("Fade must be 5 to 15 years.")); }
    if !gl.is_finite() || !exit_rate.is_finite() || gl < 0.0 || gl > exit_rate { return Err(InvestmentError::validation("Long-run growth must be between zero and the exit rate.")); }
    if !adjust.is_finite() || adjust.abs() > 15.0 { return Err(InvestmentError::validation("The multiple adjustment must be within 15%.")); }
    let outside = base.is_some_and(|b| g1 - f(b, "g1") > BULL_G1_MAX_ABOVE_BASE || n - f(b, "N") > BULL_N_MAX_ABOVE_BASE);
    if outside && !supported { return Err(InvestmentError::validation(BULL_GAP)); }
    Ok((if supported { adjust } else { 0.0 }, if outside { vec![BULL_GAP.to_string()] } else { Vec::new() }))
}

pub fn net_cash_outside(d: f64, s: f64, equity: f64) -> (f64, Vec<String>) {
    (if d == 0.0 { 0.0 } else { -d / s }, if d.abs() > 0.10 * equity { vec!["2030 net cash or debt outside the P/E value exceeds 10% of equity value.".into()] } else { Vec::new() })
}

#[derive(Debug, Clone)]
pub struct CaseValue { pub value: f64, pub metric2030: f64, pub multiple: Option<f64>, pub net_debt2030: f64, pub diluted_shares2030: f64, pub gaps: Vec<String>, pub net_cash_outside: Option<f64> }

impl CaseValue {
    pub fn to_value(&self) -> Value {
        let mut v = obj! {"netDebt2030" => self.net_debt2030, "dilutedShares2030" => self.diluted_shares2030, "metric2030" => self.metric2030, "multiple" => self.multiple, "value" => self.value};
        if let Some(n) = self.net_cash_outside { v.set("netCashOutside", n); }
        v.set("gaps", Value::Array(self.gaps.iter().map(Value::from).collect()));
        v
    }
}

fn metric_growth(metric: f64, previous: Option<f64>) -> R<f64> {
    match previous {
        Some(p) if p != 0.0 && p.is_finite() => Ok((metric / p - 1.0) * 100.0),
        _ => Err(InvestmentError::validation("FY2030 metric growth needs a nonzero FY2029 metric.")),
    }
}

/// One case's value per share. `case` is `{path, overrides?, kind: floor|operating, residual | method, exit, bullBase?}`.
/// Rate runs may clamp stored long-run growth for the computation; reviews validate it as stated.
pub fn case_value_m3(case: &Value, exit_rate: f64, tier: i64, rates_mode: bool, adr_ratio: f64) -> R<CaseValue> {
    let overrides = case.get("overrides").and_then(Value::as_array).cloned().unwrap_or_default();
    let rolled = roll_forward(case.get("path").unwrap_or(&Value::Null), &overrides)?;
    let years = rolled.get("years").and_then(Value::as_array).cloned().unwrap_or_default();
    let (last, previous) = match (years.last(), years.len().checked_sub(2).and_then(|i| years.get(i))) { (Some(l), Some(p)) => (l.clone(), p.clone()), _ => (Value::Null, Value::Null) };
    let s = f(&last, "dilutedShares");
    if last.is_null() || previous.is_null() || year_of(last.str_or("fiscalYearEnd", "")) != 2030 || year_of(previous.str_or("fiscalYearEnd", "")) != 2029 || !s.is_finite() || s <= 0.0 {
        return Err(InvestmentError::validation("Valuation needs FY2029 and FY2030 and a positive FY2030 share count."));
    }
    let listed = s / adr_ratio;
    let d = if last.get("netDebt").is_some() { f(&last, "netDebt") } else { 0.0 };
    if case.str_or("kind", "") == "floor" {
        if last.get("netDebt").is_none() { return Err(InvestmentError::validation("A floor case needs a path with net debt.")); }
        let residual = f(case, "residual");
        return Ok(CaseValue { net_debt2030: d, diluted_shares2030: s, metric2030: -d, multiple: None, value: (-d + residual).max(0.0) / listed, gaps: Vec::new(), net_cash_outside: None });
    }
    let method = case.str_or("method", "");
    let exit = case.get("exit").cloned().unwrap_or_default();
    let g1 = f(&exit, "g1");
    let n = f(&exit, "N");
    let gl = if rates_mode { f(&exit, "gL").min(exit_rate) } else { f(&exit, "gL") };
    let ke = cost_of_equity(exit_rate, tier);
    if method == "ptbv" {
        if last.get("tangibleBook").is_none() || previous.get("tangibleBook").is_none() || last.get("rotePct").is_none() {
            return Err(InvestmentError::validation("P/TBV needs a bank forecast with a FY2030 ROTE."));
        }
        let (_, gaps) = check_bounds(&exit, gl, metric_growth(f(&last, "netIncome"), fo(&previous, "netIncome"))?, exit_rate, case.get("bullBase"))?;
        let average = (f(&previous, "tangibleBook") + f(&last, "tangibleBook")) / 2.0;
        let realized = 100.0 * (f(&last, "netIncome") / average);
        let exit_rote = fo(&exit, "rotePct").unwrap_or(f(&last, "rotePct"));
        if !(average > 0.0) || !realized.is_finite() || !exit_rote.is_finite() || exit_rote - realized > 1e-9 * realized.abs() {
            return Err(InvestmentError::validation("Exit ROTE exceeds FY2030 net income on average tangible book, or average book is nonpositive."));
        }
        let multiple = (exit_rote - gl) / (ke - gl);
        return Ok(CaseValue { net_debt2030: d, diluted_shares2030: s, metric2030: f(&last, "tangibleBook"), multiple: Some(multiple), value: f(&last, "tangibleBook") * multiple / listed, gaps, net_cash_outside: None });
    }
    if last.get("revenue").is_none() || previous.get("revenue").is_none() { return Err(InvestmentError::validation("An operating multiple needs an operating path.")); }
    let key = match method { "pe" => "netIncome", "evEbitda" => "ebitda", "evFcf" => "unleveredFcf", _ => "" };
    let m = fo(&last, key);
    let Some(m) = m.filter(|m| m.is_finite() && *m > 0.0) else { return Err(InvestmentError::validation("An operating case needs a positive FY2030 metric.")) };
    let g30 = metric_growth(m, fo(&previous, key))?;
    let (adjust, gaps) = check_bounds(&exit, gl, g30, exit_rate, case.get("bullBase"))?;
    let mcal = calendar_metric(m, g1, months_before_dec31(last.str_or("fiscalYearEnd", "")));
    let cash = if method == "evEbitda" { fo(&last, "unleveredFcf") } else { fo(&last, "freeCashFlow") };
    if method == "evEbitda" && cash.is_none() { return Err(InvestmentError::validation("EV/EBITDA needs unlevered free cash flow.")); }
    let conv30 = if method == "evFcf" { 1.0 } else { cash.unwrap_or(f64::NAN) / m };
    let method_s = method.to_string();
    let c = move |growth: f64| cash_share(&method_s, growth, g30, conv30);
    let mult = |r: f64| exit_multiple(g1, n, gl, r, &c);
    let r = if method == "pe" { ke } else { ev_discount(ke, exit_rate, d, &mult, mcal)? };
    let multiple = mult(r)? * (1.0 + fraction(adjust));
    let capital = multiple * mcal;
    if method == "pe" {
        let (outside, cash_gaps) = net_cash_outside(d, listed, capital);
        let mut all = gaps;
        all.extend(cash_gaps);
        return Ok(CaseValue { net_debt2030: d, diluted_shares2030: s, metric2030: m, multiple: Some(multiple), value: capital / listed, gaps: all, net_cash_outside: Some(outside) });
    }
    Ok(CaseValue { net_debt2030: d, diluted_shares2030: s, metric2030: m, multiple: Some(multiple), value: (capital - d) / listed, gaps, net_cash_outside: None })
}

const RATE_STEP: f64 = 0.5;
const RATE_GRID_EPSILON: f64 = 1e-9;

pub fn rates_step(e: Option<f64>, average91d: f64) -> f64 {
    match e {
        None => super::js::round(average91d / RATE_STEP) * RATE_STEP,
        Some(e) => {
            let steps = (average91d - e) / RATE_STEP;
            let sign = if steps > 0.0 { 1.0 } else if steps < 0.0 { -1.0 } else { 0.0 };
            e + sign * (steps.abs() + RATE_GRID_EPSILON).floor() * RATE_STEP
        }
    }
}

/// The weighted value half a point either side of the exit rate.
pub fn rate_sensitivity(cases: &[Value], exit_rate: f64, tier: i64, adr_ratio: f64) -> R<Value> {
    let weighted = |rate: f64| -> R<f64> {
        let mut sum = 0.0;
        for c in cases { sum += fraction(f(c, "probabilityPct")) * case_value_m3(c, rate, tier, true, adr_ratio)?.value; }
        Ok(sum)
    };
    let lower = exit_rate - RATE_STEP;
    let higher = exit_rate + RATE_STEP;
    Ok(obj! {"lowerPct" => lower, "lowerValue" => weighted(lower)?, "higherPct" => higher, "higherValue" => weighted(higher)?})
}

#[derive(Clone, Copy, Debug)]
pub struct TimedDividend { pub per_share: f64, pub years: f64 }

fn present_value(dividends: &[TimedDividend], w: f64, y: f64, log_growth: f64) -> f64 {
    let pv = |amount: f64, years: f64| if amount == 0.0 { 0.0 } else { amount * crate::jsmath::exp(-log_growth * years) };
    dividends.iter().fold(pv(w, y), |sum, d| sum + pv(d.per_share, d.years))
}

/// Annualized return as a fraction, consistent with entry CAGR. None without a future payout or a valid quote.
pub fn total_return(price: f64, dividends: &[TimedDividend], w: f64, y: f64) -> Option<f64> {
    if !price.is_finite() || price <= 0.0 || !y.is_finite() || y <= 0.0 || !w.is_finite() || w < 0.0
        || dividends.iter().any(|d| !d.per_share.is_finite() || d.per_share < 0.0 || !d.years.is_finite() || d.years <= 0.0)
        || (w == 0.0 && dividends.iter().all(|d| d.per_share == 0.0)) { return None; }
    let mut low = -1.0;
    let mut high = 1.0;
    while present_value(dividends, w, y, low) < price { low *= 2.0; }
    while present_value(dividends, w, y, high) > price { high *= 2.0; }
    for _ in 0..80 {
        let middle = (low + high) / 2.0;
        if present_value(dividends, w, y, middle) > price { low = middle; } else { high = middle; }
    }
    Some(crate::jsmath::expm1((low + high) / 2.0))
}

pub fn value_today(dividends: &[TimedDividend], w: f64, y: f64, latest_yield: f64, tier: i64) -> f64 {
    present_value(dividends, w, y, crate::jsmath::log1p(fraction(cost_of_equity(latest_yield, tier))))
}

pub fn noise_band(row_class: &str) -> f64 {
    match row_class { "metric" => 0.151, "multiple" => 0.042, "netDebt" => 0.151, "shares" => 0.026, _ => f64::NAN }
}

/// Whether a value is a finite number (helper for callers).
pub fn finite_of(v: &Value, k: &str) -> Option<f64> { finite(v.get(k)) }
