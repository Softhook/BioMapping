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
 *   badgeRadiusPx?: number,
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
 * }} PlacedPinLayout
 */

const ANGLES_16 = Array.from(
  { length: 16 },
  (_, i) => (i * Math.PI * 2) / 16 - Math.PI / 2,
);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Exact distance along the ray from `(place.x, place.y)` at angle `ang` to the
 * outer edge of the drawn Arousal Place polygon (`place.ringsPx`), or to its
 * badge edge (`place.badgeRadiusPx`) when zoomed out so the polygon shrinks
 * inside the badge. Falls back to `place.radiusPx` when no rings are given.
 *
 * @param {LayoutPlace} place
 * @param {number} ang
 * @returns {number}
 */
export function boundaryDistAtAngle(place, ang) {
  const badgeR = place.badgeRadiusPx > 0 ? place.badgeRadiusPx : 0;
  const rings = place.ringsPx;
  if (!Array.isArray(rings) || !rings.length) {
    return Math.max(badgeR, place.radiusPx || 0);
  }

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

  if (maxT >= 0) return Math.max(badgeR, maxT);
  return Math.max(badgeR, place.radiusPx || 0);
}

function overlapsObstacles(cx, cy, size, obstacles, pad) {
  const half = size / 2 + pad;
  for (const o of obstacles) {
    const oh = o.size / 2 + pad;
    if (Math.abs(cx - o.px) < half + oh && Math.abs(cy - o.py) < half + oh) {
      return true;
    }
  }
  return false;
}

/**
 * Find the nearest collision-free spot on or just outside a place's halo when
 * the ideal slot `(hx, hy)` collides with a neighbouring place's halo.
 */
function resolveHaloCollision(
  place,
  idealAng,
  minOrbitR,
  clearancePx,
  size,
  obstacles,
  pad,
  ringStep,
) {
  const orbitAt = (ang) =>
    Math.max(boundaryDistAtAngle(place, ang) + clearancePx, minOrbitR);

  const r0 = orbitAt(idealAng);
  const hx = place.x + Math.cos(idealAng) * r0;
  const hy = place.y + Math.sin(idealAng) * r0;
  if (!overlapsObstacles(hx, hy, size, obstacles, pad)) {
    return { px: hx, py: hy, ang: idealAng };
  }

  // Precompute base orbit radius for each of the 16 candidate angles ONCE
  // instead of re-casting polygon rays across all 6 rings (6× fewer ray-casts).
  const angOffsets = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8];
  const stepRad = Math.PI / 12; // 15° steps
  const ringDelta = Math.round(ringStep * 0.85);
  const candidates = angOffsets.map((k) => {
    const ang = idealAng + k * stepRad;
    return {
      k,
      ang,
      cosA: Math.cos(ang),
      sinA: Math.sin(ang),
      baseR: k === 0 ? r0 : orbitAt(ang),
    };
  });

  for (let ring = 0; ring < 6; ring++) {
    const extraR = ring * ringDelta;
    for (const c of candidates) {
      if (ring === 0 && c.k === 0) continue;
      const r = c.baseR + extraR;
      const px = place.x + c.cosA * r;
      const py = place.y + c.sinA * r;
      if (!overlapsObstacles(px, py, size, obstacles, pad)) {
        return { px, py, ang: c.ang };
      }
    }
  }
  const fallbackR = r0 + 6 * ringDelta;
  return {
    px: place.x + Math.cos(idealAng) * fallbackR,
    py: place.y + Math.sin(idealAng) * fallbackR,
    ang: idealAng,
  };
}

/**
 * Pin diameters in screen pixels at Leaflet zoom `z`. Compact at neighbourhood
 * overview so more of the map shows through; richer when zoomed in.
 * @param {number} zoom
 */
export function collectivePinSizes(zoom) {
  const z = Number.isFinite(zoom) ? zoom : 16;
  const photo = Math.round(clamp(30 + (z - 14) * 3.5, 30, 44));
  const audio = Math.round(photo * 0.78);
  return { photo, audio };
}

/**
 * 360° multi-ring radial placement avoiding `obstacles` (each `{ px, py, size }`).
 * Returns the chosen screen-space centre `{ px, py }`.
 */
