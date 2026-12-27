/**
 * Where the drawn route breaks in 3D: the arousal wall (./track_wall.mjs)
 * leaves these stretches out and the replay tour (./replay_tour.mjs) skips
 * them.
 */

/** @import { GSRAnalyzer } from '../../signal/analyzer.mjs' */

// Longest time (s) without a position that is still drawn across.
export const BREAK_S = 15.0;

// Points arrays are never changed once built, and a replay asks every frame.
const breaksOf = new WeakMap();

/**
 * out[i] is 1 when nobody knows where the walker was for over BREAK_S somewhere
 * between points[i - 1] and points[i]. Judged by the walk's own positions, not
 * by the time between the two points: RDP Simplification leaves a straight
 * stretch with only its ends, however long it took to walk.
 *
 * @param {Array<{time: number, origIdx: number}>} points - the drawn route, or
 *   some of its points
 * @param {GSRAnalyzer} analyzer - the walk they were drawn from
 * @returns {Uint8Array}
 */
export function routeBreaks(points, analyzer) {
  let out = breaksOf.get(points);
  if (out) return out;
  out = new Uint8Array(points.length);
  const path = analyzer?.filteredGps;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (b.time - a.time <= BREAK_S) continue;
    let known = a.time;
    for (let row = a.origIdx + 1; row < b.origIdx; row++) {
      if (!path?.[row] || Number.isNaN(path[row].lat)) continue;
      const { time } = analyzer.raw[row];
      if (time - known > BREAK_S) break;
      known = time;
    }
    if (b.time - known > BREAK_S) out[i] = 1;
  }
  breaksOf.set(points, out);
  return out;
}
