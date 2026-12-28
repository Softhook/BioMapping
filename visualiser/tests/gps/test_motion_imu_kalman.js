/**
 * Accelerometer & gyroscope CSV reading, MotionImu extraction, gyro-aided
 * LTV Kalman + RTS smoother, ZUPT, and IMU dead-reckoning gap bridging.
 *
 * Run: node --test tests/gps/test_motion_imu_kalman.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GSRCSVParser } = require('../../src/signal/csv_parser.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GeoUtils } = require('../../src/gps/geo_utils.mjs');
const { GpsCvKalman } = require('../../src/gps/gps_cv_kalman.mjs');
const { GpsPipeline } = require('../../src/gps/gps_pipeline.mjs');
const { MotionImu } = require('../../src/gps/motion_imu.mjs');

const LAT0 = 51.55;
const LON0 = -0.07;
const { degToMeterLat: M_LAT, degToMeterLon: M_LON } =
  GeoUtils.getGeodesicScale(LAT0);
const MS_TO_KTS = 1 / GeoUtils.KNOTS_TO_MS;
const DEG = Math.PI / 180;

function rng(seed) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () =>
    Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function inv(A) {
  const n = A.length;
  return A.map((_, j) =>
    solve(
      A,
      A.map((_, i) => (i === j ? 1 : 0)),
    ),
  ).reduce(
    (acc, col, j) => {
      for (let i = 0; i < n; i++) acc[i][j] = col[i];
      return acc;
    },
    A.map(() => new Array(n).fill(0)),
  );
}

function toEN(p) {
  return { e: (p.lon - LON0) * M_LON, n: (p.lat - LAT0) * M_LAT };
}

function makeMotionCsv(rows) {
  const header =
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m,ax_mg,ay_mg,az_mg,gx_dps,gy_dps,gz_dps';
  const lines = [header];
  for (const r of rows) {
    lines.push(
      [
        r.t.toFixed(2),
        Number.isFinite(r.lat) ? r.lat.toFixed(7) : '',
        Number.isFinite(r.lon) ? r.lon.toFixed(7) : '',
        Number.isFinite(r.hdop) ? r.hdop.toFixed(1) : '',
        Number.isFinite(r.pdop) ? r.pdop.toFixed(1) : '',
        r.sats ?? '',
        r.fixType ?? '',
        Number.isFinite(r.speedKts) ? r.speedKts.toFixed(2) : '',
        Number.isFinite(r.course) ? r.course.toFixed(1) : '',
        (r.gsr ?? 5000).toFixed(1),
        Number.isFinite(r.hacc) ? r.hacc.toFixed(1) : '',
        Number.isFinite(r.ax) ? Math.round(r.ax) : '',
        Number.isFinite(r.ay) ? Math.round(r.ay) : '',
        Number.isFinite(r.az) ? Math.round(r.az) : '',
        Number.isFinite(r.gx) ? r.gx.toFixed(2) : '',
        Number.isFinite(r.gy) ? r.gy.toFixed(2) : '',
        Number.isFinite(r.gz) ? r.gz.toFixed(2) : '',
      ].join(','),
    );
  }
  return lines.join('\n');
}

// ── 1. CSV parsing & export round-trip ───────────────────────────────────────

test('CSV parser reads Cardputer motion columns and handles empty motion rows', () => {
  const csv = makeMotionCsv([
    {
      t: 0.0,
      lat: LAT0,
      lon: LON0,
      hdop: 1.2,
      sats: 10,
      fixType: 3,
      ax: -20,
      ay: 15,
      az: -998,
      gx: 0.12,
      gy: -0.34,
      gz: 12.5,
    },
    {
      t: 0.1,
      lat: LAT0,
      lon: LON0,
      hdop: 1.2,
      sats: 10,
      fixType: 3,
      ax: NaN,
      ay: NaN,
      az: NaN,
      gx: NaN,
      gy: NaN,
      gz: NaN,
    },
    {
      t: 0.2,
      lat: LAT0,
      lon: LON0,
      hdop: 1.2,
      sats: 10,
      fixType: 3,
      ax: -18,
      ay: 14,
      az: -1001,
      gx: 0.1,
      gy: -0.2,
      gz: 11.75,
    },
  ]);

  const parsed = GSRCSVParser.parse(csv);
  assert.strictEqual(parsed.hasMotionData, true);
  assert.strictEqual(parsed.raw.length, 3);
  assert.strictEqual(parsed.raw[0].ax_mg, -20);
  assert.strictEqual(parsed.raw[0].az_mg, -998);
  assert.strictEqual(parsed.raw[0].gz_dps, 12.5);
  assert.ok(Number.isNaN(parsed.raw[1].ax_mg));
  assert.ok(Number.isNaN(parsed.raw[1].gz_dps));
  assert.strictEqual(parsed.raw[2].gz_dps, 11.75);
});

test('CSV without motion columns sets hasMotionData = false and NaN fields', () => {
  const csv = 'timestamp,gsr_raw\n0.0,5000\n0.1,5010\n0.2,5020\n';
  const parsed = GSRCSVParser.parse(csv);
  assert.strictEqual(parsed.hasMotionData, false);
  assert.ok(Number.isNaN(parsed.raw[0].ax_mg));
  assert.ok(Number.isNaN(parsed.raw[0].gz_dps));
});

test('processed CSV export preserves motion columns on reload and second save is byte-identical', () => {
  const rows = [];
  for (let i = 0; i < 60; i++) {
    const t = i * 0.1;
    rows.push({
      t,
      lat: LAT0 + (i * 0.14) / M_LAT,
      lon: LON0,
      hdop: 1.2,
      pdop: 2.0,
      hacc: 2.0,
      sats: 12,
      fixType: 3,
      speedKts: 1.4 * MS_TO_KTS,
      course: 0,
      gsr: 5000 + 200 * Math.sin(t * 0.5),
      ax: i === 15 ? NaN : -15 + (i % 5),
      ay: i === 15 ? NaN : 10,
      az: i === 15 ? NaN : -1000 + 180 * Math.sin(2 * Math.PI * 1.8 * t),
      gx: i === 15 ? NaN : 0.25,
      gy: i === 15 ? NaN : -0.15,
      gz: i === 15 ? NaN : -1.5,
    });
  }
  const a = new GSRAnalyzer();
  a.parseCSV(makeMotionCsv(rows));
  assert.strictEqual(a.hasMotionData, true);
  a.analyze({ ...GSR_CONST.GSR_DEFAULT });
  GpsPipeline.ensureFilteredGps(a, { ...GSR_CONST.GPS_DEFAULT });
  const exported1 = a.exportToCSV(
    { ...GSR_CONST.GSR_DEFAULT },
    { ...GSR_CONST.GPS_DEFAULT },
  );
  assert.ok(exported1.includes(',ax_mg,ay_mg,az_mg,gx_dps,gy_dps,gz_dps'));

  const b = new GSRAnalyzer();
  b.parseCSV(exported1);
  assert.strictEqual(b.hasMotionData, true);
  for (let i = 0; i < a.raw.length; i++) {
    for (const { field } of GSR_CONST.MOTION_COLUMNS) {
      const want = a.raw[i][field];
      const got = b.raw[i][field];
      if (Number.isNaN(want)) {
        assert.ok(Number.isNaN(got), `row ${i} ${field} stays NaN`);
      } else {
        assert.ok(Math.abs(got - want) < 1e-6, `row ${i} ${field}`);
      }
    }
  }
  b.analyze({ ...GSR_CONST.GSR_DEFAULT });
  GpsPipeline.ensureFilteredGps(b, { ...GSR_CONST.GPS_DEFAULT });
  const exported2 = b.exportToCSV(
    { ...GSR_CONST.GSR_DEFAULT },
    { ...GSR_CONST.GPS_DEFAULT },
  );
  assert.strictEqual(exported2, exported1);
});

// ── 2. MotionImu extraction ──────────────────────────────────────────────────

test('MotionImu: gravity-projected yaw has the same sign screen-up, screen-down, and tilted', () => {
  // Turning anticlockwise at 30 deg/s around world UP:
  //   screen-up:   a = (0, 0, +1000), g = (0, 0, +30)   -> yaw = +30 deg/s
  //   screen-down: a = (0, 0, -1000), g = (0, 0, -30)   -> yaw = +30 deg/s
  //   tilted 30°:  u = (0, sin30, -cos30), g = 30 * u   -> yaw = +30 deg/s
  const cases = [
    { name: 'screen-up', ux: 0, uy: 0, uz: 1 },
    { name: 'screen-down', ux: 0, uy: 0, uz: -1 },
    { name: 'tilted-30', ux: 0, uy: 0.5, uz: -Math.sqrt(3) / 2 },
  ];
  for (const c of cases) {
    const raw = [];
    for (let i = 0; i < 60; i++) {
      raw.push({
        time: i * 0.1,
        ax_mg: c.ux * 1000,
        ay_mg: c.uy * 1000,
        az_mg: c.uz * 1000,
        gx_dps: c.ux * 30,
        gy_dps: c.uy * 30,
        gz_dps: c.uz * 30,
      });
    }
    const m = MotionImu.analyze(raw, 10);
    assert.ok(m, c.name);
    const midYawDps = m.yawRateRadS[30] / DEG;
    assert.ok(
      Math.abs(midYawDps - 30) < 0.2,
      `${c.name}: expected +30 deg/s, got ${midYawDps.toFixed(2)}`,
    );
    assert.strictEqual(m.turnValid[30], 1, `${c.name}: turnValid`);
  }
});

test('MotionImu: fast device flip sets turnValid = 0, empty motion rows add no turning', () => {
  const raw = [];
  for (let i = 0; i < 80; i++) {
    const isEmpty = i >= 21 && i <= 23; // readings lost (sensor memory overflowed)
    const isFlip = i >= 50 && i <= 54;
    raw.push({
      time: i * 0.1,
      ax_mg: isEmpty ? NaN : 0,
      ay_mg: isEmpty ? NaN : 0,
      az_mg: isEmpty ? NaN : -1000,
      gx_dps: isEmpty ? NaN : isFlip ? 120 : 0,
      gy_dps: isEmpty ? NaN : 0,
      gz_dps: isEmpty ? NaN : -20, // +20 deg/s anticlockwise (screen-down)
    });
  }
  const m = MotionImu.analyze(raw, 10);
  // Empty rows 21..23 stay invalid: nothing is copied in from row 20.
  for (let k = 21; k <= 23; k++) {
    assert.strictEqual(m.valid[k], 0, `row ${k} stays invalid`);
    assert.strictEqual(m.turnValid[k], 0, `row ${k} adds no turning`);
  }
  // Integrating 15..30 (1.5 s) counts only the 12 rows with readings:
  // 12 × 0.1 s × 20 deg/s = 24 deg, not the 30 deg a copied row would give.
  const turn = MotionImu.integrateYaw(m, raw, 15, 30);
  assert.strictEqual(turn.valid, true);
  assert.ok(
    Math.abs(turn.dTheta / DEG - 24) < 0.5,
    `yaw across empty rows: expected 24 deg, got ${(turn.dTheta / DEG).toFixed(2)}`,
  );
  // Flip rows 50..54 have perpRate = 120 deg/s > FLIP_PERP_DPS -> turnValid = 0.
  for (let k = 50; k <= 54; k++) {
    assert.strictEqual(m.turnValid[k], 0, `row ${k} flagged as flip`);
  }
  // A brief flip inside an interval must NOT scale up real turning elsewhere
  // in that interval (validFrac < 1 must not divide dTheta by validFrac).
  const turnAcrossFlip = MotionImu.integrateYaw(m, raw, 0, 79);
  assert.strictEqual(turnAcrossFlip.valid, true);
  assert.ok(
    turnAcrossFlip.dTheta / DEG < 160,
    `partial flip must not inflate yaw: got ${(turnAcrossFlip.dTheta / DEG).toFixed(1)} deg`,
  );
});

test('MotionImu: brisk walking tilt (55 deg/s) keeps turnValid and footsteps intact', () => {
  const raw = [];
  for (let i = 0; i < 200; i++) {
    const t = i * 0.1;
    const bounce = 250 * Math.sin(2 * Math.PI * 1.8 * t);
    // Periodic 55 deg/s pitch/roll peak at heel-strike (below FLIP_PERP_DPS = 80).
    const pitchPeak = i % 10 === 0 ? 55 : 5;
    raw.push({
      time: t,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000 + bounce,
      gx_dps: pitchPeak,
      gy_dps: 0,
      gz_dps: 0,
    });
  }
  const m = MotionImu.analyze(raw, 10);
  assert.ok(m);
  const validFrac = m.turnValid.reduce((s, v) => s + v, 0) / m.turnValid.length;
  assert.strictEqual(validFrac, 1, 'brisk walking tilt must not trigger flips');
  assert.ok(
    m.steps.length >= 30,
    `expected >=30 walking steps, got ${m.steps.length}`,
  );
});

test('MotionImu: yaw LPF suppresses 1 Hz stride sway while preserving a 90° turn integral', () => {
  const raw = [];
  for (let i = 0; i < 200; i++) {
    const t = i * 0.1;
    // 1 Hz stride-cadence sway (±40 deg/s) plus a 2 s 90° left turn at t ∈ [8, 10).
    const sway = 40 * Math.sin(2 * Math.PI * 1.0 * t);
    const turn = t >= 8.0 && t < 10.0 ? 45 : 0;
    raw.push({
      time: t,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: -(sway + turn),
    });
  }
  const m = MotionImu.analyze(raw, 10);
  assert.ok(m);
  // Straight stretch t ∈ [2, 6): RMS of filtered yaw should be strongly attenuated vs 40/√2 ≈ 28.3 deg/s.
  let sumSq = 0;
  let cnt = 0;
  for (let k = 20; k < 60; k++) {
    const y = m.yawRateRadS[k] / DEG;
    sumSq += y * y;
    cnt++;
  }
  const rmsStraight = Math.sqrt(sumSq / cnt);
  assert.ok(
    rmsStraight < 10,
    `expected 1 Hz sway RMS < 10 deg/s after LPF, got ${rmsStraight.toFixed(2)} deg/s`,
  );
  // Integrated yaw across the turn window t ∈ [6, 12] preserves the 90° turn.
  const integrated = MotionImu.integrateYaw(m, raw, 60, 120);
  assert.strictEqual(integrated.valid, true);
  assert.ok(
    Math.abs(integrated.dTheta / DEG - 90) < 3,
    `expected ~90 deg turn integral, got ${(integrated.dTheta / DEG).toFixed(2)} deg`,
  );
});

test('MotionImu: estimates and subtracts persistent gyro yaw bias on straight GPS walks', () => {
  // 25 s straight north walk at 1.4 m/s (4 Hz fixes) with a +2.0 deg/s gyro bias.
  const raw = [];
  for (let i = 0; i < 250; i++) {
    const t = i * 0.1;
    const isFix = i % 5 === 0 || i % 5 === 2;
    raw.push({
      time: t,
      _isGpsFix: isFix,
      hacc: isFix ? 1.5 : NaN,
      hdop: isFix ? 1.2 : NaN,
      speedKts: isFix ? 1.4 * MS_TO_KTS : NaN,
      course: isFix ? 0 : NaN,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: -2.0, // +2.0 deg/s anticlockwise bias (screen-down)
    });
  }
  const m = MotionImu.analyze(raw, 10);
  assert.ok(m);
  assert.ok(
    Math.abs(m.yawBiasDps - 2.0) < 0.1,
    `expected yawBiasDps ~2.0, got ${m.yawBiasDps.toFixed(3)}`,
  );
  assert.ok(
    Math.abs(m.yawRateRadS[120] / DEG) < 0.1,
    `expected bias-corrected yaw ~0 deg/s, got ${(m.yawRateRadS[120] / DEG).toFixed(3)}`,
  );
});

test('MotionImu: isolated pickup/knock bumps do not count as walking steps', () => {
  const raw = [];
  for (let i = 0; i < 100; i++) {
    // Two isolated bumps 0.5 s apart (fewer than MIN_WALK_STEPS = 3).
    const bump = i === 30 || i === 35 ? 350 : 0;
    raw.push({
      time: i * 0.1,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000 + bump,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: 0,
    });
  }
  const m = MotionImu.analyze(raw, 10);
  assert.ok(m);
  assert.strictEqual(m.steps.length, 0);
  assert.ok(m.isMoving.every((v) => v === 0));
});

test('MotionImu: detects steps, stillness, and self-calibrates step length from good GPS', () => {
  // 10 s still, then 20 s walking at 1.8 steps/s with true speed 1.35 m/s
  // (true step length = 1.35 / 1.8 = 0.75 m).
  const raw = [];
  for (let i = 0; i < 300; i++) {
    const t = i * 0.1;
    const walking = t >= 10;
    const bounce = walking ? 250 * Math.sin(2 * Math.PI * 1.8 * t) : 0;
    raw.push({
      time: t,
      _isGpsFix: true,
      hacc: 2.0,
      hdop: 1.2,
      speedKts: walking ? 1.35 * MS_TO_KTS : 0.02,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000 + bounce,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: 0,
    });
  }
  const m = MotionImu.analyze(raw, 10);
  assert.ok(m);
  // Mid-still stretch is marked still, not moving.
  assert.strictEqual(m.isStill[50], 1);
  assert.strictEqual(m.isMoving[50], 0);
  assert.strictEqual(m.speedMs[50], 0);
  // Mid-walking stretch is marked moving, not still.
  assert.strictEqual(m.isStill[200], 0);
  assert.strictEqual(m.isMoving[200], 1);
  assert.strictEqual(m.stepLengthCalibrated, true);
  assert.ok(
    Math.abs(m.stepLengthM - 0.75) < 0.04,
    `expected calibrated step length ~0.75 m, got ${m.stepLengthM.toFixed(3)} m`,
  );
});

// ── 3. Exact LTV gyro-aided Kalman + RTS smoother proof ──────────────────────

test('gyro-aided RTS smoother equals the brute-force least-squares solution of the LTV model', () => {
  const noise = rng(42);
  const times = [0, 1, 2.5, 3, 4.5, 6, 7.5];
  const dThetas = [0, 0.25, 0.6, -0.4, 0.8, 0.15, -0.5];
  const pts = [];
  let e = 0;
  let n = 0;
  let vE = 1.4;
  let vN = 0.0;
  for (let i = 0; i < times.length; i++) {
    if (i > 0) {
      const dt = times[i] - times[i - 1];
      const th = dThetas[i];
      const b0 = Math.abs(th) > 1e-6 ? (dt * Math.sin(th)) / th : dt;
      const b1 = Math.abs(th) > 1e-6 ? (dt * (1 - Math.cos(th))) / th : 0;
      const c = Math.cos(th);
      const s = Math.sin(th);
      e += b0 * vE - b1 * vN;
      n += b1 * vE + b0 * vN;
      const nvE = c * vE - s * vN;
      const nvN = s * vE + c * vN;
      vE = nvE;
      vN = nvN;
    }
    const spd = Math.hypot(vE, vN);
    const course = ((Math.atan2(vE, vN) * 180) / Math.PI + 360) % 360;
    pts.push({
      time: times[i],
      lat: LAT0 + (n + 0.5 * noise()) / M_LAT,
      lon: LON0 + (e + 0.5 * noise()) / M_LON,
      hacc: 3,
      dTheta: dThetas[i],
      ...(i === 3 ? {} : { speedKts: spd * MS_TO_KTS, course }),
    });
  }

  const K = GpsCvKalman;
  const q = K.ACCEL_PSD_WALK;
  const res = K.run(pts, { maxSpeed: 3 });
  assert.strictEqual(res.posRejected + res.velRejected + res.resets, 0);

  // Build exact normal equations for the LTV system with F_k(dt_k, dTheta_k).
  const N = pts.length * 4;
  const A = Array.from({ length: N }, () => new Array(N).fill(0));
  const b = new Array(N).fill(0);
  const addBlock = (rows, z, Rcov) => {
    const W = inv(Rcov);
    const m = rows.length;
    for (let a = 0; a < m; a++) {
      for (let c = 0; c < m; c++) {
        for (const [ia, ca] of rows[a]) {
          b[ia] += ca * W[a][c] * z[c];
          for (const [ic, cc] of rows[c]) A[ia][ic] += ca * W[a][c] * cc;
        }
      }
    }
  };

  const en = pts.map(toEN);
  const r0 = K.measurementVarianceM2(pts[0]);
  const s0 = K.INIT_SPEED_SIGMA_MS ** 2;
  addBlock(
    [[[0, 1]], [[1, 1]]],
    [en[0].e, en[0].n],
    [
      [r0, 0],
      [0, r0],
    ],
  );
  addBlock(
    [[[2, 1]], [[3, 1]]],
    [0, 0],
    [
      [s0, 0],
      [0, s0],
    ],
  );

  const F = new Float64Array(16);
  for (let i = 0; i < pts.length; i++) {
    const o = 4 * i;
    if (i > 0) {
      const dt = pts[i].time - pts[i - 1].time;
      K._fillF(F, dt, pts[i].dTheta);
      const qpp = (q * dt ** 3) / 3;
      const qpv = (q * dt ** 2) / 2;
      const qvv = q * dt;
      const Q4 = [
        [qpp, 0, qpv, 0],
        [0, qpp, 0, qpv],
        [qpv, 0, qvv, 0],
        [0, qpv, 0, qvv],
      ];
      const p = o - 4;
      const dynRows = [];
      for (let r = 0; r < 4; r++) {
        const terms = [[o + r, 1]];
        for (let c = 0; c < 4; c++) {
          if (F[r * 4 + c] !== 0) terms.push([p + c, -F[r * 4 + c]]);
        }
        dynRows.push(terms);
      }
      addBlock(dynRows, [0, 0, 0, 0], Q4);

      const r = K.positionVarianceM2(pts, i);
      addBlock(
        [[[o, 1]], [[o + 1, 1]]],
        [en[i].e, en[i].n],
        [
          [r, 0],
          [0, r],
        ],
      );
    }
    const v = K._dopplerVelocity(pts[i]);
    if (v) {
      addBlock(
        [[[o + 2, 1]], [[o + 3, 1]]],
        [v.vE, v.vN],
        [
          [v.rEE, v.rEN],
          [v.rEN, v.rNN],
        ],
      );
    }
  }

  const xs = solve(A, b);
  for (let i = 0; i < pts.length; i++) {
    const got = toEN(res.points[i]);
    assert.ok(
      Math.abs(got.e - xs[4 * i]) < 1e-6 &&
        Math.abs(got.n - xs[4 * i + 1]) < 1e-6,
      `fix ${i}: smoother (${got.e}, ${got.n}) vs least squares (${xs[4 * i]}, ${xs[4 * i + 1]})`,
    );
  }
});

// ── 4. Practical GPS improvements with IMU ───────────────────────────────────

test('gyro-aided Kalman tracks a sharp 90° street corner more accurately than GPS alone', () => {
  // Walk east for 20 s at 1.4 m/s, make a sharp 90° left turn over 2 s, then
  // walk north for 20 s, with realistic urban-canyon GPS noise (6 m) across
  // 10 seeds so the comparison reflects the model, not single-seed luck.
  let sumPlainSq = 0;
  let sumGyroSq = 0;
  let totalCnt = 0;

  for (let seed = 1; seed <= 10; seed++) {
    const noise = rng(100 + seed);
    const truth = [];
    const plainFixes = [];
    const gyroFixes = [];
    let e = 0;
    let n = 0;
    let heading = 0; // east
    for (let t = 0; t <= 42; t++) {
      let dTheta = 0;
      if (t > 20 && t <= 22) dTheta = Math.PI / 2 / 2; // 45°/s for 2 s
      if (t > 0) {
        const hMid = heading + 0.5 * dTheta;
        e += 1.4 * Math.cos(hMid);
        n += 1.4 * Math.sin(hMid);
        heading += dTheta;
      }
      truth.push([e, n]);
      const lat = LAT0 + (n + 6 * noise()) / M_LAT;
      const lon = LON0 + (e + 6 * noise()) / M_LON;
      plainFixes.push({ time: t, lat, lon, hacc: 6 });
      gyroFixes.push({ time: t, lat, lon, hacc: 6, dTheta });
    }

    const outPlain = GpsCvKalman.apply(plainFixes);
    const outGyro = GpsCvKalman.apply(gyroFixes);

    // Measure corner accuracy in [19..24] s around the 90° turn.
    for (let t = 19; t <= 24; t++) {
      const pp = toEN(outPlain[t]);
      const pg = toEN(outGyro[t]);
      sumPlainSq += (pp.e - truth[t][0]) ** 2 + (pp.n - truth[t][1]) ** 2;
      sumGyroSq += (pg.e - truth[t][0]) ** 2 + (pg.n - truth[t][1]) ** 2;
      totalCnt++;
    }
  }

  const rmsPlain = Math.sqrt(sumPlainSq / totalCnt);
  const rmsGyro = Math.sqrt(sumGyroSq / totalCnt);
  assert.ok(
    rmsGyro < rmsPlain * 0.85,
    `gyro corner RMS (${rmsGyro.toFixed(2)} m) should beat plain CV (${rmsPlain.toFixed(2)} m)`,
  );
});

test('IMU ZUPT locks a drifting stop even without Doppler, and rejects on a smooth bus ride', () => {
  // 1. Standing still for 25 s with slow GPS wander (~2 m total, < 2 m per 5 s)
  // and NO Doppler speed — plain GPS-only cannot pin stops without speed.
  const stopPts = [];
  for (let t = 0; t < 25; t++) {
    stopPts.push({
      time: t,
      lat: LAT0 + (1.8 * Math.sin(t / 8)) / M_LAT,
      lon: LON0 + (1.8 * Math.cos(t / 10)) / M_LON,
      hacc: 3,
      imuStill: true,
    });
  }
  const stopRes = GpsCvKalman.run(stopPts);
  assert.strictEqual(stopRes.stopsPinned, 1);
  assert.ok(stopRes.zuptUsed > 0);
  // Every smoothed point stays tightly clustered at the stop mean.
  const p0 = toEN(stopRes.points[0]);
  for (const pt of stopRes.points) {
    const p = toEN(pt);
    assert.ok(Math.hypot(p.e - p0.e, p.n - p0.n) < 0.05);
  }

  // 2. Smooth bus ride at 10 m/s east with flat accelerometer (imuStill = true):
  // χ² gate must reject ZUPT and never pin the track.
  const busPts = [];
  for (let t = 0; t < 20; t++) {
    busPts.push({
      time: t,
      lat: LAT0,
      lon: LON0 + (10 * t) / M_LON,
      hacc: 3,
      speedKts: 10 * MS_TO_KTS,
      course: 90,
      imuStill: true,
    });
  }
  const busRes = GpsCvKalman.run(busPts, { maxSpeed: 12 });
  assert.strictEqual(busRes.stopsPinned, 0);
  assert.ok(busRes.zuptRejected >= 15);
  const endBus = toEN(busRes.points[busRes.points.length - 1]);
  assert.ok(Math.abs(endBus.e - 190) < 2, `bus end E=${endBus.e.toFixed(1)}`);
});

test('GpsPipeline bridges a 10 s GPS dropout around a 90° corner using 10 Hz IMU dead-reckoning', () => {
  // Walk east for 15 s (10 Hz fixes), then 10 s GPS dropout during which the
  // walker continues east 5 s, turns 90° left over 1 s, and walks north 4 s,
  // then 15 s of GPS fixes walking north.
  const raw = [];
  const truth = [];
  let e = 0;
  let n = 0;
  let heading = 0;
  for (let i = 0; i <= 400; i++) {
    const t = i * 0.1;
    let yawDps = 0;
    if (t > 20.0 && t <= 21.0) yawDps = 90; // 90° left turn inside the GPS gap
    if (i > 0) {
      const dYaw = yawDps * DEG * 0.1;
      const hMid = heading + 0.5 * dYaw;
      e += 1.4 * 0.1 * Math.cos(hMid);
      n += 1.4 * 0.1 * Math.sin(hMid);
      heading += dYaw;
    }
    truth.push([e, n]);
    const inGap = t > 15.0 && t < 25.0;
    const bounce = 250 * Math.sin(2 * Math.PI * 1.8 * t);
    const course = (90 - heading / DEG + 360) % 360;
    raw.push({
      time: t,
      val: 5.0,
      lat: inGap ? NaN : LAT0 + n / M_LAT,
      lon: inGap ? NaN : LON0 + e / M_LON,
      hdop: inGap ? NaN : 1.0,
      pdop: inGap ? NaN : 1.6,
      hacc: inGap ? NaN : 1.5,
      sats: inGap ? 0 : 14,
      fixType: inGap ? 0 : 3,
      speedKts: inGap ? NaN : 1.4 * MS_TO_KTS,
      course: inGap ? NaN : course,
      hasGps: !inGap,
      _isGpsFix: !inGap,
      // Screen-down carry: +up = -z, so anticlockwise yaw = -gz_dps.
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000 + bounce,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: -yawDps,
    });
  }

  const analyzerWithImu = { raw, sampleRate: 10, hasMotionData: true };
  GpsPipeline.ensureFilteredGps(analyzerWithImu, {
    maxHdop: 3.0,
    maxSpeed: 3.0,
  });

  const analyzerNoImu = { raw, sampleRate: 10, hasMotionData: false };
  GpsPipeline.ensureFilteredGps(analyzerNoImu, { maxHdop: 3.0, maxSpeed: 3.0 });

  // Check error right at the corner apex (t = 20.5 s, index 205).
  const pImu = toEN(analyzerWithImu.filteredGps[205]);
  const pNoImu = toEN(analyzerNoImu.filteredGps[205]);
  const [te, tn] = truth[205];
  const errImu = Math.hypot(pImu.e - te, pImu.n - tn);
  const errNoImu = Math.hypot(pNoImu.e - te, pNoImu.n - tn);
  assert.ok(
    errImu < 1.5 && errImu < errNoImu * 0.5,
    `corner error inside GPS gap: IMU ${errImu.toFixed(2)} m vs no-IMU ${errNoImu.toFixed(2)} m`,
  );
});

test('a stop inside a long GPS gap stays in one place on the drawn path', () => {
  // Walk east at 1.4 m/s with GPS, then 60 s without GPS (as inside a
  // shop): 10 s walking with shorter steps (1.1 m/s at the same cadence, so
  // the step speed is 27 % too high), 40 s standing still, 10 s walking;
  // then GPS again. The bridge must land on the next fix, but the
  // correction for the wrong step length must not move the stop.
  const raw = [];
  let e = 0;
  for (let i = 0; i <= 1000; i++) {
    const t = i * 0.1;
    const inGap = t > 20 && t < 80;
    const still = t >= 30 && t < 70;
    const v = still ? 0 : inGap ? 1.1 : 1.4;
    if (i > 0) e += v * 0.1;
    const fix = !inGap && (i % 2 === 0 || i % 5 === 0);
    const bounce = still ? 0 : 250 * Math.sin(2 * Math.PI * 1.8 * t);
    raw.push({
      time: t,
      val: 5.0,
      lat: fix ? LAT0 : NaN,
      lon: fix ? LON0 + e / M_LON : NaN,
      hdop: 1.0,
      pdop: 1.5,
      hacc: fix ? 1.5 : NaN,
      fixType: fix ? 3 : 0,
      speedKts: fix ? v * MS_TO_KTS : NaN,
      course: fix ? 90 : NaN,
      hasGps: fix,
      _isGpsFix: fix,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000 + bounce,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: 0,
    });
  }
  const an = { raw, sampleRate: 10, hasMotionData: true };
  GpsPipeline.ensureFilteredGps(an, { maxHdop: 3.0, maxSpeed: 3.0 });

  // Rows 310..690: the stop, less the half second at each end before the
  // motion sensor's 1 s stillness window has settled.
  const stopE = [];
  for (let i = 310; i <= 690; i++) stopE.push(toEN(an.filteredGps[i]).e);
  const spread = Math.max(...stopE) - Math.min(...stopE);
  assert.ok(spread < 0.05, `stop moved ${spread.toFixed(2)} m`);
  // It is drawn where the walker stood (38.9 m), give or take the step
  // length error of the 10 s before it, and the bridge still runs into the
  // first fix after the gap (row 800) without a jump.
  assert.ok(
    Math.abs(stopE[0] - 38.9) < 1.5,
    `stop at ${stopE[0].toFixed(1)} m`,
  );
  const join = toEN(an.filteredGps[800]).e - toEN(an.filteredGps[799]).e;
  assert.ok(join > 0 && join < 0.3, `step into the fix ${join.toFixed(2)} m`);
});

/**
 * 10 Hz rows of a walk east at 1.4 m/s with a stop in the middle, as in a
 * shop: the walker stands from `stopFrom` to `stopTo` (s) but the hands keep
 * moving, so the device is never held still. `fixAt(t, e)` returns the GPS
 * fields of a row or null for none; `e` is the true position (m east).
 */
