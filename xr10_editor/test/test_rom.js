// node xr10_editor/test/test_rom.js
// Checks the slot table against the firmware, ROM file detection against the
// factory dumps, and the conversion chain against the synthwave bank built by
// tools/make_xr10_bank.py. Tests whose input files are missing are skipped.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
global.resampleSinc = require('../js/resample_sinc.js').resampleSinc;
const X = require('../js/xr10_rom.js');

const top = path.join(__dirname, '..', '..');
const file = (...p) => path.join(top, ...p);
const read = p => new Uint8Array(fs.readFileSync(p));
const have = p => fs.existsSync(p);
const words = bytes => X.readImageFiles([{ name: 'x.bin', bytes }]).image;

// 1. The embedded table equals the firmware's sample table and names.
if (have(file('ROM', 'AKAI XR10 V2.2.BIN'))) {
  const fw = read(file('ROM', 'AKAI XR10 V2.2.BIN'));
  const u16 = at => fw[at] | (fw[at + 1] << 8);
  const names = Buffer.from(fw).indexOf('KICK   1');
  X.SOUNDS.forEach(([no, name, addr, length], i) => {
    const rec = u16(0x3928 + 2 * i);
    assert.strictEqual(fw[rec] * 0x10000 + u16(rec + 1), addr, `sound ${no} address`);
    assert.strictEqual(u16(rec + 3), length, `sound ${no} length`);
    assert.strictEqual(Buffer.from(fw.subarray(names + i * 8, names + i * 8 + 8)).toString('ascii'), name);
  });
  console.log('ok  slot table matches firmware V2.2 (65 sounds, %d windows)', X.SLOTS.length);
} else console.log('skip firmware table test');

// 2. Windows never overlap and stay inside their half.
{
  const spans = X.SLOTS.map(s => [s.addr, s.addr + s.length]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i][0] >= spans[i - 1][1], 'windows overlap');
  for (const s of X.SLOTS) assert.strictEqual(X.slotHalf(s), Math.floor((s.addr + s.length - 1) / X.HALF_WORDS));
  console.log('ok  windows are disjoint and never cross IC8/IC9');
}

// 3. ROM detection: the factory dumps in any order and under neutral names.
if (have(file('ROM', 'Factory_ROM_1.BIN')) && have(file('samples', 'xr10_wave_1MB.bin'))) {
  const ref = words(read(file('samples', 'xr10_wave_1MB.bin')));
  const f1 = read(file('ROM', 'Factory_ROM_1.BIN')), f2 = read(file('ROM', 'Factory_ROM_2.BIN'));
  for (const set of [
    [{ name: 'Factory_ROM_1.BIN', bytes: f1 }, { name: 'Factory_ROM_2.BIN', bytes: f2 }],
    [{ name: 'a.bin', bytes: f1 }, { name: 'b.bin', bytes: f2 }],
    [{ name: 'b.bin', bytes: f2 }, { name: 'a.bin', bytes: f1 }],
  ]) {
    const r = X.readImageFiles(set);
    assert.deepStrictEqual(r.image, ref, `factory halves misplaced: ${set.map(f => f.name)}`);
  }
  const one = X.readImageFiles([{ name: 'chip.bin', bytes: f2 }]);
  assert.deepStrictEqual(one.halves, [true, false]);
  assert.strictEqual(X.classifyHalf(f1), 'word');
  // Loading the factory ROM and changing nothing reproduces the dumps exactly.
  const raws = X.SLOTS.map(slot => {
    const d = X.slotData(ref, slot);
    return X.finalize(Float32Array.from(d, v => v / 32768), slot.length, {}, { raw: true });
  });
  const out = X.outputs(X.imageBytes(X.buildImage(raws, ref)));
  assert.deepStrictEqual(out['IC8.BIN'], f2);
  assert.deepStrictEqual(out['IC9.BIN'], f1);
  console.log('ok  factory halves placed by content (names ignored when misleading)');
  console.log('ok  unchanged factory bank exports byte-identical to the dumps');
} else console.log('skip factory detection test');

