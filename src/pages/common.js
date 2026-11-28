'use strict';
// Shared helpers for savanna:// pages. window.savanna comes from pagePreload.js (only on savanna:// pages).
window.S = {};
window.el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
window.fmt = (s, ...a) => { for (const x of a) s = s.replace(/%[sdn]/, String(x)); return s; };
window.letterColor = (s) => {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hues = [262, 199, 330, 24, 160, 286, 210, 12];
  const hue = hues[h % hues.length];
  return `linear-gradient(135deg, hsl(${hue} 75% 62%), hsl(${(hue + 40) % 360} 70% 52%))`;
};
window.hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
window.ready = async (fn) => {
  window.S = await savanna.strings();
  document.querySelectorAll('[data-s]').forEach((e) => { e.textContent = S[e.dataset.s] || e.textContent; });
  document.querySelectorAll('[data-ph]').forEach((e) => { e.placeholder = S[e.dataset.ph] || ''; });
  fn();
};
