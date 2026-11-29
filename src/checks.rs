//! The confidentiality check: no protected term may appear in the repository's files.
//!
//! `checks/confidential-terms.txt` lists the terms as SHA-256 hashes, so the public file does not name what it
//! protects. A term is compared as its words: the runs of ASCII letters and digits, joined by one space, so
//! "Bank of Zork", "bank-of-zork" and "BANK OF ZORK" are the same term and a term only matches whole
//! words ("acme" is not found in "acmes"). Each line: `<sha256 of the words> <word count> <i|c>`, where `i`
//! compares lowercased words and `c` compares them as written (tickers, whose lowercase is ordinary text).
//! Dotted IPv4 addresses are refused too, other than loopback, `0.0.0.0` and the documentation ranges
//! (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, RFC 5737) that examples and tests use.
//!
//! A hash only hides a term that is hard to guess: a ticker, a card's last four digits, an amount or a bank's
//! name can be found by hashing every candidate. Keep such terms out of the public file, in a private list
//! outside the repository that the check reads as well: `CONFIDENTIAL_TERMS_FILE`, else
//! `~/.config/ledger/confidential-terms.txt` when it exists; one term per line, plain text, `#` for comments,
//! `case:TERM` for a term compared as written.
//!
//! `cargo test --release confidential` runs it on every file Git tracks or would add (`git ls-files`).
//! `ledger confidential-hash [--case] "term"` prints the line that adds a term.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};

use crate::crypto::sha256_hex;

/// The terms file, relative to the repository root.
pub const TERMS_FILE: &str = "checks/confidential-terms.txt";
/// Files left out of the scan: the license names its copyright holder.
pub const EXEMPT: &[&str] = &["LICENSE"];

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Term {
    pub hash: String,
    pub words: usize,
    pub case_sensitive: bool,
}

/// A text's words: maximal runs of ASCII letters and digits, each with its byte offset.
fn words(text: &str) -> Vec<(usize, &str)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphanumeric() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() { i += 1; }
            out.push((start, &text[start..i]));
        } else {
            i += 1;
        }
    }
    out
}

/// A term's words joined by one space, lowercased unless the term is case-sensitive.
pub fn normalize(term: &str, case_sensitive: bool) -> String {
    let joined = words(term).into_iter().map(|(_, w)| w).collect::<Vec<_>>().join(" ");
    if case_sensitive { joined } else { joined.to_ascii_lowercase() }
}

/// The line that adds a term to the terms file.
pub fn term_line(term: &str, case_sensitive: bool) -> Result<String, String> {
    let n = normalize(term, case_sensitive);
    if n.is_empty() { return Err("a term needs at least one letter or digit".into()); }
    Ok(format!("{} {} {}", sha256_hex(n.as_bytes()), n.split(' ').count(), if case_sensitive { "c" } else { "i" }))
}

pub fn parse_terms(text: &str) -> Result<Vec<Term>, String> {
    let mut out = Vec::new();
    for (n, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let bad = || format!("{TERMS_FILE} line {}: expected `<sha256> <word count> <i|c>`", n + 1);
        let [hash, count, kind] = parts[..] else { return Err(bad()) };
        let words: usize = count.parse().map_err(|_| bad())?;
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) || words == 0 || !matches!(kind, "i" | "c") { return Err(bad()); }
        out.push(Term { hash: hash.to_ascii_lowercase(), words, case_sensitive: kind == "c" });
    }
    Ok(out)
}

