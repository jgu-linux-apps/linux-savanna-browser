'use strict';
// 0.9.4: savanna://backup says where the newest backup really is; iCloud Drive and Google Drive (both fake here) can be connected,
// refused, lost and restored from, and a backup of another computer is never overwritten unasked.
const fs = require('fs'), path = require('path');
const DIR = 'Savanna – kopia zapasowa', FILE = 'Kopia zapasowa Savanny.savanna';
async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate), S = api.settings;
  const IC = process.env.SAVANNA_ICLOUD_MOCK, GD = process.env.SAVANNA_GDRIVE_MOCK, ic = path.join(IC, DIR, FILE), gd = path.join(GD, DIR, FILE), stop = path.join(GD, '.fail');
  const until = async (fn, ms = 12000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(100); return v; };
  const t = w.addTab('savanna://backup/'), p = t.view.webContents, js = (c) => p.executeJavaScript(c); await loaded(p);
  const text = (sel) => js(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`), click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`), seen = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.offsetHeight > 0; })()`);
  const press = (id, label) => js(`(() => { const b = [...document.querySelectorAll('#${id} .btns .btn')].find((x) => ${label}.test(x.textContent)); if (b) b.click(); return !!b; })()`);
  const all = async () => ({ head: await text('#p-where'), cls: await js("document.getElementById('p-where').className"), icloud: await text('#icloud .st'), gdrive: await text('#gdrive .st'), msg: await text('#gd-msg') + await text('#p-msg') });
  const ok = () => js("document.getElementById('p-where').className === 'ok'");
  await js("window.confirm = () => true; 0");
  await until(() => seen('#p-off'));
  // ---- the old file name of this computer is taken over; first backup: only here, and it says so
  await js("document.getElementById('p-pw').value = document.getElementById('p-pw2').value = 'test-profil-123'; document.getElementById('p-setup').click()");
  await until(async () => (await js("document.getElementById('p-where').className")) === 'warnl' && /TYLKO|ONLY/.test(await text('#p-where'))); const a = await all(); await shot(w, '18a-backup-here');
  note('here', a); note('hereOk', /TYLKO|ONLY/.test(a.head) && /Niepołączone|Not connected/.test(a.icloud) && /Niepołączone|Not connected/.test(a.gdrive) && !(await seen('#r-gdrive')));
  // ---- iCloud: password, code, and the backup goes there at once
  await press('icloud', /Połącz|Connect/); await js("document.getElementById('ic-id').value = 'me@example.com'; document.getElementById('ic-pw').value = 'zle'; document.getElementById('ic-connect').click()"); note('icBadOk', !!(await until(async () => /Błędny|Wrong/.test(await text('#ic-msg')))));
  await js("document.getElementById('ic-pw').value = 'mock-pass'; document.getElementById('ic-connect').click()"); await until(() => seen('#ic-code')); const early = fs.existsSync(ic); await js("document.getElementById('ic-code').value = '123456'; document.getElementById('ic-verify').click()"); await until(ok);
  note('icloudOk', !early && fs.existsSync(ic) && /me@example.com/.test(await text('#icloud .who')) && (await ok()));
  // ---- Google: its page in a tab, refused first, then allowed; the tab closes, the folder is asked for
  const page = async (id) => { await click('#gd-connect'); const g = await until(() => w.tabs.find((x) => /127\.0\.0\.1:\d+\/auth/.test(x.view.webContents.getURL()))); if (!g) return false; await loaded(g.view.webContents); const front = w.active === g; await g.view.webContents.executeJavaScript(`document.getElementById('${id}').click()`); await until(() => !w.tabs.includes(g)); return front; };
  await press('gdrive', /Połącz|Connect/); await until(() => seen('#gd-connect')); await shot(w, '18b-google'); const no = await page('no'); await until(() => text('#gd-msg')); note('refusedOk', no && /przerwane|cancelled/.test(await text('#gd-msg')) && !S.gdriveOn && w.active === t);
  await press('gdrive', /Połącz|Connect/); await until(() => seen('#gd-connect')); const yes = await page('yes'); await until(() => seen('#gd-name')); const name = await js("document.getElementById('gd-name').value"), none = fs.readdirSync(GD).length; await shot(w, '18c-google-folder');
  await click('#gd-save'); await until(ok); const b = await all(); await shot(w, '18d-backup-both'); note('both', b);
  note('googleOk', yes && name === DIR && !none && fs.existsSync(gd) && /test@example.com/.test(await text('#gdrive .who')) && /3/.test(b.head) && Buffer.compare(fs.readFileSync(gd), fs.readFileSync(ic)) === 0 && !fs.readFileSync(gd).includes('test-profil'));
  note('tokenOk', !fs.readdirSync(process.env.XDG_RUNTIME_DIR).some((x) => /savanna-gd/.test(x)) && !JSON.stringify(S).includes('refresh_token'));
  // ---- another folder
  await press('gdrive', /Folder/); await js("document.getElementById('gd-name').value = ' /Kopie/Przeglądarka/ '; document.getElementById('gd-save').click()"); note('folderOk', !!(await until(() => fs.existsSync(path.join(GD, 'Kopie', 'Przeglądarka', FILE)) && S.gdriveFolder === 'Kopie/Przeglądarka' && S.gdriveLastUpload >= S.profileLastBackup))); await until(async () => !/Wysyłam|Sending/.test(await text('#gdrive .st')));
  // ---- Google stops accepting: red, with the reason and the last good date; iCloud goes on; later it works again
  const bad = async (why) => { fs.writeFileSync(stop, why); await click('#p-now'); await until(async () => (await js("document.getElementById('p-where').className")) === 'err' && !/Wysyłam|Sending/.test(await text('#gdrive .st'))); return all(); };
  const f1 = await bad('invalid_client: The OAuth client was deleted.'); await shot(w, '18e-backup-failed'); const f2 = await bad('invalid_grant: Token has been expired or revoked.'); note('failed', { f1, f2 });
  note('failedOk', /Google Drive/.test(f1.head) && !/iCloud/.test(f1.head) && /rclone/.test(f1.gdrive) && /Ostatnio|Last sent/.test(f1.gdrive) && /Zapisana|Saved/.test(f1.icloud) && await js("[...document.querySelectorAll('#gdrive .btns .btn')].some((x) => /Zaloguj ponownie|Sign in again/.test(x.textContent))"));
  fs.rmSync(stop); await click('#p-now'); note('againOk', !!(await until(ok)));
  // ---- not wanted in one place
  await click('#gdrive .want input'); await until(() => !S.gdriveUpload); const k = path.join(GD, 'Kopie', 'Przeglądarka', FILE), m0 = fs.readFileSync(k); await click('#p-now'); await wait(1500); note('offOk', (await ok()) && /2/.test(await text('#p-where')) && fs.readFileSync(k).equals(m0)); await click('#gdrive .want input'); await until(() => S.gdriveUpload && S.gdriveLastUpload >= S.profileLastBackup);
  // ---- restoring from Google
  await click('#r-gdrive'); await until(() => seen('#r-pw')); await js("document.getElementById('r-pw').value = 'zle-haslo-123'; document.getElementById('r-open').click()"); const wrong = await until(() => js("/Błędne|Wrong/.test(document.getElementById('r-msg').textContent)")); await js("document.getElementById('r-pw').value = 'test-profil-123'; document.getElementById('r-open').click()"); await until(() => seen('#r-go')); await shot(w, '18f-restore'); await click('#r-go'); note('restoreOk', wrong && !!(await until(() => js("/Przywrócono|Restored/.test(document.getElementById('r-msg').textContent)"))));
  // ---- signed out: the file and the other place stay; a new computer meets the old backup and does not write over it
  await press('gdrive', /Rozłącz|Disconnect/); await until(async () => !S.gdriveOn && /Niepołączone|Not connected/.test(await text('#gdrive .st'))); note('outOk', fs.existsSync(k) && (await api.keyring.getKey('gdrive-token')) === null && /Niepołączone|Not connected/.test(await text('#gdrive .st')));
  api.setSettings({ gdriveAccount: '', gdriveFolder: '', gdriveLastUpload: 0 }); await wait(200); await press('gdrive', /Połącz|Connect/); await until(() => seen('#gd-connect')); await page('yes'); await until(() => seen('#gd-name')); const at = await js("document.getElementById('gd-name').value"), hint = await text('#gd-msg'); fs.writeFileSync(k, 'KOPIA Z INNEGO KOMPUTERA'); await click('#gd-save'); await until(() => S.gdriveUploadError === 'exists'); await until(() => js("[...document.querySelectorAll('#gdrive .btns .btn')].length >= 3")); await shot(w, '18g-exists');
  note('exists', { at, hint, st: await text('#gdrive .st'), err: S.gdriveUploadError }); const kept = fs.readFileSync(k, 'utf8'); await press('gdrive', /Zastąp|Replace/); await until(ok); note('otherOk', at === 'Kopie/Przeglądarka' && !!hint && kept === 'KOPIA Z INNEGO KOMPUTERA' && !fs.readFileSync(k).equals(Buffer.from(kept)) && (await ok()));
  // ---- the old names: a file from 0.9.3 in iCloud is still found; the settings and the Safari page point here
  fs.mkdirSync(path.join(IC, 'Savanna'), { recursive: true }); fs.copyFileSync(ic, path.join(IC, 'Savanna', 'Savanna Profile.savanna')); fs.rmSync(ic); await click('#r-icloud'); note('oldNameOk', !!(await until(() => seen('#r-pw'))));
  p.loadURL('savanna://settings/#profile'); await loaded(p); await until(() => text('#bkstate')); const s1 = await text('#bkstate'); await shot(w, '18h-settings'); await click('#bkopen'); note('linkOk', /3/.test(s1) && !!(await until(() => js("location.href === 'savanna://backup/'").catch(() => false))));
  p.loadURL('savanna://iphone/'); await loaded(p); await until(() => seen('#ic-ready')); note('safariOk', (await seen('#ic-ready')) && /Safari/.test(await text('h1'))); await shot(w, '18i-safari');
  w.closeTab(t);
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
