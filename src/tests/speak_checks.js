'use strict';
// 0.9.2: read aloud with the real speech program (files from .cache/speech, served locally): player, marked text, voices, stopping.
const http = require('http'), fs = require('fs'), path = require('path');
const CACHE = path.join(__dirname, '..', '..', '.cache', 'speech');
const P = ['Sawanna budzi się o świcie. Trawy są mokre od rosy.', 'Potem przychodzi wiatr i niesie zapach deszczu, który spadnie dopiero wieczorem. Ptaki milkną.', 'Na końcu zostaje cisza oraz długi cień baobabu na czerwonej ziemi.'];
const ART = `<!doctype html><html lang="pl"><title>Poranek na sawannie</title><body><nav>MENU-REKLAMA</nav><article><h1>Poranek na sawannie</h1>${P.map((x) => `<p>${x}</p>`).join('')}${Array.from({ length: 8 }, (_, i) => `<p>Akapit numer ${i} jest tutaj tylko po to, żeby strona była artykułem i miała więcej tekstu niż menu, które ją otacza z każdej strony.</p>`).join('')}</article><aside>STOPKA-REKLAMA</aside></body></html>`;
const PAGES = { '/artykul': ART,
  '/': `<!doctype html><html lang="en"><title>Plain</title><body><nav>MENU</nav><main><h2>A plain page</h2><p>This page is <b>not</b> an article, but it has <span style="display:none">HIDDEN</span> some text that can be read to you.</p><ul><li>First thing on the list</li><li>Second thing</li></ul><button>BUTTON</button></main></body></html>`,
  '/de': '<!doctype html><html lang="de"><title>Deutsch</title><body><main><p>Das ist ein Text, der nicht gelesen werden kann, weil es für die Sprache noch keine Stimme gibt und das ist auch gut so.</p></main></body></html>', '/pusta': '<!doctype html><title>Pusta</title><body><button>x</button></body>' };

