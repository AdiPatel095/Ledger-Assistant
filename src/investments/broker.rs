//! Robinhood's agent endpoint: OAuth 2.1 with PKCE and dynamic client registration, and the Model Context
//! Protocol over Streamable HTTP (JSON-RPC posts whose answers come as JSON or server-sent events). HTTPS goes
//! through `curl`. Tokens stay in an encrypted vault and never reach the phone, the research model or logs.
//! Reads are an allowlist; an order is placed only through `place` with arguments built by `order_arguments`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::js::{iso, number};
use super::model::{oauth_redirect, symbol_ok, InvestmentError, R, MCP_URL};
use crate::http::{encode_component, form_encode, parse_query};
use crate::json::{self, Map, Value};
use crate::{obj, util};

const RESOURCE_METADATA: &str = "https://agent.robinhood.com/.well-known/oauth-protected-resource";

/// The encrypted vault: base64(iv ‖ tag ‖ AES-256-GCM(JSON)), key in `<file>.key` (32 raw bytes).
pub struct Vault { file: PathBuf, key: [u8; 32], value: Mutex<Map> }

impl Vault {
    pub fn open(file: &Path) -> Vault {
        if let Some(dir) = file.parent() { std::fs::create_dir_all(dir).ok(); }
        let key_file = PathBuf::from(format!("{}.key", file.display()));
        if !key_file.exists() { let _ = util::write_private(&key_file, &util::random_bytes(32)); }
        let key: [u8; 32] = std::fs::read(&key_file).ok().and_then(|b| b.try_into().ok()).unwrap_or([0u8; 32]);
        let value = std::fs::read_to_string(file).ok().and_then(|text| crate::crypto::open(&key, &text))
            .and_then(|b| json::parse(&String::from_utf8_lossy(&b)).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
        Vault { file: file.to_path_buf(), key, value: Mutex::new(value) }
    }
    pub fn get(&self, key: &str) -> Option<Value> { self.value.lock().unwrap().get(key).cloned().filter(|v| !v.is_null()) }
    pub fn set(&self, key: &str, value: Option<Value>) {
        let mut v = self.value.lock().unwrap();
        match value { Some(x) => v.insert(key, x), None => { v.remove(key); } }
        let sealed = crate::crypto::seal(&self.key, Value::Object(v.clone()).to_json().as_bytes());
        let tmp = PathBuf::from(format!("{}.{}.tmp", self.file.display(), util::uuid()));
        if util::write_private(&tmp, sealed.as_bytes()).is_ok() { let _ = std::fs::rename(&tmp, &self.file); }
    }
}

/// An HTTP exchange over curl: (status, headers lower-cased, body).
pub type Http = std::sync::Arc<dyn Fn(&str, &str, &[(String, String)], Option<&[u8]>) -> Result<(u16, Vec<(String, String)>, Vec<u8>), String> + Send + Sync>;

pub fn curl_http() -> Http {
    std::sync::Arc::new(|method: &str, url: &str, headers: &[(String, String)], body: Option<&[u8]>| {
        let head_file = std::env::temp_dir().join(format!("ledger-h-{}", util::uuid()));
        let mut args: Vec<String> = vec!["-sS".into(), "--max-time".into(), "30".into(), "-X".into(), method.into(), "-D".into(), head_file.display().to_string(), "-o".into(), "-".into()];
        for (k, v) in headers { args.push("-H".into()); args.push(format!("{k}: {v}")); }
        if body.is_some() { args.push("--data-binary".into()); args.push("@-".into()); }
        args.push(url.into());
        let mut child = std::process::Command::new("curl").args(&args).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        {
            use std::io::Write;
            let mut stdin = child.stdin.take().unwrap();
            if let Some(b) = body { let _ = stdin.write_all(b); }
        }
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        let head = std::fs::read_to_string(&head_file).unwrap_or_default();
        let _ = std::fs::remove_file(&head_file);
        // The last response's headers (after any 100 Continue).
        let block = head.split("\r\n\r\n").filter(|b| b.starts_with("HTTP/")).last().unwrap_or("");
        let mut lines = block.lines();
        let status: u16 = lines.next().and_then(|l| l.split_whitespace().nth(1)).and_then(|s| s.parse().ok()).unwrap_or(0);
        if status == 0 { return Err(String::from_utf8_lossy(&out.stderr).trim().to_string()); }
        let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string())).collect();
        Ok((status, headers, out.stdout))
    })
}

#[derive(Clone)]
struct Pending { state: String, verifier: Option<String>, device: String, expires: i64, tokens: Option<Value>, status: String }

