// the usual top level of a real extension: any missing API here would stop the whole worker
let updated = 0;
const nav = [], filtered = [];
browser.webNavigation.onCommitted.addListener((d) => nav.push(`c${d.frameId ? 'f' : 0} ${new URL(d.url).pathname}`));
browser.webNavigation.onHistoryStateUpdated.addListener((d) => nav.push('h ' + new URL(d.url).pathname));
chrome.webNavigation.onCommitted.addListener((d) => filtered.push(d.url), { url: [{ pathPrefix: '/frame' }] });
browser.permissions.onRemoved.addListener(() => {});
chrome.action.setBadgeBackgroundColor({ color: '#c81e50' });
chrome.runtime.onInstalled.addListener(async (d) => { const { installs = [] } = await chrome.storage.local.get('installs'); chrome.storage.local.set({ installs: [...installs, d.reason] }); });
chrome.runtime.onInstalled.addListener(() => { chrome.contextMenus.create({ id: 'root', title: 'Menu', contexts: ['all'] }); chrome.contextMenus.create({ id: 'sel', parentId: 'root', title: 'Szukaj: %s', contexts: ['selection'] }); });
chrome.contextMenus.onClicked.addListener((i, tab) => { chrome.storage.local.set({ clicked: [i.menuItemId, i.selectionText, tab.url] }); });
chrome.action.onClicked.addListener((tab) => chrome.storage.local.set({ pressed: tab.id }));
chrome.tabs.onUpdated.addListener((_id, c) => { if (c.status === 'complete') updated++; });
chrome.storage.onChanged.addListener((c, area) => { if (c.x) chrome.storage.local.set({ area }); });
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (m === 'hello') { await chrome.action.setBadgeText({ text: '7', tabId: sender.tab.id }); return reply({ from: 'worker', tab: sender.tab.id }); }
    if (m === 'nav') { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['late.js'] }); await chrome.scripting.registerContentScripts([{ id: 'r', matches: ['https://none.example/*'], js: ['late.js'] }]); }
    if (m === 'nav') return reply({ reg: (await chrome.scripting.getRegisteredContentScripts())[0].js, nav, filtered, frames: (await chrome.webNavigation.getAllFrames({ tabId: tab.id })).map((f) => [f.frameId === 0, f.parentFrameId]), file: await chrome.extension.isAllowedFileSchemeAccess(), same: browser === chrome });
    if (m === 'grab') { const [own] = await chrome.tabs.query({ url: 'savanna://*/*' }); const no = async (f) => { try { await f(); return 'done'; } catch (e) { return 'refused'; } }; return reply({ shot: await no(() => chrome.tabs.captureVisibleTab()), script: own ? await no(() => chrome.scripting.executeScript({ target: { tabId: own.id }, func: () => 1 })) : 'no tab' }); }
    if (m === 'all') {
      await chrome.storage.sync.set({ x: 1 }); await chrome.storage.local.set({ y: 2 });
      const cb = await new Promise((r) => chrome.tabs.query({}, r));
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.title });
      const made = await chrome.tabs.create({ url: 'options.html', active: false });
      let bad = ''; try { await chrome.tabs.create({ url: 'savanna://passwords/' }); } catch (e) { bad = String(e.message); }
      await new Promise((r) => setTimeout(r, 400));
      reply({ tab, n: cb.length, sync: await chrome.storage.sync.get(null), local: await chrome.storage.local.get(null), result, made, bad, win: (await chrome.windows.getCurrent()).id === tab.windowId, updated, badge: await chrome.action.getBadgeText({ tabId: tab.id }), lang: chrome.i18n.getMessage('name') });
    }
  })().catch((e) => reply({ error: String(e && e.stack || e) }));
  return true;
});
