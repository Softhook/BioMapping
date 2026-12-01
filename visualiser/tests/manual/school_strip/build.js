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
 * holding the strongest quick-reaction moment (peak phasic z), the mean tonic
 * z, the minute into the walk and the seconds spent there. The peak, not the
 * mean, is kept because a reaction lasts about 2 s and a cell about 8 s: the
 * mean hid two in five strong reactions. Phasic z can't fall below "no
 * reaction", so there is no "calmer than usual" for it. The route shape is
 * stored in metres from home, never as latitude/longitude, so the file
 * doesn't give away where home or the school is. This file holds no
 * coordinates either: home is worked out from the walks.
 *
 * Also works out how many legs share a strong reaction at the same 10 m by
 * luck alone (each leg slid along the route by a random amount, many times),
 * and prints checks: how much of each leg lies on the route, and how often a
 * reading's place along the route jumps further than walking allows (a sign
 * it snapped to the wrong part of the route).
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
// Drop-off or pickup comes from the time of day: a morning walk takes the
// child to school, an afternoon walk fetches them.
const WALKS = [
  'biomap_032.csv',
  'biomap_038.csv',
  'biomap_029.csv',
  'biomap_032b.csv',
  'biomap_033.csv',
  'biomap_037.csv',
  'biomap_2026-11-19_15-21-27.csv',
];
const REFERENCE = 'biomap_2026-11-19_15-21-27.csv'; // its leg there is the route
const GATE_M = 40; // within this of a walk's own turning point = at the gate
const OFF_ROUTE_M = 35; // further than this from the route = not on it
const JUMP_M_PER_S = 6; // faster than this along the route = a mis-snap
const BIN_M = 10;
const DELAY_S = 2;
const STRONG_Z = 2; // a cell "has a strong reaction" when its peak passes this
const START_CELLS = 6; // the first 60 m: the start-of-walk bump, kept apart
const SHUFFLES = 2000;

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

/**
 * Morning (before noon, London time) = drop-off, afternoon = pickup. Flipper
 * files from British Summer Time read an hour late, which never moves a
 * school run across noon.
 */
function kindOf(a) {
  if (!a.recordingStartTime) throw new Error('walk has no start time');
  const hour = +new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(a.recordingStartTime * 1000);
  return hour < 12 ? 'dropoff' : 'pickup';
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

function main() {
  const loaded = WALKS.map((file) => {
    const a = load(file);
    return { file, kind: kindOf(a), a };
  });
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
        pk: -Infinity,
        to: 0,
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
        c.pk = Math.max(c.pk, a.phasicZ[i].val);
        c.to += a.tonicZ[i].val;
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
        secondsInCell: acc.map((c) => +(c.c / a.sampleRate).toFixed(1)),
        reactionPeak: acc.map((c) => (c.c ? +c.pk.toFixed(3) : null)),
        tonic: acc.map((c) => cell(c, 'to')),
        minuteInWalk: acc.map((c) => cell(c, 't')),
      });
    }
  }

  const luck = luckCheck(rows, nBins);
  const out = {
    note: 'Experiment. Route in metres from home (x east, y north); no lat/lon.',
    settings: {
      binM: BIN_M,
      delayS: DELAY_S,
      gateM: GATE_M,
      offRouteM: OFF_ROUTE_M,
      lpfWindow: GSR_CONST.GSR_DEFAULT.lpfWindow,
      strongZ: STRONG_Z,
      startCells: START_CELLS,
    },
    luck,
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
    const filled = r.reactionPeak.filter((v) => v !== null).length;
    const thin = r.secondsInCell.filter((c) => c > 0 && c < 2).length;
    console.log(
      `${r.file.padEnd(32)} ${r.kind.padEnd(8)} ${r.leg.padEnd(6)} ${String(r.minutes).padStart(5)} min  on route ${String(r.onRoutePct).padStart(3)}%  jumps ${String(r.jumpPct).padStart(5)}%  cells ${filled}/${nBins} (${thin} with <2 s of readings)`,
    );
  }
  for (const w of out.walks)
    console.log(
      `gate: ${w.file.padEnd(32)} ${w.atGateMin} min, turning point ${w.turnFromRouteEndM} m from route end`,
    );
  console.log(
    `strong reactions past the first ${START_CELLS * BIN_M} m: busiest 10 m has ${luck.busiest} legs; luck alone reaches ${luck.luckTypical} (1 in 20: ${luck.luck95}). First ${START_CELLS * BIN_M} m: ${luck.startLegs} of ${luck.startOf} legs there (luck: ${luck.startLuck})`,
  );
}

/** Legs with a strong reaction in each cell, past the start. */
function hitsPerCell(peaks) {
  const n = peaks[0].length;
  const hits = new Array(n).fill(0);
  for (const r of peaks)
    for (let c = START_CELLS; c < n; c++)
      if (r[c] !== null && r[c] > STRONG_Z) hits[c]++;
  return hits;
}

/**
 * How busy the busiest cell gets by luck: each leg is slid round the route by
 * a random number of cells (keeping its own gaps and spacing), many times.
 */
function luckCheck(rows, nBins) {
  const peaks = rows.map((r) => r.reactionPeak);
  const busiest = Math.max(...hitsPerCell(peaks));
  const there = rows.filter((r) => r.leg === 'there');
  let seed = 20261201;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const maxes = [];
  for (let t = 0; t < SHUFFLES; t++) {
    const slid = peaks.map((r) => {
      const k = Math.floor(rand() * nBins);
      return r.map((_, i) => r[(i + k) % nBins]);
    });
    maxes.push(Math.max(...hitsPerCell(slid)));
  }
  maxes.sort((x, y) => x - y);
  const startHit = (r) =>
    r.reactionPeak
      .slice(0, START_CELLS)
      .some((v) => v !== null && v > STRONG_Z);
  // Chance that any one 60 m stretch past the start holds a strong reaction,
  // to compare the start of the legs there with.
  let windows = 0;
  let windowHits = 0;
  for (const r of peaks)
    for (let c = START_CELLS; c + START_CELLS <= nBins; c++) {
      const w = r.slice(c, c + START_CELLS).filter((v) => v !== null);
      if (w.length < START_CELLS - 2) continue;
      windows++;
      if (w.some((v) => v > STRONG_Z)) windowHits++;
    }
  return {
    busiest,
    startLuck: +((there.length * windowHits) / windows).toFixed(1),
    luckTypical: maxes[Math.floor(SHUFFLES / 2)],
    luck95: maxes[Math.floor(SHUFFLES * 0.95)],
    startLegs: there.filter(startHit).length,
    startOf: there.length,
  };
}

main();
