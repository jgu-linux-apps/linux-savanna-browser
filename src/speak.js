'use strict';
// "Read aloud": takes the text of a page (or a selection) sentence by sentence, has it spoken (speech.js), plays it in the
// toolbar and marks the sentence in the page. One reading at a time in the whole browser.
const speech = require('./speech');
const WORLD = 1002;   // the reader's isolated world: its article is in a closed shadow root that only this world can reach
const NAME = 'savanna-speak';
const MARK_CSS = `::highlight(${NAME}) { background-color: #ffd866; color: #1d1930; }`;
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

let H = null, cur = null, seq = 0;   // H: {settings, set, detect, baseLang, uiLang, tell, liveWc, t}
const init = (h) => { H = h; };

// ---------------------------------------------------------------- text -> sentences: [start, end] pairs in a string.
// Longer ones are cut at a comma or a space, so that the first sound comes soon
function sentences(text, lang) {
  let seg; try { seg = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' }); } catch { seg = new Intl.Segmenter(undefined, { granularity: 'sentence' }); }
  const out = [];
  for (const { segment, index } of seg.segment(text)) {
    const last = out[out.length - 1];
    // "np. ", "dr ", "2." are not sentences, nor is what goes on with a small letter or a number ("godz. 17.00")
    if (last && (last[1] - last[0] < 25 || segment.trim().length < 4 || (!/\n\s*$/.test(text.slice(last[0], last[1])) && /^\s*[\p{Ll}\d]/u.test(segment))) && last[1] - last[0] + segment.length < 330) last[1] = index + segment.length; else out.push([index, index + segment.length]);
  }
  const cut = [];
  for (let [a, b] of out) {
    while (b - a > 330) {
      const part = text.slice(a, a + 330); let at = -1;
      for (const re of [/[,;:–—)](?=\s)[^,;:–—)]*$/, /\s\S*$/]) { const m = re.exec(part); if (m && m.index > 80) { at = m.index + 1; break; } }
      if (at < 0) at = 330; cut.push([a, a + at]); a += at;
    }
    cut.push([a, b]);
  }
  return cut.filter(([a, b]) => /[\p{L}\p{N}]/u.test(text.slice(a, b)));
}

// ---- turned into text and run inside the page
/* eslint-disable no-undef */
function pageCollect(sentences, lang, css) {
  const rd = globalThis.__reader && globalThis.__reader.box;
  let root = rd;
  if (!root) {
    const big = [...document.querySelectorAll('main, [role=main], article')].map((e) => [e, (e.innerText || '').length]).sort((a, b) => b[1] - a[1])[0];
    root = big && big[1] > 400 ? big[0] : document.body;
  }
  if (!root) return null;
  const SKIP = 'script,style,noscript,template,textarea,select,button,input,nav,aside,footer,pre,svg,math,iframe,object,video,audio,canvas,sup,[aria-hidden=true],[role=navigation],[role=button],[role=search],[contenteditable=true]' + (rd ? ',header p' : '');
  const items = []; let nodes = [], blocks = 0, seen = 0;
  const flush = () => {
    const list = nodes; nodes = [];
    const text = list.map((x) => (x ? x.data : '\n')).join('');
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const starts = []; let p = 0; for (const x of list) { starts.push(p); p += x ? x.data.length : 1; }
    const at = (pos, end) => { for (let i = list.length - 1; i >= 0; i--) if (list[i] && (end ? starts[i] < pos : starts[i] <= pos)) return [list[i], Math.min(pos - starts[i], list[i].data.length)]; return null; };
    for (let [a, b] of sentences(text, lang)) {
      while (a < b && /\s/.test(text[a])) a++; while (b > a && /\s/.test(text[b - 1])) b--;
      const s = at(a), e = at(b, true); if (s && e) items.push({ t: text.slice(a, b).replace(/\s+/g, ' '), b: blocks, s, e });
    }
    blocks++;
  };
  const walk = (el) => {
    for (const n of el.childNodes) {
      if (items.length > 4000 || ++seen > 60000) return;
      if (n.nodeType === 3) { if (n.data) nodes.push(n); continue; }
      if (n.nodeType !== 1) continue;
      if (n.nodeName === 'BR') { nodes.push(null); continue; }
      if (n.matches(SKIP)) continue;
      const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const inline = /^(inline|contents|ruby)/.test(cs.display);
      if (!inline) flush(); walk(n); if (!inline) flush();
    }
  };
  walk(root); flush();
  if (!items.length) return null;
  const range = (i) => { const x = items[i], r = document.createRange(); try { r.setStart(x.s[0], x.s[1]); r.setEnd(x.e[0], x.e[1]); return r; } catch { return null; } };
  let hands = 0; const moved = () => { hands = Date.now(); };
  for (const ev of ['wheel', 'touchmove']) addEventListener(ev, moved, { passive: true, capture: true });
  if (globalThis.__speak) globalThis.__speak.end();
  // a sheet of the page itself: rules from insertCSS do not reach ::highlight. The reader has the rule in its own sheet.
  const sheet = new CSSStyleSheet(); sheet.replaceSync(css);
  globalThis.__speak = {
    mark(i) {
      const r = range(i); if (!r) return false;
      if (!rd && !document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      CSS.highlights.set('savanna-speak', new Highlight(r));
      const out = () => { const b = r.getBoundingClientRect(); return b.height && (b.top < 60 || b.bottom > innerHeight - 90) ? b : null; };
      if (Date.now() - hands > 8000 && out()) {   // the user looks at something else: do not pull the page away
        const e = r.startContainer.parentElement; if (e && !rd) e.scrollIntoView({ block: 'nearest' });
        const b = out(); if (b) scrollBy({ top: b.top - innerHeight * 0.3, behavior: 'smooth' });
      }
      return true;
    },
    end() { CSS.highlights.delete('savanna-speak'); document.adoptedStyleSheets = [...document.adoptedStyleSheets].filter((x) => x !== sheet); for (const ev of ['wheel', 'touchmove']) removeEventListener(ev, moved, { capture: true }); globalThis.__speak = null; },
  };
  // begin where the user is, when the page is already scrolled
  let from = 0;
  if (scrollY > 200) { const i = items.findIndex((_x, k) => { const r = range(k), b = r && r.getBoundingClientRect(); return b && b.height && b.top > 0; }); if (i > 0) from = i; }
  return { from, items: items.map((x) => ({ t: x.t, b: x.b })) };
}
/* eslint-enable no-undef */
const inPage = (wc, code) => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);

