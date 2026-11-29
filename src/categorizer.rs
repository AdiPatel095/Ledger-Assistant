//! Transaction categorizer: remembered merchants first, then merchant families, then a hashed sparse linear
//! softmax over tokens, bigrams and character n-grams. It learns only from transactions the user confirmed.
//! Merchant memory keeps each merchant's recent confirmations with their amounts: a merchant always filed one
//! way is trusted (99%); one split by amount (fuel vs snacks at the same station) is decided by the amount when
//! a clean cut separates them, and otherwise stays below the auto-accept bar so it goes to review.
//!
//! Every sum runs in the same order as the JavaScript original and `exp` is the same algorithm JavaScript
//! engines use, so confidences match to the last bit.

pub const DIMENSION: u32 = 16384;
const LEARNING_RATE: f64 = 0.25;
pub const EPOCHS: usize = 80;
const MEMORY_LIMIT: usize = 4000;
const MERCHANT_WINDOW: usize = 40;
const MIN_SIDE: usize = 3;

#[derive(Clone, Debug)]
pub struct Example { pub description: String, pub category: String, pub amount: Option<f64> }

#[derive(Clone, Debug)]
struct Seen { category: String, amount: Option<f64> }

#[derive(Clone, Debug, PartialEq)]
pub struct Prediction { pub category: String, pub confidence: f64, pub source: &'static str }

fn is_letter_or_number(c: char) -> bool { c.is_alphabetic() || c.is_numeric() }

pub fn tokens(description: &str) -> Vec<String> {
    let clean: String = description.to_lowercase().chars().map(|c| if c == ' ' || is_letter_or_number(c) { c } else { ' ' }).collect();
    clean.split(|c: char| c.is_whitespace() || c == '\u{feff}').filter(|p| !p.is_empty()).filter(|part| {
        let digits = part.chars().filter(|c| c.is_numeric()).count();
        let len = part.encode_utf16().count();
        !(digits >= 3 || (digits > 0 && digits == len && len >= 2))
    }).map(str::to_string).collect()
}

pub fn normalize_merchant(description: &str) -> String { tokens(description).into_iter().take(5).collect::<Vec<_>>().join(" ") }

fn hash(value: &str) -> u32 {
    let mut h: u32 = 2166136261;
    for b in value.as_bytes() { h ^= *b as u32; h = h.wrapping_mul(16777619); }
    h % DIMENSION
}

/// Features in the order they were first seen (sums follow that order).
pub fn features(description: &str) -> Vec<(u32, f64)> {
    let mut result: Vec<(u32, f64)> = Vec::new();
    let mut add = |token: &str, weight: f64| {
        let k = hash(token);
        if let Some(slot) = result.iter_mut().find(|(i, _)| *i == k) { slot.1 += weight; } else { result.push((k, weight)); }
    };
    let parts = tokens(description);
    for t in &parts { add(&format!("t:{t}"), 1.0); }
    for w in parts.windows(2) { add(&format!("b:{} {}", w[0], w[1]), 1.0); }
    let padded: Vec<u16> = format!(" {} ", parts.join(" ")).encode_utf16().collect();
    for n in 3..=5 {
        let mut i = 0;
        while i + n <= padded.len() {
            add(&format!("g{n}:{}", String::from_utf16_lossy(&padded[i..i + n])), 0.7);
            i += 1;
        }
    }
    let mut norm = 0.0;
    for (_, v) in &result { norm += v * v; }
    let norm = if norm.sqrt() == 0.0 { 1.0 } else { norm.sqrt() };
    for (_, v) in result.iter_mut() { *v /= norm; }
    result
}

pub struct Categorizer {
    /// Merchant → recent confirmations, least recently used first.
    memory: Vec<(String, Vec<Seen>)>,
    labels: Vec<String>,
    weights: Vec<Vec<f64>>,
    bias: Vec<f64>,
}

impl Categorizer {
    pub fn new(examples: &[Example]) -> Categorizer { Categorizer::with_epochs(examples, EPOCHS) }

