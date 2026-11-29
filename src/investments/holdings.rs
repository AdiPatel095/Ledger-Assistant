//! State Street's daily SPYG holdings workbook: downloaded with `curl`, opened with `unzip` (an .xlsx is a zip
//! of XML parts), read as rows, and checked for identity, date and weights before SPYG is looked through.

use super::js::{date_parse, iso};
use crate::json::{Map, Value};
use crate::obj;
use crate::regex::Regex;

pub const SPYG_HOLDINGS_URL: &str = "https://www.ssga.com/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spyg.xlsx";
const DAY: i64 = 86_400_000;

pub fn usable_holdings(data: Option<&Value>, at: i64) -> bool {
    let Some(d) = data else { return false };
    let date = date_parse(d.str_or("asOf", ""));
    d.str_or("symbol", "") == "SPYG" && d.str_or("sourceURL", "") == SPYG_HOLDINGS_URL && date.is_some_and(|t| t <= at && at - t <= 8 * DAY)
        && d.get("holdings").and_then(Value::as_array).is_some_and(|h| !h.is_empty())
}

/// A workbook cell: text, number or nothing (as the spreadsheet reader gave them).
#[derive(Clone, Debug, PartialEq)]
pub enum Cell { Text(String), Number(f64), Empty }

impl Cell {
    fn text(&self) -> Option<&str> { if let Cell::Text(s) = self { Some(s) } else { None } }
    fn blank(&self) -> bool { matches!(self, Cell::Empty) || self.text() == Some("") }
}

/// Weights are each issuer's percentage of the whole fund.
pub fn parse_spyg_rows(rows: &[Vec<Cell>], at: i64) -> Result<Value, String> {
    if rows.len() > 2000 { return Err("Invalid SPYG holdings workbook.".into()); }
    let cell = |row: &Vec<Cell>, i: usize| row.get(i).cloned().unwrap_or(Cell::Empty);
    let find = |label: &str| rows.iter().find(|r| cell(r, 0).text() == Some(label)).map(|r| cell(r, 1));
    let ticker = find("Ticker Symbol:");
    let fund_name = find("Fund Name:");
    let label = find("Holdings:");
    let m = label.as_ref().and_then(Cell::text).and_then(|l| Regex::of(r"^As of (\d{2})-([A-Za-z]{3})-(\d{4})$", "").captures(l.trim()));
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let month = m.as_ref().and_then(|c| months.iter().position(|x| *x == c.str(2)));
    let name_ok = fund_name.as_ref().and_then(Cell::text).is_some_and(|n| Regex::of(r"S&P 500.*Growth ETF", "i").is_match(n));
    if ticker.as_ref().and_then(Cell::text) != Some("SPYG") || !name_ok || m.is_none() || month.is_none() { return Err("The workbook is not dated SPYG fund holdings.".into()); }
    let m = m.unwrap();
    let as_of = format!("{}-{:02}-{}", m.str(3), month.unwrap() + 1, m.str(1));
    let t = date_parse(&as_of);
    if t.is_none_or(|t| iso(t)[..10] != as_of || t > at || at - t > 8 * DAY) { return Err("SPYG holdings are stale or future dated.".into()); }
    let header = rows.iter().position(|r| cell(r, 0).text() == Some("Name") && r.iter().any(|c| c.text() == Some("Ticker")) && r.iter().any(|c| c.text() == Some("Weight")))
        .ok_or("SPYG holdings columns changed.")?;
    let columns = &rows[header];
    let index = |name: &str| columns.iter().position(|c| c.text() == Some(name)).ok_or_else(|| "SPYG holdings columns changed.".to_string());
    let (ti, wi, ii, ci) = (index("Ticker")?, index("Weight")?, index("Identifier")?, index("Local Currency")?);
    let mut holdings: Vec<Value> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    let mut symbols: Vec<String> = Vec::new();
    for row in &rows[header + 1..] {
        let (w, id, tk) = (cell(row, wi), cell(row, ii), cell(row, ti));
        let truthy = |c: &Cell| match c { Cell::Empty => false, Cell::Text(s) => !s.is_empty(), Cell::Number(n) => *n != 0.0 && !n.is_nan() };
        if w.blank() && !truthy(&id) && !truthy(&tk) { continue; }
        let name = cell(row, 0);
        let bad = || "Invalid or duplicate SPYG holding.".to_string();
        let name = name.text().filter(|n| !n.trim().is_empty() && n.encode_utf16().count() <= 240).ok_or_else(bad)?.to_string();
        let identifier = id.text().filter(|i| !i.is_empty() && !ids.iter().any(|x| x == i)).ok_or_else(bad)?.to_string();
        let percent = match w { Cell::Number(n) if n.is_finite() && (0.0..=100.0).contains(&n) => n, _ => return Err(bad()) };
        if cell(row, ci).text() != Some("USD") { return Err(bad()); }
        let raw_symbol = tk.text().ok_or_else(bad)?.to_string();
        ids.push(identifier.clone());
        if percent == 0.0 { continue; }
        let symbol = raw_symbol.trim().to_uppercase().replace('/', ".");
        if symbol == "SPYG" { return Err("SPYG cannot hold itself.".into()); }
        let asset = if Regex::of(r"^(US DOLLAR|.*MONEY MARKET.*)$", "i").is_match(&name) { "cash" } else if super::model::symbol_ok(&symbol) { "equity" } else { "other" };
        if asset == "equity" {
            if symbols.contains(&symbol) { return Err("Duplicate SPYG ticker.".into()); }
            symbols.push(symbol.clone());
        }
        let mut h = Map::new();
        h.insert("id", identifier);
        if asset == "equity" { h.insert("symbol", symbol); }
        h.insert("name", name.trim());
        h.insert("weight", percent / 100.0);
        h.insert("assetType", asset);
        holdings.push(Value::Object(h));
    }
    let total = holdings.iter().fold(0.0, |s, h| s + h.get("weight").and_then(Value::as_f64).unwrap_or(0.0));
    if symbols.len() < 50 || holdings.len() > 600 || total < 0.98 || total > 1.00001 { return Err("SPYG holdings are incomplete or do not reconcile to the fund.".into()); }
    if total > 1.0 {
        for h in holdings.iter_mut() { let w = h.get("weight").and_then(Value::as_f64).unwrap_or(0.0); h.set("weight", w / total); }
    }
    let mut out = obj! {"symbol" => "SPYG", "asOf" => as_of, "fetchedAt" => iso(at), "sourceURL" => SPYG_HOLDINGS_URL, "holdings" => Value::Array(holdings)};
    if total > 1.0 { out.set("warning", "SPYG published weights had a small rounding overage; weights were scaled back to 100%."); }
    Ok(out)
}