async function checks(api, { wait, note, shot, loaded }) {
  if (!fs.existsSync(path.join(CACHE, 'pl_PL-gosia-medium.onnx'))) { note('skipped', 'no .cache/speech'); return; }
  const { speech, speak } = api, w = [...api.wins].find((x) => !x.isPrivate), cw = w.chrome.webContents, js = (c) => cw.executeJavaScript(c);
  cw.setAudioMuted(true);
  const until = async (fn, ms = 15000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(60); return v; };
  let broken = true, slow = 0;
  const srv = http.createServer(async (q, s) => {
    const f = path.join(CACHE, path.basename(q.url));
    if (/^\/s\//.test(q.url)) { if (!fs.existsSync(f)) { s.statusCode = 404; return s.end(); } const b = fs.readFileSync(f); if (broken && /\.onnx$/.test(q.url)) b[99] ^= 1; for (let i = 0; i < b.length; i += 8e6) { s.write(b.subarray(i, i + 8e6)); if (slow) await wait(slow); } return s.end(); }
    s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(PAGES[q.url] || PAGES['/']);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`; process.env.SAVANNA_TEST_SPEECH = base + '/s';
  const go = async (p) => { const t = w.addTab(base + p); await loaded(t.view.webContents); return t; };
  const ask = () => js("document.getElementById('askpop').hidden ? '' : document.getElementById('askpop').innerText"), okAsk = async () => { await wait(600); await js("(document.querySelector('#askpop button.primary') || document.querySelector('#askpop button')).click()"); await wait(200); };
  const marked = (wc) => wc.executeJavaScriptInIsolatedWorld(1002, [{ code: "[...(CSS.highlights.get('savanna-speak') || [])].map((r) => r.toString()).join('|')" }]);
  // the mark must be seen, not only be there: count its yellow in a picture of the page
  const yellow = async (wc) => { const b = (await wc.capturePage()).toBitmap(); let k = 0; for (let i = 0; i < b.length; i += 4) if (b[i + 2] > 240 && Math.abs(b[i + 1] - 216) < 12 && Math.abs(b[i] - 102) < 25) k++; return k; };
  const bar = () => js("({ on: !document.getElementById('speak').hidden, text: document.getElementById('sprate').textContent, load: document.getElementById('speak').classList.contains('load'), t: voicePlayer.currentTime, paused: voicePlayer.paused, rate: voicePlayer.playbackRate })");
  try {
    const a = await go('/artykul'), wc = a.view.webContents; await until(() => js("!document.getElementById('spbtn').hidden"));
    // ---- a damaged download is refused with a message
    await js("document.getElementById('spbtn').click()"); const bad = await until(ask); note('badFile', bad); note('badFileOk', /uszkodzony|damaged/.test(bad) && !speech.installed().some((v) => v.on) && !speak.current); await okAsk(); broken = false;
    // ---- first use: progress, then the article is read from the reader, sentence by sentence, without menu and adverts
    slow = 90; await js("document.getElementById('spbtn').click()"); const ld = await until(async () => { const b = await bar(); return b.load && /[1-9]\d?%/.test(b.text) && b; }); await shot(w, '95-speak-load'); slow = 0;
    await until(async () => (await bar()).t > 0.2, 30000); const c = speak.current, all = c.items.map((x) => x.t); const m0 = await marked(wc), y0 = await until(async () => { const y = await yellow(wc); return y > 1000 && y; }, 4000); await shot(w, '96-speak');
    note('start', { ld, all: all.slice(0, 6), m0, bar: await bar() });
    note('startOk', !!ld && y0 > 1000 && a.article.on && all[0] === 'Poranek na sawannie' && all.join(' ').includes(P[2]) && !/REKLAMA/.test(all.join()) && c.voice.id === 'pl_PL-gosia-medium' && c.items[c.i].t === m0);
    const seen = new Set(); await until(async () => { seen.add(await marked(wc)); return speak.current && speak.current.i >= 2; }, 20000); note('goesOnOk', speak.current.i >= 2 && seen.size >= 2);
    // ---- pause holds, continue goes on, paragraphs, speed
    await js("document.getElementById('spplay').click()"); await wait(200); const p1 = await bar(), i1 = speak.current.i; await wait(900); const p2 = await bar(); await js("document.getElementById('spplay').click()"); await until(async () => (await bar()).t > p2.t || speak.current.i > i1); const p3 = await bar();
    note('pause', { p1, p2, p3 }); note('pauseOk', p1.paused && p1.t === p2.t && !p3.paused);
    const b0 = speak.current.items[speak.current.i].b; await js("document.getElementById('spnext').click()"); await wait(300); const b1 = speak.current.items[speak.current.i].b; await js("document.getElementById('spprev').click()"); await wait(150); await js("document.getElementById('spprev').click()"); await wait(300); const b2 = speak.current.items[speak.current.i].b; note('jumpOk', b1 === b0 + 1 && b2 <= b1 - 1);
    await js("document.getElementById('sprate').click()"); await wait(300); await shot(w, '97-speak-pop'); await js("[...document.querySelectorAll('#sppop .seg button')].find((b) => /^1[.,]5/.test(b.textContent)).click()"); await wait(300); const r = await bar(); note('rateOk', r.rate === 1.5 && /1[.,]5×/.test(r.text) && api.settings.speakRate === 1.5);
    // ---- another voice: fetched, the same sentence again, remembered
    const iv = speak.current.i; await js("document.querySelector('#sppop [data-id=\"pl_PL-darkman-medium\"]').click()"); await until(async () => speak.current && speak.current.voice.name === 'Darkman' && speak.current.state === 'play' && (await bar()).t > 0.1, 20000); note('voiceOk', speak.current.voice.name === 'Darkman' && speak.current.i - iv <= 1 && api.settings.speakVoices.pl === 'pl_PL-darkman-medium' && await js("document.getElementById('sppop').hidden"));
    // ---- another tab in front: goes on; leaving the page: stops and nothing stays behind
    const other = await go('/pusta'); const i5 = speak.current.i; await until(() => speak.current && speak.current.i > i5); note('otherTabOk', !!speak.current && speak.current.i > i5 && w.active === other && !api.maySleep(a, Infinity, 0)); await js("document.getElementById('spstop').click()"); await wait(200); const mk = await marked(wc), b9 = await bar(); note('stopOk', !!speak.current === false && !mk && !b9.on && b9.paused);
    w.activate(a); await api.readAloud(w); await until(() => speak.current && speak.current.state === 'play'); wc.loadURL(base + '/'); await until(() => !speak.current); note('navStopOk', !speak.current); await loaded(wc);
    // ---- a page that is no article: its main part only, in English
    await api.readAloud(w); const en = speak.current; note('plain', en && en.items.map((x) => x.t)); await until(() => marked(wc)); note('plainOk', !!en && en.voice.lang === 'en' && en.items.map((x) => x.t).join('|') === 'A plain page|This page is not an article, but it has some text that can be read to you.|First thing on the list|Second thing' && !!(await marked(wc)) && !!(await until(async () => (await yellow(wc)) > 300, 4000))); await shot(w, '98-speak-page');
    // ---- a selection
    await api.readAloud(w, 'To jest zaznaczony fragment tekstu, który nie jest częścią artykułu.\n\nI drugi akapit.'); const sl = speak.current; note('selOk', !!sl && !sl.page && sl.voice.lang === 'pl' && sl.items.length === 2); speak.stop();
    // ---- no voice, nothing to read
    await go('/de'); await api.readAloud(w); const de = await until(ask); await okAsk(); await go('/pusta'); await api.readAloud(w); const no = await until(ask); await okAsk(); note('messages', { de, no }); note('messagesOk', /Brak głosu|No voice/.test(de) && /czego czytać|Nothing to read/.test(no) && !speak.current);
    // ---- closing the tab stops it; no sound files are left; the settings list the voices
    w.activate(a); await api.readAloud(w); await until(() => speak.current && speak.current.state === 'play'); w.closeTab(a); await wait(300); note('closeOk', !speak.current && !(await bar()).on); w.closeTab(other);
    speech.stop(); note('cleanOk', !speech.running && !fs.readdirSync(process.env.XDG_RUNTIME_DIR).some((x) => /savanna-speech/.test(x)));
    const st = w.addTab('savanna://settings/#speech'), sw = st.view.webContents; await loaded(sw); const rows = () => sw.executeJavaScript("[...document.querySelectorAll('#spcard [data-voice]')].map((r) => [r.dataset.voice, !!r.querySelector('.danger')])"); await until(async () => (await rows()).length === 9); const r0 = await rows(); await sw.executeJavaScript("document.getElementById('speech').scrollIntoView()"); await shot(w, '99-speak-settings');
    await sw.executeJavaScript("document.querySelector('#spcard [data-voice=\"pl_PL-gosia-medium\"] .danger').click()"); await until(async () => !(await rows())[0][1]); note('settings', r0); note('settingsOk', r0.filter((x) => x[1]).length === 3 && !(await rows())[0][1] && !speech.hasVoice(speech.voice('pl_PL-gosia-medium')));
  } finally { srv.close(); }
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
