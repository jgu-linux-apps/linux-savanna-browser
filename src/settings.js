'use strict';
const { readJSON, saveSoon } = require('./store');

const SEARCH = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
};

// the user's own search engines: {id, name, url with %s, key}; `key` typed first in the address bar picks that engine
const cleanEngines = (l) => (Array.isArray(l) ? l : []).filter((x) => x && /^c[a-z0-9]{4,}$/.test(x.id) && /^https?:\/\/[^\s]+$/.test(x.url) && x.url.includes('%s') && String(x.name || '').trim())
  .slice(0, 30).map((x) => ({ id: x.id, name: String(x.name).trim().slice(0, 40), url: x.url, key: String(x.key || '').trim().toLowerCase().replace(/\s+/g, '').slice(0, 12) }));
const engines = () => Object.assign({}, SEARCH, Object.fromEntries(cleanEngines(settings.searchCustom).map((x) => [x.id, x])));
const engine = () => engines()[settings.search] || SEARCH[DEFAULTS.search];
// "yt cats" -> the engine with the key "yt" searches for "cats"; null when no key matches
function searchUrl(text, only = false) {
  const m = /^(\S+)\s+(.+)$/s.exec(String(text).trim());
  const own = m && cleanEngines(settings.searchCustom).find((x) => x.key && x.key === m[1].toLowerCase());
  if (!own && only) return null;
  return (own || engine()).url.replaceAll('%s', () => encodeURIComponent(own ? m[2] : text));
}

const DEFAULTS = {
  search: 'duckduckgo',
  searchCustom: [],        // own search engines (cleanEngines)
  shield: true,            // ad and tracker blocking
  httpsOnly: true,         // upgrade http:// and warn before falling back
  thirdPartyCookies: false, // false = blocked
  fingerprint: true,       // canvas/audio noise, generic hardware values
  stripTracking: true,     // remove utm_*, fbclid, gclid ... from URLs
  gpc: true,               // Global Privacy Control signal
  restoreSession: true,
  confirmClose: true,      // ask before closing a window with more than one tab
  bookmarksBar: true,
  doh: 'off',              // off | cloudflare | quad9
  language: 'auto',        // auto | pl | en
  updateCheck: true,       // check for new versions at start and every 12 h
  signinReset: false,      // internal: Google sign-in cookies were reset once (0.5.1)
  cardAutofill: true,      // offer saved payment cards on card forms
  savePasswords: true,     // offer to save passwords after logging in
  autofillPasswords: true, // list saved logins under login fields
  icloudAppleId: '',       // Apple ID for iCloud Drive pick-up (the password is never stored)
  icloudAutoCheck: true,   // look for new Safari exports in iCloud Drive every 30 min
  icloudSeen: [],          // export files already reported
  profileEnabled: false,   // encrypted profile backup is set up (the key is in the GNOME keyring)
  profileUploadICloud: true, // keep the backup in iCloud Drive/Savanna as well
  profileLastBackup: 0,
  profileLastUpload: 0,
  icloudUploadError: '',   // why the newest backup is not in iCloud Drive ('' = it is, or it was not tried)
  gdriveOn: false,         // signed in to Google Drive (the token is in the GNOME keyring)
  gdriveAccount: '',
  gdriveUpload: true,      // keep the backup in Google Drive
  gdriveFolder: '',
  gdriveFolderId: '',      // the folder may be moved or renamed on Drive
  gdriveLastUpload: 0,
  gdriveUploadError: '',
  darkMode: 'system',      // system | always | off: dark mode for web pages
  darkToggled: [],         // sites where the user flipped dark mode for this site
  downloadDir: '',         // '' = the system Downloads folder
  downloadAsk: false,      // ask where to save every download
  shieldPolish: true,      // Polish filter list (MajkiIT) on top of EasyList/EasyPrivacy
  shieldCookies: true,     // hide cookie banners (EasyList Cookie, uBlock annoyances-cookies, Polish GDPR list)
  phishing: true,          // stop pages on open phishing lists (CERT Polska, phishing-filter)
  translateTo: 'auto',     // target language; auto = the interface language
  translateEngine: 'local', // local (Bergamot, offline) | google | deepl | libre
  translateOffer: true,    // address-bar icon when a page is in another language
  translateAlways: [],     // languages translated automatically
  translateNever: [],      // sites never offered a translation
  reader: null,            // look of the reader: {theme, font, size, width} (reader.js)
  speakRate: 1,            // read aloud: speed
  speakVoices: {},         // read aloud: {language: voice id} (speech.js)
  sleepTabs: true,         // background tabs not used for 30 minutes give their memory back
  spell: true,             // check spelling in text fields
  spellLangs: [],          // [] = the interface language and English
  libreUrl: '',            // LibreTranslate server (the API key is in the keyring)
};

const settings = Object.assign({}, DEFAULTS, readJSON('settings.json', {}));
settings.searchCustom = cleanEngines(settings.searchCustom);
if (!engines()[settings.search]) settings.search = DEFAULTS.search;

const listeners = new Set();

function set(patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS)) continue;
    if (typeof v !== typeof DEFAULTS[k] || Array.isArray(v) !== Array.isArray(DEFAULTS[k])) continue;
    if (k === 'darkMode' && !['system', 'always', 'off'].includes(v)) continue;
    if (k === 'search' && !engines()[v]) continue;
    if (k === 'searchCustom') { settings.searchCustom = cleanEngines(v); if (!engines()[settings.search]) settings.search = DEFAULTS.search; continue; }
    if (k === 'translateEngine' && !['local', 'google', 'deepl', 'libre'].includes(v)) continue;
    if (k === 'translateTo' && !/^(auto|[a-z]{2,3})$/.test(v)) continue;
    settings[k] = v;
  }
  saveSoon('settings.json', () => settings);
  for (const fn of listeners) fn(settings);
  return settings;
}

module.exports = { settings, set, SEARCH, engines, searchUrl, DEFAULTS, onChange: (fn) => listeners.add(fn) };