function placeRadialStandoff(entry, allEntries, obstacles, opts) {
  const { minStandoff, ringStep, pad, size } = opts;

  // Pre-filter nearby anchors once per entry (avoids O(112 × N²) inner scans)
  // and use squared distances instead of Math.hypot inside the candidate loop.
  let cxSum = 0;
  let cySum = 0;
  let cCount = 0;
  const nearAnchors = [];
  const nearSq = 72 * 72;
  const coverRangeSq = (minStandoff + 7 * ringStep + size) ** 2;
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

  for (let ring = 0; ring < 7; ring++) {
    const r = minStandoff + ring * ringStep;
    for (let ai = 0; ai < ANGLES_16.length; ai++) {
      const ang = ANGLES_16[ai];
      const px = entry.x + Math.cos(ang) * r;
      const py = entry.y + Math.sin(ang) * r;
      if (overlapsObstacles(px, py, size, obstacles, pad)) continue;

      const angDiff = Math.abs(
        Math.atan2(Math.sin(ang - outwardAngle), Math.cos(ang - outwardAngle)),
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
        best = { px, py };
      }
    }
    if (best && bestScore < minStandoff + (ring + 1) * ringStep + 36) break;
  }

  if (!best) {
    const fallbackR = minStandoff + 7 * ringStep;
    best = {
      px: entry.x + Math.cos(outwardAngle) * fallbackR,
      py: entry.y + Math.sin(outwardAngle) * fallbackR,
    };
  }
  return best;
}

/**
 * Compute screen-space pin offsets and stem vectors for all Collective media.
 *
 * @param {LayoutMediaEntry[]} entries
 * @param {LayoutPlace[]} places
 * @param {{zoom?: number, unpackMinZoom?: number, unpackFullZoom?: number}} [opts]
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
  // release is active (corridor items never use releasedPos).
  /** @type {Map<string, {px: number, py: number}>} */
  const releasedPos = new Map();
  if (releaseT > 0 && byPlace.size > 0) {
    const relObstacles = [];
    const haloEntries = [];
    for (const group of byPlace.values()) haloEntries.push(...group);
    haloEntries.sort((a, b) => a.key.localeCompare(b.key));
    for (const entry of haloEntries) {
      const size = entry.type === 'photo' ? photoSize : audioSize;
      const pos = placeRadialStandoff(entry, entries, relObstacles, {
        minStandoff,
        ringStep,
        pad,
        size,
      });
      relObstacles.push({ px: pos.px, py: pos.py, size });
      releasedPos.set(entry.key, pos);
    }
  }

  /** @type {Array<{px: number, py: number, size: number}>} */
  const obstacles = [];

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
    const minOrbitR = n > 1 ? (n * (photoSize + 6)) / (Math.PI * 2) : 0;
    const clearancePx = photoSize * 0.56 + 10;
    const startAng = sorted[0].trueAng;

    sorted.forEach(({ entry }, i) => {
      const size = entry.type === 'photo' ? photoSize : audioSize;
      const idealAng = n === 1 ? startAng : startAng + (i * Math.PI * 2) / n;
      const resolved = resolveHaloCollision(
        place,
        idealAng,
        minOrbitR,
        clearancePx,
        size,
        obstacles,
        pad,
        ringStep,
      );
      const hx = resolved.px;
      const hy = resolved.py;
      const edgeR = boundaryDistAtAngle(place, resolved.ang);
      const edgeX = place.x + Math.cos(resolved.ang) * edgeR;
      const edgeY = place.y + Math.sin(resolved.ang) * edgeR;

      let px = hx;
      let py = hy;
      let legToX = edgeX;
      let legToY = edgeY;
      if (releaseT > 0) {
        const rel = releasedPos.get(entry.key);
        if (rel) {
          px = hx + (rel.px - hx) * releaseT;
          py = hy + (rel.py - hy) * releaseT;
          legToX = edgeX + (entry.x - edgeX) * releaseT;
          legToY = edgeY + (entry.y - edgeY) * releaseT;
        }
      }

      obstacles.push({ px, py, size });
      result.set(entry.key, {
        dx: Math.round(px - entry.x),
        dy: Math.round(py - entry.y),
        stemDx: Math.round(legToX - px),
        stemDy: Math.round(legToY - py),
        size,
        mode: releaseT > 0.75 ? 'released' : 'halo',
        placeLabel: place.label,
      });
    });
  }

  // 3. Corridor items outside any Arousal Place: 360° standoff avoiding halos.
  const orderedCorridor = [...corridor].sort((a, b) =>
    a.key.localeCompare(b.key),
  );
  for (const entry of orderedCorridor) {
    const size = entry.type === 'photo' ? photoSize : audioSize;
    const pos = placeRadialStandoff(entry, entries, obstacles, {
      minStandoff,
      ringStep,
      pad,
      size,
    });
    obstacles.push({ px: pos.px, py: pos.py, size });
    result.set(entry.key, {
      dx: Math.round(pos.px - entry.x),
      dy: Math.round(pos.py - entry.y),
      stemDx: Math.round(entry.x - pos.px),
      stemDy: Math.round(entry.y - pos.py),
      size,
      mode: 'corridor',
      placeLabel: null,
    });
  }

  return result;
}
