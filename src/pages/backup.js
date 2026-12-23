'use strict';
// savanna://backup: the encrypted backup, the places it is kept in and restoring it.
const $ = (id) => document.getElementById(id);
const plain = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const say = (id, text, cls = 'muted') => { $(id).className = 'msg small ' + cls; $(id).textContent = text || ''; };
const problem = (e) => ({ 'short-password': S.profErr_short, 'wrong-password': S.profErr_wrong, 'not-a-profile': S.profErr_bad }[plain(e)] || S['bkErr_' + plain(e)] || plain(e));
const when = (t) => { const d = new Date(t), time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? fmt(S.bkToday, time) : d.toLocaleDateString() + ', ' + time; };
const why = (id, e) => (id === 'icloud' && S['icErr_' + e]) || S['bkErr_' + e] || fmt(S.bkErrOther, e);
const PLACES = ['icloud', 'gdrive'], NAME = () => ({ icloud: S.bkICloud, gdrive: S.bkGDrive });
let st = null, form = '';   // form: the open panel ('icloud', 'gdrive', 'wait', 'folder')

function button(label, fn, cls = '') { const b = el('button', 'btn ' + cls, label); b.addEventListener('click', fn); return b; }
function place(id) {
  const p = st[id], box = $(id), line = box.querySelector('.st'), who = box.querySelector('.who'), btns = box.querySelector('.btns'), pending = id === 'icloud' && p.state === '2fa';
  btns.textContent = ''; who.textContent = p.connected && !pending ? [p.account, id === 'gdrive' ? fmt(S.bkFolder, p.folder) : ''].filter(Boolean).join(' · ') : '';
  box.querySelector('.want').hidden = !p.connected || pending || !p.available; box.querySelector('.want input').checked = p.want;
  const state = (text, cls = 'muted') => { line.textContent = text; line.className = 'small st ' + cls; };
  if (!p.available) { state(id === 'icloud' ? S.icNeedsPhotos : S.bkErr_no_rclone, 'warnl'); if (p.connected) btns.append(button(S.bkDisconnect, () => out(id))); return; }
  if (!p.connected || pending) { state(pending ? S.bkCode : S.bkNotConnected); if (!pending) btns.append(button(S.bkConnect, () => open(id))); return; }
  const err = st.enabled && p.want && p.behind && p.error;
  if (p.busy) state(S.bkSending);
  else if (!p.want) state(S.bkNotKept);
  else if (err === 'exists') state(S.bkExists, 'warnl');
  else if (err) state(fmt(S.bkFailed, why(id, err)) + (p.last ? ' ' + fmt(S.bkLastGood, when(p.last)) : ''), 'err');
  else if (!st.enabled) state(S.bkReady);
  else if (p.behind) state(S.bkWaiting + (p.last ? ' ' + fmt(S.bkLastGood, when(p.last)) : ''), 'warnl');
  else state(fmt(S.bkSaved, when(p.last)), 'ok');
  if (p.busy) return;
  if (err === 'exists') btns.append(button(S.bkRestoreIt, () => { $('restore').scrollIntoView(); $('r-' + id).click(); }, 'primary'), button(S.bkReplace, () => { if (confirm(fmt(S.bkReplaceQ, NAME()[id]))) savanna.call('backup:send', id, true); }, 'danger'));
  else if (err === 'login_required') btns.append(button(S.bkAgain, () => open(id), 'primary'));
  else if (err || (p.want && p.behind && st.enabled)) btns.append(button(S.bkRetry, () => savanna.call('backup:send', id)));
  if (id === 'gdrive') btns.append(button(S.gdFolder, () => { $('gd-name').value = p.folder; open('folder'); }));
  btns.append(button(S.bkDisconnect, () => out(id)));
}
function head() {
  const want = PLACES.filter((id) => st[id].connected && st[id].want), bad = want.filter((id) => st[id].behind);
  const [text, cls] = st.busy || want.some((id) => st[id].busy) ? [S.profBusy, ''] : !st.last ? [S.bkNone, 'warnl'] : bad.length ? [fmt(S.bkMissing, bad.map((id) => NAME()[id]).join(', ')), 'err'] : !want.length ? [S.profOnlyHere, 'warnl'] : [fmt(S.bkCount, want.length + 1), 'ok'];
  $('p-where').textContent = text; $('p-where').className = cls; $('p-dot').className = 'dot ' + cls;
}
async function refresh() {
  st = await savanna.call('profile:status');
  $('p-off').hidden = st.enabled; $('p-on').hidden = $('p-more').hidden = !st.enabled;
  head();
  const l = $('local').querySelector('.st'); l.textContent = st.enabled && st.last ? fmt(S.bkSaved, when(st.last)) : S.bkNone; l.className = 'small st ' + (st.enabled && st.last ? 'ok' : 'muted'); $('l-show').hidden = $('r-local').hidden = !st.file;
  for (const id of PLACES) { place(id); $('r-' + id).hidden = !st[id].connected || !st[id].available; }
  panels();
}
function panels() {
  $('ic-login').hidden = form !== 'icloud'; $('ic-2fa').hidden = !st || st.icloud.state !== '2fa';
  $('gd-login').hidden = form !== 'gdrive'; $('gd-wait').hidden = form !== 'wait'; $('gd-folder').hidden = form !== 'folder'; $('gd-save').textContent = st && st.enabled ? S.gdSave : S.bkSave;
}
function open(f) { form = form === f ? '' : f; say('ic-msg'); say('gd-msg'); panels(); if (form === 'icloud') { if (!$('ic-id').value) $('ic-id').value = st.icloud.account; $($('ic-id').value ? 'ic-pw' : 'ic-id').focus(); } if (form === 'folder') $('gd-name').focus(); }
async function out(id) { if (!confirm(fmt(S.bkDisconnectQ, NAME()[id]))) return; form = ''; await savanna.call(id === 'icloud' ? 'icloud:logout' : 'gdrive:logout'); $('ic-id').value = ''; refresh(); }
for (const id of PLACES) $(id).querySelector('.want input').addEventListener('change', (e) => savanna.call('backup:want', id, e.target.checked));
document.querySelectorAll('.close').forEach((b) => b.addEventListener('click', () => { form = ''; $('ic-pw').value = ''; panels(); }));

