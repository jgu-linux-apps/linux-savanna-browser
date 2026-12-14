'use strict';
let cfg = null;
const $ = (id) => document.getElementById(id);

function toggle(key, title, hint) {
  const r = el('div', 'setting');
  const txt = el('div', 'txt');
  txt.appendChild(el('div', '', title));
  if (hint) txt.appendChild(el('div', 'hint', hint));
  const sw = el('button', 'switch' + (cfg.settings[key] ? ' on' : ''));
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(!!cfg.settings[key]));
  sw.addEventListener('click', async () => { await savanna.call('settings:set', { [key]: !cfg.settings[key] }); });
  r.append(txt, sw);
  return r;
}
function select(key, title, options, hint, restart) {
  const r = el('div', 'setting');
  const txt = el('div', 'txt');
  txt.appendChild(el('div', '', title));
  if (hint) txt.appendChild(el('div', 'hint', hint));
  const s = el('select');
  for (const [v, label] of options) { const o = el('option', '', label); o.value = v; s.appendChild(o); }
  s.value = cfg.settings[key];
  s.addEventListener('change', async () => {
    await savanna.call('settings:set', { [key]: s.value });
    if (restart && !txt.querySelector('.restart')) txt.appendChild(el('div', 'restart', S.setRestart));
  });
  r.append(txt, s);
  return r;
}

// where downloads are saved: the folder path, "Change…" (folder picker) and, for a custom folder, back to Downloads
async function downloadDirRow() {
  const r = el('div', 'setting');
  r.id = 'dldir';
  const txt = el('div', 'txt');
  txt.appendChild(el('div', '', S.setDlDir));
  const hint = el('div', 'hint');
  txt.appendChild(hint);
  const btns = el('div', 'btns');
  const show = (info) => {
    hint.textContent = info.dir;
    btns.textContent = '';
    if (info.custom) { const b = el('button', 'btn', S.setDlReset); b.addEventListener('click', async () => show(await savanna.call('downloads:resetDir'))); btns.appendChild(b); }
    const c = el('button', 'btn', S.setDlChange); c.addEventListener('click', async () => show(await savanna.call('downloads:pickDir'))); btns.appendChild(c);
  };
  show(await savanna.call('downloads:dir'));
  r.append(txt, btns);
  return r;
}
async function render() {
  cfg = await savanna.call('settings:get');
  const g = $('general');
  g.textContent = '';
  g.appendChild(select('search', S.setSearch, Object.entries(cfg.search)));
  g.appendChild(select('darkMode', S.setDark, [['system', S.setDarkSystem], ['always', S.setDarkAlways], ['off', S.setDarkOff]], S.setDarkHint));
  g.appendChild(await downloadDirRow());
  g.appendChild(toggle('downloadAsk', S.setDlAsk));
  g.appendChild(toggle('restoreSession', S.setRestore));
  g.appendChild(toggle('bookmarksBar', S.setBar));
  g.appendChild(toggle('updateCheck', S.setUpdateAuto, S.setUpdateAutoHint));
  g.appendChild(select('language', S.setLanguage, [['auto', S.setLangAuto], ['pl', 'Polski'], ['en', 'English']], null, true));
  const p = $('privacy');
  p.textContent = '';
  p.appendChild(toggle('shield', S.setShield, S.setShieldHint));
  const lists = await savanna.call('shield:lists');
  p.appendChild(toggle('shieldPolish', S.setShieldPl, S.setShieldPlHint));
  p.appendChild(toggle('shieldCookies', S.setShieldCookies, S.setShieldCookiesHint));
  p.appendChild(toggle('phishing', S.setPhishing, S.setPhishingHint + (cfg.settings.phishing && lists.phishing.count
    ? ' ' + fmt(S.setPhishingCount, lists.phishing.count.toLocaleString(S.hiLocale || undefined)) : '')));
  p.appendChild(toggle('savePasswords', S.setPwSave));
  const af = toggle('autofillPasswords', S.setPwAutofill);
  const man = el('a', 'btn', S.setPwManage); man.href = 'savanna://passwords/'; af.insertBefore(man, af.lastChild);
  p.appendChild(af);
  p.appendChild(toggle('cardAutofill', S.setCards));
  p.appendChild(toggle('httpsOnly', S.setHttps, S.setHttpsHint));
  const ck = toggle('thirdPartyCookies', S.setCookies, S.setCookiesHint);
  // the stored value means "allowed", the switch shows "blocked"
  const sw = ck.querySelector('.switch');
  sw.classList.toggle('on', !cfg.settings.thirdPartyCookies);
  sw.replaceWith(sw.cloneNode(true));
  ck.querySelector('.switch').addEventListener('click', () => savanna.call('settings:set', { thirdPartyCookies: !cfg.settings.thirdPartyCookies }));
  p.appendChild(ck);
  p.appendChild(toggle('fingerprint', S.setFp, S.setFpHint));
  p.appendChild(toggle('stripTracking', S.setStrip, S.setStripHint));
  p.appendChild(toggle('gpc', S.setGpc, S.setGpcHint));
  p.appendChild(select('doh', S.setDoh, [['off', S.setDohOff], ['cloudflare', 'Cloudflare (1.1.1.1)'], ['quad9', 'Quad9 (9.9.9.9)']], S.setDohHint, true));

  const a = await savanna.call('about');
  $('drm').textContent = a.drm ? S.setDrmOk : S.setDrmNo;
  $('drm').className = a.drm ? 'ok' : 'muted';
  cfgVersion = a.version;
  renderUpdate(await savanna.call('update:get'));
  $('ver').textContent = S.setVersion.replace('%s', `${a.version} (${a.date})`).replace('%c', a.chrome);
}