    /// Trains from confirmed examples. Later examples win in merchant memory (the user's latest choice).
    pub fn with_epochs(examples: &[Example], epochs: usize) -> Categorizer {
        let mut c = Categorizer { memory: Vec::new(), labels: Vec::new(), weights: Vec::new(), bias: Vec::new() };
        let mut index: std::collections::HashMap<String, ()> = std::collections::HashMap::new();
        for e in examples {
            if e.description.is_empty() || e.category.is_empty() { continue; }
            let key = normalize_merchant(&e.description);
            if !key.is_empty() {
                let mut seen = match c.memory.iter().position(|(k, _)| *k == key) {
                    Some(i) => c.memory.remove(i).1,
                    None => Vec::new(),
                };
                seen.push(Seen { category: e.category.clone(), amount: e.amount });
                if seen.len() > MERCHANT_WINDOW { seen.drain(..seen.len() - MERCHANT_WINDOW); }
                c.memory.push((key.clone(), seen));
                index.insert(key, ());
                if c.memory.len() > MEMORY_LIMIT { c.memory.remove(0); }
            }
            c.label(&e.category);
        }
        let usable: Vec<&Example> = examples.iter().filter(|e| !e.description.is_empty() && !e.category.is_empty()).collect();
        if !usable.is_empty() && !c.labels.is_empty() { c.train(&usable, epochs); }
        c
    }

    pub fn merchants(&self) -> usize { self.memory.len() }
    pub fn label_count(&self) -> usize { self.labels.len() }

    pub fn predict(&self, description: &str, amount: Option<f64>) -> Option<Prediction> {
        let key = normalize_merchant(description);
        if let Some((_, seen)) = self.memory.iter().find(|(k, _)| *k == key) {
            if !seen.is_empty() { return Some(remembered(seen, amount)); }
        }
        let head = key.split(' ').next().unwrap_or("");
        if head.encode_utf16().count() >= 2 {
            let mut counts: Vec<(String, usize)> = Vec::new();
            let mut total = 0;
            let prefix = format!("{head} ");
            for (merchant, list) in &self.memory {
                let category = dominant(list).0;
                if merchant == head || merchant.starts_with(&prefix) {
                    if let Some(c) = counts.iter_mut().find(|(c, _)| *c == category) { c.1 += 1; } else { counts.push((category, 1)); }
                    total += 1;
                }
            }
            let mut best = String::new();
            let mut n = 0;
            for (category, count) in counts { if count > n { best = category; n = count; } }
            if total >= 2 && n as f64 / total as f64 >= 0.9 { return Some(Prediction { category: best, confidence: 0.9, source: "merchant-family" }); }
        }
        if self.labels.is_empty() { return None; }
        let p = self.forward(&features(description));
        let mut best = 0;
        for i in 1..p.len() { if p[i] > p[best] { best = i; } }
        Some(Prediction { category: self.labels[best].clone(), confidence: p[best], source: "linear-model" })
    }

    fn label(&mut self, category: &str) -> usize {
        if let Some(i) = self.labels.iter().position(|l| l == category) { return i; }
        self.labels.push(category.to_string());
        self.weights.push(vec![0.0; DIMENSION as usize]);
        self.bias.push(0.0);
        self.labels.len() - 1
    }

    fn train(&mut self, examples: &[&Example], epochs: usize) {
        let inputs: Vec<(usize, Vec<(u32, f64)>)> = examples.iter().map(|e| (self.label(&e.category), features(&e.description))).collect();
        for pass in 0..epochs {
            let lr = LEARNING_RATE / (1.0 + 0.15 * pass as f64);
            for (y, x) in &inputs {
                let p = self.forward(x);
                for c in 0..self.weights.len() {
                    let g = (p[c] - if c == *y { 1.0 } else { 0.0 }) * lr;
                    if g == 0.0 { continue; }
                    let w = &mut self.weights[c];
                    for (i, v) in x { w[*i as usize] -= g * v; }
                    self.bias[c] -= g;
                }
            }
        }
    }

