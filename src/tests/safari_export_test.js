'use strict';
// Run: node safari_export_test.js   (builds a fake "Safari Export" ZIP with python3 zipfile; no real data)
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const se = require('../safariExport');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sezip-'));
const zip = path.join(dir, 'Safari Export 2026-11-23.zip');
const py = `
import zipfile, json, sys
z = zipfile.ZipFile(sys.argv[1], 'w')
z.writestr('Safari Export/Bookmarks.html', '''<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p><DT><H3 id="BookmarksBar">Favorites</H3><DL><p><DT><A HREF="https://www.apple.com/">Apple</A></DL><p>
<DT><H3>Podróże</H3><DL><p><DT><A HREF="https://booking.com/">Booking</A></DL><p></DL>''', compress_type=zipfile.ZIP_DEFLATED)
z.writestr('Safari Export/Passwords.csv', 'Title,URL,Username,Password,Notes,OTPAuth\\nex,https://ex.com,me,Sekret-1,,\\n', compress_type=zipfile.ZIP_STORED)
z.writestr('Safari Export/History.json', json.dumps({"metadata": {"browser_name": "Safari"}, "history": [
  {"url": "https://ex.com/a", "title": "A", "time_usec": 1763900000000000, "visit_count": 3},
  {"url": "ftp://x", "title": "skip"}]}), compress_type=zipfile.ZIP_DEFLATED)
z.writestr('Safari Export/Profile - Praca/History.json', json.dumps({"history": [{"url": "https://work.example/", "title": "W", "time_usec": 1763900000000000}]}))
z.writestr('Safari Export/PaymentCards.json', json.dumps({"payment_cards": [{"card_number": "4111111111111111"}]}))
z.writestr('__MACOSX/._Bookmarks.html', 'junk')
z.close()
`;
execFileSync('python3', ['-c', py, zip]);
const r = se.read(zip);
assert.deepStrictEqual(r.bookmarks.barItems.map((x) => x.title), ['Apple']);
assert.strictEqual(r.bookmarks.items[0].title, 'Podróże');
assert.deepStrictEqual(r.passwords.map((p) => [p.url, p.username, p.password]), [['https://ex.com', 'me', 'Sekret-1']]);
assert.deepStrictEqual(r.history.map((h) => [h.url, h.visits]), [['https://ex.com/a', 3], ['https://work.example/', 1]]);
assert.strictEqual(new Date(r.history[0].time).getUTCFullYear(), 2025);
assert.ok(r.ignored.some((n) => /PaymentCards/.test(n)), 'cards must be ignored');
assert.deepStrictEqual(se.count(r), { bookmarks: 2, passwords: 1, history: 2 });
assert.throws(() => se.read(__filename));
fs.rmSync(dir, { recursive: true, force: true });
console.log('safari export: all tests passed');
