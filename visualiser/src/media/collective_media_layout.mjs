// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Spatial layout for photos and voice notes in Collective view.
 *
 * Items recorded inside an Arousal Place orbit that place's boundary in a
 * non-overlapping halo, sorted by their true direction from the place centre
 * so legs stay short and don't cross. Items outside any place ("corridor"
 * items) use a 360° multi-ring standoff search that avoids both the place
 * halos and other pins. At very close street zoom, place halos smoothly
 * release back toward each item's exact walk point.
 *
 * Given the layout before (`opts.previous`), every pin keeps its spot beside
 * its place. Only one that touches another pin moves, into room that is free,
 * so that a move never sets off the next (see `standPins`).
 *
 * Pure geometry module: no DOM and no Leaflet, so it can be unit-tested
 * directly.
 */

import { GeoUtils } from '../gps/geo_utils.mjs';

/**
 * @typedef {{
 *   key: string,
 *   type: 'photo'|'audio',
 *   lat: number,
 *   lon: number,
 *   x: number,
 *   y: number,
 * }} LayoutMediaEntry
 *
 * @typedef {{
 *   label: string,
 *   lat: number,
 *   lon: number,
 *   x: number,
 *   y: number,
 *   radiusPx: number,
 *   ringsPx?: Array<Array<{x: number, y: number}>>,
 *   footprintRadiusM: number,
 * }} LayoutPlace
 *
 * @typedef {{
 *   dx: number,
 *   dy: number,
 *   stemDx: number,
 *   stemDy: number,
 *   size: number,
 *   mode: 'halo'|'corridor'|'released',
 *   placeLabel: string|null,
 *   slot: Slot,
 *   releasedSlot: Slot|null,
 * }} PlacedPinLayout
 *
 * @typedef {{ang: number, ring: number}} Slot
 *   Where a pin stands, in terms that hold at every zoom: how many rings out,
 *   and its direction. For a pin at an Arousal Place that is the turn away
 *   from its ideal direction; for one beside its own spot, the direction.
 *
 * @typedef {{px: number, py: number}} Spot
 * @typedef {{px: number, py: number, size: number, key?: string}} Obstacle
 *
 * @typedef {{
 *   key: string,
 *   size: number,
 *   discs: Array<{x: number, y: number, r: number}>,
 *   was: Slot|null,
 *   held?: boolean,
 *   at: (slot: Slot) => Spot,
 *   drawnAt?: (spot: Spot) => Spot,
 *   slots: () => Slot[],
 *   first: (obstacles: Obstacle[]) => Slot,
 *   away: (slot: Slot) => number,
 * }} PinToStand
 *   One pin for `standPins`. `at`: where a slot is on screen; `drawnAt`: where
 *   the pin is drawn when that is elsewhere; `first`: its best free slot;
 *   `away`: how far (px) a slot is from where the pin would like to be;
 *   `held`: keep `was` whatever it touches.
 */

const ANGLES_16 = Array.from(
  { length: 16 },
  (_, i) => (i * Math.PI * 2) / 16 - Math.PI / 2,
);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Exact distance along the ray from `(place.x, place.y)` at angle `ang` to the
 * outer edge of the drawn Arousal Place polygon (`place.ringsPx`). Falls back
 * to `place.radiusPx` when no rings are given.
 *
 * @param {LayoutPlace} place
 * @param {number} ang
 * @returns {number}
 */
export function boundaryDistAtAngle(place, ang) {
  const rings = place.ringsPx;
  if (!Array.isArray(rings) || !rings.length) return place.radiusPx || 0;

  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  let maxT = -1;

  for (const ring of rings) {
    const len = ring?.length ?? 0;
    if (len < 2) continue;
    for (let i = 0; i < len; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % len];
      const sx = b.x - a.x;
      const sy = b.y - a.y;
      const denom = cosA * sy - sinA * sx;
      if (Math.abs(denom) < 1e-9) continue;
      const rx = a.x - place.x;
      const ry = a.y - place.y;
      const t = (rx * sy - ry * sx) / denom;
      const u = (rx * sinA - ry * cosA) / denom;
      if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6 && t > maxT) {
        maxT = t;
      }
    }
  }

  return maxT >= 0 ? maxT : place.radiusPx || 0;
}

/**
 * True when a pin of `size` centred at (cx, cy) touches a placed pin
 * (`obstacles`, squares) or a place's drawn area (`discs`, circles).
 */
