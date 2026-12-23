'use strict';
// Speech for "read aloud": Piper, a neural voice that runs on this computer. The program and the voices are fetched when first
// used (nothing of them is in the package), each file checked against its SHA-256. The text itself never leaves the computer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const ENGINE = { id: 'piper-2023.11.14-2', size: 26460462, sha: 'a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992', url: 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz' };
const VOICES_URL = 'https://huggingface.co/rhasspy/piper-voices/resolve/97f2183611472245675bc257b5849a85ad0e853e/';
// German is missing on purpose: its voice was trained with sound symbols this version of the program does not know.
const V = (id, lang, name, sex, dir, size, sha, jsize, jsha) => ({ id, lang, name, sex, size: size + jsize, files: [{ url: `${dir}/${id}.onnx`, name: id + '.onnx', size, sha }, { url: `${dir}/${id}.onnx.json`, name: id + '.onnx.json', size: jsize, sha: jsha }] });
const VOICES = [
  V('pl_PL-gosia-medium', 'pl', 'Gosia', 'f', 'pl/pl_PL/gosia/medium', 63221984, 'd322ded1f1daffeab41bbacd43d6f62ac83a4a5d4d63a297aa39f345f506b358', 6131, 'f0cc2f4f53d60274a79bf6ec9d8d17c02e188ae3c7cc170f6d308a97526c351b'),
  V('pl_PL-darkman-medium', 'pl', 'Darkman', 'm', 'pl/pl_PL/darkman/medium', 63221984, 'cf757ee307e3a7c23d5d8f69934deab51683d01c1c6be376d3e13146020f1530', 6133, '1208a7d257daba8d0a421e9f55ec8210db009d785cd4f7e0b0c9936b3168f1a0'),
  V('pl_PL-mc_speech-medium', 'pl', 'MC Speech', 'm', 'pl/pl_PL/mc_speech/medium', 63221984, '4c926111b26753c1b0804bebc239ab490e9d5a16d1b1f5b6aed291cd884e370a', 6205, '1271c137539ca544acb94d66cea23430b54be8011ce3fba41cff5c8dbed82a16'),
  V('en_US-ljspeech-medium', 'en', 'Linda', 'f', 'en/en_US/ljspeech/medium', 63531379, '6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22', 4972, '141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860'),
  V('en_US-norman-medium', 'en', 'Norman', 'm', 'en/en_US/norman/medium', 63531379, 'b9739443232a80a59c7d18810dd856899bf16a7964725f5ab81ea49b1351cb71', 4968, '6c2db7f558a4a8deb9fe822583c1c5105f6c4e834dd0f9de8ad17a888ee9fe1d'),
  V('es_ES-davefx-medium', 'es', 'Dave', 'm', 'es/es_ES/davefx/medium', 63221984, 'd2c9224e122321aac3c33343957fff4d0f465226cb74c66b0f520ca3f8c0dd07', 6175, '7d82d069eccca0f87963bd23c33166fe1ef6d24a6b231543931bfe692397f256'),
  V('fr_FR-siwis-medium', 'fr', 'Siwis', 'f', 'fr/fr_FR/siwis/medium', 63221984, 'b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef', 6369, '3b3efdbcdcae930c40d8255527170ec5c87bf05e510b67f53d75fd028df40f43'),
  V('it_IT-paola-medium', 'it', 'Paola', 'f', 'it/it_IT/paola/medium', 63221984, 'f9b8658aa8c01f8280aa88488f6e7643a639b6225a81514c40440a01f6364a20', 6114, '10e46e8534dd2d4051f1534ba6542f189f854454acea44a6d45ff464a83260fa'),
  V('uk_UA-ukrainian_tts-medium', 'uk', 'Lada', 'f', 'uk/uk_UA/ukrainian_tts/medium', 76735663, '7920419ac5f6fd8b6450520f24b52ed5a319cb53dd018fbcd71c9e079cbac84f', 2002, '4e96e72917ca9b94edc77d6ccfee03a73f450ba2fc1ca93c2e562bc014e5aa55'),
];
const IDLE_MS = 60 * 1000;   // the program and its voice (about 300 MB) leave the memory after a minute of silence

let ctx = null;   // {dir, fetch}
const init = (c) => { ctx = c; };
const voice = (id) => VOICES.find((v) => v.id === id);
const voicesFor = (lang) => VOICES.filter((v) => v.lang === lang);
const languages = () => [...new Set(VOICES.map((v) => v.lang))];
const engineDir = () => path.join(ctx.dir, ENGINE.id), engineBin = () => path.join(engineDir(), 'piper', 'piper');
const voiceDir = (v) => path.join(ctx.dir, 'voices', v.id);
const hasEngine = () => fs.existsSync(engineBin());
const hasVoice = (v) => v.files.every((f) => fs.existsSync(path.join(voiceDir(v), f.name)));
const missing = (v) => (hasEngine() ? 0 : ENGINE.size) + (hasVoice(v) ? 0 : v.size);

