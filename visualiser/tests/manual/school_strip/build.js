/**
 * School-run strip map: an experiment, not part of the app.
 *
 * Takes the walks to and from school, runs each one through the app's own
 * signal pipeline (default settings, 2 s Response delay), and lines every
 * reading up along one shared home → school route. Each walk gives two rows:
 * the leg there and the leg back. The time spent at the school gate is left
 * out.
 *
 *   node tests/manual/school_strip/build.js
 *
 * Writes out/school_strip.json: one row per leg, one cell per 10 m of route,
 * holding the mean phasic z, tonic z, tonic z with each walk's straight-line
 * drift over time removed, and the minute into the walk. The route shape is
 * stored in metres from home, never as latitude/longitude, so the file
 * doesn't give away where home or the school is. This file holds no
 * coordinates either: home is worked out from the walks.
 *
 * Also prints checks: how much of each leg lies on the route, and how often
 * a reading's place along the route jumps further than walking allows (a
 * sign it snapped to the wrong part of the route).
 */

const fs = require('node:fs');
const path = require('node:path');

global.window = global;
const { GSR_CONST } = require('../../../src/core/constants.mjs');
global.GSR_CONST = GSR_CONST;
const { GSRAnalyzer } = require('../../../src/signal/analyzer.mjs');
const { GpsPipeline } = require('../../../src/gps/gps_pipeline.mjs');

const TRACKS = path.join(__dirname, '../../../../tracks');
const OUT = path.join(__dirname, 'out/school_strip.json');

// Every walk that goes to the school and back with GPS AND skin readings,
// found by scanning tracks/, ~/Downloads and the project zips (both file
// layouts: seconds and clock-time stamps). Left out because every skin
// reading is 0 (GPS-only mode): 044/045, and 021 + 041 in ~/Downloads.
// Left out because its GPS stalled (position barely moving for minutes, then
// jumping; half its readings land in 3 cells): 040.
const WALKS = [
  { file: 'biomap_032.csv', kind: 'dropoff' },
  { file: 'biomap_038.csv', kind: 'pickup' },
  { file: 'biomap_029.csv', kind: 'pickup' },
  { file: 'biomap_032b.csv', kind: 'pickup' },
  { file: 'biomap_033.csv', kind: 'dropoff' },
  { file: 'biomap_037.csv', kind: 'dropoff' },
  { file: 'biomap_2026-11-19_15-21-27.csv', kind: 'pickup' },
];
const REFERENCE = 'biomap_2026-11-19_15-21-27.csv'; // its leg there is the route
const GATE_M = 40; // within this of a walk's own turning point = at the gate
const OFF_ROUTE_M = 35; // further than this from the route = not on it
const JUMP_M_PER_S = 6; // faster than this along the route = a mis-snap
const BIN_M = 10;
const DELAY_S = 2;

let HOME = null;
const M_PER_DEG_LAT = 111320;
let M_PER_DEG_LON = M_PER_DEG_LAT;
const toXY = (p) => ({
  x: (p.lon - HOME.lon) * M_PER_DEG_LON,
  y: (p.lat - HOME.lat) * M_PER_DEG_LAT,
});
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function load(file) {
  const a = new GSRAnalyzer();
  a.parseCSV(fs.readFileSync(path.join(TRACKS, file), 'utf8'));
  GpsPipeline.ensureFilteredGps(a, GSR_CONST.GPS_DEFAULT);
  a.analyze(GSR_CONST.GSR_DEFAULT, 0);
  a.setResponseDelay(DELAY_S);
  return a;
}

/** Home = the average first GPS fix of all the walks. */
function findHome(analyzers) {
  const firsts = analyzers.map((a) => {
    for (let i = 0; i < a.raw.length; i++) {
      const p = a.getCoordinates(i);
      if (p) return p;
    }
    throw new Error('walk has no GPS');
  });
  HOME = {
    lat: firsts.reduce((s, p) => s + p.lat, 0) / firsts.length,
    lon: firsts.reduce((s, p) => s + p.lon, 0) / firsts.length,
  };
  M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((HOME.lat * Math.PI) / 180);
}

/**
 * Splits a walk at its own turning point (furthest from home). The time
 * around it spent within GATE_M of that point is the gate; before it is the
 * leg there, after it the leg back.
 */
