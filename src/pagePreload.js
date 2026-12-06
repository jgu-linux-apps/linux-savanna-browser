'use strict';
// Runs in every frame of every web page (sandboxed, isolated world).
// 1) Privacy patches in the page's main world: Global Privacy Control and fingerprinting noise.
// 2) A small API for Savanna's own pages (savanna://...), and only for them.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

let cfg = {};
try { cfg = ipcRenderer.sendSync('page:config') || {}; } catch {}

function protect(cfg) {
  try {
    if (cfg.gpc) {
      Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true });
    }
    if (!cfg.fp) return;
    // Seeded PRNG: stable for one site during one browser run, different between sites and runs.
    let s = cfg.seed >>> 0 || 1;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    const nav = Navigator.prototype;
    const hc = 4 + (cfg.seed % 2) * 4;
    Object.defineProperty(nav, 'hardwareConcurrency', { get: () => hc, configurable: true });
    Object.defineProperty(nav, 'deviceMemory', { get: () => 8, configurable: true });

    const noise = (data) => {
      const step = 97 + Math.floor(rnd() * 31);
      for (let i = Math.floor(rnd() * step) * 4; i < data.length; i += step * 4) data[i] ^= 1;
    };
    const C2D = CanvasRenderingContext2D.prototype;
    const getImageData = C2D.getImageData;
    C2D.getImageData = function (...a) {
      const img = getImageData.apply(this, a);
      try { noise(img.data); } catch {}
      return img;
    };
    const HCE = HTMLCanvasElement.prototype;
    const noisyCopy = (canvas) => {
      const w = canvas.width, h = canvas.height;
      if (!w || !h || w * h > 4e6) return null;
      const c = document.createElement('canvas');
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
    if (window.AudioBuffer) {
      const seen = new WeakSet();
      const gcd = AudioBuffer.prototype.getChannelData;
      AudioBuffer.prototype.getChannelData = function (...a) {
        const d = gcd.apply(this, a);
        if (!seen.has(d)) {
          seen.add(d);
          for (let i = 0; i < d.length; i += 100) d[i] += (rnd() - 0.5) * 1e-7;
        }
        return d;
      };
    }
    if (window.AnalyserNode) {
      const gf = AnalyserNode.prototype.getFloatFrequencyData;
      AnalyserNode.prototype.getFloatFrequencyData = function (arr) {
        gf.call(this, arr);
        for (let i = 0; i < arr.length; i += 10) arr[i] += (rnd() - 0.5) * 1e-4;
      };
    }
  } catch { /* never break the page */ }
}

// Media in a never-shown background tab waits until the tab is first shown (Chrome does this; Electron does not).
if (cfg.shown === false && /^https?:$/.test(location.protocol)) {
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

if (location.protocol === 'savanna:' && window.top === window) {
  const call = (name, ...args) => ipcRenderer.invoke('page:' + name, ...args);
  contextBridge.exposeInMainWorld('savanna', {
    strings: () => call('strings'),
    call,
    on: (channel, fn) => {
      if (!['bookmarks-changed', 'settings-changed', 'stats-changed', 'update-changed', 'passwords-changed', 'cards-changed', 'history-changed'].includes(channel)) return;
      ipcRenderer.on('page:' + channel, (_e, ...a) => fn(...a));
    },
  });
}

// ---------------------------------------------------------------- dark mode for web pages (Dark Reader, MIT)
// Pages with their own dark theme are left alone; the rest get Dark Reader's dynamic theme.
if (/^https?:$/.test(location.protocol)) {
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
  const setDark = (on) => {
    enabled = on;
    if (on && !native) {
      antiFlash(true);
      whenRoot(() => { const d = load(); if (d && enabled && !native) { try { d.enable(THEME); } catch {} } });
    } else {
      antiFlash(false);
      if (DR) try { DR.disable(); } catch {}
    }
  };
  const check = () => {
    if (!enabled || native) return;
    if (nativelyDark()) { native = true; antiFlash(false); if (DR) try { DR.disable(); } catch {} }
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
  const unreadable = () => {
    if (!document.body) return false;
    let n = 0, bad = 0;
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
      if (ratio(fg, bg) < 1.6) bad++;
    }
    return n >= 8 && bad / n > 0.5;
  };
  const guard = () => {
    if (!enabled || native || window.top !== window) return;
    try {
      if (unreadable()) { native = true; antiFlash(false); if (DR) try { DR.disable(); } catch {} console.warn('[Savanna] dark mode turned off on this page: text was unreadable'); }
    } catch {}
  };
  window.addEventListener('load', () => { setTimeout(guard, 1500); setTimeout(guard, 5000); });
  if (cfg.dark) setDark(true);
  document.addEventListener('DOMContentLoaded', () => { check(); setTimeout(check, 1200); });
  ipcRenderer.on('savanna:dark', (_e, on) => { native = false; setDark(!!on); if (on) setTimeout(check, 50); });
}

// ---------------------------------------------------------------- passwords: autofill + offer to save
// Usernames are listed under login fields; the password itself is sent by the main process only after a real
// click on our list, and only to a frame whose origin matches the saved login. Shadow DOM is closed.
if (/^https?:$/.test(location.protocol) && cfg.pw) {
  const wired = new WeakSet();
  let box = null, boxFor = null, hideTimer = null, lastOffer = 0;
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
    boxFor = field;
  };
  const show = async (field, userEl, pwEl) => {
    if (Date.now() < suppressUntil) return;
    if (pwEl && !visiblePw(pwEl)) pwEl = null;                           // hidden helper field (e.g. Google step 1)
    if (pwEl && /new-password/.test(pwEl.autocomplete || '')) return;   // sign-up / change-password form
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
  window.addEventListener('scroll', hide, true);
  const start = () => { scan(); new MutationObserver((ms) => { if (ms.every((m) => [...m.addedNodes, ...m.removedNodes].every((n) => n === box || n.nodeName === 'SAVANNA-AUTOFILL'))) return; clearTimeout(start.t); start.t = setTimeout(scan, 300); }).observe(document.documentElement, { childList: true, subtree: true }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}

// ---------------------------------------------------------------- payment cards: autofill on card forms
// Only in secure contexts (https/localhost) and only in fields that say they are card fields. The card number comes
// from the main process after a real click on our list and the system password; the CVV is never filled.
if (window.isSecureContext && /^https?:$/.test(location.protocol)) {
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
