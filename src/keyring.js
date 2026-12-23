'use strict';
// Client for keyring_store.py (GNOME keyring through libsecret). In UI tests (SAVANNA_TEST_PLAINVAULT) an
// in-memory store is used instead, so tests never touch a real keyring.
const path = require('path');
const { spawn } = require('child_process');

const TEST = !!process.env.SAVANNA_TEST_PLAINVAULT;
const mem = { pw: new Map(), key: new Map(), card: new Map() };

let space = '';   // entries of a profile or of a site opened as an app (letters and digits)
let proc = null;
function start() {
  if (proc) return;
  const p = spawn('python3', ['-I', path.join(__dirname, 'keyring_store.py'), ...(space ? [space] : [])], { stdio: ['pipe', 'pipe', 'ignore'] });
  const q = [];
  let out = '';
  p.queue = q;
  p.stdout.on('data', (d) => {
    out += d;
    let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, i); out = out.slice(i + 1);
      const r = q.shift();
      if (r) { try { r(JSON.parse(line)); } catch { r({ ok: false, error: 'bad_reply' }); } }
    }
  });
  p.on('exit', () => { for (const r of q.splice(0)) r({ ok: false, error: 'helper_exited' }); if (proc === p) proc = null; });
  p.on('error', () => {});
  proc = p;
}

function call(req) {
  if (TEST) return Promise.resolve(fake(req));
  start();
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 60000);   // an unlock dialog may be open
    proc.queue.push((r) => { clearTimeout(timer); resolve(r); });
    proc.stdin.write(JSON.stringify(req) + '\n');
  });
}

function fake(req) {
  switch (req.cmd) {
    case 'status': return { ok: true };
    case 'store': mem.pw.set(req.id, { origin: req.origin, username: req.username, secret: req.secret }); return { ok: true };
    case 'get': return { ok: true, secret: mem.pw.has(req.id) ? mem.pw.get(req.id).secret : null };
    case 'delete': mem.pw.delete(req.id); return { ok: true };
    case 'list': return { ok: true, items: [...mem.pw.entries()].map(([id, v]) => ({ id, origin: v.origin, username: v.username })) };
    case 'store_card': mem.card.set(req.id, req.secret); return { ok: true };
    case 'get_card': return { ok: true, secret: mem.card.has(req.id) ? mem.card.get(req.id) : null };
    case 'delete_card': mem.card.delete(req.id); return { ok: true };
    case 'store_key': mem.key.set(req.name, req.secret); return { ok: true };
    case 'get_key': return { ok: true, secret: mem.key.has(req.name) ? mem.key.get(req.name) : null };
    case 'delete_key': mem.key.delete(req.name); return { ok: true };
    default: return { ok: false, error: 'bad command' };
  }
}

const must = async (req) => { const r = await call(req); if (!r.ok) throw new Error('keyring: ' + (r.error || 'error')); return r; };

module.exports = {
  test: TEST,
  status: async () => (await call({ cmd: 'status' })).ok,
  store: (id, origin, username, secret) => must({ cmd: 'store', id, origin, username, secret }),
  get: async (id) => (await must({ cmd: 'get', id })).secret,
  delete: (id) => must({ cmd: 'delete', id }),
  list: async () => (await must({ cmd: 'list' })).items,
  storeCard: (id, label, secret) => must({ cmd: 'store_card', id, label, secret }),
  getCard: async (id) => (await must({ cmd: 'get_card', id })).secret,
  deleteCard: (id) => must({ cmd: 'delete_card', id }),
  storeKey: (name, secret) => must({ cmd: 'store_key', name, secret }),
  getKey: async (name) => (await must({ cmd: 'get_key', name })).secret,
  deleteKey: (name) => must({ cmd: 'delete_key', name }),
  setSpace: (s) => { space = String(s).replace(/[^a-z0-9]/gi, ''); },
  // everything stored for a removed profile or app; a helper of its own, because the running one serves this profile
  wipe: (s) => (TEST || !/^[a-z0-9]{6,}$/.test(s) ? Promise.resolve(TEST) : new Promise((done) => {
    const p = spawn('python3', ['-I', path.join(__dirname, 'keyring_store.py'), s], { stdio: ['pipe', 'pipe', 'ignore'], timeout: 60000 });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('error', () => done(false)); p.on('close', () => done(/"ok": true/.test(out)));
    p.stdin.end(JSON.stringify({ cmd: 'wipe' }) + '\n');
  })),
  stop: () => { if (proc) { try { proc.kill(); } catch {} proc = null; } },
};
