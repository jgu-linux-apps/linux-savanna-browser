'use strict';
// 0.7.2: reader, read-later list, picture-in-picture, saving a page as PDF or picture.
const http = require('http'), fs = require('fs');
const { nativeImage } = require('electron');

const PARA = 'Sawanna to rozległa równina, na której trawy rosną wyżej niż człowiek, a drzewa stoją daleko od siebie. Kto idzie przez nią o świcie, słyszy najpierw ptaki, potem wiatr, a na końcu własne kroki. ';
const ARTICLE = `<!doctype html><html lang="pl"><head><title>Poranek na sawannie</title><style>p{color:red!important;display:block} html{overflow:hidden}</style></head><body><nav>MENU-REKLAMA</nav>
<article><h1>Poranek na sawannie</h1><p class="byline">Anna Test</p>${Array.from({ length: 14 }, (_, i) => `<p>${i}. ${PARA.repeat(2)}<a href="/inna">link</a></p>`).join('')}
<p>${PARA}<img src="/x.png" onerror="window.__evil=1" alt="obraz"><script>window.__evil=2</script></p></article><aside>STOPKA-REKLAMA</aside><div style="height:3000px;background:linear-gradient(red,blue)"></div></body></html>`;

async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate);
  const js = (code) => w.chrome.webContents.executeJavaScript(code);
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(100); return v; };
  const srv = http.createServer((q, s) => {
    s.setHeader('content-type', 'text/html; charset=utf-8');
    if (q.url === '/csp') s.setHeader('content-security-policy', "default-src 'self'; style-src 'self'; script-src 'self'");
    if (/^\/(artykul|csp|inna)/.test(q.url)) return s.end(ARTICLE);
    if (q.url === '/film') return s.end(`<!doctype html><title>Film</title><body><h1>film</h1><video id="v" muted autoplay playsinline style="width:640px;height:360px;background:#000"></video><script>
      const c = document.createElement('canvas'); c.width = 320; c.height = 180; const x = c.getContext('2d'); let n = 0; setInterval(() => { x.fillStyle = 'hsl(' + (n++ * 9 % 360) + ' 80% 50%)'; x.fillRect(0, 0, 320, 180); }, 50);
      const v = document.getElementById('v'); v.srcObject = c.captureStream(20); v.play();</script>`);
    if (q.url === '/dluga') return s.end(`<!doctype html><title>Długa: strona / test</title><body style="margin:0"><div style="position:fixed;top:0;height:20px;width:100%;background:#000"></div>${Array.from({ length: 14 }, (_, i) => `<div style="height:500px;background:rgb(${i * 18},0,${255 - i * 18})">${i}</div>`).join('')}`);
    s.end('<!doctype html><title>Start</title><h1>krótko</h1>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const go = async (p) => { const tab = w.addTab(base + p); await loaded(tab.view.webContents); return tab; };
  try {
    // ---- the button shows on articles only; the article is clean, readable and the page comes back as it was
    const plain = await go('krotka'); await wait(900); const plainBtn = await js("document.getElementById('rdbtn').hidden");
    const a = await go('artykul'), wc = a.view.webContents;
    await until(() => js("!document.getElementById('rdbtn').hidden"));
    await wc.executeJavaScript("document.documentElement.style.overflow='auto'; scrollTo(0, 700)"); const y0 = await wc.executeJavaScript('scrollY');
    await js("document.getElementById('rdbtn').click()"); await until(() => a.article && a.article.on); await wait(600);
    await shot(w, '70-reader');
    const inside = await wc.executeJavaScriptInIsolatedWorld(1002, [{ code: "(() => { const h = document.querySelector('savanna-reader'); return { host: !!h, body: getComputedStyle(document.body).display, over: getComputedStyle(document.documentElement).overflowY, tall: document.documentElement.scrollHeight > innerHeight * 1.5, evil: 0 }; })()" }]);
    const evil = await wc.executeJavaScript('[window.__evil, !!document.querySelector("savanna-reader").shadowRoot]');
    const pdfText = async (tab) => { const f = await api.savePdf(tab); const out = require('child_process').execFileSync('pdftotext', [f, '-']).toString(); fs.unlinkSync(f); return out; };
    const txt = await pdfText(a);
    await js("document.getElementById('dlpop') && 0"); await wait(300);
    await js("document.getElementById('rdlook').click()"); await until(() => js("!document.getElementById('rdpop').hidden"));
    await js("document.querySelector('#rdpop [data-v=sepia]').click()"); await wait(300);
    await shot(w, '71-reader-look');
    const bg = await wc.executeJavaScript("getComputedStyle(document.documentElement).backgroundColor");
    const ink = await js("(() => { const lum = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).map(Number); return r * .3 + g * .59 + b * .11; }; const s = getComputedStyle(document.querySelector('#rdpop .on')); return Math.abs(lum(s.color) - lum(s.backgroundColor)); })()");
    note('lookReadable', ink); note('lookReadableOk', ink > 120);
    await js("document.querySelector('#rdpop [data-v=auto]').click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))"); await wait(200);
    await js("document.getElementById('rdbtn').click()"); await wait(500);
    const after = { y: await wc.executeJavaScript('scrollY'), body: await wc.executeJavaScript('getComputedStyle(document.body).display'), left: await wc.executeJavaScript("!!document.querySelector('savanna-reader')") };
    note('reader', { plainBtn, inside, evil, bg, y0, after, txt: txt.slice(0, 160) });
    note('readerOk', plainBtn && inside.host && inside.body === 'none' && inside.over === 'auto' && inside.tall && !evil[1] && bg === 'rgb(247, 239, 223)' && y0 === 700 && after.y === 700 && after.body === 'block' && !after.left);
    note('readerCleanOk', /Poranek na sawannie/.test(txt) && /13\. Sawanna/.test(txt) && !/REKLAMA/.test(txt) && /min czytania|min read/.test(txt));
    const c = await go('csp'); await until(() => c.article); await api.toggleReader(w); await wait(500);
    const styled = await c.view.webContents.executeJavaScript("getComputedStyle(document.documentElement).getPropertyValue('--savanna-reader-bg').trim()");
    await shot(w, '72-reader-csp');
    c.view.webContents.loadURL(base + 'krotka'); await loaded(c.view.webContents); await wait(700);
    note('readerCsp', { styled, article: c.article }); note('readerCspOk', !!styled && !c.article);
    w.closeTab(c);

    // ---- read later
    api.addToReading(a); api.addToReading(a, base + 'inna', 'Inny tekst'); await wait(200);
    const toast = await js("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent");
    const rl = w.addTab('savanna://reading/'); await loaded(rl.view.webContents);
    const page = (code) => rl.view.webContents.executeJavaScript(code);
    const n1 = await page("document.querySelectorAll('.hr').length"); await shot(w, '73-reading');
    await page("document.querySelector('.hr').click()"); await until(() => /inna$/.test(rl.view.webContents.getURL())); await wait(500);
    const left = api.readingList.unread(); rl.view.webContents.navigationHistory.goBack(); await wait(900);
    const n2 = await page("document.querySelectorAll('.hr').length"); await page("document.querySelector('[data-show=all]').click()"); await wait(200);
    const n3 = await page("document.querySelectorAll('.hr').length"); await page("document.querySelectorAll('.hr .rm')[1].click()"); await wait(300);
    const n4 = await page("document.querySelectorAll('.hr').length");
    note('reading', { toast, n1, left, n2, n3, n4 }); note('readingOk', !!toast && n1 === 2 && left === 1 && n2 === 1 && n3 === 2 && n4 === 1);

    // ---- picture-in-picture
    const f = await go('film'); await until(() => js("!document.getElementById('pipbtn').hidden"));
    const btn = await js("!document.getElementById('pipbtn').hidden");
    const pip = await Promise.race([api.togglePip(f), wait(5000).then(() => 'timeout')]);
    const on = await f.view.webContents.executeJavaScript('!!document.pictureInPictureElement');
    if (on) await Promise.race([api.togglePip(f), wait(3000)]);
    const off = await f.view.webContents.executeJavaScript('!document.pictureInPictureElement');
    note('pip', { btn, pip, on, off }); note('pipOk', btn && pip === 'on' && on && off);
    w.closeTab(f);

    // ---- the whole page as one picture: every band in its place, no seams, scroll position kept
    const d = await go('dluga'), dw = d.view.webContents; await dw.executeJavaScript('scrollTo(0, 900)');
    const png = await api.saveShot(d, true); const im = png && nativeImage.createFromPath(png), sz = im && im.getSize(), bm = im && im.toBitmap();
    const scale = sz ? sz.height / 7000 : 0, reds = [];
    if (bm) for (let i = 0; i < 14; i++) reds.push(bm[(Math.round((i * 500 + 300) * scale) * sz.width + 300) * 4 + 2]);
    note('fullShot', { png: png && png.split('/').pop(), sz, reds, y: await dw.executeJavaScript('scrollY'), listed: api.downloads ? api.downloads[0].name : null });
    note('fullShotOk', !!png && sz.height >= 7000 && reds[13] > 150 && reds.every((r, i) => Math.abs(r - reds[0] - i * (reds[13] - reds[0]) / 13) < 4) && (await dw.executeJavaScript('scrollY')) === 900 && !/[:/]/.test(png.split('/').pop()));
    const vis = await api.saveShot(d, false); note('visibleShotOk', !!vis && nativeImage.createFromPath(vis).getSize().height < 2000);
    await shot(w, '74-saved');
  } finally { srv.close(); }
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
