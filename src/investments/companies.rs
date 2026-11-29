//! Research settings for particular companies, kept with the data rather than in the source:
//! `research-companies.json` in the data folder, read once at start.
//!
//! ```json
//! {"tiers": {"ACME": 2, "BOLT": 3}, "agencies": {"BOLT": ["food-and-drug-administration"]}}
//! ```
//!
//! `tiers` sets a company's Method 3 risk tier (1–4) when its last report has none; any other company's tier
//! comes from its industry (`method3::tier_for_new`). `agencies` lists the Federal Register agencies a company's
//! watches start with on the first Phase 2 run. Without the file both are empty.

use std::collections::HashMap;
use std::path::Path;
use std::sync::RwLock;

use crate::json;

/// The file's name in the data folder.
pub const FILE: &str = "research-companies.json";

#[derive(Default, Clone, Debug, PartialEq)]
pub struct Companies {
    pub tiers: HashMap<String, i64>,
    pub agencies: HashMap<String, Vec<String>>,
}

static TABLE: RwLock<Option<Companies>> = RwLock::new(None);

/// Reads the file's text; every entry must be well formed, or nothing is used.
pub fn parse(text: &str) -> Result<Companies, String> {
    let v = json::parse(text).map_err(|e| e.0)?;
    let mut out = Companies::default();
    if let Some(tiers) = v.get("tiers") {
        let m = tiers.as_object().ok_or("\"tiers\" must be an object")?;
        for (symbol, tier) in m.iter() {
            match tier.as_i64() {
                Some(t) if (1..=4).contains(&t) => { out.tiers.insert(symbol.clone(), t); }
                _ => return Err(format!("tier for {symbol} must be 1, 2, 3 or 4")),
            }
        }
    }
    if let Some(agencies) = v.get("agencies") {
        let m = agencies.as_object().ok_or("\"agencies\" must be an object")?;
        for (symbol, list) in m.iter() {
            let slugs = list.as_array().ok_or_else(|| format!("agencies for {symbol} must be a list"))?;
            let slugs: Option<Vec<String>> = slugs.iter().map(|s| s.as_str().map(str::to_string)).collect();
            out.agencies.insert(symbol.clone(), slugs.ok_or_else(|| format!("agencies for {symbol} must be Federal Register slugs"))?);
        }
    }
    Ok(out)
}

/// Loads `<data>/research-companies.json` when it exists; a file that can't be read is reported and ignored.
pub fn load(data_dir: &Path) {
    let path = data_dir.join(FILE);
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    match parse(&text) {
        Ok(table) => set(table),
        Err(e) => eprintln!("Ignoring {}: {e}", path.display()),
    }
}

pub fn set(table: Companies) { *TABLE.write().unwrap_or_else(|e| e.into_inner()) = Some(table); }

pub fn tier(symbol: &str) -> Option<i64> {
    TABLE.read().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|t| t.tiers.get(symbol).copied())
}

pub fn agencies(symbol: &str) -> Vec<String> {
    TABLE.read().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|t| t.agencies.get(symbol).cloned()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_sets_tiers_and_agencies_and_a_bad_entry_is_refused() {
        let t = parse(r#"{"tiers":{"TIERONE":1,"TIERTHREE":3},"agencies":{"TIERTHREE":["food-and-drug-administration"]}}"#).unwrap();
        assert_eq!(t.tiers.get("TIERONE"), Some(&1));
        assert_eq!(t.agencies.get("TIERTHREE").unwrap(), &vec!["food-and-drug-administration".to_string()]);
        assert_eq!(parse("{}").unwrap(), Companies::default());
        assert!(parse(r#"{"tiers":{"X":5}}"#).unwrap_err().contains("1, 2, 3 or 4"));
        assert!(parse(r#"{"agencies":{"X":"fda"}}"#).is_err());
        assert!(parse("not json").is_err());
    }
}
