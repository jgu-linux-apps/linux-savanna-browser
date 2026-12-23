'use strict';
// What an extension wants and what Savanna can give it: plain facts from its manifest, no Electron here (tests).
const fs = require('fs');
const path = require('path');

const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, ''));
function manifest(dir, lang = 'en') {
  const m = readJSON(path.join(dir, 'manifest.json'));
  if (![2, 3].includes(m.manifest_version) || typeof m.name !== 'string' || typeof m.version !== 'string') throw new Error('bad manifest');
  // "__MSG_name__" -> the text in the user's language, else in the extension's default one
  let msgs = null;
  const text = (s) => String(s || '').replace(/__MSG_(\w+)__/g, (all, k) => {
    if (!msgs) { msgs = {}; for (const l of [m.default_locale, lang]) try { const j = readJSON(path.join(dir, '_locales', String(l).replace(/[^\w-]/g, ''), 'messages.json')); for (const [a, v] of Object.entries(j)) msgs[a.toLowerCase()] = v.message; } catch {} }
    return msgs[k.toLowerCase()] || all;
  });
  return { raw: m, name: text(m.name).slice(0, 80), version: m.version, description: text(m.description).slice(0, 300) };
}
const inside = (dir, f) => { const p = path.resolve(dir, String(f).replace(/^\/+/, '')); return p.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(p) ? p : null; };
function iconOf(dir, m) {
  const a = (m.raw.action || m.raw.browser_action || {}).default_icon, all = Object.assign({}, typeof a === 'string' ? { 32: a } : a, m.raw.icons);
  const size = Object.keys(all).map(Number).sort((x, y) => x - y), f = size.length && inside(dir, all[size.find((x) => x >= 32) || size[size.length - 1]]);
  return f && fs.statSync(f).size < 500000 ? `data:image/${/\.svg$/i.test(f) ? 'svg+xml' : 'png'};base64,` + fs.readFileSync(f).toString('base64') : null;
}
const pageOf = (dir, f) => (f && inside(dir, String(f).split(/[?#]/)[0]) ? String(f).replace(/^\/+/, '') : null);

// things Savanna has no counterpart for: the extension loads, but this part of it does nothing
const MISSING = { cookies: 'cookies', declarativeNetRequest: 'block', declarativeNetRequestWithHostAccess: 'block', webRequestBlocking: 'block', nativeMessaging: 'native', sidePanel: 'panel', debugger: 'debugger', proxy: 'proxy', identity: 'identity', bookmarks: 'bookmarks', history: 'history', downloads: 'downloads', tabGroups: 'tabs', tabCapture: 'capture', desktopCapture: 'capture', offscreen: 'offscreen', userScripts: 'userscripts', vpnProvider: 'proxy', privacy: 'privacy', sessions: 'tabs' };
function facts(m) {
  const r = m.raw, perms = [...(r.permissions || []), ...(r.optional_permissions || [])].filter((x) => typeof x === 'string');
  const hosts = [...(r.host_permissions || []), ...perms.filter((x) => /:\/\/|<all_urls>/.test(x)), ...(r.content_scripts || []).flatMap((c) => c.matches || [])].map(String);
  const all = hosts.some((h) => h === '<all_urls>' || /^(\*|https?):\/\/\*\//.test(h));
  const sites = [...new Set(hosts.map((h) => (/:\/\/(?:\*\.)?([^/*]+)/.exec(h) || [])[1]).filter(Boolean))];
  const missing = new Set(perms.map((x) => MISSING[x]).filter(Boolean));
  if (r.chrome_url_overrides) missing.add('newtab'); if (r.side_panel) missing.add('panel'); if (r.commands && Object.keys(r.commands).length) missing.add('commands'); if (r.omnibox) missing.add('omnibox'); if (r.externally_connectable) missing.add('external');
  return { all, sites: all ? [] : sites.slice(0, 12), wants: ['cookies', 'webRequest', 'clipboardRead', 'geolocation', 'tabs', 'scripting'].filter((x) => perms.includes(x) || (x === 'tabs' && perms.includes('webNavigation'))), missing: [...missing] };
}
const actionOf = (dir, m) => { const a = m.raw.action || m.raw.browser_action || m.raw.page_action; return a ? { popup: pageOf(dir, a.default_popup), title: m.name } : null; };
const optionsOf = (dir, m) => pageOf(dir, (m.raw.options_ui && m.raw.options_ui.page) || m.raw.options_page);
// a Chrome Web Store address or a bare id -> id
const storeId = (s) => (/(?:^|\/)([a-p]{32})(?=$|[/?#])/.exec(String(s || '').trim()) || [])[1] || null;
module.exports = { manifest, iconOf, facts, actionOf, optionsOf, storeId };
