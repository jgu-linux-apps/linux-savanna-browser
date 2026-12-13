'use strict';
// Local bookmark tree: { bar: folder, other: folder }. Nodes: {id, type:'folder'|'url', title, url?, added, children?}.
const crypto = require('crypto');
const { readJSON, saveSoon } = require('./store');

const newId = () => crypto.randomUUID();
const folder = (title, children = []) => ({ id: newId(), type: 'folder', title, added: Date.now(), children });

let data = readJSON('bookmarks.json', null);
if (!data || !data.bar || !data.other) {
  data = { version: 1, bar: Object.assign(folder('Favorites'), { id: 'bar' }), other: Object.assign(folder('Other'), { id: 'other' }) };
}
const listeners = new Set();

function changed() {
  saveSoon('bookmarks.json', () => data);
  for (const fn of listeners) fn();
}

function* walk(node, parent = null) {
  yield [node, parent];
  if (node.children) for (const c of node.children) yield* walk(c, node);
}
function allNodes() { return [...walk(data.bar), ...walk(data.other)]; }
function find(id) { return allNodes().find(([n]) => n.id === id) || [null, null]; }

function normUrl(u) {
  try { const x = new URL(u); x.hash = ''; return x.toString().replace(/\/$/, ''); } catch { return u; }
}

function findByUrl(url) {
  const n = normUrl(url);
  for (const [node] of allNodes()) if (node.type === 'url' && normUrl(node.url) === n) return node;
  return null;
}

function add({ parentId = 'bar', title, url, index }) {
  const [parent] = find(parentId);
  if (!parent || parent.type !== 'folder') throw new Error('bad parent');
  if (!/^(https?|savanna|file):/i.test(url || '')) throw new Error('bad url');
  const node = { id: newId(), type: 'url', title: String(title || url).slice(0, 500), url, added: Date.now() };
  if (index == null) parent.children.push(node); else parent.children.splice(index, 0, node);
  changed();
  return node;
}

function addFolder({ parentId = 'other', title }) {
  const [parent] = find(parentId);
  if (!parent || parent.type !== 'folder') throw new Error('bad parent');
  const node = folder(String(title || 'Folder').slice(0, 200));
  parent.children.push(node);
  changed();
  return node;
}

function update(id, { title, url }) {
  const [node] = find(id);
  if (!node) return null;
  if (title != null) node.title = String(title).slice(0, 500);
  if (url != null && node.type === 'url' && /^(https?|savanna|file):/i.test(url)) node.url = url;
  changed();
  return node;
}

function remove(id) {
  if (id === 'bar' || id === 'other') return false;
  const [node, parent] = find(id);
  if (!node || !parent) return false;
  parent.children = parent.children.filter((c) => c !== node);
  changed();
  return true;
}

function isInside(node, maybeChildId) {
  for (const [n] of walk(node)) if (n.id === maybeChildId) return true;
  return false;
}

function move(id, parentId, index) {
  const [node, oldParent] = find(id);
  const [parent] = find(parentId);
  if (!node || !oldParent || !parent || parent.type !== 'folder' || isInside(node, parentId)) return false;
  const oldIndex = oldParent.children.indexOf(node);
  oldParent.children.splice(oldIndex, 1);
  if (oldParent === parent && index > oldIndex) index--;
  const i = Math.max(0, Math.min(index == null ? parent.children.length : index, parent.children.length));
  parent.children.splice(i, 0, node);
  changed();
  return true;
}

// Imported tree: [{type, title, url?, added?, children?}] plus optional `bar` items.
function importTree({ label, items, barItems }) {
  const seen = new Set(allNodes().filter(([n]) => n.type === 'url').map(([n]) => normUrl(n.url)));
  let added = 0, skipped = 0;
  const convert = (list) => {
    const out = [];
    for (const it of list || []) {
      if (it.type === 'folder') {
        const kids = convert(it.children);
        if (kids.length) out.push(Object.assign(folder(it.title || 'Folder', kids), { added: it.added || Date.now() }));
      } else if (it.url && /^(https?|file):/i.test(it.url)) {
        const n = normUrl(it.url);
        if (seen.has(n)) { skipped++; continue; }
        seen.add(n);
        added++;
        out.push({ id: newId(), type: 'url', title: (it.title || it.url).slice(0, 500), url: it.url, added: it.added || Date.now() });
      }
    }
    return out;
  };
  const bar = convert(barItems);
  const rest = convert(items);
  if (bar.length) {
    if (!data.bar.children.length) data.bar.children.push(...bar);
    else rest.unshift(folder(label.bar, bar));
  }
  if (rest.length) data.other.children.push(folder(label.folder, rest));
  if (added) changed();
  return { added, skipped };
}

// whole tree from a profile backup (only used when the local tree is empty)
function replace(d) {
  if (!d || !d.bar || !d.other || !Array.isArray(d.bar.children) || !Array.isArray(d.other.children)) throw new Error('bad bookmarks');
  data = { version: 1, bar: Object.assign({}, d.bar, { id: 'bar', type: 'folder' }), other: Object.assign({}, d.other, { id: 'other', type: 'folder' }) };
  changed();
}
function isEmpty() { return !data.bar.children.length && !data.other.children.length; }

function search(q, limit = 8) {
  q = (q || '').toLowerCase().trim();
  if (!q) return [];
  const out = [];
  for (const [n] of allNodes()) {
    if (n.type !== 'url') continue;
    if ((n.title || '').toLowerCase().includes(q) || n.url.toLowerCase().includes(q)) {
      out.push({ title: n.title, url: n.url });
      if (out.length >= limit) break;
    }
  }
  return out;
}

function exportHtml() {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const t = (ms) => Math.floor((ms || Date.now()) / 1000);
  const rec = (node, depth, bar) => {
    const pad = '    '.repeat(depth);
    if (node.type === 'url') return `${pad}<DT><A HREF="${esc(node.url)}" ADD_DATE="${t(node.added)}">${esc(node.title)}</A>\n`;
    let s = `${pad}<DT><H3 ADD_DATE="${t(node.added)}"${bar ? ' PERSONAL_TOOLBAR_FOLDER="true"' : ''}>${esc(node.title)}</H3>\n${pad}<DL><p>\n`;
    for (const c of node.children) s += rec(c, depth + 1, false);
    return s + `${pad}</DL><p>\n`;
  };
  return '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n'
    + '<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n' + rec(data.bar, 1, true)
    + data.other.children.map((c) => rec(c, 1, false)).join('') + '</DL><p>\n';
}

module.exports = {
  get: () => data, find: (id) => find(id), replace, isEmpty, add, addFolder, update, remove, move, findByUrl, importTree, search, exportHtml,
  onChange: (fn) => listeners.add(fn),
};
