//! The private investments store (`investments.sqlite`): one `state` table of JSON values by key, plus the
//! tables the evidence register and scores keep beside it. The same file the Node server used.

use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::ThreadId;

use rusqlite::{params, Connection, OptionalExtension};

use crate::json::{self, Value};

/// One connection shared by the server's threads. A transaction belongs to the thread that began it: other
/// threads wait for it to end before their next statement, as the single-threaded Node server could not interleave.
#[derive(Clone)]
pub struct Store(Arc<Inner>);

pub struct Inner {
    conn: Mutex<Connection>,
    owner: Mutex<Option<(ThreadId, usize)>>,
    ended: Condvar,
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Store> {
        let memory = path.as_os_str() == ":memory:";
        if !memory { if let Some(d) = path.parent() { std::fs::create_dir_all(d).ok(); } }
        let conn = if memory { Connection::open_in_memory()? } else { Connection::open(path)? };
        if !memory {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, value TEXT NOT NULL);")?;
        Ok(Store(Arc::new(Inner { conn: Mutex::new(conn), owner: Mutex::new(None), ended: Condvar::new() })))
    }

    pub fn memory() -> Store { Store::open(Path::new(":memory:")).unwrap() }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        let me = std::thread::current().id();
        let mut owner = self.0.owner.lock().unwrap_or_else(|e| e.into_inner());
        while owner.is_some_and(|(t, _)| t != me) { owner = self.0.ended.wait(owner).unwrap_or_else(|e| e.into_inner()); }
        self.0.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        let text: Option<String> = self.conn().query_row("SELECT value FROM state WHERE key=?", [key], |r| r.get(0)).optional().ok().flatten();
        text.and_then(|t| json::parse(&t).ok())
    }

    pub fn get_or(&self, key: &str, fallback: Value) -> Value { self.get(key).unwrap_or(fallback) }

    pub fn set(&self, key: &str, value: &Value) {
        let _ = self.conn().execute("INSERT INTO state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value.to_json()]);
    }

    pub fn delete(&self, key: &str) { let _ = self.conn().execute("DELETE FROM state WHERE key=?", [key]); }

    /// Runs `work` against the database and then undoes its writes (a review's checks, before the chosen one is recorded).
    pub fn draft<T>(&self, work: impl FnOnce() -> T) -> T {
        let mut out = None;
        let _ = self.transaction(|| -> Result<(), String> { out = Some(work()); Err("draft".into()) });
        out.expect("draft ran")
    }

    /// Runs `write` in one transaction; everything or nothing. Nested calls on the same thread are savepoints.
    pub fn transaction<T, E: From<String>>(&self, write: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        let me = std::thread::current().id();
        let depth = {
            let mut owner = self.0.owner.lock().unwrap_or_else(|e| e.into_inner());
            while owner.is_some_and(|(t, _)| t != me) { owner = self.0.ended.wait(owner).unwrap_or_else(|e| e.into_inner()); }
            let depth = owner.map_or(0, |(_, d)| d);
            *owner = Some((me, depth + 1));
            depth
        };
        let end = |store: &Store| {
            let mut owner = store.0.owner.lock().unwrap_or_else(|e| e.into_inner());
            *owner = if depth == 0 { None } else { Some((me, depth)) };
            drop(owner);
            store.0.ended.notify_all();
        };
        let (begin, commit, rollback) = if depth == 0 { ("BEGIN IMMEDIATE".to_string(), "COMMIT".to_string(), "ROLLBACK".to_string()) } else {
            (format!("SAVEPOINT tx{depth}"), format!("RELEASE tx{depth}"), format!("ROLLBACK TO tx{depth}; RELEASE tx{depth}"))
        };
        if let Err(e) = self.conn().execute_batch(&begin) { end(self); return Err(E::from(e.to_string())); }
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(write));
        let out = match result {
            Ok(Ok(v)) => match self.conn().execute_batch(&commit) {
                Ok(()) => Ok(v),
                Err(e) => { let _ = self.conn().execute_batch(&rollback); Err(E::from(e.to_string())) }
            },
            Ok(Err(e)) => { let _ = self.conn().execute_batch(&rollback); Err(e) }
            Err(panic) => { let _ = self.conn().execute_batch(&rollback); end(self); std::panic::resume_unwind(panic) }
        };
        end(self);
        out
    }
}
