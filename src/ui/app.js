'use strict';
/* Savanna toolbar / tab strip renderer. All browser logic lives in the main process; this file only draws state
   and sends user intents through window.ui (uiPreload.js). */
const $ = (id) => document.getElementById(id);
let S = {};            // strings
let state = { tabs: [] };
let focusedAddress = false;
let suggestions = [];
let selIndex = -1;
let typed = '';
const isPrivate = new URLSearchParams(location.search).get('private') === '1';
if (isPrivate) document.body.classList.add('private');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const icon = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + name); s.appendChild(u); return s; };

// ---------- height reporting ----------
const bars = $('bars');
new ResizeObserver(() => ui.send('height', bars.offsetHeight)).observe(bars);

// ---------- overlay (popovers above the page) ----------
let overlayOpen = 0;
function overlay(on) {
  overlayOpen = Math.max(0, overlayOpen + (on ? 1 : -1));
  $('backdrop').hidden = overlayOpen === 0;
  ui.send('overlay', overlayOpen > 0);
}
$('backdrop').addEventListener('mousedown', () => { closeMenus(true); closeSuggest(); closeShield(); closeDl(); if (pwShown) ui.send('pwPrompt', 'dismiss'); if (focusedAddress) $('address').blur(); });
$('backdrop').addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- tabs ----------
let dragId = null, dragStack = null;   // the tab or coloured group being dragged
const foreignTab = (e) => dragId == null && dragStack == null && e.dataTransfer.types.includes('text/x-savanna-tab');   // from another window
function dropOn(e, tabId) {
  e.preventDefault();
  if (dragStack != null) ui.send('moveStack', dragStack, tabId);
  else if (dragId == null) { const id = Number(e.dataTransfer.getData('text/x-savanna-tab')); if (id) ui.send('adoptTab', id, tabId); }
  else if (dragId !== tabId) ui.send('moveTab', dragId, state.tabs.findIndex((z) => z.id === tabId));
}
// Buttons inside a tab act on mouseup: a mousedown on the tab activates it and the strip is redrawn,
// so a 'click' (down and up on the same element) would never arrive on the new button.
function tabButton(btn, fn) {
  btn.draggable = false;
  btn.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); });
  btn.addEventListener('mouseup', (e) => { if (e.button === 0) { e.stopPropagation(); fn(); } });
}
// The active tab IS the address pill; the other tabs sit before and after it. The pill element never moves in the
// DOM (moving a focused <input> would blur it), only the inactive tabs around it are rebuilt.
// Closing tabs with the mouse freezes the strip (like Chrome/Safari): every item keeps its width and the first one its
// position, so the next tab slides under the cursor and a second click closes it instead of hitting the address field.
// The normal layout comes back when the pointer leaves the strip.
let freeze = null;
const stripKey = (c) => (c.id === 'pill' ? 'pill' : c.dataset.id);
function freezeStrip() {
  const strip = $('strip'), sr = strip.getBoundingClientRect(), kids = [...strip.children];
  if (!kids.length) return;
  const w = new Map();
  for (const c of kids) w.set(stripKey(c), c.getBoundingClientRect().width);
  freeze = { lead: Math.max(0, kids[0].getBoundingClientRect().left - sr.left), w };
}
function applyFreeze() {
  const strip = $('strip');
  strip.style.justifyContent = freeze ? 'flex-start' : '';
  strip.style.paddingLeft = freeze ? freeze.lead + 'px' : '';
  for (const c of strip.children) {
    const px = freeze && freeze.w.get(stripKey(c));
    c.style.flex = px ? '0 0 auto' : ''; c.style.width = px ? px + 'px' : '';
    c.style.minWidth = px ? '0' : ''; c.style.maxWidth = px ? 'none' : '';
  }
}
function releaseStrip() { if (!freeze) return; freeze = null; applyFreeze(); }
function closeByMouse(id) { freezeStrip(); applyFreeze(); ui.send('close', id); }
$('strip').addEventListener('mouseleave', releaseStrip);
window.addEventListener('resize', releaseStrip);

function renderTabs() {
  const strip = $('strip'), pill = $('pill');
  for (const c of [...strip.children]) if (c !== pill) c.remove();
  const ai = Math.max(0, state.tabs.findIndex((z) => z.id === state.active));
  strip.classList.toggle('multi', state.tabs.length > 1);
  const chips = new Set();
  state.tabs.forEach((tb, i) => {
    const st = tb.stack && stackOf(tb.stack);
    if (st && !chips.has(st.id)) {
      chips.add(st.id);
      const c = stackChip(st, state.tabs.filter((x) => x.stack === st.id).length);
      if (i <= ai) strip.insertBefore(c, pill); else strip.appendChild(c);
    }
    if (i === ai || (st && st.collapsed)) return;
    const d = el('div', 'tab' + (tb.loading ? ' loading' : '') + (tb.pinned ? ' pinned' : '') + (tb.asleep ? ' asleep' : '') + (st ? ` ing c-${st.color}` : ''));
    d.dataset.id = tb.id;
    d.title = tb.title;
    d.draggable = true;
    const fav = el('span', 'fav');
    if (tb.favicon) { const img = el('img'); img.src = tb.favicon; img.onerror = () => { img.remove(); fav.appendChild(icon('globe')); }; fav.appendChild(img); }
    else fav.appendChild(icon('globe'));
    d.appendChild(fav);
    d.appendChild(el('span', 'title', tb.title));
    if (tb.audible || tb.muted) {
      const a = el('button', 'aud'); a.appendChild(icon(tb.muted ? 'muted' : 'speaker'));
      tabButton(a, () => ui.send('mute', tb.id));
      d.appendChild(a);
    }
    const x = el('button', 'x'); x.appendChild(icon('close')); x.title = S.closeTab || '';
    tabButton(x, () => closeByMouse(tb.id));
    d.appendChild(x);
    d.addEventListener('mousedown', (e) => { if (e.button === 0) ui.send('activate', tb.id); });
    d.addEventListener('auxclick', (e) => { if (e.button === 1) closeByMouse(tb.id); });
    d.addEventListener('contextmenu', (e) => { e.preventDefault(); ui.send('tabMenu', tb.id, e.clientX, e.clientY); });
    d.addEventListener('dragstart', (e) => { dragId = tb.id; d.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-savanna-tab', String(tb.id)); });
    d.addEventListener('dragend', (e) => {
      dragId = null; d.classList.remove('dragging');
      // let go well below the bar or outside the window: the tab gets a window of its own
      const out = e.clientY > bars.offsetHeight + 60 || e.clientY < -40 || e.clientX < -40 || e.clientX > window.innerWidth + 40;
      if (e.dataTransfer.dropEffect === 'none' && out && state.tabs.length > 1) ui.send('detachTab', tb.id);
    });
    d.addEventListener('dragover', (e) => { if (dragId != null || dragStack != null || foreignTab(e)) e.preventDefault(); });
    d.addEventListener('drop', (e) => dropOn(e, tb.id));
    if (i < ai) strip.insertBefore(d, pill); else strip.appendChild(d);
  });
  applyFreeze();
  const act = state.tabs[ai];
  const aud = $('pillaud');
  const as = act && act.stack && stackOf(act.stack);
  pill.classList.remove(...[...pill.classList].filter((c) => c.startsWith('c-')));
  pill.classList.toggle('ing', !!as); if (as) pill.classList.add('c-' + as.color);
  pill.classList.toggle('pinned', !!(act && act.pinned));
  $('ovbtn').hidden = state.tabs.length < 2 && !(state.stacks || []).length;
  aud.hidden = !(act && (act.audible || act.muted));
  if (act) aud.querySelector('use').setAttribute('href', act.muted ? '#i-muted' : '#i-speaker');
  const g = state.group;
  $('groupname').textContent = g && g.name ? g.name : '';
  $('groupbtn').classList.toggle('named', !!(g && g.name));
}
$('pill').addEventListener('dragover', (e) => { if (dragId != null || dragStack != null || foreignTab(e)) e.preventDefault(); });
$('pill').addEventListener('drop', (e) => { if (dragId != null || dragStack != null || foreignTab(e)) dropOn(e, state.active); });
$('pill').addEventListener('auxclick', (e) => { if (e.button === 1 && e.target !== addr) closeByMouse(state.active); });
$('pill').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (e.target === addr) ui.send('addrMenu', e.clientX, e.clientY, { value: addr.value, s: addr.selectionStart, e: addr.selectionEnd });
  else ui.send('tabMenu', state.active, e.clientX, e.clientY);
});
tabButton($('pillclose'), () => closeByMouse(state.active));
$('pillaud').addEventListener('click', () => ui.send('mute', state.active));
$('groupbtn').addEventListener('click', () => { const r = $('groupbtn').getBoundingClientRect(); ui.send('groupMenu', r.left, r.bottom + 4); });
$('newtab').addEventListener('click', () => ui.send('newTab'));
$('toolbar').addEventListener('dblclick', (e) => { if (e.target.classList.contains('drag') || e.target.id === 'toolbar' || e.target.id === 'strip') ui.send('win', 'max'); });
document.querySelectorAll('[data-win]').forEach((b) => b.addEventListener('click', () => ui.send('win', b.dataset.win)));

