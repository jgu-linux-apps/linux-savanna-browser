chrome.runtime.sendMessage('all').then((r) => { window.result = r; document.getElementById('t').textContent = r.error || 'Karta: ' + r.tab.title; });
