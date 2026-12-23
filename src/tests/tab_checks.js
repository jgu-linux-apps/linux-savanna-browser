'use strict';
// 0.7.1: coloured groups, pinned tabs, overview, moving between windows, sleeping tabs, reopening with the back list.
// Alone: SAVANNA_DRIVER=.../tab_checks.js tests/run-ui.sh dark
const http = require('http');

async function checks(api, { wait, note, shot, loaded }) {
  const w = [...api.wins].find((x) => !x.isPrivate);
  const js = (code, win = w) => win.chrome.webContents.executeJavaScript(code);
  const srv = http.createServer((q, s) => { s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(`<!doctype html><title>T${q.url.slice(1)}</title><body style="margin:0;background:hsl(${(q.url.charCodeAt(1) || 0) * 47 % 360} 70% 80%)"><h1>${q.url}</h1><input id="i"><div style="height:4000px"></div>`); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const until = async (fn, ms = 6000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await wait(100); return v; };
  const open = async (p) => { const tab = w.addTab(base + p); await loaded(tab.view.webContents); return tab; };
  const order = (win = w) => win.tabs.map((x) => (x.title || '?').replace(/^T/, '')).join('');
  const strip = () => js("[...document.querySelectorAll('#strip > *')].map((c) => c.id === 'pill' ? '[' + state.tabs.find((t) => t.id === state.active).title.slice(1) + ']' : c.classList.contains('chipg') ? '<' + c.innerText.trim() + '>' : c.title.slice(1)).join(' ')");
  const first = w.tabs[0];
  try {
    const [a, b, c, d] = [await open('a'), await open('b'), await open('c'), await open('d')];
    w.closeTab(first); await wait(200);
    // ---- coloured group: made from a tab, named and coloured in its editor, second tab added
    api.newStack(w, b); await until(() => js("!document.getElementById('stackpop').hidden"));
    await js("(() => { document.getElementById('stackname').value = 'Praca'; document.querySelector('#stackdots [data-color=green]').click(); })()"); await wait(200);
    await shot(w, '60-stack-editor');
    await js("document.getElementById('stackdone').click()"); await wait(400);
    const s = w.stacks[0];
    w.ui && await js(`ui.send('stackAdd', ${d.id}, '${s.id}')`); await wait(400);
    const s1 = await strip(), o1 = order();
    const color = await js("getComputedStyle(document.querySelector('.chipg')).backgroundColor");
    await shot(w, '61-stack');
    // a link opened from a tab of the group lands in the group
    const n0 = w.tabs.length; w.activate(b);
    await b.view.webContents.executeJavaScript(`window.open('${base}e', '_blank'); 0`, true); await until(() => w.tabs.length > n0); await wait(900);
    const e = w.tabs.find((x) => x.openedBy === b.id), eIn = !!e && e.stack === s.id; if (e) w.closeTab(e);
    // folding hides its tabs, Ctrl+Tab skips them, and the tab in front changes
    w.activate(d); await wait(200);
    await js("document.querySelector('.chipg').click()"); await wait(400);
    const s2 = await strip(), away = w.active !== d && w.active !== b, seen = w.shown().length;
    await shot(w, '62-stack-folded');
    w.activate(b); await wait(300); const reopened = !s.collapsed;
    note('stack', { s1, o1, color, eIn, s2, away, seen, reopened, name: s.name, col: s.color });
    note('stackOk', s.name === 'Praca' && s.color === 'green' && o1 === 'abdc' && s1 === 'a <Praca> b [d] c'.replace('[d]', '[d]') && color === 'rgb(28, 127, 77)' && eIn && /<Praca\s*2>/.test(s2) && !/b|d/.test(s2.replace(/<.*?>/, '')) && away && seen === 2 && reopened);

    // ---- dragging: out of the group and back between its tabs
    await js(`ui.send('moveTab', ${d.id}, 3)`); await wait(300); const out = d.stack === null && order() === 'abcd';
    await js(`ui.send('stackAdd', ${c.id}, '${s.id}')`); await wait(300);
    await js(`ui.send('moveTab', ${a.id}, 1)`); await wait(300); const between = a.stack === s.id;
    await js(`ui.send('moveTab', ${a.id}, 0)`); await wait(300);
    note('drag', { out, between, order: order() }); note('dragOk', out && between);

    // ---- pinning
    a.stack = null; api.setPinned(w, c, true); await wait(400);
    const pin = await js("(() => { const p = document.querySelector('.tab.pinned'); return p && { w: Math.round(p.getBoundingClientRect().width), title: p.title, first: p === document.querySelector('#strip').firstElementChild }; })()");
    await shot(w, '63-pinned');
    note('pin', { pin, order: order(), stack: c.stack }); note('pinOk', !!pin && pin.w <= 40 && pin.title === 'Tc' && pin.first && c.stack === null);

    // ---- overview: pictures, search, open the match with Enter
    api.openOverview(w); await until(() => js("!document.getElementById('overview').hidden")); await wait(300);
    await shot(w, '64-overview');
    const cards = await js("({ n: document.querySelectorAll('.ovc').length, thumbs: document.querySelectorAll('.ovp img.th').length, focus: document.activeElement.id })");
    await js("(() => { const q = document.getElementById('ovq'); q.value = 'praca'; q.dispatchEvent(new Event('input')); })()"); await wait(200);
    const byGroup = await js("[...document.querySelectorAll('.ovc')].map((x) => x.title[1]).join('')");
    await js("(() => { const q = document.getElementById('ovq'); q.value = 'td'; q.dispatchEvent(new Event('input')); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()"); await wait(400);
    note('overview', { cards, byGroup, active: w.active.title, overlay: w.overlay });
    note('overviewOk', cards.n === 4 && cards.thumbs >= 2 && cards.focus === 'ovq' && byGroup === 'b' && w.active === d && !w.overlay);

    // ---- sleeping: only tabs that do nothing; back list and scroll position return
    a.view.webContents.loadURL(base + 'a2'); await loaded(a.view.webContents);
    w.activate(a); await wait(300); await a.view.webContents.executeJavaScript('scrollTo(0, 1500)'); await wait(700); w.activate(d); await wait(200);
    const far = Date.now() + 3600e3;
    const may = { a: api.maySleep(a, far), soon: api.maySleep(a), front: api.maySleep(d, far), pinned: api.maySleep(c, far) };
    b.view.webContents.focus(); w.activate(b); await b.view.webContents.executeJavaScript("document.getElementById('i').focus()"); b.view.webContents.sendInputEvent({ type: 'char', keyCode: 'x' }); await wait(400); w.activate(d);
    may.typed = api.maySleep(b, far);
    const pid = a.view.webContents.getOSProcessId();
    api.sleepTab(a); await wait(900);
    const asleep = { sleep: !!a.sleep, inStrip: w.tabs.includes(a), pid: a.view.webContents.getOSProcessId(), css: await js("!!document.querySelector('.tab.asleep')"), saved: w.session().urls.includes(base + 'a2') };
    w.activate(a); await loaded(a.view.webContents); await wait(700);
    const woke = { url: a.view.webContents.getURL(), back: a.view.webContents.navigationHistory.canGoBack(), y: await a.view.webContents.executeJavaScript('scrollY') };
    note('sleep', { may, pid, asleep, woke });
    note('sleepOk', may.a && !may.soon && !may.front && !may.pinned && !may.typed && asleep.sleep && asleep.inStrip && asleep.pid !== pid && asleep.css && asleep.saved && woke.url === base + 'a2' && woke.back && woke.y === 1500);

    // ---- close and reopen: same group, back list
    api.newStack(w, a); await wait(400); await js("document.getElementById('stackdone').click()"); await wait(300);
    const sid = a.stack; await js(`ui.send('close', ${a.id})`); await until(() => !w.tabs.includes(a)); await wait(300);
    const gone = !w.stacks.some((x) => x.id === sid);
    api.reopenClosed(w); const back = w.active; await loaded(back.view.webContents); await wait(300);
    note('reopenOk', gone && back.view.webContents.getURL() === base + 'a2' && back.view.webContents.navigationHistory.canGoBack() && back.stack === sid && w.stacks.some((x) => x.id === sid));

    // ---- to a new window and back, without reloading
    await back.view.webContents.executeJavaScript('window.__mark = 7; 0');
    const n = api.wins.size; await js(`ui.send('detachTab', ${back.id})`); await until(() => api.wins.size === n + 1); await wait(1500);
    const w2 = back.win; const mark = await back.view.webContents.executeJavaScript('window.__mark');
    const st2 = await js("({ n: state.tabs.length, url: state.url })", w2);
    const priv = new api.Win({ isPrivate: true }); await wait(1200); const mixed = api.moveTabTo(back, priv); priv.base.destroy();
    api.moveTabTo(back, w); await until(() => api.wins.size === n); await wait(500);
    note('windows', { other: w2 !== w, mark, st2, mixed, wins: api.wins.size, back: w.tabs.includes(back) });
    note('windowsOk', w2 !== w && mark === 7 && st2.n === 1 && st2.url === base + 'a2' && !mixed && api.wins.size === n && w.active === back);

    // ---- a restored session: one page loads, the rest wait; groups, pins and back lists are there
    api.newStack(w, b); await wait(400); await js("document.getElementById('stackdone').click()"); await wait(300);
    const saved = JSON.parse(JSON.stringify(w.session()));
    const w3 = new api.Win({ urls: saved.urls, active: saved.active, groups: saved.groups, tabGroups: saved.tabGroups, stacks: saved.stacks, tabs: saved.tabs }); await wait(1800);
    const r = { n: w3.tabs.length, live: w3.tabs.filter((x) => !x.sleep).length, pinned: w3.tabs.filter((x) => x.pinned).length, stacks: w3.stacks.map((x) => x.color), active: w3.active.title, strip: await js("document.querySelectorAll('#strip .tab').length", w3), title: w3.tabs.every((x) => x.title) };
    await shot(w3, '65-restored');
    w3.activate(w3.tabs.find((x) => x.sleep)); await loaded(w3.active.view.webContents); r.woke = /^http/.test(w3.active.view.webContents.getURL());
    note('restore', r); note('restoreOk', r.n === saved.urls.length && r.live === 1 && r.pinned === 1 && r.stacks.length === 1 && r.title && r.woke);
    const full = JSON.stringify(saved); note('sessionSlimOk', !/pageState/.test(full));
    w3.base.destroy(); await wait(300);
  } finally { srv.close(); }
}

module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
