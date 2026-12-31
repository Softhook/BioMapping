# Cardputer ADV: printed back case

A new back for the Cardputer ADV, printed in one piece. It replaces M5Stack's own back and holds two things: the Cardputer's battery, as before, and our GSR + GPS board underneath it. The board is wired to the Cardputer inside the case, so there is no flex tail and nothing sticks out.

**Which file is which:**

| File | What it is | How to tell it apart |
|---|---|---|
| `cardputer_back_fdm_v1.stl` | **Version 1: the first print** (11 December), in use with the first board inside. Kept exactly as it was printed, so it can be printed again | `Bio Mapping 2` on the outside; sharp edge by the EXT socket; no tabs on the rim; insert holes 3.2 mm |
| `cardputer_back_fdm_v2.stl` | **Version 2: for a Cardputer that still has its EXT socket.** Not printed yet | No lettering; that edge is rounded; two tiny tabs on the rim, one at each short end; insert holes 2.8 mm |
| `cardputer_back_fdm_v3.stl` | **Version 3: for a Cardputer whose EXT socket has been cut off** ([how](#version-3-the-ext-socket-cut-off)). Not printed yet | The same as version 2, but the wall by the EXT socket has no opening |
| `cardputer_back_nylon.stl` | The same as version 2, for a nylon print service. Not printed yet | Lettering; two thin tubes up to the rim |

All the FDM versions fit the same board, screws and spacers. `./pcb case` makes versions 2 and 3 and the nylon one, and never touches version 1.

**Status (30 December 2026):** the FDM version has been printed once (see "First FDM print" below); the nylon version has not been ordered. Since 30 November there are two versions, one for a nylon print service and one for a filament (FDM) printer in PC-ABS: see "Two versions" below. The circuit board (rev G, and rev H drawn on 31 December) is laid out to fit inside the case, and its checks pass (`./pcb check cardputer`: no ERC or DRC problems, all 18 layout limits met). The case's STL files are made from `cardputer_back.scad`. In 3D, the board, every part, both plugs and the screw heads clear the case (`./pcb case`). Both checks were run again after the last changes below.

An outside review of the case and board (24 November) was acted on the same day. Its four open questions are now decided:

- No wrist strap: the strap corner and its pin are gone, and that corner is a plain rounded corner.
- The device is carried GPS side up. A shallow rounded outline over the module is pressed into the outside of the floor, and so is `Bio Mapping 2` on the nylon version (the FDM version has no lettering since its first print).
- About 10 will be made, soldered by hand.
- If the open EXT socket is a problem, a sticker goes over it. (Version 3 closes the wall instead.)

Since the review, J1 has moved 3.1 mm towards the EXT socket (centred at x 59.5 on rev G), away from the headphone socket. On rev H it is turned sideways to face the EXT legs, centred at x 62.3. [viewer.html](https://softhook.github.io/BioMapping/hardware/case/viewer.html) shows the case and board in 3D in a browser.

**The first print felt a bit loose and fragile, held on by just the two long screws (reported 30 December).** Two likely causes, still to be proved. It was put together without spacers, so the screws had nothing firm to tighten against (see "Two versions"). And our drawing had missed the two small tabs on M5Stack's rim, which stop the back sliding or twisting. The tabs are now drawn. **Before the next print:** try the first print with two spacers fitted, and see whether it feels solid.

Nothing is left to measure before the next print: the first print settled measurements 1 and 7. It was held on with M2 × 16 socket cap screws, and they worked well. The cuff plug comes out fine, and the finger scoop round it helps. Measurement 2 was meant to be done before the board was ordered; since then the first board (rev G) has been fitted inside the first print and is in use there. Test 1 passed on 25 November. See "What is still open".

**First FDM print (11 December).** The FDM version was printed once, and it came out well. It was assembled without spacers: each long screw simply runs on up through the case to the Cardputer. A new print means sending it away, so the drawing keeps as close as it can to that print. Only these things have changed:

- **Two small tabs on the rim, in both versions (30 December).** One stands in the middle of each short end, 35 mm from the screen edge. They fit into the notches in the ends of the Cardputer's circuit board, beside the battery, as M5Stack's tabs do. Ours are 1.6 mm along the wall, 1.0 mm deep and 0.8 mm tall, with the two inner corners cut off to clear the notch's rounded ones; M5Stack's are 1.76 × 1.5 × 1 mm, and the notches are about 2.1 × 1.5 mm. They are smaller because a tab too big for its notch would hold the rim open, and a print is less exact than a moulding. They still go in if the print comes out 0.1 mm too fat all round and the case shrinks by 0.5 %, which moves each tab 0.2 mm inwards.
- **The long screws' holes: as first printed in the FDM version, open in the nylon version.** The first print had a thin skin (0.3 mm) over each head hole, to be drilled out. It was taken out of the drawing for a while and put back on 30 December: the printer lays it straight across the hole, so the ring the screw's head presses on prints flat. The nylon version doesn't need it.
- **The holes for the board posts' inserts.** The first print's holes were 3.2 mm across and 4 mm deep. The inserts (M2 × D3 × L3: 3 mm long and only 3.0 mm across their ridges) were smaller than the holes, so they were loose and dropped to the bottom, about 1 mm below the post's top. A little super glue held them well. Now:
  - **Narrower:** 2.8 mm across in the FDM version, 0.2 mm less than the insert, so the ridges grip. The insert is pressed in with a soldering iron, and glued if the hole prints loose. In the nylon version, 2.6 mm: super glue grips nylon poorly, so there the ridges are melted into the plastic.
  - **Shallower:** the insert's hole is 3.2 mm deep, so an insert pressed in level with the post's top has 0.2 mm spare below it. Below that, a narrower 2.4 mm hole goes on to the old 4 mm depth. It leaves room for melted plastic pushed down by the insert, and for the tip of the board's M2 × 5 screw, which reaches 3.4 mm into the post.
- **Both long edges rounded, in both versions.** The floor's edge along the keyboard side was rounded by 3 mm and sat well in the hand; the side by the EXT socket had only 1 mm and felt sharp. Both are now rounded by 3 mm. In the FDM version, the post under the board's H1 screw is joined to the wall in that corner; it is now trimmed to the new rounding too. At first it poked 0.3 mm out through the bottom 0.3 mm of the rounding, for 5 mm along the edge (seen in the viewer on 11 December).
- **No lettering (FDM version).** `Bio Mapping 2` came out blurred on the outside, so the FDM version leaves it out. The GPS outline printed cleanly and stays.

Everything else is as first printed. A drawing with countersunk long screws and printed tubes up to the rim was tried and dropped: it changed too much from a print known to work. The STL of the first print is kept as `cardputer_back_fdm_v1.stl`, for comparison.

## Version 3: the EXT socket cut off

**Status (31 December 2026):** drawn, and its checks pass. Not printed, and nobody has cut a socket off yet.

Version 3 is version 2 with a plain wall where the EXT opening was. It only fits a Cardputer whose EXT socket has been cut off: with the socket still there, the case can't close.

**Why cut it off:**

- **Easier soldering.** All 14 pads are out in the open. G3 and G5 are no longer hidden behind other legs.
- **More room for the wires.** They can lie where the socket was ([drawing](../cable_socket_position.md#with-the-ext-socket-cut-off-31-december-2026)).
- **No hole in the wall** for rain and dirt.

It doesn't make the case stiffer: the stress model shows almost no difference.

**This can't be undone.** M5Stack's add-ons will no longer fit that Cardputer, and the warranty is probably gone. So cut the socket off and get the wires working first, and only then order the print. Until then, version 1 or 2 fits too, with a hole where the socket was.

**Cutting it off.** Nothing needs unsoldering: the legs are cut and their feet stay on the pads. This comes from the photos and hasn't been tried yet.

1. Switch the Cardputer off, and unplug USB and the battery. Cover the battery with Kapton tape.
2. With fine flush cutters, cut the front row of legs (5VI to G15). Leave 1–2 mm standing on each pad. Don't twist or pull: a torn pad can't easily be repaired.
3. Cut the back row (G3 to G5) the same way, now that you can reach it.
4. Cut the clear glue at both ends of the socket and lift the body away. If it doesn't come freely, look for a leg or some glue still holding it. Don't lever it.
5. Scrape off any glue left near the edge of the Cardputer's board, or the new wall can't sit flat there.
6. Brush out every bit of cut metal. A loose piece could join two pads.
7. Solder the wires to the stubs, with the same legs as before ([the plan](#the-plan-six-wires-all-in-places-a-soldering-iron-can-reach)). Then cover the 5VI stub with Kapton tape: it still carries 5 V whenever USB is plugged in.
8. Do all the multimeter checks under [The cable](#the-cable) before plugging in USB.

## Two versions: nylon and FDM

The two versions differ in the posts under and round the board, and, since the first FDM print, in the lettering. Everything else is the same, and so is the circuit board. Apart from the lettering, they look the same from the outside (see "How it was checked").

| | Nylon version | FDM version |
|---|---|---|
| Files | `cardputer_back_nylon.stl`, `cardputer_back_nylon_rim_test.stl` | `cardputer_back_fdm_v2.stl`, `cardputer_back_fdm_v2_rim_test.stl` (version 3: `cardputer_back_fdm_v3.stl`, `cardputer_back_fdm_v3_rim_test.stl`; the first print, kept for comparison: `cardputer_back_fdm_v1.stl`) |
| Made by | a print service, in Nylon 12 (SLS or MJF: powder printers) | a filament (FDM) printer, in PC-ABS or ABS |
| Long screw posts above the board | printed: 4 mm across, up to the rim, like M5Stack's | not printed: the long posts stop under the board. Each screw runs on up to the Cardputer by itself, or through an optional bought M2 nylon spacer (4 mm across, 10 mm long) standing in a socket in the post's top |
| Posts under the board | long posts 7 mm across, board posts 6 mm | long posts 9 mm, board posts 7.5 mm, each with a rounded foot where it meets the floor. The H1 post is joined to the shelf in its corner |
| Lettering on the outside | `Bio Mapping 2` | none |

**Why the FDM version is different.** Above the board, each long post is a thin tube: 4 mm outside, round a 2.4 mm screw hole, so its wall is only 0.8 mm. Moulded or powder-printed plastic copes with that. A filament printer lays it down as just two lines of plastic, which can split along a layer when the screw is tightened or the device is knocked. A print service offering PC-ABS pointed this out (30 November).

**Why the tube isn't simply made thicker.** Above our board it sits inside the Cardputer, where M5Stack's own post is also only 4 mm across, and there is no more room. In the first photo, the battery's red and black wires curl round the screw point at x 13. Beside the one at x 54.5 are the EXT legs (5VI is the nearest), our G3 wire and our cable's plug in front of J1. So the FDM version leaves the tube out. Under the board there is room, so the posts there are thicker: at least 2 mm of wall round every hole. They also have rounded feet, so there is no sharp corner where a post meets the floor.

**The lettering, on both versions.** The lettering and the GPS outline are grooves in the face that lies on the print bed. A filament printer's first layer spreads a little, and fills grooves much narrower than 0.8 mm. In Helvetica Neue Bold at 3.8 mm, the lettering first used, 70 % of each letter's strokes are narrower than that, so the letters would come out blurred. Avenir Next Condensed Bold at 4.6 mm is narrower per letter, so it can be a little larger in the same space, and 91 % of its strokes are 0.8 mm or wider. A heavier weight would widen the strokes further, but it closes up the small holes inside letters such as o, a and p. The GPS outline stays one layer (0.2 mm) deep, because the floor under it must stay at least 1 mm thick, so its line is 1.2 mm wide instead of 0.8 mm. Even so, on the first FDM print (11 December) the lettering came out blurred, so the FDM version now has none. Its GPS outline came out cleanly and stays. The nylon version keeps both.

**FDM version: spacers are optional.** The first print was assembled without them. A spacer, like the nylon version's tube, gives the screw something to tighten against. Without one, nothing stops the screw once the rim has closed: more turns pull the post upwards, which bends the floor and pushes our board towards the battery. So without spacers, tighten each long screw gently, and stop as soon as the rim sits closed all round. A spacer would also cover the screw's bare thread, which otherwise sits a few millimetres from the battery's wires. The first print, without spacers, felt a bit loose, so spacers are worth trying.

The nylon version, seen from the open side: the EXT opening in the near wall, the headphone slot at the left end, the cuff window in the left wall, the two long screw posts with their ledges, the two posts for the board's screws, and the pocket that thins the floor over the GPS.

![The nylon version, seen from the open side, with its thin 4 mm tubes on the long posts](cardputer_back_nylon.png)

The FDM version, seen the same way: the long posts stop at the board, and every post is thicker, with a rounded foot.

![The FDM version, seen from the open side: thicker posts that stop at the board, with rounded feet](cardputer_back_fdm_v2.png)

## Why replace the back instead of adding a cover

We also looked at keeping M5Stack's back and screwing a cover over it, with our board in between. Replacing the back is better:

- **Nothing sticks out.** The flex tail's plug would stand 4–5 mm out from the screen edge. Wires inside the case take its place.
- **The shape matches.** The Cardputer is 84 × 54 mm only at the seam. Its back narrows a little and its edges are rounded, so a flat 84 × 54 mm board laid on the back would show its corners. A new back can follow the device's own shape.
- **The screws hold properly.** The new back uses the two screws that hold M5Stack's back on, which go straight into the Cardputer. The other screw points (meant for M5Stack's add-ons) sit at the bottom of slots almost 4 mm deep, which a flat board can't reach without spacers.
- **It is a little thinner**, by about 1.5 mm.

What we give up: the Lego holes and the magnets (both are part of M5Stack's back). The EXT socket stays open on the outside, as before: its body fills the opening in the wall. Our cable is soldered to its legs inside.

## What M5Stack's model tells us

M5Stack publishes a 3D model of the Cardputer ADV, with its back as a separate part, under the MIT licence (free to use, with credit to M5Stack): `Products/K132-Adv_Cardputer-Adv/Structures/Cardputer-Adv.stl` in [M5Stack's M5_Hardware repository](https://github.com/m5stack/M5_Hardware). The new back is drawn from it. Measured from that model, in the circuit board's coordinates: x along the Cardputer, from the GPS end (0) to the headphone end (84), and y from the **screen edge** (the long edge with the EXT socket, 0) to the keyboard edge (54):

- **Depth.** The device is 19.6 mm thick. M5Stack's back is 8 mm of that. Between the back and the top there is 1 mm of the Cardputer's own circuit board edge, which the model leaves out. The back's rim is flat, apart from two small tabs.
- **Tabs.** One stands on the rim of each end wall, at y 34.1–35.9: 1.5 mm deep and 1 mm tall. They fit into notches in the ends of the Cardputer's circuit board (in the first photo, the small white squares at the left and right ends, beside the battery). They stop the back sliding or twisting; they don't hold it down. There are no clips or hooks anywhere on the rim.
- **Floor.** The back's floor is 1.5 mm thick, and its inner face is 6.5 mm below the rim. The battery (6 mm thick: its label says 603075, so 6.0 × 30 × 75 mm) sits in that space with 0.5 mm to spare.
- **Outline.** It is 84 × 54 mm at the rim, with corners rounded 7.7 mm on the screen edge and 3 mm on the keyboard edge. The walls lean in 0.035 mm per mm for the top 4.5 mm. The floor's edge is rounded about 1 mm, and 3 mm along the keyboard edge.
- **Walls.** They are 1.5 mm thick at the ends and on the keyboard edge, and 1.9 mm on the screen edge (1.2 mm in its bottom 1.5 mm, beside the Lego tubes). At the screen edge's corners the Lego tubes make them thicker.
- **Screws.** Two screws hold the back on, both 18 mm in from the screen edge: one at x 13, on the battery-plug side, and one at x 54.5. Each runs in a 4 mm post with a 2.2 mm hole, 6 mm long, from the floor to the rim. The head sits in a 4.1 mm hole, 2 mm deep, in the floor. So the screw reaches into the Cardputer by its length less 6 mm.
- **Openings.** The EXT socket's opening is in the screen edge, at x 32.7–51.3, from the rim down 5.1 mm. The headphone socket's slot is in the end wall, at y 7.75–13.25, from the rim down 5 mm, with a round bottom. The strap corner is the keyboard-edge corner at the headphone end. A thin wall cuts that corner off, and beyond it the corner is open from the rim down 3.5 mm, with a 1.8 mm pin to loop a strap round. Our back leaves this out (see below).
- **Inside.** A 1 mm rib near each end stops the battery sliding. There are Lego tubes and add-on screw slots along the screen edge, and nothing else.
- **The battery-free strip.** The battery starts about 22 mm in from the screen edge (from the photo). The strip between the screen edge and the battery holds the EXT socket's legs, the headphone socket, the battery plug and the two screw posts.

**About `adv3.stl`:** this is "Alternative Back Cover for M5Stack Cardputer Adv" from MakerWorld. Its main positions match M5Stack's model, but it is licensed for personal use only. This repository is public, so `adv3.stl` is listed in `.gitignore` and must never be committed. We don't need it: the new back is drawn from M5Stack's own model.

## The new back, layer by layer

From the Cardputer outwards (the numbers are the drawing's settings):

1. **Rim and battery layer (6.5 mm).** Copied from M5Stack's back: the outline, the wall faces, the two screw posts, the EXT opening, the headphone slot and the two tabs on the rim (slightly smaller). Not copied: the Lego tubes, the add-on screw slots, the magnets, the battery ribs and the wrist-strap corner (closed off as a plain rounded corner). Its walls are nowhere thicker than M5Stack's, so nothing inside the Cardputer can touch them (see "How it was checked"). In its bottom 1.5 mm the EXT wall is thinner, as M5Stack's is beside its Lego tubes. Where it gets thicker again, ours slopes back at 45° instead of stepping, so it prints without an overhang; along the slope it is still thinner than M5Stack's.
2. **Our board (1.6 mm).** Its inner face sits exactly where the inner face of M5Stack's floor was. The battery keeps the same room it has now, and the board holds it in place, as M5Stack's floor did. A thin insulating sheet (Kapton) goes between the board and the battery. All the parts on the board face outwards, except the cable socket J1, which sits in the battery-free strip.
3. **Parts and GPS space.** This is the tallest part (the GPS module, 6.8 mm at most) plus a gap of 3 mm over it (3.8 mm right over the GPS, where the floor is thinner: see 4). u-blox asks for at least 5 mm between plastic and the antenna; 3 mm was chosen to keep the case thinner. Test 2 below checks whether that costs any signal; the gap is one setting (`gps_gap`).
4. **Floor (2 mm).** Plain plastic. On the nylon version, `Bio Mapping 2` is debossed 0.4 mm into the outside, in Avenir Next Condensed Bold, 4.6 mm. Over the GPS the floor is thinned to 1.2 mm by a pocket (18.5 mm square) cut into its inside face: less plastic over the antenna, and 0.8 mm more air, without making the case thicker. The pocket stays inside the shelf the board rests on, and prints without an overhang. A rounded outline round the GPS, one layer (0.2 mm) deep, marks it on the outside, so the thinnest plastic, under that outline, is 1.0 mm. The drawing refuses to build if any plastic over the GPS would be thinner than 1 mm (`gps_floor`, `min_floor`). No screws, labels or paint containing metal over the GPS. Use plain plastic (Nylon 12, PC-ABS, ABS, PETG or ASA): carbon-fibre, "silk", glitter or metallic-look filaments can contain particles that block GPS.

Below the battery layer the outside runs straight down. The floor's edge is rounded by 3 mm along both long sides, so both sit comfortably in the hand, and by 1 mm at the two ends, as M5Stack's is. (M5Stack rounds the long side by the EXT socket by only 1 mm.) At the print bed each rounded edge turns into a 45° chamfer, so the first layers never overhang. The wall beside the board is 1.4 mm thick and stands 0.5 mm clear of the board's edge all round. That leaves room for the board's cutting tolerance (JLCPCB cuts edges to within ±0.2 mm) and for a print that comes out a little small. Below the board the wall is 1.2 mm thicker, which forms a shelf all round; the board's edge rests on 0.7 mm of it.

How thick the Cardputer becomes (19.6 mm today):

- with a 5 mm gap over the GPS (u-blox's advice): 33.5 mm
- with a 3 mm gap: 31.5 mm (the drawing as it is)
- with a 2 mm gap: 30.5 mm
- with an opening in the floor over the GPS, the module flush with the outside: about 27 mm (not drawn)

## Holding the board

- **The two long screw posts** run from the floor up to the rim, where M5Stack's posts are. Above the board they are 4 mm across, like M5Stack's, and pass through the board's 4.8 mm holes (H3, H4). The spare 0.4 mm allows for a print that shrinks a little over the 41.5 mm between the posts. Below the board they are 7 mm across, a ledge the board rests on.
- **In the FDM version** the long posts stop under the board, 9 mm across, and the board rests on them. Each has a socket in its top (4.3 mm across, 2 mm deep) for an optional bought nylon spacer (4 mm across, 10 mm long), which would stand up through the board's hole and end 0.1 mm short of the rim, doing the nylon version's tube's job (see "Two versions"). The socket keeps a spacer upright and centred over the screw hole: standing loose in the board's 4.8 mm hole, it could sit up to 0.4 mm off-centre, and the screw's tip would catch on its edge where you can't see it.
- **The shelf** round the wall carries the board's edge everywhere except at the cuff socket.
- **Two M2 screws, 5 mm long** (H1, H2), go through the board into two posts of the case. They keep the board in when the back is off, and stop it rattling. H1 is near the corner on the GPS side; H2 is below the headphone socket, where the inner face has room for a screw head. The screws go into **M2 heat-set inserts** (two, 3 mm long). They are M2 × D3 × L3: 3 mm long and 3.0 mm across their ridges. Their holes are 2.8 mm across in the FDM version and 2.6 mm in the nylon version. The inserts are pressed in with a soldering iron, so the ridges bite into the plastic. In the FDM version, super glue holds one whose hole printed loose. In the first FDM print the holes were 3.2 mm, bigger than the insert, and the inserts were loose, but super glue held them well. Each insert's hole is 3.2 mm deep, so an insert pressed in level with the post's top has 0.2 mm spare below it. Below that, a narrower 2.4 mm hole goes on to 4 mm deep, for melted plastic pushed down by the insert and for the screw's tip: an M2 × 5 screw through the 1.6 mm board reaches 3.4 mm into the post. The drawing refuses to build if that hole is too shallow for the screw (`board_screw_len`, `insert_tip`). The case will be opened often during the tests, and an insert's thread doesn't wear. Setting `board_screw_inserts = false` makes 1.7 mm holes instead, for the screws to cut their own thread. Printed, that hole comes out nearer 1.5 mm: an M2 screw forced into it can split the post along its layers, and the thread wears a little each time.
- The board goes in straight from the rim side, over the two long posts (in the FDM version, onto them).

## The long screws

- They go into the same two places as M5Stack's screws.
- **Length: M2 × 16 mm.** The first FDM print was held on with M2 × 16 socket cap screws (a round head with a hex key socket, ISO 4762), and they worked well. Each goes 3 mm into the Cardputer (`screw_engage`), and its head sits 6.9 mm up from the floor, at the bottom of a 4.4 mm hole. An M2 socket cap head is at most 3.98 mm across and 2 mm tall, so it fits. For a different length, change `screw_len`: the drawing moves the head's seat to match, and stops with a message if the screw is too short or too long.
- **Their holes are 2.4 mm**, against M5Stack's 2.2 mm. In the nylon version each screw runs through 13 mm of case; in the FDM version, through 2.9 mm of post, and then the spacer if one is used. A printed hole comes out about 0.2 mm small. At 2.2 mm the screw would cut its own thread into the case, and that thread would then hold it back, so it couldn't pull the case tight onto the Cardputer.
- **Cap or pan head, on a flat ring.** The head presses on a flat ring 1 mm wide at the top of its hole. **FDM version:** a skin 0.3 mm thick (`skin`) closes the top of the head hole. The printer lays it straight across the 4.4 mm hole, so the ring prints flat and solid. Without it, the ring's inner edge would be laid over air and could sag, just where the screw pulls. The skin is drilled out after printing (see "Printing"). **Nylon version:** the hole is open right through, because the powder holds the ring up as it prints.
- **Tightening:** in the nylon version, turn until the screw stops firmly: it stops when the rim meets the Cardputer and the tube's top meets the Cardputer's screw boss. In the FDM version without spacers nothing stops it, so tighten gently and stop as soon as the rim sits closed all round (see "Two versions"). Never force it.
- **Tool:** the heads sit 7 mm deep in a 4.4 mm hole. For socket cap screws, use a 1.5 mm hex key; for other heads, a slim precision screwdriver, not a bit holder.
- **The GPS side.** The screw's head sits at the same height as the GPS module, 10.2 mm from it: just past u-blox's 10 mm, so an ordinary steel screw is fine. (`./pcb case` measures to the head, which is 2 mm wider than the screw.) The post's plastic ledge under the board comes to about 8.5 mm from the module (7.5 mm in the FDM version, whose posts are thicker). Plastic matters far less than metal, but Test 2 will show it if it does.

## The electrical connection

### The plan: six wires, all in places a soldering iron can reach

Inside the Cardputer, the EXT socket's legs come down to its board in two rows (see the photos):

```
hidden row:  G3   G4   G6   G40  G14  G39  G5
easy row:    5VI  GND  5VO  G8   G9   G13  G15
```

Left and right are as in the first photo: 5VI at the left, near the headphone socket. Each hidden-row leg sits directly behind the easy-row leg below it: G3 behind 5VI, G5 behind G15.

We solder six wires. Four go on the easy row. The other two go on the two **ends** of the hidden row, which can be reached from the side:

| Wire | Leg | Where | J1 pin |
|---|---|---|---|
| GPS, GPS to Cardputer | G15 | easy row | 1 |
| GPS, Cardputer to GPS | G13 | easy row | 2 |
| Ground | GND | easy row | 3 and 7 (both wires on the one leg). **Rev H: 3 only** |
| Board on/off, **rev H only** | G6 | hidden row, middle | 7 |
| 5 V for our board | 5VO | easy row | 4 |
| ADC data (SDA) | G5 | hidden row, right-hand end | 5 |
| ADC clock (SCL) | G3 | hidden row, left-hand end | 6 |
| (ADC ready, not wired) | G4 | hidden row | 8 |

Leave every other leg alone. **5VI must never be connected**: it is the Cardputer's charging input. G40, G14 and G39 are the SD card's wires.

The ADC keeps its own I2C bus, as now. This is the quiet set-up measured on 21 November. The only change is that the clock wire moves from G6 to G3, because G6 is in the middle of the hidden row and hard to reach. The firmware uses G3 (`GSR_SCL_PIN` in [gsr_cardputer.cpp](../../firmware/cardputer/src/gsr_cardputer.cpp)), and the prototype was rewired to match for Test 1, which passed. The board has two pull-up resistors (R6, R7). The prototype needs none, because its ADC board has its own.

### What we checked about G3

Our notes used to say "leave G3 alone". On 23 November we checked why:

- **Inside the Cardputer, G3 goes nowhere else.** In M5Stack's circuit diagram for the ADV, G3 runs only from the processor module to EXT pin 1. No keyboard, sound, screen or power part uses it.
- **M5Stack calls that pin "RESET".** It is the reset wire for M5Stack's LoRa radio add-on. Our back replaces the place that add-on fits, so nothing else will use the pin. Other firmware written for that add-on might switch G3 on and off. That does no harm; the ADC ignores it.
- **The ESP32 chip looks at G3 when it starts.** This only counts if a special one-off setting has been burned into the chip, and normal chips don't have it. Even then, G3 only chooses how a debugging tool connects; the Cardputer starts normally either way. And our pull-up resistor holds G3 high, which picks the normal choice. Test 1 read that setting from our chip (`STRAP_JTAG_SEL`): it is off, so G3 plays no part in starting up.
- **M5Stack's software wiggles G3 for a moment at start-up.** To work out which M5Stack device it is running on, it briefly tries some other devices, and a few of those use pins 3, 5 and 6. Today's wiring already gets this on G5 and G6, and the prototype has worked fine, because our firmware only starts talking to the ADC afterwards. In Test 1 the ADC was found at every start: 10 power-ups and 10 restarts in the middle of a recording.
- **The CardputerZero** would need a different back anyway, so this choice changes nothing there.

### Possible problems

1. **G3 sits right behind 5VI.** 5VI carries 5 V whenever USB is plugged in, because it feeds the battery charger. A blob of solder joining them would put 5 V on G3, which can only take 3.3 V, every time you charge, and could damage the Cardputer. Solder G3 with a fine tip and little solder, with a strip of Kapton slipped between the two rows of legs so solder can't reach 5VI. Then, **before plugging in USB**, check with a multimeter that G3 and 5VI are not connected (no beep).
2. **G5 sits right behind G15**, with G39 (the SD card) beside it. A blob there does no damage, but the GPS, the ADC or the SD card would stop working. Check G5 against G15 and G39 the same way.
3. **The two ADC wires start at opposite ends of the row**, about 15 mm apart, so they can't be twisted together right from the legs. Bring them together as soon as possible and twist them from there, with a ground wire. Over a few centimetres inside the case this shouldn't matter. In Test 1 the noise was the same with the clock on G3 as on G6.
4. **The ADC's "reading ready" wire (G4) stays unconnected.** G4 is in the middle of the hidden row. The firmware doesn't use it; it would only matter for faster GSR reading later. J1's pin 8 is kept for it.
5. **Two ways of numbering the pins.** M5Stack's diagram numbers the EXT pins differently from our notes. In our notes, pin 1 is G3, pin 5 is G6 and pin 13 is G5. In M5Stack's, G5 is pin 7. Go by the names (G3, G5, 5VI), not the numbers.

### Ruled out

- **ADC on G8/G9** (easy row): that is the Cardputer's own internal bus, shared with the keyboard, sound chip and motion sensor. Moving the ADC off it on 21 November cut the noise.
- **GPS over I2C:** it would need new GPS code and board changes, and G3 + G5 makes it unnecessary.

### The cable

- **The socket** is J1, a JST GH 8-pin side-entry socket (SM08B-GHS-TB, 1.25 mm pin spacing, 4.25 mm tall), on the board's inner face, centred at x 59.5 (between the EXT socket at x 51.3 and the headphone jack body at x 70.4, giving > 4 mm clearance to the headphone body and ~1.6 mm to the EXT socket). It sits in the battery-free strip where M5Stack's back had its Lego tubes, so nothing of the Cardputer's comes down that far. Its mouth faces into the board, so the plug lies over flat board, clear of the EXT socket's body and the headphone socket. (That is rev G. On rev H the socket is turned sideways, so its mouth faces the EXT legs: see [cable_socket_position.md](../cable_socket_position.md).) Each pin's EXT leg is printed beside it. It is soldered by hand: the factory fits only the other face.
- **The plug** latches, so it won't shake loose while walking. Ready-made GH cables are easy to buy: cut one end off and solder those wires onto the legs.
- **Ignore the wire colours.** Ready-made GH cables often have a red wire on pin 1, but on J1 pin 1 is a GPS wire (G15), and 5 V is pin 4. Going by colour habit would put 5 V into the GPS. Before soldering, beep each wire with a multimeter from its pin on the plug to its cut end, and solder it to that pin's leg (the table above; the pin numbers are also printed beside J1).
- **Keep it short**, about 5–6 cm: from the plug, the wires turn back towards the EXT legs, about 2–3 cm away. Twist the ADC pair with one ground wire, and the GPS pair with the other.
- **Unplug the battery before soldering.** Cover the joints with heat-shrink or Kapton tape, and tape or glue the cable to the Cardputer's board, so pulling the plug can't pull on the joints.
- **Before switching on, check with a multimeter:** G3 not joined to 5VI, G5 not joined to G15 or G39, no short between 5VO and GND, and each wire on the right leg.

### Soldering by hand

Both jobs, J1 onto our board and the wires onto the EXT legs, are done with an ordinary soldering iron that lets you set the temperature.

**Don't use a hot air gun.** The other face of our board already carries the factory-fitted parts, including the GPS. Hot air spreads heat widely: it can melt their solder and loosen small parts, u-blox advises against it for the GPS, and it can soften J1's plastic. Inside the Cardputer it would heat the parts and plastic round the EXT socket. An iron heats only the pin it touches. A hotplate is out too, because our board has parts on both faces. Hot air is only useful for taking J1 off again if it goes on crooked.

| Tool | What to look for |
|---|---|
| Iron | Temperature control (for example a Pinecil, TS101 or Hakko FX-888D). About 330–350 °C with leaded solder, 350–370 °C with lead-free. |
| Tip | A small flat (chisel) tip, 1–1.5 mm wide, suits J1's 1.25 mm pin spacing and the EXT legs. A finer pointed tip helps for G3 and G5 at the ends of the hidden row. |
| Solder | Thin, 0.3–0.5 mm. Leaded 63/37 flows more easily. |
| Flux | A no-clean flux pen or gel. This matters most: it stops pins joining. Leave it on afterwards. The board must not be washed (see the GPS soldering notes in [../README.md](../README.md)). |
| Solder wick | A thin desoldering braid, to lift off solder that joins two pins. |
| Magnifier | A 3–5× head magnifier, or a cheap stereo or USB microscope, with a bright light. A 10× loupe for checking the joints afterwards. |
| Also | Fine tweezers, Kapton tape, a multimeter, and something to hold the board steady. |

**J1 on our board:**

1. Rest the board on something that doesn't press on the parts on its other face.
2. Put flux on the pads. Put a little solder on one of the two large side-tab pads.
3. Hold the socket in place with tweezers and reheat that tab to tack it down. Under the magnifier, check that all eight pins sit on their pads and the socket lies flat; if not, reheat and nudge it. This is the step that matters.
4. Solder the other side tab. The two tabs take the strain of plugging in, so give them a full joint. They take a little longer to heat.
5. Solder the eight small pins one at a time, with very little solder and the iron on each for only a second or two. If two pins join, add flux and lift the extra solder off with wick.
6. Beep each pin against the pin next to it: none should be joined.

**The wires on the EXT legs:** unplug the battery first. Put solder on each wire end before you start, so each joint needs only a quick touch. Slip the Kapton strip between the two rows before soldering G3 (Possible problems, above). The magnifier matters most at G3 and G5: they are the hardest joints to see, and a mistake at G3 can damage the Cardputer. Then do the multimeter checks above before plugging in USB.

## Putting it together

1. Solder the cable inside the Cardputer (above) and check it with a multimeter.
2. Fit the two M2 inserts into the case's two short posts (once, when the case is new). Each one's top must be level with the post's top, or a little below, never above it.
   - **FDM version (2.8 mm holes):** try each insert cold first. If it doesn't slide in, press it in gently with a soldering iron. If it does slide in, the hole printed loose: put a small drop of super glue on the wall of the hole, not on the insert, and push the insert in. Keep glue out of the thread, and let it dry fully before the board goes in.
   - **Nylon version (2.6 mm holes):** press each insert in with a soldering iron. If one won't start straight, first open its hole by hand with a 2.5 mm drill, never 3 mm or larger.
   - Pressing one in hot pushes up a little ring of melted plastic round it: once it has cooled, scrape it off level with the post, or the board will rock on it.
3. Put the board into the case from the rim side, parts face down, over the two long posts, and screw it down with the two M2 × 5 mm screws.
4. Cover the board's inner face with Kapton: all of the strip under the EXT legs (about x 32–52, y 5–18), and the area under the battery. The legs are bare metal, bent over the Cardputer's board, and one of them is 5VI, which is live whenever USB is plugged in. The board's inner face is ground copper under a thin coat of solder mask, and a sharp point of solder could push through it.
5. Plug the cable into J1, lay the wires flat, and plug the battery back in. Check that no wire lies on the edge of the battery: a wire trapped under it would be pressed into it.
6. Lay the case on the Cardputer, rim to rim. It must sit flat by itself; if it doesn't, find what is in the way. Then put the two long screws in from the floor side, with a slim precision screwdriver. Never force them.

**FDM version without spacers** (as the first print was put together): in step 6, tighten each long screw gently, and stop as soon as the rim sits closed all round. Nothing else stops the screw, and more turns would pull the floor up towards the battery.

**FDM version with spacers:** before step 6, stand the case floor down and drop an M2 nylon spacer through each of the board's two big holes (H3, H4) into the socket in the post below. It should stand upright by itself. If one won't go in, twist a 4.5 mm drill into that socket by hand to open it a little. Then lower the Cardputer onto the case, screen up, instead of laying the case on the Cardputer, so the spacers can't fall out. Hold the two together, turn them over and put the screws in. Tighten until the screw stops against the spacer. If a hairline gap then shows along the seam next to one screw, that spacer is a little too long: the print's layers, its shrinking and the spacer's own size can each add up to 0.1 mm. Take it out and rub its end on fine sandpaper laid flat, a few strokes at a time, until the gap closes.

**FDM version, one spacer glued to the Cardputer (an idea from 30 December, not tried yet).** The cable's wires pass very close to the long screw beside the EXT legs (H4, x 54.5), and can get trapped there as the case closes. Gluing that spacer onto the Cardputer's own board, standing on the brass screw hole, turns it into a fixed pillar: no wire can get between the spacer and the screw hole, and the wires can be laid round it and taped down while the Cardputer is still open. When the case goes on, the pillar passes through the board's big hole into the socket in the post below. Do this after soldering the cable (step 1) and before plugging it in (step 5):

1. Unplug the battery. Try it dry first: hold the spacer on the brass hole with an M2 × 12 mm screw, turned in gently by about 2 mm. Don't use the M2 × 16 case screw: with only the spacer under its head, it would go in too deep. Lay the wires round the spacer and see how they sit.
2. Lightly roughen the outside of the spacer's foot. Nylon is the better choice here, because glue doesn't grip POM well.
3. Put a trace of grease on the screw and hold the spacer on with it again, so it stands straight while the glue sets.
4. Put a small ring of thick epoxy round the outside of the foot only. Glue under the spacer would make it stand too tall, and the case wouldn't close fully. Keep glue out of the brass thread, or the case screw won't go in.
5. Let it set fully, then take the screw out.
6. Run the wires on the EXT side of the pillar, not between it and the battery, and tape them flat. Check that no wire lies across its top.

The other spacer (H3) stays loose: drop it into its socket as above, then lower the Cardputer onto the case. The pillar must stand very straight, because its socket leaves only about 0.15 mm on each side; if it won't go in, open the socket with the 4.5 mm drill as above. If the pillar turns out a little too long, sand its free end. This is for the FDM version only: the nylon version has its own printed tube there, and M5Stack's back won't fit while the spacer is glued on.

## What is still open

The drawing is complete, but some of its numbers come from M5Stack's model and a photo, not from the real Cardputer:

| Measure or test | What it changes |
|---|---|
| 1. M5Stack's back screws: length and head diameter (no longer needed: M2 × 16 socket cap screws worked on the first print, 11 December) | Nothing: `screw_len` stays 16 and `screw_engage` 3 |
| 2. In the battery-free strip: how tall these stand above the Cardputer's board: the EXT socket's bent legs, the headphone socket, the flat-cable socket beside J1 (labelled P1–P8), the white plastic clip of the front shell at the screen edge near J1 (about x 59–65), and the battery plug. With the paper copy (`./pcb print`) laid on: what lies under J1, under the plug and its wires in front of J1 (x 52–67, y 2–16), and under the two M2 screw heads | Whether J1 and H1/H2 can stay where they are. The screw heads need about 2 mm clear. The plug and the first bend of its wires stand about 4 mm above our board, which leaves about 2.5 mm to the Cardputer's board. The legs' height tells how thick the Kapton over them must be (step 4 of "Putting it together") |
| 3. The battery: its thickness and where it sits | Nothing, if it is the 6 mm its label says |
| 4. Inside M5Stack's back: any ribs or pads that touch the battery. Is the battery stuck to the Cardputer (tape or glue)? | M5Stack's ribs also stopped the battery sliding, and our back has none. If the battery is stuck down, nothing. If not, stick two small foam pads on our board's inner face at the battery's ends, where M5Stack's ribs were, so it can't slide towards H2's screw head or the EXT legs |
| 5. A close look at the hidden row: can a soldering iron reach G3 and G5 from the ends? | The wiring plan |
| 6. The prototype's GPS board: its size, and where the module sits on it | The Test 2 plates (not drawn yet) |
| 7. The cuff plug: push it fully into a loose J2 socket and measure how far its back end stands out from the socket's mouth. Also the socket's height above the board (no longer needed: on the first print, 11 December, the plug comes out fine and the finger scoop helps, so the scoop stays) | Whether the finger scoop (`cuff_scoop`) is needed: the socket's mouth sits 2.7 mm inside the outside of the case, so a plug standing out less than about 5 mm leaves little to pinch, and people pull on the wires instead. The drawing guesses the socket is 6 mm tall (`cuff_h`), because KiCad has no 3D model of it |
| 8. M5Stack's real back: any clips, hooks or a lip along the keyboard edge (answered from M5Stack's model, 30 December: none, only the two tabs on the end walls, now copied) | Both long screws are 18 mm from the screen edge and nothing holds the keyboard edge. That is fine for M5Stack's 8 mm back, but ours is almost three times as deep, so a knock or a twist can lever it open with much more force. The tabs stop it sliding or twisting, but nothing holds this edge down |
| Test 1 (done, 25 Nov) | Nothing: the ADC clock works on G3 (results under Tests) |
| Test 2 | `gps_gap`, and so the thickness |
| Test 3 | The fit of the rim and the battery |
| Test 4 (first printed board; steps 1–2 done, 12 Dec) | Nothing in the case: it checks the board's GSR circuit (results under Tests) |

## Tests

You do the wiring and printing. I prepare the firmware and the test plates, then go through the files you send.

### Test 1: the ADC clock on G3 (confirms the wiring) — passed 25 November

Use the prototype as it is now: ADC board on flywires, fixed 600 kΩ resistor in place of the finger cuffs. As usual, switch the prototype's power on before the Cardputer and off after it.

1. Move the clock flywire from EXT pin 5 (G6) to EXT pin 1 (G3). Pin 1 is in the same row, two holes along from pin 5, at the opposite end from pin 13 (G5). The data wire stays on pin 13 (G5).
2. Plug the Cardputer into the laptop. I flash the current firmware (clock on G3) and read the chip's start-up setting.
3. Unplug USB. Switch the Cardputer off and on 10 times. Each time it should start normally and show a GSR reading (ADC found).
4. Record 3 minutes in GSR Only mode without touching anything, everything on battery as before. I compare the noise with the 21 November recording (about 0.3 nS).
5. Plug USB back in. Check that it starts normally while charging and that I can still flash it.
6. Still on USB, start a recording. I restart the Cardputer from the laptop 10 times while it records, without switching it off (the same way new firmware is flashed). Each time it should start normally and find the ADC. This checks something step 3 can't: there the ADC loses power too. If the Cardputer restarts while it is reading the ADC, and the ADC stays powered, the ADC can get stuck holding its data wire low, and the Cardputer then says "ADC not found" until it is switched off and on. This can happen after a crash, after flashing over USB, or when M5Stack's start-up code briefly wiggles G3 and G5. If the ADC is ever missing, the usual fix is 9 pulses on the clock wire before the bus starts: about 15 lines in [gsr_cardputer.cpp](../../firmware/cardputer/src/gsr_cardputer.cpp).

**Results, 25 November (firmware 453b97f): passed.**

- **Step 2:** the start-up setting (`STRAP_JTAG_SEL`) is off, so the chip ignores G3 when it starts.
- **Step 3:** 10 of 10 starts on battery showed a GSR reading.
- **Step 4:** 600 kΩ, GSR Only, about 3 minutes: noise 0.51 nS with the clock on G3 (`biomap_0082_nodate.csv`). To see whether G3 caused that, the same set-up was recorded again straight after, with the clock flywire back on G6 and a test build: 0.48 nS (`biomap_0083_nodate.csv`). The gap is within the usual spread between recordings, so G3 adds no noise. Both read 1659 nS, with no jumps, no frozen rows and no dip at the SD writes. Both are about twice the 21 November recording (0.26 nS, `biomap_0003_nodate.csv`); that is not G3, and is still unexplained ([noise notes](../../docs/findings/cardputer_gsr_noise_investigation.md), "25 Nov").
- **Step 5:** flashing over USB works, and it starts normally while charging.
- **Step 6:** run from the laptop with the helpers in [hw_test.py](../../firmware/cardputer/tools/hw_test.py): start a GSR Only recording, check the readings, restart in the middle of it. 10 of 10 restarts found the ADC, reading 1000 times a second with no failed reads. The 9-pulse fix isn't needed. These left ten short recordings on the card (`biomap_0084` to `biomap_0093`).
- **Cuffs unplugged:** the reading sits at about 23 nS, not 0. That is normal (a small leftover offset); fingers read in the thousands.

### Test 2: how much gap the GPS needs (decides the thickness)

1. Print small test plates in the plastic the case will use, with legs that hold them above the GPS module: 2 mm thick at 0.5, 2, 3 and 5 mm, and one 1.2 mm thick at 3.8 mm (what the case does over the GPS). I'll draw them to fit the prototype's GPS board.
2. Go outdoors under open sky. Lay the Cardputer flat on something that isn't metal, GPS facing up, running the device test's live readings screen ([firmware/cardputer_test](../../firmware/cardputer_test/README.md), **L** at its start menu) and logging to a laptop on battery.
3. Three minutes each: no plate, then the 5 mm, 3 mm, 1.2 mm-at-3.8 mm, 2 mm and 0.5 mm plates. Then do the whole round twice more. The satellites move, so taking turns keeps the comparison fair.

Send me the log. I compare the signal strength of the four strongest satellites, and the number of satellites used. The case is drawn like the 1.2 mm-at-3.8 mm plate. If that costs real signal against the 5 mm plate, set `gps_gap` back to 5 (2 mm thicker); if 2 mm costs nothing, the case can be 1 mm thinner.

### Test 3: fit

Print the rim test of the version you will use, in the same plastic and on the same printer as the back: `cardputer_back_nylon_rim_test.stl`, `cardputer_back_fdm_v2_rim_test.stl` or `cardputer_back_fdm_v3_rim_test.stl`. It is the battery layer of the new back (6.5 mm) on a 1 mm plate. The plate stands exactly where M5Stack's floor was, so nothing of the Cardputer can be there, and it joins the walls (and, in the nylon version, both screw tubes) into one piece. For the FDM version this test matters most, because PC-ABS and ABS shrink a little as they cool. It takes about an hour instead of several. Try it on the Cardputer with the battery in place. Check that the rim sits flat all round, the battery fits, the EXT socket and headphone socket line up with their openings, and the two screw holes sit over the screw inserts (an M2 screw should go in by hand). Check that the two tabs drop into the notches in the ends of the Cardputer's circuit board. If the rim won't close at an end, that tab is too big: trim it with a knife or a small file. Also check the closed-off strap corner: M5Stack's back was open there from the rim down 3.5 mm, and ours is solid. It must meet the Cardputer's corner without a gap or a bump. Then print the whole back.

### Test 4: the printed board's GSR circuit (first board)

The printed board differs from the prototype in three ways: a better op-amp (U1, OPA2333), 0.1 % resistors, and a capacitor that smooths the 0.5 V (C9). It also has no jumper wires. These checks show whether each change did what it should. Use the finished device: board in the case, cable plugged in, everything on battery, Sound off.

1. **The zero.** Run the calibration wizard, as for any new board. Then open the Calibration screen, which shows "Zero: … cts". On the prototype this was about −313 counts (about 104 nS), almost all of it from the old op-amp's input error. On the printed board it should be under about 10 counts either way. Up to about 25 is still within what the op-amp and the ADC allow. Much more than that means current is leaking into the amplifier's input somewhere on the board.
2. **The noise.** Put a fixed 220 kΩ metal film resistor in the cuff socket, and leave it for 2 minutes after handling it. Record 3 minutes in GSR Only mode without touching anything. I compare the recording with the prototype's 220 kΩ recordings (about 0.5 nS from row to row), and look for the jumps and the once-a-second dip seen on the prototype. The new op-amp on its own should change the row-to-row figure very little, so a clear drop would mean the prototype's wires were adding noise.
3. **Knocks.** Same resistor, a new recording: 30 s untouched, then 20 s of firm fingertip taps about once a second near the keyboard, without pressing any keys (C9 sits right behind it), then 20 s of taps on the back of the case, then 30 s untouched. I look for blips that line up with the taps. C9 is a tantalum part because ceramic capacitors turn knocks into small voltages; this checks that choice.

**Results, 12 December (firmware 664eda2+changes): steps 1 and 2 passed, step 3 still to do.** Full details in [rev_g_first_recordings_2026_12_12.md](../../docs/findings/rev_g_first_recordings_2026_12_12.md).

- **Step 1:** zero −3.7 counts (about 1 nS), against −326 on the prototype. Gain 0.9991, fit r² 1.0000. A second calibration will show how far the zero moves from run to run.
- **Step 2:** 220 kΩ, GSR Only (`biomap_0045_nodate.csv`, 4 minutes) and GPS + GSR (`biomap_0046_2026-12-12_14-17-15.csv`, 3 minutes). Both files clean.
  - Row-to-row wobble 0.51 nS in both. That is the top of the prototype's usual range (0.34–0.47 nS) and twice its best recording (0.23 nS, `biomap_0040_nodate.csv`). There is no clear drop, so the prototype's wires weren't adding noise, and the new op-amp changed it very little, as expected. It is still 20–100 times smaller than a small skin response.
  - No once-a-second dip and no dip on SD writes.
  - The GPS doesn't reach the saved readings. It leaves a small trace inside each 0.1 s window, the same size as on skin, which the averaging removes.
  - One jump only: a blip of about 1.5 nS (0.03%) just before the GPS found its first position. To see whether it repeats, record GPS + GSR on the resistor two or three times, each started before the GPS has a fix.
- **Step 3:** not done yet. In a skin recording (`biomap_0043`), turning the device on the table left the reading smooth, a small accidental version of this test.
- **On skin** (`biomap_0043` and `biomap_0044`, GPS off and on): as smooth as the prototype on skin, with the heartbeat clearly visible.

## Printing

Both versions:

- **On the printer:** floor on the print bed, open side up. No supports are needed. The rounded bottom edges end in a 45° chamfer at the bed, and the step in the EXT wall and the top of the finger scoop slope at 45°. The only bridges are the top of the cuff window (about 10 mm) and, in the FDM version, the skins over the two long screws' head holes (4.4 mm). A powder printer (nylon) needs no bridges at all.
- **After printing, FDM version:** run a 2.5 mm drill by hand through each long screw's hole, from the floor side. It opens the thin skin at the top of the head hole.
- **After printing, nylon version:** nothing to drill. In either version, an M2 screw must slide freely through the hole. If it doesn't, run the 2.5 mm drill through: in a tight hole the screw cuts its own thread into the case, and then it can't pull the case tight onto the Cardputer.
- **The rim test** prints plate down.
- **No metal or carbon in the plastic:** carbon-fibre, "silk", glitter or metallic-look plastics can contain particles that block GPS.

**Nylon version** (`cardputer_back_nylon.stl`), from a print service:

- **Plastic:** Nylon 12, printed by SLS or MJF (for example JLC3DP). This gives the strongest and most accurate part, and copes well with the thin tubes on the long posts.
- **Settings:** the service's own.

**FDM version** (`cardputer_back_fdm_v2.stl`), on a filament printer:

- **Plastic:** PC-ABS or ABS. PETG or ASA also work. Not PLA: it softens at about 55 °C (a sunny car, or a warm battery in a pocket).
- **Printer:** PC-ABS and ABS need an enclosed printer, or the corners lift off the bed as they cool. A brim helps.
- **Shrinking:** they shrink a little as they cool, roughly 0.5 % (about 0.4 mm over the case's 84 mm length). Ask the printer to use their shrinkage setting for the plastic, and print the FDM rim test first (Test 3), because the rim must meet the Cardputer's seam all round.
- **Check the first whole case:** lay a steel ruler on its edge along each long side of the rim, and look for light under it. (The two tabs on the short ends stand 0.8 mm above the rim, so it can't be laid rim down on glass.) A deep box with thin walls can bow inwards along its long sides as it cools, and the rim test is too shallow to show that. The rim must sit flat all round, as M5Stack's does.
- **Settings:** 0.4 mm nozzle, 0.2 mm layers, at least 4 wall lines so every wall prints solid, and solid posts (100 % infill). The walls round the battery (1.2–1.9 mm) are copied from M5Stack's and can't be thicker.
- **What the first print showed (11 December):**
  - **Flow.** The tops of the posts and the edges round their feet had dotted gaps: the printer laid slightly too little plastic. Check the flow setting (also called extrusion multiplier) for this filament, for example with the slicer's flow calibration test. Too little plastic also makes holes come out bigger than drawn. (The insert holes were loose mainly for another reason: they were drawn 3.2 mm, bigger than the 3.0 mm inserts. They are now 2.8 mm.)
  - **Walls.** The top edge of the rim had a zigzag line down its middle. The walls aren't a whole number of lines wide, so the slicer fills the leftover gap with a zigzag. Use the slicer's Arachne setting, which varies the line width so the walls print as solid lines instead ("Perimeter generator: Arachne" in PrusaSlicer, "Wall generator: Arachne" in OrcaSlicer and Bambu Studio; Cura always works this way). The rim is the face that meets the Cardputer, so a smooth top matters there.
  - **Solid posts.** Keep the posts at 100 % infill, as above: the board rests on their tops, and the screws pull on them.
- **Optional:** two M2 plastic spacers, 10 mm long, unthreaded (a plain hole right through), 4 mm across at most. The one chosen for the first test (30 December) is Accu's HPS-4-2.1-10-POM: POM (acetal), 2.1 mm hole, 4 mm across, 10 mm long. POM is stiffer than nylon and doesn't swell in damp air. Aluminium ones of the same size also fit, but need Kapton tape round the part above the board, because they stand near the battery's wires and the 5VI leg. A hex spacer 3.5 mm across its flats also fits (about 4 mm across its corners), but not a 4 mm hex, which is 4.6 mm across its corners, wider than M5Stack's post. Not threaded standoffs. The first print was put together without them (see "Two versions").

## How the files are made

`cardputer_back.scad` is an OpenSCAD drawing (free, text-based). The choices you might change are at its top: `process` (`nylon` or `fdm`), `gps_gap`, `floor_t`, `board_gap`, `ledge`, `screw_len`, `screw_engage`, `board_screw_inserts`, `cuff_scoop`, `gps_pocket`, `gps_floor`. It needs an OpenSCAD build from 2025 or later (`brew install --cask openscad@snapshot` on a Mac); the 2021 release is too old and blocked on recent macOS.

`board.scad` holds what the case needs to know about the circuit board: its edge, its four holes, the cuff socket, and every part as a box of its outline and height. It is written from the board file, so the case and the board can't drift apart. Don't edit it.

In `hardware/`, run:

```
./pcb case
```

It writes `board.scad`, builds both versions' STL files (the back and its rim test, for nylon and for FDM), runs the fit check and the outside check on each version and prints the GPS's distance to the metal in each screw hole (the long screws' heads and the inserts, which sit at the GPS's height). It also draws the two pictures near the top of this page (`cardputer_back_nylon.png`, `cardputer_back_fdm_v2.png`). After changing the board (`./pcb layout cardputer`), run it again.

### How it was checked

- **Fit (every run of `./pcb case`).** OpenSCAD works out where the case overlaps any of these, and the overlap must be empty: the board in its place; the board on its way in from the rim; every part, as a box of its outline and height (6.8 mm for the GPS, 6 mm for the cuff socket, 4.25 mm for J1, 2 mm for small parts); the cable plug in front of J1; the cuff plug through its window; and the two screw heads. On 24 November it came out empty, and again that evening after J1 moved and the lettering was added. To prove the check works, it was run on two deliberately wrong cases: no gap over the GPS, and a 3 mm shelf. Both showed an overlap.
- **Nothing sticks out (every run of `./pcb case`, since 11 December).** OpenSCAD takes away, from the whole case, the shape its outside is drawn as. Whatever is left, apart from the two tabs on the rim, must have no volume. The cut-outs at the cuff end always leave a few flat scraps with no volume, so the check measures volume instead of asking for nothing at all. The check was added after the FDM version's H1 post was found poking through the new rounding along the EXT side (0.19 mm³: 4.9 mm long, 0.3 mm out, in the bottom 0.3 mm). Run on the drawing as it was then, the check fails with 0.19 mm³; after the fix, both versions pass. The fix takes away only those 0.19 mm³: the nylon files and both rim tests came out byte for byte the same.
- **Against M5Stack's back (once, 24 November).** Both backs were cut into slices 0.05–6.4 mm below the rim, and drawn on a 0.05 mm grid. In each slice, the space M5Stack's back leaves for the Cardputer's insides was found by filling inwards from the middle. The new back has no material in that space at any of the 16 depths. As a check, a version with walls 1 mm too thick showed up at once (0.95 mm). M5Stack's model isn't kept in this repository, so this check isn't part of `./pcb case`: repeat it if the top 6.5 mm of the drawing changes.
- **After the review's changes (24 November).** The new top 6.5 mm was compared with the version checked above, in OpenSCAD: it adds no plastic anywhere (a version made 0.2 mm thicker all over showed 690 mm³ at once). The changes there only take plastic away: the slope in the EXT wall and the wider screw holes. Both STL files come out as one piece each.
- **The FDM version (30 November).** Its fit check comes out empty too, with the two spacers in their sockets included. To prove the check sees its thicker posts, it was run with the long posts made 11 mm across: that overlaps C5 beside H4, and the check showed it. With the sockets made 3.9 mm across, too narrow for the spacers, it showed the overlap too. A socket only 0.5 mm deep is refused: the longest spacer that fits would end 0.6 mm under the rim, too far for the screw to tighten against. Compared with the nylon version in OpenSCAD, all the plastic it adds lies under the board, above the floor and inside the shelf, and the only plastic it takes away is the two chimneys above the board and the two spacer sockets. The outside is identical. The nylon version's STL files came out byte for byte the same as before the FDM version was added (until both versions' lettering was changed, below).
- **Both versions from outside (30 November, after the lettering was made the same).** In OpenSCAD, every piece of plastic that differs between the two lies inside the case: at least 2.8 mm in from the outer walls, and on the inside face of the 2 mm floor. Both versions were also drawn from outside from nine angles (the four sides, and the back square-on, tilted three ways and from two corners below) and compared pixel by pixel: none differed. The back seen square-on can't show lettering (the bottom of a groove is the same colour as the face round it), so the check was proved with the tilted views: they show the old lettering against the new at once, as 1,000–1,700 differing pixels.
- **Printing check of the FDM version (30 November).** The STL was cut into slices every 0.2 mm, as a slicer does, and each slice was drawn on a 0.1 mm grid. The check looked for three things: surfaces facing down at more than 45° (which would print in mid-air), plastic thinner than 1 mm, and gaps narrower than 0.6 mm (which the printer would fill). The only downward faces are the planned bridges: the cuff window (9.8 mm), the covers over the two screw-head holes (4.4 mm), and the tops of the lettering and GPS outline grooves. The thinnest plastic is the 1.2 mm strip at the bottom of the EXT wall, copied from M5Stack's back. With the first font, the lettering had strokes narrower than 0.6 mm; with the new font there are none. To prove the check works, it was run on the nylon version too, and it found that version's 0.8 mm chimneys at both posts.
- **The changes since the first FDM print (11 December).** Each back was compared in OpenSCAD with the same version as first printed (`cardputer_back_fdm_v1.stl` for FDM). **FDM:** plastic added is 35.5 mm³ in the floor's outer 0.4 mm, where the lettering was, and 23.1 mm³ in the two insert holes (now a 2.6 mm hole 3.2 mm deep with a 2.4 mm hole below it, instead of a 3.2 mm hole 4 mm deep); nothing anywhere else. Plastic taken away is 121 mm³ from the bottom 3 mm along the EXT side (the rounding), 2.7 mm³ at 6.9–7.2 mm up in the two long posts (the covers, so the holes are open), and 12 mm³ as a sliver under 0.02 mm thick on the outer walls, where the outside's slope now starts 3 mm up instead of 1 mm, as it already did on the keyboard side. Cut across at the middle, the plastic at the rounded corner is at least 2.0 mm thick. **Nylon:** 23.1 mm³ added in the two insert holes (the same change as in the FDM version); taken away, the same two covers and the same rounding (136.1 mm³ in all). Faces pointing down more steeply than 45° (which print in mid-air): in the first print, the covers over the head holes (30 mm²), the cuff window's top and the grooves on the outside; in the new FDM back, the 1 mm rings at the top of the head holes (21 mm²), the cuff window's top and the GPS outline's groove. The fit check comes out empty for both versions. The nylon rim test is byte for byte the same as before; the FDM rim test differs from the first print's only by the same thin sliver on its outer walls (2.2 mm³).
- **The two tabs (30 December).** Compared in OpenSCAD with the files before the change, both backs and both rim tests gained only the two tabs (2.4 mm³ in all) and lost nothing. The tabs lie wholly inside the shape of M5Stack's own, and don't touch the top half in M5Stack's model. All four files are still one piece each. In the first photo, the notches measure about 2.1 mm along the edge and 1.5 mm deep, with inner corners rounded by about 0.4 mm and their centres within about 0.3 mm of the tabs'.
- **The skin and the insert holes (30 December).** The FDM back was compared with the first print again. Added: the lettering's grooves filled in (35.5 mm³), the smaller insert holes (17.7 mm³) and the two tabs (2.4 mm³). Taken away: the rounding along the EXT side and the sliver on the outer walls (133 mm³ in all). Nothing else, so the long screws' holes are as first printed. The 11 December entry above describes the drawing before this.
- **Version 3 (31 December).** Compared in OpenSCAD with version 2, it gained 159.8 mm³, all of it inside the old EXT opening, and lost nothing. It is one closed piece, and it passes the same fit and outside checks. The version 2 and nylon files didn't change by a single byte. M5Stack's own back has no wall there, so its model can't show whether anything besides the socket is in the way. The photos show only the socket and its glue.
- **After the strap corner was closed (24 November, evening).** This does add plastic to the top 6.5 mm, but only on the outside of that one corner, where M5Stack's back was open. The check above only looks at the space inside the walls, so it can't see this. Test 3 shows whether any part of the Cardputer's top half comes down into that corner.

## Files here

- `cardputer_back.scad`: the drawing.
- `board.scad`: the board's numbers, written by `./pcb case`.
- `cardputer_back_nylon.stl`: the back for a nylon print service (SLS or MJF), ready to send.
- `cardputer_back_fdm_v2.stl`: the back for a filament printer in PC-ABS, ready for the slicer.
- `cardputer_back_fdm_v3.stl`: the same without the EXT opening, for a Cardputer whose EXT socket has been cut off.
- `cardputer_back_fdm_v1.stl`: the FDM back as first printed (11 December), before the changes listed near the top. Kept for comparison, and it can be printed again as it was; not made by `./pcb case`.
- `cardputer_back_nylon_rim_test.stl`, `cardputer_back_fdm_v2_rim_test.stl`, `cardputer_back_fdm_v3_rim_test.stl`: each version's battery layer on a 1 mm plate, for Test 3.
- `cardputer_back_nylon.png`, `cardputer_back_fdm_v2.png`, `cardputer_back_fdm_v3.png`: pictures of each version, drawn by `./pcb case`.
- `stress/`: a stress model that compares case designs by how far they give when pulled ([how to run it, and what it showed](stress/README.md)).
- `closed_lid_idea.md`, `closed_lid_idea.png`: an idea for a lid over the screen and keys, so the device needs no separate waterproof case ([write-up and drawing](closed_lid_idea.md)). Its 3D drawing is in `closed_lid/`. Parked; not for printing.
- `viewer.html`: the case, board, screws and inserts in 3D. Open it in a browser ([online copy](https://softhook.github.io/BioMapping/hardware/case/viewer.html); GitHub's own file page only shows the code). It has buttons for set views (back, side, cuff end, inside, board), can show the case see-through, and can load another STL file. **Case Only** shows the printed back on its own, with its size. **Case** chooses the back: FDM version 1, 2 or 3, or nylon. **Board** chooses rev G or rev H. With version 3, the Cardputer is drawn with its EXT socket cut off. **Cable** shows the wires for the chosen case and board; their paths are a sketch, and the EXT pads' places are read from the photos. Side Fit (see-through) shows the difference best: the posts under the board, and the nylon version's tubes above it. The FDM versions are shown without spacers. The case models and the pictures of the boards are stored inside the page, so they don't change when `./pcb case` or `./pcb layout` runs. The Cardputer's top half (shell, keys, screen bezel, Stamp module) is M5Stack's own model (`Cardputer-Adv.stl`, MIT licence, © M5Stack), also stored inside the page; the screen and its picture are added. After changing the case drawing or the board, store the new models and pictures in the page again (until then, **Load .stl** shows a new STL, but on its own: without the board, the screws or the Cardputer).
- `IMG_20261123_145254345_HDR.jpg`, `IMG_20261123_145307462_HDR.jpg`: the Cardputer ADV with its back removed, showing the battery, the EXT legs and their labels.
- `adv3.stl`: see the licence note above. Ignored by git.