function shopWalk({ stopFrom, stopTo, end, fixAt }) {
  const raw = [];
  let e = 0;
  for (let i = 0; i <= end * 10; i++) {
    const t = i / 10;
    const standing = t >= stopFrom && t < stopTo;
    const v = standing ? 0 : 1.4;
    if (i > 0) e += v * 0.1;
    // Steps bounce at 1.8 Hz; hands sway slowly and too weakly for a step.
    const bounce = standing
      ? 45 * Math.sin(2 * Math.PI * 0.7 * t)
      : 250 * Math.sin(2 * Math.PI * 1.8 * t);
    const fix = i % 5 === 0 || i % 5 === 3 ? fixAt(t, e, v) : null;
    raw.push({
      time: t,
      val: 5.0,
      lat: fix ? LAT0 + (fix.n ?? 0) / M_LAT : NaN,
      lon: fix ? LON0 + fix.e / M_LON : NaN,
      hdop: fix ? 1.0 : NaN,
      pdop: fix ? 1.5 : NaN,
      hacc: fix ? fix.hacc : NaN,
      fixType: fix ? 3 : 0,
      speedKts: fix ? fix.v * MS_TO_KTS : NaN,
      course: fix ? 90 : NaN,
      hasGps: !!fix,
      _isGpsFix: !!fix,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1000 + bounce,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: 0,
    });
  }
  return raw;
}

