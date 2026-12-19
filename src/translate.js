'use strict';
// Translator (Safari/Chrome-like): selected text and whole pages.
// Engines:
//  - local: Bergamot (Mozilla Firefox Translations) in a Node worker thread. Models are downloaded on demand from
//    Mozilla's model registry (Remote Settings) into <userData>/translations and checked against their SHA-256.
//    Nothing leaves the computer except the model download itself.
//  - google: Google Translate's public web endpoint (the text is sent to Google).
//  - deepl: DeepL API with the user's own key (kept in the GNOME keyring).
//  - libre: a LibreTranslate server chosen by the user.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');

const RS = 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records';
const CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';
const WEEK = 7 * 24 * 3600 * 1000;
// Mozilla's attachment CDN answers 406 to Chrome-like user agents. Chromium's net.fetch always sends the session's
// (Chrome-like) user agent, so model requests go through Node's own fetch and name Savanna plainly.
const mozFetch = (url) => globalThis.fetch(url, { headers: { 'User-Agent': ctx.ua || 'linux-savanna-browser' } });
const IDLE_MS = 3 * 60 * 1000;   // the worker (and its ~100-300 MB of models) goes away after this much idle time

let ctx = null;   // { dir, fetch, keyring, settings, uiLang, fixture }
function init(c) { ctx = c; }
const modelsDir = () => ctx.dir;

// ---------------------------------------------------------------- language detection
// Script first (Cyrillic, Greek, CJK…), then common short words for Latin-script languages. Good enough to decide
// whether to offer a page translation; the page's own lang attribute is used when the text says nothing clear.
const STOP = {
  en: 'the and of to in is that for it with as was on are be this by you not or have from at which but they his her an were has their will can would there what all been one more when who about we if your our',
  pl: 'i w na się nie z do że to jest jak po o co ale przez dla od jego tak już czy tylko jako może są być który która które ich także oraz przy będzie lub tego tym ten też gdy jednak',
  de: 'der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie einem über einen so zum war haben nur oder aber vor zur bis mehr durch',
  fr: 'de la le et les des en un du une que est pour qui dans par plus pas au sur ne se ce il sont avec ou à son elle nous vous mais été cette aux ont leur comme',
  es: 'de la que el en y los del se las por un para con no una su al es lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde',
  it: 'di e il la che è per un in non una sono del della le si da con i al ha come anche più ma lo nel alla dei gli questo delle o se essere',
  pt: 'de a o que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito nos já está também',
  nl: 'de en van het een in is dat op te zijn met voor niet aan er die ook als bij of om maar door wordt dan naar uit worden nog heeft hij deze kan over',
  cs: 'a se na je v že to s z do o ve jako pro ale by jsou jak tak po k od být které který která také jeho není při jejich už jen nebo',
  sk: 'a sa na je v že to s z do o vo ako pre ale by sú tak po k od byť ktoré ktorý ktorá tiež jeho nie pri ich už len alebo',
  sv: 'och i att det som en på är av för med den till inte har de om ett var men jag kan så från vi eller vid sig',
  da: 'og i at det er en til på af for med den de ikke som har der et var om kan vi men jeg fra så eller',
  nb: 'og i det som en på er av for med til ikke har de at den et var om kan vi men jeg fra så eller',
  fi: 'ja on ei että se oli hän mutta kun myös tai ovat ole kuin jos sen niin mitä joka olla',
  hu: 'a az és hogy nem is egy meg van de csak mint már el ki volt ha még vagy azt ez sem',
  ro: 'și de la în a cu pe nu care este din o un pentru mai ca se sau sunt fost dar',
  tr: 've bir bu da de için ile çok ne daha gibi olarak var ama en mi o sonra kadar',
  hr: 'i je u na da se su za od ne s koji kao što ili iz ali bi biti sve',
  sl: 'in je v na da se so za od ne s ki kot ali iz pa bi biti tudi',
  et: 'ja on ei et see oli ta kui ka aga või nad mis',
  lv: 'un ir ka no ar par uz kā arī to tas bet vai',
  lt: 'ir yra kad su į iš kaip bet tai jo ar už',
  ca: 'de la el i que en a les del un per una amb no es els al com més però',
  id: 'yang dan di ini itu dengan untuk dari tidak dalam akan pada juga ke ada',
};
const STOPSETS = Object.fromEntries(Object.entries(STOP).map(([k, v]) => [k, new Set(v.split(' '))]));