// 4. The synthwave bank: flash LO/HI pair is recognized; converting its WAVs with
//    neutral settings reproduces make_xr10_bank.py's images byte for byte.
const bank = file('banks', 'synthwave_darkwave');
if (have(path.join(bank, 'rom', 'flash_U3_LO.bin'))) {
  const lo = read(path.join(bank, 'rom', 'flash_U3_LO.bin')), hi = read(path.join(bank, 'rom', 'flash_U4_HI.bin'));
  assert.strictEqual(X.classifyHalf(lo), 'lo');
  assert.strictEqual(X.classifyHalf(hi), 'hi');
  const full = read(path.join(bank, 'rom', 'xr10_bank_1MB.bin'));
  const fromFlash = X.readImageFiles([{ name: 'U4.bin', bytes: hi }, { name: 'U3.bin', bytes: lo }]).image;
  assert.deepStrictEqual(fromFlash, words(full));

  const settings = { normalize: false, silencePct: 0, fadeIn: 0, fadeOut: 0, dither: 'none' };
  const datas = X.SLOTS.map(slot => {
    const no = slot.sounds[0];
    const wav = fs.readdirSync(path.join(bank, 'wav')).find(f => X.soundNumberFromFile(f) === no);
    const buf = fs.readFileSync(path.join(bank, 'wav', wav));
    const { data, rate } = X.decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const prep = X.prepare(data, rate, slot.length, settings, 'fade');
    return X.finalize(prep.data, slot.length, settings, { seed: slot.id + 1 });
  });
  const out = X.outputs(X.imageBytes(X.buildImage(datas)));
  assert.deepStrictEqual(out['flash_U3_LO.bin'], lo);
  assert.deepStrictEqual(out['flash_U4_HI.bin'], hi);
  assert.deepStrictEqual(out['IC8.BIN'], read(path.join(bank, 'rom', 'IC8.BIN')));
  assert.deepStrictEqual(out['IC9.BIN'], read(path.join(bank, 'rom', 'IC9.BIN')));
  assert.strictEqual(X.byteSum(lo) & 0xffff, 0x75fc);
  assert.strictEqual(X.crc32(lo), 0x14c4e00c);
  console.log('ok  synthwave bank: U3/U4 recognized; editor output = make_xr10_bank.py output');
} else console.log('skip synthwave bank test');

// 5. Fitting a too-long sound into the 31 ms KICK 5 window.
{
  const slot = X.slotOfSound(5), rate = 44100;
  const src = new Float32Array(rate * 2);
  for (let i = 0; i < src.length; i++) src[i] = 0.5 * Math.sin(2 * Math.PI * 220 * i / rate);
  const s = { dither: 'none' };
  const fade = X.prepare(src, rate, slot.length, s, 'fade');
  const f = X.finalize(fade.data, slot.length, s, { fit: 'fade' });
  assert.strictEqual(f.length, slot.length);
  const peak = a => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(Math.abs(peak(f.subarray(0, 400)) - 32768 * Math.pow(10, -1 / 20)) < 400, 'normalized to -1 dBFS');
  assert.ok(peak(f.subarray(900)) < peak(f.subarray(0, 400)) * 0.1, 'fade-to-fit decays');
  assert.ok(Math.abs(f[slot.length - 1]) < 50, 'ends at silence');

  const cut = X.finalize(X.prepare(src, rate, slot.length, s, 'cut').data, slot.length, s, { fit: 'cut' });
  assert.ok(peak(cut.subarray(800, 900)) > 20000, 'cut keeps full level until the last fade');
  assert.ok(Math.abs(cut[slot.length - 1]) < 50);

  const pitch = X.prepare(src, rate, slot.length, s, 'pitch');
  assert.strictEqual(pitch.data.length, slot.length);
  // 2 s squeezed into 1000 samples at 32 kHz (a few ms of leading silence are trimmed first)
  assert.ok(Math.abs(pitch.semitones - 12 * Math.log2(2 * 32000 / slot.length)) < 0.05);
  console.log('ok  fit modes: fade %s, cut, pitch +%s st', 'to silence', pitch.semitones.toFixed(1));
}

// 6. ROM data is kept bit for bit; an envelope only applies when drawn.
{
  const raw = Int16Array.from([0, 32767, -32768, 1234, -1, 5, 9, -9]);
  const prep = Float32Array.from(raw, v => v / 32768);
  assert.deepStrictEqual(X.finalize(prep, 8, {}, { raw: true }), raw);
  const shaped = X.finalize(prep, 8, {}, { raw: true, decay: 4 });
  assert.strictEqual(shaped[1], 32767);
  assert.ok(Math.abs(shaped[7]) < 9);
  console.log('ok  ROM sounds kept bit-exact');
}

// 7. File names map to sounds.
{
  const cases = { '07_KICK_7.wav': 7, '7.wav': 7, '65_CHOP.wav': 65, 'kick 10.aif': 10, 'TOM2_M.wav': 30, 'hat cl.flac': 23, 'snare.wav': 0, '99_x.wav': 0 };
  for (const [name, no] of Object.entries(cases)) assert.strictEqual(X.soundNumberFromFile(name), no, name);
  console.log('ok  file name matching');
}
console.log('all tests passed');