function drawnPath(raw) {
  const an = { raw, sampleRate: 10, hasMotionData: true };
  GpsPipeline.ensureFilteredGps(an, { maxHdop: 3.0, maxSpeed: 3.0 });
  return an.filteredGps.map(toEN);
}

test('a brief burst of GPS far off, inside a shop, does not pull the drawn path away', () => {
  // GPS for 20 s of walking and again from t = 160 s; in between the walker
  // stands from 25 to 155 s and the chip finds a position for a second or a
  // few, well away from the shop.
  const walk = (burst) =>
    shopWalk({
      stopFrom: 25,
      stopTo: 155,
      end: 180,
      fixAt: (t, e, v) => {
        if (t < 20 || t > 160) return { e, v, hacc: 1.5 };
        if (burst && t >= 90 && t <= 90 + burst.len) {
          return { e, n: burst.off, v: 0.6, hacc: burst.hacc };
        }
        return null;
      },
    });
  const clean = drawnPath(walk(null));
  const strayed = (burst) =>
    Math.max(
      ...drawnPath(walk(burst)).map((p, i) =>
        Math.hypot(p.e - clean[i].e, p.n - clean[i].n),
      ),
    );
  for (const burst of [
    { len: 1, off: 25, hacc: 8 },
    { len: 1, off: 60, hacc: 12 },
    { len: 1, off: 200, hacc: 25 },
    { len: 8, off: 60, hacc: 12 },
    // Claims to be accurate, but no steps could have led there.
    { len: 1, off: 60, hacc: 2 },
  ]) {
    const d = strayed(burst);
    assert.ok(
      d < 0.01,
      `${burst.len} s burst ${burst.off} m off claiming ${burst.hacc} m moved the path ${d.toFixed(1)} m`,
    );
  }
});

