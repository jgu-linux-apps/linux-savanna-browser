'use strict';
// Backup places: names, choosing the right file, and Google Drive through the real rclone on a local folder.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const B = require('../backupPlaces'), G = require('../gdrive');
assert.deepStrictEqual(B.names('pl'), { dir: 'Savanna – kopia zapasowa', name: 'Kopia zapasowa Savanny.savanna' });
assert.strictEqual(B.names('en', 'Praca/dom (1)').name, 'Savanna backup (Praca dom 1).savanna');
const files = [{ name: 'Savanna Profile.savanna', modified: 1 }, { name: 'Savanna backup.savanna', modified: 3 }, { name: 'Kopia zapasowa Savanny (Praca).savanna', modified: 9 }, { name: 'inne.savanna', modified: 99 }];
assert.strictEqual(B.pick(files).modified, 3); assert.strictEqual(B.pick(files, 'Praca').modified, 9); assert.strictEqual(B.pick(files, 'Dom'), null); assert.strictEqual(B.pick([]), null);
assert.strictEqual(B.folder(' /Kopie/../ Savanna/ '), 'Kopie/Savanna'); assert.strictEqual(B.folder('///'), '');
assert.strictEqual(G.reason('oauth2: "invalid_client" "The OAuth client was deleted."'), 'registration'); assert.strictEqual(G.reason('couldn\'t fetch token: invalid_grant: maybe token expired?'), 'login_required');
assert.strictEqual(G.reason('googleapi: Error 403: The user\'s Drive storage quota has been exceeded., storageQuotaExceeded'), 'full'); assert.strictEqual(G.reason('dial tcp: lookup www.googleapis.com: no such host'), 'offline');
assert.strictEqual(G.parseToken('x --->\n{"access_token":"a","refresh_token":"r"}\n<---End'), '{"access_token":"a","refresh_token":"r"}'); assert.strictEqual(G.parseToken('nic'), null);
(async () => {
  if (!fs.existsSync('/usr/bin/rclone')) { console.log('gdrive_test ok (no rclone: transfers not checked)'); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-test-')), root = path.join(tmp, 'drive'), f = path.join(tmp, 'local file.savanna');
  fs.mkdirSync(root); fs.writeFileSync(f, 'pierwsza'); process.env.SAVANNA_RCLONE = path.join(__dirname, 'fixtures', 'rclone-fake'); process.env.SAVANNA_GDRIVE_MOCK = root; process.env.XDG_RUNTIME_DIR = tmp;
  try {
    const get = (u) => new Promise((ok) => http.get(u, (r) => { r.resume(); r.on('end', ok); }));
    const s = await G.signIn((u) => get(u.replace(/auth.*/, '?code=1'))); assert(s.ok && JSON.parse(s.token).refresh_token === 'r');
    assert.strictEqual((await G.signIn((u) => get(u.replace(/auth.*/, '?error=access_denied')))).error, 'cancelled');
    const c = G.signIn(() => G.cancel()); assert.strictEqual((await c).error, 'cancelled');
    const acc = { token: s.token, folder: 'Kopie/Savanna – kopia', folderId: '' }; assert.strictEqual(await G.account(acc), 'test@example.com');
    assert.deepStrictEqual((await G.list(acc)).files, []);
    const n = B.names('pl').name; assert((await G.send(acc, f, n)).ok); fs.writeFileSync(f, 'druga!!!'); assert((await G.send(acc, f, n)).ok);
    assert.strictEqual(fs.readFileSync(path.join(root, acc.folder, n), 'utf8'), 'druga!!!', 'the same size, new content');
    const l = await G.list(acc); assert(l.files.length === 1 && l.files[0].dir === acc.folder); assert((await G.fetchTo(acc, l.files[0], path.join(tmp, 'back'))).ok && fs.readFileSync(path.join(tmp, 'back'), 'utf8') === 'druga!!!');
    fs.writeFileSync(path.join(root, '.fail'), 'invalid_client: The OAuth client was deleted.'); assert.strictEqual((await G.send(acc, f, n)).error, 'registration');
    assert(!fs.readdirSync(tmp).some((x) => /savanna-gd/.test(x)), 'no token left behind');
    console.log('gdrive_test ok');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