function detect(text) {
  const s = String(text || '').slice(0, 4000);
  const count = (re) => (s.match(re) || []).length;
  const letters = count(/\p{L}/gu);
  if (letters < 12) return '';
  const scripts = [
    ['ja', count(/[぀-ヿ]/g)], ['ko', count(/[가-힯]/g)], ['zh', count(/[一-鿿]/g)],
    ['el', count(/[Ͱ-Ͽ]/g)], ['he', count(/[֐-׿]/g)], ['ar', count(/[؀-ۿ]/g)],
    ['hi', count(/[ऀ-ॿ]/g)], ['th', count(/[฀-๿]/g)], ['cyr', count(/[Ѐ-ӿ]/g)],
  ];
  const kana = scripts[0][1];
  if (kana > letters * 0.05) return 'ja';
  for (const [code, n] of scripts) {
    if (n < letters * 0.3) continue;
    if (code !== 'cyr') return code;
    if (/[їєіґ]/i.test(s)) return 'uk';
    if (/[ўі]/i.test(s) && !/[ъ]/.test(s)) return 'be';
    if (/[ъ]/.test(s) && !/[ыэё]/.test(s)) return 'bg';
    return 'ru';
  }
  const words = s.toLowerCase().match(/\p{L}+/gu) || [];
  if (words.length < 4) return '';
  let best = '', bestN = 0, second = 0;
  for (const [code, set] of Object.entries(STOPSETS)) {
    let n = 0;
    for (const w of words) if (set.has(w)) n++;
    if (code === 'pl' && /[ąęłńśźż]/.test(s)) n += words.length * 0.05;
    if (code === 'cs' && /[ěřů]/.test(s)) n += words.length * 0.05;
    if (code === 'de' && /ß/.test(s)) n += words.length * 0.02;
    if (n > bestN) { second = bestN; bestN = n; best = code; } else if (n > second) second = n;
  }
  if (bestN < Math.max(2, words.length * 0.08) || bestN < second * 1.25) return '';
  return best;
}
// "en-US" -> "en", "nn"/"no" -> "nb", "zh-Hant" stays "zh"
function baseLang(code) {
  const c = String(code || '').trim().toLowerCase().split(/[-_]/)[0];
  if (c === 'no' || c === 'nn') return 'nb';
  return /^[a-z]{2,3}$/.test(c) ? c : '';
}

// ---------------------------------------------------------------- local engine: model registry
let registry = null;   // Map "from-to" -> { from, to, version, files: { model, lex, vocab | srcvocab+trgvocab } }
let registryP = null;
const vnum = (v) => String(v).split('.').map((x) => x.padStart(5, '0')).join('.');

function buildRegistry(records) {
  const groups = new Map();
  for (const r of records) {
    if (!r || r.filter_expression || !/^\d+(\.\d+)*$/.test(String(r.version || '')) || !r.attachment) continue;
    const key = `${r.fromLang}-${r.toLang}`, v = String(r.version);
    if (!groups.has(key)) groups.set(key, new Map());
    const g = groups.get(key);
    if (!g.has(v)) g.set(v, { from: r.fromLang, to: r.toLang, version: v, files: {} });
    g.get(v).files[r.fileType] = { location: r.attachment.location, hash: r.attachment.hash, size: r.attachment.size };
  }
  const out = new Map();
  for (const [key, g] of groups) {
    const ok = [...g.values()].filter((e) => e.files.model && e.files.lex && (e.files.vocab || (e.files.srcvocab && e.files.trgvocab)))
      .sort((a, b) => (vnum(a.version) < vnum(b.version) ? 1 : -1));
    if (ok.length) out.set(key, ok[0]);
  }
  return out;
}

// SAVANNA_TRANSLATE_FIXTURE=<dir with enpl/{model,lex,vocab}…>: offline models for UI tests
function fixtureRegistry() {
  const out = new Map();
  for (const d of fs.readdirSync(ctx.fixture)) {
    const m = /^([a-z]{2,3})([a-z]{2,3})$/.exec(d);
    if (!m || !fs.existsSync(path.join(ctx.fixture, d, 'model'))) continue;
    const files = {};
    for (const f of ['model', 'lex', 'vocab']) files[f] = { fixture: path.join(ctx.fixture, d, f), size: fs.statSync(path.join(ctx.fixture, d, f)).size };
    out.set(`${m[1]}-${m[2]}`, { from: m[1], to: m[2], version: 'fixture', files });
  }
  return out;
}

