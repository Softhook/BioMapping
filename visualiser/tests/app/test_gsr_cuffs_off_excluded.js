/**
 * A reading taken with the finger cuffs off is not skin conductance. These
 * tests check that such stretches are found (gsr_disconnect_repair.mjs) and
 * then left out everywhere a walk is measured against itself or placed on
 * the map: its peaks, its own scale (z-scores, Arousal Index), the
 * collective surface and Arousal Places. The summary, environmental and
 * junction statistics already followed this rule.
 *
 * Run: node --test tests/app/test_gsr_cuffs_off_excluded.js
 */

const assert = require('node:assert');
const test = require('node:test');

const { withJoin } = require('../support/join_for_stand_in.js');
const {
  detectAndRepairGsrDisconnects,
} = require('../../src/signal/gsr_disconnect_repair.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GSR_CONST } = require('../../src/core/constants.mjs');
const {
  GSRCollectiveManager,
} = require('../../src/spatial/collective_manager.mjs');
const { GSRArousalPlaces } = require('../../src/spatial/arousal_places.mjs');

const OPEN_NS = 16.9; // the board's open-circuit reading with the cuffs off

function mkRaw(vals) {
  return vals.map((val, i) => ({ time: i * 0.1, val }));
}

// Deterministic noise, so the tests never depend on luck.
function noise(i) {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x) - 0.5;
}

// Skin conductance in nS at 10 Hz: a slow drift with SCRs at `scrTimes`.
function skin(t, scrTimes) {
  let v = 5000 + 400 * Math.sin(t / 90);
  for (const t0 of scrTimes) {
    const d = t - t0;
    if (d > 0) v += 600 * (Math.exp(-d / 4) - Math.exp(-d / 0.7));
  }
  return v;
}

// ── Detection ───────────────────────────────────────────────────────────

test('cuffs taken off at the end, with one in-between reading, is found', () => {
  // Steady skin, then 163 → 36 (the 100 ms reading straddling the moment
  // they came off) → the open-circuit floor to the end of the file.
  const vals = [];
  for (let i = 0; i < 30; i++) vals.push(160 + (i % 4));
  vals.push(36.2);
  for (let i = 0; i < 40; i++) vals.push(OPEN_NS);
  const { spans } = detectAndRepairGsrDisconnects(mkRaw(vals));
  assert.strictEqual(spans.length, 1, 'the stretch at the end is found');
  assert.strictEqual(
    spans[0].startIdx,
    30,
    'it starts at the in-between reading',
  );
  assert.strictEqual(spans[0].endIdx, vals.length - 1);
});

test('the repair line starts from the last steady reading, not the in-between one', () => {
  const vals = [];
  for (let i = 0; i < 30; i++) vals.push(388 + (i % 3)); // 0-29 skin
  vals.push(73.3); // 30: cuffs coming off
  for (let i = 0; i < 20; i++) vals.push(OPEN_NS); // 31-50 off
  for (let i = 0; i < 30; i++) vals.push(400 + (i % 3)); // 51-80 back on
  const { vals: out, spans } = detectAndRepairGsrDisconnects(mkRaw(vals));
  assert.strictEqual(spans.length, 1);
  assert.strictEqual(spans[0].startIdx, 30);
  assert.strictEqual(spans[0].repaired, true);
  // Every bridged value lies between the two steady levels: no dip toward
  // the half-disconnected 73 nS.
  for (let i = 30; i <= spans[0].endIdx; i++) {
    assert.ok(out[i] >= 388 && out[i] <= 403, `row ${i}: ${out[i]}`);
  }
});

// ── The analysed walk ───────────────────────────────────────────────────

// 2 min with the cuffs off, then 5 min of skin with a clear SCR every 30 s.
function cuffsOffThenOnCsv() {
  const fs = 10;
  const offRows = 120 * fs;
  const onRows = 300 * fs;
  const scrs = [];
  for (let t = 140; t < 420; t += 30) scrs.push(t);
  const lines = ['timestamp,gsr_raw'];
  for (let i = 0; i < offRows + onRows; i++) {
    const t = i / fs;
    const v = i < offRows ? OPEN_NS : skin(t, scrs) + 2 * noise(i);
    lines.push(`${t.toFixed(2)},${v.toFixed(1)}`);
  }
  return { csv: lines.join('\n'), offRows };
}

function analysedWalk() {
  const { csv, offRows } = cuffsOffThenOnCsv();
  const a = new GSRAnalyzer();
  a.parseCSV(csv);
  a.analyze({ ...GSR_CONST.GSR_DEFAULT });
  return { a, offRows };
}

