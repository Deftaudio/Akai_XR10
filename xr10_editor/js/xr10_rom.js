// Akai XR-10 wave ROM format and the conversion chain for custom sound banks.
//
// The wave ROM is 512K x 16-bit words (1 MB): 16-bit signed little-endian mono PCM
// played at 32 kHz. The firmware (V2.2) holds a fixed table of where every sound
// starts and how long it is, so the editor never moves a sound: each one is fitted
// into its original window. Several sounds share one window (TOM2 L/M/H, ...); the
// XR-10 pitches them apart itself.
//
// Outputs:
//   IC8 / IC9      lower / upper 512 KB word halves (27C400 / MB834200A sockets)
//   U3 LO / U4 HI  the same image split by byte lane for the two SST39SF040 chips
//                  of the bank adapter (U3 = PCM0-7, U4 = PCM8-15)
(function (root) {
  'use strict';

  const RATE = 32000;
  const IMAGE_WORDS = 0x80000;
  const HALF_WORDS = 0x40000;
  const HALF_BYTES = 0x80000;

  // [sound number, name as shown by the XR-10, start word, length in words]
  // from the sample table of firmware V2.2 (records at 0x39EC, names at 0x406C).
  const SOUNDS = [
    [1, 'KICK   1', 0x00000, 5760], [2, 'KICK   2', 0x01680, 3136], [3, 'KICK   3', 0x022C0, 4000],
    [4, 'KICK   4', 0x033C0, 5752], [5, 'KICK   5', 0x04B00, 1000], [6, 'KICK   6', 0x05180, 4160],
    [7, 'KICK   7', 0x061C0, 2000], [8, 'KICK   8', 0x06B00, 4000], [9, 'KICK   9', 0x07E00, 8064],
    [10, 'KICK  10', 0x09D80, 5568], [11, 'SNR    1', 0x0B340, 5000], [12, 'SNR    2', 0x30000, 8576],
    [13, 'SNR    3', 0x0C840, 6528], [14, 'SNR    4', 0x32180, 10112], [15, 'SNR    5', 0x10000, 16000],
    [16, 'SNR    6', 0x13F00, 9791], [17, 'SNR    7', 0x40000, 2000], [18, 'SNR    8', 0x20000, 8500],
    [19, 'SNR    9', 0x16540, 13888], [20, 'SNR   10', 0x19B80, 7039], [21, 'RIM    1', 0x0EEC0, 1600],
    [22, 'RIM    2', 0x223C0, 12480], [23, 'HAT   CL', 0x769C0, 1792], [24, 'HAT   MD', 0x5C5C0, 9152],
    [25, 'HAT   OP', 0x60000, 15551], [26, 'TOM1   L', 0x27BC0, 20000], [27, 'TOM1   M', 0x36280, 25792],
    [28, 'TOM1   H', 0x36280, 25792], [29, 'TOM2   L', 0x1B700, 10752], [30, 'TOM2   M', 0x1B700, 10752],
    [31, 'TOM2   H', 0x1B700, 10752], [32, 'TOM3   L', 0x2D380, 11072], [33, 'TOM3   M', 0x2D380, 11072],
    [34, 'TOM3   H', 0x34900, 6528], [35, 'TOM4   L', 0x3C740, 12000], [36, 'TOM4   M', 0x3C740, 12000],
    [37, 'TOM4   H', 0x3C740, 12000], [38, 'CRSH   1', 0x48040, 30000], [39, 'CRSH   2', 0x52300, 31999],
    [40, 'RIDE    ', 0x41640, 25000], [41, 'CHOKE   ', 0x5A000, 9664], [42, 'CLAPS   ', 0x25480, 10048],
    [43, 'FINGER  ', 0x0E1C0, 3000], [44, 'CONGA  1', 0x40A80, 3007], [45, 'CONGA  2', 0x63CC0, 1216],
    [46, 'CONGA  3', 0x64180, 1472], [47, 'CONGA  4', 0x5FB80, 1152], [48, 'VISL    ', 0x64740, 28800],
    [49, 'GUIR   1', 0x6B7C0, 9024], [50, 'GUIR   2', 0x6DB00, 2688], [51, 'CABASA  ', 0x76180, 2111],
    [52, 'TAMB    ', 0x770C0, 6208], [53, 'HITS    ', 0x7C140, 12000], [54, 'TRIANG L', 0x78900, 14400],
    [55, 'TRIANG H', 0x78900, 14400], [56, 'COWBL   ', 0x70000, 3264], [57, 'CLAVE   ', 0x70CC0, 704],
    [58, 'WHISL   ', 0x70F80, 5120], [59, 'SKWK   L', 0x1E100, 6000], [60, 'SKWK   H', 0x5E980, 3500],
    [61, 'TIMB   L', 0x72380, 7360], [62, 'TIMB   H', 0x74040, 8512], [63, 'AGOG   L', 0x6E580, 6464],
    [64, 'AGOG   H', 0x6E580, 6464], [65, 'CHOP    ', 0x50000, 8959],
  ];

  const SECTIONS = [
    { title: 'Kicks', from: 1, to: 10 },
    { title: 'Snares', from: 11, to: 20 },
    { title: 'Rims & hats', from: 21, to: 25 },
    { title: 'Toms', from: 26, to: 37 },
    { title: 'Cymbals', from: 38, to: 41 },
    { title: 'Hand percussion', from: 42, to: 52 },
    { title: 'Bells & FX', from: 53, to: 65 },
  ];

  function shortName(name) { return name.replace(/\s+/g, ' ').trim(); }

  // One slot per distinct window, in sound-number order. Sounds sharing a window
  // are listed together: "TOM2 L · M · H".
  const SLOTS = (() => {
    const slots = [], byKey = new Map();
    for (const [no, name, addr, length] of SOUNDS) {
      const key = `${addr}:${length}`;
      let slot = byKey.get(key);
      if (!slot) {
        slot = { id: slots.length, addr, length, sounds: [], names: [], section: SECTIONS.findIndex(s => no >= s.from && no <= s.to) };
        byKey.set(key, slot);
        slots.push(slot);
      }
      slot.sounds.push(no);
      slot.names.push(shortName(name));
    }
    for (const s of slots) {
      const words = s.names.map(n => n.split(' '));
      const head = words[0][0];
      s.label = s.names.length > 1 && words.every(w => w[0] === head && w.length > 1)
        ? `${head} ${words.map(w => w.slice(1).join(' ')).join(' · ')}`
        : s.names.join(' · ');
    }
    return slots;
  })();

  function slotOfSound(no) { return SLOTS.find(s => s.sounds.includes(no)) || null; }

  const DEFAULT_SETTINGS = Object.freeze({
    normalize: true,
    normDb: -1.0,        // peak level after conversion
    silencePct: 0.2,     // leading silence below this level is trimmed (SoX "silence 1 1 0.2%")
    fadeIn: 2,           // minimum fade-in, samples
    fadeOut: 64,         // minimum fade-out when a sound is cut short, samples
    fit: 'fade',         // what to do with sounds longer than their window: 'fade', 'cut' or 'pitch'
    decayCurve: 'exp',   // shape of fades drawn with the D handle and of 'fade' fitting
    dither: 'tpdf',      // 'tpdf', 'rpdf' or 'none'
  });

  // ---------- WAV decoding (PCM / float, any channel count) ----------

  const MAX_SOURCE_FRAMES = 1 << 20;

  function riffChunks(data, littleEndian) {
    const view = new DataView(data), chunks = new Map();
    if (data.byteLength < 12) throw new Error('Incomplete audio header.');
    const end = Math.min(view.getUint32(4, littleEndian) + 8, data.byteLength);
    for (let at = 12; at + 8 <= end;) {
      const id = String.fromCharCode(...new Uint8Array(data, at, 4)), length = view.getUint32(at + 4, littleEndian);
      if (!chunks.has(id)) chunks.set(id, { offset: at + 8, length: Math.min(length, end - at - 8) });
      at += 8 + length + (length & 1);
    }
    return chunks;
  }

  function pcmToMono(data, { channels, bits, offset, length, littleEndian, unsigned8, floating }) {
    const bytes = bits / 8, stride = channels * bytes;
    if (!channels || ![8, 16, 24, 32, 64].includes(bits)) throw new Error('Unsupported sample format.');
    const frames = Math.min(Math.floor(length / stride), MAX_SOURCE_FRAMES);
    const view = new DataView(data, offset, frames * stride), mono = new Float32Array(frames);
    const read = at => {
      if (floating) return bits === 32 ? view.getFloat32(at, littleEndian) : view.getFloat64(at, littleEndian);
      if (bits === 8) return unsigned8 ? (view.getUint8(at) - 128) / 128 : view.getInt8(at) / 128;
      if (bits === 16) return view.getInt16(at, littleEndian) / 32768;
      if (bits === 32) return view.getInt32(at, littleEndian) / 2147483648;
      let v = littleEndian ? view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16)
        : (view.getUint8(at) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at + 2);
      if (v & 0x800000) v |= ~0xffffff;
      return v / 8388608;
    };
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += read(i * stride + c * bytes);
      mono[i] = sum / channels;
    }
    return mono;
  }

  // Returns { data: Float32Array (mono, -1..1), rate } or null if not a PCM/float WAV.
  function decodeWav(data) {
    const head = String.fromCharCode(...new Uint8Array(data, 0, Math.min(12, data.byteLength)));
    if (!head.startsWith('RIFF') || head.slice(8) !== 'WAVE') return null;
    const chunks = riffChunks(data, true), fmt = chunks.get('fmt '), body = chunks.get('data');
    if (!fmt || !body) return null;
    const v = new DataView(data, fmt.offset);
    let format = v.getUint16(0, true);
    if (format === 0xfffe && fmt.length >= 26) format = v.getUint16(24, true);
    if (format !== 1 && format !== 3) return null;
    const channels = v.getUint16(2, true), rate = v.getUint32(4, true), bits = v.getUint16(14, true);
    return { data: pcmToMono(data, { channels, bits, offset: body.offset, length: body.length, littleEndian: true, unsigned8: true, floating: format === 3 }), rate };
  }

  // ---------- conversion ----------

  function rng(seed) {
    let s = (seed >>> 0) || 0x9e3779b9;
    return () => {
      s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  // First sample whose RMS over the last 20 ms exceeds the threshold (SoX "silence").
  function silenceEnd(x, rate, threshold) {
    if (threshold <= 0) return 0;
    const win = Math.max(1, Math.round(rate / 50)), limit = threshold * threshold * win;
    let sum = 0;
    for (let i = 0; i < x.length; i++) {
      sum += x[i] * x[i];
      if (i >= win) sum -= x[i - win] * x[i - win];
      if (sum > limit) return i;
    }
    return x.length;
  }

  function resample(x, outLen) {
    if (outLen === x.length) return Float32Array.from(x);
    return root.resampleSinc(x, outLen, 16);
  }

  // Prepares a source for one window: trims leading silence, converts to 32 kHz
  // (or, in 'pitch' mode, squeezes a too-long sound into the window, which raises
  // its pitch) and normalizes. The result may be longer than the window; finalize
  // then fades or cuts it. Returns { data, semitones, natural } (natural = length
  // at 32 kHz without fitting).
  function prepare(source, sourceRate, windowLength, settings, fit) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const start = Math.min(silenceEnd(source, sourceRate, s.silencePct / 100), source.length);
    const body = source.subarray(start);
    if (!body.length) return { data: new Float32Array(0), semitones: 0, natural: 0 };
    const natural = Math.max(1, Math.round(body.length * RATE / sourceRate));
    let data, semitones = 0;
    if (fit === 'pitch' && natural > windowLength) {
      data = resample(body, windowLength);
      semitones = 12 * Math.log2(natural / windowLength);
    } else {
      // Only the part that can reach the ROM (plus a little for the fade) is converted.
      const keepIn = Math.min(body.length, Math.ceil((windowLength + 64) * sourceRate / RATE));
      data = resample(body.subarray(0, keepIn), Math.max(1, Math.round(keepIn * RATE / sourceRate)));
    }
    if (s.normalize) {
      let peak = 0;
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
      if (peak > 0) {
        const gain = Math.pow(10, s.normDb / 20) / peak;
        for (let i = 0; i < data.length; i++) data[i] *= gain;
      }
    }
    return { data, semitones, natural };
  }

  function fadeInGain(u) { return 1 - (1 - u) * (1 - u); }
  function fadeOutGain(u, curve = 'sox') {
    if (curve === 'linear') return 1 - u;
    if (curve === 'exp') return (Math.exp(-5 * u) - Math.exp(-5)) / (1 - Math.exp(-5));
    return 1 - u * u;
  }

  // Envelope in samples for a sound n samples long: [fadeIn, fadeOutStart, curve].
  // attack / decay are the user's A and D handles (0 = not set). autoDecay is where
  // 'fade' fitting starts the fade when the sound is longer than its window.
  function envelopeFor(n, settings, { raw = false, truncated = false, attack = 0, decay = 0, autoDecay = 0 } = {}) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const fadeIn = Math.min(n, attack > 0 ? attack : raw ? 0 : s.fadeIn);
    const minOut = raw && !truncated ? 0 : Math.min(s.fadeOut, n);
    const d = decay > 0 && decay < n ? decay : autoDecay > 0 && autoDecay < n ? autoDecay : 0;
    const userOut = d ? n - d : 0;
    const fadeOut = Math.min(n - fadeIn, Math.max(userOut, minOut));
    return [fadeIn, n - Math.max(0, fadeOut), userOut > minOut ? s.decayCurve : 'sox'];
  }

  function envelopeGain(i, n, [fadeIn, outStart, curve]) {
    let g = 1;
    if (i < fadeIn) g *= fadeInGain(i / fadeIn);
    if (i >= outStart && n > outStart) g *= fadeOutGain((i - outStart + 1) / (n - outStart), curve);
    return g;
  }

  // Where 'fade' fitting starts the fade-out: half way into the window.
  function autoDecayStart(n) { return Math.round(n * 0.5); }

  // Final 16-bit samples for one window. length = window length (or the user's End).
  // raw = data read from a ROM: kept bit for bit unless an envelope is drawn.
  function finalize(prepared, length, settings, { raw = false, seed = 1, attack = 0, decay = 0, fit = 'fade' } = {}) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const n = Math.min(length, prepared.length);
    const truncated = n < prepared.length;
    const autoDecay = !raw && truncated && fit === 'fade' ? autoDecayStart(n) : 0;
    const out = new Int16Array(n);
    if (raw && !attack && !decay && !truncated) {
      for (let i = 0; i < n; i++) out[i] = Math.round(prepared[i] * 32768);
      return out;
    }
    const env = envelopeFor(n, s, { raw, truncated, attack, decay, autoDecay });
    const rand = rng(seed);
    const dither = raw ? 'none' : s.dither;
    for (let i = 0; i < n; i++) {
      let d = 0;
      if (dither === 'rpdf') d = rand() - 0.5;
      else if (dither === 'tpdf') d = rand() - rand();
      const v = Math.round(prepared[i] * envelopeGain(i, n, env) * 32768 + d);
      out[i] = Math.max(-32768, Math.min(32767, v));
    }
    return out;
  }

  // ---------- image ----------

  // datas: one Int16Array (or null = silence) per slot, in SLOTS order. Every window
  // is rewritten completely (sound, then silence). Words outside the windows come
  // from base (the loaded ROM, so an unchanged bank reproduces it exactly) or are 0.
  function buildImage(datas, base = null) {
    const image = base ? Int16Array.from(base) : new Int16Array(IMAGE_WORDS);
    SLOTS.forEach((slot, i) => {
      const d = datas[i] || new Int16Array(0);
      if (d.length > slot.length) throw new Error(`${slot.label} is longer than its window.`);
      image.fill(0, slot.addr, slot.addr + slot.length);
      image.set(d, slot.addr);
    });
    return image;
  }

  function imageBytes(image) {
    const bytes = new Uint8Array(IMAGE_WORDS * 2), v = new DataView(bytes.buffer);
    for (let i = 0; i < IMAGE_WORDS; i++) v.setInt16(i * 2, image[i], true);
    return bytes;
  }

  // All output files from a 1 MB little-endian image.
  function outputs(bytes) {
    const lo = new Uint8Array(HALF_BYTES), hi = new Uint8Array(HALF_BYTES);
    for (let i = 0; i < HALF_BYTES; i++) { lo[i] = bytes[2 * i]; hi[i] = bytes[2 * i + 1]; }
    return {
      'flash_U3_LO.bin': lo,
      'flash_U4_HI.bin': hi,
      'IC8.BIN': bytes.slice(0, HALF_BYTES),
      'IC9.BIN': bytes.slice(HALF_BYTES),
      'xr10_bank_1MB.bin': bytes,
    };
  }

  function slotData(image, slot) { return image.slice(slot.addr, slot.addr + slot.length); }

  // ---------- reading ROM files ----------

  // Fraction of bytes that look like the high byte of quiet audio (-16..15).
  function msbLike(bytes, phase) {
    let hit = 0, total = 0;
    for (let i = phase; i < bytes.length; i += 2) {
      const b = bytes[i];
      if (b < 16 || b >= 240) hit++;
      total++;
    }
    return hit / total;
  }

  // 'word' (a 16-bit half: IC8/IC9), 'lo' (flash U3) or 'hi' (flash U4).
  function classifyHalf(bytes) {
    const even = msbLike(bytes, 0), odd = msbLike(bytes, 1);
    if (odd > 0.4 && even < 0.3) return 'word';
    if (odd < 0.3 && even < 0.3) return 'lo';
    if (odd > 0.4 && even > 0.4) return 'hi';
    return 'unknown';
  }

  function wordsOf(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Int16Array(bytes.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true);
    return out;
  }

  // How well a 512 KB word image fits the lower or upper half: every sound starts
  // with an attack, so the level right after each start should jump.
  function attackScore(words, base) {
    let score = 0, count = 0;
    for (const slot of SLOTS) {
      const at = slot.addr - base;
      if (at < 64 || at + 64 > words.length) continue;
      let before = 0, after = 0;
      for (let i = 0; i < 64; i++) { before += Math.abs(words[at - 64 + i]); after += Math.abs(words[at + i]); }
      score += Math.log((after + 64) / (before + 64));
      count++;
    }
    return count ? score / count : 0;
  }

  // Interleaves the two flash byte lanes (U3 = low bytes, U4 = high bytes) into words.
  function imageFromLanes(lo, hi) {
    const image = new Int16Array(IMAGE_WORDS);
    for (let i = 0; i < IMAGE_WORDS; i++) image[i] = (hi[i] << 8 | lo[i]) << 16 >> 16;
    return image;
  }

  function halfFromName(name) {
    if (/ic\s*8|factory_rom_2|lower/i.test(name)) return 0;
    if (/ic\s*9|factory_rom_1|upper/i.test(name)) return 1;
    return -1;
  }

  // files: [{ name, bytes }]. Returns { image: Int16Array(1M words), halves: [bool, bool], description }.
  function readImageFiles(files) {
    const image = new Int16Array(IMAGE_WORDS);
    if (files.length === 1 && files[0].bytes.length === IMAGE_WORDS * 2) {
      image.set(wordsOf(files[0].bytes));
      return { image, halves: [true, true], description: `${files[0].name} (1 MB image)` };
    }
    if (!files.length || files.length > 2 || files.some(f => f.bytes.length !== HALF_BYTES)) {
      throw new Error('Expected a 1 MB image, or one or two 512 KB files (IC8/IC9 or flash U3 LO/U4 HI).');
    }
    const kinds = files.map(f => classifyHalf(f.bytes));
    if (kinds.includes('lo') || kinds.includes('hi')) {
      const lo = files[kinds.indexOf('lo')], hi = files[kinds.indexOf('hi')];
      if (files.length !== 2 || !lo || !hi) throw new Error('Flash images come in pairs: load U3 (LO) and U4 (HI) together.');
      image.set(imageFromLanes(lo.bytes, hi.bytes));
      return { image, halves: [true, true], description: `${lo.name} + ${hi.name} (flash U3/U4)` };
    }
    if (kinds.includes('unknown')) throw new Error(`${files[kinds.indexOf('unknown')].name} does not look like XR-10 wave data.`);
    // Word halves: decide lower/upper from the content, names only break ties.
    const words = files.map(f => wordsOf(f.bytes));
    const half = words.map((w, i) => {
      const d = attackScore(w, 0) - attackScore(w, HALF_WORDS);
      if (Math.abs(d) > 0.05) return d > 0 ? 0 : 1;
      return halfFromName(files[i].name);
    });
    if (files.length === 2) {
      if (half[0] === half[1] || half.includes(-1)) {
        const byName = files.map(f => halfFromName(f.name));
        if (byName[0] >= 0 && byName[1] >= 0 && byName[0] !== byName[1]) half.splice(0, 2, ...byName);
        else throw new Error('Cannot tell which file is IC8 (lower) and which is IC9 (upper).');
      }
    } else if (half[0] < 0) throw new Error(`Cannot tell whether ${files[0].name} is IC8 or IC9.`);
    const halves = [false, false];
    words.forEach((w, i) => { image.set(w, half[i] * HALF_WORDS); halves[half[i]] = true; });
    const names = files.map((f, i) => `${f.name} → ${half[i] ? 'IC9' : 'IC8'}`).join(', ');
    return { image, halves, description: names };
  }

  // A slot is in the lower half when it starts there (no window crosses the middle).
  function slotHalf(slot) { return slot.addr >= HALF_WORDS ? 1 : 0; }

  // ---------- checksums, WAV writing ----------

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // Byte sum as shown by EPROM programmers (Willem, TL866, T48).
  function byteSum(bytes) {
    let s = 0;
    for (let i = 0; i < bytes.length; i++) s += bytes[i];
    return s >>> 0;
  }

  function encodeWav(samples, rate, bits) {
    const bytesPer = bits / 8, dataLen = samples.length * bytesPer;
    const buf = new ArrayBuffer(44 + dataLen + (dataLen & 1)), v = new DataView(buf);
    const str = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, buf.byteLength - 8, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * bytesPer, true); v.setUint16(32, bytesPer, true); v.setUint16(34, bits, true);
    str(36, 'data'); v.setUint32(40, dataLen, true);
    for (let i = 0; i < samples.length; i++) {
      if (bits === 16) v.setInt16(44 + i * 2, samples[i], true);
      else v.setFloat32(44 + i * 4, samples[i], true);
    }
    return new Uint8Array(buf);
  }

  // ---------- matching file names to sounds ----------

  function compactName(text) { return String(text).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  const NAME_INDEX = new Map(SOUNDS.map(([no, name]) => [compactName(name), no]));

  // "07_KICK_7.wav", "07.wav", "kick 7.wav", "TOM2_L.aif" -> sound number, else 0.
  function soundNumberFromFile(filename) {
    const base = String(filename).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const m = /^(\d{1,2})(?=\D|$)/.exec(base.trim());
    if (m && +m[1] >= 1 && +m[1] <= SOUNDS.length) return +m[1];
    return NAME_INDEX.get(compactName(base)) || 0;
  }

  root.XR10 = {
    RATE, IMAGE_WORDS, HALF_WORDS, HALF_BYTES, SOUNDS, SECTIONS, SLOTS, DEFAULT_SETTINGS,
    slotOfSound, shortName, decodeWav, riffChunks, pcmToMono, prepare, finalize, envelopeFor, envelopeGain,
    autoDecayStart, buildImage, imageBytes, outputs, slotData, classifyHalf, readImageFiles, imageFromLanes, slotHalf,
    crc32, byteSum, encodeWav, soundNumberFromFile,
  };
  if (typeof module !== 'undefined') module.exports = root.XR10;
})(typeof window !== 'undefined' ? window : globalThis);