pub struct Robinhood {
    vault: Vault,
    http: Http,
    pending: Mutex<HashMap<String, Pending>>,
    connections: Mutex<HashMap<String, Pending>>,
}

fn json_body(bytes: &[u8]) -> Value { json::parse(&String::from_utf8_lossy(bytes)).unwrap_or(Value::Null) }

impl Robinhood {
    pub fn new(vault: Vault, http: Http) -> Robinhood { Robinhood { vault, http, pending: Mutex::new(HashMap::new()), connections: Mutex::new(HashMap::new()) } }

    pub fn connected(&self) -> bool { self.vault.get("tokens").and_then(|t| t.get("access_token").cloned()).is_some_and(|a| a.truthy()) }

    fn client_metadata() -> Value {
        let redirect = oauth_redirect();
        obj! {"client_name" => "Ledger Investments", "redirect_uris" => Value::Array(vec![redirect.into()]), "response_types" => Value::Array(vec!["code".into()]),
            "grant_types" => Value::Array(vec!["authorization_code".into(), "refresh_token".into()]), "token_endpoint_auth_method" => "none", "scope" => "internal"}
    }

    fn get_json(&self, url: &str) -> R<Value> {
        let (status, _, body) = (self.http)("GET", url, &[("Accept".into(), "application/json".into())], None).map_err(|_| InvestmentError::new("Robinhood could not start sign-in.", 502))?;
        if !(200..300).contains(&status) { return Err(InvestmentError::new("Robinhood could not start sign-in.", 502)); }
        Ok(json_body(&body))
    }

    /// The authorization server's endpoints, through the protected resource's metadata.
    fn discover(&self) -> R<Value> {
        let resource = self.get_json(RESOURCE_METADATA)?;
        if let Some(r) = resource.get("resource").and_then(Value::as_str) {
            if r != MCP_URL { return Err(InvestmentError::new("Unexpected Robinhood OAuth resource.", 502)); }
        }
        let server = resource.get("authorization_servers").and_then(|a| a.at(0)).and_then(Value::as_str).map(str::to_string)
            .unwrap_or_else(|| "https://agent.robinhood.com".into());
        let (origin, path) = match server.find("://").and_then(|i| server[i + 3..].find('/').map(|j| i + 3 + j)) { Some(k) => (server[..k].to_string(), server[k..].trim_end_matches('/').to_string()), None => (server.clone(), String::new()) };
        for url in [format!("{origin}/.well-known/oauth-authorization-server{path}"), format!("{origin}/.well-known/openid-configuration{path}"), format!("{origin}{path}/.well-known/openid-configuration")] {
            if let Ok(meta) = self.get_json(&url) { if meta.get("token_endpoint").is_some() { return Ok(meta); } }
        }
        Err(InvestmentError::new("Robinhood could not start sign-in.", 502))
    }

    fn client(&self, meta: &Value) -> R<Value> {
        let redirect = oauth_redirect();
        if let Some(saved) = self.vault.get("client").filter(|c| c.get("redirect_uris").and_then(Value::as_array).is_some_and(|r| r.iter().any(|u| u.as_str() == Some(redirect.as_str())))) {
            return Ok(saved);
        }
        let endpoint = meta.get("registration_endpoint").and_then(Value::as_str).ok_or_else(|| InvestmentError::new("Robinhood could not start sign-in.", 502))?;
        let (status, _, body) = (self.http)("POST", endpoint, &[("Content-Type".into(), "application/json".into())], Some(Self::client_metadata().to_json().as_bytes()))
            .map_err(|_| InvestmentError::new("Robinhood could not start sign-in.", 502))?;
        if !(200..300).contains(&status) { return Err(InvestmentError::new("Robinhood could not start sign-in.", 502)); }
        let info = json_body(&body);
        self.vault.set("client", Some(info.clone()));
        Ok(info)
    }

    fn token(&self, meta: &Value, form: &[(&str, &str)]) -> R<Value> {
        let endpoint = meta.get("token_endpoint").and_then(Value::as_str).ok_or_else(|| InvestmentError::new("Robinhood sign-in did not finish.", 502))?;
        let (status, _, body) = (self.http)("POST", endpoint, &[("Content-Type".into(), "application/x-www-form-urlencoded".into()), ("Accept".into(), "application/json".into())], Some(form_encode(form).as_bytes()))
            .map_err(|_| InvestmentError::new("Robinhood sign-in did not finish.", 502))?;
        let out = json_body(&body);
        if !(200..300).contains(&status) || out.get("access_token").is_none() {
            return Err(InvestmentError { message: out.get("error").and_then(Value::as_str).unwrap_or("token request failed").into(), status: 502, validation: false, kind: Default::default() });
        }
        Ok(out)
    }

