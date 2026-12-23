'use strict';
// What each site may do (camera, microphone, location, notifications ...). Pure logic, no Electron: see tests/sites_test.js.
// Stored as {"https://example.com|camera": true|false}; a missing key means "ask".
const KINDS = ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read', 'display-capture', 'midi', 'openExternal'];

// "https://example.com/" (what Electron's check handler passes) and "https://example.com/a?b" are the same site
function originOf(url) {
  try { const o = new URL(url).origin; return /^https?:\/\//.test(o) ? o : ''; } catch { return ''; }
}

// Electron's permission name + details -> our kinds. "media" covers the camera and the microphone.
function kindsOf(permission, details = {}) {
  if (permission === 'media') {
    if (details.mediaTypes && !details.mediaTypes.length) return ['display-capture'];   // getDisplayMedia comes in as "media" without types
    const asked = [].concat(details.mediaTypes || [], details.mediaType || []);
    const out = [];
    if (asked.includes('video')) out.push('camera');
    if (asked.includes('audio')) out.push('microphone');
    return out.length ? out : ['camera', 'microphone'];
  }
  if (permission === 'midiSysex') return ['midi'];
  return KINDS.includes(permission) ? [permission] : [];
}

class Perms {
  constructor(data = {}, onChange = () => {}) {
    this.data = {};
    this.temp = new Set();   // allowed without "remember": valid until Savanna quits
    this.onChange = onChange;
    for (const [key, v] of Object.entries(data)) {
      const i = key.lastIndexOf('|'), origin = originOf(key.slice(0, i)), kind = key.slice(i + 1);
      if (i < 0 || !origin || typeof v !== 'boolean') continue;
      // up to 0.6.9 the camera and the microphone shared one "media" entry
      for (const k of kindsOf(kind)) if (!(`${origin}|${k}` in this.data)) this.data[`${origin}|${k}`] = v;
    }
  }

  get(origin, kind) { return this.data[`${originOf(origin)}|${kind}`]; }

  // value: true, false, or null to ask again
  set(origin, kind, value) {
    const o = originOf(origin);
    if (!o || !KINDS.includes(kind)) return false;
    const key = `${o}|${kind}`;
    this.temp.delete(key);
    if (typeof value === 'boolean') this.data[key] = value; else delete this.data[key];
    this.onChange(o);
    return true;
  }

  allowForNow(origin, kind) { const o = originOf(origin); if (o && KINDS.includes(kind)) { this.temp.add(`${o}|${kind}`); this.onChange(o); } }

  // may the site use all of these right now, without asking?
  allowed(origin, kinds) {
    const o = originOf(origin);
    return !!o && kinds.length > 0 && kinds.every((k) => this.data[`${o}|${k}`] === true || (this.data[`${o}|${k}`] === undefined && this.temp.has(`${o}|${k}`)));
  }

  // what to do with a request: 'allow', 'block' or the kinds that still need an answer
  decide(origin, kinds) {
    if (!originOf(origin) || !kinds.length) return 'block';
    if (kinds.some((k) => this.get(origin, k) === false)) return 'block';
    const open = kinds.filter((k) => this.get(origin, k) !== true);
    return open.length ? open : 'allow';
  }

  undecided(origin) { return KINDS.filter((k) => this.get(origin, k) === undefined && !this.temp.has(`${originOf(origin)}|${k}`)); }

  // every remembered decision, grouped by site
  list() {
    const by = new Map();
    for (const [key, v] of Object.entries(this.data)) {
      const i = key.lastIndexOf('|'), o = key.slice(0, i);
      if (!by.has(o)) by.set(o, {});
      by.get(o)[key.slice(i + 1)] = v;
    }
    return [...by].map(([origin, perms]) => ({ origin, perms })).sort((a, b) => a.origin.replace(/^https?:\/\/(www\.)?/, '').localeCompare(b.origin.replace(/^https?:\/\/(www\.)?/, '')));
  }

  forget(origin) {
    const o = originOf(origin);
    for (const k of KINDS) { delete this.data[`${o}|${k}`]; this.temp.delete(`${o}|${k}`); }
    this.onChange(o);
  }

  clear() { this.data = {}; this.temp.clear(); this.onChange(''); }
}

module.exports = { KINDS, originOf, kindsOf, Perms };
