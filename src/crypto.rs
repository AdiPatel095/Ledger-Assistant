//! SHA-256 and AES-256-GCM, written out from their specifications (FIPS 180-4, FIPS 197, SP 800-38D).
//! Used for prompt hashes, OAuth PKCE and the encrypted bank and broker tokens the Node server stored.

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
    0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
    0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
    0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
    0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
    0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&bits.to_be_bytes());
    let mut w = [0u32; 64];
    for block in msg.chunks(64) {
        for (i, word) in block.chunks(4).enumerate() { w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]); }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(t1); d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) { *x = x.wrapping_add(y); }
    }
    let mut out = [0u8; 32];
    for (i, v) in h.iter().enumerate() { out[i * 4..i * 4 + 4].copy_from_slice(&v.to_be_bytes()); }
    out
}

pub fn sha256_hex(data: &[u8]) -> String { crate::util::hex(&sha256(data)) }

// ---------------------------------------------------------------------------------------------------------
// AES-256

const SBOX: [u8; 256] = {
    let mut s = [0u8; 256];
    let mut p: u8 = 1;
    let mut q: u8 = 1;
    loop {
        // p ← p·3, q ← q/3 in GF(2^8)
        p = p ^ (p << 1) ^ if p & 0x80 != 0 { 0x1b } else { 0 };
        q ^= q << 1;
        q ^= q << 2;
        q ^= q << 4;
        if q & 0x80 != 0 { q ^= 0x09; }
        let x = q ^ q.rotate_left(1) ^ q.rotate_left(2) ^ q.rotate_left(3) ^ q.rotate_left(4);
        s[p as usize] = x ^ 0x63;
        if p == 1 { break; }
    }
    s[0] = 0x63;
    s
};

fn xtime(x: u8) -> u8 { (x << 1) ^ if x & 0x80 != 0 { 0x1b } else { 0 } }

struct Aes256 { round_keys: [[u8; 16]; 15] }

impl Aes256 {
    fn new(key: &[u8; 32]) -> Aes256 {
        let mut w = [[0u8; 4]; 60];
        for i in 0..8 { w[i].copy_from_slice(&key[i * 4..i * 4 + 4]); }
        let mut rcon: u8 = 1;
        for i in 8..60 {
            let mut t = w[i - 1];
            if i % 8 == 0 {
                t = [SBOX[t[1] as usize] ^ rcon, SBOX[t[2] as usize], SBOX[t[3] as usize], SBOX[t[0] as usize]];
                rcon = xtime(rcon);
            } else if i % 8 == 4 {
                t = [SBOX[t[0] as usize], SBOX[t[1] as usize], SBOX[t[2] as usize], SBOX[t[3] as usize]];
            }
            for j in 0..4 { w[i][j] = w[i - 8][j] ^ t[j]; }
        }
        let mut round_keys = [[0u8; 16]; 15];
        for (r, rk) in round_keys.iter_mut().enumerate() {
            for c in 0..4 { rk[c * 4..c * 4 + 4].copy_from_slice(&w[r * 4 + c]); }
        }
        Aes256 { round_keys }
    }

    fn encrypt_block(&self, block: &mut [u8; 16]) {
        for (b, k) in block.iter_mut().zip(self.round_keys[0]) { *b ^= k; }
        for round in 1..15 {
            for b in block.iter_mut() { *b = SBOX[*b as usize]; }
            // Shift rows (column-major state).
            let s = *block;
            for c in 0..4 { for r in 0..4 { block[c * 4 + r] = s[((c + r) % 4) * 4 + r]; } }
            if round != 14 {
                for c in 0..4 {
                    let col = [block[c * 4], block[c * 4 + 1], block[c * 4 + 2], block[c * 4 + 3]];
                    let all = col[0] ^ col[1] ^ col[2] ^ col[3];
                    for r in 0..4 { block[c * 4 + r] = col[r] ^ all ^ xtime(col[r] ^ col[(r + 1) % 4]); }
                }
            }
            for (b, k) in block.iter_mut().zip(self.round_keys[round]) { *b ^= k; }
        }
    }
}

// GCM

fn gf_mul(x: u128, y: u128) -> u128 {
    let mut z = 0u128;
    let mut v = y;
    for i in 0..128 {
        if (x >> (127 - i)) & 1 == 1 { z ^= v; }
        let lsb = v & 1;
        v >>= 1;
        if lsb == 1 { v ^= 0xe1 << 120; }
    }
    z
}

fn ghash(h: u128, aad: &[u8], data: &[u8]) -> u128 {
    let mut y = 0u128;
    for part in [aad, data] {
        for chunk in part.chunks(16) {
            let mut b = [0u8; 16];
            b[..chunk.len()].copy_from_slice(chunk);
            y = gf_mul(y ^ u128::from_be_bytes(b), h);
        }
    }
    let lens = ((aad.len() as u128 * 8) << 64) | (data.len() as u128 * 8);
    gf_mul(y ^ lens, h)
}

