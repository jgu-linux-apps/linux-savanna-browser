'use strict';
// Payment cards for autofill (like Safari). The card number is a GNOME keyring item ("Savanna: card •••• 1234 (Visa)");
// cards.json keeps only: id, holder name, brand, last 4 digits, expiry, nickname, created, used.
// The security code (CVV/CVC) is never stored.
const crypto = require('crypto');
const { readJSON, saveSoon, writeJSON } = require('./store');
const keyring = require('./keyring');

const FILE = 'cards.json';
let data = null;
const listeners = new Set();
function load() {
  if (!data) { data = readJSON(FILE, null); if (!data || !Array.isArray(data.cards)) data = { version: 1, cards: [] }; }
  return data;
}
function changed() { saveSoon(FILE, () => data, 300); for (const fn of listeners) fn(); }
function flush() { if (data) writeJSON(FILE, data); }

const digits = (s) => String(s || '').replace(/[\s-]/g, '');
function luhn(num) {
  let sum = 0;
  for (let i = 0; i < num.length; i++) {
    let d = Number(num[num.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}
function brandOf(n) {
  if (/^4/.test(n)) return 'Visa';
  if (/^(5[1-5]|2(2[2-9][1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720))/.test(n)) return 'Mastercard';
  if (/^3[47]/.test(n)) return 'American Express';
  if (/^(5018|5020|5038|56|57|58|6304|67)/.test(n)) return 'Maestro';
  if (/^(6011|65|64[4-9])/.test(n)) return 'Discover';
  if (/^35(2[89]|[3-8]\d)/.test(n)) return 'JCB';
  return 'Card';
}
function validate({ number, expMonth, expYear }) {
  const n = digits(number);
  if (!/^\d{12,19}$/.test(n) || !luhn(n)) throw new Error('bad-number');
  const m = Number(expMonth), y = Number(String(expYear).length === 2 ? '20' + expYear : expYear);
  if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2100)) throw new Error('bad-expiry');
  return { n, m, y };
}
const labelOf = (c) => `Savanna: card •••• ${c.last4} (${c.brand})`;

function list() { return load().cards.map((c) => Object.assign({}, c)); }

async function add({ number, holder = '', expMonth, expYear, nickname = '' }) {
  const { n, m, y } = validate({ number, expMonth, expYear });
  const c = { id: crypto.randomUUID(), holder: String(holder).slice(0, 100), brand: brandOf(n), last4: n.slice(-4), expMonth: m, expYear: y,
    nickname: String(nickname).slice(0, 60), created: Date.now(), used: 0 };
  if (load().cards.some((x) => x.last4 === c.last4 && x.brand === c.brand && x.expMonth === m && x.expYear === y)) throw new Error('duplicate');
  await keyring.storeCard(c.id, labelOf(c), n);
  data.cards.push(c);
  changed();
  return c.id;
}
async function update(id, { holder, expMonth, expYear, nickname }) {
  const c = load().cards.find((x) => x.id === id);
  if (!c) return false;
  if (expMonth != null || expYear != null) {
    const m = Number(expMonth ?? c.expMonth), y = Number(expYear ?? c.expYear);
    if (!(m >= 1 && m <= 12) || !(y >= 2000 && y <= 2100)) throw new Error('bad-expiry');
    c.expMonth = m; c.expYear = y;
  }
  if (holder != null) c.holder = String(holder).slice(0, 100);
  if (nickname != null) c.nickname = String(nickname).slice(0, 60);
  changed();
  return true;
}
async function remove(id) {
  const d = load();
  if (!d.cards.some((c) => c.id === id)) return false;
  await keyring.deleteCard(id);
  d.cards = d.cards.filter((c) => c.id !== id);
  changed();
  return true;
}
async function number(id) { return load().cards.some((c) => c.id === id) ? keyring.getCard(id) : null; }
function markUsed(id) { const c = load().cards.find((x) => x.id === id); if (c) { c.used = Date.now(); changed(); } }

// for the encrypted profile backup
async function allWithNumbers() {
  const out = [];
  for (const c of load().cards) { const n = await keyring.getCard(c.id).catch(() => null); if (n) out.push(Object.assign({}, c, { number: n })); }
  return out;
}
async function importCards(list) {
  let added = 0, skipped = 0;
  for (const c of list || []) {
    try { await add({ number: c.number, holder: c.holder, expMonth: c.expMonth, expYear: c.expYear, nickname: c.nickname }); added++; } catch { skipped++; }
  }
  return { added, skipped };
}

module.exports = { list, add, update, remove, number, markUsed, allWithNumbers, importCards, flush, luhn, brandOf, validate, onChange: (fn) => listeners.add(fn) };
