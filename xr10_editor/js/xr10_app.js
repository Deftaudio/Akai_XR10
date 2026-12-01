// XR-10 ROM Tools: builds custom wave ROMs for the Akai XR-10. Each of the 65
// sounds keeps its window from the firmware's sample table; new audio is fitted
// into it. Everything runs locally in the browser.
'use strict';

const AUDIO_EXT = /\.(wav|aif|aiff|aifc|flac|mp3|ogg|m4a)$/i;
const ROM_EXT = /\.(bin|rom)$/i;
const MAX_TUNE = 26;                        // largest downward TUNE on the XR-10 display
const SECTION_HUES = [8, 32, 52, 140, 190, 255, 305];
const SPM = XR10.RATE / 1000;               // samples per ms
const FLASH_FILES = ['flash_U3_LO.bin', 'flash_U4_HI.bin'];

let settings = { ...XR10.DEFAULT_SETTINGS };
const slots = XR10.SLOTS.map(s => ({ ...s, rom: null, sound: null }));
let group = 0;
let actx = null;
let playing = null;
let romLabel = '';
let baseImage = null;                       // the loaded ROM: fills the space between windows
let pendingLanes = { lo: null, hi: null };  // a flash image waiting for its partner
let replaceTarget = null;

function de(id) { return document.getElementById(id); }
function showMessage(text, kind = '') {
  const el = de('app_status');
  el.textContent = text;
  el.className = kind;
}
function toSamples(msValue) { return msValue > 0 ? Math.round(msValue * SPM) : 0; }
function fmt(samples) { const v = samples / SPM; return (v < 100 ? v.toFixed(1) : v.toFixed(0)) + ' ms'; }
function hex(v, digits) { return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(digits, '0'); }
function fileLabel(slot) { return `${String(slot.sounds[0]).padStart(2, '0')}_${slot.names[0].replace(/\s+/g, '_')}`; }
function groupSlots(g = group) { return slots.filter(s => s.section === g); }

// ---------- decoding ----------

async function decodeAudio(data, filename) {
  const wav = XR10.decodeWav(data);
  if (wav) return wav;
  const head = String.fromCharCode(...new Uint8Array(data, 0, Math.min(12, data.byteLength)));
  if (head.startsWith('FORM') && (head.slice(8) === 'AIFF' || head.slice(8) === 'AIFC')) {
    const parsed = new aiff(data), chunks = XR10.riffChunks(data, false), comm = chunks.get('COMM'), body = chunks.get('SSND');
    if (parsed.readyState === parsed.DONE && comm && body) {
      const compression = head.slice(8) === 'AIFF' ? 'NONE' : String.fromCharCode(...new Uint8Array(data, comm.offset + 18, 4));
      if (['NONE', 'twos', 'sowt', 'fl32', 'FL32', 'fl64', 'FL64'].includes(compression)) {
        const skip = new DataView(data).getUint32(body.offset, false);
        return {
          data: XR10.pcmToMono(data, { channels: parsed.numChannels, bits: parsed.sampleSize, offset: body.offset + 8 + skip, length: body.length - 8 - skip, littleEndian: compression === 'sowt', unsigned8: false, floating: /^fl/i.test(compression) }),
          rate: parsed.sampleRate,
        };
      }
    }
  } else if (head.startsWith('fLaC')) {
    const decoded = new flac(data).decoder.decodeStream();
    const n = Math.min(decoded.length, 1 << 20), mono = new Float32Array(n), ch = decoded.channels;
    for (let i = 0; i < n; i++) { let s = 0; for (const c of ch) s += c[i]; mono[i] = s / ch.length; }
    return { data: mono, rate: decoded.sampleRate };
  }
  // Compressed formats: the browser's decoder.
  const ctx = new OfflineAudioContext(1, 1, 48000);
  const decoded = await ctx.decodeAudioData(data.slice(0));
  const n = Math.min(decoded.length, 1 << 20), mono = new Float32Array(n);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += ch[i] / decoded.numberOfChannels;
  }
  if (!n) throw new Error(`${filename}: no audio.`);
  return { data: mono, rate: decoded.sampleRate };
}

// ---------- model ----------

function romSound(raw) { return { kind: 'rom', raw, file: '', fit: '', attackMs: 0, decayMs: 0, maxMs: 0 }; }
function userSound(file, source, sourceRate) { return { kind: 'user', file, source, sourceRate, fit: '', attackMs: 0, decayMs: 0, maxMs: 0 }; }
function fitOf(sound) { return sound.fit || settings.fit; }
function hasEnvelope(sound) { return !!sound && (sound.attackMs > 0 || sound.decayMs > 0 || sound.maxMs > 0); }
function resetEnvelope(sound) { sound.attackMs = sound.decayMs = sound.maxMs = 0; }
function stateOf(slot) { return !slot.sound ? 'empty' : slot.sound.kind === 'rom' ? 'rom' : 'new'; }

