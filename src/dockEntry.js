'use strict';
// The dock icon: download progress, a count badge and a right-click menu (quicklist).
// Ubuntu Dock (and Dash to Dock, KDE's task manager) read the Unity "LauncherEntry" D-Bus signal. Electron's own
// setProgressBar() only sends it when the desktop says "Unity" or "KDE", so on Ubuntu's GNOME session nothing appeared.
// The dock drops an entry as soon as the process that sent it leaves the bus, so a one-shot `gdbus emit` is not enough:
// we keep one connection open for the life of the app. The quicklist is a com.canonical.dbusmenu object served on
// that same connection; the dock reads it with libdbusmenu when the icon is right-clicked.
// This is a minimal D-Bus peer (SASL EXTERNAL, little-endian messages, generic marshalling). No dependencies.
const net = require('net');

const IFACE = 'com.canonical.Unity.LauncherEntry';
const OBJ = '/com/canonical/unity/launcherentry/savanna';
const MENU = '/io/github/jgu/Savanna/DockMenu';
const DBUSMENU = 'com.canonical.dbusmenu';

// ---------------------------------------------------------------- signatures
// split a signature into complete types: 'isv' -> ['i','s','v'], 'a{sv}(ii)' -> ['a{sv}','(ii)']
function splitSig(sig) {
  const out = [];
  let i = 0;
  const one = () => {
    const c = sig[i];
    if (c === 'a') { i++; return 'a' + one(); }
    if (c === '(' || c === '{') {
      const close = c === '(' ? ')' : '}';
      let depth = 0, j = i;
      for (; j < sig.length; j++) { if (sig[j] === c) depth++; else if (sig[j] === close && --depth === 0) break; }
      const t = sig.slice(i, j + 1); i = j + 1; return t;
    }
    i++; return c;
  };
  while (i < sig.length) out.push(one());
  return out;
}
const ALIGN = { y: 1, g: 1, v: 1, n: 2, q: 2, b: 4, i: 4, u: 4, s: 4, o: 4, a: 4, x: 8, t: 8, d: 8, '(': 8, '{': 8 };
const alignOf = (t) => ALIGN[t[0]];

// ---------------------------------------------------------------- writer (offsets are from the message start)
class Out {
  constructor() { this.b = Buffer.alloc(256); this.n = 0; }
  room(k) { if (this.n + k > this.b.length) { const nb = Buffer.alloc(Math.max(this.b.length * 2, this.n + k)); this.b.copy(nb); this.b = nb; } }
  align(a) { const pad = (a - (this.n % a)) % a; this.room(pad); this.b.fill(0, this.n, this.n + pad); this.n += pad; }
  u8(v) { this.room(1); this.b[this.n++] = v & 0xff; }
  num(size, fn, v) { this.align(size); this.room(size); this.b[fn](v, this.n); this.n += size; }
  str(s) { const d = Buffer.from(String(s), 'utf8'); this.num(4, 'writeUInt32LE', d.length); this.room(d.length + 1); d.copy(this.b, this.n); this.n += d.length; this.b[this.n++] = 0; }
  sig(s) { const d = Buffer.from(s, 'ascii'); this.u8(d.length); this.room(d.length + 1); d.copy(this.b, this.n); this.n += d.length; this.b[this.n++] = 0; }
  value(t, v) {
    switch (t[0]) {
      case 'y': return this.u8(v);
      case 'b': return this.num(4, 'writeUInt32LE', v ? 1 : 0);
      case 'n': return this.num(2, 'writeInt16LE', v);
      case 'q': return this.num(2, 'writeUInt16LE', v);
      case 'i': return this.num(4, 'writeInt32LE', v | 0);
      case 'u': return this.num(4, 'writeUInt32LE', v >>> 0);
      case 'x': return this.num(8, 'writeBigInt64LE', BigInt(Math.trunc(v)));
      case 't': return this.num(8, 'writeBigUInt64LE', BigInt(Math.trunc(v)));
      case 'd': return this.num(8, 'writeDoubleLE', v);
      case 's': case 'o': return this.str(v);
      case 'g': return this.sig(v);
      case 'v': this.sig(v[0]); return this.value(v[0], v[1]);
      case 'a': {
        const et = t.slice(1);
        this.num(4, 'writeUInt32LE', 0); const at = this.n - 4;
        this.align(alignOf(et)); const start = this.n;
        for (const e of v) this.value(et, e);
        this.b.writeUInt32LE(this.n - start, at);
        return;
      }
      case '(': case '{': {
        this.align(8);
        const parts = splitSig(t.slice(1, -1));
        parts.forEach((pt, k) => this.value(pt, v[k]));
        return;
      }
      default: throw new Error('cannot write type ' + t);
    }
  }
  buf() { return Buffer.from(this.b.subarray(0, this.n)); }
}