async function loadRegistry() {
  if (registry) return registry;
  if (registryP) return registryP;
  registryP = (async () => {
    if (ctx.fixture) return (registry = fixtureRegistry());
    const file = path.join(modelsDir(), 'registry.json');
    let cached = null;
    try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (!cached || Date.now() - cached.fetched > WEEK) {
      try {
        const r = await mozFetch(RS);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const data = (await r.json()).data;
        if (!Array.isArray(data) || !data.length) throw new Error('empty registry');
        cached = { fetched: Date.now(), records: data.map((x) => ({ fromLang: x.fromLang, toLang: x.toLang, version: x.version, fileType: x.fileType, filter_expression: x.filter_expression || '', attachment: x.attachment && { location: x.attachment.location, hash: x.attachment.hash, size: x.attachment.size } })) };
        fs.mkdirSync(modelsDir(), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(cached));
      } catch (e) {
        if (!cached) throw new Error('registry: ' + e.message);
      }
    }
    return (registry = buildRegistry(cached.records));
  })().finally(() => { registryP = null; });
  return registryP;
}

// the chain of models for from -> to: direct, or through English
async function route(from, to) {
  const reg = await loadRegistry();
  if (from === to) return [];
  if (reg.has(`${from}-${to}`)) return [reg.get(`${from}-${to}`)];
  if (from !== 'en' && to !== 'en' && reg.has(`${from}-en`) && reg.has(`en-${to}`)) return [reg.get(`${from}-en`), reg.get(`en-${to}`)];
  return null;
}
async function localLanguages() {
  const reg = await loadRegistry();
  const from = new Set(), to = new Set();
  for (const e of reg.values()) { from.add(e.from); to.add(e.to); }
  // everything that reaches English can also go to every language English reaches
  return { from: [...from], to: [...to] };
}

const pairDir = (e) => path.join(modelsDir(), `${e.from}-${e.to}`, e.version);
const pairFiles = (e) => Object.keys(e.files);
function isDownloaded(e) {
  if (e.version === 'fixture') return true;
  return pairFiles(e).every((f) => fs.existsSync(path.join(pairDir(e), f)));
}

const downloads = new Map();   // "from-to" -> Promise
function download(e, onProgress) {
  const key = `${e.from}-${e.to}`;
  if (isDownloaded(e)) return Promise.resolve();
  if (downloads.has(key)) return downloads.get(key);
  const total = pairFiles(e).reduce((n, f) => n + (e.files[f].size || 0), 0);
  let got = 0;
  const p = (async () => {
    const dir = pairDir(e);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of pairFiles(e)) {
      const dest = path.join(dir, f);
      if (fs.existsSync(dest)) { got += e.files[f].size || 0; continue; }
      const r = await mozFetch(CDN + e.files[f].location);
      if (!r.ok || !r.body) throw new Error('download HTTP ' + r.status);
      const hash = crypto.createHash('sha256');
      const chunks = [];
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const b = Buffer.from(value);
        chunks.push(b); hash.update(b); got += b.length;
        if (onProgress) onProgress({ pair: key, got, total });
      }
      if (hash.digest('hex') !== e.files[f].hash) throw new Error('checksum mismatch: ' + f);
      fs.writeFileSync(dest + '.part', Buffer.concat(chunks));
      fs.renameSync(dest + '.part', dest);
    }
    // older versions of this pair are no longer needed
    try { for (const v of fs.readdirSync(path.dirname(dir))) if (v !== e.version) fs.rmSync(path.join(path.dirname(dir), v), { recursive: true, force: true }); } catch {}
  })().finally(() => downloads.delete(key));
  downloads.set(key, p);
  return p;
}

function installedModels() {
  const out = [];
  try {
    for (const pair of fs.readdirSync(modelsDir())) {
      if (!/^[a-z]{2,3}-[a-z]{2,3}$/.test(pair)) continue;
      let size = 0;
      const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else size += fs.statSync(p).size; } };
      walk(path.join(modelsDir(), pair));
      if (size) out.push({ pair, size });
    }
  } catch {}
  return out;
}
function removeModel(pair) {
  if (!/^[a-z]{2,3}-[a-z]{2,3}$/.test(pair)) return;
  stopWorker();   // a loaded model may come from these files
  fs.rmSync(path.join(modelsDir(), pair), { recursive: true, force: true });
}

