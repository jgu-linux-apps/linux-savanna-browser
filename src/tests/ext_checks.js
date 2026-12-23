'use strict';
// 0.9.0: installing extensions (signed package from a local "store", bad signature, folder), their API, popup, menus, off/on, removal.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const FIX = path.join(__dirname, 'fixtures', 'ext');

const vi = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return Buffer.from(o); };
const fld = (no, b) => Buffer.concat([vi(no * 8 + 2), vi(b.length), b]);
function crxOf(files, { publicKey, privateKey }) {   // the way the store signs
  const z = path.join(process.env.SAVANNA_TEST_OUT, 'e.zip'); fs.rmSync(z, { force: true });
  require('../zip').writeZip(z, files); const zip = fs.readFileSync(z);
  const der = publicKey.export({ type: 'spki', format: 'der' }), sd = fld(1, crypto.createHash('sha256').update(der).digest().subarray(0, 16)), len = Buffer.alloc(4); len.writeUInt32LE(sd.length);
  const s = crypto.createSign('sha256'); for (const x of ['CRX3 SignedData\0', len, sd, zip]) s.update(x);
  const head = Buffer.concat([fld(2, Buffer.concat([fld(1, der), fld(2, s.sign(privateKey))])), fld(10000, sd)]), h = Buffer.alloc(12); h.write('Cr24'); h.writeUInt32LE(3, 4); h.writeUInt32LE(head.length, 8);
  return Buffer.concat([h, head, zip]);
}
const walk = (d, p = '') => fs.readdirSync(path.join(d, p), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(d, p + e.name + '/') : [{ name: p + e.name, data: fs.readFileSync(path.join(d, p, e.name)) }]));

