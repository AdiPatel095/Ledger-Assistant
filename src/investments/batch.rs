//! A research run's time window and its two call queues: GPT calls (unbounded by default, halved after a rate
//! limit with a 30-second pause) and Claude calls (priority queue, lane concurrency, short rate-limit waits with
//! up to three requeues). Calls block their own thread until they may start.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use super::lane::{lane_closed, Lane, State, MIN_CLAUDE_TIME_MS};
use super::model::{InvestmentError, R};
use super::prompts::{is_rate_limited, RESEARCH_ATTEMPT_MS};

const MIN_RETRY_TIME_MS: i64 = 2 * 60_000;
const RATE_LIMIT_BACKOFF_MS: i64 = 30_000;

fn concurrency_from_env() -> Option<usize> {
    let v = std::env::var("LEDGER_RESEARCH_CONCURRENCY").unwrap_or_default();
    let v = v.trim();
    (!v.is_empty() && v.chars().all(|c| c.is_ascii_digit())).then(|| v.parse::<usize>().ok()).flatten().filter(|n| *n > 0)
}

struct Inner {
    expired: bool,
    closed: bool,
    limit: Option<usize>,
    pass_size: usize,
    in_flight: usize,
    next_start_at: i64,
    pending: VecDeque<u64>,
    claude_limit: usize,
    claude_in_flight: usize,
    claude_next_start_at: i64,
    claude_pending: [VecDeque<u64>; 2],
    announced: Option<i64>,
    seq: u64,
}

pub type Wait = Arc<dyn Fn(Option<i64>) + Send + Sync>;

pub struct Batch {
    pub deadline: i64,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    inner: Mutex<Inner>,
    changed: Condvar,
    pub lane: Option<Arc<Mutex<Lane>>>,
    on_claude_wait: Option<Wait>,
    after_claude_wait: Option<Arc<dyn Fn() -> R<()> + Send + Sync>>,
}

impl Batch {
    /// `deadline` is `i64::MAX` for no window. A lane is given when the run uses Claude.
    pub fn new(deadline: i64, now: Arc<dyn Fn() -> i64 + Send + Sync>, lane: Option<Arc<Mutex<Lane>>>, on_claude_wait: Option<Wait>, after_claude_wait: Option<Arc<dyn Fn() -> R<()> + Send + Sync>>) -> Arc<Batch> {
        let claude_limit = lane.as_ref().map(|l| l.lock().unwrap().settings.claude_concurrency).unwrap_or(0);
        Arc::new(Batch { deadline, now, lane, on_claude_wait, after_claude_wait, changed: Condvar::new(),
            inner: Mutex::new(Inner { expired: false, closed: false, limit: concurrency_from_env(), pass_size: 1, in_flight: 0, next_start_at: 0, pending: VecDeque::new(),
                claude_limit, claude_in_flight: 0, claude_next_start_at: 0, claude_pending: [VecDeque::new(), VecDeque::new()], announced: None, seq: 0 }) })
    }

    fn now(&self) -> i64 { (self.now)() }

    fn ended(&self, inner: &Inner) -> bool { inner.expired || inner.closed || self.now() >= self.deadline }

    /// The time left in the window; fails when it has ended (or, for a retry, when under two minutes remain).
    pub fn time_left(&self, retry: bool) -> R<i64> {
        let inner = self.inner.lock().unwrap();
        self.left(&inner, retry)
    }

    fn left(&self, inner: &Inner, retry: bool) -> R<i64> {
        let remaining = self.deadline.saturating_sub(self.now());
        if retry && remaining < MIN_RETRY_TIME_MS { return Err(InvestmentError::window(true)); }
        if inner.expired || inner.closed || remaining <= 0 { return Err(InvestmentError::window(false)); }
        Ok(remaining)
    }

    pub fn check_start(&self, floor: i64, retry: bool) -> R<i64> {
        let remaining = self.time_left(retry)?;
        if remaining < floor { return Err(InvestmentError::window(retry)); }
        Ok(remaining)
    }

    /// Whether Claude calls should stop now (the window ended or the run closed).
    pub fn claude_stopped(&self) -> bool { let i = self.inner.lock().unwrap(); i.expired || i.closed || self.now() >= self.deadline }

