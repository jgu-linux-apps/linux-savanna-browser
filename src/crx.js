'use strict';
// Packed Chrome extensions: checks a .crx (CRX3, as the Chrome Web Store serves them) and unpacks it. No dependencies.
// The id of an extension is made from the developer's public key, and the package is signed with that key, so a package
// that passes really is the extension with this id, unchanged.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MAX_FILES = 20000, MAX_BYTES = 400e6;

// ---- the few protobuf fields of a CRX3 header: all of them are length-delimited
function fields(buf) {
  const out = []; let i = 0;
  const varint = () => { let v = 0, m = 1; for (;;) { if (i >= buf.length || m > 2 ** 49) throw new Error('bad crx'); const b = buf[i++]; v += (b & 127) * m; if (b < 128) return v; m *= 128; } };
  while (i < buf.length) {
    const tag = varint(), type = tag % 8, no = Math.floor(tag / 8);
    if (type === 2) { const n = varint(); if (i + n > buf.length) throw new Error('bad crx'); out.push([no, buf.subarray(i, i + n)]); i += n; } else if (type === 0) varint(); else throw new Error('bad crx');
  }
  return out;
}
const idOf = (bytes) => [...bytes.subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15))).join('');
const idOfKey = (der) => idOf(crypto.createHash('sha256').update(der).digest());

// -> {id, key (DER), zip}; throws when the package is damaged or not signed by the owner of the id
function open(buf) {
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) return { id: null, key: null, zip: buf };   // a plain ZIP: no signature
  if (buf.length < 16 || buf.toString('latin1', 0, 4) !== 'Cr24' || buf.readUInt32LE(4) !== 3) throw new Error('bad crx');
  const n = buf.readUInt32LE(8); if (12 + n > buf.length) throw new Error('bad crx');
  const head = fields(buf.subarray(12, 12 + n)), zip = buf.subarray(12 + n);
  const signed = (head.find(([no]) => no === 10000) || [])[1]; if (!signed) throw new Error('bad crx');
  const rawId = (fields(signed).find(([no]) => no === 1) || [])[1]; if (!rawId || rawId.length !== 16) throw new Error('bad crx');
  const len = Buffer.alloc(4); len.writeUInt32LE(signed.length);
  for (const [no, proof] of head) {
    if (no !== 2 && no !== 3) continue;   // 2: RSA, 3: ECDSA, both with SHA-256
    const f = fields(proof), key = (f.find(([x]) => x === 1) || [])[1], sig = (f.find(([x]) => x === 2) || [])[1];
    if (!key || !sig || !crypto.createHash('sha256').update(key).digest().subarray(0, 16).equals(rawId)) continue;
    const v = crypto.createVerify('sha256'); v.update('CRX3 SignedData\0'); v.update(len); v.update(signed); v.update(zip);
    if (v.verify({ key: Buffer.from(key), format: 'der', type: 'spki' }, sig)) return { id: idOf(rawId), key: Buffer.from(key), zip };
    break;
  }
  throw new Error('bad signature');
}

// ---- ZIP: only what extensions use (stored and deflated files). Nothing may land outside `dir`.
function unzip(buf, dir) {
  let e = buf.length - 22; const stop = Math.max(0, e - 65535);
  while (e >= stop && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < stop || e < 0) throw new Error('bad zip');
  const count = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16), total = 0;
  if (count > MAX_FILES) throw new Error('too big');
  const root = path.resolve(dir), done = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42);
    const mode = buf.readUInt32LE(p + 38) >>> 16, name = buf.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const parts = name.split('/');
    if (/[\\\0]/.test(name) || name.startsWith('/') || parts.includes('..') || (mode & 0o170000) === 0o120000) throw new Error('bad path');
    if (flags & 1) throw new Error('bad zip');
    const file = path.join(root, ...parts); if (file !== root && !file.startsWith(root + path.sep)) throw new Error('bad path');
    if (name.endsWith('/')) { fs.mkdirSync(file, { recursive: true }); continue; }
    if ((total += size) > MAX_BYTES) throw new Error('too big');
    if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) throw new Error('bad zip');
    const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), raw = buf.subarray(from, from + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : null;
    if (!data || data.length !== size || (zlib.crc32 && zlib.crc32(data) !== crc)) throw new Error('bad zip');
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data, { mode: 0o600 }); done.push(name);
  }
  return done;
}
module.exports = { open, unzip, idOfKey };