function meanStdOver(series, mask) {
  let s = 0;
  let ss = 0;
  let n = 0;
  for (let i = 0; i < series.length; i++) {
    if (!mask[i]) continue;
    s += series[i].val;
    ss += series[i].val ** 2;
    n++;
  }
  const mean = s / n;
  return { mean, std: Math.sqrt(ss / n - mean * mean) };
}

test('the analyser marks the cuffs-off rows as not real readings', () => {
  const { a, offRows } = analysedWalk();
  const mask = a.gsrConnectedMask;
  assert.ok(mask, 'a mask is built when there is a stretch');
  assert.strictEqual(mask[0], 0);
  assert.strictEqual(mask[offRows - 1], 0);
  assert.strictEqual(mask[a.raw.length - 1], 1);
});

test('no peak is reported inside a cuffs-off stretch', () => {
  const { a } = analysedWalk();
  const spans = a.gsrDisconnectSpans;
  for (const p of a.peaks) {
    for (const sp of spans) {
      assert.ok(
        p.index < sp.startIdx || p.index > sp.endIdx,
        `peak at ${a.raw[p.index].time} s is inside ${sp.startIdx}-${sp.endIdx}`,
      );
    }
  }
  assert.ok(
    a.peaks.length >= 5,
    `the real SCRs are still found (${a.peaks.length})`,
  );
});

test("a walk's own scale (z-scores, Arousal Index) comes from real readings only", () => {
  const { a } = analysedWalk();
  const mask = a.gsrConnectedMask;
  for (const key of ['tonicZ', 'phasicZ']) {
    const { mean, std } = meanStdOver(a[key], mask);
    assert.ok(Math.abs(mean) < 1e-6, `${key} mean over real readings ${mean}`);
    assert.ok(Math.abs(std - 1) < 1e-6, `${key} std over real readings ${std}`);
  }
  // A weighted sum of z-scores: centred on the real readings.
  const ai = meanStdOver(a.arousalIndex, mask);
  assert.ok(Math.abs(ai.mean) < 1e-6, `Arousal Index mean ${ai.mean}`);
});

test("SparsEDA's noise measure comes from real readings: the same as if the cuffs-off part had never been recorded", () => {
  const { csv, offRows } = cuffsOffThenOnCsv();
  const lines = csv.split('\n');
  const onlyOn = [lines[0], ...lines.slice(1 + offRows)].join('\n');
  const sigmaOf = (text) => {
    const a = new GSRAnalyzer();
    a.parseCSV(text);
    a.analyze({ ...GSR_CONST.GSR_DEFAULT });
    return a._noiseSigma();
  };
  const withOff = sigmaOf(csv);
  const ideal = sigmaOf(onlyOn);
  assert.ok(ideal > 0, `ideal ${ideal}`);
  // 2 of the 7 minutes are a flat floor; counted in, the measure drops
  // well below the ideal (the median step moves toward 0).
  assert.ok(
    Math.abs(withOff - ideal) / ideal < 0.05,
    `with cuffs-off part ${withOff} vs never recorded ${ideal}`,
  );
});

// ── Collective surface ──────────────────────────────────────────────────

// 20 rows at 1 Hz along a street, every row with a position; the first ten
// readings were taken with the cuffs off.
function halfOffTrack(id) {
  const n = 20;
  const filtered = [];
  const coords = [];
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    coords.push({ lat: 51.5, lon: -0.1 + i * 0.0002 });
    const on = i >= 10;
    mask[i] = on ? 1 : 0;
    filtered.push({ time: i, val: on ? 5 + (i % 2) : 0.0169 });
  }
  return {
    id,
    enabled: true,
    analyzer: withJoin({
      raw: new Array(n).fill(0).map((_, i) => ({ time: i })),
      sampleRate: 1,
      getCoordinates: (i) => coords[i] || null,
      placeOf: (i) => coords[i] || null,
      filtered,
      peaks: [],
      gsrConnectedMask: mask,
    }),
  };
}

test('collective: cuffs-off rows put no point on the surface and set no normal level', () => {
  const mgr = new GSRCollectiveManager();
  mgr.addTrack(halfOffTrack('t1'));
  const { points } = mgr._collectContourPoints(mgr.getActiveTracks(), {
    topographySource: 'gsr',
    useNormalization: true,
    temporalSmoothingWindow: 0,
  });
  assert.strictEqual(points.length, 10, 'only the ten real readings');
  for (const p of points) {
    assert.ok(
      p.lon >= -0.1 + 10 * 0.0002 - 1e-12,
      'none from the cuffs-off part',
    );
  }
  // Measured against the real readings alone (5 and 6), they sit at ±1.
  for (const p of points) {
    assert.ok(Math.abs(Math.abs(p.val) - 1) < 1e-9, `z ${p.val}`);
  }
});

// ── Arousal Places ──────────────────────────────────────────────────────

