/**
 * Motion sensor check — the questions in docs/findings/motion_gps_review.md,
 * measured on the real Cardputer walks.
 *
 *   node tests/manual/motion_gap_holdout.js [track.csv ...]
 *
 * With no arguments it uses every walk in tracks/ that has the motion
 * columns and at least MIN_WALK_S of moving fixes.
 *
 * 1. Hidden GPS. For each gap length it hides every GPS fix inside windows
 *    of that length (one every length + SPACING_S seconds, at four offsets
 *    so every part of the walk is hidden once), rebuilds the path the same
 *    way the app does (collectFixes → filterFixes → reconstructFilteredGps)
 *    and measures how far the rebuilt path is from the hidden fixes. Four
 *    ways of rebuilding:
 *      GPS only       - motion columns ignored
 *      app            - what the app does: motion in the filter and in the
 *                       gap fill
 *      old stop rule  - as app, but the gap fill spreads its correction
 *                       over all of the gap's time, standing still or not
 *      filter only    - motion in the filter, plain curved gap fill
 *    It prints the typical (median) and worst 1 in 10 (90th percentile)
 *    distance in metres, per walk, then for all walks together, split into
 *    hidden fixes where the motion sensor says standing still and the rest.
 *
 *    The hidden fixes are the chip's own positions, not the true path: while
 *    the walker stands still they drift, so a rebuild that slides along with
 *    that drift scores slightly better here than one that holds the stop
 *    still. Use it to compare versions of the code, not as an accuracy
 *    figure.
 *
 * 2. GPS direction delay. Over 3 s stretches of walking, the change in the
 *    chip's direction (course) is compared with the gyro's turning, with the
 *    gyro shifted in time; the best-matching shift is how far the direction
 *    reading runs behind. The same is done with the direction worked out
 *    from the fixes' own positions, as a check that the gyro's timing is
 *    right (it should come out near 0).
 */
const fs = require('node:fs');
const path = require('node:path');

const V = path.resolve(__dirname, '../..');
const { GSRAnalyzer } = require(`${V}/src/signal/analyzer.mjs`);
const { GpsPipeline } = require(`${V}/src/gps/gps_pipeline.mjs`);
const { MotionImu } = require(`${V}/src/gps/motion_imu.mjs`);
const { GeoUtils } = require(`${V}/src/gps/geo_utils.mjs`);
const { GSR_CONST } = require(`${V}/src/core/constants.mjs`);

const TRACKS = path.resolve(V, '../tracks');
const GAP_LENGTHS_S = [2, 5, 10, 20, 30];
const SPACING_S = 15;
const OFFSETS = 4;
// Fixes at least this fast (m/s) count as moving when picking walks.
const MOVING_MS = 0.5;
const MIN_WALK_S = 60;
// Direction delay: stretch length (s), walking speed needed (m/s), shifts
// tried (s), the least turning (degrees, typical per stretch) worth
// measuring — a straight walk has nothing to line up — and the least match
// (0–1) that counts as the two lining up at all.
const DELAY_STRETCH_S = 3;
const DELAY_MIN_SPEED_MS = 0.9;
const DELAY_SHIFTS_S = [-2.5, 1.0];
const DELAY_MIN_TURN_DEG = 5;
const DELAY_MIN_MATCH = 0.5;

const DEG = Math.PI / 180;

// filter: motion in the Kalman filter; gaps: motion gap fill; oldStops: the
// gap fill ignores stillness (spreads its correction over all of the time).
const ARMS = {
  'GPS only': { filter: false, gaps: false },
  app: { filter: true, gaps: true },
  'old stop rule': { filter: true, gaps: true, oldStops: true },
  'filter only': { filter: true, gaps: false },
};

const quantile = (values, f) => {
  if (!values.length) return NaN;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(f * s.length))];
};
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function load(file) {
  const an = new GSRAnalyzer();
  const warn = console.warn;
  console.warn = () => {};
  try {
    an.parseCSV(fs.readFileSync(file, 'utf8'));
  } finally {
    console.warn = warn;
  }
  return an;
}

function fixRows(raw) {
  const rows = [];
  for (let k = 0; k < raw.length; k++) {
    if (raw[k]._isGpsFix && Number.isFinite(raw[k].lat)) rows.push(k);
  }
  return rows;
}

function movingSeconds(raw, rows) {
  let s = 0;
  for (let j = 1; j < rows.length; j++) {
    const r = raw[rows[j]];
    if (r.speedKts * GeoUtils.KNOTS_TO_MS >= MOVING_MS) {
      s += r.time - raw[rows[j - 1]].time;
    }
  }
  return s;
}

// --- 1. hidden GPS -------------------------------------------------------

