'use strict';
// node tab_groups_test.js - pinned tabs and coloured groups in the strip
const assert = require('assert');
const { arrange, move, moveStack, nextColor, cleanStacks, COLORS } = require('../tabGroups');

// "a b* c:1" -> tabs; * = pinned, :n = stack
const strip = (s) => s.split(' ').map((x) => { const m = x.match(/^(\w)(\*?)(?::(\w))?$/); return { id: m[1], pinned: !!m[2], stack: m[3] || null, group: null }; });
const show = (l) => l.map((x) => x.id + (x.pinned ? '*' : '') + (x.stack ? ':' + x.stack : '')).join(' ');
const eq = (got, want) => assert.strictEqual(show(got), want);

eq(arrange(strip('a b* c:1 d e:1 f*')), 'b* f* a c:1 e:1 d');
eq(arrange(strip('a*:1 b:1')), 'a* b:1');
const other = strip('a:1 b:1'); other[1].group = 'g';   // the same stack id in another strip is not pulled over
eq(arrange([...other, ...strip('c:1')]), 'a:1 c:1 b:1');

eq(move(strip('a b c'), 'a', 'c'), 'b c a');
eq(move(strip('a b c'), 'c', 'a'), 'c a b');
eq(move(strip('a b:1 c:1'), 'a', 'b'), 'b:1 a:1 c:1');        // into the middle: joins
eq(move(strip('a b:1 c:1 d'), 'b', 'a'), 'b a c:1 d');          // away from its stack: leaves
eq(move(strip('a b:1 c:1 d'), 'b', 'c'), 'a c:1 b:1 d');        // inside its stack: stays
eq(move(strip('a b:1 c:1 d:1 e'), 'd', 'e'), 'a b:1 c:1 e d');
eq(move(strip('a* b c'), 'c', 'a'), 'a* c b');                  // nothing goes in front of pinned tabs
eq(move(strip('a* b c'), 'a', 'c'), 'a* b c');
eq(move(strip('a* b* c'), 'b', 'a'), 'b* a* c');
eq(move(strip('a b'), 'x', 'a'), 'a b');

eq(moveStack(strip('a b:1 c:1 d'), '1', 'd'), 'a d b:1 c:1');
eq(moveStack(strip('a b:1 c:1 d'), '1', 'a'), 'b:1 c:1 a d');
eq(moveStack(strip('a:1 b:2 c:2 d'), '1', 'b'), 'b:2 c:2 a:1 d');   // never splits another stack
eq(moveStack(strip('d a:2 b:2 c:1'), '1', 'b'), 'd c:1 a:2 b:2');
eq(moveStack(strip('a* b c:1'), '1', 'a'), 'a* c:1 b');

assert.strictEqual(nextColor([]), COLORS[0]);
assert.strictEqual(nextColor([{ color: COLORS[0] }]), COLORS[1]);
assert.ok(COLORS.includes(nextColor(COLORS.map((color) => ({ color })))));
assert.deepStrictEqual(cleanStacks([null, { id: 's1', name: 'x', color: 'nope' }, { name: 'no id' }, 5]), [{ id: 's1', name: 'x', color: COLORS[0], collapsed: false }]);
assert.deepStrictEqual(cleanStacks('x'), []);
console.log('tab_groups_test ok');
