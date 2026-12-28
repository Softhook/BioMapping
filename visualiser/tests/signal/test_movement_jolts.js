/**
 * MovementJolts (src/signal/movement_jolts.mjs): stretches where movement
 * jolted the reading, marked under the GSR graph.
 *
 * Made-up signals check the rules: a run of snap-backs (up, then straight
 * back down) is marked; one snap-back, a sharp real response (quick rise,
 * slow fall), small noise and rows with the cuffs off are not. Real
 * recordings in ../../tracks (gitignored, only on machines that have them)
 * check a walk with known jolts and still recordings without; those
 * tests skip when the files are missing.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { MovementJolts } = require('../../src/signal/movement_jolts.mjs');

const FS = 10;

/** Repeatable noise (mulberry32 + Box–Muller). */
function noise(n, sd, seed = 1) {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const u = Math.max(rand(), 1e-12);
    out[i] = sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  }
  return out;
}

/** 4 µS with 2 nS noise, `sec` long at `fs` rows a second. */
function flat(sec, fs = FS) {
  const n = Math.round(sec * fs);
  const times = Float64Array.from({ length: n }, (_, i) => i / fs);
  const vals = noise(n, 0.002);
  for (let i = 0; i < n; i++) vals[i] += 4;
  return { vals, times };
}

/** Add a one-row jump of `size` µS at each of the given seconds. */
function addSnaps(vals, secs, size, fs = FS) {
  for (const s of secs) vals[Math.round(s * fs)] += size;
}

test('a run of snap-backs is marked, around where they are', () => {
  const { vals, times } = flat(120);
  const at = [40, 42.5, 44, 47, 49.3, 51, 53.8, 56, 58];
  addSnaps(vals, at, 0.15);
  const spans = MovementJolts.find(vals, times, FS);
  assert.strictEqual(spans.length, 1);
  assert.strictEqual(spans[0].count, at.length);
  assert.ok(Math.abs(spans[0].tStart - 39.5) < 0.2, `start ${spans[0].tStart}`);
  assert.ok(Math.abs(spans[0].tEnd - 58.5) < 0.2, `end ${spans[0].tEnd}`);
  assert.deepStrictEqual(MovementJolts.spanAt(spans, 50), spans[0]);
  assert.strictEqual(MovementJolts.spanAt(spans, 70), null);
});

test('too few snap-backs, or too far apart, are not marked', () => {
  const one = flat(120);
  addSnaps(one.vals, [60], 0.3);
  assert.deepStrictEqual(MovementJolts.find(one.vals, one.times, FS), []);

  const four = flat(120);
  addSnaps(four.vals, [40, 42, 44, 46], 0.15);
  assert.deepStrictEqual(MovementJolts.find(four.vals, four.times, FS), []);

  const spread = flat(200);
  addSnaps(spread.vals, [20, 40, 60, 80, 100, 120], 0.15);
  assert.deepStrictEqual(MovementJolts.find(spread.vals, spread.times, FS), []);
});

test('small jumps are not snap-backs: under 40 nS, or under 1 % of the reading', () => {
  const small = flat(60);
  addSnaps(small.vals, [10, 12, 14, 16, 18, 20], 0.03);
  assert.deepStrictEqual(MovementJolts.find(small.vals, small.times, FS), []);

  // 60 nS on 9 µS is under 1 %.
  const high = flat(60);
  for (let i = 0; i < high.vals.length; i++) high.vals[i] += 5;
  addSnaps(high.vals, [10, 12, 14, 16, 18, 20], 0.06);
  assert.deepStrictEqual(MovementJolts.find(high.vals, high.times, FS), []);
});