    /// Starts a sign-in for a paired device: the Robinhood page to open, and where it returns.
    pub fn begin(&self, device: &str) -> R<Value> {
        if device.is_empty() { return Err(InvestmentError::bad("A paired device is required.")); }
        let now = util::now_ms();
        self.pending.lock().unwrap().retain(|_, f| !(f.expires < now || f.device == device));
        self.connections.lock().unwrap().retain(|_, f| !(f.expires < now || f.device == device));
        if self.pending.lock().unwrap().len() >= 10 { return Err(InvestmentError::new("Too many pending connection attempts.", 429)); }
        let meta = self.discover()?;
        let client = self.client(&meta)?;
        let state = util::base64url(&util::random_bytes(32));
        let verifier = util::base64url(&util::random_bytes(32));
        let challenge = util::base64url(&crate::crypto::sha256(verifier.as_bytes()));
        let auth = meta.get("authorization_endpoint").and_then(Value::as_str).ok_or_else(|| InvestmentError::new("Robinhood could not start sign-in.", 502))?;
        let url = format!("{auth}?{}", form_encode(&[("response_type", "code"), ("client_id", client.str_or("client_id", "")), ("code_challenge", &challenge), ("code_challenge_method", "S256"),
            ("redirect_uri", &oauth_redirect()), ("state", &state), ("scope", "internal"), ("resource", MCP_URL)]));
        if !url.starts_with("https://robinhood.com/") { return Err(InvestmentError::new("Unexpected Robinhood sign-in address.", 502)); }
        let flow = Pending { state: state.clone(), verifier: Some(verifier), device: device.into(), expires: now + 10 * 60_000, tokens: None, status: "pending".into() };
        self.pending.lock().unwrap().insert(state, flow.clone());
        self.connections.lock().unwrap().insert(device.into(), flow.clone());
        Ok(obj! {"url" => url, "callbackURL" => oauth_redirect(), "expiresAt" => iso(flow.expires)})
    }

    pub fn connection_status(&self, device: &str) -> Value {
        match self.connections.lock().unwrap().get(device) {
            Some(f) => obj! {"status" => if f.expires < util::now_ms() { "expired".to_string() } else { f.status.clone() }, "expiresAt" => iso(f.expires)},
            None => obj! {"status" => "idle"},
        }
    }

    pub fn cancel_connection(&self, device: &str) {
        if let Some(f) = self.connections.lock().unwrap().remove(device) { self.pending.lock().unwrap().remove(&f.state); }
    }

    /// Finishes a sign-in from the return address (with the device that started it, or from this computer).
    pub fn complete(&self, callback: &str, device: Option<&str>) -> R<()> {
        let invalid = || InvestmentError::bad("Invalid Robinhood return address.");
        let (base, query) = callback.split_once('?').unwrap_or((callback, ""));
        if !callback.starts_with("http") { return Err(invalid()); }
        let (query, hash) = query.split_once('#').map(|(q, h)| (q, Some(h))).unwrap_or((query, None));
        let params = parse_query(query);
        let all = |k: &str| params.iter().filter(|(n, _)| n == k).count();
        let one = |k: &str| params.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        let state = one("state").unwrap_or_default();
        let flow = self.pending.lock().unwrap().get(&state).cloned();
        let expired = || InvestmentError::bad("Robinhood sign-in expired or belongs to another device. Connect again.");
        let has_user = base.split("://").nth(1).is_some_and(|rest| rest.split('/').next().unwrap_or("").contains('@'));
        let Some(mut flow) = flow else { return Err(expired()) };
        if base != oauth_redirect() || has_user || hash.is_some() || all("state") != 1 || device.is_some_and(|d| d != flow.device) || flow.expires < util::now_ms() { return Err(expired()); }
        self.pending.lock().unwrap().remove(&flow.state);
        self.set_status(&flow.device, "exchanging");
        let result: R<()> = (|| {
            if one("error").is_some() { return Err(InvestmentError::bad("Robinhood did not approve the connection. Start sign-in again.")); }
            if let Some(iss) = one("iss") { if iss != MCP_URL { return Err(InvestmentError::bad("Unexpected sign-in issuer.")); } }
            let code = one("code").filter(|c| !c.is_empty() && c.encode_utf16().count() <= 4096 && all("code") == 1)
                .ok_or_else(|| InvestmentError::bad("Robinhood did not supply a valid authorization code."))?;
            let meta = self.discover().map_err(|_| InvestmentError::new("Robinhood sign-in did not finish.", 502))?;
            let client = self.client(&meta)?;
            let verifier = flow.verifier.clone().ok_or_else(|| InvestmentError::bad("The connection attempt expired. Connect again."))?;
            let tokens = self.token(&meta, &[("grant_type", "authorization_code"), ("code", &code), ("code_verifier", &verifier), ("redirect_uri", &oauth_redirect()),
                ("client_id", client.str_or("client_id", "")), ("resource", MCP_URL)]).map_err(|_| InvestmentError::new("Robinhood sign-in did not finish.", 502))?;
            flow.tokens = Some(tokens.clone());
            let current = self.connections.lock().unwrap().get(&flow.device).cloned();
            if current.as_ref().is_none_or(|c| c.state != flow.state) || flow.expires < util::now_ms() {
                return Err(InvestmentError::bad("This sign-in attempt ended. Connect again."));
            }
            self.vault.set("tokens", Some(tokens));
            Ok(())
        })();
        match &result {
            Ok(()) => self.set_status(&flow.device, "connected"),
            Err(_) => self.set_status(&flow.device, "failed"),
        }
        result.map_err(|e| if e.status == 400 || e.status == 502 { e } else { InvestmentError::new("Robinhood could not finish sign-in. Start a new connection in desktop Chrome.", 502) })
    }

