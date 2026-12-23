(async () => { document.documentElement.dataset.late = JSON.stringify(await chrome.storage.sync.get('fromPage')); })();
