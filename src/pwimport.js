'use strict';
// Password importers.
//  - Chromium family (Brave, Chrome, Chromium, Edge, Vivaldi): "Login Data" SQLite + the browser's
//    "Safe Storage" key from the GNOME keyring (v11) or the fixed fallback key (v10).
//  - CSV files: Chrome/Brave/Edge exports, Firefox (about:logins), Apple Passwords app (Mac), Bitwarden and similar.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const HOME = () => os.homedir();
const BROWSERS = [
  ['Brave', 'brave', ['.config/BraveSoftware/Brave-Browser', '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser', 'snap/brave/current/.config/BraveSoftware/Brave-Browser']],
  ['Google Chrome', 'chrome', ['.config/google-chrome', '.var/app/com.google.Chrome/config/google-chrome']],
  ['Chromium', 'chromium', ['.config/chromium', 'snap/chromium/common/chromium', '.var/app/org.chromium.Chromium/config/chromium']],
  ['Microsoft Edge', 'chromium', ['.config/microsoft-edge']],
  ['Vivaldi', 'chrome', ['.config/vivaldi']],
];

function sources() {
  const out = [];
  for (const [browser, app, rels] of BROWSERS) {
    for (const rel of rels) {
      const base = path.join(HOME(), rel);
      let names = {};
      try { names = JSON.parse(fs.readFileSync(path.join(base, 'Local State'), 'utf8')).profile.info_cache || {}; } catch {}
      let dirs = [];
      try { dirs = fs.readdirSync(base); } catch { continue; }
      for (const d of dirs) {
        const file = path.join(base, d, 'Login Data');
        if (fs.existsSync(file)) out.push({ kind: 'chromium', browser, app, profile: (names[d] && names[d].name) || d, path: file });
      }
    }
  }
  return out;
}

function keyringSecret(app) {
  if (process.env.SAVANNA_TEST_KEYRING_PW != null) return Promise.resolve(process.env.SAVANNA_TEST_KEYRING_PW);   // tests only
  return new Promise((resolve) => {
    execFile('python3', ['-I', path.join(__dirname, 'keyring_lookup.py'), app], { timeout: 30000 }, (err, out) => resolve(err ? '' : out));
  });
}

const deriveKey = (secret) => crypto.pbkdf2Sync(secret, 'saltysalt', 1, 16, 'sha1');

function decryptValue(buf, keys) {
  if (!buf || !buf.length) return '';
  const prefix = buf.subarray(0, 3).toString('latin1');
  const key = prefix === 'v11' ? keys.v11 : prefix === 'v10' ? keys.v10 : null;
  if (!key) return null;
  try {
    const d = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    return Buffer.concat([d.update(buf.subarray(3)), d.final()]).toString('utf8');
  } catch { return null; }
}

function rowsFrom(file) {
  const { DatabaseSync } = require('node:sqlite');
  // the browser keeps the database locked while it runs: read a private copy
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'savanna-pw-'));
  fs.chmodSync(tmp, 0o700);
  try {
    for (const ext of ['', '-wal']) { try { fs.copyFileSync(file + ext, path.join(tmp, 'ld' + ext)); } catch {} }
    const db = new DatabaseSync(path.join(tmp, 'ld'), { readOnly: true });
    // date_created = microseconds since 1601, too large for a JS number: divide in SQL
    const rows = db.prepare(`SELECT origin_url, signon_realm, username_value, password_value,
      CAST(date_created / 1000 AS INTEGER) AS created_ms FROM logins WHERE blacklisted_by_user = 0`).all();
    db.close();
    return rows;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function countChromium(src) {
  try { return rowsFrom(src.path).filter((r) => /^https?:/.test(r.origin_url || r.signon_realm)).length; } catch (e) { if (process.env.SAVANNA_DEBUG) console.error(e); return null; }
}

async function readChromium(src) {
  const rows = rowsFrom(src.path);
  const secret = await keyringSecret(src.app);
  const keys = { v10: deriveKey('peanuts'), v11: secret ? deriveKey(secret) : null };
  const items = [];
  let failed = 0;
  for (const r of rows) {
    const url = /^https?:/.test(r.origin_url || '') ? r.origin_url : r.signon_realm;
    if (!/^https?:/.test(url || '')) continue;   // android:// and similar
    const pw = decryptValue(Buffer.from(r.password_value || []), keys);
    if (pw == null) { failed++; continue; }
    if (!pw) continue;
    const created = Number(r.created_ms) > 0 ? Number(r.created_ms) - 11644473600000 : undefined;
    items.push({ url, username: r.username_value || '', password: pw, created });
  }
  return { items, failed, keyring: !!secret };
}

// ---------- CSV ----------
function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const COLS = {
  url: ['url', 'login_uri', 'website', 'web site', 'origin', 'login url', 'adres', 'strona'],
  username: ['username', 'login_username', 'user', 'login', 'email', 'nazwa użytkownika', 'użytkownik'],
  password: ['password', 'login_password', 'hasło'],
  title: ['name', 'title', 'tytuł', 'nazwa'],
  otp: ['otpauth', 'totp', 'login_totp', 'otp'],
};

function readCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 1) throw new Error('empty file');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (k) => head.findIndex((h) => COLS[k].includes(h));
  const iu = col('url'), iun = col('username'), ip = col('password'), it = col('title'), io = col('otp');
  if (iu < 0 || ip < 0) throw new Error('unknown CSV format (need url and password columns)');
  const items = [];
  for (const r of rows.slice(1)) {
    let url = (r[iu] || '').trim();
    if (url && !/^[a-z]+:\/\//i.test(url)) url = 'https://' + url;   // Apple exports may omit the scheme
    const item = { url, username: iun >= 0 ? r[iun] || '' : '', password: r[ip] || '', title: it >= 0 ? r[it] || '' : '' };
    if (io >= 0 && (r[io] || '').trim()) item.otp = r[io].trim();   // Apple Passwords "OTPAuth", Bitwarden "login_totp"
    items.push(item);
  }
  const kind = head.includes('otpauth') ? 'Apple' : head.includes('httprealm') ? 'Firefox' : head.includes('login_uri') ? 'Bitwarden' : 'CSV';
  return { items, kind };
}

module.exports = { sources, countChromium, readChromium, readCsv, parseCsv, decryptValue, deriveKey };
