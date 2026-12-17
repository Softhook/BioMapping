# Replacing the Cardputer's EXT socket so our board plugs straight in

Today a short cable joins our board to the Cardputer ADV. Its wires are
soldered onto the legs of the EXT socket, inside the case. Those joints are
the hardest part of building a Bio Mapping Cardputer. This plan takes the EXT
socket off, puts an upright pin header on its pads, and lets our board slot
onto the pins.

**Status:** an idea, not built. The sizes come from photos, our case drawing
and the makers' datasheets. Nothing has been measured or tried on a real
Cardputer. [The trial](#first-step-a-trial-on-one-cardputer) comes first.

## The short version

- **It looks possible.** The EXT socket is soldered to flat pads, not through
  holes, and a standard pin header should sit on the same pads.
- **The cable goes.** So does its socket on our board (J1), the hardest part
  to solder there.
- **The pins go through our board** into a socket on its outer face, because
  there isn't enough height between the two boards for a normal pair.
- **The risk is in taking the EXT socket off.** A torn pad can't easily be
  repaired.
- **Our board needs a new version.** The rev G boards can't use this, but the
  trial makes their wires easier to solder too.

## Why the wires are hard to solder now

The EXT socket's legs come down in two rows (photos:
[from above](../hardware/case/IMG_20261123_145254345_HDR.jpg),
[closer](../hardware/case/IMG_20261123_145307462_HDR.jpg)):

```
hidden row:  G3   G4   G6   G40  G14  G39  G5
easy row:    5VI  GND  5VO  G8   G9   G13  G15
```

Two of our wires go on G3 and G5, behind the front legs. G3 is right behind
5VI, which carries 5 V whenever USB is plugged in. A blob of solder joining
those two could damage the Cardputer.

## What we know about the pads

| Fact | Value | Where it comes from |
|---|---|---|
| How the socket is fixed | Surface-mounted: flat pads, no holes | M5Stack's circuit diagram names the part `HDR-SMD_14P-P2.54` |
| Pads | 2 rows of 7, 2.54 mm apart | The same name, and the photos |
| Distance between the rows | About 4.3 mm, centre to centre | Photo |
| Length of a pad | About 1.9 mm | Photo |
| Glue | A clear blob at the ends of the socket | Photo |
| Gap between the Cardputer's board and ours | 6.5 mm | Case drawing |

A standard 2.54 mm surface-mount header has longer pads in the same place.
KiCad's pads for one reach from about 1 to 4 mm either side of the middle.
The Cardputer's reach from about 1.2 to 3.1 mm. So the header's feet should
land on them.

## The design

### Pins through our board

A normal header and socket stand 7.5 mm tall when pushed together (3.81 mm for
the header, 3.66 mm for the socket). The gap is 6.5 mm, so they don't fit
between the boards.

Instead, the socket sits on our board's outer face and the pins reach it
through holes in our board:

```
Cardputer's board   ═══════════════════
                     header, 3.8 mm tall   ┐
                     pins                  ┘ 6.5 mm gap
our board           ═══ holes ═════════    1.6 mm
                     socket, 3.7 mm tall
case floor          ───────────────────
```

There is room for the socket there: the GPS beside it is 6.8 mm tall. All the
factory-fitted parts are on that face already, so the factory could fit the
socket too.

| Part | Samtec type | Note |
|---|---|---|
| Header on the Cardputer, 2 × 6 pins | `TSM-106-02-L-DV` | 8.13 mm pins |
| Socket on our board, 2 × 6 | `HLE-106-02-L-DV-BE` | BE means the pins enter from below, through the board |

**Are the pins long enough?** They would reach 3.8 mm past our board's outer
face. The socket needs at least 2.6 mm, which leaves 1.2 mm spare if the real
gap is bigger than the drawing says. Pins of the common 5.84 mm length reach
only 1.6 mm, which is too short.

**Try the two parts together before ordering boards.** Samtec's table lists
its longer 10.67 mm pins for sockets like this, not the 8.13 mm ones. The
longer pins would also fit: they would stand 6.4 mm past our board, and there
is 9.8 mm of room. Buy a header of each length. Stock hasn't been checked for
these exact part numbers.

### Six columns, not seven

The EXT pads have seven columns. I suggest using six and leaving out the one
with 5VI and G3:

- The charging voltage never reaches our board.
- The socket stays clear of the case's screw post. With seven columns it would
  overlap the thicker post of the filament-printed case by up to about 0.5 mm.

The empty 5VI pad stays live whenever USB is plugged in, so cover it with
Kapton tape.

