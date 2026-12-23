'use strict';
// Runs in every frame of every web page (sandboxed, isolated world). Frames inside a page get the privacy patches and the
// logins; dark mode, media deferral, cards, hidden items and the translator belong to the page itself (isTop).
// 1) Privacy patches in the page's main world: Global Privacy Control and fingerprinting noise.
// 2) A small API for Savanna's own pages (savanna://...), and only for them.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const isTop = window.top === window;
let cfg = {};
try { cfg = ipcRenderer.sendSync('page:config') || {}; } catch {}

function protect(cfg) {
  const isNative = (fn) => /\[native code\]/.test(Function.prototype.toString.call(fn));
  const patch = (W) => { try {
    // once per window: the noise flips bits, a second layer with the same seed would undo the first
    if (cfg.fp && !isNative(W.HTMLCanvasElement.prototype.toDataURL)) return;
    if (cfg.gpc) {
      Object.defineProperty(W.Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true });
    }
    if (cfg.inner) innerFrames(W);
    if (!cfg.fp) return;
    // Seeded PRNG: stable for one site during one browser run, different between sites and runs.
    let s = cfg.seed >>> 0 || 1;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    const nav = W.Navigator.prototype;
    const hc = 4 + (cfg.seed % 2) * 4;
    Object.defineProperty(nav, 'hardwareConcurrency', { get: () => hc, configurable: true });
    Object.defineProperty(nav, 'deviceMemory', { get: () => 8, configurable: true });

    const noise = (data) => {
      const step = 97 + Math.floor(rnd() * 31);
      for (let i = Math.floor(rnd() * step) * 4; i < data.length; i += step * 4) data[i] ^= 1;
    };
    const C2D = W.CanvasRenderingContext2D.prototype;
    const getImageData = C2D.getImageData;
    C2D.getImageData = function (...a) {
      const img = getImageData.apply(this, a);
      try { noise(img.data); } catch {}
      return img;
    };
    const HCE = W.HTMLCanvasElement.prototype;
    const noisyCopy = (canvas) => {
      const w = canvas.width, h = canvas.height;
      if (!w || !h || w * h > 4e6) return null;
      const c = W.document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(canvas, 0, 0);
      const img = getImageData.call(ctx, 0, 0, w, h);
      noise(img.data);
      ctx.putImageData(img, 0, 0);
      return c;
    };
    const toDataURL = HCE.toDataURL, toBlob = HCE.toBlob;
    HCE.toDataURL = function (...a) {
      try { const c = noisyCopy(this); if (c) return toDataURL.apply(c, a); } catch {}
      return toDataURL.apply(this, a);
    };
    HCE.toBlob = function (...a) {
      try { const c = noisyCopy(this); if (c) return toBlob.apply(c, a); } catch {}
      return toBlob.apply(this, a);
    };
    if (W.AudioBuffer) {
      const seen = new WeakSet();
      const gcd = W.AudioBuffer.prototype.getChannelData;
      W.AudioBuffer.prototype.getChannelData = function (...a) {
        const d = gcd.apply(this, a);
        if (!seen.has(d)) {
          seen.add(d);
          for (let i = 0; i < d.length; i += 100) d[i] += (rnd() - 0.5) * 1e-7;
        }
        return d;
      };
    }
    if (W.AnalyserNode) {
      const gf = W.AnalyserNode.prototype.getFloatFrequencyData;
      W.AnalyserNode.prototype.getFloatFrequencyData = function (arr) {
        gf.call(this, arr);
        for (let i = 0; i < arr.length; i += 10) arr[i] += (rnd() - 0.5) * 1e-4;
      };
    }
  } catch { /* never break the page */ } };
  // Empty frames (about:blank) never run this file, and scripts make them just to borrow clean functions. The page that
  // holds them patches them when a script reaches for the frame's window. Never touch a frame before that: Chromium
  // then keeps its first, empty window for the page it loads next, and this file (logins) does not run in it.
  // Not covered: window[0] / frames[0], which cannot be intercepted.
  function innerFrames(W) {
    const P = W.HTMLIFrameElement.prototype;
    const reach = (w) => { try { if (w && w.location.protocol === 'about:') patch(w); } catch { /* another site's frame */ } };
    const winOf = Object.getOwnPropertyDescriptor(P, 'contentWindow'), docOf = Object.getOwnPropertyDescriptor(P, 'contentDocument');
    Object.defineProperty(P, 'contentWindow', { ...winOf, get() { const w = winOf.get.call(this); reach(w); return w; } });
    Object.defineProperty(P, 'contentDocument', { ...docOf, get() { const d = docOf.get.call(this); if (d) reach(d.defaultView); return d; } });
  }
  patch(window);
}

// Media in a never-shown background tab waits until the tab is first shown (Chrome does this; Electron does not).
if (isTop && cfg.shown === false && /^https?:$/.test(location.protocol)) {
  const deferMedia = () => {
    const P = HTMLMediaElement.prototype, play = P.play;
    let shown = false;
    const waiting = new Map();   // element -> [resolve, reject][]
    P.play = function () {
      if (shown) return play.call(this);
      return new Promise((res, rej) => { if (!waiting.has(this)) waiting.set(this, []); waiting.get(this).push([res, rej]); });
    };
    // <video autoplay> starts without play(): pause it right away and remember it
    document.addEventListener('play', (e) => {
      if (shown || !(e.target instanceof HTMLMediaElement)) return;
      e.target.pause();
      if (!waiting.has(e.target)) waiting.set(e.target, []);
    }, true);
    window.addEventListener('savanna-shown', () => {
      if (shown) return;
      shown = true;
      for (const [m, cbs] of waiting) play.call(m).then(() => cbs.forEach(([r]) => r()), (err) => cbs.forEach(([, j]) => j(err)));
      waiting.clear();
    });
  };
  try { if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: deferMedia }); } catch {}
  ipcRenderer.on('savanna:shown', () => window.dispatchEvent(new Event('savanna-shown')));
}

// Electron ships the Payment Request API without the browser-side service: every call fails with "Renderer process
// could not establish ... connection to the PaymentRequest service", while Google Pay's pay.js still reports
// isReadyToPay = true. Checkouts (Allegro) then wait for a wallet that can never answer and stay blank. Without the API
// (as in Firefox) shops fall back to their normal card / BLIK / Google Pay popup flows.
function hidePaymentRequest() {
  for (const k of ['PaymentRequest', 'PaymentResponse', 'PaymentAddress', 'PaymentRequestUpdateEvent', 'PaymentMethodChangeEvent', 'PaymentManager', 'PaymentInstruments']) {
    try { delete window[k]; } catch {}
  }
}
if (/^https?:$/.test(location.protocol)) {
  try {
    if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: hidePaymentRequest });
    else webFrame.executeJavaScript(`(${hidePaymentRequest.toString()})()`);
  } catch {}
}

if (cfg.gpc || cfg.fp) {
  try {
    if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: protect, args: [cfg] });
    else webFrame.executeJavaScript(`(${protect.toString()})(${JSON.stringify(cfg)})`);
  } catch {}
}

// text typed by the user: such a tab is never put to sleep (main.js, maySleep)
if (/^https?:$/.test(location.protocol)) {
  const typed = (e) => { if (!e.isTrusted) return; removeEventListener('input', typed, true); ipcRenderer.send('page:dirty'); };
  addEventListener('input', typed, true);
}

