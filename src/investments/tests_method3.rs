//! Ported from server/tests/investment-method3.test.ts.

use super::method3::*;
use super::model::{entry_prices, TARGET_END, YEAR_MS};
use crate::json::{self, Value};
use crate::obj;

fn near(actual: f64, expected: f64, tolerance: f64) { assert!((actual - expected).abs() <= tolerance, "expected {actual} within {tolerance} of {expected}"); }
fn n(actual: f64, expected: f64) { near(actual, expected, 1e-8); }
fn j(t: &str) -> Value { json::parse(t).unwrap() }
fn merge(base: &Value, patch: &Value) -> Value { let mut out = base.clone(); for (k, v) in patch.as_object().unwrap().iter() { out.set(k.clone(), v.clone()); } out }

fn actual() -> Value {
    j(r#"{"fiscalYearEnd":"2028-12-31","currency":"USD","sourceIds":["annual-report"],"revenue":1000000000,"operatingProfit":200000000,"netIncome":100000000,
        "freeCashFlow":80000000,"stockComp":30000000,"capex":50000000,"ebitda":250000000,"unleveredFcf":120000000,"netDebt":100000000,
        "dilutedShares":50000000,"buybacks":0,"dividends":0,"equityRaised":0,"otherCashUses":0}"#)
}
fn forecast() -> Value {
    j(r#"{"fiscalYearEnd":"2029-12-31","revenueGrowthPct":10,"operatingMarginPct":20,"netMarginPct":10,"fcfMarginPct":8,"stockCompPct":3,"capexPct":5,
        "ebitdaMarginPct":25,"unleveredFcfMarginPct":12,"buybacks":20000000,"dividends":10000000,"equityRaised":0,"otherCashUses":5000000,"shareChangePct":-2}"#)
}
fn path() -> Value {
    let second = merge(&forecast(), &j(r#"{"fiscalYearEnd":"2030-12-31","revenueGrowthPct":20,"buybacks":15000000,"dividends":5000000,"otherCashUses":3000000,"equityRaised":40000000,"equityRaisePrice":20,"shareChangePct":-1}"#));
    obj! {"kind" => "operating", "actual" => actual(), "forecasts" => Value::Array(vec![forecast(), second]), "drivers" => j(r#"[{"id":"units","name":"Units","unit":"count","values":{"2029":10}}]"#)}
}
fn case(kind: &str, method: &str, path: Value, exit: Value) -> Value { obj! {"kind" => kind, "method" => method, "path" => path, "exit" => exit} }
fn years(rolled: &Value) -> Vec<Value> { rolled.get("years").unwrap().as_array().unwrap().clone() }
fn f(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap() }

#[test]
fn a22_every_branch_uses_the_listed_share_count() {
    let exit = j(r#"{"g1":12,"N":10,"gL":4}"#);
    let bank = j(r#"{"kind":"bank","actual":{"fiscalYearEnd":"2028-12-31","currency":"USD","sourceIds":["annual-report"],"tangibleBook":1e9,"netIncome":200e6,"dividends":200e6,"buybacks":0,"dilutedShares":100e6},
        "forecasts":[{"fiscalYearEnd":"2029-12-31","rotePct":20,"payoutPct":100,"buybacks":0,"shareChangePct":0},{"fiscalYearEnd":"2030-12-31","rotePct":20,"payoutPct":100,"buybacks":0,"shareChangePct":0}],"drivers":[]}"#);
    let mut floor = obj! {"kind" => "floor", "path" => path()};
    floor.set("residual", 100e6);
    let cases = vec![floor, case("operating", "pe", path(), exit.clone()), case("operating", "evEbitda", path(), exit.clone()), case("operating", "evFcf", path(), exit.clone()),
        case("operating", "ptbv", bank, merge(&exit, &j(r#"{"g1":0}"#)))];
    for input in cases {
        let ordinary = case_value_m3(&input, 5.0, 2, false, 1.0).unwrap();
        let adr = case_value_m3(&input, 5.0, 2, false, 5.0).unwrap();
        n(adr.value, ordinary.value * 5.0);
        if let Some(c) = ordinary.net_cash_outside { n(adr.net_cash_outside.unwrap(), c * 5.0); }
        assert_eq!((adr.metric2030, adr.multiple, adr.net_debt2030, adr.diluted_shares2030, &adr.gaps), (ordinary.metric2030, ordinary.multiple, ordinary.net_debt2030, ordinary.diluted_shares2030, &ordinary.gaps));
    }
}

#[test]
fn c45_each_case_rolls_every_level_from_the_path() {
    let snapshot = path();
    let cases: Vec<(Value, f64, f64, f64, f64)> = vec![
        (j(r#"[{"row":"revenueGrowthPct","year":2030,"value":0},{"row":"equityRaisePrice","year":2030,"value":10}]"#), 0.0, 110e6, -58e6, 52.51e6),
        (j("[]"), 12.0, 132e6, -75.6e6, 50.51e6),
        (j(r#"[{"row":"revenueGrowthPct","year":2030,"value":40},{"row":"netMarginPct","year":2030,"value":12},{"row":"shareChangePct","year":2030,"value":0}]"#), 22.0, 184.8e6, -93.2e6, 51e6),
    ];
    for (overrides, g1, metric, debt, shares) in cases {
        let rolled = roll_forward(&path(), overrides.as_array().unwrap()).unwrap();
        assert_eq!(rolled.str_or("kind", ""), "operating");
        let y = years(&rolled);
        for (start, end) in [(&y[0], &y[1]), (&y[1], &y[2])] {
            near(f(end, "netDebt"), f(start, "netDebt") - f(end, "freeCashFlow") + f(end, "buybacks") + f(end, "dividends") + f(end, "otherCashUses") - f(end, "equityRaised"), 1.0);
        }
        near(f(&y[1], "netDebt"), 47e6, 1.0);
        near(f(&y[1], "operatingProfit"), 220e6, 1.0);
        near(f(&y[1], "stockComp"), 33e6, 1.0);
        near(f(&y[1], "capex"), 55e6, 1.0);
        near(f(&y[1], "ebitda"), 275e6, 1.0);
        near(f(&y[1], "unleveredFcf"), 132e6, 1.0);
        n(f(&y[1], "impliedBuybackPrice"), 20.0);
        near(f(&y[2], "netIncome"), metric, 1.0);
        near(f(&y[2], "netDebt"), debt, 1.0);
        near(f(&y[2], "dilutedShares"), shares, 1.0);
        let mut c = case("operating", "pe", path(), obj! {"g1" => g1, "N" => 10, "gL" => 4});
        c.set("overrides", overrides);
        let valued = case_value_m3(&c, 5.0, 2, false, 1.0).unwrap();
        near(valued.metric2030, metric, 1.0);
        near(valued.net_debt2030, debt, 1.0);
        near(valued.diluted_shares2030, shares, 1.0);
    }
    assert_eq!(path(), snapshot);
    assert!(roll_forward(&path(), j(r#"[{"row":"equityRaisePrice","year":2030,"value":0}]"#).as_array().unwrap()).err().unwrap().message.contains("positive issue price"));
    assert!(roll_forward(&path(), j(r#"[{"row":"netMarginPct","year":2028,"value":10}]"#).as_array().unwrap()).err().unwrap().message.contains("forecast year"));
}

#[test]
fn c46_revenue_carries_through_growth() {
    let first = years(&roll_forward(&path(), &[]).unwrap());
    let mut raised_path = path();
    let mut a = actual();
    a.set("revenue", 1100e6);
    raised_path.set("actual", a);
    let raised = years(&roll_forward(&raised_path, &[]).unwrap());
    near(f(first.last().unwrap(), "revenue"), 1_320e6, 1.0);
    near(f(raised.last().unwrap(), "revenue"), 1_452e6, 1.0);
    n(f(raised.last().unwrap(), "revenue") / f(first.last().unwrap(), "revenue"), 1.1);
}

#[test]
fn c47_growth_fade_cash_conversion_and_terminal_term() {
    let c = |g: f64| cash_share("pe", g, 12.0, 0.88);
    for (r, multiple) in [(9.5, 25.5720312716), (8.0, 35.7682381181), (11.5, 18.3637358569)] { n(exit_multiple(12.0, 10.0, 4.0, r, &c).unwrap(), multiple); }
    n(c(4.0), 0.96);
    assert_eq!(c(-10.0), 1.0);
    assert_eq!(cash_share("pe", 4.0, 0.0, 0.88), 0.88);
    assert_eq!(cash_share("pe", 4.0, 12.0, 1.2), 1.0);
    assert_eq!(cash_share("evEbitda", 4.0, 12.0, 0.55), 0.55);
    assert_eq!(cash_share("evFcf", 4.0, 12.0, 0.55), 1.0);
}

#[test]
fn ev_debt_discount_recomputes_five_times() {
    let passes = std::cell::RefCell::new(Vec::new());
    let one = |_: f64| 1.0;
    let m = |r: f64| { passes.borrow_mut().push(r); exit_multiple(10.0, 10.0, 4.0, r, &one) };
    n(ev_discount(9.5, 5.0, 200.0, &m, 100.0).unwrap(), 9.1697835221);
    assert_eq!(passes.borrow().len(), 5);
    assert_eq!(passes.borrow()[0], 9.5);
    n(passes.borrow()[4], 9.1697902133);
    assert_eq!(ev_discount(9.5, 5.0, -200.0, &m, 100.0).unwrap(), 9.5);
    assert_eq!(passes.borrow().len(), 5);
    let valued = case_value_m3(&case("operating", "evEbitda", path(), j(r#"{"g1":12,"gL":4,"N":10}"#)), 5.0, 2, false, 1.0).unwrap();
    near(valued.metric2030, 330e6, 1.0);
    let half = |_: f64| 0.48;
    n(valued.multiple.unwrap(), exit_multiple(12.0, 10.0, 4.0, 9.5, &half).unwrap());
    n(valued.value, (valued.multiple.unwrap() * 330e6 + 75.6e6) / 50.51e6);
    assert!(valued.net_cash_outside.is_none());
}

#[test]
fn c48_bounds() {
    let exit = j(r#"{"g1":12,"N":10,"gL":4}"#);
    let bounds = |patch: &str, base: Option<&Value>| { let e = merge(&exit, &j(patch)); check_bounds(&e, f(&e, "gL"), 12.0, 5.0, base) };
    let supported = r#""adjustReason":"Supported by the filing","adjustSourceIds":["annual-report"]"#;
    assert!(bounds(r#"{"g1":13}"#, None).err().unwrap().message.contains("needs a reason and source IDs"));
    assert!(bounds(r#"{"g1":13,"adjustReason":"Supported by the filing","adjustSourceIds":[]}"#, None).err().unwrap().message.contains("source IDs"));
    assert!(bounds(&format!(r#"{{"g1":13,{supported}}}"#), None).is_ok());
    for nn in ["4", "16", "9.5"] { assert!(bounds(&format!(r#"{{"N":{nn}}}"#), None).err().unwrap().message.contains("Fade")); }
    for gl in ["5.01", "-0.01"] { assert!(bounds(&format!(r#"{{"gL":{gl}}}"#), None).err().unwrap().message.contains("Long-run growth")); }
    for a in ["15.01", "-15.01"] { assert!(bounds(&format!(r#"{{"adjustPct":{a}}}"#), None).err().unwrap().message.contains("within 15%")); }
    assert_eq!(bounds(r#"{"adjustPct":15}"#, None).unwrap().0, 0.0);
    assert_eq!(bounds(&format!(r#"{{"adjustPct":-15,{supported}}}"#), None).unwrap().0, -15.0);
    let neutral = case_value_m3(&case("operating", "pe", path(), exit.clone()), 5.0, 2, false, 1.0).unwrap();
    let adjusted = case_value_m3(&case("operating", "pe", path(), merge(&exit, &j(&format!(r#"{{"adjustPct":15,{supported}}}"#)))), 5.0, 2, false, 1.0).unwrap();
    n(adjusted.multiple.unwrap(), 1.15 * neutral.multiple.unwrap());
    let base = j(r#"{"g1":10,"N":9}"#);
    let bull = merge(&exit, &obj! {"g1" => 10.0 + BULL_G1_MAX_ABOVE_BASE, "N" => 9.0 + BULL_N_MAX_ABOVE_BASE});
    assert!(check_bounds(&bull, 4.0, 25.0, 5.0, Some(&base)).unwrap().1.is_empty());
    for outside in [merge(&bull, &obj! {"g1" => f(&bull, "g1") + 1.0}), merge(&bull, &obj! {"N" => f(&bull, "N") + 1.0})] {
        assert!(check_bounds(&outside, 4.0, 25.0, 5.0, Some(&base)).err().unwrap().message.contains("Bull case growth"));
        let ok = check_bounds(&merge(&outside, &j(&format!("{{{supported}}}"))), 4.0, 25.0, 5.0, Some(&base)).unwrap();
        assert_eq!(ok.1, vec!["Bull case growth beyond the base by more than the bound.".to_string()]);
    }
}

fn jpm_bank() -> Value {
    j(&format!(r#"{{"kind":"bank","actual":{{"fiscalYearEnd":"2028-12-31","currency":"USD","sourceIds":["annual-report"],"tangibleBook":140000,"netIncome":20000,"buybacks":0,"dividends":0,"dilutedShares":1250}},
        "forecasts":[{{"fiscalYearEnd":"2029-12-31","rotePct":20,"payoutPct":{},"buybacks":6000,"shareChangePct":-20}},{{"fiscalYearEnd":"2030-12-31","rotePct":21,"payoutPct":100,"buybacks":5000,"shareChangePct":0}}]}}"#,
        crate::json::js_number(100.0 * (1.0 - 14_987.0 / 29_498.7))))
}

#[test]
fn c50_jpm_tangible_book() {
    let bank = jpm_bank();
    let y = years(&roll_forward(&bank, &[]).unwrap());
    n(f(&y[1], "netIncome"), 29_498.7);
    n(f(&y[1], "dividends"), 8511.7);
    n(f(&y[1], "tangibleBook"), 154_987.0);
    n(f(&y[1], "dilutedShares"), 1000.0);
    n(f(&y[1], "impliedBuybackPrice"), 24.0);
    n(f(&y[2], "netIncome"), 32_547.27);
    n(f(&y[2], "dividends"), 27_547.27);
    n(f(&y[2], "tangibleBook"), 154_987.0);
    let under = years(&roll_forward(&bank, j(r#"[{"row":"payoutPct","year":2029,"value":10}]"#).as_array().unwrap()).unwrap());
    assert_eq!(f(&under[1], "dividends"), 0.0);
    n(f(&under[1], "netIncome"), 30_444.4444444444);
    n(f(&under[1], "tangibleBook"), 164_444.4444444444);
    let jpm = case("operating", "ptbv", bank, j(r#"{"g1":10,"N":10,"gL":4}"#));
    let base = case_value_m3(&jpm, 5.0, 2, false, 1.0).unwrap();
    let higher = case_value_m3(&jpm, 6.5, 2, false, 1.0).unwrap();
    n(base.metric2030 / base.diluted_shares2030, 154.987);
    n(base.multiple.unwrap(), 3.0909090909);
    n(base.value, 479.0507272727);
    n(higher.multiple.unwrap(), 2.4285714286);
    n(higher.value, 376.397);
}

#[test]
fn a_growing_bank_path_supports_its_exit_rote() {
    let bank = j(r#"{"kind":"bank","actual":{"fiscalYearEnd":"2028-12-31","currency":"USD","sourceIds":["annual-report"],"tangibleBook":250e9,"netIncome":40e9,"buybacks":0,"dividends":0,"dilutedShares":3e9},
        "forecasts":[{"fiscalYearEnd":"2029-12-31","rotePct":17,"payoutPct":60,"buybacks":12e9,"shareChangePct":-2},{"fiscalYearEnd":"2030-12-31","rotePct":20,"payoutPct":60,"buybacks":20e9,"shareChangePct":-3}]}"#);
    let overrides = j(r#"[{"row":"payoutPct","year":2030,"value":80}]"#);
    let y = years(&roll_forward(&bank, overrides.as_array().unwrap()).unwrap());
    assert!(f(&y[0], "tangibleBook") < f(&y[1], "tangibleBook") && f(&y[1], "tangibleBook") < f(&y[2], "tangibleBook"));
    for (prev, cur, payout) in [(&y[0], &y[1], 0.6), (&y[1], &y[2], 0.8)] {
        n(2.0 * f(cur, "netIncome") / (f(prev, "tangibleBook") + f(cur, "tangibleBook")), f(cur, "rotePct") / 100.0);
        n((f(cur, "dividends") + f(cur, "buybacks")) / f(cur, "netIncome"), payout);
    }
    near(f(&y[2], "dilutedShares"), 3e9 * 0.98 * 0.97, 1.0);
    let mut jpm = case("operating", "ptbv", bank, j(r#"{"g1":10,"N":10,"gL":4}"#));
    jpm.set("overrides", overrides);
    n(case_value_m3(&jpm, 5.0, 2, false, 1.0).unwrap().multiple.unwrap(), (20.0 - 4.0) / (9.5 - 4.0));
    let at_rote = |rote: f64| { let mut c = jpm.clone(); c.set("exit", obj! {"g1" => 10, "N" => 10, "gL" => 4, "rotePct" => rote}); case_value_m3(&c, 5.0, 2, false, 1.0) };
    n(at_rote(19.0).unwrap().multiple.unwrap(), (19.0 - 4.0) / (9.5 - 4.0));
    assert!(at_rote(20.0 * (1.0 + 0.5e-9)).is_ok());
    assert!(at_rote(20.0 * (1.0 + 2e-9)).err().unwrap().message.contains("average tangible book"));
}

#[test]
fn c51_calendar_alignment() {
    for (date, months) in [("08-31", 4.0), ("09-01", 4.0), ("09-30", 3.0), ("12-31", 0.0)] {
        let mut p = path();
        let mut a = actual();
        a.set("fiscalYearEnd", format!("2028-{date}"));
        p.set("actual", a);
        let fs: Vec<Value> = p.get("forecasts").unwrap().as_array().unwrap().iter().map(|r| { let mut r = r.clone(); let y = r.str_or("fiscalYearEnd", "")[..4].to_string(); r.set("fiscalYearEnd", format!("{y}-{date}")); r }).collect();
        p.set("forecasts", Value::Array(fs));
        let expected = 132e6 * 1.12f64.powf(months / 12.0);
        near(calendar_metric(132e6, 12.0, months), expected, 1e-6);
        let v = case_value_m3(&case("operating", "pe", p, j(r#"{"g1":12,"N":10,"gL":4}"#)), 5.0, 2, false, 1.0).unwrap();
        near(v.value * v.diluted_shares2030 / v.multiple.unwrap(), expected, 1e-6);
    }
}

#[test]
fn c58_half_point_rates() {
    assert_eq!(rates_step(None, 5.26), 5.5);
    assert_eq!(rates_step(Some(5.0), 5.49), 5.0);
    let raised = rates_step(Some(5.0), 5.5);
    assert_eq!(raised, 5.5);
    assert_eq!(rates_step(Some(5.0), 5.4999999999), raised);
    assert_eq!(rates_step(Some(raised), 5.01), 5.5);
    assert_eq!(rates_step(Some(raised), 5.0), 5.0);
    assert_eq!(rates_step(Some(raised), 5.0000000001), 5.0);
    assert_eq!(rates_step(Some(5.0), 6.75), 6.5);
    assert_eq!(rates_step(Some(5.0), 3.75), 4.0);
}

fn amd() -> Value {
    let a = merge(&actual(), &obj! {"fiscalYearEnd" => "2029-12-31", "revenue" => 100e9 / 1.18, "netIncome" => 43.4522e9 / 1.18, "dilutedShares" => 2e9, "netDebt" => 43.4522e9 * 0.9});
    let fc = merge(&forecast(), &obj! {"fiscalYearEnd" => "2030-12-31", "revenueGrowthPct" => 18, "netMarginPct" => 43.4522, "fcfMarginPct" => 43.4522 * 0.9, "buybacks" => 0, "dividends" => 0, "shareChangePct" => 0, "otherCashUses" => 0});
    case("operating", "pe", obj! {"kind" => "operating", "actual" => a, "forecasts" => Value::Array(vec![fc])}, j(r#"{"g1":14,"N":10,"gL":4}"#))
}

#[test]
fn c59_daily_yield_changes_present_value_only() {
    let target = case_value_m3(&amd(), 5.0, 2, false, 1.0).unwrap().value;
    let before = value_today(&[], target, 4.1, 4.9, 2);
    let after = value_today(&[], target, 4.1, 5.1, 2);
    n(before, target / 1.094f64.powf(4.1));
    n(after, target / 1.096f64.powf(4.1));
    assert!(after < before);
}

#[test]
fn c60_amd_worked_cases() {
    let tier3 = case_value_m3(&amd(), 5.0, 3, false, 1.0).unwrap();
    n(tier3.multiple.unwrap(), 20.5771642767);
    n(tier3.value, 447.0615287929);
    let tier2 = case_value_m3(&amd(), 5.0, 2, false, 1.0).unwrap();
    n(tier2.multiple.unwrap(), 28.6240775530);
    n(tier2.value, 621.8895713236);
    let higher = case_value_m3(&amd(), rates_step(Some(5.0), 5.5), 2, true, 1.0).unwrap();
    n(higher.multiple.unwrap(), 26.0844800333);
    n(higher.value, 566.7140216509);
    assert_eq!(tier2.metric2030, higher.metric2030);
    let mut weighted = amd();
    weighted.set("probabilityPct", 100);
    let s = rate_sensitivity(&[weighted], 5.0, 2, 1.0).unwrap();
    n(f(&s, "lowerValue"), 688.2183825938);
    n(f(&s, "higherValue"), higher.value);
    let mut long_run = amd();
    long_run.set("exit", j(r#"{"g1":14,"N":10,"gL":5}"#));
    assert!(case_value_m3(&long_run, 4.5, 2, false, 1.0).err().unwrap().message.contains("Long-run growth"));
    let mut clamped = amd();
    clamped.set("exit", j(r#"{"g1":14,"N":10,"gL":4.5}"#));
    let a = case_value_m3(&long_run, 4.5, 2, true, 1.0).unwrap();
    let b = case_value_m3(&clamped, 4.5, 2, false, 1.0).unwrap();
    assert_eq!((a.value, a.multiple, a.metric2030), (b.value, b.multiple, b.metric2030));
}

#[test]
fn c62_xom_dividend_equation() {
    let (y, price, w) = (4.10, 158.38, 179.20);
    let dividends: Vec<TimedDividend> = [3.5, 2.5, 1.5, 0.5].iter().map(|b| TimedDividend { per_share: 4.12, years: y - b }).collect();
    let at = TARGET_END - (y * YEAR_MS) as i64;
    let entries = entry_prices(w, at);
    let result = total_return(price, &dividends, w, y).unwrap();
    n(result, 0.055433840556);
    n(total_return(price, &[], w, y).unwrap(), 0.030581536946);
    n(value_today(&dividends, w, y, 4.9, 2), 137.6998048873);
    n(value_today(&dividends, w, y, 5.1, 2), 136.7251232201);
    n(dividends.iter().fold(w / (1.0 + result).powf(y), |s, d| s + d.per_share / (1.0 + result).powf(d.years)), price);
    near(f(&entries, "buyAt15"), 101.0361664899, 1e-6);
    near(f(&entries, "buyAt20"), 84.8584112584, 1e-6);
    n(total_return(100.0, &[], 81.0, 2.0).unwrap(), -0.1);
    assert!(total_return(100.0, &[], 0.0, 2.0).is_none());
}

#[test]
fn c63_pe_keeps_net_cash_outside() {
    let mut with_cash = case("operating", "pe", path(), j(r#"{"g1":12,"N":10,"gL":4}"#));
    with_cash.set("overrides", j(r#"[{"row":"fcfMarginPct","year":2030,"value":100}]"#));
    let first = case_value_m3(&with_cash, 5.0, 2, false, 1.0).unwrap();
    let mut second_case = with_cash.clone();
    second_case.set("overrides", Value::Array(vec![j(r#"{"row":"fcfMarginPct","year":2030,"value":100}"#), obj! {"row" => "otherCashUses", "year" => 2030, "value" => -first.net_debt2030}]));
    let second = case_value_m3(&second_case, 5.0, 2, false, 1.0).unwrap();
    n(first.net_cash_outside.unwrap(), 1290e6 / 50.51e6);
    assert_eq!(first.value, second.value);
    assert_eq!(first.gaps.len(), 1);
    assert!(second.gaps.is_empty());
    assert_eq!(net_cash_outside(10.0, 1.0, 100.0).1.len(), 0);
    assert_eq!(net_cash_outside(11.0, 1.0, 100.0).1.len(), 1);
    assert_eq!(net_cash_outside(11.0, 1.0, 100.0).0, -11.0);
}

#[test]
fn crsp_worked_paths() {
    let base_actual = merge(&actual(), &j(r#"{"fiscalYearEnd":"2029-12-31","dilutedShares":112e6,"unleveredFcf":100e6,"netDebt":-576e6}"#));
    let base_fc = merge(&forecast(), &j(r#"{"fiscalYearEnd":"2030-12-31","revenueGrowthPct":0,"unleveredFcfMarginPct":13.28,"fcfMarginPct":0,"buybacks":0,"dividends":0,"shareChangePct":0,"otherCashUses":0}"#));
    let base_path = obj! {"kind" => "operating", "actual" => base_actual.clone(), "forecasts" => Value::Array(vec![base_fc.clone()])};
    let bear_path = obj! {"kind" => "operating", "actual" => merge(&base_actual, &j(r#"{"netDebt":700e6,"dilutedShares":112.5e6}"#)), "forecasts" => Value::Array(vec![merge(&base_fc, &j(r#"{"equityRaised":500e6,"equityRaisePrice":40}"#))])};
    let bear = obj! {"kind" => "floor", "path" => bear_path, "residual" => 300e6, "probabilityPct" => 35};
    let mut base = case("operating", "evFcf", base_path, j(r#"{"g1":25,"N":10,"gL":4}"#));
    base.set("probabilityPct", 45);
    let mut bull = base.clone();
    bull.set("exit", j(r#"{"g1":30,"N":12,"gL":4}"#));
    bull.set("probabilityPct", 20);
    bull.set("overrides", Value::Array(vec![j(r#"{"row":"unleveredFcfMarginPct","year":2030,"value":75}"#), j(r#"{"row":"fcfMarginPct","year":2030,"value":22.4}"#), obj! {"row" => "shareChangePct", "year" => 2030, "value" => (120.0 / 112.0 - 1.0) * 100.0}]));
    let floor = case_value_m3(&bear, 5.0, 4, false, 1.0).unwrap();
    let base_v = case_value_m3(&base, 5.0, 4, false, 1.0).unwrap();
    let bull_v = case_value_m3(&bull, 5.0, 4, false, 1.0).unwrap();
    n(floor.value, 0.80);
    let mut zero = bear.clone();
    zero.set("residual", 0);
    n(case_value_m3(&zero, 5.0, 4, false, 1.0).unwrap().value, 0.0);
    n(base_v.multiple.unwrap(), 24.1929749368);
    n(base_v.value, 33.8288131394);
    n(bull_v.multiple.unwrap(), 34.1727023253);
    n(bull_v.value, 220.2460561999);
    let w = 0.35 * floor.value + 0.45 * base_v.value + 0.20 * bull_v.value;
    n(w, 59.5521771527);
    let y = 4.1002;
    let entries = entry_prices(w, TARGET_END - (y * YEAR_MS) as i64);
    near(f(&entries, "buyAt15"), 33.5756445346, 1e-6);
    near(f(&entries, "buyAt20"), 28.1993240570, 1e-6);
    n(total_return(44.11, &[], w, y).unwrap(), 0.07595402335);
    let s = rate_sensitivity(&[bear.clone(), base, bull], 5.0, 4, 1.0).unwrap();
    assert_eq!(f(&s, "lowerPct"), 4.5);
    assert_eq!(f(&s, "higherPct"), 5.5);
    n(f(&s, "lowerValue"), 63.1728277013);
    n(f(&s, "higherValue"), 56.2954106605);
    let mut cheaper_case = bear.clone();
    cheaper_case.set("overrides", j(r#"[{"row":"equityRaisePrice","year":2030,"value":20}]"#));
    let cheaper = case_value_m3(&cheaper_case, 5.0, 4, false, 1.0).unwrap();
    assert_eq!(floor.diluted_shares2030, 125e6);
    assert_eq!(cheaper.diluted_shares2030, 137.5e6);
    assert_eq!(floor.net_debt2030, 200e6);
    assert_eq!(cheaper.net_debt2030, floor.net_debt2030);
}

#[test]
fn tiers_new_company_rule_and_noise_bands() {
    for (tier, ke) in [(1, 8.015), (2, 9.5), (3, 11.48), (4, 14.0)] { n(cost_of_equity(5.0, tier), ke); }
    // Tiers set by hand come from the data folder's research-companies.json; these symbols are this test's own.
    let expected = ["TIERPAY", "TIERCORE TIERSTAPLE", "TIERCHIP TIERAUTO TIERBANK", "TIERBURN"];
    let mut table = super::companies::Companies::default();
    for (i, symbols) in expected.iter().enumerate() { for s in symbols.split(' ') { table.tiers.insert(s.to_string(), i as i64 + 1); } }
    super::companies::set(table);
    let mut count = 0;
    for (i, symbols) in expected.iter().enumerate() { for s in symbols.split(' ') { assert_eq!(tier_of(s), Some(i as i64 + 1)); count += 1; } }
    assert_eq!(count, 7);
    assert_eq!(tier_of("UNLISTED"), None);
    assert_eq!(tier_for_new(Some("Payment networks")), 1);
    assert_eq!(tier_for_new(Some("Industrial machinery")), 2);
    assert_eq!(tier_for_new(None), 2);
    for hint in ["Semiconductors", "Automakers", "Emerging-market finance", "Emerging market commerce", "Bank in restructuring"] { assert_eq!(tier_for_new(Some(hint)), 3); }
    assert_eq!(tier_for_new(Some("Biotech with persistent cash burn needing outside financing")), 4);
    assert_eq!(tier_for_new(Some("Biotech with persistent cash burn")), 2);
    assert_eq!(["metric", "multiple", "netDebt", "shares"].map(noise_band), [0.151, 0.042, 0.151, 0.026]);
}
