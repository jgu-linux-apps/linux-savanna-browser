'use strict';
// node tests/crx_test.js - signed packages, unpacking, manifests
const assert = require('assert'), crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const crx = require('../crx'), X = require('../extList');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sav-crx-'));
const pack = (files) => { const f = path.join(tmp, 'z.zip'); fs.rmSync(f, { force: true }); execFileSync('python3', ['-I', '-c', 'import sys,json,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED)\nfor k,v in json.loads(sys.argv[2]).items(): z.writestr(k,v)\nz.close()', f, JSON.stringify(files)]); return fs.readFileSync(f); };
const vi = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return Buffer.from(o); };
const fld = (no, b) => Buffer.concat([vi(no * 8 + 2), vi(b.length), b]);
function sign(zip, { publicKey, privateKey }, no) {
  const der = publicKey.export({ type: 'spki', format: 'der' }), sd = fld(1, crypto.createHash('sha256').update(der).digest().subarray(0, 16)), len = Buffer.alloc(4); len.writeUInt32LE(sd.length);
  const s = crypto.createSign('sha256'); s.update('CRX3 SignedData\0'); s.update(len); s.update(sd); s.update(zip);
  const head = Buffer.concat([fld(no, Buffer.concat([fld(1, der), fld(2, s.sign(privateKey))])), fld(10000, sd)]), h = Buffer.alloc(12); h.write('Cr24'); h.writeUInt32LE(3, 4); h.writeUInt32LE(head.length, 8);
  return { file: Buffer.concat([h, head, zip]), der };
}
try {
  const man = { manifest_version: 3, name: '__MSG_appName__', version: '1.2', default_locale: 'en', permissions: ['storage', 'declarativeNetRequest', 'cookies'], host_permissions: ['*://*.a.example/*'], action: { default_popup: 'p.html?x=1' }, options_page: '../../etc/passwd', icons: { 16: 'i.png', 48: 'i.png' } };
  const zip = pack({ 'manifest.json': JSON.stringify(man), 'p.html': 'x', 'i.png': 'png', '_locales/en/messages.json': '{"appname":{"message":"Name"}}', '_locales/pl/messages.json': '{"appName":{"message":"Nazwa"}}' });
  for (const [keys, no] of [[crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), 2], [crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), 3]]) {
    const { file, der } = sign(zip, keys, no), o = crx.open(file); assert.strictEqual(o.id, crx.idOfKey(der)); assert(/^[a-p]{32}$/.test(o.id));
    const bad = Buffer.from(file); bad[bad.length - 60] ^= 1; assert.throws(() => crx.open(bad), /bad signature/);
  }
  for (const b of [Buffer.alloc(3), Buffer.from('Cr24\x03\0\0\0\xff\xff\xff\x7f0000', 'latin1'), Buffer.alloc(64, 7)]) assert.throws(() => crx.open(b), /bad crx/);
  const dir = path.join(tmp, 'x'); crx.unzip(zip, dir);
  const m = X.manifest(dir, 'pl'); assert.strictEqual(m.name, 'Nazwa'); assert.strictEqual(X.manifest(dir, 'de').name, 'Name');
  assert.deepStrictEqual(X.facts(m), { all: false, sites: ['a.example'], wants: ['cookies'], missing: ['block', 'cookies'] });
  assert.strictEqual(X.actionOf(dir, m).popup, 'p.html?x=1'); assert.strictEqual(X.optionsOf(dir, m), null); assert(X.iconOf(dir, m).startsWith('data:image/png'));
  for (const evil of ['../out.txt', '/abs.txt', 'a/../../b.txt', 'a\\b.txt']) assert.throws(() => crx.unzip(pack({ [evil]: 'x' }), path.join(tmp, 'y')), /bad path/, evil);
  const dmg = Buffer.from(pack({ 'a.txt': 'hello hello hello' })); dmg[40] ^= 255; assert.throws(() => crx.unzip(dmg, path.join(tmp, 'q')));
  assert(!fs.existsSync(path.join(tmp, 'out.txt')));
  const id = 'eimadpbcbfnmbkopoojfekhnkhdbieeh'; for (const s of [id, `https://chromewebstore.google.com/detail/dark-reader/${id}`, `https://chromewebstore.google.com/detail/x/${id}?hl=pl`]) assert.strictEqual(X.storeId(s), id);
  assert.strictEqual(X.storeId('https://example.com/abc'), null);
  console.log('crx_test ok');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
