'use strict';
// Names of the backup file in the clouds, and which of the files found there belongs to this Savanna.
const NAMES = { pl: { dir: 'Savanna – kopia zapasowa', file: 'Kopia zapasowa Savanny' }, en: { dir: 'Savanna – backup', file: 'Savanna backup' } };
const OLD = { dir: 'Savanna', file: 'Savanna Profile' };   // up to 0.9.3
const RE = /^(?:Kopia zapasowa Savanny|Savanna backup|Savanna Profile)(?: \(([^/]{1,40})\))?\.savanna$/;
const clean = (s) => String(s || '').replace(/[/\\()\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
// a separate profile has a file of its own: two profiles must not overwrite each other
const names = (lang, profileName = '') => { const n = NAMES[lang] || NAMES.en, p = clean(profileName); return { dir: n.dir, name: n.file + (p ? ` (${p})` : '') + '.savanna' }; };
// files: [{name, modified, ...}] -> the newest one of this profile
function pick(files, profileName = '') {
  const mine = clean(profileName);
  return (files || []).filter((f) => { const m = RE.exec(f.name); return m && (m[1] || '') === mine; }).sort((a, b) => b.modified - a.modified)[0] || null;
}
// a folder on Google Drive as typed by the user
const folder = (s) => String(s || '').split('/').map((x) => x.replace(/[\u0000-\u001f]/g, ' ').trim()).filter((x) => x && x !== '.' && x !== '..').join('/').slice(0, 150);
module.exports = { NAMES, OLD, RE, names, pick, folder };
