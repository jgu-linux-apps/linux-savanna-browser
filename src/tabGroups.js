'use strict';
// Order of the tab strip: pinned tabs, coloured groups ("stacks"), dropping. Pure logic, see tests/tab_groups_test.js.
// A tab here is anything with {id, group, stack, pinned}: `group` is the Safari-like tab group (its own strip), `stack`
// the coloured group inside a strip.
const COLORS = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'cyan', 'grey'];

// pinned tabs first, tabs of one stack side by side (where its first tab is); otherwise the order stays
function arrange(tabs) {
  for (const x of tabs) if (x.pinned) x.stack = null;
  const out = tabs.filter((x) => x.pinned), done = new Set();
  for (const x of tabs) {
    if (x.pinned || done.has(x)) continue;
    const with_ = x.stack ? tabs.filter((y) => !y.pinned && y.stack === x.stack && y.group === x.group) : [x];
    for (const y of with_) { done.add(y); out.push(y); }
  }
  return out;
}

// the stack a tab belongs to after it was dropped at position i of its strip: between two tabs of a stack it joins,
// next to its own stack it stays, anywhere else it leaves
function stackAt(strip, i) {
  const x = strip[i], a = strip[i - 1], b = strip[i + 1];
  if (!x || x.pinned) return null;
  const left = a && !a.pinned ? a.stack : null, right = b && !b.pinned ? b.stack : null;
  if (left && left === right) return left;
  return x.stack && (x.stack === left || x.stack === right) ? x.stack : null;
}

// moves a tab to where `targetId` is now; returns the new strip (same objects)
function move(strip, id, targetId) {
  const from = strip.findIndex((x) => x.id === id), to = strip.findIndex((x) => x.id === targetId);
  if (from < 0 || to < 0 || from === to) return strip;
  const list = strip.slice(), [x] = list.splice(from, 1);
  list.splice(to, 0, x);
  if (x.pinned !== strip[to].pinned) return arrange(list);   // a pinned tab stays among the pinned ones
  x.stack = stackAt(list, to);
  return arrange(list);
}

// moves a whole stack in front of (or behind, when it comes from the left) another tab
function moveStack(strip, stack, targetId) {
  const target = strip.find((x) => x.id === targetId);
  if (!target || target.stack === stack) return strip;
  const mine = strip.filter((x) => x.stack === stack), rest = strip.filter((x) => x.stack !== stack);
  if (!mine.length) return strip;
  const right = strip.indexOf(mine[0]) < strip.indexOf(target);
  let at = rest.indexOf(target);
  if (target.stack) {   // never into the middle of another stack
    const other = rest.filter((x) => x.stack === target.stack);
    at = rest.indexOf(right ? other[other.length - 1] : other[0]);
  }
  rest.splice(right ? at + 1 : at, 0, ...mine);
  return arrange(rest);
}

const nextColor = (stacks) => COLORS.find((c) => !stacks.some((s) => s.color === c)) || COLORS[stacks.length % COLORS.length];

// stacks from a saved session: only well-formed ones
function cleanStacks(list) {
  return (Array.isArray(list) ? list : []).filter((s) => s && typeof s.id === 'string' && s.id).map((s) => ({
    id: s.id, name: String(s.name || '').slice(0, 40), color: COLORS.includes(s.color) ? s.color : COLORS[0], collapsed: !!s.collapsed }));
}

module.exports = { COLORS, arrange, stackAt, move, moveStack, nextColor, cleanStacks };
