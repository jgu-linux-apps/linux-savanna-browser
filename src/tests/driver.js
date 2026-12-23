'use strict';
// UI smoke test, loaded by main.js when SAVANNA_TEST_DRIVER is set. Writes screenshots + results to SAVANNA_TEST_OUT.
const fs = require('fs');
const path = require('path');
const { app, nativeTheme } = require('electron');
const OUT = process.env.SAVANNA_TEST_OUT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };

async function shot(w, name) {
  await wait(700);
  const chrome = await w.chrome.webContents.capturePage();
  const tab = w.active ? await Promise.race([w.active.view.webContents.capturePage(), wait(3000)]) : null;   // a tab that has not drawn yet never answers
  fs.writeFileSync(path.join(OUT, name + '-chrome.png'), chrome.toPNG());
  if (tab) fs.writeFileSync(path.join(OUT, name + '-tab.png'), tab.toPNG());
}
async function loaded(wc, ms = 15000) {
  const t0 = Date.now();
  while (wc.isLoading() && Date.now() - t0 < ms) await wait(150);
  await wait(400);
}

module.exports = async (api) => {
  const mainErrors = [];   // uncaught main-process errors would otherwise pop up an error dialog
  process.on('uncaughtException', (e) => { mainErrors.push(String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); note('mainError', mainErrors[mainErrors.length - 1]); });
  app.on('render-process-gone', (_e, wc, d) => note('renderGone', [wc.getURL(), d.reason, d.exitCode]));
  app.on('child-process-gone', (_e, d) => note('childGone', [d.type, d.reason, d.exitCode]));
  try {
    if (process.env.DBUS_SESSION_BUS_ADDRESS && /\/run\/user\/\d+\/bus/.test(process.env.DBUS_SESSION_BUS_ADDRESS)) throw new Error('refusing to run on the real session bus');
    nativeTheme.themeSource = process.env.SAVANNA_THEME || 'light';
    await wait(2500);
    const w = [...api.wins][0];
    note('tabs', w.tabs.length);
    note('drm', api.drm());
    // bookmarks: add a few and import the Safari fixture through the same path the page uses
    api.bookmarks.add({ parentId: 'bar', title: 'Wikipedia', url: 'https://pl.wikipedia.org/' });
    api.bookmarks.add({ parentId: 'bar', title: 'GitHub', url: 'https://github.com/' });
    const imp = require('../importers');
    const tree = imp.read({ kind: 'html', path: path.join(__dirname, 'fixtures', 'safari-export.html') });
    note('importSafari', api.bookmarks.importTree({ label: { folder: 'Safari (test)', bar: 'Safari bar' }, items: tree.items, barItems: tree.barItems }));
    await loaded(w.active.view.webContents);
    await shot(w, '01-newtab');
    w.addTab('savanna://bookmarks/');
    await loaded(w.active.view.webContents);
    await shot(w, '02-bookmarks');
    w.addTab('savanna://settings/');
    await loaded(w.active.view.webContents);
    await shot(w, '03-settings');
    w.addTab('https://example.com/?utm_source=test&fbclid=abc&id=7');
    await loaded(w.active.view.webContents);
    note('strippedUrl', w.active.view.webContents.getURL());
    const ex = w.active.view.webContents;
    for (let i = 0; i < 40 && !api.shield.info(ex.id, ex.getURL()).available; i++) await wait(500);
    await ex.executeJavaScript(`(() => {
      for (const src of ['https://www.googletagmanager.com/gtag/js?id=G-TEST', 'https://www.google-analytics.com/analytics.js',
                         'https://securepubads.g.doubleclick.net/tag/js/gpt.js']) {
        const s = document.createElement('script'); s.src = src; document.head.appendChild(s);
      }
      const im = new Image(); im.src = 'https://ad.doubleclick.net/ddm/ad/test'; document.body.appendChild(im);
    })()`);
    await wait(2500);
    const si = api.shield.info(ex.id, ex.getURL());
    note('shield', { available: si.available, error: si.error, count: si.count, hosts: si.hosts.map((h) => h[0]) });
    const leaked = await ex.executeJavaScript('typeof window.ga + "/" + typeof window.googletag');
    note('trackerGlobals', leaked);
    w.pushState();
    await wait(300);
    await w.chrome.webContents.executeJavaScript("document.getElementById('shieldbtn').click()");
    await wait(900);
    fs.writeFileSync(path.join(OUT, '07-shieldpop-chrome.png'), (await w.chrome.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(OUT, '07-shieldpop-tab.png'), (await ex.capturePage()).toPNG());
    await w.chrome.webContents.executeJavaScript("document.getElementById('backdrop').dispatchEvent(new MouseEvent('mousedown'))");
    await wait(300);
    await shot(w, '04-example');
    w.addTab('http://neverssl.com/');
    await loaded(w.active.view.webContents, 20000);
    note('httpUpgrade', w.active.view.webContents.getURL());
    await shot(w, '05-https-only');
    const gpc = await w.tabs[3].view.webContents.executeJavaScript('[navigator.globalPrivacyControl, navigator.hardwareConcurrency, document.createElement("canvas").toDataURL().length]');
    note('pagePatches', gpc);
    const eme = await w.tabs[3].view.webContents.executeJavaScript(`navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{
      initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]).then(a => a.keySystem, e => 'ERR ' + e.name)`);
    note('widevineEME', eme);
    // close a background tab with a real mouse click on its × button
    const before = w.tabs.length;
    const r = await w.chrome.webContents.executeJavaScript(`(() => { const b = document.querySelectorAll('.tab .x')[1].getBoundingClientRect();
      return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
      w.chrome.webContents.sendInputEvent({ type, x: r[0], y: r[1], button: 'left', clickCount: 1 });
      await wait(120);
    }
    await wait(600);
    note('closeByClick', [before, w.tabs.length]);
    // and the active tab
    // compact tabs: the active tab is the address pill; its × appears while the pointer is over the pill
    const pc = await w.chrome.webContents.executeJavaScript(`(() => { const b = document.getElementById('pill').getBoundingClientRect(); return [Math.round(b.left + 60), Math.round(b.top + b.height / 2)]; })()`);
    w.chrome.webContents.sendInputEvent({ type: 'mouseMove', x: pc[0], y: pc[1] }); await wait(300);
    const r2 = await w.chrome.webContents.executeJavaScript(`(() => { const b = document.getElementById('pillclose').getBoundingClientRect();
      return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
      w.chrome.webContents.sendInputEvent({ type, x: r2[0], y: r2[1], button: 'left', clickCount: 1 });
      await wait(120);
    }
    await wait(600);
    note('closeActiveByClick', [before - 1, w.tabs.length]);
    // Aurora menus: main menu and a page context menu
    await w.chrome.webContents.executeJavaScript("document.getElementById('menu').click()");
    await wait(800);
    fs.writeFileSync(path.join(OUT, '08-menu-chrome.png'), (await w.chrome.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(OUT, '08-menu-tab.png'), (await w.active.view.webContents.capturePage()).toPNG());
    note('mainMenuRows', await w.chrome.webContents.executeJavaScript("document.querySelectorAll('.menu .mi').length"));
    // passing over "Bookmarks" must not open its submenu; resting on it must, beside the menu
    const cw = w.chrome.webContents;
    const bmRow = await cw.executeJavaScript("(() => { const r = [...document.querySelectorAll('.menu .mi.sub')][0].getBoundingClientRect(); return [r.left + 40, r.top + r.height / 2, r.height]; })()");
    cw.sendInputEvent({ type: 'mouseMove', x: Math.round(bmRow[0]), y: Math.round(bmRow[1]) }); await wait(80);
    cw.sendInputEvent({ type: 'mouseMove', x: Math.round(bmRow[0]), y: Math.round(bmRow[1] + bmRow[2] * 2) }); await wait(400);
    const passed = await cw.executeJavaScript("document.querySelectorAll('.menu').length");
    cw.sendInputEvent({ type: 'mouseMove', x: Math.round(bmRow[0]), y: Math.round(bmRow[1]) }); await wait(500);
    const rested = await cw.executeJavaScript(`(() => { const ms = [...document.querySelectorAll('.menu')]; if (ms.length < 2) return [ms.length]; const a = ms[0].getBoundingClientRect(), b = ms[1].getBoundingClientRect();
      return [ms.length, b.right <= a.left + 3 || b.left >= a.right - 3, ms[1].querySelectorAll('.mi').length]; })()`);
    note('submenuHover', { menusAfterPassing: passed, afterResting: rested });
    fs.writeFileSync(path.join(OUT, '08b-submenu-chrome.png'), (await cw.capturePage()).toPNG());
    await w.chrome.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await wait(400);
    note('menuClosed', await w.chrome.webContents.executeJavaScript("document.querySelectorAll('.menu').length === 0"));
    w.activate(w.tabs.find((x) => x.view.webContents.getURL().includes('example.com')) || w.active);
    await wait(500);
    const pv = w.active.view.webContents;
    for (const type of ['mouseDown', 'mouseUp']) { pv.sendInputEvent({ type, x: 300, y: 300, button: 'right', clickCount: 1 }); await wait(150); }
    await wait(800);
    fs.writeFileSync(path.join(OUT, '09-ctx-chrome.png'), (await w.chrome.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(OUT, '09-ctx-tab.png'), (await pv.capturePage()).toPNG());
    note('ctxMenuRows', await w.chrome.webContents.executeJavaScript("document.querySelectorAll('.menu .mi').length"));
    // pick "Reload" via keyboard-free click on the row
    const picked = await w.chrome.webContents.executeJavaScript(`(() => { const r = [...document.querySelectorAll('.menu .mi')].find((x) => /Odśwież|Reload/.test(x.textContent));
      if (!r) return false; r.dispatchEvent(new MouseEvent('mouseup', { button: 0 })); return true; })()`);
    await wait(600);
    note('ctxPick', [picked, await w.chrome.webContents.executeJavaScript("document.querySelectorAll('.menu').length")]);
    // updates: fake packages in a private folder (never installed by the test)
    const { execFileSync } = require('child_process');
    const upd = path.join(OUT, 'updates'); fs.mkdirSync(upd, { recursive: true });
    const fake = (pkgName, ver, file) => {
      const d = path.join(OUT, 'fake-' + ver); fs.mkdirSync(path.join(d, 'DEBIAN'), { recursive: true });
      fs.writeFileSync(path.join(d, 'DEBIAN', 'control'), `Package: ${pkgName}\nVersion: ${ver}\nArchitecture: amd64\nMaintainer: JGu <x@example.invalid>\nDescription: test\n`);
      execFileSync('dpkg-deb', ['--root-owner-group', '--build', d, path.join(upd, file)]);
    };
    fake('linux-savanna-browser', '9.9.9', 'linux-savanna-browser_9.9.9_amd64.deb');
    fake('something-else', '9.9.10', 'linux-savanna-browser_9.9.10_amd64.deb');   // wrong package inside: must be skipped
    process.env.SAVANNA_UPDATE_DIR = upd;
    const u = await api.checkUpdates();
    note('updateCheck', { latest: u.latest && u.latest.version, source: u.latest && u.latest.source, error: u.error });
    w.addTab('savanna://settings/#updates');
    await loaded(w.active.view.webContents);
    await wait(800);
    await shot(w, '10-updates');
    const trim = () => { for (const x of [...w.tabs]) if (x !== w.active) w.closeTab(x); };
    trim();
    // dark mode for pages: a white page and a natively dark page from a local server
    const http = require('http');
    const pages = {
      '/light': '<!doctype html><title>Light</title><body style="background:#fff;color:#111;font:20px sans-serif"><h1>Zaloguj się</h1><form><input name=email placeholder=Email><input type=password name=pw placeholder="Hasło"><button>Zaloguj</button></form></body>',
      // forum-style login: the form sits in a dropdown panel that closes on any mousedown outside it
      '/panel': `<!doctype html><title>Panel</title><body style="background:#222;color:#ddd;font:14px sans-serif">
        <div id="panel" style="position:absolute;right:20px;top:40px;width:320px;padding:16px;background:#111;transform:translateZ(0)">
        <form><input type="text" name="username" placeholder="User Name" style="width:280px"><br>
        <input type="password" name="password" style="width:280px"><br><button type="button">Log in</button></form></div>
        <script>document.addEventListener('mousedown', (e) => { if (!document.getElementById('panel').contains(e.target)) document.getElementById('panel').style.display = 'none'; });</script></body>`,
      // Google-style two-step login: e-mail first (field focused by the page, hidden password helper), password on the next page
      '/step1': '<!doctype html><title>Step 1</title><form action="/step2"><input type="email" name="identifier" autofocus><input type="password" name="hiddenPassword" aria-hidden="true" tabindex="-1" style="position:absolute;left:-9999px"><button>Dalej</button></form>',
      '/step2': '<!doctype html><title>Step 2</title><form><input type="password" name="Passwd"><button type="button">Dalej</button></form>',
      '/pay': '<!doctype html><title>Pay</title><form><input autocomplete="cc-name" name="holder"><input autocomplete="cc-number" name="ccnum" inputmode="numeric"><input autocomplete="cc-exp" name="exp" maxlength="5"><input autocomplete="cc-csc" name="cvc"><button type="button">Zapłać</button></form>',
      '/media': '<!doctype html><title>Media</title><audio id=a muted loop autoplay src="data:audio/wav;base64,UklGRqQ+AABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YYA+AACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA"></audio><script>window.__r="pending";document.getElementById("a").play().then(()=>{window.__r="played"},(e)=>{window.__r="err:"+e.name})</script>',
      '/koszyk': '<!doctype html><title>Koszyk</title><body style="background:#fff;color:#111;font:20px sans-serif"><h1>Do zapłaty: 99,00 zł</h1></body>',
      '/dark': '<!doctype html><title>Dark</title><meta name="color-scheme" content="dark light"><body style="background:#202124;color:#eee"><h1>Native dark</h1></body>',
    };
    const srv = http.createServer((q, s) => {
      if (q.url.startsWith('/dl/') && api.testZip) {   // like downloading the export from icloud.com
        s.setHeader('content-type', 'application/zip');
        s.setHeader('content-disposition', 'attachment; filename="Safari Export 2026-11-25.zip"');
        return s.end(fs.readFileSync(api.testZip));
      }
      if (q.url.startsWith('/slow/')) {   // a slow download: 8 chunks over ~2.4 s; /slow/nosize sends no length
        const chunk = Buffer.alloc(64 * 1024, 0x61), n = 8;
        s.setHeader('content-type', 'application/octet-stream');
        s.setHeader('content-disposition', 'attachment; filename="slow-' + (q.url.includes('nosize') ? 'nosize' : 'sized') + '.bin"');
        if (!q.url.includes('nosize')) s.setHeader('content-length', String(chunk.length * n));
        let i = 0; const t = setInterval(() => { s.write(chunk); if (++i === n) { clearInterval(t); s.end(); } }, 300);
        return;
      }
      s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(pages[q.url.split('?')[0]] || 'x');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    api.testServer = srv;
    const base = `http://127.0.0.1:${srv.address().port}`;
    api.testBase = base;
    const bgOf = (wc) => wc.executeJavaScript('getComputedStyle(document.body).backgroundColor');
    w.addTab(base + '/light'); await loaded(w.active.view.webContents); await wait(1500);
    const lightTab = w.active.view.webContents;
    note('darkOnWhitePage', await bgOf(lightTab));
    await shot(w, '11-dark-light-page');
    w.addTab(base + '/dark'); await loaded(w.active.view.webContents); await wait(1800);
    note('nativeDarkPage', [await bgOf(w.active.view.webContents), await w.active.view.webContents.executeJavaScript("document.querySelectorAll('style.darkreader').length")]);
    w.activate(w.tabs.find((x) => x.view.webContents === lightTab));
    api.toggleDark(w); await wait(1200);
    note('afterSiteToggleOff', await bgOf(lightTab));
    api.toggleDark(w); await wait(1200);
    note('afterSiteToggleOn', await bgOf(lightTab));

    trim();
    // passwords: import from a fake Brave profile (isolated HOME), autofill with a real click, offer to save
    const crypto = require('crypto');
    const pwi = require('../pwimport');
    const bdir = path.join(process.env.HOME, '.config/BraveSoftware/Brave-Browser/Default');
    fs.mkdirSync(bdir, { recursive: true });
    const encv11 = (t) => {
      const c = crypto.createCipheriv('aes-128-cbc', pwi.deriveKey(process.env.SAVANNA_TEST_KEYRING_PW), Buffer.alloc(16, ' '));
      return Buffer.concat([Buffer.from('v11'), c.update(t, 'utf8'), c.final()]);
    };
    const { DatabaseSync } = require('node:sqlite');
    const ldb = new DatabaseSync(path.join(bdir, 'Login Data'));
    ldb.exec('CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, signon_realm TEXT, date_created INTEGER, blacklisted_by_user INTEGER)');
    ldb.prepare('INSERT INTO logins VALUES (?,?,?,?,?,?)').run(base + '/light', 'anna@example.com', encv11('Test-Haslo-1'), base + '/', 13350000000000000n, 0);
    ldb.prepare('INSERT INTO logins VALUES (?,?,?,?,?,?)').run('https://other.example/', 'x', encv11('y'), 'https://other.example/', 0, 0);
    ldb.close();
    w.addTab('savanna://passwords/'); await loaded(w.active.view.webContents); await wait(800);
    const pg = w.active.view.webContents;
    note('pwImport', await pg.executeJavaScript("savanna.call('pwimport:sources').then((s) => savanna.call('pwimport:run', 0).then((r) => [s.length, s[0].count, r]))"));
    await wait(600);
    await shot(w, '12-passwords');
    w.addTab(base + '/light'); await loaded(w.active.view.webContents); await wait(800);
    const lp = w.active.view.webContents;
    const rect = await lp.executeJavaScript("(() => { const i = document.querySelector('input[name=email]'); i.focus(); const r = i.getBoundingClientRect(); return [r.left, r.bottom]; })()");
    await wait(700);
    await shot(w, '13-autofill-list');
    const click = async (wc, x, y) => {
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }); await wait(120); }
    };
    note('listOpen', await lp.executeJavaScript("!!document.querySelector('savanna-autofill')"));
    await click(lp, rect[0] + 60, rect[1] + 38);
    await wait(300);
    await shot(w, '13b-autofill-glow');
    note('autofilled', await lp.executeJavaScript("[document.querySelector('input[name=email]').value, document.querySelector('input[name=pw]').value]"));
    // the page moves focus to the password field after filling: the list must not come back
    await lp.executeJavaScript("document.querySelector('input[name=pw]').focus()");
    await wait(700);
    note('listAfterFill', await lp.executeJavaScript("!!document.querySelector('savanna-autofill')"));
    // Google sign-in page: Firefox identity there (only reads the page, nothing is typed)
    w.addTab('https://accounts.google.com/'); await loaded(w.active.view.webContents, 20000); await wait(800);
    const g = w.active.view.webContents;
    note('googleSignInUa', await g.executeJavaScript("[navigator.userAgent.includes('Electron/'), typeof navigator.userAgentData, (navigator.userAgentData && navigator.userAgentData.brands.map((b) => b.brand).join('|')) || '', navigator.globalPrivacyControl === true, location.hostname]").catch((e) => String(e)));
    g.loadURL('https://example.com/'); await loaded(g); await wait(500);
    note('uaElsewhere', await g.executeJavaScript("[navigator.userAgent.includes('Chrome/'), navigator.userAgent.includes('Electron')]"));
    w.closeTab(w.active);
    // media: a never-shown background tab waits; a foreground tab plays at once
    const fg = w.addTab(base + '/media'); await loaded(fg.view.webContents); await wait(1200);
    const fgPlaying = await fg.view.webContents.executeJavaScript("window.__r");
    const bg = w.addTab(base + '/media', { background: true }); await loaded(bg.view.webContents); await wait(1500);
    const bgBefore = await bg.view.webContents.executeJavaScript("window.__r");
    w.activate(bg); await wait(1200);
    const bgAfter = await bg.view.webContents.executeJavaScript("window.__r");
    note('mediaDeferral', { foregroundPlays: fgPlaying, backgroundBeforeShown: bgBefore, backgroundAfterShown: bgAfter });
    w.closeTab(bg); w.closeTab(fg);
    // payment card (official test number 4111 1111 1111 1111): list on the number field, fill without CVV
    await api.cards.add({ number: '4111 1111 1111 1111', holder: 'JAN TESTOWY', expMonth: 7, expYear: 2031, nickname: 'Test' });
    w.addTab(base + '/pay'); await loaded(w.active.view.webContents); await wait(900);
    const pay = w.active.view.webContents;
    const pr2 = await pay.executeJavaScript("(() => { const i = document.querySelector('input[name=ccnum]'); i.focus(); const r = i.getBoundingClientRect(); return [r.left, r.bottom]; })()");
    await wait(700);
    note('cardList', await pay.executeJavaScript("!!document.querySelector('savanna-autofill')"));
    await shot(w, '19-card-list');
    await click(pay, pr2[0] + 60, pr2[1] + 34);
    await wait(900);
    note('cardFilled', await pay.executeJavaScript("['holder','ccnum','exp','cvc'].map((n) => document.querySelector('input[name=' + n + ']').value).concat(document.activeElement.name)"));
    const cardsFile = fs.readFileSync(path.join(process.env.SAVANNA_PROFILE, 'cards.json'), 'utf8');
    note('cardFileClean', [!cardsFile.includes('4111111111111111'), cardsFile.includes('"last4":"1111"')]);
    w.closeTab(w.active);
    // two-step login: list on the pre-focused e-mail field, the password is filled on the next page
    w.addTab(base + '/step1'); await loaded(w.active.view.webContents); await wait(1200);
    const s1 = w.active.view.webContents;
    note('step1List', await s1.executeJavaScript("!!document.querySelector('savanna-autofill')"));
    const s1r = await s1.executeJavaScript("(() => { const r = document.querySelector('input[name=identifier]').getBoundingClientRect(); return [r.left, r.bottom]; })()");
    await click(s1, s1r[0] + 60, s1r[1] + 38);
    await wait(500);
    const chosenUser = await s1.executeJavaScript("document.querySelector('input[name=identifier]').value");
    const btn = await s1.executeJavaScript("(() => { const r = document.querySelector('button').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()");
    await click(s1, btn[0], btn[1]);
    await loaded(s1); await wait(1500);
    const chosenEntry = api.passwords.list().find((x) => x.username === chosenUser);
    const expected = chosenEntry ? await api.passwords.reveal(chosenEntry.id) : null;
    note('step2Filled', [chosenUser, s1.getURL().includes('/step2'), (await s1.executeJavaScript("document.querySelector('input[name=Passwd]').value")) === expected && !!expected]);
    w.closeTab(w.active);
    // the same login inside a dropdown panel that closes on outside clicks
    api.passwords.add({ origin: base, username: 'forum-user', password: 'Forum-Pass-3' });
    w.addTab(base + '/panel'); await loaded(w.active.view.webContents); await wait(800);
    const pp = w.active.view.webContents;
    const pr = await pp.executeJavaScript("(() => { const i = document.querySelector('input[name=username]'); i.focus(); const r = i.getBoundingClientRect(); return [r.left, r.bottom]; })()");
    await wait(700);
    await shot(w, '15-panel-list');
    const rowPos = await pp.executeJavaScript("(() => { const h = document.querySelector('savanna-autofill'); if (!h) return null; const r = h.getBoundingClientRect(); return [r.left, r.top, r.height]; })()");
    note('panelListBox', rowPos);
    // rows: header ~18px, then 28px rows; pick the row of forum-user (sorted: same origin, most recently used first)
    await click(pp, pr[0] + 60, rowPos ? rowPos[1] + 4 + 18 + 14 : pr[1] + 38);
    await wait(700);
    note('panelFilled', await pp.executeJavaScript("[document.getElementById('panel').style.display, document.querySelector('input[name=username]').value, document.querySelector('input[name=password]').value.length]"));
    w.activate(w.tabs.find((x) => x.view.webContents === lp));
    await wait(300);
    // iPhone: Safari Export ZIP (fake) -> bookmarks, passwords, history
    const zipPath = path.join(OUT, 'Safari Export 2026-11-23.zip');
    require('child_process').execFileSync('python3', ['-c', `
import zipfile, json, sys
z = zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED)
z.writestr('Safari Export/Bookmarks.html', '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 id="BookmarksBar">Favorites</H3><DL><p><DT><A HREF="https://iphone-fav.example/">iPhone Fav</A></DL><p><DT><H3>Z iPhone</H3><DL><p><DT><A HREF="https://iphone-other.example/">Other</A></DL><p></DL>')
z.writestr('Safari Export/Passwords.csv', 'Title,URL,Username,Password,Notes,OTPAuth\\nx,https://iphone-login.example,ola@icloud.example,Ip-Haslo-9,,\\n')
z.writestr('Safari Export/History.json', json.dumps({"history": [{"url": "https://iphone-history.example/", "title": "H", "time_usec": 1763900000000000, "visit_count": 2}]}))
z.writestr('Safari Export/PaymentCards.json', '{"payment_cards": []}')
z.close()`, zipPath]);
    process.env.SAVANNA_TEST_IPHONE_ZIP = zipPath;
    api.testZip = zipPath;
    // already in Downloads -> listed on the page
    fs.mkdirSync(app.getPath('downloads'), { recursive: true });
    fs.copyFileSync(zipPath, path.join(app.getPath('downloads'), 'Safari Export 2026-11-24.zip'));
    w.addTab('savanna://iphone/'); await loaded(w.active.view.webContents); await wait(600);
    const ip = w.active.view.webContents;
    await ip.executeJavaScript("document.getElementById('choose').click()"); await wait(800);
    note('localExports', await ip.executeJavaScript("[!document.getElementById('local').hidden, document.getElementById('localList').textContent]"));
    // a fresh download of a Safari export opens the import right away
    const tabsBefore = w.tabs.length;
    ip.downloadURL(base + '/dl/export');
    await wait(2500);
    const opened = w.tabs.length > tabsBefore ? w.active.view.webContents : null;
    note('downloadOffer', opened ? [opened.getURL().replace(/\?.*/, ''), await opened.executeJavaScript("!document.getElementById('found').hidden && document.getElementById('foundTitle').textContent")] : 'no tab');
    if (opened) { w.closeTab(w.active); w.activate(w.tabs.find((x) => x.view.webContents === ip)); await wait(300); }
    note('iphoneFound', await ip.executeJavaScript("[document.getElementById('l-bm').textContent, document.getElementById('l-pw').textContent, document.getElementById('l-hi').textContent]"));
    await ip.executeJavaScript("document.getElementById('import').click()"); await wait(1000);
    note('iphoneResult', await ip.executeJavaScript("document.getElementById('resText').textContent"));
    note('iphoneVault', api.passwords.list().filter((x) => x.source === 'iPhone').map((x) => [x.origin, x.username]));
    process.env.SAVANNA_TEST_EXPORT_ZIP = path.join(OUT, 'Savanna Export test.zip');
    await ip.executeJavaScript("document.getElementById('e-pw').checked = true; document.getElementById('export').click()"); await wait(1000);
    const back = require('../safariExport').read(process.env.SAVANNA_TEST_EXPORT_ZIP);
    note('iphoneExportRoundtrip', [require('../safariExport').count(back), back.passwords.some((p) => p.username === 'ola@icloud.example' && p.password === 'Ip-Haslo-9')]);
    await shot(w, '16-iphone');
    // iCloud Drive (mock): log in with 2FA, find the export, import it and move it to Recently Deleted
    const mockDl = path.join(process.env.SAVANNA_ICLOUD_MOCK, 'Downloads');
    fs.mkdirSync(mockDl, { recursive: true });
    fs.copyFileSync(zipPath, path.join(mockDl, 'Safari Export 2026-11-24.zip'));
    ip.loadURL('savanna://backup/#icloud'); await loaded(ip); await wait(800);
    await ip.executeJavaScript("document.getElementById('ic-id').value = 'me@example.com'; document.getElementById('ic-pw').value = 'mock-pass'; document.getElementById('ic-connect').click()");
    await wait(1500);
    note('icloud2fa', await ip.executeJavaScript("!document.getElementById('ic-2fa').hidden"));
    await ip.executeJavaScript("document.getElementById('ic-code').value = '123456'; document.getElementById('ic-verify').click()");
    await wait(1500); ip.loadURL('savanna://iphone/'); await loaded(ip); await wait(2000);
    note('icloudReady', await ip.executeJavaScript("[!document.getElementById('ic-ready').hidden, document.getElementById('ic-who').textContent, document.getElementById('ic-files').textContent]"));
    await shot(w, '17-icloud');
    await ip.executeJavaScript("document.querySelector('#ic-files .btn').click()"); await wait(1500);
    note('icloudFound', await ip.executeJavaScript("[document.getElementById('l-pw').textContent, !document.getElementById('cloudDel').hidden]"));
    await ip.executeJavaScript("document.getElementById('import').click()"); await wait(2000);
    note('icloudImport', [await ip.executeJavaScript("document.getElementById('resText').textContent"),
      fs.existsSync(path.join(process.env.SAVANNA_ICLOUD_MOCK, '.Trash', 'Safari Export 2026-11-24.zip')),
      fs.readdirSync(path.join(process.env.XDG_CACHE_HOME, 'linux-savanna-browser', 'icloud')).length]);

    // Savanna profile: encrypted backup to (mock) iCloud Drive, lose data, restore
    w.addTab('savanna://backup/'); await loaded(w.active.view.webContents); await wait(800);
    const sp = w.active.view.webContents;
    await sp.executeJavaScript("document.getElementById('p-pw').value = 'test-profil-123'; document.getElementById('p-pw2').value = 'test-profil-123'; document.getElementById('p-setup').click()");
    await wait(4000);
    const mockProfile = path.join(process.env.SAVANNA_ICLOUD_MOCK, 'Savanna – kopia zapasowa', 'Kopia zapasowa Savanny.savanna');
    note('profileBackup', [await sp.executeJavaScript("document.getElementById('p-where').textContent"), fs.existsSync(mockProfile),
      fs.readFileSync(mockProfile).includes(Buffer.from('Test-Haslo-1'))]);
    await shot(w, '18-profile');
    const anna = api.passwords.list().find((x) => x.username === 'anna@example.com');
    await api.passwords.remove(anna.id);
    const wiki = api.bookmarks.get().bar.children.find((x) => x.title === 'Wikipedia');
    api.bookmarks.remove(wiki.id);
    await sp.executeJavaScript("document.getElementById('r-icloud').click()"); await wait(1500);
    await sp.executeJavaScript("document.getElementById('r-pw').value = 'zle-haslo-123'; document.getElementById('r-open').click()"); await wait(2500);
    const wrong = await sp.executeJavaScript("document.getElementById('r-msg').textContent");
    await sp.executeJavaScript("document.getElementById('r-pw').value = 'test-profil-123'; document.getElementById('r-open').click()"); await wait(2500);
    const contents = await sp.executeJavaScript("document.getElementById('r-contents').textContent");
    await sp.executeJavaScript("document.getElementById('r-go').click()"); await wait(2500);
    note('profileRestore', [wrong, contents, await sp.executeJavaScript("document.getElementById('r-msg').textContent"),
      api.passwords.list().some((x) => x.username === 'anna@example.com'),
      JSON.stringify(api.bookmarks.get()).includes('pl.wikipedia.org')]);
    const annaBack = api.passwords.list().find((x) => x.username === 'anna@example.com');
    note('profileRestoreOk', fs.existsSync(mockProfile) && /Błędne|Wrong/.test(wrong) && api.passwords.list().some((x) => x.username === 'anna@example.com') && JSON.stringify(api.bookmarks.get()).includes('pl.wikipedia.org'));
    note('profileCards', api.cards.list().map((c) => c.last4));
    note('profilePasswordValue', annaBack ? (await api.passwords.reveal(annaBack.id)) === 'Test-Haslo-1' : false);
    w.closeTab(w.active);
    w.closeTab(w.active);
    w.activate(w.tabs.find((x) => x.view.webContents === lp));
    await wait(300);
    // a new login on the same page -> "save password?\"
    const bpos = await lp.executeJavaScript(`(() => {
      document.querySelector('input[name=email]').value = 'jan@example.com';
      document.querySelector('input[name=pw]').value = 'Nowe-Haslo-2';
      const b = document.querySelector('button').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
    await click(lp, bpos[0], bpos[1]);
    await loaded(lp); await wait(900);
    fs.writeFileSync(path.join(OUT, '14-saveprompt-chrome.png'), (await w.chrome.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(OUT, '14-saveprompt-tab.png'), (await lp.capturePage()).toPNG());
    note('promptShown', await w.chrome.webContents.executeJavaScript("!document.getElementById('pwpop').hidden && document.getElementById('pwpop').textContent"));
    await w.chrome.webContents.executeJavaScript("document.querySelector('#pwpop .pbtn.primary').click()");
    await wait(500);
    note('vault', api.passwords.list().map((x) => [x.origin.replace(base, 'BASE'), x.username, x.source]));
    note('promptHidden', await w.chrome.webContents.executeJavaScript("document.getElementById('pwpop').hidden"));
    w.ui('focusAddress');
    await shot(w, '06-focus');
    // inline completion: typing "wik" completes the Wikipedia bookmark inside the field, Enter opens it
    const cw2 = w.chrome.webContents;
    cw2.focus(); await wait(200);
    for (const ch of 'wik') { cw2.sendInputEvent({ type: 'char', keyCode: ch }); await wait(250); }
    await wait(500);
    const ac = await cw2.executeJavaScript(`(() => { const a = document.getElementById('address');
      const h = document.getElementById('inlinehint'); const first = document.querySelector('#suggest .sg');
      return { value: a.value, sel: [a.selectionStart, a.selectionEnd], hint: h.hidden ? '' : h.textContent,
        first: first ? first.textContent : '', firstSel: !!(first && first.classList.contains('sel')),
        pill: Math.round(document.getElementById('pill').getBoundingClientRect().width) }; })()`);
    note('inlineCompletion', ac);
    note('inlineOk', ac.value === 'wikipedia.org' && ac.sel[0] === 3 && ac.sel[1] === 13 && ac.hint.includes('pl.wikipedia.org') && ac.first.includes('pl.wikipedia.org') && ac.firstSel);
    await shot(w, '20-inline');
    for (const type of ['keyDown', 'keyUp']) { cw2.sendInputEvent({ type, keyCode: 'Return' }); await wait(80); }
    await wait(1500);
    await loaded(w.active.view.webContents, 15000);
    const wurl = w.active.errorFor || w.active.view.webContents.getURL();
    note('inlineEnter', wurl);
    note('inlineEnterOk', /^https:\/\/pl\.wikipedia\.org\//.test(wurl));
    await shot(w, '21-inline-enter');
    const pw = await cw2.executeJavaScript("Math.round(document.getElementById('pill').getBoundingClientRect().width)");
    note('pillWidth', { idle: pw, editing: ac.pill });
    const b0 = w.base.getBounds();
    w.base.setBounds({ x: b0.x, y: b0.y, width: 640, height: b0.height }); await wait(900);
    note('pillNarrow', await cw2.executeJavaScript("Math.round(document.getElementById('pill').getBoundingClientRect().width)"));
    await shot(w, '22-narrow');
    w.base.setBounds(b0); await wait(500);
    // ---- compact tab row: several tabs share the row with the address pill, which shrinks
    const cw3 = w.chrome.webContents;
    const pillW = () => cw3.executeJavaScript("Math.round(document.getElementById('pill').getBoundingClientRect().width)");
    const oneTab = await pillW();
    for (const u of ['savanna://bookmarks/', 'savanna://settings/', 'https://example.com/']) w.addTab(u, { background: true });
    await wait(1200);
    const layout = await cw3.executeJavaScript(`(() => { const r = (e) => e.getBoundingClientRect();
      const tabs = [...document.querySelectorAll('#strip .tab')].map((e) => Math.round(r(e).width));
      return { tabs, pill: Math.round(r(document.getElementById('pill')).width), rows: document.getElementById('bars').offsetHeight,
        winBtnsRight: Math.round(window.innerWidth - r(document.getElementById('wincontrols')).right) }; })()`);
    note('compactTabs', Object.assign({ oneTab }, layout));
    note('compactOk', layout.tabs.length === w.visible().length - 1 && layout.pill < oneTab && layout.pill >= 220 && layout.winBtnsRight < 4);
    await shot(w, '23-compact-tabs');
    // ---- tab groups: a named group shows only its own tabs; switching back restores the others
    const allBefore = w.tabs.length, visBefore = w.visible().length;
    const grp = w.newGroup('Praca', false);
    await wait(1200);
    const gs = await cw3.executeJavaScript(`({ name: document.getElementById('groupname').textContent, tabs: document.querySelectorAll('#strip .tab').length })`);
    note('groupNew', { all: w.tabs.length, visible: w.visible().length, ui: gs });
    note('groupOk', w.tabs.length === allBefore + 1 && w.visible().length === 1 && gs.name === 'Praca' && gs.tabs === 0);
    w.active.view.webContents.loadURL('https://example.org/'); await loaded(w.active.view.webContents);
    await shot(w, '24-group');
    // group menu from the sidebar button (real click)
    const gb = await cw3.executeJavaScript(`(() => { const b = document.getElementById('groupbtn').getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x: gb[0], y: gb[1], button: 'left', clickCount: 1 }); await wait(120); }
    await wait(900);
    const gm = await cw3.executeJavaScript("[...document.querySelectorAll('.menu .ml')].map((e) => e.textContent)");
    note('groupMenu', gm);
    await shot(w, '25-group-menu');
    for (const type of ['keyDown', 'keyUp']) { cw3.sendInputEvent({ type, keyCode: 'Escape' }); await wait(80); }
    await wait(400);
    // name popover: type a new name and press Enter
    let named = null;
    w.askName({ title: 'Nazwa grupy kart', ok: 'Zapisz', value: 'Praca', done: (v) => { named = v; if (v) w.renameGroup(grp.id, v); } });
    await wait(800);
    cw3.focus();
    await cw3.executeJavaScript("document.getElementById('nameinput').select()");
    for (const ch of 'Wakacje') { cw3.sendInputEvent({ type: 'char', keyCode: ch }); await wait(60); }
    await shot(w, '26-group-name');
    for (const type of ['keyDown', 'keyUp']) { cw3.sendInputEvent({ type, keyCode: 'Return' }); await wait(80); }
    await wait(600);
    note('groupRename', { named, name: w.groupName(grp.id), overlay: w.overlay });
    note('groupRenameOk', named === 'Wakacje' && w.groupName(grp.id) === 'Wakacje' && !w.overlay);
    w.switchGroup(null); await wait(800);
    note('groupBack', { visible: w.visible().length, expected: visBefore, session: w.session().groups });
    note('groupBackOk', w.visible().length === visBefore && w.session().tabGroups.includes(grp.id));
    // ---- "+" (real click) opens a new tab with the keyboard focus in the address field, also after the page loaded
    {
      const nb = await cw3.executeJavaScript(`(() => { const b = document.getElementById('newtab').getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x: nb[0], y: nb[1], button: 'left', clickCount: 1 }); await wait(120); }
      await loaded(w.active.view.webContents); await wait(1200);
      const nf = { url: w.active.view.webContents.getURL(), chrome: w.chrome.webContents.isFocused(), page: w.active.view.webContents.isFocused(),
        el: await cw3.executeJavaScript("document.activeElement && document.activeElement.id") };
      note('newTabFocus', nf);
      note('newTabFocusOk', nf.url.startsWith('savanna://newtab') && nf.chrome && !nf.page && nf.el === 'address');
      await shot(w, '26b-newtab-focus');
    }
    // ---- right click in the address field: Aurora edit menu ("Copy page address", "Paste")
    {
      // in-memory clipboard: on headless Wayland an unfocused window blocks forever reading the real one
      const { clipboard } = require('electron');
      const realClip = { r: clipboard.readText, w: clipboard.writeText }; let fakeClip = '';
      clipboard.readText = () => fakeClip; clipboard.writeText = (x) => { fakeClip = String(x); };
      w.active.view.webContents.loadURL('https://example.com/'); await loaded(w.active.view.webContents); await wait(600);
      const rclick = async (x, y) => { for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x, y, button: 'right', clickCount: 1 }); await wait(150); } await wait(700); };
      const lclick = async (x, y) => { for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 }); await wait(150); } await wait(700); };
      const ap = await cw3.executeJavaScript(`(() => { const r = document.getElementById('address').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
      const item = (re) => cw3.executeJavaScript(`(() => { const it = [...document.querySelectorAll('.menu .mi')].find((e) => ${re}.test(e.textContent)); if (!it) return null; const r = it.getBoundingClientRect(); return [Math.round(r.left + 20), Math.round(r.top + r.height / 2)]; })()`);
      clipboard.writeText('');
      await rclick(ap[0], ap[1]);
      const labels = await cw3.executeJavaScript("[...document.querySelectorAll('.menu .mi')].map((e) => e.textContent)");
      await shot(w, '26c-address-menu');
      const cp = await item('/Kopiuj adres strony|Copy page address/'); if (cp) await lclick(cp[0], cp[1]);
      const copied = clipboard.readText();
      clipboard.writeText('wikipedia.org');
      await rclick(ap[0], ap[1]);
      const ps = await item('/^(Wklej|Paste)$/'); if (ps) await lclick(ps[0], ps[1]);
      const pasted = await cw3.executeJavaScript("document.getElementById('address').value");
      for (const type of ['keyDown', 'keyUp']) { cw3.sendInputEvent({ type, keyCode: 'Escape' }); await wait(80); }
      for (const type of ['keyDown', 'keyUp']) { cw3.sendInputEvent({ type, keyCode: 'Escape' }); await wait(80); }
      note('addressMenu', { labels, copied, pasted, overlay: w.overlay });
      clipboard.readText = realClip.r; clipboard.writeText = realClip.w;
      note('addressMenuOk', labels.length >= 5 && copied === 'https://example.com/' && /^wikipedia\.org/.test(pasted) && !w.overlay);
    }
    // ---- inline completion wins over the row under a resting mouse cursor: "wik" + Enter opens Wikipedia, not a search
    {
      w.addTab('savanna://newtab/'); await loaded(w.active.view.webContents); await wait(600);
      const ap = await cw3.executeJavaScript(`(() => { const r = document.getElementById('pill').getBoundingClientRect(); return [Math.round(r.left + 60), Math.round(r.bottom + 70)]; })()`);
      cw3.sendInputEvent({ type: 'mouseMove', x: ap[0], y: ap[1] }); await wait(200);   // cursor rests where the list will open
      cw3.focus(); await wait(200);
      for (const ch of 'wik') { cw3.sendInputEvent({ type: 'char', keyCode: ch }); await wait(250); }
      await wait(600);
      cw3.sendInputEvent({ type: 'mouseMove', x: ap[0], y: ap[1] + 1 }); await wait(300);   // the list is now under the cursor
      const under = await cw3.executeJavaScript(`(() => { const e = document.elementFromPoint(${ap[0]}, ${ap[1] + 1}); const r = e && e.closest('.sg'); return { row: r ? r.textContent : '', value: document.getElementById('address').value }; })()`);
      for (const type of ['keyDown', 'keyUp']) { cw3.sendInputEvent({ type, keyCode: 'Return' }); await wait(80); }
      await wait(1500); await loaded(w.active.view.webContents);
      const wu = w.active.errorFor || w.active.view.webContents.getURL();
      note('inlineHover', { under, url: wu });
      note('inlineHoverOk', !!under.row && /^https:\/\/pl\.wikipedia\.org\//.test(wu));
    }
    // ---- "x" in the address pill closes an internal page (settings) too
    {
      const st = w.addTab('savanna://settings/'); await loaded(w.active.view.webContents); await wait(600);
      const n0 = w.tabs.length;
      const pre = await cw3.executeJavaScript("({ cls: document.getElementById('pill').className, ae: document.activeElement && document.activeElement.id })");
      const pr = await cw3.executeJavaScript(`(() => { const r = document.getElementById('pill').getBoundingClientRect(); return [Math.round(r.right - 40), Math.round(r.top + r.height / 2)]; })()`);
      cw3.sendInputEvent({ type: 'mouseMove', x: pr[0], y: pr[1] }); await wait(300);
      const xb = await cw3.executeJavaScript(`(() => { const b = document.getElementById('pillclose').getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x: xb[0], y: xb[1], button: 'left', clickCount: 1 }); await wait(150); }
      await wait(800);
      note('pillCloseInternal', { pre, before: n0, after: w.tabs.length });
      note('pillCloseInternalOk', w.tabs.length === n0 - 1 && !w.tabs.includes(st) && pre.cls.indexOf('focus') < 0);
    }
    // ---- closing tabs one after another with the mouse: two clicks on the same spot close two tabs
    //      (the strip keeps its layout until the pointer leaves it, so the second click is not on the address field)
    {
      w.newGroup('Zamykanie', false); await wait(800);
      w.active.view.webContents.loadURL('https://example.com/'); await loaded(w.active.view.webContents);
      const keep = w.active;
      for (const u of ['savanna://settings/', 'savanna://history/', 'savanna://bookmarks/', 'https://example.org/']) w.addTab(u, { background: true });
      await wait(1500);
      const n0 = w.visible().length;
      const first = await cw3.executeJavaScript(`(() => { const t = document.querySelector('#strip .tab'); const r = t.getBoundingClientRect(), b = t.querySelector('.x').getBoundingClientRect();
        return { hover: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)], x: [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)] }; })()`);
      cw3.sendInputEvent({ type: 'mouseMove', x: first.hover[0], y: first.hover[1] }); await wait(250);
      for (let k = 0; k < 2; k++) {
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x: first.x[0], y: first.x[1], button: 'left', clickCount: 1 }); await wait(120); }
        await wait(700);
      }
      const mid = { visible: w.visible().length, activeKept: w.active === keep,
        ui: await cw3.executeJavaScript("({ pill: document.getElementById('pill').className, frozen: !!document.getElementById('strip').style.paddingLeft })") };
      await shot(w, '26d-close-two');
      cw3.sendInputEvent({ type: 'mouseMove', x: 3, y: first.hover[1] }); await wait(500);   // leave the strip (left edge of the toolbar)
      const released = await cw3.executeJavaScript("!document.getElementById('strip').style.paddingLeft && !document.getElementById('pill').style.width");
      note('closeTwice', Object.assign({ before: n0, released }, mid));
      note('closeTwiceOk', mid.visible === n0 - 2 && mid.activeKept && mid.ui.pill.indexOf('focus') < 0 && released);
      w.switchGroup(null); await wait(800);
    }
    // ---- "x" right after the page had the focus: the address field was the toolbar's last focused element, and
    //      the click that focuses the toolbar again must not bring the address back (the pill used to widen under the
    //      cursor, so "x" missed and the user got the focused address with the shield instead of a closed tab)
    {
      w.newGroup('Fokus', false); await wait(800);
      w.active.view.webContents.loadURL('https://example.com/'); await loaded(w.active.view.webContents);
      const keep = w.active;
      w.addTab('https://example.org/', { background: true }); w.addTab('savanna://settings/', { background: true });
      await wait(1500);
      w.activate(keep); await wait(300);
      w.focusAddress(); await wait(400);                                   // e.g. Ctrl+L, then the user clicks into the page
      keep.view.webContents.focus(); await wait(400);
      const away = await cw3.executeJavaScript("({ ae: document.activeElement && document.activeElement.id, pill: document.getElementById('pill').className, has: document.hasFocus() })");
      const n0 = w.visible().length;
      const t = await cw3.executeJavaScript(`(() => { const t = document.querySelector('#strip .tab'); const r = t.getBoundingClientRect(), b = t.querySelector('.x').getBoundingClientRect();
        return { id: +t.dataset.id, hover: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)], x: [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)] }; })()`);
      cw3.sendInputEvent({ type: 'mouseMove', x: t.hover[0], y: t.hover[1] }); await wait(250);
      w.chrome.webContents.focus();                                         // what a real click on the toolbar view does first
      await wait(30);
      const back = await cw3.executeJavaScript("({ ae: document.activeElement && document.activeElement.id, pill: document.getElementById('pill').className })");
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { cw3.sendInputEvent({ type, x: t.x[0], y: t.x[1], button: 'left', clickCount: 1 }); await wait(120); }
      await wait(800);
      const after = { visible: w.visible().length, gone: !w.tabs.some((z) => z.id === t.id),
        ui: await cw3.executeJavaScript("({ ae: document.activeElement && document.activeElement.id, pill: document.getElementById('pill').className })") };
      await shot(w, '26e-close-after-page-focus');
      note('closeAfterPageFocus', { away, back, before: n0, after });
      note('closeAfterPageFocusOk', after.gone && after.visible === n0 - 1 && back.pill.indexOf('focus') < 0 && after.ui.pill.indexOf('focus') < 0);
      cw3.sendInputEvent({ type: 'mouseMove', x: 3, y: t.hover[1] }); await wait(300);
      w.switchGroup(null); await wait(800);
    }
    // ---- the shield never blocks bot protection, anti-fraud and payment services (Allegro checkout stayed blank)
    {
      const sh0 = api.shield;
      const sh = { wouldBlock: (...a) => (typeof sh0.wouldBlock === 'function' ? sh0.wouldBlock(...a) : 'n/a') };
      const src = 'https://allegro.pl/transakcja/x/zamowienie';
      const probe = ['https://js.datadome.co/tags.js', 'https://geo.captcha-delivery.com/captcha/', 'https://h.online-metrix.net/fp/tags.js',
        'https://secure.przelewy24.pl/x.js', 'https://pay.google.com/gp/p/js/pay.js'];
      const res = probe.map((u) => [u, sh.wouldBlock(u, src, 'script')]);
      const tracker = sh.wouldBlock('https://connect.facebook.net/en_US/fbevents.js', src, 'script');
      note('shieldSafety', { res, tracker });
      note('shieldSafetyOk', res.every(([, b]) => b === false) && (tracker === true || tracker === null));
    }
    // ---- pages do not see Electron's broken Payment Request API (Allegro's checkout waited for it and stayed blank)
    {
      const pt = w.addTab('https://example.com/?pay'); await loaded(pt.view.webContents);
      const pr = await pt.view.webContents.executeJavaScript("({ pr: typeof PaymentRequest, resp: typeof PaymentResponse, fetch: typeof fetch })", true);
      note('paymentApi', pr);
      note('paymentApiOk', pr.pr === 'undefined' && pr.resp === 'undefined' && pr.fetch === 'function');
      w.closeTab(pt); await wait(300);
    }
    // ---- no automatic dark mode on checkout pages (Dark Reader left Allegro's order page empty-looking)
    {
      const darkOn = async (u) => {
        const t2 = w.addTab(u); await loaded(t2.view.webContents); await wait(1500);
        const bg = await t2.view.webContents.executeJavaScript('getComputedStyle(document.body).backgroundColor', true);
        w.closeTab(t2); await wait(300);
        return bg !== 'rgb(255, 255, 255)';
      };
      const dark = nativeTheme.shouldUseDarkColors;
      const r = { theme: dark, plain: await darkOn(api.testBase + '/light?again'), checkout: await darkOn(api.testBase + '/koszyk') };
      note('darkCheckout', r);
      note('darkCheckoutOk', r.checkout === false && r.plain === dark);
    }
    // ---- a tab whose page disappears on its own must leave the strip (no "reading 'getURL'" errors afterwards)
    {
      const errs0 = mainErrors.length;
      const dead = () => w.tabs.filter((t) => !t.view.webContents || t.view.webContents.isDestroyed()).length;
      const opener = w.addTab('https://example.com/?opener'); await loaded(opener.view.webContents);
      const openChild = async (from, q) => {
        const before = new Set(w.tabs);
        await from.view.webContents.executeJavaScript(`window.open('https://example.com/?${q}', '_blank'); 1`, true);
        for (let i = 0; i < 30 && w.tabs.every((t) => before.has(t)); i++) await wait(200);
        return w.tabs.find((t) => !before.has(t)) || null;
      };
      // 1) the page closes its own tab (window.close() in a tab opened by script)
      w.activate(opener); await wait(300);
      const c1 = await openChild(opener, 'child1'); await loaded(c1.view.webContents);
      const n1 = w.tabs.length;
      await c1.view.webContents.executeJavaScript('window.close(); 1', true).catch(() => {});
      await wait(1500);
      const s1 = { before: n1, after: w.tabs.length, dead: dead() };
      // 2) closing the opener with "x" leaves the tab it opened working
      w.activate(opener); await wait(300);
      const c2 = await openChild(opener, 'child2'); await loaded(c2.view.webContents);
      w.activate(opener); await wait(300);
      w.closeTab(opener); await wait(1500);
      const c2alive = !!(c2.view.webContents && !c2.view.webContents.isDestroyed());
      if (w.tabs.includes(c2)) w.activate(c2);
      await wait(800);
      for (const t of w.visible().slice(0, 3)) { w.activate(t); await wait(200); }
      const s2 = { inTabs: w.tabs.includes(c2), alive: c2alive, dead: dead() };
      note('deadTab', { selfClose: s1, openerClosed: s2, errors: mainErrors.slice(errs0) });
      const c2url = s2.alive ? c2.view.webContents.getURL() : '';
      note('openerClosedOk', s2.alive && s2.inTabs && /child2/.test(c2url));
      note('deadTabOk', s1.after === s1.before - 1 && s1.dead === 0 && s2.dead === 0 && (s2.inTabs === s2.alive) && mainErrors.length === errs0);
    }
    // ---- a link from another app (second instance): opens as a tab in the running window, no errors
    {
      const errs0 = mainErrors.length, n0 = w.tabs.length;
      app.emit('second-instance', {}, [process.execPath, '--xdg-activation-token=tok-x', 'https://example.com/?from-app'], process.cwd(), null);
      await wait(1500);
      const t2 = w.tabs.find((t) => /from-app/.test(t.startUrl || ''));
      note('secondInstance', { before: n0, after: w.tabs.length, url: t2 && t2.startUrl, errors: mainErrors.slice(errs0) });
      note('secondInstanceOk', !!t2 && w.tabs.length === n0 + 1 && w.active === t2 && mainErrors.length === errs0);
      if (t2) w.closeTab(t2);
      await wait(600);
    }
    // ---- downloads show on the dock icon: a bar for the bytes, a badge with the count, both gone when done
    {
      const seen = [];
      const watch = setInterval(() => seen.push(api.dock.state().last), 100);
      const wc = w.active.view.webContents;
      wc.downloadURL(api.testBase + '/slow/sized'); wc.downloadURL(api.testBase + '/slow/nosize');
      for (let i = 0; i < 80 && !(seen.length > 5 && seen[seen.length - 1] === 'null|0'); i++) await wait(100);
      await wait(300); clearInterval(watch);
      const parsed = seen.filter(Boolean).map((k) => k.split('|'));
      const twoBar = parsed.some(([p, c]) => c === '2' && p !== 'null' && +p > 0 && +p < 1);
      const end = api.dock.state();
      note('dockProgress', { samples: [...new Set(seen)].slice(0, 12), end, });
      // not 100 % while a sizeless download runs; a full bar in the last instant, with every byte in, is right
      const fullWhileBusy = parsed.some(([p, c], k) => c === '2' && p === '1' && parsed.slice(k + 1).some(([q, n]) => n === '2' && q !== '1'));
      note('dockProgressOk', twoBar && !fullWhileBusy && end.last === 'null|0' && end.ready);
    }
    // ---- downloads popover: open / show in folder per file, the automatic "peek" after a download, dock menu, folder setting
    {
      const { shell } = require('electron');
      const opened = [];
      const [o1, o2] = [shell.openPath, shell.showItemInFolder];
      shell.openPath = async (p) => { opened.push(['open', p]); return ''; };
      shell.showItemInFolder = (p) => { opened.push(['show', p]); };
      const cw = w.chrome.webContents;
      const js = (code) => cw.executeJavaScript(code);
      await js("document.getElementById('dl').click()"); await wait(500);
      const pop = await js(`(() => { const rows = [...document.querySelectorAll('#dlpop .dli')]; return { shown: !document.getElementById('dlpop').hidden,
        rows: rows.map((r) => [r.querySelector('.dln').textContent, [...r.querySelectorAll('.dlb button')].map((b) => b.dataset.act).join(',')]) }; })()`);
      const full = w.overlay;
      await shot(w, '28-downloads-popover');
      await js(`[...document.querySelectorAll('#dlpop .dli')].find((r) => /slow-sized/.test(r.textContent)).querySelector('[data-act=open]').click()`); await wait(400);
      const afterOpen = { hidden: await js("document.getElementById('dlpop').hidden"), overlay: w.overlay };
      await js("document.getElementById('dl').click()"); await wait(400);
      await js(`[...document.querySelectorAll('#dlpop .dli')].find((r) => /slow-sized/.test(r.textContent)).querySelector('[data-act=show]').click()`); await wait(400);
      note('downloadsPopover', { pop, full, afterOpen, opened: opened.map(([a, p]) => [a, path.basename(p)]) });
      note('downloadsPopoverOk', pop.shown && full && pop.rows.some(([n, a]) => /slow-sized/.test(n) && a === 'open,show') && afterOpen.hidden && !afterOpen.overlay
        && opened.some(([a, p]) => a === 'open' && /slow-sized\.bin$/.test(p)) && opened.some(([a, p]) => a === 'show' && /slow-sized\.bin$/.test(p)));
      // automatic popover after a download: only the top of the window, page stays usable, closes by itself
      const last = (api.downloadsState ? api.downloadsState().list : [])[0];
      w.ui('dlPeek', last ? last.id : 1); await wait(700);
      const peek = { h: w.peekH, overlay: w.overlay, shown: !(await js("document.getElementById('dlpop').hidden")) };
      fs.writeFileSync(path.join(OUT, '29-downloads-peek-chrome.png'), (await w.chrome.webContents.capturePage()).toPNG());
      await wait(6500);
      const peekEnd = { h: w.peekH, shown: !(await js("document.getElementById('dlpop').hidden")) };
      note('downloadsPeek', { peek, peekEnd });
      note('downloadsPeekOk', peek.shown && peek.h > 0 && !peek.overlay && !peekEnd.shown && !peekEnd.h);
      // dock right-click menu: the finished downloads + the Downloads folder
      const ds = api.dock.state();
      note('dockMenu', ds);
      note('dockMenuOk', ds.items >= 3 && ds.ready);
      // download folder from Settings
      const dir = path.join(OUT, 'my-downloads'); fs.mkdirSync(dir, { recursive: true });
      api.setSettings({ downloadDir: dir });
      w.active.view.webContents.downloadURL(api.testBase + '/slow/sized?2');
      for (let i = 0; i < 60 && !fs.readdirSync(dir).some((f) => /^slow-sized.*\.bin$/.test(f)); i++) await wait(100);
      for (let i = 0; i < 60 && api.dock.state().last !== 'null|0'; i++) await wait(100);
      const files = fs.readdirSync(dir);
      api.setSettings({ downloadDir: '' });
      note('downloadDir', files);
      note('downloadDirOk', files.some((f) => /^slow-sized.*\.bin$/.test(f)));
      shell.openPath = o1; shell.showItemInFolder = o2;
    }
    // ---- right-click a bookmark in the bar: Delete removes it
    {
      const b = api.bookmarks.add({ parentId: 'bar', title: 'Usun mnie', url: 'https://example.org/remove-me' });
      await wait(800);
      const cw = w.chrome.webContents;
      await cw.executeJavaScript(`(() => { const b = [...document.querySelectorAll('#bmbar .bm')].find((x) => /Usun mnie/.test(x.textContent));
        const r = b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 5, clientY: r.top + 5 })); })()`);
      await wait(900);
      const del = require('../i18n').t('bmDelete');
      const labels = await cw.executeJavaScript("[...document.querySelectorAll('.mi .ml')].map((x) => x.textContent)");
      await cw.executeJavaScript(`[...document.querySelectorAll('.mi')].find((r) => r.querySelector('.ml').textContent === ${JSON.stringify(del)}).dispatchEvent(new MouseEvent('mouseup', { button: 0 }))`);
      await wait(800);
      const gone = !api.bookmarks.findByUrl('https://example.org/remove-me');
      note('bookmarkContext', { labels, gone, id: b && b.id });
      note('bookmarkContextOk', labels.includes(del) && gone && !w.overlay);
    }
    // ---- history page
    openHistory: {
      w.addTab('savanna://history/'); await loaded(w.active.view.webContents); await wait(800);
      const hv = await w.active.view.webContents.executeJavaScript("({ days: document.querySelectorAll('.day').length, rows: document.querySelectorAll('.hr').length, first: (document.querySelector('.hr .hu') || {}).textContent })");
      note('historyPage', hv);
      note('historyOk', hv.rows > 0 && hv.days > 0);
      await shot(w, '27-history');
    }
    // ================= 0.6.1 features =================
    {
    const i18 = require('../i18n');
    const cw = w.chrome.webContents;
    const js = (code) => cw.executeJavaScript(code);
    const pickMenu = async (label) => {
      await js(`(() => { const r = [...document.querySelectorAll('.mi')].find((x) => x.querySelector('.ml').textContent === ${JSON.stringify(label)});
        if (r) r.dispatchEvent(new MouseEvent('mouseup', { button: 0 })); return !!r; })()`);
      await wait(700);
    };
    const openMain = async () => { await js("document.getElementById('menu').click()"); await wait(900); };
    const center = (wc, sel) => wc.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), b: Math.round(r.bottom), l: Math.round(r.left) }; })()`);
    const click = async (wc, x, y) => {
      wc.sendInputEvent({ type: 'mouseMove', x, y }); await wait(80);
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); await wait(60);
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); await wait(300);
    };
    pages['/feats'] = `<!doctype html><title>Feats</title><body style="font:15px sans-serif;margin:0;padding:20px">
      <p><a id="lnk" href="/feats-target/a-long-path?x=1" style="display:inline-block;padding:10px;font-size:20px">Link to hover</a></p>
      <div id="adbox" style="width:300px;height:120px;background:#fc0;margin:20px 0"><b>Annoying banner</b><span>Buy now</span></div>
      <form id="signup" action="/register" style="margin-top:20px"><input name="email" placeholder="Email" style="display:block;width:260px">
        <input type="password" name="new" autocomplete="new-password" style="display:block;width:260px;margin-top:8px">
        <input type="password" name="confirm" autocomplete="new-password" style="display:block;width:260px;margin-top:8px"></form>
      <form id="mfa" style="margin-top:120px"><input name="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6" style="width:160px"></form></body>`;
    pages['/feats-target/a-long-path'] = '<!doctype html><title>Target</title>ok';
    trim();
    // ---- link status bubble: hovering a link shows its address at the bottom left; leaving it hides the bubble
    statusBubble: {
      w.addTab(base + '/feats'); const fw = w.active.view.webContents; await loaded(fw); await wait(500);
      const l = await center(fw, '#lnk');
      fw.sendInputEvent({ type: 'mouseMove', x: l.x, y: l.y }); await wait(900);
      const [cwW, cwH] = w.base.getContentSize();
      const on = { shown: !!w.statusShown, bounds: w.status.getBounds(), text: await w.status.webContents.executeJavaScript("document.getElementById('s').textContent") };
      fs.writeFileSync(path.join(OUT, '30-status-bubble.png'), (await w.status.webContents.capturePage()).toPNG());
      await shot(w, '30-status-page');
      fw.sendInputEvent({ type: 'mouseMove', x: l.x, y: l.y + 200 }); await wait(700);
      const off = !w.statusShown;
      note('statusBubble', { on, off, win: [cwW, cwH] });
      note('statusBubbleOk', on.shown && /feats-target\/a-long-path/.test(on.text) && on.bounds.y + on.bounds.height === cwH && on.bounds.x === 0 && on.bounds.width > 60 && off);
    }
    // ---- hide items (Distraction Control): pick the banner, it disappears, stays hidden after a reload
    hideItems: {
      const fw = w.active.view.webContents;
      await openMain(); await pickMenu(i18.t('hideItems')); await wait(500);
      const bar = await js("({ shown: !document.getElementById('hidebar').hidden, text: document.getElementById('hidetext').textContent })");
      const a = await center(fw, '#adbox');
      fw.sendInputEvent({ type: 'mouseMove', x: a.x, y: a.y }); await wait(300);
      await shot(w, '31-hide-picker');
      await click(fw, a.x, a.y); await wait(700);
      const gone = await fw.executeJavaScript("getComputedStyle(document.getElementById('adbox')).display");
      const count = await js("document.getElementById('hidecount').textContent");
      fw.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); fw.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); await wait(500);
      const barAfter = await js("document.getElementById('hidebar').hidden");
      fw.reload(); await loaded(fw); await wait(500);
      const still = await fw.executeJavaScript("getComputedStyle(document.getElementById('adbox')).display");
      const linkOk = await fw.executeJavaScript("getComputedStyle(document.getElementById('lnk')).display");
      note('hideItems', { bar, gone, count, barAfter, still, linkOk });
      note('hideItemsOk', bar.shown && gone === 'none' && /1/.test(count) && barAfter === true && still === 'none' && linkOk !== 'none');
      // "Show hidden items (1)" brings it back
      await openMain(); await pickMenu(i18.t('showHidden', 1)); await loaded(fw); await wait(500);
      note('hideItemsResetOk', (await fw.executeJavaScript("getComputedStyle(document.getElementById('adbox')).display")) !== 'none');
    }
    // ---- strong password on a sign-up form, filled into both fields with a real click
    pwGenerator: {
      const fw = w.active.view.webContents;
      await fw.executeJavaScript("document.querySelector('[name=new]').focus()"); await wait(900);
      const f = await center(fw, '[name=new]');
      await shot(w, '32-strong-password');
      await click(fw, f.l + 60, f.b + 3 + 18 + 18); await wait(400);
      const v = await fw.executeJavaScript("[document.querySelector('[name=new]').value, document.querySelector('[name=confirm]').value]");
      note('pwGenerator', v);
      note('pwGeneratorOk', v[0] === v[1] && /^[a-z0-9]{6}-[a-z0-9]{6}-[a-z0-9]{6}$/i.test(v[0]) && /[A-Z]/.test(v[0]) && /\d/.test(v[0]));
    }
    // ---- one-time code (TOTP) of a saved login, offered on the code field of the same site
    totp: {
      const fw = w.active.view.webContents;
      const pwtools = require('../pwtools');
      const id = await api.passwords.add({ origin: base, username: 'otp-user', password: 'Test-otp-pass-123', source: 'manual' });
      await api.passwords.setOtp(id, 'otpauth://totp/Test:otp-user?secret=JBSWY3DPEHPK3PXP&issuer=Test');
      await fw.executeJavaScript("document.querySelector('[name=otp]').focus()"); await wait(900);
      const f = await center(fw, '[name=otp]');
      await shot(w, '33-otp-field');
      await click(fw, f.l + 60, f.b + 3 + 18 + 18); await wait(400);
      const val = await fw.executeJavaScript("document.querySelector('[name=otp]').value");
      const want = pwtools.totp(pwtools.parseOtp('JBSWY3DPEHPK3PXP')).code;
      note('totp', { val, want, listed: api.passwords.list().find((x) => x.id === id).otp });
      note('totpOk', val === want && /^\d{6}$/.test(val));
      api.totpId = id;
    }
    // ---- passwords page: weak / reused warnings, leak check (k-anonymity, local fake range server), code on screen
    pwAudit: {
      await api.passwords.add({ origin: 'https://weak.example', username: 'a', password: 'qwerty', source: 'manual' });
      await api.passwords.add({ origin: 'https://one.example', username: 'b', password: 'Reused-Pass-2026!', source: 'manual' });
      await api.passwords.add({ origin: 'https://two.example', username: 'b', password: 'Reused-Pass-2026!', source: 'manual' });
      const crypto2 = require('crypto');
      const h = crypto2.createHash('sha1').update('qwerty').digest('hex').toUpperCase();
      pages['/hibp/range/' + h.slice(0, 5)] = `0000000000000000000000000000000000A:0\r\n${h.slice(5)}:12345\r\n`;
      process.env.SAVANNA_TEST_HIBP = base + '/hibp';
      w.addTab('savanna://passwords/'); const pw = w.active.view.webContents; await loaded(pw); await wait(900);
      const leaks = await pw.executeJavaScript("savanna.call('passwords:leakCheck')");
      await pw.executeJavaScript("document.getElementById('leakcheck').disabled = false"); await pw.reload(); await loaded(pw); await wait(900);
      const view = await pw.executeJavaScript(`({ card: !document.getElementById('auditcard').hidden, sum: document.getElementById('auditsum').textContent,
        tags: [...document.querySelectorAll('.tag')].map((x) => x.textContent) })`);
      await shot(w, '34-passwords-audit');
      note('pwAudit', { leaks: Object.keys(leaks.ids).length, failed: leaks.failed, view });
      note('pwAuditOk', view.card && view.tags.length >= 4 && Object.keys(leaks.ids).length >= 1 && !leaks.failed);
      const code = await pw.executeJavaScript(`savanna.call('passwords:otp', ${JSON.stringify(api.totpId)})`);
      note('pwPageOtpOk', !!code && /^\d{6}$/.test(code.code) && code.remaining > 0);
      w.closeTab(w.active);
    }
    // ---- ☆ popover: the page is bookmarked at once; rename + move to "Other", then remove from the same popover
    bmPopover: {
      const url = base + '/feats';
      const before = !!api.bookmarks.findByUrl(url);
      await js("document.getElementById('star').click()"); await wait(800);
      const pop = await js("({ shown: !document.getElementById('bmpop').hidden, title: document.getElementById('bmptitle').textContent, folders: document.getElementById('bmpfolder').options.length })");
      const added = !!api.bookmarks.findByUrl(url);
      await js("document.getElementById('bmpname').value = 'Zakładka testowa'; document.getElementById('bmpfolder').value = 'other'");
      await shot(w, '35-bookmark-popover');
      await js("document.getElementById('bmpdone').click()"); await wait(600);
      const n = api.bookmarks.findByUrl(url);
      const [, parent] = n ? api.bookmarks.find(n.id) : [null, null];
      await js("document.getElementById('star').click()"); await wait(800);
      const edit = await js("document.getElementById('bmptitle').textContent");
      await js("document.getElementById('bmpremove').click()"); await wait(600);
      const removed = !api.bookmarks.findByUrl(url);
      note('bmPopover', { before, pop, added, title: n && n.title, parent: parent && parent.id, edit, removed, overlay: w.overlay });
      note('bmPopoverOk', !before && pop.shown && pop.title === i18.t('bmAdded') && pop.folders >= 2 && added && n && n.title === 'Zakładka testowa'
        && parent && parent.id === 'other' && edit === i18.t('editBookmark') && removed && !w.overlay);
    }
    // ---- send to iPhone: QR code of the page in a popover
    qrPopover: {
      await openMain(); await pickMenu(i18.t('sendIphone')); await wait(500);
      const q = await js("({ shown: !document.getElementById('qrpop').hidden, src: document.getElementById('qrimg').src.slice(0, 30), w: document.getElementById('qrimg').naturalWidth, url: document.getElementById('qrurl').textContent })");
      await shot(w, '36-send-to-iphone');
      await js("document.getElementById('qrdone').click()"); await wait(400);
      note('qrPopover', Object.assign(q, { overlay: w.overlay }));
      note('qrPopoverOk', q.shown && q.src.startsWith('data:image/svg+xml') && q.w > 0 && /\/feats$/.test(q.url) && !w.overlay);
    }
    // ---- mute other tabs: every other tab that plays sound goes quiet, this one keeps playing
    muteOthers: {
      const me = w.active;
      w.addTab(base + '/light', { background: true }); w.addTab(base + '/dark', { background: true }); await wait(1200);
      const others = w.tabs.filter((x) => x !== me);
      for (const x of others) x.audible = true;
      me.audible = true; w.pushState(); await wait(300);
      const r = await center(cw, '#pill');
      await js(`document.getElementById('pill').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: ${r.x}, clientY: ${r.y} }))`); await wait(900);
      await pickMenu(i18.t('muteOthers'));
      const st = { me: me.view.webContents.isAudioMuted(), others: others.map((x) => x.view.webContents.isAudioMuted()) };
      for (const x of w.tabs) { x.audible = false; x.view.webContents.setAudioMuted(false); }
      note('muteOthers', st);
      note('muteOthersOk', !st.me && st.others.length >= 2 && st.others.every(Boolean));
      trim();
    }
    // ---- phishing: a page on the list is stopped and a warning shown; "back" leaves it, "open anyway" works
    phishing: {
      api.shield.phishingTestHost('localhost', true);
      const pbase = base.replace('127.0.0.1', 'localhost');
      const fw = w.active.view.webContents;
      const prev = fw.getURL();
      fw.loadURL(pbase + '/feats-target/a-long-path?phish=1').catch(() => {}); await wait(1500); await loaded(fw);
      const warned = fw.getURL();
      await shot(w, '37-phishing');
      await fw.executeJavaScript("savanna.call('back')"); await wait(1200); await loaded(fw);
      const backTo = fw.getURL();
      fw.loadURL(pbase + '/feats-target/a-long-path?phish=2').catch(() => {}); await wait(1500); await loaded(fw);
      await fw.executeJavaScript(`savanna.call('phishingContinue', ${JSON.stringify(pbase + '/feats-target/a-long-path?phish=2')})`); await wait(1200); await loaded(fw);
      const after = fw.getURL();
      api.shield.phishingTestHost('localhost', false);
      note('phishing', { prev, warned, backTo, after });
      note('phishingOk', warned.startsWith('savanna://phishing/') && backTo === prev && /phish=2/.test(after));
    }
    // ---- shield: Polish list + cookie banners are in the engine by default
    note('shieldLists', { key: api.shield.listKey(), phishing: api.shield.phishingInfo() });
    note('shieldListsOk', api.shield.listKey() === 'pl-cookies');
    // ---- downloads page: every download listed with its actions; the list survives in downloads.json
    downloadsPage: {
      await js("document.getElementById('dl').click()"); await wait(500);
      await js("document.querySelector('#dlpop [data-act=page]').click()"); await wait(400);
      const dp = w.active.view.webContents; await loaded(dp); await wait(800);
      const v = await dp.executeJavaScript(`({ url: location.href, rows: [...document.querySelectorAll('.dr')].map((r) => [r.querySelector('.tt').textContent,
        [...r.querySelectorAll('[data-act]')].map((b) => b.dataset.act).join(',')]) })`);
      await shot(w, '38-downloads-page');
      await wait(2200);
      const saved = (() => { try { return JSON.parse(fs.readFileSync(path.join(process.env.SAVANNA_PROFILE, 'downloads.json'), 'utf8')); } catch { return null; } })();
      note('downloadsPage', { url: v.url, rows: v.rows.slice(0, 5), saved: saved && saved.length });
      note('downloadsPageOk', v.url.startsWith('savanna://downloads') && v.rows.some(([n, a]) => /slow-sized/.test(n) && /open/.test(a) && /show/.test(a)) && saved && saved.length >= 2);
    }
    // ---- zoom badge: Ctrl+= twice shows "125%" in the address pill; a click goes back to 100% and the badge hides
    zoomBadge: {
      w.addTab(base + '/feats'); const fw = w.active.view.webContents; await loaded(fw); await wait(400);
      const zb = () => js("({ hidden: document.getElementById('zoomind').hidden, text: document.getElementById('zoomind').textContent })");
      const at100 = await zb();
      await js("ui.send('zoom', 1)"); await wait(250); await js("ui.send('zoom', 1)"); await wait(500);
      const at125 = await zb(); const factor = fw.getZoomFactor();
      await shot(w, '40-zoom-badge');
      await js("document.getElementById('zoomind').click()"); await wait(400);
      const flash = await zb(); await wait(1800);
      const after = await zb();
      note('zoomBadge', { at100, at125, factor, flash, after, reset: fw.getZoomFactor() });
      note('zoomBadgeOk', at100.hidden && !at125.hidden && at125.text === '125%' && Math.abs(factor - 1.25) < 0.01
        && !flash.hidden && flash.text === '100%' && after.hidden && fw.getZoomFactor() === 1);
    }
    // ---- translator (offline Bergamot models from SAVANNA_TRANSLATE_FIXTURE): whole page with "Show original", then a selection
    translator: {
      if (!process.env.SAVANNA_TRANSLATE_FIXTURE) { note('translatorSkipped', 'no SAVANNA_TRANSLATE_FIXTURE'); break translator; }
      pages['/tr-de'] = `<!doctype html><html lang="de"><title>Datenschutz und Sicherheit</title><body style="font:16px sans-serif;margin:0;padding:24px;max-width:760px">
        <h1 id="h">Willkommen in unserem Geschäft</h1>
        <p id="p1">Der Datenschutz ist uns sehr wichtig. Wir speichern keine persönlichen Daten und geben sie nicht an Dritte weiter.</p>
        <p id="p2">Lesen Sie unsere <a id="tl" href="/feats-target/a-long-path">Datenschutzerklärung</a> und die <b>Nutzungsbedingungen</b>, bevor Sie sich anmelden.</p>
        <p id="p3">Installieren Sie das Paket mit <code id="c1">npm install paket</code> und starten Sie den Server neu.</p>
        <pre id="pre1">Dieser Text bleibt unverändert.</pre>
        <p><input id="in1" value="Hallo Welt"> <textarea id="ta1">Guten Morgen</textarea></p>
        <p id="p4">Die Lieferung dauert in der Regel zwei bis drei Werktage.</p></body></html>`;
      w.addTab(base + '/tr-de'); const tw = w.active.view.webContents; const ttab = w.active; await loaded(tw);
      for (let i = 0; i < 40 && !(ttab.tr && ttab.tr.offer); i++) await wait(200);
      await wait(300);
      await tw.executeJavaScript("window.__clicks = 0; document.getElementById('tl').addEventListener('click', (e) => { e.preventDefault(); window.__clicks++; }); 1");
      const offer = { lang: ttab.tr && ttab.tr.lang, icon: await js("document.getElementById('trbtn').hidden ? '' : document.getElementById('trbtn').className") };
      const origHtml = await tw.executeJavaScript('document.body.innerHTML');
      await js("document.getElementById('trbtn').click()"); await wait(900);
      const pop = await js("({ shown: !document.getElementById('trpop').hidden, from: document.getElementById('trpfrom').value, to: document.getElementById('trpto').value, title: document.getElementById('trptitle').textContent, note: document.getElementById('trpnote').textContent })");
      await shot(w, '41-translate-popover');
      await js("document.getElementById('trpgo').click()");
      for (let i = 0; i < 120 && !(ttab.tr && ttab.tr.state === 'done'); i++) await wait(250);
      await wait(1400);   // the popover closes itself after "done"
      const page = await tw.executeJavaScript(`({ h: document.getElementById('h').textContent, p2: document.getElementById('p2').textContent, code: document.getElementById('c1').textContent, p3: document.getElementById('p3').textContent,
        pre: document.getElementById('pre1').textContent, in1: document.getElementById('in1').value, ta: document.getElementById('ta1').value, title: document.title,
        linkSame: document.getElementById('tl') === document.querySelector('#p2 a'), link: document.getElementById('tl').textContent })`);
      await tw.executeJavaScript("document.getElementById('tl').click(); 1");
      const clicks = await tw.executeJavaScript('window.__clicks');
      const st = { state: ttab.tr && ttab.tr.state, icon: await js("document.getElementById('trbtn').className"), popClosed: await js("document.getElementById('trpop').hidden"), overlay: w.overlay };
      await shot(w, '42-translated-page');
      // content added after the translation is translated too
      await tw.executeJavaScript("(() => { const d = document.createElement('p'); d.id = 'late'; d.textContent = 'Vielen Dank für Ihren Besuch.'; document.body.appendChild(d); })()");
      await wait(3000);
      const late = await tw.executeJavaScript("document.getElementById('late').textContent");
      await openMain(); await pickMenu(i18.t('trShowOriginal')); await wait(900);
      const back = await tw.executeJavaScript("(() => { document.getElementById('late').remove(); return { html: document.body.innerHTML, title: document.title }; })()");
      note('trPage', { offer, pop, page, clicks, st, late, restored: back.html === origHtml, title: back.title, state: ttab.tr && ttab.tr.state });
      note('trPageOk', offer.lang === 'de' && /offer/.test(offer.icon) && pop.shown && pop.from === 'de' && pop.to === 'pl' && st.state === 'done' && /done/.test(st.icon) && st.popClosed && !st.overlay
        && !/Willkommen/.test(page.h) && /[ąęłńóśźżć]|sklep/i.test(page.h + page.p2) && page.code === 'npm install paket' && /npm install paket\s/.test(page.p3) && page.pre === 'Dieser Text bleibt unverändert.'
        && page.in1 === 'Hallo Welt' && page.ta === 'Guten Morgen' && page.linkSame && page.link !== 'Datenschutzerklärung' && clicks === 1
        && page.title !== 'Datenschutz und Sicherheit' && !/Vielen/.test(late) && back.html === origHtml && back.title === 'Datenschutz und Sicherheit');
      // selected text: right-click it, "Translate selection" in the Aurora context menu, then "Replace on page"
      await tw.executeJavaScript("(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('p4')); getSelection().removeAllRanges(); getSelection().addRange(r); })()");
      const pc = await center(tw, '#p4');
      tw.sendInputEvent({ type: 'mouseMove', x: pc.x, y: pc.y }); await wait(60);
      tw.sendInputEvent({ type: 'mouseDown', x: pc.x, y: pc.y, button: 'right', clickCount: 1 }); await wait(60);
      tw.sendInputEvent({ type: 'mouseUp', x: pc.x, y: pc.y, button: 'right', clickCount: 1 }); await wait(1000);
      const menuHas = await js(`[...document.querySelectorAll('.mi .ml')].some((x) => x.textContent === ${JSON.stringify(i18.t('trSelection'))})`);
      await pickMenu(i18.t('trSelection'));
      let sel = null;
      for (let i = 0; i < 80; i++) {
        sel = await js("({ shown: !document.getElementById('trsel').hidden, out: document.getElementById('trsout').textContent, cls: document.getElementById('trsout').className, from: document.getElementById('trsfrom').value, to: document.getElementById('trsto').value })");
        if (sel.shown && sel.out && !sel.cls) break;
        await wait(250);
      }
      await shot(w, '43-translate-selection');
      await js("document.getElementById('trsrepl').click()"); await wait(700);
      const replaced = await tw.executeJavaScript("document.getElementById('p4').textContent");
      note('trSelection', { menuHas, sel, replaced, overlay: w.overlay });
      note('trSelectionOk', menuHas && sel.shown && sel.from === 'de' && sel.to === 'pl' && !/Lieferung/.test(sel.out) && /dni|dostaw/i.test(sel.out) && replaced === sel.out && !w.overlay);
      w.addTab('savanna://settings/#translate'); await loaded(w.active.view.webContents); await wait(900);
      await w.active.view.webContents.executeJavaScript("document.getElementById('translate').scrollIntoView()");
      await shot(w, '44-settings-translate');
    }
    // ---- settings: the new shield switches
    w.addTab('savanna://settings/'); await loaded(w.active.view.webContents); await wait(900);
    await w.active.view.webContents.executeJavaScript("document.getElementById('privacy').scrollIntoView()");
    await shot(w, '39-settings-shield');
    }
    // frames, pages, tabs, windows ... have drivers of their own: tests/run-all.sh runs every part one after another
    note('ok', true);
  } catch (e) {
    note('error', String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(log, null, 1));
    app.on('quit', () => process.kill(process.pid, 'SIGKILL'));   // see alone.js
    app.quit();
  }
};
