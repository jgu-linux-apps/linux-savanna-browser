'use strict';
// Reader: the article of a page without everything around it (Mozilla Readability, as in Firefox).
// It runs inside the page, in an isolated world of its own: the page cannot reach it, and the page's HTML never enters a
// privileged savanna:// page. The original page is only hidden, so leaving the reader is instant and nothing reloads.
const fs = require('fs');
const path = require('path');

const WORLD = 1002;
const HOST = 'savanna-reader';
const THEMES = ['auto', 'light', 'sepia', 'dark'];
const DEFAULTS = { theme: 'auto', font: 'serif', size: 19, width: 'normal' };
const SIZES = [14, 32];

let lib = null;
function source() {
  if (lib) return lib;
  const dir = path.join(path.dirname(require.resolve('@mozilla/readability/package.json')));
  const mod = (f) => `(() => { const module = { exports: {} };\n${fs.readFileSync(path.join(dir, f), 'utf8')}\nreturn module.exports; })()`;
  return (lib = { check: mod('Readability-readerable.js'), full: mod('Readability.js') });
}

const clean = (o) => {
  const s = Object.assign({}, DEFAULTS, o && typeof o === 'object' ? o : {});
  return { theme: THEMES.includes(s.theme) ? s.theme : 'auto', font: s.font === 'sans' ? 'sans' : 'serif',
    size: Math.min(SIZES[1], Math.max(SIZES[0], Math.round(Number(s.size)) || DEFAULTS.size)), width: s.width === 'wide' ? 'wide' : 'normal' };
};

// user origin: wins over whatever the page's own style sheets say
const PAGE_CSS = `
html[data-savanna-reader] { overflow: auto !important; height: auto !important; background: var(--savanna-reader-bg, #fff) !important; margin: 0 !important; padding: 0 !important; filter: none !important; }
html[data-savanna-reader] > body { display: none !important; }
html[data-savanna-reader] > ${HOST} { display: block !important; position: static !important; }
`;

const CSS = `
:host { all: initial; display: block; }
.r { --bg: #fdfcff; --fg: #1d1930; --fg2: #5f5a75; --ln: #dcd8ec; --ac: #5b3fd6; --cd: #f1eff8; box-sizing: border-box; min-height: 100vh; margin: 0; padding: 56px 24px 96px; background: var(--bg); color: var(--fg); font-size: var(--size); line-height: 1.65; color-scheme: light; overflow-wrap: break-word; }
.r.sepia { --bg: #f7efdf; --fg: #3a2f20; --fg2: #6f6049; --ln: #dfd1b6; --ac: #8a4b12; --cd: #eee3cc; }
.r.dark { --bg: #12141f; --fg: #dcdbea; --fg2: #a09eb8; --ln: #2d3044; --ac: #b48cff; --cd: #1c1f2e; color-scheme: dark; }
.r.serif { font-family: Georgia, "Noto Serif", "DejaVu Serif", serif; }
.r.sans { font-family: Ubuntu, "Noto Sans", system-ui, sans-serif; }
main, header { max-width: 34em; margin: 0 auto; }
.wide main, .wide header { max-width: 50em; }
h1 { font-size: 1.75em; line-height: 1.25; margin: 0 0 .5em; }
header p { color: var(--fg2); font-size: .8em; margin: 0; font-family: Ubuntu, system-ui, sans-serif; }
header { padding-bottom: 1.2em; margin-bottom: 1.6em; border-bottom: 1px solid var(--ln); }
h2, h3, h4 { line-height: 1.3; margin: 1.6em 0 .5em; }
p, ul, ol, blockquote, pre, table, figure { margin: 0 0 1.05em; }
a { color: var(--ac); }
img, video, svg { max-width: 100%; height: auto; border-radius: 6px; }
figure { margin-left: 0; margin-right: 0; } figcaption { color: var(--fg2); font-size: .8em; margin-top: .4em; }
blockquote { padding: .1em 0 .1em 1em; border-left: 3px solid var(--ln); color: var(--fg2); }
pre, code { font-family: "Ubuntu Mono", monospace; font-size: .92em; background: var(--cd); border-radius: 5px; }
code { padding: .1em .3em; } pre { padding: .8em 1em; overflow: auto; } pre code { padding: 0; background: none; }
table { border-collapse: collapse; display: block; overflow: auto; } td, th { border: 1px solid var(--ln); padding: .35em .6em; }
hr { border: 0; border-top: 1px solid var(--ln); margin: 2em 0; }
::selection { background: var(--ac); color: var(--bg); }
::highlight(savanna-speak) { background-color: #ffd866; color: #1d1930; }
@media print { .r { padding: 0; --bg: #fff; --fg: #000; --fg2: #444; } }
`;

