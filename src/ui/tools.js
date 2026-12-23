'use strict';
/* Reader button and its appearance popover, picture-in-picture button, short messages. Helpers from app.js/site.js. */
$('rdbtn').addEventListener('click', () => ui.send('reader'));
$('pipbtn').addEventListener('click', () => ui.send('pip'));
$('rdlook').addEventListener('click', () => ui.send('readerLookOpen'));

function closeReaderLook() { if (hidePop('rdpop')) ui.send('menuClosed'); }
ui.on('readerLook', (look) => {
  if (popOpen('rdpop')) return closeReaderLook();
  otherPops();
  const box = $('rdpop');
  const set = (o) => { look = { ...look, ...o }; ui.send('readerLook', o); draw(); };
  const seg = (key, list) => {
    const row = el('div', 'seg');
    for (const [v, label, cls] of list) { const b = el('button', (cls || '') + (look[key] === v ? ' on' : ''), label); b.dataset.v = v; b.setAttribute('aria-pressed', String(look[key] === v)); b.addEventListener('click', () => set({ [key]: v })); row.appendChild(b); }
    return row;
  };
  const draw = () => {
    box.textContent = '';
    const size = el('div', 'seg');
    for (const [d, cls, tip] of [[-1, 'small', S.rdSmaller], [1, 'big', S.rdBigger]]) { const b = el('button', cls, 'A'); b.title = tip; b.setAttribute('aria-label', tip); b.addEventListener('click', () => set({ size: Math.min(32, Math.max(14, look.size + d)) })); size.appendChild(b); }
    box.append(size, seg('theme', [['auto', 'Auto'], ['light', S.rdLight], ['sepia', S.rdSepia], ['dark', S.rdDark]]),
      seg('font', [['serif', S.rdSerif, 'serif'], ['sans', S.rdSans]]), seg('width', [['normal', S.rdNormal], ['wide', S.rdWide]]));
    box.querySelector('[data-v=auto]').title = S.rdAuto;
  };
  draw();
  showPop('rdpop', $('rdlook'), 300);
});
$('backdrop').addEventListener('mousedown', closeReaderLook);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && popOpen('rdpop')) { e.stopPropagation(); closeReaderLook(); } }, true);

let toastTimer = null;
ui.on('toast', (text) => {
  const b = $('toast'); b.textContent = text; b.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { b.hidden = true; }, 2200);
});

// ---------- extension buttons: up to four pinned ones on the toolbar, all of them behind the puzzle ----------
let extKey = '';
function renderExts(list) {
  const key = JSON.stringify(list); if (key === extKey) return; extKey = key;
  const box = $('exts'); box.textContent = '';
  for (const x of list.filter((y) => y.pinned).slice(0, 4)) {
    const b = el('button', 'icon ext' + (x.on ? '' : ' off')); b.title = x.title; b.setAttribute('aria-label', x.title); b.dataset.id = x.id;
    if (x.icon) { const i = el('img'); i.src = x.icon; i.alt = ''; b.appendChild(i); } else b.appendChild(icon('puzzle'));
    if (x.text) { const t = el('i', '', x.text); t.style.background = x.color; b.appendChild(t); }
    const at = () => { const r = b.getBoundingClientRect(); return [x.id, r.right, r.bottom]; };
    b.addEventListener('click', () => ui.send('extPress', ...at()));
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); ui.send('extMenu', ...at()); });
    box.appendChild(b);
  }
  $('extbtn').hidden = !list.length;
}
ui.on('state', (s) => { renderExts(s.ext || []); $('spbtn').hidden = !s.reader; });
$('extbtn').addEventListener('click', () => { const r = $('extbtn').getBoundingClientRect(); ui.send('extAll', r.right, r.bottom + 4); });

