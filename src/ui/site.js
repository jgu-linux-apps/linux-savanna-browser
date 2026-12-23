'use strict';
/* Questions from pages (permissions, HTTP sign-in, not responding), the site panel behind the padlock and the screen
   sharing picker. Shares the helpers of app.js ($, el, icon, S, overlay, fmtS). */
const popOpen = (id) => !$(id).hidden;
function showPop(id, anchor, width = 360) {
  const box = $(id), r = anchor.getBoundingClientRect();
  Object.assign(box.style, { left: Math.max(8, Math.min(window.innerWidth - width - 8, r.left)) + 'px', top: r.bottom + 8 + 'px' });
  if (box.hidden) { box.hidden = false; overlay(true); }
}
function hidePop(id) { if (popOpen(id)) { $(id).hidden = true; overlay(false); return true; } return false; }
const otherPops = () => { closeMenus(false); closeSuggest(); closeShield(); closeDl(); closeSite(); };

// ---------- questions: one at a time, always about the tab in front ----------
let askReq = null, askAt = 0;
function askDone(button) {
  if (!askReq || (button && Date.now() - askAt < 400)) return;   // a click meant for the page must not answer
  const req = askReq; askReq = null;
  const values = {};
  $('askpop').querySelectorAll('.askin').forEach((i) => { values[i.name] = i.value; });
  const chk = $('askpop').querySelector('.askchk');
  hidePop('askpop');
  $('askpop').textContent = '';
  ui.send('askDone', req.id, button, { check: !!(chk && chk.checked), values });
}
ui.on('ask', (req) => {
  if (!req) { askReq = null; hidePop('askpop'); $('askpop').textContent = ''; return; }
  otherPops();
  askReq = req; askAt = Date.now();
  const box = $('askpop');
  box.textContent = '';
  box.classList.toggle('warn', !!req.warn);
  const h = el('div', 'pwh'), k = el('span', 'pwk'), tx = el('div');
  k.appendChild(icon(req.icon || 'globe'));
  tx.appendChild(el('b', '', req.title));
  if (req.detail) tx.appendChild(el('div', 'pwu', req.detail));
  if (req.list) { const ul = el('ul', 'asklist'); for (const x of req.list) ul.appendChild(el('li', '', x)); tx.appendChild(ul); }
  h.append(k, tx); box.appendChild(h);
  if (req.note) box.appendChild(el('div', 'asknote', req.note));
  for (const f of req.inputs || []) {
    const i = el('input', 'askin'); i.name = f.name; i.type = f.type || 'text'; i.placeholder = f.label; i.setAttribute('aria-label', f.label);
    i.spellcheck = false; i.autocomplete = 'off'; i.value = f.value || '';
    box.appendChild(i);
  }
  if (req.check) {
    const l = el('label', 'trchk'), c = el('input', 'askchk'); c.type = 'checkbox'; c.checked = !!req.checked;
    l.append(c, el('span', '', req.check)); box.appendChild(l);
  }
  const acts = el('div', 'pwa');
  for (const b of req.buttons) { const e = el('button', 'pbtn ' + (b.cls || ''), b.label); e.dataset.act = b.id; e.addEventListener('click', () => askDone(b.id)); acts.appendChild(e); }
  box.appendChild(acts);
  showPop('askpop', $('pill'));
  const first = box.querySelector('.askin');   // only a sign-in window takes the keyboard: Enter must never allow a camera
  if (first) setTimeout(() => first.focus(), 0);
});
$('askpop').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('askin')) { const p = $('askpop').querySelector('.pbtn.primary'); askAt = 0; if (p) p.click(); }
});
document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (askReq) askDone(null); closeSite(); closeShare(null); });
$('backdrop').addEventListener('mousedown', () => { if (askReq && Date.now() - askAt > 400) askDone(null); closeSite(); closeShare(null); });

