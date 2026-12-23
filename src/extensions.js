'use strict';
// Chrome extensions: installing (Web Store, .crx/.zip, folder), the chrome.* parts Electron lacks (extApi.js asks,
// this file answers), toolbar buttons with popups, updates. Normal windows only; private windows never load extensions.
const { WebContentsView, Notification, nativeImage, ipcMain, net, webFrameMain } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const crx = require('./crx');
const X = require('./extList');
const store = require('./store');

const STORE = 'https://clients2.google.com/service/update2/crx';
const root = () => path.join(store.dir(), 'extensions');
let list = [];               // [{id, dir, from: 'store'|'file'|'folder', enabled, pinned, name, version, hold}]
const live = new Map();      // id -> {rec, man, badge, color, title, popup, icon, off, menus, tabs: Map(tabId -> overrides)}
let H = null;                // what main.js gives: {ses, wins, tabOf, addTab, activate, focused, changed, lang, confirmText, ...}
let preloads = false, popup = null;

const save = () => store.saveSoon('extensions.json', () => list, 200);
const recOf = (id) => list.find((x) => x.id === id);
const idIn = (url) => (/^chrome-extension:\/\/([a-p]{32})(\/|$)/.exec(String(url || '')) || [])[1] || null;
const chromeVersion = () => process.versions.chrome;

// ---------------------------------------------------------------- loading
function usePreloads() {
  if (preloads) return; preloads = true;
  const filePath = path.join(__dirname, 'extApi.js');
  for (const type of ['service-worker', 'frame']) H.ses.registerPreloadScript({ type, filePath, id: 'savanna-ext-' + type });
  H.ses.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
    if (runningStatus !== 'starting') return;
    const sw = H.ses.serviceWorkers.getWorkerFromVersionID(versionId), id = sw && idIn(sw.scope);
    if (!id || sw.__savanna) return;
    sw.__savanna = true;
    sw.ipc.on('ext:info', (e) => { e.returnValue = infoFor(id); });
    sw.ipc.handle('ext:call', (_e, name, args) => answer(id, name, args, null));
  });
}
const senderId = (e) => { try { return idIn(e.senderFrame.url) || idIn(e.senderFrame.origin + '/'); } catch { return null; } };
ipcMain.on('ext:info', (e) => { e.returnValue = infoFor(senderId(e)); });
ipcMain.handle('ext:call', (e, name, args) => { const id = senderId(e); if (!id) throw new Error('forbidden'); return answer(id, name, args, e.sender); });
function infoFor(id) {
  const rec = recOf(id); if (!rec || !rec.enabled) return null;
  let m; try { m = (live.get(id) || {}).man || X.manifest(rec.dir, H.lang()); } catch { return null; }
  return { mv: m.raw.manifest_version, perms: (m.raw.permissions || []).filter((x) => typeof x === 'string'), shim: rec.from !== 'folder' && fs.existsSync(path.join(rec.dir, SHIM)) ? SHIM : null };
}

// Content scripts have no storage.sync either, and no preload reaches their world. The checked, unpacked copy therefore gets
// one more file, listed first in its manifest. A folder of the user's own is never changed.
const SHIM = 'savanna-sync.js';
function shim(dir) {
  const f = path.join(dir, 'manifest.json'), man = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  if (!(man.permissions || []).includes('storage')) return;
  const src = fs.readFileSync(path.join(__dirname, 'extApi.js'), 'utf8'), code = src.slice(src.indexOf('/*sync-begin*/'), src.indexOf('/*sync-end*/'));
  fs.writeFileSync(path.join(dir, SHIM), `${code}\nsyncStorage();\n`);
  let changed = false;
  for (const x of man.content_scripts || []) if (x.js && x.js.length && x.world !== 'MAIN' && x.js[0] !== SHIM) { x.js.unshift(SHIM); changed = true; }
  if (changed) fs.writeFileSync(f, JSON.stringify(man));
}

