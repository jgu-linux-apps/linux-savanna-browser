'use strict';
// Diagnostic: does the YouTube player start? Runs the same page with protections switched off one by one.
const fs = require('fs'); const path = require('path');
const { app, nativeTheme } = require('electron');
const OUT = process.env.SAVANNA_TEST_OUT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = []; const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };
const VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
module.exports = async (api) => {
  try {
    nativeTheme.themeSource = 'dark';
    await wait(3000);
    for (let i = 0; i < 60 && !api.shield.info(-1, '').available; i++) await wait(500);   // filter lists ready
    note('shieldReady', api.shield.info(-1, '').available);
    const w = [...api.wins][0];
    const probe = async (label) => {
      const t = w.addTab(VIDEO);
      const wc = t.view.webContents;
      const errs = [];
      wc.on('console-message', (ev) => { if (/error|fail|refused|blocked/i.test(ev.message)) errs.push(ev.message.slice(0, 160)); });
      await wait(14000);
      const st = await wc.executeJavaScript(`(() => { const v = document.querySelector('video');
        return { url: location.host + location.pathname, ua: navigator.userAgent.includes('Electron/'), video: !!v, ready: v ? v.readyState : -1, src: v ? (v.currentSrc || v.src || '').slice(0, 40) : '',
          err: v && v.error ? v.error.code : null, player: !!document.querySelector('#movie_player'), consent: /consent/.test(location.host) || !!document.querySelector('ytd-consent-bump-v2-lightbox, tp-yt-paper-dialog') }; })()`).catch((e) => String(e));
      const sh = api.shield.info(wc.id, wc.getURL());
      note(label, { st, blocked: sh.count, hosts: sh.hosts.slice(0, 8).map((h) => h[0]), errs: errs.slice(0, 6) });
      fs.writeFileSync(path.join(OUT, label + '.png'), (await wc.capturePage()).toPNG());
      w.closeTab(t);
      await wait(500);
    };
    await probe('yt-default');
    api.setSettings({ shield: false });
    await probe('yt-no-shield');
    note('ok', true);
  } catch (e) { note('error', String(e && e.stack || e)); }
  finally { fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(log, null, 1)); app.quit(); }
};
