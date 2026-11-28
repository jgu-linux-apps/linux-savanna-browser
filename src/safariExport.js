'use strict';
// Reads the ZIP made by Safari "Export" (iPhone/iPad iOS 18.2+, Mac): bookmarks (HTML), passwords (CSV) and
// history (JSON), from every profile in the archive. Payment cards and extensions are never imported.
// The archive is unencrypted, so nothing from it is cached or logged.
const path = require('path');
const { readZip } = require('./zip');
const importers = require('./importers');
const pwimport = require('./pwimport');

function historyFrom(json) {
  const out = [];
  const visit = (v) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) visit(x); return; }
    const url = v.url || v.URL;
    if (typeof url === 'string' && /^https?:\/\//.test(url)) {
      // times: microseconds (time_usec), milliseconds or seconds since 1970
      const raw = Number(v.time_usec ?? v.visit_time ?? v.timestamp ?? v.lastVisited ?? v.time ?? 0);
      const t = raw > 1e14 ? raw / 1000 : raw > 1e11 ? raw : raw * 1000;
      out.push({ url, title: String(v.title || v.name || ''), time: t > 0 ? Math.round(t) : Date.now(),
        visits: Math.max(1, Number(v.visit_count ?? v.visitCount ?? 1) || 1) });
      return;
    }
    for (const k of Object.keys(v)) if (typeof v[k] === 'object') visit(v[k]);
  };
  visit(json);
  return out;
}

function read(file) {
  const result = { bookmarks: { items: [], barItems: [] }, passwords: [], history: [], files: [], ignored: [] };
  for (const e of readZip(file)) {
    const base = path.basename(e.name);
    const lower = base.toLowerCase();
    if (/card|payment|karte|karty/i.test(base) || /extension/i.test(base)) { result.ignored.push(e.name); continue; }
    if (e.size > 100 * 1024 * 1024) { result.ignored.push(e.name); continue; }
    const text = () => e.read().toString('utf8');
    try {
      if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const t = text();
        if (!/NETSCAPE-Bookmark-file|<DT>/i.test(t)) { result.ignored.push(e.name); continue; }
        const tree = importers.parseHtml(t);
        result.bookmarks.items.push(...tree.items);
        result.bookmarks.barItems.push(...tree.barItems);
        result.files.push(e.name);
      } else if (lower.endsWith('.csv')) {
        const { items } = pwimport.readCsv(text());
        result.passwords.push(...items);
        result.files.push(e.name);
      } else if (lower.endsWith('.json')) {
        const h = historyFrom(JSON.parse(text()));
        if (h.length) { result.history.push(...h); result.files.push(e.name); } else result.ignored.push(e.name);
      } else result.ignored.push(e.name);
    } catch {
      result.ignored.push(e.name);
    }
  }
  return result;
}

function count(r) {
  return { bookmarks: importers.count(r.bookmarks), passwords: r.passwords.filter((p) => p.password).length, history: r.history.length };
}

module.exports = { read, count, historyFrom };