// why: null (switched on again), {start: true}, {reason: 'install' | 'update', previousVersion}
async function load(rec, why = null) {
  if (why && why.reason) rec.menus = [];   // the extension makes them again
  const man = X.manifest(rec.dir, H.lang());
  if (rec.from !== 'folder') shim(rec.dir);
  usePreloads();
  const e = await H.ses.extensions.loadExtension(rec.dir);
  if (e.id !== rec.id) { H.ses.extensions.removeExtension(e.id); throw new Error('id changed'); }
  const a = X.actionOf(rec.dir, man);
  live.set(rec.id, { rec, man, icon: X.iconOf(rec.dir, man), action: a, base: { text: '', color: '#6a46f5', title: a ? String(man.raw.action && man.raw.action.default_title || man.name).replace(/__MSG_\w+__/g, man.name) : '', popup: a && a.popup, on: true }, tabs: new Map(), menus: new Map((rec.menus || []).map((m) => [String(m.id), m])) });
  Object.assign(rec, { name: man.name, version: man.version });
  if (why && why.reason) emit(rec.id, 'runtime.onInstalled', why); else if (why && why.start) emit(rec.id, 'runtime.onStartup');
}
function unload(id) { closePopup(); live.delete(id); try { H.ses.extensions.removeExtension(id); } catch {} }
async function init(hooks) {
  H = hooks;
  list = (store.readJSON('extensions.json', []) || []).filter((x) => x && /^[a-p]{32}$/.test(x.id) && typeof x.dir === 'string');
  const on = list.filter((x) => x.enabled);
  await Promise.race([Promise.all(on.map((r) => load(r, { start: true }).catch((e) => { r.error = String(e.message).slice(0, 200); console.warn('[ext]', r.name, e.message); }))), new Promise((r) => setTimeout(r, 6000))]);
  if (on.length) H.changed();
}

// ---------------------------------------------------------------- installing
// Every way ends in a prepared folder and a plain summary the user has to accept; nothing runs before that.
const prepared = new Map();   // token -> {dir, id, from, temp}
function forget(token) { const p = prepared.get(token); prepared.delete(token); if (p && p.temp) fs.rmSync(p.dir, { recursive: true, force: true }); }
const folderId = (dir) => crx.idOfKey(Buffer.from(fs.realpathSync(dir)));   // Chromium's rule for unpacked folders without a key
function summary(dir, id, from, temp) {
  const man = X.manifest(dir, H.lang());
  if (man.raw.manifest_version === 2) { if (temp) fs.rmSync(dir, { recursive: true, force: true }); throw new Error('mv2'); }
  if (man.raw.theme) { if (temp) fs.rmSync(dir, { recursive: true, force: true }); throw new Error('theme'); }
  const token = crypto.randomBytes(8).toString('hex'); prepared.set(token, { dir, id, from, temp });
  for (const k of [...prepared.keys()].slice(0, -5)) forget(k);
  const old = recOf(id);
  return { token, id, from, name: man.name, version: man.version, description: man.description, icon: X.iconOf(dir, man), facts: X.facts(man), old: old ? old.version : null };
}
function fromPackage(buf, wantId, from) {
  const p = crx.open(buf);
  if (wantId && p.id !== wantId) throw new Error('bad signature');
  const dir = path.join(root(), '.new-' + crypto.randomBytes(6).toString('hex'));
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    crx.unzip(p.zip, dir);
    fs.rmSync(path.join(dir, '_metadata'), { recursive: true, force: true });   // the store's own file hashes; Chromium refuses the folder
    const mf = path.join(dir, 'manifest.json'), m = X.manifest(dir).raw;
    let key = p.key && p.key.toString('base64'); if (!key && typeof m.key === 'string') key = m.key.replace(/\s|-----[^-]+-----/g, '');
    if (!key) key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');   // a ZIP: any stable id will do
    m.key = key; delete m.update_url; fs.writeFileSync(mf, JSON.stringify(m));
    return summary(dir, crx.idOfKey(Buffer.from(key, 'base64')), from, true);
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}
async function download(url) {
  const r = await net.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(90000) });
  if (r.status === 204 || r.status === 404) throw new Error('not found');
  if (!r.ok) throw new Error('http ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length) throw new Error('not found');
  return buf;
}
const crxUrl = (id) => `${process.env.SAVANNA_TEST_STORE || STORE}?response=redirect&prodversion=${chromeVersion()}&acceptformat=crx3&x=${encodeURIComponent(`id=${id}&uc`)}`;
async function fromStore(text) {
  const id = X.storeId(text); if (!id) throw new Error('bad link');
  return fromPackage(await download(crxUrl(id)), id, 'store');
}
const fromFile = (file) => { if (fs.statSync(file).size > 200e6) throw new Error('too big'); return fromPackage(fs.readFileSync(file), null, 'file'); };
function fromFolder(dir) {
  const m = X.manifest(dir).raw;
  return summary(dir, typeof m.key === 'string' ? crx.idOfKey(Buffer.from(m.key.replace(/\s|-----[^-]+-----/g, ''), 'base64')) : folderId(dir), 'folder', false);
}
async function accept(token) {
  const p = prepared.get(token); if (!p) throw new Error('gone');
  prepared.delete(token);
  const old = recOf(p.id); let dir = p.dir;
  if (p.temp) { dir = path.join(root(), p.id, crypto.randomBytes(4).toString('hex')); fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 }); fs.renameSync(p.dir, dir); }
  if (old) unload(p.id);
  const rec = { id: p.id, dir, from: p.from, enabled: true, pinned: old ? old.pinned : true, name: '', version: '', added: Date.now() };
  try {
    list = [...list.filter((x) => x.id !== p.id), rec];
    await load(rec, old ? { reason: 'update', previousVersion: old.version } : { reason: 'install' });
  } catch (e) {   // the version before stays
    unload(p.id); if (p.temp) fs.rmSync(dir, { recursive: true, force: true });
    list = [...list.filter((x) => x !== rec), ...(old ? [old] : [])];
    if (old && old.enabled) await load(old).catch(() => {});
    H.changed(); throw e;
  }
  if (old && old.from !== 'folder' && old.dir !== dir) fs.rmSync(old.dir, { recursive: true, force: true });
  save(); H.changed();
  return rec.id;
}
async function setEnabled(id, on) {
  const rec = recOf(id); if (!rec || rec.enabled === !!on) return;
  rec.enabled = !!on; rec.error = '';
  if (on) await load(rec).catch((e) => { rec.error = String(e.message).slice(0, 200); }); else unload(id);
  save(); H.changed();
}
function setPinned(id, on) { const rec = recOf(id); if (rec) { rec.pinned = !!on; save(); H.changed(); } }
async function remove(id) {
  const rec = recOf(id), l = live.get(id); if (!rec) return;
  if (l && l.man.raw.background && (l.man.raw.permissions || []).includes('storage')) await new Promise((done) => { l.wiped = done; setTimeout(done, 2500); emit(id, 'savanna.wipe'); });
  unload(id); list = list.filter((x) => x !== rec); save(); H.changed();
  await H.ses.clearStorageData({ origin: `chrome-extension://${id}` }).catch(() => {});
  if (H.ses.storagePath && /^[a-p]{32}$/.test(id)) fs.rmSync(path.join(H.ses.storagePath, 'Local Extension Settings', id), { recursive: true, force: true });   // of one that was switched off
  if (rec.from !== 'folder') fs.rmSync(path.join(root(), id), { recursive: true, force: true });   // Savanna's own copy only
}
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
// store extensions: a new version replaces the old one by itself unless it wants more than before
async function checkUpdates() {
  const out = [];
  for (const rec of list.filter((x) => x.from === 'store')) {
    let s = null;
    try {
      s = await fromStore(rec.id);
      if (!newer(s.version, rec.version)) { forget(s.token); continue; }
      const was = X.facts(X.manifest(rec.dir)), more = (s.facts.all && !was.all) || s.facts.sites.some((x) => !was.all && !was.sites.includes(x)) || s.facts.wants.some((x) => !was.wants.includes(x));
      if (more) { rec.hold = s.version; forget(s.token); out.push({ id: rec.id, hold: true }); } else { const on = rec.enabled; await accept(s.token); if (!on) await setEnabled(rec.id, false); out.push({ id: rec.id, version: s.version }); }
    } catch (e) { if (s) forget(s.token); console.warn('[ext] update', rec.name, e.message); }
  }
  save(); if (out.length) H.changed();
  return out;
}