async function checks(api, { wait, note, shot, loaded }) {
  const X = api.extensions, w = [...api.wins].find((x) => !x.isPrivate), js = (c) => w.chrome.webContents.executeJavaScript(c);
  const until = async (fn, ms = 9000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(100); return v; };
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), id = require('../crx').idOfKey(keys.publicKey.export({ type: 'spki', format: 'der' }));
  const files = (v, more = {}) => walk(FIX).map((f) => (f.name !== 'manifest.json' ? f : { name: f.name, data: Buffer.from(JSON.stringify(Object.assign(JSON.parse(f.data), { version: v }, more))) }));
  let served = crxOf(files('1.0'), keys);
  const srv = http.createServer((q, s) => { if (q.url.startsWith('/crx')) { s.end(served); return; } s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(`<!doctype html><title>Strona ${q.url}</title><h1>${q.url}</h1>${q.url === '/nav' ? '<iframe src="/frame"></iframe>' : ''}`); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  process.env.SAVANNA_TEST_STORE = base + '/crx';
  try {
    const p = w.addTab('savanna://extensions/'); await loaded(p.view.webContents); const pg = (c) => p.view.webContents.executeJavaScript(c);
    const add = async (link) => { await pg(`(() => { document.getElementById('link').value = ${JSON.stringify(link)}; document.getElementById('add').click(); })()`); await until(() => pg("!document.getElementById('add').disabled")); return pg("({ msg: document.getElementById('msg').textContent, ask: document.getElementById('ask').innerText })"); };
    // ---- refused: not a store link, someone else's key, a changed byte
    const r1 = await add('https://example.com/x'), r2 = await add('a'.repeat(32)); const good = served; served = Buffer.from(good); served[served.length - 80] ^= 1; const r3 = await add(id); served = good;
    note('refused', { r1, r2, r3, left: X.data.length }); note('refusedOk', !!r1.msg && !!r2.msg && !!r3.msg && r2.msg === r3.msg && ![r1, r2, r3].some((r) => r.ask) && !X.data.length);
    // ---- added from the "store": nothing runs before the user agrees
    const r4 = await add(`https://chromewebstore.google.com/detail/test/${id}?hl=pl`); const before = X.data.length; await shot(w, '90-ext-ask');
    await pg("document.querySelector('#ask .primary').click()"); await until(() => X.data.length && X.live.has(id)); await until(() => js("!!document.querySelector('.icon.ext')"));
    note('added', { r4, before, d: X.describe().map((x) => [x.id, x.name, x.enabled, x.error]) }); note('addedOk', /Rozszerzenie testowe|Fixture extension/.test(r4.ask) && before === 0 && X.data[0].id === id && X.data[0].from === 'store');

    // ---- it works: content script <-> worker, badge, popup, tabs, storage, scripting; no way into Savanna's own pages
    const a = w.addTab(base + '/a'), wc = a.view.webContents; await loaded(wc);
    const hello = await until(() => wc.executeJavaScript('document.documentElement.dataset.ext')); await until(() => js("(document.querySelector('.icon.ext i') || {}).textContent === '7'"));
    const badge = await js("(() => { const i = document.querySelector('.icon.ext i'); return i && [i.textContent, getComputedStyle(i).backgroundColor]; })()");
    await js("document.querySelector('.icon.ext').click()"); await until(() => X.popup); const pop = X.popup.view; const soon = (pr) => Promise.race([pr.catch(() => null), wait(1500)]); const res = await until(() => X.popup && soon(pop.webContents.executeJavaScript('window.result'))); await wait(500);
    const b = pop.getBounds(); const im = await soon(pop.webContents.capturePage()); if (im) fs.writeFileSync(path.join(process.env.SAVANNA_TEST_OUT, '91-ext-popup-view.png'), im.toPNG()); await shot(w, '91-ext-popup');
    note('works', { hello, badge, res, b }); const ok = res && !res.error;
    note('worksOk', /worker/.test(hello || '') && !!badge && badge[0] === '7' && badge[1] === 'rgb(200, 30, 80)' && ok && res.tab.url === base + '/a' && res.tab.id === wc.id && res.result === 'Strona /a' && res.win && res.n >= 2 && /options\.html$/.test(res.made.url));
    note('storageOk', ok && JSON.stringify(res.sync) === '{"fromPage":1,"x":1}' && res.local.y === 2 && res.local.area === 'sync' && !Object.keys(res.local).some((k) => /sync:/.test(k)));
    note('guardOk', ok && /Invalid url/.test(res.bad) && !w.tabs.some((t) => /passwords/.test(t.view.webContents.getURL())));
    note('popupSizeOk', b.width === 260 && b.height >= 140 && b.height < 260);
    pop.webContents.executeJavaScript("document.getElementById('l').click()", true).catch(() => {}); await until(() => !X.popup); await until(() => /z-okienka/.test(w.active.view.webContents.getURL() || w.active.startUrl)); note('popupLinkOk', /z-okienka/.test(w.active.view.webContents.getURL() || w.active.startUrl)); w.closeTab(w.active);

    // ---- right click: its own submenu, the click reaches the worker
    w.activate(a); const items = X.menuItems(a, { selectionText: 'baobab', mediaType: 'none' }); const sub = items[0] && items[0].submenu; if (sub) sub[0].click();
    const bg = async (code) => { const o = w.addTab(`chrome-extension://${id}/options.html`, { background: true }); await loaded(o.view.webContents); const v = await o.view.webContents.executeJavaScript(code); w.closeTab(o); return v; };
    await wait(700); const clicked = await bg("chrome.storage.local.get('clicked')"); note('menu', { items: JSON.stringify(items), clicked }); note('menuOk', !!sub && sub[0].label === 'Szukaj: baobab' && !!clicked.clicked && clicked.clicked[0] === 'sel' && clicked.clicked[1] === 'baobab' && clicked.clicked[2] === base + '/a');

    // ---- page loads (webNavigation), with a frame, a filter and history.pushState; the second name of the API
    await wc.loadURL(base + '/nav'); await wc.executeJavaScript("history.pushState(0, '', '/pushed'); 0"); await wait(500); w.activate(a);
    await js("document.querySelector('.icon.ext').click()"); await until(() => X.popup); const nv = await Promise.race([X.popup.view.webContents.executeJavaScript("chrome.runtime.sendMessage('nav')"), wait(4000)]); X.closePopup();
    note('nav', nv); note('navOk', !!nv && nv.nav.slice(-3).join() === 'c0 /nav,cf /frame,h /pushed' && nv.filtered.length === 1 && nv.frames.length === 2 && nv.frames[0][0] && nv.frames[1][1] === 0 && nv.file === false && nv.same);
    const cs = await wc.executeJavaScript('[document.documentElement.dataset.sync, document.documentElement.dataset.late]'); note('content', { cs, reg: nv && nv.reg }); note('contentOk', cs.every((x) => x === '{"fromPage":1}') && String(nv.reg) === 'late.js');
    // ---- Savanna's own pages stay out of reach: no script, no picture
    w.activate(p); const gr = await (async () => { const o = w.addTab(`chrome-extension://${id}/options.html`, { background: true }); await loaded(o.view.webContents); const v = await o.view.webContents.executeJavaScript("chrome.runtime.sendMessage('grab')"); w.closeTab(o); return v; })(); w.activate(a); note('grab', gr); note('grabOk', gr.shot === 'refused' && gr.script === 'refused');
    // ---- update: a newer version comes by itself, one that wants more waits for the user
    served = crxOf(files('1.1'), keys); const u1 = await X.checkUpdates(), v1 = X.data[0].version, kept = (await bg("chrome.storage.local.get('y')")).y;
    served = crxOf(files('1.2', { permissions: ['storage', 'tabs', 'cookies', 'contextMenus', 'scripting'] }), keys); const u2 = await X.checkUpdates();
    note('update', { u1, v1, kept, u2, v2: X.data[0].version }); const inst = (await bg("chrome.storage.local.get('installs')")).installs; const m0 = X.menuItems(a, { selectionText: 'q' }).length; await X.setEnabled(id, false); await X.setEnabled(id, true); const m1 = X.menuItems(a, { selectionText: 'q' }).length; note('installs', { inst, m0, m1 }); note('installsOk', String(inst) === 'install,update' && m0 === 1 && m1 === 1);
    note('updateOk', v1 === '1.1' && kept === 2 && u2[0].hold && X.data[0].version === '1.1' && X.data[0].hold === '1.2');

    // ---- private windows stay free of it; off, on, removed with its files
    const pw = new api.Win({ isPrivate: true, urls: [base + '/p'] }); await wait(1500); const priv = { attr: await pw.active.view.webContents.executeJavaScript('document.documentElement.dataset.ext'), btn: await pw.chrome.webContents.executeJavaScript("document.getElementById('extbtn').hidden") }; pw.base.destroy();
    w.activate(p); await until(() => pg("!!document.querySelector('.xr .switch')")); await shot(w, '92-ext-list'); await pg("document.querySelector('.xr .switch').click()"); await until(() => !X.live.has(id));
    const n = w.addTab(base + '/off'); await loaded(n.view.webContents); await wait(400); const off = await n.view.webContents.executeJavaScript('document.documentElement.dataset.ext'); w.closeTab(n);
    await X.setEnabled(id, true); const again = X.live.has(id), dir = X.data[0].dir; w.activate(p); await until(() => pg("!!document.querySelector('.xr .danger')")); await pg("window.confirm = () => true; document.querySelector('.xr .danger').click()"); await until(() => !X.data.length); await wait(300);
    note('off', { priv, off, again, files: fs.existsSync(dir), btn: await js("document.getElementById('extbtn').hidden") }); note('offOk', priv.attr === undefined && priv.btn && off === undefined && again && !fs.existsSync(dir) && await js("document.getElementById('extbtn').hidden"));
    // ---- added again after removal: nothing of its old data is left
    { served = crxOf(files('1.1'), keys); const z = await X.fromStore(id); await X.accept(z.token); await wait(800); const left = await bg('chrome.storage.local.get(null).then(async (a) => [Object.keys(a), await chrome.storage.sync.get(null)])'); note('wiped', left); note('wipedOk', left[0].every((k) => k === 'installs') && !Object.keys(left[1]).length); const t0 = Date.now(); await X.remove(id); const ms = Date.now() - t0; note('wipeMs', ms); note('wipeFastOk', ms < 1500); }
    // ---- a folder (developers): used in place and never deleted
    const mf = path.join(FIX, 'manifest.json'), mf0 = fs.readFileSync(mf, 'utf8'); const s = X.fromFolder(FIX); await X.accept(s.token); const inPlace = X.live.has(s.id) && X.data[0].dir === FIX; await X.remove(s.id); note('folderOk', inPlace && fs.readFileSync(mf, 'utf8') === mf0 && !fs.existsSync(path.join(FIX, 'savanna-sync.js')) && !X.data.length);
  } finally { srv.close(); }
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
