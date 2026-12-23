'use strict';
// savanna://reading - pages kept to read later. Opening one marks it as read.
const $ = (id) => document.getElementById(id);
let show = 'unread', seq = 0;
async function render() {
  const my = ++seq, q = $('search').value, all = await savanna.call('reading:list', q);
  if (my !== seq) return;
  const items = show === 'unread' ? all.filter((x) => !x.read) : all, list = $('list');
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.show === show));
  list.textContent = '';
  if (!items.length) { list.appendChild(el('div', 'empty muted', q || all.length ? S.rlNone : S.rlEmpty)); return; }
  const card = el('div', 'card rows'); list.appendChild(card);
  for (const it of items) {
    const host = hostOf(it.url), r = el('div', 'hr'); r.title = it.url; r.tabIndex = 0;
    const lt = el('span', 'lt', (host[0] || '?').toUpperCase()); lt.style.background = letterColor(host);
    const tx = el('div', 'tx'), tt = el('div', 'tt' + (it.read ? ' muted' : ''), it.title); if (!it.read) tt.style.fontWeight = '600';
    tx.append(tt, el('div', 'hu', host));
    const tm = el('span', 'tm', new Date(it.added).toLocaleDateString(S.hiLocale || undefined, { day: 'numeric', month: 'short' }));
    const mk = el('button', 'rm', it.read ? '○' : '✓'); mk.title = it.read ? S.rlMarkUnread : S.rlMarkRead;
    mk.addEventListener('click', (e) => { e.stopPropagation(); savanna.call('reading:setRead', it.url, !it.read); });
    const rm = el('button', 'rm', '×'); rm.title = S.rlRemove;
    rm.addEventListener('click', (e) => { e.stopPropagation(); savanna.call('reading:remove', it.url); });
    r.append(lt, tx, tm, mk, rm);
    r.addEventListener('click', (e) => savanna.call('open', it.url, e.ctrlKey ? 'background' : 'here'));
    r.addEventListener('auxclick', (e) => { if (e.button === 1) savanna.call('open', it.url, 'background'); });
    r.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === r) savanna.call('open', it.url, 'here'); });
    card.appendChild(r);
  }
}
ready(() => {
  document.title = S.readingList;
  document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { show = c.dataset.show; render(); }));
  $('search').addEventListener('input', render);
  savanna.on('reading-changed', render);
  render();
});