test('Arousal Places: time with the cuffs off is not time spent at a place', () => {
  const near = 8 / 111320;
  const n = 10;
  const trk = {
    id: 'A',
    sampleRate: 1,
    raw: Array.from({ length: n }, (_, i) => ({
      time: i,
      lat: near,
      lon: 0,
      hasGps: true,
    })),
    phasic: Array.from({ length: n }, (_, i) => ({ time: i, val: 1 })),
    // The first four readings were taken with the cuffs off.
    connected: Uint8Array.from({ length: n }, (_, i) => (i >= 4 ? 1 : 0)),
  };
  const [p] = GSRArousalPlaces.buildPlaces(
    [[{ lat: near, lon: 0, amplitude: 0.3, trackId: 'A', time: 6 }]],
    [trk],
    { mergeM: 35, footprintPadM: 10, dwellFloorS: 1, minMembers: 1 },
  );
  assert.ok(Math.abs(p.dwellSeconds - 6) < 1e-9, `dwell ${p.dwellSeconds}`);
  assert.ok(Math.abs(p.energy - 6) < 1e-9, `energy ${p.energy}`);
});

// ── Single-walk map colours ─────────────────────────────────────────────

test('map path: cuffs-off readings are grey and stay out of the colour scale', () => {
  global.window = global;
  global.GSR_CONST = GSR_CONST;
  const { superMock } = require('../support/realm_bridge.js');
  const { GSRMapPath } = require('../../src/map/manager/path.mjs');
  const { GpsPipeline } = require('../../src/gps/gps_pipeline.mjs');
  const { straightWalkCsv } = require('../support/response_delay_walks.js');

  const a = new GSRAnalyzer();
  a.parseCSV(straightWalkCsv({}));
  a.setResponseDelay(0);
  GpsPipeline.ensureFilteredGps(a, GSR_CONST.GPS_DEFAULT);
  a.analyze({ ...GSR_CONST.GSR_DEFAULT });
  // Mark the first third as taken with the cuffs off, and give those rows an
  // extreme value that would stretch the scale if it were used.
  const n = a.raw.length;
  const off = Math.floor(n / 3);
  a.gsrConnectedMask = Uint8Array.from({ length: n }, (_, i) =>
    i < off ? 0 : 1,
  );
  for (let i = 0; i < off; i++) a.arousalIndex[i].val = -50;

  const drawPoints = GpsPipeline.buildDrawPoints(
    a.raw,
    a.filteredGps,
    a.sampleRate,
    false,
    new Set(),
  );
  const mm = Object.create(GSRMapPath.prototype);
  mm.map = null;
  mm._unownedLayers = []; // the drawn path pieces land here (no track)
  mm.activeColoringMetric = 'arousalIndex';
  mm.spread = 'balanced';
  const savedL = global.L;
  global.L = superMock();
  try {
    mm._renderPathSegments(drawPoints, 5, a, null);
    assert.ok(mm._unownedLayers.length > 0, 'the path was drawn');
    for (const dp of drawPoints) {
      const v = mm._lastPathGetVal(dp);
      if (dp.origIdx < off) assert.strictEqual(v, null, `row ${dp.origIdx}`);
      else assert.ok(Number.isFinite(v), `row ${dp.origIdx}`);
    }
    assert.ok(mm._legendMinVal > -50, `scale starts at ${mm._legendMinVal}`);
  } finally {
    global.L = savedL;
  }
});

test('Arousal Places: a place row with no reading at all is treated the same with or without a cuffs-off stretch', () => {
  // Response delay 2 s at 1 Hz: the last two place rows get no reading.
  const near = 8 / 111320;
  const n = 10;
  const base = {
    id: 'A',
    sampleRate: 1,
    raw: Array.from({ length: n }, (_, i) => ({
      time: i,
      lat: near,
      lon: 0,
      hasGps: true,
    })),
    phasic: Array.from({ length: n }, (_, i) => ({ time: i, val: 1 })),
    responseDelay: 2,
    placeRowOf: (i) => i - 2,
  };
  const opts = { mergeM: 35, footprintPadM: 10, dwellFloorS: 1, minMembers: 1 };
  const cluster = [
    [{ lat: near, lon: 0, amplitude: 0.3, trackId: 'A', time: 6 }],
  ];
  const [plain] = GSRArousalPlaces.buildPlaces(cluster, [{ ...base }], opts);
  // Every reading real: a mask of all ones changes nothing.
  const [allOn] = GSRArousalPlaces.buildPlaces(
    cluster,
    [{ ...base, connected: new Uint8Array(n).fill(1) }],
    opts,
  );
  assert.strictEqual(allOn.dwellSeconds, plain.dwellSeconds);
  assert.strictEqual(allOn.energy, plain.energy);
});
