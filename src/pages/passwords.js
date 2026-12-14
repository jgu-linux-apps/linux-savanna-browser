'use strict';
const $ = (id) => document.getElementById(id);
let items = [];
let query = '';
let editing = null;
const shown = new Map();   // id -> revealed password (only while the page is open)
const codes = new Map();   // id -> {code, remaining, at} one-time codes on screen
let audit = {}, leaks = null, onlyIssues = false;
const issues = (id) => {
  const a = audit[id] || {}, l = leaks && leaks.ids[id];
  return { weak: a.weak || null, reused: a.reused || 0, leaked: l || 0, any: !!(a.weak || a.reused || l) };
};
const genBtn = (input) => {
  const b = el('button', 'btn', S.pwGen); b.type = 'button';
  b.addEventListener('click', async () => { input.value = await savanna.call('passwords:generate'); input.focus(); });
  return b;
};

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
    const otp = el('input'); otp.type = 'text'; otp.className = 'otpin'; otp.spellcheck = false;
    otp.placeholder = it.otp ? S.pwOtp + ' ✓' : S.pwOtpPrompt; otp.title = S.pwOtpPrompt;
    const save = el('button', 'btn primary', S.pwSaveBtn); save.type = 'submit';
    const cancel = el('button', 'btn', S.pwCancel); cancel.type = 'button';
    cancel.addEventListener('click', () => { editing = null; render(); });
    f.append(site, user, pass, genBtn(pass), otp);
    if (it.otp) {
      const rm = el('button', 'btn danger', S.pwOtpRemove); rm.type = 'button';
      rm.addEventListener('click', async () => { await savanna.call('passwords:removeOtp', it.id); codes.delete(it.id); });
      f.append(rm);
    }
    f.append(save, cancel);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const patch = { origin: site.value, username: user.value };
        if (pass.value && pass.value !== shown.get(it.id)) patch.password = pass.value;
        if (otp.value.trim()) {
          try { await savanna.call('passwords:setOtp', it.id, otp.value.trim()); } catch { return message(S.pwOtpBad, 'err'); }
        }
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
  const is = issues(it.id);
  if (is.any) {
    const tags = el('div', 'tags');
    if (is.leaked) tags.appendChild(el('span', 'tag bad', S.pwLeaked));
    if (is.weak) { const w = el('span', 'tag', `${S.pwWeak}: ${S['pwWhy_' + is.weak] || ''}`); tags.appendChild(w); }
    if (is.reused) tags.appendChild(el('span', 'tag', fmt(S.pwReused, is.reused)));
    who.appendChild(tags);
  }
  r.appendChild(who);
  if (codes.has(it.id)) {
    const c = codes.get(it.id);
    const left = Math.max(0, c.remaining - Math.floor((Date.now() - c.at) / 1000));
    const cd = el('div', 'code');
    cd.append(el('b', '', c.code.replace(/^(\d{3})(\d+)$/, '$1 $2')), el('span', 'muted small', fmt(S.pwOtpLeft, left)));
    r.appendChild(cd);
  }
  r.appendChild(el('div', 'secret', shown.has(it.id) ? shown.get(it.id) : '••••••••••'));
  const acts = el('div', 'acts');
  const b = (label, fn, cls = '') => { const x = el('button', 'ib ' + cls, label); x.addEventListener('click', fn); acts.appendChild(x); };
  b(shown.has(it.id) ? S.pwHide : S.pwShow, async () => {
    if (shown.has(it.id)) { shown.delete(it.id); return render(); }
    const pw = await savanna.call('passwords:reveal', it.id);
    if (pw == null) return message(S.pwAuthFail, 'err');
    shown.set(it.id, pw); render();
  });
  if (it.otp) b(codes.has(it.id) ? S.pwHide : S.pwOtp, async () => {
    if (codes.has(it.id)) { codes.delete(it.id); return render(); }
    const c = await savanna.call('passwords:otp', it.id);
    if (!c) return message(S.pwAuthFail, 'err');
    codes.set(it.id, Object.assign(c, { at: Date.now() })); render();
  }, 'otpb');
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
  renderAudit();
  const list = items.filter((x) => (!onlyIssues || issues(x.id).any)).filter((x) => !q || x.origin.toLowerCase().includes(q) || x.username.toLowerCase().includes(q) || (x.title || '').toLowerCase().includes(q))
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

function renderAudit() {
  const ids = items.map((x) => x.id);
  const weak = ids.filter((id) => issues(id).weak).length, reused = ids.filter((id) => issues(id).reused).length;
  const leaked = leaks ? ids.filter((id) => issues(id).leaked).length : null;
  const n = ids.filter((id) => issues(id).any).length;
  $('auditcard').hidden = !items.length;
  $('auditsum').textContent = n ? fmt(S.pwAuditSum, weak, reused, leaked == null ? S.pwLeakNot : leaked) : S.pwAuditNone + (leaked == null ? '' : ' ' + fmt(S.pwLeakDone, leaks.checked, leaked));
  $('auditcard').classList.toggle('good', !n);
  $('onlyissues').hidden = !n && !onlyIssues;
  $('onlyissues').textContent = onlyIssues ? S.pwShowAll : S.pwOnlyIssues;
}
async function loadAudit() {
  try { const r = await savanna.call('passwords:audit'); audit = r.audit || {}; leaks = r.leaks || leaks; } catch { audit = {}; }
}
// one-time codes count down on screen; a new code is fetched when the old one runs out
setInterval(async () => {
  if (!codes.size) return;
  for (const [id, c] of codes) {
    if (c.remaining - Math.floor((Date.now() - c.at) / 1000) <= 0) {
      const n = await savanna.call('passwords:otp', id);
      if (n) codes.set(id, Object.assign(n, { at: Date.now() })); else codes.delete(id);
    }
  }
  if (!editing) render();
}, 1000);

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
$('onlyissues').addEventListener('click', () => { onlyIssues = !onlyIssues; render(); });
$('leakcheck').addEventListener('click', async () => {
  if (!confirm(S.pwLeakQ)) return;
  $('leakcheck').disabled = true;
  try {
    leaks = await savanna.call('passwords:leakCheck');
    message(fmt(S.pwLeakDone, leaks.checked, Object.keys(leaks.ids).length) + (leaks.failed ? S.pwLeakFailed : ''), Object.keys(leaks.ids).length ? 'err' : 'ok');
  } catch (e) { message(cleanErr(e), 'err'); }
  $('leakcheck').disabled = false;
  render();
});
$('a-gen').addEventListener('click', async () => { $('a-pass').value = await savanna.call('passwords:generate'); });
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
  $('a-gen').textContent = S.pwGen;
  await loadAudit();
  await render();
  await loadSources();
  if (location.hash === '#import') $('import').scrollIntoView();
});
savanna.on('passwords-changed', async () => { await loadAudit(); render(); });
