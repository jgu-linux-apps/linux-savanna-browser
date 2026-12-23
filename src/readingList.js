'use strict';
// "Read later" list: [{url, title, added, read}], newest first. Kept in reading.json, only on this computer.
const store = require('./store');

let data = store.readJSON('reading.json', []);
if (!Array.isArray(data)) data = [];
data = data.filter((x) => x && /^https?:/.test(x.url)).slice(0, 2000);
const listeners = new Set();
const key = (u) => { try { const x = new URL(u); x.hash = ''; return x.toString().replace(/\/$/, ''); } catch { return String(u); } };
const changed = () => { store.saveSoon('reading.json', () => data); for (const fn of listeners) fn(); };
const find = (url) => data.find((x) => key(x.url) === key(url)) || null;

function add(url, title) {
  if (!/^https?:/.test(url || '')) return null;
  const old = find(url);
  if (old) data.splice(data.indexOf(old), 1);   // added again: unread and on top
  const it = { url, title: String(title || (old && old.title) || url).slice(0, 300), added: Date.now(), read: false };
  data.unshift(it);
  if (data.length > 2000) data.length = 2000;
  changed();
  return it;
}
function remove(url) { const it = find(url); if (it) { data.splice(data.indexOf(it), 1); changed(); } return !!it; }
function setRead(url, read = true) { const it = find(url); if (it && it.read !== !!read) { it.read = !!read; changed(); } return !!it; }
function list(q = '') {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  return data.filter((x) => words.every((w) => `${x.title} ${x.url}`.toLowerCase().includes(w)));
}
module.exports = { add, remove, setRead, list, has: (url) => !!find(url), unread: () => data.filter((x) => !x.read).length, get data() { return data; }, onChange: (fn) => listeners.add(fn) };
