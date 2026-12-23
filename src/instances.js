'use strict';
// Profiles ("Private", "Work") and sites as separate apps. Each one is a Savanna process of its own with its own data
// folder, so history, cookies, passwords and the single-instance lock are separate without any further rules.
//   <data>/                 the default profile
//   <data>/profiles.json    [{id, name, color}]
//   <data>/profiles/<id>/   data of a profile
//   <data>/apps/<id>/       data of a site opened as an app; app.json = {id, name, url}
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID = /^[a-z0-9]{6,24}$/;
const COLORS = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'cyan', 'grey'];
const argOf = (argv, name) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : ''; };
const newId = () => crypto.randomBytes(5).toString('hex');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };

// which one is this process? -> {kind: 'main' | 'profile' | 'app', id, name, color, url, root, dir}
function identify(argv, root) {
  const p = argOf(argv, 'savanna-profile'), a = argOf(argv, 'savanna-app');
  if (ID.test(a)) { const o = read(path.join(root, 'apps', a, 'app.json'), null); if (o && /^https?:/.test(o.url)) return { kind: 'app', id: a, name: String(o.name || ''), url: o.url, root, dir: path.join(root, 'apps', a) }; }
  if (ID.test(p)) { const o = profiles(root).find((x) => x.id === p); if (o) return { kind: 'profile', ...o, root, dir: path.join(root, 'profiles', p) }; }
  return { kind: 'main', id: '', root, dir: root };
}

const listFile = (root) => path.join(root, 'profiles.json');
function profiles(root) {
  const l = read(listFile(root), []);
  return (Array.isArray(l) ? l : []).filter((x) => x && ID.test(x.id) && typeof x.name === 'string').map((x) => ({ id: x.id, name: x.name, color: COLORS.includes(x.color) ? x.color : 'blue' }));
}
function addProfile(root, name, color) {
  const l = profiles(root), n = String(name || '').trim().slice(0, 30);
  if (!n) return null;
  const p = { id: newId(), name: n, color: COLORS.includes(color) ? color : COLORS.find((c) => !l.some((x) => x.color === c)) || 'blue' };
  write(listFile(root), [...l, p]); fs.mkdirSync(path.join(root, 'profiles', p.id), { recursive: true, mode: 0o700 });
  return p;
}
function updateProfile(root, id, { name, color }) {
  write(listFile(root), profiles(root).map((x) => (x.id !== id ? x : { id, name: String(name || '').trim().slice(0, 30) || x.name, color: COLORS.includes(color) ? color : x.color })));
}
// a running instance holds Chromium's lock: a link named SingletonLock -> host-pid
function running(dir) {
  try { const pid = Number(fs.readlinkSync(path.join(dir, 'SingletonLock')).split('-').pop()); process.kill(pid, 0); return pid; } catch (e) { return e.code === 'EPERM' ? -1 : 0; }
}
// Widevine is a 20 MB download at the first start, and no window opens before it is there. A new profile or app takes the
// copy the default profile already has (the hint file names its folder with the full path, so that is written anew).
function shareCdm(root, dir) {
  const from = path.join(root, 'WidevineCdm'), to = path.join(dir, 'WidevineCdm'), hint = 'latest-component-updated-widevine-cdm';
  if (root === dir || fs.existsSync(to)) return false;
  const cur = read(path.join(from, hint), null), v = cur && path.basename(String(cur.Path || ''));
  if (!v || !/^[\d.]+$/.test(v) || !fs.existsSync(path.join(from, v, 'manifest.json'))) return false;
  const tmp = to + '.new';
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.cpSync(path.join(from, v), path.join(tmp, v), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
    fs.writeFileSync(path.join(tmp, hint), JSON.stringify({ Path: path.join(to, v) })); fs.renameSync(tmp, to); return true;
  } catch { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} return false; }
}
const dirOf = (root, kind, id) => { if (!ID.test(id)) throw new Error('bad id'); return path.join(root, kind === 'app' ? 'apps' : 'profiles', id); };
// the entry goes from the list; its folder is moved to the trash by the caller
function dropProfile(root, id) { write(listFile(root), profiles(root).filter((x) => x.id !== id)); return dirOf(root, 'profile', id); }

// ---------------------------------------------------------------- sites as apps
function apps(root) {
  let ids = []; try { ids = fs.readdirSync(path.join(root, 'apps')); } catch {}
  return ids.filter((x) => ID.test(x)).map((id) => read(path.join(root, 'apps', id, 'app.json'), null)).filter((x) => x && ID.test(x.id) && /^https?:/.test(x.url)).sort((a, b) => a.name.localeCompare(b.name));
}
const desktopId = (id) => `linux-savanna-browser-app-${id}`;
const entry = (s) => String(s).replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '\\\\').trim();
// quoted for Exec=: https://specifications.freedesktop.org/desktop-entry-spec/latest/exec-variables.html
const execArg = (s) => '"' + String(s).replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%') + '"';
function desktopFile(o, cmd, icon) {
  return ['[Desktop Entry]', 'Type=Application', `Name=${entry(o.name)}`, `Exec=${cmd.map((c, i) => (i || /[^\w@%+=:,./-]/.test(c) ? execArg(c) : c)).join(' ')}`, `Icon=${icon}`, 'Terminal=false',
    'Categories=Network;', `StartupWMClass=${desktopId(o.id)}`, 'StartupNotify=true', `X-Savanna-App=${o.id}`, ''].join('\n');
}
function addApp(root, dataHome, { name, url, png }, cmd) {
  if (!/^https?:/.test(url || '')) return null;
  const o = { id: newId(), name: String(name || new URL(url).hostname).replace(/\s+/g, ' ').trim().slice(0, 40), url };
  write(path.join(root, 'apps', o.id, 'app.json'), o);
  let icon = 'linux-savanna-browser';
  if (png) { icon = path.join(root, 'apps', o.id, 'icon.png'); fs.writeFileSync(icon, png); }
  const f = path.join(dataHome, 'applications', desktopId(o.id) + '.desktop');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, desktopFile(o, [...cmd, `--savanna-app=${o.id}`], icon));
  return o;
}
function dropApp(root, dataHome, id) {
  const dir = dirOf(root, 'app', id);
  fs.rmSync(path.join(dataHome, 'applications', desktopId(id) + '.desktop'), { force: true });
  return dir;
}
module.exports = { identify, profiles, addProfile, updateProfile, dropProfile, running, shareCdm, apps, addApp, dropApp, desktopId, desktopFile, dirOf, COLORS };