fn xml_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        let Some(end) = tail.find(';') else { out.push_str(tail); return out };
        let entity = &tail[1..end];
        match entity {
            "amp" => out.push('&'), "lt" => out.push('<'), "gt" => out.push('>'), "quot" => out.push('"'), "apos" => out.push('\''),
            e if e.starts_with("#x") => out.push(u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32).unwrap_or('\u{FFFD}')),
            e if e.starts_with('#') => out.push(e[1..].parse::<u32>().ok().and_then(char::from_u32).unwrap_or('\u{FFFD}')),
            _ => out.push_str(&tail[..=end]),
        }
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

/// The text inside every `<tag ...>…</tag>` in order (a small reader for the workbook's simple XML).
fn elements<'a>(xml: &'a str, tag: &str) -> Vec<(&'a str, &'a str)> {
    let mut out = Vec::new();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut rest = xml;
    while let Some(i) = rest.find(&open) {
        let after = &rest[i + open.len()..];
        if !after.starts_with([' ', '>', '/']) { rest = after; continue; }
        let Some(gt) = after.find('>') else { break };
        let attrs = &after[..gt];
        if attrs.ends_with('/') { out.push((attrs, "")); rest = &after[gt + 1..]; continue; }
        let body = &after[gt + 1..];
        let Some(end) = body.find(&close) else { break };
        out.push((attrs, &body[..end]));
        rest = &body[end + close.len()..];
    }
    out
}

fn attr<'a>(attrs: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=\"");
    let i = format!(" {attrs}").find(&key)?;
    let s = &attrs[i + key.len() - 1..];
    s.find('"').map(|j| &s[..j])
}

fn column_index(r: &str) -> usize {
    let letters: String = r.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    letters.bytes().fold(0, |n, b| n * 26 + (b.to_ascii_uppercase() - b'A' + 1) as usize).saturating_sub(1)
}

