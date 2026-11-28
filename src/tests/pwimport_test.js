'use strict';
// Run: node pwimport_test.js   (fake data only: never touches real browser profiles)
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pwtest-'));
process.env.HOME = home;
process.env.SAVANNA_TEST_KEYRING_PW = 'fake-keyring-secret';
const imp = require('../pwimport');
const encrypt = (prefix, secret, text) => {
  const c = crypto.createCipheriv('aes-128-cbc', imp.deriveKey(secret), Buffer.alloc(16, ' '));
  return Buffer.concat([Buffer.from(prefix), c.update(text, 'utf8'), c.final()]);
};
const dir = path.join(home, '.config/BraveSoftware/Brave-Browser/Default');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(home, '.config/BraveSoftware/Brave-Browser/Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Test' } } } }));
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(path.join(dir, 'Login Data'));
db.exec(`CREATE TABLE logins (origin_url TEXT, action_url TEXT, username_value TEXT, password_value BLOB, signon_realm TEXT,
  date_created INTEGER, blacklisted_by_user INTEGER)`);
const ins = db.prepare('INSERT INTO logins VALUES (?,?,?,?,?,?,?)');
ins.run('https://example.com/login', '', 'anna', encrypt('v11', 'fake-keyring-secret', 'Zażółć-123'), 'https://example.com/', '13350000000000000', 0);
ins.run('https://old.example.org/', '', 'bob', encrypt('v10', 'peanuts', 'legacy-pw'), 'https://old.example.org/', '0', 0);
ins.run('android://abc@com.app/', '', 'x', encrypt('v11', 'fake-keyring-secret', 'x'), 'android://abc@com.app/', '0', 0);
ins.run('https://never.example/', '', '', Buffer.alloc(0), 'https://never.example/', '0', 1);
ins.run('https://broken.example/', '', 'c', encrypt('v11', 'WRONG', 'zzz'), 'https://broken.example/', '0', 0);
db.close();

(async () => {
  const src = imp.sources();
  assert.strictEqual(src.length, 1);
  assert.strictEqual(src[0].browser, 'Brave'); assert.strictEqual(src[0].profile, 'Test'); assert.strictEqual(src[0].app, 'brave');
  assert.strictEqual(imp.countChromium(src[0]), 3);   // https rows that are not "never save"
  const r = await imp.readChromium(src[0]);
  assert.deepStrictEqual(r.items.map((x) => [x.url, x.username, x.password]),
    [['https://example.com/login', 'anna', 'Zażółć-123'], ['https://old.example.org/', 'bob', 'legacy-pw']]);
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(new Date(r.items[0].created).getUTCFullYear(), 2024);

  const chrome = imp.readCsv('name,url,username,password,note\r\nEx,https://ex.com/,u1,"p,""q""",\r\n');
  assert.deepStrictEqual(chrome.items[0], { url: 'https://ex.com/', username: 'u1', password: 'p,"q"', title: 'Ex' });
  const ff = imp.readCsv('"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n"https://ff.org","fu","fp",,"https://ff.org","{x}","1","1","1"\n');
  assert.strictEqual(ff.kind, 'Firefox'); assert.strictEqual(ff.items[0].password, 'fp');
  const apple = imp.readCsv('﻿Title,URL,Username,Password,Notes,OTPAuth\napple.example (me),apple.example,me@x.y,secret,,\n');
  assert.strictEqual(apple.kind, 'Apple'); assert.strictEqual(apple.items[0].url, 'https://apple.example');
  assert.throws(() => imp.readCsv('a,b\n1,2\n'));
  fs.rmSync(home, { recursive: true, force: true });
  console.log('pwimport: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