// ---------------------------------------------------------------- events for extensions
// right after loading, the worker is not registered yet and the first tries fail
async function wake(id) {
  for (let i = 0; i < 8 && live.has(id); i++) {
    try { return await H.ses.serviceWorkers.startWorkerForScope(`chrome-extension://${id}/`); } catch { await new Promise((r) => setTimeout(r, 150 * (i + 1))); }
  }
  console.warn('[ext] worker did not start', id); return null;
}
function emit(id, name, ...args) {
  const l = live.get(id); if (!l) return;
  const data = JSON.parse(JSON.stringify(args));
  for (const wc of require('electron').webContents.getAllWebContents()) if (!wc.isDestroyed() && idIn(wc.getURL()) === id) wc.send('ext:event', name, data);
  if (l.man.raw.background && l.man.raw.background.service_worker) wake(id).then((sw) => sw && sw.send('ext:event', name, data));
}
// events for all: wake nobody, tell only workers that are awake (a sleeping worker would be started by every page load)
function broadcast(name, make) {
  if (!live.size) return;
  const awake = new Set(Object.values(H.ses.serviceWorkers.getAllRunning()).map((x) => idIn(x.scope)));
  for (const id of live.keys()) if (awake.has(id) || popup) { const a = make(id); if (a) emit(id, name, ...a); }
}