function splitLegs(a) {
  const n = a.raw.length;
  const pos = new Array(n);
  let farI = -1;
  let far = -1;
  for (let i = 0; i < n; i++) {
    const p = a.getCoordinates(i);
    pos[i] = p ? toXY(p) : null;
    if (pos[i]) {
      const d = Math.hypot(pos[i].x, pos[i].y);
      if (d > far) {
        far = d;
        farI = i;
      }
    }
  }
  const turn = pos[farI];
  const near = (i) => pos[i] && dist(pos[i], turn) < GATE_M;
  let gateStart = farI;
  while (gateStart > 0 && (near(gateStart - 1) || !pos[gateStart - 1]))
    gateStart--;
  let gateEnd = farI;
  while (gateEnd < n - 1 && (near(gateEnd + 1) || !pos[gateEnd + 1])) gateEnd++;
  return { outEnd: gateStart, backStart: gateEnd + 1, n, turn };
}

/** The reference leg's path, resampled every 5 m, with distance along it. */
function buildRoute(a, outEnd, turn) {
  const pts = [];
  for (let i = 0; i < outEnd; i++) {
    const p = a.getCoordinates(i);
    if (!p) continue;
    const q = toXY(p);
    if (!pts.length || dist(q, pts[pts.length - 1]) >= 5) pts.push(q);
  }
  pts.push(turn);
  let s = 0;
  return pts.map((p, k) => {
    if (k) s += dist(p, pts[k - 1]);
    return { x: p.x, y: p.y, s };
  });
}

/** Distance along the route of the nearest point, and how far off it is. */
function project(route, q) {
  let best = { s: 0, off: Infinity };
  for (let k = 0; k + 1 < route.length; k++) {
    const A = route[k];
    const B = route[k + 1];
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const L2 = dx * dx + dy * dy || 1e-9;
    const t = Math.max(
      0,
      Math.min(1, ((q.x - A.x) * dx + (q.y - A.y) * dy) / L2),
    );
    const off = Math.hypot(q.x - (A.x + t * dx), q.y - (A.y + t * dy));
    if (off < best.off) best = { s: A.s + t * (B.s - A.s), off };
  }
  return best;
}

/** Closest the route comes to itself between parts > 100 m apart along it. */
function routeSelfGap(route) {
  let min = Infinity;
  for (let i = 0; i < route.length; i++)
    for (let j = i + 1; j < route.length; j++)
      if (route[j].s - route[i].s > 100)
        min = Math.min(min, dist(route[i], route[j]));
  return min;
}

/** tonicZ with the walk's straight-line rise over time taken out, re-scaled. */
function detrendedTonic(a) {
  const mask = a.gsrConnectedMask;
  const xs = [];
  const ys = [];
  for (let i = 0; i < a.raw.length; i++) {
    if (mask && !mask[i]) continue;
    xs.push(a.raw[i].time);
    ys.push(a.tonicZ[i].val);
  }
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let sxy = 0;
  let sxx = 0;
  for (let k = 0; k < xs.length; k++) {
    sxy += (xs[k] - mx) * (ys[k] - my);
    sxx += (xs[k] - mx) ** 2;
  }
  const slope = sxx ? sxy / sxx : 0;
  const resid = a.raw.map(
    (r, i) => a.tonicZ[i].val - (my + slope * (r.time - mx)),
  );
  const kept = resid.filter((_, i) => !mask || mask[i]);
  const sd = Math.sqrt(kept.reduce((s, v) => s + v * v, 0) / kept.length) || 1;
  return resid.map((v) => v / sd);
}

