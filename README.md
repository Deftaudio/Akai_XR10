# Akai XR-10 Custom Sound Bank

A dual-bank wave ROM board for the **Akai XR-10** drum machine, plus the tools to
make your own sound banks for it.

The board replaces the XR-10's two sample ROMs. It carries the original factory
chips **and** a custom bank in two flash chips; an external switch selects which one
the XR-10 plays. The firmware is not modified: every custom sound sits exactly where
the factory sound it replaces used to be.

| Part                                                   | What it is                                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| [`xr10_bank_adapter`](xr10_bank_adapter)               | Schematics for the bank selector PCB                                            |
| [`xr10_editor`](xr10_editor)                           | [Browser editor](https://deftaudio.github.io/Akai_XR10/xr10_editor/index.html): drop in your own sounds, save the two flash images |
| [`tools`](tools)                                       | Python scripts: extract the factory sounds, build banks, synthesize a demo bank |
| [`banks/synthwave_darkwave`](banks/synthwave_darkwave) | A complete 65-sound bank synthesized from scratch, ready to burn                |

## How the XR-10 stores its sounds

|                |                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Sample ROMs    | IC8 and IC9, Fujitsu MB834200A (4 Mbit mask ROM, 256K × 16, same pinout as a 27C400)                                   |
| Format         | 16-bit signed PCM, little-endian, mono, 32 kHz, no headers                                                             |
| Size           | 1 MB in total: IC8 holds the lower 512 KB, IC9 the upper 512 KB                                                        |
| Sound table    | In the firmware EPROM (IC2, 27C256, version 2.2): start address, length and 8-character name for each of the 65 sounds |
| Shared samples | 65 sounds use 57 windows. TOM2 L/M/H, TOM4 L/M/H, TRIANG L/H, AGOG L/H etc. play one sample, tuned apart by the XR-10  |

On the main board the two ROMs share all address and data lines; address line DA18
drives IC8's output enable and its inverse drives IC9's, so exactly one of them
answers at a time.

Because the table lives in the firmware, a custom bank keeps every sound's start and
length. The editor and scripts fit new sounds into those windows (fade, cut or pitch
to fit). Sound lengths range from 22 ms (CLAVE) to 1 s (CRSH 2).

## The bank selector PCB

Schematic: [`xr10_bank_adapter.pdf`](xr10_bank_adapter/xr10_bank_adapter.pdf)

The board plugs into the empty IC8 **and** IC9 sockets of the XR-10 main board through
two 40-pin machined-pin plugs. Using both sockets holds the board firmly without
standoffs, and IC9 pin 12 provides the inverted DA18 signal, so no logic chip is
needed.

- **Factory bank:** the two original MB834200A chips (U1 = from IC8, U2 = from IC9),
  wired exactly as on the main board, so timing is unchanged.
- **Custom bank:** two SST39SF040 5 V flash chips (512K × 8). U3 holds the low bytes
  (PCM0–7), U4 the high bytes (PCM8–15). A18 = DA18, /OE tied low, /WE tied high:
  the XR-10 can never write to them.
- **Bank select:** the chip enables. An external ON-ON toggle on J2 grounds either
  FACT_N (factory) or CUST_N (custom); R1/R2 keep the other bank disabled. Bank
  selection is static, so it adds no delay to sample reads.

Board: 86.3 × 59.6 mm, 2 layers, through-hole only.

### Bill of materials

| Ref    | Qty | Part                                           | Notes                                                                                |
| ------ | --- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| U1, U2 | 2   | MB834200A                                      | The XR-10's own IC8 / IC9, moved onto the board. 40-pin DIP sockets                  |
| U3, U4 | 2   | SST39SF040-70 (PDIP-32)                        | 32-pin DIP sockets, so the chips can be reprogrammed                                 |
| J1, J3 | 2   | 40-pin DIP machined (turned) pin plug, 600 mil | Into the IC8 and IC9 sockets. Round pins only: square header pins damage the sockets |
| J2     | 1   | 1×3 pin header, 2.54 mm                        | To the bank switch                                                                   |
| —      | 1   | ON-ON toggle switch (SPDT, break-before-make)  | Panel mounted, wired to J2                                                           |
| R1, R2 | 2   | 10 kΩ                                          | Bank select pull-ups                                                                 |
| C1–C4  | 4   | 100 nF                                         | Decoupling, one per chip                                                             |
| C5     | 1   | 10 µF electrolytic                             | Bulk                                                                                 |

### J2 wiring

| J2 pin | Signal | Switch                   |
| ------ | ------ | ------------------------ |
| 1      | FACT_N | Throw A: factory bank    |
| 2      | GND    | Common (middle terminal) |
| 3      | CUST_N | Throw B: custom bank     |

With nothing connected to J2 neither bank is enabled; for bench tests, put a jumper
on pins 1–2 (factory) or 2–3 (custom).

### Installation

Step-by-step guide with photos: [`docs/INSTALLATION.md`](docs/INSTALLATION.md). In short:

1. Power the XR-10 off and take IC8 and IC9 out of their sockets (if your main
   board has them soldered in, desolder them and fit 40-pin sockets). Note which
   chip came from which position.
2. Dump both chips first and keep the files (any 27C400-capable programmer works).
3. Fit the chip from IC8 into U1 and the chip from IC9 into U2.
4. Burn the custom bank into U3 and U4 (below), fit them, and plug the board into the
   IC8 and IC9 sockets.
5. Select a bank with the switch. You can change banks while the XR-10 is running.

## Making a custom bank

### Browser editor (no install)

**[Open the XR-10 editor](https://deftaudio.github.io/Akai_XR10/xr10_editor/index.html)** in Chrome, Edge, Firefox or Safari. Your files stay
on your computer; nothing is uploaded.

1. **Open files…** with your factory dumps (IC8 + IC9, any order; they are recognised
   by content). Sounds you don't replace stay factory, bit for bit. To edit an
   earlier custom bank, use **Load U3 · LO…** and **Load U4 · HI…** instead.
2. Drop audio onto a sound, or open a folder of files named `07_KICK_7.wav`, `07.wav`
   or `KICK 7.wav`. Any sample rate, mono or stereo, WAV / AIFF / FLAC and more.
3. Sounds longer than their window are fitted: **fade to fit** (default), **cut**, or
   **pitch to fit** (speeds the sound up; the editor shows how far to tune it back
   down on the XR-10). A / D / End handles shape each sound; click to audition at
   32 kHz.
4. **Save U3 + U4** writes `flash_U3_LO.bin` and `flash_U4_HI.bin`. The editor lists
   what changed (windows replaced, audio trimmed or cut, pitch shifts) and shows
   checksums to compare with your programmer.

See [`xr10_editor/README.md`](xr10_editor/README.md) for details. Its tests run with
`node xr10_editor/test/test_rom.js`.

### Python scripts

Requires Python 3 and NumPy. The scripts read the sound table from your firmware
dump, so put your own files in `ROM/` first:

```
ROM/AKAI XR10 V2.2.BIN     firmware EPROM (IC2)
ROM/Factory_ROM_2.BIN      wave ROM from IC8 (lower half)
ROM/Factory_ROM_1.BIN      wave ROM from IC9 (upper half)
```

Extract the 65 factory sounds as WAV files, plus a CSV of the table:

```bash
python3 tools/extract_xr10_samples.py --out samples
```

Build a bank from a folder of 65 WAVs (any rate; resampled to 32 kHz and fitted to
each window):

```bash
python3 tools/make_xr10_bank.py my_sounds --out bank_out
```

Synthesize the Synthwave / Darkwave demo bank (kicks, gated snares, Simmons toms,
808-style metal, stabs, zaps…), with previews and flash images:

```bash
python3 tools/synth_xr10_bank.py --out banks/synthwave_darkwave
```

## Programming the flash chips

Burn `flash_U3_LO.bin` into U3 and `flash_U4_HI.bin` into U4 with any programmer that
supports the SST39SF040 (TL866II+, T48, …). Both files are 524 288 bytes. Always burn
both from the same build, and compare the byte sum or CRC32 the programmer reports
with the values shown by the editor.

The ready-made demo bank is in `banks/synthwave_darkwave/rom/`:

| File              | Sum (16-bit) | CRC32      |
| ----------------- | ------------ | ---------- |
| `flash_U3_LO.bin` | `0x75FC`     | `14C4E00C` |
| `flash_U4_HI.bin` | `0xC663`     | `E68C61AC` |

## Not included

The XR-10 firmware, the factory wave ROM contents and the service manual are Akai's
copyrighted material and are not part of this repository. Dump the chips of your own
XR-10. The sound table in the editor (addresses, lengths and names) was read from
firmware version 2.2; other versions are untested.

*Akai and XR-10 are trademarks of their respective owners. This project is not
affiliated with or endorsed by Akai.*
