/**
 * BioMapping 2.0 — 3D Volumetric RF Expanse
 * Copyright (c) 2026 Christian Nold
 * Licensed under the Bio Mapping Community Licence 1.0.
 *
 * Builds the street-filling "electromagnetic fluid" — the track resampled to an
 * even pitch and laid with wide, low, overlapping slugs that merge into one
 * continuous glowing corridor, coloured by band intensity. Pure geometry:
 * buildPrimitive() returns one Cesium.Primitive (or null); GSRGlobeRf (rf.mjs) owns
 * adding/removing it from the scene.
 */

import { GeoUtils } from '../../gps/geo_utils.mjs';
import {
  bandHasActiveSignal,
  normDbm,
  recordedBandFloor,
} from '../../render/rf_signal_utils.mjs';

/** @import { GSRAnalyzer } from '../../signal/analyzer.mjs' */

const RF_BANDS = [
  {
    mode: '815',
    freq: 815,
    rawProp: 'rssi_815',
    ptKey: 'r815',
    rgb: [1, 0, 0],
  },
  {
    mode: '868',
    freq: 868,
    rawProp: 'rssi_868',
    ptKey: 'r868',
    rgb: [0, 1, 0],
  },
  {
    mode: '915',
    freq: 915,
    rawProp: 'rssi_915',
    ptKey: 'r915',
    rgb: [0, 0, 1],
  },
];

