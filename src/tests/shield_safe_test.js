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
const { leaveFrameAlone } = require('../shieldSafe');
const news = 'https://www.onet.pl/';
for (const [top, frame] of [[news, 'https://www.google.com/recaptcha/api2/anchor?k=x'], [news, 'https://www.recaptcha.net/recaptcha/api2/bframe'], [news, 'https://newassets.hcaptcha.com/captcha/v1/x'],
  [news, 'https://challenges.cloudflare.com/cdn-cgi/x'], [news, 'https://js.stripe.com/v3/elements-inner-card.html'], [news, 'https://accounts.google.com/gsi/iframe/select'],
  ['https://www.icloud.com/', 'https://idmsa.apple.com/appleauth/auth/authorize/signin'], ['https://shop.example/checkout', 'https://acs.some-bank.example/3ds']]) assert.strictEqual(leaveFrameAlone(top, frame), true, frame);
for (const [top, frame] of [[news, 'https://ads.example/x'], [news, news], [news, ''], [news, 'https://www.google.com/maps/embed'], [news, 'https://evil.example/https://www.google.com/recaptcha/'],
  [news, 'https://idmsa.apple.com.evil.example/']]) assert.strictEqual(leaveFrameAlone(top, frame), false, frame);
console.log('frame_alone_test ok');
