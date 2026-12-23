'use strict';
// Pictures of a page: the visible part, or the whole page from top to bottom.
const { nativeImage } = require('electron');

const SLICE = 3000;          // CSS px drawn at once: graphics cards refuse very tall pictures
const MAX_BYTES = 260e6;     // raw pixels; an endless page is cut here

// raw BGRA rows of equally wide pictures simply follow each other
function stack(parts) {
  const width = parts[0].width, use = parts.filter((p) => p.width === width);
  return { width, height: use.reduce((n, p) => n + p.height, 0), data: Buffer.concat(use.map((p) => p.data)) };
}

async function fullPage(wc) {
  const dbg = wc.debugger;
  if (dbg.isAttached() || wc.isDevToolsOpened()) throw new Error('devtools');
  const y0 = await wc.executeJavaScript('scrollY');
  // pictures that load on scrolling: walk down once (at most about 4 s)
  await wc.executeJavaScript(`(async () => { const end = Date.now() + 4000; for (let y = 0; y < document.documentElement.scrollHeight && Date.now() < end; y += innerHeight) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); await new Promise((r) => setTimeout(r, 150)); })()`);
  dbg.attach('1.3');
  try {
    const m = await dbg.sendCommand('Page.getLayoutMetrics'), size = m.cssContentSize, W = Math.ceil(m.cssLayoutViewport.clientWidth), H = Math.ceil(size.height);
    const parts = []; let bytes = 0, cut = false;
    for (let y = 0; y < H; y += SLICE) {
      const h = Math.min(SLICE, H - y);
      const r = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y, width: W, height: h, scale: 1 } });
      const im = nativeImage.createFromBuffer(Buffer.from(r.data, 'base64')), s = im.getSize(), data = im.toBitmap();
      bytes += data.length;
      if (parts.length && bytes > MAX_BYTES) { cut = true; break; }
      parts.push({ width: s.width, height: s.height, data });
    }
    const all = stack(parts);
    return { png: nativeImage.createFromBitmap(all.data, { width: all.width, height: all.height }).toPNG(), width: all.width, height: all.height, cut };
  } finally {
    try { dbg.detach(); } catch {}
    wc.executeJavaScript(`scrollTo(0, ${Number(y0) || 0})`).catch(() => {});
  }
}
module.exports = { fullPage, stack };