// Final samples of one window, memoized on everything that affects them.
function computeSlot(slot) {
  const s = slot.sound;
  if (!s) return { slot, kind: 'empty', prepared: new Float32Array(0), data: new Int16Array(0), semitones: 0, natural: 0, end: slot.length, autoDecay: 0 };
  const fit = fitOf(s);
  const end = s.maxMs > 0 ? Math.max(1, Math.min(slot.length, toSamples(s.maxMs))) : slot.length;
  const key = JSON.stringify([settings, fit, end, s.attackMs, s.decayMs]);
  if (s._item && s._key === key) return s._item;
  let prepared, semitones = 0, natural;
  if (s.kind === 'rom') {
    if (!s._raw) s._raw = Float32Array.from(s.raw, v => v / 32768);
    prepared = s._raw;
    natural = s.raw.length;
  } else {
    const target = fit === 'pitch' ? end : slot.length;
    const pkey = JSON.stringify([settings.normalize, settings.normDb, settings.silencePct, fit, target]);
    if (s._pkey !== pkey) { s._prep = XR10.prepare(s.source, s.sourceRate, target, settings, fit); s._pkey = pkey; }
    ({ data: prepared, semitones, natural } = s._prep);
  }
  const data = prepared.length
    ? XR10.finalize(prepared, end, settings, { raw: s.kind === 'rom', seed: slot.id + 1, attack: toSamples(s.attackMs), decay: toSamples(s.decayMs), fit })
    : new Int16Array(0);
  const autoDecay = s.kind !== 'rom' && fit === 'fade' && prepared.length > end ? XR10.autoDecayStart(data.length) : 0;
  s._item = { slot, kind: s.kind, prepared, data, semitones, natural, end, fit, autoDecay };
  s._key = key;
  return s._item;
}

function buildOutputs() {
  const image = XR10.buildImage(slots.map(s => computeSlot(s).data), baseImage);
  return XR10.outputs(XR10.imageBytes(image));
}

function duration(samples) {
  return samples >= 1000 * SPM ? `${(samples / SPM / 1000).toFixed(2)} s` : `${Math.round(samples / SPM)} ms`;
}

// What the bank changes compared with the loaded ROM (or with silence).
function bankStats() {
  const st = { changed: 0, new: 0, rom: 0, silent: [], faded: [], cut: [], pitched: [], overTune: [], shortened: [], romEdited: [] };
  for (const slot of slots) {
    const item = computeSlot(slot), s = slot.sound, data = item.data, ref = slot.rom;
    let same = true;
    for (let i = 0; i < slot.length && same; i++) same = (ref ? ref[i] : 0) === (i < data.length ? data[i] : 0);
    if (!same) st.changed++;
    if (!s) { st.silent.push(slot.label); continue; }
    if (s.kind === 'rom') { st.rom++; if (hasEnvelope(s)) st.romEdited.push(slot.label); continue; }
    st.new++;
    if (item.semitones > 0.01) {
      st.pitched.push({ label: slot.label, st: item.semitones });
      if (item.semitones > MAX_TUNE) st.overTune.push(slot.label);
    } else if (item.natural > item.end) {
      (item.fit === 'cut' ? st.cut : st.faded).push({ label: slot.label, lost: item.natural - item.end });
    }
    if (s.maxMs > 0) st.shortened.push(slot.label);
  }
  return st;
}

// Report lines: [text, warn?]
function statsLines(st = bankStats()) {
  const lines = [];
  const total = list => list.reduce((n, x) => n + x.lost, 0);
  const longest = list => list.reduce((a, b) => (b.lost > a.lost ? b : a));
  lines.push([`${st.changed} of ${slots.length} windows differ from ${romLabel ? 'the loaded ROM' : 'an empty ROM'} · ${st.new} new sound${st.new === 1 ? '' : 's'} · ${st.rom} kept from the ROM`, false]);
  if (st.faded.length) {
    const l = longest(st.faded);
    lines.push([`${st.faded.length} faded to fit, ${duration(total(st.faded))} trimmed in total (most: ${l.label}, ${duration(l.lost)})`, false]);
  }
  if (st.cut.length) {
    const l = longest(st.cut);
    lines.push([`${st.cut.length} cut, ${duration(total(st.cut))} dropped in total (most: ${l.label}, ${duration(l.lost)})`, true]);
  }
  if (st.pitched.length) {
    const top = st.pitched.reduce((a, b) => (b.st > a.st ? b : a));
    lines.push([`${st.pitched.length} pitched to fit, up to +${top.st.toFixed(1)} st (${top.label}); tune ${st.pitched.length > 1 ? 'them' : 'it'} down on the XR-10`, false]);
  }
  if (st.overTune.length) lines.push([`Beyond the XR-10's tune range: ${st.overTune.join(', ')}`, true]);
  if (st.shortened.length) lines.push([`Ended early with End: ${st.shortened.join(', ')}`, false]);
  if (st.romEdited.length) lines.push([`ROM sounds with a new envelope: ${st.romEdited.join(', ')}`, false]);
  if (st.silent.length) lines.push([`Silent: ${st.silent.join(', ')}`, true]);
  return lines;
}

function counts(list = slots) {
  const c = { new: 0, rom: 0, empty: 0 };
  for (const s of list) c[stateOf(s)]++;
  return c;
}

// ---------- rendering ----------

function render() {
  stopPlayback();
  renderMap();
  renderTabs();
  renderGroup();
  renderOutput();
  const fitName = { fade: 'fade to fit', cut: 'cut', pitch: 'pitch to fit' }[settings.fit];
  de('settings_summary').textContent = `· ${fitName} · ${settings.normalize ? `normalize ${settings.normDb} dBFS` : 'no normalize'} · ${settings.dither === 'none' ? 'no dither' : settings.dither.toUpperCase() + ' dither'}`;
}

function renderMap() {
  const map = de('rom_map');
  map.innerHTML = '';
  for (const slot of slots) {
    const d = document.createElement('div');
    d.className = `blk ${stateOf(slot)}${slot.section === group ? ' cur' : ''}`;
    d.style.left = `${slot.addr / XR10.IMAGE_WORDS * 100}%`;
    d.style.width = `${slot.length / XR10.IMAGE_WORDS * 100}%`;
    d.style.setProperty('--h', SECTION_HUES[slot.section]);
    const st = { new: 'new sound', rom: 'from ROM', empty: 'silent' }[stateOf(slot)];
    d.title = `${slot.label} · ${fmt(slot.length)} at ${hex(slot.addr, 5)} · ${st}`;
    d.onclick = () => { group = slot.section; render(); focusRow(slot); };
    map.appendChild(d);
  }
  const mid = document.createElement('div');
  mid.className = 'mid';
  map.appendChild(mid);
  const c = counts();
  const waiting = pendingLanes.lo ? ' · U3 loaded, waiting for U4' : pendingLanes.hi ? ' · U4 loaded, waiting for U3' : '';
  de('map_summary').textContent = `${c.new} new · ${c.rom} from ROM · ${c.empty} silent` + (romLabel ? ` · ROM: ${romLabel}` : ' · no ROM loaded') + waiting;
}

