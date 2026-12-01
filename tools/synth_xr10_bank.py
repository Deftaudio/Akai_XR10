#!/usr/bin/env python3
"""Synthesize a complete Synthwave / Darkwave sound bank for the Akai XR-10.

All 65 sounds are generated from scratch (no samples) directly at 32 kHz, each one
exactly as long as its slot in the firmware sample table, so make_xr10_bank.py never
has to cut anything. Sounds that share one sample on the XR-10 (TOM2 L/M/H etc.)
get the same waveform; the XR-10 pitches them apart itself.

Output (default banks/synthwave_darkwave/):
  wav/NN_NAME.wav      the 65 one-shots (32 kHz, 16-bit, mono)
  preview_all.wav      every sound in slot order with a short gap
  demo_beat.wav        a short synthwave + darkwave groove built from the kit
  rom/                 IC8.BIN, IC9.BIN, flash_U3_LO.bin, flash_U4_HI.bin, ...
                       (written by make_xr10_bank.py)

Usage: synth_xr10_bank.py [--out DIR] [--seed N]
"""
import argparse
import os
import subprocess
import sys
import wave

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract_xr10_samples import PAGE_WORDS, load, sound_table  # noqa: E402

SR = 32000
HERE = os.path.dirname(os.path.abspath(__file__))
rng = np.random.default_rng(1984)


# ================================================================ DSP building blocks

def tt(n):
    return np.arange(n) / SR


def ms(x):
    return int(round(x * SR / 1000.0))


def expenv(n, tau_ms, delay_ms=0.0):
    """Exponential decay with time constant tau, optionally held flat first."""
    t = np.maximum(tt(n) - delay_ms / 1000.0, 0.0)
    return np.exp(-t / (tau_ms / 1000.0))


def attack(n, att_ms):
    a = np.ones(n)
    k = min(n, max(1, ms(att_ms)))
    a[:k] = np.linspace(0.0, 1.0, k) ** 2
    return a


def gate(n, hold_ms, release_ms):
    """Flat until hold, then a fast raised-cosine close: the 80s gated-reverb shape."""
    g = np.ones(n)
    h, r = ms(hold_ms), max(1, ms(release_ms))
    if h < n:
        k = min(r, n - h)
        g[h:h + k] = 0.5 + 0.5 * np.cos(np.linspace(0, np.pi, k))
        g[h + k:] = 0.0
    return g


def sweep_phase(n, f_start, f_end, tau_ms):
    """Phase of an oscillator gliding exponentially from f_start to f_end."""
    f = f_end + (f_start - f_end) * expenv(n, tau_ms)
    return 2 * np.pi * np.cumsum(f) / SR


def sine(n, f):
    return np.sin(2 * np.pi * f * tt(n))


def square(n, f, phase=0.0):
    return np.sign(np.sin(2 * np.pi * f * tt(n) + phase))


def saw_additive(n, f, fmax=7000.0, phase=0.0):
    """Band-limited sawtooth (additive), no aliasing at 32 kHz."""
    t = tt(n)
    out = np.zeros(n)
    k = 1
    while k * f < fmax:
        out += np.sin(2 * np.pi * k * f * t + k * phase) / k
        k += 1
    return out * (2 / np.pi)


def noise(n):
    return rng.standard_normal(n)


def biquad(kind, f, q=0.707, gain_db=0.0):
    """RBJ cookbook biquad coefficients (b, a)."""
    w = 2 * np.pi * min(f, SR * 0.49) / SR
    cw, sw = np.cos(w), np.sin(w)
    al = sw / (2 * q)
    A = 10 ** (gain_db / 40)
    if kind == "lp":
        b = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]; a = [1 + al, -2 * cw, 1 - al]
    elif kind == "hp":
        b = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]; a = [1 + al, -2 * cw, 1 - al]
    elif kind == "bp":
        b = [al, 0, -al]; a = [1 + al, -2 * cw, 1 - al]
    elif kind == "peak":
        b = [1 + al * A, -2 * cw, 1 - al * A]; a = [1 + al / A, -2 * cw, 1 - al / A]
    else:
        raise ValueError(kind)
    return np.array(b) / a[0], np.array(a) / a[0]


