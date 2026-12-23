chrome.runtime.sendMessage('hello').then((r) => { document.documentElement.dataset.ext = JSON.stringify(r); });
if (chrome.storage) (async () => { await chrome.storage.sync.set({ fromPage: 1 }); document.documentElement.dataset.sync = JSON.stringify(await chrome.storage.sync.get('fromPage')); })().catch((e) => { document.documentElement.dataset.sync = String(e.message); });