    fn set_status(&self, device: &str, status: &str) {
        if let Some(f) = self.connections.lock().unwrap().get_mut(device) { f.status = status.into(); f.tokens = None; }
    }

    pub fn disconnect(&self) {
        self.pending.lock().unwrap().clear();
        self.connections.lock().unwrap().clear();
        self.vault.set("tokens", None);
    }

    /// New tokens from the refresh token (kept when the answer doesn't carry a new one).
    fn refresh(&self) -> R<()> {
        let reconnect = || InvestmentError::new("Reconnect Robinhood to renew account access.", 409);
        let saved = self.vault.get("tokens").ok_or_else(reconnect)?;
        let refresh = saved.get("refresh_token").and_then(Value::as_str).ok_or_else(reconnect)?.to_string();
        let meta = self.discover().map_err(|_| reconnect())?;
        let client = self.client(&meta)?;
        let mut tokens = self.token(&meta, &[("grant_type", "refresh_token"), ("refresh_token", &refresh), ("client_id", client.str_or("client_id", "")), ("resource", MCP_URL)])
            .map_err(|_| { self.vault.set("tokens", None); reconnect() })?;
        if tokens.get("refresh_token").is_none() { tokens.set("refresh_token", refresh); }
        self.vault.set("tokens", Some(tokens));
        Ok(())
    }

    /// An MCP session: initialize, read the tool catalog, then `work` with reads and (only via `place`) an order.
    pub fn session<T>(&self, work: impl FnOnce(&mut Session) -> R<T>) -> R<T> {
        if !self.connected() { return Err(InvestmentError::new("Connect Robinhood in Investments first.", 409)); }
        let mut s = Session { broker: self, session_id: None, protocol: None, next_id: 0, tools: HashMap::new() };
        let result = (|| {
            let init = s.rpc("initialize", obj! {"protocolVersion" => "2025-06-18", "capabilities" => Value::obj(), "clientInfo" => obj! {"name" => "Ledger", "version" => "1.0.0"}})?;
            s.protocol = init.get("protocolVersion").and_then(Value::as_str).map(str::to_string);
            s.notify("notifications/initialized")?;
            let mut cursors: Vec<String> = Vec::new();
            let mut cursor: Option<String> = None;
            loop {
                let page = s.rpc("tools/list", match &cursor { Some(c) => obj! {"cursor" => c.as_str()}, None => Value::obj() })?;
                for t in page.get("tools").and_then(Value::as_array).cloned().unwrap_or_default() { s.tools.insert(t.str_or("name", "").to_string(), t); }
                cursor = page.get("nextCursor").and_then(Value::as_str).map(str::to_string);
                if let Some(c) = &cursor { if cursors.contains(c) { return Err(InvestmentError::new("Robinhood returned a repeated tool cursor.", 502)); } cursors.push(c.clone()); }
                if s.tools.len() > 500 { return Err(InvestmentError::new("Robinhood tool catalog is too large.", 502)); }
                if cursor.is_none() { break; }
            }
            work(&mut s)
        })();
        result.map_err(|e| if e.status == 0 { InvestmentError::new("Robinhood could not complete the request. Reconnect if access expired.", 502) } else { e })
    }
}