def filt(x, kind, f, q=0.707, gain_db=0.0, order=1):
    """Apply a biquad (cascaded `order` times) via FFT with padding: fast and exact
    as long as the filter's impulse response dies out inside the padding."""
    b, a = biquad(kind, f, q, gain_db)
    n = len(x)
    N = 1 << int(np.ceil(np.log2(n + SR // 4)))
    z = np.exp(-1j * np.pi * np.arange(N // 2 + 1) / (N // 2))
    H = (b[0] + b[1] * z + b[2] * z * z) / (a[0] + a[1] * z + a[2] * z * z)
    return np.fft.irfft(np.fft.rfft(x, N) * H ** order, N)[:n]


def svf_sweep(x, f_curve, q=2.0, mode="lp"):
    """Time-varying state-variable filter (Chamberlin), for filter sweeps."""
    y = np.zeros_like(x)
    low = band = 0.0
    damp = 1.0 / q
    fc = 2 * np.sin(np.pi * np.clip(f_curve, 20, SR / 6) / SR)
    for i in range(len(x)):
        f = fc[i]
        low += f * band
        high = x[i] - low - damp * band
        band += f * high
        y[i] = low if mode == "lp" else band if mode == "bp" else high
    return y


def drive(x, amount):
    """Soft saturation."""
    return np.tanh(amount * x) / np.tanh(amount)


def crush(x, bits=8, hold=1):
    """Bit and sample-rate reduction."""
    if hold > 1:
        x = np.repeat(x[::hold], hold)[:len(x)]
    q = 2 ** (bits - 1)
    return np.round(x * q) / q


def fm(n, fc, ratio, index_env, amp_env, fb=0.0):
    t = tt(n)
    mod = np.sin(2 * np.pi * fc * ratio * t)
    return amp_env * np.sin(2 * np.pi * fc * t + index_env * mod)


def metal(n, base=1.0):
    """TR-808 style cymbal source: six detuned square waves."""
    freqs = np.array([205.3, 304.4, 369.6, 522.7, 540.0, 800.0]) * base
    return sum(square(n, f, rng.uniform(0, 6.28)) for f in freqs) / 6.0


def conv(x, ir):
    n = len(x) + len(ir) - 1
    N = 1 << int(np.ceil(np.log2(n)))
    return np.fft.irfft(np.fft.rfft(x, N) * np.fft.rfft(ir, N), N)[:len(x)]


def reverb(x, decay_ms, damp_hz=6000.0, predelay_ms=8.0, length_ms=None):
    """Plate-like reverb: exponentially decaying filtered noise impulse response."""
    L = ms(length_ms or decay_ms * 5)
    ir = noise(L) * expenv(L, decay_ms)
    ir = filt(ir, "lp", damp_hz)
    ir = filt(ir, "hp", 180.0)
    ir /= np.sqrt(np.sum(ir ** 2)) + 1e-12
    pd = ms(predelay_ms)
    ir = np.concatenate([np.zeros(pd), ir])
    return conv(x, ir)


def mix(*parts):
    n = max(len(p) for p in parts)
    out = np.zeros(n)
    for p in parts:
        out[:len(p)] += p
    return out


# ================================================================ sound designs
# Each design is f(n) -> float array of length n (the slot length in samples).

def kick(n, f0, f1, bend_ms, decay_ms, click=0.5, drv=1.5, sub=0.0, noise_amt=0.0):
    body = np.sin(sweep_phase(n, f0, f1, bend_ms)) * expenv(n, decay_ms)
    clk = filt(noise(n), "hp", 2500) * expenv(n, 1.2) * click
    out = body + clk
    if sub:
        out += sub * np.sin(sweep_phase(n, f1 * 1.5, f1, 30)) * expenv(n, decay_ms * 1.6)
    if noise_amt:
        out += noise_amt * filt(noise(n), "lp", 900) * expenv(n, decay_ms * 0.4)
    return drive(out, drv)


def k01(n):  # synthwave punch: clean 909-style kick
    return kick(n, 190, 52, 28, 70, click=0.6, drv=1.6)


def k02(n):  # tight electro kick
    return kick(n, 240, 70, 14, 30, click=0.8, drv=2.0)


def k03(n):  # darkwave distorted kick
    x = kick(n, 220, 48, 22, 45, click=0.4, drv=1.0, noise_amt=0.3)
    return drive(filt(drive(x * 3.0, 2.5), "lp", 3500), 1.2)


def k04(n):  # 808-flavoured boom (short slot, fast tail)
    return kick(n, 120, 44, 40, 75, click=0.25, drv=1.3, sub=0.4)


def k05(n):  # micro click kick (31 ms slot)
    return kick(n, 420, 110, 4, 4.5, click=1.0, drv=1.6)


def k06(n):  # LinnDrum-style kick: sine thump + soft felt noise
    return kick(n, 140, 60, 18, 45, click=0.3, drv=1.4, noise_amt=0.4)


def k07(n):  # industrial clank kick
    x = kick(n, 300, 80, 8, 16, click=0.9, drv=1.0)
    ring = np.sin(2 * np.pi * 431 * tt(n)) * np.sin(2 * np.pi * 157 * tt(n)) * expenv(n, 9)
    return crush(drive(x + 0.6 * ring, 3.0), bits=7, hold=2)


def k08(n):  # Simmons-style kick: deep bend + bandpassed noise
    body = np.sin(sweep_phase(n, 260, 46, 35)) * expenv(n, 60)
    nz = filt(noise(n), "bp", 900, 1.2) * expenv(n, 8) * 0.5
    return drive(body + nz, 1.5)


def k09(n):  # long saturated boom
    x = kick(n, 160, 41, 45, 130, click=0.4, drv=2.2, sub=0.5)
    return filt(x, "lp", 4000)


def k10(n):  # darkwave kick with a dark room tail
    x = kick(n, 200, 50, 26, 55, click=0.5, drv=1.8)
    wet = reverb(x, 60, damp_hz=2500, predelay_ms=12)
    return x + 0.35 * wet * gate(n, 120, 40)


def snare(n, f1, f2, body_ms, noise_ms, nz_hp=1500, nz_lp=9000, body=0.6, nz=0.8, snap=0.4):
    b = (np.sin(sweep_phase(n, f1 * 1.6, f1, 6)) + 0.6 * np.sin(sweep_phase(n, f2 * 1.4, f2, 6))) \
        * expenv(n, body_ms) * body
    w = filt(filt(noise(n), "hp", nz_hp), "lp", nz_lp) * expenv(n, noise_ms) * nz
    s = filt(noise(n), "hp", 4000) * expenv(n, 2) * snap
    return b + w + s


def gated(x, n, rev_ms, hold_ms, release_ms, wet=0.9, damp=7000):
    w = reverb(x, rev_ms, damp_hz=damp, predelay_ms=6)
    return x + wet * w * gate(n, hold_ms, release_ms)


def s01(n):  # tight synthwave snare
    return drive(snare(n, 185, 330, 25, 45), 1.4)


def s02(n):  # classic gated-reverb snare
    dry = snare(n, 175, 310, 30, 60)
    return gated(dry, n, 300, 200, 45, wet=1.2)


def s03(n):  # LinnDrum-ish crisp snare
    return snare(n, 200, 360, 20, 70, nz_hp=2000, nz_lp=11000, snap=0.6)


def s04(n):  # big gated snare + clap layer
    dry = snare(n, 165, 290, 35, 70) + 0.7 * clap_core(n, spread_ms=9)
    return gated(dry, n, 350, 250, 50, wet=1.1)


def s05(n):  # the huge one: deep gated reverb, half a second
    dry = snare(n, 150, 270, 45, 90, body=0.8)
    return gated(dry, n, 600, 410, 70, wet=1.5, damp=5500)


def s06(n):  # darkwave: bit-crushed, saturated snare
    dry = snare(n, 210, 380, 28, 80, nz_hp=1000, nz_lp=7000)
    x = drive(dry * 2.5, 2.5)
    x = crush(x, bits=6, hold=3)
    return gated(x, n, 200, 220, 60, wet=0.6, damp=4500)


def s07(n):  # short electro snare (62 ms slot)
    return drive(snare(n, 240, 420, 10, 14, nz_hp=2500, snap=0.7), 1.8)


def s08(n):  # Simmons snare: bendy pitched body + bright noise
    body = np.sin(sweep_phase(n, 520, 180, 25)) * expenv(n, 55)
    nz = filt(noise(n), "hp", 1800) * expenv(n, 70) * 0.8
    return drive(body + nz, 1.3)


def s09(n):  # industrial snare with metallic ring-mod tail
    dry = snare(n, 190, 340, 25, 60)
    ring = np.sin(2 * np.pi * 1730 * tt(n)) * np.sin(2 * np.pi * 239 * tt(n)) * expenv(n, 120) * 0.5
    x = drive((dry + ring) * 2.0, 2.0)
    return gated(x, n, 400, 330, 90, wet=0.8, damp=5000)


def s10(n):  # noise snare with dark spring-ish tail
    dry = filt(noise(n), "bp", 2200, 0.8) * expenv(n, 45) + 0.4 * np.sin(sweep_phase(n, 300, 190, 10)) * expenv(n, 20)
    w = reverb(dry, 140, damp_hz=3500, predelay_ms=20)
    return dry + 0.7 * w


def r01(n):  # crisp rim click (also the XR-10 metronome click)
    x = np.sin(2 * np.pi * 1700 * tt(n)) * expenv(n, 4) + 0.6 * np.sin(2 * np.pi * 480 * tt(n)) * expenv(n, 7)
    return x + filt(noise(n), "hp", 3000) * expenv(n, 1.0) * 0.5


def r02(n):  # rim with a long gated plate tail
    dry = r01(n) * 0.9
    return gated(dry, n, 380, 280, 80, wet=1.6, damp=6000)


def hat(n, decay_ms, hp=7000, bright=1.0, nz=0.3):
    m = metal(n)
    x = filt(filt(m, "bp", 9500, 1.2), "hp", hp, order=2)
    x += nz * filt(noise(n), "hp", hp + 1000)
    return x * expenv(n, decay_ms) * bright


def h_cl(n):
    return hat(n, 11) * attack(n, 0.3)


def h_md(n):
    return hat(n, 60, nz=0.4) * attack(n, 0.5)


def h_op(n):
    return hat(n, 150, hp=6500, nz=0.4) * attack(n, 0.5)


def simmons_tom(n, f0, f1, bend_ms, decay_ms, nz=0.35):
    body = np.sin(sweep_phase(n, f0, f1, bend_ms)) * expenv(n, decay_ms)
    hit = filt(noise(n), "bp", f1 * 6, 1.0) * expenv(n, 10) * nz
    return drive(body + hit, 1.4)


def t1l(n):  # Simmons low tom: long downward bend
    return simmons_tom(n, 260, 70, 140, 220)


def t1mh(n):  # Simmons tom (shared M/H): the XR-10 pitches it up
    return simmons_tom(n, 340, 95, 170, 260)


def t2(n):  # Linn-ish tom in gated reverb (shared L/M/H)
    dry = np.sin(sweep_phase(n, 190, 120, 40)) * expenv(n, 90) + 0.25 * filt(noise(n), "lp", 2500) * expenv(n, 15)
    return gated(dry, n, 300, 250, 60, wet=0.9, damp=5000)


def t3(n):  # darkwave distorted tom (shared L/M)
    dry = np.sin(sweep_phase(n, 230, 105, 60)) * expenv(n, 110)
    x = drive(dry * 3.0 + 0.3 * noise(n) * expenv(n, 8), 2.5)
    return filt(x, "lp", 3000) + 0.3 * reverb(x, 160, damp_hz=2500) * gate(n, 260, 60)


def t3h(n):  # tight high tom
    return simmons_tom(n, 420, 210, 40, 55, nz=0.25)


def t4(n):  # electro tom: sine + FM edge (shared L/M/H)
    idx = 2.5 * expenv(n, 25)
    body = fm(n, 150, 1.5, idx, expenv(n, 120)) * 0.6 + np.sin(sweep_phase(n, 240, 150, 30)) * expenv(n, 110)
    return drive(body, 1.6)


def cymbal(n, decay_ms, bp=7500, base=1.0, nz=0.5, attack_ms=0.5):
    m = metal(n, base) + metal(n, base * 1.41) * 0.7
    x = filt(m, "bp", bp, 0.7) + nz * filt(noise(n), "hp", 5000)
    x = filt(x, "hp", 3500, order=2)
    return x * expenv(n, decay_ms) * attack(n, attack_ms)


def c01(n):  # bright synthetic crash
    x = cymbal(n, 260, attack_ms=1.0)
    return x + 0.4 * reverb(x, 400, damp_hz=9000) * expenv(n, 400)


def c02(n):  # dark wide crash
    x = cymbal(n, 300, bp=5500, base=0.8, nz=0.7, attack_ms=3.0)
    x = drive(x * 1.5, 1.5)
    return filt(x, "lp", 9000) + 0.5 * reverb(x, 500, damp_hz=5000) * expenv(n, 450)


def ride(n):
    ping = fm(n, 3150, 1.48, 1.4 * expenv(n, 80), expenv(n, 220)) * 0.6
    bell = sum(np.sin(2 * np.pi * f * tt(n)) for f in (1210, 2310, 3180)) * expenv(n, 300) * 0.15
    wash = cymbal(n, 320, bp=8000, nz=0.3) * 0.5
    return ping + bell + wash


def choke(n):
    x = cymbal(n, 250, attack_ms=1.0)
    return x * gate(n, 220, 60)


def clap_core(n, spread_ms=11):
    """Four quick noise bursts then a decaying tail, through a 1.2 kHz band."""
    env = np.zeros(n)
    for k in range(4):
        d = ms(k * spread_ms / 3)
        e = expenv(n - d, 3.5)
        env[d:] += e
    env += 0.8 * np.concatenate([np.zeros(ms(spread_ms)), expenv(n - ms(spread_ms), 60)])[:n]
    return filt(noise(n), "bp", 1200, 1.1) * env


def claps(n):  # synthwave clap with a lush tail
    dry = clap_core(n)
    return dry + 0.8 * reverb(dry, 220, damp_hz=7000, predelay_ms=10) * gate(n, 250, 60)


def finger(n):  # finger snap
    x = filt(noise(n), "bp", 2600, 2.5) * expenv(n, 9) + 0.5 * np.sin(2 * np.pi * 2100 * tt(n)) * expenv(n, 4)
    return x * attack(n, 0.2)


def conga(n, f0, f1, decay_ms, slap=0.3):
    body = np.sin(sweep_phase(n, f0, f1, 6)) * expenv(n, decay_ms)
    return body + slap * filt(noise(n), "bp", 3000, 1.5) * expenv(n, 1.5)


def cg1(n):  # 808 conga
    return conga(n, 420, 330, 30)


def cg2(n):  # glass tick
    return fm(n, 1900, 2.76, 3.0 * expenv(n, 3), expenv(n, 7))


def cg3(n):  # hollow wood block
    return conga(n, 900, 780, 9, slap=0.6)


def cg4(n):  # metal blip
    return fm(n, 1250, 3.53, 4.0 * expenv(n, 4), expenv(n, 6))


def visl(n):  # vibraslap reimagined: decaying train of metallic rattles
    out = np.zeros(n)
    period = ms(24)
    for k, start in enumerate(range(0, n - ms(10), period)):
        m = n - start
        tick = filt(metal(m, 3.0), "bp", 4200, 3.0) * expenv(m, 6)
        out[start:] += tick * np.exp(-k * period / SR / 0.28)
        period = max(ms(14), int(period * 0.96))
    return out + 0.4 * reverb(out, 250, damp_hz=6000)


def guiro(n, step_ms, scrape_ms):
    out = np.zeros(n)
    last = min(n, ms(scrape_ms))
    for start in range(0, last, ms(step_ms)):
        m = n - start
        out[start:] += filt(noise(m), "bp", 3300, 4.0) * expenv(m, 2.5)
    return out * gate(n, scrape_ms, 20)


def gr1(n):
    return guiro(n, 7, 230)


def gr2(n):
    return guiro(n, 6, 70)


def cabasa(n):
    return filt(noise(n), "hp", 6000, order=2) * expenv(n, 18) * attack(n, 3)


def tamb(n):
    jingle = sum(np.sin(2 * np.pi * f * tt(n) + rng.uniform(0, 6.28))
                 for f in (5320, 6870, 7740, 8910, 10240)) / 5
    shake = filt(noise(n), "hp", 7000) * 0.6
    return (jingle * 0.7 + shake) * expenv(n, 55) * attack(n, 1.5)


def chord_stab(n, notes_hz, decay_ms, cutoff_ms):
    """Detuned saw chord through a closing low-pass: the synthwave stab."""
    x = np.zeros(n)
    for f in notes_hz:
        for d in (-0.012, -0.004, 0.0, 0.006, 0.013):
            x += saw_additive(n, f * (1 + d), fmax=9000, phase=rng.uniform(0, 6.28))
    x /= len(notes_hz) * 5
    fcurve = 400 + 7000 * expenv(n, cutoff_ms)
    return svf_sweep(x, fcurve, q=1.6) * expenv(n, decay_ms) * attack(n, 2)


def hits(n):  # dark A-minor stab (A2 C3 E3 A3)
    x = chord_stab(n, [110.0, 130.81, 164.81, 220.0], 160, 70)
    return x + 0.35 * reverb(x, 300, damp_hz=5000) * expenv(n, 200)


def triangle(n):  # shimmering FM chime (shared L/H)
    x = fm(n, 2637, 1.4, 1.2 * expenv(n, 60), expenv(n, 180)) + 0.5 * fm(n, 3951, 2.1, 0.8 * expenv(n, 40), expenv(n, 120))
    return x + 0.3 * reverb(x, 250, damp_hz=9000)


def cowbell(n):  # TR-808 cowbell recipe
    x = square(n, 540) + square(n, 800)
    x = filt(x, "bp", 2640, 1.0) + 0.5 * filt(x, "bp", 800, 2.0)
    env = 0.6 * expenv(n, 6) + 0.4 * expenv(n, 45)
    return x * env


def clave(n):  # TR-808 clave
    return np.sin(2 * np.pi * 2500 * tt(n)) * expenv(n, 3.2)


def whistle(n):  # synthwave laser "pew"
    ph = sweep_phase(n, 4200, 600, 45)
    return np.sin(ph + 1.5 * np.sin(ph * 0.5)) * expenv(n, 60) * attack(n, 1)


def zap(n, f0, f1, bend_ms, decay_ms, bits=8):
    x = np.sign(np.sin(sweep_phase(n, f0, f1, bend_ms))) * expenv(n, decay_ms)
    return crush(filt(x, "lp", 6000), bits=bits)


def sk_l(n):  # downward square zap
    return zap(n, 1800, 120, 40, 60)


def sk_h(n):  # upward blip
    return zap(n, 300, 2600, 25, 35, bits=6)


def timbale(n, f, decay_ms):
    t = tt(n)
    tone = (np.sin(2 * np.pi * f * t) + 0.5 * np.sin(2 * np.pi * f * 1.59 * t) + 0.3 * np.sin(2 * np.pi * f * 2.14 * t))
    ring = tone * expenv(n, decay_ms)
    hit = filt(noise(n), "bp", 4000, 1.0) * expenv(n, 5) * 0.6
    return drive(ring + hit, 1.4)


def tb_l(n):
    return timbale(n, 330, 70)


def tb_h(n):
    return timbale(n, 520, 65)


def agogo(n):  # FM bell (shared L/H)
    return fm(n, 880, 2.32, 2.2 * expenv(n, 20), expenv(n, 70)) + 0.3 * fm(n, 1320, 1.0, 0.5, expenv(n, 40))


def chop(n):  # darkwave stutter: trance-gated noise with a closing filter
    period = ms(35)
    duty = (np.arange(n) % period) < period * 0.55
    gate_sig = filt(duty.astype(float), "lp", 400)
    src = noise(n) * 0.6 + saw_additive(n, 55, fmax=4000) * 0.6
    x = svf_sweep(src, 300 + 6000 * expenv(n, 90), q=4.0)
    return drive(x * gate_sig * 2.0, 2.0) * expenv(n, 140)


# slot number -> (design, short description, peak level dBFS)
DESIGNS = {
    1: (k01, "punchy synthwave kick", -1), 2: (k02, "tight electro kick", -1),
    3: (k03, "distorted darkwave kick", -1), 4: (k04, "808-flavoured boom", -1),
    5: (k05, "micro click kick", -1), 6: (k06, "Linn-style kick", -1),
    7: (k07, "industrial clank kick", -1), 8: (k08, "Simmons kick", -1),
    9: (k09, "long saturated boom", -1), 10: (k10, "kick with dark room tail", -1),
    11: (s01, "tight synthwave snare", -1), 12: (s02, "gated-reverb snare", -1),
    13: (s03, "crisp Linn-style snare", -1), 14: (s04, "big gated snare + clap", -1),
    15: (s05, "huge 80s gated snare", -1), 16: (s06, "bit-crushed darkwave snare", -1),
    17: (s07, "short electro snare", -1), 18: (s08, "Simmons snare", -1),
    19: (s09, "industrial ring-mod snare", -1), 20: (s10, "noise snare, dark tail", -1),
    21: (r01, "crisp rim (metronome click)", -2), 22: (r02, "rim in gated plate", -2),
    23: (h_cl, "closed hat (808 metal)", -4), 24: (h_md, "medium hat", -4),
    25: (h_op, "open hat", -4),
    26: (t1l, "Simmons low tom", -1), 27: (t1mh, "Simmons tom", -1),
    29: (t2, "gated-reverb tom", -1), 32: (t3, "distorted darkwave tom", -1),
    34: (t3h, "tight high tom", -1), 35: (t4, "FM electro tom", -1),
    38: (c01, "bright synthetic crash", -3), 39: (c02, "dark wide crash", -3),
    40: (ride, "FM ride with bell", -3), 41: (choke, "choked crash", -3),
    42: (claps, "synthwave clap", -1), 43: (finger, "finger snap", -2),
    44: (cg1, "808 conga", -2), 45: (cg2, "glass tick", -3),
    46: (cg3, "hollow wood block", -2), 47: (cg4, "metal blip", -3),
    48: (visl, "metallic rattle", -3), 49: (gr1, "synthetic guiro", -3),
    50: (gr2, "short scrape", -3), 51: (cabasa, "noise shaker", -4),
    52: (tamb, "tambourine", -4), 53: (hits, "dark A-minor stab", -1),
    54: (triangle, "FM chime", -4), 56: (cowbell, "808 cowbell", -2),
    57: (clave, "808 clave", -2), 58: (whistle, "laser pew", -3),
    59: (sk_l, "down zap", -3), 60: (sk_h, "up blip", -3),
    61: (tb_l, "metal timbale low", -2), 62: (tb_h, "metal timbale high", -2),
    63: (agogo, "FM agogo bell", -3), 65: (chop, "darkwave stutter chop", -2),
}


# ================================================================ assembly

TAIL_DB = -45.0      # level a sound must have decayed to before the final fade


def fit_decay(x, n):
    """If the sound is still loud near the end of its slot (long designs, or drive that
    lifts the decay), add an exponential fade over the second half of the slot so it
    dies naturally to TAIL_DB instead of being chopped."""
    win = ms(10)
    end = n - ms(8)
    if end - win < n // 2:                      # very short slots: final fade is enough
        return x
    pk = np.max(np.abs(x)) + 1e-12
    level = 20 * np.log10(np.sqrt(np.mean(x[end - win:end] ** 2)) / pk + 1e-12)
    if level <= TAIL_DB:
        return x
    t0 = int(n * 0.45)
    span = (end - win // 2) - t0
    a = (level - TAIL_DB) / 8.686 / span       # nepers per sample
    k = np.maximum(np.arange(n) - t0, 0)
    return x * np.exp(-a * k)


def finish(x, n, peak_db):
    """Remove DC/rumble, fit the decay to the slot, fade the very end, normalise."""
    x = np.asarray(x[:n], dtype=np.float64)
    if len(x) < n:
        x = np.concatenate([x, np.zeros(n - len(x))])
    x = filt(x, "hp", 25.0)
    x = fit_decay(x, n)
    tail = min(n // 4, ms(8))
    x[n - tail:] *= 0.5 + 0.5 * np.cos(np.linspace(0, np.pi, tail))
    x[:2] *= (0.25, 0.75)                                 # no step at the very first sample
    pk = np.max(np.abs(x)) + 1e-12
    return x * (10 ** (peak_db / 20.0) / pk)


def to_pcm(x):
    return np.clip(np.rint(x * 32767), -32768, 32767).astype("<i2")


def write_wav(path, x):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(to_pcm(x).tobytes())


def demo_beat(sounds, bars=4):
    """Two bars of synthwave (100 BPM) then two bars of darkwave (124 BPM)."""
    def render(bpm, grid, nbars):
        step = 60.0 / bpm / 4
        total = int(step * 16 * nbars * SR) + SR
        out = np.zeros(total)
        for slot, pat, gain in grid:
            snd = sounds[slot] * gain
            for b in range(nbars):
                for i, c in enumerate(pat.replace(" ", "")):
                    if c != ".":
                        p = int((b * 16 + i) * step * SR)
                        v = 1.0 if c == "X" else 0.55
                        out[p:p + len(snd)] += snd[:total - p] * v
        return out[:int(step * 16 * nbars * SR)]

    synthwave = render(100, [
        (1, "X... .... X... ....", 0.9), (15, ".... X... .... X...", 0.8),
        (23, "x.x. x.x. x.x. x.x.", 0.5), (25, ".... ...x .... ...x", 0.4),
        (42, ".... X... .... X...", 0.35), (27, ".... .... .... .xX.", 0.6),
        (53, "X... .... .... ....", 0.35)], bars // 2)
    darkwave = render(124, [
        (3, "X... ..X. X... ....", 0.9), (16, ".... X... .... X...", 0.8),
        (23, "xxXx xxXx xxXx xxXx", 0.45), (19, ".... .... .... ...x", 0.5),
        (32, ".... .... ..x. x...", 0.6), (65, "X... .... .... ....", 0.3),
        (56, "..x. ..x. ..x. ..x.", 0.25)], bars // 2)
    out = np.concatenate([synthwave, darkwave])
    return out / (np.max(np.abs(out)) + 1e-12) * 0.89


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=os.path.join(HERE, "..", "banks", "synthwave_darkwave"))
    ap.add_argument("--seed", type=int, default=1984)
    args = ap.parse_args()
    global rng
    rng = np.random.default_rng(args.seed)

    fw, _ = load()
    table = sound_table(fw)
    wav_dir = os.path.join(args.out, "wav")
    os.makedirs(wav_dir, exist_ok=True)

    made = {}                       # (addr, length) -> rendered waveform
    sounds, lines = {}, []
    for n, name, _rec, page, start, length in table:
        no = n + 1
        key = (page * PAGE_WORDS + start, length)
        if key not in made:
            design, desc, peak = DESIGNS[no]
            made[key] = (finish(design(length), length, peak), desc, no)
        x, desc, owner = made[key]
        sounds[no] = x
        fname = "%02d_%s.wav" % (no, "_".join(name.split()))
        write_wav(os.path.join(wav_dir, fname), x)
        shared = "" if owner == no else "  (same sample as %02d)" % owner
        lines.append("%02d %-8s %6.1f ms  %s%s" % (no, name, length * 1000.0 / SR, desc, shared))

    gap = np.zeros(ms(120))
    write_wav(os.path.join(args.out, "preview_all.wav"),
              np.concatenate([np.concatenate([sounds[k], gap]) for k in sorted(sounds)]))
    write_wav(os.path.join(args.out, "demo_beat.wav"), demo_beat(sounds))
    with open(os.path.join(args.out, "sound_list.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    print("\n".join(lines))

    rom_dir = os.path.join(args.out, "rom")
    subprocess.run([sys.executable, os.path.join(HERE, "make_xr10_bank.py"), wav_dir,
                    "--out", rom_dir], check=True)


if __name__ == "__main__":
    main()
