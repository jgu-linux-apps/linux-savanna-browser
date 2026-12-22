'use strict';
/* Linux Savanna Browser - main process.
   One BaseWindow per browser window: a WebContentsView for the toolbar/tab strip (ui/index.html)
   and one sandboxed WebContentsView per tab. Savanna's own pages live under savanna://. */
const {
  app, BaseWindow, WebContentsView, session, protocol, ipcMain, Menu, nativeTheme, clipboard,
  shell, dialog, net, Notification, desktopCapturer, screen, webFrameMain,
} = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const pkg = require('./package.json');
const store = require('./store');
const { settings, set: setSettings, SEARCH, onChange: onSettings } = require('./settings');
const i18n = require('./i18n');
const { t } = i18n;
const shield = require('./shield');
const { isPaymentPage } = require('./shieldSafe');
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
const pwtools = require('./pwtools');
const translator = require('./translate');

const NEWTAB = 'savanna://newtab/';
const PAGES = ['newtab', 'history', 'downloads', 'phishing', 'bookmarks', 'settings', 'passwords', 'cards', 'iphone', 'https-error', 'error'];
const SEED = crypto.randomBytes(4).readUInt32LE(0);
const asset = (f) => path.join(__dirname, 'assets', f);

protocol.registerSchemesAsPrivileged([
  { scheme: 'savanna', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setName('linux-savanna-browser');
if (process.env.SAVANNA_PROFILE) app.setPath('userData', path.resolve(process.env.SAVANNA_PROFILE));   // tests / separate profiles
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
const permissions = store.readJSON('permissions.json', {});  // "origin|perm" -> true/false
const hiddenItems = store.readJSON('hidden.json', {});        // host -> CSS selectors of items you hid (Distraction Control)
const saveHidden = () => store.saveSoon('hidden.json', () => hiddenItems);
const closedTabs = [];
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
  return SEARCH[settings.search].url.replace('%s', encodeURIComponent(s));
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
  const wc = liveWc(tab);
  if (!wc) return '';
  const u = wc.getURL();
  if (tab.errorFor && (u.startsWith('savanna://error') || u.startsWith('savanna://https-error'))) return tab.errorFor;
  if (u.startsWith(NEWTAB) || u === 'about:blank') return '';
  return u;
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
  const ASK = new Set(['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'midiSysex', 'openExternal', 'display-capture']);
  ses.setPermissionCheckHandler((wc, permission, origin) => {
    if (AUTO_ALLOW.has(permission)) return true;
    if (internal(origin)) return false;
    const key = `${origin}|${permission}`;
    return permissions[key] === true;
  });
  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    if (AUTO_ALLOW.has(permission)) return callback(true);
    const url = (details && (details.requestingUrl || details.securityOrigin)) || (wc && wc.getURL()) || '';
    if (internal(url) || !ASK.has(permission)) return callback(false);
    let origin; try { origin = new URL(url).origin; } catch { return callback(false); }
    const key = `${origin}|${permission}`;
    if (key in permissions) return callback(permissions[key]);
    const win = wc && winOf(wc);
    const what = t('perm_' + permission) || t('perm_other', permission);
    const r = await dialog.showMessageBox(win ? win.base : undefined, {
      type: 'question', buttons: [t('permDeny'), t('permAllow')], defaultId: 0, cancelId: 0,
      message: t('permAsk', new URL(origin).host), detail: what,
      checkboxLabel: isPrivate ? undefined : t('permRemember'), checkboxChecked: false,
    });
    const ok = r.response === 1;
    if (r.checkboxChecked && !isPrivate) {
      permissions[key] = ok;
      store.saveSoon('permissions.json', () => permissions);
    }
    callback(ok);
  });
  ses.setDisplayMediaRequestHandler((req, cb) => {
    desktopCapturer.getSources({ types: ['screen', 'window'] }).then((s) => cb(s[0] ? { video: s[0] } : {})).catch(() => cb({}));
  }, { useSystemPicker: true });

  ses.on('will-download', (_e, item, wc) => onDownload(item, wc));
  return ses;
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
function onDownload(item, wc) {
  const url = item.getURL();
  // "Save link as…" and "Ask where to save" leave the path empty, so Electron shows the save dialog
  if (saveAs.delete(url) || settings.downloadAsk) item.setSaveDialogOptions({ defaultPath: path.join(dlDir(), item.getFilename()) });
  else item.setSavePath(uniquePath(dlDir(), item.getFilename()));
  const ow = wc && !wc.isDestroyed() ? winOf(wc) : null;
  let host = ''; try { host = new URL(wc && !wc.isDestroyed() && /^https?:/.test(wc.getURL()) ? wc.getURL() : url).hostname.replace(/^www\./, ''); } catch {}
  const d = { id: ++dlSeq, name: item.getFilename(), path: '', state: 'progressing', received: 0, total: item.getTotalBytes(),
    url: /^https?:/.test(url) ? url : '', host, started: Date.now(), priv: !!(ow && ow.isPrivate) };
  downloads.unshift(d);
  dlItems.set(d.id, item);
  const push = () => { d.path = item.getSavePath(); d.name = d.path ? path.basename(d.path) : d.name; d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); broadcastDownloads(); };
  item.on('updated', (_e, state) => { d.state = state === 'interrupted' ? 'interrupted' : 'progressing'; push(); });
  item.once('done', (_e, state) => {
    dlItems.delete(d.id);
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

class Win {
  constructor({ isPrivate = false, urls = null, active = 0, bounds = null, groups = null, tabGroups = null } = {}) {
    this.isPrivate = isPrivate;
    // Tab groups (Safari style): null = the default "Tabs" group. Only the current group's tabs are shown;
    // tabs of the other groups stay loaded in the background.
    this.groups = Array.isArray(groups) ? groups.filter((g) => g && g.id && typeof g.name === 'string').map((g) => ({ id: String(g.id), name: g.name })) : [];
    this.group = null;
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
      webPreferences: { preload: path.join(__dirname, 'uiPreload.js'), sandbox: true, contextIsolation: true, partition: 'savanna-ui', spellcheck: false },
    });
    this.chrome.setBackgroundColor('#00000000');
    this.base.contentView.addChildView(this.chrome);
    this.chrome.webContents.loadFile(path.join(__dirname, 'ui', 'index.html'), { query: { private: isPrivate ? '1' : '0' } });
    this.chrome.webContents.on('before-input-event', (e, input) => handleKeys(e, input, this));
    this.chrome.webContents.once('did-finish-load', () => {
      this.ui('init', { strings: i18n.table(), private: isPrivate, version: pkg.version });
      this.pushState(); this.ui('downloads', downloadsState()); this.ui('maximized', this.base.isMaximized());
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

    this.base.on('resize', () => { this.hideStatus(); this.layout(); });
    for (const ev of ['maximize', 'unmaximize']) this.base.on(ev, () => { this.ui('maximized', this.base.isMaximized()); this.layout(); });
    this.base.on('enter-full-screen', () => { this.ui('fullscreen', true); this.layout(); });
    this.base.on('leave-full-screen', () => { this.htmlFs = false; this.ui('fullscreen', false); this.layout(); });
    this.base.on('focus', () => { lastFocused = this; });
    this.base.on('close', (e) => { if (mustConfirm([this])) { e.preventDefault(); confirmClose([this], () => this.base.close()); return; } this.onClose(); });
    this.base.on('closed', () => this.onClosed());
    wins.add(this);
    lastFocused = this;

    const list = urls && urls.length ? urls : [NEWTAB];
    const known = new Set(this.groups.map((g) => g.id));
    list.forEach((u, i) => {
      const g = tabGroups && known.has(tabGroups[i]) ? tabGroups[i] : null;
      this.addTab(u, { background: i !== Math.min(active, list.length - 1), group: g });
    });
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

  addTab(url, { background = false, index = null, webContents: wcExisting = null, webPreferences = null, group } = {}) {
    const prefs = {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      safeDialogs: true, spellcheck: true, session: this.ses, autoplayPolicy: 'document-user-activation-required',
    };
    const view = new WebContentsView(wcExisting ? { webContents: wcExisting } : { webPreferences: Object.assign({}, webPreferences || {}, prefs) });
    const tab = { id: nextTabId++, view, win: this, group: group === undefined ? this.group : group, title: '', favicon: null, loading: false, errorFor: null, audible: false, everShown: false };
    view.setBackgroundColor(BG());
    view.setVisible(false);
    this.base.contentView.addChildView(view);
    if (this.overlay) this.base.contentView.addChildView(this.chrome);
    const at = index == null ? (this.active && !background ? this.tabs.indexOf(this.active) + 1 : this.tabs.length) : index;
    this.tabs.splice(Math.min(at, this.tabs.length), 0, tab);
    wireTab(tab);
    tab.startUrl = url || '';   // getURL() stays empty until the first load commits
    if (url) view.webContents.loadURL(url).catch(() => {});
    if (!background || !this.active) this.activate(tab); else this.pushState();
    return tab;
  }

  activate(tab) {
    if (!tab || this.base.isDestroyed()) return;
    if (!liveWc(tab)) { if (this.tabs.includes(tab)) this.closeTab(tab); return; }
    if (this.active && this.active !== tab) { this.active.view.setVisible(false); this.hideStatus(); stopPick(this.active); }
    if (tab.group !== this.group) this.group = tab.group;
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
    const url = tab.view.webContents.getURL() || tab.startUrl || '';
    tab.wantAddress = !url || url.startsWith(NEWTAB);
    if (tab.wantAddress) this.focusAddress();
    else tab.view.webContents.focus();
    this.pushState();
    showPwPrompt(tab);
  }

  closeTab(tab) {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    const wc = liveWc(tab);
    const url = wc ? wc.getURL() : tab.lastUrl;
    if (!this.isPrivate && url && !url.startsWith(NEWTAB)) { closedTabs.push(url); if (closedTabs.length > 25) closedTabs.shift(); }
    this.tabs.splice(i, 1);
    try { this.base.contentView.removeChildView(tab.view); } catch {}
    if (tab.wcId != null) shield.resetStats(tab.wcId);
    if (wc) wc.close();
    if (!this.tabs.length) { this.base.close(); return; }
    if (this.active === tab) {
      // stay in the same group: the neighbour in that group, or a new tab when it was the group's last one
      const vis = this.visible();
      if (!vis.length) { this.addTab(NEWTAB); return; }
      const after = this.tabs.slice(i).find((x) => x.group === this.group);
      this.activate(after || vis[vis.length - 1]);
    } else this.pushState();
  }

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
    tab.group = id;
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
    const keep = this.tabs.filter((x) => { const wc = liveWc(x); const u = wc && wc.getURL(); return u && !u.startsWith(NEWTAB); });
    return { urls: keep.map((x) => liveWc(x).getURL()), active: Math.max(0, keep.indexOf(this.active)),
      groups: this.groups, tabGroups: keep.map((x) => x.group) };
  }

  pushState() {
    if (this._pending) return;
    this._pending = true;
    setImmediate(() => {
      this._pending = false;
      if (this.base.isDestroyed()) return;
      const a = this.active;
      if (a && !liveWc(a)) { if (this.tabs.includes(a)) this.closeTab(a); else this.active = null; return; }
      const wc = a && a.view.webContents;
      const url = a ? displayUrl(a) : '';
      const info = a ? shield.info(wc.id, wc.getURL()) : null;
      this.ui('state', {
        tabs: this.visible().filter(liveWc).map((x) => ({
          id: x.id, title: x.title || displayUrl(x) || t('newTab'), favicon: x.favicon, loading: x.loading,
          audible: x.audible, muted: liveWc(x).isAudioMuted(),
        })),
        active: a ? a.id : null,
        group: { id: this.group, name: this.group ? this.groupName(this.group) : '' },
        url, internal: a ? internal(wc.getURL()) && !a.errorFor : false,
        canBack: a ? wc.navigationHistory.canGoBack() : false,
        canForward: a ? wc.navigationHistory.canGoForward() : false,
        loading: a ? a.loading : false,
        secure: url.startsWith('https://'), insecure: url.startsWith('http://'),
        bookmarked: url ? !!bookmarks.findByUrl(url) : false,
        shield: info ? { count: info.count, on: info.enabled && info.available && !info.siteAllowed && info.applicable } : null,
        bar: settings.bookmarksBar ? bookmarks.get().bar.children.map(slimNode) : null,
        zoom: a ? Math.round(wc.getZoomFactor() * 100) : 100,
        translate: a ? trBadge(a) : null,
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
    if (this.isPrivate) this.ses.clearStorageData().catch(() => {});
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

function slimNode(n) {
  return n.type === 'folder' ? { id: n.id, type: 'folder', title: n.title } : { id: n.id, type: 'url', title: n.title, url: n.url };
}

// ---------------------------------------------------------------- tab wiring
function wireTab(tab) {
  const wc = tab.view.webContents;
  const win = () => tab.win;
  const push = () => win().pushState();
  tab.wcId = wc.id;
  // the page went away without closeTab(): drop the tab at once, like a normal close, so nothing walks over it
  wc.once('destroyed', () => { const w = win(); if (w && !w.base.isDestroyed() && w.tabs.includes(tab)) w.closeTab(tab); });
  wc.on('did-navigate', (_e, url) => { tab.lastUrl = url; });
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
  wc.on('did-stop-loading', () => { tab.loading = false; push(); });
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
  wc.on('render-process-gone', () => { tab.errorFor = wc.getURL(); tab.loading = false; push(); });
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
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } },
      };
    }
    const background = d.disposition === 'background-tab';
    return {
      action: 'allow',
      // a tab opened by a page is a tab of its own: closing the page that opened it must not close it too
      // (Electron closes windows from window.open together with their opener unless told otherwise)
      outlivesOpener: true,
      createWindow: (options) => {
        const t2 = win().addTab(null, { background, webContents: options.webContents || null, webPreferences: options.webPreferences });
        return t2.view.webContents;
      },
    };
  });
  wc.on('did-create-window', (child) => {
    child.webContents.on('did-start-navigation', (d) => signInUa(child.webContents, d));
    child.webContents.on('context-menu', (_e, p) => contextMenu(null, p, child.webContents));
    child.webContents.setWindowOpenHandler((d) => { const w = win(); if (guardScheme(null, d.url)) w.addTab(d.url); return { action: 'deny' }; });
  });
}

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
      checked: it.type === 'checkbox' ? !!it.checked : undefined, submenu: it.submenu ? conv(it.submenu) : undefined,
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
    items.push({ label: t('openLinkNewTab'), click: () => w.addTab(p.linkURL, { background: true }) });
    items.push({ label: t('openLinkPrivate'), click: () => new Win({ isPrivate: true, urls: [p.linkURL] }) });
    items.push({ label: t('copyLink'), click: () => clipboard.writeText(p.linkURL) });
    items.push({ label: t('bookmarkLink'), click: () => { try { bookmarks.add({ parentId: 'other', title: p.linkText || p.linkURL, url: p.linkURL }); } catch {} } });
    items.push({ label: t('saveLink'), click: () => { saveAs.add(p.linkURL); wc.downloadURL(p.linkURL); } });
    sep();
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push({ label: t('openImage'), click: () => w.addTab(p.srcURL, { background: true }) });
    items.push({ label: t('saveImage'), click: () => { saveAs.add(p.srcURL); wc.downloadURL(p.srcURL); } });
    items.push({ label: t('copyImage'), click: () => wc.copyImageAt(p.x, p.y) });
    items.push({ label: t('copyImageAddress'), click: () => clipboard.writeText(p.srcURL) });
    sep();
  }
  if (p.isEditable) {
    items.push({ label: t('cut'), role: 'cut', enabled: p.editFlags.canCut });
    items.push({ label: t('copy'), role: 'copy', enabled: p.editFlags.canCopy });
    items.push({ label: t('paste'), role: 'paste', enabled: p.editFlags.canPaste });
    items.push({ label: t('selectAll'), role: 'selectAll' });
    if (p.misspelledWord && p.dictionarySuggestions.length) {
      sep();
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    }
    sep();
  } else if (p.selectionText) {
    const sel = p.selectionText.trim();
    items.push({ label: t('copy'), role: 'copy' });
    items.push({ label: t('searchFor', sel.length > 30 ? sel.slice(0, 30) + '…' : sel), click: () => w.addTab(SEARCH[settings.search].url.replace('%s', encodeURIComponent(sel))) });
    if (tab && w) items.push({ label: t('trSelection'), click: () => translateSelection(w, tab, sel, p) });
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
  const lower = k.length === 1 ? k.toLowerCase() : k;
  if (ctrl && !alt) {
    if (lower === 't' && !shift) return run(() => w.addTab(NEWTAB));
    if (lower === 't' && shift) return run(() => reopenClosed(w));
    if (lower === 'w' || k === 'F4') return run(() => tab && w.closeTab(tab));
    if (lower === 'n' && !shift) return run(() => new Win());
    if (lower === 'n' && shift) return run(() => new Win({ isPrivate: true }));
    if (lower === 'l') return run(() => w.focusAddress());
    if (lower === 'r' || k === 'F5') return run(() => wc && (shift || k === 'F5' ? wc.reloadIgnoringCache() : wc.reload()));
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
      return run(() => { const vis = w.visible(); const i = vis.indexOf(tab); w.activate(vis[(i + dir + vis.length) % vis.length]); });
    }
    if (/^[1-9]$/.test(k)) return run(() => { const vis = w.visible(); w.activate(k === '9' ? vis[vis.length - 1] : vis[Number(k) - 1] || tab); });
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

function reopenClosed(w) {
  const url = closedTabs.pop();
  if (url) w.addTab(url);
}

function openPage(w, url) {
  const existing = w.visible().find((x) => x.view.webContents.getURL().startsWith(url));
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

function mainMenu(w, x, y) {
  const tab = w.active, wc = tab && tab.view.webContents;
  const tpl = [
    ...(update.latest ? [{ label: t('updateTo', update.latest.version), click: () => openPage(w, 'savanna://settings/#updates') }, { type: 'separator' }] : []),
    { label: t('newTab'), accelerator: 'Ctrl+T', click: () => w.addTab(NEWTAB) },
    { label: t('newWindow'), accelerator: 'Ctrl+N', click: () => new Win() },
    { label: t('newPrivateWindow'), accelerator: 'Ctrl+Shift+N', click: () => new Win({ isPrivate: true }) },
    { label: t('reopenTab'), accelerator: 'Ctrl+Shift+T', enabled: closedTabs.length > 0, click: () => reopenClosed(w) },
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
    { label: t('iphoneMenu'), click: () => openPage(w, 'savanna://iphone/') },
    { label: t('downloads'), accelerator: 'Ctrl+J', click: () => openPage(w, 'savanna://downloads/') },
    { type: 'separator' },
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
    { type: 'separator' },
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
  if (process.env.SAVANNA_TEST_DRIVER) return;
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
ipcMain.on('ui:close', (e, id) => { const w = W(e); const tab = w && w.tabs.find((x) => x.id === id); if (tab) w.closeTab(tab); });
ipcMain.on('ui:moveTab', (e, id, index) => {
  const w = W(e); if (!w) return;
  const vis = w.visible();
  const tab = vis.find((x) => x.id === id); if (!tab) return;
  const from = vis.indexOf(tab);
  const target = vis[Math.max(0, Math.min(index, vis.length - 1))];
  if (!target || target === tab) return;
  w.tabs.splice(w.tabs.indexOf(tab), 1);
  const at = w.tabs.indexOf(target);
  w.tabs.splice(from < index ? at + 1 : at, 0, tab);   // moving right lands after the target, left before it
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
    { label: t('tgMoveTo'), submenu: [
      ...[{ id: null, name: t('tgDefault') }, ...w.groups].filter((g) => g.id !== tab.group).map((g) => ({ label: g.name, click: () => w.moveToGroup(tab, g.id) })),
      { type: 'separator' },
      { label: t('tgNewEllipsis'), click: () => w.askName({ title: t('tgNameTitle'), ok: t('tgCreate'), value: t('tgDefaultName', w.groups.length + 1),
        done: (name) => { if (name == null) return; const g = w.newGroup(name, false); w.moveToGroup(tab, g.id); } }) },
    ] },
    { type: 'separator' },
    { label: t('closeTab'), accelerator: 'Ctrl+W', click: () => w.closeTab(tab) },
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
  let items = [...bm, ...hist.slice(0, 6 - Math.min(bm.length, 3))];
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
  if (!settings.cardAutofill || !secureFrame(e) || !tabOf(e.sender)) return [];
  return cards.list().map((c) => ({ id: c.id, label: `${c.nickname || c.brand} •••• ${c.last4}`,
    exp: `${String(c.expMonth).padStart(2, '0')}/${String(c.expYear).slice(-2)}`, holder: c.holder }));
});
ipcMain.handle('page:cardFill', async (e, id) => {
  if (!settings.cardAutofill || !secureFrame(e) || !tabOf(e.sender)) return null;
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
  tab.pwChosen = { id, site: shield.site(new URL(o).hostname), t: Date.now() };
});
ipcMain.handle('page:pwChosenFill', async (e) => {
  const o = frameOrigin(e); const tab = tabOf(e.sender);
  const c = tab && tab.pwChosen;
  if (!o || !c || Date.now() - c.t > 180000 || shield.site(new URL(o).hostname) !== c.site) return null;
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

ipcMain.on('page:config', (e) => {
  let top = '';
  try { top = e.senderFrame.top.url; } catch {}
  const s = shield.site(shield.hostOf(top));
  const seed = (SEED ^ crypto.createHash('sha1').update(s).digest().readUInt32LE(0)) >>> 0;
  const signin = shield.isSignInHost(top) || shield.isSignInHost(e.senderFrame && e.senderFrame.url);   // keep Google sign-in untouched
  const host = shield.hostOf(top);
  const hide = !e.senderFrame.parent && /^https?:/.test(top) && Array.isArray(hiddenItems[host]) ? hiddenItems[host] : [];
  e.returnValue = { hide, gpc: settings.gpc && !signin, fp: settings.fingerprint && !!s && !internal(top) && !signin, seed, dark: !!s && /^https?:/.test(top) && darkForUrl(top) && !signin,
    pw: /^https?:/.test(e.senderFrame.url || '') && (settings.autofillPasswords || settings.savePasswords),
    str: { strong: t('pwStrong'), otpFill: t('otpFill'), otpHead: t('otpHead') },
    shown: (() => { const tb = tabOf(e.sender); return !tb || tb.everShown !== false; })() };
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
page('settings:get', () => ({ settings, search: Object.fromEntries(Object.entries(SEARCH).map(([k, v]) => [k, v.name])) }));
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
page('icloud:login', async (_e, appleId, password) => {
  appleId = String(appleId || '').trim();
  if (!appleId || !password) return { ok: false, error: 'missing' };
  const r = await icloud.connect(appleId, String(password));
  if (r.ok) setSettings({ icloudAppleId: appleId });
  return r;
});
page('icloud:verify', async (_e, code) => icloud.verify(String(code || '').replace(/\D/g, '')));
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
page('icloud:logout', () => { icloud.logout(icloudSession()); setSettings({ icloudAppleId: '' }); return true; });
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
const profileFile = () => { const d = path.join(store.dir(), 'profile-backup'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return path.join(d, 'Savanna Profile.savanna'); };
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
    permissions,
  };
}
let backupRunning = null;
function backupProfile({ upload = settings.profileUploadICloud } = {}) {
  if (backupRunning) return backupRunning;
  backupRunning = (async () => {
    const key = await profileKey();
    if (!key) throw new Error('no-profile');
    const snap = await profileSnapshot();
    const buf = profile.encrypt(snap, key, { created: snap.created, app: pkg.version });
    profile.writeFile(profileFile(), buf);
    const out = { local: true, uploaded: null, created: snap.created, summary: profile.summary(snap) };
    snap.passwords.length = 0;
    snap.cards.length = 0;
    setSettings({ profileLastBackup: snap.created });
    if (upload && settings.icloudAppleId && icloud.available()) {
      const r = await icloud.profileUpload(settings.icloudAppleId, profileFile());
      out.uploaded = r.ok ? true : r.error || 'error';
      if (r.ok) setSettings({ profileLastUpload: Date.now() });
    }
    return out;
  })().finally(() => { backupRunning = null; });
  return backupRunning;
}
function scheduleProfileBackups() {
  if (process.env.SAVANNA_TEST_DRIVER) return;
  const tick = () => {
    if (settings.profileEnabled && Date.now() - settings.profileLastBackup > 20 * 3600 * 1000) backupProfile().catch((e) => console.warn('[profile]', e.message));
  };
  setTimeout(tick, 5 * 60 * 1000);
  setInterval(tick, 3 * 3600 * 1000);
}
page('profile:status', async () => {
  await passwords.init();
  let icloudInfo = null;
  if (settings.icloudAppleId && icloud.available() && icloud.state() === 'ready') {
    const r = await icloud.profileInfo(settings.icloudAppleId);
    icloudInfo = r.ok ? r : null;
  }
  return { enabled: settings.profileEnabled && !!(await profileKey()), lastBackup: settings.profileLastBackup, lastUpload: settings.profileLastUpload,
    upload: settings.profileUploadICloud, icloud: { appleId: settings.icloudAppleId, state: icloud.state(), available: icloud.available(), file: icloudInfo },
    keyring: passwords.status().available };
});
page('profile:setup', async (_e, password) => {
  if (String(password || '').length < 10) throw new Error('short-password');
  await saveProfileKey(await profile.newKey(password));
  setSettings({ profileEnabled: true });
  return backupProfile();
});
page('profile:backupNow', () => backupProfile());
page('profile:setUpload', (_e, on) => setSettings({ profileUploadICloud: !!on }));
page('profile:saveAs', async (e) => {
  await backupProfile({ upload: false });
  const w = winOf(e.sender);
  const target = process.env.SAVANNA_TEST_PROFILE_SAVEAS || (await dialog.showSaveDialog(w ? w.base : undefined, {
    defaultPath: path.join(app.getPath('documents'), 'Savanna Profile.savanna'), filters: [{ name: 'Savanna profile', extensions: ['savanna'] }] })).filePath;
  if (!target) return null;
  fs.copyFileSync(profileFile(), target);
  fs.chmodSync(target, 0o600);
  return { file: path.basename(target) };
});
page('profile:disable', async () => {
  await keyring.deleteKey('profile-key');
  try { fs.rmSync(profileFile(), { force: true }); } catch {}
  setSettings({ profileEnabled: false, profileLastBackup: 0 });
  return true;
});
let restoreBuf = null, restoreData = null, restorePassword = null;
page('profile:openFile', async (e) => {
  const w = winOf(e.sender);
  const f = process.env.SAVANNA_TEST_PROFILE_OPEN || (await dialog.showOpenDialog(w ? w.base : undefined, { properties: ['openFile'],
    filters: [{ name: 'Savanna profile', extensions: ['savanna'] }] })).filePaths?.[0];
  if (!f) return null;
  restoreBuf = fs.readFileSync(f);
  const { header } = profile.readHeader(restoreBuf);
  return { ok: true, created: header.created, app: header.app, source: 'file' };
});
page('profile:openICloud', async () => {
  const dest = path.join(icloudCache(), 'profile.savanna');
  const r = await icloud.profileDownload(settings.icloudAppleId, dest);
  if (!r.ok) return r;
  restoreBuf = fs.readFileSync(dest);
  fs.rmSync(dest, { force: true });
  const { header } = profile.readHeader(restoreBuf);
  return { ok: true, created: header.created, app: header.app, source: 'icloud' };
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
    for (const [k, v] of Object.entries(d.permissions || {})) if (!(k in permissions) && typeof v === 'boolean') permissions[k] = v;
    store.saveSoon('permissions.json', () => permissions);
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
  }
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
page('clearData', async () => {
  const ses = session.fromPartition('persist:savanna');
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  history.clear(); saveHistory();
  closedTabs.length = 0;
  return true;
});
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
let lastDarkMode = settings.darkMode;
let lastLists = `${settings.shieldPolish}|${settings.shieldCookies}`, lastPhishing = settings.phishing;
onSettings(() => {
  if (`${settings.shieldPolish}|${settings.shieldCookies}` !== lastLists) { lastLists = `${settings.shieldPolish}|${settings.shieldCookies}`; shield.rebuild().then(() => broadcastPages('settings-changed')); }
  if (settings.phishing !== lastPhishing) { lastPhishing = settings.phishing; if (settings.phishing) shield.loadPhishing().then(() => broadcastPages('settings-changed')).catch(() => {}); }
  if (settings.darkMode !== lastDarkMode) { lastDarkMode = settings.darkMode; applyDarkEverywhere(); }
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
  saveSession();
  passwords.flush();
  cards.flush();
  store.flushAll([['history.json', () => Object.fromEntries(history)], ['stats.json', () => stats], ['settings.json', () => settings],
    ['bookmarks.json', () => bookmarks.get()], ['permissions.json', () => permissions], ['hidden.json', () => hiddenItems], ['downloads.json', dlSnapshot]]);
});
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());   // no <webview> anywhere
});

app.whenReady().then(async () => {
  updateDock(downloadsState());   // registers the dock's right-click menu (Downloads folder) right away
  i18n.setLanguage(settings.language, app.getLocale());
  translator.init({ dir: path.join(app.getPath('userData'), 'translations'), fetch: (u, o) => net.fetch(u, o), keyring, settings, uiLang: () => i18n.lang(), ua: `linux-savanna-browser/${pkg.version} (+https://github.com/jgu-linux-apps/linux-savanna-browser)`, fixture: process.env.SAVANNA_TRANSLATE_FIXTURE || '' });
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
  const argvUrls = urlsFromArgv(process.argv);
  const once = store.readJSON('restore-once.json', false);
  if (once) { try { fs.rmSync(path.join(store.dir(), 'restore-once.json')); } catch {} }
  const saved = settings.restoreSession || once ? store.readJSON('session.json', []) : [];
  if (process.argv.includes('--private')) new Win({ isPrivate: true, urls: argvUrls });
  else if (saved.length && !argvUrls.length) saved.forEach((s) => new Win({ urls: s.urls, active: s.active, groups: s.groups, tabGroups: s.tabGroups }));
  else new Win({ urls: argvUrls });
  scheduleUpdateChecks();
  scheduleProfileBackups();
  if (!process.env.SAVANNA_TEST_DRIVER) { setTimeout(icloudAutoCheck, 60000); setInterval(icloudAutoCheck, 30 * 60 * 1000); }
  if (process.env.SAVANNA_TEST_DRIVER) {   // UI tests only (tests/driver.js); never set in normal use
    require(path.resolve(process.env.SAVANNA_TEST_DRIVER))({ cards, icloudAutoCheck, passwords, wins, Win, bookmarks, shield, settings, setSettings, NEWTAB, drm: () => drmReady, checkUpdates, toggleDark: toggleDarkForSite, dock, downloadsState });
  }
});