const READ_TOOLS: [&str; 10] = ["get_accounts", "get_portfolio", "get_equity_positions", "get_equity_quotes", "get_equity_fundamentals", "get_equity_historicals",
    "get_crypto_positions", "get_equity_orders", "get_equity_tradability", "review_equity_order"];

pub struct Session<'a> { broker: &'a Robinhood, session_id: Option<String>, protocol: Option<String>, next_id: i64, tools: HashMap<String, Value> }

fn transport() -> InvestmentError { InvestmentError { message: String::new(), status: 0, validation: false, kind: Default::default() } }

impl Session<'_> {
    fn post(&mut self, body: &Value, retried: bool) -> R<(u16, Vec<(String, String)>, Vec<u8>)> {
        let token = self.broker.vault.get("tokens").and_then(|t| t.get("access_token").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
        let mut headers = vec![("Content-Type".to_string(), "application/json".to_string()), ("Accept".to_string(), "application/json, text/event-stream".to_string()), ("Authorization".to_string(), format!("Bearer {token}"))];
        if let Some(id) = &self.session_id { headers.push(("mcp-session-id".into(), id.clone())); }
        if let Some(p) = &self.protocol { headers.push(("mcp-protocol-version".into(), p.clone())); }
        let (status, h, b) = (self.broker.http)("POST", MCP_URL, &headers, Some(body.to_json().as_bytes())).map_err(|_| transport())?;
        if status == 401 && !retried {
            self.broker.refresh()?;
            return self.post(body, true);
        }
        if let Some((_, id)) = h.iter().find(|(k, _)| k == "mcp-session-id") { self.session_id = Some(id.clone()); }
        Ok((status, h, b))
    }

    fn rpc(&mut self, method: &str, params: Value) -> R<Value> {
        let id = self.next_id;
        self.next_id += 1;
        let (status, headers, body) = self.post(&obj! {"jsonrpc" => "2.0", "id" => id, "method" => method, "params" => params}, false)?;
        if !(200..300).contains(&status) { return Err(transport()); }
        let sse = headers.iter().any(|(k, v)| k == "content-type" && v.contains("text/event-stream"));
        let messages: Vec<Value> = if sse {
            String::from_utf8_lossy(&body).split("\n\n").filter_map(|event| {
                let data: Vec<&str> = event.lines().filter_map(|l| l.strip_prefix("data:")).map(|d| d.strip_prefix(' ').unwrap_or(d)).collect();
                if data.is_empty() { None } else { json::parse(&data.join("\n")).ok() }
            }).collect()
        } else { vec![json_body(&body)] };
        let reply = messages.into_iter().find(|m| m.get("id").and_then(Value::as_f64) == Some(id as f64)).ok_or_else(transport)?;
        if reply.get("error").is_some() { return Err(transport()); }
        Ok(reply.get("result").cloned().unwrap_or_default())
    }

    fn notify(&mut self, method: &str) -> R<()> {
        let (status, _, _) = self.post(&obj! {"jsonrpc" => "2.0", "method" => method}, false)?;
        if !(200..300).contains(&status) { return Err(transport()); }
        Ok(())
    }

    pub fn has(&self, name: &str) -> bool { self.tools.contains_key(name) }

    fn call_tool(&mut self, name: &str, args: Value) -> R<Value> {
        let tool = self.tools.get(name).cloned().ok_or_else(|| InvestmentError::new(format!("Robinhood does not currently expose {name}."), 409))?;
        let schema = tool.get("inputSchema").cloned().unwrap_or_default();
        for key in schema.get("required").and_then(Value::as_array).cloned().unwrap_or_default() {
            if let Some(k) = key.as_str() { if args.get(k).is_none() { return Err(InvestmentError::new(format!("Robinhood requires an unsupported {name} parameter."), 409)); } }
        }
        let props = schema.get("properties").and_then(Value::as_object).cloned().unwrap_or_default();
        if let Some(m) = args.as_object() { for k in m.keys() { if !props.contains_key(k) { return Err(InvestmentError::new(format!("Robinhood changed the supported {name} fields."), 409)); } } }
        let result = self.rpc("tools/call", obj! {"name" => name, "arguments" => args})?;
        broker_data(&result)
    }

    /// A read from the allowlist.
    pub fn call(&mut self, name: &str, args: Value) -> R<Value> {
        if !READ_TOOLS.contains(&name) { return Err(InvestmentError::bad("This operation is not a broker read.")); }
        self.call_tool(name, args)
    }

    pub fn order_args(&self, name: &str, order: &Value, account: &str, id: &str) -> R<Value> {
        order_arguments(self.tools.get(name).and_then(|t| t.get("inputSchema")), order, account, id)
    }

    /// The single external side effect: placing a reviewed order.
    pub fn place(&mut self, args: Value) -> R<Value> { self.call_tool("place_equity_order", args) }
}

