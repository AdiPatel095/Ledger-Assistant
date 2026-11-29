//! Regular expressions with JavaScript's syntax and meaning, for the code ported from the Node server
//! (statement reading, research validation). A backtracking matcher over characters.
//!
//! Supported: literals and escapes (`\d \D \s \S \w \W \b \B \n \r \t \f \v \0 \xHH \uHHHH \u{…}`), `.`,
//! classes with ranges and negation, `^ $` (multiline with `m`), groups (capturing, `(?:…)`, named
//! `(?<name>…)`), lookahead `(?=…) (?!…)`, lookbehind `(?<=…) (?<!…)` of fixed text, alternation, greedy and
//! lazy quantifiers `* + ? {n} {n,} {n,m}`, back references `\1`, Unicode properties `\p{L} \p{N} \p{P}
//! \p{Lu} \p{Ll}` and flags `g i m s u y`.

use std::collections::HashMap;

#[derive(Clone, Debug)]
enum Node {
    Char(char),
    Any,
    Class(Vec<ClassItem>, bool),
    Start,
    End,
    WordBoundary(bool),
    Group(Box<Node>, Option<usize>),
    Look(Box<Node>, bool, bool),
    Concat(Vec<Node>),
    Alt(Vec<Node>),
    Repeat(Box<Node>, usize, usize, bool),
    BackRef(usize),
}

#[derive(Clone, Debug)]
enum ClassItem { Range(char, char), Digit(bool), Space(bool), Word(bool), Prop(String, bool) }

#[derive(Clone, Debug)]
pub struct Regex {
    node: Node,
    groups: usize,
    names: HashMap<String, usize>,
    pub global: bool,
    icase: bool,
    multiline: bool,
    dot_all: bool,
    sticky: bool,
    pub source: String,
}

#[derive(Debug)]
pub struct RegexError(pub String);

struct Parser<'a> { c: Vec<char>, i: usize, groups: usize, names: HashMap<String, usize>, _s: &'a str }