test('dropBriefBursts keeps good bursts, long runs, the ends of the walk and walks without steps data', () => {
  // Walking throughout; GPS at the start, a burst at t = 60 s, and GPS again
  // from t = 100 s.
  const walk = (burst, opts = {}) => {
    const raw = shopWalk({
      stopFrom: 1e9,
      stopTo: 1e9,
      end: 120,
      fixAt: (t, e, v) => {
        if (t < 20 || (t > 100 && !opts.endsWithBurst)) {
          return { e, v, hacc: 1.5 };
        }
        if (t >= 60 && t < 60 + burst.len) return { e, v, hacc: burst.hacc };
        return null;
      },
    });
    if (opts.noMotion) {
      for (const r of raw) if (r.time > 25 && r.time < 95) r.az_mg = NaN;
    }
    const pts = GpsPipeline.collectFixes(raw);
    const motion = MotionImu.analyze(raw, 10);
    const kept = GpsPipeline.dropBriefBursts(pts, raw, motion);
    const inBurst = (p) => p.time >= 60 && p.time < 60 + burst.len;
    assert.strictEqual(
      kept.filter((p) => !inBurst(p)).length,
      pts.filter((p) => !inBurst(p)).length,
      'fixes outside the burst are never dropped',
    );
    return kept.some(inBurst);
  };
  assert.strictEqual(walk({ len: 1, hacc: 8 }), false, 'weak burst');
  assert.strictEqual(walk({ len: 1, hacc: 2 }), true, 'good, within reach');
  assert.strictEqual(walk({ len: 15, hacc: 8 }), true, 'not brief');
  assert.strictEqual(
    walk({ len: 1, hacc: 8 }, { endsWithBurst: true }),
    true,
    'last fixes of the walk',
  );
  assert.strictEqual(
    walk({ len: 1, hacc: 8 }, { noMotion: true }),
    true,
    'motion readings missing around it',
  );
});

