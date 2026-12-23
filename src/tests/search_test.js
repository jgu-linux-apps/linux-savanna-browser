'use strict';
// node tests/search_test.js - own search engines and their keys
const assert = require('assert'), Module = require('module');
const load = Module._load;
Module._load = (id, ...a) => id === './store' ? { readJSON: () => ({ search: 'cgone1', searchCustom: [{ id: 'cyt001', name: 'YouTube', url: 'https://yt.example/?q=%s', key: 'YT' }, { id: 'cbad01', name: 'x', url: 'javascript:%s' }] }), saveSoon() {} } : load(id, ...a);
const S = require('../settings');
assert.strictEqual(S.settings.search, 'duckduckgo'); assert.strictEqual(S.settings.searchCustom.length, 1);
assert.strictEqual(S.searchUrl('yt koty & psy'), 'https://yt.example/?q=koty%20%26%20psy');
assert.strictEqual(S.searchUrl("yt $& $1"), 'https://yt.example/?q=%24%26%20%241');
assert.strictEqual(S.searchUrl('koty yt'), 'https://duckduckgo.com/?q=koty%20yt'); assert.strictEqual(S.searchUrl('koty yt', true), null); assert.strictEqual(S.searchUrl('yt', true), null);
S.set({ search: 'cyt001' }); assert.strictEqual(S.searchUrl('a'), 'https://yt.example/?q=a');
S.set({ searchCustom: [{ id: 'cw0001', name: 'W', url: 'https://w.example/no-placeholder' }] }); assert.strictEqual(S.settings.searchCustom.length, 0); assert.strictEqual(S.settings.search, 'duckduckgo');
console.log('search_test ok');