// ---------- toolbar ----------
$('back').addEventListener('click', () => ui.send('back'));
$('fwd').addEventListener('click', () => ui.send('forward'));
$('reload').addEventListener('click', (e) => (state.loading ? ui.send('stop') : ui.send('reload', e.shiftKey)));
$('star').addEventListener('click', () => ui.send('bookmark'));
$('menu').addEventListener('click', () => { const r = $('menu').getBoundingClientRect(); ui.send('menu', r.right, r.bottom + 4); });
$('dl').addEventListener('click', () => { if (dlMode === 'full') closeDl(); else openDl('full'); });

function prettyUrl(u) {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return null;
    return { host: x.hostname.replace(/^www\./, ''), path: (x.pathname === '/' ? '' : x.pathname) + x.search };
  } catch { return null; }
}

const zoomSeen = { tab: null, z: 100, timer: 0 };
function renderToolbar() {
  $('back').disabled = !state.canBack;
  $('fwd').disabled = !state.canForward;
  const reload = $('reload');
  reload.querySelector('use').setAttribute('href', state.loading ? '#i-stop' : '#i-reload');
  reload.title = state.loading ? S.stop : S.reload;
  $('progress').classList.toggle('on', !!state.loading);
  const pill = $('pill');
  pill.classList.toggle('internal', !!state.internal || !state.url);
  if (!focusedAddress) $('address').value = state.url || '';
  const p = prettyUrl(state.url);
  const disp = $('display');
  disp.textContent = '';
  pill.classList.toggle('has-display', !!p);
  if (p) disp.append(el('span', '', p.host));
  const sec = $('secure');
  sec.classList.toggle('warn', !!state.insecure);
  sec.querySelector('use').setAttribute('href', state.insecure ? '#i-warn' : '#i-lock');
  $('securebtn').hidden = !(state.secure || state.insecure);
  sec.setAttribute('aria-label', state.insecure ? S.insecure : S.secure);
  // zoom: a "125%" badge while the page is not at 100%; every change flashes it, and going back to 100% shows "100%" briefly
  const z = state.zoom || 100, zi = $('zoomind');
  if (zoomSeen.tab === state.active && zoomSeen.z !== z) {
    zi.classList.remove('flash'); void zi.offsetWidth; zi.classList.add('flash');
    clearTimeout(zoomSeen.timer);
    zoomSeen.timer = setTimeout(() => { zi.classList.remove('flash'); if ((state.zoom || 100) === 100) { zi.hidden = true; pill.classList.remove('zoomed'); } }, 1600);
  } else if (zoomSeen.tab !== state.active) { clearTimeout(zoomSeen.timer); zi.classList.remove('flash'); }
  zoomSeen.tab = state.active; zoomSeen.z = z;
  zi.textContent = z + '%';
  zi.title = S.zoomTip.replace('%d', z);
  const showZoom = z !== 100 || zi.classList.contains('flash');
  zi.hidden = !showZoom;
  pill.classList.toggle('zoomed', showZoom);
  const rd = $('rdbtn'); rd.hidden = !state.reader; rd.classList.toggle('on', state.reader === 'on'); rd.title = state.reader === 'on' ? S.rdHide : S.rdShow;
  $('rdlook').hidden = state.reader !== 'on'; $('pipbtn').hidden = !state.pip;
  const trb = $('trbtn'), trs = state.translate;
  trb.hidden = !trs;
  trb.className = 'pillbtn' + (trs ? ' ' + trs : '');
  trb.title = S.trTip;
  $('star').classList.toggle('on', !!state.bookmarked);
  $('star').title = state.bookmarked ? S.removeBookmark : S.addBookmark;
  const sb = $('shieldbtn');
  const sh = state.shield;
  sb.classList.toggle('on', !!(sh && sh.on));
  sb.classList.toggle('off', !(sh && sh.on));
  $('shieldcount').textContent = sh && sh.on && sh.count ? (sh.count > 999 ? '999+' : sh.count) : '';
  renderBar();
}

// ---------- address bar + suggestions ----------
// Inline completion (Safari/Chrome style): the best match is completed inside the field and the completed tail is
// selected, so Enter opens it, typing refines it and Backspace/Delete removes it. `topHit` is the completion offered
// by main ({fill, url, title, kind}); `inline` is true while the field shows typed + selected tail of topHit.fill.
const addr = $('address');
const hint = $('inlinehint');
let topHit = null;
let inline = false;
let reqId = 0;
const lc = (x) => String(x || '').toLowerCase();
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const valueOf = (s) => (s.kind === 'search' ? s.title : s.url);