/// Data from a tool result, never prose; a broker error never becomes an empty success.
pub fn broker_data(result: &Value) -> R<Value> {
    if result.get("isError").is_some_and(Value::truthy) { return Err(InvestmentError::new("Robinhood rejected the request. Review the account in Robinhood.", 502)); }
    let data = match result.get("structuredContent").filter(|v| v.truthy()) {
        Some(d) => d.clone(),
        None => {
            let texts: Vec<&Value> = result.get("content").and_then(Value::as_array).map(|c| c.iter().filter(|x| x.str_or("type", "") == "text").collect()).unwrap_or_default();
            if texts.len() != 1 { return Err(InvestmentError::new("Robinhood returned an unsupported response.", 502)); }
            json::parse(texts[0].str_or("text", "")).map_err(|_| InvestmentError::new("Robinhood did not return structured data.", 502))?
        }
    };
    let bad = |v: &Value| !v.is_object() || v.get("error").is_some_and(Value::truthy) || v.get("success") == Some(&Value::Bool(false)) || v.get("errors").and_then(Value::as_array).is_some_and(|e| !e.is_empty());
    if bad(&data) { return Err(InvestmentError::new("Robinhood could not validate this request. Check the account in Robinhood.", 502)); }
    let body = data.get("data").filter(|d| !d.is_null()).cloned().unwrap_or(data);
    if bad(&body) || body.get("valid") == Some(&Value::Bool(false)) { return Err(InvestmentError::new("Robinhood returned an invalid response.", 502)); }
    Ok(body)
}

/// An exact, share-based, Good-for-Day limit order; fails on any change in the broker's schema.
pub fn order_arguments(schema: Option<&Value>, input: &Value, account: &str, id: &str) -> R<Value> {
    let Some(p) = schema.and_then(|s| s.get("properties")) else { return Err(InvestmentError::new("Robinhood order review is unavailable.", 409)) };
    let type_key = if p.get("order_type").is_some_and(Value::truthy) { "order_type" } else { "type" };
    let price_key = if p.get("limit_price").is_some_and(Value::truthy) { "limit_price" } else { "price" };
    for k in ["account_number", "symbol", "side", "quantity", type_key, price_key, "time_in_force"] {
        if !p.get(k).is_some_and(Value::truthy) { return Err(InvestmentError::new("Robinhood no longer exposes the supported limit-order fields.", 409)); }
    }
    let mut args = obj! {"account_number" => account, "symbol" => input.str_or("symbol", ""), "side" => input.str_or("side", ""), "quantity" => input.str_or("quantity", "")};
    args.set(type_key, "limit");
    args.set(price_key, input.str_or("limitPrice", ""));
    args.set("time_in_force", "gfd");
    if p.get("ref_id").is_some_and(Value::truthy) { args.set("ref_id", id); }
    let keys: Vec<String> = args.as_object().unwrap().keys().cloned().collect();
    for k in keys {
        let spec = p.get(&k).cloned().unwrap_or_default();
        if spec.str_or("type", "") == "number" {
            let n = super::js::js_number_from(args.str_or(&k, "")).unwrap_or(f64::NAN);
            args.set(k.clone(), n);
        }
        if let Some(list) = spec.get("enum").and_then(Value::as_array) {
            if !list.contains(args.get(&k).unwrap()) { return Err(InvestmentError::new("Robinhood changed its supported order values. Review the trade in Robinhood.", 409)); }
        }
    }
    for key in schema.unwrap().get("required").and_then(Value::as_array).cloned().unwrap_or_default() {
        if let Some(k) = key.as_str() { if args.get(k).is_none() { return Err(InvestmentError::new(format!("Robinhood requires an additional order field: {k}."), 409)); } }
    }
    Ok(args)
}

pub fn agentic_account(b: &mut Session) -> R<String> {
    let data = b.call("get_accounts", Value::obj())?;
    let Some(accounts) = data.get("accounts").and_then(Value::as_array) else { return Err(InvestmentError::new("Robinhood did not return an account list.", 502)) };
    let ok: Vec<&Value> = accounts.iter().filter(|a| a.get("agentic_allowed") == Some(&Value::Bool(true)) && a.get("active") != Some(&Value::Bool(false))
        && a.get("account_number").and_then(Value::as_str).is_some_and(|n| !n.trim().is_empty())).collect();
    if ok.len() != 1 { return Err(InvestmentError::new("Exactly one active Robinhood Agentic account must be connected.", 409)); }
    Ok(ok[0].str_or("account_number", "").to_string())
}