test('weak GPS wander while standing with busy hands is not drawn as walking', () => {
  // Stand from 20 to 100 s. The GPS wanders 15 m and reports a false 0.7 m/s.
  const wander = (hacc, v) =>
    shopWalk({
      stopFrom: 20,
      stopTo: 100,
      end: 120,
      fixAt: (t, e, walkV) =>
        t < 20 || t > 100
          ? { e, v: walkV, hacc: 1.5 }
          : { e, n: 15 * Math.sin((t - 20) / 12), v, hacc },
    });
  const raw = wander(8, 0.7);
  const motion = MotionImu.analyze(raw, 10);
  // The device itself is not still, so only the no-steps rule can apply.
  let deviceStill = 0;
  for (let i = 250; i < 950; i++) deviceStill += motion.isStill[i];
  assert.strictEqual(deviceStill, 0);
  const stillAt = (r, t) => {
    const m = MotionImu.analyze(r, 10);
    const fixes = MotionImu.enrichFixes(GpsPipeline.collectFixes(r), r, m);
    return fixes.find((f) => f.time >= t).imuStill;
  };
  assert.strictEqual(stillAt(raw, 60), true);
  assert.strictEqual(stillAt(raw, 10), false, 'walking');
  assert.strictEqual(stillAt(raw, 21), false, 'under 2 s since a step');
  assert.strictEqual(stillAt(wander(1.5, 0.7), 60), false, 'good signal');
  assert.strictEqual(stillAt(wander(8, 3), 60), false, 'a bus takes no steps');
  const noReadings = wander(8, 0.7);
  for (const r of noReadings) if (r.time > 55 && r.time < 65) r.az_mg = NaN;
  assert.strictEqual(stillAt(noReadings, 60), false, 'steps cannot be seen');

  const p = drawnPath(raw).slice(250, 950);
  let len = 0;
  for (let i = 1; i < p.length; i++) {
    len += Math.hypot(p[i].e - p[i - 1].e, p[i].n - p[i - 1].n);
  }
  assert.ok(len < 15, `drew ${len.toFixed(1)} m while standing`);
});

