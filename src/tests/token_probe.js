'use strict';
// Probe: does a second instance hand its XDG_ACTIVATION_TOKEN to the running one? SAVANNA_DRIVER=src/tests/token_probe.js
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { spawn } = require('child_process');
const OUT = process.env.SAVANNA_TEST_OUT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };
module.exports = async () => {
  try {
    await wait(3000);
    let got = null;
    app.on('second-instance', (_e, argv, cwd, extra) => { got = { argv: argv.filter((a) => !/^--(no-zygote|disable-gpu|in-process|ozone|no-sandbox)/.test(a)), extra }; });
    const extraArgs = (process.env.SAVANNA_EXTRA || '').split(/\s+/).filter(Boolean);
    const env = Object.assign({}, process.env, { XDG_ACTIVATION_TOKEN: 'tok-abc123' });
    delete env.SAVANNA_TEST_DRIVER;
    const p = spawn(process.execPath, ['--ozone-platform=wayland', '--no-sandbox', ...extraArgs, '--xdg-activation-token=tok-arg456', 'https://example.com/?tok'], { env, stdio: 'ignore' });
    const code = await new Promise((r) => { p.on('exit', r); setTimeout(() => r('timeout'), 20000); });
    await wait(1500);
    note('token', { code, got, envAfter: process.env.XDG_ACTIVATION_TOKEN || null });
    // what does shell.openExternal hand to xdg-open? (a fake xdg-open first in PATH dumps its environment)
    const dir = fs.mkdtempSync(path.join(OUT, 'xo-'));
    fs.writeFileSync(path.join(dir, 'xdg-open'), `#!/bin/sh\nenv > "${dir}/env"\n`, { mode: 0o755 });
    process.env.PATH = dir + ':' + process.env.PATH;
    const { shell, BrowserWindow } = require('electron');
    const bw = [...BrowserWindow.getAllWindows()][0];
    await shell.openExternal('https://example.com/?ext').catch((e) => note('extErr', String(e)));
    await wait(1500);
    const envTxt = fs.existsSync(path.join(dir, 'env')) ? fs.readFileSync(path.join(dir, 'env'), 'utf8') : '';
    note('openExternal', { called: !!envTxt, token: (envTxt.match(/^XDG_ACTIVATION_TOKEN=.*$/m) || [null])[0], desktopStartup: (envTxt.match(/^DESKTOP_STARTUP_ID=.*$/m) || [null])[0], wins: !!bw });
  } catch (e) { note('error', String(e && e.stack || e)); }
  finally { fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(log, null, 1)); app.quit(); }
};