pub fn read_quotes(b: &mut Session, symbols: &[String]) -> R<Map> {
    let mut out = Map::new();
    for chunk in symbols.chunks(20) {
        let quotes = b.call("get_equity_quotes", obj! {"symbols" => Value::Array(chunk.iter().map(Value::from).collect())})?;
        let Some(results) = quotes.get("results").and_then(Value::as_array) else { return Err(InvestmentError::new("Robinhood quotes are unavailable.", 502)) };
        for item in results {
            let q = item.get("quote").filter(|q| !q.is_null()).unwrap_or(item);
            let price = number(q.get("last_trade_price"));
            let sym = q.str_or("symbol", "");
            let at = q.str_or("venue_last_trade_time", "");
            if symbols.iter().any(|s| s == sym) && price.is_some_and(|p| p > 0.0) && super::js::date_parse(at).is_some() {
                out.insert(sym, obj! {"price" => price.unwrap(), "quoteAt" => at});
            }
        }
    }
    Ok(out)
}

fn cursor_of(next: &str) -> String {
    match next.split_once('?') {
        Some((_, q)) if next.contains("://") => parse_query(q).into_iter().find(|(k, _)| k == "cursor").map(|(_, v)| v).unwrap_or_default(),
        _ => next.to_string(),
    }
}

/// The Agentic account's positions, quotes and balances.
pub fn read_portfolio(b: &mut Session) -> R<(Value, String)> {
    let account = agentic_account(b)?;
    let balance = b.call("get_portfolio", obj! {"account_number" => account.as_str()})?;
    if balance.get("account_number").and_then(Value::as_str).is_some_and(|a| !a.is_empty() && a != account) { return Err(InvestmentError::new("Robinhood returned a different account.", 502)); }
    let mut positions: Vec<Value> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut page = 0;
    loop {
        if page >= 30 { return Err(InvestmentError::new("Robinhood positions are incompletely paginated.", 502)); }
        page += 1;
        let mut args = obj! {"account_number" => account.as_str()};
        if let Some(c) = &cursor { args.set("cursor", c.as_str()); }
        let d = b.call("get_equity_positions", args)?;
        let Some(list) = d.get("positions").and_then(Value::as_array) else { return Err(InvestmentError::new("Robinhood positions could not be verified.", 502)) };
        if d.get("account_number").and_then(Value::as_str).is_some_and(|a| !a.is_empty() && a != account) { return Err(InvestmentError::new("Robinhood positions could not be verified.", 502)); }
        for p in list {
            let quantity = number(p.get("quantity"));
            let symbol = p.str_or("symbol", "").to_string();
            if !symbol_ok(&symbol) || quantity.is_none_or(|q| q < 0.0) || seen.contains(&symbol) { return Err(InvestmentError::new("Robinhood returned invalid or duplicate positions.", 502)); }
            seen.push(symbol.clone());
            let q = quantity.unwrap();
            if q > 0.0 {
                let kind = if symbol == "SPYG" || p.str_or("type", "") == "etf" { "etf" } else if p.str_or("type", "") == "stock" { "stock" } else { "unknown" };
                positions.push(obj! {"symbol" => symbol.as_str(), "name" => p.get("name").and_then(Value::as_str).unwrap_or(&symbol), "kind" => kind, "quantity" => q});
            }
        }
        let next = d.get("next").filter(|n| n.truthy()).and_then(Value::as_str).map(str::to_string);
        let Some(next) = next else { break };
        let c = cursor_of(&next);
        if c.is_empty() || Some(&c) == cursor.as_ref() { return Err(InvestmentError::new("Robinhood returned an invalid position cursor.", 502)); }
        cursor = Some(c);
    }
    let mut warnings: Vec<String> = Vec::new();
    if b.has("get_crypto_positions") {
        let crypto: R<Vec<Value>> = (|| {
            let c = b.call("get_crypto_positions", obj! {"account_number" => account.as_str()})?;
            let list = c.get("positions").and_then(Value::as_array).ok_or_else(transport)?;
            if c.get("next").is_some_and(Value::truthy) || c.get("account_number").and_then(Value::as_str).is_some_and(|a| !a.is_empty() && a != account) { return Err(transport()); }
            let mut verified = Vec::new();
            for p in list {
                let symbol = p.get("currency").and_then(|c| c.get("code")).and_then(Value::as_str).or_else(|| p.get("symbol").and_then(Value::as_str)).unwrap_or("").to_string();
                let quantity = number(p.get("quantity"));
                if !symbol_ok(&symbol) || quantity.is_none_or(|q| q < 0.0) || seen.contains(&symbol) { return Err(transport()); }
                if quantity.unwrap() > 0.0 {
                    let name = p.get("currency").and_then(|c| c.get("name")).and_then(Value::as_str).unwrap_or(&symbol).to_string();
                    verified.push(obj! {"symbol" => symbol.as_str(), "name" => name, "kind" => "crypto", "quantity" => quantity.unwrap()});
                }
            }
            Ok(verified)
        })();
        match crypto {
            Ok(v) => { if v.is_empty() { warnings.push("Robinhood returned no crypto positions for this Agentic account.".into()); } positions.extend(v); }
            Err(_) => warnings.push("Crypto positions could not be verified with this connection. BTC remains separate research; no crypto balance is assumed.".into()),
        }
    } else {
        warnings.push("This connection does not expose crypto positions. BTC remains separate research; no crypto balance is assumed.".into());
    }
    let equities: Vec<String> = positions.iter().filter(|p| p.str_or("kind", "") != "crypto").map(|p| p.str_or("symbol", "").to_string()).collect();
    let quotes = read_quotes(b, &equities)?;
    for p in positions.iter_mut() {
        if p.str_or("kind", "") == "crypto" { continue; }
        if let Some(q) = quotes.get(p.str_or("symbol", "")).cloned() {
            let price = q.get("price").and_then(Value::as_f64).unwrap_or(0.0);
            let qty = p.get("quantity").and_then(Value::as_f64).unwrap_or(0.0);
            p.set("price", price);
            p.set("quoteAt", q.get("quoteAt").cloned().unwrap_or_default());
            p.set("value", price * qty);
        }
    }
    let usd = balance.str_or("currency", "") == "USD";
    if !usd { warnings.push("Account currency could not be verified as USD; balance figures are unavailable.".into()); }
    let buying = balance.get("buying_power").filter(|b| b.str_or("display_currency", "") == "USD").and_then(|b| number(b.get("buying_power")));
    let mut portfolio = obj! {"asOf" => util::now_iso(), "positions" => Value::Array(positions), "warnings" => Value::Array(warnings.into_iter().map(Value::from).collect())};
    if usd { if let Some(t) = number(balance.get("total_value")) { portfolio.set("totalValue", t); } }
    if usd { if let Some(c) = number(balance.get("cash")) { portfolio.set("cash", c); } }
    if let Some(bp) = buying { portfolio.set("buyingPower", bp); }
    Ok((portfolio, account))
}

