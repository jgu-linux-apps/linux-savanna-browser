'use strict';
const params = new URLSearchParams(location.search);
const target = params.get('u') || '';
ready(() => {
  const host = hostOf(target);
  document.title = host || S.crashTitle;
  document.getElementById('text').textContent = fmt(params.get('r') === 'oom' ? S.crashMemory : S.crashText, host);
  document.getElementById('retry').addEventListener('click', () => savanna.call('retry', target));
  document.getElementById('close').addEventListener('click', () => savanna.call('closeTab'));
});
