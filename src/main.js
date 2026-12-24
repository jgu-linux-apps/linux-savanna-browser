'use strict';
/* Linux Savanna Browser - main process.
   One BaseWindow per browser window: a WebContentsView for the toolbar/tab strip (ui/index.html)
   and one sandboxed WebContentsView per tab. Savanna's own pages live under savanna://. */
const {
  app, BaseWindow, WebContentsView, session, protocol, ipcMain, Menu, nativeTheme, clipboard,
  shell, dialog, net, Notification, desktopCapturer, screen, webFrameMain, webContents,
} = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

// Which Savanna is this: the default one, a profile or a site opened as an app? The data folder has to be chosen before
// anything reads from it (instances.js).
const instances = require('./instances');
const INST = instances.identify(process.argv, process.env.SAVANNA_PROFILE ? path.resolve(process.env.SAVANNA_PROFILE) : app.getPath('userData'));
if (INST.kind !== 'main' || process.env.SAVANNA_PROFILE) { fs.mkdirSync(INST.dir, { recursive: true, mode: 0o700 }); app.setPath('userData', INST.dir); app.setPath('sessionData', INST.dir); }
if (INST.kind !== 'main') instances.shareCdm(INST.root, INST.dir);
if (INST.kind === 'app') { process.env.CHROME_DESKTOP = instances.desktopId(INST.id) + '.desktop'; if (app.setDesktopName) app.setDesktopName(process.env.CHROME_DESKTOP); }   // a dock icon of its own

const pkg = require('./package.json');
const store = require('./store');
const { settings, set: setSettings, SEARCH, engines, searchUrl, onChange: onSettings } = require('./settings');
const i18n = require('./i18n');
const { t } = i18n;
const shield = require('./shield');
const { leaveFrameAlone, isPaymentPage } = require('./shieldSafe');
const { joinFrame, syncFrames } = require('./frameScheme');
const bookmarks = require('./bookmarks');
const importers = require('./importers');
const updater = require('./updater');
const passwords = require('./passwords');
const cards = require('./cards');
const pwimport = require('./pwimport');
const safariExport = require('./safariExport');
const icloud = require('./icloud');
const profile = require('./profile');
const keyring = require('./keyring');
if (INST.id) keyring.setSpace(INST.kind[0] + INST.id);
const pwtools = require('./pwtools');
const translator = require('./translate');
const { originOf, kindsOf, Perms } = require('./sites');
const tabGroups = require('./tabGroups');
const reader = require('./reader');
const readingList = require('./readingList');
const capture = require('./capture');
const extensions = require('./extensions');
const speech = require('./speech');
const gdrive = require('./gdrive');
const places = require('./backupPlaces');
const saveDir = require('./saveDir');
const speak = require('./speak');

const NEWTAB = 'savanna://newtab/';
const PAGES = ['newtab', 'history', 'downloads', 'phishing', 'bookmarks', 'settings', 'passwords', 'cards', 'iphone', 'backup', 'https-error', 'error', 'crash', 'reading', 'tasks', 'extensions'];
const SEED = crypto.randomBytes(4).readUInt32LE(0);
const asset = (f) => path.join(__dirname, 'assets', f);

protocol.registerSchemesAsPrivileged([
  { scheme: 'savanna', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setName('linux-savanna-browser');
app.enableSandbox();   // every page process, without exception; service workers of extensions need it to get extApi.js
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
// Chrome-like user agent: no "Electron" or app token, so sites treat Savanna as a normal Chromium browser.
const NATIVE_UA = app.userAgentFallback;   // Electron's own UA, used unmodified on Google sign-in (see shield.js)
const UA = app.userAgentFallback.replace(/ Electron\/\S+/, '').replace(/ linux-savanna-browser\/\S+/i, '');
app.userAgentFallback = UA;

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// ---------------------------------------------------------------- persistent state
const history = new Map(Object.entries(store.readJSON('history.json', {})));  // url -> {t: title, v: visits, l: last}
const saveHistory = () => store.saveSoon('history.json', () => Object.fromEntries(history), 3000);
const stats = Object.assign({ total: 0, since: Date.now() }, store.readJSON('stats.json', {}));
// what sites may do; private windows start without any decisions and keep theirs only while they are open
const savePerms = () => store.saveSoon('permissions.json', () => perms.data);
const perms = new Perms(store.readJSON('permissions.json', {}), (o) => { savePerms(); permsChanged(perms, o); });
const permsBySession = new WeakMap();
const permsFor = (ses) => permsBySession.get(ses) || perms;
const hiddenItems = store.readJSON('hidden.json', {});        // host -> CSS selectors of items you hid (Distraction Control)
const saveHidden = () => store.saveSoon('hidden.json', () => hiddenItems);
const closedTabs = [];   // {url, title, nav, pinned, stack, fav}, newest last
let drmReady = false;

function addHistory(url, title) {
  if (!/^https?:/.test(url)) return;
  const h = history.get(url) || { t: '', v: 0, l: 0 };
  h.v++; h.l = Date.now(); if (title) h.t = title;
  history.set(url, h);
  if (history.size > 6000) {
    const old = [...history.entries()].sort((a, b) => a[1].l - b[1].l).slice(0, history.size - 5000);
    for (const [u] of old) history.delete(u);
  }
  saveHistory();
}

// ---------------------------------------------------------------- helpers
function isLocalLike(host) {
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?)/.test(host) || /\.(local|lan|localhost|home\.arpa)$/.test(host);
}

function resolveInput(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/^(savanna|about|data|blob|view-source):/i.test(s)) return s === 'about:blank' ? s : (s.startsWith('about:') ? NEWTAB : s);
  if (/^[a-z][\w+.-]*:\/\//i.test(s) || /^file:/i.test(s)) return s;
  if (!/\s/.test(s)) {
    const m = s.match(/^([^/?#:]+)(:\d+)?([/?#].*)?$/);
    if (m) {
      const host = m[1].toLowerCase();
      const looksHost = host === 'localhost' || /^[\d.]+$/.test(host) && host.split('.').length === 4
        || (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) && /\.[a-z]{2,}$|\.xn--[a-z0-9]+$/i.test(host));
      if (looksHost) return (isLocalLike(host) ? 'http://' : 'https://') + s;
    }
  }
  return searchUrl(s);
}

const internal = (url) => typeof url === 'string' && url.startsWith('savanna://');
const fromPage = (e) => {
  const url = e.senderFrame && e.senderFrame.url;
  return internal(url) && !e.senderFrame.parent;
};
// A tab's page can disappear without closeTab() (a page calling window.close(), a tab opened by another page going
// away with it). Such a tab has no usable webContents any more: code walking the tab list must skip it.
const liveWc = (tab) => { const wc = tab && tab.view && tab.view.webContents; return wc && !wc.isDestroyed() ? wc : null; };

function displayUrl(tab) {
  if (tab.sleep) return tab.sleep.url.startsWith(NEWTAB) ? '' : tab.sleep.url;
  const wc = liveWc(tab);
  if (!wc) return '';
  const u = wc.getURL();
  if (tab.errorFor && (u.startsWith('savanna://error') || u.startsWith('savanna://https-error') || u.startsWith('savanna://crash'))) return tab.errorFor;
  if (u.startsWith(NEWTAB) || u === 'about:blank') return '';
  return u;
}

// Back/forward list of a tab, for "reopen closed tab", the saved session and sleeping tabs. `full` keeps the page state
// (scroll position, form fields) and is only ever held in memory.
function navOf(tab, full = false) {
  if (tab.sleep) return tab.sleep.nav;
  const wc = liveWc(tab);
  if (!wc || tab.errorFor) return null;
  try {
    const h = wc.navigationHistory, at = h.getActiveIndex();
    const all = h.getAllEntries().map((e, i) => ({ e, i })).filter(({ e }) => /^(https?|savanna):/.test(e.url) && !/^savanna:\/\/(error|https-error|crash|phishing)/.test(e.url)).slice(-20);
    const index = all.findIndex(({ i }) => i === at);
    if (index < 0) return null;
    return { index, entries: all.map(({ e }) => (full ? e : { url: e.url, title: String(e.title || '').slice(0, 200) })) };
  } catch { return null; }
}
const slimNav = (nav) => nav && { index: nav.index, entries: nav.entries.map((e) => ({ url: e.url, title: e.title })) };
function loadTab(tab, url, nav) {
  const wc = tab.view.webContents;
  const ok = nav && Array.isArray(nav.entries) && nav.entries.length > 1 && nav.entries[nav.index] && nav.entries[nav.index].url === url && nav.entries.every((e) => e && /^(https?|savanna):/.test(e.url));
  (ok ? wc.navigationHistory.restore({ entries: nav.entries, index: nav.index }) : wc.loadURL(url)).catch(() => {});
}

// favicons are fetched by the tab's own session (shield + cookie rules apply) and passed to the UI as data URLs
const favCache = new Map();
async function faviconData(ses, url) {
  if (!url || !/^https?:|^data:image\//.test(url)) return null;
  if (url.startsWith('data:')) return url;
  if (favCache.has(url)) return favCache.get(url);
  try {
    const res = await ses.fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 200000) throw new Error('too big');
    const type = (res.headers.get('content-type') || 'image/x-icon').split(';')[0];
    const data = `data:${type};base64,${buf.toString('base64')}`;
    favCache.set(url, data);
    if (favCache.size > 400) favCache.delete(favCache.keys().next().value);
    return data;
  } catch {
    favCache.set(url, null);
    return null;
  }
}

// ---------------------------------------------------------------- sessions
const configured = new WeakSet();
function setupSession(ses, isPrivate) {
  if (configured.has(ses)) return ses;
  configured.add(ses);
  ses.setUserAgent(UA);
  ses.protocol.handle('savanna', async (req) => {
    const u = new URL(req.url);
    let file;
    if (u.host === 'res') file = path.join(__dirname, 'assets', path.basename(u.pathname));
    else if (u.pathname === '/' || u.pathname === '') file = PAGES.includes(u.host) ? path.join(__dirname, 'pages', u.host + '.html') : null;
    else file = path.join(__dirname, 'pages', path.basename(u.pathname));
    if (!file || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', "frame-ancestors 'none'");   // no clickjacking of Savanna pages
    headers.set('X-Frame-Options', 'DENY');
    return new Response(res.body, { status: res.status, headers });
  });
  try { ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'pagePreload.js') }); }
  catch { ses.setPreloads([...(ses.getPreloads ? ses.getPreloads() : []), path.join(__dirname, 'pagePreload.js')]); }
  shield.attach(ses);

  const AUTO_ALLOW = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'mediaKeySystem', 'speaker-selection', 'keyboardLock']);
  if (isPrivate) { const own = new Perms({}, (o) => permsChanged(own, o)); permsBySession.set(ses, own); }
  const p = permsFor(ses);
  // Decisions belong to the site in the address bar, also when one of its frames asks (like Chrome); whether a frame may
  // ask at all is up to the page (allow="camera"). Notifications: never for a frame of another site.
  ses.setPermissionCheckHandler((wc, permission, origin, details = {}) => {
    if (AUTO_ALLOW.has(permission)) return true;
    const frame = originOf(origin);
    const top = originOf(details.embeddingOrigin) || (details.isMainFrame === false && wc && !wc.isDestroyed() ? originOf(wc.getURL()) : '') || frame;
    if (!frame || (permission === 'notifications' && top !== frame)) return false;
    return p.allowed(top, kindsOf(permission, details));
  });
  ses.setPermissionRequestHandler(async (wc, permission, callback, details = {}) => {
    if (AUTO_ALLOW.has(permission)) return callback(true);
    const kinds = kindsOf(permission, details);
    const frame = originOf(details.requestingUrl || details.securityOrigin || (wc && wc.getURL()));
    const top = details.isMainFrame === false && wc ? originOf(wc.getURL()) : frame;
    if (!frame || !top || !kinds.length || (permission === 'notifications' && top !== frame)) return callback(false);
    if (kinds[0] === 'display-capture') return callback(p.get(top, 'display-capture') !== false);   // the picker is the question
    const d = p.decide(top, kinds);
    if (d === 'allow' && permission === 'media' && wc && tabOf(wc)) tabOf(wc).media = true;
    if (d === 'allow' || d === 'block') return callback(d === 'allow');
    const { ok, remember } = await askPermission(wc, top, d, !isPrivate);
    const asker = wc && tabOf(wc);
    if (ok && asker && permission === 'media') asker.media = true;   // in a call: this tab must not be put to sleep
    if (ok || remember) for (const k of d) if (remember) p.set(top, k, ok); else p.allowForNow(top, k);
    callback(ok);
  });
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    let answer = null;
    try { answer = await pickShare(req); } catch (e) { console.warn('[share]', e.message); }
    try { cb(answer); } catch { /* the page went away or got its "denied" already */ }
  });
  // the certificate shown in the site panel; Chromium's own verdict stays (-3)
  ses.setCertificateVerifyProc((q, done) => {
    const c = q.certificate;
    if (c && q.errorCode === 0) { certs.set(q.hostname, { issuer: (c.issuer && c.issuer.organizations && c.issuer.organizations[0]) || c.issuerName, until: c.validExpiry }); if (certs.size > 500) certs.delete(certs.keys().next().value); }
    done(-3);
  });
  applySpelling(ses);

  ses.on('will-download', (_e, item, wc) => onDownload(item, wc, ses, isPrivate));
  return ses;
}

const certs = new Map();   // host -> {issuer, until}
const sessions = new Set();   // sessions of open windows (settings that apply at once: spelling)
function applySpelling(ses) {
  sessions.add(ses);
  const have = ses.availableSpellCheckerLanguages;
  const want = (settings.spellLangs.length ? settings.spellLangs : [i18n.lang() === 'pl' ? 'pl' : 'en-GB', 'en-US']).filter((x) => have.includes(x));
  try {
    ses.setSpellCheckerEnabled(settings.spell && want.length > 0);
    if (settings.spell && want.length) ses.setSpellCheckerLanguages(want);
  } catch (e) { console.warn('[spell]', e.message); }
}

// ---------------------------------------------------------------- downloads
// {id, name, path, state, received, total, url, host, started, priv}, newest first. Finished downloads of normal windows
// are kept in downloads.json (the savanna://downloads list survives a restart); private windows leave nothing behind.
const downloads = [];
const dlItems = new Map();   // id -> DownloadItem while it runs (for cancel)
let dlSeq = 0;
for (const d of store.readJSON('downloads.json', [])) {
  if (d && typeof d.name === 'string' && typeof d.path === 'string') downloads.push(Object.assign({}, d, { id: ++dlSeq, state: d.state === 'completed' ? 'completed' : 'interrupted', priv: false }));
}
const dlSnapshot = () => downloads.filter((d) => !d.priv && d.state !== 'progressing').slice(0, 300)
  .map(({ name, path: p, state, received, total, url, host, started }) => ({ name, path: p, state, received, total, url, host, started }));
const saveDownloads = () => store.saveSoon('downloads.json', dlSnapshot, 2000);
const saveAs = new Set();
// where downloads go: the folder from Settings when it still exists, else the system Downloads folder
function dlDir() {
  const d = settings.downloadDir;
  try { if (d && fs.statSync(d).isDirectory()) return d; } catch {}
  return app.getPath('downloads');
}
function uniquePath(dir, name) {
  name = name.replace(/[/\\]/g, '_') || 'download';
  let p = path.join(dir, name);
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; fs.existsSync(p) || fs.existsSync(p + '.crdownload'); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}
function onDownload(item, wc, ses, isPrivate) {
  const url = item.getURL();
  // "Save link as…" and "Ask where to save" leave the path empty, so Electron shows the save dialog
  // (looked up by every address on the way: after a redirect `url` is no longer the one that was clicked)
  const clicked = [url, ...item.getURLChain()].filter((u) => saveAs.delete(u)).length > 0;
  let asking = clicked || settings.downloadAsk;
  if (asking) item.setSaveDialogOptions({ defaultPath: path.join(saveDir.get(ses, isPrivate, dlDir()), item.getFilename()) });
  else item.setSavePath(uniquePath(dlDir(), item.getFilename()));
  const ow = wc && !wc.isDestroyed() ? winOf(wc) : null;
  let host = ''; try { host = new URL(wc && !wc.isDestroyed() && /^https?:/.test(wc.getURL()) ? wc.getURL() : url).hostname.replace(/^www\./, ''); } catch {}
  const d = { id: ++dlSeq, name: item.getFilename(), path: '', state: 'progressing', received: 0, total: item.getTotalBytes(),
    url: /^https?:/.test(url) ? url : '', host, started: Date.now(), priv: !!(ow && ow.isPrivate) };
  downloads.unshift(d);
  dlItems.set(d.id, item);
  const push = () => { d.path = item.getSavePath(); d.name = d.path ? path.basename(d.path) : d.name; d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); broadcastDownloads(); };
  // the path stays empty until the dialog is answered, and for good when it was cancelled
  const answered = () => { const p = asking && item.getSavePath(); if (p) { asking = false; saveDir.chosen(ses, isPrivate, p); } };
  item.on('updated', (_e, state) => { answered(); d.state = state === 'interrupted' ? 'interrupted' : 'progressing'; push(); });
  item.once('done', (_e, state) => {
    dlItems.delete(d.id);
    answered();
    d.state = state;
    if (state === 'cancelled' && !d.received) { downloads.splice(downloads.indexOf(d), 1); broadcastDownloads(); return; }   // save dialog closed
    push();
    saveDownloads();
    // a Safari export from the iPhone (e.g. downloaded from icloud.com): offer the import right away
    if (state === 'completed' && SAFARI_EXPORT_RE.test(path.basename(d.path || ''))) {
      const w = (wc && winOf(wc)) || lastFocused || [...wins][0];
      if (w) openPage(w, 'savanna://iphone/?file=' + encodeURIComponent(path.basename(d.path)) + '#local');
      return;
    }
    if (state === 'cancelled') return;
    // Safari shows the downloads popover in the window; a notification only when no Savanna window is in front
    const w = (wc && !wc.isDestroyed() && winOf(wc)) || lastFocused;
    if (w && !w.base.isDestroyed() && w.base.isFocused()) { w.ui('dlPeek', d.id); return; }
    if (Notification.isSupported()) {
      const n = new Notification({ title: state === 'completed' ? t('downloadDone') : t('downloadFailed'), body: d.name, icon: ICON() });
      n.on('click', () => d.path && shell.showItemInFolder(d.path));
      n.show();
    }
  });
  push();
}
const dlById = (id) => downloads.find((d) => d.id === id);
function dlOpen(id) { const d = dlById(id); if (d && d.state === 'completed' && d.path) shell.openPath(d.path).then((err) => err && console.warn('[downloads]', err)); }
function dlShow(id) { const d = dlById(id); if (d && d.path && fs.existsSync(d.path)) shell.showItemInFolder(d.path); else shell.openPath(dlDir()); }
function dlCancel(id) { const it = dlItems.get(id); if (it) it.cancel(); }
function dlClear() { for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].state !== 'progressing') downloads.splice(i, 1); saveDownloads(); broadcastDownloads(); }
function dlRemove(id) { const i = downloads.findIndex((d) => d.id === id && d.state !== 'progressing'); if (i >= 0) { downloads.splice(i, 1); saveDownloads(); broadcastDownloads(); } }
function dlRetry(id) { const d = dlById(id); if (d && d.url && d.state !== 'progressing') { dlRemove(id); session.fromPartition('persist:savanna').downloadURL(d.url); } }
function openDownloadsFolder() { shell.openPath(dlDir()); }
function downloadsState() {
  const active = downloads.filter((d) => d.state === 'progressing');
  const total = active.reduce((a, d) => a + (d.total || 0), 0), got = active.reduce((a, d) => a + d.received, 0);
  return {
    any: downloads.length > 0, active: active.length, progress: total ? got / total : (active.length ? -1 : 1),
    list: downloads.slice(0, 20).map(({ id, name, state, received, total: size }) => ({ id, name, state, received, total: size })),
  };
}
// dock icon: bar = bytes of all active downloads, badge = how many. Unknown sizes pulse (the dock has no such mode).
// Right-click on the icon: the last finished downloads and the Downloads folder.
const dock = require('./dockEntry').create({ appId: pkg.desktopName || 'linux-savanna-browser.desktop', log: (m) => console.warn('[dock]', m) });
let dockPulse = null;
function updateDock(s) {
  if (INST.kind !== 'main') return;   // the dock entry belongs to the default profile
  const recent = downloads.filter((d) => d.state === 'completed').slice(0, 5);
  dock.setMenu([...recent.map((d) => ({ label: d.name, click: () => dlOpen(d.id) })), ...(recent.length ? [{ type: 'separator' }] : []),
    { label: t('openDownloads'), click: openDownloadsFolder }]);
  if (!s.active) { clearInterval(dockPulse); dockPulse = null; dock.update(null, 0); return; }
  const unknown = downloads.some((d) => d.state === 'progressing' && !d.total);   // a full bar would lie
  if (!unknown && s.progress >= 0) { clearInterval(dockPulse); dockPulse = null; dock.update(s.progress, s.active); return; }
  if (!dockPulse) {
    let i = 0;
    dockPulse = setInterval(() => dock.update(((i++ % 9) + 1) / 10, downloadsState().active), 400);
    dockPulse.unref();
  }
}
let dlPageTimer = null;
function broadcastDownloads() {
  const s = downloadsState(); for (const w of wins) w.ui('downloads', s); updateDock(s);
  if (!dlPageTimer) dlPageTimer = setTimeout(() => { dlPageTimer = null; broadcastPages('downloads-changed'); }, 250);   // progress ticks often
}
// savanna://downloads: the whole list, with a check that each finished file is still there
function downloadsList() {
  return downloads.map(({ id, name, path: p, state, received, total, url, host, started, priv }) => ({ id, name, state, received, total, url, host, started, priv,
    dir: p ? path.dirname(p) : '', exists: state === 'completed' ? !!p && fs.existsSync(p) : true }));
}

// ---------------------------------------------------------------- windows and tabs
const wins = new Set();
let lastFocused = null;
const winOf = (wc) => {
  for (const w of wins) {
    if (w.chrome.webContents === wc || w.status.webContents === wc) return w;
    for (const tab of w.tabs) if (tab.view.webContents === wc) return w;
  }
  return null;
};
const tabOf = (wc) => {
  for (const w of wins) for (const tab of w.tabs) if (tab.view.webContents === wc) return tab;
  return null;
};

const dark = () => nativeTheme.shouldUseDarkColors;
const BG = () => (dark() ? '#0c0e1a' : '#f4f1ff');
const ICON = () => asset(dark() ? 'icon-dark-256.png' : 'icon-light-256.png');

// Dock/menu icon follows light/dark while Savanna runs (packaging/icon-watch.sh does it at login and while closed):
// dark = copies of the dark icon in ~/.local/share/icons (they win over /usr/share), light = copies removed.
function syncDockIcon() {
  if (!app.isPackaged || process.env.SAVANNA_TEST_DRIVER) return;
  const P = 'linux-savanna-browser';
  const base = path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share'), 'icons', 'hicolor');
  const files = [['icon-dark.svg', path.join(base, 'scalable', 'apps', P + '.svg')],
    ...[48, 64, 128, 256, 512].map((s) => [`icon-dark-${s}.png`, path.join(base, `${s}x${s}`, 'apps', P + '.png')])];
  try {
    let changed = false;
    for (const [src, dst] of files) {
      if (dark()) {
        const data = fs.readFileSync(asset(src));
        let same = false; try { same = fs.readFileSync(dst).equals(data); } catch {}
        if (!same) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, data); changed = true; }
      } else if (fs.existsSync(dst)) { fs.rmSync(dst); changed = true; }
    }
    if (changed) {
      require('child_process').execFile('gtk-update-icon-cache', ['-q', '-f', '-t', base], () => {});
      const now = new Date();
      for (const d of [base, path.dirname(base)]) try { fs.utimesSync(d, now, now); } catch {}
    }
  } catch (e) { console.warn('[icon]', e.message); }
}

let nextTabId = 1;
let privateCounter = 0;