// ── 5. Motion-driven step display (HeartRate + GSRAnalyzer) ──────────────────

test('GSRAnalyzer uses motion sensor steps for stepRate/stepSummary even without GPS', () => {
  // 40 s indoor recording (no GPS): 15 s still, then 25 s walking at 108 steps/min (1.8 Hz).
  const rows = [];
  for (let i = 0; i < 400; i++) {
    const t = i * 0.1;
    const walking = t >= 15;
    const bounce = walking ? 250 * Math.sin(2 * Math.PI * 1.8 * t) : 0;
    rows.push({
      t,
      lat: NaN,
      lon: NaN,
      gsr: 5000 + 20 * Math.sin(t * 0.3),
      ax: 0,
      ay: 0,
      az: -1000 + bounce,
      gx: 0,
      gy: 0,
      gz: 0,
    });
  }
  const a = new GSRAnalyzer();
  a.parseCSV(makeMotionCsv(rows));
  a.analyze({ ...GSR_CONST.GSR_DEFAULT });

  const st = a.stepSummary;
  assert.ok(st);
  assert.strictEqual(st.source, 'motion');
  assert.ok(
    Math.abs(st.bpm - 108) < 3,
    `expected ~108 steps/min from motion sensor, got ${st.bpm}`,
  );
  assert.ok(st.stepCount >= 40, `expected >=40 steps, got ${st.stepCount}`);
  assert.ok(st.foundSec > 15, `expected >15 s walking, got ${st.foundSec}`);
  assert.ok(
    Math.abs(st.totalSec - 40) < 0.01,
    `expected ~40 s totalSec, got ${st.totalSec}`,
  );
  const share = st.foundSec / st.totalSec;
  assert.ok(
    share > 0.5 && share < 0.7,
    `expected walking share near 62.5%, got ${(share * 100).toFixed(1)}%`,
  );
  assert.strictEqual(a.motionSummary.steps.length, st.stepCount);
  // Still stretch has NaN stepRate; walking stretch has finite stepRate ~108.
  assert.ok(Number.isNaN(a.stepRate[50].val));
  assert.ok(Math.abs(a.stepRate[280].val - 108) < 3);
  // Motion data proves stillness indoors, so noSpeedSec stays 0.
  assert.strictEqual(a.heartSummary.noSpeedSec, 0);

  // Motion graph series exposes dynamic acceleration in mg, and LOWER_GRAPH_MODES has motion (not heartPulse).
  assert.ok(GSR_CONST.LOWER_GRAPH_MODES.motion);
  assert.strictEqual(GSR_CONST.LOWER_GRAPH_MODES.heartPulse, undefined);
  assert.strictEqual(a.motion.length, 400);
  assert.ok(Math.abs(a.motion[50].val) < 1);
  assert.ok(
    a.motion.slice(200, 350).some((d) => Math.abs(d.val) > 150),
    'expected walking bounce in analyzer.motion',
  );

  // Loading a non-motion CSV into the same analyzer drops the cached motion summary.
  a.parseCSV(
    [
      'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
      '0.00,51.5,-0.07,1.0,1.5,10,3,0.0,,5000,3.0',
      '0.10,,,,,,,,,5010,',
    ].join('\n'),
  );
  assert.strictEqual(a.hasMotionData, false);
  assert.strictEqual(a._motionSummary, undefined);
  assert.strictEqual(a._motionRaw, undefined);
  assert.deepStrictEqual(a.motion, []);
});

