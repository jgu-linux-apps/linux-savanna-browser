'use strict';
// node tests/save_dir_test.js - the folder in which save dialogs open (saveDir.js): restart, missing and read-only folder, private windows
const assert = require('assert'), Module = require('module'), path = require('path'), fs = require('fs'), os = require('os');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'savedir-')), load = Module._load;
Module._load = (id, ...a) => (id === 'electron' ? { app: { getPath: () => path.join(T, 'data') } } : load(id, ...a));
const mod = path.join(__dirname, '..', 'saveDir.js'), file = path.join(T, 'data', 'savedir.json');
const start = () => { delete require.cache[mod]; return require(mod); };   // a fresh start of the browser
const mk = (n) => { const d = path.join(T, n); fs.mkdirSync(d); return d; };
try {
  const A = mk('A'), B = mk('B ż'), P = mk('P'), DL = mk('DL'), ses = {}, p1 = {}, p2 = {};
  let s = start();
  assert.strictEqual(s.get(ses, false, DL), DL);
  s.chosen(ses, false, path.join(A, 'x.png')); assert.strictEqual(s.get(ses, false, DL), A);
  s = start(); assert.strictEqual(s.get(ses, false, DL), A);
  s.chosen(ses, false, path.join(B, 'y.png')); s = start(); assert.strictEqual(s.get(ses, false, DL), B);
  // missing, then a file in its place, then back; read-only
  fs.rmdirSync(B); assert.strictEqual(s.get(ses, false, DL), DL);
  fs.writeFileSync(B, ''); fs.chmodSync(B, 0o700); assert.strictEqual(s.get(ses, false, DL), DL);
  fs.unlinkSync(B); fs.mkdirSync(B); assert.strictEqual(s.get(ses, false, DL), B);
  if (process.getuid()) { fs.chmodSync(B, 0o500); assert.strictEqual(s.get(ses, false, DL), DL); fs.chmodSync(B, 0o700); }
  // private: starts from the last folder, remembers in memory, for its own window
  const before = fs.readFileSync(file, 'utf8');
  assert.strictEqual(s.get(p1, true, DL), B);
  s.chosen(p1, true, path.join(P, 'z.png'));
  assert.deepStrictEqual([s.get(p1, true, DL), s.get(p2, true, DL), s.get(ses, false, DL)], [P, B, B]);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  fs.rmdirSync(P); assert.strictEqual(s.get(p1, true, DL), B);
  // a damaged file is no obstacle
  for (const bad of ['{', 'null', '{"dir":5}', '{"dir":"relative"}']) { fs.writeFileSync(file, bad); assert.strictEqual(start().get(ses, false, DL), DL); }
  console.log('save_dir_test ok');
} finally { fs.rmSync(T, { recursive: true, force: true }); }