// what a tab opened by a page needs: Electron does not carry these over by itself, and wrapping its webContents in a view
// resets them once more
const CHILD_PREFS = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true };
class Win {
  constructor({ isPrivate = false, urls = null, active = 0, bounds = null, groups = null, tabGroups: inGroup = null, stacks = null, tabs = null, adopt = null } = {}) {
    this.isPrivate = isPrivate;
    // Tab groups (Safari style): null = the default "Tabs" group. Only the current group's tabs are shown;
    // tabs of the other groups stay loaded in the background.
    this.groups = Array.isArray(groups) ? groups.filter((g) => g && g.id && typeof g.name === 'string').map((g) => ({ id: String(g.id), name: g.name })) : [];
    this.group = null;
    this.stacks = tabGroups.cleanStacks(stacks);   // coloured groups inside the strip (tabGroups.js)
    this.lastInGroup = new Map();
    this.ses = setupSession(isPrivate ? session.fromPartition(`savanna-private-${++privateCounter}`) : session.fromPartition('persist:savanna'), isPrivate);
    this.tabs = [];
    this.active = null;
    this.chromeH = 82;
    this.overlay = false;
    this.htmlFs = false;
    const b = bounds || store.readJSON('window.json', { width: 1280, height: 820 });
    this.base = new BaseWindow({
      width: b.width || 1280, height: b.height || 820, x: b.x, y: b.y, minWidth: 480, minHeight: 320,
      frame: false, show: false, backgroundColor: BG(), icon: ICON(), title: 'Savanna',
    });
    if (b.maximized) this.base.maximize();
    this.chrome = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'uiPreload.js'), sandbox: true, contextIsolation: true, partition: 'savanna-ui', spellcheck: false, autoplayPolicy: 'no-user-gesture-required' },   // the toolbar plays what is read aloud
    });
    this.chrome.setBackgroundColor('#00000000');
    this.base.contentView.addChildView(this.chrome);
    this.chrome.webContents.loadFile(path.join(__dirname, 'ui', 'index.html'), { query: { private: isPrivate ? '1' : '0' } });
    this.chrome.webContents.on('before-input-event', (e, input) => handleKeys(e, input, this));
    this.chrome.webContents.once('did-finish-load', () => {
      this.ui('init', { strings: i18n.table(), private: isPrivate, version: pkg.version, inst: INST.kind === 'main' ? null : { kind: INST.kind, name: INST.name, color: INST.color } });
      this.pushState(); if (this.active) showAsk(this.active); this.ui('downloads', downloadsState()); this.ui('maximized', this.base.isMaximized());
      const u = AWC(this) ? AWC(this).getURL() : '';
      if (!u || u.startsWith(NEWTAB)) this.focusAddress();
      this.base.show();
    });
    this.chrome.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.chrome.webContents.on('will-navigate', (e) => e.preventDefault());
    // link status bubble at the bottom of the window: a tiny view of its own above the page, sized to its text
    this.status = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'uiPreload.js'), sandbox: true, contextIsolation: true, partition: 'savanna-ui', spellcheck: false },
    });
    this.status.setBackgroundColor('#00000000');
    this.status.setVisible(false);
    this.base.contentView.addChildView(this.status);
    this.status.webContents.loadFile(path.join(__dirname, 'ui', 'status.html'));
    this.status.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.status.webContents.on('will-navigate', (e) => e.preventDefault());
    this.statusSeq = 0;

    this.base.on('resize', () => { extensions.closePopup(); this.hideStatus(); this.layout(); });
    for (const ev of ['maximize', 'unmaximize']) this.base.on(ev, () => { this.ui('maximized', this.base.isMaximized()); this.layout(); });
    this.base.on('enter-full-screen', () => { this.ui('fullscreen', true); this.layout(); });
    this.base.on('leave-full-screen', () => { this.htmlFs = false; this.ui('fullscreen', false); this.layout(); });
    this.base.on('focus', () => { lastFocused = this; });
    this.base.on('close', (e) => { if (mustConfirm([this])) { e.preventDefault(); confirmClose([this], () => this.base.close()); return; } this.onClose(); });
    this.base.on('closed', () => this.onClosed());
    wins.add(this);
    lastFocused = this;

    if (adopt) { moveTabTo(adopt, this); return; }
    const list = urls && urls.length ? urls : [NEWTAB], front = Math.min(active, list.length - 1);
    const known = new Set(this.groups.map((g) => g.id)), knownStacks = new Set(this.stacks.map((g) => g.id));
    // tabs of a saved session load when they are first opened; only the one in front loads now
    const made = list.map((u, i) => {
      const info = (tabs && tabs[i]) || {};
      return this.addTab(u, { background: true, quiet: true, index: i, group: inGroup && known.has(inGroup[i]) ? inGroup[i] : null, sleep: !!tabs && i !== front,
        stack: knownStacks.has(info.stack) ? info.stack : null, pinned: !!info.pinned, nav: info.nav, title: typeof info.title === 'string' ? info.title : '', favicon: /^data:image\//.test(info.fav) ? info.fav : null });
    });
    this.activate(made[front]);
    if (!this.active) this.activate(this.tabs[0]);
  }

  focusChrome() {
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.focus();
  }

  // soft: keep what is already typed (used when a just-loaded new-tab page took the focus back)
  focusAddress(soft = false) {
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.focus();
    this.ui('focusAddress', soft);
  }

  ui(name, ...args) {
    const wc = this.chrome.webContents;
    if (!wc.isDestroyed()) wc.send('ui:' + name, ...args);
  }

  layout() {
    if (this.base.isDestroyed()) return;
    const [w, h] = this.base.getContentSize();
    const top = this.htmlFs ? 0 : this.chromeH;
    this.chrome.setBounds(this.overlay ? { x: 0, y: 0, width: w, height: h }
      : { x: 0, y: 0, width: w, height: this.htmlFs ? 0 : Math.min(h, top + (this.peekH || 0)) });
    this.chrome.setVisible(!this.htmlFs);
    for (const tab of this.tabs) {
      if (tab === this.active) tab.view.setBounds({ x: 0, y: top, width: w, height: Math.max(0, h - top) });
    }
  }

  // hovered link (Safari's status bar): bottom left, or bottom right while the pointer is where the bubble would be
  showStatus(url) {
    clearTimeout(this.statusTimer);
    if (!url || this.overlay || this.status.webContents.isDestroyed()) { this.statusTimer = setTimeout(() => this.hideStatus(), 90); return; }
    let text = String(url);
    try { text = decodeURI(text); } catch {}
    if (text.length > 500) text = text.slice(0, 500) + '…';
    const [w, h] = this.base.getContentSize();
    const max = Math.max(160, Math.min(900, Math.round(w * 0.6)));
    let right = false;
    try {
      const c = screen.getCursorScreenPoint(), b = this.base.getContentBounds();
      right = c.x - b.x < max + 24 && c.y - b.y > h - 70;
    } catch {}
    this.statusWant = { seq: ++this.statusSeq, right };
    this.status.webContents.send('ui:status', { seq: this.statusSeq, text, max, right });
  }

  placeStatus(seq, width, height) {
    const want = this.statusWant;
    if (!want || want.seq !== seq || this.overlay || this.base.isDestroyed() || !(width > 0 && height > 0)) return;
    const [w, h] = this.base.getContentSize();
    width = Math.min(width, w); height = Math.min(height, 40);
    this.status.setBounds({ x: want.right ? w - width : 0, y: h - height, width, height });
    this.base.contentView.addChildView(this.status);   // keep it above the tab views
    this.status.setVisible(true);
    this.statusShown = true;
  }

  hideStatus() {
    clearTimeout(this.statusTimer);
    this.statusWant = null;
    if (this.statusShown && !this.status.webContents.isDestroyed()) { this.status.setVisible(false); this.statusShown = false; }
  }

  setOverlay(on) {
    if (on) this.hideStatus();
    this.overlay = !!on;
    if (on) this.base.contentView.addChildView(this.chrome);   // re-adding moves it to the top
    this.layout();
  }

  makeView(wcExisting = null, webPreferences = null) {
    const prefs = {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      nodeIntegrationInSubFrames: true,   // despite the name: runs pagePreload.js in frames too; Node stays off everywhere
      safeDialogs: true, spellcheck: true, session: this.ses, autoplayPolicy: 'document-user-activation-required',
    };
    const view = new WebContentsView(wcExisting ? { webContents: wcExisting, webPreferences: CHILD_PREFS } : { webPreferences: Object.assign({}, webPreferences || {}, prefs) });
    view.setBackgroundColor(BG());
    view.setVisible(false);
    this.base.contentView.addChildView(view);
    if (this.overlay) this.base.contentView.addChildView(this.chrome);
    return view;
  }

  // opener: the tab whose link this is; the new tab opens beside it and joins its coloured group
  addTab(url, { background = false, quiet = false, index = null, webContents: wcExisting = null, webPreferences = null, group, stack = null, pinned = false, nav = null, title = '', favicon = null, sleep = false, opener = null } = {}) {
    const view = this.makeView(wcExisting, webPreferences);
    if (opener && !this.tabs.includes(opener)) opener = null;
    const tab = { id: nextTabId++, view, win: this, group: group !== undefined ? group : opener ? opener.group : this.group, stack: opener ? opener.stack : stack, pinned, title, favicon, loading: false,
      errorFor: null, audible: false, everShown: false, lastUsed: Date.now(), openedBy: opener ? opener.id : null, sleep: null };
    let at = index;
    if (at == null && opener) { at = this.tabs.indexOf(opener) + 1; while (this.tabs[at] && this.tabs[at].openedBy === opener.id) at++; }
    if (at == null) at = this.active && !background ? this.tabs.indexOf(this.active) + 1 : this.tabs.length;
    this.tabs.splice(Math.min(at, this.tabs.length), 0, tab);
    this.tabs = tabGroups.arrange(this.tabs);
    wireTab(tab);
    tab.startUrl = url || '';   // getURL() stays empty until the first load commits
    if (url && sleep) tab.sleep = { url, nav, title };
    else if (url) loadTab(tab, url, nav);
    if (quiet) return tab;
    if (!background || !this.active) this.activate(tab); else this.pushState();
    return tab;
  }

  activate(tab) {
    if (!tab || this.base.isDestroyed()) return;
    if (!liveWc(tab)) { if (this.tabs.includes(tab)) this.closeTab(tab); return; }
    if (this.active && this.active !== tab) { this.active.view.setVisible(false); this.hideStatus(); stopPick(this.active); }
    if (this.active !== tab) { extensions.closePopup(); setImmediate(() => { if (!this.base.isDestroyed() && this.active === tab) extensions.onTab.activated(tab); }); }
    if (this.active && this.active !== tab) this.active.lastUsed = Date.now();
    if (tab.group !== this.group) this.group = tab.group;
    const fold = tab.stack && this.stacks.find((x) => x.id === tab.stack);
    if (fold) fold.collapsed = false;
    tab.lastUsed = Date.now();
    this.active = tab;
    this.lastInGroup.set(this.group, tab);
    tab.view.setVisible(true);
    if (!tab.everShown) {
      // media in a tab opened in the background waits until the tab is first shown (like Chrome)
      tab.everShown = true;
      const wc = tab.view.webContents;
      try { if (!wc.isDestroyed()) for (const f of wc.mainFrame.framesInSubtree) f.send('savanna:shown'); } catch {}
    }
    this.layout();
    if (tab.sleep) { const z = tab.sleep; tab.sleep = null; tab.startUrl = z.url; loadTab(tab, z.url, z.nav); }
    const url = tab.view.webContents.getURL() || tab.startUrl || '';
    tab.wantAddress = !url || url.startsWith(NEWTAB);
    if (tab.wantAddress) this.focusAddress();
    else tab.view.webContents.focus();
    this.pushState();
    showPwPrompt(tab);
    showAsk(tab);
    if (!tab.thumb && this.tabs.length > 1) setTimeout(() => thumbOf(tab), 1200);
  }

  closeTab(tab) {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    const wc = liveWc(tab);
    const url = wc ? displayUrl(tab) : tab.lastUrl;
    if (!this.isPrivate && url && !url.startsWith(NEWTAB)) {
      const st = tab.stack && this.stacks.find((x) => x.id === tab.stack);
      closedTabs.push({ url, title: tab.title, nav: tab.closedNav || navOf(tab, true), pinned: tab.pinned, stack: st ? Object.assign({}, st) : null, fav: tab.favicon });
      if (closedTabs.length > 50) closedTabs.shift();
    }
    cancelAsks(tab);
    clearTimeout(tab.closeTimer);
    this.dropTab(tab, i);
    if (tab.wcId != null) { shield.resetStats(tab.wcId); extensions.onTab.removed(tab.wcId, this); }
    if (wc) wc.close();
  }

  // takes a tab out of this window (closed, or moved to another one) and picks the next tab to show
  dropTab(tab, i = this.tabs.indexOf(tab)) {
    speak.tabGone(tab);
    this.tabs.splice(i, 1);
    try { this.base.contentView.removeChildView(tab.view); } catch {}
    if (!this.tabs.length) { this.active = null; setImmediate(() => { if (!this.base.isDestroyed()) this.base.close(); }); return; }
    if (this.active === tab) {
      this.active = null;
      // stay in the same group: the neighbour in that group, or a new tab when it was the group's last one
      const vis = this.shown();
      if (!vis.length) { this.addTab(NEWTAB); return; }
      const near = (list) => list.find((x) => x.group === this.group && vis.includes(x) && (!tab.stack || x.stack === tab.stack));
      const rest = this.tabs.slice(i), before = this.tabs.slice(0, i).reverse();
      this.activate((tab.stack && (near(rest) || near(before))) || rest.find((x) => vis.includes(x)) || vis[vis.length - 1]);
    } else this.pushState();
  }

  // the tabs of this strip that can be seen: not those in a folded coloured group
  shown() { const shut = new Set(this.stacks.filter((x) => x.collapsed).map((x) => x.id)); return this.visible().filter((x) => x === this.active || !shut.has(x.stack)); }

  visible() { return this.tabs.filter((x) => x.group === this.group); }

  groupName(id) { const g = this.groups.find((x) => x.id === id); return g ? g.name : t('tgDefault'); }

  switchGroup(id) {
    if (id !== null && !this.groups.some((g) => g.id === id)) return;
    if (this.active) this.lastInGroup.set(this.group, this.active);
    this.group = id;
    const last = this.lastInGroup.get(id);
    const vis = this.visible();
    if (last && vis.includes(last)) this.activate(last);
    else if (vis.length) this.activate(vis[0]);
    else this.addTab(NEWTAB);
  }

  // new group; with `fromTabs` the current group's tabs move into it (Safari: "New Tab Group with N Tabs")
  newGroup(name, fromTabs) {
    const g = { id: 'g' + crypto.randomBytes(5).toString('hex'), name: String(name || '').trim().slice(0, 60) || t('tgDefaultName', this.groups.length + 1) };
    this.groups.push(g);
    if (fromTabs) { for (const x of this.visible()) x.group = g.id; this.group = g.id; this.pushState(); }
    else this.switchGroup(g.id);
    return g;
  }

  renameGroup(id, name) {
    const g = this.groups.find((x) => x.id === id);
    if (g && String(name || '').trim()) { g.name = String(name).trim().slice(0, 60); this.pushState(); }
  }

  // removing a group never closes pages: its tabs go back to the default group
  deleteGroup(id) {
    const i = this.groups.findIndex((x) => x.id === id);
    if (i < 0) return;
    this.groups.splice(i, 1);
    for (const x of this.tabs) if (x.group === id) x.group = null;
    this.lastInGroup.delete(id);
    if (this.group === id) { this.group = null; if (this.active) this.activate(this.active); }
    this.pushState();
  }

  moveToGroup(tab, id) {
    if (!tab || tab.group === id || (id !== null && !this.groups.some((g) => g.id === id))) return;
    const wasActive = tab === this.active;
    tab.group = id; tab.stack = null;
    if (wasActive) {
      const vis = this.visible();
      if (vis.length) this.activate(vis[0]); else this.addTab(NEWTAB);
    } else this.pushState();
  }

  askName(req) {
    const id = ++nameSeq;
    nameCallbacks.set(id, req.done);
    this.setOverlay(true);
    this.focusChrome();
    this.ui('askName', { id, title: req.title, ok: req.ok, value: req.value || '', placeholder: req.placeholder || '' });
  }

  session() {
    const keep = this.tabs.map((x) => ({ x, url: displayUrl(x) })).filter(({ x, url }) => url && (x.sleep || liveWc(x)));
    const used = new Set(keep.map(({ x }) => x.stack));
    return { urls: keep.map((k) => k.url), active: Math.max(0, keep.findIndex(({ x }) => x === this.active)),
      groups: this.groups, tabGroups: keep.map(({ x }) => x.group), stacks: this.stacks.filter((z) => used.has(z.id)),
      tabs: keep.map(({ x }) => ({ stack: x.stack, pinned: x.pinned, title: String(x.title || '').slice(0, 200), fav: x.favicon && x.favicon.length < 12000 ? x.favicon : null, nav: slimNav(navOf(x)) })) };
  }

  pushState() {
    if (this._pending) return;
    this._pending = true;
    setImmediate(() => {
      this._pending = false;
      if (this.base.isDestroyed()) return;
      this.tabs = tabGroups.arrange(this.tabs);
      this.stacks = this.stacks.filter((z) => this.tabs.some((x) => x.stack === z.id));
      if (!this.isPrivate) saveSessionSoon();
      const a = this.active;
      if (a && !liveWc(a)) { if (this.tabs.includes(a)) this.closeTab(a); else this.active = null; return; }
      const wc = a && a.view.webContents;
      const url = a ? displayUrl(a) : '';
      const info = a ? shield.info(wc.id, wc.getURL()) : null;
      this.ui('state', {
        tabs: this.visible().filter(liveWc).map((x) => ({
          id: x.id, title: x.title || displayUrl(x) || t('newTab'), favicon: x.favicon, loading: x.loading,
          audible: x.audible, muted: liveWc(x).isAudioMuted(), pinned: x.pinned, stack: x.stack, asleep: !!x.sleep,
        })),
        stacks: this.stacks,
        active: a ? a.id : null,
        group: { id: this.group, name: this.group ? this.groupName(this.group) : '' },
        url, internal: a ? internal(wc.getURL()) && !a.errorFor : false,
        canBack: a ? wc.navigationHistory.canGoBack() : false,
        canForward: a ? wc.navigationHistory.canGoForward() : false,
        loading: a ? a.loading : false,
        secure: url.startsWith('https://') && !(a && a.errorFor), insecure: url.startsWith('http://'),
        bookmarked: url ? !!bookmarks.findByUrl(url) : false,
        shield: info ? { count: info.count, on: info.enabled && info.available && !info.siteAllowed && info.applicable } : null,
        bar: settings.bookmarksBar && INST.kind !== 'app' ? bookmarks.get().bar.children.map(slimNode) : null,
        zoom: a ? Math.round(wc.getZoomFactor() * 100) : 100,
        translate: a ? trBadge(a) : null,
        ext: extensions.buttons(this),
        reader: a && a.article ? (a.article.on ? 'on' : 'can') : null, pip: !!(a && a.video),
      });
      this.base.setTitle(a ? `${a.title || t('newTab')} — Savanna` : 'Savanna');
    });
  }

  saveBounds() {
    if (this.isPrivate || this.base.isDestroyed()) return;
    const b = this.base.getNormalBounds();
    store.writeJSON('window.json', Object.assign(b, { maximized: this.base.isMaximized() }));
  }

  onClose() {
    speak.windowGone(this);
    this.saveBounds();
    if (!this.isPrivate) {
      lastClosedSession = this.session();
    }
  }

  onClosed() {
    for (const tab of this.tabs) if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.close();
    if (!this.status.webContents.isDestroyed()) this.status.webContents.close();
    wins.delete(this);
    if (lastFocused === this) lastFocused = [...wins].pop() || null;
    if (this.isPrivate) { sessions.delete(this.ses); this.ses.clearStorageData().catch(() => {}); }
    if (!wins.size) app.quit();
  }
}

// Closing several tabs at once asks first (the window's x, Alt+F4, Ctrl+Q, the menu). A quit that did not come from the
// user here (logout, an update restarting the app) passes through before-quit and is never held up.
let quitting = false, confirmed = false, asking = false;
const tabCount = (list) => list.reduce((n, w) => n + w.tabs.length, 0);
const mustConfirm = (list) => settings.confirmClose && !quitting && !confirmed && tabCount(list) > 1;
async function confirmClose(list, go, quit = false) {
  if (asking) return;
  asking = true;
  try {
    const host = list.includes(lastFocused) ? lastFocused : list[0];
    const last = quit || list.length === wins.size;   // otherwise another window stays and the session goes on
    const r = await dialog.showMessageBox(host.base, {
      type: 'question', buttons: [t('bmCancel'), t(quit ? 'ccQuit' : 'ccClose')], defaultId: 1, cancelId: 0,
      message: t(quit ? 'ccQuitTitle' : 'ccTitle', tabCount(list)),
      detail: last && list.some((w) => !w.isPrivate) ? t(settings.restoreSession ? 'ccRestore' : 'ccLost') : t('ccWindow'),
      checkboxLabel: t('ccNever'), checkboxChecked: false,
    });
    if (r.response !== 1) return;
    if (r.checkboxChecked) setSettings({ confirmClose: false });
    confirmed = true;
    try { go(); } finally { confirmed = false; }
  } finally { asking = false; }
}
function quitApp() {
  if (mustConfirm([...wins])) confirmClose([...wins], () => app.quit(), true); else app.quit();
}

let lastClosedSession = null;
function saveSession() {
  const list = [...wins].filter((w) => !w.isPrivate).map((w) => w.session()).filter((w) => w.urls.length || w.groups.length);
  if (!list.length && lastClosedSession && (lastClosedSession.urls.length || lastClosedSession.groups.length)) list.push(lastClosedSession);
  store.writeJSON('session.json', list);
}

// The session is also saved while browsing, so a crash or a power cut does not lose the tabs.
let sessionTimer = null;
function saveSessionSoon() {
  if (sessionTimer || quitting) return;
  sessionTimer = setTimeout(() => { sessionTimer = null; if (!quitting && [...wins].some((w) => !w.isPrivate && w.tabs.length)) try { saveSession(); } catch (e) { console.warn('[session]', e.message); } }, 5000);
}

function slimNode(n) {
  return n.type === 'folder' ? { id: n.id, type: 'folder', title: n.title } : { id: n.id, type: 'url', title: n.title, url: n.url };
}

// ---------------------------------------------------------------- tab wiring
function wireTab(tab) {
  const wc = tab.view.webContents;
  const win = () => tab.win;
  const push = () => win().pushState();
  const wcId = tab.wcId = wc.id;
  // the page went away without closeTab(): drop the tab at once, like a normal close, so nothing walks over it
  wc.once('destroyed', () => { const w = win(); if (tab.wcId === wcId && w && !w.base.isDestroyed() && w.tabs.includes(tab)) w.closeTab(tab); });
  wc.on('did-navigate', (_e, url) => { tab.lastUrl = url; tab.dirty = false; tab.media = false;  if (readingList.has(url)) readingList.setRead(url); });
  wc.on('did-frame-finish-load', (_e, isMain, pid, rid) => { if (!isMain && tab.reader) { const f = webFrameMain.fromId(pid, rid); if (f) joinFrame(f); } });
  wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) tab.reader = false; });

  wc.on('page-title-updated', (_e, title) => {
    tab.title = title; push();
    const u = wc.getURL();
    if (!win().isPrivate && history.has(u)) { history.get(u).t = title; saveHistory(); }
  });
  wc.on('page-favicon-updated', async (_e, icons) => {
    const data = await faviconData(win().ses, icons && icons[0]);
    if (data) { tab.favicon = data; push(); }
  });
  wirePageTools(tab, wc);
  if (!win().isPrivate) extensions.wireNav(wc);
  const tell = (change) => { if (tab.wcId === wcId) extensions.onTab.updated(tab, change); };
  setImmediate(() => { if (tab.wcId === wcId && liveWc(tab) && !win().isPrivate) extensions.onTab.created(tab); });
  wc.on('did-start-loading', () => tell({ status: 'loading' }));
  wc.on('did-navigate', (_e, url) => tell({ status: 'loading', url }));
  wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain) tell({ url }); });
  wc.on('did-stop-loading', () => tell({ status: 'complete' }));
  wc.on('page-title-updated', (_e, title) => tell({ title }));
  wc.on('did-start-loading', () => { tab.loading = true; push(); });
  // A freshly attached tab view takes the keyboard focus when its first page commits, so the address bar of a
  // new tab would lose it right after "+" / Ctrl+T. Give it back once the new-tab page is there.
  const refocus = () => {
    const w = win();
    if (!tab.wantAddress || w.active !== tab || w.overlay) return;
    if (!wc.getURL().startsWith(NEWTAB)) { tab.wantAddress = false; return; }
    w.focusAddress(true);
  };
  wc.on('dom-ready', refocus);
  wc.on('did-finish-load', () => { refocus(); setTimeout(refocus, 150); tab.wantAddress = false; tab.dnsRetry = null; });
  wc.on('did-stop-loading', () => { tab.loading = false; push(); if (win().tabs.length > 1) setTimeout(() => thumbOf(tab), 700); });
  wc.on('did-start-navigation', (d) => signInUa(wc, d));
  wc.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) {
      shield.resetStats(wc.id);
      if (!internal(d.url)) tab.errorFor = null;
      tab.favicon = null;
    }
  });
  wc.on('did-navigate', (_e, url) => {
    if (!internal(url)) tab.errorFor = null;
    if (!win().isPrivate) addHistory(url, '');
    push();
  });
  wc.on('did-navigate-in-page', (_e, url, isMain) => {
    if (!isMain) return;
    push();
    // a single-page shop moving into its checkout (or back): dark mode follows the page
    const pay = isPaymentPage(url);
    if (tab.payPage !== undefined && tab.payPage !== pay && /^https?:/.test(url)) {
      const on = darkForUrl(url);
      try { for (const f of wc.mainFrame.framesInSubtree) f.send('savanna:dark', on); } catch {}
    }
    tab.payPage = pay;
  });
  wc.on('did-navigate', (_e, url) => { tab.payPage = isPaymentPage(url); });
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && shield.phishingStopped(url)) {   // stopped by the phishing lists: warn instead of an error page
      tab.errorFor = url;
      wc.loadURL(`savanna://phishing/?u=${encodeURIComponent(url)}`).catch(() => {});
      return;
    }
    if (!isMain || code === -3) return;   // -3 = aborted (user navigated away)
    if (code === -105 && tab.dnsRetry !== url) {   // ERR_NAME_NOT_RESOLVED: drop cached failures, retry once quietly
      tab.dnsRetry = url;
      wc.session.clearHostResolverCache().catch(() => {}).then(() => setTimeout(() => { if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {}); }, 800));
      return;
    }
    tab.dnsRetry = null;
    const http = shield.wasUpgraded(url);
    tab.errorFor = http || url;
    const page = http ? `savanna://https-error/?u=${encodeURIComponent(http)}` : `savanna://error/?u=${encodeURIComponent(url)}&e=${encodeURIComponent(desc)}`;
    wc.loadURL(page).catch(() => {});
  });
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || wc.isDestroyed()) return;
    const url = tab.lastUrl || wc.getURL();
    tab.loading = false; cancelAsks(tab); push();
    if (internal(url) || !url) return;   // one of our own pages: nothing better to show
    tab.errorFor = url;
    setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(`savanna://crash/?u=${encodeURIComponent(url)}&r=${encodeURIComponent(d.reason)}`).catch(() => {}); });
  });
  wc.on('unresponsive', () => {
    if (tab.hang || wc.isDevToolsOpened()) return;
    tab.hang = true;
    askTab(tab, { kind: 'hang', icon: 'warn', warn: true, title: t('hangTitle', shield.hostOf(wc.getURL()) || 'Savanna'), detail: t('hangText'),
      buttons: [{ id: 'stop', label: t('hangStop') }, { id: 'wait', label: t('hangWait'), cls: 'primary' }] })
      .then((r) => { tab.hang = false; if (r && r.button === 'stop' && !wc.isDestroyed()) wc.forcefullyCrashRenderer(); });
  });
  wc.on('responsive', () => cancelAsks(tab, 'hang'));
  wc.on('did-navigate', () => cancelAsks(tab));
  // "Changes may not be saved": Electron has no such question and would just stay on the page without a word
  wc.on('will-prevent-unload', (e) => {
    clearTimeout(tab.closeTimer);
    const r = dialog.showMessageBoxSync(win().base, { type: 'question', message: t('leaveTitle'), detail: t('leaveText'), buttons: [t('leaveStay'), t('leaveGo')], defaultId: 0, cancelId: 0 });
    if (r === 1) { e.preventDefault(); if (tab.closing) tab.closeTimer = setTimeout(() => win().closeTab(tab), 1500); } else { tab.closing = false; tab.closedNav = null; }
  });
  wc.on('audio-state-changed', (e) => { tab.audible = e.audible; push(); });
  wc.on('enter-html-full-screen', () => { const w = win(); w.htmlFs = true; w.base.setFullScreen(true); w.layout(); });
  wc.on('leave-html-full-screen', () => { const w = win(); w.htmlFs = false; w.base.setFullScreen(false); w.layout(); });
  wc.on('found-in-page', (_e, r) => win().ui('found', { active: r.activeMatchOrdinal, total: r.matches }));
  wc.on('before-input-event', (e, input) => handleKeys(e, input, win()));
  wc.on('context-menu', (_e, p) => contextMenu(tab, p));
  wc.on('update-target-url', (_e, url) => { const w = win(); if (w && w.active === tab) w.showStatus(url); });
  wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) { const w = win(); if (w && w.active === tab) w.hideStatus(); stopPick(tab); trReset(tab); } });
  wc.on('zoom-changed', (_e, dir) => zoom(tab, dir === 'in' ? 1 : -1));

  wc.on('will-navigate', (e, url) => {
    // web pages must not open savanna:// pages themselves; only Savanna (address bar, menus) does
    if (internal(url) && !internal(wc.getURL())) return e.preventDefault();
    if (!guardScheme(tab, url)) e.preventDefault();
  });
  wc.setWindowOpenHandler((d) => {
    if (!guardScheme(tab, d.url)) return { action: 'deny' };
    if (internal(d.url) && !internal(wc.getURL())) return { action: 'deny' };
    if (d.disposition === 'new-window' && d.features) {
      // real popups (OAuth sign-in etc.) keep window.opener: open a small sandboxed window
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: BG(), icon: ICON(),
          webPreferences: CHILD_PREFS },
      };
    }
    const background = d.disposition === 'background-tab';
    // an app window keeps to its site; other links open in the browser
    if (INST.kind === 'app' && /^https?:/.test(d.url) && shield.site(shield.hostOf(d.url)) !== shield.site(shield.hostOf(INST.url))) { launch([d.url]); return { action: 'deny' }; }
    return {
      action: 'allow',
      // a tab opened by a page is a tab of its own: closing the page that opened it must not close it too
      // (Electron closes windows from window.open together with their opener unless told otherwise)
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: CHILD_PREFS },
      createWindow: (options) => {
        const t2 = win().addTab(null, { background, opener: tab, webContents: options.webContents || null, webPreferences: options.webPreferences });
        return t2.view.webContents;
      },
    };
  });
  wc.on('did-create-window', (child) => {
    openerTab.set(child.webContents, tab);
    tab.popups = (tab.popups || 0) + 1;
    child.once('closed', () => { tab.popups--; });
    child.webContents.on('did-start-navigation', (d) => signInUa(child.webContents, d));
    child.webContents.on('context-menu', (_e, p) => contextMenu(null, p, child.webContents));
    child.webContents.setWindowOpenHandler((d) => { const w = win(); if (guardScheme(null, d.url)) w.addTab(d.url); return { action: 'deny' }; });
  });
}

