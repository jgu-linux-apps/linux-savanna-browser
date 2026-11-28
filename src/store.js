'use strict';
// Small JSON files in ~/.config/linux-savanna-browser with atomic writes and debounced saving.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const dir = () => app.getPath('userData');

function readJSON(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir(), name), 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJSON(name, data) {
  const file = path.join(dir(), name);
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const timers = new Map();
function saveSoon(name, getData, ms = 800) {
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => {
    timers.delete(name);
    try { writeJSON(name, getData()); } catch (e) { console.warn('[store] save failed', name, e.message); }
  }, ms));
}

function flushAll(savers) {
  for (const [name, getData] of savers) {
    if (timers.has(name)) {
      clearTimeout(timers.get(name));
      timers.delete(name);
      try { writeJSON(name, getData()); } catch {}
    }
  }
}

module.exports = { readJSON, writeJSON, saveSoon, flushAll, dir };
