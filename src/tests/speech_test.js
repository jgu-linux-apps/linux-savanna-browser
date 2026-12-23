'use strict';
// Read aloud: sentences, voice settings, and (when .cache/speech holds the files) a real installation and real speech.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { sentences } = require('../speak'), speech = require('../speech');
const cut = (t, l) => sentences(t, l).map(([a, b]) => t.slice(a, b));
assert.deepStrictEqual(cut('Ala ma kota, np. rudego. Dr Nowak przyszedł o 15.30.', 'pl').map((x) => x.trim()), ['Ala ma kota, np. rudego.', 'Dr Nowak przyszedł o 15.30.']);
assert.strictEqual(cut('Przerwa trwa od 23 grudnia 2026 r. godz. 17.00 do 28 grudnia 2026 r. godz. 07.00 włącznie. Przepraszamy za utrudnienia.', 'pl').length, 2);
const long = 'Bardzo długie zdanie, które ciągnie się i ciągnie, '.repeat(20) + 'koniec.';
assert(cut(long, 'pl').every((x) => x.length <= 330)); assert.strictEqual(cut(long, 'pl').join(''), long, 'nothing is lost');
assert.deepStrictEqual(cut('*** --- ***'), []);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-test-')), CACHE = path.join(__dirname, '..', '..', '.cache', 'speech');
fs.writeFileSync(path.join(tmp, 'c.json'), JSON.stringify({ a: 1, phoneme_id_map: { a: [14], 'aɪ': [161], '̃': [141] } }));
assert.deepStrictEqual(JSON.parse(speech.oneSymbol(path.join(tmp, 'c.json'))), { a: 1, phoneme_id_map: { a: [14], '̃': [141] } });
assert(speech.VOICES.every((v) => v.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha) && f.size > 1000)));
(async () => {
  if (!fs.existsSync(path.join(CACHE, 'pl_PL-gosia-medium.onnx'))) { console.log('speech_test ok (no .cache/speech: installation not checked)'); return; }
  let broken = true;
  const srv = http.createServer((q, s) => { const b = fs.readFileSync(path.join(CACHE, path.basename(q.url))); if (broken && /gosia-medium\.onnx$/.test(q.url)) b[1000] ^= 1; s.end(b); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.SAVANNA_TEST_SPEECH = `http://127.0.0.1:${srv.address().port}`;
  speech.init({ dir: path.join(tmp, 's'), fetch: (u, o) => fetch(u, { signal: o.signal }) });
  const v = speech.voice('pl_PL-gosia-medium');
  await assert.rejects(speech.install(v), /checksum/); assert(!speech.hasVoice(v), 'a damaged voice is not kept');
  broken = false; const ps = []; await speech.install(v, (p) => ps.push(p)); assert(speech.hasVoice(v) && ps.at(-1) === 1 && speech.missing(v) === 0);
  const wavs = await Promise.all(['Dzień dobry.', 'To jest znacznie dłuższe zdanie o sawannie, trawach i drzewach.', '[[ x ]] 100% "cudzysłów" \\ koniec\nlinia'].map((t) => speech.say(v.id, t)));
  const level = (w) => { let m = 0; for (let i = 44; i + 1 < w.length; i += 2) m = Math.max(m, Math.abs(w.readInt16LE(i))); return m; };
  assert(wavs.every((w) => w.toString('latin1', 0, 4) === 'RIFF' && level(w) > 3000), 'real sound'); assert(wavs[1].length > wavs[0].length * 1.8, 'answers in the right order');
  const ctl = new AbortController(), other = speech.voice('pl_PL-darkman-medium'), p = speech.install(other, () => ctl.abort(), ctl.signal); await assert.rejects(p); assert(!speech.hasVoice(other));
  assert(!fs.readdirSync(path.join(tmp, 's', 'voices', other.id)).length, 'no half file left');
  speech.removeVoice(v.id); assert(!speech.running && !fs.existsSync(path.join(tmp, 's', speech.ENGINE.id)));
  srv.close(); console.log('speech_test ok');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { speech.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
