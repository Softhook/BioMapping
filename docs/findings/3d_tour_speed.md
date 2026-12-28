# 3D tours: what was fixed, and what is still open

**Written:** 2026-12-28 · **Scope:** how smoothly the Replay Tour and the
Hotspot Tour move in the visualiser's 3D view.

## What was fixed

| Fix | Before | After |
|---|---|---|
| Cheaper see-through wall | 38–39 pictures a second in full screen, over half of them late | 60, none late |
| Moving the mouse over the 3D view | 46–50 a second | 60 |
| Hotspot Tour flights | up to 237° a second, leaps of up to 308 m | at most 65° a second, no leaps |
| Replay clock | up to 15 ms wrong per picture | follows each picture's own time |
| Growing end of the wall | missing in 1 picture in 5 | missing in fewer than 1 in 100 |

Measured on walk 0112 on a MacBook Air (60 Hz screen), in Chrome without a
visible window, with made-up map pictures.

**What looks different**

- Where two walls overlap, the front one hides the back one. Their colours used
  to mix. In a replay the newest wall is painted on top instead, because old
  wall is fading away.
- Red peak circles behind a wall are hidden. Stars and labels still show.
- The parts of the RF cloud and the 3D buildings behind a wall are hidden too.
- The pointer turns into a hand once it rests on a peak for a tenth of a second,
  and not during a running tour. Clicking a peak works as before.

## Still open

1. **Look at both tours yourself**, in full screen, with real satellite
   pictures. That has not been done.
2. **RF cloud during a replay.** The cloud and the wall can swap places: the foot
   of the wall is suddenly in front of the cloud, or behind it. This happened 4
   times in walk 113. Glass buildings probably do the same (not tested). Outside a
   replay the order is right.
   *Cause:* Cesium draws see-through layers in order of their distance, and in a
   replay the wall is one of them (`translucent: replay` in
   [`track_wall.mjs`](../../visualiser/src/map/globe3d/track_wall.mjs)).
   *Tried:* letting the near wall hide things in a replay too, newest piece drawn
   first. That stops the swap, but almost faded wall then cuts holes in the cloud.
   *Next idea:* draw the replay wall before the other see-through layers without
   letting it hide them. Cesium has no setting for that, so the wall's
   `getRenderState` would have to be replaced.
3. **The flight back to the overview** when a tour ends still crawls, whips and
   can leap. The two flight settings used in
   [`hotspot_tour.mjs`](../../visualiser/src/map/globe3d/hotspot_tour.mjs)
   (`easingFunction`, `maximumHeight`) would fix it in `flyToTrack`
   ([`navigation.mjs`](../../visualiser/src/map/globe3d/navigation.mjs)).
4. **The 360° orbit** turns by a fixed amount per picture, so late pictures make
   it uneven, and a 120 Hz screen would turn it twice as fast. Read in the code
   (`startOrbit` in `navigation.mjs`), not measured.
5. **Six GSR controls redraw the whole map path for nothing** when the map shows
   the normal GSR colours: Artefact Removal, Smoothing Low-Pass, Gait Filter,
   Repair Sensor Disconnects, Baseline Method and Tonic Baseline Window
   ([`ui.mjs`](../../visualiser/src/ui/ui.mjs)). For Tonic Baseline Window that is
   about 40% of the work in each slider step.

**When showing a tour, plug the laptop in.** At 20% battery Chrome's Energy Saver
cuts every page to 30 pictures a second.
