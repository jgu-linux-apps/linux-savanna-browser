'use strict';
const $ = (id) => document.getElementById(id);
const cleanErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

let cloudMode = false;
function showFound(r, cloud) {
  cloudMode = cloud;
  $('cloudDel').hidden = !cloud;
    $('foundTitle').textContent = fmt(S.ipFound, r.file);
    const set = (k, label, n) => { $('l-' + k).textContent = fmt(label, n); $('c-' + k).checked = n > 0; $('c-' + k).disabled = n === 0; };
    set('bm', S.ipBookmarks, r.counts.bookmarks);
    set('pw', S.ipPasswords, r.counts.passwords);
    set('hi', S.ipHistory, r.counts.history);
  $('found').hidden = false;
  $('found').scrollIntoView({ block: 'nearest' });
}
$('openic').addEventListener('click', () => savanna.call('iphone:openICloud'));
async function useLocal(name) {
  $('err').textContent = ''; $('result').hidden = true;
  try { showFound(await savanna.call('iphone:openLocal', name), false); } catch (e) { $('err').textContent = cleanErr(e); }
}
async function refreshLocal() {
  const list = await savanna.call('iphone:localList');
  $('local').hidden = !list.length;
  const box = $('localList'); box.textContent = '';
  for (const f of list) {
    const row = el('div', 'icf');
    row.appendChild(el('span', 'n', f.name));
    row.appendChild(el('span', 'muted small', new Date(f.modified).toLocaleString()));
    const b = el('button', 'btn', S.ipLocalUse); b.addEventListener('click', () => useLocal(f.name));
    row.appendChild(b); box.appendChild(row);
  }
}
$('choose').addEventListener('click', async () => {
  $('err').textContent = '';
  $('result').hidden = true;
  try {
    const r = await savanna.call('iphone:choose');
    if (r) showFound(r, false);
  } catch (e) { $('err').textContent = cleanErr(e); }
});

$('import').addEventListener('click', async () => {
  $('err').textContent = '';
  $('import').disabled = true;
  try {
    const opts = { bookmarks: $('c-bm').checked, passwords: $('c-pw').checked, history: $('c-hi').checked, deleteCloud: cloudMode && $('c-cd').checked };
    const r = await savanna.call(cloudMode ? 'iphone:importCloud' : 'iphone:import', opts);
    const lines = [S.ipDone];
    if (r.bookmarks) lines.push(fmt(S.ipResBm, r.bookmarks.added, r.bookmarks.skipped));
    if (r.passwords) lines.push(fmt(S.ipResPw, r.passwords.added, r.passwords.updated, r.passwords.skipped));
    if (r.history != null) lines.push(fmt(S.ipResHist, r.history));
    if (r.cloudDeleted) lines.push(S.icCloudDeleted);
    $('resText').textContent = lines.join('  ');
    $('found').hidden = true;
    $('result').hidden = false;
    $('trashMsg').textContent = '';
    $('trash').disabled = false;
    $('trash').hidden = cloudMode;   // our downloaded copy is already gone
    refreshLocal();
    if (cloudMode) refreshCloud();
  } catch (e) {
    const m = cleanErr(e);
    $('err').textContent = m === 'keyring-unavailable' ? S.pwNoKeyring : m;
  } finally { $('import').disabled = false; }
});

$('trash').addEventListener('click', async () => {
  const ok = await savanna.call('iphone:trash');
  if (ok) { $('trashMsg').textContent = S.ipTrashed; $('trash').disabled = true; refreshLocal(); }
});

let exportDir = null;
$('export').addEventListener('click', async () => {
  $('expMsg').textContent = ''; $('expMsg').className = 'small';
  try {
    const r = await savanna.call('iphone:export', { bookmarks: $('e-bm').checked, passwords: $('e-pw').checked, icloud: !$('e-iclabel').hidden && $('e-ic').checked });
    if (!r) return;
    if (r.auth === false) { $('expMsg').className = 'small err'; $('expMsg').textContent = S.pwAuthFail; return; }
    exportDir = r.dir;
    $('openDir').hidden = false;
    $('expMsg').className = 'small ' + (r.passwords ? 'warnline' : 'ok');
    $('expMsg').textContent = fmt(S.ipExpDone, r.file) + (r.uploaded === true ? ' ' + S.icUploaded : r.uploaded ? ' ' + icErr(r.uploaded) : '') + (r.passwords ? ' ' + S.ipExpWarn : '');
  } catch (e) { $('expMsg').className = 'small err'; $('expMsg').textContent = cleanErr(e); }
});
$('openDir').addEventListener('click', () => exportDir && savanna.call('iphone:showExport', exportDir));

