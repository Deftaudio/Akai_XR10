#!/usr/bin/env python3
"""Extract the Akai XR-10 factory sounds from the wave ROM dumps as WAV files.

Inputs (in ROM/):
  AKAI XR10 V2.2.BIN   firmware EPROM (IC2, 27C256): sound names + sample table
  Factory_ROM_2.BIN    wave ROM, LOWER half  (word addresses 0x00000-0x3FFFF)
  Factory_ROM_1.BIN    wave ROM, UPPER half  (word addresses 0x40000-0x7FFFF)

Wave ROM format: 16-bit signed little-endian mono PCM, no headers, 512K words.

Firmware tables (offsets for V2.2):
  0x3928  pointer table, 98 x u16 LE: sounds 0-64 -> ROM records, 65-96 -> RAM
          (user sounds, 0xB730 + 5*n), 97 -> ROM record of RIM 1 (metronome click)
  0x39EC  sample records, 5 bytes each: page (u8), start (u16 LE), length (u16 LE)
          word address = page * 0x10000 + start; a sample never crosses a 64K-word
          page because the 8237 DMA controllers only count 16 bits.
          Length is in words. Some records are one short of the next sample start
          (0x263F, 0x7CFF ...), i.e. written as an 8237 "count - 1"; others are exact,
          so the stored value is used as-is (difference: one sample, inaudible).
  0x406C  sound names, 65 x 8 ASCII characters

Usage: extract_xr10_samples.py [--rate 32000] [--out samples]
"""
import argparse
import os
import struct
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
ROM_DIR = os.path.join(HERE, "..", "ROM")

FW_FILE = "AKAI XR10 V2.2.BIN"
WAVE_LO = "Factory_ROM_2.BIN"      # lower 512 KB of the 1 MB image
WAVE_HI = "Factory_ROM_1.BIN"      # upper 512 KB

PTR_TABLE = 0x3928
N_PRESET = 65
NAME_LEN = 8
PAGE_WORDS = 0x10000


def load():
    fw = open(os.path.join(ROM_DIR, FW_FILE), "rb").read()
    rom = (open(os.path.join(ROM_DIR, WAVE_LO), "rb").read()
           + open(os.path.join(ROM_DIR, WAVE_HI), "rb").read())
    assert len(fw) == 0x8000 and len(rom) == 0x100000
    return fw, rom


def sound_table(fw):
    """[(index, name, record offset, page, start, length in words)] for the presets."""
    names_at = fw.find(b"KICK   1")
    out = []
    for n in range(N_PRESET):
        rec = struct.unpack_from("<H", fw, PTR_TABLE + 2 * n)[0]
        page, start, count = struct.unpack_from("<BHH", fw, rec)
        name = fw[names_at + n * NAME_LEN:names_at + (n + 1) * NAME_LEN].decode("ascii")
        out.append((n, name, rec, page, start, count))
    return out


def write_wav(path, pcm_bytes, rate):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm_bytes)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rate", type=int, default=32000,
                    help="playback rate written to the WAV header (estimate, see notes)")
    ap.add_argument("--out", default=os.path.join(HERE, "..", "samples"))
    args = ap.parse_args()

    fw, rom = load()
    table = sound_table(fw)
    os.makedirs(args.out, exist_ok=True)

    first_use = {}
    rows = []
    for n, name, rec, page, start, length in table:
        addr = page * PAGE_WORDS + start
        pcm = rom[addr * 2:(addr + length) * 2]
        fname = "%02d_%s.wav" % (n + 1, "_".join(name.split()))
        write_wav(os.path.join(args.out, fname), pcm, args.rate)
        shared = first_use.setdefault((addr, length), name.strip())
        rows.append((n + 1, name, rec, page, start, addr, length,
                     length / args.rate * 1000, "" if shared == name.strip() else shared, fname))

    # combined 1 MB image in logical order, handy for editing / building custom banks
    with open(os.path.join(args.out, "xr10_wave_1MB.bin"), "wb") as f:
        f.write(rom)

    with open(os.path.join(args.out, "sound_table.csv"), "w") as f:
        f.write("no,name,fw_record,page,start_word,abs_word,abs_byte,length_words,ms,same_sample_as,file\n")
        for no, name, rec, page, start, addr, length, ms, shared, fname in rows:
            f.write("%d,%s,0x%04X,%d,0x%04X,0x%05X,0x%06X,%d,%.1f,%s,%s\n"
                    % (no, name, rec, page, start, addr, addr * 2, length, ms, shared, fname))

    used = sorted({(r[5], r[5] + r[6]) for r in rows})
    total = sum(e - s for s, e in used)
    print("%d sounds, %d unique samples, %d of %d words used (%.1f%%)"
          % (len(rows), len(used), total, len(rom) // 2, 100.0 * total / (len(rom) // 2)))
    print("wrote", os.path.abspath(args.out))


if __name__ == "__main__":
    main()
