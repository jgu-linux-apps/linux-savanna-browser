'use strict';
// Savanna Shield: ad/tracker blocking (Ghostery engine with EasyList/EasyPrivacy-based lists),
// HTTPS-only upgrades, tracking-parameter stripping, third-party cookie blocking and the GPC header.
// Electron allows only ONE listener per webRequest event and session, so everything lives in one
// handler per event and the Ghostery blocker is called from inside it.
const fs = require('fs');
const path = require('path');
const { webContents, ipcMain } = require('electron');
const { settings } = require('./settings');
const { readJSON, saveSoon, dir } = require('./store');
const { isSafeService } = require('./shieldSafe');
const crypto = require('crypto');

let blocker = null;          // ElectronBlocker or null when the engine could not be loaded
let blockerError = null;
let getDomain = null;
try { ({ getDomain } = require('tldts-experimental')); } catch { /* fallback below */ }

const allow = new Set(readJSON('shield-allow.json', []));   // sites with the shield turned off
const httpExceptions = new Set();                            // hosts the user chose to open over HTTP (this run only)
const upgraded = new Map();                                  // https URL -> original http URL
const stats = new Map();                                     // webContentsId -> { count, hosts: Map }
const listeners = new Set();

const TRACKING_PARAMS = [
  /^utm_/i, /^fbclid$/i, /^gclid$/i, /^gclsrc$/i, /^dclid$/i, /^gbraid$/i, /^wbraid$/i, /^msclkid$/i,
  /^mc_cid$/i, /^mc_eid$/i, /^yclid$/i, /^_hsenc$/i, /^_hsmi$/i, /^mkt_tok$/i, /^igshid$/i, /^twclid$/i,
  /^ttclid$/i, /^li_fat_id$/i, /^oly_anon_id$/i, /^oly_enc_id$/i, /^vero_id$/i, /^__s$/i, /^ref_src$/i,
  /^s_cid$/i, /^srsltid$/i,
];

function site(host) {
  if (!host) return '';
  host = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (getDomain) {
    const d = getDomain(host, { allowPrivateDomains: true });
    if (d) return d;
  }
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  return host.split('.').slice(-2).join('.');
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function isLocalHost(host) {
  host = (host || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes('.') && !host.includes(':')) return true;          // single label (router, intranet)
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
      || host.endsWith('.lan') || host.endsWith('.home.arpa') || host.endsWith('.internal')) return true;
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fd') || host.startsWith('fc')) return true;
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) {
    const a = +m[1], b = +m[2];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
      || (a === 169 && b === 254) || a === 0;
  }
  return false;
}

function stripTracking(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!u.search) return null;
  let changed = false;
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.some((re) => re.test(key))) { u.searchParams.delete(key); changed = true; }
  }
  return changed ? u.toString() : null;
}

function topUrl(details) {
  if (details.resourceType === 'mainFrame') return details.url;
  try {
    const top = details.frame && details.frame.top;
    if (top && top.url) return top.url;
  } catch { /* frame may be gone */ }
  try {
    const wc = details.webContentsId != null && webContents.fromId(details.webContentsId);
    if (wc && !wc.isDestroyed()) return wc.getURL();
  } catch {}
  return '';
}

function shieldActiveFor(url) {
  if (!settings.shield || !blocker) return false;
  if (isSignInHost(url)) return false;   // Google sign-in scores blocked requests as risky
  const h = hostOf(url);
  if (!h || url.startsWith('savanna:')) return false;
  return !allow.has(site(h));
}

function emit(id, blocked) { for (const fn of listeners) fn(id, blocked); }

function countBlocked(wcId, url) {
  if (wcId == null) return;
  let s = stats.get(wcId);
  if (!s) { s = { count: 0, hosts: new Map() }; stats.set(wcId, s); }
  s.count++;
  const h = hostOf(url);
  s.hosts.set(h, (s.hosts.get(h) || 0) + 1);
  emit(wcId, true);
}

function onBeforeRequest(details, callback) {
  const { url, resourceType } = details;
  const isFrame = resourceType === 'mainFrame' || resourceType === 'subFrame';

  if (isFrame && settings.phishing && isPhishing(url)) {
    if (resourceType === 'mainFrame') phishBlocked.set(url, Date.now());
    return callback({ cancel: true });
  }

  if (isFrame && url.startsWith('http://') && settings.httpsOnly) {
    const h = hostOf(url);
    if (h && !isLocalHost(h) && !httpExceptions.has(h)) {
      const https = 'https://' + url.slice(7);
      if (resourceType === 'mainFrame') upgraded.set(https, url);
      return callback({ redirectURL: https });
    }
  }
  // only plain GET navigations: redirecting a form POST (payment gateways, 3-D Secure) would turn it into a GET and drop its data
  if (resourceType === 'mainFrame' && settings.stripTracking && (details.method || 'GET') === 'GET') {
    const clean = stripTracking(url);
    if (clean) return callback({ redirectURL: clean });
  }
  if (resourceType !== 'mainFrame' && !isSafeService(url) && shieldActiveFor(topUrl(details))) {
    try { return blocker.onBeforeRequest(details, callback); } catch (e) { /* fall through */ }
  }
  callback({});
}