// ---------- site panel ----------
let siteOpen = null;
function closeSite() { siteOpen = null; if (hidePop('sitepop')) ui.send('menuClosed'); }
function renderSite(d) {
  const box = $('sitepop');
  siteOpen = d;
  box.textContent = '';
  const h = el('div', 'pwh'), k = el('span', 'pwk'), tx = el('div');
  k.appendChild(icon(d.secure ? 'lock' : 'warn'));
  tx.append(el('b', '', d.host), el('div', 'siteconn' + (d.secure ? '' : ' bad'), d.secure ? S.siteSecure : S.siteInsecure));
  if (!d.secure) tx.appendChild(el('div', 'sitesub', S.siteInsecureHint));
  else if (d.cert) tx.appendChild(el('div', 'sitesub', fmtS(S.siteCert, d.cert.issuer, d.cert.until)));
  h.append(k, tx); box.appendChild(h);
  box.appendChild(el('div', 'siteh', S.sitePerms));
  const list = el('div');
  for (const p of d.perms) {
    const row = el('div', 'siterow'), seg = el('div', 'seg');
    row.dataset.kind = p.kind;
    row.appendChild(el('span', '', S['kind_' + p.kind]));
    for (const [v, label] of [[null, S.siteAsk], [true, S.siteAllow], [false, S.siteBlock]]) {
      const b = el('button', (p.value === v ? 'on' : '') + (v === false ? ' no' : ''), label);
      b.dataset.v = String(v);
      b.addEventListener('click', async () => { const n = await ui.invoke('siteSet', p.kind, v); if (n && siteOpen) renderSite(Object.assign(n, { changed: true })); });
      seg.appendChild(b);
    }
    row.appendChild(seg); list.appendChild(row);
  }
  box.appendChild(list);
  if (d.changed) {
    const row = el('div', 'siterow'); row.appendChild(el('span', 'sitesub', S.siteReload));
    const b = el('button', 'pbtn', S.siteReloadBtn); b.id = 'sitereload'; b.addEventListener('click', () => { closeSite(); ui.send('reload', false); });
    row.appendChild(b); box.appendChild(row);
  }
  const row = el('div', 'siterow'), info = el('div');
  info.append(el('div', '', fmtS(S.siteData, d.cookies)), el('div', 'sitesub', d.cleared ? S.siteClearDone : S.siteForget));
  const c = el('button', 'pbtn', S.siteClear); c.id = 'siteclear'; c.disabled = !!d.cleared;
  c.addEventListener('click', async () => { c.disabled = true; const n = await ui.invoke('siteClear'); if (n && siteOpen) renderSite(Object.assign(n, { cleared: true, changed: true })); });
  row.append(info, c); box.appendChild(row);
}
$('securebtn').addEventListener('click', async () => {
  if (siteOpen) return closeSite();
  const d = await ui.invoke('siteInfo');
  if (!d) return;
  otherPops();
  renderSite(d);
  showPop('sitepop', $('securebtn'));
});

// ---------- screen sharing ----------
let shareReq = null, sharePick = null;
function closeShare(answer) {
  if (!shareReq) return;
  const id = shareReq.id; shareReq = null;
  const a = $('sharepop').querySelector('.askchk');
  if (answer && a) answer.audio = a.checked;
  hidePop('sharepop');
  ui.send('shareDone', id, answer);
}
ui.on('share', (req) => {
  if (!req) { shareReq = null; hidePop('sharepop'); return; }
  otherPops();
  shareReq = req; sharePick = null;
  const box = $('sharepop');
  box.textContent = '';
  const h = el('div', 'pwh'), k = el('span', 'pwk'); k.appendChild(icon('screen'));
  h.append(k, el('b', '', fmtS(S.shareTitle, req.host))); box.appendChild(h);
  const go = el('button', 'pbtn primary', S.shareStart); go.disabled = true; go.dataset.act = 'go';
  const pick = (b, what) => { box.querySelectorAll('.shareit').forEach((x) => x.classList.toggle('on', x === b)); sharePick = what; go.disabled = false; };
  box.appendChild(el('div', 'siteh', req.sources ? S.shareScreens : S.shareTabs));
  const list = el('div', 'sharelist' + (req.sources ? ' grid' : ''));
  for (const s of req.sources || req.tabs) {
    const b = el('button', 'shareit'); b.dataset.id = s.id;
    if (s.img) { const i = el('img', req.sources ? '' : 'fv'); i.src = s.img; i.onerror = () => i.replaceWith(icon('globe')); b.appendChild(i); } else b.appendChild(icon('globe'));
    b.appendChild(el('span', '', s.name));
    b.addEventListener('click', () => pick(b, req.sources ? { source: s.id } : { tab: s.id }));
    list.appendChild(b);
  }
  box.appendChild(list);
  if (!req.sources && req.audio) {
    const l = el('label', 'trchk'), c = el('input', 'askchk'); c.type = 'checkbox'; c.checked = true;
    l.append(c, el('span', '', S.shareAudio)); box.appendChild(l);
  }
  const acts = el('div', 'pwa');
  if (!req.sources) { const b = el('button', 'pbtn link', S.shareScreen); b.dataset.act = 'screen'; b.addEventListener('click', () => closeShare({ screen: true })); acts.appendChild(b); }
  const no = el('button', 'pbtn', S.askCancel); no.addEventListener('click', () => closeShare(null));
  go.addEventListener('click', () => closeShare(sharePick));
  acts.append(no, go); box.appendChild(acts);
  showPop('sharepop', $('pill'));
});