/// For the return address check in tests and logs: the address without its query.
pub fn redact_callback(url: &str) -> String { url.split('?').next().unwrap_or("").to_string() + if url.contains('?') { "?…" } else { "" } }

#[allow(dead_code)]
fn _unused() { let _ = encode_component(""); }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_arguments_follow_the_schema() {
        let schema = crate::json::parse(r#"{"properties":{"account_number":{"type":"string"},"symbol":{"type":"string"},"side":{"type":"string","enum":["buy","sell"]},"quantity":{"type":"number"},"order_type":{"type":"string","enum":["limit","market"]},"limit_price":{"type":"number"},"time_in_force":{"type":"string","enum":["gfd"]},"ref_id":{"type":"string"}},"required":["account_number","symbol"]}"#).unwrap();
        let input = obj! {"symbol" => "ACME", "side" => "buy", "quantity" => "2", "limitPrice" => "101.25"};
        let args = order_arguments(Some(&schema), &input, "5RH1", "id-1").unwrap();
        assert_eq!(args.to_json(), r#"{"account_number":"5RH1","symbol":"ACME","side":"buy","quantity":2,"order_type":"limit","limit_price":101.25,"time_in_force":"gfd","ref_id":"id-1"}"#);
        let mut drift = schema.clone();
        drift.get_mut("properties").unwrap().get_mut("time_in_force").unwrap().set("enum", Value::Array(vec!["gtc".into()]));
        assert!(order_arguments(Some(&drift), &input, "5RH1", "id").is_err());
    }

    #[test]
    fn broker_data_refuses_prose_and_errors() {
        assert!(broker_data(&obj! {"isError" => true}).is_err());
        assert!(broker_data(&obj! {"content" => Value::Array(vec![obj! {"type" => "text", "text" => "not json"}])}).is_err());
        let ok = broker_data(&obj! {"structuredContent" => obj! {"data" => obj! {"accounts" => Value::Array(vec![])}}}).unwrap();
        assert!(ok.get("accounts").is_some());
        assert!(broker_data(&obj! {"structuredContent" => obj! {"success" => false}}).is_err());
    }
}
