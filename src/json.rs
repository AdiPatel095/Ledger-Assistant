//! JSON values, parsing and writing. Objects keep their keys in insertion order and numbers are written the
//! way JavaScript writes them, so what the server stores and sends is byte-for-byte what the Node server did.

use std::fmt::Write as _;

#[derive(Clone, Debug, PartialEq, Default)]
pub enum Value {
    #[default]
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Value>),
    Object(Map),
}

/// An object: keys in the order they were first set.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Map(pub Vec<(String, Value)>);

impl Map {
    pub fn new() -> Self { Map(Vec::new()) }
    pub fn get(&self, key: &str) -> Option<&Value> { self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v) }
    pub fn get_mut(&mut self, key: &str) -> Option<&mut Value> { self.0.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v) }
    pub fn contains_key(&self, key: &str) -> bool { self.0.iter().any(|(k, _)| k == key) }
    /// Sets a key; an existing key keeps its place, like assigning to a JavaScript object. As in JavaScript,
    /// keys that are array indices ("2028", "0") come first in ascending order, then the rest as added.
    pub fn insert(&mut self, key: impl Into<String>, value: impl Into<Value>) {
        let key = key.into();
        let value = value.into();
        if let Some(slot) = self.get_mut(&key) { *slot = value; return; }
        match index_key(&key) {
            Some(n) => {
                let at = self.0.iter().position(|(k, _)| index_key(k).is_none_or(|m| m > n)).unwrap_or(self.0.len());
                self.0.insert(at, (key, value));
            }
            None => self.0.push((key, value)),
        }
    }
    pub fn remove(&mut self, key: &str) -> Option<Value> {
        let i = self.0.iter().position(|(k, _)| k == key)?;
        Some(self.0.remove(i).1)
    }
    pub fn keys(&self) -> impl Iterator<Item = &String> { self.0.iter().map(|(k, _)| k) }
    pub fn iter(&self) -> impl Iterator<Item = (&String, &Value)> { self.0.iter().map(|(k, v)| (k, v)) }
    pub fn len(&self) -> usize { self.0.len() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
}

/// A canonical array index (what JavaScript orders first among an object's keys).
fn index_key(k: &str) -> Option<u32> {
    if k.is_empty() || k.len() > 10 || (k.len() > 1 && k.starts_with('0')) || !k.bytes().all(|b| b.is_ascii_digit()) { return None; }
    k.parse::<u64>().ok().filter(|n| *n < u32::MAX as u64).map(|n| n as u32)
}

impl Value {
    pub fn obj() -> Value { Value::Object(Map::new()) }
    pub fn get(&self, key: &str) -> Option<&Value> { if let Value::Object(m) = self { m.get(key) } else { None } }
    pub fn get_mut(&mut self, key: &str) -> Option<&mut Value> { if let Value::Object(m) = self { m.get_mut(key) } else { None } }
    pub fn at(&self, i: usize) -> Option<&Value> { if let Value::Array(a) = self { a.get(i) } else { None } }
    pub fn as_str(&self) -> Option<&str> { if let Value::String(s) = self { Some(s) } else { None } }
    pub fn as_f64(&self) -> Option<f64> { if let Value::Number(n) = self { Some(*n) } else { None } }
    pub fn as_i64(&self) -> Option<i64> { self.as_f64().filter(|n| n.fract() == 0.0 && n.is_finite()).map(|n| n as i64) }
    pub fn as_bool(&self) -> Option<bool> { if let Value::Bool(b) = self { Some(*b) } else { None } }
    pub fn as_array(&self) -> Option<&Vec<Value>> { if let Value::Array(a) = self { Some(a) } else { None } }
    pub fn as_array_mut(&mut self) -> Option<&mut Vec<Value>> { if let Value::Array(a) = self { Some(a) } else { None } }
    pub fn as_object(&self) -> Option<&Map> { if let Value::Object(m) = self { Some(m) } else { None } }
    pub fn as_object_mut(&mut self) -> Option<&mut Map> { if let Value::Object(m) = self { Some(m) } else { None } }
    pub fn is_null(&self) -> bool { matches!(self, Value::Null) }
    pub fn is_object(&self) -> bool { matches!(self, Value::Object(_)) }
    pub fn str_or<'a>(&'a self, key: &str, fallback: &'a str) -> &'a str { self.get(key).and_then(Value::as_str).unwrap_or(fallback) }
    /// Sets `key` on an object (no-op on other values).
    pub fn set(&mut self, key: impl Into<String>, value: impl Into<Value>) {
        if let Value::Object(m) = self { m.insert(key, value.into()); }
    }
    /// JavaScript truthiness.
    pub fn truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => *n != 0.0 && !n.is_nan(),
            Value::String(s) => !s.is_empty(),
            _ => true,
        }
    }
    pub fn to_json(&self) -> String { let mut s = String::new(); write_value(&mut s, self, None, 0); s }
    pub fn to_json_pretty(&self) -> String { let mut s = String::new(); write_value(&mut s, self, Some(2), 0); s }
}

