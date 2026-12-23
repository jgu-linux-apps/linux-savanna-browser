'use strict';
// Started by tests/run-instances.sh as a profile or as an app window: is the data separate, does the window look right?
async function checks(api, { wait, note, shot, loaded }) {
  const { app } = require('electron'), fs = require('fs'), path = require('path'), kind = api.INST.kind, w = [...api.wins][0];
  const js = (c) => w.chrome.webContents.executeJavaScript(c);
  await wait(800);
  const dirs = [app.getPath('userData'), app.getPath('sessionData')];
  api.setSettings({ downloadAsk: true }); api.bookmarks.add({ parentId: 'bar', title: 'P', url: 'https://p.example/' }); await wait(1200);
  const own = fs.existsSync(path.join(api.INST.dir, 'settings.json')) && fs.existsSync(path.join(api.INST.dir, 'bookmarks.json')), rootClean = !fs.existsSync(path.join(api.INST.root, 'settings.json')) && !fs.existsSync(path.join(api.INST.root, 'Cookies')) && !fs.existsSync(path.join(api.INST.root, 'Partitions'));
  const ui = await js("({ badge: document.getElementById('instbadge').hidden ? '' : document.getElementById('instbadge').textContent, app: document.body.classList.contains('app'), title: document.getElementById('apptitle').hidden ? '' : document.getElementById('apptitle').textContent, strip: document.getElementById('strip').offsetParent !== null, plus: document.getElementById('newtab').offsetParent !== null })");
  await shot(w, `85-${kind}`);
  note('dirs', { kind, dirs, own, rootClean, ui, desk: process.env.CHROME_DESKTOP });
  note('separateOk', dirs.every((d) => d === api.INST.dir) && own && rootClean);
  if (kind === 'profile') note('profileUiOk', ui.badge === 'Praca' && ui.strip && ui.plus && !ui.app);
  else {
    const tab = w.active; await loaded(tab.view.webContents);
    await tab.view.webContents.executeJavaScript("window.open('https://example.org/obca', '_blank'); 0", true); await wait(500);
    note('appUi', { url: tab.view.webContents.getURL(), launched: api.launched, tabs: w.tabs.length });
    note('appUiOk', ui.app && !ui.strip && !ui.plus && !!ui.title && w.tabs.length === 1 && api.launched.some((a) => a[0] === 'https://example.org/obca') && /savanna-browser-app-bbbb2222/.test(process.env.CHROME_DESKTOP));
  }
}
module.exports = async (api, ctx) => { if (ctx) return checks(api, ctx); await require('./alone')(api, checks); };
