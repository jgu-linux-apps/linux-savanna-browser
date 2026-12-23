'use strict';
// Services the shield never blocks, whatever the filter lists say: bot protection / CAPTCHA, anti-fraud device checks
// and payment gateways. Shops load them on sign-in and checkout pages and stop working without them (Allegro's checkout
// stayed blank: its DataDome and ThreatMetrix checks are on the tracker lists). Brave keeps the same kind of exceptions.
const SAFE_SITES = new Set([
  // bot protection and CAPTCHAs
  'datadome.co', 'captcha-delivery.com', 'perimeterx.net', 'px-cdn.net', 'px-cloud.net', 'pxchk.net',
  'hcaptcha.com', 'arkoselabs.com', 'funcaptcha.com', 'geetest.com', 'friendlycaptcha.com',
  // anti-fraud / device checks used by checkouts
  'online-metrix.net', 'forter.com', 'riskified.com', 'sift.com', 'siftscience.com', 'seon.io', 'kount.net',
  'iovation.com', 'iesnare.com', 'signifyd.com', 'cardinalcommerce.com',
  // payment gateways and wallets (PL + international)
  'przelewy24.pl', 'payu.com', 'payu.pl', 'autopay.eu', 'blik.com', 'tpay.com', 'paynow.pl', 'imoje.pl',
  'paypal.com', 'paypalobjects.com', 'adyen.com', 'adyenpayments.com', 'stripe.com', 'stripe.network',
  'checkout.com', 'klarna.com', 'klarnacdn.net', 'braintreegateway.com', 'braintree-api.com',
]);
const SAFE_HOSTS = new Set(['pay.google.com', 'payments.google.com', 'challenges.cloudflare.com', 'applepay.cdn-apple.com']);

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

// true when `url` belongs to one of the services above (the host itself or any subdomain of a listed site)
function isSafeService(url) {
  const h = hostOf(url);
  if (!h) return false;
  if (SAFE_HOSTS.has(h)) return true;
  const parts = h.split('.');
  for (let i = 0; i < parts.length - 1; i++) if (SAFE_SITES.has(parts.slice(i).join('.'))) return true;
  return false;
}

// Checkout and payment pages: no automatic dark mode there (Dark Reader left Allegro's order page unreadable), and
// reading a total or a card form wrongly costs more than a bright page. Gateways are recognised by host, shops by path.
const CHECKOUT_PATH = /(^|\/)(checkout|cart|basket|koszyk|transakcja|zamowienie|zamówienie|platnosc|płatność|platnosci|płatności|payment|payments|pay|kasa|order-summary)(\/|$)/i;
function isPaymentPage(url) {
  if (isSafeService(url)) return true;
  let p = '';
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return false; p = decodeURIComponent(u.pathname); } catch { return false; }
  return CHECKOUT_PATH.test(p);
}

// Frames that get no fingerprinting noise: CAPTCHAs, anti-fraud checks, payment gateways, embedded sign-in windows, and
// every frame of a checkout page (3-D Secure windows live on the banks' own addresses). They judge the browser by the
// very values the noise changes, and a wrong verdict there blocks a payment or a login.
const FRAME_ALONE = /^https:\/\/(www\.google\.com\/recaptcha\/|(www\.)?recaptcha\.net\/|accounts\.(google|youtube)\.com\/|(idmsa|appleid)\.apple\.com\/|login\.(microsoftonline|live)\.com\/)/i;
function leaveFrameAlone(topUrl, frameUrl) {
  return isSafeService(frameUrl) || FRAME_ALONE.test(frameUrl || '') || isPaymentPage(topUrl);
}

module.exports = { leaveFrameAlone, isSafeService, isPaymentPage, SAFE_SITES, SAFE_HOSTS };