// ---- iCloud
$('ic-connect').addEventListener('click', async () => {
  say('ic-msg', '…'); const r = await savanna.call('icloud:login', $('ic-id').value, $('ic-pw').value); $('ic-pw').value = '';
  if (!r.ok) return say('ic-msg', why('icloud', r.error === 'missing' ? 'auth_failed' : r.error), 'err');
  say('ic-msg'); form = ''; await refresh(); if (r.state === '2fa') $('ic-code').focus();
});
$('ic-verify').addEventListener('click', async () => { say('ic-msg', '…'); const r = await savanna.call('icloud:verify', $('ic-code').value); $('ic-code').value = ''; say('ic-msg', r.ok ? '' : why('icloud', r.error), 'err'); refresh(); });
$('ic-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ic-verify').click(); });
$('ic-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ic-connect').click(); });
// ---- Google Drive
$('gd-connect').addEventListener('click', async () => {
  form = 'wait'; panels(); say('gd-msg');
  const r = await savanna.call('gdrive:login'); form = '';
  if (!r.ok) { panels(); return say('gd-msg', why('gdrive', r.error), r.error === 'cancelled' ? 'muted' : 'err'); }
  await refresh(); $('gd-name').value = r.folder; form = 'folder'; panels(); if (r.found) say('gd-msg', S.gdFound, 'warnl'); $('gd-name').focus();
});
$('gd-cancel').addEventListener('click', () => savanna.call('gdrive:cancel'));
$('gd-save').addEventListener('click', async () => { form = ''; panels(); say('gd-msg'); await savanna.call('gdrive:folder', $('gd-name').value); refresh(); });
$('gd-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('gd-save').click(); });
// ---- the backup itself
$('p-setup').addEventListener('click', async () => {
  const a = $('p-pw').value; if (a.length < 10) return say('p-msg', S.profErr_short, 'err'); if (a !== $('p-pw2').value) return say('p-msg', S.profErr_mismatch, 'err');
  say('p-msg', '…'); try { await savanna.call('profile:setup', a); $('p-pw').value = $('p-pw2').value = ''; say('p-msg'); } catch (e) { say('p-msg', problem(e), 'err'); } refresh();
});
$('p-now').addEventListener('click', async () => { say('p-msg'); try { await savanna.call('profile:backupNow'); } catch (e) { say('p-msg', problem(e), 'err'); } refresh(); });
$('p-saveas').addEventListener('click', async () => { try { const r = await savanna.call('profile:saveAs'); if (r) say('p-msg', fmt(S.ipExpDone, r.file), 'ok'); } catch (e) { say('p-msg', problem(e), 'err'); } });
$('p-disable').addEventListener('click', async () => { if (confirm(S.profDisableQ)) { await savanna.call('profile:disable'); say('p-msg'); refresh(); } });
$('l-show').addEventListener('click', () => savanna.call('backup:show'));
// ---- restoring
async function restoreFrom(id) {
  say('r-msg', '…');
  try {
    const r = await savanna.call(id === 'file' ? 'profile:openFile' : 'profile:openPlace', id); if (!r) return say('r-msg');
    if (!r.ok) return say('r-msg', why(id, r.error), 'err');
    $('r-found').textContent = fmt(S.profFound, new Date(r.created).toLocaleString(), r.app || '?'); $('r-unlock').hidden = false; $('r-choose').hidden = true; $('r-pw').focus(); say('r-msg');
  } catch (e) { say('r-msg', problem(e), 'err'); }
}
for (const id of ['local', 'icloud', 'gdrive', 'file']) $('r-' + id).addEventListener('click', () => restoreFrom(id));
$('r-open').addEventListener('click', async () => {
  say('r-msg', '…');
  try {
    const s = await savanna.call('profile:unlock', $('r-pw').value); $('r-pw').value = '';
    $('r-contents').textContent = fmt(S.profContents, s.bookmarks, s.passwords, s.history); $('r-hint').textContent = s.fresh ? S.profFreshHint : S.profMergeHint;
    $('r-unlock').hidden = true; $('r-choose').hidden = false; say('r-msg');
  } catch (e) { say('r-msg', problem(e), 'err'); }
});
$('r-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('r-open').click(); });
$('r-go').addEventListener('click', async () => {
  say('r-msg', '…');
  try {
    const r = await savanna.call('profile:restore', { bookmarks: $('r-bm').checked, passwords: $('r-pws').checked, history: $('r-hi').checked, settings: $('r-set').checked });
    $('r-choose').hidden = true; const parts = [S.profDone]; if (r.passwords) parts.push(fmt(S.pwImDone, r.passwords.added, r.passwords.updated, r.passwords.skipped)); if (r.backupsOn) parts.push(S.profBackupsOn);
    say('r-msg', parts.join(' '), 'ok'); refresh();
  } catch (e) { say('r-msg', problem(e), 'err'); }
});
ready(async () => {
  document.title = S.profTitle; await refresh(); savanna.on('settings-changed', refresh);
  const id = location.hash.slice(1); if (PLACES.includes(id) && !st[id].connected && st[id].available) open(id); if (id && $(id)) $(id).scrollIntoView({ block: 'center' });
});