/// Where protected terms or addresses appear in a text: (line, what), without naming the term.
pub fn findings(text: &str, terms: &[Term]) -> Vec<(usize, String)> {
    let list = words(text);
    let mut wanted: HashSet<(&str, usize, bool)> = HashSet::new();
    for t in terms { wanted.insert((t.hash.as_str(), t.words, t.case_sensitive)); }
    let shapes: BTreeSet<(usize, bool)> = terms.iter().map(|t| (t.words, t.case_sensitive)).collect();
    let line_of = |offset: usize| text.as_bytes()[..offset].iter().filter(|&&b| b == b'\n').count() + 1;
    let mut found = BTreeSet::new();
    for &(count, case_sensitive) in &shapes {
        if list.len() < count { continue; }
        for i in 0..=list.len() - count {
            let mut joined = list[i..i + count].iter().map(|(_, w)| *w).collect::<Vec<_>>().join(" ");
            if !case_sensitive { joined.make_ascii_lowercase(); }
            let hash = sha256_hex(joined.as_bytes());
            if wanted.contains(&(hash.as_str(), count, case_sensitive)) {
                found.insert((line_of(list[i].0), format!("protected term (sha256 {}…)", &hash[..12])));
            }
        }
    }
    let mut out: Vec<(usize, String)> = found.into_iter().collect();
    out.extend(ipv4(text).into_iter().map(|(offset, a)| (line_of(offset), format!("IPv4 address {a}"))));
    out
}

fn octet(s: &str) -> bool { !s.is_empty() && s.len() <= 3 && s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<u16>().is_ok_and(|n| n <= 255) && (s == "0" || !s.starts_with('0')) }

/// Dotted IPv4 addresses standing on their own (not inside a longer run of digits and dots), other than
/// loopback, the unspecified address and the documentation ranges.
fn ipv4(text: &str) -> Vec<(usize, String)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'.')) {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') { i += 1; }
            let run = text[start..i].trim_end_matches('.');
            let after_alnum = i < bytes.len() && bytes[i].is_ascii_alphanumeric();
            let parts: Vec<&str> = run.split('.').collect();
            if !after_alnum && parts.len() == 4 && parts.iter().all(|p| octet(p)) && !run.starts_with("127.") && run != "0.0.0.0"
                && !["192.0.2.", "198.51.100.", "203.0.113."].iter().any(|p| run.starts_with(p)) {
                out.push((start, run.to_string()));
            }
        } else {
            i += 1;
        }
    }
    out
}

/// The files to scan: what Git tracks or would add (`git ls-files --cached --others --exclude-standard`).
pub fn repository_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    let out = std::process::Command::new("git").args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).current_dir(root).output()
        .map_err(|e| format!("git ls-files: {e}"))?;
    if !out.status.success() { return Err(format!("git ls-files: {}", String::from_utf8_lossy(&out.stderr))); }
    Ok(out.stdout.split(|&b| b == 0).filter(|p| !p.is_empty()).map(|p| root.join(String::from_utf8_lossy(p).as_ref())).collect())
}

/// The private list's terms (plain text, one per line; `case:TERM` compared as written).
pub fn parse_private(text: &str) -> Result<Vec<Term>, String> {
    let mut out = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        let (term, case_sensitive) = match line.strip_prefix("case:") { Some(t) => (t.trim(), true), None => (line, false) };
        out.extend(parse_terms(&term_line(term, case_sensitive)?)?);
    }
    Ok(out)
}

/// The private list's path: `CONFIDENTIAL_TERMS_FILE`, else `~/.config/ledger/confidential-terms.txt`.
pub fn private_terms_path() -> PathBuf {
    std::env::var_os("CONFIDENTIAL_TERMS_FILE").map(PathBuf::from).unwrap_or_else(|| crate::util::home().join(".config/ledger/confidential-terms.txt"))
}