// ---------------------------------------------------------------- one reading
// cur: {id, w, tab, wc, page, items, i, voice, state: 'load' | 'play' | 'pause', part, sounds: Map(i -> Promise), abort}
const voiceFor = (lang) => { const l = speech.voicesFor(lang), want = (H.settings.speakVoices || {})[lang]; return l.find((v) => v.id === want) || l[0] || null; };
const rate = () => (RATES.includes(H.settings.speakRate) ? H.settings.speakRate : 1);
function show() {
  const c = cur; if (!c) return;
  c.w.ui('speak', { state: c.state, part: c.part == null ? null : Math.round(c.part * 100), rate: rate(), rates: RATES, name: c.voice.name, voice: c.voice.id, voices: speech.voicesFor(c.voice.lang).map((v) => ({ id: v.id, name: v.name, sex: v.sex, mb: speech.hasVoice(v) ? 0 : Math.round(speech.missing(v) / 1e6) })), size: Math.round((c.size || 0) / 1e6) });
}
function stop() {
  const c = cur; if (!c) return; cur = null;
  if (c.abort) c.abort.abort();
  if (!c.w.base.isDestroyed()) c.w.ui('speak', null);
  if (c.page && !c.wc.isDestroyed()) inPage(c.wc, 'globalThis.__speak && globalThis.__speak.end()').catch(() => {});
}
async function start(tab, { text = null } = {}) {
  stop();
  const wc = H.liveWc(tab); if (!wc) return false;
  let items, from = 0, page = false, lang;
  if (text) {
    lang = H.detect(text);
    items = text.split(/\n\s*\n|\r?\n/).flatMap((p, b) => sentences(p, lang).map(([x, y]) => ({ t: p.slice(x, y).replace(/\s+/g, ' ').trim(), b })));
  } else {
    const sample = await inPage(wc, "(() => { const r = globalThis.__reader && globalThis.__reader.box, e = r || document.body; return e ? [(r ? r.textContent : e.innerText || '').slice(0, 4000), document.documentElement.lang || ''] : ['', '']; })()").catch(() => ['', '']);
    lang = H.detect(sample[0]) || H.baseLang(sample[1]);
    const got = await inPage(wc, `(${pageCollect})(${sentences}, ${JSON.stringify(lang || '')}, ${JSON.stringify(MARK_CSS)})`).catch((e) => { console.warn('[speak]', e.message); return null; });
    if (got) { ({ items, from } = got); page = true; }
  }
  if (!items || !items.length) { H.tell(tab, H.t('spNone'), H.t('spNoneHint')); return false; }
  lang = lang || H.uiLang();
  const voice = voiceFor(lang);
  if (!voice) { if (page) inPage(wc, 'globalThis.__speak && globalThis.__speak.end()').catch(() => {}); H.tell(tab, H.t('spNoVoice'), H.t('spNoVoiceHint')); return false; }
  if (cur) stop();
  cur = { id: ++seq, w: tab.win, tab, wc, page, items, i: from, voice, state: 'load', part: null, sounds: new Map() };
  return play(from);
}
function sound(c, i) {
  if (!c.sounds.has(i)) { const p = speech.say(c.voice.id, c.items[i].t); p.catch(() => {}); c.sounds.set(i, p); }
  return c.sounds.get(i);
}
async function play(i) {
  const c = cur; if (!c) return false;
  if (i >= c.items.length) { stop(); return true; }
  c.i = Math.max(0, i); const turn = (c.turn = ++seq);
  const mine = () => cur === c && c.turn === turn;
  const paused = c.state === 'pause';
  try {
    if (speech.missing(c.voice)) {
      c.state = 'load'; c.part = 0; c.size = speech.missing(c.voice); c.abort = new AbortController(); show();
      let last = 0;
      await speech.install(c.voice, (p) => { if (mine() && p - last > 0.01) { last = p; c.part = p; show(); } }, c.abort.signal);
      if (!mine()) return false; c.part = null; c.abort = null;
    }
    if (!paused) c.state = 'play'; show();
    const wav = await sound(c, c.i); if (!mine()) return false;
    if (c.page) inPage(c.wc, `globalThis.__speak && globalThis.__speak.mark(${c.i})`).catch(() => {});
    c.w.ui('speakPlay', { turn, wav, rate: rate(), hold: c.state === 'pause', title: c.w.isPrivate ? 'Savanna' : String(c.tab.title || 'Savanna') });
    for (const k of [...c.sounds.keys()]) if (k < c.i - 1 || k > c.i + 2) c.sounds.delete(k);
    for (const k of [c.i + 1, c.i + 2]) if (k < c.items.length) sound(c, k);
    return true;
  } catch (e) {
    if (!mine()) return false;
    console.warn('[speak]', e.message); const tab = c.tab; stop();
    H.tell(tab, H.t('spFail'), H.t(e.message === 'checksum' ? 'spBadFile' : /HTTP|net::|fetch/i.test(e.message) ? 'spOffline' : 'spFailHint'));
    return false;
  }
}
// ---- buttons
function act(w, what, arg) {
  const c = cur; if (!c || c.w !== w) return;
  if (what === 'stop') return stop();
  if (what === 'ended') { if (arg === c.turn && c.state !== 'load') { if (c.state === 'pause') c.state = 'play'; play(c.i + 1); } return; }
  if (what === 'state') { if (c.state !== 'load' && ['play', 'pause'].includes(arg) && c.state !== arg) { c.state = arg; show(); } return; }
  if (what === 'rate' && RATES.includes(arg)) { H.set({ speakRate: arg }); return show(); }
  if (what === 'voice') { const v = speech.voice(String(arg)); if (!v || v.lang !== c.voice.lang || v === c.voice) return; if (c.abort) c.abort.abort(); H.set({ speakVoices: Object.assign({}, H.settings.speakVoices, { [v.lang]: v.id }) }); c.voice = v; c.part = null; c.sounds.clear(); return play(c.i); }
  if (c.state === 'load') return;
  if (what === 'next') { const k = c.items.findIndex((x) => x.b > c.items[c.i].b); return play(k < 0 ? c.items.length : k); }
  if (what === 'prev') { const b = c.items[c.i].b, first = c.items.findIndex((x) => x.b === b); return play(c.i > first ? first : Math.max(0, c.items.findIndex((x) => x.b === (c.items[first - 1] || { b }).b))); }
}
const isReading = (tab) => !!cur && cur.tab === tab;
const tabGone = (tab) => { if (isReading(tab)) stop(); };
const windowGone = (w) => { if (cur && cur.w === w) stop(); };
module.exports = { init, start, stop, act, isReading, tabGone, windowGone, sentences, RATES, get current() { return cur; } };
