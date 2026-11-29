//! The few math functions where JavaScript engines and the C library round differently (`Math.exp`,
//! `Math.expm1`, `Math.log1p`): these are fdlibm's algorithms, as V8 uses them, so values computed here match
//! the Node server's to the last bit. `powf`, `sqrt` and the basic operations already match.

fn hi(x: f64) -> u32 { (x.to_bits() >> 32) as u32 }
fn lo(x: f64) -> u32 { x.to_bits() as u32 }
fn with_hi(x: f64, h: u32) -> f64 { f64::from_bits(((h as u64) << 32) | (x.to_bits() & 0xFFFF_FFFF)) }

pub fn exp(x: f64) -> f64 { crate::categorizer::js_exp(x) }

pub fn expm1(x: f64) -> f64 {
    const HUGE: f64 = 1.0e+300;
    const TINY: f64 = 1.0e-300;
    const O_THRESHOLD: f64 = 7.09782712893383973096e+02;
    const LN2_HI: f64 = 6.93147180369123816490e-01;
    const LN2_LO: f64 = 1.90821492927058770002e-10;
    const INVLN2: f64 = 1.44269504088896338700e+00;
    const Q1: f64 = -3.33333333333331316428e-02;
    const Q2: f64 = 1.58730158725481460165e-03;
    const Q3: f64 = -7.93650757867487942473e-05;
    const Q4: f64 = 4.00821782732936239552e-06;
    const Q5: f64 = -2.01099218183624371326e-07;

    let mut x = x;
    let mut hx = hi(x);
    let xsb = hx & 0x8000_0000;
    hx &= 0x7fff_ffff;
    if hx >= 0x4043_687A {
        if hx >= 0x4086_2E42 {
            if hx >= 0x7ff0_0000 {
                if ((hx & 0xfffff) | lo(x)) != 0 { return x + x; }
                return if xsb == 0 { x } else { -1.0 };
            }
            if x > O_THRESHOLD { return HUGE * HUGE; }
        }
        if xsb != 0 && x + TINY < 0.0 { return TINY - 1.0; }
    }
    let k: i32;
    let mut c = 0.0;
    if hx > 0x3fd6_2e42 {
        let (h, l);
        if hx < 0x3FF0_A2B2 {
            if xsb == 0 { h = x - LN2_HI; l = LN2_LO; k = 1; } else { h = x + LN2_HI; l = -LN2_LO; k = -1; }
        } else {
            k = (INVLN2 * x + if xsb == 0 { 0.5 } else { -0.5 }) as i32;
            let t = k as f64;
            h = x - t * LN2_HI;
            l = t * LN2_LO;
        }
        x = h - l;
        c = (h - x) - l;
    } else if hx < 0x3c90_0000 {
        let t = HUGE + x;
        return x - (t - (HUGE + x));
    } else {
        k = 0;
    }
    let hfx = 0.5 * x;
    let hxs = x * hfx;
    let r1 = 1.0 + hxs * (Q1 + hxs * (Q2 + hxs * (Q3 + hxs * (Q4 + hxs * Q5))));
    let t = 3.0 - r1 * hfx;
    let mut e = hxs * ((r1 - t) / (6.0 - x * t));
    if k == 0 { return x - (x * e - hxs); }
    e = x * (e - c) - c;
    e -= hxs;
    if k == -1 { return 0.5 * (x - e) - 0.5; }
    if k == 1 {
        return if x < -0.25 { -2.0 * (e - (x + 0.5)) } else { 1.0 + 2.0 * (x - e) };
    }
    if k <= -2 || k > 56 {
        let mut y = 1.0 - (e - x);
        if k == 1024 { y = y * 2.0 * 8.988465674311579539e307; } else { y = with_hi(y, hi(y).wrapping_add((k << 20) as u32)); }
        return y - 1.0;
    }
    let y;
    if k < 20 {
        let t = with_hi(0.0, 0x3ff0_0000 - (0x20_0000 >> k));
        let yy = t - (e - x);
        y = with_hi(yy, hi(yy).wrapping_add((k << 20) as u32));
    } else {
        let t = with_hi(0.0, ((0x3ff - k) << 20) as u32);
        let mut yy = x - (e + t);
        yy += 1.0;
        y = with_hi(yy, hi(yy).wrapping_add((k << 20) as u32));
    }
    y
}

