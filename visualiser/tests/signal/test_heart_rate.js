/**
 * HeartRate (src/signal/heart_rate.mjs): the pulse (or footstep) ripple in
 * the GSR.
 *
 * Made-up signals check the rules: a pulse buried in noise and slow sweat
 * changes is found at the right rate; plain noise and a once-a-second device
 * dip are not; a rhythm while GPS says the walker is moving is read as steps,
 * not pulse. Real recordings in ../../tracks (gitignored, only
 * on machines that have them) check the same on skin and the test
 * resistors; those tests skip when the files are missing.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HeartRate } = require('../../src/signal/heart_rate.mjs');

const FS = 10;

/** Repeatable noise (mulberry32 + Box–Muller). */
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

/**
 * µS signal: 5 µS level, slow sweat wander, noise (nS), and optionally a
 * pulse at `bpm` (nS) with its double, and a once-a-second dip (nS).
 */
function synth({
  seconds = 180,
  bpm = 0,
  pulseNs = 0,
  noiseNs = 1,
  dipNs = 0,
  seed = 1,
}) {
  const n = seconds * FS;
  const g = rng(seed);
  const vals = new Float64Array(n);
  const times = new Float64Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / FS;
    times[i] = t;
    let ns = 5000 + 200 * Math.sin((2 * Math.PI * t) / 90) + noiseNs * g();
    // Two sweat responses: quick rise, slow fall.
    for (const t0 of [50, 120]) {
      const d = t - t0;
      if (d > 0) ns += 150 * (1 - Math.exp(-d / 1.5)) * Math.exp(-d / 8);
    }
    if (bpm) {
      // The rate wanders a little, like a real one.
      const f = (bpm + 2 * Math.sin((2 * Math.PI * t) / 25)) / 60;
      ph += (2 * Math.PI * f) / FS;
      ns += pulseNs * (Math.sin(ph) + 0.4 * Math.sin(2 * ph + 0.7));
    }
    if (dipNs && i % FS === 3) ns -= dipNs;
    vals[i] = ns / 1000;
  }
  return { vals, times };
}

test('finds a 75/min pulse buried in noise and sweat changes', () => {
  const { vals, times } = synth({ bpm: 75, pulseNs: 1.5, noiseNs: 1.5 });
  const r = HeartRate.analyse(vals, times, FS);
  assert.ok(Math.abs(r.summary.bpm - 75) < 2, `typical rate ${r.summary.bpm}`);
  assert.ok(
    r.summary.foundSec / r.summary.totalSec > 0.6,
    `found in ${r.summary.foundSec} of ${r.summary.totalSec} s`,
  );
  // Roughly one beat per expected beat in the found time.
  const expected = (r.summary.foundSec * 75) / 60;
  assert.ok(
    r.beats.length > expected * 0.8 && r.beats.length < expected * 1.2,
    `${r.beats.length} beats, expected about ${expected.toFixed(0)}`,
  );
  // Blank outside found stretches, a rate inside them.
  assert.ok(r.bpm.some(Number.isFinite));
  for (const b of r.beats) assert.ok(Number.isFinite(r.bpm[b.index]));
});

test('finds a fast resting pulse (105/min) too', () => {
  const { vals, times } = synth({ bpm: 105, pulseNs: 1.5, noiseNs: 1.5 });
  const r = HeartRate.analyse(vals, times, FS);
  assert.ok(Math.abs(r.summary.bpm - 105) < 2, `typical rate ${r.summary.bpm}`);
});

test('plain noise and sweat changes: no pulse', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { vals, times } = synth({ noiseNs: 1.5, seed });
    const r = HeartRate.analyse(vals, times, FS);
    assert.strictEqual(r.summary.foundSec, 0, `seed ${seed}`);
    assert.strictEqual(r.beats.length, 0);
    assert.ok(Number.isNaN(r.summary.bpm));
  }
});

test('a once-a-second device dip is not read as a 60/min pulse', () => {
  const { vals, times } = synth({ noiseNs: 0.4, dipNs: 2.5 });
  const r = HeartRate.analyse(vals, times, FS);
  assert.strictEqual(r.summary.foundSec, 0);

  // Even if a dropped row shifts the dip's slot halfway through the recording,
  // chunked dip detection still catches and removes it.
  const slipped = synth({ noiseNs: 0.4, dipNs: 0 });
  const mid = slipped.vals.length >> 1;
  for (let i = 0; i < slipped.vals.length; i++) {
    const slot = i < mid ? 3 : 8; // 180° phase slip at midpoint
    if (i % FS === slot) slipped.vals[i] -= 2.5 / 1000;
  }
  const r2 = HeartRate.analyse(slipped.vals, slipped.times, FS);
  assert.strictEqual(r2.summary.foundSec, 0);
});

