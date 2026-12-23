'use strict';
// 0.8.0: own search engines, clearing chosen data, default browser, task manager, profiles, sites as apps.
const http = require('http'), fs = require('fs'), path = require('path');
const { nativeImage } = require('electron');

async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate);
  const js = (code) => w.chrome.webContents.executeJavaScript(code);
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(100); return v; };
  const red = nativeImage.createFromBitmap(Buffer.alloc(192 * 192 * 4, Buffer.from([0, 0, 255, 255])), { width: 192, height: 192 }).toPNG();
  const srv = http.createServer((q, s) => {
    if (q.url === '/ikona.png') { s.setHeader('content-type', 'image/png'); return s.end(red); }
    if (q.url === '/m.json') { s.setHeader('content-type', 'application/json'); return s.end(JSON.stringify({ short_name: 'Kalendarz', icons: [{ src: '/ikona.png', sizes: '192x192' }] })); }
    s.setHeader('content-type', 'text/html; charset=utf-8'); s.setHeader('set-cookie', 'sesja=1; Max-Age=9999');
    s.end('<!doctype html><title>Kalendarz | Test</title><link rel="manifest" href="/m.json"><h1>x</h1><script>localStorage.setItem("k", "v")</script>');
  });
  await new Promise((r) => srv.listen(0, '0.0.0.0', r));
  const P = srv.address().port, A = `http://127.0.0.1:${P}/`, B = `http://localhost:${P}/`;
  // a stand-in for xdg-settings: the real one would change the desktop
  const xdg = path.join(process.env.SAVANNA_TEST_OUT, 'xdg.sh'), st = path.join(process.env.SAVANNA_TEST_OUT, 'xdg.txt');
  fs.writeFileSync(st, 'inna.desktop'); fs.writeFileSync(xdg, `#!/bin/sh\n[ "$1" = get ] && cat "${st}" || printf %s "$3" > "${st}"\n`, { mode: 0o755 }); process.env.SAVANNA_TEST_XDG = xdg;
  const cookies = async () => (await w.ses.cookies.get({})).filter((c) => c.name === 'sesja').map((c) => c.domain).sort().join();
  try {
    const s = w.addTab('savanna://settings/'); await loaded(s.view.webContents); const pg = (c) => s.view.webContents.executeJavaScript(c);
    await until(() => pg("!!document.querySelector('#prcard .addrow')"));
    // ---- default browser
    const d1 = await pg("document.querySelector('#dfrow button') !== null"); await pg("document.querySelector('#dfrow button').click()");
    const d2 = await until(() => pg("document.querySelector('#dfrow button') === null")); note('defaultOk', d1 && d2 && fs.readFileSync(st, 'utf8') === 'linux-savanna-browser.desktop');
    // ---- own search engine with a shortcut
    await pg("(() => { const i = document.querySelectorAll('#secard .addrow input'); i[0].value = 'Test'; i[1].value = 'https://bez-znacznika.example/'; i[2].value = 'tt'; document.querySelector('#secard .addrow button').click(); })()");
    const bad = await pg("document.querySelector('#secard .rowmsg').textContent");
    await pg("(() => { const i = document.querySelectorAll('#secard .addrow input'); i[1].value = 'https://szukaj.example/?q=%s'; document.querySelector('#secard .addrow button').click(); })()");
    await until(() => api.settings.searchCustom.length === 1);
    await until(() => pg("[...document.querySelectorAll('#general select')].some((x) => [...x.options].some((o) => o.textContent === 'Test'))"));
    const sug = await js("ui.invoke('suggest', 'tt koty').then((r) => r.items[0])").catch(() => null);
    note('engine', { bad, sug, go: api.resolveInput('tt koty dwa') }); note('engineOk', !!bad && !!sug && /Test: koty/.test(sug.title) && api.resolveInput('tt koty dwa') === 'https://szukaj.example/?q=koty%20dwa' && /duckduckgo/.test(api.resolveInput('koty tt')));
    await pg("document.getElementById('engines').scrollIntoView()"); await shot(w, '80-settings');

    // ---- clearing: with a range only the sites of that time are signed out; permissions stay unless chosen
    for (const u of [A, B]) { const x = w.addTab(u); await loaded(x.view.webContents); w.closeTab(x); }
    api.history.set(B, { t: 'B', v: 1, l: Date.now() - 3 * 86400e3 }); api.perms.set('https://zgoda.example', 'camera', true);
    const c0 = await cookies(); w.activate(s);
    await pg("(() => { document.getElementById('clearing').scrollIntoView(); document.getElementById('clrange').value = '3600'; document.getElementById('clear').click(); })()");
    await until(() => pg("document.getElementById('clearmsg').textContent !== ''")); const c1 = await cookies(), h1 = [api.history.has(A), api.history.has(B)], p1 = api.perms.get('https://zgoda.example', 'camera');
    await shot(w, '81-clear');
    await pg("(() => { document.getElementById('clrange').value = '0'; document.querySelector('[data-what=perms]').checked = true; document.getElementById('clear').click(); })()"); await until(async () => !(await cookies())); await wait(300);
    note('clear', { c0, c1, h1, p1, c2: await cookies(), left: api.history.size, p2: api.perms.get('https://zgoda.example', 'camera') });
    note('clearOk', c0 === '127.0.0.1,localhost' && c1 === 'localhost' && !h1[0] && h1[1] && p1 === true && !(await cookies()) && api.history.size === 0 && api.perms.get('https://zgoda.example', 'camera') === undefined);

    // ---- task manager
    const x = w.addTab(A); await loaded(x.view.webContents); const tk = w.addTab('savanna://tasks/'); await loaded(tk.view.webContents); const tj = (c) => tk.view.webContents.executeJavaScript(c);
    await until(() => tj("document.querySelectorAll('tbody tr').length > 2")); await wait(2300);
    const rows = await tj("[...document.querySelectorAll('tbody tr')].map((r) => [r.dataset.kind, r.children[0].innerText.slice(0, 40), parseInt(r.children[1].innerText.replace(/\\D/g, ''))])");
    await shot(w, '82-tasks');
    await tj("[...document.querySelectorAll('tbody tr')].find((r) => /Kalendarz/.test(r.innerText)).querySelector('.act .btn').click()"); const slept = await until(() => !!x.sleep);
    note('tasks', { rows, slept }); note('tasksOk', rows.some((r) => r[0] === 'main' && r[2] > 20) && rows.some((r) => /Kalendarz/.test(r[1]) && r[2] > 5) && slept);
    w.closeTab(tk);

    // ---- profiles: made here, opened as a separate Savanna, removed to the trash
    w.activate(s); await pg("(() => { const i = document.querySelector('#prcard .addrow input'); i.value = 'Praca'; document.querySelector('#prcard .addrow button').click(); })()");
    const pr = await until(() => api.instances.profiles(api.INST.root)[0]); await until(() => pg("/Praca/.test(document.getElementById('prcard').innerText)")); await pg("document.getElementById('profiles').scrollIntoView()"); await shot(w, '83-profiles');
    const started = api.launched.slice(); const dir = api.instances.dirOf(api.INST.root, 'profile', pr.id);
    await pg('window.confirm = () => true; 0'); fs.symlinkSync(`h-${process.pid}`, path.join(dir, 'SingletonLock')); await pg("document.querySelector('#prcard .btn.danger').click()"); await wait(500);
    const kept = fs.existsSync(dir), why = await pg("document.querySelector('#prcard .rowmsg').textContent"); fs.unlinkSync(path.join(dir, 'SingletonLock'));
    await pg("document.querySelector('#prcard .btn.danger').click()"); await until(() => !fs.existsSync(dir));
    note('profiles', { pr, started, kept, why }); note('profilesOk', !!pr && started.some((a) => a[0] === `--savanna-profile=${pr.id}`) && kept && !!why && !fs.existsSync(dir) && fs.existsSync(dir + '.trash') && !api.instances.profiles(api.INST.root).length);

    // ---- a site as an app: name and icon from its manifest, a .desktop file, started as an app
    w.activate(x); await loaded(x.view.webContents); await api.installSite(w, x); await wait(500); await shot(w, '84-app-name');
    const def = await js("document.getElementById('namepop').hidden ? null : document.getElementById('nameinput').value");
    await js("document.getElementById('nameok').click()"); await until(() => api.instances.apps(api.INST.root).length === 1, 3000);
    const ap = api.instances.apps(api.INST.root)[0], f = ap && path.join(process.env.XDG_DATA_HOME, 'applications', api.instances.desktopId(ap.id) + '.desktop'), txt = f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    const icon = /^Icon=(.*)$/m.exec(txt), im = icon && nativeImage.createFromPath(icon[1]);
    note('siteApp', { def, ap, txt, icon: im && im.getSize(), launched: api.launched.slice(-1) });
    note('siteAppOk', def === 'Kalendarz' && !!ap && ap.url === A && /--savanna-app=/.test(txt) && !!im && im.getSize().width === 256 && api.launched.slice(-1)[0][0] === `--savanna-app=${ap.id}`);
  } finally { srv.close(); }
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