// ---- iCloud Drive
const icErr = (e) => S['icErr_' + e] || fmt(S.icErr_other, e);
function icMsg(text, cls = 'muted') { $('ic-msg').className = 'small ' + cls; $('ic-msg').textContent = text || ''; }
function icShow(st) {
  $('ic-na').hidden = st.available;
  $('ic-login').hidden = !st.available || st.state === 'ready' || st.state === '2fa';
  $('ic-2fa').hidden = st.state !== '2fa';
  $('ic-ready').hidden = st.state !== 'ready';
  $('e-iclabel').hidden = st.state !== 'ready';
  if (st.appleId && !$('ic-id').value) $('ic-id').value = st.appleId;
  if (st.state === 'ready') { $('ic-who').textContent = fmt(S.icConnected, st.appleId); $('ic-auto').checked = st.auto; }
}
async function refreshCloud() {
  const box = $('ic-files');
  box.textContent = '…';
  const r = await savanna.call('icloud:list');
  box.textContent = '';
  if (!r.ok) { icMsg(icErr(r.error), 'err'); if (r.error === 'login_required') icShow({ available: true, state: 'out' }); return; }
  if (!r.files.length) { box.appendChild(el('div', 'muted small', S.icNone)); return; }
  for (const f of r.files) {
    const row = el('div', 'icf');
    row.appendChild(el('span', 'n', f.name));
    row.appendChild(el('span', 'muted small', f.modified ? new Date(f.modified).toLocaleString() : ''));
    const b = el('button', 'btn primary', S.icImport);
    b.addEventListener('click', async () => {
      b.disabled = true; icMsg('…');
      const x = await savanna.call('icloud:fetch', f.name);
      b.disabled = false;
      if (!x.ok) return icMsg(icErr(x.error), 'err');
      icMsg('');
      showFound(x, true);
    });
    row.appendChild(b);
    box.appendChild(row);
  }
}
$('ic-connect').addEventListener('click', async () => {
  icMsg('…');
  const r = await savanna.call('icloud:login', $('ic-id').value, $('ic-pw').value);
  $('ic-pw').value = '';
  if (!r.ok) return icMsg(icErr(r.error === 'missing' ? 'auth_failed' : r.error), 'err');
  icMsg('');
  icShow({ available: true, appleId: $('ic-id').value.trim(), state: r.state, auto: true });
  if (r.state === '2fa') $('ic-code').focus(); else refreshCloud();
});
$('ic-verify').addEventListener('click', async () => {
  const r = await savanna.call('icloud:verify', $('ic-code').value);
  $('ic-code').value = '';
  if (!r.ok) return icMsg(icErr(r.error), 'err');
  icMsg('');
  icShow(await savanna.call('icloud:status'));
  refreshCloud();
});
$('ic-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ic-verify').click(); });
$('ic-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ic-connect').click(); });
$('ic-check').addEventListener('click', refreshCloud);
$('ic-logout').addEventListener('click', async () => { await savanna.call('icloud:logout'); $('ic-id').value = ''; icShow({ available: true, state: 'out' }); $('ic-files').textContent = ''; });
$('ic-auto').addEventListener('change', () => savanna.call('settings:set', { icloudAutoCheck: $('ic-auto').checked }));

ready(async () => {
  document.title = S.ipTitle;
  const st = await savanna.call('icloud:status');
  icShow(st);
  if (st.state === 'ready') refreshCloud();
  if (location.hash === '#icloud') $('icloud').scrollIntoView();
  await refreshLocal();
  const just = new URLSearchParams(location.search).get('file');   // a Safari export was just downloaded
  if (just) { $('manual').scrollIntoView(); useLocal(just); }
});
