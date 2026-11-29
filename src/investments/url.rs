//! The parts of the WHATWG URL parser the research code relies on (`new URL(text)`, `URL.parse`, `href`,
//! `hostname`, `pathname`, `protocol`): absolute URLs only, with the same normalization for the URLs research
//! cites (lower-case scheme and host, default ports dropped, dot segments resolved, unsafe characters escaped).

#[derive(Debug, Clone, PartialEq)]
pub struct Url {
    pub scheme: String,
    pub username: String,
    pub password: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub path: String,
    pub query: Option<String>,
    pub fragment: Option<String>,
}

fn special_port(scheme: &str) -> Option<Option<u16>> {
    match scheme {
        "http" | "ws" => Some(Some(80)),
        "https" | "wss" => Some(Some(443)),
        "ftp" => Some(Some(21)),
        "file" => Some(None),
        _ => None,
    }
}

fn encode(out: &mut String, s: &str, set: impl Fn(char) -> bool) {
    for c in s.chars() {
        if (c as u32) < 0x20 || (c as u32) >= 0x7f || set(c) {
            let mut buf = [0u8; 4];
            for b in c.encode_utf8(&mut buf).bytes() { out.push_str(&format!("%{b:02X}")); }
        } else { out.push(c); }
    }
}

fn path_set(c: char) -> bool { matches!(c, ' ' | '"' | '#' | '<' | '>' | '?' | '`' | '{' | '}') }
fn userinfo_set(c: char) -> bool { path_set(c) || matches!(c, '/' | ':' | ';' | '=' | '@' | '[' | '\\' | ']' | '^' | '|') }
fn fragment_set(c: char) -> bool { matches!(c, ' ' | '"' | '<' | '>' | '`') }

impl Url {
    pub fn special(&self) -> bool { special_port(&self.scheme).is_some() }

