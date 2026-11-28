'use strict';
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const { writeZip, readZip } = require('../zip');
const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zw-')), 'Savanna Export.zip');
writeZip(f, [{ name: 'Savanna Export/Bookmarks.html', data: '<!DOCTYPE NETSCAPE-Bookmark-file-1>ąę' }, { name: 'Savanna Export/Passwords.csv', data: 'Title,URL\n' }]);
const es = readZip(f);
assert.deepStrictEqual(es.map((e) => e.name), ['Savanna Export/Bookmarks.html', 'Savanna Export/Passwords.csv']);
assert.strictEqual(es[0].read().toString(), '<!DOCTYPE NETSCAPE-Bookmark-file-1>ąę');
// the archive must also be valid for other tools (Python zipfile test = CRC + structure)
assert.strictEqual(execFileSync('python3', ['-c', 'import zipfile,sys; print(zipfile.ZipFile(sys.argv[1]).testzip())', f]).toString().trim(), 'None');
assert.strictEqual((fs.statSync(f).mode & 0o777), 0o600);
console.log('zip writer: all tests passed');