test('HeartRate: skips non-still fidgeting/handling for pulse, not just steady walking', () => {
  // 45 s indoor recording (no GPS) with a clean 75/min (1.25 Hz) GSR ripple
  // throughout, while the device is fidgeted with (40 mg jitter, so neither
  // still nor a walking bout). Pulse must be suppressed; the same GSR ripple
  // while held still is found.
  const makeRows = (fidget) => {
    const rows = [];
    for (let i = 0; i < 450; i++) {
      const t = i * 0.1;
      const gsr =
        5000 +
        3 * Math.sin(2 * Math.PI * 1.25 * t) +
        1.5 * Math.sin(2 * Math.PI * 2.5 * t);
      const jitter = fidget ? 40 * Math.sin(2 * Math.PI * 4.1 * t) : 0;
      rows.push({
        t,
        lat: NaN,
        lon: NaN,
        gsr,
        ax: 0,
        ay: 0,
        az: -1000 + jitter,
        gx: 0,
        gy: 0,
        gz: 0,
      });
    }
    return rows;
  };

  const fidgetAnalyzer = new GSRAnalyzer();
  fidgetAnalyzer.parseCSV(makeMotionCsv(makeRows(true)));
  fidgetAnalyzer.analyze({ ...GSR_CONST.GSR_DEFAULT });
  assert.strictEqual(fidgetAnalyzer.stepSummary.stepCount, 0);
  assert.strictEqual(fidgetAnalyzer.heartSummary.foundSec, 0);

  const stillAnalyzer = new GSRAnalyzer();
  stillAnalyzer.parseCSV(makeMotionCsv(makeRows(false)));
  stillAnalyzer.analyze({ ...GSR_CONST.GSR_DEFAULT });
  assert.ok(stillAnalyzer.heartSummary.foundSec >= 15);
  assert.ok(Math.abs(stillAnalyzer.heartSummary.bpm - 75) < 2);
});

