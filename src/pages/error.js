'use strict';
const params = new URLSearchParams(location.search);
const target = params.get('u') || '';
ready(() => {
  const host = hostOf(target);
  document.title = host || S.errorTitle;
  const text = document.getElementById('text');
  if (location.host === 'https-error') {
    text.textContent = fmt(S.httpsText, host);
    document.getElementById('back').addEventListener('click', () => savanna.call('back'));
    document.getElementById('go').addEventListener('click', () => savanna.call('httpsContinue', target));
  } else {
    text.textContent = target;
    document.getElementById('code').textContent = params.get('e') || '';
    document.getElementById('retry').addEventListener('click', () => savanna.call('retry', target));
  }
});