function renderUpdate(u) {
  const st = $('upstatus'), sub = $('upsub');
  st.className = '';
  $('upinstall').hidden = !u.latest || u.installing;
  $('upcheck').disabled = u.checking || u.installing;
  if (u.installing) st.textContent = u.progress > 0 && u.progress < 1 && u.latest.source === 'github' ? fmt(S.upDownloading, Math.round(u.progress * 100)) : S.upInstalling;
  else if (u.checking) st.textContent = S.upChecking;
  else if (u.latest) { st.textContent = fmt(S.upAvail, u.latest.version); st.className = 'ok'; }
  else if (u.error) { st.textContent = fmt(S.upError, u.error); st.className = 'err'; }
  else if (u.checked) st.textContent = fmt(S.upNone, cfgVersion);
  else st.textContent = '';
  if (u.message === 'cancelled') { st.textContent = S.upCancelled; st.className = 'muted'; }
  sub.textContent = [u.latest ? (u.latest.source === 'local' ? S.upSourceLocal : S.upSourceGithub) : '',
    u.checked ? fmt(S.upLast, new Date(u.checked).toLocaleString()) : ''].filter(Boolean).join(' · ');
}
let cfgVersion = '';
$('upcheck').addEventListener('click', () => savanna.call('update:check'));
$('upinstall').addEventListener('click', () => savanna.call('update:install'));
savanna.on('update-changed', renderUpdate);

$('clear').addEventListener('click', async () => {
  if (!confirm(S.clearConfirm)) return;
  await savanna.call('clearData');
  $('clearmsg').textContent = S.setCleared;
});