test('a real 60/min pulse on a clean board is not erased by dip removal', () => {
  const { vals, times } = synth({ bpm: 60, pulseNs: 1.5, noiseNs: 1.5 });
  const r = HeartRate.analyse(vals, times, FS);
  assert.ok(Math.abs(r.summary.bpm - 60) < 2, `typical rate ${r.summary.bpm}`);
  assert.ok(
    r.summary.foundSec / r.summary.totalSec > 0.6,
    `found in ${r.summary.foundSec} of ${r.summary.totalSec} s`,
  );
});

test('where GPS says the walker is moving, the rhythm is read as steps', () => {
  // A footstep-like rhythm at 105/min, while walking at 1.3 m/s.
  const { vals, times } = synth({ bpm: 105, pulseNs: 5, noiseNs: 1 });
  const moving = new Float64Array(vals.length).fill(1.3);
  const r = HeartRate.analyse(vals, times, FS, { speedMps: moving });
  assert.strictEqual(r.summary.foundSec, 0, 'no pulse while moving');
  assert.ok(r.summary.movingSec > 0);
  assert.ok(
    Math.abs(r.steps.summary.bpm - 105) < 2,
    `typical steps ${r.steps.summary.bpm}`,
  );
  assert.ok(r.steps.summary.foundSec / r.summary.totalSec > 0.6);
  const expected = (r.steps.summary.foundSec * 105) / 60;
  assert.ok(
    r.steps.beats.length > expected * 0.8 &&
      r.steps.beats.length < expected * 1.2,
    `${r.steps.beats.length} steps, expected about ${expected.toFixed(0)}`,
  );
  // Moving for the first half, no GPS fix (indoors) for the second: steps
  // in the first half only, pulse in the second half only.
  const half = new Float64Array(vals.length).fill(Number.NaN);
  for (let i = 0; i < vals.length / 2; i++) half[i] = 1.3;
  const r2 = HeartRate.analyse(vals, times, FS, { speedMps: half });
  assert.ok(r2.summary.foundSec > 0);
  assert.ok(r2.steps.summary.foundSec > 0);
  for (let i = 0; i < vals.length; i++)
    assert.ok(
      !(Number.isFinite(r2.bpm[i]) && Number.isFinite(r2.steps.bpm[i])),
      `both pulse and steps at ${i / FS} s`,
    );
  for (let i = 0; i < vals.length / 2 - 8 * FS; i++)
    assert.ok(!Number.isFinite(r2.bpm[i]), `pulse at ${i / FS} s while moving`);
  for (let i = vals.length / 2 + 8 * FS; i < vals.length; i++)
    assert.ok(
      !Number.isFinite(r2.steps.bpm[i]),
      `steps at ${i / FS} s while still`,
    );
});

test('no GPS speed (indoors): pulse only, never steps', () => {
  const { vals, times } = synth({ bpm: 105, pulseNs: 5, noiseNs: 1 });
  const r = HeartRate.analyse(vals, times, FS);
  assert.ok(r.summary.foundSec > 0);
  assert.strictEqual(r.steps.summary.foundSec, 0);
  assert.strictEqual(r.steps.beats.length, 0);
  assert.ok(!r.steps.bpm.some(Number.isFinite));
  assert.strictEqual(r.steps.bpm.length, vals.length);
});

test('a reading stuck at one value (no skin contact) is not read as a pulse', () => {
  // Stuck at 16.9 nS with one spike, like biomap_121.csv. The rounding
  // error left after the spike, shaped by the 1-second-tick step, used to
  // read as a steady 60 or 120 a minute.
  const n = 600 * FS;
  const times = Float64Array.from({ length: n }, (_, i) => i / FS);
  const stuck = new Float64Array(n).fill(0.0169);
  stuck[1000] = 0.3;
  const r = HeartRate.analyse(stuck, times, FS);
  assert.strictEqual(r.summary.foundSec, 0);
  // Also a disconnect bridged with a straight line, in the middle of a pulse.
  const { vals } = synth({ bpm: 75, pulseNs: 1.5, noiseNs: 1.5, seconds: 600 });
  const a = 200 * FS;
  const b = 400 * FS;
  for (let i = a; i < b; i++)
    vals[i] =
      vals[a - 1] + ((vals[b] - vals[a - 1]) * (i - a + 1)) / (b - a + 1);
  const r2 = HeartRate.analyse(vals, times, FS);
  assert.ok(r2.summary.foundSec > 0, 'pulse still found either side');
  for (let i = a + 10 * FS; i < b - 10 * FS; i++)
    assert.ok(!Number.isFinite(r2.bpm[i]), `rate at ${i / FS} s on the line`);
});

