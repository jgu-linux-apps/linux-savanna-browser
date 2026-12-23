'use strict';
// Runs before the scripts of an extension: in its service worker and in its own pages (popup, options). Electron has only
// part of the chrome.* API; toolbar buttons, tabs, windows, context menus, synced storage and notifications are added
// here and answered by extensions.js. Web pages never get any of this.
const { contextBridge, ipcRenderer } = require('electron');

/*sync-begin*/
// Also written into the unpacked copy of an extension as its first content script (extensions.js), so it needs nothing from outside.
function syncStorage() {
  const c = globalThis.chrome;
  if (!c || !c.storage || !c.storage.local || globalThis.__savannaSync) return;
  Object.defineProperty(globalThis, '__savannaSync', { value: 1 });
  const events = {};
  const event = (name) => {
    const set = new Set();
    events[name] = (...a) => { for (const f of [...set]) try { f(...a); } catch (x) { console.error(x); } };
    return { addListener: (f) => { if (typeof f === 'function') set.add(f); }, removeListener: (f) => set.delete(f), hasListener: (f) => set.has(f), hasListeners: () => set.size > 0 };
  };
  const both = (fn) => (...a) => {
    const done = typeof a[a.length - 1] === 'function' ? a.pop() : null, p = Promise.resolve().then(() => fn(...a));
    if (!done) return p;
    p.then((v) => done(v), (x) => { console.warn(String(x && x.message || x)); done(); });
  };
  const over = (key, own) => { const n = {}, old = c[key]; for (const k of Object.keys(old)) try { n[k] = old[k]; } catch { /* not available here */ } Object.defineProperty(c, key, { value: Object.assign(n, own), configurable: true, enumerable: true, writable: true }); };
  // storage.sync: kept on this computer, beside storage.local, under keys of its own
  const local = c.storage && c.storage.local;
  if (local) {
    const P = '\u0001sync:', strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith(P)).map(([k, v]) => [k.slice(P.length), v]));
    const plain = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith(P)));
    const raw = { get: local.get.bind(local), set: local.set.bind(local), remove: local.remove.bind(local) };
    const changed = event('storage.onChanged'), syncChanged = event('sync.onChanged'), localChanged = event('local.onChanged');
    c.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return events['storage.onChanged'](ch, area);
      const s = strip(ch), l = plain(ch);
      if (Object.keys(s).length) { events['storage.onChanged'](s, 'sync'); events['sync.onChanged'](s, 'sync'); }
      if (Object.keys(l).length) { events['storage.onChanged'](l, 'local'); events['local.onChanged'](l, 'local'); }
    });
    const area = (own, other, onChanged, extra) => Object.assign({
      get: both(async (q) => {
        if (q == null) return own(await raw.get(null));
        const def = typeof q === 'string' || Array.isArray(q) ? {} : q, keys = typeof q === 'string' ? [q] : Array.isArray(q) ? q : Object.keys(q);
        return Object.assign({}, def, own(await raw.get(keys.map(other))));
      }),
      set: both((o) => raw.set(Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [other(k), v])))),
      remove: both((k) => raw.remove([].concat(k).map(other))),
      clear: both(async () => raw.remove(Object.keys(own(await raw.get(null))).map(other))),
      getKeys: both(async () => Object.keys(own(await raw.get(null)))),
      getBytesInUse: both(async (k) => { const all = own(await raw.get(null)); return JSON.stringify(k == null ? all : Object.fromEntries([].concat(k).filter((x) => x in all).map((x) => [x, all[x]]))).length; }),
      setAccessLevel: both(async () => {}), onChanged,
    }, extra);
    over('storage', {
      sync: area(strip, (k) => P + k, syncChanged, { QUOTA_BYTES: 102400, QUOTA_BYTES_PER_ITEM: 8192, MAX_ITEMS: 512, MAX_WRITE_OPERATIONS_PER_HOUR: 1800, MAX_WRITE_OPERATIONS_PER_MINUTE: 120 }),
      local: area(plain, (k) => k, localChanged, { QUOTA_BYTES: 10485760 }),
      managed: { get: both(async (q) => (q && typeof q === 'object' && !Array.isArray(q) ? Object.assign({}, q) : {})), onChanged: event('managed.onChanged') },
      onChanged: changed,
    });
  }
  if (!c.extension) Object.defineProperty(c, 'extension', { value: { inIncognitoContext: false, getURL: (p) => c.runtime.getURL(p || '') }, configurable: true, enumerable: true, writable: true });
  try { if (globalThis.browser !== c) Object.defineProperty(globalThis, 'browser', { value: c, configurable: true, writable: true }); } catch { /* fixed by the engine */ }
}
/*sync-end*/