function overlapsObstacles(cx, cy, size, obstacles, pad, discs = []) {
  const half = size / 2 + pad;
  for (const d of discs) {
    if (Math.hypot(cx - d.x, cy - d.y) < d.r + half) return true;
  }
  for (const o of obstacles) {
    const oh = o.size / 2 + pad;
    if (Math.abs(cx - o.px) < half + oh && Math.abs(cy - o.py) < half + oh) {
      return true;
    }
  }
  return false;
}

// Turns (15° steps) and rings a halo pin may step aside by, nearest first.
const HALO_TURNS = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8].map(
  (k) => (k * Math.PI) / 12,
);
const HALO_RINGS = 6;
const HALO_SLOTS = Array.from({ length: HALO_RINGS }, (_, ring) =>
  HALO_TURNS.map((ang) => ({ ang, ring })),
).flat();

/**
 * The slots of a pin on a place's halo. The ideal one is straight out from
 * the place at `idealAng`; when a neighbouring place's halo is in the way, the
 * nearest free one on or just outside the orbit.
 */
function haloSlots(place, idealAng, opts) {
  const { minOrbitR, clearancePx, size, pad, ringStep, discs } = opts;
  const ringDelta = Math.round(ringStep * 0.85);
  // Each direction's orbit is found once, not for all 6 rings.
  const orbits = new Map();
  const orbitAt = (turn) => {
    let r = orbits.get(turn);
    if (r === undefined) {
      r = Math.max(
        boundaryDistAtAngle(place, idealAng + turn) + clearancePx,
        minOrbitR,
      );
      orbits.set(turn, r);
    }
    return r;
  };
  const at = ({ ang, ring }) => {
    const r = orbitAt(ang) + ring * ringDelta;
    return {
      px: place.x + Math.cos(idealAng + ang) * r,
      py: place.y + Math.sin(idealAng + ang) * r,
    };
  };
  const homeSpot = at({ ang: 0, ring: 0 });
  return {
    at,
    slots: () => HALO_SLOTS,
    first(obstacles) {
      for (let ring = 0; ring < HALO_RINGS; ring++) {
        for (const ang of HALO_TURNS) {
          const { px, py } = at({ ang, ring });
          if (!overlapsObstacles(px, py, size, obstacles, pad, discs)) {
            return { ang, ring };
          }
        }
      }
      return { ang: 0, ring: HALO_RINGS };
    },
    away(slot) {
      const a = at(slot);
      return Math.hypot(a.px - homeSpot.px, a.py - homeSpot.py);
    },
  };
}

/**
 * Pin diameters in screen pixels at Leaflet zoom `z`. Compact at neighbourhood
 * overview so more of the map shows through; richer when zoomed in.
 * @param {number} zoom
 */
function collectivePinSizes(zoom) {
  const z = Number.isFinite(zoom) ? zoom : 16;
  const photo = Math.round(clamp(30 + (z - 14) * 3.5, 30, 44));
  const audio = Math.round(photo * 0.78);
  return { photo, audio };
}

const STANDOFF_RINGS = 7;
const STANDOFF_SLOTS = Array.from({ length: STANDOFF_RINGS }, (_, ring) =>
  ANGLES_16.map((ang) => ({ ang, ring })),
).flat();

/**
 * The slots of a pin that stands off from its own spot: 16 directions, 7 rings
 * out. The first choice is close by, away from the crowd, and not on top of
 * another item's spot.
 */