test('sharp real responses (quick rise, slow fall) are not marked', () => {
  const { vals, times } = flat(200);
  // Ten big responses: up 0.8 µS in 0.3 s, back down over ~4 s.
  for (let k = 0; k < 10; k++) {
    const start = Math.round((20 + k * 8) * FS);
    for (let i = start; i < vals.length; i++) {
      const t = (i - start) / FS;
      const rise = Math.min(1, t / 0.3);
      vals[i] += 0.8 * rise * Math.exp(-Math.max(0, t - 0.3) / 4);
    }
  }
  assert.deepStrictEqual(MovementJolts.find(vals, times, FS), []);
});

test('rows with the cuffs off are left out', () => {
  const { vals, times } = flat(120);
  addSnaps(vals, [40, 42.5, 44, 47, 49.3, 51, 53.8, 56, 58], 0.15);
  const connected = new Uint8Array(vals.length).fill(1);
  connected.fill(0, 35 * FS, 65 * FS);
  assert.deepStrictEqual(MovementJolts.find(vals, times, FS, connected), []);
});

test('works at a slower row rate (live recordings, ~3.3 rows a second)', () => {
  const fs = 10 / 3;
  const { vals, times } = flat(120, fs);
  addSnaps(vals, [30, 33, 36, 39, 42, 45], 0.15, fs);
  const spans = MovementJolts.find(vals, times, fs);
  assert.strictEqual(spans.length, 1);
  assert.strictEqual(spans[0].count, 6);
});

test('motion sensor corroborates an isolated GSR snap-back; movement without a jump is not marked', () => {
  const n = 100 * FS;
  const makeMotion = () => ({
    valid: new Uint8Array(n).fill(1),
    turnValid: new Uint8Array(n).fill(1),
    isStill: new Uint8Array(n).fill(1),
    isMoving: new Uint8Array(n),
    amagG: new Float64Array(n).fill(1.0),
  });

  // 1. Normal walking with clean GSR -> zero amber spans.
  {
    const { vals, times } = flat(100);
    const m = makeMotion();
    m.isStill.fill(0);
    m.isMoving.fill(1);
    for (let i = 0; i < n; i++) m.amagG[i] = 1 + 0.25 * Math.sin(i * 0.6);
    assert.deepStrictEqual(MovementJolts.find(vals, times, FS, null, m), []);
  }

  // 2. Single GSR snap-back while still -> NOT flagged; same snap-back while moving -> flagged!
  {
    const { vals, times } = flat(100);
    addSnaps(vals, [50], 0.15);
    const stillMotion = makeMotion();
    assert.deepStrictEqual(
      MovementJolts.find(vals, times, FS, null, stillMotion),
      [],
    );

    const movingMotion = makeMotion();
    movingMotion.isStill.fill(0, 48 * FS, 52 * FS);
    const spans = MovementJolts.find(vals, times, FS, null, movingMotion);
    assert.strictEqual(spans.length, 1);
    assert.ok(spans[0].tStart <= 50 && spans[0].tEnd >= 50);
  }

  // 3. A device flip (!turnValid) or a hard knock with a steady reading is
  //    not marked; a snap-back during the flip is, and not with the cuffs off.
  {
    const { vals, times } = flat(100);
    const m = makeMotion();
    m.turnValid.fill(0, 20 * FS, 22 * FS);
    m.isStill.fill(0, 20 * FS, 22 * FS);
    m.amagG[70 * FS] = 2.0; // +1.0 g knock
    m.isStill[70 * FS] = 0;
    assert.deepStrictEqual(MovementJolts.find(vals, times, FS, null, m), []);

    addSnaps(vals, [21], 0.15);
    const spans = MovementJolts.find(vals, times, FS, null, m);
    assert.strictEqual(spans.length, 1);
    assert.ok(spans[0].tStart <= 21 && spans[0].tEnd >= 21);

    const off = new Uint8Array(n);
    assert.deepStrictEqual(MovementJolts.find(vals, times, FS, off, m), []);
  }

  // 4. Two lone snap-backs close together while handling are drawn as one.
  {
    const { vals, times } = flat(100);
    addSnaps(vals, [40, 41], 0.15);
    const m = makeMotion();
    m.isStill.fill(0, 39 * FS, 43 * FS);
    const spans = MovementJolts.find(vals, times, FS, null, m);
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(spans[0].count, 2);
    assert.ok(spans[0].tStart <= 40 && spans[0].tEnd >= 41);
  }

  // 5. Ordinary steady walking does NOT corroborate a lone snap-back; a knock
  //    or flip during walking DOES, and an abrupt stop/start transition DOES.
  {
    const { vals, times } = flat(100);
    addSnaps(vals, [50], 0.15);
    const steadyWalk = makeMotion();
    steadyWalk.isStill.fill(0);
    steadyWalk.isMoving.fill(1);
    for (let i = 0; i < n; i++)
      steadyWalk.amagG[i] = 1 + 0.25 * Math.sin(i * 0.6);
    assert.deepStrictEqual(
      MovementJolts.find(vals, times, FS, null, steadyWalk),
      [],
    );

    // Add a hard knock right at 50 s during the walk -> corroborated!
    steadyWalk.amagG[50 * FS] = 2.0;
    const knockSpans = MovementJolts.find(vals, times, FS, null, steadyWalk);
    assert.strictEqual(knockSpans.length, 1);
    assert.ok(knockSpans[0].tStart <= 50 && knockSpans[0].tEnd >= 50);

    // Abrupt stop transition right at 50 s (walking -> still) -> corroborated!
    const stopWalk = makeMotion();
    stopWalk.isStill.fill(0, 0, 50 * FS);
    stopWalk.isMoving.fill(1, 0, 50 * FS);
    const stopSpans = MovementJolts.find(vals, times, FS, null, stopWalk);
    assert.strictEqual(stopSpans.length, 1);
    assert.ok(stopSpans[0].tStart <= 50 && stopSpans[0].tEnd >= 50);
  }
});