function isThirdParty(details) {
  const top = topUrl(details);
  if (!top || details.resourceType === 'mainFrame') return false;
  const a = site(hostOf(top)), b = site(hostOf(details.url));
  return !!a && !!b && a !== b;
}

// Google sign-in rejects browsers whose user agent, client hints and navigator.userAgentData disagree
// ("This browser may not be secure"). On its sign-in hosts Savanna therefore sends Electron's own, unmodified
// user agent together with Chromium's own client hints: nothing is spoofed there, so everything matches.
// (Approach reported working by other Electron browsers in Oct-Nov 2026; Firefox spoofing was dropped in 0.5.1.)
let SIGNIN_UA = null;
function isSignInHost(url) { return /^https:\/\/accounts\.(google|youtube)\.com\//.test(url || ''); }
function setSignInUa(ua) { SIGNIN_UA = ua; }

function onBeforeSendHeaders(details, callback) {
  const headers = details.requestHeaders;
  if (isSignInHost(details.url) && SIGNIN_UA) headers['User-Agent'] = SIGNIN_UA;   // client hints stay as Chromium sends them
  if (settings.gpc) { headers['Sec-GPC'] = '1'; headers['DNT'] = '1'; }
  if (!settings.thirdPartyCookies && isThirdParty(details) && !isSafeService(details.url)) delete headers.Cookie;
  callback({ requestHeaders: headers });
}

function finishHeaders(details, res, callback) {
  if (res && res.cancel) return callback(res);
  let headers = (res && res.responseHeaders) || details.responseHeaders;
  if (!settings.thirdPartyCookies && headers && isThirdParty(details) && !isSafeService(details.url)) {
    headers = Object.assign({}, headers);
    for (const k of Object.keys(headers)) if (k.toLowerCase() === 'set-cookie') delete headers[k];
  }
  callback({ responseHeaders: headers });
}

function onHeadersReceived(details, callback) {
  const top = details.resourceType === 'mainFrame' ? details.url : topUrl(details);
  if (shieldActiveFor(top)) {
    try {
      return blocker.onHeadersReceived(details, (res) => finishHeaders(details, res, callback));
    } catch { /* fall through */ }
  }
  finishHeaders(details, null, callback);
}

// Cosmetic filters and scriptlets. Ghostery's own handler injects the scriptlets of EVERY frame into the page's
// main frame (event.sender), so pages with many iframes (YouTube) got the same scriptlets many times
// ("JSONPath has already been declared", "Maximum call stack size exceeded") and the player broke.
// Ours: scriptlets once per frame, into that frame; styles into the main frame only; nothing when the shield is off.
const injected = new WeakSet();
function gateCosmetics() {
  if (!blocker) return;
  try { ipcMain.removeHandler('@ghostery/adblocker/inject-cosmetic-filters'); } catch {}
  ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
    let top = url;
    try { top = event.senderFrame.top.url || url; } catch {}
    if (!shieldActiveFor(top)) return;
    const frame = event.senderFrame;
    const isMain = !frame || !frame.parent;
    const first = msg === undefined;
    let parsed = { hostname: '', domain: '' };
    try { const tl = require('tldts-experimental'); parsed = tl.parse(url); } catch {}
    let res;
    try {
      res = blocker.getCosmeticsFilters({
        domain: parsed.domain || '', hostname: parsed.hostname || '', url,
        classes: msg && msg.classes, hrefs: msg && msg.hrefs, ids: msg && msg.ids,
        getBaseRules: first, getInjectionRules: first, getExtendedRules: false, getRulesFromHostname: first, getRulesFromDOM: !first,
        callerContext: { frameId: event.frameId, processId: event.processId, lifecycle: msg && msg.lifecycle },
      });
    } catch { return; }
    if (!res || res.active === false) return;
    if (res.styles && res.styles.length && isMain) { try { event.sender.insertCSS(res.styles, { cssOrigin: 'user' }); } catch {} }
    if (first && res.scripts && res.scripts.length && frame && !injected.has(frame)) {
      injected.add(frame);
      // each scriptlet in its own function scope: several of them declare the same globals (e.g. class JSONPath)
      for (const script of res.scripts) {
        try { frame.executeJavaScript(`(function(){try{\n${script}\n}catch(e){}})();`, true).catch(() => {}); } catch {}
      }
    }
  });
}

