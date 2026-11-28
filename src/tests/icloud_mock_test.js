'use strict';
// Run: node icloud_mock_test.js   (mock iCloud in a temp dir; never contacts Apple)
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'icmock-'));
process.env.SAVANNA_ICLOUD_MOCK = root;
process.env.SAVANNA_ICLOUD_PYTHON = '/usr/bin/python3';
process.env.XDG_CONFIG_HOME = path.join(root, 'cfg');
const ic = require('../icloud');
fs.mkdirSync(path.join(root, 'Downloads'));
fs.writeFileSync(path.join(root, 'Downloads', 'Safari Export 2026-11-24.zip'), 'zipdata');
fs.writeFileSync(path.join(root, 'Downloads', 'tax-return.pdf'), 'private');
(async () => {
  assert.deepStrictEqual((await ic.list('me@example.com')).error, 'login_required');
  assert.strictEqual((await ic.connect('me@example.com', 'wrong')).error, 'auth_failed');
  assert.strictEqual((await ic.connect('me@example.com', 'mock-pass')).state, '2fa');
  assert.strictEqual((await ic.verify('000000')).error, '2fa_failed');
  assert.strictEqual((await ic.connect('me@example.com', 'mock-pass')).state, '2fa');
  assert.strictEqual((await ic.verify('123456')).state, 'ready');
  const l = await ic.list('me@example.com');
  assert.deepStrictEqual(l.files.map((f) => f.name), ['Safari Export 2026-11-24.zip']);   // other files are invisible
  const dest = path.join(root, 'dl.zip');
  assert.ok((await ic.download('me@example.com', 'Safari Export 2026-11-24.zip', dest)).ok);
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'zipdata');
  assert.strictEqual(fs.statSync(dest).mode & 0o777, 0o600);
  assert.strictEqual((await ic.download('me@example.com', 'tax-return.pdf', dest)).error, 'not_allowed');
  assert.strictEqual((await ic.trash('me@example.com', '../tax-return.pdf')).error, 'not_allowed');
  assert.ok((await ic.trash('me@example.com', 'Safari Export 2026-11-24.zip')).ok);
  assert.ok(fs.existsSync(path.join(root, '.Trash', 'Safari Export 2026-11-24.zip')));
  const up = path.join(root, 'Savanna Export 2026-11-24.zip'); fs.writeFileSync(up, 'x');
  assert.ok((await ic.upload('me@example.com', up)).ok);
  assert.strictEqual((await ic.upload('me@example.com', path.join(root, 'dl.zip'))).error, 'not_allowed');
  // a new process reuses the trusted session without a password
  ic.stop();
  assert.strictEqual((await ic.connect('me@example.com', null)).state, 'ready');
  ic.stop();
  fs.rmSync(root, { recursive: true, force: true });
  console.log('icloud helper (mock): all tests passed');
})().catch((e) => { console.error(e); ic.stop(); process.exit(1); });