pub fn log1p(x: f64) -> f64 {
    const LN2_HI: f64 = 6.93147180369123816490e-01;
    const LN2_LO: f64 = 1.90821492927058770002e-10;
    const TWO54: f64 = 1.80143985094819840000e+16;
    const LP1: f64 = 6.666666666666735130e-01;
    const LP2: f64 = 3.999999999940941908e-01;
    const LP3: f64 = 2.857142874366239149e-01;
    const LP4: f64 = 2.222219843214978396e-01;
    const LP5: f64 = 1.818357216161805012e-01;
    const LP6: f64 = 1.531383769920937332e-01;
    const LP7: f64 = 1.479819860511658591e-01;

    let hx = hi(x) as i32;
    let ax = hx & 0x7fff_ffff;
    let mut k = 1;
    let mut f = 0.0;
    let mut hu: i32 = 0;
    let mut c = 0.0;
    if hx < 0x3FDA_827A {
        if ax >= 0x3ff0_0000 {
            if x == -1.0 { return f64::NEG_INFINITY; }
            return f64::NAN;
        }
        if ax < 0x3e20_0000 {
            if TWO54 + x > 0.0 && ax < 0x3c90_0000 { return x; }
            return x - x * x * 0.5;
        }
        if hx > 0 || hx <= 0xbfd2_bec3u32 as i32 { k = 0; f = x; hu = 1; }
    }
    if hx >= 0x7ff0_0000 { return x + x; }
    if k != 0 {
        let mut u;
        if hx < 0x4340_0000 {
            u = 1.0 + x;
            hu = hi(u) as i32;
            k = (hu >> 20) - 1023;
            c = if k > 0 { 1.0 - (u - x) } else { x - (u - 1.0) };
            c /= u;
        } else {
            u = x;
            hu = hi(u) as i32;
            k = (hu >> 20) - 1023;
            c = 0.0;
        }
        hu &= 0x000f_ffff;
        if hu < 0x6a09e {
            u = with_hi(u, (hu | 0x3ff0_0000) as u32);
        } else {
            k += 1;
            u = with_hi(u, (hu | 0x3fe0_0000) as u32);
            hu = (0x0010_0000 - hu) >> 2;
        }
        f = u - 1.0;
    }
    let hfsq = 0.5 * f * f;
    let kf = k as f64;
    if hu == 0 {
        if f == 0.0 {
            if k == 0 { return 0.0; }
            c += kf * LN2_LO;
            return kf * LN2_HI + c;
        }
        let r = hfsq * (1.0 - 0.66666666666666666 * f);
        if k == 0 { return f - r; }
        return kf * LN2_HI - ((r - (kf * LN2_LO + c)) - f);
    }
    let s = f / (2.0 + f);
    let z = s * s;
    let r = z * (LP1 + z * (LP2 + z * (LP3 + z * (LP4 + z * (LP5 + z * (LP6 + z * LP7))))));
    if k == 0 { return f - (hfsq - s * (hfsq + r)); }
    kf * LN2_HI - ((hfsq - (s * (hfsq + r) + (kf * LN2_LO + c))) - f)
}

#[cfg(test)]
mod tests {
    #[test]
    fn matches_javascript() {
        let text = include_str!("../tests/fixtures/js-math.txt");
        let (mut n, mut bad) = (0, Vec::new());
        for line in text.lines() {
            let v: Vec<f64> = line.split(' ').map(|x| x.parse().unwrap()).collect();
            n += 1;
            if super::expm1(v[0]).to_bits() != v[1].to_bits() { bad.push(format!("expm1({}) = {} want {}", v[0], super::expm1(v[0]), v[1])); }
            if super::log1p(v[2]).to_bits() != v[3].to_bits() { bad.push(format!("log1p({}) = {} want {}", v[2], super::log1p(v[2]), v[3])); }
        }
        assert!(bad.is_empty(), "{} of {n}: {:?}", bad.len(), &bad[..bad.len().min(5)]);
    }
}
