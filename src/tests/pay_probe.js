'use strict';
// Probe for checkout pages (Allegro): do the payment APIs answer in Savanna? Run: SAVANNA_DRIVER=src/tests/pay_probe.js tests/run-ui.sh
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const OUT = process.env.SAVANNA_TEST_OUT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
const note = (k, v) => { log.push([k, v]); console.log('[test]', k, JSON.stringify(v)); };

module.exports = async (api) => {
  try {
    await wait(2500);
    const w = [...api.wins][0];
    const tab = w.addTab('https://example.com/');
    const wc = tab.view.webContents;
    for (let i = 0; i < 100 && wc.isLoading(); i++) await wait(150);
    await wait(500);
    const probe = `(async () => {
      const t = (p, ms) => Promise.race([p.then((v) => ({ v }), (e) => ({ err: String(e && (e.name + ': ' + e.message) || e) })), new Promise((r) => setTimeout(() => r({ timeout: ms }), ms))]);
      const r = { PaymentRequest: typeof PaymentRequest, ApplePaySession: typeof ApplePaySession, secure: isSecureContext };
      if (typeof PaymentRequest === 'function') {
        const mk = (m) => { try { return new PaymentRequest([{ supportedMethods: m, data: { apiVersion: 2, apiVersionMinor: 0 } }], { total: { label: 'x', amount: { currency: 'PLN', value: '1.00' } } }); } catch (e) { return e; } };
        const g = mk('https://google.com/pay');
        r.gpayCtor = g instanceof Error ? String(g) : 'ok';
        if (!(g instanceof Error)) { r.canMakePayment = await t(g.canMakePayment(), 8000); r.hasEnrolled = g.hasEnrolledInstrument ? await t(mk('https://google.com/pay').hasEnrolledInstrument(), 8000) : 'n/a'; }
        const c = mk('basic-card');
        r.basicCard = c instanceof Error ? String(c) : await t(c.canMakePayment(), 8000);
      }
      // Google Pay JS library the way a shop uses it
      r.payJs = await t(new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://pay.google.com/gp/p/js/pay.js'; s.onload = res; s.onerror = () => rej(new Error('load failed')); document.head.appendChild(s); }), 10000);
      if (window.google && google.payments) {
        const pc = new google.payments.api.PaymentsClient({ environment: 'TEST' });
        r.isReadyToPay = await t(pc.isReadyToPay({ apiVersion: 2, apiVersionMinor: 0, allowedPaymentMethods: [{ type: 'CARD', parameters: { allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'], allowedCardNetworks: ['VISA', 'MASTERCARD'] } }] }), 10000);
      }
      return r;
    })()`;
    note('pay', await wc.executeJavaScript(probe, true));
  } catch (e) {
    note('error', String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(log, null, 1));
    app.quit();
  }
};
