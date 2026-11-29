//! The Claude lane's instructions (system prompt per call kind, in `prompts/claude-*.txt`, taken verbatim from the
//! original) and the user-message packets: tagged JSON blocks with the call, the evidence and the request.

use std::sync::OnceLock;

use super::claude::{budget_for, Budget};
use super::js;
use super::model::TARGET_DATE;
use super::prompts::{compact_prior, differences_rows, forecast_rows, open_delta_rows, review_moves, strip_price_targets, Packet};
use super::register::register_url;
use super::url::Url;
use crate::json::Value;
use crate::obj;

const SHARED: &str = include_str!("prompts/claude-shared.txt");

fn call_instructions(kind: &str) -> &'static str {
    match kind {
        "report" => include_str!("prompts/claude-report.txt"),
        "routine" => include_str!("prompts/claude-routine.txt"),
        "fresh" => include_str!("prompts/claude-fresh.txt"),
        "reconcile" => include_str!("prompts/claude-reconcile.txt"),
        _ => include_str!("prompts/claude-discovery.txt"),
    }
}

pub fn system_prompt(kind: &str, budget: Budget) -> String {
    let shared = SHARED.replace("{{searches}}", &budget.searches.to_string()).replace("{{fetches}}", &budget.fetches.to_string())
        .replace("{{pageTokens}}", &super::format::number(budget.page_tokens as f64, 0, 3, true));
    format!("{shared}\n\n## This call\n{}", call_instructions(kind))
}