function renderTabs() {
  const tabs = de('section_tabs');
  tabs.innerHTML = '';
  XR10.SECTIONS.forEach((sec, i) => {
    const list = groupSlots(i), c = counts(list);
    const b = document.createElement('button');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(i === group));
    b.style.setProperty('--h', SECTION_HUES[i]);
    b.innerHTML = '<span></span><small></small>';
    b.firstChild.textContent = sec.title;
    b.lastChild.textContent = `${sec.to - sec.from + 1} sounds · ${c.new ? `${c.new} new` : 'no new'}`;
    b.onclick = () => { group = i; render(); };
    b.ondragover = e => { e.preventDefault(); if (group !== i) { group = i; render(); } };
    tabs.appendChild(b);
  });
}

function renderGroup() {
  const sec = XR10.SECTIONS[group], list = groupSlots(), c = counts(list);
  de('group_heading').textContent = sec.title;
  de('group_summary').textContent = `sounds ${sec.from}–${sec.to} · ${list.length} window${list.length > 1 ? 's' : ''} · ${c.new} new · ${c.rom} from ROM · ${c.empty} silent`;
  const ol = de('sound_list');
  ol.innerHTML = '';
  list.forEach((slot, i) => ol.appendChild(soundRow(slot, i)));
}

function renderOutput() {
  let out;
  try { out = buildOutputs(); } catch (e) { showMessage(e.message, 'error'); return; }
  const table = de('checksums');
  table.innerHTML = '<tr><th>File</th><th>Size</th><th>Sum (16-bit)</th><th>Sum (32-bit)</th><th>CRC32</th></tr>';
  for (const name of FLASH_FILES) {
    const bytes = out[name], sum = XR10.byteSum(bytes);
    const tr = document.createElement('tr');
    for (const v of [name, `${bytes.length / 1024} KB`, hex(sum & 0xffff, 4), hex(sum, 8), hex(XR10.crc32(bytes), 8).slice(2)]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  const ul = de('out_stats');
  ul.innerHTML = '';
  for (const [text, warn] of statsLines()) {
    const li = document.createElement('li');
    li.textContent = text;
    if (warn) li.className = 'warn';
    ul.appendChild(li);
  }
}

function focusRow(slot) {
  const li = de('sound_list').querySelector(`[data-slot="${slot.id}"]`);
  if (li) { li.scrollIntoView({ block: 'center', behavior: 'smooth' }); li.classList.add('playing'); setTimeout(() => li.classList.remove('playing'), 900); }
}

function soundRow(slot, index) {
  const li = document.createElement('li');
  li.className = 'sound';
  li.dataset.slot = slot.id;
  const sound = slot.sound;

  const idx = document.createElement('span');
  idx.className = 'idx';
  idx.style.whiteSpace = 'pre-line';
  idx.textContent = slot.sounds.join('\n');
  idx.title = `Sound number${slot.sounds.length > 1 ? 's' : ''} on the XR-10 · key ${(index + 1) % 10}`;

  const head = document.createElement('div');
  head.className = 'head';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = slot.label;
  const info = document.createElement('div');
  info.className = 'info';
  head.append(label, info);

  // Fit mode, only meaningful for new sounds.
  const fitSel = document.createElement('select');
  fitSel.className = 'fit-mode';
  fitSel.setAttribute('aria-label', `Fit mode, ${slot.label}`);
  const defName = { fade: 'Fade', cut: 'Cut', pitch: 'Pitch' }[settings.fit];
  for (const [v, t] of [['', `Auto (${defName})`], ['fade', 'Fade to fit'], ['cut', 'Cut'], ['pitch', 'Pitch to fit']]) {
    const o = document.createElement('option');
    o.value = v; o.textContent = t;
    fitSel.appendChild(o);
  }
  fitSel.value = sound?.kind === 'user' ? sound.fit : '';
  fitSel.disabled = sound?.kind !== 'user';
  fitSel.title = sound?.kind === 'user' ? 'What to do when the sound is longer than its window' : 'Sounds from the ROM already fit';
  fitSel.onchange = () => { sound.fit = fitSel.value; render(); };

  // Envelope fields, kept in sync with the handles.
  const fields = document.createElement('div');
  fields.className = 'env-fields';
  const field = (text, key, title) => {
    const wrap = document.createElement('label');
    wrap.title = title;
    const input = document.createElement('input');
    input.type = 'number'; input.min = 0; input.step = 0.1; input.placeholder = 'auto';
    input.disabled = !sound;
    input.setAttribute('aria-label', `${title}, ${slot.label}`);
    input.onchange = () => { sound[key] = Math.max(0, Math.round((Number(input.value) || 0) * 10) / 10); render(); };
    wrap.append(text, input);
    fields.appendChild(wrap);
    return input;
  };
  const inputs = {
    attackMs: field('A', 'attackMs', 'Attack (fade-in) length in ms'),
    decayMs: field('D', 'decayMs', 'Decay start in ms (fades out from here to the end)'),
    maxMs: field('End', 'maxMs', 'End in ms (empty = the whole window)'),
  };

  const actions = document.createElement('div');
  actions.className = 'actions';
  const btn = (text, title, fn, show = true, disabled = false) => {
    const b = document.createElement('button');
    b.className = 'icon'; b.textContent = text; b.title = title; b.setAttribute('aria-label', `${title}: ${slot.label}`);
    b.disabled = disabled; b.onclick = fn;
    b.style.visibility = show ? '' : 'hidden';
    return b;
  };
  actions.append(
    btn('▶', 'Play', () => play(slot), true, !sound),
    btn('📂', 'Replace with a file…', () => { replaceTarget = slot; de('replace_file').click(); }),
    btn('↺', 'Reset envelope', () => { resetEnvelope(sound); render(); }, true, !hasEnvelope(sound)),
    btn('⟲', 'Back to the ROM sound', () => { slot.sound = romSound(slot.rom); render(); }, !!slot.rom && sound?.kind !== 'rom'),
    btn('×', 'Make silent', () => { slot.sound = null; render(); }, true, !sound),
  );

  const canvas = document.createElement('canvas');
  canvas.className = 'env';
  canvas.setAttribute('aria-label', `Waveform of ${slot.label} in its ${fmt(slot.length)} window. Drag A, D and End to shape it; click to play; double-click to reset.`);

  const view = { slot, item: computeSlot(slot), canvas, hover: null };
  view.update = () => {
    const it = view.item;
    info.textContent = '';
    const span = (text, cls = '', title = '') => {
      const e = document.createElement('span');
      e.textContent = text;
      if (cls) e.className = cls;
      if (title) e.title = title;
      info.appendChild(e);
      return e;
    };
    if (!sound) span(slot.rom ? 'silent (ROM sound removed)' : 'empty · silent', 'src none');
    else if (sound.kind === 'rom') span('from ROM, kept as-is', 'src rom');
    else span(sound.file, 'src', sound.file);
    span(`${fmt(slot.length)} window`, '', `${slot.length} samples at ${hex(slot.addr, 5)} (IC${XR10.slotHalf(slot) ? 9 : 8})`);
    if (sound?.kind === 'user') {
      if (it.semitones > 0.01) {
        const st = it.semitones;
        span(`pitch +${st.toFixed(1)} st · tune -${Math.round(st)} on the XR-10`, st > MAX_TUNE ? 'warn' : 'fit',
          st > MAX_TUNE ? `More than the XR-10 can tune back down (-${MAX_TUNE}).` : 'Sped up to fit the window.');
      } else if (it.natural > it.end) {
        const over = fmt(it.natural - it.end);
        if (it.fit === 'cut') span(`cut · ${over} longer`, 'warn', 'The end of the sound does not fit and is cut with a short fade.');
        else span(`faded to fit · ${over} longer`, 'fit', 'Fades out over the second half of the window so it ends inside it.');
      } else if (slot.length - it.data.length >= SPM) {
        span(`uses ${fmt(it.data.length)}`, '', 'The rest of the window is silent.');
      }
    }
    if (slot.sounds.length > 1) span(`shared by ${slot.names.join(', ')}`, '', 'One sample for these sounds; the XR-10 tunes them apart.');
    for (const [key, input] of Object.entries(inputs)) {
      if (document.activeElement !== input) input.value = sound?.[key] || '';
    }
    drawWave(view);
  };
  attachEnvelopeEditor(view);
  canvas.view = view;
  waveResizer.observe(canvas);
  view.update();

  li.append(idx, head, fitSel, fields, actions, canvas);

  // Dropping a file on a row replaces that sound.
  li.addEventListener('dragover', e => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault(); e.stopPropagation();
    li.classList.add('drop-target');
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
  li.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation();
    li.classList.remove('drop-target');
    de('group_panel').classList.remove('drag-active');
    const files = [...e.dataTransfer.files];
    importEntries(files.map(file => ({ file, path: file.name })), slot);
  });
  return li;
}

// ---------- envelope editor ----------

const ENV_PAD = 7;
const waveResizer = new ResizeObserver(entries => {
  for (const { target } of entries) if (target.view && target.isConnected) drawWave(target.view);
});

function envelopeOf(item) {
  const s = item.slot.sound, n = item.data.length;
  return XR10.envelopeFor(n, settings, {
    raw: s?.kind === 'rom', truncated: n < item.prepared.length,
    attack: toSamples(s?.attackMs), decay: toSamples(s?.decayMs), autoDecay: item.autoDecay,
  });
}

function handlePositions(item) {
  const n = item.data.length, [fadeIn, outStart] = envelopeOf(item);
  const s = item.slot.sound;
  return { A: fadeIn, D: s?.decayMs > 0 || item.autoDecay ? outStart : n, E: n };
}

function attachEnvelopeEditor(view) {
  const { canvas, slot } = view;
  const span = () => Math.max(view.item.prepared.length, slot.length, 1);
  const toX = (sample, rect) => sample / span() * rect.width;
  const toSample = (clientX, rect) => Math.max(0, Math.min(span(), (clientX - rect.left) / rect.width * span()));
  const toMs = samples => Math.round(samples / SPM * 10) / 10;

  function hit(e) {
    if (!slot.sound) return null;
    const rect = canvas.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
    const pos = handlePositions(view.item);
    let best = null, bestDist = 9;
    for (const key of ['A', 'D', 'E']) {
      const d = Math.abs(toX(pos[key], rect) - x);
      const bias = (key === 'E') === (y > rect.height * 0.55) ? 0 : 4;
      if (d + bias < bestDist) { best = key; bestDist = d + bias; }
    }
    return best;
  }

  function apply(key, e) {
    const sound = slot.sound, rect = canvas.getBoundingClientRect(), at = toSample(e.clientX, rect);
    const { A, D, E } = handlePositions(view.item);
    const near = 3 / rect.width * span();
    if (key === 'A') sound.attackMs = at < near ? 0 : toMs(Math.min(at, D, E));
    else if (key === 'D') sound.decayMs = at >= E - near ? 0 : toMs(Math.max(at, A, 1));
    else sound.maxMs = at >= slot.length - near ? 0 : toMs(Math.max(at, A + 1, SPM));
    view.item = computeSlot(slot);
    view.update();
  }

  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { key: hit(e), x: e.clientX, moved: false };
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) {
      const key = hit(e);
      if (key !== view.hover) { view.hover = key; drawWave(view); }
      canvas.style.cursor = key ? 'ew-resize' : 'pointer';
      return;
    }
    if (Math.abs(e.clientX - drag.x) > 2) drag.moved = true;
    if (drag.key && drag.moved) { stopPlayback(); apply(drag.key, e); }
  });
  canvas.addEventListener('pointerup', () => {
    if (!drag) return;
    const { key, moved } = drag;
    drag = null;
    if (key && moved) render();
    else play(slot);
  });
  canvas.addEventListener('pointercancel', () => { drag = null; render(); });
  canvas.addEventListener('pointerleave', () => { if (!drag && view.hover) { view.hover = null; drawWave(view); } });
  canvas.addEventListener('dblclick', () => { if (slot.sound) { resetEnvelope(slot.sound); render(); } });
}

