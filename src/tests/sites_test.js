'use strict';
// node sites_test.js - site permissions
const assert = require('assert');
const { Perms, originOf, kindsOf, KINDS } = require('../sites');

// the bug up to 0.6.9: saved as "https://x.pl", checked as "https://x.pl/", so a remembered "yes" was never found
assert.strictEqual(originOf('https://x.pl/'), originOf('https://x.pl'));
assert.strictEqual(originOf('https://x.pl:8443/a?b#c'), 'https://x.pl:8443');
for (const bad of ['', null, 'garbage', 'savanna://settings/', 'file:///etc/passwd', 'data:text/html,x', 'about:blank']) assert.strictEqual(originOf(bad), '', String(bad));

assert.deepStrictEqual(kindsOf('media', { mediaTypes: ['video'] }), ['camera']);
assert.deepStrictEqual(kindsOf('media', { mediaTypes: ['audio', 'video'] }), ['camera', 'microphone']);
assert.deepStrictEqual(kindsOf('media', { mediaType: 'audio' }), ['microphone']);
assert.deepStrictEqual(kindsOf('media', { mediaType: 'unknown' }), ['camera', 'microphone']);
assert.deepStrictEqual(kindsOf('media', { mediaTypes: [] }), ['display-capture']);
assert.deepStrictEqual(kindsOf('midiSysex'), ['midi']);
assert.deepStrictEqual(kindsOf('hid'), []);

let changes = [];
const p = new Perms({ 'https://old.pl|media': true, 'https://n.pl|notifications': false, 'https://bad.pl|hid': true, 'nonsense': true, 'https://c.pl|camera': 'yes' }, (o) => changes.push(o));
assert.strictEqual(p.get('https://old.pl/', 'camera'), true);
assert.strictEqual(p.get('https://old.pl', 'microphone'), true);
assert.deepStrictEqual(p.list().map((x) => x.origin), ['https://n.pl', 'https://old.pl']);

assert.strictEqual(p.decide('https://old.pl/x', ['camera', 'microphone']), 'allow');
assert.strictEqual(p.decide('https://n.pl', ['notifications']), 'block');
assert.deepStrictEqual(p.decide('https://new.pl', ['camera', 'microphone']), ['camera', 'microphone']);
assert.strictEqual(p.decide('savanna://settings/', ['camera']), 'block');
assert.strictEqual(p.decide('https://new.pl', []), 'block');

// camera allowed, microphone not decided: ask only for the microphone, and do not report "allowed" yet
p.set('https://new.pl/', 'camera', true);
assert.deepStrictEqual(p.decide('https://new.pl', ['camera', 'microphone']), ['microphone']);
assert.strictEqual(p.allowed('https://new.pl/', ['camera']), true);
assert.strictEqual(p.allowed('https://new.pl/', ['camera', 'microphone']), false);
assert.strictEqual(p.allowed('https://new.pl/', []), false);

// "allow" without "remember": the page may use it now, but the next request asks again and nothing is stored
p.allowForNow('https://tmp.pl/', 'geolocation');
assert.strictEqual(p.allowed('https://tmp.pl', ['geolocation']), true);
assert.deepStrictEqual(p.decide('https://tmp.pl', ['geolocation']), ['geolocation']);
assert.ok(!p.undecided('https://tmp.pl').includes('geolocation'));
assert.ok(!JSON.stringify(p.data).includes('tmp.pl'));
p.set('https://tmp.pl', 'geolocation', false);
assert.strictEqual(p.allowed('https://tmp.pl', ['geolocation']), false);
p.set('https://tmp.pl', 'geolocation', null);
assert.deepStrictEqual(p.undecided('https://tmp.pl'), KINDS);

assert.strictEqual(p.set('garbage', 'camera', true), false);
assert.strictEqual(p.set('https://x.pl', 'hid', true), false);
p.forget('https://old.pl/');
assert.strictEqual(p.get('https://old.pl', 'camera'), undefined);
assert.ok(changes.includes('https://old.pl'));
p.clear(); assert.deepStrictEqual(p.list(), []);
console.log('sites_test ok');
