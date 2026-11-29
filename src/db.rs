//! The records store (`ledger.db`): the same tables the Node server made, so an existing file opens as is.
//! `records` (type, id, data JSON, updated_at, deleted, seq, device) with last-writer-wins, and `kv`.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension};

use crate::json::{self, Value};
use crate::obj;

pub const RECORD_TYPES: [&str; 10] = ["account", "category", "transaction", "recurring", "goal", "debt", "income", "lifeEvent", "scenario", "settings"];

#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

#[derive(Clone, Debug)]
pub struct Envelope {
    pub kind: String,
    pub id: String,
    pub data: Value,
    pub updated_at: i64,
    pub deleted: bool,
    pub seq: Option<i64>,
}

impl Envelope {
    pub fn to_value(&self) -> Value {
        let mut v = obj! {"type" => self.kind.as_str(), "id" => self.id.as_str(), "data" => self.data.clone(), "updatedAt" => self.updated_at, "deleted" => self.deleted};
        if let Some(s) = self.seq { v.set("seq", s); }
        v
    }
    pub fn from_value(v: &Value) -> Option<Envelope> {
        Some(Envelope {
            kind: v.get("type")?.as_str()?.to_string(),
            id: v.get("id")?.as_str()?.to_string(),
            data: v.get("data")?.clone(),
            updated_at: v.get("updatedAt")?.as_f64()? as i64,
            deleted: v.get("deleted")?.as_bool()?,
            seq: None,
        })
    }
}

impl Db {
    pub fn open(path: &Path) -> rusqlite::Result<Db> {
        let memory = path.as_os_str() == ":memory:";
        if !memory {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).ok();
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).ok().filter(|_| !dir.exists());
            }
        }
        let fresh = memory || !path.exists();
        let conn = if memory { Connection::open_in_memory()? } else { Connection::open(path)? };
        if !memory && fresh {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS records (
              type TEXT NOT NULL,
              id TEXT NOT NULL,
              data TEXT NOT NULL,
              updated_at INTEGER NOT NULL,
              deleted INTEGER NOT NULL DEFAULT 0,
              seq INTEGER NOT NULL UNIQUE,
              device TEXT NOT NULL DEFAULT '',
              PRIMARY KEY (type, id)
            );
            CREATE INDEX IF NOT EXISTS records_seq ON records (seq);
            CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )?;
        Ok(Db(Arc::new(Mutex::new(conn))))
    }

    pub fn memory() -> Db { Db::open(Path::new(":memory:")).expect("in-memory database") }

    pub fn conn(&self) -> MutexGuard<'_, Connection> { self.0.lock().unwrap_or_else(|e| e.into_inner()) }

    pub fn kv_get(&self, key: &str) -> Option<String> {
        self.conn().query_row("SELECT value FROM kv WHERE key = ?", [key], |r| r.get(0)).optional().ok().flatten()
    }

    pub fn kv_set(&self, key: &str, value: &str) {
        let _ = self.conn().execute("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value]);
    }

    pub fn kv_delete(&self, key: &str) { let _ = self.conn().execute("DELETE FROM kv WHERE key = ?", [key]); }

    /// The bearer token devices present. Made on first use.
    pub fn access_token(&self) -> String {
        if let Some(t) = self.kv_get("access.token").filter(|t| !t.is_empty()) { return t; }
        let token = crate::util::base64url(&crate::util::random_bytes(24));
        self.kv_set("access.token", &token);
        token
    }

    pub fn cursor(&self) -> i64 { cursor(&self.conn()) }

    /// Last writer wins on `updatedAt` (ties keep the stored copy). Returns how many were taken and the stored
    /// copies that won over incoming ones.
    pub fn upsert(&self, records: &[Envelope], device: &str) -> rusqlite::Result<(usize, Vec<Envelope>)> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut accepted = 0;
        let mut conflicts = Vec::new();
        {
            let mut seq = cursor(&tx);
            let mut get = tx.prepare("SELECT type, id, data, updated_at, deleted, seq FROM records WHERE type = ? AND id = ?")?;
            let mut put = tx.prepare(
                "INSERT INTO records (type, id, data, updated_at, deleted, seq, device) VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(type, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at,
                   deleted = excluded.deleted, seq = excluded.seq, device = excluded.device",
            )?;
            for r in records {
                let existing = get.query_row(params![r.kind, r.id], row_envelope).optional()?;
                if let Some(e) = existing {
                    if e.updated_at >= r.updated_at {
                        // The same write echoed back is not a conflict.
                        if e.updated_at != r.updated_at { conflicts.push(e); }
                        continue;
                    }
                }
                seq += 1;
                put.execute(params![r.kind, r.id, r.data.to_json(), r.updated_at, r.deleted as i64, seq, device])?;
                accepted += 1;
            }
        }
        tx.commit()?;
        Ok((accepted, conflicts))
    }

    /// Records changed after `since`, oldest first, a page at a time.
    pub fn after(&self, since: i64, limit: i64) -> (Vec<Envelope>, i64, bool) {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT type, id, data, updated_at, deleted, seq FROM records WHERE seq > ? ORDER BY seq LIMIT ?").unwrap();
        let mut rows: Vec<Envelope> = stmt.query_map(params![since, limit + 1], row_envelope).unwrap().filter_map(Result::ok).collect();
        let more = rows.len() as i64 > limit;
        rows.truncate(limit as usize);
        let cursor = rows.last().and_then(|r| r.seq).unwrap_or(since.max(0));
        (rows, cursor, more)
    }

    /// Every live record, by type and id.
    pub fn all(&self) -> Vec<Envelope> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT type, id, data, updated_at, deleted, seq FROM records WHERE deleted = 0 ORDER BY type, id").unwrap();
        stmt.query_map([], row_envelope).unwrap().filter_map(Result::ok).collect()
    }

    pub fn of_type(&self, kind: &str) -> Vec<Envelope> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT type, id, data, updated_at, deleted, seq FROM records WHERE deleted = 0 AND type = ? ORDER BY id").unwrap();
        stmt.query_map([kind], row_envelope).unwrap().filter_map(Result::ok).collect()
    }

    pub fn get(&self, kind: &str, id: &str) -> Option<Envelope> {
        self.conn().query_row("SELECT type, id, data, updated_at, deleted, seq FROM records WHERE type = ? AND id = ?", params![kind, id], row_envelope).optional().ok().flatten()
    }
}