impl Parser<'_> {
    fn peek(&self) -> Option<char> { self.c.get(self.i).copied() }
    fn eat(&mut self, ch: char) -> bool { if self.peek() == Some(ch) { self.i += 1; true } else { false } }
    fn err<T>(&self, m: &str) -> Result<T, RegexError> { Err(RegexError(format!("{m} at {}", self.i))) }

    fn alt(&mut self) -> Result<Node, RegexError> {
        let mut options = vec![self.concat()?];
        while self.eat('|') { options.push(self.concat()?); }
        Ok(if options.len() == 1 { options.pop().unwrap() } else { Node::Alt(options) })
    }

    fn concat(&mut self) -> Result<Node, RegexError> {
        let mut items = Vec::new();
        while let Some(ch) = self.peek() {
            if ch == '|' || ch == ')' { break; }
            let atom = self.atom()?;
            let atom = self.quantified(atom)?;
            items.push(atom);
        }
        Ok(Node::Concat(items))
    }

    fn quantified(&mut self, atom: Node) -> Result<Node, RegexError> {
        let (min, max) = match self.peek() {
            Some('*') => { self.i += 1; (0, usize::MAX) }
            Some('+') => { self.i += 1; (1, usize::MAX) }
            Some('?') => { self.i += 1; (0, 1) }
            Some('{') => {
                let save = self.i;
                self.i += 1;
                let a = self.number();
                let (min, max) = match (a, self.peek()) {
                    (Some(a), Some('}')) => { self.i += 1; (a, a) }
                    (Some(a), Some(',')) => {
                        self.i += 1;
                        let b = self.number();
                        if !self.eat('}') { self.i = save; return Ok(atom_literal_brace(atom, self)); }
                        (a, b.unwrap_or(usize::MAX))
                    }
                    _ => { self.i = save; return Ok(atom_literal_brace(atom, self)); }
                };
                (min, max)
            }
            _ => return Ok(atom),
        };
        let lazy = self.eat('?');
        Ok(Node::Repeat(Box::new(atom), min, max, lazy))
    }

    fn number(&mut self) -> Option<usize> {
        let start = self.i;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) { self.i += 1; }
        if start == self.i { None } else { self.c[start..self.i].iter().collect::<String>().parse().ok() }
    }

    fn atom(&mut self) -> Result<Node, RegexError> {
        let ch = self.peek().unwrap();
        self.i += 1;
        Ok(match ch {
            '.' => Node::Any,
            '^' => Node::Start,
            '$' => Node::End,
            '(' => {
                if self.eat('?') {
                    if self.eat(':') { let n = self.alt()?; self.close()?; Node::Group(Box::new(n), None) }
                    else if self.eat('=') { let n = self.alt()?; self.close()?; Node::Look(Box::new(n), true, false) }
                    else if self.eat('!') { let n = self.alt()?; self.close()?; Node::Look(Box::new(n), false, false) }
                    else if self.eat('<') {
                        if self.eat('=') { let n = self.alt()?; self.close()?; Node::Look(Box::new(n), true, true) }
                        else if self.eat('!') { let n = self.alt()?; self.close()?; Node::Look(Box::new(n), false, true) }
                        else {
                            let mut name = String::new();
                            while let Some(c) = self.peek() { self.i += 1; if c == '>' { break; } name.push(c); }
                            self.groups += 1;
                            let idx = self.groups;
                            self.names.insert(name, idx);
                            let n = self.alt()?;
                            self.close()?;
                            Node::Group(Box::new(n), Some(idx))
                        }
                    } else { return self.err("unsupported group"); }
                } else {
                    self.groups += 1;
                    let idx = self.groups;
                    let n = self.alt()?;
                    self.close()?;
                    Node::Group(Box::new(n), Some(idx))
                }
            }
            '[' => self.class()?,
            '\\' => self.escape(false)?,
            c => Node::Char(c),
        })
    }

    fn close(&mut self) -> Result<(), RegexError> { if self.eat(')') { Ok(()) } else { self.err("missing )") } }

    fn hex(&mut self, n: usize) -> Option<u32> {
        if self.i + n > self.c.len() { return None; }
        let s: String = self.c[self.i..self.i + n].iter().collect();
        let v = u32::from_str_radix(&s, 16).ok()?;
        self.i += n;
        Some(v)
    }

    fn escape(&mut self, in_class: bool) -> Result<Node, RegexError> {
        let Some(ch) = self.peek() else { return self.err("trailing \\") };
        self.i += 1;
        Ok(match ch {
            'd' => Node::Class(vec![ClassItem::Digit(false)], false),
            'D' => Node::Class(vec![ClassItem::Digit(true)], false),
            's' => Node::Class(vec![ClassItem::Space(false)], false),
            'S' => Node::Class(vec![ClassItem::Space(true)], false),
            'w' => Node::Class(vec![ClassItem::Word(false)], false),
            'W' => Node::Class(vec![ClassItem::Word(true)], false),
            'b' if !in_class => Node::WordBoundary(true),
            'B' if !in_class => Node::WordBoundary(false),
            'b' => Node::Char('\u{8}'),
            'n' => Node::Char('\n'), 'r' => Node::Char('\r'), 't' => Node::Char('\t'), 'f' => Node::Char('\u{c}'), 'v' => Node::Char('\u{b}'),
            '0' => Node::Char('\0'),
            'x' => Node::Char(char::from_u32(self.hex(2).unwrap_or(0)).unwrap_or('\0')),
            'u' => {
                if self.eat('{') {
                    let start = self.i;
                    while self.peek().is_some_and(|c| c != '}') { self.i += 1; }
                    let s: String = self.c[start..self.i].iter().collect();
                    self.i += 1;
                    Node::Char(char::from_u32(u32::from_str_radix(&s, 16).unwrap_or(0xFFFD)).unwrap_or('\u{FFFD}'))
                } else {
                    let hi = self.hex(4).unwrap_or(0);
                    if (0xD800..0xDC00).contains(&hi) && self.c.get(self.i) == Some(&'\\') && self.c.get(self.i + 1) == Some(&'u') {
                        let save = self.i;
                        self.i += 2;
                        let lo = self.hex(4).unwrap_or(0);
                        if (0xDC00..0xE000).contains(&lo) { Node::Char(char::from_u32(0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00)).unwrap()) } else { self.i = save; Node::Char('\u{FFFD}') }
                    } else { Node::Char(char::from_u32(hi).unwrap_or('\u{FFFD}')) }
                }
            }
            'p' | 'P' => {
                if !self.eat('{') { return Ok(Node::Char(ch)); }
                let start = self.i;
                while self.peek().is_some_and(|c| c != '}') { self.i += 1; }
                let s: String = self.c[start..self.i].iter().collect();
                self.i += 1;
                Node::Class(vec![ClassItem::Prop(s, ch == 'P')], false)
            }
            c if c.is_ascii_digit() && !in_class => {
                let mut n = c.to_digit(10).unwrap() as usize;
                while self.peek().is_some_and(|d| d.is_ascii_digit()) { n = n * 10 + self.peek().unwrap().to_digit(10).unwrap() as usize; self.i += 1; }
                Node::BackRef(n)
            }
            c => Node::Char(c),
        })
    }

    fn class(&mut self) -> Result<Node, RegexError> {
        let negate = self.eat('^');
        let mut items = Vec::new();
        let mut first = true;
        loop {
            let Some(ch) = self.peek() else { return self.err("missing ]") };
            if ch == ']' && !first { self.i += 1; break; }
            if ch == ']' { self.i += 1; break; }
            first = false;
            self.i += 1;
            let lo = if ch == '\\' {
                match self.escape(true)? {
                    Node::Char(c) => c,
                    Node::Class(mut inner, _) => { items.append(&mut inner); continue; }
                    _ => continue,
                }
            } else { ch };
            if self.peek() == Some('-') && self.c.get(self.i + 1).is_some_and(|c| *c != ']') {
                self.i += 1;
                let hc = self.peek().unwrap();
                self.i += 1;
                let hi = if hc == '\\' { match self.escape(true)? { Node::Char(c) => c, _ => { items.push(ClassItem::Range(lo, lo)); items.push(ClassItem::Range('-', '-')); continue; } } } else { hc };
                items.push(ClassItem::Range(lo, hi));
            } else {
                items.push(ClassItem::Range(lo, lo));
            }
        }
        Ok(Node::Class(items, negate))
    }
}