const openerTab = new WeakMap();   // webContents of a popup window -> the tab that opened it

// Closing a tab by hand: the page may first say that something is not saved. A page that does not answer is closed anyway.
function userClose(tab) {
  const wc = liveWc(tab), w = tab.win;
  if (!wc || tab.closing || !/^https?:/.test(wc.getURL())) return w.closeTab(tab);
  tab.closing = true;
  tab.closedNav = navOf(tab, true);   // gone once the page is
  tab.closeTimer = setTimeout(() => w.closeTab(tab), 1500);
  wc.close({ waitForBeforeUnload: true });   // 'destroyed' then drops the tab
}

// ---------------------------------------------------------------- questions about a page (ui/site.js draws them)
// They wait in line per tab and are shown while that tab is in front. Resolves to {button, check, values}, or null when
// dismissed or when the page goes away.
let askSeq = 0;
function askTab(tab, req) {
  return new Promise((done) => {
    (tab.asks = tab.asks || []).push({ id: ++askSeq, req, done });
    if (tab.win.active === tab && tab.asks.length === 1) showAsk(tab);
  });
}
function showAsk(tab) {
  const a = tab.asks && tab.asks[0], w = tab.win;
  if (!a) { if (w.asking) { w.asking = 0; w.ui('ask', null); } return; }
  w.asking = a.id;
  if (a.req.inputs) w.focusChrome();
  w.ui('ask', Object.assign({ id: a.id }, a.req));
}
function cancelAsks(tab, kind = null) {
  const gone = (tab.asks || []).filter((a) => !kind || a.req.kind === kind);
  if (!gone.length) return;
  tab.asks = tab.asks.filter((a) => !gone.includes(a));
  for (const a of gone) a.done(null);
  if (tab.win.active === tab && !tab.win.base.isDestroyed()) showAsk(tab);
}
ipcMain.on('ui:askDone', (e, id, button, extra) => {
  const w = W(e); if (!w) return;
  const tab = w.tabs.find((x) => x.asks && x.asks.some((a) => a.id === id)); if (!tab) return;
  const a = tab.asks.find((x) => x.id === id);
  tab.asks.splice(tab.asks.indexOf(a), 1);
  w.asking = 0;
  a.done(button ? Object.assign({ button }, extra) : null);
  if (AWC(w)) AWC(w).focus();
  if (w.active) showAsk(w.active);
});

async function askPermission(wc, origin, kinds, canRemember) {
  const host = new URL(origin).host, list = kinds.map((k) => t('permKind_' + k));
  const tab = wc && tabOf(wc);
  if (tab) {
    const r = await askTab(tab, { kind: 'perm', icon: 'globe', title: t('permTitle', host), list, check: canRemember ? t('askRemember') : '',
      buttons: [{ id: 'block', label: t('askBlock') }, { id: 'allow', label: t('askAllow'), cls: 'primary' }] });
    return { ok: !!r && r.button === 'allow', remember: !!r && r.check };
  }
  const r = await dialog.showMessageBox(lastFocused ? lastFocused.base : undefined, {   // a popup window has no toolbar of its own
    type: 'question', buttons: [t('askBlock'), t('askAllow')], defaultId: 0, cancelId: 0, message: t('permTitle', host), detail: list.join('\n'),
    checkboxLabel: canRemember ? t('askRemember') : undefined, checkboxChecked: false });
  return { ok: r.response === 1, remember: r.checkboxChecked };
}
// open pages of the site learn at once what is still undecided (see permState in pagePreload.js)
function permsChanged(store_, origin) {
  for (const w of wins) for (const tab of w.tabs) {
    const wc = liveWc(tab);
    if (!wc || permsFor(w.ses) !== store_) continue;
    const o = originOf(wc.getURL());
    if (o && (!origin || o === origin)) try { wc.send('savanna:perms', store_.undecided(o)); } catch {}
  }
}

// ---- sign-in window of the protocol itself (routers, NAS, proxies). Without this Electron cancels it silently.
const authAsks = new Map();
app.on('login', async (e, wc, details, info, callback) => {
  e.preventDefault();
  const tab = wc && !wc.isDestroyed() && (tabOf(wc) || openerTab.get(wc));
  if (!tab || !tab.win.tabs.includes(tab)) return callback();
  // a picture from another server must not be able to ask for a password under this page's name
  if (!info.isProxy && !details.isRequestForNavigation && shield.site(info.host) !== shield.site(shield.hostOf(wc.getURL()))) return callback();
  const where = `${info.host}${[80, 443].includes(info.port) ? '' : ':' + info.port}`, key = `${tab.id}|${where}|${info.realm}|${info.isProxy}`;
  if (!authAsks.has(key)) {
    const plain = !info.isProxy && String(details.url).startsWith('http:');
    authAsks.set(key, askTab(tab, { kind: 'auth', icon: 'lock', title: t(info.isProxy ? 'authProxy' : 'authTitle', where), detail: info.realm ? t('authRealm', String(info.realm).slice(0, 120)) : '',
      note: plain ? t('authInsecure') : '', inputs: [{ name: 'user', label: t('authUser') }, { name: 'pass', label: t('authPass'), type: 'password' }],
      buttons: [{ id: 'cancel', label: t('askCancel') }, { id: 'ok', label: t('authOk'), cls: 'primary' }] }).finally(() => authAsks.delete(key)));
  }
  const r = await authAsks.get(key);
  if (r && r.button === 'ok') callback(r.values.user || '', r.values.pass || ''); else callback();
});

// ---- screen sharing: a Savanna tab, or a screen / window (on Wayland the desktop shows its own window for that)
const shareAsks = new Map();
function shareAsk(w, req) {
  return new Promise((done) => { const id = ++askSeq; shareAsks.set(id, done); w.ui('share', Object.assign({ id }, req)); });
}
ipcMain.on('ui:shareDone', (e, id, answer) => { const done = shareAsks.get(id); shareAsks.delete(id); const w = W(e); if (w && AWC(w)) AWC(w).focus(); if (done) done(answer || null); });
async function pickShare(req) {
  const wc = req.frame && webContents.fromFrame(req.frame), tab = wc && (tabOf(wc) || openerTab.get(wc));
  if (!tab || !req.videoRequested || tab.win.active !== tab) return null;
  const w = tab.win, host = shield.hostOf(wc.getURL());
  let a = await shareAsk(w, { host, audio: !!req.audioRequested, tabs: w.tabs.filter((x) => liveWc(x) && !internal(liveWc(x).getURL())).map((x) => ({ id: x.id, name: x.title || displayUrl(x), img: x.favicon })) });
  if (!a) return null;
  if (a.tab) {
    const from = liveWc(w.tabs.find((x) => x.id === a.tab));
    return from ? Object.assign({ video: from.mainFrame }, req.audioRequested && a.audio ? { audio: from.mainFrame } : {}) : null;
  }
  const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
  if (list.length <= 1) return list[0] ? { video: list[0] } : null;   // chosen in the desktop's own window already
  a = await shareAsk(w, { host, sources: list.map((x) => ({ id: x.id, name: x.name, img: x.thumbnail.isEmpty() ? '' : x.thumbnail.toDataURL() })) });
  const src = a && list.find((x) => x.id === a.source);
  return src ? { video: src } : null;
}

// ---- site panel (padlock)
async function siteInfo(w) {
  const tab = w && w.active, url = tab ? displayUrl(tab) : '', o = originOf(url);
  if (!o) return null;
  const p = permsFor(w.ses), host = shield.hostOf(url), c = certs.get(host);
  const always = ['camera', 'microphone', 'geolocation', 'notifications'];
  const kinds = [...always, ...require('./sites').KINDS.filter((k) => !always.includes(k) && p.get(o, k) !== undefined)];
  let cookies = 0; try { cookies = (await w.ses.cookies.get({ url })).length; } catch {}
  return { host, secure: url.startsWith('https://') && !tab.errorFor, cookies,
    cert: c ? { issuer: c.issuer, until: new Date(c.until * 1000).toLocaleDateString(i18n.lang() === 'pl' ? 'pl-PL' : 'en-GB') } : null,
    perms: kinds.map((kind) => ({ kind, value: p.get(o, kind) ?? null })) };
}
ipcMain.handle('ui:siteInfo', (e) => siteInfo(W(e)));
ipcMain.handle('ui:siteSet', (e, kind, value) => {
  const w = W(e); if (!w || !w.active) return null;
  permsFor(w.ses).set(displayUrl(w.active), kind, value);
  return siteInfo(w);
});
async function clearSite(ses, url) {
  const site = shield.site(shield.hostOf(url)), o = originOf(url);
  if (!o || !site) return;
  for (const c of await ses.cookies.get({})) {
    const d = c.domain.replace(/^\./, '');
    if (d === site || d.endsWith('.' + site)) await ses.cookies.remove(`http${c.secure ? 's' : ''}://${d}${c.path}`, c.name).catch(() => {});
  }
  await ses.clearStorageData({ origin: o }).catch(() => {});
}
ipcMain.handle('ui:siteClear', async (e) => { const w = W(e); if (!w || !w.active) return null; await clearSite(w.ses, displayUrl(w.active)); return siteInfo(w); });

// Google and YouTube compare the user agent with the client hints: there Savanna sends Electron's own, unmodified
// identity so everything matches (sign-in, logged-in YouTube player). Elsewhere: the clean Chrome-shaped UA.
const GOOGLE_FAMILY = /^https:\/\/([a-z0-9-]+\.)*(google\.[a-z.]+|youtube\.com|youtube-nocookie\.com|youtu\.be)\//i;
function signInUa(wc, d) {
  if (!d.isMainFrame || d.isSameDocument) return;
  const want = shield.isSignInHost(d.url) || GOOGLE_FAMILY.test(d.url) ? NATIVE_UA : UA;
  if (wc.getUserAgent() !== want) wc.setUserAgent(want);
}

// mailto:, tel:, zoommtg:... ask before handing them to another application
function guardScheme(tab, url) {
  if (/^(https?|savanna|about|blob|data|file|view-source|chrome-error):/i.test(url)) return true;
  const w = tab ? tab.win : lastFocused;
  dialog.showMessageBox(w ? w.base : undefined, {
    type: 'question', buttons: [t('permDeny'), t('permAllow')], defaultId: 0, cancelId: 0,
    message: t('permAsk', tab ? shield.hostOf(tab.view.webContents.getURL()) || 'Savanna' : 'Savanna'),
    detail: `${t('perm_openExternal')}\n${url.slice(0, 200)}`,
  }).then((r) => { if (r.response === 1) shell.openExternal(url).catch(() => {}); });
  return false;
}

function zoom(tab, dir) {
  const wc = tab.view.webContents;
  const steps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
  const cur = wc.getZoomFactor();
  let i = steps.findIndex((s) => Math.abs(s - cur) < 0.01);
  if (i < 0) i = steps.findIndex((s) => s > cur) - (dir > 0 ? 1 : 0);
  wc.setZoomFactor(dir === 0 ? 1 : steps[Math.max(0, Math.min(steps.length - 1, i + dir))]);
  tab.win.pushState();
}

// ---------------------------------------------------------------- Aurora menus
// Menus are drawn by the toolbar page (ui/app.js) in overlay mode, so they follow the Aurora light/dark theme.
// Templates use the Electron Menu shape; click callbacks stay here and the UI sends back the picked id.
const menuCallbacks = new Map();
let menuSeq = 0;
function showMenu(w, template, x, y, { wc = null, align = 'left' } = {}) {
  if (!w || w.base.isDestroyed()) return;
  menuCallbacks.clear();
  const roles = { cut: 'cut', copy: 'copy', paste: 'paste', selectAll: 'selectAll' };
  const conv = (items) => items.filter(Boolean).map((it) => {
    if (it.type === 'separator') return { sep: true };
    const id = ++menuSeq;
    if (it.click) menuCallbacks.set(id, it.click);
    else if (it.role && roles[it.role] && wc) menuCallbacks.set(id, () => { wc.focus(); wc[roles[it.role]](); });
    return {
      id, label: String(it.label ?? ''), accel: it.accelerator || '', enabled: it.enabled !== false,
      color: it.color, checked: it.type === 'checkbox' ? !!it.checked : undefined, submenu: it.submenu ? conv(it.submenu) : undefined,
      bm: it.bm,
    };
  });
  w.setOverlay(true);   // full-window layer first, so the menu can use the whole height
  w.focusChrome();
  w.ui('menu', { items: conv(template), x: Math.round(x), y: Math.round(y), align });
}
ipcMain.on('ui:menuPick', (e, id) => {
  const fn = menuCallbacks.get(id);
  menuCallbacks.clear();
  const w = W(e);
  if (AWC(w)) AWC(w).focus();
  if (fn) setImmediate(fn);
});
ipcMain.on('ui:menuClosed', (e) => { const w = W(e); if (AWC(w)) AWC(w).focus(); });