// ---------- read aloud: plays the sentences main.js sends and shows the small player ----------
const voicePlayer = new Audio(); voicePlayer.preservesPitch = true;
let speakNow = null, speakTurn = 0, speakUrl = '';
const useOf = (id, name) => $(id).querySelector('use').setAttribute('href', '#i-' + name);
const act = (what, arg) => ui.send('speakAct', what, arg);
function quiet() { speakTurn = 0; voicePlayer.pause(); voicePlayer.removeAttribute('src'); if (speakUrl) URL.revokeObjectURL(speakUrl); speakUrl = ''; if ('mediaSession' in navigator) navigator.mediaSession.metadata = null; }
const rateText = (r) => String(r).replace('.', S.spDot || '.') + '×';
function toggleSpeak() {
  if (!speakNow || speakNow.state === 'load') return;
  if (speakNow.state === 'play') { voicePlayer.pause(); act('state', 'pause'); } else { if (speakUrl) voicePlayer.play().catch(() => {}); act('state', 'play'); }
}
ui.on('speak', (s) => {
  speakNow = s; $('speak').hidden = !s; $('spbtn').classList.toggle('on', !!s);
  if (!s) { quiet(); if (popOpen('sppop')) closeSpeakPop(); return; }
  const load = s.state === 'load';
  $('speak').classList.toggle('load', load);
  for (const id of ['spprev', 'spplay', 'spnext']) $(id).hidden = load;
  useOf('spplay', s.state === 'pause' ? 'play' : 'pause'); $('spplay').title = s.state === 'pause' ? S.spResume : S.spPause; $('spplay').setAttribute('aria-label', $('spplay').title);
  $('sprate').textContent = load ? S.spLoad.replace('%s', s.name).replace('%p', s.part || 0).replace('%m', s.size) : rateText(s.rate);
  voicePlayer.playbackRate = s.rate; voicePlayer.defaultPlaybackRate = s.rate;
  if (load) voicePlayer.pause();
  if (popOpen('sppop')) drawSpeakPop();
});
ui.on('speakPlay', (m) => {
  if (!speakNow) return;
  if (speakUrl) URL.revokeObjectURL(speakUrl);
  speakTurn = m.turn; speakUrl = URL.createObjectURL(new Blob([m.wav], { type: 'audio/wav' }));
  voicePlayer.src = speakUrl; voicePlayer.playbackRate = m.rate;
  if (!m.hold) voicePlayer.play().catch((e) => { if (e.name !== 'AbortError') console.warn('speak', e.message); });
  if ('mediaSession' in navigator && window.MediaMetadata) navigator.mediaSession.metadata = new MediaMetadata({ title: m.title, artist: S.spRead });
});
voicePlayer.addEventListener('ended', () => { if (speakTurn) act('ended', speakTurn); });
voicePlayer.addEventListener('error', () => { if (speakTurn && speakUrl) act('ended', speakTurn); });   // one broken sentence must not stop the rest
if ('mediaSession' in navigator) for (const [k, f] of [['play', toggleSpeak], ['pause', toggleSpeak], ['nexttrack', () => act('next')], ['previoustrack', () => act('prev')], ['stop', () => act('stop')]]) try { navigator.mediaSession.setActionHandler(k, f); } catch { /* not known here */ }
$('spbtn').addEventListener('click', () => ui.send('speak'));
$('spplay').addEventListener('click', toggleSpeak);
$('spprev').addEventListener('click', () => act('prev'));
$('spnext').addEventListener('click', () => act('next'));
$('spstop').addEventListener('click', () => act('stop'));
function closeSpeakPop() { if (hidePop('sppop')) ui.send('menuClosed'); }
function drawSpeakPop() {
  const box = $('sppop'), s = speakNow; box.textContent = '';
  const row = el('div', 'seg');
  for (const r of s.rates) { const b = el('button', r === s.rate ? 'on' : '', rateText(r)); b.setAttribute('aria-pressed', String(r === s.rate)); b.addEventListener('click', () => act('rate', r)); row.appendChild(b); }
  box.append(el('div', 'spt', S.spRate), row, el('div', 'spt', S.spVoice));
  for (const v of s.voices) {
    const b = el('button', 'spv' + (v.id === s.voice ? ' on' : '')); b.dataset.id = v.id; b.setAttribute('aria-pressed', String(v.id === s.voice));
    b.append(el('span', '', `${v.name} · ${v.sex === 'f' ? S.spFemale : S.spMale}`), el('small', '', v.mb ? S.spGet.replace('%s', v.mb) : S.spHere));
    b.addEventListener('click', () => { act('voice', v.id); closeSpeakPop(); }); box.appendChild(b);
  }
}
$('sprate').addEventListener('click', () => { if (!speakNow || speakNow.state === 'load') return; if (popOpen('sppop')) return closeSpeakPop(); otherPops(); drawSpeakPop(); showPop('sppop', $('sprate'), 320); });
$('backdrop').addEventListener('mousedown', closeSpeakPop);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && popOpen('sppop')) { e.stopPropagation(); closeSpeakPop(); } }, true);
