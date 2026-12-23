'use strict';
// Frames inside pages: fingerprinting protection and logins work there, payment/captcha frames stay untouched.
// Part of driver.js; alone: SAVANNA_DRIVER=.../frame_checks.js tests/run-ui.sh dark
const fs = require('fs');
const path = require('path');
const http = require('http');
const { app, nativeTheme } = require('electron');

async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate);
  const form = (h) => `<!doctype html><title>Login</title><body style="margin:0;font:15px sans-serif"><form onsubmit="return false"><input name="email" type="email" autocomplete="username" style="display:block;margin:${h}px 8px 6px;width:260px;height:26px">
    <input name="pw" type="password" autocomplete="current-password" style="display:block;margin:0 8px;width:260px;height:26px"><button>Sign in</button></form></body>`;
  const srv = http.createServer((q, s) => {
    const port = srv.address().port, u = q.url;
    s.setHeader('content-type', 'text/html; charset=utf-8');
    if (u === '/login') return s.end(form(8));
    if (u === '/low') return s.end(form(60));   // a low frame: no room for the list under the fields
    if (u === '/step1') return s.end('<!doctype html><form action="/step2"><input name="identifier" type="email" autocomplete="username" style="width:260px;height:26px"><button>Next</button></form>');
    if (u.startsWith('/step2')) return s.end('<!doctype html><form><input name="Passwd" type="password" autocomplete="current-password"></form>');
    if (u === '/plain') return s.end('<!doctype html><title>Plain</title><p>frame</p>');
    if (u === '/card') return s.end('<!doctype html><form><input name="ccnum" autocomplete="cc-number" style="width:260px"></form>');
    const f = (id, src, h = 170) => `<iframe id="${id}" name="${id}" src="${src}" style="display:block;width:420px;height:${h}px;border:0"></iframe>`;
    const o = `http://localhost:${port}`;
    if (u.startsWith('/logins')) return s.end(`<!doctype html><title>Logins</title><body style="margin:0">${f('same', '/login')}${f('other', o + '/login')}${f('low', o + '/low', 130)}${f('boxed', o + '/login?boxed', 100).replace('<iframe', '<iframe sandbox="allow-scripts allow-forms"')}</body>`);
    if (u === '/steps') return s.end(`<!doctype html><title>Steps</title><body style="margin:0">${f('a', o + '/step1')}${f('b', o + '/plain')}</body>`);
    if (u === '/cards') return s.end(`<!doctype html><title>Cards</title><body style="margin:0">${f('c', o + '/card')}</body>`);
    if (u.startsWith('/login?')) return s.end(form(8));
    // /fp and /checkout: the kinds of frames a script can take clean browser functions from
    s.end(`<!doctype html><title>FP</title><body>${f('same', '/plain', 60)}${f('other', o + '/plain', 60)}<iframe id="srcdoc" name="srcdoc" srcdoc="<p>x</p>"></iframe><iframe id="blank" name="blank"></iframe>
      <script>
        const code = (W) => [W.navigator.hardwareConcurrency, W.navigator.globalPrivacyControl === true, /native code/.test(W.Function.prototype.toString.call(W.HTMLCanvasElement.prototype.toDataURL))];
        const i = document.createElement('iframe'); document.body.appendChild(i);
        window.__sync = code(i.contentWindow);   // read in the same instant the frame is made
        window.__top = code(window);
        window.__blank = () => code(document.getElementById('blank').contentDocument.defaultView);
      </script></body>`);
  });
  await new Promise((r) => srv.listen(0, '0.0.0.0', r));
  const base = `http://127.0.0.1:${srv.address().port}`, other = `http://localhost:${srv.address().port}`;
  const open = async (url) => { w.addTab(url); const wc = w.active.view.webContents; await loaded(wc); await wait(1200); return wc; };
  const frame = (wc, name) => wc.mainFrame.framesInSubtree.find((f) => f.name === name);
  // through the debugger: sendInputEvent only reaches the page's own process, not a frame of another site
  const click = async (wc, x, y) => {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) { await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }); await wait(120); }
  };
  const top = (wc, name) => wc.executeJavaScript(`document.getElementById('${name}').getBoundingClientRect().top`);
  const box = (fr, sel) => fr.executeJavaScript(`(() => { const e = document.querySelector('${sel}'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, ih: innerHeight }; })()`);
  const LIST = 'savanna-autofill';
  const spare = [];
  const add = async (origin, username, password) => { await api.passwords.add({ origin, username, password }); const e = api.passwords.list().find((x) => x.origin === origin && x.username === username); if (e) spare.push(e.id); };
  try {
    // ---- fingerprinting protection
    const code = "[navigator.hardwareConcurrency, navigator.globalPrivacyControl === true, /native code/.test(Function.prototype.toString.call(HTMLCanvasElement.prototype.toDataURL))]";
    const look = async (url) => {
      const wc = await open(url), r = { top: await wc.executeJavaScript('window.__top'), sync: await wc.executeJavaScript('window.__sync') };
      r.blank = await wc.executeJavaScript('window.__blank()');
      for (const n of ['same', 'other', 'srcdoc']) r[n] = await frame(wc, n).executeJavaScript(code);
      r.pay = await frame(wc, 'other').executeJavaScript('typeof PaymentRequest');
      return r;
    };
    const fp = await look(base + '/fp');
    // noise must be there, and be there once: two reads of the same picture differ, and so does the frame's from a clean one
    const draw = "(() => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.fillStyle = '#808080'; x.fillRect(0, 0, 64, 64); return [...x.getImageData(0, 0, 64, 64).data].filter((v, i) => i % 4 === 0 && v !== 128).length; })()";
    const fw = w.active.view.webContents;
    fp.noise = [await fw.executeJavaScript(draw)];
    for (const n of ['same', 'other', 'srcdoc', 'blank']) fp.noise.push(await frame(fw, n).executeJavaScript(draw));
    note('frameFp', fp);
    note('frameFpOk', fp.top[2] === false && ['sync', 'same', 'other', 'srcdoc', 'blank'].every((k) => JSON.stringify(fp[k]) === JSON.stringify(fp.top)) && fp.pay === 'undefined' && fp.noise.every((n) => n > 0));
    // a tab the page opened itself has protected frames as well
    const opener = w.active.view.webContents, before = new Set(w.tabs);
    await opener.executeJavaScript(`window.open('${base}/fp', '_blank'); 0`, true); await wait(2500);
    const child = w.tabs.find((x) => !before.has(x));
    const cr = child ? await frame(child.view.webContents, 'other').executeJavaScript(code) : null;
    note('frameFpOpened', cr); note('frameFpOpenedOk', !!cr && cr[2] === false);
    const pay = await look(base + '/checkout');
    note('framePay', pay);
    note('framePayOk', pay.top[2] === false && ['same', 'other', 'srcdoc', 'blank'].every((k) => pay[k][2] === true));

    // ---- logins
    await add(other, 'frame-user', 'Frame-Pass-1'); await add(base, 'same-user', 'Same-Pass-1');
    const wc = await open(base + '/logins');
    wc.focus();
    const login = async (name, user, pass) => {
      const fr = frame(wc, name), t = await top(wc, name), e = await box(fr, 'input[name=email]');
      const early = !!(await box(fr, LIST));
      await click(wc, e.x + 40, t + e.y + 10); await wait(700);
      const l = await box(fr, LIST);
      if (name === 'other' || name === 'low') await shot(w, '47-frame-' + name);
      if (l) { await click(wc, l.x + 60, t + l.y + 4 + 18 + 14); await wait(600); }
      const v = await fr.executeJavaScript("[document.querySelector('input[name=email]').value, document.querySelector('input[name=pw]').value]");
      return { early, list: l, inside: !!l && l.y >= 0 && l.y + l.h <= l.ih + 1, ok: v[0] === user && v[1] === pass };
    };
    const r = { same: await login('same', 'same-user', 'Same-Pass-1'), other: await login('other', 'frame-user', 'Frame-Pass-1'), low: await login('low', 'frame-user', 'Frame-Pass-1'), boxed: await login('boxed', 'frame-user', 'Frame-Pass-1') };
    note('frameLogin', r);
    // a sandboxed frame has no origin of its own: nothing is offered there
    note('frameLoginOk', ['same', 'other', 'low'].every((k) => r[k].ok && r[k].inside && !r[k].early) && !r.boxed.list && !r.boxed.ok);

    // ---- offer to save: named after the frame's own address, and only after the user did something in the frame
    const tab = w.active, fo = frame(wc, 'other'), fresh = await open(base + '/logins?2'), tab2 = w.active, f2 = frame(fresh, 'other');
    const typed = "document.querySelector('input[name=email]').value = 'new-user'; document.querySelector('input[name=pw]').value = 'New-Pass-9'; document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); 0";
    await f2.executeJavaScript(typed); await wait(700);
    const silent = !tab2.pwPending;
    w.activate(tab); await wait(300);
    await fo.executeJavaScript(typed); await wait(700);
    const p = tab.pwPending && { origin: tab.pwPending.origin, username: tab.pwPending.username };
    note('frameSave', { silent, p }); note('frameSaveOk', silent && !!p && p.origin === other && p.username === 'new-user');
    tab.pwPending = null; w.ui('pwPrompt', null);

    // ---- two-step login: the password follows by itself only in the frame where the account was chosen
    const sw = await open(base + '/steps'); sw.focus();
    const fa = frame(sw, 'a'), e = await box(fa, 'input[name=identifier]'), ta = await top(sw, 'a');
    await click(sw, e.x + 40, ta + e.y + 10); await wait(700);
    const l = await box(fa, LIST);
    if (l) { await click(sw, l.x + 60, ta + l.y + 4 + 18 + 14); await wait(500); }
    const user = await fa.executeJavaScript("document.querySelector('input[name=identifier]').value");
    const pwIn = (n) => frame(sw, n).executeJavaScript("(document.querySelector('input[name=Passwd]') || {}).value");
    await frame(sw, 'b').executeJavaScript("location.href = '/step2'; 0"); await wait(1500);
    const wrong = await pwIn('b');
    await frame(sw, 'a').executeJavaScript("location.href = '/step2'; 0"); await wait(1500);
    const right = await pwIn('a');
    note('frameSteps', { user, wrongEmpty: wrong === '', rightFilled: right === 'Frame-Pass-1' });
    note('frameStepsOk', user === 'frame-user' && wrong === '' && right === 'Frame-Pass-1');

    // ---- payment cards are not offered inside frames
    if (!api.cards.list().length) await api.cards.add({ number: '4111 1111 1111 1111', holder: 'JAN TESTOWY', expMonth: 7, expYear: 2031, nickname: 'Test' });
    const cw = await open(base + '/cards'); cw.focus();
    const c = await box(frame(cw, 'c'), 'input');
    await click(cw, c.x + 40, (await top(cw, 'c')) + c.y + 8); await wait(800);
    const inFrame = await box(frame(cw, 'c'), LIST);
    const own = await open(other + '/card'); own.focus();
    await click(own, c.x + 40, c.y + 8); await wait(800);
    const onPage = !!(await own.executeJavaScript(`!!document.querySelector('${LIST}')`));
    note('frameCards', { inFrame, onPage }); note('frameCardsOk', !inFrame && onPage);
  } finally {
    for (const id of spare) { try { await api.passwords.remove(id); } catch {} }
    for (const x of [...w.tabs]) if (x.view.webContents.getURL().startsWith(base) || x.view.webContents.getURL().startsWith(other)) w.closeTab(x);
    srv.close();
  }
}

module.exports = async (api, ctx) => {
  if (ctx) return checks(api, ctx);
  const OUT = process.env.SAVANNA_TEST_OUT, log = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };
  const loaded = async (wc) => { for (let i = 0; i < 80 && wc.isLoading(); i++) await wait(150); await wait(400); };
  const shot = async (w, name) => { await wait(300); fs.writeFileSync(path.join(OUT, `${name}-tab.png`), (await w.active.view.webContents.capturePage()).toPNG()); };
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