impl From<&str> for Value { fn from(s: &str) -> Self { Value::String(s.to_string()) } }
impl From<String> for Value { fn from(s: String) -> Self { Value::String(s) } }
impl From<&String> for Value { fn from(s: &String) -> Self { Value::String(s.clone()) } }
impl From<bool> for Value { fn from(b: bool) -> Self { Value::Bool(b) } }
impl From<f64> for Value { fn from(n: f64) -> Self { Value::Number(n) } }
impl From<i64> for Value { fn from(n: i64) -> Self { Value::Number(n as f64) } }
impl From<i32> for Value { fn from(n: i32) -> Self { Value::Number(n as f64) } }
impl From<u64> for Value { fn from(n: u64) -> Self { Value::Number(n as f64) } }
impl From<usize> for Value { fn from(n: usize) -> Self { Value::Number(n as f64) } }
impl From<Map> for Value { fn from(m: Map) -> Self { Value::Object(m) } }
impl From<Vec<Value>> for Value { fn from(a: Vec<Value>) -> Self { Value::Array(a) } }
impl<T: Into<Value>> From<Option<T>> for Value { fn from(o: Option<T>) -> Self { o.map(Into::into).unwrap_or(Value::Null) } }

/// `obj!{"a" => 1, "b" => "x"}` builds an object in that key order.
#[macro_export]
macro_rules! obj {
    () => { $crate::json::Value::Object($crate::json::Map::new()) };
    ($($k:expr => $v:expr),+ $(,)?) => {{
        let mut m = $crate::json::Map::new();
        $( m.insert($k, $crate::json::Value::from($v)); )+
        $crate::json::Value::Object(m)
    }};
}

/// `String(value)`.
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => js_number(*n),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Object(_) => "[object Object]".into(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
    }
}

// ---------------------------------------------------------------------------------------------------------
// Writing

/// A number as JavaScript's `String(n)` writes it (and `JSON.stringify`, which writes non-finite as null).
pub fn js_number(n: f64) -> String {
    if n.is_nan() { return "NaN".into(); }
    if n.is_infinite() { return if n > 0.0 { "Infinity".into() } else { "-Infinity".into() }; }
    if n == 0.0 { return "0".into(); }
    let negative = n < 0.0;
    // Shortest digits that read back as the same number, and the decimal exponent.
    let sci = format!("{:e}", n.abs());
    let (mantissa, exp) = sci.split_once('e').unwrap();
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let e: i32 = exp.parse().unwrap();
    let k = digits.len() as i32;
    let nexp = e + 1; // value = 0.digits × 10^nexp
    let mut out = String::new();
    if negative { out.push('-'); }
    if k <= nexp && nexp <= 21 {
        out.push_str(&digits);
        for _ in 0..(nexp - k) { out.push('0'); }
    } else if 0 < nexp && nexp <= 21 {
        out.push_str(&digits[..nexp as usize]);
        out.push('.');
        out.push_str(&digits[nexp as usize..]);
    } else if -6 < nexp && nexp <= 0 {
        out.push_str("0.");
        for _ in 0..(-nexp) { out.push('0'); }
        out.push_str(&digits);
    } else {
        let e1 = nexp - 1;
        out.push_str(&digits[..1]);
        if k > 1 { out.push('.'); out.push_str(&digits[1..]); }
        out.push('e');
        out.push(if e1 < 0 { '-' } else { '+' });
        out.push_str(&e1.abs().to_string());
    }
    out
}

