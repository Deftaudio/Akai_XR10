#!/usr/bin/env python3
"""Build a custom Akai XR-10 wave ROM bank from 65 WAV files.

The source folder holds one WAV per sound, named like the files written by
extract_xr10_samples.py: the leading number (01-65) selects the slot, the rest of
the name is ignored. Sample rate, bit depth, channel count and length are free.

For every sound the script
  1. reads the WAV (PCM 8/16/24/32-bit or float 32/64-bit, any channel count),
  2. mixes it to mono and resamples it to 32 kHz,
  3. trims it to the slot length from the firmware sample table (short fade-out
     when cut) or pads it with silence,
  4. writes it at the slot's address in a 1 MB image (16-bit signed LE words).

Outputs (in --out):
  IC8.BIN, IC9.BIN          lower / upper 512 KB halves, same format as the factory
                            MB834200A dumps (27C400 word images)
  flash_U3_LO.bin,          the same bank split by byte lane for the two SST39SF040
  flash_U4_HI.bin           chips on the adapter (U3 = PCM0-7, U4 = PCM8-15)
  xr10_bank_1MB.bin         the whole bank in address order
  bank_report.csv           what went into every slot

Sounds that share one sample in the firmware table (TOM2 L/M/H, TRIANG L/H ...)
can only hold one waveform: the lowest-numbered file of the group is used.

Usage: make_xr10_bank.py SOURCE_DIR [--out bank_out] [--base IMAGE] [--fade-ms 5]
"""
import argparse
import os
import re
import struct
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract_xr10_samples import PAGE_WORDS, load, sound_table  # noqa: E402

RATE = 32000
IMAGE_WORDS = 0x80000
HALF_BYTES = 0x80000


# ---------------------------------------------------------------- WAV reading

