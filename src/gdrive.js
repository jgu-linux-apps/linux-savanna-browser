'use strict';
// Google Drive for the backup, through rclone. You sign in on Google's own page; Savanna gets a token limited to the files it
// makes itself (scope drive.file). The token is kept in the GNOME keyring; rclone sees it in a file in memory during one command.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const BIN = () => process.env.SAVANNA_RCLONE || 'rclone';
// Empty = the registration of rclone itself. rclone is retiring it, so a registration of Savanna can be put here;
// people then sign in once more, and a new backup file is made (drive.file is tied to the registration).
const CLIENT = { id: '', secret: '' };
const { RE } = require('./backupPlaces');

let login = null;   // {child, cancel}
function available() {
  const b = BIN(); if (b.includes('/')) return fs.existsSync(b);
  return (process.env.PATH || '').split(':').some((d) => d && fs.existsSync(path.join(d, b)));
}
// what went wrong, in one word (texts: gdErr_*)
function reason(text) {
  const s = String(text || '');
  if (/invalid_client|deleted_client|disabled_client|unauthorized_client|org_internal|client.{0,30}(?:deleted|disabled|blocked)/i.test(s)) return 'registration';
  if (/invalid_grant|token (?:has been )?(?:expired|revoked)|empty token|\b401\b|unauthenticated|insufficient.{0,20}(?:scope|permission)/i.test(s)) return 'login_required';
  if (/storageQuotaExceeded|quota has been exceeded/i.test(s)) return 'full';
  if (/no such host|dial tcp|network is unreachable|i\/o timeout|connection refused|temporary failure|TLS handshake/i.test(s)) return 'offline';
  if (/directory not found|object not found|file not found|notFound/i.test(s)) return 'not_found';
  return 'other';
}
function run(args, { timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '';
    const p = spawn(BIN(), args, { stdio: ['ignore', 'pipe', 'pipe'] }), timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: e.message }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? -1 : code, out, err }); });
  });
}
const mock = () => process.env.SAVANNA_GDRIVE_MOCK;   // UI tests: a local folder instead of Google
function config(token, folderId) {
  if (mock()) return `[g]\ntype = alias\nremote = ${mock()}\n`;
  return ['[g]', 'type = drive', 'scope = drive.file', ...(CLIENT.id ? [`client_id = ${CLIENT.id}`, `client_secret = ${CLIENT.secret}`] : []), ...(folderId ? [`root_folder_id = ${folderId}`] : []), `token = ${token}`].join('\n') + '\n';
}
async function withConf(acc, folderId, fn) {
  const base = process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : os.tmpdir();
  const dir = fs.mkdtempSync(path.join(base, 'savanna-gd-')), conf = path.join(dir, 'c.conf');
  try { fs.writeFileSync(conf, config(acc.token, folderId), { mode: 0o600 }); return await fn((args, o) => run(['--config', conf, '--retries', '2', '--low-level-retries', '3', '--contimeout', '15s', ...args], o)); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const fail = (r) => ({ ok: false, error: reason(r.err), detail: String(r.err || '').trim().split('\n').pop().slice(0, 300) });
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

// ---- signing in: rclone waits on 127.0.0.1 for Google's answer, `open(url)` shows the page
function parseToken(text) {
  const m = /--->\s*([\s\S]*?)\s*<---/.exec(text); if (!m) return null;
  let o = json(m[1]) || json(Buffer.from(m[1], 'base64').toString('utf8'));
  if (o && o.token) o = typeof o.token === 'string' ? json(o.token) : o.token;
  return o && o.refresh_token ? JSON.stringify(o) : null;
}
function signIn(open, timeout = 10 * 60 * 1000) {
  if (login) login.cancel();
  return new Promise((resolve) => {
    const opts = Buffer.from(JSON.stringify({ scope: 'drive.file', ...(CLIENT.id ? { client_id: CLIENT.id, client_secret: CLIENT.secret } : {}) })).toString('base64').replace(/=+$/, '');
    const p = spawn(BIN(), ['authorize', 'drive', opts, '--auth-no-open-browser', '--config', '/dev/null'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', shown = false, done = false;
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); if (login === me) login = null; if (p.exitCode == null) p.kill('SIGTERM'); resolve(r); };
    const me = { cancel: () => end({ ok: false, error: 'cancelled' }) }; login = me;
    const timer = setTimeout(() => end({ ok: false, error: 'timeout' }), timeout);
    const look = () => { const m = !shown && /(http:\/\/127\.0\.0\.1:\d+\/auth\?state=[\w-]+)/.exec(err + out); if (m) { shown = true; open(m[1]); } };
    p.stdout.on('data', (d) => { out += d; look(); }); p.stderr.on('data', (d) => { err += d; look(); });
    p.on('error', () => end({ ok: false, error: 'no_rclone' }));
    p.on('close', () => { const token = parseToken(out); end(token ? { ok: true, token } : { ok: false, error: /address already in use/i.test(err) ? 'busy' : /access_denied/i.test(err) ? 'cancelled' : reason(err) }); });
  });
}
const cancel = () => { if (login) login.cancel(); };

// ---- files. acc: {token, folder, folderId}
async function account(acc) {
  if (mock()) return 'test@example.com';
  try {
    const t = json(acc.token), r = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15000) });
    return r.ok ? String((await r.json()).user.emailAddress || '') : '';
  } catch { return ''; }   // only shown on the page
}
// backups made earlier, here or on another computer -> [{name, dir, dirId, id, size, modified}]
async function list(acc) {
  return withConf(acc, '', async (rc) => {
    const r = await rc(['lsjson', '-R', '--max-depth', '6', 'g:']); if (r.code) return fail(r);
    const all = json(r.out) || [], dirs = new Map(all.filter((x) => x.IsDir).map((x) => [x.Path, x.ID || '']));
    return { ok: true, files: all.filter((x) => !x.IsDir && RE.test(x.Name)).map((x) => { const d = path.posix.dirname(x.Path); return { name: x.Name, path: x.Path, dir: d === '.' ? '' : d, dirId: dirs.get(d) || '', size: x.Size, modified: Date.parse(x.ModTime) || 0 }; }) };
  });
}
async function send(acc, file, name) {
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex'), size = fs.statSync(file).size;
  // the folder is remembered by its id: the user may move or rename it on Drive
  const put = (id) => withConf(acc, id, async (rc) => {
    const dest = id ? `g:${name}` : `g:${acc.folder}/${name}`;
    const r = await rc(['copyto', '--ignore-times', file, dest], { timeout: 600000 }); if (r.code) return fail(r);
    // say "stored" only when Drive lists the same bytes (a folder in the bin lists nothing)
    const s = await rc(['lsjson', '--stat', '--hash', '--hash-type', 'md5', dest]), o = json(s.out);
    if (s.code && reason(s.err) !== 'not_found') return fail(s);
    if (!o || o.Size !== size || (o.Hashes && o.Hashes.md5 && o.Hashes.md5 !== md5)) return { ok: false, error: 'not_confirmed' };
    if (id) return { ok: true, folderId: id };
    const d = json((await rc(['lsjson', '--stat', `g:${acc.folder}`])).out); return { ok: true, folderId: (d && d.ID) || '' };
  });
  let r = await put(acc.folderId);
  if (!r.ok && acc.folderId && ['not_found', 'not_confirmed'].includes(r.error)) r = await put('');   // the folder is gone: make it again
  return r;
}
async function fetchTo(acc, f, dest) {
  return withConf(acc, '', async (rc) => { const r = await rc(['copyto', `g:${f.path}`, dest], { timeout: 600000 }); if (r.code || !fs.existsSync(dest)) return fail(r); fs.chmodSync(dest, 0o600); return { ok: true }; });
}
module.exports = { available, signIn, cancel, account, list, send, fetchTo, reason, parseToken };