// ---------------------------------------------------------------- context menu
function contextMenu(tab, p, wcOverride) {
  const wc = wcOverride || tab.view.webContents;
  const w = tab ? tab.win : lastFocused;
  const items = [];
  const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
  if (p.linkURL && /^https?:/.test(p.linkURL)) {
    items.push({ label: t('openLinkNewTab'), click: () => w.addTab(p.linkURL, { background: true, opener: tab }) });
    items.push({ label: t('openLinkPrivate'), click: () => new Win({ isPrivate: true, urls: [p.linkURL] }) });
    items.push({ label: t('copyLink'), click: () => clipboard.writeText(p.linkURL) });
    items.push({ label: t('bookmarkLink'), click: () => { try { bookmarks.add({ parentId: 'other', title: p.linkText || p.linkURL, url: p.linkURL }); } catch {} } });
    if (tab) items.push({ label: t('rlAdd'), click: () => addToReading(tab, p.linkURL, p.linkText) });
    items.push({ label: t('saveLink'), click: () => { saveAs.add(p.linkURL); wc.downloadURL(p.linkURL); } });
    sep();
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push({ label: t('openImage'), click: () => w.addTab(p.srcURL, { background: true, opener: tab }) });
    items.push({ label: t('saveImage'), click: () => { saveAs.add(p.srcURL); wc.downloadURL(p.srcURL); } });
    items.push({ label: t('copyImage'), click: () => wc.copyImageAt(p.x, p.y) });
    items.push({ label: t('copyImageAddress'), click: () => clipboard.writeText(p.srcURL) });
    sep();
  }
  if (p.mediaType === 'video' && tab) { items.push({ label: t('pip'), click: () => togglePip(tab) }); sep(); }
  if (p.isEditable) {
    items.push({ label: t('cut'), role: 'cut', enabled: p.editFlags.canCut });
    items.push({ label: t('copy'), role: 'copy', enabled: p.editFlags.canCopy });
    items.push({ label: t('paste'), role: 'paste', enabled: p.editFlags.canPaste });
    items.push({ label: t('selectAll'), role: 'selectAll' });
    if (p.misspelledWord) {   // on top, like in every other browser
      const fix = p.dictionarySuggestions.slice(0, 5).map((s) => ({ label: s, click: () => wc.replaceMisspelling(s) }));
      items.unshift(...(fix.length ? fix : [{ label: t('spellNone'), enabled: false }]),
        { label: t('spellAdd', p.misspelledWord.slice(0, 30)), click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
    }
    sep();
  } else if (p.selectionText) {
    const sel = p.selectionText.trim();
    items.push({ label: t('copy'), role: 'copy' });
    items.push({ label: t('searchFor', sel.length > 30 ? sel.slice(0, 30) + '…' : sel), click: () => w.addTab(searchUrl(sel)) });
    if (tab && w) items.push({ label: t('trSelection'), click: () => translateSelection(w, tab, sel, p) });
    if (tab && w && sel.length > 1) items.push({ label: t('spSel'), click: () => readAloud(w, sel) });
    sep();
  }
  if (!items.length && tab) {
    const nh = wc.navigationHistory;
    items.push({ label: t('back'), enabled: nh.canGoBack(), click: () => nh.goBack() });
    items.push({ label: t('forward'), enabled: nh.canGoForward(), click: () => nh.goForward() });
    items.push({ label: t('reload'), click: () => wc.reload() });
    sep();
    items.push({ label: t('print'), click: () => wc.print() });
    sep();
  }
  const extra = extensions.menuItems(tab, p);
  if (extra.length) { items.push(...extra); sep(); }
  items.push({ label: t('inspect'), click: () => { wc.inspectElement(p.x, p.y); if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' }); } });
  if (tab && w) showMenu(w, items, p.x, p.y + (w.htmlFs ? 0 : w.chromeH), { wc });
  else Menu.buildFromTemplate(items).popup();
}

// ---------------------------------------------------------------- keyboard
function handleKeys(e, input, w) {
  if (!w || input.type !== 'keyDown') return;
  const k = input.key, ctrl = input.control || input.meta, shift = input.shift, alt = input.alt;
  const tab = w.active, wc = tab && tab.view.webContents;
  const run = (fn) => { e.preventDefault(); fn(); };
  if (k === 'Escape' && shift && !ctrl && !alt) return run(() => openPage(w, 'savanna://tasks/'));
  if (k === 'F9' && !ctrl && !alt && !shift && tab && tab.article) return run(() => toggleReader(w));
  const lower = k.length === 1 ? k.toLowerCase() : k;
  if (ctrl && !alt) {
    if (lower === 't' && !shift) return run(() => w.addTab(NEWTAB));
    if (lower === 't' && shift) return run(() => reopenClosed(w));
    if (lower === 'a' && shift) return run(() => openOverview(w));
    if (lower === 'w' || k === 'F4') return run(() => tab && userClose(tab));
    if (lower === 'n' && !shift) return run(() => new Win());
    if (lower === 'n' && shift) return run(() => new Win({ isPrivate: true }));
    if (lower === 'l') return run(() => w.focusAddress());
    if (lower === 'r' || k === 'F5') return run(() => wc && (shift || k === 'F5' ? wc.reloadIgnoringCache() : wc.reload()));
    if (lower === 'd' && shift) return run(() => tab && addToReading(tab));
    if (lower === 'd') return run(() => bookmarkPopover(w));
    if (lower === 'b' && shift) return run(() => setSettings({ bookmarksBar: !settings.bookmarksBar }));
    if (lower === 'o' && shift) return run(() => openPage(w, 'savanna://bookmarks/'));
    if (lower === 'f') return run(() => w.ui('find'));
    if (lower === 'p') return run(() => wc && wc.print());
    if (lower === 'j') return run(() => openPage(w, 'savanna://downloads/'));
    if (lower === 'q') return run(quitApp);
    if (lower === 'i' && shift) return run(() => wc && wc.toggleDevTools());
    if (k === '=' || k === '+') return run(() => tab && zoom(tab, 1));
    if (k === '-' || k === '_') return run(() => tab && zoom(tab, -1));
    if (k === '0') return run(() => tab && zoom(tab, 0));
    if (k === 'Tab' || k === 'PageDown' || k === 'PageUp') {
      const dir = (k === 'PageUp' || (k === 'Tab' && shift)) ? -1 : 1;
      return run(() => { const vis = w.shown(); const i = vis.indexOf(tab); w.activate(vis[(i + dir + vis.length) % vis.length]); });
    }
    if (/^[1-9]$/.test(k)) return run(() => { const vis = w.shown(); w.activate(k === '9' ? vis[vis.length - 1] : vis[Number(k) - 1] || tab); });
    if (lower === 'h' || lower === 'y') return run(() => openPage(w, 'savanna://history/'));
    if (k === ',') return run(() => openPage(w, 'savanna://settings/'));
  }
  if (alt && !ctrl) {
    if (k === 'ArrowLeft') return run(() => wc && wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack());
    if (k === 'ArrowRight') return run(() => wc && wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward());
    if (lower === 'd') return run(() => w.focusAddress());
    if (k === 'Home') return run(() => wc && wc.loadURL(NEWTAB));
  }
  if (!ctrl && !alt) {
    if (k === 'F5') return run(() => wc && (shift ? wc.reloadIgnoringCache() : wc.reload()));
    if (k === 'F6') return run(() => w.focusAddress());
    if (k === 'F11') return run(() => w.base.setFullScreen(!w.base.isFullScreen()));
    if (k === 'F12') return run(() => wc && wc.toggleDevTools());
    if (k === 'Escape' && wc && tab.loading && e.sender === w.chrome.webContents) return run(() => wc.stop());
  }
}

function reopenClosed(w, i = closedTabs.length - 1) {
  const [c] = i >= 0 ? closedTabs.splice(i, 1) : [];
  if (!c) return;
  if (c.stack && !w.stacks.some((x) => x.id === c.stack.id)) w.stacks.push(Object.assign({}, c.stack, { collapsed: false }));
  const own = c.stack && w.tabs.filter((x) => x.stack === c.stack.id).pop();
  w.addTab(c.url, { nav: c.nav, title: c.title, favicon: c.fav, pinned: c.pinned && !w.isPrivate, stack: c.stack ? c.stack.id : null, group: own ? own.group : undefined });
}

// ---------------------------------------------------------------- coloured groups, pinning, moving between windows
const stackById = (w, id) => w.stacks.find((x) => x.id === id);
const stackTabs = (w, id) => w.visible().filter((x) => x.stack === id);
function addToStack(w, tab, id) {
  if (!stackById(w, id)) return;
  const last = w.tabs.filter((x) => x.stack === id && x !== tab).pop();
  tab.pinned = false; tab.stack = id;
  if (last) { tab.group = last.group; w.tabs.splice(w.tabs.indexOf(tab), 1); w.tabs.splice(w.tabs.indexOf(last) + 1, 0, tab); }
  if (w.active === tab) stackById(w, id).collapsed = false;
  w.pushState();
}
function newStack(w, tab) {
  const s = { id: 's' + crypto.randomBytes(5).toString('hex'), name: '', color: tabGroups.nextColor(w.stacks), collapsed: false };
  w.stacks.push(s);
  tab.pinned = false; tab.stack = s.id;
  w.pushState();
  editStack(w, s);
  return s;
}
function editStack(w, s) {
  setTimeout(() => { if (w.base.isDestroyed()) return; w.focusChrome(); w.ui('stackEdit', { id: s.id, name: s.name, color: s.color, colors: tabGroups.COLORS }); }, 80);   // after the strip has drawn the chip
}
function toggleStack(w, id) {
  const s = stackById(w, id); if (!s) return;
  s.collapsed = !s.collapsed;
  if (s.collapsed && w.active && w.active.stack === id) {   // the tab in front folds away: show the nearest other one
    const vis = w.visible(), at = vis.indexOf(w.active), shut = new Set(w.stacks.filter((x) => x.collapsed).map((x) => x.id));
    const free = vis.map((x, i) => ({ x, d: Math.abs(i - at) })).filter(({ x }) => !shut.has(x.stack)).sort((a, b) => a.d - b.d)[0];
    if (free) w.activate(free.x); else w.addTab(NEWTAB, { index: w.tabs.length });
  } else w.pushState();
}
function stackMenu(w, id, x, y) {
  const s = stackById(w, id); if (!s) return;
  const own = stackTabs(w, id);
  showMenu(w, [
    { label: t('stackNewTab'), click: () => { s.collapsed = false; w.addTab(NEWTAB, { stack: id, index: w.tabs.indexOf(own[own.length - 1]) + 1 }); } },
    { label: t('stackEdit'), click: () => editStack(w, s) },
    { label: t(s.collapsed ? 'stackUnfoldItem' : 'stackFoldItem'), click: () => toggleStack(w, id) },
    { type: 'separator' },
    { label: t('stackUngroup'), click: () => { for (const z of own) z.stack = null; w.pushState(); } },
    { label: t('stackClose', own.length), click: () => { for (const z of own) userClose(z); } },
  ], x, y);
}
function setPinned(w, tab, on) {
  tab.pinned = on;
  if (on) { tab.stack = null; const n = w.tabs.filter((x) => x.pinned && x !== tab).length; w.tabs.splice(w.tabs.indexOf(tab), 1); w.tabs.splice(n, 0, tab); }
  w.pushState();
}
// the page itself moves, nothing reloads; private and normal windows never mix
function moveTabTo(tab, to, beforeId = null) {
  const from = tab.win;
  if (from === to || from.ses !== to.ses || !from.tabs.includes(tab)) return false;
  if (from.asking) from.ui('ask', null);
  from.asking = 0;
  tab.win = to; tab.group = to.group; tab.stack = null; tab.openedBy = null;
  tab.view.setVisible(false);
  from.dropTab(tab);
  to.base.contentView.addChildView(tab.view);
  const at = beforeId == null ? -1 : to.tabs.findIndex((x) => x.id === beforeId);
  to.tabs.splice(at < 0 ? to.tabs.length : at, 0, tab);
  to.activate(tab);
  to.base.focus();
  return true;
}
const findTab = (id, like) => { for (const w of wins) if (!like || w.ses === like.ses) { const tab = w.tabs.find((x) => x.id === id); if (tab) return tab; } return null; };
const windowName = (w) => `${(w.active && (w.active.title || displayUrl(w.active))) || t('newTab')} (${w.tabs.length})`.slice(0, 60);

// ---------------------------------------------------------------- overview: every tab as a picture, with search
async function thumbOf(tab) {
  const wc = liveWc(tab);
  if (!wc || tab.sleep || tab.win.active !== tab || tab.win.base.isDestroyed()) return;
  try {
    const im = await Promise.race([wc.capturePage(), new Promise((done) => setTimeout(done, 600))]);
    if (im && !im.isEmpty()) tab.thumb = 'data:image/jpeg;base64,' + im.resize({ width: 400, quality: 'good' }).toJPEG(72).toString('base64');
  } catch {}
}
async function openOverview(w) {
  if (w.active) await thumbOf(w.active);
  if (w.base.isDestroyed()) return;
  const card = (x) => { const s = x.stack && stackById(x.win, x.stack); return { id: x.id, title: x.title || displayUrl(x) || t('newTab'), url: displayUrl(x), favicon: x.favicon, thumb: x.thumb || null, now: x === w.active, asleep: !!x.sleep, stack: s ? { name: s.name, color: s.color } : null }; };
  const sections = [];
  for (const win of [w, ...[...wins].filter((x) => x !== w && x.ses === w.ses)]) {
    for (const g of [null, ...win.groups.map((x) => x.id)]) {
      const list = win.tabs.filter((x) => x.group === g && liveWc(x));
      if (list.length) sections.push({ title: (win === w ? t('ovThis') : t('ovOther')) + (win.groups.length ? ' · ' + win.groupName(g) : ''), tabs: list.map(card) });
    }
  }
  w.focusChrome();
  w.ui('overview', { sections, closed: w.isPrivate ? [] : closedTabs.map((c, i) => ({ i, url: c.url, title: c.title })).reverse() });
}
ipcMain.on('ui:overviewOpen', (e) => { const w = W(e); if (w) openOverview(w); });
ipcMain.on('ui:goTab', (e, id) => { const tab = findTab(id, W(e)); if (tab) { tab.win.activate(tab); if (tab.win !== W(e)) { tab.win.base.show(); tab.win.base.focus(); } } });
ipcMain.on('ui:reopen', (e, i) => { const w = W(e); if (w && closedTabs[i]) reopenClosed(w, i); });
ipcMain.on('ui:stackToggle', (e, id) => { const w = W(e); if (w) toggleStack(w, id); });
ipcMain.on('ui:stackMenu', (e, id, x, y) => { const w = W(e); if (w) stackMenu(w, id, x, y); });
ipcMain.on('ui:stackAdd', (e, tabId, id) => { const w = W(e); const tab = w && w.tabs.find((x) => x.id === tabId); if (tab) addToStack(w, tab, id); });
ipcMain.on('ui:stackSet', (e, id, d) => {
  const w = W(e), s = w && stackById(w, id); if (!s || !d) return;
  if (typeof d.name === 'string') s.name = d.name.trim().slice(0, 40);
  if (tabGroups.COLORS.includes(d.color)) s.color = d.color;
  w.pushState();
});
ipcMain.on('ui:moveStack', (e, id, targetId) => { const w = W(e); if (!w) return; const vis = new Set(w.visible()); w.tabs = [...tabGroups.moveStack(w.visible(), id, targetId), ...w.tabs.filter((x) => !vis.has(x))]; w.pushState(); });
ipcMain.on('ui:adoptTab', (e, id, beforeId) => { const w = W(e), tab = w && findTab(id, w); if (tab) moveTabTo(tab, w, beforeId); });
ipcMain.on('ui:detachTab', (e, id) => { const w = W(e); const tab = w && w.tabs.find((x) => x.id === id); if (tab && w.tabs.length > 1) new Win({ isPrivate: w.isPrivate, adopt: tab }); });

// ---------------------------------------------------------------- sleeping tabs
// A background tab nobody used for a while gives its process back; opening it loads the page again, with its back list,
// scroll position and form fields. Tabs that are doing something, or where text was typed, stay.
const SLEEP_AFTER = 30 * 60 * 1000;
function maySleep(tab, now = Date.now(), after = SLEEP_AFTER) {
  const wc = liveWc(tab), w = tab.win;
  if (!wc || tab.sleep || w.active === tab || tab.pinned || now - tab.lastUsed < after) return false;
  const url = wc.getURL();
  if (!/^https?:/.test(url) || tab.errorFor || tab.loading || tab.dirty || tab.media || tab.audible || tab.popups || tab.closing || speak.isReading(tab) || tab.pwPending || (tab.asks && tab.asks.length)) return false;
  if (wc.isCurrentlyAudible() || wc.isBeingCaptured() || wc.isDevToolsOpened()) return false;
  return !permsFor(w.ses).allowed(originOf(url), ['notifications']);
}
function sleepTab(tab) {
  const wc = liveWc(tab), w = tab.win, old = tab.view;
  const z = { url: wc.getURL(), nav: navOf(tab, true), title: tab.title }, muted = wc.isAudioMuted();
  trReset(tab); shield.resetStats(tab.wcId);
  tab.view = w.makeView();
  wireTab(tab);   // from here on the old page's events no longer count (tab.wcId)
  if (muted) tab.view.webContents.setAudioMuted(true);
  tab.sleep = z; tab.startUrl = z.url; tab.loading = false;
  try { w.base.contentView.removeChildView(old); } catch {}
  wc.close();
  w.pushState();
}
setInterval(() => { if (settings.sleepTabs) for (const w of wins) for (const tab of [...w.tabs]) if (maySleep(tab)) sleepTab(tab); }, 60 * 1000);
// ---------------------------------------------------------------- page tools: reader, picture-in-picture, saving, read later
// tab.article: null | {on}  -  the page has an article; tab.video: a video that is playing (the picture-in-picture button)
const VIDEO_JS = (act) => `(() => { const v = [...document.querySelectorAll('video')].filter((x) => x.readyState > 1 && x.videoWidth > 0).map((x) => ({ x, r: x.getBoundingClientRect() }))
  .filter(({ x, r }) => r.width * r.height > 40000 || x === document.pictureInPictureElement).sort((a, b) => (a.x.paused - b.x.paused) || (b.r.width * b.r.height - a.r.width * a.r.height))[0];
  if (!v) return false; ${act ? "if (document.pictureInPictureElement) return document.exitPictureInPicture().then(() => 'off', () => false); v.x.disablePictureInPicture = false; return v.x.requestPictureInPicture().then(() => 'on', () => false);" : 'return true;'} })()`;
const framesOf = (wc) => { try { return wc.mainFrame.framesInSubtree.filter((f) => /^https?:/.test(f.url)).slice(0, 12); } catch { return []; } };
function wirePageTools(tab, wc) {
  const live = () => liveWc(tab) === wc;
  const lookForArticle = async () => {
    if (!live() || tab.sleep || (tab.article && tab.article.on) || !/^https?:/.test(wc.getURL()) || tab.errorFor) return;
    const url = wc.getURL(), can = await reader.canRead(wc);
    if (!live() || wc.getURL() !== url || (tab.article && tab.article.on)) return;
    if (!!tab.article !== can) { tab.article = can ? { on: false } : null; tab.win.pushState(); }
  };
  let timer = null;
  const later = (ms) => { clearTimeout(timer); timer = setTimeout(lookForArticle, ms); };
  wc.on('did-navigate', () => { tab.article = null; tab.video = false; speak.tabGone(tab); });
  wc.on('did-navigate-in-page', (_e, _u, isMain) => { if (isMain && !(tab.article && tab.article.on)) later(1200); else if (isMain) closeReader(tab); });
  wc.on('did-stop-loading', () => later(400));
  const lookForVideo = async () => {
    if (!live()) return;
    const found = (await Promise.all(framesOf(wc).map((f) => f.executeJavaScript(VIDEO_JS(false)).catch(() => false)))).includes(true);
    if (live() && !!tab.video !== found) { tab.video = found; tab.win.pushState(); }
  };
  wc.on('media-started-playing', () => setTimeout(lookForVideo, 700));
  wc.on('media-paused', () => setTimeout(lookForVideo, 700));
}
async function toggleReader(w) {
  const tab = w.active, wc = tab && liveWc(tab);
  if (!wc || !/^https?:/.test(wc.getURL())) return;
  if (tab.article && tab.article.on) return closeReader(tab);
  speak.tabGone(tab);
  const r = await reader.open(wc, settings.reader, t('rdMinutes')).catch((e) => { console.warn('[reader]', e.message); return null; });
  if (!r || !r.ok) { tab.article = null; w.pushState(); return tellPage(tab, t('rdNone'), t('rdNoneHint')); }
  tab.article = { on: true }; w.pushState(); wc.focus();
}
function closeReader(tab) {
  const wc = liveWc(tab);
  tab.article = { on: false }; tab.win.pushState(); speak.tabGone(tab);
  if (wc) return reader.close(wc).catch(() => {});
}
// an article is read from the reader, so that menus and adverts are not read; any other page from its main part
async function readAloud(w, text = null) {
  const tab = w.active; if (!tab || !liveWc(tab)) return false;
  if (!text && speak.isReading(tab)) { speak.stop(); return false; }
  if (!text && tab.article && !tab.article.on) await toggleReader(w);
  return speak.start(tab, { text });
}
ipcMain.on('ui:speak', (e) => { const w = W(e); if (w) readAloud(w); });
ipcMain.on('ui:speakAct', (e, what, arg) => { const w = W(e); if (w) speak.act(w, String(what), arg); });
async function togglePip(tab) {
  const wc = liveWc(tab); if (!wc) return false;
  for (const f of framesOf(wc)) { const r = await f.executeJavaScript(VIDEO_JS(true), true).catch(() => false); if (r) return r; }
  tellPage(tab, t('pipNone'), t('pipNoneHint'));
  return false;
}
// a short message over the page, with one button
function tellPage(tab, title, detail) { askTab(tab, { icon: 'globe', title, detail, buttons: [{ id: 'ok', label: t('bmDone'), primary: true }] }); }

const fileTitle = (tab, ext) => (String(tab.title || shield.hostOf(displayUrl(tab)) || 'Savanna').replace(/[\/\\:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 90) || 'Savanna') + ext;
// a file Savanna made from a page: goes where downloads go and is listed with them
async function keepFile(tab, ext, make) {
  const w = tab.win, name = fileTitle(tab, ext);
  let file = null;
  if (settings.downloadAsk) {
    file = (await dialog.showSaveDialog(w.base, { defaultPath: path.join(saveDir.get(w.ses, w.isPrivate, dlDir()), name) })).filePath;
    if (!file) return null;
    saveDir.chosen(w.ses, w.isPrivate, file);
  }
  try {
    const buf = await make();
    fs.mkdirSync(dlDir(), { recursive: true });
    if (!file) file = uniquePath(dlDir(), name);
    await fs.promises.writeFile(file, buf);
    const url = displayUrl(tab);
    const d = { id: ++dlSeq, name: path.basename(file), path: file, state: 'completed', received: buf.length, total: buf.length, url: '', host: shield.hostOf(url).replace(/^www\./, ''), started: Date.now(), priv: w.isPrivate };
    downloads.unshift(d); saveDownloads(); broadcastDownloads();
    if (!w.base.isDestroyed()) w.ui('dlPeek', d.id);
    return file;
  } catch (e) {
    console.warn('[save page]', e.message);
    tellPage(tab, t('saveFailed'), e.message === 'devtools' ? t('saveNoDevtools') : t('saveFailedHint'));
    return null;
  }
}
const savePdf = (tab) => keepFile(tab, '.pdf', () => liveWc(tab).printToPDF({ printBackground: !(tab.article && tab.article.on), pageSize: 'A4', margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }, generateDocumentOutline: true }));
const saveShot = (tab, full) => keepFile(tab, '.png', async () => (full ? (await capture.fullPage(liveWc(tab))).png : (await liveWc(tab).capturePage()).toPNG()));
function pageToolsMenu(w, tab) {
  const wc = liveWc(tab), url = displayUrl(tab), web = !!wc && /^https?:/.test(url);
  return [
    ...(web ? [{ label: t(tab.article && tab.article.on ? 'rdHide' : 'rdShow'), accelerator: 'F9', enabled: !!tab.article, click: () => toggleReader(w) }] : []),
    ...(web ? [{ label: t(speak.isReading(tab) ? 'spStop' : 'spRead'), click: () => readAloud(w) }] : []),
    ...(web ? [{ label: t('rlAdd'), accelerator: 'Ctrl+Shift+D', click: () => addToReading(tab) }] : []),
    { label: t('readingList') + (readingList.unread() ? ` (${readingList.unread()})` : ''), click: () => openPage(w, 'savanna://reading/') },
    ...(web && tab.video ? [{ label: t('pip'), click: () => togglePip(tab) }] : []),
    ...(wc ? [{ label: t('savePage'), submenu: [
      { label: t('savePdf'), click: () => savePdf(tab) },
      { label: t('saveFull'), enabled: web, click: () => saveShot(tab, true) },
      { label: t('saveVisible'), click: () => saveShot(tab, false) },
      { label: t('copyVisible'), click: async () => clipboard.writeImage(await wc.capturePage()) },
    ] }] : []),
    { type: 'separator' },
  ];
}
function addToReading(tab, url = displayUrl(tab), title = tab.title) {
  if (readingList.add(url, title)) tab.win.ui('toast', t('rlAdded'));
}
readingList.onChange(() => broadcastPages('reading-changed'));
ipcMain.on('ui:profilesMenu', (e, x, y) => { const w = W(e); if (w) showMenu(w, profilesMenu(w), x, y); });
ipcMain.on('ui:reader', (e) => { const w = W(e); if (w) toggleReader(w); });
ipcMain.on('ui:pip', (e) => { const w = W(e); if (w && w.active) togglePip(w.active); });
ipcMain.on('ui:readerLook', (e, look) => {
  const w = W(e); if (!w) return;
  setSettings({ reader: reader.clean(Object.assign({}, settings.reader, look)) });
  for (const x of wins) for (const tab of x.tabs) if (tab.article && tab.article.on && liveWc(tab)) reader.restyle(liveWc(tab), settings.reader).catch(() => {});
});
ipcMain.on('ui:readerLookOpen', (e) => { const w = W(e); if (w) { w.focusChrome(); w.ui('readerLook', reader.clean(settings.reader)); } });

ipcMain.on('page:dirty', (e) => { const tab = tabOf(e.sender); if (tab) tab.dirty = true; });

function openPage(w, url) {
  const existing = w.visible().find((x) => displayUrl(x).startsWith(url));
  if (existing) return w.activate(existing);
  const a = w.active;
  if (a && a.view.webContents.getURL().startsWith(NEWTAB)) a.view.webContents.loadURL(url);
  else w.addTab(url);
}

// ☆ / Ctrl+D (Safari, Chrome): the page is bookmarked into Favorites right away, then a popover lets you rename it,
// pick its folder or remove it again. On a page that is already bookmarked the same popover edits it.
function bookmarkFolders() {
  const out = [];
  const walk = (n, depth, title) => { out.push({ id: n.id, title, depth }); for (const c of n.children) if (c.type === 'folder') walk(c, depth + 1, c.title || '…'); };
  const d = bookmarks.get();
  walk(d.bar, 0, t('bmBar')); walk(d.other, 0, t('bmOther'));
  return out;
}
function bookmarkPopover(w) {
  const tab = w.active;
  if (!tab) return;
  const url = displayUrl(tab);
  if (!/^https?:/.test(url)) return;
  let b = bookmarks.findByUrl(url), added = false;
  if (!b) { b = bookmarks.add({ parentId: 'bar', title: tab.title || url, url }); added = true; }
  const [n, parent] = bookmarks.find(b.id);
  w.focusChrome();
  w.ui('bmPop', { id: n.id, title: n.title, url: n.url, parentId: parent ? parent.id : 'bar', folders: bookmarkFolders(), added });
}

// ---------------------------------------------------------------- menus from the toolbar
function bookmarkMenuItems(w, nodes) {
  return nodes.map((n) => n.type === 'folder'
    ? { label: n.title || '…', bm: n.id, submenu: n.children.length ? bookmarkMenuItems(w, n.children) : [{ label: t('bmEmpty'), enabled: false }] }
    : { label: (n.title || n.url).slice(0, 70), click: () => AWC(w) && AWC(w).loadURL(n.url), bm: n.id });
}

const nameCallbacks = new Map();
let nameSeq = 0;
// Safari's tab group menu (sidebar button): switch group, new group (empty / from these tabs), rename, delete, history
function groupMenu(w, x, y) {
  const count = (id) => w.tabs.filter((z) => z.group === id).length;
  const n = w.visible().length;
  const ask = (title, ok, value, done) => w.askName({ title, ok, value, done });
  const tpl = [
    { label: `${t('tgDefault')}  (${count(null)})`, type: 'checkbox', checked: w.group === null, click: () => w.switchGroup(null) },
    ...w.groups.map((g) => ({ label: `${g.name}  (${count(g.id)})`, type: 'checkbox', checked: w.group === g.id, click: () => w.switchGroup(g.id) })),
    { type: 'separator' },
    { label: t('tgNew'), click: () => ask(t('tgNameTitle'), t('tgCreate'), t('tgDefaultName', w.groups.length + 1), (name) => { if (name != null) w.newGroup(name, false); }) },
    { label: t('tgNewFrom', n), enabled: n > 0, click: () => ask(t('tgNameTitle'), t('tgCreate'), t('tgDefaultName', w.groups.length + 1), (name) => { if (name != null) w.newGroup(name, true); }) },
    ...(w.group ? [
      { type: 'separator' },
      { label: t('tgRename'), click: () => ask(t('tgNameTitle'), t('tgSave'), w.groupName(w.group), (name) => { if (name != null) w.renameGroup(w.group, name); }) },
      { label: t('tgDelete'), click: () => w.deleteGroup(w.group) },
    ] : []),
    { type: 'separator' },
    { label: t('history'), accelerator: 'Ctrl+H', click: () => openPage(w, 'savanna://history/') },
    { label: t('manageBookmarks'), accelerator: 'Ctrl+Shift+O', click: () => openPage(w, 'savanna://bookmarks/') },
  ];
  showMenu(w, tpl, x, y);
}

// ---------------------------------------------------------------- profiles, sites as apps, default browser, processes
const launched = [];   // UI tests look here instead of starting more browsers
function launch(args) {
  if (process.env.SAVANNA_TEST_DRIVER) { launched.push(args); return; }
  const env = Object.assign({}, process.env);
  for (const k of ['CHROME_DESKTOP', 'ELECTRON_RUN_AS_NODE', 'XDG_ACTIVATION_TOKEN', 'DESKTOP_STARTUP_ID']) delete env[k];
  const own = process.argv.slice(1).filter((a) => /^--(ozone|enable-features|disable-features|no-sandbox)/.test(a));
  require('child_process').spawn(process.execPath, [...own, ...args], { detached: true, stdio: 'ignore', env, cwd: app.getPath('home') }).unref();
}
const openProfile = (id, urls = []) => { if (id === (INST.kind === 'profile' ? INST.id : '') && INST.kind !== 'app') { new Win({ urls }); return; } launch([...(id ? [`--savanna-profile=${id}`] : []), ...(urls.length ? urls : ['--new-window'])]); };
const dataHome = () => process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share');
const profileList = () => ({ me: INST.kind === 'profile' ? INST.id : '', colors: instances.COLORS, list: instances.profiles(INST.root).map((p) => Object.assign(p, { running: !!instances.running(instances.dirOf(INST.root, 'profile', p.id)) })) });
function profilesMenu(w) {
  const { me, list } = profileList();
  return [
    { label: t('prDefault'), type: 'checkbox', checked: !me && INST.kind === 'main', click: () => openProfile('') },
    ...list.map((p) => ({ label: p.name, color: p.color, type: 'checkbox', checked: p.id === me, click: () => openProfile(p.id) })),
    { type: 'separator' },
    { label: t('prNew'), click: () => w.askName({ title: t('prNewTitle'), ok: t('tgCreate'), value: '', done: (name) => { const p = instances.addProfile(INST.root, name); if (p) { openProfile(p.id); broadcastPages('settings-changed'); } } }) },
    { label: t('prManage'), click: () => openPage(w, 'savanna://settings/#profiles') },
  ];
}
// folder of a profile or an app: to the trash, never deleted for good; its keyring entries go as well
async function dropInstance(kind, id) {
  const dir = instances.dirOf(INST.root, kind, id);
  if (instances.running(dir)) throw new Error('running');
  if (kind === 'app') instances.dropApp(INST.root, dataHome(), id); else instances.dropProfile(INST.root, id);
  await keyring.wipe(kind[0] + id);
  if (fs.existsSync(dir)) { if (process.env.SAVANNA_TEST_DRIVER) fs.renameSync(dir, dir + '.trash'); else await shell.trashItem(dir); }
}

const ICONS_JS = `(async () => { const out = [];
  for (const l of document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]')) out.push({ url: l.href, size: Math.max(0, ...(l.getAttribute('sizes') || '').split(/\\s+/).map((s) => parseInt(s) || 0)) || (/apple/.test(l.rel) ? 180 : 16) });
  const m = document.querySelector('link[rel="manifest"]');
  let name = ''; if (m) try { const j = await (await fetch(m.href, { credentials: 'include' })).json(); name = j.short_name || j.name || ''; for (const i of j.icons || []) if (!/monochrome/.test(i.purpose || '')) out.push({ url: new URL(i.src, m.href).href, size: Math.max(0, ...String(i.sizes || '').split(/\\s+/).map((s) => parseInt(s) || 0)) }); } catch {}
  return { name: String(name).slice(0, 60), icons: out.slice(0, 40) }; })()`;
// the sharpest icon the site offers, as a 256 px PNG; null: the Savanna icon is used
async function siteIcon(tab) {
  const wc = liveWc(tab), { nativeImage } = require('electron');
  const info = await Promise.race([wc.executeJavaScript(ICONS_JS).catch(() => null), new Promise((r) => setTimeout(r, 5000, null))]) || { name: '', icons: [] };
  const good = info.icons.filter((i) => i && /^https?:/.test(i.url) && !/\.svg(\?|$)/i.test(i.url)).sort((a, b) => Math.min(b.size, 512) - Math.min(a.size, 512)).slice(0, 5);
  for (const i of good) {
    try {
      const r = await tab.win.ses.fetch(i.url, { signal: AbortSignal.timeout(6000) }), buf = Buffer.from(await r.arrayBuffer());
      const im = r.ok && buf.length < 4e6 ? nativeImage.createFromBuffer(buf) : null;
      if (im && !im.isEmpty() && im.getSize().width >= 48) return { name: info.name, png: im.resize({ width: 256, height: 256, quality: 'best' }).toPNG() };
    } catch {}
  }
  const f = tab.favicon ? nativeImage.createFromDataURL(tab.favicon) : null;
  return { name: info.name, png: f && !f.isEmpty() && f.getSize().width >= 32 ? f.resize({ width: 256, height: 256, quality: 'best' }).toPNG() : null };
}
async function installSite(w, tab) {
  const url = displayUrl(tab), { name, png } = await siteIcon(tab);
  if (w.base.isDestroyed()) return;
  w.askName({ title: t('apTitle'), ok: t('apAdd'), value: name || String(tab.title || shield.hostOf(url)).split(/ [-–|·] /)[0].slice(0, 40), done: (label) => {
    const cmd = app.isPackaged && fs.existsSync('/usr/bin/linux-savanna-browser') ? '/usr/bin/linux-savanna-browser' : process.execPath;
    const o = instances.addApp(INST.root, dataHome(), { name: label, url, png }, [cmd]);
    if (o) { w.ui('toast', t('apAdded', o.name)); launch([`--savanna-app=${o.id}`]); broadcastPages('settings-changed'); }
  } });
}

const DESKTOP = 'linux-savanna-browser.desktop';
const xdg = (...args) => new Promise((done) => require('child_process').execFile(process.env.SAVANNA_TEST_XDG || 'xdg-settings', args, { timeout: 8000 }, (e, out) => done(e ? null : String(out).trim())));
page('default:get', async () => { const v = await xdg('get', 'default-web-browser'); return { known: v !== null, on: v === DESKTOP }; });
page('default:set', async () => { await xdg('set', 'default-web-browser', DESKTOP); return { known: true, on: (await xdg('get', 'default-web-browser')) === DESKTOP }; });
page('profiles:list', () => profileList());
page('profiles:add', (_e, name, color) => { const p = instances.addProfile(INST.root, name, color); if (p) openProfile(p.id); return profileList(); });
page('profiles:update', (_e, id, o) => { instances.updateProfile(INST.root, String(id), o || {}); return profileList(); });
page('profiles:open', (_e, id) => openProfile(String(id || '')));
page('profiles:remove', async (_e, id) => { await dropInstance('profile', String(id)); return profileList(); });
page('apps:list', () => instances.apps(INST.root));
page('apps:open', (_e, id) => { if (instances.apps(INST.root).some((x) => x.id === id)) launch([`--savanna-app=${id}`]); });
page('apps:remove', async (_e, id) => { await dropInstance('app', String(id)); return instances.apps(INST.root); });

// Shift+Esc: what each tab costs. PSS (shared memory divided fairly) where the kernel lets us read it.
function memOf(pid, fallbackKb) {
  try { const m = /^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')); if (m) return m[1] * 1024; } catch {}
  return fallbackKb * 1024;
}
function tasks() {
  const tabs = new Map();
  for (const w of wins) for (const tab of w.tabs) { const wc = liveWc(tab); if (wc && !tab.sleep) { const p = wc.getOSProcessId(); if (!tabs.has(p)) tabs.set(p, []); tabs.get(p).push(tab); } }
  const ui = new Set([...wins].flatMap((w) => [w.chrome, w.status]).filter((v) => v && !v.webContents.isDestroyed()).map((v) => v.webContents.getOSProcessId()));
  const rows = app.getAppMetrics().map((m) => {
    const own = tabs.get(m.pid) || [];
    const kind = own.length ? 'tab' : m.type === 'Browser' ? 'main' : ui.has(m.pid) ? 'ui' : m.type === 'GPU' ? 'gpu' : m.type === 'Tab' ? 'frame' : 'service';
    return { pid: m.pid, kind, name: own.length ? '' : m.name || m.serviceName || '', tabs: own.map((x) => ({ id: x.id, title: x.title || displayUrl(x) || t('newTab'), favicon: x.favicon, front: x.win.active === x, web: /^https?:/.test(displayUrl(x)) })), cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10, mem: memOf(m.pid, m.memory.workingSetSize) };
  });
  return { rows: rows.sort((a, b) => b.mem - a.mem), asleep: [...wins].reduce((n, w) => n + w.tabs.filter((x) => x.sleep).length, 0) };
}
page('speech:list', () => ({ voices: speech.installed(), engine: speech.ENGINE.size }));
page('speech:get', async (_e, id) => { const v = speech.voice(String(id)); if (v) await speech.install(v); return speech.installed(); });
page('speech:remove', (_e, id) => { if (speak.current && speak.current.voice.id === id) speak.stop(); speech.removeVoice(String(id)); return speech.installed(); });
page('ext:list', () => extensions.describe());
page('ext:store', (_e, link) => extensions.fromStore(link));
page('ext:pick', async (e, kind) => {
  const w = winOf(e.sender), folder = kind === 'folder';
  const f = process.env.SAVANNA_TEST_EXT || (await dialog.showOpenDialog(w ? w.base : undefined, folder ? { properties: ['openDirectory'] } : { properties: ['openFile'], filters: [{ name: 'Chrome', extensions: ['crx', 'zip'] }] })).filePaths?.[0];
  return f ? (folder ? extensions.fromFolder(f) : extensions.fromFile(f)) : null;
});
page('ext:accept', (_e, token) => extensions.accept(String(token)));
page('ext:cancel', (_e, token) => extensions.cancel(String(token)));
page('ext:enable', (_e, id, on) => extensions.setEnabled(String(id), !!on));
page('ext:pin', (_e, id, on) => extensions.setPinned(String(id), !!on));
page('ext:remove', (_e, id) => extensions.remove(String(id)));
page('ext:options', (_e, id) => extensions.openOptions(String(id)));
page('ext:update', () => extensions.checkUpdates());
ipcMain.on('ui:extPress', (e, id, x, y) => { const w = W(e); if (w) extensions.press(String(id), w, { x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0) }); });
ipcMain.on('ui:extMenu', (e, id, x, y) => {
  const w = W(e), r = extensions.data.find((z) => z.id === id); if (!w || !r) return;
  const d = extensions.describe().find((z) => z.id === id);
  showMenu(w, [{ label: d.name, enabled: false }, { type: 'separator' }, ...(d.options ? [{ label: t('exOptions'), click: () => extensions.openOptions(id) }] : []),
    { label: t(r.pinned ? 'exHide' : 'exShow'), click: () => extensions.setPinned(id, !r.pinned) }, { label: t('exManage'), click: () => openPage(w, 'savanna://extensions/') }], x, y, { align: 'right' });
});
ipcMain.on('ui:extAll', (e, x, y) => {
  const w = W(e); if (!w) return;
  showMenu(w, [...extensions.buttons(w).map((b) => ({ label: b.name, enabled: b.on, click: () => extensions.press(b.id, w, { x, y }) })), { type: 'separator' }, { label: t('exManage'), click: () => openPage(w, 'savanna://extensions/') }], x, y, { align: 'right' });
});
page('tasks:list', () => tasks());
page('tasks:go', (_e, id) => { const tab = findTab(id); if (tab) { tab.win.activate(tab); tab.win.base.focus(); } });
page('tasks:close', (_e, id) => { const tab = findTab(id); if (tab) userClose(tab); });
page('tasks:sleep', (_e, id) => { const tab = findTab(id); if (!tab || tab.win.active === tab || !maySleep(tab, Infinity, 0)) return false; sleepTab(tab); return true; });

function appMenu(w, x, y) {
  const tab = w.active, wc = tab && tab.view.webContents;
  showMenu(w, [
    { label: t('apHome'), click: () => tab && wc.loadURL(INST.url) },
    { label: t('apInBrowser'), enabled: !!tab, click: () => launch([displayUrl(tab)]) },
    { label: t('copyLink'), enabled: !!tab, click: () => clipboard.writeText(displayUrl(tab)) },
    { type: 'separator' },
    { label: t('zoomOut'), accelerator: 'Ctrl+-', enabled: !!tab, click: () => zoom(tab, -1) },
    { label: t('zoomReset'), accelerator: 'Ctrl+0', enabled: !!tab, click: () => zoom(tab, 0) },
    { label: t('zoomIn'), accelerator: 'Ctrl+=', enabled: !!tab, click: () => zoom(tab, 1) },
    { label: t('find'), accelerator: 'Ctrl+F', click: () => w.ui('find') },
    { label: t('print'), accelerator: 'Ctrl+P', enabled: !!tab, click: () => wc.print() },
    { type: 'separator' },
    { label: t('settings'), accelerator: 'Ctrl+,', click: () => openPage(w, 'savanna://settings/') },
    { label: t('quit'), accelerator: 'Ctrl+Q', click: quitApp },
  ], x, y, { align: 'right' });
}

function mainMenu(w, x, y) {
  if (INST.kind === 'app') return appMenu(w, x, y);
  const tab = w.active, wc = tab && tab.view.webContents;
  const tpl = [
    ...(update.latest ? [{ label: t('updateTo', update.latest.version), click: () => openPage(w, 'savanna://settings/#updates') }, { type: 'separator' }] : []),
    { label: t('newTab'), accelerator: 'Ctrl+T', click: () => w.addTab(NEWTAB) },
    { label: t('newWindow'), accelerator: 'Ctrl+N', click: () => new Win() },
    { label: t('newPrivateWindow'), accelerator: 'Ctrl+Shift+N', click: () => new Win({ isPrivate: true }) },
    { label: t('reopenTab'), accelerator: 'Ctrl+Shift+T', enabled: closedTabs.length > 0, click: () => reopenClosed(w) },
    { label: t('overview'), accelerator: 'Ctrl+Shift+A', click: () => openOverview(w) },
    { type: 'separator' },
    { label: t('history'), accelerator: 'Ctrl+H', click: () => openPage(w, 'savanna://history/') },
    { label: t('bookmarks'), submenu: [
      { label: t('addBookmark'), accelerator: 'Ctrl+D', click: () => bookmarkPopover(w) },
      { label: t('showBookmarksBar'), type: 'checkbox', checked: settings.bookmarksBar, accelerator: 'Ctrl+Shift+B', click: () => setSettings({ bookmarksBar: !settings.bookmarksBar }) },
      { label: t('manageBookmarks'), accelerator: 'Ctrl+Shift+O', click: () => openPage(w, 'savanna://bookmarks/') },
      { label: t('importBookmarks'), click: () => openPage(w, 'savanna://bookmarks/#import') },
      { type: 'separator' },
      { label: t('bmBar'), submenu: bookmarks.get().bar.children.length ? bookmarkMenuItems(w, bookmarks.get().bar.children) : [{ label: t('bmEmpty'), enabled: false }] },
      ...(bookmarks.get().other.children.length ? [{ label: t('bmOther'), submenu: bookmarkMenuItems(w, bookmarks.get().other.children) }] : []),
    ] },
    { label: t('passwords'), click: () => openPage(w, 'savanna://passwords/') },
    { label: t('cardsMenu'), click: () => openPage(w, 'savanna://cards/') },
    { label: t('bkMenu'), click: () => openPage(w, 'savanna://backup/') },
    { label: t('iphoneMenu'), click: () => openPage(w, 'savanna://iphone/') },
    { label: t('downloads'), accelerator: 'Ctrl+J', click: () => openPage(w, 'savanna://downloads/') },
    ...(tab ? [{ type: 'separator' }, ...pageToolsMenu(w, tab)] : [{ type: 'separator' }]),
    { label: `${t('zoomOut')}`, accelerator: 'Ctrl+-', enabled: !!tab, click: () => zoom(tab, -1) },
    { label: `${t('zoomReset')} (${wc ? Math.round(wc.getZoomFactor() * 100) : 100}%)`, accelerator: 'Ctrl+0', enabled: !!tab, click: () => zoom(tab, 0) },
    { label: `${t('zoomIn')}`, accelerator: 'Ctrl+=', enabled: !!tab, click: () => zoom(tab, 1) },
    { label: t('find'), accelerator: 'Ctrl+F', click: () => w.ui('find') },
    ...(tab && /^https?:/.test(wc.getURL()) ? [{ label: t('sendIphone'), click: () => sendToPhone(w) }] : []),
    ...(tab && /^https?:/.test(wc.getURL()) ? [tab.tr && (tab.tr.state === 'done' || tab.tr.state === 'working')
      ? { label: t('trShowOriginal'), click: () => trOriginal(tab) }
      : { label: t('trPage'), click: () => trFromMenu(w, tab) }] : []),
    ...(tab && /^https?:/.test(wc.getURL()) ? [{ label: t('darkThisSite'), type: 'checkbox', checked: darkFor(shield.site(shield.hostOf(wc.getURL()))), click: () => toggleDarkForSite(w) }] : []),
    ...(tab && /^https?:/.test(wc.getURL()) ? [
      { label: t('hideItems'), click: () => startPick(tab) },
      ...(hiddenCount(wc.getURL()) ? [{ label: t('showHidden', hiddenCount(wc.getURL())), click: () => clearHidden(tab) }] : []),
    ] : []),
    { label: t('print'), accelerator: 'Ctrl+P', enabled: !!tab, click: () => wc.print() },
    { label: t('fullscreen'), accelerator: 'F11', click: () => w.base.setFullScreen(!w.base.isFullScreen()) },
    ...(tab && !w.isPrivate && /^https?:/.test(displayUrl(tab)) ? [{ label: t('apMenu'), click: () => installSite(w, tab) }] : []),
    { type: 'separator' },
    { label: t('prMenu'), submenu: profilesMenu(w) },
    ...(w.isPrivate ? [] : [{ label: t('exTitle'), click: () => openPage(w, 'savanna://extensions/') }]),
    { label: t('tkTitle'), accelerator: 'Shift+Esc', click: () => openPage(w, 'savanna://tasks/') },
    { label: t('settings'), accelerator: 'Ctrl+,', click: () => openPage(w, 'savanna://settings/') },
    { label: t('devtools'), accelerator: 'F12', enabled: !!tab, click: () => wc.toggleDevTools() },
    { label: t('about'), click: () => openPage(w, 'savanna://settings/#about') },
    { type: 'separator' },
    { label: t('quit'), accelerator: 'Ctrl+Q', click: quitApp },
  ];
  showMenu(w, tpl, x, y, { align: 'right' });
}

// ---------------------------------------------------------------- send to iPhone: a QR code of the page address
// (the iPhone camera opens it in Safari; nothing is sent anywhere)
function sendToPhone(w) {
  const tab = w.active; const url = tab ? displayUrl(tab) : '';
  if (!/^https?:/.test(url)) return;
  const svg = require('./qr').svg(url);
  w.focusChrome();
  w.ui('qrPop', { url, title: tab.title || '', img: svg ? 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') : null });
}
ipcMain.on('ui:copyText', (_e, text) => { if (typeof text === 'string' && text.length < 50000) clipboard.writeText(text); });

// ---------------------------------------------------------------- translator
// tab.tr: { lang (detected page language), state: '' | 'working' | 'done' | 'original' | 'error', from, to, done, total, error, dl }
// The page reports its language (page:trLang); main offers the address-bar icon, translates the page's snippets
// (page:trRun) and keeps the popover informed. tab.trKeep carries "keep translating" to the next pages of the tab.
const trSite = (tab) => shield.site(shield.hostOf(liveWc(tab) ? liveWc(tab).getURL() : ''));
function trReset(tab) {
  tab.tr = { lang: '', state: '' };
  pushTr(tab);
}
function pushTr(tab) {
  const w = tab.win;
  if (w && w.active === tab) { w.pushState(); if (w.trPopOpen) w.ui('trPopState', trPopState(tab)); }
}
// what the address-bar icon shows: null (hidden), 'offer', 'working', 'done'
function trBadge(tab) {
  const tr = tab.tr;
  if (!tr) return null;
  if (tr.state === 'working' || tr.state === 'done' || tr.state === 'error') return tr.state;
  if (tr.offer) return 'offer';
  return null;
}
ipcMain.on('page:trLang', async (e, d) => {
  const tab = tabOf(e.sender);
  if (!tab || e.senderFrame !== e.sender.mainFrame || !d) return;
  const lang = translator.detect(d.sample) || translator.baseLang(d.lang);
  if (!tab.tr) tab.tr = { lang: '', state: '' };
  if (tab.tr.state === 'working' || tab.tr.state === 'done') return;
  tab.tr.lang = lang;
  const to = translator.targetLang();
  const site = trSite(tab);
  const never = settings.translateNever.includes(site);
  const ok = !!lang && lang !== to && !d.optOut && await translator.supports(lang, to);
  tab.tr.offer = ok && settings.translateOffer && !never;
  if (ok && !never && (settings.translateAlways.includes(lang) || (tab.trKeep && tab.trKeep.from === lang))) translatePage(tab, lang, to);
  pushTr(tab);
});
function translatePage(tab, from, to) {
  const wc = liveWc(tab); if (!wc) return;
  tab.tr = Object.assign(tab.tr || {}, { state: 'working', from, to, done: 0, total: 0, error: '', dl: null });
  tab.trKeep = { from, to };
  try { wc.mainFrame.send('savanna:trPage'); } catch {}
  pushTr(tab);
}
function trOriginal(tab) {
  const wc = liveWc(tab); if (!wc) return;
  tab.trKeep = null;
  try { wc.mainFrame.send('savanna:trOriginal'); } catch {}
  if (tab.tr) tab.tr.state = 'original';
  pushTr(tab);
}
// ⋯ → Translate page: right away when the language is known, otherwise the popover asks for it
function trFromMenu(w, tab) {
  const tr = tab.tr || {};
  const to = translator.targetLang();
  if (tr.lang && tr.lang !== to) return translatePage(tab, tr.lang, to);
  openTrPop(w);
}
let trDlPush = 0;
ipcMain.handle('page:trRun', async (e, texts) => {
  const tab = tabOf(e.sender);
  if (!tab || e.senderFrame !== e.sender.mainFrame || !tab.tr || !tab.tr.to || !Array.isArray(texts)) throw new Error('not translating');
  if (!['working', 'done'].includes(tab.tr.state)) throw new Error('not translating');
  const list = texts.slice(0, 200).map((x) => String(x).slice(0, 20000));
  return translator.translate(list, { from: tab.tr.from, to: tab.tr.to, html: true, onProgress: (p) => {
    tab.tr.dl = p;
    if (Date.now() - trDlPush > 250 || p.got >= p.total) { trDlPush = Date.now(); pushTr(tab); }
  } }).finally(() => { if (tab.tr && tab.tr.dl) { tab.tr.dl = null; pushTr(tab); } });
});
ipcMain.on('page:trState', (e, d) => {
  const tab = tabOf(e.sender);
  if (!tab || e.senderFrame !== e.sender.mainFrame || !tab.tr || !d) return;
  if (d.state === 'working') { if (tab.tr.state !== 'working' && tab.tr.state !== 'done') return; Object.assign(tab.tr, { done: d.done | 0, total: d.total | 0 }); if (tab.tr.state === 'done') return; }
  else if (d.state === 'done') Object.assign(tab.tr, { state: 'done', done: d.done | 0, total: d.total | 0 });
  else if (d.state === 'error') Object.assign(tab.tr, { state: 'error', error: trError(String(d.error || '')) });
  else if (d.state === 'original') tab.tr.state = 'original';
  pushTr(tab);
});
function trError(msg) {
  console.warn('[translate]', msg);
  if (/no DeepL key|wrong key|no LibreTranslate/.test(msg)) return t('trErrKey');
  if (/unsupported pair/.test(msg)) return t('trErrPair');
  const http = /HTTP (\d{3})/.exec(msg);
  if (http) return t('trErrServer', http[1]);
  if (/registry|download|fetch|net::|ENOTFOUND|network/i.test(msg)) return t('trErrNet');
  return t('trErrOther', msg.slice(0, 120));
}
function trEngineNote() {
  const e = translator.engine();
  return { engine: e, online: e !== 'local', note: t('trEngine_' + e) };
}
function trPopState(tab) {
  const tr = tab.tr || {};
  return { lang: tr.lang || '', from: tr.from || tr.lang || '', to: tr.to || translator.targetLang(), state: tr.state || '', done: tr.done || 0, total: tr.total || 0,
    error: tr.error || '', dl: tr.dl || null, always: !!tr.lang && settings.translateAlways.includes(tr.lang),
    never: settings.translateNever.includes(trSite(tab)), site: trSite(tab), ...trEngineNote() };
}
async function openTrPop(w) {
  const tab = w.active;
  if (!tab || !/^https?:/.test(displayUrl(tab))) return;
  const langs = await translator.languages();
  w.trPopOpen = true;
  w.focusChrome();
  w.ui('trPop', Object.assign(trPopState(tab), { langs, names: Object.fromEntries(langs.map((l) => [l.code, l.name])) }));
}
ipcMain.on('ui:trPopOpen', (e) => { const w = W(e); if (w) openTrPop(w); });
ipcMain.on('ui:trPopClosed', (e) => { const w = W(e); if (w) { w.trPopOpen = false; if (AWC(w)) AWC(w).focus(); } });
ipcMain.on('ui:trPopAction', (e, what, a, b) => {
  const w = W(e); const tab = w && w.active; if (!tab) return;
  if (what === 'translate' && /^[a-z]{2,3}$/.test(a) && /^[a-z]{2,3}$/.test(b)) { if (!tab.tr) tab.tr = { lang: a, state: '' }; translatePage(tab, a, b); }
  else if (what === 'original') trOriginal(tab);
  else if (what === 'always' && tab.tr && tab.tr.lang) {
    const set = new Set(settings.translateAlways); if (a) set.add(tab.tr.lang); else set.delete(tab.tr.lang);
    setSettings({ translateAlways: [...set] });
    if (a && tab.tr.state !== 'working' && tab.tr.state !== 'done') translatePage(tab, tab.tr.lang, translator.targetLang());
  } else if (what === 'never') {
    const site = trSite(tab); if (!site) return;
    const set = new Set(settings.translateNever); if (a) set.add(site); else set.delete(site);
    setSettings({ translateNever: [...set] });
    if (tab.tr) tab.tr.offer = !a && tab.tr.lang && tab.tr.lang !== translator.targetLang() && settings.translateOffer;
    if (a && tab.tr && (tab.tr.state === 'working' || tab.tr.state === 'done')) trOriginal(tab);
  }
  pushTr(tab);
});

// selected text: the result in a popover next to the selection, with Copy and Replace on the page
let trSelSeq = 0;
async function translateSelection(w, tab, text, p) {
  text = String(text || '').trim().slice(0, 5000);
  if (!text) return;
  const seq = ++trSelSeq;
  const to = translator.targetLang();
  let from = translator.detect(text) || (tab.tr && tab.tr.lang) || '';
  const langs = await translator.languages();
  w.trSel = { seq, text, frame: p.frame || null, wc: liveWc(tab) };
  w.focusChrome();
  w.ui('trSel', { seq, x: Math.round(p.x), y: Math.round(p.y + (w.htmlFs ? 0 : w.chromeH)), src: text, from, to, langs,
    names: Object.fromEntries(langs.map((l) => [l.code, l.name])), ...trEngineNote() });
  runSelection(w, seq, from || 'en', from === to ? (to === 'en' ? 'pl' : 'en') : to);
}
async function runSelection(w, seq, from, to) {
  const req = w.trSel;
  if (!req || req.seq !== seq) return;
  w.ui('trSelBusy', { seq, from, to });
  try {
    const [out] = await translator.translate([req.text], { from, to, onProgress: (p) => { if (w.trSel && w.trSel.seq === seq) w.ui('trSelProg', { seq, ...p }); } });
    if (w.trSel && w.trSel.seq === seq) { req.result = out; w.ui('trSelDone', { seq, text: out, from, to }); }
  } catch (err) {
    if (w.trSel && w.trSel.seq === seq) w.ui('trSelDone', { seq, error: trError(String(err && err.message || err)), from, to });
  }
}
ipcMain.on('ui:trSelAgain', (e, seq, from, to) => {
  const w = W(e);
  if (w && /^[a-z]{2,3}$/.test(from) && /^[a-z]{2,3}$/.test(to)) runSelection(w, seq, from, to);
});
ipcMain.on('ui:trSelReplace', (e, seq) => {
  const w = W(e); const req = w && w.trSel;
  if (!req || req.seq !== seq || typeof req.result !== 'string') return;
  const target = req.frame && !req.frame.isDestroyed?.() ? req.frame : req.wc && !req.wc.isDestroyed() ? req.wc.mainFrame : null;
  try { if (target) target.send('savanna:trReplace', req.result); } catch {}
});
ipcMain.on('ui:trSelClosed', (e) => { const w = W(e); if (w) { w.trSel = null; if (AWC(w)) AWC(w).focus(); } });

// settings page: models on disk and the online keys
page('translate:info', async () => ({ models: translator.installedModels(), langs: await translator.languages(),
  deeplKey: !!(await keyring.getKey('deepl-key').catch(() => null)), libreKey: !!(await keyring.getKey('libre-key').catch(() => null)) }));
page('translate:removeModel', (_e, pair) => { translator.removeModel(String(pair)); return translator.installedModels(); });
page('translate:setKey', async (_e, which, key) => {
  if (!['deepl-key', 'libre-key'].includes(which)) throw new Error('bad key');
  key = String(key || '').trim();
  if (key) await keyring.storeKey(which, key); else await keyring.deleteKey(which).catch(() => {});
  return true;
});

// ---------------------------------------------------------------- hide items on a page (Distraction Control)
const hiddenCount = (url) => (hiddenItems[shield.hostOf(url)] || []).length;
function startPick(tab) {
  const wc = liveWc(tab); if (!wc) return;
  tab.picking = true; tab.pickCount = 0;
  try { wc.mainFrame.send('savanna:pick', true); } catch {}
  tab.win.ui('picker', { count: 0 });
  wc.focus();
}
function stopPick(tab) {
  if (!tab || !tab.picking) return;
  tab.picking = false;
  const wc = liveWc(tab);
  try { if (wc) wc.mainFrame.send('savanna:pick', false); } catch {}
  tab.win.ui('picker', null);
}
function clearHidden(tab) {
  const wc = liveWc(tab); if (!wc) return;
  delete hiddenItems[shield.hostOf(wc.getURL())];
  saveHidden();
  wc.reload();
}
ipcMain.on('page:hideAdd', (e, sel) => {
  const tab = tabOf(e.sender);
  if (!tab || !tab.picking || e.senderFrame.parent || typeof sel !== 'string' || !sel || sel.length > 600 || /[{}]/.test(sel)) return;
  const host = shield.hostOf(e.senderFrame.url);
  if (!host) return;
  if (!tab.win.isPrivate) {
    const list = hiddenItems[host] || (hiddenItems[host] = []);
    if (!list.includes(sel)) { list.push(sel); if (list.length > 60) list.shift(); saveHidden(); }
  }
  tab.pickCount = (tab.pickCount || 0) + 1;
  if (tab.win.active === tab) tab.win.ui('picker', { count: tab.pickCount });
});
ipcMain.on('page:pickEnd', (e) => { const tab = tabOf(e.sender); if (tab && tab.picking) { tab.picking = false; tab.win.ui('picker', null); } });
ipcMain.on('ui:pickStop', (e) => { const w = W(e); if (w && w.active) stopPick(w.active); if (AWC(w)) AWC(w).focus(); });

// ---------------------------------------------------------------- updates
const update = { checking: false, installing: false, progress: 0, latest: null, checked: 0, error: null, message: null };
function updateChanged() {
  for (const w of wins) w.ui('update', update.latest ? update.latest.version : null);
  broadcastPages('update-changed', update);
}
async function checkUpdates() {
  if (update.checking || update.installing) return update;
  update.checking = true; update.error = null; update.message = null; updateChanged();
  try {
    const r = await updater.check(pkg.version);
    update.latest = r.latest; update.checked = r.checked;
    if (!r.latest && r.errors.length) update.error = r.errors.join('; ');
  } catch (e) { update.error = e.message; }
  update.checking = false;
  updateChanged();
  return update;
}
async function installUpdate() {
  if (!update.latest || update.installing) return update;
  update.installing = true; update.progress = 0; update.error = null; update.message = null; updateChanged();
  let r;
  try {
    r = await updater.install(update.latest, (p) => { update.progress = p; updateChanged(); });
  } catch (e) { r = { ok: false, message: e.message }; }
  update.installing = false;
  if (r.ok) {
    store.writeJSON('restore-once.json', true);   // reopen the tabs after the restart even if session restore is off
    app.relaunch();
    app.quit();
    return update;
  }
  update.error = r.message === 'cancelled' ? null : (r.message || 'install failed');
  update.message = r.message === 'cancelled' ? 'cancelled' : null;
  updateChanged();
  return update;
}
function scheduleUpdateChecks() {
  if (process.env.SAVANNA_TEST_DRIVER || INST.kind !== 'main') return;
  const tick = () => { if (settings.updateCheck) checkUpdates(); };
  setTimeout(tick, 15000);
  setInterval(tick, 12 * 3600 * 1000);
}

// ---------------------------------------------------------------- IPC: toolbar
const W = (e) => winOf(e.sender);
// the active tab's webContents, or null when the tab (or its page) is already gone
const AWC = (w) => { const wc = w && w.active && w.active.view && w.active.view.webContents; return wc && !wc.isDestroyed() ? wc : null; };
ipcMain.on('ui:navigate', (e, text) => {
  const w = W(e); if (!w || !w.active) return;
  const url = resolveInput(text);
  if (!url) return;
  if (internal(url) && !PAGES.includes(new URL(url).host)) return;
  const wc = AWC(w); if (!wc) return;
  wc.loadURL(url).catch(() => {});
  wc.focus();
});
ipcMain.on('ui:open', (e, url, how) => {
  const w = W(e); if (!w || !/^(https?|savanna):/.test(url)) return;
  if (how === 'tab' || how === 'background') w.addTab(url, { background: how === 'background' });
  else if (AWC(w)) AWC(w).loadURL(url);
});
ipcMain.on('ui:back', (e) => { const w = W(e); const nh = AWC(w) && AWC(w).navigationHistory; if (nh && nh.canGoBack()) nh.goBack(); });
ipcMain.on('ui:forward', (e) => { const w = W(e); const nh = AWC(w) && AWC(w).navigationHistory; if (nh && nh.canGoForward()) nh.goForward(); });
ipcMain.on('ui:reload', (e, hard) => { const w = W(e); const wc = AWC(w); if (!wc) return; if (w.active.errorFor) { const u = w.active.errorFor; w.active.errorFor = null; wc.loadURL(u); } else if (hard) wc.reloadIgnoringCache(); else wc.reload(); });
ipcMain.on('ui:stop', (e) => { const w = W(e); AWC(w) && AWC(w).stop(); });
ipcMain.on('ui:newTab', (e) => { const w = W(e); w && w.addTab(NEWTAB); });
ipcMain.on('ui:activate', (e, id) => { const w = W(e); w && w.activate(w.tabs.find((x) => x.id === id)); });
ipcMain.on('ui:close', (e, id) => { const w = W(e); const tab = w && findTab(id, w); if (tab) userClose(tab); });
ipcMain.on('ui:moveTab', (e, id, index) => {
  const w = W(e); if (!w) return;
  const vis = w.visible(), target = vis[Math.max(0, Math.min(index, vis.length - 1))];
  if (!target) return;
  const strip = new Set(vis);
  w.tabs = [...tabGroups.move(vis, id, target.id), ...w.tabs.filter((x) => !strip.has(x))];
  w.pushState();
});
ipcMain.on('ui:mute', (e, id) => { const w = W(e); const tab = w && w.tabs.find((x) => x.id === id); if (tab) { tab.view.webContents.setAudioMuted(!tab.view.webContents.isAudioMuted()); w.pushState(); } });
ipcMain.on('ui:tabMenu', (e, id, x, y) => {
  const w = W(e); const tab = w && w.tabs.find((x) => x.id === id); if (!tab) return;
  const wc = tab.view.webContents;
  showMenu(w, [
    { label: t('newTab'), click: () => w.addTab(NEWTAB, { index: w.tabs.indexOf(tab) + 1 }) },
    { label: t('reload'), click: () => wc.reload() },
    { label: t('duplicateTab'), click: () => w.addTab(wc.getURL(), { index: w.tabs.indexOf(tab) + 1 }) },
    { label: wc.isAudioMuted() ? t('unmuteTab') : t('muteTab'), click: () => { wc.setAudioMuted(!wc.isAudioMuted()); w.pushState(); } },
    { label: t('muteOthers'), enabled: otherAudible(tab), click: () => muteOthers(tab) },
    { label: t(tab.pinned ? 'unpinTab' : 'pinTab'), click: () => setPinned(w, tab, !tab.pinned) },
    { label: t('stackMenu'), submenu: [
      ...w.stacks.filter((s) => s.id !== tab.stack && stackTabs(w, s.id).length).map((s) => ({ label: s.name || `${t('stackNoName')} (${t('color_' + s.color).toLowerCase()})`, color: s.color, click: () => addToStack(w, tab, s.id) })),
      { type: 'separator' },
      { label: t('stackNew'), click: () => newStack(w, tab) },
    ] },
    ...(tab.stack ? [{ label: t('stackLeave'), click: () => { tab.stack = null; w.pushState(); } }] : []),
    { label: t('tgMoveTo'), submenu: [
      ...[{ id: null, name: t('tgDefault') }, ...w.groups].filter((g) => g.id !== tab.group).map((g) => ({ label: g.name, click: () => w.moveToGroup(tab, g.id) })),
      { type: 'separator' },
      { label: t('tgNewEllipsis'), click: () => w.askName({ title: t('tgNameTitle'), ok: t('tgCreate'), value: t('tgDefaultName', w.groups.length + 1),
        done: (name) => { if (name == null) return; const g = w.newGroup(name, false); w.moveToGroup(tab, g.id); } }) },
    ] },
    ...(w.tabs.length > 1 ? [{ label: t('toNewWindow'), click: () => new Win({ isPrivate: w.isPrivate, adopt: tab }) }] : []),
    ...([...wins].some((x) => x !== w && x.ses === w.ses) ? [{ label: t('toWindow'), submenu: [...wins].filter((x) => x !== w && x.ses === w.ses).map((x) => ({ label: windowName(x), click: () => moveTabTo(tab, x) })) }] : []),
    { type: 'separator' },
    { label: t('closeOthers'), enabled: w.visible().some((x) => x !== tab && !x.pinned), click: () => { w.activate(tab); for (const x of w.visible()) if (x !== tab && !x.pinned) userClose(x); } },
    { label: t('closeRight'), enabled: w.visible().slice(w.visible().indexOf(tab) + 1).some((x) => !x.pinned), click: () => { for (const x of w.visible().slice(w.visible().indexOf(tab) + 1)) if (!x.pinned) userClose(x); } },
    { label: t('closeTab'), accelerator: 'Ctrl+W', click: () => userClose(tab) },
  ], x, y);
});
// "Mute other tabs" (Safari/Chrome): every other tab in every window that plays (or may play) sound goes quiet
const otherAudible = (tab) => [...wins].some((x) => x.tabs.some((o) => o !== tab && liveWc(o) && o.audible && !liveWc(o).isAudioMuted()));
function muteOthers(tab) {
  for (const x of wins) {
    for (const o of x.tabs) { const owc = liveWc(o); if (o !== tab && owc && o.audible && !owc.isAudioMuted()) owc.setAudioMuted(true); }
    x.pushState();
  }
}
// Right click in the address field: edit menu (Aurora menus are HTML, so Chromium's own field menu never shows).
// The UI sends the field's text and selection; clipboard work happens here, text changes go back via 'addrEdit'.
ipcMain.on('ui:addrMenu', (e, x, y, f) => {
  const w = W(e); if (!w || !f || typeof f.value !== 'string') return;
  const v = f.value, s = Math.max(0, Math.min(v.length, f.s | 0)), en = Math.max(s, Math.min(v.length, f.e | 0));
  const sel = v.slice(s, en);
  const clip = () => clipboard.readText().trim();   // read only on pick: a clipboard read can block while the window has no focus
  const page = w.active ? displayUrl(w.active) : '';
  const edit = (d) => { w.focusChrome(); w.ui('addrEdit', Object.assign({ value: v }, d)); };   // value: picking blurs the field, which resets it
  showMenu(w, [
    { label: t('cut'), enabled: !!sel, click: () => { clipboard.writeText(sel); edit({ text: '', s, e: en, kind: 'deleteByCut' }); } },
    { label: t('copy'), enabled: !!sel, click: () => { clipboard.writeText(sel); edit({ s, e: en }); } },
    { label: t('paste'), click: () => { const c = clip(); if (c) edit({ text: c, s, e: en, kind: 'insertFromPaste' }); } },
    { label: t('pasteGo'), click: () => { const c = clip(); if (c) edit({ text: c, s: 0, e: v.length, go: true }); } },
    { type: 'separator' },
    { label: t('selectAll'), enabled: !!v, click: () => edit({ select: true }) },
    ...(page && !page.startsWith(NEWTAB) ? [{ type: 'separator' }, { label: t('copyPageAddress'), click: () => clipboard.writeText(page) }] : []),
  ], x, y);
});
ipcMain.on('ui:height', (e, h) => { const w = W(e); if (w && Number.isFinite(h)) { w.chromeH = Math.max(40, Math.min(240, Math.round(h))); w.layout(); } });
ipcMain.on('ui:overlay', (e, on) => { const w = W(e); w && w.setOverlay(on); });
ipcMain.on('ui:statusSize', (e, seq, width, height) => { const w = W(e); if (w && e.sender === w.status.webContents) w.placeStatus(seq, width, height); });
ipcMain.on('ui:win', (e, what) => {
  const w = W(e); if (!w) return;
  if (what === 'min') w.base.minimize();
  else if (what === 'max') (w.base.isMaximized() ? w.base.unmaximize() : w.base.maximize());
  else if (what === 'close') w.base.close();
});
ipcMain.on('ui:menu', (e, x, y) => { const w = W(e); w && mainMenu(w, x, y); });
ipcMain.on('ui:groupMenu', (e, x, y) => { const w = W(e); w && groupMenu(w, x, y); });
ipcMain.on('ui:nameResult', (e, id, value) => {
  const fn = nameCallbacks.get(id);
  nameCallbacks.delete(id);
  const w = W(e);
  if (AWC(w)) AWC(w).focus();
  if (fn) fn(value == null ? null : String(value));
});
ipcMain.on('ui:zoom', (e, dir) => { const w = W(e); if (w && w.active) zoom(w.active, dir === 1 ? 1 : dir === -1 ? -1 : 0); });
ipcMain.on('ui:bookmark', (e) => { const w = W(e); w && bookmarkPopover(w); });
// the ☆ popover: rename / move the bookmark ("Done"), or remove it
ipcMain.on('ui:bmPopDone', (e, id, title, parentId) => {
  const [n, parent] = bookmarks.find(String(id || ''));
  if (!n || n.type !== 'url') return;
  if (typeof title === 'string' && title.trim() && title.trim() !== n.title) bookmarks.update(n.id, { title: title.trim() });
  if (parentId && parent && parentId !== parent.id) bookmarks.move(n.id, String(parentId));
  const w = W(e); if (AWC(w)) AWC(w).focus();
});
ipcMain.on('ui:bmPopRemove', (e, id) => { bookmarks.remove(String(id || '')); const w = W(e); if (AWC(w)) AWC(w).focus(); });
ipcMain.on('ui:barFolder', (e, id, x, y) => {
  const w = W(e); if (!w) return;
  const find = (n) => { if (n.id === id) return n; for (const c of n.children || []) { const r = find(c); if (r) return r; } return null; };
  const node = find(bookmarks.get().bar);
  if (!node || node.type !== 'folder') return;
  const items = node.children.length ? bookmarkMenuItems(w, node.children) : [{ label: t('bmEmpty'), enabled: false }];
  showMenu(w, items, x, y);
});
// downloads popover (toolbar button and the automatic one after a download): actions on one file
ipcMain.on('ui:dl', (e, action, id) => {
  if (action === 'page') { const w = W(e); if (w) openPage(w, 'savanna://downloads/'); return; }
  if (action === 'open') dlOpen(id);
  else if (action === 'show') dlShow(id);
  else if (action === 'cancel') dlCancel(id);
  else if (action === 'clear') dlClear();
  else if (action === 'folder') openDownloadsFolder();
});
// a popover that is shown without a click (after a download) covers only the top of the window, not the whole page
ipcMain.on('ui:peek', (e, h) => { const w = W(e); if (w) { w.peekH = Math.max(0, Math.min(800, h | 0)); if (w.peekH) w.base.contentView.addChildView(w.chrome); w.layout(); } });
// right-click on a bookmark in the bar (or in a bar folder's menu)
function bookmarkContext(w, id, x, y) {
  const [n, parent] = bookmarks.find(id);
  if (!n) return;
  const items = n.type === 'url'
    ? [{ label: t('bmOpen'), click: () => AWC(w) && AWC(w).loadURL(n.url) }, { label: t('bmOpenNewTab'), click: () => w.addTab(n.url) }, { type: 'separator' }]
    : [];
  items.push({ label: t('bmEdit'), click: () => openPage(w, `savanna://bookmarks/?edit=${encodeURIComponent(n.id)}#${encodeURIComponent(parent ? parent.id : 'bar')}`) });
  items.push({ label: t('bmDelete'), click: async () => {
    if (n.type === 'folder' && n.children.length) {
      const r = await dialog.showMessageBox(w.base, { type: 'question', buttons: [t('bmDelete'), t('bmCancel')], defaultId: 1, cancelId: 1, message: t('bmFolderDeleteConfirm', n.title) });
      if (r.response !== 0) return;
    }
    bookmarks.remove(n.id);
  } });
  showMenu(w, items, x, y);
}
ipcMain.on('ui:bmContext', (e, id, x, y) => { const w = W(e); if (w) bookmarkContext(w, id, x, y); });
ipcMain.on('ui:find', (e, text, opts) => {
  const w = W(e); const wc = AWC(w); if (!wc) return;
  if (!text) { wc.stopFindInPage('clearSelection'); w.ui('found', { active: 0, total: 0 }); return; }
  wc.findInPage(text, opts || {});
});
ipcMain.on('ui:findStop', (e) => { const w = W(e); const wc = AWC(w); if (wc) { wc.stopFindInPage('keepSelection'); wc.focus(); } });
// Inline completion for the address field (Safari/Chrome style). Returns { fill, url, title, kind } where `fill`
// starts with the typed text (case-insensitive) and is what the field shows; `url` is where Enter goes.
// Host-level fills ("youtube.com") win over deep links; typing past the host completes into a known path.
// Leading subdomains may be skipped ("wik" -> "wikipedia.org" for pl.wikipedia.org); the UI then shows the real host.
function inlineCompletion(q, bm, privateWin) {
  if (!q || /\s/.test(q)) return null;
  const sm = q.match(/^(https?:\/\/)/);
  const scheme = sm ? sm[1] : '';
  const body = q.slice(scheme.length);
  if (!body || body.includes('://')) return null;
  const cands = new Map();   // fill -> {fill, url, title, kind, score, direct}
  const consider = (url, title, weight, kind) => {
    let u; try { u = new URL(url); } catch { return; }
    if (!/^https?:$/.test(u.protocol) || !u.hostname) return;
    if (scheme && u.protocol + '//' !== scheme) return;
    const host = u.hostname.toLowerCase();
    const bare = host.replace(/^www\./, '');
    const rest = (u.pathname === '/' ? '' : u.pathname) + u.search;
    const forms = [];
    if (body.startsWith('www.')) forms.push([host, true]);
    else {
      const labels = bare.split('.');
      for (let i = 0; i <= labels.length - 2; i++) forms.push([labels.slice(i).join('.'), i === 0]);
    }
    for (const [form, direct] of forms) {
      let fill = null; let dest = null;
      if (form.startsWith(body)) { fill = form; dest = u.origin + '/'; }
      else if (rest && body.length > form.length && body.startsWith(form + '/') && (form + rest).toLowerCase().startsWith(body)) { fill = form + rest; dest = url; }
      if (!fill) continue;
      fill = scheme + fill;
      const key = fill + ' ' + dest;
      const c = cands.get(key) || { fill, url: dest, title: '', kind, score: 0, direct };
      c.score += weight;
      if (dest === url && title) c.title = title;
      else if (!c.title && rest === '' && title) c.title = title;
      if (kind === 'bookmark') c.kind = 'bookmark';
      cands.set(key, c);
      break;   // one form per url: the longest one that matches
    }
  };
  for (const b of bm) consider(b.url, b.title, 20, 'bookmark');
  const hostPart = body.split('/')[0];
  if (!privateWin) for (const [url, h] of history) if (url.toLowerCase().includes(hostPart)) consider(url, h.t, h.v || 1, 'history');
  let best = null;
  for (const c of cands.values()) {
    if (!best || c.score > best.score || (c.score === best.score && (c.direct > best.direct
      || (c.direct === best.direct && c.fill.length < best.fill.length)))) best = c;
  }
  return best;
}
ipcMain.handle('ui:suggest', (e, q) => {
  q = String(q || '').trim().toLowerCase();
  if (!q) return { items: [], top: null };
  const privateWin = !W(e) || W(e).isPrivate;
  const bm = bookmarks.search(q, 4).map((b) => Object.assign(b, { kind: 'bookmark' }));
  const top = inlineCompletion(q, bookmarks.search(q, 200), privateWin);
  const seen = new Set(bm.map((b) => b.url));
  const hist = [];
  if (!privateWin) {
    for (const [url, h] of history) {
      if (seen.has(url)) continue;
      if (url.toLowerCase().includes(q) || (h.t || '').toLowerCase().includes(q)) hist.push({ url, title: h.t || url, kind: 'history', v: h.v, l: h.l });
    }
    hist.sort((a, b) => (b.v - a.v) || (b.l - a.l));
  }
  const own = searchUrl(q, true), eng = own && settings.searchCustom.find((x) => x.key === q.split(/\s+/)[0]);
  let items = [...(own ? [{ url: own, title: `${eng.name}: ${q.slice(eng.key.length).trim()}`, kind: 'search' }] : []), ...bm, ...hist.slice(0, 6 - Math.min(bm.length, 3))];
  if (top) {
    items = items.filter((x) => x.url !== top.url);
    top.title = top.title || (items.find((x) => x.url.startsWith(top.url)) || {}).title || '';
  }
  return { items: items.slice(0, top ? 6 : 7), top: top && { fill: top.fill, url: top.url, title: top.title, kind: top.kind } };
});
ipcMain.handle('ui:shieldInfo', (e) => {
  const w = W(e); const tab = w && w.active; if (!tab) return null;
  return shield.info(tab.view.webContents.id, tab.view.webContents.getURL());
});
ipcMain.on('ui:shieldSite', (e, protect) => {
  const w = W(e); const tab = w && w.active; if (!tab) return;
  shield.setSiteAllowed(tab.view.webContents.getURL(), !protect);
  tab.view.webContents.reload();
});
ipcMain.on('ui:openSettings', (e) => { const w = W(e); w && openPage(w, 'savanna://settings/'); });

// ---------------------------------------------------------------- IPC: Savanna pages (savanna://)
function page(name, fn) {
  ipcMain.handle('page:' + name, (e, ...args) => {
    if (!fromPage(e)) throw new Error('forbidden');
    return fn(e, ...args);
  });
}
// ---- passwords: page side (autofill + offer to save). The origin always comes from the frame, never from the page.
const frameOrigin = (e) => { try { const o = e.senderFrame.origin; return /^https?:\/\//.test(o) ? o : null; } catch { return null; } };
// a frame with a page of another site somewhere above it (an embedded sign-in window, but also anything an ad brings)
const foreignFrame = (e) => {
  try {
    const own = shield.site(new URL(e.senderFrame.origin).hostname);
    for (let f = e.senderFrame.parent; f; f = f.parent) if (!/^https?:/.test(f.origin) || shield.site(new URL(f.origin).hostname) !== own) return true;
    return false;
  } catch { return true; }
};
ipcMain.handle('page:pwQuery', (e) => {
  const o = frameOrigin(e);
  if (!o || !settings.autofillPasswords || !tabOf(e.sender) || !passwords.status().available) return [];
  return passwords.forOrigin(o, shield.site).map(({ id, username, related }) => ({ id, username, related }));
});
ipcMain.handle('page:pwFill', async (e, id) => {
  const o = frameOrigin(e);
  if (!o || !tabOf(e.sender)) return null;
  const ok = passwords.forOrigin(o, shield.site).some((x) => x.id === id);
  if (!ok) return null;
  const entry = passwords.list().find((x) => x.id === id);
  let pw = null;
  try { pw = await passwords.reveal(id); } catch { return null; }
  if (pw == null) return null;
  passwords.markUsed(id);
  return { username: entry.username, password: pw };
});
// ---- payment cards: only for secure frames (https, or localhost), only after the system password
const secureFrame = (e) => { try { const u = new URL(e.senderFrame.url); return u.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname); } catch { return false; } };
ipcMain.handle('page:cardQuery', (e) => {
  if (!settings.cardAutofill || !secureFrame(e) || e.senderFrame.parent || !tabOf(e.sender)) return [];   // never inside frames
  return cards.list().map((c) => ({ id: c.id, label: `${c.nickname || c.brand} •••• ${c.last4}`,
    exp: `${String(c.expMonth).padStart(2, '0')}/${String(c.expYear).slice(-2)}`, holder: c.holder }));
});
ipcMain.handle('page:cardFill', async (e, id) => {
  if (!settings.cardAutofill || !secureFrame(e) || e.senderFrame.parent || !tabOf(e.sender)) return null;
  const c = cards.list().find((x) => x.id === id);
  if (!c || !(await verifyUser())) return null;
  const number = await cards.number(id).catch(() => null);
  if (!number) return null;
  cards.markUsed(id);
  return { number, holder: c.holder, expMonth: c.expMonth, expYear: c.expYear };
});

// strong password for a sign-up / change-password form (Safari's "Use Strong Password")
ipcMain.handle('page:pwGenerate', (e) => {
  const o = frameOrigin(e); const tab = tabOf(e.sender);
  if (!o || !tab || !settings.savePasswords || !passwords.status().available) return null;
  return pwtools.generate();
});
// one-time code fields: the codes of saved logins for this site (filled after a real click on our list)
ipcMain.handle('page:otpQuery', (e) => {
  const o = frameOrigin(e);
  if (!o || !settings.autofillPasswords || !tabOf(e.sender) || !passwords.status().available) return [];
  const withOtp = new Set(passwords.list().filter((x) => x.otp).map((x) => x.id));
  return passwords.forOrigin(o, shield.site).filter((x) => withOtp.has(x.id)).map(({ id, username }) => ({ id, username }));
});
ipcMain.handle('page:otpFill', async (e, id) => {
  const o = frameOrigin(e);
  if (!o || !tabOf(e.sender) || !passwords.forOrigin(o, shield.site).some((x) => x.id === id)) return null;
  const c = await passwords.otpCode(id);
  return c ? c.code : null;
});

// multi-step logins: the account chosen on the user-name screen is filled on the password screen (same site, 3 min)
ipcMain.on('page:pwChosen', (e, id) => {
  const o = frameOrigin(e); const tab = tabOf(e.sender);
  if (!o || !tab || !passwords.forOrigin(o, shield.site).some((x) => x.id === id)) return;
  tab.pwChosen = { id, site: shield.site(new URL(o).hostname), frame: e.senderFrame.frameTreeNodeId, t: Date.now() };
});
ipcMain.handle('page:pwChosenFill', async (e) => {
  const o = frameOrigin(e); const tab = tabOf(e.sender);
  const c = tab && tab.pwChosen;
  if (!o || !c || Date.now() - c.t > 180000 || shield.site(new URL(o).hostname) !== c.site) return null;
  // nobody clicks anything for this step, so an embedded frame gets it only if the account was chosen in that very frame
  if (foreignFrame(e) && e.senderFrame.frameTreeNodeId !== c.frame) return null;
  tab.pwChosen = null;
  const entry = passwords.list().find((x) => x.id === c.id);
  let pw = null;
  try { pw = await passwords.reveal(c.id); } catch { return null; }
  if (!entry || pw == null) return null;
  passwords.markUsed(c.id);
  return { username: entry.username, password: pw };
});
ipcMain.on('page:pwOffer', async (e, d) => {
  const o = frameOrigin(e);
  const tab = tabOf(e.sender);
  if (!o || !tab || tab.win.isPrivate || !settings.savePasswords || !d || typeof d.password !== 'string' || !d.password) return;
  if (d.password.length > 500 || String(d.username || '').length > 500 || passwords.isNever(o) || !passwords.status().available) return;
  const username = String(d.username || '');
  const ex = passwords.match(o, username);
  if (ex) { let same = false; try { same = (await passwords.reveal(ex.id)) === d.password; } catch {} if (same) return; }
  tab.pwPending = { origin: o, username, password: d.password, existingId: ex ? ex.id : null };
  if (tab.win.active === tab) showPwPrompt(tab);
});
function showPwPrompt(tab) {
  const p = tab.pwPending;
  tab.win.ui('pwPrompt', p ? { host: new URL(p.origin).host, username: p.username, update: !!p.existingId } : null);
}
ipcMain.on('ui:pwPrompt', async (e, action) => {
  const w = W(e); const tab = w && w.active; const p = tab && tab.pwPending;
  if (!p) return;
  tab.pwPending = null;
  try {
    if (action === 'save') {
      if (p.existingId) await passwords.update(p.existingId, { password: p.password });
      else await passwords.add({ origin: p.origin, username: p.username, password: p.password, source: 'saved' });
    } else if (action === 'never') passwords.addNever(p.origin);
  } catch (err) { console.warn('[passwords] save failed:', err.message); }
  w.ui('pwPrompt', null);
});

// Revealing, copying or exporting passwords asks for the system password first (polkit), at most every 5 min.
let verifiedAt = 0;
function verifyUser() {
  if (process.env.SAVANNA_TEST_PLAINVAULT || Date.now() - verifiedAt < 5 * 60 * 1000) return Promise.resolve(true);
  return new Promise((resolve) => {
    require('child_process').execFile('pkexec', ['/bin/true'], (err) => {
      if (!err) verifiedAt = Date.now();
      resolve(!err);
    });
  });
}
let clipTimer = null;
function copySecret(text) {
  clipboard.writeText(text);
  clearTimeout(clipTimer);
  clipTimer = setTimeout(() => { if (clipboard.readText() === text) clipboard.writeText(''); }, 60000);   // clear after 1 min
}

// ---- dark mode for web pages
let darkSource = null;
// dark mode for one page: the site's setting, never on checkout / payment pages
function darkForUrl(url) { return !isPaymentPage(url) && darkFor(shield.site(shield.hostOf(url))); }
function darkFor(site) {
  const base = settings.darkMode === 'always' || (settings.darkMode === 'system' && nativeTheme.shouldUseDarkColors);
  return settings.darkToggled.includes(site) ? !base : base;
}
ipcMain.on('page:darkSource', (e) => {
  if (!tabOf(e.sender)) { e.returnValue = ''; return; }
  if (darkSource == null) darkSource = fs.readFileSync(require.resolve('darkreader/darkreader.js'), 'utf8');
  e.returnValue = darkSource;
});
// Dark Reader needs the text of cross-origin stylesheets; fetched by the tab's own session (shield applies)
ipcMain.handle('page:darkFetch', async (e, url) => {
  const tab = tabOf(e.sender);
  if (!tab || !/^https?:\/\//.test(url)) return null;
  try {
    const res = await tab.win.ses.fetch(url, { credentials: 'omit' });
    if (!res.ok) return null;
    const type = (res.headers.get('content-type') || '').split(';')[0];
    if (type && !/^(text\/|application\/(json|xml|javascript))|image\/svg/.test(type)) {
      // images (backgrounds) as data URLs
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 3e6) return null;
      return { type, b64: buf.toString('base64') };
    }
    const text = await res.text();
    return text.length > 3e6 ? null : { type: type || 'text/css', text };
  } catch { return null; }
});
ipcMain.on('page:darkState', (e, on) => {
  if (e.senderFrame && !e.senderFrame.parent) { const tab = tabOf(e.sender); if (tab) { tab.reader = !!on; syncFrames(e.sender, tab.reader); } }
});
function applyDarkEverywhere() {
  for (const w of wins) for (const tab of w.tabs) {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) continue;
    const url = wc.getURL();
    if (!/^https?:/.test(url)) continue;
    const on = darkForUrl(url);
    try { for (const f of wc.mainFrame.framesInSubtree) f.send('savanna:dark', on); } catch {}
  }
}
function toggleDarkForSite(w) {
  const tab = w.active; if (!tab) return;
  const s = shield.site(shield.hostOf(tab.view.webContents.getURL()));
  if (!s) return;
  const list = settings.darkToggled.filter((x) => x !== s);
  if (list.length === settings.darkToggled.length) list.push(s);
  setSettings({ darkToggled: list });
  applyDarkEverywhere();
}

// the address a frame belongs to: empty and srcdoc frames are part of the page that made them
function frameUrl(f) {
  for (; f; f = f.parent) {
    const u = String(f.url || '').replace(/^blob:/, '');
    if (/^https?:/.test(u)) return u;
  }
  return '';
}
function pageConfig(e) {
  const f = e.senderFrame, top = f.top.url, own = frameUrl(f);
  const s = shield.site(shield.hostOf(top));
  const seed = (SEED ^ crypto.createHash('sha1').update(s).digest().readUInt32LE(0)) >>> 0;   // the same in every frame of a page
  const signin = shield.isSignInHost(top) || shield.isSignInHost(own);   // keep Google sign-in untouched
  const alone = !!f.parent && leaveFrameAlone(top, own);
  const host = shield.hostOf(top);
  const hide = !f.parent && /^https?:/.test(top) && Array.isArray(hiddenItems[host]) ? hiddenItems[host] : [];
  return { hide, gpc: settings.gpc && !signin, fp: settings.fingerprint && !!s && !internal(top) && !signin && !alone, seed,
    inner: !signin && !alone && !isPaymentPage(top),   // also patch the empty frames this one makes
    ask: !f.parent && !signin && originOf(top) ? permsFor(e.sender.session).undecided(top) : null,
    dark: !f.parent && !!s && /^https?:/.test(top) && darkForUrl(top) && !signin,
    pw: /^https?:/.test(f.url || '') && (settings.autofillPasswords || settings.savePasswords),
    str: { strong: t('pwStrong'), otpFill: t('otpFill'), otpHead: t('otpHead') },
    shown: (() => { const tb = tabOf(e.sender); return !tb || tb.everShown !== false; })() };
}
ipcMain.on('page:config', (e) => {
  // the page waits for this answer: a frame that is already gone (senderFrame null) must get one as well
  try { e.returnValue = pageConfig(e); } catch { e.returnValue = {}; }
});
page('strings', () => i18n.table());
page('bookmarks:get', () => bookmarks.get());
page('bookmarks:add', (_e, a) => bookmarks.add(a));
page('bookmarks:addFolder', (_e, a) => bookmarks.addFolder(a));
page('bookmarks:update', (_e, id, a) => bookmarks.update(id, a));
page('bookmarks:remove', (_e, id) => bookmarks.remove(id));
page('bookmarks:move', (_e, id, parentId, index) => bookmarks.move(id, parentId, index));
page('bookmarks:export', async (e) => {
  const w = winOf(e.sender);
  const r = await dialog.showSaveDialog(w ? w.base : undefined, { defaultPath: path.join(app.getPath('documents'), 'savanna-bookmarks.html'), filters: [{ name: 'HTML', extensions: ['html'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, bookmarks.exportHtml());
  return true;
});
let importSources = [];
page('import:sources', () => {
  importSources = importers.sources();
  return importSources.map((s, i) => {
    let n = null;
    try { n = importers.count(importers.read(s)); } catch {}
    return { i, browser: s.browser, profile: s.profile, count: n };
  });
});
function runImport(src, label) {
  const tree = importers.read(src);
  const date = new Date().toLocaleDateString(i18n.lang() === 'pl' ? 'pl-PL' : 'en-GB');
  return bookmarks.importTree({ label: { folder: t('imFolder', label, date), bar: t('imBarFolder', label) }, items: tree.items, barItems: tree.barItems });
}
page('import:run', (_e, i) => {
  const s = importSources[i];
  if (!s) throw new Error('unknown source');
  return runImport(s, s.browser + (s.profile && !/^(Default|default.*)$/.test(s.profile) ? ` – ${s.profile}` : ''));
});
page('import:html', async (e) => {
  const w = winOf(e.sender);
  const r = await dialog.showOpenDialog(w ? w.base : undefined, { properties: ['openFile'], filters: [{ name: 'HTML', extensions: ['html', 'htm'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const html = fs.readFileSync(r.filePaths[0], 'utf8');
  const label = /Safari/i.test(html.slice(0, 2000)) || /com\.apple\./.test(html) ? 'Safari' : path.basename(r.filePaths[0]);
  return runImport({ kind: 'html', path: r.filePaths[0] }, label);
});
page('settings:get', () => ({ settings, search: Object.fromEntries(Object.entries(engines()).map(([k, v]) => [k, v.name])) }));
page('settings:set', (_e, patch) => setSettings(patch));
page('downloads:dir', () => ({ dir: dlDir(), custom: !!settings.downloadDir && dlDir() === settings.downloadDir }));
page('downloads:pickDir', async (e) => {
  const w = winOf(e.sender);
  const r = await dialog.showOpenDialog(w ? w.base : undefined, { defaultPath: dlDir(), properties: ['openDirectory', 'createDirectory'] });
  if (!r.canceled && r.filePaths[0]) setSettings({ downloadDir: r.filePaths[0] });
  return { dir: dlDir(), custom: !!settings.downloadDir };
});
page('downloads:list', () => downloadsList());
page('downloads:act', (_e, action, id) => {
  id = Number(id);
  if (action === 'open') dlOpen(id);
  else if (action === 'show') dlShow(id);
  else if (action === 'cancel') dlCancel(id);
  else if (action === 'remove') dlRemove(id);
  else if (action === 'retry') dlRetry(id);
  else if (action === 'clear') dlClear();
  else if (action === 'folder') openDownloadsFolder();
  return true;
});
page('downloads:resetDir', () => { setSettings({ downloadDir: '' }); return { dir: dlDir(), custom: false }; });
page('about', () => ({ version: pkg.version, date: pkg.releaseDate, chrome: process.versions.chrome, electron: process.versions.electron, drm: drmReady, shield: shield.info(-1, '') }));
page('cards:list', () => cards.list());
page('cards:add', (_e, a) => cards.add(a || {}));
page('cards:update', (_e, id, a) => cards.update(id, a || {}));
page('cards:remove', (_e, id) => cards.remove(id));
page('passwords:status', async () => { await passwords.init(); return passwords.status(); });
page('passwords:list', () => passwords.list());
page('passwords:never', () => passwords.neverList());
page('passwords:removeNever', (_e, o) => passwords.removeNever(o));
page('passwords:reveal', async (_e, id) => ((await verifyUser()) ? passwords.reveal(id) : null));
page('passwords:copy', async (_e, id, field) => {
  const entry = passwords.list().find((x) => x.id === id);
  if (!entry) return false;
  if (field === 'username') { clipboard.writeText(entry.username); return true; }
  if (!(await verifyUser())) return false;
  const pw = await passwords.reveal(id);
  if (pw == null) return false;
  copySecret(pw);
  return true;
});
page('passwords:add', (_e, a) => passwords.add(Object.assign({}, a, { source: 'manual' })));
page('passwords:update', async (_e, id, a) => {
  if (a && a.password != null && !(await verifyUser())) return false;
  return passwords.update(id, a || {});
});
page('passwords:remove', (_e, id) => passwords.remove(id));
page('passwords:generate', () => pwtools.generate());
// security recommendations: weak and reused passwords (computed here, the page only gets ids and reasons)
let auditCache = null;
passwords.onChange(() => { auditCache = null; });
page('passwords:audit', async () => {
  if (!auditCache) auditCache = pwtools.audit(await passwords.auditList(shield.site));
  return { audit: auditCache, leaks };
});
// leaked passwords, only when you ask: k-anonymity range query (Have I Been Pwned) - only the first 5 characters of
// each password's SHA-1 leave the computer, the rest is compared here
let leaks = null;   // { at, checked, ids: {id: times seen} }
page('passwords:leakCheck', async () => {
  const list = await passwords.auditList(shield.site);
  const byPrefix = new Map();
  for (const x of list) {
    const h = crypto.createHash('sha1').update(x.password).digest('hex').toUpperCase();
    if (!byPrefix.has(h.slice(0, 5))) byPrefix.set(h.slice(0, 5), []);
    byPrefix.get(h.slice(0, 5)).push([h.slice(5), x.id]);
  }
  list.length = 0;
  const base = process.env.SAVANNA_TEST_HIBP || 'https://api.pwnedpasswords.com';
  const ids = {};
  let failed = 0;
  const prefixes = [...byPrefix.keys()];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (prefixes.length) {
      const p = prefixes.shift();
      try {
        const res = await net.fetch(`${base}/range/${p}`, { headers: { 'Add-Padding': 'true', 'User-Agent': 'Savanna-Browser' } });
        if (!res.ok) throw new Error(res.status);
        const seen = new Map((await res.text()).split(/\r?\n/).map((l) => l.split(':')).filter((a) => a.length === 2).map(([suf, n]) => [suf.trim(), Number(n)]));
        for (const [suf, id] of byPrefix.get(p)) if (seen.get(suf) > 0) ids[id] = seen.get(suf);
      } catch { failed++; }
    }
  }));
  leaks = { at: Date.now(), checked: [...byPrefix.values()].reduce((a, v) => a + v.length, 0), ids, failed };
  return leaks;
});
page('passwords:setOtp', (_e, id, input) => passwords.setOtp(id, String(input || '')));
page('passwords:removeOtp', (_e, id) => passwords.removeOtp(id));
page('passwords:otp', async (_e, id) => ((await verifyUser()) ? passwords.otpCode(id) : false));
page('passwords:export', async (e) => {
  if (!(await verifyUser())) return false;
  const w = winOf(e.sender);
  const r = await dialog.showSaveDialog(w ? w.base : undefined, { defaultPath: path.join(app.getPath('documents'), 'savanna-passwords.csv'), filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, await passwords.exportCsv(), { mode: 0o600 });
  return true;
});
let pwSources = [];
page('pwimport:sources', () => {
  pwSources = pwimport.sources();
  return pwSources.map((s, i) => ({ i, browser: s.browser, profile: s.profile, count: pwimport.countChromium(s) }));
});
page('pwimport:run', async (_e, i) => {
  const s = pwSources[i];
  if (!s) throw new Error('unknown source');
  if (!passwords.status().available) throw new Error('keyring-unavailable');
  const r = await pwimport.readChromium(s);
  const res = await passwords.importEntries(r.items, s.browser);
  return Object.assign(res, { failed: r.failed, keyring: r.keyring });
});
page('pwimport:csv', async (e) => {
  if (!passwords.status().available) throw new Error('keyring-unavailable');
  const w = winOf(e.sender);
  const r = await dialog.showOpenDialog(w ? w.base : undefined, { properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const { items, kind } = pwimport.readCsv(fs.readFileSync(r.filePaths[0], 'utf8'));
  return Object.assign(await passwords.importEntries(items, kind), { failed: 0, kind, file: path.basename(r.filePaths[0]) });
});
// ---- iPhone: Safari Export ZIP (bookmarks, passwords, history)
const SAFARI_EXPORT_RE = /^Safari Export.*\.zip$/i;
// Safari exports already in the Downloads folder (newest first, last 14 days)
function localExports() {
  const dir = dlDir();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => SAFARI_EXPORT_RE.test(n)).map((n) => {
    const st = fs.statSync(path.join(dir, n));
    return { name: n, modified: st.mtimeMs, size: st.size };
  }).filter((f) => Date.now() - f.modified < 14 * 864e5).sort((a, b) => b.modified - a.modified);
}
function openLocalExport(name) {
  if (!SAFARI_EXPORT_RE.test(name) || name.includes('/')) throw new Error('not allowed');
  const file = path.join(dlDir(), name);
  const data = safariExport.read(file);
  iphonePending = { file, data };
  return { file: name, counts: safariExport.count(data), files: data.files, ignored: data.ignored.length };
}
page('iphone:localList', () => localExports());
page('iphone:openLocal', (_e, name) => openLocalExport(String(name || '')));
let iphonePending = null;   // { file, data } between "choose" and "import"; kept in memory only
function mergeHistory(list) {
  let n = 0;
  for (const h of list) {
    const ex = history.get(h.url);
    if (ex) { ex.v = Math.max(ex.v, h.visits); ex.l = Math.max(ex.l, h.time); if (!ex.t) ex.t = h.title; }
    else { history.set(h.url, { t: h.title, v: h.visits, l: h.time }); n++; }
  }
  if (history.size > 6000) {
    const old = [...history.entries()].sort((a, b) => a[1].l - b[1].l).slice(0, history.size - 5000);
    for (const [u] of old) history.delete(u);
  }
  saveHistory();
  return n;
}
page('iphone:choose', async (e) => {
  const w = winOf(e.sender);
  const r = process.env.SAVANNA_TEST_IPHONE_ZIP   // UI tests only
    ? { canceled: false, filePaths: [process.env.SAVANNA_TEST_IPHONE_ZIP] }
    : await dialog.showOpenDialog(w ? w.base : undefined, { defaultPath: dlDir(), properties: ['openFile'],
      filters: [{ name: 'Safari Export (ZIP)', extensions: ['zip'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const data = safariExport.read(r.filePaths[0]);
  iphonePending = { file: r.filePaths[0], data };
  return { file: path.basename(r.filePaths[0]), counts: safariExport.count(data), files: data.files, ignored: data.ignored.length };
});
const ipcImport = (opts) => iphoneImport(opts);
page('iphone:import', (_e, opts = {}) => iphoneImport(opts));
async function iphoneImport(opts = {}) {
  if (!iphonePending) throw new Error('no file');
  const { data, file } = iphonePending;
  const out = { file: path.basename(file) };
  if (opts.bookmarks) {
    const date = new Date().toLocaleDateString(i18n.lang() === 'pl' ? 'pl-PL' : 'en-GB');
    out.bookmarks = bookmarks.importTree({ label: { folder: t('imFolder', 'iPhone (Safari)', date), bar: t('imBarFolder', 'iPhone (Safari)') },
      items: data.bookmarks.items, barItems: data.bookmarks.barItems });
  }
  if (opts.passwords) {
    if (!passwords.status().available) throw new Error('keyring-unavailable');
    out.passwords = await passwords.importEntries(data.passwords, 'iPhone');
  }
  if (opts.history) out.history = mergeHistory(data.history);
  data.passwords.length = 0;   // drop plain-text passwords from memory right away
  const { cloudName, temp } = iphonePending;
  iphonePending = { file, data: null };
  if (temp) { try { fs.rmSync(file, { force: true }); } catch {} iphonePending = null; }   // our own downloaded copy
  void cloudName;
  return out;
}
page('iphone:importCloud', async (_e, opts = {}) => {
  // same as iphone:import, then the file is moved to iCloud "Recently Deleted" when asked
  const cloudName = iphonePending && iphonePending.cloudName;
  const out = await ipcImport(opts);
  if (opts.deleteCloud && cloudName) {
    const r = await icloud.trash(settings.icloudAppleId, cloudName);
    out.cloudDeleted = !!r.ok;
  }
  return out;
});
page('iphone:export', async (e, opts = {}) => {
  if (!opts.bookmarks && !opts.passwords) return null;
  if (opts.passwords && !(await verifyUser())) return { auth: false };
  const w = winOf(e.sender);
  const day = new Date().toISOString().slice(0, 10);
  const target = process.env.SAVANNA_TEST_EXPORT_ZIP || (await dialog.showSaveDialog(w ? w.base : undefined, {
    defaultPath: path.join(dlDir(), `Savanna Export ${day}.zip`), filters: [{ name: 'ZIP', extensions: ['zip'] }] })).filePath;
  if (!target) return null;
  const entries = [];
  if (opts.bookmarks) entries.push({ name: 'Savanna Export/Bookmarks.html', data: bookmarks.exportHtml() });
  if (opts.passwords) entries.push({ name: 'Savanna Export/Passwords.csv', data: await passwords.exportAppleCsv() });
  require('./zip').writeZip(target, entries);
  let uploaded = null;
  if (opts.icloud) {
    const r = await icloud.upload(settings.icloudAppleId, target);
    uploaded = r.ok ? true : (r.error || 'error');
  }
  return { file: path.basename(target), dir: path.dirname(target), passwords: !!opts.passwords, uploaded };
});
page('iphone:openICloud', (e) => { const tab = tabOf(e.sender); if (tab) tab.win.addTab('https://www.icloud.com/iclouddrive/'); });
page('iphone:showExport', (_e, dir) => { if (typeof dir === 'string' && fs.existsSync(dir)) shell.openPath(dir); });
// ---- iCloud Drive pick-up (pyicloud of Linux iCloud Photos; you log in yourself, the password is never stored)
const icloudSession = () => path.join(store.dir(), 'icloud-session');
const icloudCache = () => { const d = path.join(app.getPath('cache'), 'linux-savanna-browser', 'icloud'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
page('icloud:status', async () => {
  let st = icloud.state();
  if (st !== 'ready' && settings.icloudAppleId && icloud.available()) {
    const r = await icloud.connect(settings.icloudAppleId, null);
    st = r.ok ? r.state : 'out';
  }
  return { available: icloud.available(), appleId: settings.icloudAppleId, state: st, auto: settings.icloudAutoCheck };
});
let lastAppleId = '';   // another account: what was sent to the first one does not count
page('icloud:login', async (_e, appleId, password) => {
  appleId = String(appleId || '').trim();
  if (!appleId || !password) return { ok: false, error: 'missing' };
  const r = await icloud.connect(appleId, String(password));
  lastAppleId = lastAppleId || settings.icloudAppleId;
  if (r.ok && appleId !== lastAppleId) { if (lastAppleId) setSettings({ profileLastUpload: 0 }); mayReplace.delete('icloud'); lastAppleId = appleId; }
  if (r.ok) { setSettings({ icloudAppleId: appleId, icloudUploadError: '' }); backupAfterLogin(); }
  return r;
});
page('icloud:verify', async (_e, code) => { const r = await icloud.verify(String(code || '').replace(/\D/g, '')); if (r.ok) backupAfterLogin(); return r; });
page('icloud:list', async () => icloud.list(settings.icloudAppleId));
page('icloud:fetch', async (_e, name) => {
  const dest = path.join(icloudCache(), 'export.zip');
  const r = await icloud.download(settings.icloudAppleId, name, dest);
  if (!r.ok) return r;
  let data;
  try { data = safariExport.read(dest); } catch (err) { fs.rmSync(dest, { force: true }); return { ok: false, error: 'bad_zip', detail: err.message }; }
  iphonePending = { file: dest, data, cloudName: name, temp: true };
  if (!settings.icloudSeen.includes(name)) setSettings({ icloudSeen: [...settings.icloudSeen, name].slice(-50) });
  return { ok: true, file: name, counts: safariExport.count(data), files: data.files, ignored: data.ignored.length };
});
page('icloud:logout', () => { lastAppleId = settings.icloudAppleId || lastAppleId; icloud.logout(icloudSession()); setSettings({ icloudAppleId: '', icloudUploadError: '' }); return true; });
async function icloudAutoCheck() {
  if (!settings.icloudAutoCheck || !settings.icloudAppleId || !icloud.available()) return;
  const r = await icloud.list(settings.icloudAppleId);
  if (!r.ok) return;
  const fresh = r.files.filter((f) => !settings.icloudSeen.includes(f.name));
  if (!fresh.length) return;
  setSettings({ icloudSeen: [...settings.icloudSeen, ...fresh.map((f) => f.name)].slice(-50) });
  if (Notification.isSupported()) {
    const n = new Notification({ title: t('icNewTitle'), body: t('icNewBody', fresh[0].name), icon: ICON() });
    n.on('click', () => { const w = lastFocused || [...wins][0]; if (w) { openPage(w, 'savanna://iphone/#icloud'); w.base.focus(); } });
    n.show();
  }
}
// ---- encrypted Savanna profile (backup / restore)
const PROFILE_SETTINGS = ['search', 'shield', 'shieldPolish', 'shieldCookies', 'phishing', 'httpsOnly', 'thirdPartyCookies', 'fingerprint', 'stripTracking', 'gpc', 'restoreSession', 'confirmClose',
  'bookmarksBar', 'doh', 'language', 'updateCheck', 'savePasswords', 'autofillPasswords', 'darkMode', 'darkToggled'];
const profileFile = () => { const d = path.join(store.dir(), 'profile-backup'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); const f = path.join(d, 'Kopia zapasowa Savanny.savanna'), old = path.join(d, 'Savanna Profile.savanna');   // the name up to 0.9.3
  if (!fs.existsSync(f) && fs.existsSync(old)) try { fs.renameSync(old, f); } catch { return old; } return f; };
async function profileKey() {
  const s = await keyring.getKey('profile-key');
  if (!s) return null;
  const o = JSON.parse(s);
  return { key: Buffer.from(o.key, 'base64'), salt: Buffer.from(o.salt, 'base64') };
}
async function saveProfileKey(k) {
  await keyring.storeKey('profile-key', JSON.stringify({ key: k.key.toString('base64'), salt: k.salt.toString('base64') }));
}
async function profileSnapshot() {
  await passwords.init();
  return {
    format: 'savanna-profile', version: 1, created: Date.now(), app: pkg.version,
    settings: Object.fromEntries(PROFILE_SETTINGS.map((k) => [k, settings[k]])),
    bookmarks: bookmarks.get(),
    history: Object.fromEntries(history),
    passwords: passwords.status().available ? await passwords.allWithSecrets() : [],
    cards: passwords.status().available ? await cards.allWithNumbers() : [],
    never: passwords.neverList(),
    shieldAllow: shield.allowedSites(),
    permissions: perms.data,
    reading: readingList.data,
  };
}
// ---- where the backup goes besides this computer
const myProfile = () => (INST.kind === 'profile' ? INST.name : '');
const backupName = () => places.names(i18n.lang(), myProfile());
const gdAccount = async () => ({ token: await keyring.getKey('gdrive-token'), folder: settings.gdriveFolder || backupName().dir, folderId: settings.gdriveFolderId });
const PLACES = {
  icloud: {
    on: () => !!settings.icloudAppleId && icloud.available(), want: () => settings.profileUploadICloud, last: 'profileLastUpload', error: 'icloudUploadError',
    list: () => icloud.profileList(settings.icloudAppleId),
    send: () => icloud.profileUpload(settings.icloudAppleId, profileFile(), backupName()),
    get: (f, dest) => icloud.profileDownload(settings.icloudAppleId, f, dest),
  },
  gdrive: {
    on: () => settings.gdriveOn && gdrive.available(), want: () => settings.gdriveUpload, last: 'gdriveLastUpload', error: 'gdriveUploadError',
    list: async () => { const a = await gdAccount(); return a.token ? gdrive.list(a) : { ok: false, error: 'login_required' }; },
    send: async () => { const a = await gdAccount(); if (!a.token) return { ok: false, error: 'login_required' }; const r = await gdrive.send(a, profileFile(), backupName().name); if (r.ok) setSettings({ gdriveFolder: a.folder, gdriveFolderId: r.folderId || '' }); return r; },
    get: async (f, dest) => gdrive.fetchTo(await gdAccount(), f, dest),
  },
};
const sending = new Set(), mayReplace = new Set();   // mayReplace: the user said so, or the backup from there was restored here
async function sendBackup(id) {
  const p = PLACES[id]; if (!p || !p.on() || !p.want() || sending.has(id) || !fs.existsSync(profileFile())) return null;
  sending.add(id); broadcastPages('settings-changed');
  let r;
  try {
    const made = settings.profileLastBackup;
    // the first time: a backup of another computer (or of Savanna before a reinstall) may be there, never write over it unasked
    if (!settings[p.last] && !mayReplace.has(id)) { const l = await p.list(); r = !l.ok ? l : places.pick(l.files, myProfile()) ? { ok: false, error: 'exists' } : null; }
    if (!r) r = await p.send();
    setSettings(r.ok ? { [p.last]: Math.max(Date.now(), made), [p.error]: '' } : { [p.error]: r.error || 'other' });
    if (!r.ok) console.warn('[backup]', id, r.error, r.detail || '');
  } catch (e) { r = { ok: false, error: 'other' }; setSettings({ [p.error]: 'other' }); console.warn('[backup]', id, e.message); }
  finally { sending.delete(id); broadcastPages('settings-changed'); }
  return r;
}
let backupRunning = null;
function backupProfile({ upload = true } = {}) {
  if (backupRunning) return backupRunning;
  backupRunning = (async () => {
    const key = await profileKey();
    if (!key) throw new Error('no-profile');
    const snap = await profileSnapshot();
    const buf = profile.encrypt(snap, key, { created: snap.created, app: pkg.version });
    profile.writeFile(profileFile(), buf);
    const out = { local: true, created: snap.created, summary: profile.summary(snap), places: {} };
    snap.passwords.length = 0;
    snap.cards.length = 0;
    setSettings({ profileLastBackup: snap.created });
    if (upload) await Promise.all(Object.keys(PLACES).map(async (id) => { const r = await sendBackup(id); if (r) out.places[id] = r.ok ? true : r.error; }));
    return out;
  })().finally(() => { backupRunning = null; broadcastPages('settings-changed'); });
  return backupRunning;
}
const behind = (id) => PLACES[id].on() && PLACES[id].want() && settings[PLACES[id].last] < settings.profileLastBackup;
// just connected to iCloud: put the backup there now, not at the next daily run
function backupAfterLogin() { if (icloud.state() === 'ready' && settings.profileEnabled) sendBackup('icloud'); }
function scheduleProfileBackups() {
  if (process.env.SAVANNA_TEST_DRIVER) return;
  const tick = async () => {
    if (!settings.profileEnabled) return;
    const before = Object.keys(PLACES).filter((id) => settings[PLACES[id].error]);
    try {
      if (Date.now() - settings.profileLastBackup > 20 * 3600 * 1000) await backupProfile();
      else for (const id of Object.keys(PLACES)) if (behind(id) && !['exists', 'registration'].includes(settings[PLACES[id].error])) await sendBackup(id);
    } catch (e) { console.warn('[profile]', e.message); return; }
    // a backup that stopped arriving must not go unnoticed; being offline passes by itself
    const bad = Object.keys(PLACES).filter((id) => behind(id) && settings[PLACES[id].error] && settings[PLACES[id].error] !== 'offline' && !before.includes(id));
    if (bad.length && Notification.isSupported()) {
      const n = new Notification({ title: t('bkNoteTitle'), body: t('bkNoteBody', bad.map((id) => t(id === 'icloud' ? 'bkICloud' : 'bkGDrive')).join(', ')), icon: ICON() });
      n.on('click', () => { const w = lastFocused || [...wins][0]; if (w) { openPage(w, 'savanna://backup/'); w.base.focus(); } });
      n.show();
    }
  };
  setTimeout(tick, 5 * 60 * 1000);
  setInterval(tick, 3 * 3600 * 1000);
}
page('profile:status', async () => {
  await passwords.init();
  const place = (id) => ({ connected: id === 'icloud' ? !!settings.icloudAppleId : settings.gdriveOn, want: PLACES[id].want(), last: settings[PLACES[id].last], error: settings[PLACES[id].error], busy: sending.has(id), behind: behind(id) });
  return { enabled: settings.profileEnabled && !!(await profileKey()), last: settings.profileLastBackup, busy: !!backupRunning, file: fs.existsSync(profileFile()), keyring: passwords.status().available,
    icloud: Object.assign(place('icloud'), { available: icloud.available(), account: settings.icloudAppleId, state: icloud.state(), folder: backupName().dir }),
    gdrive: Object.assign(place('gdrive'), { available: gdrive.available(), account: settings.gdriveAccount, folder: settings.gdriveFolder || backupName().dir }) };
});
page('backup:want', (_e, id, on) => { const k = { icloud: 'profileUploadICloud', gdrive: 'gdriveUpload' }[id]; if (!k) return; setSettings({ [k]: !!on, [PLACES[id].error]: '' }); if (on && settings.profileEnabled) sendBackup(id); });
page('backup:send', (_e, id, replace) => { if (replace === true && PLACES[id]) mayReplace.add(id); return sendBackup(id); });
page('backup:show', () => shell.showItemInFolder(profileFile()));
page('gdrive:login', async (e) => {
  if (!gdrive.available()) return { ok: false, error: 'no_rclone' };
  const from = tabOf(e.sender), w = from && from.win; if (!w) return { ok: false, error: 'other' };
  let tab = null;
  const r = await gdrive.signIn((url) => { tab = w.addTab(url); tab.view.webContents.once('destroyed', () => gdrive.cancel()); });
  if (tab && w.tabs.includes(tab)) w.closeTab(tab);
  if (w.tabs.includes(from)) w.activate(from);
  if (!r.ok) return r;
  await keyring.storeKey('gdrive-token', r.token);
  const acc = { token: r.token, folder: '', folderId: '' }, who = await gdrive.account(acc), l = await gdrive.list(acc);
  const found = l.ok ? places.pick(l.files, myProfile()) : null, same = !!who && who === settings.gdriveAccount;
  if (!same) mayReplace.delete('gdrive');
  setSettings(Object.assign({ gdriveOn: true, gdriveAccount: who, gdriveUploadError: '' }, same ? {} : { gdriveLastUpload: 0, gdriveFolder: found ? found.dir : '', gdriveFolderId: found ? found.dirId : '' }));
  return { ok: true, folder: settings.gdriveFolder || backupName().dir, found: !!found && !same };
});
page('gdrive:cancel', () => gdrive.cancel());
page('gdrive:folder', (_e, name) => { const f = places.folder(name) || backupName().dir; if (f !== settings.gdriveFolder) setSettings({ gdriveFolder: f, gdriveFolderId: '', gdriveUploadError: '' }); return settings.profileEnabled ? sendBackup('gdrive') : null; });
// Only our copy of the token goes. Google is not told: with rclone's registration that would sign out other programs using rclone.
page('gdrive:logout', async () => { gdrive.cancel(); await keyring.deleteKey('gdrive-token'); setSettings({ gdriveOn: false, gdriveUploadError: '' }); return true; });
page('profile:setup', async (_e, password) => {
  if (String(password || '').length < 10) throw new Error('short-password');
  await saveProfileKey(await profile.newKey(password));
  setSettings({ profileEnabled: true });
  return backupProfile();
});
page('profile:backupNow', () => backupProfile());
page('profile:saveAs', async (e) => {
  await backupProfile({ upload: false });
  for (const id of Object.keys(PLACES)) sendBackup(id);
  const w = winOf(e.sender);
  const target = process.env.SAVANNA_TEST_PROFILE_SAVEAS || (await dialog.showSaveDialog(w ? w.base : undefined, {
    defaultPath: path.join(app.getPath('documents'), backupName().name), filters: [{ name: t('profTitle'), extensions: ['savanna'] }] })).filePath;
  if (!target) return null;
  fs.copyFileSync(profileFile(), target);
  fs.chmodSync(target, 0o600);
  return { file: path.basename(target) };
});
page('profile:disable', async () => {
  await keyring.deleteKey('profile-key');
  try { fs.rmSync(profileFile(), { force: true }); } catch {}
  setSettings({ profileEnabled: false, profileLastBackup: 0, icloudUploadError: '', gdriveUploadError: '' });
  return true;
});
let restoreBuf = null, restoreData = null, restorePassword = null, restoreFrom = '';
page('profile:openFile', async (e) => {
  const w = winOf(e.sender);
  const f = process.env.SAVANNA_TEST_PROFILE_OPEN || (await dialog.showOpenDialog(w ? w.base : undefined, { properties: ['openFile'],
    filters: [{ name: t('profTitle'), extensions: ['savanna'] }] })).filePaths?.[0];
  if (!f) return null;
  restoreBuf = fs.readFileSync(f); restoreFrom = '';
  const { header } = profile.readHeader(restoreBuf);
  return { ok: true, created: header.created, app: header.app, source: 'file' };
});
page('profile:openPlace', async (_e, id) => {
  const p = PLACES[id];
  if (id === 'local') { if (!fs.existsSync(profileFile())) return { ok: false, error: 'none' }; restoreBuf = fs.readFileSync(profileFile()); }
  else {
    if (!p || !p.on()) return { ok: false, error: 'login_required' };
    const l = await p.list(); if (!l.ok) return l;
    const f = places.pick(l.files, myProfile()); if (!f) return { ok: false, error: 'none' };
    const dest = path.join(icloudCache(), 'profile.savanna'), r = await p.get(f, dest); if (!r.ok) return r;
    restoreBuf = fs.readFileSync(dest); fs.rmSync(dest, { force: true });
  }
  restoreFrom = id;
  const { header } = profile.readHeader(restoreBuf);
  return { ok: true, created: header.created, app: header.app, source: id };
});
page('profile:unlock', async (_e, password) => {
  if (!restoreBuf) throw new Error('no-file');
  const { data } = await profile.decrypt(restoreBuf, password);
  if (data.format !== 'savanna-profile') throw new Error('not-a-profile');
  restoreData = data; restorePassword = String(password);
  return Object.assign(profile.summary(data), { fresh: bookmarks.isEmpty() && passwords.list().length === 0 });
});
page('profile:restore', async (_e, opts = {}) => {
  const d = restoreData;
  if (!d) throw new Error('no-file');
  const out = {};
  if (opts.bookmarks && d.bookmarks) {
    if (bookmarks.isEmpty()) { bookmarks.replace(d.bookmarks); out.bookmarks = { replaced: true }; }
    else {
      const date = new Date(d.created).toLocaleDateString(i18n.lang() === 'pl' ? 'pl-PL' : 'en-GB');
      out.bookmarks = bookmarks.importTree({ label: { folder: t('imFolder', t('profName'), date), bar: t('imBarFolder', t('profName')) },
        items: d.bookmarks.other.children, barItems: d.bookmarks.bar.children });
    }
  }
  if (opts.bookmarks && Array.isArray(d.reading)) for (const x of [...d.reading].reverse()) if (x && !readingList.has(x.url) && readingList.add(x.url, x.title) && x.read) readingList.setRead(x.url);
  if (opts.passwords && Array.isArray(d.passwords)) {
    await passwords.init();
    out.passwords = await passwords.importEntries(d.passwords, 'profile');
    for (const o of d.never || []) passwords.addNever(o);
    if (Array.isArray(d.cards)) out.cards = await cards.importCards(d.cards);
  }
  if (opts.history && d.history) {
    out.history = mergeHistory(Object.entries(d.history).map(([url, h]) => ({ url, title: h.t || '', visits: h.v || 1, time: h.l || Date.now() })));
  }
  if (opts.settings && d.settings) {
    setSettings(Object.fromEntries(Object.entries(d.settings).filter(([k]) => PROFILE_SETTINGS.includes(k))));
    shield.addAllowedSites(d.shieldAllow);
    for (const { origin, perms: got } of new Perms(d.permissions || {}).list()) for (const [k, v] of Object.entries(got)) if (perms.get(origin, k) === undefined) perms.set(origin, k, v);
    out.settings = true;
  }
  // keep backing up with the same profile password on this computer
  if (!settings.profileEnabled || !(await profileKey())) {
    const { header } = profile.readHeader(restoreBuf);
    const salt = Buffer.from(header.salt, 'base64');
    const key = await new Promise((res, rej) => require('crypto').scrypt(restorePassword, salt, 32, { N: header.N, r: header.r, p: header.p, maxmem: 96 * 1024 * 1024 }, (er, k) => (er ? rej(er) : res(k))));
    await saveProfileKey({ key, salt });
    setSettings({ profileEnabled: true });
    out.backupsOn = true;
    setTimeout(() => backupProfile().catch((e) => console.warn('[profile]', e.message)), 0);
  }
  if (PLACES[restoreFrom]) mayReplace.add(restoreFrom);   // its content is here now
  if (d.passwords) d.passwords.length = 0;
  if (d.cards) d.cards.length = 0;
  restoreData = null; restoreBuf = null; restorePassword = null;
  return out;
});

page('iphone:trash', async () => {
  if (!iphonePending || !iphonePending.file) return false;
  try { await shell.trashItem(iphonePending.file); } catch { return false; }
  iphonePending = null;
  return true;
});
page('update:get', () => update);
page('update:check', () => checkUpdates());
page('update:install', () => installUpdate());
page('perms:list', () => perms.list());
page('perms:remove', (_e, origin) => { perms.forget(origin); return perms.list(); });
page('spell:langs', () => session.fromPartition('persist:savanna').availableSpellCheckerLanguages);
page('reading:list', (_e, q) => readingList.list(q));
page('reading:remove', (_e, url) => readingList.remove(String(url)));
page('reading:setRead', (_e, url, on) => readingList.setRead(String(url), !!on));
page('closeTab', (e) => { const tab = tabOf(e.sender); if (tab) tab.win.closeTab(tab); });
// What to clear, and how far back. Chromium cannot delete cookies by age, so with a time range the data of the sites opened
// in that time goes (cookies, sign-ins, storage), and nothing of the others.
async function clearBrowsing({ since = 0, history: hist = true, site = true, cache = true, downloads: dl = false, closed = true, perms: pm = false } = {}) {
  const ses = session.fromPartition('persist:savanna'), from = Number(since) || 0;
  if (site) {
    const kinds = ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL', 'backgroundFetch'];
    if (!from) { await ses.clearStorageData(); await ses.clearAuthCache(); }
    else {
      const origins = [...new Set([...history].filter(([, h]) => h.l >= from).map(([u]) => originOf(u)).filter((o) => /^https?:/.test(o)))];
      for (let i = 0; i < origins.length; i += 50) await ses.clearData({ dataTypes: kinds, origins: origins.slice(i, i + 50), originMatchingMode: 'third-parties-included' });
    }
  }
  if (cache) { await ses.clearCache(); await ses.clearCodeCaches({}).catch(() => {}); }
  if (hist) { for (const [u, h] of [...history]) if (!from || h.l >= from) history.delete(u); saveHistory(); broadcastPages('history-changed'); }
  if (closed) closedTabs.length = 0;
  if (dl) { for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].state !== 'progressing' && downloads[i].started >= from) downloads.splice(i, 1); saveDownloads(); broadcastDownloads(); }
  if (pm) for (const { origin } of perms.list()) perms.forget(origin);
  return true;
}
page('clearData', (_e, opts) => clearBrowsing(opts || {}));
page('history:list', (_e, q) => {
  const ql = String(q || '').toLowerCase().trim();
  return [...history.entries()]
    .filter(([u, h]) => /^https?:/.test(u) && (!ql || u.toLowerCase().includes(ql) || String(h.t || '').toLowerCase().includes(ql)))
    .sort((a, b) => b[1].l - a[1].l).slice(0, 1500)
    .map(([url, h]) => ({ url, title: h.t || '', last: h.l, visits: h.v }));
});
page('history:remove', (_e, urls) => { for (const u of [].concat(urls || [])) history.delete(String(u)); saveHistory(); broadcastPages('history-changed'); return true; });
// "since" in ms (0 = everything): like Safari's Clear History (last hour / today / all)
page('history:clear', (_e, since) => {
  const from = Number(since) || 0;
  for (const [u, h] of [...history.entries()]) if (h.l >= from) history.delete(u);
  saveHistory(); broadcastPages('history-changed');
  return true;
});
page('newtab', () => {
  const freq = [...history.entries()].filter(([u]) => /^https?:/.test(u)).sort((a, b) => b[1].v - a[1].v).slice(0, 8)
    .map(([url, h]) => ({ url, title: h.t || url }));
  return { favorites: bookmarks.get().bar.children.map(slimNode), frequent: freq, blocked: stats.total, since: stats.since, lang: i18n.lang() };
});
page('httpsContinue', (e, httpUrl) => {
  if (!/^http:\/\//.test(httpUrl)) return false;
  shield.allowHttp(httpUrl);
  const tab = tabOf(e.sender);
  if (tab) { tab.errorFor = null; tab.view.webContents.loadURL(httpUrl); }
  return true;
});
page('phishingContinue', (e, url) => {
  if (!/^https?:\/\//.test(url)) return false;
  shield.phishingBypass(url);
  const tab = tabOf(e.sender);
  if (tab) { tab.errorFor = null; tab.view.webContents.loadURL(url); }
  return true;
});
page('shield:lists', () => ({ phishing: shield.phishingInfo(), engine: shield.listKey() }));
// "Back" on an error or warning page skips the entries of the page that failed (else it would just fail again)
page('back', (e) => {
  const nh = e.sender.navigationHistory, tab = tabOf(e.sender), bad = tab && tab.errorFor;
  let i = nh.getActiveIndex() - 1;
  while (i >= 0 && bad && nh.getEntryAtIndex(i) && nh.getEntryAtIndex(i).url === bad) i--;
  if (i >= 0) nh.goToIndex(i); else e.sender.loadURL(NEWTAB);
});
page('retry', (e, url) => { const tab = tabOf(e.sender); if (tab && /^https?:/.test(url)) { tab.errorFor = null; e.sender.loadURL(url); } });
page('open', (e, url, how) => {
  if (!/^(https?|savanna):/.test(url)) return;
  const tab = tabOf(e.sender); if (!tab) return;
  if (how === 'tab' || how === 'background') tab.win.addTab(url, { background: how === 'background' });
  else e.sender.loadURL(url);
});
page('search', (e, q) => { const url = resolveInput(q); if (url) e.sender.loadURL(url); });

function broadcastPages(channel, ...args) {
  for (const w of wins) for (const tab of w.tabs) {
    const wc = tab.view.webContents;
    if (!wc.isDestroyed() && internal(wc.getURL())) wc.send('page:' + channel, JSON.parse(JSON.stringify(args[0] ?? null)), ...args.slice(1));
  }
}
passwords.onChange(() => broadcastPages('passwords-changed'));
cards.onChange(() => broadcastPages('cards-changed'));
bookmarks.onChange(() => { for (const w of wins) w.pushState(); broadcastPages('bookmarks-changed'); });
let lastDarkMode = settings.darkMode, lastSpell = JSON.stringify([settings.spell, settings.spellLangs]);
let lastLists = `${settings.shieldPolish}|${settings.shieldCookies}`, lastPhishing = settings.phishing;
onSettings(() => {
  if (`${settings.shieldPolish}|${settings.shieldCookies}` !== lastLists) { lastLists = `${settings.shieldPolish}|${settings.shieldCookies}`; shield.rebuild().then(() => broadcastPages('settings-changed')); }
  if (settings.phishing !== lastPhishing) { lastPhishing = settings.phishing; if (settings.phishing) shield.loadPhishing().then(() => broadcastPages('settings-changed')).catch(() => {}); }
  if (settings.darkMode !== lastDarkMode) { lastDarkMode = settings.darkMode; applyDarkEverywhere(); }
  const spell = JSON.stringify([settings.spell, settings.spellLangs]);
  if (spell !== lastSpell) { lastSpell = spell; for (const ses of sessions) applySpelling(ses); }
  for (const w of wins) w.pushState();
  broadcastPages('settings-changed');
});
let statsTimer = null;
shield.onStats((wcId, blocked) => {
  const w = [...wins].find((x) => AWC(x) && AWC(x).id === wcId);
  if (w) w.pushState();
  if (!blocked) return;
  stats.total++;
  store.saveSoon('stats.json', () => stats, 5000);
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => broadcastPages('stats-changed', stats.total), 1000);
});
nativeTheme.on('updated', () => {
  syncDockIcon();
  applyDarkEverywhere();
  for (const w of wins) {
    w.base.setBackgroundColor(BG());
    try { w.base.setIcon(ICON()); } catch {}
    for (const tab of w.tabs) tab.view.setBackgroundColor(BG());
  }
});

// ---------------------------------------------------------------- start
function urlsFromArgv(argv) {
  return argv.slice(1).filter((a) => !a.startsWith('-') && a !== '.' && !a.endsWith('.js') && !a.endsWith(path.basename(__dirname)))
    .map((a) => (fs.existsSync(a) ? pathToFileURL(path.resolve(a)).toString() : resolveInput(a))).filter(Boolean);
}

app.on('second-instance', (_e, argv) => {
  if (argv.includes('--private')) return new Win({ isPrivate: true, urls: urlsFromArgv(argv) });
  if (argv.includes('--new-window')) return new Win({ urls: urlsFromArgv(argv) });
  const urls = urlsFromArgv(argv);
  const w = lastFocused || [...wins][0];
  if (INST.kind === 'app' && w) { if (w.base.isMinimized()) w.base.restore(); w.base.show(); return w.base.focus(); }
  if (!w) return new Win({ urls });
  if (urls.length) urls.forEach((u) => w.addTab(u)); else w.addTab(NEWTAB);
  if (w.base.isMinimized()) w.base.restore();
  w.base.focus();
  // On Wayland GNOME only lets the window come to the front with an activation token from the click, and the apps
  // links come from rarely give one, so the tab opened unseen. Then say so: clicking our notification makes GNOME
  // Shell itself activate Savanna (no token needed for that).
  setTimeout(() => { if (!w.base.isDestroyed() && !w.base.isFocused()) linkNotice(w, urls[0]); }, 400);
});

let linkNote = null;
function linkNotice(w, url) {
  if (!Notification.isSupported()) return;
  try { if (linkNote) linkNote.close(); } catch {}
  const host = (url && shield.hostOf(url).replace(/^www\./, '')) || t('appName');
  const n = new Notification({ title: t('linkOpened'), body: t('linkOpenedBody', host), icon: ICON(), timeoutType: 'default' });
  n.on('click', () => { if (w.base.isDestroyed()) return; if (w.base.isMinimized()) w.base.restore(); w.base.show(); w.base.focus(); });
  n.on('close', () => { if (linkNote === n) linkNote = null; });
  linkNote = n;
  n.show();
  w.base.once('focus', () => { try { n.close(); } catch {} });   // the user found the window on their own
}

app.on('before-quit', () => {
  quitting = true;
  icloud.stop();
  dock.close();   // the dock also drops our entry once we leave the bus
  require('./keyring').stop();
  speech.stop();
  saveSession();
  passwords.flush();
  cards.flush();
  store.flushAll([['history.json', () => Object.fromEntries(history)], ['stats.json', () => stats], ['settings.json', () => settings],
    ['bookmarks.json', () => bookmarks.get()], ['permissions.json', () => perms.data], ['hidden.json', () => hiddenItems], ['downloads.json', dlSnapshot], ['reading.json', () => readingList.data]]);
});
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());   // no <webview> anywhere
});

app.whenReady().then(async () => {
  updateDock(downloadsState());   // registers the dock's right-click menu (Downloads folder) right away
  i18n.setLanguage(settings.language, app.getLocale());
  translator.init({ dir: path.join(app.getPath('userData'), 'translations'), fetch: (u, o) => net.fetch(u, o), keyring, settings, uiLang: () => i18n.lang(), ua: `linux-savanna-browser/${pkg.version} (+https://github.com/jgu-linux-apps/linux-savanna-browser)`, fixture: process.env.SAVANNA_TRANSLATE_FIXTURE || '' });
  // one copy of the voices for all profiles and apps
  speech.init({ dir: path.join(INST.root, 'speech'), fetch: (u, o) => net.fetch(u, o) });
  speak.init({ settings, set: setSettings, detect: translator.detect, baseLang: translator.baseLang, uiLang: () => i18n.lang(), tell: tellPage, liveWc, t });
  nativeTheme.themeSource = 'system';
  Menu.setApplicationMenu(null);
  syncDockIcon();
  // Chromium's own DNS client (as in Chrome/Brave). Electron's Linux default is getaddrinfo, which kept
  // failing with ERR_NAME_NOT_RESOLVED after upstream DNS timeouts until the Wi-Fi was reconnected.
  const servers = { cloudflare: 'https://cloudflare-dns.com/dns-query', quad9: 'https://dns.quad9.net/dns-query' };
  if (servers[settings.doh]) app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'secure', secureDnsServers: [servers[settings.doh]] });
  else app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'automatic' });
  // Widevine (castLabs Electron): wait for the CDM component before the first page loads
  try {
    const { components } = require('electron');
    if (components && components.whenReady) { await components.whenReady(); drmReady = true; }
  } catch (e) { console.warn('[drm] Widevine not ready:', e && e.message); }
  shield.setSignInUa(NATIVE_UA);
  setupSession(session.fromPartition('persist:savanna'), false);
  // one-time reset of Google sign-in cookies, which may remember earlier rejections (0.5.1)
  if (!settings.signinReset) {
    session.fromPartition('persist:savanna').clearStorageData({ origin: 'https://accounts.google.com', storages: ['cookies'] }).catch(() => {});
    setSettings({ signinReset: true });
  }
  passwords.init().then((r) => { if (r.migrated) console.log('[passwords] moved', r.migrated, 'logins into the GNOME keyring'); }).catch(() => {});
  shield.init().then(() => { for (const w of wins) w.pushState(); });   // lists load in the background
  if (INST.kind !== 'app') {
    await extensions.init({ ses: session.fromPartition('persist:savanna'), wins, lang: () => i18n.lang(), urlOf: displayUrl, openPage, closeTab: userClose,
      focused: () => (lastFocused && !lastFocused.isPrivate && !lastFocused.base.isDestroyed() ? lastFocused : null), newWindow: (urls) => new Win({ urls }),
      changed: () => { for (const w of wins) w.pushState(); broadcastPages('extensions-changed'); } }).catch((e) => console.warn('[ext]', e.message));
    if (!process.env.SAVANNA_TEST_DRIVER) { setTimeout(() => extensions.checkUpdates(), 10 * 60 * 1000); setInterval(() => extensions.checkUpdates(), 24 * 3600 * 1000); }
  }
  const argvUrls = urlsFromArgv(process.argv);
  const once = store.readJSON('restore-once.json', false);
  if (once) { try { fs.rmSync(path.join(store.dir(), 'restore-once.json')); } catch {} }
  const saved = INST.kind !== 'app' && (settings.restoreSession || once) ? store.readJSON('session.json', []) : [];
  if (process.argv.includes('--private')) new Win({ isPrivate: true, urls: argvUrls });
  else if (saved.length) {
    saved.forEach((s) => new Win({ urls: s.urls, active: s.active, groups: s.groups, tabGroups: s.tabGroups, stacks: s.stacks, tabs: Array.isArray(s.tabs) ? s.tabs : [] }));
    for (const u of argvUrls) lastFocused.addTab(u);   // started by a link: the saved tabs come back as well
  }
  else new Win({ urls: INST.kind === 'app' ? [INST.url] : argvUrls });
  scheduleUpdateChecks();
  scheduleProfileBackups();
  if (!process.env.SAVANNA_TEST_DRIVER && INST.kind === 'main') { setTimeout(icloudAutoCheck, 60000); setInterval(icloudAutoCheck, 30 * 60 * 1000); }
  if (process.env.SAVANNA_TEST_DRIVER) {   // UI tests only (tests/driver.js); never set in normal use
    require(path.resolve(process.env.SAVANNA_TEST_DRIVER))({ places, sendBackup, keyring, speech, speak, readAloud, extensions, contextMenu, INST, instances, launched, installSite, tasks, clearBrowsing, history, resolveInput, toggleReader, togglePip, savePdf, saveShot, readingList, addToReading, maySleep, sleepTab, moveTabTo, newStack, toggleStack, setPinned, openOverview, reopenClosed, closedTabs, saveSession, store, perms, cards, icloudAutoCheck, passwords, wins, Win, bookmarks, shield, settings, setSettings, NEWTAB, drm: () => drmReady, checkUpdates, toggleDark: toggleDarkForSite, dock, downloadsState });
  }
});