// ---- the functions below are turned into text and run inside the page
/* eslint-disable no-undef */
function pageOpen(Readability, HOST, CSS, look, words) {
  const root = document.documentElement;
  if (root.hasAttribute('data-savanna-reader')) return { ok: true };
  const art = new Readability(document.cloneNode(true), { charThreshold: 250 }).parse();
  if (!art || !art.content || (art.textContent || '').trim().length < 200) return { ok: false };
  const OK = new Set('A ABBR ARTICLE ASIDE B BDI BDO BLOCKQUOTE BR CAPTION CITE CODE COL COLGROUP DD DEL DETAILS DFN DIV DL DT EM FIGCAPTION FIGURE H1 H2 H3 H4 H5 H6 HR I IMG INS KBD LI MAIN MARK OL P PICTURE PRE Q RP RT RUBY S SAMP SECTION SMALL SOURCE SPAN STRONG SUB SUMMARY SUP TABLE TBODY TD TFOOT TH THEAD TIME TR U UL VAR WBR'.split(' '));
  const KEEP = { A: ['href'], IMG: ['src', 'srcset', 'sizes', 'alt', 'width', 'height'], SOURCE: ['srcset', 'media', 'type', 'sizes'], TD: ['colspan', 'rowspan'], TH: ['colspan', 'rowspan'], OL: ['start', 'reversed'], LI: ['value'] };
  const doc = new DOMParser().parseFromString(art.content, 'text/html');
  const copy = (from, to) => {
    for (const n of from.childNodes) {
      if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.data)); continue; }
      if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|IFRAME|OBJECT|EMBED|FORM|INPUT|BUTTON|SELECT|TEXTAREA|SVG|MATH)$/i.test(n.nodeName)) continue;
      if (!OK.has(n.nodeName)) { copy(n, to); continue; }
      const e = document.createElement(n.nodeName);
      for (const a of ['lang', 'dir', 'title', ...(KEEP[n.nodeName] || [])]) {
        let v = n.getAttribute(a); if (v == null) continue;
        if (a === 'href' || a === 'src') { try { v = new URL(v, document.baseURI).href; } catch { continue; } if (!/^(https?|mailto|tel):/.test(v) && !(a === 'src' && /^data:image\//.test(v))) continue; }
        e.setAttribute(a, v);
      }
      if (n.nodeName === 'IMG') { e.loading = 'lazy'; e.decoding = 'async'; }
      copy(n, e); to.appendChild(e);
    }
  };
  const host = document.createElement(HOST), sh = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); sh.adoptedStyleSheets = [sheet];
  const r = document.createElement('div');
  r.lang = art.lang || root.lang || ''; if (art.dir) r.dir = art.dir;
  const head = document.createElement('header'), h = document.createElement('h1'), by = document.createElement('p');
  h.textContent = art.title || document.title;
  const count = art.textContent.trim().split(/\s+/).length;
  by.textContent = [art.byline, art.siteName || location.hostname.replace(/^www\./, ''), words.replace('%s', Math.max(1, Math.round(count / 220)))].filter(Boolean).map((x) => String(x).trim().slice(0, 120)).join('  ·  ');
  head.append(h, by);
  const main = document.createElement('main'); copy(doc.body, main);
  r.append(head, main); sh.appendChild(r); root.appendChild(host);
  // links inside the closed tree work by themselves; anchors to the same page would leave the reader pointing at hidden text
  sh.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a && a.href.split('#')[0] === location.href.split('#')[0]) e.preventDefault(); });
  const style = (o) => {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches, th = o.theme === 'auto' ? (dark ? 'dark' : 'light') : o.theme;
    r.className = `r ${th} ${o.font} ${o.width}`; r.style.setProperty('--size', o.size + 'px');
    root.style.setProperty('--savanna-reader-bg', { light: '#fdfcff', sepia: '#f7efdf', dark: '#12141f' }[th]);
  };
  const st = globalThis.__reader = { y: scrollY, style, look, host, box: r };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (globalThis.__reader === st) style(st.look); });
  style(look); root.setAttribute('data-savanna-reader', ''); scrollTo(0, 0);
  return { ok: true, words: count };
}
function pageClose() {
  const st = globalThis.__reader; if (!st) return;
  globalThis.__reader = null;
  document.documentElement.removeAttribute('data-savanna-reader'); document.documentElement.style.removeProperty('--savanna-reader-bg');
  st.host.remove(); scrollTo(0, st.y);
}
function pageStyle(look) { const st = globalThis.__reader; if (st) { st.look = look; st.style(look); } }
/* eslint-enable no-undef */

const inPage = (wc, code) => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
const canRead = (wc) => inPage(wc, `document.contentType === 'text/html' && location.pathname !== '/' && !!${source().check}(document)`).then((v) => v === true, () => false);
async function open(wc, look, words) {
  await wc.insertCSS(PAGE_CSS, { cssOrigin: 'user' });
  return inPage(wc, `(${pageOpen})(${source().full}, ${JSON.stringify(HOST)}, ${JSON.stringify(CSS)}, ${JSON.stringify(clean(look))}, ${JSON.stringify(words)})`);
}
const close = (wc) => inPage(wc, `(${pageClose})()`);
const restyle = (wc, look) => inPage(wc, `(${pageStyle})(${JSON.stringify(clean(look))})`);

module.exports = { canRead, open, close, restyle, clean, THEMES, WORLD };