function rebuild(raw, motion, arm) {
  const p = GSR_CONST.GPS_DEFAULT;
  const fixes = GpsPipeline.filterFixes(
    GpsPipeline.collectFixes(raw),
    p,
    null,
    raw,
    arm.filter ? motion : null,
  );
  let gapMotion = arm.gaps ? motion : null;
  if (gapMotion && arm.oldStops) {
    gapMotion = { ...motion, isStill: new Uint8Array(raw.length) };
  }
  const out = { snappedGps: null };
  GpsPipeline.reconstructFilteredGps(out, raw, fixes, p.maxSpeed, gapMotion);
  return out.filteredGps;
}

function emptyErrs() {
  const errs = {};
  for (const name of Object.keys(ARMS)) errs[name] = [];
  return errs;
}

/** Distances (m) from each rebuilt path to the hidden fixes, per arm, split
 * into fixes where the motion sensor says standing still and the rest. */
function scoreGapLength(raw, motion, rows, gapS) {
  const errs = { all: emptyErrs(), still: emptyErrs(), moving: emptyErrs() };
  const t0 = raw[rows[0]].time;
  const t1 = raw[rows[rows.length - 1]].time;
  const period = gapS + SPACING_S;
  for (let o = 0; o < OFFSETS; o++) {
    const hide = new Set();
    for (
      let ws = t0 + 5 + (o * period) / OFFSETS;
      ws + gapS < t1 - 5;
      ws += period
    ) {
      for (const k of rows) {
        if (raw[k].time > ws && raw[k].time < ws + gapS) hide.add(k);
      }
    }
    if (hide.size === 0) continue;
    const hidden = raw.map((r, k) =>
      hide.has(k) ? { ...r, _isGpsFix: false, lat: NaN, lon: NaN } : r,
    );
    for (const [name, arm] of Object.entries(ARMS)) {
      const built = rebuild(hidden, motion, arm);
      for (const k of hide) {
        const p = built[k];
        if (!p || !Number.isFinite(p.lat)) continue;
        const d = GeoUtils.haversineMeters(
          p.lat,
          p.lon,
          raw[k].lat,
          raw[k].lon,
        );
        errs.all[name].push(d);
        errs[motion.isStill[k] ? 'still' : 'moving'][name].push(d);
      }
    }
  }
  return errs;
}

const COL = 14;
function header(label) {
  return `${label.padEnd(16)}${Object.keys(ARMS)
    .map((n) => n.padEnd(COL))
    .join('')}`;
}
function row(label, errs) {
  const cells = Object.keys(ARMS).map((n) => {
    const e = errs[n];
    const cell = e.length
      ? `${quantile(e, 0.5).toFixed(2)} / ${quantile(e, 0.9).toFixed(2)}`
      : '-';
    return cell.padEnd(COL);
  });
  return `${label.padEnd(16)}${cells.join('')}`;
}

// --- 2. GPS direction delay ----------------------------------------------

/**
 * Best time shift (s) between the gyro's turning and a GPS direction, over
 * DELAY_STRETCH_S stretches between moving fixes; positive = the GPS
 * direction runs behind. `headingAt(j)` gives fix j's direction (radians,
 * anticlockwise from east) or NaN.
 */
function bestDelay(raw, motion, fixes, headingAt, fs) {
  const cum = new Float64Array(raw.length);
  for (let k = 1; k < raw.length; k++) {
    const dt = raw[k].time - raw[k - 1].time;
    cum[k] =
      cum[k - 1] + (motion.turnValid[k] ? motion.yawRateRadS[k] * dt : 0);
  }
  let best = null;
  const lo = Math.round(DELAY_SHIFTS_S[0] * fs);
  const hi = Math.round(DELAY_SHIFTS_S[1] * fs);
  for (let shift = lo; shift <= hi; shift++) {
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    let n = 0;
    for (let i = 0; i < fixes.length; i++) {
      let j = i;
      while (j < fixes.length && fixes[j].t - fixes[i].t < DELAY_STRETCH_S) j++;
      if (
        j >= fixes.length ||
        fixes[j].t - fixes[i].t > DELAY_STRETCH_S + 0.6
      ) {
        continue;
      }
      const hi0 = headingAt(i);
      const hj = headingAt(j);
      if (!Number.isFinite(hi0) || !Number.isFinite(hj)) continue;
      const ka = fixes[i].k + shift;
      const kb = fixes[j].k + shift;
      if (ka < 1 || kb >= raw.length) continue;
      let ok = true;
      for (let k = ka + 1; k <= kb && ok; k++) ok = motion.turnValid[k] === 1;
      if (!ok) continue;
      const gps = wrap(hj - hi0);
      const gyro = cum[kb] - cum[ka];
      sxy += gps * gyro;
      sxx += gyro * gyro;
      syy += gps * gps;
      n++;
    }
    if (n < 20) continue;
    const match = sxy / Math.sqrt(sxx * syy);
    if (!best || match > best.match) {
      best = {
        delayS: -shift / fs,
        match,
        n,
        turnDeg: Math.sqrt(syy / n) / DEG,
      };
    }
  }
  return best;
}

