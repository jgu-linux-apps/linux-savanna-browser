'use strict';
// savanna://tasks - memory and CPU of every process, with the tabs that live in it.
const $ = (id) => document.getElementById(id);
const mb = (b) => `${Math.round(b / 1048576).toLocaleString(S.hiLocale || undefined)} MB`;
let msg = '', hover = false;
async function render() {
  if (hover || document.hidden) return;   // rows must not move under the pointer that is about to press a button
  const { rows, asleep } = await savanna.call('tasks:list'), box = $('list');
  const card = el('div', 'card'), tb = el('table'), hd = el('thead'), hr = el('tr'), body = el('tbody'), ft = el('tfoot'), fr = el('tr');
  hr.append(el('th', '', ''), el('th', 'num', S.tkMem), el('th', 'num', S.tkCpu), el('th', '', '')); hd.appendChild(hr);
  for (const r of rows) {
    const tr = el('tr'), name = el('td'), act = el('td', 'act'); tr.dataset.kind = r.kind;
    for (const x of r.tabs) {
      const d = el('div', 't'); if (x.favicon) { const i = el('img'); i.src = x.favicon; i.alt = ''; i.onerror = () => i.remove(); d.appendChild(i); }
      d.appendChild(el('span', '', x.title)); d.title = x.title; d.addEventListener('click', () => savanna.call('tasks:go', x.id)); name.appendChild(d);
    }
    if (!r.tabs.length) name.appendChild(el('span', 'muted', S['tk_' + r.kind] + (r.name && r.kind === 'service' ? ` (${r.name})` : '')));
    if (r.tabs.length === 1) {
      const x = r.tabs[0], c = el('button', 'btn', S.tkClose); c.addEventListener('click', () => { hover = false; savanna.call('tasks:close', x.id).then(() => setTimeout(render, 400)); });
      if (!x.front && x.web) { const s = el('button', 'btn', S.tkSleep); s.addEventListener('click', async () => { msg = (await savanna.call('tasks:sleep', x.id)) ? '' : S.tkNoSleep; hover = false; setTimeout(render, 400); }); act.appendChild(s); }
      act.appendChild(c);
    }
    tr.append(name, el('td', 'num', mb(r.mem)), el('td', 'num', `${r.cpu.toLocaleString(S.hiLocale || undefined)} %`), act); body.appendChild(tr);
  }
  fr.append(el('td', '', S.tkTotal), el('td', 'num', mb(rows.reduce((n, r) => n + r.mem, 0))), el('td', 'num', `${(Math.round(rows.reduce((n, r) => n + r.cpu, 0) * 10) / 10).toLocaleString(S.hiLocale || undefined)} %`), el('td')); ft.appendChild(fr);
  tb.append(hd, body, ft); card.appendChild(tb);
  card.addEventListener('mouseover', (e) => { hover = !!e.target.closest('td.act'); }); card.addEventListener('mouseleave', () => { hover = false; });
  box.replaceChildren(card, el('div', 'msg muted small', msg || (asleep ? fmt(S.tkAsleep, asleep) : '')));
}
ready(() => { document.title = S.tkTitle; render(); setInterval(render, 2000); });