// ---------------------------------------------------------------- downloading
async function fetchFile(url, dest, { size, sha }, onBytes, signal) {
  const test = process.env.SAVANNA_TEST_SPEECH;   // UI tests: a server of their own
  const r = await ctx.fetch(test ? `${test}/${url.split('/').pop()}` : url, { signal, credentials: 'omit' });
  if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
  const hash = crypto.createHash('sha256'), part = dest + '.part', out = await fs.promises.open(part, 'w', 0o600);
  let got = 0;
  try {
    for await (const c of r.body) { const b = Buffer.from(c); got += b.length; if (got > size) throw new Error('checksum'); hash.update(b); await out.write(b); onBytes(b.length); }
    await out.close();
    if (got !== size || hash.digest('hex') !== sha) throw new Error('checksum');
    fs.renameSync(part, dest);
  } catch (e) { await out.close().catch(() => {}); fs.rmSync(part, { force: true }); throw e; }
}
// Voices made for the newer Piper list five double sounds as one symbol, and this program stops at them. The voices above
// (almost) never used them, so leaving them out of the list changes nothing.
function oneSymbol(file) {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  c.phoneme_id_map = Object.fromEntries(Object.entries(c.phoneme_id_map || {}).filter(([k]) => [...k].length === 1));
  return JSON.stringify(c);
}
let queue = Promise.resolve();
function install(v, onProgress, signal) {   // one at a time: two windows may want the same files
  const run = async () => {
    const total = missing(v); let got = 0;
    const bytes = (n) => { got += n; if (onProgress) onProgress(Math.min(1, got / total)); };
    if (signal && signal.aborted) throw new Error('aborted');
    if (!hasEngine()) {
      const tmp = path.join(ctx.dir, '.new-' + crypto.randomBytes(4).toString('hex')), tgz = path.join(tmp, 'p.tgz');
      try {
        fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
        await fetchFile(ENGINE.url, tgz, ENGINE, bytes, signal);
        await new Promise((ok, no) => execFile('tar', ['-xzf', tgz, '-C', tmp, '--no-same-owner'], (e) => (e ? no(new Error('unpack')) : ok())));
        fs.rmSync(tgz); if (!fs.existsSync(path.join(tmp, 'piper', 'piper'))) throw new Error('unpack');
        fs.rmSync(engineDir(), { recursive: true, force: true }); fs.renameSync(tmp, engineDir());
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    if (!hasVoice(v)) { fs.mkdirSync(voiceDir(v), { recursive: true, mode: 0o700 }); for (const f of v.files) await fetchFile(VOICES_URL + f.url, path.join(voiceDir(v), f.name), f, bytes, signal); }
  };
  const p = queue.then(run); queue = p.catch(() => {}); return p;
}
const installed = () => VOICES.map((v) => ({ id: v.id, lang: v.lang, name: v.name, sex: v.sex, size: v.size, on: hasVoice(v) }));
function removeVoice(id) {
  const v = voice(id); if (!v) return;
  if (proc && proc.voice === id) stop();
  fs.rmSync(voiceDir(v), { recursive: true, force: true });
  if (!VOICES.some(hasVoice)) { stop(); fs.rmSync(engineDir(), { recursive: true, force: true }); }   // the program is of no use alone
}

// ---------------------------------------------------------------- speaking: one process per voice, one line of JSON per sentence
let proc = null, tmpDir = null, idle = null, n = 0;
// sound files live in memory (XDG_RUNTIME_DIR), only until they are read
function soundDir() {
  if (tmpDir && fs.existsSync(tmpDir)) return tmpDir;
  const base = process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : os.tmpdir();
  return (tmpDir = fs.mkdtempSync(path.join(base, 'savanna-speech-')));
}
function stop() {
  clearTimeout(idle);
  const p = proc; proc = null;
  if (p) { for (const w of p.waiting.splice(0)) w.no(new Error('stopped')); p.child.kill('SIGKILL'); }
  if (tmpDir) { fs.rmSync(tmpDir, { recursive: true, force: true }); tmpDir = null; }
}
function start(v) {
  if (proc && proc.voice === v.id) return proc;
  stop();
  const model = path.join(voiceDir(v), v.files[0].name), conf = path.join(soundDir(), 'voice.json');
  fs.writeFileSync(conf, oneSymbol(path.join(voiceDir(v), v.files[1].name)));
  const child = spawn(engineBin(), ['-q', '-m', model, '-c', conf, '--json-input'], { cwd: engineDir(), stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env.PATH, HOME: os.homedir(), LANG: 'C.UTF-8' } });
  const p = { voice: v.id, child, waiting: [] }; let buf = '';
  const gone = () => { for (const w of p.waiting.splice(0)) w.no(new Error('speech program ended')); if (proc === p) stop(); };
  child.on('error', gone); child.on('exit', gone); child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { buf = buf.slice(i + 1); const w = p.waiting.shift(); if (w) w.ok(); } });
  return (proc = p);
}
// text -> a WAV file as a Buffer
async function say(id, text) {
  const v = voice(id); if (!v || !hasVoice(v) || !hasEngine()) throw new Error('voice missing');
  const p = start(v), file = path.join(soundDir(), `${++n}.wav`);
  clearTimeout(idle);
  // [[ ]] would be taken as raw sound symbols
  const line = JSON.stringify({ text: String(text).replace(/\[\[|\]\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200), output_file: file });
  try { await new Promise((ok, no) => { p.waiting.push({ ok, no }); p.child.stdin.write(line + '\n'); }); return await fs.promises.readFile(file); }
  finally { fs.rmSync(file, { force: true }); if (proc === p && !p.waiting.length) { clearTimeout(idle); idle = setTimeout(stop, IDLE_MS); if (idle.unref) idle.unref(); } }
}
module.exports = { init, voice, voicesFor, languages, missing, install, installed, removeVoice, say, stop, hasVoice, oneSymbol, ENGINE, VOICES, get running() { return !!proc; } };