// Electron answers "denied" for a permission nobody has decided about yet, and pages then never ask (web chats: no
// notifications). Show such permissions as undecided, as in any other browser. `kinds`: what is still open for this site.
if (cfg.ask) {
  const permState = (kinds) => { try {
    let open = new Set(kinds);
    window.addEventListener('savanna-perms', (e) => { try { open = new Set(JSON.parse(e.detail)); } catch {} });
    if (window.Notification) {
      const d = Object.getOwnPropertyDescriptor(Notification, 'permission');
      if (d && d.get) Object.defineProperty(Notification, 'permission', { ...d, get() { const v = d.get.call(this); return v === 'denied' && open.has('notifications') ? 'default' : v; } });
    }
    if (window.Permissions) {
      const query = Permissions.prototype.query, state = Object.getOwnPropertyDescriptor(PermissionStatus.prototype, 'state');
      Permissions.prototype.query = async function (what) {
        const s = await query.call(this, what), kind = what && what.name;
        if (['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read'].includes(kind)) {
          Object.defineProperty(s, 'state', { configurable: true, get: () => { const v = state.get.call(s); return v === 'denied' && open.has(kind) ? 'prompt' : v; } });
        }
        return s;
      };
    }
  } catch { /* never break the page */ } };
  try { if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: permState, args: [cfg.ask] }); } catch {}
  ipcRenderer.on('savanna:perms', (_e, kinds) => window.dispatchEvent(new CustomEvent('savanna-perms', { detail: JSON.stringify(kinds) })));
}

if (location.protocol === 'savanna:' && window.top === window) {
  const call = (name, ...args) => ipcRenderer.invoke('page:' + name, ...args);
  contextBridge.exposeInMainWorld('savanna', {
    strings: () => call('strings'),
    call,
    on: (channel, fn) => {
      if (!['bookmarks-changed', 'settings-changed', 'stats-changed', 'update-changed', 'passwords-changed', 'cards-changed', 'history-changed', 'downloads-changed', 'reading-changed', 'extensions-changed'].includes(channel)) return;
      ipcRenderer.on('page:' + channel, (_e, ...a) => fn(...a));
    },
  });
}

// ---------------------------------------------------------------- dark mode for web pages (Dark Reader, MIT)
// Pages with their own dark theme are left alone; the rest get Dark Reader's dynamic theme. Frames: see frameScheme.js.
if (isTop && /^https?:$/.test(location.protocol)) {
  let DR = null, enabled = false, anti = null, native = false;
  const THEME = { mode: 1, brightness: 100, contrast: 95, sepia: 0, darkSchemeBackgroundColor: '#14161f', darkSchemeTextColor: '#e6e4f0' };
  const load = () => {
    if (DR) return DR;
    try {
      const src = ipcRenderer.sendSync('page:darkSource');
      const m = { exports: {} };
      new Function('module', 'exports', src)(m, m.exports);
      DR = m.exports;
      DR.setFetchMethod(async (url) => {
        const r = await ipcRenderer.invoke('page:darkFetch', String(url));
        if (!r) throw new Error('fetch failed');
        const body = r.b64 ? Uint8Array.from(atob(r.b64), (c) => c.charCodeAt(0)) : r.text;
        return new Response(body, { headers: { 'content-type': r.type || 'text/css' } });
      });
    } catch (e) { DR = null; }
    return DR;
  };
  const whenRoot = (fn) => {
    if (document.documentElement) return fn();
    const mo = new MutationObserver(() => { if (document.documentElement) { mo.disconnect(); fn(); } });
    mo.observe(document, { childList: true });
  };
  // anti-flash: dark canvas while the page loads (top frame only)
  const antiFlash = (on) => {
    if (window.top !== window) return;
    if (on && !anti) {
      whenRoot(() => {
        if (anti || !enabled || native) return;   // the page may have turned out to be dark on its own meanwhile
        anti = document.createElement('style');
        anti.textContent = 'html,body{background-color:#14161f!important}';
        document.documentElement.appendChild(anti);
      });
    } else if (!on && anti) { anti.remove(); anti = null; }
  };
  const lum = (c) => {
    const m = String(c).match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
    if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) return null;
    return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255;
  };
  // Is the page dark on its own? Checked with Dark Reader's and our styles switched off for a moment.
  const nativelyDark = () => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    const own = [...document.querySelectorAll('style.darkreader')].map((s) => s.sheet).filter(Boolean);
    if (anti && anti.sheet) own.push(anti.sheet);
    own.forEach((s) => { s.disabled = true; });
    let dark = false;
    try {
      for (const el of [document.body, document.documentElement]) {
        if (!el) continue;
        const l = lum(getComputedStyle(el).backgroundColor);
        if (l !== null) { dark = l < 0.3; break; }
      }
      if (!dark && meta && /^\s*dark\b/.test(meta.content || '')) dark = true;
    } finally { own.forEach((s) => { s.disabled = false; }); }
    return dark;
  };
  // the main process keeps transparent frames in step with the page (frameScheme.js)
  let told = false;
  const tell = () => {
    const on = !!(enabled && !native && DR);
    if (window.top !== window || on === told) return;
    told = on; ipcRenderer.send('page:darkState', on);
  };
  const setDark = (on) => {
    enabled = on;
    if (on && !native) {
      antiFlash(true);
      whenRoot(() => { const d = load(); if (d && enabled && !native) { try { d.enable(THEME); } catch {} } tell(); });
    } else {
      antiFlash(false); unrepair();
      if (DR) try { DR.disable(); } catch {}
      tell();
    }
  };
  const check = () => {
    if (!enabled || native) return;
    if (nativelyDark()) { native = true; antiFlash(false); if (DR) try { DR.disable(); } catch {} tell(); }
    else antiFlash(false);   // Dark Reader has taken over
  };
  // Safety net: when Dark Reader leaves most of the text unreadable (styles it cannot see, e.g. CSS-in-JS added by the
  // page's own scripts), give the page back its own colours instead of showing a dark, empty-looking page.
  const effBg = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;   // text over an image: cannot judge
      const l = lum(cs.backgroundColor);
      if (l !== null) return l;
    }
    return lum(getComputedStyle(document.documentElement).backgroundColor);
  };
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  // every visible text whose colours can be judged: fn(text luminance, background luminance, element)
  const eachText = (fn) => {
    if (!document.body) return;
    let n = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t && n < 300; t = walker.nextNode()) {
      if (!t.nodeValue.trim()) continue;
      const el = t.parentElement;
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const fg = lum(cs.color), bg = effBg(el);
      if (fg === null || bg === null) continue;
      n++;
      fn(fg, bg, el);
    }
  };
  const unreadable = () => {
    let n = 0, bad = 0;
    eachText((fg, bg) => { n++; if (ratio(fg, bg) < 1.6) bad++; });
    return n >= 8 && bad / n > 0.5;
  };
  // Boxes that stayed white under text Dark Reader has already made light (Onet's consent window): darken just the box.
  const patched = new Map();   // element -> its own inline background-color [value, priority]
  const repair = () => {
    const boxes = new Set();
    eachText((fg, bg, el) => {
      if (fg < 0.55 || bg < 0.55 || ratio(fg, bg) >= 1.6) return;
      for (let e = el; e; e = e.parentElement) if (lum(getComputedStyle(e).backgroundColor) !== null) { boxes.add(e); break; }
    });
    for (const e of boxes) {
      if (!patched.has(e)) patched.set(e, [e.style.getPropertyValue('background-color'), e.style.getPropertyPriority('background-color')]);
      e.style.setProperty('background-color', '#191b24', 'important');
    }
    return boxes.size;
  };
  const unrepair = () => {
    for (const [e, [v, p]] of patched) { if (v) e.style.setProperty('background-color', v, p); else e.style.removeProperty('background-color'); }
    patched.clear();
  };
  const giveUp = () => {
    if (!enabled || native || !unreadable()) return;
    native = true; antiFlash(false); unrepair(); if (DR) try { DR.disable(); } catch {} tell();
    console.warn('[Savanna] dark mode turned off on this page: text was unreadable');
  };
  const guard = () => {
    if (!enabled || native || window.top !== window) return;
    try {
      // a repaired box may fade to its new colour, so judge the page a moment later
      if (repair()) setTimeout(() => { try { repair(); setTimeout(giveUp, 500); } catch {} }, 500); else giveUp();
    } catch {}
  };
  window.addEventListener('load', () => { for (const ms of [1500, 5000]) setTimeout(guard, ms); });
  if (cfg.dark) setDark(true);
  document.addEventListener('DOMContentLoaded', () => { check(); setTimeout(check, 1200); });
  ipcRenderer.on('savanna:dark', (_e, on) => { native = false; setDark(!!on); if (on) { setTimeout(check, 50); setTimeout(guard, 1500); } });
}

