/**
 * Street strip: every walk along one street, lined up 10 m at a time.
 *
 * A street is a line on the map (its path, worked out from the clicked points
 * by the Street view: along the roads, or straight). Each time a walk goes
 * along the
 * street it becomes one row ("a pass"); each 10 m of street is one cell,
 * holding the strongest quick reaction (phasic z) there, the time spent and
 * the minute into the walk.
 *
 * Under the rows: how many passes had a strong reaction at each 10 m, and how
 * busy the busiest 10 m gets by luck alone (each pass slid by a random amount
 * along the part of the street it covered, many times). A spot "stands out"
 * only when it is busier than luck gets 1 time in 20: the typical
 * busiest-by-luck is beaten by the real busiest spot about half the time even
 * when no place matters. Readings from the first 45 s of a recording are
 * marked and left out of the counts: most walks show a jump there whatever
 * the street.
 *
 * Pure maths, no screen code. Works in a flat metre grid around one origin
 * (a street is at most a few km long, so the earth's curve doesn't matter).
 * Readings are placed with the Response delay (analyzer.placeOf), the same as
 * every other view.
 */

import { GeoUtils } from '../gps/geo_utils.mjs';
import { StatsMath } from '../signal/stats_math.mjs';

const hyp = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

function projectOntoSeg(A, B, x, y) {
  const ex = B.x - A.x;
  const ey = B.y - A.y;
  const L2 = ex * ex + ey * ey || 1e-9;
  const u = Math.max(0, Math.min(1, ((x - A.x) * ex + (y - A.y) * ey) / L2));
  const off = hyp(x, y, A.x + u * ex, A.y + u * ey);
  return { s: A.s + u * (B.s - A.s), off };
}