| EXT pad | Signal | On our board now (rev G) |
|---|---|---|
| GND | Ground | The same |
| 5VO | 5 V for our board | The same |
| G13 | Cardputer to GPS | The same |
| G15 | GPS to Cardputer | The same |
| G5 | ADC data | The same |
| G6 | ADC clock | **Moves here from G3** |
| G4 | ADC "reading ready" | A spare on J1 that was never wired; now it costs nothing to connect |
| G8, G9 | The Cardputer's own internal bus | Leave unconnected |
| G40, G14, G39 | The Cardputer's SD card | Leave unconnected |

The ADC clock was on G6 until 25 November, on the prototype, and worked there.

## Taking the old socket off

1. Switch the Cardputer off and unplug USB and the battery.
2. Cover the battery and the parts nearby with Kapton tape.
3. Snip the front row of legs close to the pads, with fine flush cutters. Then
   snip the row behind.
4. Cut the clear glue at both ends of the socket, and lift the body away. If
   it doesn't come freely, look for a leg or some glue still holding it.
5. Take off each leg stub with the iron, flux and tweezers, one at a time.
6. Clean the pads with flux and solder wick.
7. Look at every pad under a magnifier, then check with a multimeter that no
   pad is joined to its neighbour.

**Don't** pull or lever the socket off whole: the legs can tear the pads away.
**Don't** use hot air: the screen is on the other side of the board.

This can't be undone in practice. M5Stack's add-ons will no longer fit that
Cardputer, and it probably ends the warranty.

## What has to change

**Our board (a new version after rev G)**

- J1 goes. The new socket goes on the outer face, with 12 holes for the pins.
- The socket lands where the 3.3 V regulator and its small parts are now (U3,
  FB1, C4 and C5). They move, and so do the tracks for 5 V, the GPS and the
  ADC.

**Case**

- The EXT opening in the wall can be closed.

**A printed guide for soldering**

- The pins have to meet the holes in our board as the case closes, where you
  can't see them. A small printed guide, held by the Cardputer's two screw
  points, would keep the header straight and in the right place while you
  solder it.

**Firmware**

- The ADC clock is set to G3 in two places: `GSR_SCL_PIN` in
  [gsr_cardputer.cpp](../firmware/cardputer/src/gsr_cardputer.cpp) and
  `SCL_PIN` in
  [gsr_board.cpp](../firmware/cardputer_test/src/gsr_board.cpp).
- Rev G devices still need G3. Either the firmware tries both pins at start-up,
  or there are two builds.

## The GPS

u-blox asks for nothing taller than 3 mm within 10 mm of the GPS module. The
new socket is 3.66 mm tall, and its body would be about 9.6 mm away, so it
just breaks that rule. The parts there now are closer but only 2 mm tall, so
they don't.

The effect is probably small, but it needs an outdoor test against a rev G
device. Moving the GPS about half a millimetre away from the socket may be
enough to keep the rule.

## First step: a trial on one Cardputer

Do this before any new board is drawn. Use a Cardputer you can afford to lose.

1. Take the EXT socket off, as above.
2. Measure the pads: the distance between the rows, and each pad's length and
   width.
3. Measure the real gap between the Cardputer's board and ours with the case
   closed. A small ball of modelling clay squashed between them shows it.
4. Solder the usual wires to the bare pads and plug the cable into a rev G
   board. The wiring and firmware don't change. All the pads are now in the
   open, so G3 and G5 are as easy as the others.
5. Before plugging in USB, check with a multimeter that G3 and 5VI are not
   joined.
6. Make a normal recording.

| Result | What to do |
|---|---|
| The pads survive and the sizes match | Buy a few headers and sockets, try them together, then draw the new board |
| The pads survive but the sizes differ | Choose other parts or pin lengths first |
| The socket is slow or risky to remove | Keep the cable |

Even if the new board is never made, taking the socket off may be the easier
way to wire the rev G boards.

## Still to decide

- Six columns, or seven to keep the ADC clock on G3.
- One firmware that finds the clock pin by itself, or two builds.
- Whether losing the EXT socket matters for anything else you want to plug in.

## Sources

- [M5Stack's circuit diagram for the Cardputer ADV](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Sch_M5CardputerAdv_v1.0_2025_06_20_17_19_58.pdf)
- [M5Stack's Cardputer ADV page](https://docs.m5stack.com/en/core/Cardputer-Adv)
- [Samtec TSM header](https://suddendocs.samtec.com/catalog_english/tsm.pdf)
- [Samtec HLE socket](https://suddendocs.samtec.com/catalog_english/hle.pdf)
- u-blox SAM-M10Q integration manual, in [docs/datasheets](datasheets/)
- [The case guide](../hardware/case/README.md) and
  [the board guide](../hardware/README.md)