function drawWave(view) {
  const { canvas, item, slot } = view;
  if (!canvas.isConnected || !canvas.clientWidth) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(canvas.clientWidth * dpr)), ch = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const g = canvas.getContext('2d'), w = cw, h = ch, mid = h / 2, pad = ENV_PAD * dpr;
  const { prepared: prep, data } = item;
  const span = Math.max(prep.length, slot.length, 1), n = data.length;
  const X = sample => sample / span * w;
  g.clearRect(0, 0, w, h);
  g.fillStyle = '#2f2d34';                     // the window this sound has in the ROM
  g.fillRect(0, 0, X(slot.length), h);
  if (!slot.sound) {
    g.fillStyle = '#827e88';
    g.font = `${12 * dpr}px system-ui, sans-serif`;
    g.textBaseline = 'middle';
    g.fillText(slot.rom ? 'Silent · ⟲ brings the ROM sound back · drop a file to replace' : 'Empty window · drop a file here', 10 * dpr, mid);
    return;
  }
  const column = (from, to, color, getter) => {
    g.fillStyle = color;
    for (let x = 0; x < w; x++) {
      const a = Math.floor(x * span / w), b = Math.max(a + 1, Math.floor((x + 1) * span / w));
      if (b <= from || a >= to) continue;
      let lo = 0, hi = 0;
      for (let i = Math.max(a, from); i < Math.min(b, to); i++) { const v = getter(i); if (v < lo) lo = v; if (v > hi) hi = v; }
      g.fillRect(x, mid - hi * mid, 1, Math.max(1, (hi - lo) * mid));
    }
  };
  column(0, Math.min(prep.length, n), '#47434f', i => prep[i]);       // before the envelope
  column(n, prep.length, '#6b5a3e', i => prep[i]);                    // does not fit
  column(0, n, '#b9b0c8', i => data[i] / 32768);                      // what goes into the ROM
  g.fillStyle = '#ffffff1f';
  g.fillRect(0, mid, w, 1);

  const env = envelopeOf(item), top = pad, bottom = h - pad;
  const Y = gain => bottom - gain * (bottom - top);
  g.beginPath();
  g.moveTo(0, Y(0));
  for (let x = 0; x <= Math.ceil(X(n)); x++) {
    const i = Math.min(n - 1, Math.floor(x / w * span));
    g.lineTo(x, Y(XR10.envelopeGain(i, n, env)));
  }
  g.lineTo(X(n), Y(0));
  g.fillStyle = '#7fd1c214';
  g.fill();
  g.strokeStyle = '#7fd1c2';
  g.lineWidth = 1.5 * dpr;
  g.stroke();

  const pos = handlePositions(item), s = slot.sound;
  g.strokeStyle = view.hover === 'E' ? '#ffffff' : '#7fd1c2';
  g.setLineDash([3 * dpr, 3 * dpr]);
  g.beginPath(); g.moveTo(X(pos.E), 0); g.lineTo(X(pos.E), h); g.stroke();
  g.setLineDash([]);
  const knob = (key, x, y, set) => {
    g.beginPath();
    g.arc(Math.min(Math.max(x, pad * 0.8), w - pad * 0.8), y, (view.hover === key ? 6 : 4.5) * dpr, 0, Math.PI * 2);
    g.fillStyle = set ? '#7fd1c2' : '#2b2a30';
    g.fill();
    g.strokeStyle = view.hover === key ? '#ffffff' : '#7fd1c2';
    g.lineWidth = 1.5 * dpr;
    g.stroke();
  };
  knob('A', X(pos.A), top, s.attackMs > 0);
  knob('D', X(pos.D), top, s.decayMs > 0);
  knob('E', X(pos.E), bottom, s.maxMs > 0);
  g.fillStyle = '#9fded3';
  g.font = `${11 * dpr}px system-ui, sans-serif`;
  g.textBaseline = 'top';
  const label = (text, x, y) => g.fillText(text, Math.min(Math.max(x + 7 * dpr, 2), w - 30 * dpr), y);
  label('A', X(pos.A), top + 4 * dpr);
  if (Math.abs(X(pos.D) - X(pos.A)) > 18 * dpr) label(item.autoDecay && !s.decayMs ? 'D auto' : 'D', X(pos.D), top + 4 * dpr);
  g.textBaseline = 'bottom';
  label('End', X(pos.E), bottom - 4 * dpr);
}

