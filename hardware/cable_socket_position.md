# Moving or turning the cable socket: thoughts for rev H

**Status (31 December 2026): on rev H the socket is turned sideways, to face the EXT legs.** It has been [tried on a throwaway copy](#the-turned-socket-tried-on-a-throwaway-copy); the real board files haven't changed yet. On rev G it stays where it is. The first sections below were written on 30 December, for a Cardputer that keeps its EXT socket.

## The problem

A short cable joins our board to the legs of the Cardputer's EXT socket. It is the most annoying part of building the device:

- **Soldering the wires to the legs is fiddly.** G3 and G5 are hidden behind other legs.
- **The wires can get trapped when the case closes.** The plug points at the battery, and the long screw is close to where its wires bend. The wires then have to turn sharply back towards the legs, past the screw.

Moving or turning our cable socket (J1) only helps with the trapped wires. It doesn't make the soldering easier; [snipping two legs](../docs/cardputer_ext_replacement.md#try-this-first-snip-two-legs) might.

## The three positions

Drawn to scale on a photo of an open Cardputer. Sizes read from the photo are good to about 1 mm, and the wire paths are a sketch.

![The cable socket today, turned to face the legs, and on the other side of the legs](images/cable_socket_options.jpg)

| Position | Good | Bad |
|---|---|---|
| **1. Today** | Measures well, nothing to change | The wires squeeze between the plug and the long screw |
| **2. Turned to face the legs** | The plug no longer points at the screw. Socket and plug need about 13.5 mm, and there is about 14 mm | Most of the wires are crammed into 1–2 mm beside the EXT socket. Laid out since: see [the turned socket](#the-turned-socket-tried-on-a-throwaway-copy) |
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

## With the EXT socket cut off (31 December 2026)

If the EXT socket is cut off ([how, and case version 3](case/README.md#version-3-the-ext-socket-cut-off)), a space of about 19 × 9 × 5 mm opens up beside our cable socket, and the pads are in the open. That changes the picture. Nothing here has been tried yet.

![The wire routes with the EXT socket gone: the cable socket as on rev G, and turned sideways](images/cable_routes_ext_cut.jpg)

**The spot beside the long screw is less tight than we thought.** The older pictures above draw the cable socket and plug too big. The socket was drawn as its keep-clear outline (14.6 × 6.5 mm); its body is 13.25 × 4.05 mm. The whole plug is 5.7 mm long, and at most about 3 mm of it sticks out of the socket ([JST's drawing](https://www.farnell.com/datasheets/5438.pdf)). That leaves about 5 mm between the plug and the screw or its spacer, not 2.6 mm. The wires are 0.8–1 mm thick, and there is 6.5 mm of height, so they can turn there easily.

**On rev G, the cable socket can stay where it is.** Its pads are already 0.6 mm from the board's edge, so it can't move further from the screw that way.

**For a new board, turning it sideways (B) is the neatest.** The plug faces the legs, so the wires leave it already pointing the right way, and none of them goes near the screw. The legs' order, the plug and the cable stay the same.

### The turned socket, tried on a throwaway copy

| Check | Result |
|---|---|
| Wiring, spacing and all 18 layout limits | Pass, and no tracks cross |
| Case (nylon, FDM versions 2 and 3) | The same case fits, with the plug and its wires |
| Skin sensor data tracks | 33 and 29 mm (rev G: 36 and 35 mm) |
| GPS tracks | 48 and 45 mm (rev G: 41 and 40 mm) |
| Tracks on the ground face | 12.8 mm, inside the limit of 13.5 |
| Ground error on a 47k resistor | 0.078 nS (rev G: 0.064 nS), both far too small to matter |

Only the cable socket, its eight short connections and its printed labels moved. The GPS and the skin sensor circuit didn't.

**What these checks can't tell us:** what lies under the socket on the Cardputer's side. It now stands about 2 mm from the flat-cable socket (P1–P8), read from the photo, which is good to about 1 mm. Our socket leaves 2.25 mm of height above it. Hold the paper copy (`./pcb print`) against a real Cardputer before ordering.

The layout is saved in [cable_socket_turned.patch](cable_socket_turned.patch). Use it on a separate copy of the repository, in the same way as [the other one](#making-the-mock-up-again).

When rev H is drawn for real, the case's fit check needs one change too. It places the plug as on rev G, pointing at the battery (`cable` in `pcbtools/case.py`, and `plugs3d()` in `case/cardputer_back.scad`). On the throwaway copy, the plug was turned there by hand.

### Laying the wires

1. Lead them towards the old socket space (on rev G, bend them just behind the plug), and tape them flat there with any spare length.
2. Bring each wire down to its pad from that side, so that none crosses the live 5VI stub.
3. Before closing, check that nothing lies over the brass screw hole. A wire can still be trapped there if it is left loose.

### Decided: plain wires, no adapter and no extra connector

With the EXT socket gone, this is seven wires onto six open pads, 2.54 mm apart, and there is already a plug at the other end. Anything put in between has to be soldered to the same pads first, so it adds work instead of saving it.

1. Push the plug into our board's socket and lay the open Cardputer beside it to judge the lengths. Tape the seven wires side by side, so they lie flat like a ribbon.
2. Cut each wire to length and put a little solder on its end.
3. Solder the back row first (G3 and G5), then the front row (GND, 5VO, G13, G15). Hold each wire down with a bit of Kapton tape while you touch it with the iron.
4. Do the multimeter checks, cover the 5VI stub, and hold the wires down with a little glue or tape near the joints, so that pulling the plug can't pull on the pads.

| Looked at | Why not |
|---|---|
| Single push-on connectors on the cut legs | The legs are thin, flat, bent strips, not pins, so there is nothing firm to push onto. They are held only by flat pads, which can tear when a connector is pulled off, and a loose one could cut out while walking |
| A low pin header on the pads | It has to be soldered too, on up to 14 pads, and then still needs a matching plug with wires |
| The Cardputer's own flat-cable socket (P1–P8), beside our plug | It needs no soldering, but has only three signal pins (G7, G8, G9) and we need four. G8 and G9 are also shared with the keyboard, and the skin sensor measured noisier there |
| A small adapter board over the cut legs | Would work, but it is too much for about ten devices |
| A flat flexible strip into a slim socket on our board | The neatest, but it needs a new version of our board. Only worth it if that is redrawn anyway |

## What we think

*Written on 30 December, for a Cardputer that keeps its EXT socket.*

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