// ---------------------------------------------------------------- tabs as extensions see them
const wcOf = (tab) => (tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null);
const windows = () => [...H.wins].filter((w) => !w.isPrivate && !w.base.isDestroyed());
const allTabs = () => windows().flatMap((w) => w.tabs.filter(wcOf));
const byId = (n) => allTabs().find((x) => wcOf(x).id === n);
const current = () => H.focused() || windows()[0];
function mayKnow(id, url, tab) {
  const l = live.get(id), f = l && (l.facts = l.facts || X.facts(l.man)); if (!f) return false;
  if (f.all || f.wants.includes('tabs') || idIn(url) === id || (tab && l.granted === wcOf(tab).id)) return true;
  let h = ''; try { h = new URL(url).hostname; } catch {} return f.sites.some((s) => h === s || h.endsWith('.' + s));
}
function tabInfo(id, tab) {
  const w = tab.win, wc = wcOf(tab), url = H.urlOf(tab) || tab.startUrl || 'savanna://newtab/';
  return Object.assign({ id: wc.id, index: w.tabs.indexOf(tab), windowId: w.base.id, active: w.active === tab, highlighted: w.active === tab, selected: w.active === tab, pinned: !!tab.pinned, audible: !!tab.audible, mutedInfo: { muted: wc.isAudioMuted() }, status: tab.sleep ? 'unloaded' : tab.loading ? 'loading' : 'complete', discarded: !!tab.sleep, autoDiscardable: true, incognito: false, groupId: -1 },
    mayKnow(id, url, tab) ? { url, title: tab.title || url, favIconUrl: tab.favicon || undefined } : {});
}
const winInfo = (id, w, o) => Object.assign({ id: w.base.id, focused: w.base.isFocused(), type: 'normal', state: w.base.isMinimized() ? 'minimized' : w.base.isMaximized() ? 'maximized' : 'normal', incognito: false, alwaysOnTop: false, ...w.base.getBounds() }, o && o.populate ? { tabs: w.tabs.filter(wcOf).map((x) => tabInfo(id, x)) } : {});
const globToRe = (p) => (p === '<all_urls>' ? /^(https?|file|ftp):/ : new RegExp('^' + String(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/^\\?\*:\/\//, 'https?://').replace(/:\/\/\*\\\./, '://([^/]+\\.)?').replace(/\*/g, '.*') + '$'));
const okUrl = (id, u) => { const s = String(u || ''); if (/^(https?):/.test(s)) return s; if (/^chrome-extension:/.test(s)) return idIn(s) === id ? s : null; if (/^[a-z][\w+.-]*:/i.test(s)) return null; return `chrome-extension://${id}/${s.replace(/^\/+/, '')}`; };

const state = (l, tabId) => Object.assign({}, l.base, tabId != null ? l.tabs.get(tabId) : null);
function setState(l, o, patch) { const id = o && o.tabId; if (id != null) l.tabs.set(id, Object.assign({}, l.tabs.get(id), patch)); else Object.assign(l.base, patch); H.changed(); }
const color = (c) => (Array.isArray(c) ? `rgb(${c.slice(0, 3).map((x) => Math.max(0, Math.min(255, x | 0))).join(', ')})` : /^#[0-9a-f]{3,8}$|^[a-z]{3,20}$|^rgba?\([\d., %]+\)$/i.test(String(c)) ? String(c) : null);

const API = {
  'savanna.wiped': (l) => { if (l.wiped) l.wiped(); },
  'action.setBadgeText': (l, o) => setState(l, o, { text: String((o && o.text) || '').slice(0, 5) }), 'action.getBadgeText': (l, o) => state(l, o && o.tabId).text,
  'action.setBadgeBackgroundColor': (l, o) => { const c = color(o && o.color); if (c) setState(l, o, { color: c }); }, 'action.getBadgeBackgroundColor': () => [106, 70, 245, 255], 'action.setBadgeTextColor': () => {},
  'action.setTitle': (l, o) => setState(l, o, { title: String((o && o.title) || '').slice(0, 200) }), 'action.getTitle': (l, o) => state(l, o && o.tabId).title,
  'action.setPopup': (l, o) => { const p = String((o && o.popup) || ''); setState(l, o, { popup: p ? p.replace(new RegExp(`^chrome-extension://${l.rec.id}/`), '').replace(/^\/+/, '') : null }); }, 'action.getPopup': (l, o) => { const p = state(l, o && o.tabId).popup; return p ? `chrome-extension://${l.rec.id}/${p}` : ''; },
  'action.enable': (l, id) => setState(l, { tabId: id }, { on: true }), 'action.disable': (l, id) => setState(l, { tabId: id }, { on: false }), 'action.isEnabled': (l, id) => state(l, id).on,
  'action.openPopup': (l) => press(l.rec.id, current()),
  'action.setIcon': (l, o) => {
    let src = null;
    if (o && o.image && o.image.data && o.image.width <= 256 && o.image.data.length === o.image.width * o.image.height * 4) { const b = Buffer.from(o.image.data); for (let i = 0; i < b.length; i += 4) { const r = b[i]; b[i] = b[i + 2]; b[i + 2] = r; } src = nativeImage.createFromBitmap(b, { width: o.image.width, height: o.image.height }).toDataURL(); } else if (o && o.path) src = X.iconOf(l.rec.dir, { raw: { icons: typeof o.path === 'string' ? { 32: o.path } : o.path } });
    if (src) setState(l, o, { icon: src });
  },
  'tabs.query': (l, q = {}) => {
    const me = current(), pats = q.url && [].concat(q.url).map(globToRe);
    return allTabs().map((x) => ({ x, i: tabInfo(l.rec.id, x) })).filter(({ x, i }) => (q.active == null || i.active === q.active) && (q.highlighted == null || i.active === q.highlighted) && (q.currentWindow == null || (x.win === me) === q.currentWindow) && (q.lastFocusedWindow == null || (x.win === me) === q.lastFocusedWindow)
      && (q.windowId == null || q.windowId === (q.windowId === -2 ? -2 : i.windowId)) && (q.pinned == null || i.pinned === q.pinned) && (q.audible == null || i.audible === q.audible) && (q.status == null || i.status === q.status) && (q.index == null || i.index === q.index) && (q.discarded == null || i.discarded === q.discarded)
      && (!pats || (i.url && pats.some((p) => p.test(i.url)))) && (q.title == null || (i.title && globToRe(q.title).test(i.title)))).map(({ i }) => i);
  },
  'tabs.get': (l, id) => { const tab = byId(id); if (!tab) throw new Error(`No tab with id: ${id}.`); return tabInfo(l.rec.id, tab); },
  'tabs.getCurrent': (l, _a, wc) => { const tab = wc && byId(wc.id); return tab ? tabInfo(l.rec.id, tab) : undefined; },
  'tabs.create': (l, o = {}) => { const url = o.url ? okUrl(l.rec.id, o.url) : 'savanna://newtab/'; if (!url) throw new Error('Invalid url'); const w = windows().find((x) => x.base.id === o.windowId) || current(); if (o.active !== false && o.selected !== false) closePopup(); return tabInfo(l.rec.id, w.addTab(url, { background: o.active === false || o.selected === false, index: Number.isInteger(o.index) ? o.index : null, pinned: !!o.pinned })); },
  'tabs.update': (l, id, o) => { if (typeof id === 'object') { o = id; id = null; } const tab = id == null ? current().active : byId(id); if (!tab) throw new Error('No tab'); o = o || {}; if (o.url) { const u = okUrl(l.rec.id, o.url); if (!u) throw new Error('Invalid url'); wcOf(tab).loadURL(u).catch(() => {}); } if (o.active || o.highlighted) tab.win.activate(tab); if (typeof o.muted === 'boolean') wcOf(tab).setAudioMuted(o.muted); if (typeof o.pinned === 'boolean') { tab.pinned = o.pinned; tab.win.pushState(); } return tabInfo(l.rec.id, tab); },
  'tabs.remove': (_l, ids) => { for (const id of [].concat(ids)) { const tab = byId(id); if (tab) H.closeTab(tab); } },
  'tabs.duplicate': (l, id) => { const tab = byId(id); return tab ? tabInfo(l.rec.id, tab.win.addTab(H.urlOf(tab), { opener: tab })) : undefined; },
  'tabs.reload': (_l, id, o) => { const tab = typeof id === 'number' ? byId(id) : current().active; if (tab) { if ((o || (typeof id === 'object' && id) || {}).bypassCache) wcOf(tab).reloadIgnoringCache(); else wcOf(tab).reload(); } },
  'tabs.goBack': (_l, id) => { const tab = id == null ? current().active : byId(id); if (tab) wcOf(tab).navigationHistory.goBack(); }, 'tabs.goForward': (_l, id) => { const tab = id == null ? current().active : byId(id); if (tab) wcOf(tab).navigationHistory.goForward(); },
  'tabs.move': (l, id) => { const tab = byId([].concat(id)[0]); return tab ? tabInfo(l.rec.id, tab) : undefined; },
  'tabs.captureVisibleTab': async (l, a, b) => { const o = (typeof a === 'object' && a) || b || {}, w = windows().find((x) => x.base.id === a) || current(), tab = w.active; if (!tab || !(/^https?:/.test(H.urlOf(tab)) || idIn(H.urlOf(tab)) === l.rec.id) || !mayKnow(l.rec.id, H.urlOf(tab), tab)) throw new Error('No permission for this tab'); const im = await wcOf(tab).capturePage(); return o.format === 'jpeg' || !o.format ? 'data:image/jpeg;base64,' + im.toJPEG(o.quality || 92).toString('base64') : im.toDataURL(); },
  'windows.get': (l, id, o) => { const w = id === -2 ? current() : windows().find((x) => x.base.id === id); if (!w) throw new Error('No window'); return winInfo(l.rec.id, w, o); }, 'windows.getCurrent': (l, o) => winInfo(l.rec.id, current(), o), 'windows.getLastFocused': (l, o) => winInfo(l.rec.id, current(), o), 'windows.getAll': (l, o) => windows().map((w) => winInfo(l.rec.id, w, o)),
  'windows.create': (l, o = {}) => { const urls = [].concat(o.url || []).map((u) => okUrl(l.rec.id, u)).filter(Boolean); closePopup(); return winInfo(l.rec.id, H.newWindow(urls.length ? urls : null), { populate: true }); },
  'windows.update': (l, id, o = {}) => { const w = windows().find((x) => x.base.id === id) || current(); if (o.focused) w.base.focus(); return winInfo(l.rec.id, w); }, 'windows.remove': (_l, id) => { const w = windows().find((x) => x.base.id === id); if (w) w.base.close(); },
  'contextMenus.create': (l, o = {}) => { l.menus.set(String(o.id), { id: o.id, title: String(o.title || '').slice(0, 100), contexts: [].concat(o.contexts || 'page'), parentId: o.parentId == null ? null : String(o.parentId), type: o.type || 'normal', checked: !!o.checked, on: o.enabled !== false, visible: o.visible !== false, urls: [].concat(o.documentUrlPatterns || []) }); },
  'contextMenus.update': (l, id, o = {}) => { const m = l.menus.get(String(id)); if (m) Object.assign(m, o.title != null ? { title: String(o.title).slice(0, 100) } : {}, o.checked != null ? { checked: !!o.checked } : {}, o.enabled != null ? { on: !!o.enabled } : {}, o.visible != null ? { visible: !!o.visible } : {}, o.contexts ? { contexts: [].concat(o.contexts) } : {}); },
  'contextMenus.remove': (l, id) => { l.menus.delete(String(id)); for (const [k, m] of l.menus) if (m.parentId === String(id)) l.menus.delete(k); }, 'contextMenus.removeAll': (l) => l.menus.clear(),
  'notifications.create': (l, id, o) => { if (Notification.isSupported()) { const n = new Notification({ title: o.title.slice(0, 200) || l.man.name, body: o.message.slice(0, 1000), icon: l.icon && !/svg/.test(l.icon.slice(0, 20)) ? nativeImage.createFromDataURL(l.icon) : undefined }); n.on('click', () => emit(l.rec.id, 'notifications.onClicked', id)); (l.notes = l.notes || new Map()).set(id, n); if (l.notes.size > 20) l.notes.delete(l.notes.keys().next().value); n.show(); } return id; },
  'notifications.clear': (l, id) => { const n = l.notes && l.notes.get(id); if (n) { n.close(); l.notes.delete(id); } return !!n; },
  'permissions.contains': (l, o = {}) => (o.permissions || []).every((p) => (l.man.raw.permissions || []).includes(p)) && (o.origins || []).every((x) => X.facts(l.man).all || (l.man.raw.host_permissions || []).includes(x)), 'permissions.getAll': (l) => ({ permissions: l.man.raw.permissions || [], origins: l.man.raw.host_permissions || [] }),
  'webNavigation.getAllFrames': (l, o = {}) => { const tab = byId(o.tabId); if (!tab || !hasNav(l)) return null; return wcOf(tab).mainFrame.framesInSubtree.map(frameInfo); },
  'webNavigation.getFrame': (l, o = {}) => { const tab = byId(o.tabId); if (!tab || !hasNav(l)) return null; return wcOf(tab).mainFrame.framesInSubtree.map(frameInfo).find((x) => x.frameId === o.frameId) || null; },
  'runtime.openOptionsPage': (l) => openOptions(l.rec.id),
};
const keepMenus = (l) => { l.rec.menus = [...l.menus.values()].slice(0, 200); save(); };
function answer(id, name, args, wc) {
  const l = live.get(id), fn = Object.hasOwn(API, name) && API[name];
  if (!l || !fn) throw new Error('Not available in Savanna: ' + name);
  const r = name === 'tabs.getCurrent' ? fn(l, null, wc) : fn(l, ...(Array.isArray(args) ? args : []));
  if (name.startsWith('contextMenus.')) keepMenus(l);
  return r;
}

// ---------------------------------------------------------------- toolbar buttons and popups
function buttons(w) {
  if (w.isPrivate) return [];
  const id = w.active && wcOf(w.active) ? wcOf(w.active).id : null;
  return list.filter((r) => live.has(r.id) && live.get(r.id).action).map((r) => { const l = live.get(r.id), s = state(l, id); return { id: r.id, name: r.name, title: s.title || r.name, icon: s.icon || l.icon, text: s.text, color: s.color, on: s.on, pinned: r.pinned }; });
}
function closePopup() {
  const p = popup; if (!p) return; popup = null;
  try { p.w.base.contentView.removeChildView(p.view); } catch {}
  if (!p.view.webContents.isDestroyed()) p.view.webContents.close();
}
function press(id, w, at = null) {
  const l = live.get(id); if (!l || !w || w.isPrivate) return;
  const same = popup && popup.id === id; closePopup(); if (same && at) return;
  const tab = w.active, s = state(l, tab && wcOf(tab) ? wcOf(tab).id : null); if (!s.on) return;
  l.granted = tab && wcOf(tab) ? wcOf(tab).id : null;   // activeTab: this click allows this tab
  if (!s.popup) { if (tab) emit(id, 'action.onClicked', tabInfo(id, tab)); return; }
  const view = new WebContentsView({ webPreferences: { session: H.ses, sandbox: true, contextIsolation: true, nodeIntegration: false, enablePreferredSizeMode: true } }), wc = view.webContents;
  const me = popup = { id, w, view, at: Date.now() };
  const [W, Hh] = w.base.getContentSize(), right = at ? at.x : W - 60, top = at ? at.y : w.chromeH;
  const place = (width, height) => { if (popup !== me) return; const pw = Math.min(Math.max(120, width), 800, W - 16), ph = Math.min(Math.max(40, height), 600, Hh - top - 12); view.setBounds({ x: Math.round(Math.max(8, Math.min(W - pw - 8, right - pw))), y: Math.round(top + 4), width: Math.round(pw), height: Math.round(ph) }); view.setVisible(true); };
  view.setBorderRadius(12); view.setBackgroundColor('#ffffff'); view.setVisible(false);
  w.base.contentView.addChildView(view); view.setBounds({ x: Math.max(8, right - 360), y: top + 4, width: 360, height: 200 });
  wc.on('preferred-size-changed', (_e, z) => place(z.width, z.height));
  wc.once('did-finish-load', () => { place(view.getBounds().width, view.getBounds().height); wc.focus(); });
  wc.on('blur', () => { if (popup === me && Date.now() - me.at > 400 && !wc.isDevToolsOpened()) setTimeout(() => { if (popup === me && !wc.isDestroyed() && !wc.isFocused()) closePopup(); }, 120); });
  wc.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') { e.preventDefault(); closePopup(); } });
  wc.once('destroyed', () => { if (popup === me) closePopup(); });
  wc.setWindowOpenHandler((d) => { if (okUrl(id, d.url)) { closePopup(); w.addTab(d.url); } return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (idIn(url) !== id) { e.preventDefault(); if (/^https?:/.test(url)) { closePopup(); w.addTab(url); } } });
  wc.loadURL(`chrome-extension://${id}/${s.popup}`).catch(() => closePopup());
}
function openOptions(id) { const l = live.get(id), f = l && X.optionsOf(l.rec.dir, l.man); if (f) { closePopup(); H.openPage(current(), `chrome-extension://${id}/${f}`); } }

// ---- right click on a page: items of extensions, one submenu each
function menuItems(tab, p) {
  if (!tab || tab.win.isPrivate) return [];
  const page = H.urlOf(tab), out = [];
  const kinds = new Set(['all']); if (p.linkURL) kinds.add('link'); if (['image', 'video', 'audio'].includes(p.mediaType)) kinds.add(p.mediaType); if (p.selectionText) kinds.add('selection'); if (p.isEditable) kinds.add('editable'); if (kinds.size === 1) kinds.add('page');
  for (const [id, l] of live) {
    const build = (parent) => [...l.menus.values()].filter((m) => m.parentId === parent && m.visible && (parent != null || m.contexts.some((c) => kinds.has(c))) && (!m.urls.length || m.urls.some((u) => globToRe(u).test(page)))).map((m) => {
      if (m.type === 'separator') return { type: 'separator' };
      const sub = build(String(m.id));
      return { label: m.title.replace('%s', String(p.selectionText || '').trim().slice(0, 30)), enabled: m.on, type: m.type === 'checkbox' || m.type === 'radio' ? 'checkbox' : 'normal', checked: m.checked, ...(sub.length ? { submenu: sub } : { click: () => {
        const was = m.checked; if (m.type === 'checkbox') m.checked = !m.checked; l.granted = wcOf(tab) && wcOf(tab).id;
        emit(id, 'contextMenus.onClicked', { menuItemId: m.id, parentMenuItemId: m.parentId == null ? undefined : m.parentId, pageUrl: page, linkUrl: p.linkURL || undefined, srcUrl: p.srcURL || undefined, mediaType: ['image', 'video', 'audio'].includes(p.mediaType) ? p.mediaType : undefined, selectionText: p.selectionText || undefined, editable: !!p.isEditable, frameId: 0, wasChecked: was, checked: m.checked }, tabInfo(id, tab));
      } }) };
    });
    const items = build(null); if (items.length === 1) out.push(items[0]); else if (items.length) out.push({ label: l.man.name, submenu: items });
  }
  return out;
}

// ---- called by main.js when something happens to a tab
// page loads, for extensions with the webNavigation permission only
const hasNav = (l) => (l.man.raw.permissions || []).includes('webNavigation');
const frameId = (f) => (f.parent ? f.frameTreeNodeId : 0);
const frameInfo = (f) => ({ frameId: frameId(f), parentFrameId: f.parent ? frameId(f.parent) : -1, url: f.url, errorOccurred: false, processId: f.processId, frameType: f.parent ? 'sub_frame' : 'outermost_frame', documentLifecycle: 'active' });
function wireNav(wc) {
  const tell = (name, f, url, more) => {
    if (![...live.values()].some(hasNav) || wc.isDestroyed()) return;
    let d; try { d = Object.assign(frameInfo(f), { tabId: wc.id, timeStamp: Date.now() }, url ? { url } : {}, more); } catch { return; }   // the frame is gone
    broadcast('webNavigation.' + name, (id) => (hasNav(live.get(id)) ? [d] : null));
  };
  const at = (pid, rid) => { try { return webFrameMain.fromId(pid, rid); } catch { return null; } };
  wc.on('did-start-navigation', (d) => { if (!d.isSameDocument && d.frame) tell('onBeforeNavigate', d.frame, d.url); });
  wc.on('did-frame-navigate', (_e, url, _c, _s, _m, pid, rid) => { const f = at(pid, rid); if (f) tell('onCommitted', f, url, { transitionType: f.parent ? 'auto_subframe' : 'link', transitionQualifiers: [] }); });
  let last = '';
  wc.on('did-navigate', (_e, url) => { last = url; });
  wc.on('did-navigate-in-page', (_e, url, isMain, pid, rid) => { const f = at(pid, rid), hash = isMain && url.includes('#') && url.split('#')[0] === last.split('#')[0]; if (isMain) last = url; if (f) tell(hash ? 'onReferenceFragmentUpdated' : 'onHistoryStateUpdated', f, url, { transitionType: 'link', transitionQualifiers: [] }); });
  wc.on('dom-ready', () => tell('onDOMContentLoaded', wc.mainFrame));
  wc.on('did-frame-finish-load', (_e, _m, pid, rid) => { const f = at(pid, rid); if (f) tell('onCompleted', f); });
}

const onTab = {
  created: (tab) => broadcast('tabs.onCreated', (id) => [tabInfo(id, tab)]),
  updated: (tab, change) => { if (!live.size || !wcOf(tab) || tab.win.isPrivate) return; const n = wcOf(tab).id; if (change.url) for (const l of live.values()) { if (l.tabs.delete(n)) H.changed(); if (l.granted === n) l.granted = null; } broadcast('tabs.onUpdated', (id) => { const i = tabInfo(id, tab), c = Object.assign({}, change); if (!i.url) { delete c.url; delete c.title; } return [n, c, i]; }); },
  activated: (tab) => { if (!tab.win.isPrivate && wcOf(tab)) broadcast('tabs.onActivated', () => [{ tabId: wcOf(tab).id, windowId: tab.win.base.id }]); },
  removed: (n, w) => { for (const l of live.values()) l.tabs.delete(n); if (!w.isPrivate) broadcast('tabs.onRemoved', () => [n, { windowId: w.base.id, isWindowClosing: false }]); },
};
const describe = () => list.map((r) => { let man = null; try { man = (live.get(r.id) || {}).man || X.manifest(r.dir, H.lang()); } catch {} return { id: r.id, name: man ? man.name : r.name, version: r.version, description: man ? man.description : '', icon: man ? X.iconOf(r.dir, man) : null, enabled: r.enabled, pinned: r.pinned, from: r.from, error: man ? r.error || '' : 'files', hold: r.hold || '', options: !!(man && live.has(r.id) && X.optionsOf(r.dir, man)), button: !!(man && X.actionOf(r.dir, man)), facts: man ? X.facts(man) : null, dir: r.from === 'folder' ? r.dir : '' }; });
module.exports = { init, fromStore, fromFile, fromFolder, accept, cancel: forget, setEnabled, setPinned, remove, checkUpdates, describe, buttons, press, closePopup, openOptions, menuItems, onTab, wireNav, live, get data() { return list; }, get popup() { return popup; }, globToRe, newer };