/// The URLs a packet gives, as research may cite them.
pub fn packet_urls(text: &str) -> Vec<String> {
    static RE: OnceLock<crate::regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| crate::regex::Regex::of(r#"https?:\/\/[^\s<>"`\\]+"#, "gi"));
    let trailing = crate::regex::Regex::of(r"[.,;:!?']+$", "");
    let chars: Vec<char> = text.chars().collect();
    let mut urls: Vec<String> = Vec::new();
    for m in re.captures_all(text) {
        let mut url = m.whole();
        let (start, end) = (m.start(), m.end());
        let quoted = start > 0 && chars.get(start - 1) == Some(&'"') && chars.get(end) == Some(&'"');
        if !quoted {
            url = trailing.replace(&url, "");
            for (open, close) in [('(', ')'), ('[', ']')] {
                let excess = url.matches(close).count() as i64 - url.matches(open).count() as i64;
                let mut i = 0;
                while i < excess && url.ends_with(close) { url.pop(); i += 1; }
            }
        }
        if Url::parse(&url).is_some() && !urls.contains(&url) { urls.push(url); }
    }
    urls
}

fn block(tag: &str, data: &Value) -> String { format!("<{tag}>\n{}\n</{tag}>", data.to_json()) }

fn call_block(kind: &str, at: i64, symbol: Option<&str>, exit_rate: Option<f64>) -> String {
    let mut v = crate::json::Map::new();
    if let Some(s) = symbol { v.insert("symbol", s); }
    v.insert("kind", kind);
    v.insert("cutoff", js::iso(at));
    v.insert("targetDate", TARGET_DATE);
    if let Some(e) = exit_rate { v.insert("exitRatePct", e); }
    block("call", &Value::Object(v))
}

fn evidence_blocks(p: &Packet) -> Vec<String> {
    vec![block("watches", &Value::Array(p.watches.clone())), block("due", &Value::Array(p.due())), block("items", &Value::Array(p.items.clone()))]
}

pub struct ClaudePacket { pub text: String, pub urls: Vec<String> }

fn finish(mut blocks: Vec<String>, request: String, retry: Option<&str>, adr_ratio: f64) -> ClaudePacket {
    let divisor = format!("\"adrPriceDivisor\":{}", js::num_text(adr_ratio));
    if adr_ratio > 1.0 && !blocks.iter().any(|b| b.contains(&format!("{divisor},")) || b.contains(&format!("{divisor}}}"))) {
        let note = format!("This listing is an ADR equal to {} ordinary shares; prices and Ledger's stored per-share values shown here are per ADR.", js::num_text(adr_ratio));
        blocks[0] = blocks[0].replacen("\n</call>", &format!("\n{note}\n</call>"), 1);
    }
    if let Some(r) = retry.filter(|r| !r.is_empty()) { blocks.push(format!("<retry>\n{r}\n</retry>")); }
    blocks.push(request);
    let text = blocks.join("\n\n");
    let urls = packet_urls(&text);
    ClaudePacket { text, urls }
}

pub fn report_packet(symbol: &str, previous: Option<&Value>, at: i64, ctx: &super::prompts::PromptCtx) -> ClaudePacket {
    let is_stock = symbol != "SPYG" && symbol != "BTC";
    let mut blocks = vec![call_block("report", at, Some(symbol), None), block("quote", ctx.quote.as_ref().unwrap_or(&Value::Null))];
    if is_stock { blocks.push(block("stock_analysis", ctx.stock_analysis.as_ref().unwrap_or(&Value::Null))); }
    blocks.push(block("since_review", ctx.since_review.as_ref().unwrap_or(&Value::Null)));
    blocks.push(block("watches", &Value::Array(ctx.watches.clone().unwrap_or_default())));
    blocks.push(block("due", &Value::Array(ctx.due.clone())));
    blocks.push(block("items", &Value::Array(ctx.items.clone())));
    blocks.push(block("open_allowances", &ctx.open_allowances.clone().map(Value::Array).unwrap_or(Value::Null)));
    blocks.push(block("prior_research", &compact_prior(previous)));
    finish(blocks, format!("Research {symbol} as of the cutoff and submit."), ctx.retry_reason, 1.0)
}

pub fn routine_packet(symbol: &str, stored: &Value, packet: &Packet, since: Option<&Value>, open: &[Value], retry: Option<&str>, standing_sources: &[Value], adr_ratio: f64) -> ClaudePacket {
    let mut sources: Vec<(String, Value)> = Vec::new();
    for s in standing_sources {
        let key = register_url(s.str_or("url", ""));
        if !sources.iter().any(|(k, _)| *k == key) { sources.push((key, super::prompts::pick(s, &["id", "title", "url", "publishedAt", "kind"]))); }
    }
    let mut blocks = vec![call_block("routine", packet.cutoff_at, Some(symbol), None), block("since_review", &review_moves(since)),
        block("stored_rows", &forecast_rows(stored, true)), block("standing_sources", &Value::Array(sources.into_iter().map(|(_, v)| v).collect())),
        block("open_deltas", &Value::Array(open_delta_rows(open)))];
    blocks.extend(evidence_blocks(packet));
    finish(blocks, format!("Research {symbol} as of the cutoff and submit."), retry, adr_ratio)
}

pub fn fresh_packet(symbol: &str, packet: &Packet, retry: Option<&str>, adr_ratio: f64) -> ClaudePacket {
    let mut blocks = vec![call_block("fresh", packet.cutoff_at, Some(symbol), packet.exit_rate), block("stock_analysis", &strip_price_targets(&packet.stock_analysis))];
    blocks.extend(evidence_blocks(packet));
    finish(blocks, format!("Research {symbol} as of the cutoff and submit."), retry, adr_ratio)
}

pub fn reconcile_packet(symbol: &str, a: &Value, b: &Value, differences: &[Value], packet: &Packet, adr_ratio: f64) -> ClaudePacket {
    let mut blocks = vec![call_block("reconcile", packet.cutoff_at, Some(symbol), None), block("stock_analysis", &strip_price_targets(&packet.stock_analysis)),
        block("estimate_a", &forecast_rows(a, false)), block("estimate_b", &forecast_rows(b, false)), block("differences", &Value::Array(differences_rows(differences)))];
    blocks.extend(evidence_blocks(packet));
    finish(blocks, format!("Research {symbol} as of the cutoff and submit."), None, adr_ratio)
}

pub fn discovery_packet(excluded: &[String], slots: i64, at: i64, retry: Option<&str>) -> ClaudePacket {
    let count = slots.min(5);
    let blocks = vec![call_block("discovery", at, None, None), block("excluded", &Value::Array(excluded.iter().map(Value::from).collect())), block("slots", &count.into())];
    finish(blocks, format!("Screen for up to {count} companies, excluding the list above, and submit."), retry, 1.0)
}

fn hash(kind: &str, packet: &ClaudePacket) -> String {
    crate::crypto::sha256_hex(format!("{}\n{}", system_prompt(kind, budget_for(kind)), packet.text).as_bytes())[..12].to_string()
}

/// The prompt hash of each call kind, from fixed inputs (so a hash covers the instructions, not the data).
pub fn prompt_hash(kind: &str) -> String {
    static H: OnceLock<Vec<(String, String)>> = OnceLock::new();
    let all = H.get_or_init(|| {
        use super::prompts::*;
        let packet = canonical_packet();
        let standing = obj! {"id" => "ANNUAL_FILING", "title" => "Annual filing", "url" => "https://example.com/annual-filing", "publishedAt" => CANONICAL_DAY, "kind" => "filing"};
        let report = report_packet("XXXX", None, 0, &PromptCtx { retry_reason: Some("RETRY"), since_review: Some(Value::Null), watches: Some(vec![]), open_allowances: None, ..Default::default() });
        let routine = routine_packet("XXXX", &canonical_forecast(), &packet, Some(&canonical_since()), &canonical_open_deltas(), Some("RETRY"), &[standing.clone()], 1.0);
        let fresh = fresh_packet("XXXX", &packet, Some("RETRY"), 1.0);
        let mut item = standing.clone();
        for (k, v) in [("publisher", Value::from("example.com")), ("publishedPrecision", "day".into()), ("origin", "model".into()), ("firstSeenRun", "RUN".into()), ("firstSeenAt", CANONICAL_DAY.into()), ("agencies", Value::Array(vec![]))] { item.set(k, v); }
        let mut reconcile_evidence = packet.clone();
        reconcile_evidence.items.push(item);
        let reconcile = reconcile_packet("XXXX", &canonical_forecast(), &canonical_reconcile_b(), &[obj! {"row" => "revenueGrowthPct", "year" => 1971, "case" => "bull"}], &reconcile_evidence, 1.0);
        let discovery = discovery_packet(&["XXXX".to_string()], 5, 0, Some("RETRY"));
        vec![("report".into(), hash("report", &report)), ("routine".into(), hash("routine", &routine)), ("fresh".into(), hash("fresh", &fresh)),
            ("reconcile".into(), hash("reconcile", &reconcile)), ("discovery".into(), hash("discovery", &discovery))]
    });
    all.iter().find(|(k, _)| k == kind).map(|(_, h)| h.clone()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_hashes_match_the_original() {
        assert_eq!(prompt_hash("report"), "4ed1d1383312");
        assert_eq!(prompt_hash("routine"), "176970c14dfa");
        assert_eq!(prompt_hash("fresh"), "61a8383a9e74");
        assert_eq!(prompt_hash("reconcile"), "1160b68f1978");
        assert_eq!(prompt_hash("discovery"), "3a0e06dafd4d");
    }

    #[test]
    fn packet_urls_trim_prose_punctuation() {
        assert_eq!(packet_urls("See https://example.com/a), and \"https://example.com/b.\" or (https://x.org/p(1))."),
            vec!["https://example.com/a".to_string(), "https://example.com/b.".to_string(), "https://x.org/p(1)".to_string()]);
    }
}
