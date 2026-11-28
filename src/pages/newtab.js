'use strict';
function tile(item) {
  const a = el('a', 'tile');
  a.href = item.url;
  a.title = `${item.title}\n${item.url}`;
  const name = item.title || hostOf(item.url);
  const l = el('div', 'letter', (item.title || hostOf(item.url) || '?').trim()[0] || '?');
  l.style.background = letterColor(hostOf(item.url));
  a.append(l, el('span', '', name));
  a.addEventListener('click', (e) => {
    e.preventDefault();
    savanna.call('open', item.url, e.ctrlKey || e.button === 1 ? 'background' : 'here');
  });
  a.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); savanna.call('open', item.url, 'background'); } });
  return a;
}
function folderTile(item) {
  const a = el('a', 'tile');
  const l = el('div', 'letter', '📁');
  l.style.background = letterColor(item.title);
  a.append(l, el('span', '', item.title));
  a.addEventListener('click', (e) => { e.preventDefault(); savanna.call('open', 'savanna://bookmarks/#' + item.id, 'here'); });
  return a;
}
async function load() {
  const d = await savanna.call('newtab');
  document.title = S.newtabTitle;
  const fav = document.getElementById('fav');
  fav.textContent = '';
  if (!d.favorites.length) fav.appendChild(el('div', 'empty muted', S.emptyFavorites));
  for (const f of d.favorites.slice(0, 24)) fav.appendChild(f.type === 'folder' ? folderTile(f) : tile(f));
  const freq = document.getElementById('freq');
  freq.textContent = '';
  document.getElementById('freqh').hidden = !d.frequent.length;
  for (const f of d.frequent) freq.appendChild(tile(f));
  document.getElementById('blocked').textContent = d.blocked.toLocaleString();
  const since = new Date(d.since).toLocaleDateString(d.lang === 'pl' ? 'pl-PL' : 'en-GB');
  document.getElementById('since').textContent = fmt(S.trackersBlockedTotal, since);
}
document.getElementById('sf').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = document.getElementById('q').value.trim();
  if (q) savanna.call('search', q);
});
ready(load);
savanna.on('bookmarks-changed', load);
savanna.on('stats-changed', (n) => { document.getElementById('blocked').textContent = Number(n).toLocaleString(); });
