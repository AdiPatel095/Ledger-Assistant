//! Small things the standard library leaves out: randomness, base64, hex, times as text, constant-time compare.

use std::fs::File;
use std::io::Read;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut buf)).expect("read /dev/urandom");
    buf
}

/// A random UUID (version 4), like `crypto.randomUUID()`.
pub fn uuid() -> String {
    let mut b = random_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex(&b);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

pub fn now_ms() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0) }

pub fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }

pub fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 { return None; }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

const STD: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn b64(bytes: &[u8], table: &[u8; 64], pad: bool) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(table[(n >> 18) as usize & 63] as char);
        out.push(table[(n >> 12) as usize & 63] as char);
        if chunk.len() > 1 { out.push(table[(n >> 6) as usize & 63] as char) } else if pad { out.push('=') }
        if chunk.len() > 2 { out.push(table[n as usize & 63] as char) } else if pad { out.push('=') }
    }
    out
}

pub fn base64(bytes: &[u8]) -> String { b64(bytes, STD, true) }
pub fn base64url(bytes: &[u8]) -> String { b64(bytes, URL, false) }

/// Reads standard or URL-safe base64, with or without padding (Node's `Buffer.from(s, 'base64')` is as lenient).
pub fn unbase64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62, b'/' | b'_' => 63, b'=' => break, b'\n' | b'\r' | b' ' | b'\t' => continue, _ => return None,
        } as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 { bits -= 8; out.push((acc >> bits) as u8); acc &= (1 << bits) - 1; }
    }
    Some(out)
}

pub fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ---------------------------------------------------------------------------------------------------------
// Calendar arithmetic (proleptic Gregorian, no time zones database needed).

/// Days since 1970-01-01 for a civil date.
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// The civil date of a day count since 1970-01-01.
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `new Date(ms).toISOString()`.
pub fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

pub fn now_iso() -> String { iso(now_ms()) }

/// Milliseconds for an ISO time ("2026-11-29T15:04:05.123Z", "2026-11-29T15:04:05+00:00", "2026-11-29").
pub fn parse_iso(s: &str) -> Option<i64> {
    let s = s.trim();
    let y: i64 = s.get(0..4)?.parse().ok()?;
    if s.get(4..5)? != "-" { return None; }
    let m: u32 = s.get(5..7)?.parse().ok()?;
    let d: u32 = s.get(8..10)?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) { return None; }
    let mut ms = days_from_civil(y, m, d) * 86_400_000;
    if s.len() == 10 { return Some(ms); }
    let rest = &s[10..];
    if !rest.starts_with('T') && !rest.starts_with(' ') { return None; }
    let hh: i64 = rest.get(1..3)?.parse().ok()?;
    let mi: i64 = rest.get(4..6)?.parse().ok()?;
    let mut i = 6;
    let mut sec = 0i64;
    let mut frac = 0i64;
    if rest.get(6..7) == Some(":") {
        sec = rest.get(7..9)?.parse().ok()?;
        i = 9;
        if rest.get(9..10) == Some(".") {
            let digits: String = rest[10..].chars().take_while(|c| c.is_ascii_digit()).collect();
            i = 10 + digits.len();
            let three = format!("{digits:0<3}");
            frac = three[..3].parse().ok()?;
        }
    }
    ms += hh * 3_600_000 + mi * 60_000 + sec * 1000 + frac;
    let zone = &rest[i..];
    if zone.is_empty() || zone == "Z" || zone == "z" { return Some(ms); }
    let sign = if zone.starts_with('-') { -1 } else if zone.starts_with('+') { 1 } else { return None };
    let z = zone[1..].replace(':', "");
    let zh: i64 = z.get(0..2)?.parse().ok()?;
    let zm: i64 = z.get(2..4).unwrap_or("00").parse().ok()?;
    Some(ms - sign * (zh * 3_600_000 + zm * 60_000))
}

/// Offset of US Eastern time from UTC at an instant, in hours (−5 standard, −4 daylight).
pub fn eastern_offset_hours(ms: i64) -> i64 {
    let (y, _, _) = civil_from_days(ms.div_euclid(86_400_000));
    // Daylight time: second Sunday of March 2:00 local (7:00 UTC) to first Sunday of November 2:00 local (6:00 UTC).
    let second_sunday_march = nth_sunday(y, 3, 2);
    let first_sunday_november = nth_sunday(y, 11, 1);
    let start = second_sunday_march * 86_400_000 + 7 * 3_600_000;
    let end = first_sunday_november * 86_400_000 + 6 * 3_600_000;
    if ms >= start && ms < end { -4 } else { -5 }
}

fn nth_sunday(y: i64, m: u32, n: u32) -> i64 {
    let first = days_from_civil(y, m, 1);
    let weekday = (first + 4).rem_euclid(7); // 0 = Sunday
    first + (7 - weekday) % 7 + 7 * (n as i64 - 1)
}

/// Local Eastern civil time parts for an instant: (year, month, day, hour, minute, second, weekday 0=Sunday).
pub fn eastern_parts(ms: i64) -> (i64, u32, u32, u32, u32, u32, u32) {
    let local = ms + eastern_offset_hours(ms) * 3_600_000;
    let days = local.div_euclid(86_400_000);
    let rem = local.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    (y, m, d, (rem / 3_600_000) as u32, (rem / 60_000 % 60) as u32, (rem / 1000 % 60) as u32, (days + 4).rem_euclid(7) as u32)
}

pub fn home() -> std::path::PathBuf { std::env::var_os("HOME").map(Into::into).unwrap_or_else(|| "/".into()) }

/// Writes a file readable only by its owner.
pub fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    use std::io::Write;
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir)?; }
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    f.write_all(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_round_trip() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_795_000_000_123), "2026-11-18T11:06:40.123Z");
        assert_eq!(parse_iso("2026-11-18T11:06:40.123Z"), Some(1_795_000_000_123));
        assert_eq!(parse_iso("2026-11-18T06:06:40.123-05:00"), Some(1_795_000_000_123));
        assert_eq!(civil_from_days(days_from_civil(2024, 2, 29)), (2024, 2, 29));
    }

    #[test]
    fn eastern_daylight_time() {
        // 2026: daylight time from March 8 to November 1.
        assert_eq!(eastern_offset_hours(parse_iso("2026-03-08T06:59:00Z").unwrap()), -5);
        assert_eq!(eastern_offset_hours(parse_iso("2026-03-08T07:00:00Z").unwrap()), -4);
        assert_eq!(eastern_offset_hours(parse_iso("2026-11-01T05:59:00Z").unwrap()), -4);
        assert_eq!(eastern_offset_hours(parse_iso("2026-11-01T06:00:00Z").unwrap()), -5);
    }

    #[test]
    fn base64_both_alphabets() {
        assert_eq!(base64(b"hello?>"), "aGVsbG8/Pg==");
        assert_eq!(base64url(b"hello?>"), "aGVsbG8_Pg");
        assert_eq!(unbase64("aGVsbG8_Pg").unwrap(), b"hello?>");
        assert_eq!(unbase64("aGVsbG8/Pg==").unwrap(), b"hello?>");
    }
}
