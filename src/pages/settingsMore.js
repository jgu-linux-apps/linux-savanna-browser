'use strict';
// Settings since 0.8.0: default browser, own search engines, separate profiles, sites as apps, clearing chosen data.
const plain = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const line = (title, hint) => { const r = el('div', 'setting'), txt = el('div', 'txt'); txt.appendChild(el('div', '', title)); if (hint) txt.appendChild(el('div', 'hint', hint)); r.appendChild(txt); return r; };
const button = (label, fn, cls = '') => { const b = el('button', 'btn ' + cls, label); b.addEventListener('click', fn); return b; };
const field = (ph, cls = '') => { const i = el('input', cls); i.type = 'text'; i.placeholder = ph; i.setAttribute('aria-label', ph); i.spellcheck = false; return i; };

async function defaultRow() {
  const st = await savanna.call('default:get'), r = line(S.dfTitle, st.on ? S.dfOn : S.dfOff); r.id = 'dfrow';
  if (!st.on) r.appendChild(button(S.dfSet, async () => { const now = await savanna.call('default:set'); const n = await defaultRow(); if (!now.on) n.querySelector('.hint').textContent = S.dfFail; r.replaceWith(n); }, 'primary'));
  return r;
}
function renderEngines() {
  const box = $('secard'), list = cfg.settings.searchCustom; box.textContent = '';
  const save = (l) => savanna.call('settings:set', { searchCustom: l });
  for (const x of list) { const r = line(x.name + (x.key ? `  (${x.key})` : ''), x.url); r.appendChild(button(S.permRemove || S.rlRemove, () => save(list.filter((y) => y !== x)))); box.appendChild(r); }
  const r = el('div', 'setting'), a = el('div', 'addrow'), n = field(S.seName), u = field(S.seUrl, 'wide'), k = field(S.seKey, 'short'), msg = el('div', 'rowmsg');
  const add = () => {
    const url = u.value.trim();
    if (!/^https?:\/\/\S+$/.test(url) || !url.includes('%s')) { msg.textContent = S.seBad; return; }
    save([...list, { id: 'c' + Math.random().toString(36).slice(2, 10).padEnd(6, '0'), name: n.value.trim() || hostOf(url), url, key: k.value }]);
  };
  for (const i of [n, u, k]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  a.append(n, u, k, button(S.seAdd, add, 'primary'), el('div', 'hint', S.seHint), msg); r.appendChild(a); box.appendChild(r);
}
async function renderProfiles(d) {
  d = d || await savanna.call('profiles:list');
  const box = $('prcard'); box.textContent = '';
  const top = line(S.prDefault + (d.me ? '' : `  (${S.prNow})`), S.prIntro); if (d.me) top.appendChild(button(S.prOpen, () => savanna.call('profiles:open', ''))); box.appendChild(top);
  for (const p of d.list) {
    const r = line(p.name + (p.id === d.me ? `  (${S.prNow})` : '')), dot = el('button', 'dotc c-' + p.color), msg = r.querySelector('.txt').appendChild(el('div', 'rowmsg'));
    dot.title = S['color_' + p.color]; dot.addEventListener('click', async () => renderProfiles(await savanna.call('profiles:update', p.id, { name: p.name, color: d.colors[(d.colors.indexOf(p.color) + 1) % d.colors.length] })));
    r.prepend(dot);
    if (p.id !== d.me) r.append(button(S.prOpen, () => savanna.call('profiles:open', p.id)), button(S.prRemove, async () => {
      if (!confirm(fmt(S.prRemoveQ, p.name))) return;
      try { renderProfiles(await savanna.call('profiles:remove', p.id)); } catch (e) { msg.textContent = plain(e) === 'running' ? S.prRunning : plain(e); }
    }, 'danger'));
    box.appendChild(r);
  }
  const r = el('div', 'setting'), a = el('div', 'addrow'), n = field(S.prName), add = async () => { if (n.value.trim()) renderProfiles(await savanna.call('profiles:add', n.value)); };
  n.maxLength = 30; n.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  a.append(n, button(S.prAdd, add, 'primary')); r.appendChild(a); box.appendChild(r);
}
async function renderApps(list) {
  list = list || await savanna.call('apps:list');
  const box = $('apcard'); box.textContent = '';
  if (!list.length) return box.appendChild(line(S.apNone, S.apHint));
  for (const x of list) {
    const r = line(x.name, x.url), msg = r.querySelector('.txt').appendChild(el('div', 'rowmsg'));
    r.append(button(S.prOpen, () => savanna.call('apps:open', x.id)), button(S.prRemove, async () => {
      if (!confirm(fmt(S.apRemoveQ, x.name))) return;
      try { renderApps(await savanna.call('apps:remove', x.id)); } catch (e) { msg.textContent = plain(e) === 'running' ? S.prRunning : plain(e); }
    }, 'danger'));
    box.appendChild(r);
  }
}
let clearReady = false;
function setupClear() {
  if (clearReady) return; clearReady = true;
  for (const [v, l] of [['3600', S.clHour], ['86400', S.clDay], ['604800', S.clWeek], ['0', S.clAll]]) { const o = el('option', '', l); o.value = v; $('clrange').appendChild(o); }
  for (const [k, l, on] of [['history', S.clHistory, 1], ['site', S.clSite, 1], ['cache', S.clCache, 1], ['downloads', S.clDownloads, 0], ['perms', S.clPerms, 0]]) {
    const w = el('label', 'pl'), c = el('input'); c.type = 'checkbox'; c.checked = !!on; c.dataset.what = k; w.append(c, ' ', el('span', '', l)); $('clwhat').appendChild(w);
  }
  $('clear').addEventListener('click', async () => {
    const sec = Number($('clrange').value), o = { since: sec ? Date.now() - sec * 1000 : 0 };
    document.querySelectorAll('[data-what]').forEach((c) => { o[c.dataset.what] = c.checked; });
    o.closed = o.history;
    $('clear').disabled = true; $('clearmsg').textContent = '';
    try { await savanna.call('clearData', o); $('clearmsg').textContent = S.setCleared; if (o.perms) renderPerms(); } catch (e) { $('clearmsg').textContent = plain(e); }
    $('clear').disabled = false;
  });
}
async function renderMore() {
  $('general').prepend(await defaultRow());
  renderEngines(); setupClear();
  await Promise.all([renderProfiles(), renderApps()]);
}

// read aloud: the voices on this computer, one row each
async function renderSpeech() {
  const box = $('spcard'), d = await savanna.call('speech:list');
  box.textContent = ''; box.appendChild(line(S.spIntro, S.spLegal));
  const any = d.voices.some((v) => v.on);
  for (const v of d.voices) {
    const r = line(`${v.name} · ${langName(v.lang)}`, `${v.sex === 'f' ? S.spFemale : S.spMale} · ${Math.round((v.size + (any || v.on ? 0 : d.engine)) / 1e6)} MB`), msg = r.querySelector('.txt').appendChild(el('div', 'rowmsg')); r.dataset.voice = v.id;
    const b = button(v.on ? S.setTrRemove : S.spDownload, async () => {
      b.disabled = true; b.textContent = v.on ? b.textContent : S.spWait;
      try { await savanna.call(v.on ? 'speech:remove' : 'speech:get', v.id); renderSpeech(); } catch (e) { b.disabled = false; b.textContent = S.spDownload; msg.textContent = plain(e) === 'checksum' ? S.spBadFile : S.spOffline; }
    }, v.on ? 'danger' : ''); r.appendChild(b); box.appendChild(r);
  }
}
ready(renderSpeech);
