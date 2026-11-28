'use strict';
// savanna://history - browsing history grouped by day, with search, removing single pages and clearing a time range.
const $ = (id) => document.getElementById(id);
let query = '';
let since = 'hour';
const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

async function render() {
  const items = await savanna.call('history:list', query);
  const list = $('list');
  list.textContent = '';
  if (!items.length) { list.appendChild(el('div', 'empty muted', query ? S.hiNone : S.hiEmpty)); return; }
  const today = dayStart(Date.now()), yesterday = today - 864e5;
  const loc = S.hiLocale || undefined;
  let card = null, cur = null;
  for (const it of items) {
    const d = dayStart(it.last);
    if (d !== cur) {
      cur = d;
      const label = d === today ? S.hiToday : d === yesterday ? S.hiYesterday
        : new Date(d).toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long', year: new Date(d).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
      list.appendChild(el('h2', 'day', label));
      card = el('div', 'card rows');
      list.appendChild(card);
    }
    const host = hostOf(it.url);
    const r = el('div', 'hr');
    r.title = it.url;
    const lt = el('span', 'lt', (host[0] || '?').toUpperCase());
    lt.style.background = letterColor(host);
    const tx = el('div', 'tx');
    tx.appendChild(el('div', 'tt', it.title || host));
    let shown = it.url; try { shown = decodeURI(it.url); } catch {}
    tx.appendChild(el('div', 'hu', shown.replace(/^https?:\/\/(www\.)?/, '')));
    const tm = el('span', 'tm', new Date(it.last).toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }));
    const rm = el('button', 'rm', '×');
    rm.title = S.hiRemove;
    rm.addEventListener('click', async (e) => { e.stopPropagation(); await savanna.call('history:remove', it.url); });
    r.append(lt, tx, tm, rm);
    r.addEventListener('click', (e) => savanna.call('open', it.url, e.ctrlKey ? 'background' : 'here'));
    r.addEventListener('auxclick', (e) => { if (e.button === 1) savanna.call('open', it.url, 'background'); });
    card.appendChild(r);
  }
}

function paintClear() {
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.since === since));
  $('clearq').textContent = fmt(S.hiClearQ, { hour: S.hiClearHour, today: S.hiClearToday, all: S.hiClearAll }[since]);
}

ready(() => {
  document.title = S.hiTitle;
  const names = { hour: S.hiClearHour, today: S.hiClearToday, all: S.hiClearAll };
  document.querySelectorAll('.chip').forEach((c) => {
    c.textContent = names[c.dataset.since].replace(/^./, (x) => x.toUpperCase());
    c.addEventListener('click', () => { since = c.dataset.since; paintClear(); });
  });
  $('clear').addEventListener('click', () => { $('clearbox').hidden = !$('clearbox').hidden; paintClear(); });
  $('clearno').addEventListener('click', () => { $('clearbox').hidden = true; });
  $('clearyes').addEventListener('click', async () => {
    const from = since === 'all' ? 0 : since === 'today' ? dayStart(Date.now()) : Date.now() - 3600e3;
    await savanna.call('history:clear', from);
    $('clearbox').hidden = true;
  });
  let timer = null;
  $('search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { query = $('search').value; render(); }, 120); });
  savanna.on('history-changed', render);
  render();
  $('search').focus();
});
