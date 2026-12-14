'use strict';
// Link status bubble: main sends the hovered link, this page draws it and reports its size, so main can size the view.
const s = document.getElementById('s');
ui.on('status', (d) => {
  document.documentElement.style.setProperty('--max', d.max + 'px');
  document.body.classList.toggle('right', !!d.right);
  s.textContent = '';
  // host in a stronger colour, the rest dimmer (like Safari's status bar)
  const m = /^(https?:\/\/)([^/?#]+)(.*)$/.exec(d.text);
  if (m) { const b = document.createElement('b'); b.textContent = m[2]; s.append(m[1], b, m[3]); } else s.textContent = d.text;
  const r = s.getBoundingClientRect();
  ui.send('statusSize', d.seq, Math.ceil(r.width), Math.ceil(r.height));
});