let keepSelection = false;          // focus coming back after an address-menu pick: leave the caret alone
addr.addEventListener('focus', () => {
  releaseStrip();
  focusedAddress = true;
  $('pill').classList.add('focus');
  if (keepSelection) { keepSelection = false; return; }
  setTimeout(() => addr.select(), 0);
});
addr.addEventListener('blur', () => {
  focusedAddress = false;
  $('pill').classList.remove('focus');
  closeSuggest();
  addr.value = state.url || '';
  // The toolbar view itself lost the focus (click into the page, another window): let go of the field for real.
  // Otherwise Chromium hands the focus back to it on the next click anywhere in the toolbar, the pill widens under
  // the cursor and that click (e.g. on a tab's "x") lands somewhere else. main focuses the field again when it wants it.
  if (!document.hasFocus()) setTimeout(() => { if (document.activeElement === addr && !focusedAddress) addr.blur(); }, 0);
});

// can `topHit` complete what is typed now?
const completes = (t) => !!(topHit && t && lc(topHit.fill).startsWith(lc(t)));
function applyInline() {
  if (!completes(typed)) return false;
  addr.value = typed + topHit.fill.slice(typed.length);
  addr.setSelectionRange(typed.length, addr.value.length, 'backward');
  inline = true;
  paintHint();
  return true;
}
function dropInline() { inline = false; paintHint(); }
// grey " — destination" note right after the text, like Safari's top hit
const measure = document.createElement('canvas').getContext('2d');
function paintHint() {
  hint.hidden = true;
  if (!topHit || !inline && lc(addr.value) !== lc(topHit.fill)) return;
  const dest = hostOf(topHit.url);
  const shownHost = lc(topHit.fill).replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  const text = dest && dest !== shownHost ? dest : (topHit.title && lc(topHit.title) !== lc(topHit.fill) ? topHit.title : '');
  if (!text) return;
  const cs = getComputedStyle(addr);
  measure.font = `${cs.fontSize} ${cs.fontFamily}`;
  const left = addr.offsetLeft + parseFloat(cs.paddingLeft) + measure.measureText(addr.value).width - addr.scrollLeft + 2;
  hint.textContent = '— ' + text;
  hint.style.left = left + 'px';
  hint.style.maxWidth = Math.max(0, addr.offsetLeft + addr.clientWidth - left - 4) + 'px';
  hint.hidden = left > addr.offsetLeft + addr.clientWidth - 40;
}

addr.addEventListener('input', async (e) => {
  const inserting = !e.inputType || e.inputType.startsWith('insert');
  typed = addr.value;
  inline = false;
  const q = typed.trim();
  if (!q) { topHit = null; paintHint(); return closeSuggest(); }
  // keep the completion on screen while the next answer is on its way (no flicker when typing along it)
  if (inserting && completes(typed) && addr.selectionEnd === addr.value.length) applyInline(); else paintHint();
  const id = ++reqId;
  const res = await ui.invoke('suggest', q);
  if (id !== reqId || !focusedAddress) return;
  topHit = res.top || null;
  if (inserting && addr.selectionEnd === addr.value.length || inline) {
    if (!applyInline()) { if (inline) { addr.value = typed; } dropInline(); }
  } else paintHint();
  const rows = (res.items || []).slice();
  const search = { kind: 'search', title: q };
  suggestions = inline || (topHit && lc(addr.value) === lc(topHit.fill))
    ? [{ kind: topHit.kind, title: topHit.title || topHit.fill, url: topHit.url, top: true }, search, ...rows]
    : [search, ...(topHit ? [{ kind: topHit.kind, title: topHit.title || topHit.fill, url: topHit.url }] : []), ...rows];
  selIndex = suggestions[0].top ? 0 : -1;
  showSuggest();
});
addr.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const s = selIndex >= 0 ? suggestions[selIndex] : null;
    let value = s ? valueOf(s) : addr.value;
    // the field shows a completion (selected or already accepted): go to its real destination
    if ((!s || s.top) && topHit && lc(addr.value) === lc(topHit.fill)) value = topHit.url;
    if (!value.trim()) return;
    closeSuggest();
    if (e.altKey) ui.send('open', value, 'tab'); else ui.send('navigate', value);
    addr.blur();
  } else if (e.key === 'Escape') {
    if (inline) {                       // first Escape: drop the completion, keep what was typed
      addr.value = typed; dropInline(); closeSuggest();
    } else if (!$('suggest').hidden) closeSuggest();
    else { addr.value = state.url || ''; addr.blur(); }
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if ($('suggest').hidden) return;
    e.preventDefault();
    selIndex = Math.max(-1, Math.min(suggestions.length - 1, selIndex + (e.key === 'ArrowDown' ? 1 : -1)));
    const s = suggestions[selIndex];
    inline = false;
    if (s && s.top) { addr.value = typed; applyInline(); }
    else { addr.value = selIndex < 0 ? typed : valueOf(s); paintHint(); }
    paintSel();
  } else if (inline && ['ArrowRight', 'ArrowLeft', 'End', 'Home'].includes(e.key)) {
    inline = false;                     // moving the caret accepts the completion as ordinary text
    typed = addr.value;
    requestAnimationFrame(paintHint);
  } else if (inline && e.key === 'Tab' && !e.shiftKey) {
    e.preventDefault();                 // Tab accepts the completion and keeps editing
    inline = false; typed = addr.value;
    addr.setSelectionRange(addr.value.length, addr.value.length);
    paintHint();
  }
});
addr.addEventListener('scroll', paintHint);
function showSuggest() {
  const box = $('suggest');
  box.textContent = '';
  suggestions.forEach((s, i) => {
    const r = el('div', 'sg' + (s.top ? ' top' : ''));
    r.appendChild(icon(s.kind === 'search' ? 'search' : s.kind === 'bookmark' ? 'star' : 'clock'));
    r.appendChild(el('span', 'st', s.title));
    if (s.kind !== 'search') r.appendChild(el('span', 'su', s.url.replace(/^https?:\/\/(www\.)?/, '')));
    r.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const v = valueOf(s);
      closeSuggest();
      ui.send(e.button === 1 ? 'open' : 'navigate', v, 'background');
      addr.blur();
    });
    // hover only highlights (CSS); it must not move the keyboard selection: the list often opens under a resting
    // cursor, and Enter would then run the row under it (e.g. the search row) instead of the inline completion
    box.appendChild(r);
  });
  paintSel();
  placeSuggest();
  if (box.hidden) { box.hidden = false; overlay(true); }
}
function placeSuggest() {
  const pr = $('pill').getBoundingClientRect();
  Object.assign($('suggest').style, { left: pr.left + 'px', top: pr.bottom + 6 + 'px', width: pr.width + 'px' });
}
// the pill widens while editing (CSS transition): keep the list and the hint aligned with it
$('pill').addEventListener('transitionend', () => { if (!$('suggest').hidden) placeSuggest(); paintHint(); });
window.addEventListener('resize', () => { if (!$('suggest').hidden) placeSuggest(); paintHint(); });
function paintSel() { [...$('suggest').children].forEach((c, i) => c.classList.toggle('sel', i === selIndex)); }
function closeSuggest() {
  if (!$('suggest').hidden) { $('suggest').hidden = true; overlay(false); }
  suggestions = []; selIndex = -1;
  if (!focusedAddress) { topHit = null; inline = false; hint.hidden = true; }
}