// ---- Savanna profile
const perr = (e) => {
  const m = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return { 'short-password': S.profErr_short, 'wrong-password': S.profErr_wrong, 'not-a-profile': S.profErr_bad, not_found: S.profErr_notfound }[m] || m;
};
function pmsg(t, cls = 'muted') { $('p-msg').className = 'small ' + cls; $('p-msg').textContent = t || ''; }
const when = (t) => (t ? new Date(t).toLocaleString() : S.profNever);
async function renderProfile() {
  const st = await savanna.call('profile:status');
  $('p-off').hidden = st.enabled; $('p-on').hidden = !st.enabled;
  const icReady = st.icloud.appleId && st.icloud.state === 'ready';
  $('p-uphint').hidden = !!st.icloud.appleId;
  $('p-upload').checked = st.upload; $('p-upload').disabled = !st.icloud.appleId;
  $('p-last').textContent = fmt(S.profLast, when(st.lastBackup)) + (st.icloud.appleId ? ' · ' + fmt(S.profLastUp, when(st.lastUpload)) : '');
  $('r-icloud').disabled = !icReady;
}
function backedUp(r) {
  let t = S.profBackedUp;
  if (r.uploaded === true) t += ' ' + S.profUploaded; else if (r.uploaded) t += ' ' + fmt(S.profUploadFailed, r.uploaded);
  pmsg(t, r.uploaded && r.uploaded !== true ? 'err' : 'ok');
}
$('p-setup').addEventListener('click', async () => {
  const a = $('p-pw').value, b = $('p-pw2').value;
  if (a.length < 10) return pmsg(S.profErr_short, 'err');
  if (a !== b) return pmsg(S.profErr_mismatch, 'err');
  pmsg('…');
  try { const r = await savanna.call('profile:setup', a); $('p-pw').value = ''; $('p-pw2').value = ''; backedUp(r); } catch (e) { pmsg(perr(e), 'err'); }
  renderProfile();
});
$('p-now').addEventListener('click', async () => { pmsg('…'); try { backedUp(await savanna.call('profile:backupNow')); } catch (e) { pmsg(perr(e), 'err'); } renderProfile(); });
$('p-saveas').addEventListener('click', async () => { try { const r = await savanna.call('profile:saveAs'); if (r) pmsg(fmt(S.ipExpDone, r.file), 'ok'); } catch (e) { pmsg(perr(e), 'err'); } });
$('p-upload').addEventListener('change', () => savanna.call('profile:setUpload', $('p-upload').checked));
$('p-disable').addEventListener('click', async () => { if (confirm(S.profDisableQ)) { await savanna.call('profile:disable'); renderProfile(); pmsg(''); } });
async function opened(r) {
  if (!r) return;
  if (r.ok === false) return pmsg(perr(r.error), 'err');
  $('r-found').textContent = fmt(S.profFound, new Date(r.created).toLocaleString(), r.app || '?');
  $('r-unlock').hidden = false; $('r-choose').hidden = true; $('r-pw').focus(); pmsg('');
}
$('r-icloud').addEventListener('click', async () => { pmsg('…'); try { await opened(await savanna.call('profile:openICloud')); } catch (e) { pmsg(perr(e), 'err'); } });
$('r-file').addEventListener('click', async () => { try { await opened(await savanna.call('profile:openFile')); } catch (e) { pmsg(perr(e), 'err'); } });
$('r-open').addEventListener('click', async () => {
  pmsg('…');
  try {
    const s = await savanna.call('profile:unlock', $('r-pw').value);
    $('r-pw').value = '';
    $('r-contents').textContent = fmt(S.profContents, s.bookmarks, s.passwords, s.history);
    $('r-hint').textContent = s.fresh ? S.profFreshHint : S.profMergeHint;
    $('r-unlock').hidden = true; $('r-choose').hidden = false; pmsg('');
  } catch (e) { pmsg(perr(e), 'err'); }
});
$('r-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('r-open').click(); });
$('r-go').addEventListener('click', async () => {
  pmsg('…');
  try {
    const r = await savanna.call('profile:restore', { bookmarks: $('r-bm').checked, passwords: $('r-pws').checked, history: $('r-hi').checked, settings: $('r-set').checked });
    $('r-choose').hidden = true;
    const parts = [S.profDone];
    if (r.passwords) parts.push(fmt(S.pwImDone, r.passwords.added, r.passwords.updated, r.passwords.skipped));
    if (r.backupsOn) parts.push(S.profBackupsOn);
    pmsg(parts.join(' '), 'ok');
    renderProfile();
  } catch (e) { pmsg(perr(e), 'err'); }
});

ready(async () => {
  document.title = S.setTitle;
  renderProfile();
  if (location.hash === '#profile') $('profile').scrollIntoView();
  await render();
  if (location.hash === '#about') $('about').scrollIntoView();
  if (location.hash === '#updates') $('updates').scrollIntoView();
});
savanna.on('settings-changed', render);
