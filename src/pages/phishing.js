'use strict';
// savanna://phishing - shown instead of a page that is on a phishing list (CERT Polska, phishing-filter)
const target = new URLSearchParams(location.search).get('u') || '';
ready(() => {
  const host = hostOf(target);
  document.title = S.phTitle;
  document.getElementById('host').textContent = host;
  document.getElementById('text').textContent = S.phText;
  document.getElementById('back').addEventListener('click', () => savanna.call('back'));
  document.getElementById('go').addEventListener('click', (e) => { e.preventDefault(); if (confirm(fmt(S.phConfirm, host))) savanna.call('phishingContinue', target); });
});