/// The first sheet's rows from an .xlsx, via `unzip -p`.
pub fn read_xlsx(file: &std::path::Path) -> Result<Vec<Vec<Cell>>, String> {
    let part = |name: &str| -> Result<String, String> {
        let out = std::process::Command::new("unzip").arg("-p").arg(file).arg(name).output().map_err(|e| format!("unzip: {e}"))?;
        if !out.status.success() { return Err(format!("unzip: {name} missing")); }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    };
    let shared: Vec<String> = part("xl/sharedStrings.xml").map(|x| elements(&x, "si").iter().map(|(_, si)| {
        elements(si, "t").iter().map(|(_, t)| xml_unescape(t)).collect::<String>()
    }).collect()).unwrap_or_default();
    let sheet = part("xl/worksheets/sheet1.xml")?;
    let mut rows: Vec<Vec<Cell>> = Vec::new();
    for (row_attrs, row) in elements(&sheet, "row") {
        let r: usize = attr(row_attrs, "r").and_then(|x| x.parse().ok()).unwrap_or(rows.len() + 1);
        while rows.len() + 1 < r { rows.push(Vec::new()); }
        let mut cells: Vec<Cell> = Vec::new();
        for (cattrs, body) in elements(row, "c") {
            let col = attr(cattrs, "r").map(column_index).unwrap_or(cells.len());
            while cells.len() < col { cells.push(Cell::Empty); }
            let kind = attr(cattrs, "t").unwrap_or("n");
            let v = elements(body, "v").first().map(|(_, v)| xml_unescape(v));
            let cell = match kind {
                "s" => v.and_then(|i| i.parse::<usize>().ok()).and_then(|i| shared.get(i).cloned()).map(Cell::Text).unwrap_or(Cell::Empty),
                "inlineStr" => Cell::Text(elements(body, "t").iter().map(|(_, t)| xml_unescape(t)).collect()),
                "str" => v.map(Cell::Text).unwrap_or(Cell::Empty),
                "b" => v.map(|x| Cell::Text(if x == "1" { "true".into() } else { "false".into() })).unwrap_or(Cell::Empty),
                _ => v.and_then(|x| x.parse::<f64>().ok()).map(Cell::Number).unwrap_or(Cell::Empty),
            };
            cells.push(cell);
        }
        // Trailing empty cells are nothing, as the reader gave them.
        while cells.last() == Some(&Cell::Empty) { cells.pop(); }
        rows.push(cells);
    }
    Ok(rows)
}

/// The holdings: a fresh enough copy as it is, else a download; on failure a usable earlier copy, flagged.
pub fn load_spyg_holdings(at: i64, previous: Option<&Value>) -> Result<Value, String> {
    if let Some(p) = previous.filter(|p| usable_holdings(Some(p), at)) {
        let fetched = date_parse(p.str_or("fetchedAt", ""));
        if fetched.is_some_and(|f| at - f >= 0 && at - f < 6 * 3_600_000) { return Ok(p.clone()); }
    }
    let attempt = || -> Result<Value, String> {
        let file = std::env::temp_dir().join(format!("ledger-spyg-{}.xlsx", crate::util::uuid()));
        let out = std::process::Command::new("curl").args(["-sS", "--max-time", "20", "--max-filesize", "5000000", "-o"]).arg(&file).args(["-w", "%{http_code}", SPYG_HOLDINGS_URL]).output().map_err(|e| e.to_string())?;
        let status: u16 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap_or(0);
        let result = (|| {
            if !(200..300).contains(&status) { return Err("Holdings download unavailable.".to_string()); }
            let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
            if bytes.len() < 4 || bytes[..4] != [0x50, 0x4b, 0x03, 0x04] { return Err("Not an XLSX workbook.".into()); }
            let mut result = parse_spyg_rows(&read_xlsx(&file)?, at)?;
            if let Some(p) = previous.filter(|p| usable_holdings(Some(p), at)) {
                let prior = p.get("holdings").and_then(Value::as_array).cloned().unwrap_or_default();
                if let Some(list) = result.get_mut("holdings").and_then(Value::as_array_mut) {
                    for h in list.iter_mut() {
                        if let Some(x) = prior.iter().find(|x| x.get("id") == h.get("id") && x.get("symbol") == h.get("symbol")) {
                            for k in ["profile", "bet", "beta"] { if let Some(v) = x.get(k) { h.set(k, v.clone()); } }
                        }
                    }
                }
            }
            Ok(result)
        })();
        let _ = std::fs::remove_file(&file);
        result
    };
    match attempt() {
        Ok(v) => Ok(v),
        Err(_) => match previous.filter(|p| usable_holdings(Some(p), at)) {
            Some(p) => { let mut c = p.clone(); c.set("warning", "State Street download unavailable; using the dated cached SPYG holdings."); Ok(c) }
            None => Err("Current State Street SPYG holdings are unavailable. Refresh positions to retry.".into()),
        },
    }
}