// ---------------------------------------------------------------- reader
class In {
  constructor(b, pos = 0) { this.b = b; this.p = pos; }
  align(a) { this.p += (a - (this.p % a)) % a; }
  num(size, fn) { this.align(size); const v = this.b[fn](this.p); this.p += size; return v; }
  str() { const n = this.num(4, 'readUInt32LE'); const s = this.b.toString('utf8', this.p, this.p + n); this.p += n + 1; return s; }
  sig() { const n = this.b[this.p++]; const s = this.b.toString('ascii', this.p, this.p + n); this.p += n + 1; return s; }
  value(t) {
    switch (t[0]) {
      case 'y': return this.b[this.p++];
      case 'b': return this.num(4, 'readUInt32LE') !== 0;
      case 'n': return this.num(2, 'readInt16LE');
      case 'q': return this.num(2, 'readUInt16LE');
      case 'i': return this.num(4, 'readInt32LE');
      case 'u': return this.num(4, 'readUInt32LE');
      case 'x': return Number(this.num(8, 'readBigInt64LE'));
      case 't': return Number(this.num(8, 'readBigUInt64LE'));
      case 'd': return this.num(8, 'readDoubleLE');
      case 's': case 'o': return this.str();
      case 'g': return this.sig();
      case 'v': { const s = this.sig(); return [s, this.value(s)]; }
      case 'a': {
        const et = t.slice(1);
        const len = this.num(4, 'readUInt32LE');
        this.align(alignOf(et));
        const end = this.p + len, out = [];
        while (this.p < end) out.push(this.value(et));
        return out;
      }
      case '(': case '{': {
        this.align(8);
        return splitSig(t.slice(1, -1)).map((pt) => this.value(pt));
      }
      default: throw new Error('cannot read type ' + t);
    }
  }
}