/// The public terms, and the private ones when that list exists (a `CONFIDENTIAL_TERMS_FILE` that can't be read
/// is an error). Returns the terms and how many came from the private list.
pub fn load_terms(root: &Path) -> Result<(Vec<Term>, usize), String> {
    let mut terms = parse_terms(&std::fs::read_to_string(root.join(TERMS_FILE)).map_err(|e| format!("{TERMS_FILE}: {e}"))?)?;
    let path = private_terms_path();
    let private = match std::fs::read_to_string(&path) {
        Ok(text) => parse_private(&text).map_err(|e| format!("{}: {e}", path.display()))?,
        Err(_) if std::env::var_os("CONFIDENTIAL_TERMS_FILE").is_none() => Vec::new(),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    let count = private.len();
    terms.extend(private);
    Ok((terms, count))
}

/// Every finding in the repository's text files (binary files, those with a NUL byte, are skipped).
pub fn scan(root: &Path) -> Result<Vec<String>, String> {
    let (terms, private) = load_terms(root)?;
    eprintln!("confidentiality: {} terms ({private} from the private list)", terms.len());
    let mut out = Vec::new();
    for path in repository_files(root)? {
        let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        if EXEMPT.contains(&rel.as_str()) || rel == TERMS_FILE { continue; }
        let Ok(bytes) = std::fs::read(&path) else { continue }; // listed but deleted in the working tree
        if bytes.contains(&0) { continue; }
        for (line, what) in findings(&String::from_utf8_lossy(&bytes), &terms) { out.push(format!("{rel}:{line}: {what}")); }
    }
    Ok(out)
}

/// `ledger confidential-hash [--case] TERM`.
pub fn hash_main(args: &[String]) -> i32 {
    let case_sensitive = args.iter().any(|a| a == "--case");
    let terms: Vec<&String> = args.iter().filter(|a| *a != "--case").collect();
    if terms.is_empty() { eprintln!("usage: ledger confidential-hash [--case] \"term\" …"); return 2; }
    for t in terms {
        match term_line(t, case_sensitive) {
            Ok(line) => println!("{line}"),
            Err(e) => { eprintln!("{t:?}: {e}"); return 2; }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn term(t: &str, case_sensitive: bool) -> Term {
        let line = term_line(t, case_sensitive).unwrap();
        parse_terms(&line).unwrap().remove(0)
    }

    #[test]
    fn terms_match_whole_words_and_phrases_in_any_case_or_spacing() {
        let list = [term("Acme Holdings", false), term("zork", false)];
        assert_eq!(findings("see ACME-holdings\nhere", &list).len(), 1);
        assert_eq!(findings("x\nacme   holdings", &list)[0].0, 2);
        assert!(findings("acmeholdings and acme or holdings", &list).is_empty());
        assert_eq!(findings("Zork.", &list).len(), 1);
        assert!(findings("zorks bizork", &list).is_empty());
    }

    #[test]
    fn case_sensitive_terms_match_only_as_written() {
        let list = [term("QQQX", true)];
        assert_eq!(findings("buy QQQX now", &list).len(), 1);
        assert!(findings("qqqx Qqqx", &list).is_empty());
    }

    #[test]
    fn addresses_are_found_but_versions_and_loopback_are_not() {
        // Built here so this file holds no address of its own.
        let lan = ["192", "168", "4", "20"].join(".");
        assert_eq!(findings(&format!("host {lan} here"), &[])[0].1, format!("IPv4 address {lan}"));
        assert_eq!(findings(&format!("{}:4790", ["100", "64", "0", "7"].join(".")), &[]).len(), 1);
        assert!(findings("127.0.0.1 0.0.0.0 1.2.3.4.5 v1.2.3 0.25.0.1x 3.14159 300.1.1.1 192.0.2.5 203.0.113.9", &[]).is_empty());
    }

    #[test]
    fn the_private_list_is_plain_text() {
        let list = parse_private("# mine\nBank of Zork\ncase:QQQX\n").unwrap();
        assert_eq!(findings("bank of zork and QQQX", &list).len(), 2);
        assert!(findings("qqqx", &list).is_empty());
    }

    #[test]
    fn the_terms_file_is_read_strictly() {
        assert!(parse_terms("# comment\n\n").unwrap().is_empty());
        assert!(parse_terms("abc 1 i").is_err());
        assert!(parse_terms(&format!("{} 1 x", "a".repeat(64))).is_err());
        assert_eq!(term_line("Bank-of  zork", false).unwrap(), term_line("bank of Zork", false).unwrap());
        assert!(term_line("•••", false).is_err());
    }

    /// The release check: nothing protected is in the repository.
    #[test]
    fn no_confidential_terms_in_the_repository() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let found = scan(root).unwrap();
        assert!(found.is_empty(), "protected content in the repository:\n{}", found.join("\n"));
    }
}
