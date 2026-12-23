'use strict';
// node tests/instances_test.js - profiles and sites as apps: folders, lists, .desktop files
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const I = require('../instances');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sav-inst-')), root = path.join(tmp, 'My Data'), dh = path.join(tmp, 'share');
try {
  assert.deepStrictEqual(I.identify(['x'], root), { kind: 'main', id: '', root, dir: root });
  assert.strictEqual(I.addProfile(root, '  '), null);
  const a = I.addProfile(root, ' Praca '), b = I.addProfile(root, 'Prywatny');
  assert.strictEqual(a.name, 'Praca'); assert.notStrictEqual(a.color, b.color);
  const me = I.identify(['x', `--savanna-profile=${a.id}`], root); assert.strictEqual(me.kind, 'profile'); assert.strictEqual(me.dir, path.join(root, 'profiles', a.id)); assert(fs.existsSync(me.dir));
  for (const bad of ['../../etc', 'zzz', 'aaaaaaaaaa']) assert.strictEqual(I.identify(['x', `--savanna-profile=${bad}`], root).kind, 'main');
  I.updateProfile(root, a.id, { name: 'Biuro', color: 'green' }); assert.deepStrictEqual(I.profiles(root)[0], { id: a.id, name: 'Biuro', color: 'green' });
  assert.strictEqual(I.running(me.dir), 0); fs.symlinkSync(`host-${process.pid}`, path.join(me.dir, 'SingletonLock')); assert.strictEqual(I.running(me.dir), process.pid);
  I.dropProfile(root, a.id); assert.strictEqual(I.profiles(root).length, 1); assert(fs.existsSync(me.dir), 'the folder is left for the trash');
  assert.throws(() => I.dirOf(root, 'profile', '..'));
  // app: the .desktop file is valid, survives odd names and starts exactly the right command
  assert.strictEqual(I.addApp(root, dh, { name: 'x', url: 'javascript:1' }, ['x']), null);
  const o = I.addApp(root, dh, { name: 'Mój "kalen\ndarz" $(id) 100%', url: 'https://k.example/a?b=%20', png: Buffer.from('png') }, ['/usr/bin/linux-savanna-browser']);
  const f = path.join(dh, 'applications', I.desktopId(o.id) + '.desktop'), txt = fs.readFileSync(f, 'utf8');
  assert(/^Exec=\/usr\/bin\/linux-savanna-browser "--savanna-app=[a-z0-9]+"$/m.test(txt), txt); assert(/^Name=Mój "kalen darz" \$\(id\) 100%$/m.test(txt)); assert.strictEqual(txt.split('\n').filter((l) => /^Exec=/.test(l)).length, 1);
  try { execFileSync('desktop-file-validate', [f], { stdio: 'pipe' }); } catch (e) { if (e.code !== 'ENOENT') throw new Error(String(e.stdout)); }
  const app = I.identify(['x', `--savanna-app=${o.id}`], root); assert.strictEqual(app.kind, 'app'); assert.strictEqual(app.url, 'https://k.example/a?b=%20'); assert.strictEqual(I.apps(root).length, 1);
  I.dropApp(root, dh, o.id); assert(!fs.existsSync(f));
  // Widevine from the default profile: complete, with its own path, only once, never from a damaged copy
  const cdm = path.join(root, 'WidevineCdm'), dir = path.join(root, 'profiles', 'cdmtest1'); fs.mkdirSync(path.join(cdm, '4.10.1', 'x'), { recursive: true }); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(cdm, 'latest-component-updated-widevine-cdm'), JSON.stringify({ Path: path.join(cdm, '4.10.1') }));
  assert.strictEqual(I.shareCdm(root, dir), false, 'no manifest yet'); assert(!fs.existsSync(path.join(dir, 'WidevineCdm')));
  fs.writeFileSync(path.join(cdm, '4.10.1', 'manifest.json'), '{}'); fs.writeFileSync(path.join(cdm, '4.10.1', 'x', 'lib.so'), 'lib');
  assert.strictEqual(I.shareCdm(root, dir), true); assert.strictEqual(I.shareCdm(root, dir), false); assert.strictEqual(I.shareCdm(root, root), false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'WidevineCdm', 'latest-component-updated-widevine-cdm'))), { Path: path.join(dir, 'WidevineCdm', '4.10.1') });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'WidevineCdm', '4.10.1', 'x', 'lib.so'), 'utf8'), 'lib');
  console.log('instances_test ok');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