// ---------------------------------------------------------------- local engine: the Bergamot worker
let worker = null, workerReady = null, idleTimer = null, seq = 0;
const pending = new Map();
const loaded = new Set();

function stopWorker() {
  clearTimeout(idleTimer);
  if (worker) { try { worker.terminate(); } catch {} }
  worker = null; workerReady = null; loaded.clear();
  for (const [, p] of pending) p.reject(new Error('translator stopped'));
  pending.clear();
}
function call(name, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, name, args });
  });
}
function startWorker() {
  if (workerReady) return workerReady;
  worker = new Worker(path.join(__dirname, 'vendor', 'bergamot', 'translator-worker.js'));
  worker.on('message', (m) => {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message || 'translation failed')); else p.resolve(m.result);
  });
  worker.on('error', (e) => { console.warn('[translate] worker error', e && e.message); stopWorker(); });
  worker.on('exit', () => { if (worker) stopWorker(); });
  workerReady = call('initialize', { cacheSize: 0 });
  return workerReady;
}
// the worker goes away only after IDLE_MS without any request in flight (a long page can take minutes)
function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (pending.size || downloads.size) touch(); else stopWorker(); }, IDLE_MS);
}
const read = (e, f) => {
  const file = e.version === 'fixture' ? e.files[f].fixture : path.join(pairDir(e), f);
  const b = fs.readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

async function localTranslate(texts, from, to, html, onProgress) {
  const chain = await route(from, to);
  if (!chain) throw Object.assign(new Error('unsupported pair'), { code: 'unsupported' });
  if (!chain.length) return texts.slice();
  clearTimeout(idleTimer);
  for (const e of chain) await download(e, onProgress);
  await startWorker();
  for (const e of chain) {
    const key = `${e.from}-${e.to}`;
    if (loaded.has(key)) continue;
    const vocabs = e.files.vocab ? [read(e, 'vocab')] : [read(e, 'srcvocab'), read(e, 'trgvocab')];
    await call('loadTranslationModel', { from: e.from, to: e.to }, { model: read(e, 'model'), shortlist: read(e, 'lex'), vocabs });
    loaded.add(key);
  }
  touch();
  const res = await call('translate', { models: chain.map((e) => ({ from: e.from, to: e.to })), texts: texts.map((text) => ({ text, html: !!html })) });
  touch();
  return res.map((r) => r.target.text);
}

// ---------------------------------------------------------------- online engines
// the batch is cut into requests of at most `max` characters / `n` texts
function batches(texts, max, n) {
  const out = []; let cur = [], len = 0;
  texts.forEach((t, i) => {
    if (cur.length && (len + t.length > max || cur.length >= n)) { out.push(cur); cur = []; len = 0; }
    cur.push(i); len += t.length;
  });
  if (cur.length) out.push(cur);
  return out;
}

async function google(texts, from, to, html) {
  const out = new Array(texts.length);
  for (const b of batches(texts, 4500, 100)) {
    const body = new URLSearchParams();
    for (const i of b) body.append('q', texts[i]);
    const url = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${encodeURIComponent(from || 'auto')}&tl=${encodeURIComponent(to)}&format=${html ? 'html' : 'text'}`;
    const r = await ctx.fetch(url, { method: 'POST', body: body.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' } });
    if (!r.ok) throw new Error('Google HTTP ' + r.status);
    let data = await r.json();
    if (!Array.isArray(data)) data = [data];
    if (b.length === 1 && data.length === 2 && typeof data[0] === 'string' && typeof data[1] === 'string' && /^[a-z-]{2,7}$/i.test(data[1]) && !html) data = [data];   // [text, lang] for a single q
    b.forEach((i, k) => { const v = data[k]; out[i] = Array.isArray(v) ? v[0] : String(v ?? ''); });
  }
  return out;
}

const DEEPL_TARGET = { en: 'EN-GB', pt: 'PT-PT', zh: 'ZH-HANS', nb: 'NB' };
async function deepl(texts, from, to, html) {
  const key = await ctx.keyring.getKey('deepl-key').catch(() => null);
  if (!key) throw Object.assign(new Error('no DeepL key'), { code: 'nokey' });
  const host = /:fx$/.test(key) ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const out = new Array(texts.length);
  for (const b of batches(texts, 100000, 50)) {
    const body = { text: b.map((i) => texts[i]), target_lang: DEEPL_TARGET[to] || to.toUpperCase() };
    if (from) body.source_lang = from.toUpperCase();
    if (html) body.tag_handling = 'html';
    const r = await ctx.fetch(host + '/v2/translate', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: 'DeepL-Auth-Key ' + key } });
    if (r.status === 403) throw Object.assign(new Error('DeepL: wrong key'), { code: 'nokey' });
    if (!r.ok) throw new Error('DeepL HTTP ' + r.status);
    const data = await r.json();
    b.forEach((i, k) => { out[i] = data.translations[k].text; });
  }
  return out;
}

async function libre(texts, from, to, html) {
  const base = String(ctx.settings.libreUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw Object.assign(new Error('no LibreTranslate server'), { code: 'nokey' });
  const key = await ctx.keyring.getKey('libre-key').catch(() => null);
  const out = new Array(texts.length);
  for (const b of batches(texts, 20000, 50)) {
    const body = { q: b.map((i) => texts[i]), source: from || 'auto', target: to, format: html ? 'html' : 'text' };
    if (key) body.api_key = key;
    const r = await ctx.fetch(base + '/translate', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    if (!r.ok) throw new Error('LibreTranslate HTTP ' + r.status);
    const data = await r.json();
    const list = Array.isArray(data.translatedText) ? data.translatedText : [data.translatedText];
    b.forEach((i, k) => { out[i] = list[k]; });
  }
  return out;
}

// ---------------------------------------------------------------- public API
const ENGINES = ['local', 'google', 'deepl', 'libre'];
const engine = () => (ENGINES.includes(ctx.settings.translateEngine) ? ctx.settings.translateEngine : 'local');
const isOnline = () => engine() !== 'local';
function targetLang() {
  const t = ctx.settings.translateTo;
  return t && t !== 'auto' ? t : ctx.uiLang();
}

// texts: strings; html: whether they carry inline markup. Returns translated strings in the same order.
async function translate(texts, { from, to, html = false, onProgress } = {}) {
  to = to || targetLang();
  const list = texts.map((x) => String(x ?? ''));
  if (!list.length) return [];
  switch (engine()) {
    case 'google': return google(list, from, to, html);
    case 'deepl': return deepl(list, from, to, html);
    case 'libre': return libre(list, from, to, html);
    default:
      if (!from) throw Object.assign(new Error('unknown language'), { code: 'unknown' });
      return localTranslate(list, from, to, html, onProgress);
  }
}

// Can the current engine translate from -> to? (online engines: assume yes)
async function supports(from, to) {
  if (isOnline()) return !!to;
  if (!from || !to) return false;
  try { return !!(await route(from, to)); } catch { return false; }
}

// for the popovers and the settings page
const COMMON = ['en', 'pl', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'cs', 'sk', 'uk', 'ru', 'sv', 'da', 'nb', 'fi', 'hu', 'ro', 'bg', 'el', 'tr', 'lt', 'lv', 'et', 'sl', 'hr', 'ja', 'zh', 'ko', 'ar', 'he', 'hi', 'id', 'ca'];
async function languages() {
  let codes = COMMON;
  if (!isOnline()) {
    try { const l = await localLanguages(); codes = [...new Set([...l.from, ...l.to])]; } catch {}
  }
  let names = null;
  try { names = new Intl.DisplayNames([ctx.uiLang()], { type: 'language' }); } catch {}
  const name = (c) => { try { const n = names ? names.of(c) : c; return n && n !== c ? n : c; } catch { return c; } };
  return codes.map((code) => ({ code, name: name(code) })).sort((a, b) => a.name.localeCompare(b.name, ctx.uiLang()));
}
function langName(code) {
  try { const n = new Intl.DisplayNames([ctx.uiLang()], { type: 'language' }).of(code); return n || code; } catch { return code; }
}

module.exports = {
  init, detect, baseLang, translate, supports, languages, langName, targetLang, engine, isOnline,
  installedModels, removeModel, stop: stopWorker, ENGINES,
  _test: { buildRegistry, batches },
};
