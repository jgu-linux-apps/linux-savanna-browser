'use strict';
let data = null;
let current = 'bar';
let query = '';
let editing = null;
let dragNode = null;
const $ = (id) => document.getElementById(id);
const SVG = {
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  star: '<path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>',
  del: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
};
function svg(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ic');
  const tmp = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${SVG[name]}</svg>`, 'image/svg+xml');
  for (const c of [...tmp.documentElement.childNodes]) s.appendChild(document.importNode(c, true));
  return s;
}

function* walk(n, trail = []) {
  yield [n, trail];
  for (const c of n.children || []) yield* walk(c, [...trail, n]);
}
function roots() { return [data.bar, data.other]; }
function findNode(id) {
  for (const r of roots()) for (const [n, trail] of walk(r)) if (n.id === id) return [n, trail];
  return [null, []];
}
const rootName = (n) => (n.id === 'bar' ? S.bmBar : n.id === 'other' ? S.bmOther : n.title);

function renderTree() {
  const tree = $('tree');
  tree.textContent = '';
  const add = (n, depth) => {
    if (n.type !== 'folder') return;
    const d = el('div', 'tn' + (n.id === current && !query ? ' sel' : ''));
    d.style.paddingLeft = 8 + depth * 16 + 'px';
    d.append(svg(n.id === 'bar' ? 'star' : 'folder'), document.createTextNode(rootName(n) || '…'));
    d.addEventListener('click', () => { current = n.id; query = ''; $('search').value = ''; render(); });
    d.addEventListener('dragover', (e) => { if (dragNode && dragNode.id !== n.id) { e.preventDefault(); d.classList.add('drop'); } });
    d.addEventListener('dragleave', () => d.classList.remove('drop'));
    d.addEventListener('drop', async (e) => { e.preventDefault(); d.classList.remove('drop'); if (dragNode) await savanna.call('bookmarks:move', dragNode.id, n.id, null); });
    tree.appendChild(d);
    for (const c of n.children) add(c, depth + 1);
  };
  for (const r of roots()) add(r, 0);
}

function row(n, parent, index) {
  const r = el('div', 'it');
  r.draggable = !query;
  if (editing === n.id) {
    const f = el('form', 'edit');
    const t = el('input'); t.type = 'text'; t.value = n.title; t.placeholder = S.bmName;
    f.appendChild(t);
    let u = null;
    if (n.type === 'url') { u = el('input'); u.type = 'text'; u.value = n.url; u.placeholder = S.bmAddress; f.appendChild(u); }
    const save = el('button', 'btn primary', S.bmSave); save.type = 'submit';
    const cancel = el('button', 'btn', S.bmCancel); cancel.type = 'button';
    cancel.addEventListener('click', () => { editing = null; render(); });
    f.append(save, cancel);
    f.addEventListener('submit', async (e) => { e.preventDefault(); editing = null; await savanna.call('bookmarks:update', n.id, { title: t.value, url: u ? u.value : undefined }); });
    r.appendChild(f);
    setTimeout(() => t.focus(), 0);
    return r;
  }
  if (n.type === 'folder') { const ic = el('div', 'letter'); ic.appendChild(svg('folder')); ic.style.background = 'var(--accent-soft)'; r.appendChild(ic); }
  else { const l = el('div', 'letter', ((n.title || hostOf(n.url) || '?').trim()[0]) || '?'); l.style.background = letterColor(hostOf(n.url)); r.appendChild(l); }
  const main = el('div', 'main');
  main.appendChild(el('div', 't', n.title || n.url));
  main.appendChild(el('div', 'u', n.type === 'url' ? n.url : `${n.children.length}`));
  main.addEventListener('click', (e) => {
    if (n.type === 'folder') { current = n.id; query = ''; $('search').value = ''; render(); }
    else savanna.call('open', n.url, e.ctrlKey ? 'background' : 'tab');
  });
  main.addEventListener('auxclick', (e) => { if (e.button === 1 && n.type === 'url') savanna.call('open', n.url, 'background'); });
  r.appendChild(main);
  const acts = el('div', 'acts');
  const btn = (icon, title, fn, cls = '') => { const b = el('button', 'ib ' + cls); b.title = title; b.appendChild(svg(icon)); b.addEventListener('click', fn); acts.appendChild(b); };
  btn('edit', S.bmEdit, () => { editing = n.id; render(); });
  if (!query) {
    btn('up', S.bmMoveUp, () => index > 0 && savanna.call('bookmarks:move', n.id, parent.id, index - 1));
    btn('down', S.bmMoveDown, () => savanna.call('bookmarks:move', n.id, parent.id, index + 2));
  }
  btn('del', S.bmDelete, async () => {
    const msg = n.type === 'folder' ? fmt(S.bmFolderDeleteConfirm, n.title) : fmt(S.bmDeleteConfirm, n.title || n.url);
    if (confirm(msg)) await savanna.call('bookmarks:remove', n.id);
  }, 'del');
  r.appendChild(acts);
  r.addEventListener('dragstart', () => { dragNode = n; r.classList.add('dragging'); });
  r.addEventListener('dragend', () => { dragNode = null; r.classList.remove('dragging'); });
  r.addEventListener('dragover', (e) => { if (dragNode && dragNode !== n) { e.preventDefault(); r.classList.add('drop'); } });
  r.addEventListener('dragleave', () => r.classList.remove('drop'));
  r.addEventListener('drop', async (e) => {
    e.preventDefault(); r.classList.remove('drop');
    if (!dragNode) return;
    if (n.type === 'folder' && e.offsetY > r.offsetHeight / 3) await savanna.call('bookmarks:move', dragNode.id, n.id, null);
    else await savanna.call('bookmarks:move', dragNode.id, parent.id, index);
  });
  return r;
}

function renderList() {
  const list = $('list');
  list.textContent = '';
  const crumbs = $('crumbs');
  crumbs.textContent = '';
  if (query) {
    const q = query.toLowerCase();
    const hits = [];
    for (const r of roots()) for (const [n, trail] of walk(r)) {
      if (n.type === 'url' && ((n.title || '').toLowerCase().includes(q) || n.url.toLowerCase().includes(q))) hits.push([n, trail[trail.length - 1]]);
    }
    crumbs.textContent = `${hits.length}`;
    if (!hits.length) list.appendChild(el('div', 'empty muted', S.bmEmpty));
    hits.slice(0, 500).forEach(([n, p]) => list.appendChild(row(n, p, p.children.indexOf(n))));
    return;
  }
  let [node, trail] = findNode(current);
  if (!node) { current = 'bar'; [node, trail] = findNode('bar'); }
  for (const p of [...trail, node]) {
    const s = el('span', '', rootName(p));
    s.addEventListener('click', () => { current = p.id; render(); });
    crumbs.append(s, document.createTextNode('  ›  '));
  }
  crumbs.lastChild && crumbs.removeChild(crumbs.lastChild);
  if (!node.children.length) list.appendChild(el('div', 'empty muted', S.bmEmpty));
  node.children.forEach((c, i) => list.appendChild(row(c, node, i)));
}

async function render() {
  data = await savanna.call('bookmarks:get');
  renderTree();
  renderList();
}

async function loadSources() {
  const box = $('sources');
  const list = await savanna.call('import:sources');
  box.textContent = '';
  if (!list.length) { box.textContent = S.imNone; return; }
  for (const s of list) {
    const r = el('div', 'src');
    r.appendChild(el('div', 'n', `${s.browser} — ${s.profile}`));
    r.appendChild(el('span', 'muted small', s.count == null ? '' : fmt(S.imCount, s.count)));
    const b = el('button', 'btn', S.imImport);
    b.disabled = !s.count;
    b.addEventListener('click', () => doImport(() => savanna.call('import:run', s.i), b));
    r.appendChild(b);
    box.appendChild(r);
  }
}
async function doImport(fn, btn) {
  const out = $('imresult');
  out.className = 'small';
  out.textContent = '…';
  if (btn) btn.disabled = true;
  try {
    const r = await fn();
    if (!r) { out.textContent = ''; return; }
    out.className = 'small ok';
    out.textContent = fmt(S.imDone, r.added, r.skipped);
    current = 'other';
    await render();
  } catch (e) {
    out.className = 'small err';
    out.textContent = fmt(S.imFail, String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  } finally {
    if (btn) btn.disabled = false;
  }
}

$('search').addEventListener('input', (e) => { query = e.target.value.trim(); render(); });
$('newfolder').addEventListener('click', async () => {
  const [node] = findNode(current);
  const f = await savanna.call('bookmarks:addFolder', { parentId: node && node.type === 'folder' ? node.id : 'other', title: S.bmNewFolder });
  editing = f.id;
});
$('export').addEventListener('click', () => savanna.call('bookmarks:export'));
$('html').addEventListener('click', () => doImport(() => savanna.call('import:html'), $('html')));

ready(async () => {
  document.title = S.bmTitle;
  const h = location.hash.slice(1);
  if (h && h !== 'import') current = h;
  const ed = new URLSearchParams(location.search).get('edit');   // "Edit" from the bookmarks bar menu
  if (ed) editing = ed;
  await render();
  await loadSources();
  if (h === 'import') document.getElementById('import').scrollIntoView();
});
savanna.on('bookmarks-changed', render);
