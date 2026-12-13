'use strict';
// node tests/updater_version_test.js - version order for updates, incl. pre-releases (0.6.0-beta -> .deb 0.6.0~beta)
const Module = require('module');
const load = Module._load;
Module._load = function (r, ...a) { return r === 'electron' ? { app: { getPath: () => require('os').tmpdir() } } : load.call(this, r, ...a); };
const assert = require('assert');
const { cmp, debVersion } = require('../updater');
assert(cmp('0.6.0-beta', '0.5.22') > 0);
assert(cmp('0.6.0', '0.6.0-beta') > 0);
assert(cmp('0.6.1-beta', '0.6.0') > 0);
assert(cmp('0.6.0-beta.2', '0.6.0-beta') > 0);
assert.strictEqual(cmp('0.6.0-beta', '0.6.0-beta'), 0);
assert.strictEqual(debVersion('0.6.0-beta'), '0.6.0~beta');
assert.strictEqual(debVersion('0.5.22'), '0.5.22');
console.log('updater_version_test ok');