// ── Real recordings ─────────────────────────────────────────────────────

const TRACKS = path.join(__dirname, '../../../tracks');

function loadCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let head = null;
  const t = [];
  const v = [];
  for (const L of lines) {
    if (!L || L[0] === '#') continue;
    if (!head) {
      head = L.split(',');
      continue;
    }
    const c = L.split(',');
    const ti = +c[head.indexOf('timestamp')];
    const gs = c[head.indexOf('gsr_raw')];
    if (Number.isFinite(ti) && gs !== '' && Number.isFinite(+gs)) {
      t.push(ti);
      v.push(+gs / 1000);
    }
  }
  const fs_ = (t.length - 1) / (t[t.length - 1] - t[0]);
  return { vals: v, times: t, fs: fs_ };
}

test('walk biomap_037.csv: jolts at 2:20–4:00 and 15:15–15:35 only', (t) => {
  const p = path.join(TRACKS, 'biomap_037.csv');
  if (!fs.existsSync(p)) return t.skip('recording not here');
  const { vals, times, fs: rate } = loadCsv(p);
  const spans = MovementJolts.find(vals, times, rate);
  assert.strictEqual(spans.length, 2, JSON.stringify(spans));
  assert.ok(spans[0].tStart > 130 && spans[0].tStart < 150);
  assert.ok(spans[0].tEnd > 230 && spans[0].tEnd < 250);
  assert.ok(spans[1].tStart > 910 && spans[1].tEnd < 940);
});

test('still skin recordings: no jolts', (t) => {
  const STILL = [
    'biomap_0077_nodate.csv',
    'biomap_2026-11-21_cardputer_00-29-07.csv',
    'biomap_live_2026-09-10T16-02-58-579Z.csv',
    'biomap_live_2026-09-10T17-19-29-255Z.csv',
  ];
  let ran = 0;
  for (const file of STILL) {
    const p = path.join(TRACKS, file);
    if (!fs.existsSync(p)) continue;
    const { vals, times, fs: rate } = loadCsv(p);
    assert.deepStrictEqual(MovementJolts.find(vals, times, rate), [], file);
    ran++;
  }
  if (!ran) t.skip('recordings not here');
});
