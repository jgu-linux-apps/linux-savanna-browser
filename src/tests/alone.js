'use strict';
// Runs one check module on its own (SAVANNA_DRIVER=.../page_checks.js): notes, screenshots and result.json like driver.js.
const fs = require('fs');
const path = require('path');
const { app, nativeTheme } = require('electron');

module.exports = async (api, checks) => {
  const OUT = process.env.SAVANNA_TEST_OUT, log = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };
  const loaded = async (wc) => { for (let i = 0; i < 80 && wc.isLoading(); i++) await wait(150); await wait(400); };
  const shot = async (w, name) => {
    await wait(300);
    fs.writeFileSync(path.join(OUT, `${name}-chrome.png`), (await w.chrome.webContents.capturePage()).toPNG());
    // a tab that has not drawn anything yet never answers
    const im = await Promise.race([w.active.view.webContents.capturePage(), wait(1500)]);
    if (im) fs.writeFileSync(path.join(OUT, `${name}-tab.png`), im.toPNG());
  };
  process.on('uncaughtException', (e) => note('mainError', String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')));
  process.on('unhandledRejection', (e) => note('mainReject', String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')));
  try {
    nativeTheme.themeSource = process.env.SAVANNA_THEME || 'light';
    await wait(2500);
    await checks(api, { wait, note, shot, loaded });
    note('ok', true);
  } catch (e) { note('error', String(e && e.stack || e)); }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(log, null, 1));
  setTimeout(() => { console.log('[test] quitHang', [...api.wins].map((w) => w.tabs.length)); app.exit(1); }, 6000);   // a clean quit is part of the check
  // --in-process-gpu (tests only) deadlocks when the process winds down: once the quit went through, end it here
  app.on('quit', () => process.kill(process.pid, 'SIGKILL'));
  app.quit();
};