const sessions = new Set();
function attach(ses) {
  if (sessions.has(ses)) return;
  sessions.add(ses);
  if (blocker) {
    try { blocker.enableBlockingInSession(ses); } catch (e) { console.warn('[shield] enable failed', e.message); }
    gateCosmetics();
  }
  // Replace the blocker's own listeners with ours (they call the blocker internally).
  ses.webRequest.onBeforeRequest(onBeforeRequest);
  ses.webRequest.onBeforeSendHeaders(onBeforeSendHeaders);
  ses.webRequest.onHeadersReceived(onHeadersReceived);
}

// ---- extra lists: Polish filters, cookie banners (annoyances). The engine is built from the list set you chose and
// cached per set for a week; changing the set rebuilds it in the background and swaps it in.
const PREFIX = 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets';
const POLISH = 'https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/polish-adblock-filters/adblock.txt';
const POLISH_COOKIES = 'https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/cookies_filters/adblock_cookies.txt';
function listUrls(mod) {
  const urls = [...mod.adsAndTrackingLists];
  if (settings.shieldPolish) urls.push(POLISH);
  if (settings.shieldCookies) urls.push(`${PREFIX}/easylist/easylist-cookie.txt`, `${PREFIX}/ublock-origin/annoyances-cookies.txt`);
  if (settings.shieldCookies && settings.shieldPolish) urls.push(POLISH_COOKIES);
  return urls;
}
const listKey = () => [settings.shieldPolish ? 'pl' : '', settings.shieldCookies ? 'cookies' : ''].filter(Boolean).join('-') || 'base';

async function build(mod) {
  const key = listKey();
  const cache = path.join(dir(), key === 'base' ? 'shield-engine.bin' : `shield-engine-${key}.bin`);
  const fresh = (() => { try { return Date.now() - fs.statSync(cache).mtimeMs < 7 * 864e5; } catch { return false; } })();
  let b;
  try {
    if (!fresh) try { fs.unlinkSync(cache); } catch {}
    b = await mod.ElectronBlocker.fromLists(fetch, listUrls(mod), {}, { path: cache, read: fs.promises.readFile, write: fs.promises.writeFile });
  } catch (e) {
    try { b = mod.ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(cache))); }   // offline: an older cached engine
    catch { throw e; }
  }
  // drop engines of list sets no longer in use
  try { for (const f of fs.readdirSync(dir())) if (/^shield-engine.*\.bin$/.test(f) && path.join(dir(), f) !== cache) fs.unlinkSync(path.join(dir(), f)); } catch {}
  b.on('request-blocked', (req) => countBlocked(req.tabId, req.url));
  b.on('request-redirected', (req) => countBlocked(req.tabId, req.url));
  b.savannaKey = key;
  return b;
}
function swapIn(b) {
  const old = blocker;
  if (old) for (const ses of sessions) { try { old.disableBlockingInSession(ses); } catch {} }
  blocker = b; blockerError = null;
  for (const ses of sessions) {
    try { blocker.enableBlockingInSession(ses); } catch {}
    gateCosmetics();
    ses.webRequest.onBeforeRequest(onBeforeRequest);
    ses.webRequest.onBeforeSendHeaders(onBeforeSendHeaders);
    ses.webRequest.onHeadersReceived(onHeadersReceived);
  }
}
let rebuilding = null;
function rebuild() {
  let mod; try { mod = require('@ghostery/adblocker-electron'); } catch { return Promise.resolve(false); }
  if (blocker && blocker.savannaKey === listKey()) return Promise.resolve(true);
  if (rebuilding) return rebuilding.then(() => rebuild());
  rebuilding = build(mod).then((b) => { swapIn(b); return true; }, (e) => { console.warn('[shield] rebuild failed:', e.message); return false; })
    .finally(() => { rebuilding = null; for (const fn of listeners) fn(-1, false); });
  return rebuilding;
}