// ---------- shield popover ----------
$('shieldbtn').addEventListener('click', async () => {
  if (!$('shieldpop').hidden) return closeShield();
  const info = await ui.invoke('shieldInfo');
  const box = $('shieldpop');
  box.textContent = '';
  const h = el('h3'); h.appendChild(icon('shield')); h.appendChild(document.createTextNode(S.shield)); box.appendChild(h);
  box.appendChild(el('div', 'site', info && info.site ? info.site : ''));
  if (!info || !info.applicable) box.appendChild(el('div', 'muted', S.shieldInternal));
  else if (!info.enabled) box.appendChild(el('div', 'muted', S.shieldDisabledGlobal));
  else if (!info.available) box.appendChild(el('div', 'muted', info.error === 'engine-missing' ? S.shieldMissing : S.shieldNoLists));
  else {
    const row = el('div', 'row');
    row.appendChild(el('span', '', S.shieldToggle));
    const sw = el('button', 'switch' + (info.siteAllowed ? '' : ' on'));
    sw.addEventListener('click', () => { ui.send('shieldSite', info.siteAllowed); closeShield(); });
    row.appendChild(sw);
    box.appendChild(row);
    box.appendChild(el('div', 'big', String(info.count)));
    box.appendChild(el('div', 'muted', info.count ? S.shieldTrackers : S.shieldNone));
    if (info.hosts.length) {
      const ul = el('ul');
      for (const [host, n] of info.hosts) { const li = el('li'); li.appendChild(el('b', '', host)); li.appendChild(el('span', '', String(n))); ul.appendChild(li); }
      box.appendChild(ul);
    }
  }
  const more = el('span', 'link', S.settings + ' →');
  more.addEventListener('click', () => { ui.send('openSettings'); closeShield(); });
  box.appendChild(more);
  const r = $('shieldbtn').getBoundingClientRect();
  Object.assign(box.style, { left: Math.max(8, r.left - 8) + 'px', top: r.bottom + 8 + 'px' });
  box.hidden = false;
  overlay(true);
});
function closeShield() { if (!$('shieldpop').hidden) { $('shieldpop').hidden = true; overlay(false); } }

// ---------- bookmarks bar ----------
function renderBar() {
  const bar = $('bmbar');
  const items = state.bar;
  bar.hidden = !items;
  if (!items) return;
  const key = JSON.stringify(items);
  if (bar.dataset.key === key) return;
  bar.dataset.key = key;
  bar.textContent = '';
  if (!items.length) { bar.appendChild(el('span', 'bm empty', S.emptyFavorites)); return; }
  for (const n of items) {
    const b = el('button', 'bm');
    b.title = n.type === 'url' ? `${n.title}\n${n.url}` : n.title;
    b.appendChild(icon(n.type === 'folder' ? 'folder' : 'globe'));
    b.appendChild(el('span', '', n.title || n.url));
    if (n.type === 'folder') {
      b.addEventListener('click', () => { const r = b.getBoundingClientRect(); ui.send('barFolder', n.id, r.left, r.bottom + 2); });
    } else {
      b.addEventListener('click', (e) => ui.send('open', n.url, e.ctrlKey ? 'background' : 'here'));
      b.addEventListener('auxclick', (e) => { if (e.button === 1) ui.send('open', n.url, 'background'); });
    }
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); ui.send('bmContext', n.id, e.clientX, e.clientY); });
    bar.appendChild(b);
  }
}

// ---------- find in page ----------
const findIn = $('findinput');
function openFind() { $('findbar').hidden = false; findIn.focus(); findIn.select(); if (findIn.value) ui.send('find', findIn.value, {}); }
function closeFind() { $('findbar').hidden = true; ui.send('findStop'); $('findcount').textContent = ''; }
findIn.addEventListener('input', () => ui.send('find', findIn.value, {}));
findIn.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') ui.send('find', findIn.value, { findNext: true, forward: !e.shiftKey });
  if (e.key === 'Escape') closeFind();
});
$('findnext').addEventListener('click', () => ui.send('find', findIn.value, { findNext: true, forward: true }));
$('findprev').addEventListener('click', () => ui.send('find', findIn.value, { findNext: true, forward: false }));
$('findclose').addEventListener('click', closeFind);

// ---------- downloads ----------
function renderDownloads(d) {
  dlState = d;
  if (dlMode) renderDlPop();
  const b = $('dl');
  b.hidden = !d.any;
  b.classList.toggle('active', d.active > 0);
  const ring = $('dlring');
  ring.style.background = d.active > 0 && d.progress >= 0
    ? `conic-gradient(var(--accent) ${Math.round(d.progress * 360)}deg, transparent 0)` : 'none';
  ring.style.mask = 'radial-gradient(circle, transparent 11px, #000 11.5px)';
}