// ---------------------------------------------------------------- messages
const T = { CALL: 1, RETURN: 2, ERROR: 3, SIGNAL: 4 };
const F = { PATH: 1, INTERFACE: 2, MEMBER: 3, ERROR_NAME: 4, REPLY_SERIAL: 5, DESTINATION: 6, SENDER: 7, SIGNATURE: 8 };
const FIELD_SIG = { 1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g' };

// type, serial, fields {code: value}, body signature + values
function message(type, serial, fields, sig = '', values = []) {
  const body = new Out();
  splitSig(sig).forEach((t, k) => body.value(t, values[k]));
  const bodyBuf = body.buf();
  const m = new Out();
  m.u8(0x6c); m.u8(type); m.u8(type === T.CALL ? 0 : 1); m.u8(1);
  m.value('u', bodyBuf.length); m.value('u', serial);
  const f = Object.entries(fields).filter(([, v]) => v != null).map(([c, v]) => [+c, [FIELD_SIG[c], v]]);
  if (sig) f.push([F.SIGNATURE, ['g', sig]]);
  m.value('a(yv)', f);
  m.align(8);
  return Buffer.concat([m.buf(), bodyBuf]);
}

// one complete message at the start of buf, or null when more bytes are needed
function parse(buf) {
  if (buf.length < 16) return null;
  if (buf[0] !== 0x6c) throw new Error('big-endian message');   // never sent by GLib/dbus on x86
  const bodyLen = buf.readUInt32LE(4), fieldsLen = buf.readUInt32LE(12);
  const headEnd = 16 + fieldsLen + ((8 - ((16 + fieldsLen) % 8)) % 8);
  const total = headEnd + bodyLen;
  if (buf.length < total) return null;
  const r = new In(buf, 12);
  const fields = {};
  for (const [code, [, v]] of r.value('a(yv)')) fields[code] = v;
  const sig = fields[F.SIGNATURE] || '';
  const b = new In(buf.subarray(0, total), headEnd);
  // alignment inside the body is counted from the body start, which is 8-aligned in the message: same thing
  let body = [];
  try { body = splitSig(sig).map((t) => b.value(t)); } catch { body = []; }
  return { type: buf[1], flags: buf[2], serial: buf.readUInt32LE(8), fields, sig, body, size: total };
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

const INTROSPECT = `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node><interface name="com.canonical.dbusmenu">
<property name="Version" type="u" access="read"/><property name="TextDirection" type="s" access="read"/>
<property name="Status" type="s" access="read"/><property name="IconThemePath" type="as" access="read"/>
<method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/><arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
<method name="GetGroupProperties"><arg type="ai" direction="in"/><arg type="as" direction="in"/><arg type="a(ia{sv})" direction="out"/></method>
<method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
<method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
<method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
<method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
<method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
<signal name="ItemsPropertiesUpdated"><arg type="a(ia{sv})"/><arg type="a(ias)"/></signal>
<signal name="LayoutUpdated"><arg type="u"/><arg type="i"/></signal>
<signal name="ItemActivationRequested"><arg type="i"/><arg type="u"/></signal>
</interface></node>`;

// ---------------------------------------------------------------- the connection
function create({ appId, address = process.env.DBUS_SESSION_BUS_ADDRESS, uid = process.getuid ? process.getuid() : 0, log = () => {} } = {}) {
  const appUri = 'application://' + appId;
  let sock = null, ready = false, serial = 1, failed = 0, last = null, lastProps = null, inbuf = Buffer.alloc(0);
  let menu = [], revision = 1, clicks = 0;

  // dbusmenu items: root 0, then 1..n. Ubuntu Dock shows labels as they are (no '_' mnemonics).
  const itemProps = (it) => it.type === 'separator' ? [['type', ['s', 'separator']]]
    : [['label', ['s', String(it.label)]], ['enabled', ['b', it.enabled !== false]], ['visible', ['b', true]]];
  const node = (id) => id === 0
    ? [0, [['children-display', ['s', 'submenu']]], menu.map((it, k) => ['(ia{sv}av)', [k + 1, itemProps(it), []]])]
    : [id, menu[id - 1] ? itemProps(menu[id - 1]) : [], []];
  const propsOf = (id) => (id === 0 ? node(0)[1] : node(id)[1]);
  const menuPropsAll = [['Version', ['u', 3]], ['TextDirection', ['s', 'ltr']], ['Status', ['s', 'normal']], ['IconThemePath', ['as', []]]];

  function write(buf) { if (sock && ready) sock.write(buf); }
  function reply(m, sig = '', values = []) {
    if (m.flags & 1) return;   // NO_REPLY_EXPECTED
    write(message(T.RETURN, serial++, { [F.REPLY_SERIAL]: m.serial, [F.DESTINATION]: m.fields[F.SENDER] }, sig, values));
  }
  function error(m, name, text) {
    if (m.flags & 1) return;
    write(message(T.ERROR, serial++, { [F.REPLY_SERIAL]: m.serial, [F.DESTINATION]: m.fields[F.SENDER], [F.ERROR_NAME]: name }, 's', [text]));
  }
  function activate(id) {
    const it = menu[id - 1];
    if (it && it.click && it.enabled !== false) { clicks++; setImmediate(() => { try { it.click(); } catch (e) { log('menu: ' + e.message); } }); }
  }
  function onCall(m) {
    const path = m.fields[F.PATH], iface = m.fields[F.INTERFACE] || '', member = m.fields[F.MEMBER];
    if (iface === 'org.freedesktop.DBus.Peer' && member === 'Ping') return reply(m);
    if (path !== MENU) return error(m, 'org.freedesktop.DBus.Error.UnknownObject', 'no such object');
    if (iface === 'org.freedesktop.DBus.Introspectable' && member === 'Introspect') return reply(m, 's', [INTROSPECT]);
    if (iface === 'org.freedesktop.DBus.Properties') {
      if (member === 'GetAll') return reply(m, 'a{sv}', [m.body[0] === DBUSMENU ? menuPropsAll : []]);
      if (member === 'Get') { const p = menuPropsAll.find(([k]) => k === m.body[1]); return p ? reply(m, 'v', [p[1]]) : error(m, 'org.freedesktop.DBus.Error.UnknownProperty', 'no such property'); }
      return error(m, 'org.freedesktop.DBus.Error.PropertyReadOnly', 'read-only');
    }
    if (iface && iface !== DBUSMENU) return error(m, 'org.freedesktop.DBus.Error.UnknownInterface', 'unknown interface');
    switch (member) {
      case 'GetLayout': { const id = m.body[0] | 0; return reply(m, 'u(ia{sv}av)', [revision, node(id > menu.length ? 0 : id)]); }
      case 'GetGroupProperties': { const ids = (m.body[0] && m.body[0].length) ? m.body[0] : [0, ...menu.map((_, k) => k + 1)]; return reply(m, 'a(ia{sv})', [ids.filter((id) => id <= menu.length).map((id) => [id, propsOf(id)])]); }
      case 'GetProperty': { const p = propsOf(m.body[0] | 0).find(([k]) => k === m.body[1]); return p ? reply(m, 'v', [p[1]]) : error(m, 'org.freedesktop.DBus.Error.InvalidArgs', 'no such property'); }
      case 'Event': if (m.body[1] === 'clicked') activate(m.body[0]); return reply(m);
      case 'EventGroup': for (const [id, ev] of m.body[0] || []) if (ev === 'clicked') activate(id); return reply(m, 'ai', [[]]);
      case 'AboutToShow': return reply(m, 'b', [false]);
      case 'AboutToShowGroup': return reply(m, 'aiai', [[], []]);
      default: return error(m, 'org.freedesktop.DBus.Error.UnknownMethod', 'unknown method ' + member);
    }
  }
  function onData(d) {
    inbuf = inbuf.length ? Buffer.concat([inbuf, d]) : d;
    for (;;) {
      let m;
      try { m = parse(inbuf); } catch (e) { log('bus: ' + e.message); inbuf = Buffer.alloc(0); return; }
      if (!m) return;
      inbuf = inbuf.subarray(m.size);
      if (m.type === T.CALL) { try { onCall(m); } catch (e) { log('call: ' + e.message); error(m, 'org.freedesktop.DBus.Error.Failed', String(e.message)); } }
    }
  }

  function connect() {
    const p = busPath(address);
    if (!p || sock) return;
    ready = false;
    const s = net.createConnection(p);
    sock = s;
    let auth = '';
    s.on('connect', () => s.write('\0AUTH EXTERNAL ' + Buffer.from(String(uid)).toString('hex') + '\r\n'));
    s.on('data', (d) => {
      if (sock !== s) return;   // closed: late bus traffic must not restart the handshake ("write after end")
      if (ready) return onData(d);
      auth += d.toString('latin1');
      if (!auth.includes('\r\n')) return;
      if (!auth.startsWith('OK')) { log('auth refused: ' + auth.trim()); s.destroy(); return; }
      s.write('BEGIN\r\n');
      ready = true; failed = 0;
      write(message(T.CALL, serial++, { [F.PATH]: '/org/freedesktop/DBus', [F.INTERFACE]: 'org.freedesktop.DBus', [F.MEMBER]: 'Hello', [F.DESTINATION]: 'org.freedesktop.DBus' }));
      if (lastProps) emit(lastProps);
    });
    s.on('error', (e) => log('bus: ' + e.message));
    s.on('close', () => { if (sock === s) { sock = null; ready = false; failed++; } });
    s.unref();   // never keep the app alive just for the dock
  }

  function emit(props) {
    lastProps = props;
    if (!ready) { if (!sock && failed < 5) connect(); return false; }
    write(message(T.SIGNAL, serial++, { [F.PATH]: OBJ, [F.INTERFACE]: IFACE, [F.MEMBER]: 'Update' }, 'sa{sv}', [appUri, props]));
    return true;
  }

  // progress: 0..1, or null to hide the bar; count: number of downloads (0 hides the badge)
  function update(progress, count) {
    const p = progress == null ? null : Math.max(0, Math.min(1, Math.round(progress * 100) / 100));
    const key = p + '|' + count;
    if (key === last) return;
    last = key;
    emit([['progress', ['d', p == null ? 0 : p]], ['progress-visible', ['b', p != null]], ['count', ['x', count || 0]],
      ['count-visible', ['b', count > 0]], ['quicklist', ['s', MENU]]]);
  }
  // items: [{label, enabled, click}] or {type: 'separator'}
  function setMenu(items) {
    const sig = JSON.stringify(items.map((i) => [i.type, i.label, i.enabled]));
    const old = JSON.stringify(menu.map((i) => [i.type, i.label, i.enabled]));
    menu = items.slice();
    if (sig === old) return;
    revision++;
    write(message(T.SIGNAL, serial++, { [F.PATH]: MENU, [F.INTERFACE]: DBUSMENU, [F.MEMBER]: 'LayoutUpdated' }, 'ui', [revision, 0]));
  }
  function close() { if (sock) { sock.end(); sock = null; } ready = false; }
  return { update, setMenu, close, state: () => ({ last, ready, revision, items: menu.length, clicks }) };
}

module.exports = { create, MENU, _internal: { message, parse, busPath, splitSig, Out, In } };