    /// `URL.parse(text)`: `None` where `new URL(text)` throws.
    pub fn parse(input: &str) -> Option<Url> {
        let trimmed = input.trim_matches(|c: char| (c as u32) <= 0x20);
        let text: String = trimmed.chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
        let colon = text.find(':')?;
        let scheme = &text[..colon];
        let mut chars = scheme.chars();
        if !chars.next().is_some_and(|c| c.is_ascii_alphabetic()) || !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) { return None; }
        let scheme = scheme.to_ascii_lowercase();
        let special = special_port(&scheme).is_some();
        let mut rest = text[colon + 1..].to_string();
        if special { rest = rest.replace('\\', "/"); }
        let (rest, fragment) = match rest.find('#') { Some(i) => (rest[..i].to_string(), Some(rest[i + 1..].to_string())), None => (rest, None) };
        let (rest, query) = match rest.find('?') { Some(i) => (rest[..i].to_string(), Some(rest[i + 1..].to_string())), None => (rest, None) };
        let mut url = Url { scheme: scheme.clone(), username: String::new(), password: String::new(), host: None, port: None, path: String::new(), query: None, fragment: None };
        let after_slashes = if special { Some(rest.trim_start_matches('/')) } else { rest.strip_prefix("//") };
        let path_part: String;
        match after_slashes {
            Some(authority_and_path) if special || rest.starts_with("//") => {
                let end = authority_and_path.find('/').unwrap_or(authority_and_path.len());
                let authority = &authority_and_path[..end];
                path_part = authority_and_path[end..].to_string();
                let (userinfo, hostport) = match authority.rfind('@') { Some(i) => (Some(&authority[..i]), &authority[i + 1..]), None => (None, authority) };
                if let Some(info) = userinfo {
                    let (user, pass) = match info.find(':') { Some(i) => (&info[..i], &info[i + 1..]), None => (info, "") };
                    encode(&mut url.username, user, userinfo_set);
                    encode(&mut url.password, pass, userinfo_set);
                }
                let (host, port) = if hostport.starts_with('[') {
                    let close = hostport.find(']')?;
                    (&hostport[..=close], hostport[close + 1..].strip_prefix(':'))
                } else {
                    match hostport.rfind(':') { Some(i) => (&hostport[..i], Some(&hostport[i + 1..])), None => (hostport, None) }
                };
                if host.is_empty() { if special && scheme != "file" { return None; } }
                let host = crate::http::percent_decode(host).unwrap_or_else(|| host.to_string()).to_lowercase();
                if host.chars().any(|c| matches!(c, ' ' | '#' | '%' | '/' | ':' | '<' | '>' | '?' | '@' | '\\' | '^' | '|') && !host.starts_with('[')) || host.chars().any(|c| (c as u32) < 0x21) { return None; }
                if let Some(p) = port.filter(|p| !p.is_empty()) {
                    if !p.chars().all(|c| c.is_ascii_digit()) { return None; }
                    let n: u32 = p.trim_start_matches('0').parse().unwrap_or(0);
                    if n > 65535 { return None; }
                    if special_port(&scheme) != Some(Some(n as u16)) { url.port = Some(n as u16); }
                }
                url.host = Some(normalize_ipv4(&host).unwrap_or(host));
            }
            _ => { path_part = rest.clone(); }
        }
        if url.host.is_some() || special {
            let mut segments: Vec<String> = Vec::new();
            let raw: Vec<&str> = path_part.split('/').skip(if path_part.starts_with('/') { 1 } else { 0 }).collect();
            let count = raw.len();
            for (i, seg) in raw.iter().enumerate() {
                let lower = seg.to_ascii_lowercase();
                let dot = lower == "." || lower == "%2e";
                let dotdot = matches!(lower.as_str(), ".." | ".%2e" | "%2e." | "%2e%2e");
                if dotdot { segments.pop(); if i == count - 1 { segments.push(String::new()); } }
                else if dot { if i == count - 1 { segments.push(String::new()); } }
                else { let mut s = String::new(); encode(&mut s, seg, path_set); segments.push(s); }
            }
            url.path = format!("/{}", segments.join("/"));
        } else {
            encode(&mut url.path, &path_part, |c| matches!(c, ' ' if false));
        }
        if let Some(q) = query {
            let mut s = String::new();
            encode(&mut s, &q, |c| matches!(c, ' ' | '"' | '#' | '<' | '>') || (special && c == '\''));
            url.query = Some(s);
        }
        if let Some(f) = fragment { let mut s = String::new(); encode(&mut s, &f, fragment_set); url.fragment = Some(s); }
        Some(url)
    }

    pub fn protocol(&self) -> String { format!("{}:", self.scheme) }
    pub fn hostname(&self) -> &str { self.host.as_deref().unwrap_or("") }
    pub fn pathname(&self) -> &str { &self.path }

    pub fn href(&self) -> String {
        let mut s = format!("{}:", self.scheme);
        if let Some(host) = &self.host {
            s.push_str("//");
            if !self.username.is_empty() || !self.password.is_empty() {
                s.push_str(&self.username);
                if !self.password.is_empty() { s.push(':'); s.push_str(&self.password); }
                s.push('@');
            }
            s.push_str(host);
            if let Some(p) = self.port { s.push_str(&format!(":{p}")); }
        }
        s.push_str(&self.path);
        if let Some(q) = &self.query { s.push('?'); s.push_str(q); }
        if let Some(f) = &self.fragment { s.push('#'); s.push_str(f); }
        s
    }
}

/// A host written as an IPv4 number in decimal parts reads as that address.
fn normalize_ipv4(host: &str) -> Option<String> {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 || !parts.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.chars().all(|c| c.is_ascii_digit())) { return None; }
    let nums: Vec<u32> = parts.iter().map(|p| p.parse().unwrap_or(999)).collect();
    if nums.iter().any(|n| *n > 255) { return None; }
    Some(nums.iter().map(u32::to_string).collect::<Vec<_>>().join("."))
}

#[cfg(test)]
mod tests {
    use super::Url;

    #[test]
    fn normalizes_like_the_browser() {
        let href = |s: &str| Url::parse(s).map(|u| u.href());
        assert_eq!(href("HTTPS://WWW.Example.com:443/a/./b/../c d?x=1 2#frag ment").as_deref(), Some("https://www.example.com/a/c%20d?x=1%202#frag%20ment"));
        assert_eq!(href("https://example.com").as_deref(), Some("https://example.com/"));
        assert_eq!(href("https://example.com:8443/x").as_deref(), Some("https://example.com:8443/x"));
        assert_eq!(href("https://user:pw@example.com/").as_deref(), Some("https://user:pw@example.com/"));
        assert_eq!(href("mailto:someone@example.com").as_deref(), Some("mailto:someone@example.com"));
        assert_eq!(href("example.com/page"), None);
        assert_eq!(href("https://exa mple.com/"), None);
        assert_eq!(Url::parse("https://www.federalregister.gov/d/2026-01234").unwrap().pathname(), "/d/2026-01234");
    }
}