// ---- phishing protection: open lists of fraud domains (CERT Polska, phishing-filter), refreshed every 12 hours.
// A page on the list is stopped before it loads; Savanna shows a warning instead (you may still go on).
const PHISH_LISTS = [
  ['cert-pl', 'https://hole.cert.pl/domains/v2/domains.txt'],
  ['phishing-filter', 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt'],
];
let phish = new Set();
const phishExtra = new Set();          // tests only
const phishBypass = new Set();         // hosts you chose to open anyway (this run only)
const phishBlocked = new Map();        // url -> time, so main can tell a phishing stop from other failures
let phishInfo = { count: 0, updated: 0, sources: [] };
function isPhishing(url) {
  const h = hostOf(url).toLowerCase().replace(/\.$/, '');
  if (!h || isLocalHost(h) && !phishExtra.has(h) || isSafeService(url) || isSignInHost(url) || phishBypass.has(h)) return false;
  if (!phish.size && !phishExtra.size) return false;
  const s = site(h);
  for (let x = h; x; x = x.slice(x.indexOf('.') + 1)) {
    if (phish.has(x) || phishExtra.has(x)) return true;
    if (x === s || !x.includes('.')) break;
  }
  return false;
}
async function loadPhishing() {
  if (!settings.phishing) return;
  const all = new Set();
  const sources = [];
  let newest = 0;
  for (const [name, url] of PHISH_LISTS) {
    const file = path.join(dir(), `phishing-${name}.txt`);
    let text = null, age = Infinity;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch {}
    if (age > 12 * 3600e3 && !process.env.SAVANNA_TEST_DRIVER) {
      try {
        const res = await fetch(url);
        if (res.ok) { text = await res.text(); if (text.length > 1000) { fs.writeFileSync(file, text); age = 0; } else text = null; }
      } catch { /* offline: use the copy we have */ }
    }
    if (text == null) { try { text = fs.readFileSync(file, 'utf8'); } catch { continue; } }
    let n = 0;
    for (let line of text.split('\n')) {
      line = line.trim().toLowerCase();
      if (!line || line[0] === '#' || line[0] === '!') continue;
      line = line.replace(/^(0\.0\.0\.0|127\.0\.0\.1)\s+/, '').replace(/^\|\||\^.*$/g, '');
      if (/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(line)) { all.add(line); n++; }
    }
    sources.push([name, n]);
    newest = Math.max(newest, Date.now() - age);
  }
  phish = all;
  phishInfo = { count: all.size, updated: newest, sources };
}
function schedulePhishing() {
  loadPhishing().catch(() => {});
  const t = setInterval(() => loadPhishing().catch(() => {}), 12 * 3600e3);
  t.unref();
}
function phishingStopped(url) { const t = phishBlocked.get(url); if (t) phishBlocked.delete(url); return !!t && Date.now() - t < 60000; }
function phishingBypass(url) { const h = hostOf(url).toLowerCase(); if (h) phishBypass.add(h); }

async function init() {
  schedulePhishing();
  let mod;
  try {
    mod = require('@ghostery/adblocker-electron');
  } catch (e) {
    blockerError = 'engine-missing';
    console.warn('[shield] @ghostery/adblocker-electron not installed - blocking disabled');
    return;
  }
  try { swapIn(await build(mod)); } catch (e) {
    blockerError = 'lists-unavailable';
    console.warn('[shield] could not load filter lists:', e.message);
  }
}

// would the shield block `url` loaded by the page `sourceUrl`? null when the engine is not loaded (used by the UI test)
function wouldBlock(url, sourceUrl, type = 'script') {
  if (!blocker) return null;
  if (isSafeService(url) || !shieldActiveFor(sourceUrl)) return false;
  try {
    const { Request } = require('@ghostery/adblocker');
    const r = blocker.match(Request.fromRawDetails({ url, sourceUrl, type }));
    return !!(r.match || r.redirect);
  } catch { return null; }
}

function resetStats(wcId) { stats.delete(wcId); emit(wcId, false); }

function info(wcId, url) {
  const s = stats.get(wcId) || { count: 0, hosts: new Map() };
  const h = hostOf(url);
  return {
    available: !!blocker,
    error: blockerError,
    enabled: settings.shield,
    site: h ? site(h) : '',
    siteAllowed: h ? allow.has(site(h)) : false,
    applicable: !!h && /^https?:/.test(url || ''),
    count: s.count,
    hosts: [...s.hosts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12),
  };
}

function setSiteAllowed(url, allowed) {
  const s = site(hostOf(url));
  if (!s) return;
  if (allowed) allow.add(s); else allow.delete(s);
  saveSoon('shield-allow.json', () => [...allow]);
}

function allowedSites() { return [...allow]; }
function addAllowedSites(list) { for (const s of list || []) if (typeof s === 'string' && s) allow.add(s); saveSoon('shield-allow.json', () => [...allow]); }

function wasUpgraded(url) { return upgraded.get(url) || null; }
function allowHttp(httpUrl) {
  const h = hostOf(httpUrl);
  if (h) httpExceptions.add(h);
}

module.exports = {
  setSignInUa, signInUa: () => SIGNIN_UA, isSignInHost,
  init, attach, info, wouldBlock, resetStats, allowedSites, addAllowedSites, setSiteAllowed, wasUpgraded, allowHttp, stripTracking,
  onStats: (fn) => listeners.add(fn), site, hostOf, rebuild, listKey: () => (blocker ? blocker.savannaKey : null),
  isPhishing, phishingStopped, phishingBypass, phishingInfo: () => phishInfo, loadPhishing,
  phishingTestHost: (h, on) => { if (on) phishExtra.add(h); else phishExtra.delete(h); },
};
