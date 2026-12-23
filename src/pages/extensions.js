'use strict';
// savanna://extensions - add, switch off, remove Chrome extensions; says plainly what each may do and what will not work.
const $ = (id) => document.getElementById(id);
const plain = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const reason = (m) => ({ 'bad link': S.exe_link, 'bad signature': S.exe_sig, 'bad crx': S.exe_sig, 'bad zip': S.exe_sig, mv2: S.exe_mv2, theme: S.exe_theme, 'not found': S.exe_nf }[m] || fmt(S.exe_bad, m));
const say = (text, cls = 'muted') => { $('msg').className = 'small ' + cls; $('msg').textContent = text; };
const rights = (f) => [f.all ? S.exAll : f.sites.length ? fmt(S.exSites, f.sites.join(', ')) : S.exNoSites, ...f.wants.filter((w) => !f.missing.includes(w)).map((w) => S['exw_' + w])];
const ul = (l) => { const u = el('ul'); for (const x of l) u.appendChild(el('li', '', x)); return u; };
const btn = (label, fn, cls = '') => { const b = el('button', 'btn ' + cls, label); b.addEventListener('click', fn); return b; };
const pic = (src) => { const i = el('img', 'xi'); i.alt = ''; i.src = src || 'savanna://res/icon-light.svg'; return i; };

let asking = null;
function closeAsk(cancel) { if (asking && cancel) savanna.call('ext:cancel', asking); asking = null; $('ask').hidden = true; $('ask').textContent = ''; }
function ask(s) {
  closeAsk(true); asking = s.token;
  const box = $('ask'), h = el('div', 'xh'), tx = el('div', 'xt');
  tx.append(el('h3', '', s.old ? fmt(S.exReplace, s.old, s.name) : fmt(S.exAsk, s.name)), el('div', 'xd', [s.version, s.description].filter(Boolean).join(' · ')));
  h.append(pic(s.icon), tx); box.append(h, el('p', '', S.exCan), ul(rights(s.facts)));
  if (s.facts.missing.length) box.append(el('p', '', S.exMissing), ul(s.facts.missing.map((m) => S['exm_' + m])));
  if (s.from !== 'store') box.appendChild(el('p', 'warn small', S.exUnsigned));
  const a = el('div', 'acts');
  a.append(btn(S.hiCancel, () => closeAsk(true)), btn(S.exAdd, async () => { const tk = asking; asking = null; closeAsk(); try { await savanna.call('ext:accept', tk); $('link').value = ''; say(''); } catch (e) { say(reason(plain(e)), 'err'); } }, 'primary'));
  box.appendChild(a); box.hidden = false; box.scrollIntoView({ block: 'nearest' });
}
async function run(fn, wait) {
  say(wait || ''); for (const id of ['add', 'file', 'folder']) $(id).disabled = true;
  try { const s = await fn(); say(''); if (s) ask(s); } catch (e) { say(reason(plain(e)), 'err'); }
  for (const id of ['add', 'file', 'folder']) $(id).disabled = false;
}
async function render() {
  const list = await savanna.call('ext:list'), box = $('list');
  if (!list.length) return box.replaceChildren(el('div', 'empty muted', S.exNone));
  const card = el('div', 'card');
  for (const x of list) {
    const r = el('div', 'xr' + (x.enabled ? '' : ' off')), h = el('div', 'xh'), tx = el('div', 'xt'), n = el('div', 'xn', x.name), b = el('div', 'xb'); r.dataset.id = x.id;
    n.appendChild(el('small', '', `${x.version} · ${{ store: S.exFromStore, file: S.exFromFile, folder: S.exFromFolder }[x.from]}`)); n.title = x.dir || x.id;
    tx.append(n, el('div', 'xd', x.description));
    if (x.error) tx.appendChild(el('div', 'err small', x.error === 'files' ? S.exe_files : x.error)); if (x.hold) tx.appendChild(el('div', 'err small', fmt(S.exHold, x.hold)));
    if (x.facts) { const d = el('details'); d.append(el('summary', '', S.exCan), ul(rights(x.facts))); if (x.facts.missing.length) d.append(el('div', '', S.exMissing), ul(x.facts.missing.map((m) => S['exm_' + m]))); tx.appendChild(d); }
    const sw = el('button', 'switch' + (x.enabled ? ' on' : '')); sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', String(x.enabled)); sw.setAttribute('aria-label', x.name); sw.addEventListener('click', () => savanna.call('ext:enable', x.id, !x.enabled));
    h.append(pic(x.icon), tx, sw);
    if (x.options) b.appendChild(btn(S.exOptions, () => savanna.call('ext:options', x.id)));
    if (x.button && x.enabled) b.appendChild(btn(x.pinned ? S.exHide : S.exShow, () => savanna.call('ext:pin', x.id, !x.pinned)));
    b.appendChild(btn(S.prRemove, () => { if (confirm(fmt(S.exRemoveQ, x.name))) savanna.call('ext:remove', x.id); }, 'danger'));
    r.append(h, b); card.appendChild(r);
  }
  box.replaceChildren(card);
}
ready(() => {
  document.title = S.exTitle;
  const add = () => { if ($('link').value.trim()) run(() => savanna.call('ext:store', $('link').value), S.exLoading); };
  $('add').addEventListener('click', add); $('link').addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  $('file').addEventListener('click', () => run(() => savanna.call('ext:pick', 'file'))); $('folder').addEventListener('click', () => run(() => savanna.call('ext:pick', 'folder')));
  $('shop').addEventListener('click', () => savanna.call('open', 'https://chromewebstore.google.com/category/extensions', 'here'));
  $('update').addEventListener('click', async () => { say(S.exLoading); const l = await savanna.call('ext:update').catch(() => []); say(l.filter((x) => !x.hold).length ? fmt(S.exUpdatedN, l.filter((x) => !x.hold).length) : S.exUpdated); });
  addEventListener('pagehide', () => closeAsk(true));
  savanna.on('extensions-changed', render); render();
});
