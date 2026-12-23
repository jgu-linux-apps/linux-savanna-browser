'use strict';
// Talks to icloud_drive.py (pyicloud from Linux iCloud Photos) over stdin/stdout JSON lines.
// One helper process, requests answered in order. The helper is stopped after 10 minutes of inactivity.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PY = process.env.SAVANNA_ICLOUD_PYTHON || '/opt/linux-icloud-photos/venv/bin/python';
let proc = null, idle = null;
let state = 'out';   // out | 2fa | ready

const available = () => fs.existsSync(PY);

function start() {
  if (proc) return;
  let session = null;
  try { session = path.join(require('electron').app.getPath('userData'), 'icloud-session'); } catch { /* plain node (tests) */ }
  const env = Object.assign({}, process.env, session ? { SAVANNA_ICLOUD_SESSION: session } : {});
  const p = spawn(PY, ['-I', path.join(__dirname, 'icloud_drive.py')], { stdio: ['pipe', 'pipe', 'ignore'], env });
  const q = [];   // pending requests of THIS process
  let out = '';
  p.queue = q;
  p.stdout.on('data', (d) => {
    out += d;
    let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, i); out = out.slice(i + 1);
      const r = q.shift();
      if (!r) continue;
      try { r.resolve(JSON.parse(line)); } catch { r.resolve({ ok: false, error: 'bad_reply' }); }
    }
  });
  p.on('exit', () => {
    for (const r of q.splice(0)) r.resolve({ ok: false, error: 'helper_exited' });
    if (proc === p) { proc = null; if (state !== 'out') state = 'out'; }   // an old process must not touch the new one
  });
  proc = p;
}

function stop() { if (proc) { try { proc.kill(); } catch {} proc = null; } state = 'out'; }

function call(req, timeout = 120000) {
  if (!available()) return Promise.resolve({ ok: false, error: 'needs_photos' });
  start();
  clearTimeout(idle);
  idle = setTimeout(stop, 10 * 60 * 1000);
  if (idle.unref) idle.unref();   // never keeps Savanna (or a test) alive by itself
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), timeout);
    proc.queue.push({ resolve: (r) => { clearTimeout(timer); resolve(r); } });
    proc.stdin.write(JSON.stringify(req) + '\n');
  });
}

async function connect(appleId, password) {
  const r = await call({ cmd: 'connect', apple_id: appleId, password: password || null });
  if (r.ok) state = r.state;
  return r;
}
async function verify(code) {
  const r = await call({ cmd: 'verify', code });
  if (r.ok) state = r.state;
  return r;
}
// make sure there is a working session (saved trusted session, no password)
async function ensure(appleId) {
  if (state === 'ready' && proc) return { ok: true, state };
  if (!appleId) return { ok: false, error: 'login_required' };
  return connect(appleId, null);
}
async function list(appleId) {
  const c = await ensure(appleId);
  if (!c.ok || c.state !== 'ready') return c.ok ? { ok: false, error: 'login_required' } : c;
  return call({ cmd: 'list' });
}
async function download(appleId, name, dest) {
  const c = await ensure(appleId);
  if (!c.ok || c.state !== 'ready') return { ok: false, error: 'login_required' };
  return call({ cmd: 'download', name, dest }, 600000);
}
async function trash(appleId, name) {
  const c = await ensure(appleId);
  if (!c.ok || c.state !== 'ready') return { ok: false, error: 'login_required' };
  return call({ cmd: 'trash', name });
}
async function upload(appleId, file) {
  const c = await ensure(appleId);
  if (!c.ok || c.state !== 'ready') return { ok: false, error: 'login_required' };
  return call({ cmd: 'upload', path: file }, 600000);
}
async function profile(appleId, req, timeout) {
  const c = await ensure(appleId);
  if (!c.ok || c.state !== 'ready') return { ok: false, error: 'login_required' };
  return call(req, timeout);
}
const profileList = (appleId) => profile(appleId, { cmd: 'profile_list' });
const profileUpload = (appleId, file, to) => profile(appleId, { cmd: 'profile_upload', path: file, dir: to.dir, name: to.name }, 600000);
const profileDownload = (appleId, from, dest) => profile(appleId, { cmd: 'profile_download', dir: from.dir, name: from.name, dest }, 600000);
function logout(sessionDir) {
  stop();
  try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch {}
}

module.exports = { available, connect, verify, list, download, trash, upload, profileList, profileUpload, profileDownload, logout, stop, state: () => state };