// ---------- downloads popover (Safari-like) ----------
// 'full': opened from the button, with the backdrop like other popovers. 'peek': shown by itself after a download
// finishes; it covers only the top of the window, closes after a few seconds and leaves the page usable.
let dlState = { list: [] }, dlMode = null, dlPeekId = null, dlTimer = null;
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' kB' : b + ' B');
function renderDlPop() {
  const box = $('dlpop');
  box.textContent = '';
  const hd = el('div', 'hd');
  hd.appendChild(el('h3', '', S.downloads));
  if (dlState.list.some((d) => d.state !== 'progressing')) {
    const c = el('span', 'link', S.dlClear); c.addEventListener('click', () => ui.send('dl', 'clear')); hd.appendChild(c);
  }
  box.appendChild(hd);
  const list = el('div', 'list');
  if (!dlState.list.length) list.appendChild(el('div', 'none', S.dlNone));
  for (const d of dlState.list) {
    const r = el('div', 'dli' + (d.id === dlPeekId ? ' peek' : ''));
    r.dataset.id = d.id;
    r.appendChild(icon('down'));
    const tx = el('div', 'dlt');
    tx.appendChild(el('div', 'dln', d.name));
    tx.title = d.name;
    const acts = el('div', 'dlb');
    const btn = (label, action, cls = '') => { const b = el('button', cls, label); b.dataset.act = action; b.addEventListener('click', () => { ui.send('dl', action, d.id); if (action !== 'cancel') closeDl(); }); acts.appendChild(b); };
    if (d.state === 'progressing') {
      tx.appendChild(el('div', 'dls', d.total ? `${fmtSize(d.received)} / ${fmtSize(d.total)}` : fmtSize(d.received)));
      const bar = el('div', 'bar' + (d.total ? '' : ' pulse')); const fill = el('i'); if (d.total) fill.style.width = Math.round(100 * d.received / d.total) + '%'; bar.appendChild(fill); tx.appendChild(bar);
      btn(S.dlCancel, 'cancel');
    } else if (d.state === 'completed') {
      tx.appendChild(el('div', 'dls', fmtSize(d.total || d.received)));
      btn(S.dlOpen, 'open', 'pri'); btn(S.dlShow, 'show');
    } else {
      tx.appendChild(el('div', 'dls bad', S.dlFailedShort));
    }
    r.insertBefore(tx, null); r.appendChild(acts);
    list.appendChild(r);
  }
  box.appendChild(list);
  const ft = el('div', 'ft');
  const all = el('span', 'link', S.dlShowAll); all.dataset.act = 'page'; all.addEventListener('click', () => { ui.send('dl', 'page'); closeDl(); });
  const f = el('span', 'link', S.openDownloads); f.addEventListener('click', () => { ui.send('dl', 'folder'); closeDl(); });
  ft.append(all, f);
  box.appendChild(ft);
  const b = $('dl').getBoundingClientRect();
  Object.assign(box.style, { left: Math.max(8, Math.min(window.innerWidth - 368, b.right - 360 + 8)) + 'px', top: b.bottom + 8 + 'px' });
}
function openDl(mode, peekId = null) {
  if (dlMode === 'full' && mode === 'peek') { dlPeekId = peekId; renderDlPop(); return; }   // already open: just mark it
  clearTimeout(dlTimer);
  closeMenus(false); closeShield();
  if (dlMode === 'peek') ui.send('peek', 0);
  dlPeekId = peekId;
  const box = $('dlpop');
  renderDlPop();
  box.hidden = false;
  if (mode === 'full') { if (dlMode !== 'full') overlay(true); }
  else {
    ui.send('peek', Math.ceil(box.getBoundingClientRect().bottom - bars.offsetHeight) + 32);   // room for the shadow
    dlTimer = setTimeout(() => { if (!box.matches(':hover')) closeDl(); }, 6000);
  }
  dlMode = mode;
}
function closeDl() {
  if (!dlMode) return;
  clearTimeout(dlTimer);
  $('dlpop').hidden = true;
  if (dlMode === 'full') overlay(false); else ui.send('peek', 0);
  dlMode = null; dlPeekId = null;
}
$('dlpop').addEventListener('mouseleave', () => { if (dlMode === 'peek') { clearTimeout(dlTimer); dlTimer = setTimeout(closeDl, 2500); } });
$('dlpop').addEventListener('mouseenter', () => clearTimeout(dlTimer));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dlMode) closeDl(); });

// ---------- Aurora menus (items come from main.js showMenu) ----------
let menuStack = [];   // open menu elements, [0] = root
let menuOpen = false;
let menuOpenedAt = 0;   // ignore the mouseup of the click/right-click that opened the menu
function closeMenus(notify) {
  clearTimeout(subTimer);
  for (const m of menuStack) m.remove();
  menuStack = [];
  if (menuOpen) { menuOpen = false; overlay(false); if (notify) ui.send('menuClosed'); }
}
function placeMenu(m, x, y, alignRight) {
  m.style.left = '0px'; m.style.top = '0px';
  document.body.appendChild(m);
  const W = window.innerWidth, H = window.innerHeight, r = m.getBoundingClientRect();
  let left = alignRight ? x - r.width : x;
  if (left + r.width > W - 6) left = W - 6 - r.width;
  let top = y;
  if (top + r.height > H - 6) top = Math.max(6, H - 6 - r.height);
  m.style.left = Math.max(6, left) + 'px';
  m.style.top = top + 'px';
}
// Submenus open only when the pointer rests on a row (or on click / →), so moving down through the menu
// does not pop them up. They open beside their parent menu (right, else left) and never cover it.
let subTimer = null;
const SUB_DELAY = 260;
function openSub(row, it, depth, parentMenu) {
  clearTimeout(subTimer);
  while (menuStack.length > depth + 1) menuStack.pop().remove();
  if (!it.submenu || !it.enabled) return;
  const sm = buildMenu(it.submenu, depth + 1);
  sm.style.left = '0px'; sm.style.top = '0px';
  document.body.appendChild(sm);
  const W = window.innerWidth, H = window.innerHeight;
  const pr = parentMenu.getBoundingClientRect(), rr = row.getBoundingClientRect(), sr = sm.getBoundingClientRect();
  let left;
  if (W - pr.right - 6 >= sr.width) left = pr.right - 2;                 // right of the parent menu
  else if (pr.left - 6 >= sr.width) left = pr.left - sr.width + 2;       // left of it
  else left = W - pr.right > pr.left ? W - 6 - sr.width : 6;             // no room: the wider side
  let top = rr.top - 6;
  if (top + sr.height > H - 6) top = Math.max(6, H - 6 - sr.height);
  sm.style.left = Math.max(6, left) + 'px';
  sm.style.top = top + 'px';
  sm.addEventListener('mouseenter', () => clearTimeout(subTimer));       // pointer reached the submenu: keep it
  menuStack.push(sm);
  row.classList.add('open');
}
function buildMenu(items, depth) {
  const m = el('div', 'menu pop');
  m.style.maxHeight = (window.innerHeight - 12) + 'px';
  for (const it of items) {
    if (it.sep) { m.appendChild(el('div', 'msep')); continue; }
    const row = el('div', 'mi' + (it.enabled ? '' : ' dis') + (it.submenu ? ' sub' : ''));
    const mk = el('span', 'mc', it.checked === true ? '✓' : '');
    if (it.color) mk.appendChild(el('i', 'mdot c-' + it.color));
    row.appendChild(mk);
    row.appendChild(el('span', 'ml', it.label));
    row.appendChild(el('span', 'ma', it.submenu ? '›' : it.accel));
    row._open = () => openSub(row, it, depth, m);
    row.addEventListener('mouseenter', () => {
      m.querySelectorAll('.mi.hl').forEach((x) => x.classList.remove('hl'));
      row.classList.add('hl');
      clearTimeout(subTimer);
      if (row.classList.contains('open')) return;
      // rest here a moment before the submenu opens (or before another one closes)
      subTimer = setTimeout(() => {
        m.querySelectorAll('.mi.open').forEach((x) => x.classList.remove('open'));
        if (it.submenu && it.enabled) openSub(row, it, depth, m);
        else while (menuStack.length > depth + 1) menuStack.pop().remove();
      }, SUB_DELAY);
    });
    if (it.submenu && it.enabled) row.addEventListener('mouseup', (e) => { if (e.button === 0) { m.querySelectorAll('.mi.open').forEach((x) => x.classList.remove('open')); row._open(); } });
    if (!it.submenu && it.enabled) row.addEventListener('mouseup', (e) => { if (e.button === 0 && (e.isTrusted === false || Date.now() - menuOpenedAt > 300)) { closeMenus(false); ui.send('menuPick', it.id); } });
    if (it.bm) row.addEventListener('contextmenu', (e) => { e.preventDefault(); const { clientX: x, clientY: y } = e; closeMenus(false); ui.send('bmContext', it.bm, x, y); });
    m.appendChild(row);
  }
  return m;
}
async function showMenu({ items, x, y, align }) {
  closeMenus(false); closeSuggest(); closeShield(); closeDl();
  menuOpen = true;
  overlay(true);
  // wait until the overlay layer has grown to the window size (bounds change arrives asynchronously)
  for (let i = 0; i < 30 && window.innerHeight <= bars.offsetHeight + 8; i++) await new Promise((r) => requestAnimationFrame(r));
  if (!menuOpen) return;
  const m = buildMenu(items, 0);
  placeMenu(m, x, y, align === 'right');
  menuStack.push(m);
  menuOpenedAt = Date.now();
}
document.addEventListener('keydown', (e) => {
  if (!menuOpen) return;
  const cur = menuStack[menuStack.length - 1];
  const rows = [...cur.querySelectorAll('.mi:not(.dis)')];
  const i = rows.findIndex((r) => r.classList.contains('hl'));
  const hl = (r) => r && r.dispatchEvent(new MouseEvent('mouseenter'));
  if (e.key === 'Escape') { e.preventDefault(); if (menuStack.length > 1) menuStack.pop().remove(); else closeMenus(true); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); hl(rows[(i + 1) % rows.length]); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); hl(rows[(i - 1 + rows.length) % rows.length]); }
  else if (e.key === 'ArrowRight' && i >= 0 && rows[i].classList.contains('sub')) { e.preventDefault(); rows[i]._open(); const sm = menuStack[menuStack.length - 1]; const first = sm.querySelector('.mi:not(.dis)'); hl(first); clearTimeout(subTimer); }
  else if (e.key === 'ArrowLeft' && menuStack.length > 1) { e.preventDefault(); menuStack.pop().remove(); }
  else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); rows[i].dispatchEvent(new MouseEvent('mouseup', { button: 0 })); }
}, true);