    fn forward(&self, x: &[(u32, f64)]) -> Vec<f64> {
        let logits: Vec<f64> = self.weights.iter().enumerate().map(|(c, w)| {
            let mut score = self.bias[c];
            for (i, v) in x { score += w[*i as usize] * v; }
            score
        }).collect();
        let max = logits.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let exp: Vec<f64> = logits.iter().map(|l| js_exp(l - max)).collect();
        let total = exp.iter().fold(0.0, |a, b| a + b);
        exp.iter().map(|e| e / total).collect()
    }
}

/// The most common category (ties go to the latest one) and its share.
fn dominant(seen: &[Seen]) -> (String, f64) {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for s in seen {
        if let Some(c) = counts.iter_mut().find(|(c, _)| *c == s.category) { c.1 += 1; } else { counts.push((&s.category, 1)); }
    }
    let last = &seen[seen.len() - 1].category;
    let mut category = last.clone();
    let mut n = 0;
    for (c, k) in counts { if k > n || (k == n && c == last) { category = c.to_string(); n = k; } }
    (category, n as f64 / seen.len() as f64)
}

struct Cut { cut: f64, below: String, above: String, purity: f64 }

/// The best single amount cut between two categories: below → one, at or above → the other.
fn amount_cut(seen: &[Seen]) -> Option<Cut> {
    let mut pts: Vec<(&str, f64)> = seen.iter().filter_map(|s| s.amount.map(|a| (s.category.as_str(), a))).collect();
    pts.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut cats: Vec<&str> = Vec::new();
    for (c, _) in &pts { if !cats.contains(c) { cats.push(c); } }
    if cats.len() != 2 || pts.len() < 2 * MIN_SIDE { return None; }
    let mut best: Option<Cut> = None;
    for i in MIN_SIDE..=pts.len() - MIN_SIDE {
        if pts[i].1 == pts[i - 1].1 { continue; }
        let cut = (pts[i - 1].1 + pts[i].1) / 2.0;
        for (below, above) in [(cats[0], cats[1]), (cats[1], cats[0])] {
            let right = pts[..i].iter().filter(|p| p.0 == below).count() + pts[i..].iter().filter(|p| p.0 == above).count();
            let purity = right as f64 / pts.len() as f64;
            if best.as_ref().is_none_or(|b| purity > b.purity) { best = Some(Cut { cut, below: below.into(), above: above.into(), purity }); }
        }
    }
    best
}

/// A known merchant: trusted when filed one way; decided by amount when split cleanly; else reviewed.
fn remembered(seen: &[Seen], amount: Option<f64>) -> Prediction {
    let top = dominant(seen);
    if top.1 == 1.0 { return Prediction { category: top.0, confidence: 0.99, source: "merchant-memory" }; }
    if let (Some(split), Some(a)) = (amount_cut(seen), amount) {
        if split.purity >= 0.97 {
            return Prediction { category: if a < split.cut { split.below } else { split.above }, confidence: split.purity.min(0.99), source: "merchant-memory" };
        }
    }
    let near: Vec<Seen> = match amount {
        Some(a) => {
            let mut with: Vec<Seen> = seen.iter().filter(|s| s.amount.is_some()).cloned().collect();
            with.sort_by(|x, y| (x.amount.unwrap() - a).abs().partial_cmp(&(y.amount.unwrap() - a).abs()).unwrap_or(std::cmp::Ordering::Equal));
            with.truncate(5);
            with
        }
        None => Vec::new(),
    };
    let vote = dominant(if near.is_empty() { seen } else { &near });
    Prediction { category: vote.0, confidence: (vote.1 * top.1 + 0.3).min(0.9), source: "merchant-memory" }
}

/// `Math.exp` as JavaScript engines compute it (fdlibm's e_exp.c), so softmax results are bit-identical.
pub fn js_exp(x: f64) -> f64 {
    const HALF: [f64; 2] = [0.5, -0.5];
    const O_THRESHOLD: f64 = 7.09782712893383973096e+02;
    const U_THRESHOLD: f64 = -7.45133219101941108420e+02;
    const LN2_HI: [f64; 2] = [6.93147180369123816490e-01, -6.93147180369123816490e-01];
    const LN2_LO: [f64; 2] = [1.90821492927058770002e-10, -1.90821492927058770002e-10];
    const INVLN2: f64 = 1.44269504088896338700e+00;
    const P1: f64 = 1.66666666666666019037e-01;
    const P2: f64 = -2.77777777770155933842e-03;
    const P3: f64 = 6.61375632143793436117e-05;
    const P4: f64 = -1.65339022054652515390e-06;
    const P5: f64 = 4.13813679705723846039e-08;
    const E: f64 = std::f64::consts::E;
    const HUGE: f64 = 1.0e+300;
    const TWOM1000: f64 = 9.33263618503218878990e-302;
    const TWO1023: f64 = 8.988465674311579539e307;

    let bits = x.to_bits();
    let mut hx = (bits >> 32) as u32;
    let xsb = ((hx >> 31) & 1) as usize;
    hx &= 0x7FFF_FFFF;
    let mut x = x;
    let (mut hi, mut lo) = (0.0, 0.0);
    let mut k: i32 = 0;
    if hx >= 0x4086_2E42 {
        if hx >= 0x7FF0_0000 {
            let lx = bits as u32;
            if ((hx & 0xFFFFF) | lx) != 0 { return x + x; }
            return if xsb == 0 { x } else { 0.0 };
        }
        if x > O_THRESHOLD { return HUGE * HUGE; }
        if x < U_THRESHOLD { return TWOM1000 * TWOM1000; }
    }
    if hx > 0x3FD6_2E42 {
        if hx < 0x3FF0_A2B2 {
            if x == 1.0 { return E; }
            hi = x - LN2_HI[xsb];
            lo = LN2_LO[xsb];
            k = 1 - xsb as i32 - xsb as i32;
        } else {
            k = (INVLN2 * x + HALF[xsb]) as i32;
            let t = k as f64;
            hi = x - t * LN2_HI[0];
            lo = t * LN2_LO[0];
        }
        x = hi - lo;
    } else if hx < 0x3E30_0000 {
        if HUGE + x > 1.0 { return 1.0 + x; }
    } else {
        k = 0;
    }
    let t = x * x;
    let twopk = if k >= -1021 { f64::from_bits(((0x3FF0_0000u32 as i64 + ((k as i64) << 20)) as u64) << 32) } else { f64::from_bits(((0x3FF0_0000u32 as i64 + (((k + 1000) as i64) << 20)) as u64) << 32) };
    let c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    if k == 0 { return 1.0 - ((x * c) / (c - 2.0) - x); }
    let y = 1.0 - ((lo - (x * c) / (2.0 - c)) - hi);
    if k >= -1021 {
        if k == 1024 { return y * 2.0 * TWO1023; }
        y * twopk
    } else {
        y * twopk * TWOM1000
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ex(d: &str, c: &str) -> Example { Example { description: d.into(), category: c.into(), amount: None } }
    fn exa(d: &str, c: &str, a: f64) -> Example { Example { description: d.into(), category: c.into(), amount: Some(a) } }

    #[test]
    fn memory_family_and_model() {
        assert_eq!(normalize_merchant("WHOLE FOODS MARKET #10265 SEATTLE WA 98101"), "whole foods market seattle wa");
        let c = Categorizer::new(&[
            ex("Whole Foods Market", "food"), ex("Trader Joes", "food"), ex("Safeway Grocery", "food"),
            ex("Shell Oil 1234", "gas"), ex("Chevron Station", "gas"), ex("Exxon Mobil", "gas"),
            ex("Uber Trip", "transport"), ex("Uber Ride", "transport"),
        ]);
        assert_eq!(c.predict("Trader Joes", None), Some(Prediction { category: "food".into(), confidence: 0.99, source: "merchant-memory" }));
        assert_eq!(c.predict("UBER EATS", None).unwrap().source, "merchant-family");
        assert_eq!(c.predict("Whole Foods Mkt Downtown", None).unwrap().category, "food");
        assert!(Categorizer::new(&[]).predict("anything", None).is_none());
    }

    #[test]
    fn split_by_amount() {
        let mut list: Vec<Example> = [4.0, 6.0, 3.0, 8.0, 5.0].iter().map(|a| exa("GasMart", "snacks", *a)).collect();
        list.extend([32.0, 41.0, 28.0, 35.0].iter().map(|a| exa("GasMart", "fuel", *a)));
        list.push(exa("Chipotle", "food", 12.0));
        list.extend([10.0, 900.0, 15.0, 1200.0].iter().enumerate().map(|(i, a)| exa("Mixed Shop", if i % 2 == 1 { "big" } else { "small" }, *a)));
        list.push(exa("Mixed Shop", "big", 11.0));
        let c = Categorizer::new(&list);
        assert_eq!(c.predict("GasMart #88", Some(4.5)), Some(Prediction { category: "snacks".into(), confidence: 0.99, source: "merchant-memory" }));
        assert_eq!(c.predict("GasMart", Some(38.0)).unwrap().category, "fuel");
        assert_eq!(c.predict("Chipotle", Some(99.0)).unwrap().confidence, 0.99);
        assert!(c.predict("Mixed Shop", Some(12.0)).unwrap().confidence < 0.97);
    }

    #[test]
    fn exp_matches_javascript() {
        // Values from V8's Math.exp (node -p "Math.exp(x).toString()").
        let cases = include_str!("../tests/fixtures/js-exp.txt");
        let mut n = 0;
        for line in cases.lines().filter(|l| !l.is_empty()) {
            let (x, want) = line.split_once(' ').unwrap();
            let x: f64 = x.parse().unwrap();
            let want: f64 = want.parse().unwrap();
            assert_eq!(js_exp(x).to_bits(), want.to_bits(), "exp({x})");
            n += 1;
        }
        assert!(n > 1000);
    }
}
