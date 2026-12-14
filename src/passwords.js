'use strict';
// Password vault. Since 0.4.0 every password is its own item in the GNOME keyring (libsecret), visible in
// Seahorse as "Savanna: <host> (<user>)". passwords.json keeps only descriptive data: id, origin, username,
// title, created, updated, used, source (and the "never save" list). The keyring is the source of truth:
// a login deleted in Seahorse disappears from Savanna on the next start.
// Passwords are never written to logs and never sent to the toolbar UI.
const crypto = require('crypto');
const { safeStorage } = require('electron');
const { readJSON, saveSoon, writeJSON } = require('./store');
const keyring = require('./keyring');
const pwtools = require('./pwtools');

const FILE = 'passwords.json';
let data = null;
let ready = false, available = false;
const listeners = new Set();

function load() {
  if (!data) {
    data = readJSON(FILE, null);
    if (!data || !Array.isArray(data.entries)) data = { version: 2, entries: [], never: [] };
    if (!Array.isArray(data.never)) data.never = [];
  }
  return data;
}
function changed() {
  saveSoon(FILE, () => data, 300);
  for (const fn of listeners) fn();
}
function flush() { if (data) writeJSON(FILE, data); }

// Start-up: check the keyring, move 0.2/0.3 passwords (safeStorage ciphertext in the file) into it,
// then reconcile with what the keyring really holds.
let initPromise = null;
function init() { if (!initPromise) initPromise = doInit(); return initPromise; }
async function doInit() {
  load();
  available = await keyring.status();
  ready = true;
  if (!available) return { available, migrated: 0 };
  let migrated = 0;
  for (const e of data.entries) {
    if (!e.enc) continue;
    try {
      const pw = e.enc.startsWith('t:') ? null : safeStorage.decryptString(Buffer.from(e.enc, 'base64'));
      if (pw) { await keyring.store(e.id, e.origin, e.username, pw); migrated++; delete e.enc; }
    } catch { /* keep the old entry for a later try */ }
  }
  try {
    const items = await keyring.list();
    const ids = new Set(items.map((i) => i.id));
    const known = new Set(data.entries.map((e) => e.id));
    // an empty answer while we know logins is suspicious (locked or different keyring): never prune then
    if (items.length || !data.entries.length) data.entries = data.entries.filter((e) => e.enc || ids.has(e.id));
    for (const it of items) {
      if (!known.has(it.id) && it.id && originOf(it.origin)) {
        data.entries.push({ id: it.id, origin: it.origin, username: it.username, title: '', created: Date.now(), updated: Date.now(), used: 0, source: 'keyring' });
      }
    }
  } catch { /* listing failed: keep what we have */ }
  changed();
  return { available, migrated };
}

function status() { return { available: ready ? available : false, backend: keyring.test ? 'test' : 'gnome-keyring', ready }; }
function need() { if (!available) throw new Error('keyring-unavailable'); }

function originOf(u) {
  try {
    const x = new URL(String(u).trim().split(' ')[0]);
    return /^https?:$/.test(x.protocol) ? x.origin : null;
  } catch { return null; }
}

function list() {
  return load().entries.map((e) => ({ id: e.id, origin: e.origin, username: e.username, title: e.title || '', created: e.created,
    updated: e.updated, used: e.used || 0, source: e.source || '', otp: !!e.otp }));
}
function find(id) { return load().entries.find((e) => e.id === id) || null; }

// not yet moved into the keyring (0.2/0.3 data): read the old safeStorage ciphertext
function legacy(e) {
  try { return e && e.enc && !e.enc.startsWith('t:') ? safeStorage.decryptString(Buffer.from(e.enc, 'base64')) : null; } catch { return null; }
}
async function reveal(id) {
  need();
  const e = find(id);
  if (!e) return null;
  if (e.enc) return legacy(e);
  return keyring.get(id);
}

async function add({ origin, username, password, title = '', source = 'manual' }) {
  need();
  const o = originOf(origin);
  if (!o) throw new Error('bad-origin');
  if (!password) throw new Error('empty-password');
  const now = Date.now();
  const e = { id: crypto.randomUUID(), origin: o, username: String(username || ''), title: String(title || ''), created: now, updated: now, used: 0, source };
  await keyring.store(e.id, e.origin, e.username, String(password));
  load().entries.push(e);
  changed();
  return e.id;
}

async function update(id, { origin, username, password, title }) {
  need();
  const e = find(id);
  if (!e) return false;
  if (origin != null) { const o = originOf(origin); if (!o) throw new Error('bad-origin'); e.origin = o; }
  if (username != null) e.username = String(username);
  if (title != null) e.title = String(title);
  const pw = password != null && password !== '' ? String(password) : await keyring.get(id);
  if (pw != null) await keyring.store(e.id, e.origin, e.username, pw);   // also refreshes the Seahorse label
  e.updated = Date.now();
  changed();
  return true;
}

async function remove(id) {
  const d = load();
  if (!d.entries.some((e) => e.id === id)) return false;
  if (available) await keyring.delete(id);
  if (available && d.entries.some((e) => e.id === id && e.otp)) await keyring.deleteKey('totp:' + id).catch(() => {});
  d.entries = d.entries.filter((e) => e.id !== id);
  changed();
  return true;
}

