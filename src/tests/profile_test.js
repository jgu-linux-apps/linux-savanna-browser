'use strict';
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const p = require('../profile');
(async () => {
  const k = await p.newKey('dlugie-haslo-profilu');
  const data = { format: 'savanna-profile', created: 1, bookmarks: { bar: { children: [{ type: 'url', url: 'https://a' }] }, other: { children: [] } },
    passwords: [{ origin: 'https://ex.com', username: 'u', password: 'Zażółć' }], history: { 'https://a': { v: 1 } } };
  const buf = p.encrypt(data, k, { created: 1, app: '0.4.0' });
  assert.ok(!buf.includes(Buffer.from('Zażółć')) && !buf.includes(Buffer.from('ex.com')), 'no plain text inside');
  const out = await p.decrypt(buf, 'dlugie-haslo-profilu');
  assert.deepStrictEqual(out.data, data);
  assert.strictEqual(out.header.app, '0.4.0');
  await assert.rejects(p.decrypt(buf, 'zle-haslo'), /wrong-password/);
  const tampered = Buffer.from(buf); tampered[20] ^= 1;   // header byte
  await assert.rejects(p.decrypt(tampered, 'dlugie-haslo-profilu'));
  await assert.rejects(p.decrypt(Buffer.from('hello world, not a profile at all!!!!!!!!!!!!!!!!!'), 'x'), /not-a-profile/);
  assert.deepStrictEqual(p.summary(data), { bookmarks: 1, passwords: 1, history: 1, created: 1, app: undefined });
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prof-')), 'Savanna Profile.savanna');
  p.writeFile(f, buf);
  assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
  console.log('profile crypto: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
