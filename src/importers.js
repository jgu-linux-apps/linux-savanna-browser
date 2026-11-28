'use strict';
// Bookmark importers: Netscape HTML (Safari export, also Chrome/Firefox/Brave HTML exports),
// Chromium-family profiles (Chrome, Chromium, Brave, Edge, Vivaldi) and Firefox profiles.
// Returns { items, barItems } trees of {type:'folder'|'url', title, url?, added?, children?}.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();

// ---------- Netscape HTML ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return ENT[e.toLowerCase()] ?? m;
  }).trim();
}
function attrs(s) {
  const out = {};
  for (const m of (s || '').matchAll(/([a-z_:-]+)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/gi)) {
    out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return out;
}

const BAR_NAMES = new Set(['favorites', 'favourites', 'ulubione', 'bookmarks bar', 'bookmarksbar',
  'bookmarks toolbar', 'pasek zakładek', 'pasek ulubionych', 'favoris', 'favoriten', 'lesezeichenleiste']);
const SKIP_IDS = new Set(['com.apple.readinglist']);

function parseHtml(html) {
  const root = { type: 'folder', title: '', children: [], attrs: {} };
  const stack = [root];
  let pending = null;   // folder from the last <H3>, waiting for its <DL>
  const tagRe = /<(\/?)(dl|h3|a)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const closing = m[1] === '/', tag = m[2].toLowerCase();
    const top = stack[stack.length - 1];
    if (tag === 'dl' && !closing) {
      if (pending) { stack.push(pending); pending = null; } else stack.push(top);   // stray DL: stay in place
    } else if (tag === 'dl' && closing) {
      if (stack.length > 1) stack.pop();
    } else if (!closing && (tag === 'h3' || tag === 'a')) {
      const end = html.toLowerCase().indexOf(`</${tag}>`, tagRe.lastIndex);
      const text = decode((end > -1 ? html.slice(tagRe.lastIndex, end) : '').replace(/<[^>]*>/g, ''));
      if (end > -1) tagRe.lastIndex = end + tag.length + 3;
      const a = attrs(m[3]);
      const added = a.add_date ? Number(a.add_date) * 1000 : undefined;
      if (tag === 'h3') {
        pending = { type: 'folder', title: text, children: [], attrs: a, added };
        top.children.push(pending);
      } else if (a.href) {
        top.children.push({ type: 'url', title: text || a.href, url: a.href, added });
        pending = null;
      }
    }
  }
  // The usual layout is <H1>Bookmarks</H1><DL> with everything inside root.
  const items = [], barItems = [];
  for (const node of root.children) {
    if (node.type === 'folder') {
      const id = (node.attrs.id || '').toLowerCase();
      if (SKIP_IDS.has(id)) continue;
      if (node.attrs.personal_toolbar_folder === 'true' || id === 'bookmarksbar' || BAR_NAMES.has(node.title.toLowerCase())) {
        barItems.push(...node.children);
        continue;
      }
    }
    items.push(node);
  }
  return { items, barItems };
}

// ---------- Chromium family ----------
const CHROMIUM = [
  ['Google Chrome', '.config/google-chrome'], ['Google Chrome', '.var/app/com.google.Chrome/config/google-chrome'],
  ['Google Chrome Beta', '.config/google-chrome-beta'], ['Chromium', '.config/chromium'],
  ['Chromium', 'snap/chromium/common/chromium'], ['Chromium', '.var/app/org.chromium.Chromium/config/chromium'],
  ['Brave', '.config/BraveSoftware/Brave-Browser'], ['Brave', '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser'],
  ['Brave', 'snap/brave/current/.config/BraveSoftware/Brave-Browser'],
  ['Microsoft Edge', '.config/microsoft-edge'], ['Vivaldi', '.config/vivaldi'],
];

function chromeTime(v) {
  const n = Number(v);
  return n > 0 ? Math.round(n / 1000 - 11644473600000) : undefined;
}

function chromiumSources() {
  const out = [];
  for (const [browser, rel] of CHROMIUM) {
    const base = path.join(HOME, rel);
    let names = {};
    try { names = JSON.parse(fs.readFileSync(path.join(base, 'Local State'), 'utf8')).profile.info_cache || {}; } catch {}
    let dirs = [];
    try { dirs = fs.readdirSync(base); } catch { continue; }
    for (const d of dirs) {
      const file = path.join(base, d, 'Bookmarks');
      if (!fs.existsSync(file)) continue;
      out.push({ kind: 'chromium', browser, profile: (names[d] && names[d].name) || d, path: file });
    }
  }
  return out;
}

