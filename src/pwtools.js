'use strict';
// Password helpers without any I/O: the Safari-style strong password generator, the weak / reused password check
// and one-time codes (TOTP, RFC 6238) from an otpauth:// link or a bare base32 secret.
const crypto = require('crypto');

// ---- strong password, Safari format: three groups of six, one capital letter, at least one digit
// (letters that look alike, i l o, and the digits 0 1 are left out, like Safari does)
const LOWER = 'abcdefghjkmnpqrstuvwxyz', DIGITS = '23456789';
function generate() {
  const pick = (set) => set[crypto.randomInt(set.length)];
  const chars = Array.from({ length: 18 }, () => pick(LOWER + DIGITS));
  if (!chars.some((c) => DIGITS.includes(c))) chars[crypto.randomInt(18)] = pick(DIGITS);
  const letters = chars.map((c, i) => (LOWER.includes(c) ? i : -1)).filter((i) => i >= 0);
  const up = letters.length ? letters[crypto.randomInt(letters.length)] : null;
  if (up != null) chars[up] = chars[up].toUpperCase();
  else chars[0] = pick(LOWER).toUpperCase();
  return [0, 6, 12].map((i) => chars.slice(i, i + 6).join('')).join('-');
}

// ---- weak passwords: short, one character class, keyboard runs, or on the list of the most common ones
const COMMON = new Set(('123456 123456789 12345678 12345 1234567 1234567890 1234 111111 000000 123123 654321 666666 121212 112233 7777777 '
  + 'password password1 passw0rd qwerty qwerty123 qwertyuiop asdfgh asdfghjkl zxcvbnm abc123 iloveyou admin admin123 welcome letmein monkey '
  + 'dragon sunshine princess football baseball master shadow superman batman trustno1 starwars michael jordan hello123 login '
  + 'zaq12wsx zaq1@wsx qazwsx 1qaz2wsx haslo haslo1 haslo123 hasło polska polska1 kochanie misiek marcin agnieszka mateusz '
  + 'samsung google apple facebook instagram linux ubuntu').split(' '));
const RUNS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'qwertzuiop', 'azertyuiop'];
function weakness(pw) {
  const p = String(pw || '');
  const low = p.toLowerCase();
  if (p.length < 8) return 'short';
  if (COMMON.has(low) || COMMON.has(low.replace(/[\d!@#$%^&*.]+$/, ''))) return 'common';
  if (/^(.)\1+$/.test(p) || /^(.{1,3})\1{2,}$/.test(p)) return 'repeat';
  if (RUNS.some((r) => r.includes(low) || r.split('').reverse().join('').includes(low))) return 'sequence';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((r) => r.test(p)).length;
  const pool = (/[a-z]/.test(p) ? 26 : 0) + (/[A-Z]/.test(p) ? 26 : 0) + (/\d/.test(p) ? 10 : 0) + (/[^a-zA-Z0-9]/.test(p) ? 33 : 0);
  const bits = p.length * Math.log2(Math.max(pool, 2));
  if (classes === 1 && p.length < 12) return 'simple';
  if (bits < 45) return 'simple';
  return null;
}

// entries: [{id, site, password}] -> { id: {weak: reason|null, reused: number of other sites with it} }
function audit(entries) {
  const bySecret = new Map();
  for (const e of entries) {
    if (!e.password) continue;
    const k = crypto.createHash('sha256').update(e.password).digest('hex');
    if (!bySecret.has(k)) bySecret.set(k, new Set());
    bySecret.get(k).add(e.site);
  }
  const out = {};
  for (const e of entries) {
    if (!e.password) continue;
    const sites = bySecret.get(crypto.createHash('sha256').update(e.password).digest('hex'));
    out[e.id] = { weak: weakness(e.password), reused: sites.size - 1 };
  }
  return out;
}

// ---- one-time codes
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(s) {
  const clean = String(s || '').toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0, val = 0;
  const out = [];
  for (const c of clean) {
    val = (val << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return out.length >= 10 ? Buffer.from(out) : null;   // at least 80 bits, like every real authenticator secret
}
// otpauth://totp/Label?secret=...&digits=6&period=30&algorithm=SHA1, or the bare secret a site shows under its QR code
function parseOtp(input) {
  const s = String(input || '').trim();
  let secret = s, digits = 6, period = 30, algorithm = 'SHA1', label = '', issuer = '';
  if (/^otpauth:\/\//i.test(s)) {
    let u; try { u = new URL(s); } catch { return null; }
    if (u.host.toLowerCase() !== 'totp') return null;   // counter-based HOTP is not supported
    secret = u.searchParams.get('secret') || '';
    digits = Number(u.searchParams.get('digits') || 6);
    period = Number(u.searchParams.get('period') || 30);
    algorithm = (u.searchParams.get('algorithm') || 'SHA1').toUpperCase();
    label = decodeURIComponent(u.pathname.replace(/^\//, ''));
    issuer = u.searchParams.get('issuer') || '';
  }
  if (!base32(secret) || ![6, 7, 8].includes(digits) || !(period >= 10 && period <= 120) || !['SHA1', 'SHA256', 'SHA512'].includes(algorithm)) return null;
  return { secret: secret.toUpperCase().replace(/[\s-]/g, ''), digits, period, algorithm, label, issuer };
}
function totp(otp, now = Date.now()) {
  const key = base32(otp.secret);
  if (!key) return null;
  const step = Math.floor(now / 1000 / otp.period);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(step / 2 ** 32), 0); msg.writeUInt32BE(step >>> 0, 4);
  const h = crypto.createHmac(otp.algorithm.toLowerCase(), key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 10 ** otp.digits;
  return { code: String(n).padStart(otp.digits, '0'), remaining: otp.period - Math.floor(now / 1000) % otp.period, period: otp.period };
}
function otpUri(otp, label) {
  const q = new URLSearchParams({ secret: otp.secret, digits: String(otp.digits), period: String(otp.period), algorithm: otp.algorithm });
  if (otp.issuer) q.set('issuer', otp.issuer);
  return `otpauth://totp/${encodeURIComponent(otp.label || label || 'Savanna')}?${q}`;
}

module.exports = { generate, weakness, audit, parseOtp, totp, otpUri, base32 };
