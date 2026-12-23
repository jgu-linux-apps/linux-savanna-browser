'use strict';
// Checks for the 0.6.7 fixes: transparent frames on darkened pages, the warning before closing several tabs, moving the
// window by the free part of the bar. Part of driver.js; alone: SAVANNA_DRIVER=.../window_checks.js tests/run-ui.sh dark
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const { app, dialog, nativeTheme } = require('electron');

async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate);
  const dark = nativeTheme.shouldUseDarkColors;
  const js = (code) => w.chrome.webContents.executeJavaScript(code);
  // ---- transparent frames over a page darkened by Dark Reader (Google Drive's file preview was light text on white)
  const frame = (fg) => `<!doctype html><body style="margin:0;color:${fg};font:20px sans-serif"><p>IMG_0001.HEIC</p><p>File View Tools</p></body>`;
  const srv = http.createServer((q, s) => {
    const port = srv.address().port;
    s.setHeader('content-type', 'text/html; charset=utf-8');
    if (q.url === '/lightText') return s.end(frame('#e3e3e3'));
    // a consent window whose white box Dark Reader cannot override (inline !important), with most of the page's text in it
    if (q.url === '/consent') return s.end(`<!doctype html><title>Consent</title><body style="margin:0;background:#fff;color:#111;font:16px sans-serif"><h1>News</h1><p>One</p>
      <div id="box" class="box" style="position:absolute;left:100px;top:120px;width:500px;background-color:#fff !important">${'<p>We care about your privacy</p>'.repeat(10)}</div></body>`);
    if (q.url === '/darkText') return s.end(frame('#111'));
    const f = (host, p, top) => `<iframe src="http://${host}:${port}/${p}" style="position:absolute;left:0;top:${top}px;width:400px;height:100px;border:0"></iframe>`;
    s.end(`<!doctype html><title>Frames</title><body style="margin:0;background:#fff;color:#111">${f('127.0.0.1', 'lightText', 0)}${f('127.0.0.1', 'darkText', 100)}${f('localhost', 'lightText', 200)}${f('localhost', 'darkText', 300)}</body>`);
  });
  await new Promise((r) => srv.listen(0, '0.0.0.0', r));
  try {
    w.addTab(`http://127.0.0.1:${srv.address().port}/`);
    const wc = w.active.view.webContents;
    await loaded(wc); await wait(2500);
    const lums = async () => {   // brightness of the empty right part of each frame
      const im = await wc.capturePage(), b = im.toBitmap(), sz = im.getSize(), k = sz.width / w.active.view.getBounds().width;
      return [50, 150, 250, 350].map((y) => { const o = (Math.round(y * k) * sz.width + Math.round(370 * k)) * 4; return Math.round((b[o] + b[o + 1] + b[o + 2]) / 3); });
    };
    const on = await lums();
    await shot(w, '45-frames');
    api.toggleDark(w); await wait(1500);
    const off = await lums();
    api.toggleDark(w); await wait(2000);
    const again = await lums();
    note('frames', { on, off, again });
    // light text must sit on dark, dark text on light; with dark mode off every frame shows the white page
    const good = (l) => l[0] < 80 && l[2] < 80 && l[1] > 200 && l[3] > 200;
    const white = (l) => l.every((v) => v > 200);
    note('framesOk', dark ? good(on) && white(off) && good(again) : white(on) && good(off) && white(again));
    w.addTab(`http://127.0.0.1:${srv.address().port}/consent`);
    const cw = w.active.view.webContents;
    await loaded(cw); await wait(7000);
    const look = () => cw.executeJavaScript("(() => { const b = document.getElementById('box'), c = (e, k) => getComputedStyle(e)[k]; return { page: c(document.body, 'backgroundColor'), box: c(b, 'backgroundColor'), text: c(b, 'color'), inline: b.style.backgroundColor }; })()");
    const c1 = await look();
    await shot(w, '46-consent');
    api.toggleDark(w); await wait(3500);   // white boxes are looked for 1.5 s after dark mode comes on
    const c2 = await look();
    api.toggleDark(w); await wait(3500);
    const c3 = await look();
    note('consent', [c1, c2, c3]);
    const isWhite = (c) => c.page === 'rgb(255, 255, 255)' && c.box === 'rgb(255, 255, 255)' && c.inline === 'rgb(255, 255, 255)';
    const isDark = (c) => c.box !== 'rgb(255, 255, 255)' && c.page !== 'rgb(255, 255, 255)';
    note('consentOk', dark ? isDark(c1) && isWhite(c2) && isDark(c3) : isWhite(c1) && isDark(c2) && isWhite(c3));
  } finally { srv.close(); }

  // ---- warning before closing several tabs
  const asked = [], realBox = dialog.showMessageBox;
  let answer = { response: 0, checkboxChecked: false };
  dialog.showMessageBox = async (_w, o) => { asked.push([o.message, o.detail, o.checkboxLabel]); return answer; };
  try {
    const open = async (n, isPrivate = false) => { const x = new api.Win({ isPrivate, urls: Array(n).fill(api.NEWTAB) }); await wait(1200); return x; };
    const a = await open(3), r = {};
    a.base.close(); await wait(500);
    r.cancelKeeps = api.wins.has(a) && a.tabs.length === 3 && asked.length === 1;
    answer = { response: 1, checkboxChecked: false };
    a.base.close(); await wait(900);
    r.confirmCloses = !api.wins.has(a) && asked.length === 2 && api.settings.confirmClose === true;
    const one = await open(1); one.base.close(); await wait(900);
    r.singleSilent = !api.wins.has(one) && asked.length === 2;
    answer = { response: 1, checkboxChecked: true };
    const b = await open(2); b.base.close(); await wait(900);
    r.never = !api.wins.has(b) && asked.length === 3 && api.settings.confirmClose === false;
    const c = await open(2); c.base.close(); await wait(900);
    r.neverSilent = !api.wins.has(c) && asked.length === 3;
    note('closeWarning', { r, asked });
    note('closeWarningOk', Object.values(r).every(Boolean) && asked.every((x) => x[0] && x[1] && x[2] && !/%/.test(x[0])));
  } finally { dialog.showMessageBox = realBox; api.setSettings({ confirmClose: true }); }

  // ---- the free part of the bar moves the window: a real pointer drag pulls a maximized window off the top
  for (const x of [...w.tabs]) if (x !== w.active) w.closeTab(x);   // many tabs fill the strip and leave no free part
  w.base.focus(); w.base.maximize(); await wait(1500);
  const p = await js(`(() => { const s = document.getElementById('strip').getBoundingClientRect(), last = document.getElementById('strip').lastElementChild.getBoundingClientRect();
    return { x: Math.round((last.right + s.right) / 2), y: Math.round(s.top + s.height / 2), free: Math.round(s.right - last.right) }; })()`);
  const wasMax = w.base.isMaximized(), size = w.base.getContentSize();
  const panel = 900 - size[1];   // the test monitor is 1400x900; a maximized window starts under the top panel
  const out = await new Promise((r) => execFile('/usr/bin/python3', [path.join(__dirname, 'pointer.py'), p.x, p.y + panel, 0, 250].map(String), { timeout: 20000 }, (e, so, se) => r(e ? String(se || e).slice(-300) : 'ok')));
  await wait(1000);
  note('dragBar', { p, wasMax, size, panel, out, after: w.base.isMaximized(), sizeAfter: w.base.getContentSize() });
  note('dragBarOk', wasMax && out === 'ok' && p.free > 30 && !w.base.isMaximized());
}

module.exports = async (api, ctx) => {
  if (ctx) return checks(api, ctx);
  const OUT = process.env.SAVANNA_TEST_OUT, log = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };
  const loaded = async (wc) => { for (let i = 0; i < 80 && wc.isLoading(); i++) await wait(150); await wait(400); };
  const shot = async (w, name) => {
    await wait(500);
    for (const [k, wc] of [['chrome', w.chrome.webContents], ['tab', w.active.view.webContents]]) fs.writeFileSync(path.join(OUT, `${name}-${k}.png`), (await wc.capturePage()).toPNG());
  };
  try {
    nativeTheme.themeSource = process.env.SAVANNA_THEME || 'light';
    await wait(2500);
    await checks(api, { wait, note, shot, loaded });
    note('ok', true);
  } catch (e) { note('error', String(e && e.stack || e)); }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(log, null, 1));
  app.on('quit', () => process.kill(process.pid, 'SIGKILL'));   // see alone.js
  app.quit();
};