export const GSRGlobe3DRf = {
  /**
   * Target along-track spacing between slugs, in metres. The track is
   * resampled to this pitch (by arc length, so walking speed and GPS
   * cadence don't matter), and each slug below is sized wider than it — so
   * consecutive slugs overlap into one continuous fluid corridor rather
   * than a string of separate domes. The 3D analogue of the 2D fluid ribbon.
   */
  SLUG_SPACING_M: 6.0,
  /** Hard cap on slug count — a long track widens the spacing to stay under it. */
  MAX_SLUGS: 400,
  /** Horizontal radius as a multiple of spacing (>1 → neighbours interpenetrate). */
  SLUG_OVERLAP: 1.9,

  /**
   * @param {GSRAnalyzer} analyzer    analysed track (needs .raw with rssi_* / em_fog)
   * @param {Array}  drawPoints   display points ({lat, lon, origIdx})
   * @param {object} [opts]
   * @param {string} [opts.mode='triband']  'triband' | '815' | '868' | '915' | 'fog'
   * @param {number} [opts.height=25]    volumetric ceiling in metres
   * @param {number} [opts.opacity=0.45]
   * @returns {object|null} a Cesium.Primitive, or null if there's nothing to draw
   */
  buildPrimitive(analyzer, drawPoints, opts = {}) {
    if (typeof Cesium === 'undefined') return null;
    if (!analyzer || !drawPoints || drawPoints.length === 0) return null;
    const raw = analyzer.raw || [];
    if (raw.length === 0) return null;

    const mode = opts.mode || 'triband';
    const baseCeiling = opts.height || 25.0;
    const opacity = opts.opacity || 0.45;

    // 1. Gather points that have GPS + inspect RSSI / EM-fog data.
    const rfPoints = [];
    const bandStats = RF_BANDS.map((b) => ({
      ...b,
      min: Infinity,
      max: -Infinity,
      active: true,
    }));
    let minFog = Infinity,
      maxFog = -Infinity;

    for (let i = 0; i < drawPoints.length; i++) {
      const pt = drawPoints[i];
      if (!pt || isNaN(pt.lat) || isNaN(pt.lon)) continue;

      const rawRow = raw[pt.origIdx];
      const fog = rawRow?.em_fog;
      const hasFog = fog !== undefined && !isNaN(fog);
      if (hasFog) {
        if (fog < minFog) minFog = fog;
        if (fog > maxFog) maxFog = fog;
      }

      let hasRf = hasFog;
      const entry = {
        lat: pt.lat,
        lon: pt.lon,
        origIdx: pt.origIdx,
        r815: null,
        r868: null,
        r915: null,
        fog: hasFog ? fog : null,
        hasRf: false,
      };
      for (const b of bandStats) {
        const v = rawRow?.[b.rawProp];
        if (v !== undefined && !isNaN(v)) {
          if (v < b.min) b.min = v;
          if (v > b.max) b.max = v;
          entry[b.ptKey] = v;
          hasRf = true;
        }
      }
      entry.hasRf = hasRf;
      rfPoints.push(entry);
    }

    if (rfPoints.length === 0) return null;

    const hasMeasuredRf = rfPoints.some((p) => p.hasRf);

    // No hardware radio chips in this dataset -> synthesise an ambient field.
    if (!hasMeasuredRf) {
      for (const b of bandStats) {
        b.min = 0;
        b.max = 1;
      }
      minFog = 0;
      maxFog = 1;
      for (let i = 0; i < rfPoints.length; i++) {
        const frac = i / Math.max(1, rfPoints.length - 1);
        rfPoints[i].r815 = 0.35 + 0.65 * Math.sin(frac * Math.PI * 4);
        rfPoints[i].r868 = 0.35 + 0.65 * Math.sin(frac * Math.PI * 3 + 1.2);
        rfPoints[i].r915 = 0.35 + 0.65 * Math.cos(frac * Math.PI * 5 + 0.5);
        rfPoints[i].fog = 0.3 + 0.7 * Math.sin(frac * Math.PI * 2);
      }
    } else {
      // Squelch low/flat bands to match the 2D RF fluid overlay, using the
      // recording's calibrated noise floor when present.
      const floors = analyzer.bandFloors;
      for (const b of bandStats) {
        b.min = recordedBandFloor(floors, b.freq) ?? b.min;
        b.active = bandHasActiveSignal(b.min, b.max);
        if (!isFinite(b.min) || !isFinite(b.max) || b.min >= b.max) {
          b.min = -92.0;
          b.max = -50.0;
        }
      }
      if (!isFinite(minFog) || !isFinite(maxFog) || minFog >= maxFog) {
        minFog = 0.0;
        maxFog = 100.0;
      }
    }

    // A single-band mode over a squelched band has nothing to show — same
    // as the 2D overlay, which renders an empty layer in that case.
    const selectedBand = bandStats.find((b) => b.mode === mode) || null;
    const selectedBandIdx = selectedBand ? bandStats.indexOf(selectedBand) : -1;
    if (hasMeasuredRf && selectedBand && !selectedBand.active) return null;

    // 2. Resample the track by arc length onto an even pitch, so slugs are
    //    spaced by distance walked rather than by GPS sample index (a pause
    //    would otherwise pile slugs up in one spot and thin them out
    //    elsewhere).
    const cum = [0];
    for (let i = 1; i < rfPoints.length; i++) {
      cum[i] =
        cum[i - 1] +
        GeoUtils.haversineMeters(
          rfPoints[i - 1].lat,
          rfPoints[i - 1].lon,
          rfPoints[i].lat,
          rfPoints[i].lon,
        );
    }
    const totalLen = cum[cum.length - 1];

    let spacing = this.SLUG_SPACING_M;
    let count = Math.floor(totalLen / spacing) + 1;
    if (count > this.MAX_SLUGS) {
      count = this.MAX_SLUGS;
      spacing = totalLen / (count - 1);
    }
    if (count < 2) count = Math.min(rfPoints.length, 2);

    const instances = [];
    let seg = 0; // monotonic cursor into cum[]

    for (let k = 0; k < count; k++) {
      const target = Math.min(k * spacing, totalLen);
      while (seg < rfPoints.length - 2 && cum[seg + 1] < target) seg++;
      const segLen = cum[seg + 1] - cum[seg];
      const f = segLen > 0 ? clamp01((target - cum[seg]) / segLen) : 0;
      const p0 = rfPoints[seg];
      const p1 = rfPoints[seg + 1] || p0;

      const lat = p0.lat + (p1.lat - p0.lat) * f;
      const lon = p0.lon + (p1.lon - p0.lon) * f;
      const normVals = bandStats.map((b) => {
        const v = lerpRf(p0[b.ptKey], p1[b.ptKey], f);
        return hasMeasuredRf
          ? normDbm(v, b.min, b.max, b.active)
          : clamp01(v ?? 0);
      });
      const vFog = lerpRf(p0.fog, p1.fog, f);
      const normFog = clamp01(
        hasMeasuredRf
          ? ((vFog ?? minFog) - minFog) / (maxFog - minFog)
          : (vFog ?? 0),
      );

      // Match 2D RF fluid overlay hues (815=red, 868=green, 915=blue, fog=red-blue).
      let r = 0,
        g = 0,
        b = 0,
        intensity = 0;
      if (mode === 'triband') {
        [r, g, b] = normVals;
        intensity = Math.max(r, g, b);
      } else if (selectedBand) {
        [r, g, b] = selectedBand.rgb;
        intensity = normVals[selectedBandIdx];
      } else {
        r = normFog;
        g = 0.0;
        b = 1.0 - normFog;
        intensity = Math.max(0.2, normFog);
      }

      // Nothing above the noise floor at this point (RSSI modes only —
      // EM-fog keeps its ambient floor): no slug, matching the 2D overlay.
      if (hasMeasuredRf && mode !== 'fog' && intensity <= 0.0) continue;

      // Wide + low: horizontal radius is a multiple of the spacing so
      // neighbours merge into a sheet; a hot spot swells it further and
      // lifts the volumetric ceiling. Vertical radius stays modest so the
      // fluid hugs the street the way the 2D overlay does.
      const horiz = spacing * this.SLUG_OVERLAP * (0.75 + 0.45 * intensity);
      const vert = 4.0 + (baseCeiling - 4.0) * intensity;

      try {
        instances.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.EllipsoidGeometry({
              radii: new Cesium.Cartesian3(horiz, horiz, vert),
              // Modest tessellation: the slugs blur together, so a smooth
              // 64×64 sphere (Cesium's default) would be wasted triangles.
              stackPartitions: 12,
              slicePartitions: 12,
              vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
            }),
            modelMatrix: Cesium.Transforms.eastNorthUpToFixedFrame(
              Cesium.Cartesian3.fromDegrees(lon, lat, 0.0),
            ),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(
                new Cesium.Color(r, g, b, opacity * (0.34 + 0.5 * intensity)),
              ),
            },
            id: `rf-slug-${k}`,
          }),
        );
      } catch (_err) {
        // Skip a geometry error cleanly.
      }
    }

    if (instances.length === 0) return null;

    return new Cesium.Primitive({
      geometryInstances: instances,
      appearance: new Cesium.PerInstanceColorAppearance({
        translucent: true,
        closed: true,
      }),
      asynchronous: true,
    });
  },
};

function clamp01(v) {
  return Math.max(0.0, Math.min(1.0, v));
}

/**
 * Linear-interpolate an RF reading across a resampled segment. A null (band
 * absent at an endpoint) falls back to the other endpoint; both null -> null,
 * so the band simply contributes nothing at that slug.
 */
function lerpRf(x, y, f) {
  const xn = x === null || x === undefined || isNaN(x);
  const yn = y === null || y === undefined || isNaN(y);
  if (xn && yn) return null;
  if (xn) return y;
  if (yn) return x;
  return x + (y - x) * f;
}