test('MotionImu: interior missing-motion gap bridged smoothly without fake steps', () => {
  // 20 s held still: first half face up (+1 g), 1 s missing-motion gap,
  // second half tilted (1 g along x). Holding the old value would inject a
  // step jump at the end of the gap; linear bridging keeps the filters calm.
  const rows = [];
  for (let i = 0; i < 200; i++) {
    const inGap = i >= 95 && i < 105;
    const afterGap = i >= 105;
    rows.push({
      time: i * 0.1,
      ax_mg: inGap ? NaN : afterGap ? 1000 : 0,
      ay_mg: inGap ? NaN : 0,
      az_mg: inGap ? NaN : afterGap ? 0 : 1000,
      gx_dps: inGap ? NaN : 0,
      gy_dps: inGap ? NaN : 0,
      gz_dps: inGap ? NaN : 0,
      _isGpsFix: false,
    });
  }
  const m = MotionImu.analyze(rows, 10);
  assert.ok(m);
  assert.strictEqual(m.steps.length, 0);
  for (let i = 95; i < 105; i++) {
    assert.strictEqual(m.valid[i], 0);
    assert.strictEqual(m.turnValid[i], 0);
  }
});

test('MotionImu.analyze computes 5 s MAD physical effort (immune to 1.027 g offset, scales with bounce)', () => {
  const fs = 10;
  const n = 30 * fs; // 30 s: 0..10 still (with 1.027 g offset), 10..20 gentle walk, 20..30 brisk walk
  const raw = [];
  for (let k = 0; k < n; k++) {
    const t = k / fs;
    let bounce = 0;
    if (t >= 10 && t < 20) bounce = 150 * Math.sin(2 * Math.PI * 1.8 * t);
    else if (t >= 20) bounce = 350 * Math.sin(2 * Math.PI * 2.1 * t);
    raw.push({
      time: t,
      val: 2,
      ax_mg: 0,
      ay_mg: 0,
      az_mg: -1027 + bounce,
      gx_dps: 0,
      gy_dps: 0,
      gz_dps: 0,
    });
  }
  const m = MotionImu.analyze(raw, fs);
  assert.ok(m?.madMg);
  // Still stretch (t = 5 s): MAD ≈ 0 mg despite the +27 mg sensor offset
  assert.ok(m.madMg[5 * fs] < 1, `still MAD ${m.madMg[5 * fs]}`);
  // Gentle walk (t = 15 s): mean(|150 * sin|) = 150 * 2/pi ≈ 95.5 mg
  assert.ok(
    Math.abs(m.madMg[15 * fs] - 95.5) < 8,
    `gentle walk MAD ${m.madMg[15 * fs]}`,
  );
  // Brisk walk (t = 25 s): mean(|350 * sin|) = 350 * 2/pi ≈ 222.8 mg
  assert.ok(
    Math.abs(m.madMg[25 * fs] - 222.8) < 15,
    `brisk walk MAD ${m.madMg[25 * fs]}`,
  );
  assert.ok(m.madMg[25 * fs] > m.madMg[15 * fs] * 2);
});

// ── 6. Real Cardputer recording check (when tracks/ is present locally) ──────

const REAL_TRACK = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'tracks',
  'biomap_0031_2026-12-06_18-20-22.csv',
);

test('real Cardputer GPS+motion recording parses cleanly and pins stationary drift', {
  skip: !fs.existsSync(REAL_TRACK),
}, () => {
  const csv = fs.readFileSync(REAL_TRACK, 'utf8');
  const a = new GSRAnalyzer();
  a.parseCSV(csv);
  assert.strictEqual(a.hasMotionData, true);
  assert.strictEqual(a.hasGpsData, true);
  assert.strictEqual(a.raw.length, 1082);

  const motion = MotionImu.analyze(a.raw, a.sampleRate);
  assert.ok(motion);
  // Most of this desk/hand test is still, and the screen flip is flagged.
  let stillCount = 0;
  let flipCount = 0;
  for (let i = 0; i < motion.valid.length; i++) {
    if (motion.isStill[i]) stillCount++;
    if (motion.valid[i] && !motion.turnValid[i]) flipCount++;
  }
  assert.ok(stillCount > 700, `expected >700 still rows, got ${stillCount}`);
  assert.ok(flipCount > 0, 'expected screen-flip rows to be flagged');

  GpsPipeline.ensureFilteredGps(a, { ...GSR_CONST.GPS_DEFAULT });
  assert.strictEqual(a.filteredGps.length, a.raw.length);
  assert.ok(
    a.filteredGps.every(
      (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon),
    ),
  );
});

test('GpsPipeline.applyHaccGate rejects large real hAcc (> 30 m) while keeping 99.9 sentinel and NaN', () => {
  const pts = [
    { hacc: 3.5 },
    { hacc: 27 },
    { hacc: 40 },
    { hacc: 53 },
    { hacc: 74 },
    { hacc: 99.9 },
    { hacc: 112 },
    { hacc: NaN },
  ];
  const kept = GpsPipeline.applyHaccGate(pts);
  assert.deepStrictEqual(
    kept.map((p) => p.hacc),
    [3.5, 27, 99.9, NaN],
  );
});

test('IMU bridge does not invent phantom walking during non-stepping fidgeting in a long indoor stop', () => {
  // 180 s indoor gap between two anchors 4 m apart: cA is stopped (0 m/s),
  // cB is walking out (1.2 m/s). Inside the gap, the user is still for half
  // the time and gently fidgeting (non-still, non-walking) for the other half,
  // with zero walking steps. The bridge must stay near the 4 m chord rather
  // than integrating 0.6 m/s of fake walking over 90 s (~54 m).
  const fs = 10;
  const n = 180 * fs + 1;
  const data = new Array(n);
  const valid = new Uint8Array(n).fill(1);
  const turnValid = new Uint8Array(n).fill(1);
  const isStill = new Uint8Array(n);
  const isMoving = new Uint8Array(n);
  const yawRateRadS = new Float64Array(n);
  const speedMs = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    data[i] = { time: i / fs };
    if (i < n / 2) {
      isStill[i] = 1;
      speedMs[i] = 0;
    }
    // Second half: valid motion, not still, not walking (speedMs stays NaN).
  }
  const motion = { valid, turnValid, isStill, isMoving, yawRateRadS, speedMs };
  const cA = { lat: LAT0, lon: LON0, velE: 0, velN: 0 };
  const cB = { lat: LAT0 + 4 / M_LAT, lon: LON0, velE: 0, velN: 1.2 };
  const pts = GpsPipeline._buildImuBridgeSegment(
    data,
    motion,
    0,
    n - 1,
    cA,
    cB,
    180,
    3.0,
  );
  assert.ok(pts && pts.length === n - 2);
  let maxDist = 0;
  for (const p of pts) {
    const d = GeoUtils.haversineMeters(cA.lat, cA.lon, p.lat, p.lon);
    if (d > maxDist) maxDist = d;
  }
  assert.ok(
    maxDist < 6,
    `expected indoor bridge to stay near 4 m chord, strayed ${maxDist.toFixed(1)} m`,
  );
});