function readChromium(file) {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const conv = (n) => n.type === 'folder'
    ? { type: 'folder', title: n.name, added: chromeTime(n.date_added), children: (n.children || []).map(conv) }
    : { type: 'url', title: n.name, url: n.url, added: chromeTime(n.date_added) };
  const r = json.roots || {};
  const items = [];
  if (r.other && r.other.children && r.other.children.length) items.push(...r.other.children.map(conv));
  if (r.synced && r.synced.children && r.synced.children.length) items.push(conv(r.synced));
  return { items, barItems: ((r.bookmark_bar && r.bookmark_bar.children) || []).map(conv) };
}

// ---------- Firefox ----------
const FIREFOX = ['.mozilla/firefox', 'snap/firefox/common/.mozilla/firefox', '.var/app/org.mozilla.firefox/.mozilla/firefox'];

function firefoxSources() {
  const out = [];
  for (const rel of FIREFOX) {
    const base = path.join(HOME, rel);
    let ini;
    try { ini = fs.readFileSync(path.join(base, 'profiles.ini'), 'utf8'); } catch { continue; }
    for (const block of ini.split(/^\[/m)) {
      if (!/^Profile/i.test(block)) continue;
      const get = (k) => (block.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1];
      const p = get('Path');
      if (!p) continue;
      const dirPath = get('IsRelative') === '0' ? p : path.join(base, p);
      const file = path.join(dirPath.trim(), 'places.sqlite');
      if (fs.existsSync(file)) out.push({ kind: 'firefox', browser: 'Firefox', profile: (get('Name') || p).trim(), path: file });
    }
  }
  return out;
}

function readFirefox(file) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { throw new Error('sqlite-unavailable'); }
  // Firefox keeps the database locked while running: read a private copy.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'savanna-ff-'));
  try {
    for (const ext of ['', '-wal']) {
      try { fs.copyFileSync(file + ext, path.join(tmp, 'places.sqlite' + ext)); } catch {}
    }
    const db = new DatabaseSync(path.join(tmp, 'places.sqlite'), { readOnly: true });
    const rows = db.prepare(`SELECT b.id, b.type, b.parent, b.position, b.title, b.dateAdded, b.guid, p.url
      FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position`).all();
    db.close();
    const byParent = new Map();
    const byGuid = new Map();
    for (const r of rows) {
      if (!byParent.has(r.parent)) byParent.set(r.parent, []);
      byParent.get(r.parent).push(r);
      byGuid.set(r.guid, r);
    }
    const conv = (r) => {
      const added = r.dateAdded ? Math.round(Number(r.dateAdded) / 1000) : undefined;
      if (r.type === 2) return { type: 'folder', title: r.title || '', added, children: (byParent.get(r.id) || []).map(conv).filter(Boolean) };
      if (r.type === 1 && r.url && !r.url.startsWith('place:')) return { type: 'url', title: r.title || r.url, url: r.url, added };
      return null;
    };
    const kids = (guid) => { const r = byGuid.get(guid); return r ? (byParent.get(r.id) || []).map(conv).filter(Boolean) : []; };
    const items = [...kids('menu________'), ...kids('unfiled_____')];
    const mobile = kids('mobile______');
    if (mobile.length) items.push({ type: 'folder', title: 'Mobile', children: mobile });
    return { items, barItems: kids('toolbar_____') };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function sources() {
  return [...chromiumSources(), ...firefoxSources()];
}

function read(src) {
  if (src.kind === 'chromium') return readChromium(src.path);
  if (src.kind === 'firefox') return readFirefox(src.path);
  if (src.kind === 'html') return parseHtml(fs.readFileSync(src.path, 'utf8'));
  throw new Error('unknown source');
}

function count(tree) {
  let n = 0;
  const rec = (l) => { for (const x of l || []) { if (x.type === 'url') n++; else rec(x.children); } };
  rec(tree.items); rec(tree.barItems);
  return n;
}

module.exports = { sources, read, parseHtml, count };