function standoffSlots(entry, allEntries, opts) {
  const { minStandoff, ringStep, pad, size, discs = [] } = opts;
  const radius = (ring) => minStandoff + ring * ringStep;
  const at = ({ ang, ring }) => ({
    px: entry.x + Math.cos(ang) * radius(ring),
    py: entry.y + Math.sin(ang) * radius(ring),
  });

  const first = (obstacles) => {
    // Pre-filter nearby anchors once per entry (avoids O(112 × N²) inner scans)
    // and use squared distances instead of Math.hypot inside the candidate loop.
    let cxSum = 0;
    let cySum = 0;
    let cCount = 0;
    const nearAnchors = [];
    const nearSq = 72 * 72;
    const coverRangeSq = (radius(STANDOFF_RINGS) + size) ** 2;
    for (const other of allEntries) {
      const dx = other.x - entry.x;
      const dy = other.y - entry.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < nearSq) {
        cxSum += other.x;
        cySum += other.y;
        cCount++;
      }
      if (other !== entry && dSq < coverRangeSq) {
        nearAnchors.push(other);
      }
    }
    const outwardAngle =
      cCount > 1
        ? Math.atan2(entry.y - cySum / cCount, entry.x - cxSum / cCount)
        : Math.PI / 2;

    let best = null;
    let bestScore = Infinity;
    const coverSq = (size * 0.55) ** 2;

    for (let ring = 0; ring < STANDOFF_RINGS; ring++) {
      const r = radius(ring);
      for (const ang of ANGLES_16) {
        const { px, py } = at({ ang, ring });
        if (overlapsObstacles(px, py, size, obstacles, pad, discs)) continue;

        const angDiff = Math.abs(
          Math.atan2(
            Math.sin(ang - outwardAngle),
            Math.cos(ang - outwardAngle),
          ),
        );
        let anchorCover = 0;
        for (const other of nearAnchors) {
          const dx = px - other.x;
          const dy = py - other.y;
          if (dx * dx + dy * dy < coverSq) anchorCover += 32;
        }
        const score = r + angDiff * 12 + anchorCover;
        if (score < bestScore) {
          bestScore = score;
          best = { ang, ring };
        }
      }
      if (best && bestScore < radius(ring + 1) + 36) break;
    }
    return best ?? { ang: outwardAngle, ring: STANDOFF_RINGS };
  };

  return {
    at,
    slots: () => STANDOFF_SLOTS,
    first,
    away: ({ ring }) => radius(ring),
  };
}

// A pin goes back to a better slot only when that brings it this much nearer,
// in pin widths.
const WORTH_MOVING = 1.5;

/**
 * Choose a slot for every pin. One with a slot already keeps it until it
 * really touches another pin or a place. Then it, and only it, goes to the
 * nearest slot with room to spare; with none free it stays where it is. A pin
 * that had to go far comes back once there is room.
 *
 * `obstacles` are pins already standing; each pin is added as it is placed.
 * @param {PinToStand[]} pins
 * @param {Obstacle[]} obstacles
 * @param {number} pad - room to spare, in pixels
 * @returns {Map<string, Slot>}
 */
