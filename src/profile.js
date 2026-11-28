'use strict';
// Encrypted Savanna profile: bookmarks, passwords, history, settings and site exceptions in one file that can be
// kept in iCloud Drive (or anywhere) and restored after reinstalling Ubuntu or on another computer.
// Format: "SAVPROF1" | uint32 header length | header JSON | iv(12) | tag(16) | AES-256-GCM(gzip(JSON)).
// Key = scrypt(profile password, random salt). Only the derived key (with its salt) is kept, in the GNOME keyring,
// so automatic backups work without asking; the profile password itself is never stored.
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');

const MAGIC = Buffer.from('SAVPROF1');
const KDF = { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

function derive(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(String(password), salt, 32, KDF, (e, k) => (e ? reject(e) : resolve(k))));
}

async function newKey(password) {
  const salt = crypto.randomBytes(16);
  return { salt, key: await derive(password, salt) };
}

function encrypt(obj, { key, salt }, meta = {}) {
  const header = Buffer.from(JSON.stringify({ kdf: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p, salt: salt.toString('base64'), ...meta }));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(header);   // the header cannot be changed without breaking the file
  const body = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(JSON.stringify(obj)))), c.final()]);
  const len = Buffer.alloc(4); len.writeUInt32BE(header.length);
  return Buffer.concat([MAGIC, len, header, iv, c.getAuthTag(), body]);
}

function readHeader(buf) {
  if (buf.length < 48 || !buf.subarray(0, 8).equals(MAGIC)) throw new Error('not-a-profile');
  const n = buf.readUInt32BE(8);
  if (n > 4096) throw new Error('not-a-profile');
  const raw = buf.subarray(12, 12 + n);
  return { header: JSON.parse(raw.toString()), raw, rest: buf.subarray(12 + n) };
}

async function decrypt(buf, password) {
  const { header, raw, rest } = readHeader(buf);
  if (header.kdf !== 'scrypt') throw new Error('not-a-profile');
  const key = await new Promise((resolve, reject) => crypto.scrypt(String(password), Buffer.from(header.salt, 'base64'), 32,
    { N: header.N, r: header.r, p: header.p, maxmem: KDF.maxmem }, (e, k) => (e ? reject(e) : resolve(k))));
  const d = crypto.createDecipheriv('aes-256-gcm', key, rest.subarray(0, 12));
  d.setAAD(raw);
  d.setAuthTag(rest.subarray(12, 28));
  let plain;
  try { plain = Buffer.concat([d.update(rest.subarray(28)), d.final()]); } catch { throw new Error('wrong-password'); }
  return { data: JSON.parse(zlib.gunzipSync(plain).toString()), header };
}

function writeFile(file, buf) {
  fs.writeFileSync(file + '.tmp', buf, { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

function summary(d) {
  let bm = 0;
  const rec = (n) => { if (!n) return; if (n.type === 'url') bm++; for (const c of n.children || []) rec(c); };
  if (d.bookmarks) { rec(d.bookmarks.bar); rec(d.bookmarks.other); }
  return { bookmarks: bm, passwords: (d.passwords || []).length, history: Object.keys(d.history || {}).length, created: d.created, app: d.app };
}

module.exports = { newKey, encrypt, decrypt, readHeader, writeFile, summary };
