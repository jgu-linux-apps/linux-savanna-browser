'use strict';
// 0.7.0: what pages may ask for (permissions, sign-in window, leaving, sharing), the site panel, crashed pages, spelling.
// Part of driver.js; alone: SAVANNA_DRIVER=.../page_checks.js tests/run-ui.sh dark
// The camera check needs --use-fake-device-for-media-stream in SAVANNA_EXTRA (skipped without a camera).
const fs = require('fs');
const path = require('path');
const http = require('http');
const { app, dialog, nativeTheme } = require('electron');

async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate);
  const js = (code) => w.chrome.webContents.executeJavaScript(code);
  const srv = http.createServer((q, s) => {
    s.setHeader('content-type', 'text/html; charset=utf-8');
    if (q.url.startsWith('/secret')) {
      const ok = q.headers.authorization === 'Basic ' + Buffer.from('jan:Sekret-1').toString('base64');
      if (!ok) { s.statusCode = 401; s.setHeader('www-authenticate', 'Basic realm="Router"'); return s.end('<p>401</p>'); }
      return s.end('<!doctype html><title>Router</title><h1 id="in">inside</h1>');
    }
    if (q.url === '/form') return s.end(`<!doctype html><title>Form</title><textarea id="t" style="width:300px;height:100px"></textarea><a id="l" href="/next">next</a>
      <script>addEventListener('beforeunload', (e) => { if (document.getElementById('t').value) { e.preventDefault(); e.returnValue = 'x'; } });</script>`);
    if (q.url === '/next') return s.end('<!doctype html><title>Next</title><p>next</p>');
    s.end('<!doctype html><title>Page</title><h1>Page</h1><p>text</p>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const open = async (p) => { w.addTab(base + p); const wc = w.active.view.webContents; await loaded(wc); await wait(300); return wc; };
  const ask = () => js("(() => { const b = document.getElementById('askpop'); return b.hidden ? null : { title: b.querySelector('b').textContent, list: [...b.querySelectorAll('li')].map((x) => x.textContent), inputs: b.querySelectorAll('.askin').length, focus: document.activeElement.className }; })()");
  const until = async (fn, ms = 6000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(120); return v; };
  const answer = async (act, check) => { await wait(500); await js(`(() => { const b = document.getElementById('askpop'), c = b.querySelector('.askchk'); if (c) c.checked = ${!!check}; b.querySelector('[data-act="${act}"]').click(); })()`); await wait(400); };
  const sync = dialog.showMessageBoxSync;
  try {
    // ---- notifications: undecided must look undecided, a remembered yes must survive a reload
    let wc = await open('/n1');
    const before = await wc.executeJavaScript("[Notification.permission, (async () => (await navigator.permissions.query({ name: 'notifications' })).state)()].length && Notification.permission");
    const query = await wc.executeJavaScript("navigator.permissions.query({ name: 'notifications' }).then((s) => s.state)");
    const asked = wc.executeJavaScript('Notification.requestPermission()', true);
    const a1 = await until(ask);
    await shot(w, '50-ask-permission');
    await answer('allow', true);
    const got = await asked, now = await wc.executeJavaScript('Notification.permission');
    wc = await open('/n2');
    const later = await wc.executeJavaScript('Notification.permission');
    note('permNotify', { before, query, a1, got, now, later, overlay: w.overlay });
    note('permNotifyOk', before === 'default' && query === 'prompt' && !!a1 && a1.list.length === 1 && got === 'granted' && now === 'granted' && later === 'granted' && !w.overlay);

    // ---- camera only: the question names the camera only; "block" without remembering asks again next time
    const cams = await wc.executeJavaScript('navigator.mediaDevices.enumerateDevices().then((d) => d.filter((x) => x.kind === "videoinput").length)');
    if (cams) {
      const cam = () => wc.executeJavaScript('navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return "ok"; }, (e) => e.name)', true);
      let p = cam(); const c1 = await until(ask); await answer('block', false); const r1 = await p;
      p = cam(); const c2 = await until(ask); await answer('allow', false); const r2 = await p;
      note('permCamera', { c1, r1, c2: !!c2, r2, mic: api.perms.get(base, 'microphone') });
      note('permCameraOk', !!c1 && c1.list.length === 1 && r1 === 'NotAllowedError' && !!c2 && r2 === 'ok' && api.perms.get(base, 'camera') === undefined);
    } else note('permCameraSkipped', 'no camera');

    // ---- site panel: block notifications there
    await js("document.getElementById('securebtn').click()");
    await until(() => js("!document.getElementById('sitepop').hidden"));
    await shot(w, '51-site-panel');
    const rows = await js("[...document.querySelectorAll('#sitepop [data-kind]')].map((r) => [r.dataset.kind, r.querySelector('.on').dataset.v])");
    await js("document.querySelector('#sitepop [data-kind=notifications] [data-v=false]').click()"); await wait(500);
    const live = await wc.executeJavaScript('Notification.permission');
    await js("document.getElementById('sitereload').click()"); await wait(900); await loaded(wc);
    const denied = await wc.executeJavaScript('Notification.permission');
    await wc.executeJavaScript("document.cookie = 'a=1'; localStorage.setItem('k', 'v')"); await wait(300);
    await js("document.getElementById('securebtn').click()"); await wait(600);
    await js("document.getElementById('siteclear').click()"); await wait(900);
    const left = await wc.executeJavaScript("[document.cookie, localStorage.getItem('k')]");
    await js("document.getElementById('sitereload').click()"); await wait(900);
    note('sitePanel', { rows, live, denied, left, overlay: w.overlay });
    note('sitePanelOk', rows.length >= 4 && rows.find((r) => r[0] === 'notifications')[1] === 'true' && live === 'denied' && denied === 'denied' && left[0] === '' && !w.overlay);

    // ---- leaving a page with unsaved text
    let asks = 0, reply = 0;
    dialog.showMessageBoxSync = () => { asks++; return reply; };
    wc = await open('/form');
    const type = async () => { wc.focus(); for (const t of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type: t, x: 60, y: 40, button: 'left', clickCount: 1 }); await wc.executeJavaScript("document.getElementById('t').focus()"); for (const c of 'abc') wc.sendInputEvent({ type: 'char', keyCode: c }); await wait(300); };
    await type();
    await wc.executeJavaScript("document.getElementById('l').click()"); await wait(700);
    const stayed = wc.getURL().endsWith('/form') && asks === 1;
    const tab = w.active; await js("document.getElementById('pillclose').dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }))"); await wait(900);
    const kept = w.tabs.includes(tab) && asks === 2;
    reply = 1;
    await wc.executeJavaScript("document.getElementById('l').click()"); await wait(900);
    const left2 = wc.getURL().endsWith('/next');
    const n = w.tabs.length;
    await js("document.getElementById('pillclose').dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }))"); await wait(900);
    const closed = !w.tabs.includes(tab) && w.tabs.length === n - 1 && asks === 3;
    note('leave', { stayed, kept, left2, closed, asks }); note('leaveOk', stayed && kept && left2 && closed);
    dialog.showMessageBoxSync = sync;

    // ---- sign-in window of a router
    w.addTab(base + '/secret'); wc = w.active.view.webContents;
    const l1 = await until(ask);
    await shot(w, '52-http-login');
    await js("(() => { const i = document.querySelectorAll('#askpop .askin'); i[0].value = 'jan'; i[1].value = 'Sekret-1'; })()");
    await answer('ok'); await loaded(wc);
    const inside = await wc.executeJavaScript("!!document.getElementById('in')");
    w.addTab(base + '/secret2'); const wc2 = w.active.view.webContents; await loaded(wc2);
    note('httpLogin', { l1, inside }); note('httpLoginOk', !!l1 && l1.inputs === 2 && /askin/.test(l1.focus) && inside);

    // ---- a crashed page
    wc = await open('/crash');
    wc.forcefullyCrashRenderer(); await wait(1500); await loaded(wc);
    const at = wc.getURL(), saved = w.session().urls;
    await shot(w, '53-crash');
    await wc.executeJavaScript("document.getElementById('retry').click()"); await wait(900); await loaded(wc);
    note('crash', { at, back: wc.getURL(), saved: saved.some((u) => u.endsWith('/crash')) });
    note('crashOk', at.startsWith('savanna://crash/') && wc.getURL() === base + '/crash' && saved.some((u) => u.endsWith('/crash')));
    wc.emit('unresponsive'); const h = await until(ask); wc.emit('responsive'); await wait(400);
    note('hangOk', !!h && !(await ask()));

    // ---- screen sharing: a tab, and cancelling
    const share = () => wc.executeJavaScript('navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => { const t = s.getVideoTracks()[0]; const r = t.readyState; t.stop(); return r; }, (e) => e.name)', true);
    const shown = () => js("!document.getElementById('sharepop').hidden");
    let sp = share(); await until(shown); await wait(300);
    await shot(w, '54-share');
    const tabsListed = await js("document.querySelectorAll('#sharepop .shareit').length");
    await js("(() => { const b = document.getElementById('sharepop'); b.querySelector('.shareit').click(); b.querySelector('[data-act=go]').click(); })()");
    const s1 = await sp;
    sp = share(); await until(shown); await wait(300);
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    const s2 = await sp;
    note('share', { tabsListed, s1, s2, overlay: w.overlay }); note('shareOk', tabsListed >= 1 && s1 === 'live' && /Error/.test(s2) && !w.overlay);

    // ---- spelling and the settings page
    note('spell', w.ses.getSpellCheckerLanguages()); note('spellOk', ['pl', 'en-US'].every((x) => w.ses.getSpellCheckerLanguages().includes(x)));
    w.addTab('savanna://settings/#perms'); wc = w.active.view.webContents; await loaded(wc); await wait(700);
    await wc.executeJavaScript("document.getElementById('perms').scrollIntoView()");
    await shot(w, '55-settings-perms');
    const listed = await wc.executeJavaScript("document.querySelectorAll('#permcard .prm').length");
    await wc.executeJavaScript("document.querySelector('#permcard .prm button').click()"); await wait(500);
    note('settingsPermsOk', listed >= 1 && api.perms.get(base, 'notifications') === undefined);
  } finally {
    dialog.showMessageBoxSync = sync;
    api.perms.forget(base);
    for (const x of [...w.tabs]) if (x.view.webContents.getURL().startsWith(base)) w.closeTab(x);
    srv.close();
  }
}

module.exports = async (api, ctx) => {
  if (ctx) return checks(api, ctx);
  await require('./alone')(api, checks);
};