/// `{` not followed by a valid quantifier is a literal brace (outside unicode mode, as JavaScript reads it).
fn atom_literal_brace(atom: Node, p: &mut Parser) -> Node {
    p.i += 1;
    Node::Concat(vec![atom, Node::Char('{')])
}

fn is_word(c: char) -> bool { c.is_ascii_alphanumeric() || c == '_' }
fn is_space(c: char) -> bool { matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{a0}' | '\u{feff}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}') }

fn is_punct(c: char) -> bool {
    if c.is_ascii() { return c.is_ascii_punctuation() && !"$+<=>^`|~".contains(c); }
    matches!(c, '\u{a1}' | '\u{a7}' | '\u{ab}' | '\u{b6}' | '\u{b7}' | '\u{bb}' | '\u{bf}' | '\u{2010}'..='\u{2027}' | '\u{2030}'..='\u{205e}' | '\u{3001}'..='\u{3003}' | '\u{3008}'..='\u{3011}' | '\u{3014}'..='\u{301f}')
}

fn prop(name: &str, c: char) -> bool {
    match name {
        "L" | "Letter" | "Alphabetic" | "Alpha" => c.is_alphabetic(),
        "Lu" | "Uppercase_Letter" => c.is_uppercase(),
        "Ll" | "Lowercase_Letter" => c.is_lowercase(),
        "N" | "Number" => c.is_numeric(),
        "Nd" | "Decimal_Number" => c.is_numeric() && c.to_digit(10).is_some() || ('\u{660}'..='\u{669}').contains(&c),
        "P" | "Punctuation" => is_punct(c),
        "Z" | "White_Space" | "Zs" => c.is_whitespace(),
        _ => false,
    }
}

fn fold(c: char) -> char {
    let mut l = c.to_lowercase();
    match (l.next(), l.next()) { (Some(x), None) => x, _ => c }
}

