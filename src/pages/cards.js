'use strict';
const $ = (id) => document.getElementById(id);
const err = (e) => {
  const m = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return { 'bad-number': S.cdErr_number, 'bad-expiry': S.cdErr_expiry, duplicate: S.cdErr_dup, 'keyring-unavailable': S.pwNoKeyring }[m] || m;
};
function msg(t, cls = 'muted') { $('msg').className = 'small ' + cls; $('msg').textContent = t || ''; }

async function render() {
  const list = await savanna.call('cards:list');
  const box = $('list'); box.textContent = '';
  if (!list.length) { box.appendChild(el('div', 'empty muted', S.cdEmpty)); return; }
  const now = new Date();
  for (const c of list) {
    const d = el('div', 'cc' + (c.brand === 'Mastercard' ? ' mc' : c.brand === 'American Express' ? ' amex' : ''));
    const top = el('div', 'top'); top.append(el('span', '', c.nickname || ''), el('span', '', c.brand)); d.appendChild(top);
    d.appendChild(el('div', 'num', '•••• •••• •••• ' + c.last4));
    const exp = `${String(c.expMonth).padStart(2, '0')}/${String(c.expYear).slice(-2)}`;
    const expired = c.expYear < now.getFullYear() || (c.expYear === now.getFullYear() && c.expMonth < now.getMonth() + 1);
    const bot = el('div', 'bot'); bot.append(el('span', '', c.holder || ''), el('span', 'exp' + (expired ? ' old' : ''), fmt(expired ? S.cdExpired : S.cdExp, exp)));
    d.appendChild(bot);
    const del = el('button', 'del', S.cdDelete);
    del.addEventListener('click', async () => { if (confirm(fmt(S.cdDeleteQ, '•••• ' + c.last4))) await savanna.call('cards:remove', c.id); });
    d.appendChild(del);
    box.appendChild(d);
  }
}
$('add').addEventListener('click', () => { $('form').hidden = false; $('f-number').focus(); });
$('f-cancel').addEventListener('click', () => { $('form').hidden = true; clear(); });
$('f-number').addEventListener('input', (e) => {   // group digits by 4 while typing
  const d = e.target.value.replace(/\D/g, '').slice(0, 19);
  e.target.value = d.replace(/(\d{4})(?=\d)/g, '$1 ');
});
function clear() { for (const id of ['f-number', 'f-holder', 'f-month', 'f-year', 'f-nick']) $(id).value = ''; }
$('f-save').addEventListener('click', async () => {
  try {
    await savanna.call('cards:add', { number: $('f-number').value, holder: $('f-holder').value, expMonth: $('f-month').value, expYear: $('f-year').value, nickname: $('f-nick').value });
    clear(); $('form').hidden = true; msg('');
  } catch (e) { msg(err(e), 'err'); }
});
ready(async () => { document.title = S.cdTitle; await render(); });
savanna.on('cards-changed', render);