// ---------- editing ----------

function clearGroup() {
  const list = groupSlots().filter(s => s.sound?.kind === 'user');
  if (!list.length) { showMessage('No new sounds in this group.'); return; }
  if (!confirm(`Remove the ${list.length} new sound${list.length > 1 ? 's' : ''} from ${XR10.SECTIONS[group].title}? Windows with a ROM sound get it back.`)) return;
  for (const s of list) s.sound = s.rom ? romSound(s.rom) : null;
  render();
}

function applySettingsFromUI() {
  settings = {
    normalize: de('set_normalize').checked,
    normDb: Math.min(0, Number(de('set_norm').value) || 0),
    silencePct: Math.max(0, Number(de('set_silence').value) || 0),
    fadeIn: Math.max(0, Math.round(Number(de('set_fadein').value) || 0)),
    fadeOut: Math.max(0, Math.round(Number(de('set_fadeout').value) || 0)),
    fit: de('set_fit').value,
    decayCurve: de('set_curve').value,
    dither: de('set_dither').value,
  };
  de('set_norm').disabled = !settings.normalize;
  render();
}

function settingsToUI() {
  de('set_normalize').checked = settings.normalize;
  de('set_norm').value = settings.normDb;
  de('set_norm').disabled = !settings.normalize;
  de('set_silence').value = settings.silencePct;
  de('set_fadein').value = settings.fadeIn;
  de('set_fadeout').value = settings.fadeOut;
  de('set_fit').value = settings.fit;
  de('set_curve').value = settings.decayCurve;
  de('set_dither').value = settings.dither;
}