// ---------- "save password?" ----------
let pwShown = false;
function renderPwPrompt(p) {
  const box = $('pwpop');
  if (!p) { if (pwShown) { box.hidden = true; pwShown = false; overlay(false); } return; }
  box.textContent = '';
  const h = el('div', 'pwh');
  h.appendChild(el('span', 'pwk', '🔑'));
  const tx = el('div');
  tx.appendChild(el('b', '', fmtS(p.update ? S.pwUpdateQ : S.pwSaveQ, p.host)));
  tx.appendChild(el('div', 'pwu', p.username || S.pwNoUser));
  h.appendChild(tx);
  box.appendChild(h);
  const acts = el('div', 'pwa');
  const btn = (label, cls, action) => { const b = el('button', 'pbtn ' + cls, label); b.addEventListener('click', () => ui.send('pwPrompt', action)); acts.appendChild(b); };
  btn(S.pwNever, 'link', 'never');
  btn(S.pwNotNow, '', 'dismiss');
  btn(p.update ? S.pwUpdate : S.pwSave, 'primary', 'save');
  box.appendChild(acts);
  const r = $('pill').getBoundingClientRect();
  Object.assign(box.style, { left: Math.max(8, r.left) + 'px', top: r.bottom + 8 + 'px' });
  box.hidden = false;
  if (!pwShown) { pwShown = true; overlay(true); }
}

// ---------- tab group name ----------
let nameReq = null;
function askName(req) {
  closeMenus(false);
  nameReq = req;
  $('nametitle').textContent = req.title;
  $('nameok').textContent = req.ok;
  $('namecancel').textContent = S.cdCancel || 'Cancel';
  const inp = $('nameinput');
  inp.value = req.value || '';
  inp.placeholder = req.placeholder || '';
  const r = $('groupbtn').getBoundingClientRect();
  Object.assign($('namepop').style, { left: Math.max(8, r.left) + 'px', top: r.bottom + 8 + 'px' });
  if ($('namepop').hidden) { $('namepop').hidden = false; overlay(true); }
  setTimeout(() => { inp.focus(); inp.select(); }, 0);
}
function closeName(ok) {
  if ($('namepop').hidden) return;
  $('namepop').hidden = true; overlay(false);
  const req = nameReq; nameReq = null;
  if (req) ui.send('nameResult', req.id, ok ? $('nameinput').value.trim() : null);
}
$('nameok').addEventListener('click', () => closeName(true));
$('namecancel').addEventListener('click', () => closeName(false));
$('nameinput').addEventListener('keydown', (e) => { if (e.key === 'Enter') closeName(true); else if (e.key === 'Escape') closeName(false); });
$('backdrop').addEventListener('mousedown', () => closeName(false));

