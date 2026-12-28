# Installing the XR-10 Memory Expansion board

This board gives the Akai XR-10 a second bank of 65 sounds and a switch to choose
between the factory bank and yours. The factory sound chips move onto the board, so
nothing is lost.

**Skill needed:** confident soldering and desoldering. The XR-10's two sound ROMs are
soldered in at the factory, and you have to remove them (80 joints) without damage.
Everything else is easy through-hole work. If you have not desoldered a 40-pin chip
before, practise on scrap or have a technician do step 2. 

**Contents**

1. [Open the XR-10 and remove the main board](#1-open-the-xr-10-and-remove-the-main-board)
2. [Replace IC8 and IC9 with sockets](#2-replace-ic8-and-ic9-with-sockets)
3. [Assemble the expansion board](#3-assemble-the-expansion-board)
4. [Fit the bank switch](#4-fit-the-bank-switch)
5. [Test without chips](#5-test-without-chips)
6. [Fit the chips and the board](#6-fit-the-chips-and-the-board)
7. [Connect the switch](#7-connect-the-switch)
8. [Try it, then close it up](#8-try-it-then-close-it-up)
9. [Troubleshooting](#troubleshooting)

## Before you start

- **Unplug the power supply** and leave it unplugged until step 5.
- **Back up your patterns and songs** with a MIDI bulk dump. They live in
  battery-backed memory, and handling the bare main board can erase them.
- **The main board stays partly live.** A lithium battery is soldered to it. Never lay
  the board on metal or anti-static foil, and keep the iron away from the battery. Also it might be worth replacing the battery too. 
- **Use anti-static precautions** when handling the chips. The factory ROMs are no
  longer made.

### Parts

![Kit parts with letters](images/01-parts.jpg)

|     | Qty   | Part                              | Goes to                                                                     |
| --- | ----- | --------------------------------- | --------------------------------------------------------------------------- |
| A   | 1     | Expansion PCB, Rev 1.0            |                                                                             |
| B   | 4     | 40-pin DIP socket, machined pins  | Two on the XR-10 main board (IC8, IC9), two on the expansion board (U1, U2) |
| C   | 2     | 32-pin DIP socket, machined pins  | U3, U4                                                                      |
| D   | 2     | 40-way machined pin strip         | Cut into four 20-pin pieces for plugs J1 and J3                             |
| E   | 2     | SST39SF040 flash chip, programmed | U3 (LO), U4 (HI)                                                            |
| F   | 1     | ON-ON toggle switch, 3 terminals  | Right side panel                                                            |
| G   | 1 set | Switch nuts and washers           |                                                                             |
| H   | 1     | 3-wire cable                      | Switch to J2                                                                |
| J   | 4     | 100 nF capacitor, marked 104      | C1–C4                                                                       |
| K   | 1     | 10 µF electrolytic capacitor      | C5                                                                          |
| –   | 2     | 10 kΩ resistor (not in the photo) | R1, R2                                                                      |

### Tools

Temperature-controlled iron, desoldering station or a good pump and braid, flux, side
cutters, screwdrivers, multimeter, drill with a bit matching the switch bushing,
deburring tool or round file, heat-shrink tubing. Hakko FR-300/FR-301 will do the job great, but you may be fine with the basic pump too. 

## 1. Open the XR-10 and remove the main board

1. Turn the XR-10 upside down on a soft cloth. Remove the ten screws around the edge
   of the bottom case: three at the back, three at the front, two on each side.
2. Hold the halves together, turn the unit the right way up and lift the top slightly.
   Cables still join the two halves.
3. Photograph the cables, then unplug connectors P101 to P106 and put the top aside.
4. Remove the screws holding the main board, including those on the rear panel, and
   lift the board out.

## 2. Replace IC8 and IC9 with sockets

The two sound ROMs are the long 40-pin chips next to the power switch.

![Factory ROMs on the main board](images/02-factory-roms.jpg)

**Label both chips and the board before you desolder anything.** The chips look
identical apart from the marking:

| Position                                   | Marking              | Goes later to |
| ------------------------------------------ | -------------------- | ------------- |
| **IC8**, nearer the side with the heatsink | MB834200A-20 **0D2** | **U1**        |
| **IC9**, nearer the middle                 | MB834200A-20 **0D3** | **U2**        |

These are the joints, seen from the solder side with the rear edge at the bottom:

![Joints of IC8 and IC9 on the solder side](images/03-solder-side.jpg)

1. Add a little flux and fresh solder to each joint, then clear all 80 holes. Keep the
   heat short: the pads lift easily.
2. Check that every leg moves freely in its hole before lifting a chip. If one is
   stuck, reheat that joint. Never lever against a stuck leg.
3. Clean the holes and inspect the pads and thin tracks for damage.
4. Solder a 40-pin socket (B) in each position, with the notch and pin 1 towards the
   **rear panel**. Solder two opposite corners first and check the socket is flat.
5. Check for solder bridges, and measure continuity from each socket pin to its pad.

![Sockets fitted at IC8 and IC9](images/04-main-board-sockets.jpg)

> The sockets in these photos were made from shorter pieces, so some show a second
> notch at the front end. Go by pin 1 at the rear.

If you want a copy of the factory sounds, dump both chips now, before step 6. They
read as a 27C400.

## 3. Assemble the expansion board

**Solder the plugs before the sockets.** One row of each plug ends up inside a socket
frame, where the socket covers part of it.

### Plugs J1 and J3 (underside)

1. Cut the pin strips (D) into four pieces of 20 pins.
2. Use two loose 40-pin sockets as a jig: push the **thin** ends of the pins into them,
   one piece per row. This keeps the rows straight and the right distance apart.
3. Place the board over the thick ends, so the plugs sit on the **underside**. J1 and
   J3 each use the pair of rows offset slightly to the left of the U1 and U2 sockets.
4. Check that all four strips are square and flat, then solder them on the top side.
   Trim the joints so the sockets can sit flat above them.

![Side view: sockets on top, plugs below](images/05-plugs-side-view.jpg)

![Plug joints beside and inside the sockets](images/06-plug-joints.jpg)

### Top side

Fit the remaining parts in this order:

1. **R1, R2** (10 kΩ). Either way round.
2. **U1, U2** (40-pin sockets) and **U3, U4** (32-pin sockets). All notches point to
   the rear, away from the *deftaudio* logo.
3. **C1–C4** (100 nF). Either way round.
4. **J2**. You see a pin header on a photo. We recommend soldering leads directly. With a pin header and dupont pins it gets tight when closing.
   Solder the leads after the power test in step 5, before you fit the board in step 6; the wiring is in step 7.
5. **C5** (10 µF). **This one has polarity:** the longer **+** lead goes in the hole
   nearest the board edge. Bend the leads and lay the capacitor flat, as shown.

![Assembled board](images/07-board-assembled.jpg)

![C5 laid flat](images/08-c5-flat.jpg)

## 4. Fit the bank switch

The switch goes through the **right side panel**, near the rear, in the space between
the power switch and the heatsink of IC17.

![Hole in the right side panel](images/11-switch-hole.jpg)

1. Put the main board back temporarily. Hold the switch (F) inside the panel and find
   a spot where it touches neither the heatsink, the power switch nor the board, and
   where the top case still closes. Mark the centre from outside.
2. **Take the main board out again.** Metal chips can short it.
3. Centre-punch, drill a pilot hole, then open it to the diameter of the switch
   bushing. Deburr both sides and remove every metal chip.
4. Solder the three wires (H) to the switch and cover each joint with heat-shrink. The
   **middle terminal is ground**. Step 7 shows the wiring.
5. Mount the switch with its washers and nuts (G), then refit the main board and its
   screws.

## 5. Test without chips

Do this with all chips out of the expansion board.

1. With the multimeter on continuity, check that J1 pin 21 (+5 V) and pin 11 (ground)
   are **not** shorted. A brief beep while C5 charges is normal.

2. Plug the empty board into the main board, as shown in step 6.

3. Reconnect the front panel cables, making sure nothing touches the bare boards.
   Connect the power supply and switch on. The display should start normally; there is
   no drum sound yet.

4. Measure the supply at the sockets:
   
   | Socket | + probe | – probe | Expected  |
   | ------ | ------- | ------- | --------- |
   | U1, U2 | pin 21  | pin 11  | about 5 V |
   | U3, U4 | pin 32  | pin 16  | about 5 V |

5. Switch off, **unplug the power supply** and remove the expansion board again.

If the display stays blank or a voltage is wrong, switch off at once and look for
solder bridges or a plug seated one pin out.

## 6. Fit the chips and the board

Fit the chips on the bench, not in the XR-10, so you don't press on the main board.
Straighten the legs first. **Every notch points to the rear.**

| Socket | Chip                                 |
| ------ | ------------------------------------ |
| **U1** | Factory ROM from **IC8** (0D2)       |
| **U2** | Factory ROM from **IC9** (0D3)       |
| **U3** | Flash chip labelled **U3** (LO byte) |
| **U4** | Flash chip labelled **U4** (HI byte) |

> A chip fitted backwards can be destroyed as soon as you switch on. Check all four
> notches again.

Hold the board over the sockets with the U3/U4 end over the middle of the main board.
J1 goes into IC8 and J3 into IC9. Look along both ends to make sure no pin is outside
its socket or one position out.

![Plugs lined up with the sockets](images/09-align-plugs.jpg)

Press down evenly over the U1 and U2 sockets until both plugs are fully in. The board
should be level.

![Board fully seated](images/10-seated.jpg)

## 7. Connect the switch

| J2 pin                    | Wire in the photos | Switch terminal   | Selects      |
| ------------------------- | ------------------ | ----------------- | ------------ |
| 1 (nearest the resistors) | White              | Towards the front | Factory bank |
| 2                         | Black              | **Middle**        | Ground       |
| 3                         | Brown              | Towards the rear  | Custom bank  |

![Switch wiring](images/12-switch-wiring.jpg)

Your wire colours may differ; the positions matter. On most toggle switches the lever
points **away** from the terminal it connects, so expect *lever to the rear = factory*.
Check with the multimeter: in the factory position, J2 pins 1 and 2 are connected. In
the custom position, pins 2 and 3 are connected.

Route the cable clear of the heatsink, which gets hot.

## 8. Try it, then close it up

1. Reconnect all front panel cables, P101 to P106.
   
   ![Front panel cables](images/14-reconnect.jpg)

2. Turn the volume down. Select the **factory** bank, switch on and play some sounds.
   Try both a kick and a hi-hat: they come from different ROM chips.

3. Flip the switch to the **custom** bank and play the same sounds.

4. Switch off and unplug. Lower the top case and check that no cable is trapped above the expansion board and that the case closes without force.
   
   ![Expansion board under the top case](images/15-close-up.jpg)

5. Refit the ten screws and mark the two switch positions on the case.

## Troubleshooting

Switch off and unplug before touching anything inside.

| Symptom                                                       | Likely cause                                                                                                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blank display or no start                                     | Short circuit, a chip fitted backwards, or a plug one pin out. Unplug the expansion board; if the XR-10 still doesn't start, check the main board sockets and front panel cables |
| No sound or noise in both banks                               | Broken solder joint or loose cable at J2 or the switch, or ground not on the middle terminal                                                                                                                        |
| Factory fine, custom is loud noise                            | U3 and U4 swapped, or from different builds                                                                                                                                      |
| Custom silent or noisy                                        | Flash chip blank or badly seated                                                                                                                                                 |
| Custom fine, factory wrong                                    | U1 or U2 badly seated, or the two swapped                                                                                                                                        |
| Kicks and toms fine, hi-hats and cymbals wrong (factory bank) | U2 or plug J3. Check J3 pin 12                                                                                                                                                   |
| Hi-hats and cymbals fine, kicks and toms wrong (factory bank) | U1 or plug J1. Check J1 pin 12                                                                                                                                                   |
| Banks reversed                                                | Swap the wires on J2 pins 1 and 3                                                                                                                                                |
| Some sounds distorted or crackling in both banks              | One bad address or data line: a cracked joint, lifted pad or bridge at IC8, IC9, J1 or J3                                                                                        |

## Good to know

- **Going back to stock:** remove the board and put the factory chips straight into the
  main board: 0D2 in IC8, 0D3 in IC9.
- **Changing the custom sounds:** make new images with the
  [XR-10 editor](https://deftaudio.github.io/Akai_XR10/xr10_editor/index.html), then burn `flash_U3_LO.bin` into U3 and
  `flash_U4_HI.bin` into U4. Always replace both.
- **Firmware:** custom banks are built for the sample table of firmware V2.2. Some
  units have an older version, such as V2.1, on the label of IC2. 
