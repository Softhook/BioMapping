# Moving or turning the cable socket: thoughts for rev H

**Status: thoughts only (30 December 2026). Nothing is decided and the real board files haven't changed.** For now the socket stays where it is, and we first try to fix the problem in how the cable is fitted.

## The problem

A short cable joins our board to the legs of the Cardputer's EXT socket. It is the most annoying part of building the device:

- **Soldering the wires to the legs is fiddly.** G3 and G5 are hidden behind other legs.
- **The wires can get trapped when the case closes.** The plug points at the battery, and the long screw's post stands only about 0.4 mm from where its wires bend. The wires then have to turn sharply back towards the legs, past the screw.

Moving or turning our cable socket (J1) only helps with the trapped wires. It doesn't make the soldering easier; [snipping two legs](../docs/cardputer_ext_replacement.md#try-this-first-snip-two-legs) might.

## The three positions

Drawn to scale on a photo of an open Cardputer. Sizes read from the photo are good to about 1 mm, and the wire paths are a sketch.

![The cable socket today, turned to face the legs, and on the other side of the legs](images/cable_socket_options.jpg)

| Position | Good | Bad |
|---|---|---|
| **1. Today** | Measures well, nothing to change | The wires squeeze between the plug and the long screw |
| **2. Turned to face the legs** | The plug no longer points at the screw. Socket and plug need about 13.5 mm, and there is about 14 mm | Most of the wires are crammed into 1–2 mm beside the EXT socket. Not laid out as a board |
| **3. On the other side of the legs** | The wires have room to spread out, and stay clear of the screw by the legs | The wires cross over the battery's plug. The skin sensor's data tracks run right across our board |

Position 2 looked best at first, but the drawing showed it only moves the squeeze somewhere else.

## Position 3, tried on a throwaway copy

![The mock-up of position 3: inside the Cardputer, our board's inner face and its outer face](images/cable_socket_other_side.jpg)

The board text still says rev G because this is a copy of that board. Only the cable socket, one resistor (R9) and the tracks to them moved. The GPS, the skin sensor circuit, the plug and the order of its pins stayed the same.

| Check | Result |
|---|---|
| Wiring, spacing and layout limits | All pass, and no tracks cross |
| Case | The same case fits (nylon and FDM) |
| GPS | Socket and plug are more than 10 mm from it |
| Ground error on a 47k resistor | 0.009 nS (rev G: 0.064 nS), both far too small to matter |
| Skin sensor data tracks | About 78 mm (rev G: 36 mm) |
| GPS tracks | About 37 mm (rev G: 41 mm) |

**The long tracks look worse than they are.** They carry finished readings as digital data. The delicate signal from the cuffs to the converter hasn't changed. Still, only a real board can prove that they add no noise.

**What these checks can't tell us:**

- **The height of the battery's plug.** Our wires have to pass over it, in a gap of 6.5 mm between the two boards. Up to about 4 mm tall should be fine. Not measured yet.
- **How the wires really sit,** especially near the other long screw, which is close to where the G15 and G13 wires leave the plug.

## What we think

Position 3 can be built, but it is the biggest change we have looked at for rev H, which is meant to be a small, safe revision. So:

1. **First, fix it without changing the board,** on the next rev G build: snip the two legs, use thin wire with tough insulation, tape the wires flat, and [glue the spacer by the legs to the Cardputer](case/README.md#putting-it-together), so it stands as a pillar the wires go round.
2. **If that closes easily,** leave the socket where it is.
3. **If the wires still get trapped,** come back to position 3. Measure the battery's plug and try a full-size paper copy on an open Cardputer before ordering anything.

## Making the mock-up again

The layout is saved in [cable_socket_other_side.patch](cable_socket_other_side.patch). It fits the rev G layout file. Use it on a separate copy of the repository, because `./pcb layout` overwrites the board file:

```
git apply hardware/cable_socket_other_side.patch
cd hardware
./pcb layout cardputer
./pcb print
```

`./pcb print` makes the full-size paper copy.