fn cursor(conn: &Connection) -> i64 {
    conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM records", [], |r| r.get(0)).unwrap_or(0)
}

fn row_envelope(r: &rusqlite::Row) -> rusqlite::Result<Envelope> {
    let data: String = r.get(2)?;
    Ok(Envelope {
        kind: r.get(0)?,
        id: r.get(1)?,
        data: json::parse(&data).unwrap_or(Value::Null),
        updated_at: r.get(3)?,
        deleted: r.get::<_, i64>(4)? == 1,
        seq: Some(r.get(5)?),
    })
}

const MAX_ID: usize = 128;
const MAX_DATA: usize = 1024 * 1024;

/// Checks one incoming record. Returns the problem, or None when it is fine.
pub fn invalid(v: &Value) -> Option<String> {
    let Some(r) = v.as_object() else { return Some("record must be an object".into()) };
    let kind = r.get("type");
    if !kind.and_then(Value::as_str).is_some_and(|t| RECORD_TYPES.contains(&t)) {
        let shown = match kind { Some(Value::String(s)) => s.clone(), Some(Value::Null) => "null".into(), None => "undefined".into(), Some(other) => js_string_of(other) };
        return Some(format!("unknown type {shown}"));
    }
    let id = r.get("id").and_then(Value::as_str);
    if id.is_none_or(|id| id.is_empty() || id.encode_utf16().count() > MAX_ID) { return Some("bad id".into()); }
    let Some(Value::Object(data)) = r.get("data") else { return Some("data must be an object".into()) };
    if data.get("id").and_then(Value::as_str) != id { return Some("data.id must match id".into()); }
    match r.get("updatedAt") {
        Some(Value::Number(n)) if n.fract() == 0.0 && *n >= 0.0 && *n <= 9_007_199_254_740_991.0 => {}
        _ => return Some("bad updatedAt".into()),
    }
    if !matches!(r.get("deleted"), Some(Value::Bool(_))) { return Some("deleted must be a boolean".into()); }
    if r.get("data").unwrap().to_json().encode_utf16().count() > MAX_DATA { return Some("record too large".into()); }
    None
}

/// `String(value)` for the few shapes an error message shows.
fn js_string_of(v: &Value) -> String {
    match v {
        Value::Number(n) => json::js_number(*n),
        Value::Bool(b) => b.to_string(),
        Value::Array(a) => a.iter().map(|x| match x { Value::Null => String::new(), other => js_string_of(other) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(kind: &str, id: &str, at: i64) -> Envelope {
        Envelope { kind: kind.into(), id: id.into(), data: obj! {"id" => id, "name" => "x"}, updated_at: at, deleted: false, seq: None }
    }

    #[test]
    fn last_writer_wins_and_pages() {
        let db = Db::memory();
        let (n, c) = db.upsert(&[env("account", "a", 10), env("account", "b", 10)], "phone").unwrap();
        assert_eq!((n, c.len()), (2, 0));
        // Older write loses and comes back as a conflict; the same write echoed back is not one.
        let (n, c) = db.upsert(&[env("account", "a", 5), env("account", "b", 10)], "mac").unwrap();
        assert_eq!((n, c.len()), (0, 1));
        assert_eq!(c[0].updated_at, 10);
        let (n, _) = db.upsert(&[env("account", "a", 11)], "mac").unwrap();
        assert_eq!(n, 1);
        let (page, cursor, more) = db.after(0, 1);
        assert_eq!((page.len(), cursor, more), (1, 2, true));
        let (page, cursor, more) = db.after(2, 10);
        assert_eq!((page[0].id.as_str(), cursor, more), ("a", 3, false));
        assert_eq!(db.cursor(), 3);
    }

    #[test]
    fn validation_messages() {
        let ok = obj! {"type" => "account", "id" => "a", "data" => obj!{"id" => "a"}, "updatedAt" => 1, "deleted" => false};
        assert_eq!(invalid(&ok), None);
        let mut bad = ok.clone();
        bad.set("type", "nope");
        assert_eq!(invalid(&bad).unwrap(), "unknown type nope");
        let mut bad = ok.clone();
        bad.set("data", obj! {"id" => "b"});
        assert_eq!(invalid(&bad).unwrap(), "data.id must match id");
        let mut bad = ok.clone();
        bad.set("updatedAt", 1.5);
        assert_eq!(invalid(&bad).unwrap(), "bad updatedAt");
        assert_eq!(invalid(&Value::Null).unwrap(), "record must be an object");
    }

    #[test]
    fn token_is_made_once() {
        let db = Db::memory();
        let t = db.access_token();
        assert_eq!(t.len(), 32);
        assert_eq!(db.access_token(), t);
    }
}