test('found time without GPS speed is reported, for the footsteps warning', () => {
  const { vals, times } = synth({ bpm: 75, pulseNs: 1.5, noiseNs: 1.5 });
  const none = HeartRate.analyse(vals, times, FS);
  assert.ok(none.summary.foundSec > 0);
  assert.strictEqual(none.summary.noSpeedSec, none.summary.foundSec);
  // Standing still with GPS speed known throughout: nothing to warn about.
  const still = new Float64Array(vals.length).fill(0.1);
  const known = HeartRate.analyse(vals, times, FS, { speedMps: still });
  assert.ok(known.summary.foundSec > 0);
  assert.strictEqual(known.summary.noSpeedSec, 0);
  // Speed known only for the first half: part of the found time is unknown.
  const half = new Float64Array(vals.length).fill(Number.NaN);
  half.fill(0.1, 0, vals.length / 2);
  const part = HeartRate.analyse(vals, times, FS, { speedMps: half });
  assert.ok(part.summary.noSpeedSec > 0);
  assert.ok(part.summary.noSpeedSec < part.summary.foundSec);
});

test('too short or too slow a recording gives an empty result', () => {
  const short = synth({ seconds: 20, bpm: 75, pulseNs: 2 });
  const r = HeartRate.analyse(short.vals, short.times, FS);
  assert.strictEqual(r.summary.foundSec, 0);
  assert.strictEqual(r.bpm.length, short.vals.length);
  assert.strictEqual(r.steps.bpm.length, short.vals.length);
  assert.strictEqual(r.steps.summary.foundSec, 0);
  const slow = HeartRate.analyse(short.vals, short.times, 4);
  assert.strictEqual(slow.summary.foundSec, 0);
});

// ── Real recordings (local only) ─────────────────────────────────────────
const TRACKS = path.join(__dirname, '../../../tracks');
const W = 'workshop_2026-11-23/BioMapping-3E5C_biomap_';

function loadCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let head = null;
  const t = [];
  const v = [];
  const sp = [];
  for (const L of lines) {
    if (!L || L[0] === '#') continue;
    if (!head) {
      head = L.split(',');
      continue;
    }
    const c = L.split(',');
    const ti = +c[head.indexOf('timestamp')];
    const g = +c[head.indexOf('gsr_raw')];
    if (Number.isFinite(ti) && Number.isFinite(g)) {
      t.push(ti);
      v.push(g / 1000);
      const kts = c[head.indexOf('speed_kts')];
      sp.push(kts ? +kts * 0.514444 : Number.NaN);
    }
  }
  return { vals: v, times: t, speedMps: sp };
}

const SKIN = [
  // [file, typical rate low, high]
  ['biomap_0077_nodate.csv', 70, 78],
  ['biomap_2026-11-21_cardputer_00-29-07.csv', 78, 85],
  [`${W}0073_nodate.csv`, 70, 78],
];
const RESISTOR = [
  'biomap_0003_nodate.csv',
  'biomap_0005_nodate.csv',
  'biomap_0006_nodate.csv',
  'biomap_0009_nodate.csv',
  'biomap_0010_nodate.csv',
  'biomap_0012 220_nodate.csv',
  `${W}0014_nodate.csv`,
  `${W}0071_nodate.csv`,
  'biomap_2026-11-20_23-04-31.csv',
  'biomap_2026-11-21_08-30-13.csv',
  'biomap_2026-11-22_09-22-542.csv',
  'biomap_2026-11-22_10-12-02 220.csv',
  'biomap_2026-11-22_10-29-54.csv',
  'biomap_2026-11-22_10-37-12 220.csv',
];

for (const [file, lo, hi] of SKIN) {
  test(`skin recording ${file}: pulse ${lo}–${hi}/min`, (t) => {
    const p = path.join(TRACKS, file);
    if (!fs.existsSync(p)) return t.skip('recording not here');
    const { vals, times } = loadCsv(p);
    const r = HeartRate.analyse(vals, times, FS);
    assert.ok(
      r.summary.bpm >= lo && r.summary.bpm <= hi,
      `typical ${r.summary.bpm}`,
    );
    assert.ok(r.summary.foundSec / r.summary.totalSec > 0.5);
  });
}