// ---------- bookmark popover (☆, Ctrl+D) ----------
let bmReq = null;
function openBmPop(d) {
  closeMenus(false); closeSuggest(); closeShield(); closeDl();
  bmReq = d;
  $('bmptitle').textContent = d.added ? S.bmAdded : S.editBookmark;
  $('bmpurl').textContent = d.url.replace(/^https?:\/\/(www\.)?/, '');
  $('bmpnamel').textContent = S.bmName; $('bmpfolderl').textContent = S.bmFolder;
  $('bmpremove').textContent = S.removeBookmark; $('bmpdone').textContent = S.bmDone;
  $('bmpname').value = d.title || '';
  const sel = $('bmpfolder'); sel.textContent = '';
  for (const f of d.folders) { const o = el('option', '', '\u2003'.repeat(f.depth) + f.title); o.value = f.id; sel.appendChild(o); }
  sel.value = d.parentId;
  const r = $('star').getBoundingClientRect();
  Object.assign($('bmpop').style, { left: Math.max(8, Math.min(window.innerWidth - 348, r.right - 340 + 12)) + 'px', top: r.bottom + 10 + 'px' });
  if ($('bmpop').hidden) { $('bmpop').hidden = false; overlay(true); }
  setTimeout(() => { $('bmpname').focus(); $('bmpname').select(); }, 0);
}
function closeBmPop(how) {
  if ($('bmpop').hidden) return;
  $('bmpop').hidden = true; overlay(false);
  const req = bmReq; bmReq = null;
  if (!req) return;
  if (how === 'remove') ui.send('bmPopRemove', req.id);
  else ui.send('bmPopDone', req.id, $('bmpname').value, $('bmpfolder').value);
}
$('bmpdone').addEventListener('click', () => closeBmPop('done'));
$('bmpremove').addEventListener('click', () => closeBmPop('remove'));
$('bmpop').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'bmpname') closeBmPop('done'); else if (e.key === 'Escape') closeBmPop('done'); });
$('backdrop').addEventListener('mousedown', () => closeBmPop('done'));
ui.on('bmPop', openBmPop);
// ---------- send to iPhone: QR code of the page ----------
function openQr(d) {
  closeMenus(false); closeSuggest(); closeShield(); closeDl();
  $('qrtitle').textContent = S.sendIphoneTitle;
  $('qrimg').src = d.img || '';
  $('qrbox').hidden = !d.img;
  $('qrurl').textContent = d.url;
  $('qrhint').textContent = d.img ? S.sendIphoneHint : S.sendIphoneLong;
  $('qrcopy').textContent = S.copyPageAddress; $('qrdone').textContent = S.bmDone;
  $('qrcopy').onclick = () => { ui.send('copyText', d.url); $('qrcopy').textContent = '✓ ' + S.copyPageAddress; };
  const r = $('menu').getBoundingClientRect();
  Object.assign($('qrpop').style, { left: Math.max(8, Math.min(window.innerWidth - 330, r.right - 320)) + 'px', top: r.bottom + 8 + 'px' });
  if ($('qrpop').hidden) { $('qrpop').hidden = false; overlay(true); }
}
function closeQr() { if (!$('qrpop').hidden) { $('qrpop').hidden = true; overlay(false); ui.send('menuClosed'); } }
$('qrdone').addEventListener('click', closeQr);
$('backdrop').addEventListener('mousedown', closeQr);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeQr(); });
ui.on('qrPop', openQr);
// ---------- hide items: banner while the picker is on ----------
$('hidedone').addEventListener('click', () => ui.send('pickStop'));
ui.on('picker', (p) => {
  $('hidebar').hidden = !p;
  if (!p) return;
  $('hidetext').textContent = S.hideHint; $('hidedone').textContent = S.bmDone;
  $('hidecount').textContent = p.count ? fmtS(S.hideCount, p.count) : '';
});

// ---------- translator: page popover (address-bar icon, ⋯ menu) and selection popover (context menu) ----------
let trData = null, trCloseOnDone = false;
const mb = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
function fillLangs(sel, langs, value, empty) {
  sel.textContent = '';
  if (empty) { const o = el('option', '', empty); o.value = ''; o.disabled = true; sel.appendChild(o); }
  for (const l of langs) { const o = el('option', '', l.name); o.value = l.code; sel.appendChild(o); }
  if (value && !langs.some((l) => l.code === value)) { const o = el('option', '', value); o.value = value; sel.appendChild(o); }
  sel.value = value || '';
}
function trDlText(d, names) {
  const [a, b] = String(d.pair || '').split('-');
  return fmtS(S.trDownloading, `${names[a] || a} → ${names[b] || b}`, mb(d.got), mb(d.total));
}
function setBar(bar, frac) { bar.hidden = frac == null; if (frac != null) bar.firstChild.style.width = Math.round(Math.max(0.02, Math.min(1, frac)) * 100) + '%'; }
function renderTrPop() {
  const d = trData;
  const busy = d.state === 'working', done = d.state === 'done';
  $('trptitle').textContent = busy ? S.trPopWorking : done ? S.trPopDone : d.state === 'error' ? S.trPopError : S.trPopTitle;
  $('trpnote').textContent = d.note; $('trpnote').classList.toggle('online', !!d.online);
  if (document.activeElement !== $('trpfrom')) $('trpfrom').value = d.from || '';
  $('trpfrom').disabled = $('trpto').disabled = busy;
  const st = $('trpstatus');
  st.classList.toggle('err', d.state === 'error');
  if (d.dl && busy) { st.textContent = trDlText(d.dl, d.names); setBar($('trpbar'), d.dl.got / (d.dl.total || 1)); }
  else if (busy) { st.textContent = d.total ? fmtS(S.trProgress, d.done, d.total) : '…'; setBar($('trpbar'), d.total ? d.done / d.total : 0); }
  else { st.textContent = d.state === 'error' ? d.error : ''; setBar($('trpbar'), null); }
  $('trpalwaysrow').hidden = !d.lang;
  $('trpalwaysl').textContent = fmtS(S.trAlways, d.names[d.lang] || d.lang);
  $('trpalways').checked = !!d.always;
  $('trpneverl').textContent = S.trNever; $('trpnever').checked = !!d.never;
  $('trporig').textContent = S.trShowOriginal; $('trporig').hidden = !(busy || done);
  $('trpgo').textContent = busy || done ? S.bmDone : S.trTranslate;
  if (done && trCloseOnDone) { trCloseOnDone = false; setTimeout(() => { if (trData && trData.state === 'done') closeTrPop(); }, 900); }
}
function openTrPop(d) {
  closeMenus(false); closeSuggest(); closeShield(); closeDl(); closeTrSel();
  trData = d; trCloseOnDone = false;
  fillLangs($('trpfrom'), d.langs, d.from, S.trChooseLang);
  fillLangs($('trpto'), d.langs, d.to);
  renderTrPop();
  const anchor = !$('trbtn').hidden && $('trbtn').offsetParent ? $('trbtn') : $('menu');
  const r = anchor.getBoundingClientRect();
  Object.assign($('trpop').style, { left: Math.max(8, Math.min(window.innerWidth - 368, r.right - 360 + 12)) + 'px', top: r.bottom + 10 + 'px' });
  if ($('trpop').hidden) { $('trpop').hidden = false; overlay(true); }
}
function closeTrPop() {
  if ($('trpop').hidden) return;
  $('trpop').hidden = true; overlay(false); trData = null;
  ui.send('trPopClosed');
}
$('trbtn').addEventListener('click', () => ui.send('trPopOpen'));
$('trpgo').addEventListener('click', () => {
  if (!trData) return;
  if (trData.state === 'working' || trData.state === 'done') return closeTrPop();
  const from = $('trpfrom').value, to = $('trpto').value;
  if (!from) { $('trpfrom').focus(); return; }
  trCloseOnDone = true;
  ui.send('trPopAction', 'translate', from, to);
});
$('trporig').addEventListener('click', () => { ui.send('trPopAction', 'original'); closeTrPop(); });
$('trpalways').addEventListener('change', () => { if (trData && $('trpalways').checked) trCloseOnDone = true; ui.send('trPopAction', 'always', $('trpalways').checked); });
$('trpnever').addEventListener('change', () => ui.send('trPopAction', 'never', $('trpnever').checked));
$('trpop').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTrPop(); });
$('backdrop').addEventListener('mousedown', closeTrPop);
ui.on('trPop', openTrPop);
ui.on('trPopState', (d) => { if (trData && !$('trpop').hidden) { Object.assign(trData, d); renderTrPop(); } });