fn ctr(aes: &Aes256, j0: [u8; 16], data: &[u8]) -> Vec<u8> {
    let mut counter = u32::from_be_bytes([j0[12], j0[13], j0[14], j0[15]]);
    let mut out = Vec::with_capacity(data.len());
    for chunk in data.chunks(16) {
        counter = counter.wrapping_add(1);
        let mut block = j0;
        block[12..].copy_from_slice(&counter.to_be_bytes());
        aes.encrypt_block(&mut block);
        out.extend(chunk.iter().zip(block).map(|(a, b)| a ^ b));
    }
    out
}

fn gcm_parts(key: &[u8; 32], iv: &[u8; 12]) -> (Aes256, u128, [u8; 16]) {
    let aes = Aes256::new(key);
    let mut h = [0u8; 16];
    aes.encrypt_block(&mut h);
    let mut j0 = [0u8; 16];
    j0[..12].copy_from_slice(iv);
    j0[15] = 1;
    (aes, u128::from_be_bytes(h), j0)
}

/// AES-256-GCM: (ciphertext, 16-byte tag).
pub fn gcm_encrypt(key: &[u8; 32], iv: &[u8; 12], plain: &[u8]) -> (Vec<u8>, [u8; 16]) {
    let (aes, h, j0) = gcm_parts(key, iv);
    let cipher = ctr(&aes, j0, plain);
    let s = ghash(h, &[], &cipher);
    let mut ek = j0;
    aes.encrypt_block(&mut ek);
    let tag = (s ^ u128::from_be_bytes(ek)).to_be_bytes();
    (cipher, tag)
}

/// AES-256-GCM: the plaintext, or None when the tag does not match.
pub fn gcm_decrypt(key: &[u8; 32], iv: &[u8; 12], cipher: &[u8], tag: &[u8]) -> Option<Vec<u8>> {
    let (aes, h, j0) = gcm_parts(key, iv);
    let s = ghash(h, &[], cipher);
    let mut ek = j0;
    aes.encrypt_block(&mut ek);
    let want = (s ^ u128::from_be_bytes(ek)).to_be_bytes();
    if !crate::util::constant_eq(&want, tag) { return None; }
    Some(ctr(&aes, j0, cipher))
}

/// The stored format both token files use: base64(iv ‖ tag ‖ ciphertext).
pub fn seal(key: &[u8; 32], plain: &[u8]) -> String {
    let iv: [u8; 12] = crate::util::random_bytes(12).try_into().unwrap();
    let (cipher, tag) = gcm_encrypt(key, &iv, plain);
    let mut all = iv.to_vec();
    all.extend_from_slice(&tag);
    all.extend_from_slice(&cipher);
    crate::util::base64(&all)
}

pub fn open(key: &[u8; 32], sealed: &str) -> Option<Vec<u8>> {
    let raw = crate::util::unbase64(sealed.trim())?;
    if raw.len() < 28 { return None; }
    let iv: [u8; 12] = raw[..12].try_into().ok()?;
    gcm_decrypt(key, &iv, &raw[28..], &raw[12..28])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::{hex, unhex};

    #[test]
    fn sha256_vectors() {
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    }

    #[test]
    fn aes_block_vector() {
        // FIPS 197 C.3
        let key: [u8; 32] = unhex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f").unwrap().try_into().unwrap();
        let mut block: [u8; 16] = unhex("00112233445566778899aabbccddeeff").unwrap().try_into().unwrap();
        Aes256::new(&key).encrypt_block(&mut block);
        assert_eq!(hex(&block), "8ea2b7ca516745bfeafc49904b496089");
    }

    #[test]
    fn gcm_vectors() {
        // GCM spec test case 16 (no additional data variant checked through a round trip) and case 14.
        let key = [0u8; 32];
        let iv = [0u8; 12];
        let (c, tag) = gcm_encrypt(&key, &iv, &[0u8; 16]);
        assert_eq!(hex(&c), "cea7403d4d606b6e074ec5d3baf39d18");
        assert_eq!(hex(&tag), "d0d1c8a799996bf0265b98b5d48ab919");
        let key: [u8; 32] = unhex("feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308").unwrap().try_into().unwrap();
        let iv: [u8; 12] = unhex("cafebabefacedbaddecaf888").unwrap().try_into().unwrap();
        let plain = unhex("d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255").unwrap();
        let (c, tag) = gcm_encrypt(&key, &iv, &plain);
        assert_eq!(hex(&c), "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662898015ad");
        assert_eq!(hex(&tag), "b094dac5d93471bdec1a502270e3cc6c");
        assert_eq!(gcm_decrypt(&key, &iv, &c, &tag).unwrap(), plain);
        let mut bad = tag;
        bad[0] ^= 1;
        assert!(gcm_decrypt(&key, &iv, &c, &bad).is_none());
    }

    #[test]
    fn seal_round_trip() {
        let key = [7u8; 32];
        let s = seal(&key, b"access-sandbox-123");
        assert_eq!(open(&key, &s).unwrap(), b"access-sandbox-123");
    }
}