function resetSettings() { settings = { ...XR10.DEFAULT_SETTINGS }; settingsToUI(); render(); }

// ---------- playback ----------

function stopPlayback() {
  if (playing) { try { playing.node.stop(); } catch (_) { /* already stopped */ } playing = null; }
  document.querySelectorAll('.sound.playing').forEach(el => el.classList.remove('playing'));
}

function play(slot) {
  if (!slot?.sound) return;
  stopPlayback();
  const { data } = computeSlot(slot);
  if (!data.length) return;
  actx = actx || new AudioContext();
  const buffer = actx.createBuffer(1, data.length, XR10.RATE);
  const ch = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) ch[i] = data[i] / 32768;
  const node = actx.createBufferSource();
  node.buffer = buffer;
  node.connect(actx.destination);
  node.onended = () => { if (playing?.node === node) stopPlayback(); };
  node.start();
  playing = { node };
  de('sound_list').querySelector(`[data-slot="${slot.id}"]`)?.classList.add('playing');
}

// ---------- import ----------

async function readEntries(entry, path) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    return [{ file, path: path + file.name }];
  }
  const reader = entry.createReader(), out = [];
  for (;;) {
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const child of batch) out.push(...await readEntries(child, `${path}${entry.name}/`));
  }
  return out;
}

async function loadAudio(file) {
  const { data, rate } = await decodeAudio(await file.arrayBuffer(), file.name);
  if (!data.length) throw new Error(`${file.name}: no audio.`);
  return userSound(file.name, data, rate);
}

// Routes files: ROM images, project ZIPs and audio. Audio named after a sound goes
// to that sound; a single file dropped on a row goes to that row; anything else
// fills the free windows of the open group (or of the target row's group).
async function importEntries(entries, target = null) {
  const roms = entries.filter(e => ROM_EXT.test(e.file.name));
  const zips = entries.filter(e => /\.zip$/i.test(e.file.name));
  const audio = entries.filter(e => AUDIO_EXT.test(e.file.name) && !e.file.name.startsWith('._'))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
  try {
    for (const z of zips) await loadZip(z.file);
    if (roms.length) await loadRoms(roms);
    if (!audio.length) {
      if (!zips.length && !roms.length) showMessage('No audio, ROM or ZIP files found.', 'warn');
      return;
    }
    showMessage('Converting…');
    const placed = new Map(), loose = [], notes = [], shared = [];
    if (target && audio.length === 1) placed.set(target, audio[0]);
    else {
      for (const e of audio) {
        const no = XR10.soundNumberFromFile(e.file.name);
        const slot = no ? slots.find(s => s.sounds.includes(no)) : null;
        if (slot && !placed.has(slot)) placed.set(slot, e);
        else if (slot) shared.push([slot, e]);
        else loose.push(e);
      }
      // Sounds sharing a window get one sample. Identical copies (as written by
      // synth_xr10_bank.py) are fine; a different file for the same window is reported.
      const ignored = [];
      for (const [slot, e] of shared) {
        const a = new Uint8Array(await placed.get(slot).file.arrayBuffer()), b = new Uint8Array(await e.file.arrayBuffer());
        if (a.length !== b.length || a.some((v, i) => v !== b[i])) ignored.push(`${e.file.name} (${slot.label} uses ${placed.get(slot).file.name})`);
      }
      if (ignored.length) notes.push(`Shared windows hold one sample, so these were ignored: ${ignored.join(', ')}`);
      const g = target ? target.section : group;
      const free = groupSlots(g).filter(s => s.sound?.kind !== 'user' && !placed.has(s));
      if (target) free.sort((a, b) => (a.id < target.id) - (b.id < target.id) || a.id - b.id);
      loose.forEach((e, i) => { if (free[i]) placed.set(free[i], e); });
      if (loose.length > free.length) notes.push(`${loose.length - free.length} file(s) had no free window in ${XR10.SECTIONS[g].title}`);
    }
    for (const [slot, e] of placed) {
      try { slot.sound = await loadAudio(e.file); }
      catch (err) { notes.push(`${e.file.name}: ${err.message || 'cannot decode'}`); placed.delete(slot); }
    }
    const shown = [...placed.keys()];
    if (shown.length && !shown.some(s => s.section === group)) group = shown[0].section;
    render();
    const msg = `Added ${placed.size} sound${placed.size === 1 ? '' : 's'}.`;
    showMessage(notes.length ? `${msg} ${notes.join(' · ')}` : msg, notes.length ? 'warn' : '');
  } catch (e) {
    render();
    showMessage(e.message, 'error');
  }
}

