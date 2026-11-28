'use strict';
// Run: ELECTRON_RUN_AS_NODE=1 ../../runtime/electron importers_test.js
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const imp = require('../importers');
const fx = (f) => path.join(__dirname, 'fixtures', f);

const s = imp.read({ kind: 'html', path: fx('safari-export.html') });
assert.deepStrictEqual(s.barItems.map((x) => x.title), ['Apple', 'Hacker News & co', 'Dev']);
assert.strictEqual(s.barItems[2].children[0].url, 'https://github.com/');
assert.deepStrictEqual(s.items.map((x) => x.title), ['Podróże']);   // Reading List skipped
assert.strictEqual(imp.count(s), 5);

const c = imp.read({ kind: 'chromium', path: fx('Bookmarks.json') });
assert.strictEqual(c.barItems[0].title, 'Wiki');
assert.strictEqual(new Date(c.barItems[0].added).getUTCFullYear(), 2024);
assert.strictEqual(c.barItems[1].children[0].url, 'https://www.rust-lang.org/');
assert.strictEqual(c.items[0].url, 'https://example.org/');

// Firefox: build a minimal places.sqlite
const { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffx-'));
const db = new DatabaseSync(path.join(dir, 'places.sqlite'));
db.exec(`CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT);
CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INT, fk INT, parent INT, position INT, title TEXT, dateAdded INT, guid TEXT);
INSERT INTO moz_places VALUES (1,'https://mozilla.org/'),(2,'place:sort=8'),(3,'https://kernel.org/');
INSERT INTO moz_bookmarks VALUES (1,2,NULL,0,0,'','0','root________'),(2,2,NULL,1,0,'menu','0','menu________'),
 (3,2,NULL,1,1,'toolbar','0','toolbar_____'),(4,1,1,3,0,'Mozilla',1700000000000000,'a'),(5,1,2,3,1,'Recent',0,'b'),
 (6,2,NULL,2,0,'Linux',0,'c'),(7,1,3,6,0,'Kernel',0,'d');`);
db.close();
const f = imp.read({ kind: 'firefox', path: path.join(dir, 'places.sqlite') });
assert.deepStrictEqual(f.barItems.map((x) => x.title), ['Mozilla']);   // place: query skipped
assert.strictEqual(f.items[0].title, 'Linux');
assert.strictEqual(f.items[0].children[0].url, 'https://kernel.org/');
fs.rmSync(dir, { recursive: true, force: true });

console.log('sources on this machine:', imp.sources().map((x) => `${x.browser}/${x.profile}`).join(', ') || 'none');
console.log('importers: all tests passed');