test('test resistor recordings: no pulse', (t) => {
  let ran = 0;
  for (const file of RESISTOR) {
    const p = path.join(TRACKS, file);
    if (!fs.existsSync(p)) continue;
    const { vals, times } = loadCsv(p);
    const r = HeartRate.analyse(vals, times, FS);
    assert.strictEqual(r.summary.foundSec, 0, file);
    ran++;
  }
  if (!ran) t.skip('recordings not here');
});

test('walk biomap_024.csv: steps 105–115/min while moving, no pulse', (t) => {
  const p = path.join(TRACKS, 'biomap_024.csv');
  if (!fs.existsSync(p)) return t.skip('recording not here');
  const { vals, times, speedMps } = loadCsv(p);
  const r = HeartRate.analyse(vals, times, FS, { speedMps });
  const s = r.steps.summary;
  assert.ok(s.bpm >= 105 && s.bpm <= 115, `typical steps ${s.bpm}`);
  assert.ok(s.foundSec / r.summary.totalSec > 0.8);
  assert.strictEqual(r.summary.foundSec, 0);
});

test('footsteps warning: only when enough of the found time had no GPS speed', () => {
  const w = (foundSec, noSpeedSec) =>
    HeartRate.mayBeFootsteps({ foundSec, noSpeedSec });
  assert.strictEqual(w(100, 100), true);
  assert.strictEqual(w(100, 20), true);
  assert.strictEqual(w(665, 31), false); // like walk 059: a few seconds only
  assert.strictEqual(w(100, 0), false);
  assert.strictEqual(w(0, 0), false);
  assert.strictEqual(HeartRate.mayBeFootsteps(null), false);
});

// ── The speed-ups in the per-window analysis give exactly the old answers ──

/** Median the way it was first written: sort everything, take the middle. */
function sortedMedian(a) {
  if (a.length === 0) return 0;
  const b = ArrayBuffer.isView(a)
    ? a.slice().sort()
    : [...a].sort((p, q) => p - q);
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : 0.5 * (b[m - 1] + b[m]);
}

/** Repeatable uniform numbers in [0, 1). */
function uniform(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('_median matches a full sort, ties, NaN, -0 and plain arrays included', () => {
  const u = uniform(11);
  const kinds = [
    () => Math.floor(u() * 4), // many ties
    () => u(),
    () => (u() < 0.05 ? NaN : u()),
    () => (u() < 0.3 ? -0 : u() < 0.5 ? 0 : u() - 0.5),
    () => u() ** 8 * 1e6,
  ];
  for (let t = 0; t < 20000; t++) {
    const len = 1 + Math.floor(u() * (t % 4 === 0 ? 300 : 40));
    const next = kinds[t % kinds.length];
    const plain = Array.from({ length: len }, next);
    if (t % 3 === 0) plain.sort((p, q) => p - q); // already in order
    const typed = Float64Array.from(plain);
    assert.ok(Object.is(HeartRate._median(typed.slice()), sortedMedian(typed)));
    assert.ok(Object.is(HeartRate._median(plain.slice()), sortedMedian(plain)));
  }
  // A plain array holding a non-number still sorts as before.
  const odd = [3, undefined, 1, 2];
  assert.ok(Object.is(HeartRate._median(odd.slice()), sortedMedian(odd)));
});

test('running background medians match sorting every stretch afresh', () => {
  const u = uniform(5);
  // Odd and even half-widths: an odd one moves the every-other-bin pattern
  // over by one where the low end stops being held at kmin.
  for (const wh of [1, 2, 5, 36, 37]) {
    for (let rep = 0; rep < 40; rep++) {
      const P = Float64Array.from({ length: 512 }, () =>
        rep % 2 ? Math.floor(u() * 6) : u() ** 4,
      );
      const kmin = 40 + (rep % 7);
      const kmax = 500 - (rep % 5);
      const step = 1 + (rep % 4);
      const nOut = Math.floor((kmax - kmin) / step) + 1;
      const got = new Float64Array(nOut);
      HeartRate._runningMedians(
        P,
        kmin,
        kmax,
        wh,
        step,
        got,
        new Float64Array(wh + 2),
      );
      for (let w = 0, k0 = kmin; k0 <= kmax; k0 += step, w++) {
        const stretch = [];
        const a = Math.max(kmin, k0 - wh);
        const b = Math.min(kmax, k0 + wh);
        for (let j = a; j <= b; j += 2) stretch.push(P[j]);
        assert.ok(
          Object.is(got[w], sortedMedian(Float64Array.from(stretch))),
          `wh ${wh}, step ${step}, k0 ${k0}`,
        );
      }
    }
  }
});
