'use strict';
// Check for updates and install them from inside the browser.
// Sources (the newest wins):
//   1. local folder with test builds: ~/Pobrane/apki_claude/linux-savanna-browser (development phase)
//   2. GitHub Releases of jgu-linux-apps/linux-savanna-browser (when the repository exists and is public)
// Every package is checked before installing: package name, version, architecture, maintainer and,
// for GitHub, the SHA-256 digest published with the release asset. Installing runs
// `pkexec apt-get install <file>`, so the system (polkit) asks for the password, never Savanna.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { app } = require('electron');

const PKG = 'linux-savanna-browser';
const GH_API = `https://api.github.com/repos/jgu-linux-apps/${PKG}/releases/latest`;
const GH_DOWNLOAD = `https://github.com/jgu-linux-apps/${PKG}/releases/download/`;
// versions: 1.2.3 or a pre-release such as 0.6.0-beta (the .deb itself says 0.6.0~beta, so Debian sorts it before 0.6.0)
const VER = '\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.]+)?';
const VER_RE = new RegExp(`^${VER}$`);
const FILE_RE = new RegExp(`^${PKG}_(${VER})_amd64\\.deb$`);
const debVersion = (v) => String(v).replace('-', '~');

function localDir() {
  if (process.env.SAVANNA_UPDATE_DIR) return process.env.SAVANNA_UPDATE_DIR;
  const home = os.homedir();
  const cands = [path.join(home, 'Pobrane', 'apki_claude', PKG), path.join(app.getPath('downloads'), 'apki_claude', PKG)];
  return cands.find((d) => fs.existsSync(d)) || cands[0];
}
const cacheDir = () => path.join(app.getPath('cache'), PKG, 'updates');

// semver order: numbers first; a pre-release (0.6.0-beta) comes before its release (0.6.0)
function cmp(a, b) {
  const [na, pa = ''] = String(a).split('-'), [nb, pb = ''] = String(b).split('-');
  const xa = na.split('.').map(Number), xb = nb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((xa[i] || 0) !== (xb[i] || 0)) return (xa[i] || 0) - (xb[i] || 0);
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa < pb ? -1 : 1;
}

function debFields(file) {
  return new Promise((resolve) => {
    execFile('dpkg-deb', ['-f', file, 'Package', 'Version', 'Architecture', 'Maintainer'], { timeout: 20000 }, (err, out) => {
      if (err) return resolve(null);
      const f = {};
      for (const line of out.split('\n')) { const i = line.indexOf(': '); if (i > 0) f[line.slice(0, i)] = line.slice(i + 2).trim(); }
      resolve(f);
    });
  });
}

async function verify(file, version) {
  const f = await debFields(file);
  if (!f) return 'not a valid .deb package';
  if (f.Package !== PKG) return `package is ${f.Package}, expected ${PKG}`;
  if (f.Version !== debVersion(version)) return `version ${f.Version} does not match ${version}`;
  if (f.Architecture !== 'amd64') return `architecture ${f.Architecture}`;
  if (!/JGu/.test(f.Maintainer || '')) return 'unexpected maintainer';
  return null;
}

async function checkLocal(current) {
  const dir = localDir();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const found = names.map((n) => [n, (n.match(FILE_RE) || [])[1]]).filter(([, v]) => v && cmp(v, current) > 0)
    .sort((a, b) => cmp(b[1], a[1]));
  for (const [name, version] of found) {
    const file = path.join(dir, name);
    if (!(await verify(file, version))) return { version, source: 'local', file, size: fs.statSync(file).size };
  }
  return null;
}

async function checkGithub(current) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch(GH_API, { headers: { 'User-Agent': PKG, Accept: 'application/vnd.github+json' }, signal: ctl.signal });
    if (res.status === 404) return null;           // repository not published (yet)
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
    const rel = await res.json();
    const version = String(rel.tag_name || '').replace(/^v/, '');
    if (!VER_RE.test(version) || cmp(version, current) <= 0) return null;
    const asset = (rel.assets || []).find((a) => a.name === `${PKG}_${version}_amd64.deb`);
    if (!asset || !String(asset.browser_download_url).startsWith(GH_DOWNLOAD)) return null;
    return { version, source: 'github', url: asset.browser_download_url, size: asset.size,
      digest: /^sha256:[0-9a-f]{64}$/.test(asset.digest || '') ? asset.digest.slice(7) : null, notes: String(rel.body || '').slice(0, 4000) };
  } finally {
    clearTimeout(timer);
  }
}

async function check(current) {
  const out = { current, checked: Date.now(), latest: null, errors: [] };
  const results = await Promise.allSettled([checkLocal(current), checkGithub(current)]);
  for (const r of results) {
    if (r.status === 'rejected') out.errors.push(String(r.reason && r.reason.message || r.reason));
    else if (r.value && (!out.latest || cmp(r.value.version, out.latest.version) > 0)) out.latest = r.value;
  }
  return out;
}

async function download(rel, onProgress) {
  if (rel.source === 'local') return rel.file;
  if (!rel.url.startsWith(GH_DOWNLOAD)) throw new Error('unexpected download address');
  fs.mkdirSync(cacheDir(), { recursive: true });
  const dest = path.join(cacheDir(), `${PKG}_${rel.version}_amd64.deb`);
  const res = await fetch(rel.url, { headers: { 'User-Agent': PKG } });
  if (!res.ok || !res.body) throw new Error(`download HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || rel.size || 0;
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(dest + '.part', 'w');
  let got = 0;
  try {
    for await (const chunk of res.body) {
      fs.writeSync(fd, chunk); hash.update(chunk); got += chunk.length;
      if (onProgress && total) onProgress(got / total);
    }
  } finally { fs.closeSync(fd); }
  if (rel.digest && hash.digest('hex') !== rel.digest) { fs.rmSync(dest + '.part', { force: true }); throw new Error('checksum mismatch'); }
  fs.renameSync(dest + '.part', dest);
  return dest;
}

// Installs with the system's own password prompt (polkit). Resolves {ok, message}.
async function install(rel, onProgress) {
  const file = await download(rel, onProgress);
  const bad = await verify(file, rel.version);
  if (bad) throw new Error(bad);
  return new Promise((resolve) => {
    const p = spawn('pkexec', ['/usr/bin/apt-get', 'install', '-y', '--allow-downgrades', path.resolve(file)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 8000) err = err.slice(-8000); });
    p.on('error', (e) => resolve({ ok: false, message: e.message }));
    p.on('close', (code) => resolve(code === 0 ? { ok: true } : { ok: false, code, message: code === 126 || code === 127 ? 'cancelled' : err.trim().split('\n').slice(-3).join('\n') }));
  });
}

module.exports = { check, install, cmp, debVersion, localDir };