def read_wav(path):
    """Return (mono float64 array in -1..1, sample rate)."""
    data = open(path, "rb").read()
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("not a RIFF/WAVE file")
    fmt = pcm = None
    pos = 12
    while pos + 8 <= len(data):
        cid, size = struct.unpack_from("<4sI", data, pos)
        body = data[pos + 8:pos + 8 + size]
        if cid == b"fmt ":
            fmt = body
        elif cid == b"data":
            pcm = body
        pos += 8 + size + (size & 1)
    if fmt is None or pcm is None:
        raise ValueError("missing fmt or data chunk")
    tag, channels, rate, _, _, bits = struct.unpack_from("<HHIIHH", fmt)
    if tag == 0xFFFE and len(fmt) >= 26:                 # WAVE_FORMAT_EXTENSIBLE
        tag = struct.unpack_from("<H", fmt, 24)[0]
    if tag == 1:                                         # integer PCM
        if bits == 8:
            x = (np.frombuffer(pcm, dtype=np.uint8).astype(np.float64) - 128.0) / 128.0
        elif bits == 16:
            x = np.frombuffer(pcm, dtype="<i2").astype(np.float64) / 32768.0
        elif bits == 24:
            b = np.frombuffer(pcm[:len(pcm) // 3 * 3], dtype=np.uint8).reshape(-1, 3).astype(np.int32)
            v = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
            x = np.where(v >= 1 << 23, v - (1 << 24), v).astype(np.float64) / float(1 << 23)
        elif bits == 32:
            x = np.frombuffer(pcm, dtype="<i4").astype(np.float64) / float(1 << 31)
        else:
            raise ValueError("unsupported PCM bit depth %d" % bits)
    elif tag == 3:                                       # IEEE float
        x = np.frombuffer(pcm, dtype="<f4" if bits == 32 else "<f8").astype(np.float64)
    else:
        raise ValueError("unsupported WAV format tag 0x%04X" % tag)
    x = x[:len(x) // channels * channels].reshape(-1, channels).mean(axis=1)
    return x, rate


# ---------------------------------------------------------------- resampling

def resample(x, src_rate, dst_rate, zero_crossings=32, beta=9.0):
    """Band-limited resampling with a Kaiser-windowed sinc kernel."""
    if src_rate == dst_rate or len(x) == 0:
        return x
    ratio = dst_rate / src_rate
    cutoff = min(1.0, ratio) * 0.98              # relative to the source Nyquist
    half = int(np.ceil(zero_crossings / cutoff)) # kernel half-width in source samples
    n_out = int(round(len(x) * ratio))
    t = np.arange(n_out) / ratio                 # output instants in source samples
    base = np.floor(t).astype(np.int64)
    offs = np.arange(-half + 1, half + 1)
    padded = np.concatenate([np.zeros(half), x, np.zeros(half + 1)])
    out = np.empty(n_out)
    for lo in range(0, n_out, 8192):             # chunked to bound memory
        hi = min(n_out, lo + 8192)
        idx = base[lo:hi, None] + offs[None, :]
        d = t[lo:hi, None] - idx
        win = np.i0(beta * np.sqrt(np.clip(1.0 - (d / half) ** 2, 0.0, 1.0))) / np.i0(beta)
        out[lo:hi] = np.sum(padded[idx + half] * cutoff * np.sinc(cutoff * d) * win, axis=1)
    return out


# ---------------------------------------------------------------- slot fitting

def fit(x, length, fade):
    """Trim (with fade-out) or zero-pad to exactly `length` samples."""
    if len(x) > length:
        x = x[:length].copy()
        n = min(fade, length)
        if n > 1:
            x[-n:] *= np.linspace(1.0, 0.0, n)
        return x, "trimmed"
    if len(x) < length:
        return np.concatenate([x, np.zeros(length - len(x))]), "padded"
    return x, "exact"


def to_int16(x):
    y = np.rint(x * 32768.0)
    clipped = int(np.sum((y > 32767) | (y < -32768)))
    return np.clip(y, -32768, 32767).astype("<i2"), clipped


def find_sources(src_dir):
    """{slot number 1-65: path} from the leading digits of each WAV file name."""
    found = {}
    for name in sorted(os.listdir(src_dir)):
        m = re.match(r"(\d{1,2})\D.*\.wav$|(\d{1,2})\.wav$", name, re.IGNORECASE)
        if not m:
            continue
        no = int(m.group(1) or m.group(2))
        if 1 <= no <= 65:
            if no in found:
                raise SystemExit("two files for sound %d: %s and %s"
                                 % (no, os.path.basename(found[no]), name))
            found[no] = os.path.join(src_dir, name)
    return found


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("source", help="folder with the 65 WAV files (01_... to 65_...)")
    ap.add_argument("--out", default="bank_out", help="output folder (default: bank_out)")
    ap.add_argument("--base", help="1 MB image to start from instead of silence; "
                                   "sounds without a WAV keep its content")
    ap.add_argument("--fade-ms", type=float, default=5.0,
                    help="fade-out applied when a sound is cut to its slot (default 5 ms)")
    args = ap.parse_args()

    fw, _ = load()
    table = sound_table(fw)
    sources = find_sources(args.source)

    if args.base:
        image = np.frombuffer(open(args.base, "rb").read(), dtype="<i2").copy()
        if len(image) != IMAGE_WORDS:
            raise SystemExit("--base must be a 1 MB image")
    else:
        image = np.zeros(IMAGE_WORDS, dtype="<i2")
        missing = [n + 1 for n, *_ in table if n + 1 not in sources]
        if missing:
            raise SystemExit("missing WAV files for sounds: %s\n(use --base IMAGE to keep "
                             "existing content for them)" % ", ".join(map(str, missing)))

    fade = int(round(args.fade_ms * RATE / 1000.0))
    owner = {}                       # (addr, length) -> (sound no, name, int16 data)
    rows, warnings = [], []
    for n, name, _rec, page, start, length in table:
        no, addr, label = n + 1, page * PAGE_WORDS + start, name.strip()
        key = (addr, length)
        path = sources.get(no)
        if path is None:
            rows.append((no, name, addr, length, "", "", "", "kept from base", ""))
            continue
        try:
            x, rate = read_wav(path)
        except ValueError as e:
            raise SystemExit("%s: %s" % (os.path.basename(path), e))
        src_len = len(x)
        y, action = fit(resample(x, rate, RATE), length, fade)
        pcm, clipped = to_int16(y)
        note = ""
        if clipped:
            note = "%d samples clipped" % clipped
            warnings.append("%02d %s: %s" % (no, label, note))
        if key in owner:
            first_no, first_name, first_pcm = owner[key]
            action = "shares sample with %02d %s" % (first_no, first_name)
            if not np.array_equal(pcm, first_pcm):
                note = "file differs from %02d - NOT used" % first_no
                warnings.append("%02d %s: shares its sample with %02d %s on the XR-10; "
                                "this file differs and is ignored"
                                % (no, label, first_no, first_name))
        else:
            owner[key] = (no, label, pcm)
            image[addr:addr + length] = pcm
        rows.append((no, name, addr, length, os.path.basename(path), rate, src_len, action, note))

    os.makedirs(args.out, exist_ok=True)
    raw = image.tobytes()
    outputs = {
        "IC8.BIN": raw[:HALF_BYTES],            # lower half, words 0x00000-0x3FFFF
        "IC9.BIN": raw[HALF_BYTES:],            # upper half, words 0x40000-0x7FFFF
        "flash_U3_LO.bin": raw[0::2],           # low bytes  -> PCM0-7
        "flash_U4_HI.bin": raw[1::2],           # high bytes -> PCM8-15
        "xr10_bank_1MB.bin": raw,
    }
    for fname, blob in outputs.items():
        with open(os.path.join(args.out, fname), "wb") as f:
            f.write(blob)

    with open(os.path.join(args.out, "bank_report.csv"), "w") as f:
        f.write("no,name,abs_word,slot_words,slot_ms,source,src_rate,src_frames,action,note\n")
        for no, name, addr, length, src, rate, frames, action, note in rows:
            f.write("%d,%s,0x%05X,%d,%.1f,%s,%s,%s,%s,%s\n"
                    % (no, name, addr, length, length * 1000.0 / RATE, src, rate, frames, action, note))

    counts = {}
    for r in rows:
        k = r[7].split(" with")[0]
        counts[k] = counts.get(k, 0) + 1
    resampled = sum(1 for r in rows if r[5] not in ("", RATE))
    print("%d sounds -> %d sample slots, %d resampled to %d Hz"
          % (len(rows), len(owner), resampled, RATE))
    print("  " + ", ".join("%s: %d" % kv for kv in sorted(counts.items())))
    for wmsg in warnings:
        print("  WARNING " + wmsg)
    print("wrote %s: %s" % (os.path.abspath(args.out), ", ".join(outputs)))


if __name__ == "__main__":
    main()
