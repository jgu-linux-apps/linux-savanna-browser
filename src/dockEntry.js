'use strict';
// Download progress and count on the dock icon. Ubuntu Dock (and Dash to Dock, KDE's task manager) read the Unity
// "LauncherEntry" D-Bus signal. Electron's own setProgressBar() only sends it when the desktop says "Unity" or "KDE",
// so on Ubuntu's GNOME session nothing appeared. The dock also drops an entry as soon as the process that sent it leaves
// the bus, so a one-shot `gdbus emit` is not enough: we keep one connection open for the life of the app.
// This is a minimal D-Bus client: SASL EXTERNAL auth, Hello, and Update signals of signature "sa{sv}". No dependencies.
const net = require('net');

const IFACE = 'com.canonical.Unity.LauncherEntry';
const OBJ = '/com/canonical/unity/launcherentry/savanna';

// ---- marshalling (little endian)
class Out {
  constructor() { this.b = Buffer.alloc(512); this.n = 0; }
  room(k) { if (this.n + k > this.b.length) { const nb = Buffer.alloc(Math.max(this.b.length * 2, this.n + k)); this.b.copy(nb); this.b = nb; } }
  align(a) { const pad = (a - (this.n % a)) % a; this.room(pad); this.b.fill(0, this.n, this.n + pad); this.n += pad; }
  u8(v) { this.room(1); this.b[this.n++] = v; }
  u32(v) { this.align(4); this.room(4); this.b.writeUInt32LE(v >>> 0, this.n); this.n += 4; }
  i64(v) { this.align(8); this.room(8); this.b.writeBigInt64LE(BigInt(Math.trunc(v)), this.n); this.n += 8; }
  f64(v) { this.align(8); this.room(8); this.b.writeDoubleLE(v, this.n); this.n += 8; }
  bool(v) { this.u32(v ? 1 : 0); }
  str(s) { const d = Buffer.from(String(s), 'utf8'); this.u32(d.length); this.room(d.length + 1); d.copy(this.b, this.n); this.n += d.length; this.b[this.n++] = 0; }
  sig(s) { const d = Buffer.from(s, 'ascii'); this.u8(d.length); this.room(d.length + 1); d.copy(this.b, this.n); this.n += d.length; this.b[this.n++] = 0; }
  // array: writes the length, aligns to the element boundary, runs fill(), then back-fills the byte length
  array(elemAlign, fill) {
    this.u32(0); const at = this.n - 4; this.align(elemAlign); const start = this.n;
    fill(); this.b.writeUInt32LE(this.n - start, at);
  }
  variant(sig, v) {
    this.sig(sig);
    if (sig === 's' || sig === 'o') this.str(v); else if (sig === 'g') this.sig(v);
    else if (sig === 'b') this.bool(v); else if (sig === 'd') this.f64(v); else if (sig === 'x') this.i64(v);
    else throw new Error('unsupported variant ' + sig);
  }
  buf() { return this.b.subarray(0, this.n); }
}

// one message: type 1 = method call, 4 = signal. fields: [[code, sig, value]]
function message(type, serial, fields, body) {
  const m = new Out();
  m.u8(0x6c); m.u8(type); m.u8(type === 1 ? 0 : 1 /* signals: no reply expected */); m.u8(1);
  m.u32(body ? body.length : 0); m.u32(serial);
  m.array(8, () => { for (const [code, sig, val] of fields) { m.align(8); m.u8(code); m.variant(sig, val); } });
  m.align(8);
  return body && body.length ? Buffer.concat([m.buf(), body]) : Buffer.from(m.buf());
}

// body of LauncherEntry.Update: (s app_uri, a{sv} properties). props: [[name, sig, value]]
function updateBody(appUri, props) {
  const o = new Out();
  o.str(appUri);
  o.array(8, () => { for (const [k, sig, v] of props) { o.align(8); o.str(k); o.variant(sig, v); } });
  return Buffer.from(o.buf());
}

function busPath(addr) {
  for (const part of String(addr || '').split(';')) {
    if (!part.startsWith('unix:')) continue;
    const kv = Object.fromEntries(part.slice(5).split(',').map((s) => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))]; }));
    if (kv.path) return kv.path;
    if (kv.abstract) return '\0' + kv.abstract;
  }
  return null;
}

// ---- the connection
function create({ appId, address = process.env.DBUS_SESSION_BUS_ADDRESS, uid = process.getuid ? process.getuid() : 0, log = () => {} } = {}) {
  const appUri = 'application://' + appId;
  let sock = null, ready = false, serial = 1, queued = null, failed = 0, last = null;

  function connect() {
    const p = busPath(address);
    if (!p || sock) return;
    ready = false;
    const s = net.createConnection(p);
    sock = s;
    let authBuf = '';
    s.on('connect', () => s.write('\0AUTH EXTERNAL ' + Buffer.from(String(uid)).toString('hex') + '\r\n'));
    s.on('data', (d) => {
      if (ready) return;   // replies and NameAcquired: nothing we need to read
      authBuf += d.toString('latin1');
      if (!authBuf.includes('\r\n')) return;
      if (!authBuf.startsWith('OK')) { log('auth refused: ' + authBuf.trim()); s.destroy(); return; }
      s.write('BEGIN\r\n');
      s.write(message(1, serial++, [[1, 'o', '/org/freedesktop/DBus'], [2, 's', 'org.freedesktop.DBus'], [3, 's', 'Hello'], [6, 's', 'org.freedesktop.DBus']]));
      ready = true; failed = 0;
      if (queued) { const q = queued; queued = null; send(q); }
    });
    s.on('error', (e) => log('bus: ' + e.message));
    s.on('close', () => { if (sock === s) { sock = null; ready = false; failed++; } });
    s.unref();   // never keep the app alive just for the dock
  }

  function send(props) {
    if (!ready) { queued = props; if (!sock && failed < 5) connect(); return false; }
    sock.write(message(4, serial++, [[1, 'o', OBJ], [2, 's', IFACE], [3, 's', 'Update'], [8, 'g', 'sa{sv}']], updateBody(appUri, props)));
    return true;
  }

  // progress: 0..1, or null to hide the bar; count: number of downloads (0 hides the badge)
  function update(progress, count) {
    const p = progress == null ? null : Math.max(0, Math.min(1, Math.round(progress * 100) / 100));
    const key = p + '|' + count;
    if (key === last) return;
    last = key;
    send([['progress', 'd', p == null ? 0 : p], ['progress-visible', 'b', p != null], ['count', 'x', count || 0], ['count-visible', 'b', count > 0]]);
  }
  function close() { if (sock) { sock.end(); sock = null; } ready = false; }
  return { update, close, state: () => ({ last, ready }) };
}

module.exports = { create, _internal: { message, updateBody, busPath, Out } };
