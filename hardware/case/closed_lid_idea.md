# Idea: a closed lid over the Cardputer

**Status (30 December 2026): an idea, parked for now.** Nothing has been printed or agreed for printing. The drawing uses the real sizes of the Cardputer and our board, but it is not a finished design.

![Idea drawing: the closed device, the lid open, a cut across it, and how the lid goes on](closed_lid_idea.png)

## Why

On a walk the device now travels inside a separate waterproof case, because the Cardputer's screen, keys and sockets are open to the rain. A lid over that side would make one closed object. If it also feels good in the hand, the separate case isn't needed.

## What it is

- **A rounded lid over the screen and keys.** The rounded side settles into your palm, so the GPS side naturally faces up.
- **One plain, closed shape.** No window, and no way to press the keys through it.
- **About 90 × 62 × 38 mm**, against 84 × 54 × 31.5 mm now.
- **A new case as well as a lid.** The case walls need to be thicker to hold the slots and magnets, so the lid won't fit the backs we have now.

## How it goes on and off

1. With the screen side up, hook the lid's three tongues into the slots along the keyboard side of the case.
2. Swing the lid down.
3. Two pairs of small magnets on the screen side pull it shut.

To open it, put your thumb in the dip on the screen side and lift. The lid comes right off.

While the lid is on, a soft strip inside it presses the Cardputer's keyboard edge down. That edge has no screws, and it is the weak spot of the present case (see [the stress model](stress/README.md)).

## What we decided

| Question | Decision |
|---|---|
| Shape | Rounded for the palm. A slim flat lid and one with a hand strap were also sketched |
| Starting and stopping | Take the lid off |
| Notes during a walk | None. This lid doesn't fit with the plans for [typed notes](../../docs/cardputer_notes.md) or voice clips |
| Window over the screen | None |
| Microphone | Given up. The main firmware doesn't use it today |

## What it changes in use

- **Sounds are quieter.** If you press Enter before the GPS is ready, the recording starts by itself later, and a tune tells you so. You need to hear that tune with the lid on, so the lid has three slots by the speaker. `GSR Audio` would be quieter too.
- **You can't see that it is recording** without taking the lid off.
- **Charging and the side buttons** need the lid off.
- **Damp gets trapped too.** After rain, or in sweaty hands, take the lid off and let everything dry.
- **Lids can get lost or mixed up.** Make them all the same, so any lid fits any device.
- **A hard drop could knock the lid off.** The Cardputer itself stays screwed to the case.

Some things get better: no keys pressed by accident, a protected screen, and a simple object that is easy to wipe clean between people.

We don't expect trouble with heat (it uses about 0.2 W on a walk), with Bluetooth, or with the GPS, which faces the other way. None of this has been tested.

## Rain

Aim for rainproof, not waterproof. It should cope with rain, but not with being dropped in a puddle.

- The edge of the case overlaps the lid like a small roof, so with the GPS side up, water runs off.
- The two screw holes in the case need plugs.
- The cuff socket stays open, with the plug set back about 5 mm. This is the likeliest place for water to get in.
- The speaker slots are low on the side, but they are still openings.

## What was checked

This was checked in the 3D drawing only:

- The closed lid doesn't touch the case or M5Stack's model of the Cardputer's front and keys.
- The lid was tried at 13 angles, from 25° open to nearly shut. It was clear at 12 of them. At 15° a tongue scraped the Cardputer's edge by about 0.1 mm, so the tongues need a little more room.
- The lid is about 20 cm³ of plastic, which is roughly 22 g.

## Still to work out

- **The cuff plug.** Can you still push it in and pull it out when it sits 5 mm deeper?
- **The headphone and EXT openings.** The drawing closes both. Headphones would need an opening with a plug.
- **The magnets.** Which size, how strong, and whether they bother the GPS. They are drawn as 10 × 2 × 2 mm.
- **The tongues.** They are only about 1 mm thick, and could snap if they are printed in the wrong direction.
- **The seal.** Is the overlapping edge enough, or does it need a soft ring?
- **The case itself.** The drawing leaves out the posts, screws and supports inside.

## If we pick this up again

1. **Try the size first.** Cut a block of foam or stacked cardboard to 90 × 62 × 38 mm, round one side, and carry it on a walk. If it isn't comfortable, the rest doesn't matter.
2. Print a small test piece with one tongue, one slot and one pair of magnets.
3. Only then draw the full case and lid.

This lid would replace the other idea for holding the keyboard edge, a small fixed hook on the case. If the lid is dropped, the hook is still worth doing. With the hook, the case needs no extra ribs or spacers.

The 3D drawing is [closed_lid/closed_lid.scad](closed_lid/closed_lid.scad). It opens in OpenSCAD, and the notes at its top say how to switch between views.

The Cardputer's shape in the drawing comes from [M5Stack's own 3D model](https://github.com/m5stack/M5_Hardware) (MIT licence, © M5Stack).
