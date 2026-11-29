// Ton – Soundboard fürs Eurythmie-Stück. Knöpfe mit MP3s, wie bei einem Stream Deck.
// Alles bleibt auf diesem Gerät (IndexedDB), kein Server.
'use strict';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (s) => { s = Math.max(0, Math.round((s || 0) * 100) / 100); const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const fmt1 = (s) => { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`; };
const COLORS = ['#5ad1c2', '#6aa8ff', '#b18cff', '#ff7eb6', '#ff6b6b', '#ffb547', '#f5d76e', '#7bd88f', '#9aa0a6'];
const KEYS = '1234567890qwertzuiopasdfghjklyxcvbnm'.split('');
const icons = {
  loop: '<svg class="i" viewBox="0 0 24 24"><path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3"/></svg>',
  play: '<svg class="i fill" viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z"/></svg>',
  stop: '<svg class="i fill" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  plus: '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

// ---------- Speicher ----------
const DB = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('eurythmie-ton', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode);
      const q = fn(t.objectStore('kv'));
      t.oncomplete = () => res(q.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: (k) => tx('readonly', (s) => s.get(k)),
    set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
    del: (k) => tx('readwrite', (s) => s.delete(k)),
    keys: () => tx('readonly', (s) => s.getAllKeys()),
  };
})();

let state = { pads: [], master: 100 };
let ready = false; // erst speichern, wenn sicher geladen
const urls = new Map(); // Datei-ID → Blob-URL
// Jede Datei hat eine eigene ID. Beim Ersetzen oder Löschen bleibt die alte Datei liegen, solange der Verlauf sie braucht.
const fid = (p) => p.fid || p.id;
const urlOf = (p) => urls.get(fid(p));
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('ton') : null;
let saveTimer = 0;
function save() {
  if (!ready) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await DB.set('state', state);
    if (Date.now() - histLast > 10 * 60 * 1000) snapshot('Zwischenstand');
    if (bc) bc.postMessage('changed');
  }, 250);
}
async function load() {
  const s = await DB.get('state');
  if (s && Array.isArray(s.pads)) state = s;
  await loadUrls();
  ready = true;
}
async function loadUrls() {
  for (const p of state.pads) if (!urls.has(fid(p))) {
    const blob = await DB.get('file:' + fid(p));
    if (blob) urls.set(fid(p), URL.createObjectURL(blob));
  }
}
// Ein zweites Fenster hat etwas geändert: neu laden, statt alten Stand drüberzuschreiben.
if (bc) bc.onmessage = async () => {
  ready = false;
  await load();
  for (const id of [...players.keys()]) if (!state.pads.find((p) => p.id === id)) dropPlayer(id);
  applyMaster();
  if (home) showHome(); else render();
  if (editId && !getPad(editId)) closeEditor(); else if (editId) renderEditor();
};

const getPad = (id) => state.pads.find((p) => p.id === id);

// ---------- Abspielen ----------
let ac = null;
let masterGain = null;
const players = new Map(); // Pad-ID → { a, g, on, stopping, stopAt }
function ensureAudio() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = ac.createGain();
    masterGain.connect(ac.destination);
    applyMaster();
  }
  if (ac.state !== 'running') ac.resume();
}
function applyMaster() {
  $('#master').value = state.master;
  $('#masterVal').textContent = state.master;
  if (masterGain) masterGain.gain.setTargetAtTime(state.master / 100, ac.currentTime, 0.03);
}
function player(p) {
  let pl = players.get(p.id);
  if (pl && pl.url !== urlOf(p)) { dropPlayer(p.id); pl = null; }
  if (!pl) {
    const a = new Audio();
    a.preload = 'auto';
    a.src = urlOf(p);
    const g = ac.createGain();
    ac.createMediaElementSource(a).connect(g).connect(masterGain);
    pl = { a, g, url: a.src, on: false, stopping: false, stopAt: 0 };
    players.set(p.id, pl);
  }
  return pl;
}
function dropPlayer(id) {
  const pl = players.get(id);
  if (!pl) return;
  pl.a.pause();
  pl.g.disconnect();
  players.delete(id);
}
const endOf = (p) => (p.end != null ? p.end : p.dur || 0);

async function play(p) {
  if (!urlOf(p)) return toast('Datei fehlt. Unter „Bearbeiten“ neu wählen.');
  ensureAudio();
  const pl = player(p);
  if (pl.on && !pl.stopping) return stop(p);
  const t = ac.currentTime;
  const v = p.vol / 100;
  const g = pl.g.gain;
  g.cancelScheduledValues(t);
  if (p.fadeIn > 0) { g.setValueAtTime(0, t); g.linearRampToValueAtTime(v, t + p.fadeIn); }
  else g.setValueAtTime(v, t);
  pl.a.loop = p.loop && !p.start && p.end == null; // ganze Datei in Schleife: der Browser macht das selbst
  pl.a.currentTime = p.start || 0;
  pl.on = true;
  pl.stopping = false;
  if (!p.loop) scheduleEnd(p, pl, t);
  try { await pl.a.play(); } catch (e) { console.error(e); pl.on = false; toast('Konnte nicht abspielen.'); }
  loop();
}
// Ende und Ausblenden im Audio-Takt vorplanen, damit es auch stimmt, wenn das Fenster im Hintergrund ist.
function scheduleEnd(p, pl, t) {
  const len = endOf(p) - (p.start || 0);
  if (len <= 0) return;
  const g = pl.g.gain;
  const fo = Math.min(p.fadeOut || 0, len);
  if (fo > 0) { g.setValueAtTime(p.vol / 100, t + len - fo); g.linearRampToValueAtTime(0, t + len); }
  else g.setValueAtTime(0, t + len + 0.05);
}
function stop(p, fade) {
  const pl = players.get(p.id);
  if (!pl || !pl.on || pl.stopping) return;
  const d = Math.max(fade ?? p.fadeOut ?? 0, 0.06); // ganz kurz ausblenden, sonst knackt es
  const t = ac.currentTime;
  const g = pl.g.gain;
  g.cancelScheduledValues(t);
  g.setValueAtTime(g.value, t);
  g.linearRampToValueAtTime(0, t + d);
  pl.stopping = true;
  pl.stopAt = performance.now() + d * 1000;
  loop();
}
function stopAll(fade = 0.3) {
  for (const p of state.pads) stop(p, fade);
}
function setLiveVolume(p) {
  const pl = players.get(p.id);
  if (pl && pl.on && !pl.stopping) {
    const t = ac.currentTime;
    pl.g.gain.cancelScheduledValues(t);
    pl.g.gain.setTargetAtTime(p.vol / 100, t, 0.03);
    if (!p.loop) {
      const left = endOf(p) - pl.a.currentTime;
      if (left > 0) scheduleEnd({ ...p, start: 0, end: left }, pl, t);
    }
  }
}

// Eine Schleife für Anzeige und Schnittmarken, läuft nur, solange etwas spielt.
let loopOn = false;
function loop() {
  if (loopOn) return;
  loopOn = true;
  const step = () => {
    let any = false;
    for (const [id, pl] of players) {
      if (!pl.on) continue;
      const p = getPad(id);
      if (!p) { dropPlayer(id); continue; }
      const cur = pl.a.currentTime;
      const end = endOf(p);
      if (pl.stopping && performance.now() >= pl.stopAt) { pl.a.pause(); pl.on = false; }
      else if (p.loop && !pl.a.loop && (cur >= end - 0.02 || pl.a.ended)) { pl.a.currentTime = p.start || 0; if (pl.a.paused) pl.a.play(); }
      else if (!p.loop && (cur >= end - 0.01 || pl.a.ended)) { pl.a.pause(); pl.on = false; }
      if (pl.on) any = true;
    }
    paintPlaying();
    if (any) setTimeout(step, 25); else loopOn = false;
  };
  // Timer statt Bildwiederholung: Seiten, die Ton abspielen, bremst der Browser auch im Hintergrund nicht.
  setTimeout(step, 25);
}
function paintPlaying() {
  for (const el of document.querySelectorAll('.pad')) {
    const p = getPad(el.dataset.id);
    const pl = players.get(el.dataset.id);
    const on = !!(pl && pl.on);
    el.classList.toggle('playing', on);
    el.classList.toggle('stopping', on && pl.stopping);
    const t = el.querySelector('.time');
    if (!p || !t) continue;
    const len = endOf(p) - (p.start || 0);
    if (on) {
      const pos = pl.a.currentTime - (p.start || 0);
      el.style.setProperty('--p', clamp(pos / len, 0, 1));
      t.textContent = p.loop ? fmt(pos) : '−' + fmt(len - pos);
    } else {
      el.style.setProperty('--p', 0);
      t.textContent = fmt(len);
    }
  }
  if (editId) {
    const pl = players.get(editId);
    const ph = $('#editor .ph');
    if (ph) {
      const p = getPad(editId);
      ph.style.display = pl && pl.on ? '' : 'none';
      if (pl && pl.on && p.dur) ph.style.left = (pl.a.currentTime / p.dur) * 100 + '%';
    }
    const pb = $('#editor [data-e="preview"]');
    if (pb) pb.innerHTML = pl && pl.on && !pl.stopping ? `${icons.stop}Stopp` : `${icons.play}Probehören`;
  }
}

// ---------- Dateien hinzufügen ----------
async function analyze(blob) {
  ensureAudio();
  const buf = await ac.decodeAudioData(await blob.arrayBuffer());
  const data = buf.getChannelData(0);
  const n = 400;
  const size = Math.floor(data.length / n) || 1;
  const peaks = [];
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let j = i * size, e = Math.min(data.length, j + size); j < e; j += 8) { const v = Math.abs(data[j]); if (v > m) m = v; }
    peaks.push(Math.round(m * 100) / 100);
  }
  return { dur: buf.duration, peaks };
}
const freeKey = () => KEYS.find((k) => !state.pads.some((p) => p.key === k)) || '';
async function addFiles(files) {
  files = [...files].filter((f) => /^audio\//.test(f.type) || /\.(mp3|m4a|wav|aac|ogg)$/i.test(f.name));
  if (!files.length) return toast('Keine Audio-Dateien gefunden.');
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  let ok = 0;
  for (const f of files) {
    toast(`Lade ${f.name} …`, 60000);
    try {
      const info = await analyze(f);
      const id = uid();
      await DB.set('file:' + id, f);
      urls.set(id, URL.createObjectURL(f));
      state.pads.push({
        id, fid: id, name: f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim(), file: f.name,
        color: COLORS[state.pads.length % COLORS.length], vol: 100, fadeIn: 0, fadeOut: 0, loop: false,
        start: 0, end: null, key: freeKey(), dur: info.dur, peaks: info.peaks,
      });
      ok++;
    } catch (e) {
      console.error(e);
      toast(`${f.name} ließ sich nicht öffnen.`);
    }
  }
  save();
  if (ok) hideHome(); else render();
  if (ok) toast(ok === 1 ? '1 Ton hinzugefügt.' : `${ok} Töne hinzugefügt.`);
}
async function replaceFile(p, f) {
  try {
    const info = await analyze(f);
    await snapshot('Vor dem Ersetzen');
    const nf = uid();
    await DB.set('file:' + nf, f);
    dropPlayer(p.id);
    urls.set(nf, URL.createObjectURL(f));
    Object.assign(p, { fid: nf, file: f.name, dur: info.dur, peaks: info.peaks, start: 0, end: null });
    save();
    render();
    renderEditor();
    toast('Datei ersetzt.');
  } catch (e) {
    console.error(e);
    toast(`${f.name} ließ sich nicht öffnen.`);
  }
}

// ---------- Raster ----------
let editing = false;
let editId = null;
function render() {
  const has = state.pads.length > 0;
  document.body.classList.toggle('nopads', !has);
  if (!has && !home) return showHome();
  $('#grid').classList.toggle('hidden', home);
  document.body.classList.toggle('editing', editing);
  $('#btnEdit').classList.toggle('on', editing);
  $('#grid').innerHTML = state.pads.map((p, i) => `
    <button class="pad${p.id === editId ? ' sel' : ''}${urlOf(p) ? '' : ' missing'}" data-id="${p.id}" style="--c:${p.color}">
      <span class="top"><span class="num">${i + 1}</span>${p.key ? `<span class="key">${esc(p.key)}</span>` : ''}</span>
      <span class="name">${esc(p.name) || 'Ohne Namen'}</span>
      <span class="meta"><span class="time">${fmt(endOf(p) - (p.start || 0))}</span>${p.loop ? icons.loop : ''}${p.fadeIn || p.fadeOut ? '<span>· Blende</span>' : ''}${urlOf(p) ? '' : '<span>· Datei fehlt</span>'}</span>
      <span class="bar"><i></i></span>
    </button>`).join('') + (editing ? `<button class="addpad" data-act="add">${icons.plus}<span>Töne hinzufügen</span></button>` : '');
  paintPlaying();
}
let lastPress = {};
$('#grid').addEventListener('click', (e) => {
  const b = e.target.closest('.pad');
  if (!b) return;
  b.blur();
  const p = getPad(b.dataset.id);
  if (editing) return openEditor(p.id);
  const now = Date.now();
  if (now - (lastPress[p.id] || 0) < 250) return; // gegen Doppeltippen
  lastPress[p.id] = now;
  play(p);
});

// ---------- Bearbeiten ----------
function openEditor(id) {
  editId = id;
  document.body.classList.add('has-editor');
  $('#editor').classList.remove('hidden');
  render();
  renderEditor();
}
function closeEditor() {
  editId = null;
  keyWait = false;
  document.body.classList.remove('has-editor');
  $('#editor').classList.add('hidden');
  render();
}
let keyWait = false;
function renderEditor() {
  const p = getPad(editId);
  if (!p) return closeEditor();
  const i = state.pads.indexOf(p);
  const end = endOf(p);
  $('#editor').innerHTML = `
    <div class="ed-head"><h2>Knopf ${i + 1}</h2><button class="ghost icon" data-e="close" title="Schließen">${icons.x}</button></div>
    <div class="field"><label>Name</label><input type="text" data-f="name" value="${esc(p.name)}" maxlength="60"></div>
    <div class="field"><label>Farbe</label><div class="swatches">${COLORS.map((c) => `<button class="swatch${c === p.color ? ' on' : ''}" style="--c:${c}" data-color="${c}"></button>`).join('')}</div></div>
    <div class="field">
      <label>Ausschnitt <b>${fmt1(p.start)} – ${fmt1(end)} · ${fmt1(end - p.start)}</b></label>
      <div class="wave" id="wave"><canvas></canvas>
        <div class="shade" style="left:0;width:${(p.start / p.dur) * 100}%"></div>
        <div class="shade" style="right:0;width:${(1 - end / p.dur) * 100}%"></div>
        <div class="h" data-h="start" style="left:${(p.start / p.dur) * 100}%"></div>
        <div class="h" data-h="end" style="left:${(end / p.dur) * 100}%"></div>
        <div class="ph" style="display:none"></div>
      </div>
      <div class="wave-btns">
        <button data-e="preview">${icons.play}Probehören</button>
        <button data-e="trimreset" ${p.start || p.end != null ? '' : 'disabled'}>Ganze Datei</button>
      </div>
    </div>
    <div class="field"><label>Lautstärke <b>${p.vol}</b></label><input type="range" min="0" max="100" value="${p.vol}" data-f="vol"></div>
    <div class="field row2">
      <div><div class="flabel">Einblenden <b>${p.fadeIn} s</b></div><input type="range" min="0" max="10" step="0.5" value="${p.fadeIn}" data-f="fadeIn"></div>
      <div><div class="flabel">Ausblenden <b>${p.fadeOut} s</b></div><input type="range" min="0" max="10" step="0.5" value="${p.fadeOut}" data-f="fadeOut"></div>
    </div>
    <div class="field"><button class="toggle${p.loop ? ' on' : ''}" data-e="loop"><span>${icons.loop} Schleife</span><span>${p.loop ? 'an' : 'aus'}</span></button></div>
    <div class="field"><button class="keybtn${keyWait ? ' wait' : ''}" data-e="key"><span>${keyWait ? 'Jetzt eine Taste drücken …' : 'Taste'}</span><b>${esc(p.key) || '–'}</b></button></div>
    <div class="flabel">Datei <b>${esc(p.file || '')}</b></div>
    <div class="ed-foot">
      <button data-e="left" ${i === 0 ? 'disabled' : ''}>← Früher</button>
      <button data-e="right" ${i === state.pads.length - 1 ? 'disabled' : ''}>Später →</button>
      <button data-e="replace">Datei ersetzen</button>
      <button data-e="delete" class="danger">Löschen</button>
    </div>`;
  drawWave(p);
  paintPlaying();
}
function drawWave(p) {
  const cv = $('#wave canvas');
  if (!cv) return;
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = r.width * dpr;
  cv.height = r.height * dpr;
  const c = cv.getContext('2d');
  c.fillStyle = p.color;
  const peaks = p.peaks || [];
  const w = cv.width / (peaks.length || 1);
  const mid = cv.height / 2;
  peaks.forEach((v, i) => {
    const h = Math.max(1, v * mid * 0.95);
    c.fillRect(i * w, mid - h, Math.max(1, w - dpr * 0.5), h * 2);
  });
}
// Schnittmarken ziehen
$('#editor').addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.h');
  const wave = e.target.closest('#wave');
  if (!wave) return;
  const p = getPad(editId);
  const r = wave.getBoundingClientRect();
  const at = (x) => clamp((x - r.left) / r.width, 0, 1) * p.dur;
  if (!h) { // Klick in die Wellenform: von dort probehören
    stop(p, 0.05);
    setTimeout(() => {
      ensureAudio();
      const pl = player(p);
      const t = clamp(at(e.clientX), p.start || 0, endOf(p) - 0.1);
      play(p).then(() => { if (pl.on) { pl.a.currentTime = t; pl.g.gain.cancelScheduledValues(ac.currentTime); pl.g.gain.setValueAtTime(p.vol / 100, ac.currentTime); if (!p.loop) scheduleEnd({ ...p, start: t }, pl, ac.currentTime); } });
    }, 80);
    return;
  }
  e.preventDefault();
  h.setPointerCapture(e.pointerId);
  const which = h.dataset.h;
  const move = (ev) => {
    const t = Math.round(at(ev.clientX) * 10) / 10;
    if (which === 'start') p.start = clamp(t, 0, endOf(p) - 0.2);
    else { const v = clamp(t, p.start + 0.2, p.dur); p.end = v >= p.dur - 0.05 ? null : v; }
    const end = endOf(p);
    const sh = wave.querySelectorAll('.shade');
    sh[0].style.width = (p.start / p.dur) * 100 + '%';
    sh[1].style.width = (1 - end / p.dur) * 100 + '%';
    h.style.left = ((which === 'start' ? p.start : end) / p.dur) * 100 + '%';
    wave.parentElement.querySelector('label b').textContent = `${fmt1(p.start)} – ${fmt1(end)} · ${fmt1(end - p.start)}`;
  };
  const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); save(); render(); renderEditor(); };
  h.addEventListener('pointermove', move);
  h.addEventListener('pointerup', up);
});
$('#editor').addEventListener('input', (e) => {
  const p = getPad(editId);
  const f = e.target.dataset.f;
  if (!p || !f) return;
  if (f === 'name') p.name = e.target.value;
  else p[f] = Number(e.target.value);
  if (f !== 'name') {
    const b = e.target.closest('.field, div').querySelector('b');
    if (b) b.textContent = f === 'vol' ? p.vol : `${p[f]} s`;
  }
  if (f === 'vol') setLiveVolume(p);
  save();
  const el = document.querySelector(`.pad[data-id="${p.id}"] .name`);
  if (f === 'name' && el) el.textContent = p.name || 'Ohne Namen';
});
$('#editor').addEventListener('change', () => render());
$('#editor').addEventListener('click', async (e) => {
  const p = getPad(editId);
  const sw = e.target.closest('[data-color]');
  if (sw) { p.color = sw.dataset.color; save(); render(); renderEditor(); return; }
  const b = e.target.closest('[data-e]');
  if (!b || !p) return;
  b.blur();
  const i = state.pads.indexOf(p);
  switch (b.dataset.e) {
    case 'close': closeEditor(); break;
    case 'preview': play(p); break;
    case 'trimreset': p.start = 0; p.end = null; save(); render(); renderEditor(); break;
    case 'loop': p.loop = !p.loop; save(); render(); renderEditor(); break;
    case 'key': keyWait = !keyWait; renderEditor(); break;
    case 'left': case 'right': {
      const j = i + (b.dataset.e === 'left' ? -1 : 1);
      [state.pads[i], state.pads[j]] = [state.pads[j], state.pads[i]];
      save(); render(); renderEditor(); break;
    }
    case 'replace': $('#replaceInput').click(); break;
    case 'delete':
      if (await ask(`„${p.name}“ löschen? Über den Verlauf auf dem Startbildschirm lässt sich das zurückholen.`, 'Löschen', true)) {
        await snapshot('Vor dem Löschen');
        stop(p, 0.05);
        dropPlayer(p.id);
        state.pads.splice(i, 1);
        save();
        closeEditor();
      }
      break;
  }
});
$('#replaceInput').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  const p = getPad(editId);
  if (f && p) replaceFile(p, f);
});

// ---------- Tasten ----------
document.addEventListener('keydown', (e) => {
  if ($('.dlg-wrap')) return;
  const typing = e.target.matches && e.target.matches('input[type=text], input[type=number]');
  if (keyWait) {
    e.preventDefault();
    const p = getPad(editId);
    keyWait = false;
    if (p && e.key === 'Backspace') p.key = '';
    else if (p && e.key.length === 1 && e.key !== ' ') {
      const k = e.key.toLowerCase();
      const other = state.pads.find((x) => x.key === k && x !== p);
      if (other) { other.key = ''; toast(`Taste ${k.toUpperCase()} war bei „${other.name}“, dort entfernt.`); }
      p.key = k;
    }
    save(); render(); renderEditor();
    return;
  }
  if (e.key === 'Escape') {
    if (typing) { e.target.blur(); return; }
    e.preventDefault();
    if (!$('#menu').classList.contains('hidden')) return $('#menu').classList.add('hidden');
    stopAll(0.06); // Esc = sofort still
    return;
  }
  if (typing || home || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (e.key === ' ') { e.preventDefault(); return; } // Leertaste soll nichts verschieben
  const p = state.pads.find((x) => x.key && x.key === e.key.toLowerCase());
  if (p) { e.preventDefault(); play(p); }
});

// ---------- Kopfleiste, Menü, Ziehen ----------
$('#master').addEventListener('input', (e) => { state.master = Number(e.target.value); applyMaster(); save(); });
$('#btnAdd').addEventListener('click', () => $('#fileInput').click());
$('#btnEdit').addEventListener('click', (e) => { e.currentTarget.blur(); editing = !editing; if (!editing) closeEditor(); else render(); });
$('#btnStop').addEventListener('click', (e) => { e.currentTarget.blur(); stopAll(0.3); });
$('#btnMore').addEventListener('click', (e) => {
  e.stopPropagation();
  const m = $('#menu');
  const r = e.currentTarget.getBoundingClientRect();
  m.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
  m.classList.toggle('hidden');
});
document.addEventListener('click', (e) => { if (!e.target.closest('#menu')) $('#menu').classList.add('hidden'); });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-act="add"]'); if (b) $('#fileInput').click(); });
$('#fileInput').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addFiles(f); });
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; $('#drop').classList.remove('hidden'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').classList.add('hidden'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#drop').classList.add('hidden');
  if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});

$('#menu').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  $('#menu').classList.add('hidden');
  if (b.dataset.act === 'backup') backup();
  else if (b.dataset.act === 'restore') $('#backupInput').click();
  else if (b.dataset.act === 'reset') {
    if (await ask('Alle Töne, Einstellungen und den Verlauf auf diesem Gerät löschen? Ohne Sicherung ist das weg.', 'Alles löschen', true)) {
      stopAll(0.05);
      for (const p of state.pads) dropPlayer(p.id);
      for (const k of await DB.keys()) if (String(k).startsWith('file:')) await DB.del(k);
      await DB.del('history');
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
      state = { pads: [], master: 100 };
      await DB.set('state', state);
      if (bc) bc.postMessage('changed');
      closeEditor();
      applyMaster();
      render();
    }
  }
});

// Sicherung: eine Datei mit allen Einstellungen und Tönen
const blobToDataUrl = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
async function backup() {
  toast('Sicherung wird erstellt …', 60000);
  const files = {};
  for (const p of state.pads) { const b = await DB.get('file:' + fid(p)); if (b) files[fid(p)] = await blobToDataUrl(b); }
  const blob = new Blob([JSON.stringify({ app: 'ton', v: 1, state, files })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Ton Sicherung ${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Sicherung gespeichert (Downloads).');
}
$('#backupInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'ton' || !d.state || !Array.isArray(d.state.pads)) throw new Error('keine Ton-Sicherung');
    if (!(await ask(`Sicherung mit ${d.state.pads.length} Tönen öffnen? Der jetzige Stand wird ersetzt.`, 'Öffnen'))) return;
    await snapshot('Vor dem Öffnen einer Sicherung');
    stopAll(0.05);
    for (const p of state.pads) dropPlayer(p.id);
    for (const [id, url] of Object.entries(d.files || {})) await DB.set('file:' + id, await (await fetch(url)).blob());
    await DB.set('state', d.state);
    await load();
    await cleanFiles();
    if (bc) bc.postMessage('changed');
    closeEditor();
    applyMaster();
    hideHome();
    toast('Sicherung geöffnet.');
  } catch (err) {
    console.error(err);
    toast('Das ist keine gültige Ton-Sicherung.');
  }
});

// ---------- Startbildschirm ----------
let home = false;
function showHome() {
  home = true;
  if (editId) closeEditor();
  document.body.classList.add('home');
  $('#home').classList.remove('hidden');
  $('#grid').classList.add('hidden');
  const n = state.pads.length;
  $('#resume').classList.toggle('hidden', !n);
  $('#resumeMeta').textContent = `${n === 1 ? '1 Ton' : n + ' Töne'} · nur auf diesem Gerät`;
  const add = $('#homeAdd');
  add.textContent = n ? 'Töne hinzufügen' : 'MP3s auswählen';
  add.classList.toggle('primary', !n);
  renderHistory();
}
function hideHome() {
  if (!state.pads.length) return showHome();
  home = false;
  document.body.classList.remove('home');
  $('#home').classList.add('hidden');
  $('#hist').classList.add('hidden');
  render();
}
$('#btnHome').addEventListener('click', (e) => { e.currentTarget.blur(); showHome(); });
$('#home').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  if (b.dataset.act === 'resume') hideHome();
  else if (b.dataset.act === 'restore') $('#backupInput').click();
  else if (b.dataset.act === 'hist') restoreSnapshot(Number(b.dataset.i));
});

// ---------- Verlauf: frühere Stände auf diesem Gerät ----------
// Wie bei der Licht-App: beim Öffnen, vor dem Löschen, Ersetzen und Zurückholen, alle 10 Minuten beim Arbeiten.
const HIST_MAX = 40;
let histLast = 0;
function sigOf(pads) {
  const str = JSON.stringify(pads.map(({ peaks, ...p }) => p));
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return h + ':' + str.length;
}
async function snapshot(reason) {
  if (!ready || !state.pads.length) return;
  try {
    const list = (await DB.get('history')) || [];
    const sig = sigOf(state.pads);
    histLast = Date.now();
    if (list[0] && list[0].sig === sig) return; // nichts geändert seit dem letzten Eintrag
    list.unshift({ at: Date.now(), n: state.pads.length, reason, sig, pads: JSON.parse(JSON.stringify(state.pads)) });
    list.length = Math.min(list.length, HIST_MAX);
    await DB.set('history', list);
  } catch (e) { console.error(e); }
}
// Dateien, die weder gerade noch im Verlauf gebraucht werden, endgültig löschen
async function cleanFiles() {
  try {
    const list = (await DB.get('history')) || [];
    const need = new Set([...state.pads, ...list.flatMap((h) => h.pads)].map(fid));
    for (const k of await DB.keys()) {
      const id = String(k).startsWith('file:') ? String(k).slice(5) : null;
      if (id && !need.has(id)) { await DB.del(k); if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); } }
    }
  } catch (e) { console.error(e); }
}
function whenText(ts) {
  const d = new Date(ts);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return 'Heute, ' + time;
  if (d.toDateString() === y.toDateString()) return 'Gestern, ' + time;
  return d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + ', ' + time;
}
const tonN = (n) => (n === 1 ? '1 Ton' : `${n} Töne`);
async function renderHistory() {
  const box = $('#hist');
  const list = (await DB.get('history').catch(() => null)) || [];
  if (!list.length || !home) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const cur = sigOf(state.pads);
  box.innerHTML = `<div class="hist-head">Verlauf</div><div class="hist-list">${list.map((h, i) => {
    const isNow = h.sig === cur;
    return `<div class="hrow">
      <div class="hinfo"><b>${esc(whenText(h.at))}</b><span>${esc(tonN(h.n))} · ${esc(h.reason)}</span></div>
      ${isNow ? '<span class="hnow">aktuell</span>' : `<button class="ghost" data-act="hist" data-i="${i}">Zurückholen</button>`}
    </div>`;
  }).join('')}</div>
  <p class="tip">Frühere Stände dieses Geräts. Zurückholen ersetzt den aktuellen Stand, der vorher selbst im Verlauf landet.</p>`;
}
async function restoreSnapshot(i) {
  const list = (await DB.get('history').catch(() => null)) || [];
  const h = list[i];
  if (!h) return;
  if (!(await ask(`Stand von ${whenText(h.at)} mit ${tonN(h.n)} zurückholen? Der jetzige Stand bleibt im Verlauf.`, 'Zurückholen'))) return;
  await snapshot('Vor dem Zurückholen');
  stopAll(0.05);
  state.pads = JSON.parse(JSON.stringify(h.pads));
  await loadUrls();
  await DB.set('state', state);
  if (bc) bc.postMessage('changed');
  hideHome();
  toast('Stand zurückgeholt.');
}

// ---------- Kleinkram ----------
let toastTimer = 0;
function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
function ask(text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dlg-wrap';
    wrap.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true"><p>${esc(text)}</p><div class="dlg-btns"><button data-r="0">Abbrechen</button><button class="${danger ? 'danger-solid' : 'primary'}" data-r="1">${esc(okLabel)}</button></div></div>`;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      else if (e.key === 'Enter') { e.preventDefault(); done(true); }
    };
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]');
      if (b) done(b.dataset.r === '1');
      else if (e.target === wrap) done(false);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(wrap);
    setTimeout(() => wrap.querySelector('[data-r="1"]').focus(), 0);
  });
}
window.addEventListener('resize', () => { const p = getPad(editId); if (p) drawWave(p); });

// Versionsnummer aus dem Cache-Namen der installierten App (ton-v3 → Version 3)
async function showVersion() {
  try {
    if (!navigator.serviceWorker?.controller) return;
    const v = Math.max(0, ...(await caches.keys()).filter((n) => /^ton-v\d+$/.test(n)).map((n) => Number(n.slice(5))));
    if (v) document.querySelectorAll('.appVersion').forEach((el) => { el.textContent = ` · Version ${v}`; });
  } catch {}
}

(async () => {
  try { await load(); } catch (e) { console.error(e); toast('Speicher ließ sich nicht öffnen.'); }
  applyMaster();
  await snapshot('Geöffnet');
  cleanFiles();
  render();
  showHome();
  showVersion();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