// IC8 + IC9, flash U3 + U4, a 1 MB image, or one IC8/IC9 half. New sounds are kept;
// the ROM becomes what untouched windows contain.
// A lone flash image waits for its partner.
async function loadRoms(entries) {
  const files = [];
  for (const { file } of entries) files.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const laneOf = f => (f.bytes.length === XR10.HALF_BYTES ? XR10.classifyHalf(f.bytes) : '');
  const lanes = files.filter(f => ['lo', 'hi'].includes(laneOf(f)));
  const rest = files.filter(f => !lanes.includes(f));
  if (rest.length) {
    const result = XR10.readImageFiles(rest);
    applyRomImage(result.image, result.halves);
    romLabel = result.description;
    render();
    showMessage(`Loaded ${result.description}.${keptNote()}`);
  }
  for (const f of lanes) acceptLane(laneOf(f), f);
}

function keptNote() {
  const kept = slots.filter(s => s.sound?.kind === 'user').length;
  return kept ? ` ${kept} new sound${kept > 1 ? 's' : ''} kept.` : '';
}

const LANE_NAME = { lo: 'U3 · LO', hi: 'U4 · HI' };

// Load U3 / Load U4 buttons: the user says which chip the file is for.
async function loadLaneFile(file, lane) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== XR10.HALF_BYTES) throw new Error(`${file.name} is ${bytes.length} bytes; a flash image is ${XR10.HALF_BYTES}.`);
    const kind = XR10.classifyHalf(bytes);
    if (kind === 'word') throw new Error(`${file.name} looks like an IC8/IC9 EPROM image, not a flash image. Use Open files… for factory dumps.`);
    const other = lane === 'lo' ? 'hi' : 'lo';
    acceptLane(lane, { name: file.name, bytes }, kind === other ? ` Note: ${file.name} looks like the ${LANE_NAME[other]} image; check that you picked the right file.` : '');
  } catch (e) { showMessage(e.message, 'error'); }
}

function acceptLane(lane, f, note = '') {
  pendingLanes[lane] = f;
  const { lo, hi } = pendingLanes;
  if (lo && hi) {
    pendingLanes = { lo: null, hi: null };
    applyRomImage(XR10.imageFromLanes(lo.bytes, hi.bytes), [true, true]);
    romLabel = `${lo.name} + ${hi.name}`;
    render();
    showMessage(`Loaded ${romLabel} (flash U3 + U4).${keptNote()}${note}`, note ? 'warn' : '');
  } else {
    render();
    showMessage(`${f.name} loaded as ${LANE_NAME[lane]}. Load ${LANE_NAME[lane === 'lo' ? 'hi' : 'lo']} to complete the bank.${note}`, 'warn');
  }
}

function applyRomImage(image, halves) {
  if (!baseImage) baseImage = new Int16Array(XR10.IMAGE_WORDS);
  halves.forEach((loaded, h) => { if (loaded) baseImage.set(image.subarray(h * XR10.HALF_WORDS, (h + 1) * XR10.HALF_WORDS), h * XR10.HALF_WORDS); });
  for (const slot of slots) {
    if (!halves[XR10.slotHalf(slot)]) continue;
    const d = XR10.slotData(image, slot);
    slot.rom = d.some(v => v !== 0) ? d : null;
    if (!slot.sound || slot.sound.kind === 'rom') slot.sound = slot.rom ? romSound(slot.rom) : null;
  }
}

// ---------- project ZIP ----------

function addOutputs(zip, out) {
  const lines = ['File               Size     Sum16   Sum32       CRC32'];
  for (const name of FLASH_FILES) {
    const bytes = out[name];
    zip.file(`flash/${name}`, bytes);
    const sum = XR10.byteSum(bytes);
    lines.push(`${name.padEnd(18)} ${String(bytes.length).padEnd(8)} ${hex(sum & 0xffff, 4)}  ${hex(sum, 8)}  ${hex(XR10.crc32(bytes), 8).slice(2)}`);
  }
  zip.file('flash/checksums.txt', [...lines, '', ...statsLines().map(([t]) => t)].join('\n') + '\n');
  for (const slot of slots) {
    const { data } = computeSlot(slot);
    if (data.length) zip.file(`processed/${fileLabel(slot)}.wav`, XR10.encodeWav(data, XR10.RATE, 16));
  }
}

async function saveProjectZip() {
  try {
    const zip = new JSZip();
    const project = { app: 'xr10-rom-tools', version: 1, settings, rom: romLabel || null, sounds: [] };
    if (baseImage) zip.file('base/rom_1MB.bin', XR10.imageBytes(baseImage));
    for (const slot of slots) {
      const s = slot.sound, entry = { sound: slot.sounds[0] };
      if (!s) { if (slot.rom) project.sounds.push({ ...entry, kind: 'silent' }); continue; }
      const env = { fit: s.fit, attackMs: s.attackMs, decayMs: s.decayMs, maxMs: s.maxMs };
      if (s.kind === 'rom') { if (hasEnvelope(s)) project.sounds.push({ ...entry, kind: 'rom', ...env }); continue; }
      const file = `sources/${fileLabel(slot)}.wav`;
      zip.file(file, XR10.encodeWav(s.source, s.sourceRate, 32));
      project.sounds.push({ ...entry, kind: 'user', file, original: s.file, ...env });
    }
    addOutputs(zip, buildOutputs());
    zip.file('project.json', JSON.stringify(project, null, 2));
    download(await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), 'XR10_project.zip');
    showMessage('Project saved: sources, settings, loaded ROM, flash images U3/U4 with checksums, and processed WAVs.');
  } catch (e) { showMessage(`Save failed: ${e.message}`, 'error'); }
}

