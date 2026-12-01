# XR-10 ROM Tools

Browser editor for custom Akai XR-10 wave ROMs. Runs locally in Chrome, Edge,
Firefox or Safari; no install, no server.

The XR-10 firmware (V2.2) has a fixed table of where each of its 65 sounds starts
in the wave ROM and how long it may be. The editor keeps that table, so a bank works
with the stock firmware: every new sound is fitted into its original window
(57 windows; TOM2 L/M/H and a few others share one sample, which the XR-10 tunes
apart).

## Run

Open `index.html` (double-click, or drag it into the browser). Chrome cannot read
folders *dropped* on a page opened from disk; use **Open folder…** for those. To
host it, any static server works, e.g. `python3 -m http.server 8765` from the
project folder, then open `/xr10_editor/`.

## Typical session

1. Load what the windows hold before your changes: the factory dumps through
   **Open files…** (IC8 + IC9 in any order, or a 1 MB image; halves are recognised
   by their content, not their names), or a previous custom bank with
   **Load U3 · LO…** and **Load U4 · HI…** (one at a time; the bank appears once
   both are in). Untouched sounds then stay as loaded, bit for bit.
2. Drop audio on sound rows, or open a folder of WAVs named `07_KICK_7.wav`,
   `07.wav` or `KICK 7.wav` (for example `banks/synthwave_darkwave/wav`).
3. Long sounds are fitted: **fade to fit** (default), **cut**, or **pitch to fit**
   (speeds the sound up; the row shows how far to tune it back down on the XR-10).
   A / D / End handles shape each sound.
4. **Save U3 + U4** writes the two SST39SF040 images for the bank adapter (the
   factory IC8/IC9 chips are never changed). The saved message and the list under
   the checksums say how many windows differ from the loaded ROM and how much
   audio was faded, cut or pitched to fit. Compare the checksums with the
   programmer. **Save project ZIP** keeps sources, settings, the loaded ROM and
   the two flash images.

Space between the windows keeps the loaded ROM's content, so a bank loaded and
saved without changes is byte-identical to what was loaded.

## Files

- `js/xr10_rom.js`: slot table, conversion (trim, resample, normalize, fit,
  envelope, dither), image building, ROM file detection, checksums. No DOM, so it
  is testable in Node.
- `js/xr10_app.js`: user interface, import/export, project ZIP.
- `js/aiff.js`, `flac.js`, `resample_sinc.js`, `jszip.min.js`: shared with the
  DDD ROM Tools.
- `test/test_rom.js`: `node xr10_editor/test/test_rom.js` checks the table
  against the firmware, ROM detection and round trip against the factory dumps,
  and that converting the synthwave bank's WAVs reproduces the images written by
  `tools/make_xr10_bank.py`.
