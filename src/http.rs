//! A small HTTP/1.1 server on `std::net`: one thread per connection, keep-alive, bodies by length or chunks.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use crate::json::Value;

pub const MAX_BODY: usize = 26 * 1024 * 1024;

pub struct Request {
    pub method: String,
    /// The path without the query, still percent-encoded.
    pub path: String,
    pub query: Vec<(String, String)>,
    /// Header names in lower case, in the order sent.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub remote: SocketAddr,
    /// The body was larger than the limit (and was not kept).
    pub too_large: bool,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
    pub fn param(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
    pub fn has_param(&self, name: &str) -> bool { self.query.iter().any(|(k, _)| k == name) }
    pub fn search(&self) -> String {
        if self.query.is_empty() { return String::new(); }
        let parts: Vec<String> = self.query.iter().map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v))).collect();
        format!("?{}", parts.join("&"))
    }
    pub fn is_loopback(&self) -> bool { self.remote.ip().is_loopback() || is_mapped_loopback(&self.remote) }
}

fn is_mapped_loopback(addr: &SocketAddr) -> bool {
    match addr.ip() {
        std::net::IpAddr::V6(v6) => v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback()),
        _ => false,
    }
}

pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn json(status: u16, body: &Value) -> Response {
        Response {
            status,
            headers: vec![("Content-Type".into(), "application/json; charset=utf-8".into()), ("Cache-Control".into(), "no-store".into())],
            body: body.to_json().into_bytes(),
        }
    }
    pub fn error(status: u16, message: &str) -> Response { Response::json(status, &crate::obj! {"error" => message}) }
    pub fn text(status: u16, body: &str, headers: &[(&str, &str)]) -> Response {
        let mut h: Vec<(String, String)> = vec![("Content-Type".into(), "text/plain; charset=utf-8".into())];
        h.extend(headers.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        Response { status, headers: h, body: body.as_bytes().to_vec() }
    }
    pub fn header(mut self, name: &str, value: &str) -> Response { self.headers.push((name.into(), value.into())); self }
}

pub type Handler = Arc<dyn Fn(Request) -> Response + Send + Sync>;

pub fn serve(listener: TcpListener, handler: Handler) {
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let handler = handler.clone();
        std::thread::spawn(move || { let _ = connection(stream, handler); });
    }
}

fn connection(stream: TcpStream, handler: Handler) -> std::io::Result<()> {
    let remote = stream.peer_addr()?;
    stream.set_read_timeout(Some(Duration::from_secs(75)))?;
    stream.set_nodelay(true).ok();
    let mut writer = stream.try_clone()?;
    let mut reader = BufReader::with_capacity(64 * 1024, stream);
    loop {
        let Some(req) = read_request(&mut reader, remote)? else { return Ok(()) };
        let close = req.header("connection").is_some_and(|c| c.eq_ignore_ascii_case("close"));
        let head = req.method == "HEAD";
        let res = handler(req);
        write_response(&mut writer, res, head, close)?;
        if close { return Ok(()); }
    }
}

fn read_line(reader: &mut BufReader<TcpStream>, line: &mut String) -> std::io::Result<usize> {
    line.clear();
    let mut buf = Vec::new();
    let n = reader.by_ref().take(16 * 1024).read_until(b'\n', &mut buf)?;
    *line = String::from_utf8_lossy(&buf).into_owned();
    Ok(n)
}

fn read_request(reader: &mut BufReader<TcpStream>, remote: SocketAddr) -> std::io::Result<Option<Request>> {
    let mut line = String::new();
    // Skip stray blank lines between requests.
    loop {
        if read_line(reader, &mut line)? == 0 { return Ok(None); }
        if !line.trim().is_empty() { break; }
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("/").to_string();
    let mut headers = Vec::new();
    loop {
        if read_line(reader, &mut line)? == 0 { return Ok(None); }
        let l = line.trim_end_matches(['\r', '\n']);
        if l.is_empty() { break; }
        if let Some((k, v)) = l.split_once(':') { headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string())); }
        if headers.len() > 200 { return Ok(None); }
    }
    let get = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
    let mut body = Vec::new();
    let mut too_large = false;
    if get("transfer-encoding").is_some_and(|t| t.to_ascii_lowercase().contains("chunked")) {
        loop {
            read_line(reader, &mut line)?;
            let size = usize::from_str_radix(line.trim().split(';').next().unwrap_or("0"), 16).unwrap_or(0);
            if size == 0 { read_line(reader, &mut line)?; break; }
            if body.len() + size > MAX_BODY { too_large = true; }
            let mut chunk = vec![0u8; size];
            reader.read_exact(&mut chunk)?;
            if !too_large { body.extend_from_slice(&chunk); }
            read_line(reader, &mut line)?;
        }
        if too_large { body.clear(); }
    } else if let Some(len) = get("content-length").and_then(|v| v.parse::<usize>().ok()) {
        if len > MAX_BODY {
            too_large = true;
            std::io::copy(&mut reader.by_ref().take(len as u64), &mut std::io::sink())?;
        } else {
            body = vec![0u8; len];
            reader.read_exact(&mut body)?;
        }
    }
    let (path, query) = match target.split_once('?') { Some((p, q)) => (p.to_string(), parse_query(q)), None => (target, Vec::new()) };
    Ok(Some(Request { method, path, query, headers, body, remote, too_large }))
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK", 202 => "Accepted", 204 => "No Content", 304 => "Not Modified", 400 => "Bad Request", 401 => "Unauthorized",
        403 => "Forbidden", 404 => "Not Found", 405 => "Method Not Allowed", 409 => "Conflict", 413 => "Payload Too Large",
        415 => "Unsupported Media Type", 422 => "Unprocessable Entity", 429 => "Too Many Requests", 500 => "Internal Server Error",
        502 => "Bad Gateway", 503 => "Service Unavailable", _ => "",
    }
}

fn write_response(w: &mut TcpStream, res: Response, head: bool, close: bool) -> std::io::Result<()> {
    let mut out = format!("HTTP/1.1 {} {}\r\n", res.status, reason(res.status));
    for (k, v) in &res.headers { out.push_str(&format!("{k}: {v}\r\n")); }
    out.push_str(&format!("Content-Length: {}\r\n", res.body.len()));
    if close { out.push_str("Connection: close\r\n"); } else { out.push_str("Connection: keep-alive\r\nKeep-Alive: timeout=75\r\n"); }
    out.push_str("\r\n");
    w.write_all(out.as_bytes())?;
    if !head && res.status != 304 && res.status != 204 { w.write_all(&res.body)?; }
    w.flush()
}

// ---------------------------------------------------------------------------------------------------------
// URLs

/// `URLSearchParams` parsing: `+` is a space, percent escapes are UTF-8.
pub fn parse_query(q: &str) -> Vec<(String, String)> {
    q.split('&').filter(|s| !s.is_empty()).map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (decode_form(k), decode_form(v))
    }).collect()
}

fn decode_form(s: &str) -> String { percent_decode(&s.replace('+', " ")).unwrap_or_else(|| s.to_string()) }

/// `decodeURIComponent`: None when the escapes are not valid UTF-8 (where JavaScript throws).
pub fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `encodeURIComponent`.
pub fn encode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { out.push(b as char) } else { out.push_str(&format!("%{b:02X}")) }
    }
    out
}

/// `application/x-www-form-urlencoded` body for outgoing requests.
pub fn form_encode(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v))).collect::<Vec<_>>().join("&")
}