export const StreetStrip = {
  CELL_M: 10,
  /** A reading this close to the line is on the street (both pavements). */
  ON_STREET_M: 20,
  /** A walk that heads back this far has turned round: a new pass. */
  TURN_M: 50,
  /** A gap in a pass longer than this (s) off the street starts a new stretch. */
  GAP_S: 60,
  /** A pass must cover this share of the street's cells to count. */
  MIN_SHARE: 0.25,
  STRONG_Z: 2,
  START_S: 45,
  STOP_S: 30,
  /** Below this many passes the counts can't tell a spot from luck. */
  FEW_PASSES: 6,
  SHUFFLES: 400,

  /** Flat metre grid around `origin` ({lat, lon}). */
  frame(origin) {
    const { degToMeterLat, degToMeterLon } = GeoUtils.getGeodesicScale(
      origin.lat,
    );
    return {
      origin,
      toXY: (lat, lon) => ({
        x: (lon - origin.lon) * degToMeterLon,
        y: (lat - origin.lat) * degToMeterLat,
      }),
      toLatLon: (x, y) => ({
        lat: origin.lat + y / degToMeterLat,
        lon: origin.lon + x / degToMeterLon,
      }),
    };
  },

  /**
   * Everything the strip needs from one walk, in the metre grid. `track` is a
   * collective-manager track ({ id, name, color, analyzer }). Rows the cuffs
   * were off for (gsrConnectedMask 0) get no reading.
   */
  prepareWalk(track, frame) {
    const a = track.analyzer;
    const n = a.raw.length;
    const pathX = new Float64Array(n).fill(NaN);
    const pathY = new Float64Array(n).fill(NaN);
    const placeX = new Float64Array(n).fill(NaN);
    const placeY = new Float64Array(n).fill(NaN);
    const z = new Float64Array(n).fill(NaN);
    const t = new Float64Array(n);
    const dt = new Float64Array(n);
    const mask = a.gsrConnectedMask || null;
    const t0 = n ? a.raw[0].time : 0;
    const rowS = 1 / (a.sampleRate || 10);
    for (let i = 0; i < n; i++) {
      t[i] = a.raw[i].time - t0;
      dt[i] =
        i + 1 < n
          ? Math.min(2 * rowS, Math.max(0, a.raw[i + 1].time - a.raw[i].time))
          : rowS;
      const c = a.getCoordinates(i);
      if (c) {
        const q = frame.toXY(c.lat, c.lon);
        pathX[i] = q.x;
        pathY[i] = q.y;
      }
      if (mask && !mask[i]) continue;
      const p = a.placeOf(i);
      if (!p) continue;
      const q = frame.toXY(p.lat, p.lon);
      placeX[i] = q.x;
      placeY[i] = q.y;
      const v = a.phasicZ?.[i]?.val;
      if (Number.isFinite(v)) z[i] = v;
    }
    const notes = [];
    if (a._userPeakLabels)
      for (const [time, text] of a._userPeakLabels) {
        const i = this._rowAt(a.raw, time);
        if (i >= 0 && Number.isFinite(placeX[i])) notes.push({ i, text });
      }
    return { track, n, pathX, pathY, placeX, placeY, z, t, dt, notes };
  },

  _rowAt(raw, time) {
    return StatsMath.findClosestTimeIndex(raw, time);
  },

  /** `pts` every `step` metres, with distance along: [{x, y, s}]. */
  resample(pts, step) {
    const out = [{ x: pts[0].x, y: pts[0].y, s: 0 }];
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const A = pts[i - 1];
      const B = pts[i];
      const L = hyp(A.x, A.y, B.x, B.y);
      if (L === 0) continue;
      const n = Math.max(1, Math.round(L / step));
      for (let k = 1; k <= n; k++)
        out.push({
          x: A.x + ((B.x - A.x) * k) / n,
          y: A.y + ((B.y - A.y) * k) / n,
          s: s + (L * k) / n,
        });
      s += L;
    }
    return out;
  },

  /** The street's path every 5 m, its length and cell count; null if < 30 m. */
  buildLine(path) {
    if (path.length < 2) return null;
    const line = this.resample(path, 5);
    const L = line[line.length - 1].s;
    if (L < 30) return null;
    return {
      line,
      L,
      nCells: Math.ceil(L / this.CELL_M),
      grid: this._segmentGrid(line),
    };
  },

  /** Segments of the line bucketed in ON_STREET_M squares, for quick lookups. */
  _segmentGrid(line) {
    const G = this.ON_STREET_M;
    const cells = new Map();
    for (let k = 0; k + 1 < line.length; k++) {
      const A = line[k];
      const B = line[k + 1];
      const x0 = Math.floor(Math.min(A.x, B.x) / G);
      const x1 = Math.floor(Math.max(A.x, B.x) / G);
      const y0 = Math.floor(Math.min(A.y, B.y) / G);
      const y1 = Math.floor(Math.max(A.y, B.y) / G);
      for (let gx = x0; gx <= x1; gx++)
        for (let gy = y0; gy <= y1; gy++) {
          const key = `${gx},${gy}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(k);
        }
    }
    return cells;
  },

  /**
   * Places on the line within ON_STREET_M of (x, y): one { s, off } per
   * stretch of line (a street that bends back near itself gives two).
   */
  _candidates(street, x, y) {
    const G = this.ON_STREET_M;
    const gx = Math.floor(x / G);
    const gy = Math.floor(y / G);
    const seen = new Set();
    const hits = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const ks = street.grid.get(`${gx + dx},${gy + dy}`);
        if (!ks) continue;
        for (const k of ks) {
          if (seen.has(k)) continue;
          seen.add(k);
          const { s, off } = projectOntoSeg(
            street.line[k],
            street.line[k + 1],
            x,
            y,
          );
          if (off < this.ON_STREET_M) hits.push({ k, s, off });
        }
      }
    if (hits.length < 2) return hits;
    // Neighbouring segments describe the same stretch: keep the closest.
    hits.sort((p, q) => p.k - q.k);
    const out = [];
    for (const h of hits) {
      const last = out[out.length - 1];
      if (last && h.k - last.k <= 2) {
        if (h.off < last.off) out[out.length - 1] = h;
        last.k = h.k;
      } else out.push({ ...h });
    }
    return out;
  },

  /** Nearest place on the line, however far: { s, off }. */
  project(street, x, y) {
    let best = { s: 0, off: Infinity };
    const line = street.line;
    for (let k = 0; k + 1 < line.length; k++) {
      const hit = projectOntoSeg(line[k], line[k + 1], x, y);
      if (hit.off < best.off) best = hit;
    }
    return best;
  },

  /** Splits a stretch of on-street readings where the walker turns round. */
  _turns(seg) {
    const pieces = [];
    let start = 0;
    let dir = 0;
    let ext = 0;
    for (let i = 1; i < seg.length; i++) {
      const s = seg[i].s;
      if (dir === 0) {
        if (Math.abs(s - seg[start].s) > this.TURN_M) {
          dir = Math.sign(s - seg[start].s);
          ext = i;
        }
      } else if (dir > 0 ? s > seg[ext].s : s < seg[ext].s) ext = i;
      else if (Math.abs(seg[ext].s - s) > this.TURN_M) {
        pieces.push(seg.slice(start, ext + 1));
        start = ext;
        dir = -dir;
        ext = i;
      }
    }
    pieces.push(seg.slice(start));
    return pieces
      .filter((p) => p.length > 1)
      .map((p) => ({
        pts: p,
        dir: Math.sign(p[p.length - 1].s - p[0].s) || 1,
      }));
  },

  /** One walk's readings along the street, cut into passes. */
  _passes(street, w) {
    const on = [];
    let prev = null;
    for (let i = 0; i < w.n; i++) {
      const x = w.placeX[i];
      if (!Number.isFinite(x)) continue;
      const cands = this._candidates(street, x, w.placeY[i]);
      if (!cands.length) continue;
      // Where the street passes near itself, stay on the stretch the walker
      // was just on rather than jump to the other one.
      let c = cands[0];
      if (cands.length > 1) {
        if (prev && w.t[i] - prev.t < 5)
          for (const h of cands)
            if (Math.abs(h.s - prev.s) < Math.abs(c.s - prev.s)) c = h;
        if (!prev || w.t[i] - prev.t >= 5)
          for (const h of cands) if (h.off < c.off) c = h;
      }
      prev = { s: c.s, t: w.t[i] };
      on.push({ i, s: c.s, t: w.t[i] });
    }
    const stretches = [];
    for (const p of on) {
      const sg = stretches[stretches.length - 1];
      if (sg && p.t - sg[sg.length - 1].t <= this.GAP_S) sg.push(p);
      else stretches.push([p]);
    }
    const pieces = [];
    for (const sg of stretches) pieces.push(...this._turns(sg));
    // Leaving the street and coming back on further along, the same way,
    // is one pass (with a gap).
    const merged = [];
    for (const p of pieces) {
      const q = merged[merged.length - 1];
      const qEnd = q?.pts[q.pts.length - 1].s;
      if (
        q &&
        q.dir === p.dir &&
        (p.dir > 0 ? p.pts[0].s >= qEnd - 30 : p.pts[0].s <= qEnd + 30)
      )
        q.pts = q.pts.concat(p.pts);
      else merged.push({ ...p });
    }
    return merged;
  },

  /**
   * The strip for one street. `walks` from prepareWalk. Returns
   * { rows, touched, counts, luck, spots, walksOn }; rows are sorted A → B
   * first, then B → A, each in walk order.
   */
  compute(street, walks) {
    const rows = [];
    const touched = [];
    const n = street.nCells;
    walks.forEach((w, order) => {
      const passes = this._passes(street, w);
      let kept = 0;
      for (const p of passes) {
        const cells = new Array(n).fill(null);
        for (const o of p.pts) {
          const c = Math.min(n - 1, Math.floor(o.s / this.CELL_M));
          const z = w.z[o.i];
          let cell = cells[c];
          if (!cell) {
            cell = {
              peak: -Infinity,
              peakLater: -Infinity,
              secs: 0,
              minute: o.t / 60,
              start: false,
              rows: [],
              peakRow: o.i,
            };
            cells[c] = cell;
          }
          if (Number.isFinite(z)) {
            if (z > cell.peak) {
              cell.peak = z;
              cell.peakRow = o.i;
            }
            if (o.t >= this.START_S)
              cell.peakLater = Math.max(cell.peakLater, z);
          }
          if (o.t < this.START_S) cell.start = true;
          cell.secs += w.dt[o.i];
          cell.rows.push(o.i);
        }
        const filled = cells.reduce((k, c) => k + (c ? 1 : 0), 0);
        if (filled / n < this.MIN_SHARE) continue;
        kept++;
        const inPass = new Set(p.pts.map((o) => o.i));
        const notes = [];
        for (const nt of w.notes) {
          if (!inPass.has(nt.i)) continue;
          const pr = this.project(street, w.placeX[nt.i], w.placeY[nt.i]);
          notes.push({
            cell: Math.min(n - 1, Math.floor(pr.s / this.CELL_M)),
            m: Math.round(pr.s),
            i: nt.i,
            text: nt.text,
          });
        }
        rows.push({
          walk: w,
          order,
          dir: p.dir,
          cells,
          share: filled / n,
          notes,
        });
      }
      if (!kept && passes.length) touched.push(w);
    });
    rows.sort((p, q) => q.dir - p.dir || p.order - q.order);

    const strong = rows.map((r) =>
      r.cells.map((c) => (c && c.peakLater >= this.STRONG_Z ? 1 : 0)),
    );
    // The cells each pass could have counted in: those with a reading after
    // its first 45 s.
    const covered = rows.map((r) => {
      const at = [];
      r.cells.forEach((c, i) => {
        if (c && c.peakLater > -Infinity) at.push(i);
      });
      return at;
    });
    const counts = new Array(n).fill(0);
    for (const s of strong) for (let c = 0; c < n; c++) counts[c] += s[c];
    const luck = this.luck(strong, covered, n);
    const spots = [];
    if (rows.length >= this.FEW_PASSES)
      for (let c = 0; c < n; c++) {
        if (counts[c] <= luck) continue;
        const last = spots[spots.length - 1];
        if (last && last.to === c - 1) {
          last.to = c;
          last.best = Math.max(last.best, counts[c]);
        } else spots.push({ from: c, to: c, best: counts[c] });
      }
    return {
      rows,
      touched,
      counts,
      luck,
      spots,
      walksOn: new Set(rows.map((r) => r.walk)).size,
    };
  },

  /**
   * How busy the busiest cell gets by luck 1 time in 20: each pass slid round
   * the cells it covered by a random number of them (keeping its own
   * spacing), many times; 95% of the busiest counts are at or below this.
   *
   * Only the cells it covered: when most walks take the same part of a long
   * street, their reactions can only fall there. Slid over the whole street
   * they would thin out, the luck line would sit too low, and that part would
   * seem to stand out with nothing special in it.
   * @param {number[][]} strong - per pass, 1 for each cell with a strong reaction
   * @param {number[][]} covered - per pass, the cells it has readings in
   * @param {number} n - cells in the street
   */
  luck(strong, covered, n) {
    if (!strong.length || !n) return 0;
    // Seeded, so the luck line doesn't jump on redraw.
    const rand = StatsMath.seededRandom(7);
    const maxes = [];
    const col = new Int32Array(n);
    for (let k = 0; k < this.SHUFFLES; k++) {
      col.fill(0);
      for (let p = 0; p < strong.length; p++) {
        const s = strong[p];
        const at = covered[p];
        const o = Math.floor(rand() * at.length);
        for (let j = 0; j < at.length; j++)
          if (s[at[j]]) col[at[(j + o) % at.length]]++;
      }
      let m = 0;
      for (let c = 0; c < n; c++) if (col[c] > m) m = col[c];
      maxes.push(m);
    }
    maxes.sort((a, b) => a - b);
    return maxes[Math.floor(maxes.length * 0.95)];
  },
};