/* the function below is copied into the extension's own world, so it must not use anything from outside */
function patch(bridge, info) {
  const c = globalThis.chrome;
  if (!c || !c.runtime || globalThis.__savannaApi) return;
  Object.defineProperty(globalThis, '__savannaApi', { value: 1 });
  const events = {};
  const event = (name) => {
    const set = new Set();
    const e = { addListener: (f) => { if (typeof f === 'function') set.add(f); }, removeListener: (f) => set.delete(f), hasListener: (f) => set.has(f), hasListeners: () => set.size > 0 };
    events[name] = (...a) => { for (const f of [...set]) try { f(...a); } catch (x) { console.error(x); } };
    return e;
  };
  // removed by the user: chrome.storage is not part of the data Electron can clear
  events['savanna.wipe'] = () => { const s = c.storage, all = () => Promise.allSettled([s.local.clear(), s.sync.clear(), s.session && s.session.clear()]);
    all().then(() => new Promise((r) => setTimeout(r, 120))).then(all).then(() =>   // twice: its own listeners may write once more
      bridge.call('savanna.wiped', [])); };
  bridge.on((name, args) => { if (events[name]) events[name](...args); });
  // both styles: a promise, or a callback as the last argument (with chrome.runtime.lastError left empty)
  const both = (fn) => (...a) => {
    const done = typeof a[a.length - 1] === 'function' ? a.pop() : null, p = Promise.resolve().then(() => fn(...a));
    if (!done) return p;
    p.then((v) => done(v), (x) => { console.warn(String(x && x.message || x)); done(); });
  };
  const call = (name) => both((...a) => bridge.call(name, a));
  const put = (key, v) => { try { Object.defineProperty(c, key, { value: v, configurable: true, enumerable: true, writable: true }); } catch { /* fixed by the engine */ } };
  const over = (key, own) => { const n = {}, old = c[key]; if (old) for (const k of Object.keys(old)) try { n[k] = old[k]; } catch { /* not available here */ } put(key, Object.assign(n, own)); };

  const img = async (d) => {
    const one = d && d.imageData && (typeof ImageData !== 'undefined' && d.imageData instanceof ImageData ? d.imageData : Object.values(d.imageData).sort((a, b) => b.width - a.width)[0]);
    return Object.assign({}, { tabId: d && d.tabId, path: d && d.path }, one ? { image: { width: one.width, height: one.height, data: new Uint8Array(one.data.buffer) } } : {});
  };
  const action = { onClicked: event('action.onClicked'), onUserSettingsChanged: event('action.onUserSettingsChanged'), getUserSettings: both(async () => ({ isOnToolbar: true })), setIcon: both(async (d) => bridge.call('action.setIcon', [await img(d)])) };
  for (const k of ['setBadgeText', 'getBadgeText', 'setBadgeBackgroundColor', 'getBadgeBackgroundColor', 'setBadgeTextColor', 'setTitle', 'getTitle', 'setPopup', 'getPopup', 'enable', 'disable', 'isEnabled', 'openPopup']) action[k] = call('action.' + k);
  if (info.mv === 3) put('action', action); else { put('browserAction', action); put('pageAction', Object.assign({ show: call('action.enable'), hide: call('action.disable') }, action)); }

  const tabs = { TAB_ID_NONE: -1, TabStatus: { LOADING: 'loading', COMPLETE: 'complete', UNLOADED: 'unloaded' } };
  for (const k of ['query', 'get', 'getCurrent', 'create', 'update', 'remove', 'duplicate', 'reload', 'move', 'goBack', 'goForward', 'captureVisibleTab']) tabs[k] = call('tabs.' + k);
  for (const k of ['onCreated', 'onUpdated', 'onActivated', 'onRemoved', 'onMoved', 'onReplaced', 'onHighlighted', 'onAttached', 'onDetached', 'onZoomChange']) tabs[k] = event('tabs.' + k);
  over('tabs', tabs);
  const windows = { WINDOW_ID_NONE: -1, WINDOW_ID_CURRENT: -2 };
  for (const k of ['get', 'getCurrent', 'getLastFocused', 'getAll', 'create', 'update', 'remove']) windows[k] = call('windows.' + k);
  for (const k of ['onCreated', 'onRemoved', 'onFocusChanged', 'onBoundsChanged']) windows[k] = event('windows.' + k);
  put('windows', windows);

  let seq = 0;
  const menuClicks = new Map(), clicked = event('contextMenus.onClicked'), fire = events['contextMenus.onClicked'];
  events['contextMenus.onClicked'] = (i, t) => { fire(i, t); const f = menuClicks.get(i.menuItemId); if (f) f(i, t); };
  const menus = {
    onClicked: clicked, ACTION_MENU_TOP_LEVEL_LIMIT: 6,
    create: (o, done) => { const { onclick, ...d } = o || {}; if (d.id == null) d.id = `auto-${Date.now()}-${++seq}`; if (onclick) menuClicks.set(d.id, onclick); bridge.call('contextMenus.create', [d]).then(() => done && done(), () => done && done()); return d.id; },
    update: both((id, o) => { const { onclick, ...d } = o || {}; if (onclick) menuClicks.set(id, onclick); return bridge.call('contextMenus.update', [id, d]); }),
    remove: call('contextMenus.remove'), removeAll: call('contextMenus.removeAll'),
  };
  if (info.perms.includes('contextMenus')) put('contextMenus', menus);

  const notes = { onClicked: event('notifications.onClicked'), onClosed: event('notifications.onClosed'), onButtonClicked: event('notifications.onButtonClicked'), getAll: both(async () => ({})), getPermissionLevel: both(async () => 'granted'), update: both(async () => false), clear: call('notifications.clear'),
    create: both((id, o) => { if (typeof id !== 'string') { o = id; id = `n-${Date.now()}-${++seq}`; } return bridge.call('notifications.create', [id || `n-${Date.now()}`, { title: String(o && o.title || ''), message: String(o && o.message || '') }]); }) };
  if (info.perms.includes('notifications')) put('notifications', notes);
  if (!c.commands) put('commands', { getAll: both(async () => []), onCommand: event('commands.onCommand') });
  if (!c.permissions) put('permissions', { contains: call('permissions.contains'), getAll: call('permissions.getAll'), request: call('permissions.contains'), remove: both(async () => false), onAdded: event('permissions.onAdded'), onRemoved: event('permissions.onRemoved') });
  if (info.perms.includes('webNavigation')) {
    const tests = { hostEquals: (u, v) => u.hostname === v, hostSuffix: (u, v) => u.hostname.endsWith(v), hostPrefix: (u, v) => u.hostname.startsWith(v), hostContains: (u, v) => ('.' + u.hostname).includes(v), schemes: (u, v) => v.includes(u.protocol.slice(0, -1)), pathEquals: (u, v) => u.pathname === v, pathPrefix: (u, v) => u.pathname.startsWith(v), pathSuffix: (u, v) => u.pathname.endsWith(v), pathContains: (u, v) => u.pathname.includes(v), urlEquals: (u, v) => u.href === v, urlPrefix: (u, v) => u.href.startsWith(v), urlContains: (u, v) => u.href.includes(v), urlMatches: (u, v) => new RegExp(v).test(u.href) };
    const fits = (url, filter) => { if (!filter || !filter.url || !filter.url.length) return true; let u; try { u = new URL(url); } catch { return false; } return filter.url.some((f) => Object.entries(f).every(([k, v]) => !tests[k] || tests[k](u, v))); };
    const nav = { getFrame: call('webNavigation.getFrame'), getAllFrames: call('webNavigation.getAllFrames') };
    for (const k of ['onBeforeNavigate', 'onCommitted', 'onDOMContentLoaded', 'onCompleted', 'onErrorOccurred', 'onHistoryStateUpdated', 'onReferenceFragmentUpdated', 'onCreatedNavigationTarget', 'onTabReplaced']) {
      const e = event('webNavigation.' + k), own = new Map();
      nav[k] = Object.assign({}, e, { addListener: (f, filter) => { const g = (d) => { if (fits(d.url, filter)) f(d); }; own.set(f, g); e.addListener(g); }, removeListener: (f) => { e.removeListener(own.get(f)); own.delete(f); }, hasListener: (f) => own.has(f) });
    }
    put('webNavigation', nav);
  }
  over('extension', { isAllowedFileSchemeAccess: both(async () => false), isAllowedIncognitoAccess: both(async () => false), getURL: (p) => c.runtime.getURL(p || '') });
  if (info.perms.includes('fontSettings')) put('fontSettings', { getFontList: both(async () => []) });
  // the content script above must be there before the extension's own files; it stays out of what the extension is told
  if (info.shim && c.scripting) {
    const F = info.shim, sc = c.scripting, raw = Object.fromEntries(['executeScript', 'registerContentScripts', 'updateContentScripts', 'getRegisteredContentScripts'].filter((k) => sc[k]).map((k) => [k, sc[k].bind(sc)]));
    const add = (l) => (l || []).map((x) => (x.js && x.js.length && x.world !== 'MAIN' ? Object.assign({}, x, { js: [F, ...x.js.filter((y) => y !== F)] }) : x));
    const own = { executeScript: (o, ...r) => raw.executeScript(o && o.files && o.world !== 'MAIN' ? Object.assign({}, o, { files: [F, ...o.files] }) : o, ...r) };
    if (raw.registerContentScripts) own.registerContentScripts = (l, ...r) => raw.registerContentScripts(add(l), ...r);
    if (raw.updateContentScripts) own.updateContentScripts = (l, ...r) => raw.updateContentScripts(add(l), ...r);
    if (raw.getRegisteredContentScripts) own.getRegisteredContentScripts = both(async (f) => (await raw.getRegisteredContentScripts(...(f ? [f] : []))).map((x) => (x.js ? Object.assign({}, x, { js: x.js.map((y) => y.replace(/^\//, '')).filter((y) => y !== F) }) : x)));
    over('scripting', own);
  }
  // the engine loads extensions afresh at every start and reports neither; extensions.js sends them by Chrome's rules
  over('runtime', { onInstalled: event('runtime.onInstalled'), onStartup: event('runtime.onStartup'), openOptionsPage: call('runtime.openOptionsPage'), setUninstallURL: both(async () => {}), requestUpdateCheck: both(async () => ({ status: 'no_update' })) });
  // newer Chromium has the same thing under a second name, and some extensions prefer it
  try { Object.defineProperty(globalThis, 'browser', { value: c, configurable: true, writable: true }); } catch { /* fixed by the engine */ }
}

const start = () => {
  const info = ipcRenderer.sendSync('ext:info');
  if (!info) return;
  const list = [];
  ipcRenderer.on('ext:event', (_e, name, args) => { for (const f of list) f(name, args); });
  contextBridge.executeInMainWorld({ func: syncStorage });
  contextBridge.executeInMainWorld({ func: patch, args: [{ call: (name, args) => ipcRenderer.invoke('ext:call', String(name), args), on: (f) => { list.push(f); } }, info] });
};
if (typeof location === 'undefined' || location.protocol === 'chrome-extension:') try { start(); } catch (e) { console.warn('[savanna] extension api', e && e.message); }