async function loadZip(file) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const manifest = zip.file('project.json');
  if (!manifest) {
    // A zipped folder of WAVs and/or ROM files.
    const entries = [];
    for (const f of Object.values(zip.files)) {
      if (f.dir || f.name.includes('__MACOSX')) continue;
      entries.push({ file: new File([await f.async('blob')], f.name.split('/').pop()), path: f.name });
    }
    await importEntries(entries);
    return;
  }
  const project = JSON.parse(await manifest.async('string'));
  if (project.app !== 'xr10-rom-tools' || !Array.isArray(project.sounds)) throw new Error('Unknown project file.');
  if (slots.some(s => s.sound?.kind === 'user') && !confirm('Replace the current sounds with this project?')) return;
  settings = { ...XR10.DEFAULT_SETTINGS, ...project.settings };
  for (const slot of slots) { slot.rom = null; slot.sound = null; }
  romLabel = '';
  baseImage = null;
  const base = zip.file('base/rom_1MB.bin');
  if (base) {
    const bytes = new Uint8Array(await base.async('arraybuffer'));
    applyRomImage(XR10.readImageFiles([{ name: 'base', bytes }]).image, [true, true]);
    romLabel = project.rom || 'from project';
  }
  for (const ps of project.sounds) {
    const slot = slots.find(s => s.sounds.includes(ps.sound));
    if (!slot) continue;
    if (ps.kind === 'silent') { slot.sound = null; continue; }
    if (ps.kind === 'user') {
      const entry = zip.file(ps.file);
      if (!entry) throw new Error(`Missing ${ps.file} in project.`);
      const { data, rate } = await decodeAudio(await entry.async('arraybuffer'), ps.file);
      slot.sound = userSound(ps.original || ps.file, data, rate);
    }
    if (slot.sound) Object.assign(slot.sound, { fit: ps.fit || '', attackMs: ps.attackMs || 0, decayMs: ps.decayMs || 0, maxMs: ps.maxMs || 0 });
  }
  settingsToUI();
  render();
  showMessage(`Project ${file.name} loaded.`);
}

// ---------- export ----------

function download(data, filename) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Saves one or both flash images and reports what the bank changes.
function saveFlash(names) {
  try {
    const out = buildOutputs();
    const sums = names.map(name => {
      download(out[name], name);
      const sum = XR10.byteSum(out[name]);
      return `${name} (sum ${hex(sum & 0xffff, 4)}, CRC32 ${hex(XR10.crc32(out[name]), 8).slice(2)})`;
    });
    const lines = statsLines(), warn = lines.some(([, w]) => w);
    const partner = names.length === 1 ? ` Burn ${names[0] === FLASH_FILES[0] ? 'U4' : 'U3'} from this same build too.` : '';
    showMessage(`Saved ${sums.join(' and ')}. ${lines.map(([t]) => t).join(' · ')}.${partner}`, warn || partner ? 'warn' : '');
  } catch (e) { showMessage(e.message, 'error'); }
}

// ---------- wiring ----------

function init() {
  settingsToUI();
  for (const id of ['set_fit', 'set_curve', 'set_dither', 'set_normalize', 'set_norm', 'set_silence', 'set_fadein', 'set_fadeout']) {
    de(id).addEventListener('change', applySettingsFromUI);
  }
  const fromInput = (input, target = null) => {
    const entries = [...input.files].map(file => ({ file, path: file.webkitRelativePath || file.name }));
    input.value = '';
    importEntries(entries, target);
  };
  for (const id of ['open_files', 'add_files', 'open_folder']) de(id).addEventListener('change', e => fromInput(e.target));
  for (const [id, lane] of [['open_u3', 'lo'], ['open_u4', 'hi']]) {
    de(id).addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadLaneFile(f, lane); });
  }
  de('replace_file').addEventListener('change', e => { const t = replaceTarget; replaceTarget = null; fromInput(e.target, t); });

  const panel = de('group_panel');
  document.addEventListener('dragover', e => { e.preventDefault(); panel.classList.add('drag-active'); });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) panel.classList.remove('drag-active'); });
  document.addEventListener('drop', async e => {
    panel.classList.remove('drag-active');
    e.preventDefault();
    // Plain files come from dataTransfer.files (works on file:// pages); the entry
    // API is only used to walk dropped folders.
    const files = [...e.dataTransfer.files];
    const items = [...(e.dataTransfer.items || [])].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry?.());
    const entries = [], failed = [];
    for (let i = 0; i < files.length; i++) {
      const entry = items.length === files.length ? items[i] : null;
      if (!entry?.isDirectory) { entries.push({ file: files[i], path: files[i].name }); continue; }
      try { entries.push(...await readEntries(entry, '')); }
      catch (_) { failed.push(entry.name); }
    }
    if (failed.length && !entries.length) {
      showMessage(`This browser cannot read dropped folders on a page opened from disk (${failed.join(', ')}). Use Open folder… instead.`, 'error');
      return;
    }
    await importEntries(entries);
  });

  document.addEventListener('keydown', e => {
    const t = e.target;
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      play(groupSlots()[(Number(e.key) + 9) % 10]);
    } else if (e.key === 'Escape') stopPlayback();
  });
  render();
}

document.addEventListener('DOMContentLoaded', init);
