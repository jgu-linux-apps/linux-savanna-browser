'use strict';
const $ = (id) => document.getElementById(id);
let items = [];
let query = '';
let editing = null;
const shown = new Map();   // id -> revealed password (only while the page is open)

const hostOfOrigin = (o) => { try { return new URL(o).host; } catch { return o; } };
const cleanErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
function message(text, cls = 'muted') { const m = $('msg'); m.className = 'small ' + cls; m.textContent = text || ''; }

function row(it) {
  const r = el('div', 'pw');
  const host = hostOfOrigin(it.origin);
  const l = el('div', 'letter', (it.title || host || '?').replace(/^www\./, '')[0] || '?');
  l.style.background = letterColor(host);
  r.appendChild(l);
  if (editing === it.id) {
    const f = el('form', 'edit');
    const site = el('input'); site.type = 'text'; site.value = it.origin;
    const user = el('input'); user.type = 'text'; user.value = it.username; user.placeholder = S.pwUser;
    const pass = el('input'); pass.type = 'text'; pass.placeholder = S.pwPass; pass.value = shown.get(it.id) || '';
    pass.autocomplete = 'off'; pass.spellcheck = false;
    const save = el('button', 'btn primary', S.pwSaveBtn); save.type = 'submit';
    const cancel = el('button', 'btn', S.pwCancel); cancel.type = 'button';
    cancel.addEventListener('click', () => { editing = null; render(); });
    f.append(site, user, pass, save, cancel);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const patch = { origin: site.value, username: user.value };
        if (pass.value && pass.value !== shown.get(it.id)) patch.password = pass.value;
        const ok = await savanna.call('passwords:update', it.id, patch);
        if (ok === false) return message(S.pwAuthFail, 'err');
        if (patch.password) shown.set(it.id, patch.password);
        editing = null;
      } catch (err) { message(cleanErr(err), 'err'); }
    });
    r.appendChild(f);
    return r;
  }
  const who = el('div', 'who');
  who.appendChild(el('div', 'host', it.title && it.title !== host ? `${host} · ${it.title}` : host));
  who.appendChild(el('div', 'user', it.username || S.pwNoUser));
  r.appendChild(who);
  r.appendChild(el('div', 'secret', shown.has(it.id) ? shown.get(it.id) : '••••••••••'));
  const acts = el('div', 'acts');
  const b = (label, fn, cls = '') => { const x = el('button', 'ib ' + cls, label); x.addEventListener('click', fn); acts.appendChild(x); };
  b(shown.has(it.id) ? S.pwHide : S.pwShow, async () => {
    if (shown.has(it.id)) { shown.delete(it.id); return render(); }
    const pw = await savanna.call('passwords:reveal', it.id);
    if (pw == null) return message(S.pwAuthFail, 'err');
    shown.set(it.id, pw); render();
  });
  b(S.pwCopyUser, async () => { await savanna.call('passwords:copy', it.id, 'username'); message(S.pwCopied); });
  b(S.pwCopyPass, async () => { const ok = await savanna.call('passwords:copy', it.id, 'password'); message(ok ? S.pwCopied : S.pwAuthFail, ok ? 'ok' : 'err'); });
  b(S.pwEdit, () => { editing = it.id; render(); });
  b(S.pwDelete, async () => { if (confirm(fmt(S.pwDeleteQ, host, it.username || '—'))) { shown.delete(it.id); await savanna.call('passwords:remove', it.id); } }, 'del');
  r.appendChild(acts);
  return r;
}

async function render() {
  items = await savanna.call('passwords:list');
  const q = query.toLowerCase();
  const list = items.filter((x) => !q || x.origin.toLowerCase().includes(q) || x.username.toLowerCase().includes(q) || (x.title || '').toLowerCase().includes(q))
    .sort((a, b) => hostOfOrigin(a.origin).replace(/^www\./, '').localeCompare(hostOfOrigin(b.origin).replace(/^www\./, '')) || a.username.localeCompare(b.username));
  $('count').textContent = fmt(S.pwCount, items.length);
  const box = $('list');
  box.textContent = '';
  if (!list.length) box.appendChild(el('div', 'empty muted', items.length ? '—' : S.pwEmpty));
  for (const it of list.slice(0, 2000)) box.appendChild(row(it));
  const never = await savanna.call('passwords:never');
  $('neverbox').hidden = !never.length;
  const nb = $('never'); nb.textContent = '';
  for (const o of never) {
    const r = el('div', 'row'); r.appendChild(el('span', '', hostOfOrigin(o)));
    const x = el('button', 'ib', S.pwNeverRemove); x.addEventListener('click', () => savanna.call('passwords:removeNever', o));
    r.appendChild(x); nb.appendChild(r);
  }
}

async function loadSources() {
  const box = $('sources');
  const list = await savanna.call('pwimport:sources');
  box.textContent = '';
  if (!list.length) { box.textContent = S.pwImNone; return; }
  for (const s of list) {
    const r = el('div', 'src');
    r.appendChild(el('div', 'n', `${s.browser} — ${s.profile}`));
    r.appendChild(el('span', 'muted small', s.count == null ? '' : fmt(S.pwCount, s.count)));
    const b = el('button', 'btn', S.pwImport1);
    b.disabled = !s.count;
    b.addEventListener('click', () => doImport(() => savanna.call('pwimport:run', s.i), b));
    r.appendChild(b);
    box.appendChild(r);
  }
}
async function doImport(fn, btn) {
  const out = $('imresult');
  out.className = 'small'; out.textContent = '…';
  if (btn) btn.disabled = true;
  try {
    const r = await fn();
    if (!r) { out.textContent = ''; return; }
    let text = fmt(S.pwImDone, r.added, r.updated, r.skipped);
    if (r.failed) text += fmt(S.pwImFailed, r.failed);
    if (r.keyring === false && r.failed) text += S.pwImNoKeyring;
    out.className = 'small ' + (r.failed ? 'err' : 'ok');
    out.textContent = text;
  } catch (e) {
    const m = cleanErr(e);
    out.className = 'small err';
    out.textContent = m === 'keyring-unavailable' ? S.pwNoKeyring : m;
  } finally { if (btn) btn.disabled = false; }
}

$('search').addEventListener('input', (e) => { query = e.target.value.trim(); render(); });
$('add').addEventListener('click', () => { $('addform').hidden = false; $('a-site').focus(); });
$('a-cancel').addEventListener('click', () => { $('addform').hidden = true; });
$('a-save').addEventListener('click', async () => {
  try {
    let site = $('a-site').value.trim();
    if (site && !/^https?:\/\//.test(site)) site = 'https://' + site;
    await savanna.call('passwords:add', { origin: site, username: $('a-user').value, password: $('a-pass').value });
    for (const id of ['a-site', 'a-user', 'a-pass']) $(id).value = '';
    $('addform').hidden = true;
  } catch (e) { message(cleanErr(e), 'err'); }
});
$('export').addEventListener('click', async () => { const ok = await savanna.call('passwords:export'); if (ok === false) message(''); });
$('csv').addEventListener('click', () => doImport(() => savanna.call('pwimport:csv'), $('csv')));

ready(async () => {
  document.title = S.pwTitle;
  const st = await savanna.call('passwords:status');
  $('nokeyring').hidden = st.available;
  await render();
  await loadSources();
  if (location.hash === '#import') $('import').scrollIntoView();
});
savanna.on('passwords-changed', render);
