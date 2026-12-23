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
    const e = params.get('e') || '';
    const why = /NAME_NOT_RESOLVED|NAME_RESOLUTION/.test(e) ? 'dns' : /INTERNET_DISCONNECTED/.test(e) ? 'offline' : /CONNECTION_REFUSED/.test(e) ? 'refused' : /TIMED_OUT/.test(e) ? 'timeout'
      : /CONNECTION_(RESET|CLOSED|ABORTED)|EMPTY_RESPONSE/.test(e) ? 'reset' : /CERT_DATE/.test(e) ? 'certDate' : /ERR_CERT|SSL/.test(e) ? 'cert' : /TOO_MANY_REDIRECTS/.test(e) ? 'redirects' : /BLOCKED_BY_CLIENT/.test(e) ? 'blocked' : '';
    text.textContent = why ? fmt(S['err_' + why], host) : target;
    document.getElementById('code').textContent = e;
    document.getElementById('retry').addEventListener('click', () => savanna.call('retry', target));
  }
});
