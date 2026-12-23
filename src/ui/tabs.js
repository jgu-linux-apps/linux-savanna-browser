'use strict';
/* Coloured groups in the strip (chip, editor) and the tab overview (grid with search). Helpers come from app.js/site.js. */
const TABMIME = 'text/x-savanna-tab';
const stackOf = (id) => (state.stacks || []).find((s) => s.id === id);

// the label in front of a group's tabs: click folds the group, right click opens its menu, dragging moves the whole group
function stackChip(s, count) {
  const c = el('button', `chipg c-${s.color}${s.name ? '' : ' noname'}${s.collapsed ? ' shut' : ''}`);
  c.dataset.id = 'g:' + s.id;
  if (s.name) c.appendChild(el('span', '', s.name));
  if (s.collapsed) c.appendChild(el('b', '', String(count)));
  c.title = `${s.name || S.stackNoName} (${count})\n${s.collapsed ? S.stackOpen : S.stackFold}`;
  c.setAttribute('aria-expanded', String(!s.collapsed));
  c.draggable = true;
  c.addEventListener('click', () => ui.send('stackToggle', s.id));
  c.addEventListener('contextmenu', (e) => { e.preventDefault(); ui.send('stackMenu', s.id, e.clientX, e.clientY); });
  c.addEventListener('dragstart', (e) => { dragStack = s.id; e.dataTransfer.effectAllowed = 'move'; });
  c.addEventListener('dragend', () => { dragStack = null; });
  c.addEventListener('dragover', (e) => { if (dragId != null) { e.preventDefault(); c.classList.add('over'); } });
  c.addEventListener('dragleave', () => c.classList.remove('over'));
  c.addEventListener('drop', (e) => { e.preventDefault(); c.classList.remove('over'); if (dragId != null) ui.send('stackAdd', dragId, s.id); });
  return c;
}

// ---------- editor: name and colour ----------
let stackEdit = null;
function closeStackEdit() {
  if (!stackEdit) return;
  const d = stackEdit; stackEdit = null;
  if (hidePop('stackpop')) { ui.send('stackSet', d.id, { name: $('stackname').value.trim() }); ui.send('menuClosed'); }
}
ui.on('stackEdit', (d) => {
  otherPops();
  stackEdit = d;
  $('stacktitle').textContent = S.stackEditTitle; $('stackdone').textContent = S.bmDone;
  const n = $('stackname'); n.value = d.name; n.placeholder = S.stackName;
  const box = $('stackdots'); box.textContent = '';
  for (const c of d.colors) {
    const b = el('button', `dot c-${c}${c === d.color ? ' on' : ''}`); b.title = S['color_' + c]; b.setAttribute('aria-label', S['color_' + c]); b.dataset.color = c;
    b.addEventListener('click', () => { box.querySelectorAll('.dot').forEach((x) => x.classList.toggle('on', x === b)); ui.send('stackSet', d.id, { color: c }); });
    box.appendChild(b);
  }
  const chip = document.querySelector(`.chipg[data-id="g:${d.id}"]`) || $('pill');
  showPop('stackpop', chip, 300);
  setTimeout(() => { n.focus(); n.select(); }, 0);
});
$('stackdone').addEventListener('click', closeStackEdit);
$('stackpop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); closeStackEdit(); } });
$('backdrop').addEventListener('mousedown', closeStackEdit);

// ---------- overview ----------
let ovData = null, ovSel = 0;
const ovItems = () => [...$('ovbody').querySelectorAll('.ovc, .ovclosed button')];
function closeOverview() { if (ovData) { ovData = null; $('overview').hidden = true; $('ovbody').textContent = ''; overlay(false); ui.send('menuClosed'); } }
function ovMark(i) {
  const l = ovItems(); if (!l.length) return;
  ovSel = (i + l.length) % l.length;
  l.forEach((x, k) => x.classList.toggle('sel', k === ovSel));
  l[ovSel].scrollIntoView({ block: 'nearest' });
}
function ovRender() {
  const q = $('ovq').value.toLowerCase().trim(), words = q.split(/\s+/).filter(Boolean);
  const hit = (x) => words.every((w) => `${x.title} ${x.url} ${x.stack ? x.stack.name : ''}`.toLowerCase().includes(w));
  const body = $('ovbody'); body.textContent = '';
  for (const sec of ovData.sections) {
    const list = sec.tabs.filter(hit); if (!list.length) continue;
    body.appendChild(el('div', 'ovh', `${sec.title}  (${list.length})`));
    const grid = el('div', 'ovgrid');
    for (const x of list) {
      const c = el('div', 'ovc' + (x.now ? ' now' : '')); c.dataset.id = x.id; c.title = `${x.title}\n${x.url}`;
      const p = el('div', 'ovp');
      const src = x.thumb || x.favicon;
      if (src) { const i = el('img', x.thumb ? 'th' : 'fv'); i.src = src; i.onerror = () => { i.remove(); p.appendChild(icon('globe')); }; p.appendChild(i); } else p.appendChild(icon('globe'));
      const tx = el('div', 'ovt' + (x.stack ? ' c-' + x.stack.color : ''));
      if (x.stack) tx.appendChild(el('i'));
      tx.appendChild(el('span', '', x.title));
      if (x.asleep) tx.appendChild(el('em', '', S.tabAsleep));
      const del = el('button', 'ovx'); del.title = S.closeTab; del.appendChild(icon('close'));
      del.addEventListener('click', (e) => { e.stopPropagation(); ui.send('close', x.id); for (const s of ovData.sections) s.tabs = s.tabs.filter((y) => y !== x); ovRender(); });
      c.append(p, tx, del);
      c.addEventListener('click', () => { closeOverview(); ui.send('goTab', x.id); });
      grid.appendChild(c);
    }
    body.appendChild(grid);
  }
  const closed = ovData.closed.filter(hit).slice(0, 12);
  if (closed.length) {
    body.appendChild(el('div', 'ovh', S.recentlyClosed));
    const row = el('div', 'ovclosed');
    for (const x of closed) { const b = el('button', '', x.title || x.url); b.title = x.url; b.addEventListener('click', () => { closeOverview(); ui.send('reopen', x.i); }); row.appendChild(b); }
    body.appendChild(row);
  }
  if (!body.children.length) body.appendChild(el('div', 'ovnone', S.ovNone));
  if (q) ovMark(0); else ovSel = Math.max(0, ovItems().findIndex((x) => x.classList.contains('now')));
}
ui.on('overview', (d) => {
  if (ovData) return closeOverview();
  otherPops();
  ovData = d; $('ovq').value = ''; $('ovq').placeholder = S.ovSearch;
  overlay(true);
  $('overview').hidden = false;
  ovRender();
  setTimeout(() => $('ovq').focus(), 0);
});
$('ovq').addEventListener('input', ovRender);
$('ovclose').addEventListener('click', closeOverview);
$('ovbtn').addEventListener('click', () => ui.send('overviewOpen'));
$('overview').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return closeOverview(); }
  const cols = () => { const l = ovItems(); if (l.length < 2) return 1; const top = l[0].getBoundingClientRect().top; const n = l.findIndex((x) => x.getBoundingClientRect().top !== top); return n < 1 ? l.length : n; };
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols(), ArrowUp: -cols() }[e.key];
  if (step && !((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && $('ovq').value)) { e.preventDefault(); ovMark(ovSel + step); }
  else if (e.key === 'Enter') { e.preventDefault(); const x = ovItems()[ovSel]; if (x) x.click(); }
});
