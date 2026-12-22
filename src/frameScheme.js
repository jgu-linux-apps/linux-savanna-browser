'use strict';
// Dark Reader runs in the top frame only and gives the page `color-scheme: dark`. Chromium paints an opaque white canvas
// behind a transparent frame whose colour scheme differs from the page around it, so frames made to float over a dark
// page (Google Drive's file preview: light text, no background) turned into light text on white.
// `inFrame` runs inside such a frame: while its text is light and it has no background of its own, it joins the dark
// scheme and becomes see-through again. Frames with dark text keep the white canvas, which they need to stay readable.
function inFrame(outerDark) {
  const root = document.documentElement;
  if (!root) return;
  const rgba = (c) => (String(c).match(/[\d.]+/g) || []).map(Number);
  const clear = (el) => { if (!el) return true; const cs = getComputedStyle(el), c = rgba(cs.backgroundColor); return c.length === 4 && c[3] === 0 && cs.backgroundImage === 'none'; };
  const light = (el) => { const c = rgba(getComputedStyle(el).color); return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255 > 0.5; };
  // a frame of the same origin sees the element it sits in; the others rely on what the main process found out
  const around = () => { try { if (window.frameElement) return /dark/.test(getComputedStyle(window.frameElement).colorScheme); } catch {} return outerDark; };
  let ours = false;
  if (root.style.colorScheme === 'normal') root.style.colorScheme = '';
  const lightText = () => {
    let n = 0, l = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(), seen = 0; t && n < 60 && seen < 1500; t = walker.nextNode(), seen++) {
      const el = t.parentElement;
      if (!t.nodeValue.trim() || !el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || getComputedStyle(el).visibility === 'hidden') continue;
      n++; if (light(el)) l++;
    }
    return n ? l / n > 0.5 : light(document.body);
  };
  const apply = () => {
    if (!document.body) return;
    if (root.style.colorScheme === 'normal') { ours = false; mo.disconnect(); return; }   // reset() ran: dark mode is off
    const own = getComputedStyle(root).colorScheme;
    if (!ours && own !== 'normal') return;   // the frame chose its own scheme
    if (ours && root.style.colorScheme !== 'dark') { ours = false; mo.disconnect(); return; }
    const want = around() && clear(root) && clear(document.body) && lightText();
    if (want !== ours) { ours = want; root.style.colorScheme = want ? 'dark' : ''; }
  };
  let timer = null;
  const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; apply(); }, 250); };
  const mo = new MutationObserver(soon);
  mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  apply();
}
// dark mode was switched off for the page: give the frame its own canvas back
function reset() {
  const root = document.documentElement;
  if (root && root.style.colorScheme === 'dark') root.style.colorScheme = 'normal';
}

const alive = (f) => { try { return f && !(f.isDestroyed && f.isDestroyed()) && /^(https?|about|blob|data):/.test(f.url || 'about:'); } catch { return false; } };
const run = (f, code) => { try { return f.executeJavaScript(code).catch(() => null); } catch { return Promise.resolve(null); } };

async function joinFrame(frame) {
  if (!alive(frame) || !frame.parent) return;
  const outer = await run(frame.parent, 'getComputedStyle(document.documentElement).colorScheme');
  if (alive(frame)) run(frame, `(${inFrame})(${/dark/.test(String(outer))});0`);
}
// every frame of the page, after dark mode was switched on (Dark Reader active) or off
async function syncFrames(wc, on) {
  let frames = [];
  try { frames = wc.mainFrame.framesInSubtree.filter((f) => f.parent); } catch {}
  for (const f of frames) { if (on) await joinFrame(f); else if (alive(f)) run(f, `(${reset})();0`); }
}

module.exports = { joinFrame, syncFrames };