    fn wait<'a>(&'a self, guard: std::sync::MutexGuard<'a, Inner>, until: Option<i64>) -> std::sync::MutexGuard<'a, Inner> {
        let to_deadline = self.deadline.saturating_sub(self.now()).max(1);
        let to_until = until.map(|u| (u - self.now()).max(1)).unwrap_or(i64::MAX);
        let ms = to_deadline.min(to_until).min(1000) as u64;
        let (g, _) = self.changed.wait_timeout(guard, Duration::from_millis(ms)).unwrap();
        g
    }

    /// Runs one GPT call when a slot is free; `work` gets the call's timeout.
    pub fn call<T>(&self, retry: bool, work: impl FnOnce(i64) -> R<T>) -> R<T> {
        let mut inner = self.inner.lock().unwrap();
        inner.seq += 1;
        let ticket = inner.seq;
        inner.pending.push_back(ticket);
        let timeout = loop {
            if self.ended(&inner) {
                inner.pending.retain(|t| *t != ticket);
                self.changed.notify_all();
                return Err(InvestmentError::window(retry));
            }
            let pause = inner.next_start_at - self.now();
            let free = inner.limit.is_none_or(|l| inner.in_flight < l);
            if pause <= 0 && free && inner.pending.front() == Some(&ticket) {
                inner.pending.pop_front();
                match self.left(&inner, retry) {
                    Ok(left) => { inner.in_flight += 1; break left.min(RESEARCH_ATTEMPT_MS); }
                    Err(e) => { self.changed.notify_all(); return Err(e); }
                }
            }
            let until = if pause > 0 { Some(inner.next_start_at) } else { None };
            inner = self.wait(inner, until);
        };
        drop(inner);
        self.changed.notify_all();
        let result = work(timeout);
        let mut inner = self.inner.lock().unwrap();
        inner.in_flight -= 1;
        if let Err(e) = &result {
            if is_rate_limited(&e.message) && !inner.expired && self.now() < self.deadline {
                // A pass starts every company at once; the first backoff halves from the pass size.
                let base = inner.limit.unwrap_or(inner.pass_size);
                inner.limit = Some((base / 2).max(1));
                inner.next_start_at = self.now() + RATE_LIMIT_BACKOFF_MS;
            }
        }
        let after = self.left(&inner, false);
        drop(inner);
        self.changed.notify_all();
        let value = result?;
        after?;
        Ok(value)
    }