pub fn write_string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => { let _ = write!(out, "\\u{:04x}", c as u32); }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_value(out: &mut String, v: &Value, indent: Option<usize>, depth: usize) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => { if n.is_finite() { out.push_str(&js_number(*n)) } else { out.push_str("null") } }
        Value::String(s) => write_string(out, s),
        Value::Array(a) => {
            if a.is_empty() { out.push_str("[]"); return; }
            out.push('[');
            for (i, item) in a.iter().enumerate() {
                if i > 0 { out.push(','); }
                newline(out, indent, depth + 1);
                write_value(out, item, indent, depth + 1);
            }
            newline(out, indent, depth);
            out.push(']');
        }
        Value::Object(m) => {
            if m.is_empty() { out.push_str("{}"); return; }
            out.push('{');
            for (i, (k, item)) in m.0.iter().enumerate() {
                if i > 0 { out.push(','); }
                newline(out, indent, depth + 1);
                write_string(out, k);
                out.push(':');
                if indent.is_some() { out.push(' '); }
                write_value(out, item, indent, depth + 1);
            }
            newline(out, indent, depth);
            out.push('}');
        }
    }
}

fn newline(out: &mut String, indent: Option<usize>, depth: usize) {
    if let Some(n) = indent {
        out.push('\n');
        for _ in 0..n * depth { out.push(' '); }
    }
}

// ---------------------------------------------------------------------------------------------------------
// Parsing

#[derive(Debug)]
pub struct ParseError(pub String);

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.0) }
}

pub fn parse(text: &str) -> Result<Value, ParseError> {
    let mut p = Parser { b: text.as_bytes(), i: 0, depth: 0 };
    p.ws();
    let v = p.value()?;
    p.ws();
    if p.i != p.b.len() { return Err(p.err("unexpected text after JSON")); }
    Ok(v)
}

struct Parser<'a> { b: &'a [u8], i: usize, depth: usize }

