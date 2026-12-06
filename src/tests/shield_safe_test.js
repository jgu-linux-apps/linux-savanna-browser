'use strict';
// node shield_safe_test.js - services the shield must never block (bot protection, anti-fraud, payments)
const assert = require('assert');
const { isSafeService } = require('../shieldSafe');

for (const u of ['https://js.datadome.co/tags.js', 'https://geo.captcha-delivery.com/captcha/?x=1', 'https://h64.online-metrix.net/fp/clear.png',
  'https://secure.przelewy24.pl/trnRequest/x', 'https://go.przelewy24.pl/', 'https://pay.autopay.eu/web/x', 'https://secure.payu.com/front/x.js',
  'https://pay.google.com/gp/p/js/pay.js', 'https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://js.stripe.com/v3/']) {
  assert.strictEqual(isSafeService(u), true, u);
}
for (const u of ['https://connect.facebook.net/en_US/fbevents.js', 'https://www.googletagmanager.com/gtm.js', 'https://google.com/',
  'https://notdatadome.co/x', 'https://datadome.co.evil.example/x', 'https://cloudflare.com/', 'not a url', '']) {
  assert.strictEqual(isSafeService(u), false, u);
}
console.log('shield_safe_test ok');
const { isPaymentPage } = require('../shieldSafe');
for (const u of ['https://allegro.pl/transakcja/036ffa10-f0d0-11f1/zamowienie', 'https://allegro.pl/koszyk', 'https://shop.example/checkout/step2',
  'https://go.przelewy24.pl/trnRequest/x', 'https://pay.autopay.eu/web/x', 'https://example.com/pl/płatność']) assert.strictEqual(isPaymentPage(u), true, u);
for (const u of ['https://allegro.pl/', 'https://allegro.pl/oferta/kanapa-123', 'https://example.com/paypal-history-article', 'https://www.youtube.com/watch?v=x',
  'savanna://settings/', 'garbage']) assert.strictEqual(isPaymentPage(u), false, u);
console.log('payment_page_test ok');