function delayReport(raw, motion, rows, fs) {
  const sc = GeoUtils.getGeodesicScale(raw[rows[0]].lat);
  const fixes = rows.map((k) => {
    const r = raw[k];
    return {
      k,
      t: r.time,
      e: r.lon * sc.degToMeterLon,
      n: r.lat * sc.degToMeterLat,
      speed: r.speedKts * GeoUtils.KNOTS_TO_MS,
      course: r.course,
    };
  });
  const walking = (f) => f.speed >= DELAY_MIN_SPEED_MS;
  const courseAt = (j) =>
    walking(fixes[j]) && Number.isFinite(fixes[j].course)
      ? (90 - fixes[j].course) * DEG
      : NaN;
  // Direction from the fixes' own positions, 1 s either side.
  const posHeading = fixes.map((f, i) => {
    let a = i;
    let b = i;
    while (a > 0 && f.t - fixes[a].t < 1) a--;
    while (b < fixes.length - 1 && fixes[b].t - f.t < 1) b++;
    const de = fixes[b].e - fixes[a].e;
    const dn = fixes[b].n - fixes[a].n;
    return walking(f) && Math.hypot(de, dn) > 1.6 ? Math.atan2(dn, de) : NaN;
  });
  const lines = [];
  for (const [label, at] of [
    ['direction reading', courseAt],
    ['positions (check)', (j) => posHeading[j]],
  ]) {
    const b = bestDelay(raw, motion, fixes, at, fs);
    if (!b) {
      lines.push(`  ${label}: too little walking to measure`);
    } else if (b.turnDeg < DELAY_MIN_TURN_DEG) {
      lines.push(
        `  ${label}: too few turns to measure (typical turn ${b.turnDeg.toFixed(1)}° per ${DELAY_STRETCH_S} s)`,
      );
    } else if (b.match < DELAY_MIN_MATCH) {
      lines.push(
        `  ${label}: no clear match with the gyro (best ${b.match.toFixed(2)} of 1)`,
      );
    } else {
      const when =
        Math.abs(b.delayS) < 0.05
          ? 'in step with the gyro'
          : `${Math.abs(b.delayS).toFixed(1)} s ${b.delayS > 0 ? 'behind' : 'ahead of'} the gyro`;
      lines.push(
        `  ${label}: ${when} (match ${b.match.toFixed(2)} of 1, ${b.n} stretches)`,
      );
    }
  }
  return lines;
}

// --- run -----------------------------------------------------------------

let files = process.argv.slice(2);
if (files.length === 0) {
  files = fs
    .readdirSync(TRACKS)
    .filter((f) => f.endsWith('.csv'))
    .map((f) => path.join(TRACKS, f));
}

const pooled = {};
let used = 0;
for (const file of files) {
  const an = load(file);
  if (!an.hasMotionData || !an.raw) continue;
  const raw = an.raw;
  const rows = fixRows(raw);
  if (rows.length < 2 || movingSeconds(raw, rows) < MIN_WALK_S) continue;
  const motion = MotionImu.analyze(raw, an.sampleRate);
  if (!motion) continue;
  used++;
  console.log(`\n${path.basename(file)}`);
  console.log(
    '  Hidden GPS: distance from the hidden fixes, metres (typical / worst 1 in 10)',
  );
  console.log(`  ${header('')}`);
  for (const gapS of GAP_LENGTHS_S) {
    const errs = scoreGapLength(raw, motion, rows, gapS);
    pooled[gapS] ||= {
      all: emptyErrs(),
      still: emptyErrs(),
      moving: emptyErrs(),
    };
    for (const part of ['all', 'still', 'moving']) {
      for (const name of Object.keys(ARMS)) {
        pooled[gapS][part][name].push(...errs[part][name]);
      }
    }
    console.log(`  ${row(`${gapS} s gaps`, errs.all)}`);
  }
  console.log('  GPS direction delay:');
  for (const l of delayReport(raw, motion, rows, an.sampleRate || 10)) {
    console.log(l);
  }
}

if (used === 0) {
  console.log('No walks with motion columns and enough moving GPS fixes.');
} else {
  console.log(
    `\nAll ${used} walks together: distance from the hidden fixes, metres (typical / worst 1 in 10)`,
  );
  for (const [part, title] of [
    ['all', 'every hidden fix'],
    ['moving', 'not standing still'],
    ['still', 'standing still (motion sensor)'],
  ]) {
    console.log(`  ${title}:`);
    console.log(`  ${header('')}`);
    for (const gapS of GAP_LENGTHS_S) {
      console.log(`  ${row(`${gapS} s gaps`, pooled[gapS][part])}`);
    }
  }
}