// ---------------------------------------------------------------- passwords: autofill + offer to save
// Usernames are listed under login fields; the password itself is sent by the main process only after a real
// click on our list, and only to a frame whose origin matches the saved login. Shadow DOM is closed.
if (/^https?:$/.test(location.protocol) && cfg.pw) {
  const wired = new WeakSet();
  let box = null, boxFor = null, hideTimer = null, lastOffer = 0;
  // a frame may focus its own field while you are busy elsewhere on the page: no lists there until you are in it
  let touched = false;   // the first click arrives a moment before the frame counts as focused
  if (!isTop) for (const ev of ['mousedown', 'keydown']) window.addEventListener(ev, (e) => { if (e.isTrusted) touched = true; }, true);
  const inUse = () => isTop || touched || document.hasFocus();
  // under the field; in a low frame, where that would be cut off, above it or as low as it fits
  const topFor = (r, h) => (isTop || r.bottom + 3 + h <= innerHeight ? r.bottom + 3 : r.top - 3 - h >= 0 ? r.top - 3 - h : Math.max(0, innerHeight - h));
  const visible = (el) => el && el.offsetWidth > 0 && el.offsetHeight > 0 && getComputedStyle(el).visibility !== 'hidden';
  const isUserInput = (x) => x.tagName === 'INPUT' && ['text', 'email', 'tel', ''].includes(x.type) && !x.readOnly && !x.disabled;
  const userFieldFor = (pw) => {
    const inputs = [...(pw.form || document).querySelectorAll('input')];
    for (let j = inputs.indexOf(pw) - 1; j >= 0; j--) if (isUserInput(inputs[j]) && visible(inputs[j])) return inputs[j];
    return null;
  };
  const setValue = (el, v) => {
    if (!el) return;
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    desc.set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  let suppressUntil = 0, gen = 0, items = [], boxUserEl = null, boxPwEl = null;
  const hide = () => { gen++; if (box) { box.remove(); box = null; boxFor = null; } };
  // brief Aurora glow on the fields we filled, so it is clear what was chosen
  const glow = (el) => {
    if (!el) return;
    const prev = { bs: el.style.boxShadow, bg: el.style.backgroundColor, tr: el.style.transition };
    el.style.transition = 'box-shadow .25s, background-color .25s';
    el.style.boxShadow = '0 0 0 2px #7c5cff, 0 0 12px rgba(124,92,255,.55)';
    el.style.backgroundColor = 'rgba(124,92,255,.16)';
    setTimeout(() => { el.style.boxShadow = prev.bs; el.style.backgroundColor = prev.bg; setTimeout(() => { el.style.transition = prev.tr; }, 300); }, 1600);
  };
  const fill = async (it) => {
    hide();
    suppressUntil = Date.now() + 5000;   // the page may move focus to the password field: do not reopen the list
    const c = await ipcRenderer.invoke('page:pwFill', it.id);
    if (!c) return;
    const pw = visiblePw(boxPwEl) || visiblePw(document.querySelector('input[type=password]'));
    const user = boxUserEl || (pw && userFieldFor(pw));
    setValue(user, c.username); glow(user);
    if (pw) { setValue(pw, c.password); glow(pw); }
    else ipcRenderer.send('page:pwChosen', it.id);   // multi-step login (Google, Apple, Microsoft…): password comes on the next screen
  };
  const visiblePw = (p) => (p && visible(p) && !p.disabled && p.getAttribute('aria-hidden') !== 'true' ? p : null);
  // next screen of a multi-step login: fill the account chosen on the previous screen (same site, within 3 minutes)
  const fillChosen = async (pw) => {
    if (!visiblePw(pw) || pw.value || pw.dataset.savannaChosen) return;
    pw.dataset.savannaChosen = '1';
    const c = await ipcRenderer.invoke('page:pwChosenFill');
    if (!c || pw.value) return;
    const user = userFieldFor(pw);
    if (user && !user.value) { setValue(user, c.username); glow(user); }
    setValue(pw, c.password); glow(pw);
    suppressUntil = Date.now() + 5000;
  };
  const render = (field, list) => {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    if (!box) {
      // custom tag: site CSS aimed at div/span does not reach it; closed shadow root keeps page scripts out
      box = document.createElement('savanna-autofill');
      box._root = box.attachShadow({ mode: 'closed' });
    }
    const root = box._root;
    root.innerHTML = `<style>
      .l{font:13px/1.25 Ubuntu,Cantarell,system-ui,sans-serif;background:${dark ? '#161a2e' : '#fbfaff'};color:${dark ? '#ecebff' : '#1f1a3a'};
         border-radius:9px;box-shadow:0 8px 24px rgba(40,20,120,.30),0 0 0 1px rgba(124,92,255,.30);padding:4px;box-sizing:border-box;max-height:116px;overflow:auto}
      .i{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;cursor:default;height:28px;box-sizing:border-box}
      .i:hover,.i.sel{background:linear-gradient(90deg,#7c5cff,#22b8e6);color:#fff}
      .k{font-size:11px}.u{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.r{font-size:11px;opacity:.65}
      .h{font-size:11px;opacity:.6;padding:3px 8px 2px}</style><div class="l"><div class="h">Savanna</div></div>`;
    const l = root.querySelector('.l');
    list.slice(0, 8).forEach((it, i) => {
      const row = document.createElement('div');
      row.className = 'i' + (i === 0 ? ' sel' : '');
      row.innerHTML = '<span class="k">🔑</span><span class="u"></span>';
      row.querySelector('.u').textContent = it.username || '—';
      if (it.related) { const r = document.createElement('span'); r.className = 'r'; r.textContent = it.related; row.appendChild(r); }
      // fill on mousedown: some sites hide their login panel on mousedown/blur, so 'click' would never arrive
      row.addEventListener('mousedown', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (e.isTrusted && e.button === 0) fill(it);
      });
      l.appendChild(row);
    });
    const r = field.getBoundingClientRect();
    const w = Math.max(200, Math.min(320, r.width));
    const want = { left: Math.max(4, Math.min(r.left, innerWidth - w - 4)), top: r.bottom + 3 };
    const css = { position: 'fixed', display: 'block', margin: '0', padding: '0', border: '0', background: 'none', float: 'none',
      transform: 'none', width: w + 'px', height: 'auto', 'z-index': '2147483647', left: want.left + 'px', top: want.top + 'px' };
    for (const [k, v] of Object.entries(css)) box.style.setProperty(k, v, 'important');
    // inside the form, so the site treats clicks on the list as clicks inside its own login panel
    const host = field.form || field.parentElement || document.documentElement;
    if (box.parentNode !== host) host.appendChild(box);
    // a transformed ancestor turns position:fixed into "relative to that ancestor": correct the offset
    const got = box.getBoundingClientRect();
    if (Math.abs(got.left - want.left) > 1 || Math.abs(got.top - want.top) > 1) {
      box.style.setProperty('left', want.left + (want.left - got.left) + 'px', 'important');
      box.style.setProperty('top', want.top + (want.top - got.top) + 'px', 'important');
    }
    if (!isTop) {
      const h = box.getBoundingClientRect().height, y = topFor(r, h);
      if (y !== want.top) box.style.setProperty('top', parseFloat(box.style.top) + y - want.top + 'px', 'important');
    }
    boxFor = field;
  };
  const show = async (field, userEl, pwEl) => {
    if (Date.now() < suppressUntil || !inUse()) return;
    if (pwEl && !visiblePw(pwEl)) pwEl = null;                           // hidden helper field (e.g. Google step 1)
    if (pwEl && (/new-password/.test(pwEl.autocomplete || '') || (field === pwEl && isNewPw(pwEl)))) return;   // sign-up / change-password form
    if (pwEl && pwEl.value && field === pwEl) return;                    // already filled
    const my = ++gen;
    let list = [];
    try { list = await ipcRenderer.invoke('page:pwQuery'); } catch {}
    if (my !== gen || !list.length || document.activeElement !== field) return;
    items = list; boxUserEl = userEl; boxPwEl = pwEl;
    const typed = userEl && field === userEl ? userEl.value.trim().toLowerCase() : '';
    const shown = typed ? list.filter((x) => (x.username || '').toLowerCase().startsWith(typed)) : list;
    if (!shown.length || (typed && shown.length === 1 && shown[0].username.toLowerCase() === typed && pwEl && pwEl.value)) return hide();
    render(field, shown);
  };
  const wire = (field, userEl, pwEl) => {
    if (wired.has(field)) return;
    wired.add(field);
    field.addEventListener('focus', () => { clearTimeout(hideTimer); show(field, userEl, pwEl); });
    // pages often focus the field themselves before we see it: a click on an already focused field opens the list too
    field.addEventListener('mousedown', (e) => { if (e.isTrusted && document.activeElement === field && boxFor !== field) setTimeout(() => show(field, userEl, pwEl), 0); });
    field.addEventListener('blur', () => { hideTimer = setTimeout(() => { if (boxFor === field) hide(); }, 150); });
    field.addEventListener('savanna-focus', () => { if (field._auto) return; field._auto = true; show(field, userEl, pwEl); });
    field.addEventListener('input', (e) => { if (e.isTrusted && field === userEl) show(field, userEl, pwEl); });
    field.addEventListener('keydown', (e) => {
      if (!box || boxFor !== field) return;
      if (e.key === 'Escape') { hide(); suppressUntil = Date.now() + 3000; }
      else if (e.key === 'Enter' && e.isTrusted) {
        const typed = userEl && field === userEl ? userEl.value.trim().toLowerCase() : '';
        const first = typed ? items.find((x) => (x.username || '').toLowerCase().startsWith(typed)) : items[0];
        if (first && !(pwEl && pwEl.value)) { e.preventDefault(); fill(first); }
      }
    });
  };
  document.addEventListener('mousedown', (e) => { if (box && e.target !== box && !box.contains(e.target)) hide(); }, true);
  const isIdentifier = (x) => isUserInput(x) && visible(x) && (/username|email/.test(x.autocomplete || '') || x.type === 'email'
    || /user|email|login|ident|account|mail/i.test((x.name || '') + ' ' + (x.id || '')));
  const scan = () => {
    for (const pw of document.querySelectorAll('input[type=password]')) {
      if (wired.has(pw)) { fillChosen(pw); continue; }
      const u = userFieldFor(pw);
      wire(pw, u, pw);
      if (u) wire(u, u, pw);
      fillChosen(pw);
    }
    // username-only first step of a multi-step login
    for (const x of document.querySelectorAll('input')) {
      if (!wired.has(x) && isIdentifier(x) && ![...(x.form || document).querySelectorAll('input[type=password]')].some((p) => visiblePw(p))) wire(x, x, null);
    }
    // the page focused a field before we wired it
    const a = document.activeElement;
    if (a && wired.has(a) && !box && a.tagName === 'INPUT') a.dispatchEvent(new Event('savanna-focus'));
  };
  // offer to save: on submit, Enter in a password field, or a click on a button near a filled password field
  const offer = (scope) => {
    const fields = [...(scope || document).querySelectorAll('input[type=password]')].filter((p) => p.value);
    if (!fields.length || Date.now() - lastOffer < 1500) return;
    if (!isTop && !navigator.userActivation.hasBeenActive) return;   // a script in a frame cannot raise the question by itself
    const pw = fields[0];
    const u = userFieldFor(pw);
    lastOffer = Date.now();
    ipcRenderer.send('page:pwOffer', { username: u ? u.value : '', password: pw.value, newPassword: fields.length > 1 || /new-password/.test(pw.autocomplete || '') });
  };
  document.addEventListener('submit', (e) => offer(e.target), true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target && e.target.type === 'password') offer(e.target.form); }, true);
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('button, input[type=submit], [role=button]');
    if (b) offer(b.form || b.closest('form') || document);
  }, true);
  // ---- a small list under a field (strong password, one-time codes): same look as the login list
  let mini = null, miniFor = null;
  const hideMini = () => { if (mini) { mini.remove(); mini = null; miniFor = null; } };
  const showMini = (field, head, rows) => {
    hideMini();
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    mini = document.createElement('savanna-autofill');
    const root = mini.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .l{font:13px/1.25 Ubuntu,Cantarell,system-ui,sans-serif;background:${dark ? '#161a2e' : '#fbfaff'};color:${dark ? '#ecebff' : '#1f1a3a'};
         border-radius:9px;box-shadow:0 8px 24px rgba(40,20,120,.30),0 0 0 1px rgba(124,92,255,.30);padding:4px;box-sizing:border-box}
      .i{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:default}
      .i:hover,.i.sel{background:linear-gradient(90deg,#7c5cff,#22b8e6);color:#fff}
      .t{flex:1;min-width:0}.s{font:12px/1.3 "Ubuntu Mono",monospace;opacity:.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .h{font-size:11px;opacity:.6;padding:3px 8px 2px}</style><div class="l"><div class="h"></div></div>`;
    root.querySelector('.h').textContent = head;
    const l = root.querySelector('.l');
    rows.forEach((it, i) => {
      const row = document.createElement('div');
      row.className = 'i' + (i === 0 ? ' sel' : '');
      row.innerHTML = '<span></span><div class="t"><div class="m"></div><div class="s"></div></div>';
      row.firstChild.textContent = it.icon;
      row.querySelector('.m').textContent = it.text;
      row.querySelector('.s').textContent = it.sub || '';
      row.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted && e.button === 0) { hideMini(); it.pick(); } });
      l.appendChild(row);
    });
    const r = field.getBoundingClientRect();
    const w = Math.max(240, Math.min(340, r.width));
    for (const [k, v] of Object.entries({ position: 'fixed', display: 'block', margin: '0', padding: '0', border: '0', 'z-index': '2147483647',
      width: w + 'px', left: Math.max(4, Math.min(r.left, innerWidth - w - 4)) + 'px', top: r.bottom + 3 + 'px' })) mini.style.setProperty(k, v, 'important');
    (field.form || field.parentElement || document.documentElement).appendChild(mini);
    if (!isTop) mini.style.setProperty('top', topFor(r, mini.getBoundingClientRect().height) + 'px', 'important');
    miniFor = field;
  };
  document.addEventListener('mousedown', (e) => { if (mini && e.target !== mini && !mini.contains(e.target)) hideMini(); }, true);
  window.addEventListener('scroll', hideMini, true);
  const S = cfg.str || {};

  // ---- strong password on sign-up and change-password forms (Safari's "Use Strong Password")
  const pwKey = (x) => `${x.name || ''} ${x.id || ''} ${x.getAttribute('aria-label') || ''} ${x.placeholder || ''}`;
  const isNewPw = (pw) => {
    const ac = pw.autocomplete || '';
    if (/new-password/.test(ac)) return true;
    if (/current-password/.test(ac)) return false;
    const f = pw.form;
    const all = [...(f || document).querySelectorAll('input[type=password]')].filter(visible);
    if (all.length >= 2 && all.length <= 3) return pw !== all[0] || all.length === 2;
    const ctx = pwKey(pw) + (f ? ` ${f.id || ''} ${f.getAttribute('action') || ''} ${f.className || ''} ${f.getAttribute('name') || ''}` : '');
    return /new.?pass|confirm|regist|signup|sign.?up|create|repeat|retype|join|rejestr|nowe|powt/i.test(ctx);
  };
  const newFields = (pw) => {
    const all = [...(pw.form || document).querySelectorAll('input[type=password]')].filter((x) => visible(x) && !x.disabled && !x.readOnly);
    const fresh = all.filter((x) => !/current-password/.test(x.autocomplete || ''));
    return fresh.length === 3 ? fresh.slice(1) : fresh;   // current + new + repeat
  };
  const offerStrong = async (pw) => {
    if (pw.value || miniFor === pw || !isNewPw(pw) || Date.now() < suppressUntil || !inUse()) return;
    let gen = null;
    try { gen = await ipcRenderer.invoke('page:pwGenerate'); } catch {}
    if (!gen || document.activeElement !== pw || pw.value) return;
    hide();
    showMini(pw, 'Savanna', [{ icon: '🔑', text: S.strong || 'Use strong password', sub: gen, pick: () => {
      for (const f of newFields(pw)) { setValue(f, gen); glow(f); }
      suppressUntil = Date.now() + 5000;
    } }]);
  };
  const wiredNew = new WeakSet();
  const scanNew = () => {
    for (const pw of document.querySelectorAll('input[type=password]')) {
      if (wiredNew.has(pw)) continue;
      wiredNew.add(pw);
      pw.addEventListener('focus', () => offerStrong(pw));
      pw.addEventListener('mousedown', (e) => { if (e.isTrusted && document.activeElement === pw) setTimeout(() => offerStrong(pw), 0); });
      pw.addEventListener('input', () => { if (miniFor === pw && pw.value) hideMini(); });
      pw.addEventListener('blur', () => setTimeout(() => { if (miniFor === pw) hideMini(); }, 150));
      if (document.activeElement === pw) offerStrong(pw);
    }
  };

  // ---- one-time codes (2FA) of saved logins
  const isOtp = (x) => x.tagName === 'INPUT' && !x.readOnly && !x.disabled && ['text', 'tel', 'number', ''].includes(x.type) && visible(x)
    && (/one-time-code/.test(x.autocomplete || '')
      || (/otp|totp|2fa|mfa|one.?time|verif\w*.?code|auth\w*.?code|security.?code|kod.?(weryf|jednoraz|uwierz)|token/i.test(pwKey(x))
        && !/cvc|cvv|card|karty|zip|postal|pocztow|captcha|sms|phone|telefon|promo|coupon|kupon/i.test(pwKey(x))));
  const fillCode = (field, code) => {
    if (field.maxLength === 1) {   // one box per digit
      const boxes = [...(field.form || field.parentElement.parentElement || document).querySelectorAll('input')].filter((x) => x.maxLength === 1 && visible(x));
      const start = Math.max(0, boxes.indexOf(field));
      [...code].forEach((d, i) => { const b = boxes[start + i]; if (b) { setValue(b, d); glow(b); } });
      return;
    }
    setValue(field, code); glow(field);
  };
  const offerOtp = async (field) => {
    if (field.value || miniFor === field || !inUse()) return;
    let list = [];
    try { list = await ipcRenderer.invoke('page:otpQuery'); } catch {}
    if (!list.length || document.activeElement !== field || field.value) return;
    hide();
    showMini(field, S.otpHead || 'Savanna', list.slice(0, 6).map((it) => ({ icon: '🔢', text: S.otpFill || 'Fill code', sub: it.username || '—', pick: async () => {
      const code = await ipcRenderer.invoke('page:otpFill', it.id);
      if (code) fillCode(field, code);
    } })));
  };
  const wiredOtp = new WeakSet();
  const scanOtp = () => {
    for (const x of document.querySelectorAll('input')) {
      if (wiredOtp.has(x) || !isOtp(x)) continue;
      wiredOtp.add(x);
      x.addEventListener('focus', () => offerOtp(x));
      x.addEventListener('mousedown', (e) => { if (e.isTrusted && document.activeElement === x) setTimeout(() => offerOtp(x), 0); });
      x.addEventListener('blur', () => setTimeout(() => { if (miniFor === x) hideMini(); }, 150));
      if (document.activeElement === x) offerOtp(x);
    }
  };
  const scanAll = () => { scan(); scanNew(); scanOtp(); };

  window.addEventListener('scroll', hide, true);
  const start = () => { scanAll(); new MutationObserver((ms) => { if (ms.every((m) => [...m.addedNodes, ...m.removedNodes].every((n) => n === box || n.nodeName === 'SAVANNA-AUTOFILL'))) return; clearTimeout(start.t); start.t = setTimeout(scanAll, 300); }).observe(document.documentElement, { childList: true, subtree: true }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}

// ---------------------------------------------------------------- payment cards: autofill on card forms
// Only in secure contexts (https/localhost) and only in fields that say they are card fields. The card number comes
// from the main process after a real click on our list and the system password; the CVV is never filled.
if (isTop && window.isSecureContext && /^https?:$/.test(location.protocol)) {
  const ac = (x) => (x.getAttribute('autocomplete') || '').toLowerCase();
  const key = (x) => `${x.name || ''} ${x.id || ''} ${x.getAttribute('placeholder') || ''} ${x.getAttribute('aria-label') || ''}`.toLowerCase();
  const isNum = (x) => x.tagName === 'INPUT' && (/cc-number/.test(ac(x)) || (/^(text|tel|number|)$/.test(x.type) && /card.?num|cc.?num|cardnumber|numer.?karty|kartennummer/.test(key(x))));
  const find = (scope, test) => [...scope.querySelectorAll('input, select')].find(test);
  const setVal = (el, v) => {
    if (!el) return;
    if (el.tagName === 'SELECT') {
      const want = [String(v), String(v).padStart(2, '0'), String(v).slice(-2)];
      const opt = [...el.options].find((o) => want.includes(o.value) || want.includes(o.text.trim()));
      if (!opt) return;
      el.value = opt.value;
    } else {
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      proto.set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const fillCard = (numEl, c) => {
    const scope = numEl.form || document;
    const mm = String(c.expMonth).padStart(2, '0'), yy = String(c.expYear).slice(-2), yyyy = String(c.expYear);
    setVal(numEl, c.number);
    setVal(find(scope, (x) => /cc-name/.test(ac(x)) || /card.?holder|name.?on.?card|cc.?name|cardname|imi[eę].*karc|właściciel/.test(key(x))), c.holder);
    const exp = find(scope, (x) => /^cc-exp$/.test(ac(x)) || (x.tagName === 'INPUT' && /expir|exp.?date|mm.?\/.?yy|ważno/.test(key(x)) && !/month|year|mies|rok/.test(key(x))));
    if (exp) setVal(exp, (exp.maxLength >= 7 && exp.maxLength < 100) || /yyyy|rrrr/.test(key(exp)) ? `${mm}/${yyyy}` : `${mm}/${yy}`);
    const month = find(scope, (x) => /cc-exp-month/.test(ac(x)) || /exp.?month|expmonth|exp.?mm|miesi/.test(key(x)));
    setVal(month, x2(month, mm, c.expMonth));
    const year = find(scope, (x) => /cc-exp-year/.test(ac(x)) || /exp.?year|expyear|exp.?yy|rok/.test(key(x)));
    setVal(year, year && year.tagName === 'INPUT' && year.maxLength === 2 ? yy : yyyy);
    const cvc = find(scope, (x) => /cc-csc/.test(ac(x)) || /cvc|cvv|csc|security.?code|kod.?bezp/.test(key(x)));
    if (cvc) cvc.focus();   // the security code is typed by you
  };
  function x2(el, mm, m) { return el && el.tagName === 'SELECT' ? String(m) : mm; }

  let cbox = null, cfor = null;
  const hideC = () => { if (cbox) { cbox.remove(); cbox = null; cfor = null; } };
  const showC = async (field) => {
    if (cfor === field) return;
    let list = [];
    try { list = await ipcRenderer.invoke('page:cardQuery'); } catch {}
    if (!list.length || document.activeElement !== field) return;
    hideC();
    cbox = document.createElement('savanna-autofill');
    const root = cbox.attachShadow({ mode: 'closed' });
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    root.innerHTML = `<style>
      .l{font:13px/1.25 Ubuntu,Cantarell,system-ui,sans-serif;background:${dark ? '#161a2e' : '#fbfaff'};color:${dark ? '#ecebff' : '#1f1a3a'};
         border-radius:9px;box-shadow:0 8px 24px rgba(40,20,120,.30),0 0 0 1px rgba(124,92,255,.30);padding:4px}
      .i{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:default}
      .i:hover,.i.sel{background:linear-gradient(90deg,#7c5cff,#22b8e6);color:#fff}
      .u{flex:1;white-space:nowrap}.r{font-size:11px;opacity:.7}.h{font-size:11px;opacity:.6;padding:3px 8px 2px}</style><div class="l"><div class="h">Savanna</div></div>`;
    const l = root.querySelector('.l');
    list.forEach((c, i) => {
      const row = document.createElement('div');
      row.className = 'i' + (i === 0 ? ' sel' : '');
      row.innerHTML = '<span>💳</span><span class="u"></span><span class="r"></span>';
      row.querySelector('.u').textContent = c.label;
      row.querySelector('.r').textContent = c.exp;
      row.addEventListener('mousedown', async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!e.isTrusted || e.button !== 0) return;
        hideC();
        const card = await ipcRenderer.invoke('page:cardFill', c.id);   // asks for the system password
        if (card) fillCard(field, card);
      });
      l.appendChild(row);
    });
    const r = field.getBoundingClientRect();
    for (const [k, v] of Object.entries({ position: 'fixed', display: 'block', 'z-index': '2147483647', left: r.left + 'px', top: r.bottom + 3 + 'px', width: Math.max(220, Math.min(320, r.width)) + 'px' })) cbox.style.setProperty(k, v, 'important');
    (field.form || document.documentElement).appendChild(cbox);
    cfor = field;
  };
  const wiredC = new WeakSet();
  const scanC = () => {
    for (const x of document.querySelectorAll('input')) {
      if (wiredC.has(x) || !isNum(x)) continue;
      wiredC.add(x);
      x.addEventListener('focus', () => showC(x));
      x.addEventListener('mousedown', (e) => { if (e.isTrusted && document.activeElement === x) setTimeout(() => showC(x), 0); });
      x.addEventListener('blur', () => setTimeout(() => { if (cfor === x) hideC(); }, 150));
      x.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideC(); });
      if (document.activeElement === x) showC(x);
    }
  };
  document.addEventListener('mousedown', (e) => { if (cbox && e.target !== cbox && !cbox.contains(e.target)) hideC(); }, true);
  const startC = () => { scanC(); new MutationObserver(() => { clearTimeout(startC.t); startC.t = setTimeout(scanC, 400); }).observe(document.documentElement, { childList: true, subtree: true }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startC); else startC();
}

// ---------------------------------------------------------------- hide items on a page (Safari's Distraction Control)
// Items you hid stay hidden on this site through a user stylesheet. "Hide items…" turns on a picker: the item under
// the pointer is outlined, a click hides it (the click never reaches the page), Escape or "Done" ends it.
if (/^https?:$/.test(location.protocol) && window.top === window) {
  const rule = (sel) => `${sel}{display:none!important}`;
  const apply = (list) => { for (const sel of list || []) { try { document.querySelector(sel); webFrame.insertCSS(rule(sel), { cssOrigin: 'user' }); } catch {} } };
  apply(cfg.hide);
  const esc = (s) => CSS.escape(s);
  const volatile = /\d{4,}|^(is-|has-)?(active|hover|focus|focused|open|opened|visible|selected|show|shown|sticky|fixed)$|^(css|sc|jsx|svelte|emotion)-|__[a-z0-9]{5,}$/i;
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
  function selectorFor(el) {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      if (e.id && !/\d{3,}|^[a-f0-9-]{12,}$/i.test(e.id) && unique('#' + esc(e.id))) { parts.unshift('#' + esc(e.id)); if (unique(parts.join(' > '))) return parts.join(' > '); break; }
      if (e === document.body) { parts.unshift('body'); break; }
      let p = e.tagName.toLowerCase();
      const cls = [...e.classList].filter((c) => !volatile.test(c) && c.length < 40).slice(0, 3);
      p += cls.map((c) => '.' + esc(c)).join('');
      const par = e.parentElement;
      if (par) {
        const same = [...par.children].filter((x) => x.tagName === e.tagName && cls.every((c) => x.classList.contains(c)));
        if (same.length > 1) p += `:nth-of-type(${[...par.children].filter((x) => x.tagName === e.tagName).indexOf(e) + 1})`;
      }
      parts.unshift(p);
      if (parts.length >= 2 && unique(parts.join(' > '))) return parts.join(' > ');
    }
    return parts.join(' > ');
  }
  // the item to hide: the outermost wrapper with the same box, and never a tiny inline bit
  function pickTarget(t) {
    if (!t || t.nodeType !== 1 || t === document.body || t === document.documentElement) return null;
    let e = t;
    for (;;) {
      const p = e.parentElement;
      if (!p || p === document.body || p === document.documentElement) break;
      const a = e.getBoundingClientRect(), b = p.getBoundingClientRect();
      const same = Math.abs(a.width - b.width) < 3 && Math.abs(a.height - b.height) < 3;
      if (same || a.width < 40 || a.height < 18) e = p; else break;
    }
    const r = e.getBoundingClientRect();
    if (r.width >= innerWidth - 4 && r.height >= innerHeight - 4) return null;   // the whole page
    return e;
  }
  let picking = false, box = null, cur = null;
  const outline = () => {
    if (!box) {
      box = document.createElement('savanna-picker');
      const root = box.attachShadow({ mode: 'closed' });
      root.innerHTML = '<style>div{position:fixed;pointer-events:none;border-radius:6px;background:rgba(124,92,255,.18);box-shadow:0 0 0 2px #7c5cff,0 0 18px rgba(124,92,255,.55);transition:all .08s}</style><div></div>';
      box._d = root.querySelector('div');
      for (const [k, v] of Object.entries({ position: 'fixed', inset: '0', 'pointer-events': 'none', 'z-index': '2147483647', display: 'block' })) box.style.setProperty(k, v, 'important');
    }
    if (!box.isConnected) document.documentElement.appendChild(box);
    return box._d;
  };
  const paint = () => {
    const d = outline();
    if (!cur || !cur.isConnected) { d.style.display = 'none'; return; }
    const r = cur.getBoundingClientRect();
    Object.assign(d.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  };
  const stopEv = (e) => { if (!picking || !e.isTrusted) return; e.preventDefault(); e.stopImmediatePropagation(); };
  const onMove = (e) => { if (!picking) return; const t = pickTarget(e.target); if (t !== cur) { cur = t; paint(); } };
  const onClick = (e) => {
    if (!picking || !e.isTrusted || e.button !== 0) return;
    stopEv(e);
    const t = pickTarget(e.target);
    if (!t) return;
    const sel = selectorFor(t);
    if (!sel || sel === 'body') return;
    t.style.setProperty('transition', 'opacity .3s, transform .3s', 'important');
    t.style.setProperty('opacity', '0', 'important');
    t.style.setProperty('transform', 'scale(.96)', 'important');
    setTimeout(() => { apply([sel]); cur = null; paint(); }, 320);
    ipcRenderer.send('page:hideAdd', sel);
  };
  const onKey = (e) => { if (picking && e.key === 'Escape') { stopEv(e); ipcRenderer.send('page:pickEnd'); setPick(false); } };
  function setPick(on) {
    if (on === picking) return;
    picking = on;
    const f = on ? 'addEventListener' : 'removeEventListener';
    window[f]('mousemove', onMove, true);
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick', 'contextmenu']) window[f](ev, stopEv, true);
    window[f]('click', onClick, true);
    window[f]('keydown', onKey, true);
    window[f]('scroll', paint, true);
    if (!on) { cur = null; if (box) box.remove(); }
    document.documentElement.style.cursor = on ? 'crosshair' : '';
  }
  ipcRenderer.on('savanna:pick', (_e, on) => setPick(!!on));
}

// ---------------------------------------------------------------- translator (selection + whole page)
// Main decides (language, engine, settings); this part reports the page language, replaces a selection with its
// translation, and translates the page in place: runs of text with their inline elements (links, bold…) are sent as
// small HTML snippets where each element is only a numbered placeholder. The translation is parsed in an inert
// <template> and only its text is used: the page's own elements are reused (with their listeners), nothing from the
// translation is ever inserted as markup. "Show original" puts the original nodes back.
if (/^https?:$/.test(location.protocol)) {
  ipcRenderer.on('savanna:trReplace', (_e, text) => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !String(sel).trim()) return;
    const r = sel.getRangeAt(0);
    const node = document.createTextNode(String(text));
    r.deleteContents(); r.insertNode(node);
    sel.removeAllRanges();
    const nr = document.createRange(); nr.selectNode(node); sel.addRange(nr);
  });
}
if (/^https?:$/.test(location.protocol) && window.top === window) {
  // the page says "do not translate me" (Google's convention, also honoured by Chrome and Firefox)
  const optedOut = () => document.documentElement.getAttribute('translate') === 'no' || !!document.querySelector('meta[name="google"][content="notranslate"]');
  let reported = '';
  const report = () => {
    if (!document.body) return;
    let sample = '';
    try { sample = (document.title + '\n' + document.body.innerText).slice(0, 3000); } catch {}
    if (sample.replace(/\s+/g, '').length < 40 && reported) return;
    reported = sample.slice(0, 200);
    ipcRenderer.send('page:trLang', { lang: document.documentElement.lang || '', sample, optOut: optedOut() });
  };
  const later = () => { setTimeout(report, 700); setTimeout(() => { if (!reported || reported.replace(/\s+/g, '').length < 40) report(); }, 3000); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', later); else later();

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'KBD', 'SAMP', 'VAR', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'IMG', 'PICTURE', 'BR', 'WBR', 'HR']);
  const BOUNDARY = new Set(['PRE', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'SVG', 'MATH', 'IFRAME', 'HEAD']);
  const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'DATA', 'DFN', 'EM', 'FONT', 'I', 'LABEL', 'MARK', 'Q', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'BIG', 'TT', 'DEL', 'INS']);
  const noTranslate = (el) => el.getAttribute('translate') === 'no' || el.classList.contains('notranslate') || el.isContentEditable;
  const atomic = (el) => SKIP.has(el.tagName) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || noTranslate(el);
  const inlineMemo = new WeakMap();
  function isInline(el) {
    if (inlineMemo.has(el)) return inlineMemo.get(el);
    let v = INLINE.has(el.tagName) && !noTranslate(el);
    if (v) for (const c of el.children) if (!isInline(c) && !atomic(c)) { v = false; break; }
    inlineMemo.set(el, v);
    return v;
  }
  const letters = /\p{L}/u;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  let runs = [];          // { parent, orig: Node[], cur: Node[] | null, map: Element[], html }
  const saved = new Map(); // element -> its original child nodes (elements whose content was replaced)
  let gen = 0, active = false, observer = null, origTitle = null, newRuns = [], mutTimer = null;
  let seen = new WeakSet();   // text nodes that are already part of a run (or written by us)

  function serialize(nodes, map) {
    let out = '';
    for (const n of nodes) {
      if (n.nodeType === 3) out += esc(n.data);
      else if (n.nodeType === 1) {
        const id = map.push(n) - 1;
        if (atomic(n)) n.__trSp = { before: hadSpace(n, 'previousSibling'), after: hadSpace(n, 'nextSibling') };
        if (n.tagName === 'BR') out += `<br id="s${id}">`;
        else if (atomic(n)) out += `<span id="s${id}"></span>`;
        else { const tag = n.tagName === 'A' ? 'a' : n.tagName === 'B' || n.tagName === 'STRONG' ? 'b' : n.tagName === 'I' || n.tagName === 'EM' ? 'i' : 'span'; out += `<${tag} id="s${id}">${serialize(n.childNodes, map)}</${tag}>`; }
      }
    }
    return out;
  }
  function textOf(nodes) {
    let s = '';
    for (const n of nodes) { if (n.nodeType === 3) s += n.data; else if (n.nodeType === 1 && !atomic(n)) s += textOf(n.childNodes); }
    return s;
  }
  function collect(root, out) {
    let run = null;
    const flush = () => {
      if (run && letters.test(textOf(run.orig))) out.push(run);
      run = null;
    };
    for (const n of Array.from(root.childNodes)) {
      if (n.nodeType === 3) {
        if (seen.has(n)) { flush(); continue; }
        (run = run || { parent: root, orig: [], cur: null, map: [] }).orig.push(n);
      } else if (n.nodeType === 1) {
        if (BOUNDARY.has(n.tagName)) { flush(); continue; }
        if (n.tagName === 'SAVANNA-PICKER') continue;
        if (isInline(n) || atomic(n)) (run = run || { parent: root, orig: [], cur: null, map: [] }).orig.push(n);
        else { flush(); if (!noTranslate(n)) collect(n, out); }
      }
    }
    flush();
  }
  function markSeen(nodes) { for (const n of nodes) { if (n.nodeType === 3) seen.add(n); else if (n.nodeType === 1) markSeen(n.childNodes); } }

  function apply(run, html) {
    if (!run.parent.isConnected || !run.orig.every((n) => n.parentNode === run.parent)) return false;
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const used = new Set();
    const build = (src) => {
      const res = [];
      for (const c of src.childNodes) {
        if (c.nodeType === 3) { const t = document.createTextNode(c.data); seen.add(t); res.push(t); continue; }
        if (c.nodeType !== 1) continue;
        const m = /^s(\d+)$/.exec(c.id || '');
        const el = m ? run.map[Number(m[1])] : null;
        if (el && !used.has(el)) {
          used.add(el);
          if (!atomic(el)) { if (!saved.has(el)) saved.set(el, Array.from(el.childNodes)); el.replaceChildren(...build(c)); }
          res.push(el);
        } else res.push(...build(c));
      }
      return res;
    };
    const nodes = build(tpl.content);
    spaces(nodes);
    for (const el of used) if (!atomic(el)) spaces(Array.from(el.childNodes));
    // an element the engine dropped (rare) stays, with its original text, at the end of the run
    for (const n of run.orig) if (n.nodeType === 1 && !used.has(n)) nodes.push(n);
    const mark = document.createComment('');
    run.parent.insertBefore(mark, run.orig[0]);
    for (const n of run.orig) n.remove();
    for (const n of nodes) run.parent.insertBefore(n, mark);
    mark.remove();
    run.cur = nodes;
    return true;
  }
  // the engine glues untranslated elements (code, icons) to the next word: give them back the spaces they had
  const hadSpace = (n, side) => { const s = n && n[side]; return !!s && s.nodeType === 3 && (side === 'nextSibling' ? /^\s/.test(s.data) : /\s$/.test(s.data)); };
  function spaces(list) {
    list.forEach((n, i) => {
      if (n.nodeType !== 1 || !atomic(n) || !n.__trSp) return;
      const prev = list[i - 1], next = list[i + 1];
      if (n.__trSp.after && next && next.nodeType === 3 && !/^[\s.,;:!?)\]]/.test(next.data)) next.data = ' ' + next.data;
      if (n.__trSp.before && prev && prev.nodeType === 3 && !/\s$/.test(prev.data)) prev.data += ' ';
    });
  }
  function restore() {
    if (observer) observer.disconnect();
    for (const [el, kids] of saved) el.replaceChildren(...kids);
    saved.clear();
    for (const run of runs) {
      if (!run.cur || !run.cur.length || !run.cur[0].parentNode) { run.cur = null; continue; }
      const parent = run.cur[0].parentNode;
      const mark = document.createComment('');
      parent.insertBefore(mark, run.cur[0]);
      for (const n of run.cur) n.remove();
      for (const n of run.orig) parent.insertBefore(n, mark);
      mark.remove();
      run.cur = null;
    }
    if (origTitle != null) { document.title = origTitle; origTitle = null; }
  }

  // runs in or near the viewport first, then down the page
  function order(list) {
    const h = innerHeight;
    const pos = new Map();
    for (const r of list) {
      let y = 1e9;
      try { const b = r.parent.getBoundingClientRect(); y = b.bottom < 0 ? 5e8 - b.bottom : b.top > h ? b.top - h : -1; } catch {}
      pos.set(r, y);
    }
    return list.sort((a, b) => pos.get(a) - pos.get(b));
  }

  async function translateRuns(list, g, progress) {
    let done = 0;
    for (const r of list) r.html = serialize(r.orig, r.map);
    for (let i = 0; i < list.length;) {
      const chunk = [];
      let len = 0;
      while (i < list.length && chunk.length < 30 && (len < 2500 || !chunk.length)) { chunk.push(list[i]); len += list[i].html.length; i++; }
      const out = await ipcRenderer.invoke('page:trRun', chunk.map((r) => r.html));
      if (g !== gen) return false;
      if (observer) observer.disconnect();
      chunk.forEach((r, k) => { if (typeof out[k] === 'string') apply(r, out[k]); });
      if (observer) watch();
      done += chunk.length;
      if (progress) ipcRenderer.send('page:trState', { state: 'working', done, total: list.length });
    }
    return true;
  }

  function watch() {
    if (!observer) {
      observer = new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType === 1 && !BOUNDARY.has(n.tagName) && n.tagName !== 'SAVANNA-PICKER') newRuns.push(n);
          else if (n.nodeType === 3 && !seen.has(n) && n.parentElement) newRuns.push(n.parentElement);
        }
        if (newRuns.length) { clearTimeout(mutTimer); mutTimer = setTimeout(translateAdded, 600); }
      });
    }
    observer.observe(document.body, { childList: true, subtree: true });
  }
  async function translateAdded() {
    const roots = newRuns.splice(0);
    if (!active) return;
    const list = [];
    for (const el of new Set(roots)) {
      if (!el.isConnected || el.closest('pre,code,textarea,[translate="no"],.notranslate')) continue;
      collect(el, list);
    }
    const fresh = list.filter((r) => r.orig.every((n) => n.nodeType !== 3 || !seen.has(n)));
    if (!fresh.length) return;
    for (const r of fresh) markSeen(r.orig);
    runs.push(...fresh);
    try { await translateRuns(order(fresh), gen, false); } catch {}
  }

  async function translatePage() {
    const g = ++gen;
    if (active) restore();
    active = true;
    runs = []; seen = new WeakSet(); clearTimeout(mutTimer); newRuns = [];
    collect(document.body, runs);
    for (const r of runs) markSeen(r.orig);
    const list = order(runs.slice());
    ipcRenderer.send('page:trState', { state: 'working', done: 0, total: list.length });
    try {
      if (document.title && letters.test(document.title)) {
        const [t] = await ipcRenderer.invoke('page:trRun', [esc(document.title)]);
        if (g !== gen) return;
        const tpl = document.createElement('template'); tpl.innerHTML = t || '';
        origTitle = document.title;
        document.title = tpl.content.textContent || origTitle;
      }
      watch();
      if (!(await translateRuns(list, g, true))) return;
      ipcRenderer.send('page:trState', { state: 'done', done: list.length, total: list.length });
    } catch (e) {
      if (g !== gen) return;
      ipcRenderer.send('page:trState', { state: 'error', error: String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
  }
  function showOriginal() {
    gen++;
    active = false;
    if (observer) observer.disconnect();
    clearTimeout(mutTimer); newRuns = [];
    restore();
    runs = [];
    ipcRenderer.send('page:trState', { state: 'original' });
  }
  ipcRenderer.on('savanna:trPage', () => { translatePage(); });
  ipcRenderer.on('savanna:trOriginal', () => showOriginal());
}