// ---- one-time codes (TOTP): the secret is its own keyring item ("totp:<login id>"); passwords.json only marks the login
async function setOtp(id, input) {
  need();
  const e = find(id);
  if (!e) return false;
  const o = pwtools.parseOtp(input);
  if (!o) throw new Error('bad-otp');
  await keyring.storeKey('totp:' + id, JSON.stringify(o));
  e.otp = true; e.updated = Date.now();
  changed();
  return true;
}
async function removeOtp(id) {
  need();
  const e = find(id);
  if (!e) return false;
  await keyring.deleteKey('totp:' + id).catch(() => {});
  delete e.otp; e.updated = Date.now();
  changed();
  return true;
}
async function otpSecret(id) {
  const e = find(id);
  if (!e || !e.otp || !available) return null;
  try { const s = await keyring.getKey('totp:' + id); return s ? JSON.parse(s) : null; } catch { return null; }
}
async function otpCode(id) { const o = await otpSecret(id); return o ? pwtools.totp(o) : null; }

function markUsed(id) { const e = find(id); if (e) { e.used = Date.now(); changed(); } }

// Entries for a page: same origin first, then the same site (e.g. www. / login. subdomains, same scheme).
function forOrigin(origin, siteOf) {
  const o = originOf(origin);
  if (!o) return [];
  const u = new URL(o);
  const site = siteOf(u.hostname);
  const out = [];
  for (const e of load().entries) {
    if (e.origin === o) out.push({ id: e.id, username: e.username, related: false, used: e.used || 0 });
    else {
      const x = new URL(e.origin);
      if (x.protocol === u.protocol && site && siteOf(x.hostname) === site) out.push({ id: e.id, username: e.username, related: x.host, used: e.used || 0 });
    }
  }
  return out.sort((a, b) => (a.related ? 1 : 0) - (b.related ? 1 : 0) || b.used - a.used);
}

function match(origin, username) {
  const o = originOf(origin);
  return load().entries.find((e) => e.origin === o && e.username === username) || null;
}

function isNever(origin) { return load().never.includes(originOf(origin)); }
function addNever(origin) { const o = originOf(origin); if (o && !load().never.includes(o)) { data.never.push(o); changed(); } }
function removeNever(origin) { const d = load(); d.never = d.never.filter((x) => x !== origin); changed(); }
function neverList() { return [...load().never]; }

// Import [{origin|url, username, password, title}], skipping exact duplicates; same login with another password is updated.
async function importEntries(items, source) {
  need();
  let added = 0, updated = 0, skipped = 0, invalid = 0;
  for (const it of items) {
    const o = originOf(it.origin || it.url);
    if (!o || !it.password) { invalid++; continue; }
    const ex = match(o, it.username || '');
    if (ex) {
      let same = false;
      try { same = (await keyring.get(ex.id)) === it.password; } catch {}
      if (it.otp && !ex.otp && pwtools.parseOtp(it.otp)) { await keyring.storeKey('totp:' + ex.id, JSON.stringify(pwtools.parseOtp(it.otp))); ex.otp = true; if (same) { updated++; continue; } }
      if (same) { skipped++; continue; }
      await keyring.store(ex.id, ex.origin, ex.username, it.password);
      ex.updated = Date.now(); updated++;
      continue;
    }
    const now = Date.now();
    const e = { id: crypto.randomUUID(), origin: o, username: String(it.username || ''), title: String(it.title || ''),
      created: it.created || now, updated: now, used: 0, source };
    await keyring.store(e.id, e.origin, e.username, it.password);
    if (it.otp && pwtools.parseOtp(it.otp)) { await keyring.storeKey('totp:' + e.id, JSON.stringify(pwtools.parseOtp(it.otp))); e.otp = true; }
    load().entries.push(e);
    added++;
  }
  if (added || updated) changed();
  return { added, updated, skipped, invalid };
}

// every login with its password (for exports and the encrypted profile backup)
async function allWithSecrets() {
  need();
  const out = [];
  for (const e of load().entries) {
    let pw = e.enc ? legacy(e) : null;
    if (pw == null) { try { pw = await keyring.get(e.id); } catch {} }
    if (pw == null) continue;
    const otp = e.otp ? await otpSecret(e.id) : null;
    out.push({ origin: e.origin, username: e.username, password: pw, title: e.title || '', created: e.created, source: e.source || '',
      otp: otp ? pwtools.otpUri(otp, `${new URL(e.origin).hostname}:${e.username}`) : '' });
  }
  return out;
}

// for the security check: each login's site and password, kept only in the main process
async function auditList(siteOf) {
  need();
  const out = [];
  for (const e of load().entries) {
    let pw = e.enc ? legacy(e) : null;
    if (pw == null) { try { pw = await keyring.get(e.id); } catch {} }
    if (pw != null) out.push({ id: e.id, site: siteOf(new URL(e.origin).hostname) || e.origin, password: pw });
  }
  return out;
}

const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
async function exportCsv() {
  const rows = ['name,url,username,password,note'];
  for (const e of await allWithSecrets()) rows.push([q(e.title || new URL(e.origin).hostname), q(e.origin + '/'), q(e.username), q(e.password), q('')].join(','));
  return rows.join('\n') + '\n';
}
// Apple Passwords / Safari CSV columns (what Safari itself exports and imports)
async function exportAppleCsv() {
  const rows = ['Title,URL,Username,Password,Notes,OTPAuth'];
  for (const e of await allWithSecrets()) {
    const host = new URL(e.origin).hostname;
    rows.push([q(`${host} (${e.username})`), q(e.origin + '/'), q(e.username), q(e.password), q(''), q(e.otp || '')].join(','));
  }
  return rows.join('\n') + '\n';
}

module.exports = {
  init, status, list, reveal, add, update, remove, markUsed, setOtp, removeOtp, otpCode, auditList, forOrigin, match, isNever, addNever, removeNever, neverList,
  importEntries, allWithSecrets, exportCsv, exportAppleCsv, originOf, flush, onChange: (fn) => listeners.add(fn),
};
