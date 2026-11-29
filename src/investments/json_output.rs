//! Checks a submission against its JSON schema, for the subset the research schemas use (type, enum, anyOf,
//! properties, required, additionalProperties, items, minItems, maxItems), with Ajv's paths and messages.

use crate::json::Value;

pub struct Problem { pub path: String, pub rule: String, pub message: String }

fn pointer(s: &str) -> String { s.replace('~', "~0").replace('/', "~1") }

fn type_ok(t: &str, v: &Value) -> bool {
    match t {
        "string" => matches!(v, Value::String(_)),
        "number" => matches!(v, Value::Number(n) if n.is_finite()),
        "integer" => matches!(v, Value::Number(n) if n.is_finite() && n.fract() == 0.0),
        "boolean" => matches!(v, Value::Bool(_)),
        "null" => v.is_null(),
        "array" => matches!(v, Value::Array(_)),
        "object" => matches!(v, Value::Object(_)),
        _ => true,
    }
}

fn check(schema: &Value, v: &Value, path: &str, out: &mut Vec<Problem>) {
    let mut push = |p: String, rule: &str, m: String| out.push(Problem { path: p, rule: rule.into(), message: m });
    if let Some(t) = schema.get("type") {
        let types: Vec<String> = match t { Value::String(s) => vec![s.clone()], Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(), _ => vec![] };
        if !types.iter().any(|t| type_ok(t, v)) {
            push(path.into(), "type", format!("must be {}", types.join(",")));
            return;
        }
    }
    if let Some(Value::Array(options)) = schema.get("enum") {
        if !options.iter().any(|o| o == v) { push(path.into(), "enum", "must be equal to one of the allowed values".into()); }
    }
    if let Value::Array(items) = v {
        if let Some(max) = schema.get("maxItems").and_then(Value::as_f64) { if items.len() as f64 > max { push(path.into(), "maxItems", format!("must NOT have more than {max} items")); } }
        if let Some(min) = schema.get("minItems").and_then(Value::as_f64) { if (items.len() as f64) < min { push(path.into(), "minItems", format!("must NOT have fewer than {min} items")); } }
        if let Some(item) = schema.get("items") { for (i, x) in items.iter().enumerate() { check(item, x, &format!("{path}/{i}"), out); } }
    }
    if let Value::Object(m) = v {
        let mut push = |p: String, rule: &str, msg: String| out.push(Problem { path: p, rule: rule.into(), message: msg });
        for r in schema.get("required").and_then(Value::as_array).cloned().unwrap_or_default() {
            if let Some(k) = r.as_str() { if !m.contains_key(k) { push(format!("{path}/{}", pointer(k)), "required", format!("must have required property '{k}'")); } }
        }
        let props = schema.get("properties").and_then(Value::as_object);
        if schema.get("additionalProperties") == Some(&Value::Bool(false)) {
            for k in m.keys() { if !props.is_some_and(|p| p.contains_key(k)) { push(format!("{path}/{}", pointer(k)), "additionalProperties", "must NOT have additional properties".into()); } }
        }
        if let Some(p) = props { for (k, s) in p.iter() { if let Some(x) = m.get(k) { check(s, x, &format!("{path}/{}", pointer(k)), out); } } }
    }
    if let Some(Value::Array(branches)) = schema.get("anyOf") {
        let mut all = Vec::new();
        let mut matched = false;
        for b in branches {
            let mut errors = Vec::new();
            check(b, v, path, &mut errors);
            if errors.is_empty() { matched = true; break; }
            all.extend(errors);
        }
        if !matched { out.extend(all); out.push(Problem { path: path.into(), rule: "anyOf".into(), message: "must match a schema in anyOf".into() }); }
    }
}

pub fn check_schema(schema: &Value, value: &Value) -> Vec<Problem> {
    let mut out = Vec::new();
    check(schema, value, "", &mut out);
    out
}
