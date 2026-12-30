# Stress model for the printed back

`stress.py` compares case designs by how far they give: the seam between the case and the Cardputer, the floor and the long side, each pulled or pushed with about 2 kg while the two long screws are done up. Use it before a print, to see whether a change really makes the case firmer.

## Running it

It needs Python 3.9 or later with numpy and scipy. Once:

```
python3 -m venv ~/.venvs/case-stress
~/.venvs/case-stress/bin/pip install numpy scipy
```

Then, in this folder:

```
~/.venvs/case-stress/bin/python stress.py ../cardputer_back_fdm_v2.stl another_design.stl
~/.venvs/case-stress/bin/python stress.py --check     # test the sums against a textbook beam
```

Each new STL takes about 20 seconds. The slow part is kept in `hardware/out/stress/` (not in git), so running the same STL again with other choices takes a second or so. To make an STL of a trial design without touching the real files, use OpenSCAD's `-D` option: `openscad -o trial.stl --export-format binstl -D 'process="fdm"' -D floor_t=2.4 ../cardputer_back.scad`.

| Choice | What it does |
|---|---|
| `--screw 30 60 100` | How hard each long screw pulls, in newtons. 60 is a guess at moderately tight |
| `--hook` | The case hooks over the Cardputer's keyboard edge (0.1 mm of play under the lip) |
| `--spacer-gap 0.1` | How far a spacer ends under the rim. Every design is shown without and with spacers |
| `--seat 6.9`, `--rim 19.9` | The heights of the screws' heads and of the rim. OpenSCAD prints both when it draws the case: give the new ones if a design changes them |

## What the columns mean

- **lift at H4:** how far the post beside the EXT legs is pulled up as the screws tighten. The floor bends with it, towards the battery.
- **seam opens:** the widest gap at the rim when the case is pulled away from the Cardputer, at the middle of the keyboard edge, at its corner by the cuff plug, or at the EXT corner on that same side.
- **floor press, side squeeze:** how far the floor and the long side give under a thumb.

## How far to trust it

Good for comparing designs. Don't read the numbers as exact.

- The plastic is taken as solid PC-ABS, equally strong in every direction. A real print is a little softer, and weaker between its layers. The model says how far things bend, not when they break.
- The Cardputer is taken as rigid, and our board is left out (it would stiffen the case a little).
- The case above the rim is left out: a hook is only a yes-or-no choice, not its real shape.
- Friction is left out, so it says nothing about the case sliding sideways.

It was checked in three ways (30 December 2026). A flat strip bends within 2 % of the textbook value (`--check`). An earlier version, solved in a completely different way and with blocks half as tall, gave the same answers for version 2 (0.62 mm at the keyboard corner without spacers, 2.26 with). Every run also checks that the screws' pull all arrives at the rim and the spacers, and stops if it doesn't. It has not been compared with a real case on a scale.

## What it showed (30 December 2026)

Seam opening at the keyboard corner, in mm, with the screws at 60 N:

| Design | No spacers | Spacers |
|---|---|---|
| Version 2 | 0.62 | 2.25 |
| Hook design, hook not counted, no ribs | 0.58 | 1.97 |
| The same with three big ribs inside the floor | 0.21 | 0.35 |
| Hook, no ribs | 0.12 | 0.12 |
| Hook and the big ribs | 0.12 | 0.12 |

- **The hook does the work.** With it, ribs make no difference at the keyboard edge. The 0.12 mm is mostly the play under the lip.
- **Spacers loosen the seam** unless the floor is very stiff: the screws press on them instead of closing the rim. With the hook and no ribs, the EXT corner opens 0.44 mm with spacers and 0.05 without.
- **Ribs only stop the floor lifting** as the screws tighten (0.14 mm instead of 0.57). Short stubs from the posts to the EXT wall barely help (0.49).

The hook and rib designs were trial drawings, not in this repository.
