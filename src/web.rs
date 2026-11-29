//! The web app: the files built into this program (or a folder, with `LEDGER_WEB`), any path without a file
//! extension answered with the page (it routes in the browser). Files are revalidated by version (ETag), and
//! the offline worker (`/sw.js`) keeps a copy of every file for the version it was installed with.

use std::path::Path;

use crate::http::{percent_decode, Request, Response};
use crate::json::Value;

mod assets { include!(concat!(env!("OUT_DIR"), "/web_assets.rs")); }

pub use assets::VERSION;

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "webmanifest" => "application/manifest+json",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn embedded(path: &str) -> Option<&'static [u8]> {
    assets::FILES.iter().find(|(p, _)| *p == path).map(|(_, b)| *b)
}

/// Every file of the app with the version, for the offline worker to keep.
fn manifest() -> Vec<u8> {
    let files: Vec<Value> = assets::FILES.iter().map(|(p, _)| *p).filter(|p| *p != "/index.html" && *p != "/sw.js").map(Value::from).collect();
    crate::obj! {"version" => VERSION, "files" => Value::Array(files)}.to_json().into_bytes()
}

fn normalize(path: &str) -> Option<String> {
    let decoded = percent_decode(path)?;
    let mut parts: Vec<&str> = Vec::new();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => {}
            ".." => { parts.pop(); }
            s => parts.push(s),
        }
    }
    Some(format!("/{}", parts.join("/")))
}

pub fn serve(root: Option<&Path>, raw_path: &str, req: &Request) -> Response {
    let Some(path) = normalize(raw_path) else { return Response::error(400, "bad path") };
    let has_ext = path.rsplit('/').next().is_some_and(|last| last.contains('.') && !last.ends_with('.'));
    if path == "/asset-manifest.json" {
        return Response { status: 200, headers: vec![("Content-Type".into(), content_type(&path).into()), ("Cache-Control".into(), "no-cache".into())], body: manifest() };
    }
    let file = if has_ext { path.clone() } else { "/index.html".to_string() };
    let body: Option<Vec<u8>> = match root {
        Some(dir) => std::fs::read(dir.join(file.trim_start_matches('/'))).ok(),
        None => embedded(&file).map(<[u8]>::to_vec),
    };
    let Some(mut body) = body else {
        return Response::error(404, if has_ext { "not found" } else { "The web app has not been built. Run `cargo build --release`." });
    };
    if file == "/sw.js" {
        body = String::from_utf8_lossy(&body).replace("__LEDGER_VERSION__", VERSION).into_bytes();
    }
    let etag = format!("\"{VERSION}\"");
    let mut headers = vec![
        ("Content-Type".to_string(), content_type(&file).to_string()),
        ("Cache-Control".to_string(), "no-cache".to_string()),
        ("ETag".to_string(), etag.clone()),
        ("X-Content-Type-Options".to_string(), "nosniff".to_string()),
    ];
    if file == "/sw.js" { headers.push(("Service-Worker-Allowed".into(), "/".into())); }
    if root.is_none() && req.header("if-none-match").is_some_and(|t| t.split(',').any(|x| x.trim() == etag)) {
        return Response { status: 304, headers, body: Vec::new() };
    }
    Response { status: 200, headers, body }
}