impl ClassItem {
    fn matches(&self, c: char, icase: bool) -> bool {
        match self {
            ClassItem::Range(lo, hi) => {
                if *lo <= c && c <= *hi { return true; }
                if icase {
                    let f = fold(c);
                    let u = c.to_uppercase().next().unwrap_or(c);
                    return (*lo <= f && f <= *hi) || (*lo <= u && u <= *hi) || (lo == hi && fold(*lo) == f);
                }
                false
            }
            ClassItem::Digit(neg) => c.is_ascii_digit() != *neg,
            ClassItem::Space(neg) => is_space(c) != *neg,
            ClassItem::Word(neg) => is_word(c) != *neg,
            ClassItem::Prop(name, neg) => prop(name, c) != *neg,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Captures {
    /// Character positions of each group (0 = the whole match).
    pub spans: Vec<Option<(usize, usize)>>,
    chars: std::rc::Rc<Vec<char>>,
    names: HashMap<String, usize>,
}

impl Captures {
    pub fn get(&self, i: usize) -> Option<String> { self.spans.get(i).copied().flatten().map(|(a, b)| self.chars[a..b].iter().collect()) }
    pub fn str(&self, i: usize) -> String { self.get(i).unwrap_or_default() }
    pub fn name(&self, n: &str) -> Option<String> { self.names.get(n).and_then(|i| self.get(*i)) }
    /// Character index where the match starts.
    pub fn start(&self) -> usize { self.spans[0].unwrap().0 }
    pub fn end(&self) -> usize { self.spans[0].unwrap().1 }
    pub fn whole(&self) -> String { self.str(0) }
}

struct Matcher<'a> { re: &'a Regex, s: &'a [char], caps: Vec<Option<(usize, usize)>>, steps: usize }

const STEP_LIMIT: usize = 20_000_000;

impl Matcher<'_> {
    /// Matches `node` at `i`, then the continuation `k`. Returns the end position on success.
    fn m(&mut self, node: &Node, i: usize, k: &mut dyn FnMut(&mut Self, usize) -> bool) -> bool {
        self.steps += 1;
        if self.steps > STEP_LIMIT { return false; }
        match node {
            Node::Char(c) => {
                if i < self.s.len() && (self.s[i] == *c || (self.re.icase && fold(self.s[i]) == fold(*c))) { k(self, i + 1) } else { false }
            }
            Node::Any => if i < self.s.len() && (self.re.dot_all || !matches!(self.s[i], '\n' | '\r' | '\u{2028}' | '\u{2029}')) { k(self, i + 1) } else { false },
            Node::Class(items, neg) => {
                if i >= self.s.len() { return false; }
                let c = self.s[i];
                let hit = items.iter().any(|it| it.matches(c, self.re.icase));
                if hit != *neg { k(self, i + 1) } else { false }
            }
            Node::Start => {
                if i == 0 || (self.re.multiline && matches!(self.s[i - 1], '\n' | '\r' | '\u{2028}' | '\u{2029}')) { k(self, i) } else { false }
            }
            Node::End => {
                if i == self.s.len() || (self.re.multiline && matches!(self.s[i], '\n' | '\r' | '\u{2028}' | '\u{2029}')) { k(self, i) } else { false }
            }
            Node::WordBoundary(want) => {
                let a = i > 0 && is_word(self.s[i - 1]);
                let b = i < self.s.len() && is_word(self.s[i]);
                if (a != b) == *want { k(self, i) } else { false }
            }
            Node::Group(inner, idx) => {
                match idx {
                    Some(g) => {
                        let g = *g;
                        let saved = self.caps[g];
                        let ok = self.m(inner, i, &mut |me: &mut Self, j| {
                            let before = me.caps[g];
                            me.caps[g] = Some((i, j));
                            if k(me, j) { true } else { me.caps[g] = before; false }
                        });
                        if !ok { self.caps[g] = saved; }
                        ok
                    }
                    None => self.m(inner, i, k),
                }
            }
            Node::Look(inner, positive, behind) => {
                let saved = self.caps.clone();
                let found = if *behind {
                    // Fixed-width lookbehind: try every start before i that ends exactly at i.
                    (0..=i).rev().any(|start| self.m(inner, start, &mut |_, j| j == i))
                } else {
                    self.m(inner, i, &mut |_, _| true)
                };
                if found == *positive {
                    if !*positive { self.caps = saved.clone(); }
                    if k(self, i) { true } else { self.caps = saved; false }
                } else { self.caps = saved; false }
            }
            Node::Concat(items) => self.seq(items, 0, i, k),
            Node::Alt(options) => {
                for o in options {
                    if self.m(o, i, k) { return true; }
                }
                false
            }
            Node::Repeat(inner, min, max, lazy) => self.rep(inner, *min, *max, *lazy, i, 0, usize::MAX, k),
            Node::BackRef(n) => {
                let Some((a, b)) = self.caps.get(*n).copied().flatten() else { return k(self, i) };
                let len = b - a;
                if i + len > self.s.len() { return false; }
                for t in 0..len {
                    let (x, y) = (self.s[a + t], self.s[i + t]);
                    if x != y && !(self.re.icase && fold(x) == fold(y)) { return false; }
                }
                k(self, i + len)
            }
        }
    }

    fn seq(&mut self, items: &[Node], at: usize, i: usize, k: &mut dyn FnMut(&mut Self, usize) -> bool) -> bool {
        if at == items.len() { return k(self, i); }
        let (first, rest) = (&items[at], at + 1);
        self.m(first, i, &mut |me: &mut Self, j| me.seq(items, rest, j, k))
    }

    #[allow(clippy::too_many_arguments)]
    fn rep(&mut self, inner: &Node, min: usize, max: usize, lazy: bool, i: usize, count: usize, last: usize, k: &mut dyn FnMut(&mut Self, usize) -> bool) -> bool {
        // An iteration that matched nothing ends the loop (as JavaScript does), so empty loops terminate.
        if count >= min && last == i { return k(self, i); }
        let more = |me: &mut Self, k: &mut dyn FnMut(&mut Self, usize) -> bool| -> bool {
            if count >= max { return false; }
            me.m(inner, i, &mut |me2: &mut Self, j| me2.rep(inner, min, max, lazy, j, count + 1, i, k))
        };
        if count < min { return more(self, k); }
        if lazy {
            if k(self, i) { return true; }
            more(self, k)
        } else {
            if more(self, k) { return true; }
            k(self, i)
        }
    }
}

impl Regex {
    pub fn new(pattern: &str, flags: &str) -> Result<Regex, RegexError> {
        let mut p = Parser { c: pattern.chars().collect(), i: 0, groups: 0, names: HashMap::new(), _s: pattern };
        let node = p.alt()?;
        if p.i != p.c.len() { return p.err("unexpected )"); }
        Ok(Regex {
            node, groups: p.groups, names: p.names, global: flags.contains('g'), icase: flags.contains('i'), multiline: flags.contains('m'),
            dot_all: flags.contains('s'), sticky: flags.contains('y'), source: pattern.to_string(),
        })
    }

    /// For patterns written in the program (they are known to be valid).
    pub fn of(pattern: &str, flags: &str) -> Regex { Regex::new(pattern, flags).unwrap_or_else(|e| panic!("bad pattern {pattern:?}: {}", e.0)) }

    fn at(&self, chars: &std::rc::Rc<Vec<char>>, start: usize) -> Option<Captures> {
        let mut from = start;
        while from <= chars.len() {
            let mut m = Matcher { re: self, s: chars, caps: vec![None; self.groups + 1], steps: 0 };
            let mut end = None;
            if m.m(&self.node, from, &mut |_, j| { end = Some(j); true }) {
                let mut spans = m.caps.clone();
                spans[0] = Some((from, end.unwrap()));
                return Some(Captures { spans, chars: chars.clone(), names: self.names.clone() });
            }
            if self.sticky { return None; }
            from += 1;
        }
        None
    }

    pub fn is_match(&self, text: &str) -> bool { self.captures(text).is_some() }

    /// The first match (`text.match(re)` without the g flag).
    pub fn captures(&self, text: &str) -> Option<Captures> {
        let chars = std::rc::Rc::new(text.chars().collect::<Vec<char>>());
        self.at(&chars, 0)
    }

    pub fn captures_from(&self, text: &str, start_char: usize) -> Option<Captures> {
        let chars = std::rc::Rc::new(text.chars().collect::<Vec<char>>());
        self.at(&chars, start_char)
    }

    /// Every match (`text.matchAll(re)`).
    pub fn captures_all(&self, text: &str) -> Vec<Captures> {
        let chars = std::rc::Rc::new(text.chars().collect::<Vec<char>>());
        let mut out = Vec::new();
        let mut from = 0;
        while from <= chars.len() {
            let Some(c) = self.at(&chars, from) else { break };
            let (s, e) = c.spans[0].unwrap();
            from = if e == s { e + 1 } else { e };
            out.push(c);
        }
        out
    }

    /// The first match's character index (`text.search(re)`), or -1.
    pub fn search(&self, text: &str) -> i64 { self.captures(text).map(|c| c.start() as i64).unwrap_or(-1) }

    /// `text.replace(re, f)`: every match with the g flag, else the first.
    pub fn replace_with(&self, text: &str, mut f: impl FnMut(&Captures) -> String) -> String {
        let chars: Vec<char> = text.chars().collect();
        let matches = if self.global { self.captures_all(text) } else { self.captures(text).into_iter().collect() };
        let mut out = String::new();
        let mut last = 0;
        for c in &matches {
            let (s, e) = c.spans[0].unwrap();
            out.extend(&chars[last..s]);
            out.push_str(&f(c));
            last = e;
        }
        out.extend(&chars[last..]);
        out
    }

    /// `text.replace(re, "...$1...")`.
    pub fn replace(&self, text: &str, template: &str) -> String {
        self.replace_with(text, |c| {
            let mut out = String::new();
            let t: Vec<char> = template.chars().collect();
            let mut i = 0;
            while i < t.len() {
                if t[i] == '$' && i + 1 < t.len() {
                    let n = t[i + 1];
                    if n == '$' { out.push('$'); i += 2; continue; }
                    if n == '&' { out.push_str(&c.whole()); i += 2; continue; }
                    if let Some(d) = n.to_digit(10) {
                        let mut idx = d as usize;
                        let mut used = 2;
                        if let Some(d2) = t.get(i + 2).and_then(|x| x.to_digit(10)) { if idx * 10 + (d2 as usize) < c.spans.len() { idx = idx * 10 + d2 as usize; used = 3; } }
                        if idx > 0 && idx < c.spans.len() { out.push_str(&c.str(idx)); i += used; continue; }
                    }
                }
                out.push(t[i]);
                i += 1;
            }
            out
        })
    }

    /// `text.split(re)` (captures are not included; none of the ported code splits on a capturing pattern).
    pub fn split(&self, text: &str) -> Vec<String> {
        let chars: Vec<char> = text.chars().collect();
        let mut out = Vec::new();
        let mut last = 0;
        for c in self.captures_all(text) {
            let (s, e) = c.spans[0].unwrap();
            if e == s && (s == 0 || s == chars.len()) { continue; }
            out.push(chars[last..s].iter().collect());
            last = e;
        }
        out.push(chars[last..].iter().collect());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basics() {
        let r = Regex::of(r"^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$", "");
        let c = r.captures("11/09/26").unwrap();
        assert_eq!((c.str(1), c.str(2), c.str(3)), ("11".into(), "09".into(), "26".into()));
        assert!(Regex::of("Minimum Payment Due|Credit (?:Line|Limit)", "i").is_match("your CREDIT LIMIT is"));
        assert_eq!(Regex::of(r"[$,\s]", "g").replace("$1, 400.75", ""), "1400.75");
        assert_eq!(Regex::of(r"\s+", "g").replace("a  b\n c", " "), "a b c");
        assert_eq!(Regex::of(r"(\w+)@(\w+)", "").replace("x me@host y", "$2:$1"), "x host:me y");
        let all: Vec<String> = Regex::of(r"\d+", "g").captures_all("a1b22c333").iter().map(Captures::whole).collect();
        assert_eq!(all, vec!["1", "22", "333"]);
        assert_eq!(Regex::of("^\\s*INTEREST CHARGES\\s*$", "im").captures_all("x\n INTEREST CHARGES \ny").len(), 1);
        assert_eq!(Regex::of(r"a{2,}?", "").captures("aaaa").unwrap().whole(), "aa");
        assert_eq!(Regex::of(r"(?<y>\d{4})-(?<m>\d\d)", "").captures("on 2026-11").unwrap().name("m").unwrap(), "11");
        assert!(Regex::of(r"\bfees?\b", "i").is_match("Late FEE charged"));
        assert!(!Regex::of(r"\bfees?\b", "i").is_match("coffees"));
        assert!(Regex::of(r"^[\s\p{P}]*$", "u").is_match(" ... !"));
        assert_eq!(Regex::of(r"(?<!\$)\b\d+", "").captures("$5 and 7").unwrap().whole(), "7");
        assert_eq!(Regex::of(r"x(?=y)", "").search("axzxy"), 3);
        assert_eq!(Regex::of(r",\s*", "").split("a, b,c"), vec!["a", "b", "c"]);
        assert_eq!(Regex::of(r",\s*", "g").split("a, b,c"), vec!["a", "b", "c"]);
    }

    #[test]
    fn lazy_and_backtracking() {
        let r = Regex::of(r"^\s*([A-Za-z][A-Za-z0-9 &/'-]{2,44}?)\s+(\d{1,2}\.\d{2,4})\s?%\s*((?:\(?[vdfVDF]\)?\s*)*)(.*)$", "");
        let c = r.captures("Purchases 24.99% (v) $1,234.56 $25.70").unwrap();
        assert_eq!(c.str(1), "Purchases");
        assert_eq!(c.str(2), "24.99");
        assert_eq!(c.str(4), "$1,234.56 $25.70");
    }
}