let trSelReq = null;
function placeTrSel() {
  const p = $('trsel'), d = trSelReq; if (!d) return;
  const w = p.offsetWidth, h = p.offsetHeight;
  let y = d.y + 14;
  if (y + h > window.innerHeight - 8) y = Math.max(8, d.y - h - 14);
  Object.assign(p.style, { left: Math.max(8, Math.min(window.innerWidth - w - 8, d.x - 24)) + 'px', top: y + 'px' });
}
function trSelButtons(ready) {
  $('trscopy').textContent = S.trCopy; $('trsrepl').textContent = S.trReplace; $('trsdone').textContent = S.bmDone;
  $('trscopy').disabled = $('trsrepl').disabled = !ready;
}
ui.on('trSel', (d) => {
  closeMenus(false); closeSuggest(); closeShield(); closeDl(); closeTrPop();
  trSelReq = d;
  fillLangs($('trsfrom'), d.langs, d.from || 'en');
  fillLangs($('trsto'), d.langs, d.to);
  $('trssrc').textContent = d.src;
  $('trsout').textContent = '…'; $('trsout').className = 'busy';
  $('trsnote').textContent = d.note; $('trsnote').className = 'trstatus' + (d.online ? ' online' : '');
  setBar($('trsbar'), null);
  trSelButtons(false);
  if ($('trsel').hidden) { $('trsel').hidden = false; overlay(true); }
  placeTrSel();
});
ui.on('trSelBusy', (d) => {
  if (!trSelReq || d.seq !== trSelReq.seq) return;
  $('trsfrom').value = d.from; $('trsto').value = d.to;
  $('trsout').textContent = '…'; $('trsout').className = 'busy'; trSelButtons(false);
});
ui.on('trSelProg', (d) => {
  if (!trSelReq || d.seq !== trSelReq.seq) return;
  $('trsout').textContent = trDlText(d, trSelReq.names);
  setBar($('trsbar'), d.got / (d.total || 1));
});
ui.on('trSelDone', (d) => {
  if (!trSelReq || d.seq !== trSelReq.seq) return;
  setBar($('trsbar'), null);
  trSelReq.result = d.error ? null : d.text;
  $('trsout').textContent = d.error || d.text; $('trsout').className = d.error ? 'err' : '';
  trSelButtons(!d.error);
  placeTrSel();
});
const trSelAgain = () => { if (trSelReq) ui.send('trSelAgain', trSelReq.seq, $('trsfrom').value, $('trsto').value); };
$('trsfrom').addEventListener('change', trSelAgain);
$('trsto').addEventListener('change', trSelAgain);
$('trscopy').addEventListener('click', () => { if (trSelReq && trSelReq.result != null) { ui.send('copyText', trSelReq.result); $('trscopy').textContent = '✓ ' + S.trCopied; } });
$('trsrepl').addEventListener('click', () => { if (trSelReq && trSelReq.result != null) { ui.send('trSelReplace', trSelReq.seq); closeTrSel(); } });
function closeTrSel() {
  if ($('trsel').hidden) return;
  $('trsel').hidden = true; overlay(false); trSelReq = null;
  ui.send('trSelClosed');
}
$('trsdone').addEventListener('click', closeTrSel);
$('trsel').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTrSel(); });
$('backdrop').addEventListener('mousedown', closeTrSel);

// ---------- messages from main ----------
ui.on('askName', askName);
ui.on('pwPrompt', renderPwPrompt);
ui.on('menu', showMenu);
ui.on('update', (v) => { $('menu').classList.toggle('update', !!v); $('menu').title = v ? fmtS(S.updateTo, v) : S.settings; });
const fmtS = (s, ...a) => { for (const x of a) s = String(s).replace(/%[sdn]/, String(x)); return s; };
ui.on('init', (d) => {
  S = d.strings;
  addr.placeholder = S.addressPlaceholder;
  findIn.placeholder = S.findPlaceholder;
  document.querySelectorAll('[data-tip]').forEach((b) => { b.title = S[b.dataset.tip] || ''; });
  if (d.private) { $('privbadge').hidden = false; $('privbadge').querySelector('span').textContent = S.privateBadge; $('privbadge').title = S.privateHint; }
  if (d.inst && d.inst.kind === 'profile') { const b = $('instbadge'); b.hidden = false; b.textContent = d.inst.name; b.className = 'c-' + d.inst.color; b.title = S.prMenu; }
  if (d.inst && d.inst.kind === 'app') { document.body.classList.add('app'); $('apptitle').hidden = false; }
});
$('zoomind').addEventListener('click', () => ui.send('zoom', 0));
ui.on('state', (s) => { state = s; renderTabs(); renderToolbar(); const a = s.tabs.find((x) => x.id === s.active); document.body.classList.toggle('many', s.tabs.length > 1); $('apptitle').textContent = a ? a.title : ''; });
$('instbadge').addEventListener('click', () => { const r = $('instbadge').getBoundingClientRect(); ui.send('profilesMenu', r.left, r.bottom + 6); });
ui.on('focusAddress', (soft) => {
  if (soft && document.activeElement === addr) { focusedAddress = true; $('pill').classList.add('focus'); return; }
  addr.focus();
  focusedAddress = true;              // also when the OS window is not focused yet (no focus event then)
  $('pill').classList.add('focus');
  addr.select();
});
// result of the address-field context menu (see ui:addrMenu in main.js)
ui.on('addrEdit', (d) => {
  keepSelection = document.activeElement !== addr;
  addr.focus(); keepSelection = false;
  focusedAddress = true; $('pill').classList.add('focus');
  if (typeof d.value === 'string') addr.value = d.value;
  if (d.select) { addr.select(); return; }
  if (typeof d.text !== 'string') { if (d.e > d.s) addr.setSelectionRange(d.s, d.e); return; }
  addr.setRangeText(d.text, d.s, d.e, 'end');
  if (d.go) { if (addr.value.trim()) { closeSuggest(); ui.send('navigate', addr.value); addr.blur(); } return; }
  addr.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: d.kind || 'insertFromPaste' }));
});
ui.on('find', openFind);
ui.on('found', (r) => {
  $('findcount').textContent = findIn.value ? (r.total ? `${r.active} ${S.findOf} ${r.total}` : S.findNone) : '';
  findIn.classList.toggle('none', !!findIn.value && !r.total);
});
ui.on('downloads', renderDownloads);
ui.on('dlPeek', (id) => openDl('peek', id));
ui.on('maximized', (m) => { document.querySelector('[data-win="max"] use').setAttribute('href', m ? '#i-restore' : '#i-max'); });
ui.on('fullscreen', (f) => document.body.classList.toggle('fullscreen', f));
