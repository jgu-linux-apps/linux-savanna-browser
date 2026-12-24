'use strict';
// 0.9.5: the save dialog opens in the folder of the last save ("Save image as…", "Save link as…", "Ask where to save", PDF and pictures of a page).
// The right click and the menu are real, only the answer to the native dialog is given here. "Restart" is a second Savanna on a copy of the data.
const http = require('http'), fs = require('fs'), path = require('path');
const { app, dialog, nativeImage } = require('electron');
const { spawn } = require('child_process');

const PNG = nativeImage.createFromBitmap(Buffer.alloc(200 * 200 * 4, 120), { width: 200, height: 200 }).toPNG();

async function checks(api, { wait, note, loaded }) {
  const OUT = process.env.SAVANNA_TEST_OUT, again = process.env.SAVANNA_SAVE_AGAIN;
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(50); return v; };
  const mk = (n) => { const d = path.join(OUT, n); fs.mkdirSync(d, { recursive: true }); return d; };
  // images whose address changes on the way (redirects), has a fragment, or is no http address at all
  const SRC = { przekierowany: '/idz-1.png', fragment: '/fragment.png#czesc', dane: 'data:image/png;base64,' + PNG.toString('base64'), blob: '' };
  const srv = http.createServer((q, s) => {
    const hop = /^\/idz-(\d)/.exec(q.url); if (hop) { s.writeHead(302, { location: hop[1] === '1' ? '/idz-2.png' : '/cel.png' }); return s.end(); }
    const odd = q.url.slice(1);
    if (odd in SRC) { s.setHeader('content-type', 'text/html'); return s.end(`<!doctype html><title>Obrazek</title><body style="margin:0"><img id="i" src="${SRC[odd]}" style="display:block;width:300px;height:300px">${odd === 'blob' ? "<script>fetch('/b.png').then((r) => r.blob()).then((b) => { document.getElementById('i').src = URL.createObjectURL(b); })</script>" : ''}`); }
    if (/\.png/.test(q.url)) { s.setHeader('content-type', 'image/png'); return s.end(PNG); }
    if (/\.bin/.test(q.url)) { s.setHeader('content-type', 'application/octet-stream'); return s.end('x'.repeat(2000)); }
    s.setHeader('content-type', 'text/html'); s.end(`<!doctype html><title>Obrazek</title><body style="margin:0"><img src="${q.url.slice(1)}.png" style="display:block;width:300px;height:300px">`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;

  // answers every save dialog of a session: `answer` is a folder, or null for Cancel
  const asked = []; let answer = null;
  const hook = (ses) => ses.prependListener('will-download', (_e, item) => {
    item.setSaveDialogOptions = (o) => { asked.push(o.defaultPath); if (answer) return item.setSavePath(path.join(answer, path.basename(o.defaultPath)));
      // Cancel: like the real dialog, the path stays empty and the download ends a moment later
      item.setSavePath(path.join(OUT, 'cancelled.tmp')); item.getSavePath = () => ''; setImmediate(() => item.cancel()); };
  });
  const idle = () => until(() => !api.downloadsState().active);
  // right click on the image of a page, "Save image as…"; returns where the dialog opened
  const saveImage = async (w, name, to) => {
    const tab = w.addTab(base + name), wc = tab.view.webContents; await loaded(wc);
    const n = asked.length, ui = w.ui; let menu = null; answer = to;
    w.ui = function (ch, d) { if (ch === 'menu') menu = d; return ui.apply(this, arguments); };
    try {
      for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'right', x: 100, y: 100, clickCount: 1 });
      await until(() => menu);
      const it = menu && menu.items.find((x) => /^(Save image as|Zapisz obraz jako)/.test(x.label || ''));
      if (!it) throw new Error('no "Save image as…" in the menu');
      await w.chrome.webContents.executeJavaScript(`ui.send('menuPick', ${it.id}); 0`);
    } finally { delete w.ui; }
    await until(() => asked.length > n); await wait(200); await idle();
    w.closeTab(tab);
    return asked[n];
  };
  const w = [...api.wins].find((x) => !x.isPrivate); hook(w.ses);
  const dl = app.getPath('downloads'); fs.mkdirSync(dl, { recursive: true });
  const same = (k, got, want) => { note(k, { got, want }); note(k + 'Ok', got === want); };
  try {
    if (again) { same('afterRestart', await saveImage(w, 'po-restarcie', null), path.join(again, 'po-restarcie.png')); return; }
    const A = mk('Zdjęcia A'), B = mk('B'), P = mk('prywatne-P'), L = mk('L');

    same('firstSave', await saveImage(w, 'jeden', A), path.join(dl, 'jeden.png'));
    note('savedOk', fs.existsSync(path.join(A, 'jeden.png')));
    same('nextSave', await saveImage(w, 'dwa', null), path.join(A, 'dwa.png'));
    same('afterCancel', await saveImage(w, 'trzy', B), path.join(A, 'trzy.png'));

    // the folder is gone or read-only: the downloads folder from Settings, and the old folder again once it is back
    fs.renameSync(B, B + '-x'); api.setSettings({ downloadDir: L });
    same('missingFolder', await saveImage(w, 'cztery', null), path.join(L, 'cztery.png'));
    fs.renameSync(B + '-x', B); fs.chmodSync(B, 0o500);
    same('readOnlyFolder', await saveImage(w, 'piec', null), path.join(L, 'piec.png'));
    fs.chmodSync(B, 0o700); api.setSettings({ downloadDir: '' });
    same('folderIsBack', await saveImage(w, 'szesc', null), path.join(B, 'szesc.png'));

    // the dialog also opens for a redirected image and the like, and nothing is saved behind your back
    { const before = fs.readdirSync(dl).length, at = {}; for (const k of Object.keys(SRC)) at[k] = (await saveImage(w, k, null)) || null;
      note('oddImages', at); for (const k of Object.keys(SRC)) note(k + 'Ok', !!at[k] && path.dirname(at[k]) === B);
      note('nothingSilentOk', fs.readdirSync(dl).length === before); }
    // a download without a dialog goes to the downloads folder as before and changes nothing
    { const n = asked.length; w.ses.downloadURL(base + 'auto.bin'); await until(() => fs.existsSync(path.join(dl, 'auto.bin'))); await idle(); note('automaticOk', asked.length === n && fs.existsSync(path.join(dl, 'auto.bin'))); }
    // "Ask where to save": downloads and pages saved as PDF or picture use the same folder
    api.setSettings({ downloadAsk: true });
    { const n = asked.length; answer = A; w.ses.downloadURL(base + 'pytaj.bin'); await until(() => asked.length > n); await idle(); same('askDownload', asked[n], path.join(B, 'pytaj.bin')); }
    { const tab = w.addTab(base + 'strona'), show = dialog.showSaveDialog, seen = []; await loaded(tab.view.webContents);
      dialog.showSaveDialog = async (_b, o) => { seen.push(o.defaultPath); return seen.length === 1 ? { canceled: false, filePath: path.join(B, 'strona.pdf') } : { canceled: true, filePath: '' }; };
      try { await api.savePdf(tab); await api.savePdf(tab); } finally { dialog.showSaveDialog = show; }
      w.closeTab(tab);
      note('askPdf', seen); note('askPdfOk', seen.length === 2 && path.dirname(seen[0]) === A && path.dirname(seen[1]) === B && fs.existsSync(path.join(B, 'strona.pdf'))); }
    api.setSettings({ downloadAsk: false });

    // a private window remembers for itself, in memory only
    const pw = new api.Win({ isPrivate: true }); hook(pw.ses); await wait(1200);
    await saveImage(pw, 'tajne', P);
    same('privateNext', await saveImage(pw, 'tajne2', null), path.join(P, 'tajne2.png'));
    same('normalAfterPrivate', await saveImage(w, 'siedem', null), path.join(B, 'siedem.png'));
    const pw2 = new api.Win({ isPrivate: true }); hook(pw2.ses); await wait(1200);
    same('otherPrivate', await saveImage(pw2, 'inne', null), path.join(B, 'inne.png'));
    for (const x of [pw, pw2]) x.base.destroy();
    await wait(3500);   // longer than every delayed save
    const dir = app.getPath('userData'), leaks = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => { try { return f.isFile() && fs.readFileSync(path.join(f.parentPath, f.name)).includes('prywatne-P'); } catch { return false; } }).map((f) => f.name);
    note('privateOnDisk', leaks); note('privateOnDiskOk', !leaks.length);

    // restart
    const copy = path.join(OUT, 'restart-profile'), out2 = mk('restart-out'); fs.mkdirSync(copy);
    for (const f of fs.readdirSync(dir)) if (/\.json$/.test(f) && f !== 'session.json') fs.copyFileSync(path.join(dir, f), path.join(copy, f));
    let res = [];
    for (let i = 0; i < 4 && !res.length; i++) {   // again only when it died before the check (glibc's getaddrinfo now and then aborts in the test session)
      const kid = spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, SAVANNA_PROFILE: copy, SAVANNA_TEST_OUT: out2, SAVANNA_SAVE_AGAIN: B, SAVANNA_TEST_DRIVER: __filename } });
      let gone = false; kid.on('exit', () => { gone = true; });
      await until(() => gone, 30000); if (!gone) kid.kill('SIGKILL');
      try { res = JSON.parse(fs.readFileSync(path.join(out2, 'result.json'), 'utf8')); } catch {}
    }
    note('restart', res); note('restartOk', res.some(([k, v]) => k === 'afterRestartOk' && v === true));
  } finally { srv.close(); }
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