    /// Runs one Claude call (priority 0 before 1) when the lane has a slot; rate limits requeue it up to three times.
    pub fn claude_call<T>(&self, priority: usize, start_floor: &dyn Fn() -> i64, work: &dyn Fn(i64) -> R<T>) -> R<T> {
        let Some(lane) = &self.lane else { return Err(lane_closed("unavailable", None)) };
        let attempt_ms = lane.lock().unwrap().settings.claude_attempt_ms;
        let mut retries = 0;
        loop {
            let mut inner = self.inner.lock().unwrap();
            inner.seq += 1;
            let ticket = inner.seq;
            inner.claude_pending[priority].push_back(ticket);
            let timeout = loop {
                let (state, reason) = { let l = lane.lock().unwrap(); (l.state, l.close_reason.clone()) };
                if state == State::Closed || self.ended(&inner) {
                    for q in inner.claude_pending.iter_mut() { q.retain(|t| *t != ticket); }
                    self.changed.notify_all();
                    return Err(match reason { Some(r) if state == State::Closed => lane_closed(&r, None), _ => InvestmentError::window(false) });
                }
                let until = inner.claude_next_start_at;
                if until > self.now() {
                    let announce = inner.announced != Some(until);
                    if announce { inner.announced = Some(until); }
                    drop(inner);
                    if announce { if let Some(f) = &self.on_claude_wait { f(Some(until)); } }
                    inner = self.inner.lock().unwrap();
                    inner = self.wait(inner, Some(until));
                    continue;
                }
                if let Some(announced) = inner.announced.take() {
                    let _ = announced;
                    drop(inner);
                    if let Some(f) = &self.after_claude_wait { if let Err(e) = f() { self.remove_claude(ticket); return Err(e); } }
                    if let Some(f) = &self.on_claude_wait { f(None); }
                    inner = self.inner.lock().unwrap();
                    continue;
                }
                let head = inner.claude_pending[0].front().or(inner.claude_pending[1].front()).copied();
                if head == Some(ticket) && inner.claude_in_flight < inner.claude_limit {
                    for q in inner.claude_pending.iter_mut() { q.retain(|t| *t != ticket); }
                    let remaining = match self.left(&inner, false) { Ok(r) => r, Err(e) => { self.changed.notify_all(); return Err(e); } };
                    if remaining < start_floor() { self.changed.notify_all(); return Err(InvestmentError::window(false)); }
                    inner.claude_in_flight += 1;
                    let flight = inner.claude_in_flight;
                    drop(inner);
                    {
                        let mut l = lane.lock().unwrap();
                        let peak = l.usage.get("peakClaudeInFlight").and_then(|v| v.as_f64()).unwrap_or(0.0).max(flight as f64);
                        l.usage.set("peakClaudeInFlight", peak);
                    }
                    break remaining.min(attempt_ms);
                }
                inner = self.wait(inner, None);
            };
            self.changed.notify_all();
            let result = work(timeout);
            let mut inner = self.inner.lock().unwrap();
            inner.claude_in_flight -= 1;
            drop(inner);
            self.changed.notify_all();
            match result {
                Err(e) if e.claude_failure() == Some("rate") => {
                    let reset = if let super::model::Kind::Claude { reset_seconds, .. } = &e.kind { *reset_seconds } else { None };
                    let until = lane.lock().unwrap().rate_limited(reset);
                    if let Some(until) = until {
                        let mut inner = self.inner.lock().unwrap();
                        inner.claude_next_start_at = inner.claude_next_start_at.max(until);
                        inner.claude_limit = (inner.claude_limit / 2).max(1);
                        drop(inner);
                        self.changed.notify_all();
                        if retries < 3 { retries += 1; continue; }
                    }
                    return Err(e);
                }
                Err(e) => {
                    if e.claude_failure() == Some("unavailable") { lane.lock().unwrap().close("unavailable", None); self.changed.notify_all(); }
                    return Err(e);
                }
                Ok(v) => return Ok(v),
            }
        }
    }

    fn remove_claude(&self, ticket: u64) {
        let mut inner = self.inner.lock().unwrap();
        for q in inner.claude_pending.iter_mut() { q.retain(|t| *t != ticket); }
        drop(inner);
        self.changed.notify_all();
    }

    /// Sleeps until `until` (a Claude quota wait), showing it as the job's progress; fails when the window ends.
    pub fn wait_for_claude(&self, until: i64) -> R<()> {
        if let Some(f) = &self.on_claude_wait { f(Some(until)); }
        let result = self.sleep_until(until);
        if result.is_ok() { if let Some(f) = &self.after_claude_wait { f()?; } }
        if let Some(f) = &self.on_claude_wait { f(None); }
        result
    }

    fn sleep_until(&self, until: i64) -> R<()> {
        let mut inner = self.inner.lock().unwrap();
        loop {
            self.left(&inner, false)?;
            if self.now() >= until { return Ok(()); }
            inner = self.wait(inner, Some(until));
        }
    }

    /// Waits before a retry pass: false when the window can't fit it.
    pub fn wait_to_retry(&self, delay: i64) -> R<bool> {
        if self.deadline.saturating_sub(self.now()).saturating_sub(delay) < MIN_RETRY_TIME_MS { return Ok(false); }
        if delay > 0 {
            match self.sleep_until(self.now() + delay) { Ok(()) => {}, Err(e) if e.is_window() => return Ok(false), Err(e) => return Err(e) }
        }
        match self.time_left(false) { Ok(_) => Ok(true), Err(e) if e.is_window() => Ok(false), Err(e) => Err(e) }
    }

    pub fn begin_pass(&self, size: usize) { self.inner.lock().unwrap().pass_size = size.max(1); }

    pub fn close(&self) {
        self.inner.lock().unwrap().closed = true;
        self.changed.notify_all();
    }

    /// Wakes waiters (after the lane changed).
    pub fn poke(&self) { self.changed.notify_all(); }

    /// Ends the window early (the expiry timer).
    pub fn expire(&self) { self.inner.lock().unwrap().expired = true; self.changed.notify_all(); }

    /// The claude floor for a queued call: 15 minutes unless it already started.
    pub fn min_claude_time() -> i64 { MIN_CLAUDE_TIME_MS }
}