function standPins(pins, obstacles, pad) {
  /** @type {Map<string, Slot>} */
  const slots = new Map();
  const isFree = (pin, { px, py }, room) =>
    !overlapsObstacles(px, py, pin.size, obstacles, room, pin.discs);
  const stand = (pin, slot) => {
    slots.set(pin.key, slot);
    const spot = pin.at(slot);
    const { px, py } = pin.drawnAt?.(spot) ?? spot;
    obstacles.push({ px, py, size: pin.size, key: pin.key });
  };

  /** The free slot that is the least way from `from`; `from` if none is. */
  const nearest = (pin, from) => {
    const at = pin.at(from);
    let best = from;
    let bestCost = Infinity;
    for (const slot of pin.slots()) {
      const spot = pin.at(slot);
      const cost =
        Math.hypot(spot.px - at.px, spot.py - at.py) + pin.away(slot) / 2;
      if (cost < bestCost && isFree(pin, spot, pad)) {
        bestCost = cost;
        best = slot;
      }
    }
    return best;
  };

  for (const pin of pins) {
    if (pin.was && (pin.held || isFree(pin, pin.at(pin.was), 0))) {
      stand(pin, pin.was);
    }
  }

  for (const pin of pins) {
    if (slots.has(pin.key)) continue;
    stand(pin, pin.was ? nearest(pin, pin.was) : pin.first(obstacles));
  }

  // Better slots, for pins that touch something still or are far out. One
  // pin's move can make room for another, so look again until none moves.
  for (let round = 0; round < 8; round++) {
    let moved = false;
    for (const pin of pins) {
      if (!pin.was || pin.held) continue;
      const now = slots.get(pin.key);
      const worth = pin.away(now) - pin.size * WORTH_MOVING;
      const i = obstacles.findIndex((o) => o.key === pin.key);
      const [own] = obstacles.splice(i, 1);
      let slot = now;
      if (!isFree(pin, pin.at(now), 0)) {
        slot = nearest(pin, now);
      } else if (worth > 0) {
        const back = pin.first(obstacles);
        if (pin.away(back) < worth && isFree(pin, pin.at(back), pad)) {
          slot = back;
        }
      }
      if (slot === now) {
        obstacles.splice(i, 0, own);
      } else {
        stand(pin, slot);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return slots;
}

/**
 * Spread sorted angles (radians, circular) just enough that neighbours are at
 * least `sep` apart, moving each as little as possible so a pin stays on the
 * side of the place where it was recorded.
 * @param {number[]} angs sorted ascending
 * @param {number} sep
 * @returns {number[]}
 */
export function spreadAngles(angs, sep) {
  const n = angs.length;
  const out = angs.slice();
  if (n < 2) return out;
  for (let iter = 0; iter < 60; iter++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const gap = j === 0 ? out[0] + Math.PI * 2 - out[i] : out[j] - out[i];
      if (gap < sep - 1e-6) {
        const push = (sep - gap) / 2;
        out[i] -= push;
        out[j] += push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}

/**
 * Compute screen-space pin offsets and stem vectors for all Collective media.
 *
 * @param {LayoutMediaEntry[]} entries
 * @param {LayoutPlace[]} places
 * @param {{zoom?: number, unpackMinZoom?: number, unpackFullZoom?: number,
 *   previous?: Map<string, PlacedPinLayout>, hold?: boolean}} [opts] -
 *   `previous`: the layout as drawn now, for pins to keep their spots; `hold`:
 *   they keep them even when they touch
 * @returns {Map<string, PlacedPinLayout>}
 */
export function computeCollectiveMediaLayout(entries, places = [], opts = {}) {
  /** @type {Map<string, PlacedPinLayout>} */
  const result = new Map();
  if (!entries?.length) return result;

  const zoom = Number.isFinite(opts.zoom) ? opts.zoom : 16;
  const unpackMinZoom = opts.unpackMinZoom ?? 18.25;
  const unpackFullZoom = opts.unpackFullZoom ?? 19.75;
  const { photo: photoSize, audio: audioSize } = collectivePinSizes(zoom);
  const pad = 5;
  const minStandoff = Math.max(22, Math.round(34 - (zoom - 15) * 3));
  const ringStep = Math.round(photoSize * 0.8);
  const sizeOf = (entry) => (entry.type === 'photo' ? photoSize : audioSize);
  const previous = opts.previous ?? new Map();

  const releaseT =
    unpackFullZoom > unpackMinZoom
      ? clamp((zoom - unpackMinZoom) / (unpackFullZoom - unpackMinZoom), 0, 1)
      : 0;

  // 1. Assign each item to its nearest Arousal Place within that place's footprint.
  /** @type {Map<string, LayoutMediaEntry[]>} */
  const byPlace = new Map();
  /** @type {LayoutMediaEntry[]} */
  const corridor = [];

  for (const entry of entries) {
    let bestPlace = null;
    let bestDist = Infinity;
    for (const p of places) {
      const d = GeoUtils.distanceMeters(entry.lat, entry.lon, p.lat, p.lon);
      const limit = p.footprintRadiusM > 0 ? p.footprintRadiusM : 35;
      if (d <= limit && d < bestDist) {
        bestDist = d;
        bestPlace = p;
      }
    }
    if (bestPlace) {
      let arr = byPlace.get(bestPlace.label);
      if (!arr) {
        arr = [];
        byPlace.set(bestPlace.label, arr);
      }
      arr.push(entry);
    } else {
      corridor.push(entry);
    }
  }

  // Pre-compute exact-point radial standoffs only for halo items when deep-zoom
  // release is active (corridor items never use them).
  /** @type {Map<string, {slot: Slot, px: number, py: number}>} */
  const released = new Map();
  if (releaseT > 0 && byPlace.size > 0) {
    const pins = [...byPlace.values()]
      .flat()
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((entry) => {
        const size = sizeOf(entry);
        return {
          key: entry.key,
          size,
          discs: [],
          was: previous.get(entry.key)?.releasedSlot ?? null,
          held: opts.hold,
          ...standoffSlots(entry, entries, {
            minStandoff,
            ringStep,
            pad,
            size,
          }),
        };
      });
    const slots = standPins(pins, [], pad);
    for (const pin of pins) {
      const slot = slots.get(pin.key);
      released.set(pin.key, { slot, ...pin.at(slot) });
    }
  }

  const discsOf = places.map((p) => ({
    label: p.label,
    x: p.x,
    y: p.y,
    r: p.radiusPx || 0,
  }));
  /** @type {PinToStand[]} */
  const pins = [];
  /** @type {Map<string, (slot: Slot) => PlacedPinLayout>} */
  const layoutOf = new Map();

  // 2. Place-anchored halos: orbit each place's boundary in angle order.
  for (const place of places) {
    const group = byPlace.get(place.label);
    if (!group?.length) continue;

    const sorted = group
      .map((entry) => ({
        entry,
        trueAng: Math.atan2(entry.y - place.y, entry.x - place.x),
      }))
      .sort(
        (a, b) =>
          a.trueAng - b.trueAng || a.entry.key.localeCompare(b.entry.key),
      );

    const n = sorted.length;
    const minOrbitR =
      n > 1 ? (n * (photoSize + pad * 2 + 4)) / (Math.PI * 2) : 0;
    const clearancePx = photoSize * 0.56 + 10;
    // Each pin keeps its true direction from the place, moved only as far as
    // needed to leave room for its neighbours on the orbit.
    const meanEdge =
      sorted.reduce((s, it) => s + boundaryDistAtAngle(place, it.trueAng), 0) /
      n;
    const orbitR = Math.max(minOrbitR, meanEdge + clearancePx);
    const idealAngs = spreadAngles(
      sorted.map((it) => it.trueAng),
      (photoSize + pad * 2 + 4) / orbitR,
    );
    // Other places' drawn areas are no-go for this place's pins.
    const otherDiscs = discsOf.filter((d) => d.label !== place.label);

    sorted.forEach(({ entry }, i) => {
      const size = sizeOf(entry);
      const before = previous.get(entry.key);
      const was = before && before.mode !== 'corridor' ? before.slot : null;
      const rel = released.get(entry.key);
      const toward = (from, to) => from + (to - from) * releaseT;
      const drawnAt = ({ px, py }) =>
        rel ? { px: toward(px, rel.px), py: toward(py, rel.py) } : { px, py };
      const halo = haloSlots(place, idealAngs[i], {
        minOrbitR,
        clearancePx,
        size,
        pad,
        ringStep,
        discs: otherDiscs,
      });
      pins.push({
        key: entry.key,
        size,
        discs: otherDiscs,
        was,
        // On its way back to its own spot, it is not drawn on the halo.
        held: opts.hold || releaseT > 0,
        drawnAt,
        ...halo,
      });
      layoutOf.set(entry.key, (slot) => {
        const { px, py } = drawnAt(halo.at(slot));
        const ang = idealAngs[i] + slot.ang;
        const edgeR = boundaryDistAtAngle(place, ang);
        let legToX = place.x + Math.cos(ang) * edgeR;
        let legToY = place.y + Math.sin(ang) * edgeR;
        if (rel) {
          legToX = toward(legToX, entry.x);
          legToY = toward(legToY, entry.y);
        }
        return {
          dx: Math.round(px - entry.x),
          dy: Math.round(py - entry.y),
          stemDx: Math.round(legToX - px),
          stemDy: Math.round(legToY - py),
          size,
          mode: releaseT > 0.75 ? 'released' : 'halo',
          placeLabel: place.label,
          slot,
          releasedSlot: rel?.slot ?? null,
        };
      });
    });
  }

  // 3. Corridor items outside any Arousal Place: 360° standoff avoiding halos.
  const orderedCorridor = [...corridor].sort((a, b) =>
    a.key.localeCompare(b.key),
  );
  for (const entry of orderedCorridor) {
    const size = sizeOf(entry);
    const before = previous.get(entry.key);
    const standoff = standoffSlots(entry, entries, {
      minStandoff,
      ringStep,
      pad,
      size,
      discs: discsOf,
    });
    pins.push({
      key: entry.key,
      size,
      discs: discsOf,
      was: before?.mode === 'corridor' ? before.slot : null,
      held: opts.hold,
      ...standoff,
    });
    layoutOf.set(entry.key, (slot) => {
      const { px, py } = standoff.at(slot);
      return {
        dx: Math.round(px - entry.x),
        dy: Math.round(py - entry.y),
        stemDx: Math.round(entry.x - px),
        stemDy: Math.round(entry.y - py),
        size,
        mode: 'corridor',
        placeLabel: null,
        slot,
        releasedSlot: null,
      };
    });
  }

  for (const [key, slot] of standPins(pins, [], pad)) {
    result.set(key, layoutOf.get(key)(slot));
  }
  return result;
}