function main() {
  const loaded = WALKS.map((w) => ({ ...w, a: load(w.file) }));
  findHome(loaded.map((w) => w.a));
  const ref = loaded.find((w) => w.file === REFERENCE);
  const refSplit = splitLegs(ref.a);
  const route = buildRoute(ref.a, refSplit.outEnd, refSplit.turn);
  const routeLen = route[route.length - 1].s;
  const nBins = Math.ceil(routeLen / BIN_M);

  const rows = [];
  for (const w of loaded) {
    const { a } = w;
    const { outEnd, backStart, n, turn } = splitLegs(a);
    const tonicD = detrendedTonic(a);
    const mask = a.gsrConnectedMask;
    const t0 = a.raw[0].time;
    const legs = [
      { leg: 'there', from: 0, to: outEnd },
      { leg: 'back', from: backStart, to: n },
    ];
    w.atGateMin = +(
      (a.raw[Math.max(outEnd, backStart - 1)].time - a.raw[outEnd].time) /
      60
    ).toFixed(1);
    w.turnFromRouteEndM = Math.round(dist(turn, route[route.length - 1]));
    for (const L of legs) {
      const acc = Array.from({ length: nBins }, () => ({
        ph: 0,
        to: 0,
        td: 0,
        t: 0,
        c: 0,
      }));
      let placed = 0;
      let onRoute = 0;
      let jumps = 0;
      let steps = 0;
      let prev = null;
      for (let i = L.from; i < L.to; i++) {
        if (mask && !mask[i]) continue;
        const p = a.placeOf(i);
        if (!p) continue;
        placed++;
        const pr = project(route, toXY(p));
        if (pr.off > OFF_ROUTE_M) {
          prev = null;
          continue;
        }
        onRoute++;
        if (prev) {
          const dt = a.raw[i].time - prev.t;
          if (dt > 0 && dt < 5) {
            steps++;
            if (Math.abs(pr.s - prev.s) / dt > JUMP_M_PER_S) jumps++;
          }
        }
        prev = { s: pr.s, t: a.raw[i].time };
        const c = acc[Math.min(nBins - 1, Math.floor(pr.s / BIN_M))];
        c.ph += a.phasicZ[i].val;
        c.to += a.tonicZ[i].val;
        c.td += tonicD[i];
        c.t += (a.raw[i].time - t0) / 60;
        c.c++;
      }
      const cell = (c, key) => (c.c ? +(c[key] / c.c).toFixed(3) : null);
      rows.push({
        file: w.file,
        kind: w.kind,
        leg: L.leg,
        start: a.recordingStartTime || null,
        minutes: +(
          (a.raw[Math.max(L.from, L.to - 1)].time - a.raw[L.from].time) /
          60
        ).toFixed(1),
        onRoutePct: placed ? Math.round((100 * onRoute) / placed) : 0,
        jumpPct: steps ? +((100 * jumps) / steps).toFixed(2) : 0,
        readingsPerCell: acc.map((c) => c.c),
        phasic: acc.map((c) => cell(c, 'ph')),
        tonic: acc.map((c) => cell(c, 'to')),
        tonicDetrended: acc.map((c) => cell(c, 'td')),
        minuteInWalk: acc.map((c) => cell(c, 't')),
      });
    }
  }

  const out = {
    note: 'Experiment. Route in metres from home (x east, y north); no lat/lon.',
    settings: {
      binM: BIN_M,
      delayS: DELAY_S,
      gateM: GATE_M,
      offRouteM: OFF_ROUTE_M,
      lpfWindow: GSR_CONST.GSR_DEFAULT.lpfWindow,
    },
    routeLengthM: Math.round(routeLen),
    route: route
      .filter((_, k) => k % 2 === 0 || k === route.length - 1)
      .map((p) => ({
        x: Math.round(p.x),
        y: Math.round(p.y),
        s: Math.round(p.s),
      })),
    walks: loaded.map((w) => ({
      file: w.file,
      kind: w.kind,
      atGateMin: w.atGateMin,
      turnFromRouteEndM: w.turnFromRouteEndM,
    })),
    rows,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));

  console.log(
    `route ${Math.round(routeLen)} m, ${nBins} cells of ${BIN_M} m; route comes within ${routeSelfGap(route).toFixed(0)} m of itself (parts >100 m apart)`,
  );
  for (const r of rows) {
    const filled = r.phasic.filter((v) => v !== null).length;
    const thin = r.readingsPerCell.filter((c) => c > 0 && c < 20).length;
    console.log(
      `${r.file.padEnd(32)} ${r.kind.padEnd(8)} ${r.leg.padEnd(6)} ${String(r.minutes).padStart(5)} min  on route ${String(r.onRoutePct).padStart(3)}%  jumps ${String(r.jumpPct).padStart(5)}%  cells ${filled}/${nBins} (${thin} with <2 s of readings)`,
    );
  }
  for (const w of out.walks)
    console.log(
      `gate: ${w.file.padEnd(32)} ${w.atGateMin} min, turning point ${w.turnFromRouteEndM} m from route end`,
    );
}

main();
