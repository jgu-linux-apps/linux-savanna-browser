'use strict';
// savanna://downloads - every download of this and earlier sessions, grouped by day: open, show in folder,
// download again, remove from the list. Files themselves are never deleted from here.
const $ = (id) => document.getElementById(id);
let query = '';
const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const size = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' kB' : (b || 0) + ' B');
const act = (a, id) => savanna.call('downloads:act', a, id);

async function render() {
  const all = await savanna.call('downloads:list');
  const ql = query.trim().toLowerCase();
  const items = ql ? all.filter((d) => `${d.name} ${d.host} ${d.url}`.toLowerCase().includes(ql)) : all;
  $('clear').disabled = !all.some((d) => d.state !== 'progressing');
  const list = $('list');
  list.textContent = '';
  if (!items.length) { list.appendChild(el('div', 'empty muted', ql ? S.dpNone : S.dlNone)); return; }
  const today = dayStart(Date.now()), yesterday = today - 864e5;
  const loc = S.hiLocale || undefined;
  let card = null, cur = null;
  for (const d of items) {
    const day = dayStart(d.started || Date.now());
    if (day !== cur) {
      cur = day;
      list.appendChild(el('h2', 'day', day === today ? S.hiToday : day === yesterday ? S.hiYesterday
        : new Date(day).toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' })));
      card = el('div', 'card rows');
      list.appendChild(card);
    }
    const r = el('div', 'hr dr' + (d.exists ? '' : ' gone'));
    r.dataset.id = d.id;
    r.title = d.url || d.name;
    const lt = el('span', 'lt', '↓');
    const tx = el('div', 'tx');
    const tt = el('div', 'tt', d.name);
    if (d.priv) tt.appendChild(el('span', 'pv', S.privateBadge));
    tx.appendChild(tt);
    const info = [];
    if (d.state === 'progressing') info.push(d.total ? `${size(d.received)} / ${size(d.total)}` : size(d.received));
    else if (d.state === 'completed') info.push(d.exists ? size(d.total || d.received) : S.dpGone);
    if (d.host) info.push(d.host);
    const hu = el('div', 'hu', info.join(' · '));
    if (d.state === 'interrupted' || d.state === 'cancelled') hu.prepend(el('span', 'bad', (d.state === 'cancelled' ? S.dpCancelled : S.dlFailedShort) + (info.length ? ' · ' : '')));
    tx.appendChild(hu);
    if (d.state === 'progressing') {
      const bar = el('div', 'bar' + (d.total ? '' : ' pulse')); const f = el('i');
      if (d.total) f.style.width = Math.round(100 * d.received / d.total) + '%';
      bar.appendChild(f); tx.appendChild(bar);
    }
    const acts = el('div', 'acts');
    const btn = (label, a, cls = '') => { const b = el('button', 'btn ' + cls, label); b.dataset.act = a; b.addEventListener('click', (e) => { e.stopPropagation(); act(a, d.id); }); acts.appendChild(b); };
    if (d.state === 'progressing') btn(S.dlCancel, 'cancel');
    else if (d.state === 'completed' && d.exists) { btn(S.dlOpen, 'open', 'primary'); btn(S.dlShow, 'show'); }
    else if (d.url) btn(S.dpRetry, 'retry');
    const tm = el('span', 'tm', new Date(d.started || Date.now()).toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }));
    const rm = el('button', 'rm', '×');
    rm.title = S.dpRemove; rm.dataset.act = 'remove';
    rm.hidden = d.state === 'progressing';
    rm.addEventListener('click', (e) => { e.stopPropagation(); act('remove', d.id); });
    r.append(lt, tx, acts, tm, rm);
    r.addEventListener('dblclick', () => { if (d.state === 'completed' && d.exists) act('open', d.id); });
    card.appendChild(r);
  }
}

ready(() => {
  document.title = S.downloads;
  $('folder').addEventListener('click', () => act('folder'));
  $('clear').addEventListener('click', () => act('clear'));
  let timer = null;
  $('search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { query = $('search').value; render(); }, 120); });
  savanna.on('downloads-changed', render);
  window.addEventListener('focus', render);   // a file may have been moved or deleted meanwhile
  render();
});