impl Parser<'_> {
    fn err(&self, what: &str) -> ParseError { ParseError(format!("{what} at position {}", self.i)) }
    fn ws(&mut self) { while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\n' | b'\r' | b'\t') { self.i += 1; } }
    fn value(&mut self) -> Result<Value, ParseError> {
        if self.i >= self.b.len() { return Err(self.err("unexpected end of JSON")); }
        match self.b[self.i] {
            b'{' => {
                self.depth += 1;
                if self.depth > 512 { return Err(self.err("too deep")); }
                self.i += 1;
                let mut m = Map::new();
                self.ws();
                if self.peek() == Some(b'}') { self.i += 1; self.depth -= 1; return Ok(Value::Object(m)); }
                loop {
                    self.ws();
                    if self.peek() != Some(b'"') { return Err(self.err("expected a key")); }
                    let k = self.string()?;
                    self.ws();
                    if self.peek() != Some(b':') { return Err(self.err("expected ':'")); }
                    self.i += 1;
                    self.ws();
                    let v = self.value()?;
                    // JSON.parse keeps the last value for a repeated key, at the first key's place.
                    m.insert(k, v);
                    self.ws();
                    match self.peek() {
                        Some(b',') => { self.i += 1; }
                        Some(b'}') => { self.i += 1; break; }
                        _ => return Err(self.err("expected ',' or '}'")),
                    }
                }
                self.depth -= 1;
                Ok(Value::Object(m))
            }
            b'[' => {
                self.depth += 1;
                if self.depth > 512 { return Err(self.err("too deep")); }
                self.i += 1;
                let mut a = Vec::new();
                self.ws();
                if self.peek() == Some(b']') { self.i += 1; self.depth -= 1; return Ok(Value::Array(a)); }
                loop {
                    self.ws();
                    a.push(self.value()?);
                    self.ws();
                    match self.peek() {
                        Some(b',') => { self.i += 1; }
                        Some(b']') => { self.i += 1; break; }
                        _ => return Err(self.err("expected ',' or ']'")),
                    }
                }
                self.depth -= 1;
                Ok(Value::Array(a))
            }
            b'"' => Ok(Value::String(self.string()?)),
            b't' => self.word("true", Value::Bool(true)),
            b'f' => self.word("false", Value::Bool(false)),
            b'n' => self.word("null", Value::Null),
            _ => self.number(),
        }
    }
    fn peek(&self) -> Option<u8> { self.b.get(self.i).copied() }
    fn word(&mut self, w: &str, v: Value) -> Result<Value, ParseError> {
        if self.b[self.i..].starts_with(w.as_bytes()) { self.i += w.len(); Ok(v) } else { Err(self.err("unexpected token")) }
    }
    fn number(&mut self) -> Result<Value, ParseError> {
        let start = self.i;
        if self.peek() == Some(b'-') { self.i += 1; }
        match self.peek() {
            Some(b'0') => { self.i += 1; }
            Some(b'1'..=b'9') => { while matches!(self.peek(), Some(b'0'..=b'9')) { self.i += 1; } }
            _ => return Err(self.err("unexpected token")),
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) { return Err(self.err("bad number")); }
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.i += 1; }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) { self.i += 1; }
            if !matches!(self.peek(), Some(b'0'..=b'9')) { return Err(self.err("bad number")); }
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.i += 1; }
        }
        let text = std::str::from_utf8(&self.b[start..self.i]).unwrap();
        text.parse::<f64>().map(Value::Number).map_err(|_| self.err("bad number"))
    }
    fn hex4(&mut self) -> Result<u32, ParseError> {
        if self.i + 4 > self.b.len() { return Err(self.err("bad escape")); }
        let h = std::str::from_utf8(&self.b[self.i..self.i + 4]).map_err(|_| self.err("bad escape"))?;
        let v = u32::from_str_radix(h, 16).map_err(|_| self.err("bad escape"))?;
        self.i += 4;
        Ok(v)
    }
    fn string(&mut self) -> Result<String, ParseError> {
        self.i += 1;
        let mut out = String::new();
        loop {
            let start = self.i;
            while self.i < self.b.len() && self.b[self.i] != b'"' && self.b[self.i] != b'\\' && self.b[self.i] >= 0x20 { self.i += 1; }
            out.push_str(std::str::from_utf8(&self.b[start..self.i]).map_err(|_| self.err("bad UTF-8"))?);
            match self.peek() {
                Some(b'"') => { self.i += 1; return Ok(out); }
                Some(b'\\') => {
                    self.i += 1;
                    let c = self.peek().ok_or_else(|| self.err("bad escape"))?;
                    self.i += 1;
                    match c {
                        b'"' => out.push('"'), b'\\' => out.push('\\'), b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'), b'f' => out.push('\u{c}'), b'n' => out.push('\n'), b'r' => out.push('\r'), b't' => out.push('\t'),
                        b'u' => {
                            let hi = self.hex4()?;
                            let code = if (0xD800..0xDC00).contains(&hi) && self.b[self.i..].starts_with(b"\\u") {
                                let save = self.i;
                                self.i += 2;
                                let lo = self.hex4()?;
                                if (0xDC00..0xE000).contains(&lo) { 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00) } else { self.i = save; 0xFFFD }
                            } else if (0xD800..0xE000).contains(&hi) { 0xFFFD } else { hi };
                            out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                        }
                        _ => return Err(self.err("bad escape")),
                    }
                }
                _ => return Err(self.err("unterminated string")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_like_javascript() {
        let cases = [
            (0.1, "0.1"), (1.0, "1"), (-2.5, "-2.5"), (1e21, "1e+21"), (1e20, "100000000000000000000"), (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"), (123456.789, "123456.789"), (1774310400000.0, "1774310400000"), (5e-324, "5e-324"),
            (0.1 + 0.2, "0.30000000000000004"), (-0.0, "0"), (1.7976931348623157e308, "1.7976931348623157e+308"), (12.5e-3, "0.0125"),
        ];
        for (n, want) in cases { assert_eq!(js_number(n), want, "{n}"); }
    }

    #[test]
    fn round_trip_keeps_order() {
        let text = r#"{"b":1,"a":[true,null,"x\né😀"],"c":{"z":1.25,"y":-3}}"#;
        let v = parse(text).unwrap();
        assert_eq!(v.to_json(), r#"{"b":1,"a":[true,null,"x\né😀"],"c":{"z":1.25,"y":-3}}"#);
    }

    #[test]
    fn repeated_keys_keep_the_last_value() {
        assert_eq!(parse(r#"{"a":1,"b":2,"a":3}"#).unwrap().to_json(), r#"{"a":3,"b":2}"#);
    }

    #[test]
    fn index_keys_first_like_javascript() {
        assert_eq!(parse(r#"{"2027-03":1,"2028":2,"b":3,"10":4,"02":5}"#).unwrap().to_json(), r#"{"10":4,"2028":2,"2027-03":1,"b":3,"02":5}"#);
    }

    #[test]
    fn rejects_bad_json() {
        for bad in ["", "{", "[1,]", "{\"a\" 1}", "01", "\"abc", "tru", "1 2"] { assert!(parse(bad).is_err(), "{bad}"); }
    }
}
