'use strict';
// The folder of the last completed save dialog, so that the next dialog opens there, also after a restart (savedir.json).
// A private window starts from that folder, but what is chosen in it stays in memory, for that window only.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const FILE = 'savedir.json';
let last = String((store.readJSON(FILE, null) || {}).dir || '');
const own = new WeakMap();   // session of a private window -> folder

function usable(d) {
  try { fs.accessSync(d, fs.constants.W_OK | fs.constants.X_OK); return path.isAbsolute(d) && fs.statSync(d).isDirectory(); } catch { return false; }
}
// A folder that is missing now (a drive that is not connected) is skipped, not forgotten.
const get = (ses, isPrivate, fallback) => [isPrivate && own.get(ses), last].find((d) => d && usable(d)) || fallback;
function chosen(ses, isPrivate, file) {
  const d = path.dirname(file);
  if (isPrivate) { own.set(ses, d); return; }
  if (d === last) return;
  last = d;
  try { store.writeJSON(FILE, { dir: d }); } catch (e) { console.warn('[savedir]', e.message); }
}

module.exports = { get, chosen };
