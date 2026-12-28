/**
 * Street strip maths (src/spatial/street_strip.mjs) on made-up walks whose
 * answers are known: passes and their direction, a street that bends back
 * near itself, the first 45 s, cuffs-off rows,
 * notes, and the luck line.
 */
const assert = require('node:assert');
const test = require('node:test');

const { StatsMath } = require('../../src/signal/stats_math.mjs');
const { StreetStrip } = require('../../src/spatial/street_strip.mjs');

const ORIGIN = { lat: 51.5, lon: -0.1 };
const frame = StreetStrip.frame(ORIGIN);

/**
 * A fake walk: one row every 0.5 s along `path` (metre points) at 1.4 m/s.
 * Options: z(t, x, y) for the phasic z, off(t) for rows with the cuffs off,
 * waits ({ at, s }) to stand still at path point `at`, labels [[t, text]].
 */
function fakeWalk(id, path, opts = {}) {
  const pts = [];
  const step = 0.7;
  for (let k = 0; k < path.length; k++) {
    if (k > 0) {
      const A = path[k - 1];
      const B = path[k];
      const L = Math.hypot(B.x - A.x, B.y - A.y);
      const n = Math.max(1, Math.round(L / step));
      for (let i = 1; i <= n; i++)
        pts.push({
          x: A.x + ((B.x - A.x) * i) / n,
          y: A.y + ((B.y - A.y) * i) / n,
        });
    } else pts.push({ ...path[0] });
    const wait = (opts.waits || []).find((w) => w.at === k);
    if (wait) for (let j = 0; j < wait.s / 0.5; j++) pts.push({ ...path[k] });
  }
  const raw = pts.map((_, i) => ({ time: 1000 + i * 0.5 }));
  const ll = pts.map((p) => frame.toLatLon(p.x, p.y));
  const z = opts.z || (() => 0);
  const analyzer = {
    raw,
    sampleRate: 2,
    gsrConnectedMask: opts.off
      ? Uint8Array.from(raw, (r) => (opts.off(r.time - 1000) ? 0 : 1))
      : null,
    getCoordinates: (i) => ll[i],
    placeOf: (i) => ll[i],
    phasicZ: pts.map((p, i) => ({ val: z(i * 0.5, p.x, p.y) })),
    _userPeakLabels: new Map(
      (opts.labels || []).map(([t, text]) => [1000 + t, text]),
    ),
  };
  return StreetStrip.prepareWalk(
    { id, name: id, color: '#000', analyzer },
    frame,
  );
}

const line = (x0, x1, y = 0) => [
  { x: x0, y },
  { x: x1, y },
];
const there = (len) => line(0, len);
const thereAndBack = (len) => [...line(0, len), { x: 0, y: 0 }];

test('a walk there and back gives two passes, one each way, covering the street', () => {
  const w = fakeWalk('a', thereAndBack(300), { waits: [] });
  const st = StreetStrip.buildLine(line(0, 300));
  assert.strictEqual(st.nCells, 30);
  const d = StreetStrip.compute(st, [w]);
  assert.strictEqual(d.rows.length, 2);
  assert.deepStrictEqual(
    d.rows.map((r) => r.dir),
    [1, -1],
  );
  for (const r of d.rows) assert.ok(r.share > 0.95, `share ${r.share}`);
});

test('a walk on a parallel street 40 m away is not on the street', () => {
  const near = fakeWalk('near', line(0, 300, 10));
  const far = fakeWalk('far', line(0, 300, 40));
  const st = StreetStrip.buildLine(line(0, 300));
  const d = StreetStrip.compute(st, [near, far]);
  assert.deepStrictEqual(
    d.rows.map((r) => r.walk.track.id),
    ['near'],
  );
});

test('a street that bends back near itself keeps each reading on the right arm', () => {
  // A hairpin: 200 m east, 12 m down, 200 m back west. Between 90 and 110 m
  // the GPS wobbles 7 m towards the other arm, which is then the nearer one.
  const U = [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
    { x: 200, y: -12 },
    { x: 0, y: -12 },
  ];
  const walked = [
    { x: 0, y: 0 },
    { x: 80, y: 0 },
    { x: 90, y: -7 },
    { x: 110, y: -7 },
    { x: 120, y: 0 },
    { x: 200, y: 0 },
    { x: 200, y: -12 },
    { x: 0, y: -12 },
  ];
  const w = fakeWalk('u', walked);
  const st = StreetStrip.buildLine(U);
  const d = StreetStrip.compute(st, [w]);
  assert.strictEqual(d.rows.length, 1, 'one pass, not split by the wobble');
  const cells = d.rows[0].cells;
  assert.ok(cells[10], 'the wobble stays at 100 m on the first arm');
  // Each cell's minute into the walk rises along the street: nothing landed
  // on the far arm early.
  const mins = cells.filter(Boolean).map((c) => c.minute);
  for (let k = 1; k < mins.length; k++)
    assert.ok(mins[k] >= mins[k - 1] - 1e-9, `cell order breaks at ${k}`);
});

test('leaving the street and coming back further along is one pass with a gap', () => {
  const detour = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 80 },
    { x: 200, y: 80 },
    { x: 200, y: 0 },
    { x: 300, y: 0 },
  ];
  const w = fakeWalk('d', detour);
  const st = StreetStrip.buildLine(line(0, 300));
  const d = StreetStrip.compute(st, [w]);
  assert.strictEqual(d.rows.length, 1);
  const r = d.rows[0];
  assert.ok(r.cells[5] && r.cells[25]);
  assert.strictEqual(r.cells[15], null);
});

test('a walk that only touches the street is left out and listed', () => {
  const brush = fakeWalk('brush', [
    { x: -100, y: 50 },
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: -100 },
  ]);
  const st = StreetStrip.buildLine(line(0, 300));
  const d = StreetStrip.compute(st, [brush]);
  assert.strictEqual(d.rows.length, 0);
  assert.deepStrictEqual(
    d.touched.map((w) => w.track.id),
    ['brush'],
  );
});

test('a reaction in the first 45 s shows but is left out of the counts', () => {
  // Strong everywhere: the start cells (first 45 s ≈ 63 m) keep their peak
  // for display but not for the counts.
  const w = fakeWalk('s', there(300), { z: () => 3 });
  const st = StreetStrip.buildLine(line(0, 300));
  const d = StreetStrip.compute(st, [w]);
  const r = d.rows[0];
  assert.ok(r.cells[0].start && r.cells[0].peak === 3);
  assert.strictEqual(d.counts[0], 0);
  assert.ok(!r.cells[20].start);
  assert.strictEqual(d.counts[20], 1);
});

test('rows with the cuffs off give no reading', () => {
  const w = fakeWalk('c', there(300), {
    z: () => 3,
    off: (t) => t > 100 && t < 150,
  });
  const st = StreetStrip.buildLine(line(0, 300));
  const d = StreetStrip.compute(st, [w]);
  const cells = d.rows[0].cells;
  // 100–150 s at 1.4 m/s ≈ 140–210 m: no reading there.
  assert.strictEqual(cells[17], null);
  assert.ok(cells[10] && cells[25]);
});

test('the strongest reading picks the cell colour and the moment a click opens', () => {
  const w = fakeWalk('p', there(300), {
    z: (_t, x) => (Math.abs(x - 155) < 1 ? 4 : 0),
  });
  const st = StreetStrip.buildLine(line(0, 300));
  const c = StreetStrip.compute(st, [w]).rows[0].cells[15];
  assert.strictEqual(c.peak, 4);
  assert.ok(Math.abs(w.placeX[c.peakRow] - 155) < 1);
});

test('notes land in the cell where they were made', () => {
  const w = fakeWalk('n', there(300), { labels: [[100, 'Dog']] });
  const st = StreetStrip.buildLine(line(0, 300));
  const notes = StreetStrip.compute(st, [w]).rows[0].notes;
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].text, 'Dog');
  // 100 s at 1.4 m/s = 140 m (cell 14).
  assert.ok(Math.abs(notes[0].cell - 14) <= 1, `cell ${notes[0].cell}`);
});

test('a spot shared by most passes beats luck; scattered reactions do not', () => {
  const walks = [];
  for (let k = 0; k < 8; k++) {
    // Each walk reacts at 205 m, and once more at its own place.
    const own = 80 + k * 25;
    walks.push(
      fakeWalk(`w${k}`, there(300), {
        z: (_t, x) => (Math.abs(x - 205) < 2 || Math.abs(x - own) < 2 ? 3 : 0),
      }),
    );
  }
  const st = StreetStrip.buildLine(line(0, 300));
  const d = StreetStrip.compute(st, walks);
  assert.strictEqual(d.rows.length, 8);
  assert.strictEqual(d.counts[20], 8);
  assert.ok(d.luck < 8);
  assert.deepStrictEqual(
    d.spots.map((s) => s.from),
    [20],
  );
});

test('the luck line is the same every time (seeded)', () => {
  const strong = [
    [1, 0, 0, 1, 0],
    [0, 1, 0, 0, 0],
    [0, 0, 1, 0, 1],
  ];
  const all = strong.map(() => [0, 1, 2, 3, 4]);
  assert.strictEqual(
    StreetStrip.luck(strong, all, 5),
    StreetStrip.luck(strong, all, 5),
  );
});

/** Passes that react at random places among the first `m` of `n` cells. */
function randomPasses(rand, passes, m, n) {
  return Array.from({ length: passes }, () =>
    Array.from({ length: n }, (_, c) => (c < m && rand() < 0.1 ? 1 : 0)),
  );
}
const firstCells = (m) => Array.from({ length: m }, (_, c) => c);

test('the part of a street nobody walked does not change the luck line', () => {
  const strong = randomPasses(StatsMath.seededRandom(3), 14, 18, 60);
  const covered = strong.map(() => firstCells(18));
  assert.strictEqual(
    StreetStrip.luck(strong, covered, 60),
    StreetStrip.luck(
      strong.map((s) => s.slice(0, 18)),
      covered,
      18,
    ),
  );
});

test('chance alone rarely stands out when every walk takes the same part', () => {
  // Nothing special anywhere. Slid over the whole street instead, about half
  // of these stood out.
  const rand = StatsMath.seededRandom(11);
  const covered = Array.from({ length: 14 }, () => firstCells(18));
  let stoodOut = 0;
  for (let k = 0; k < 200; k++) {
    const strong = randomPasses(rand, 14, 18, 60);
    const busiest = Math.max(
      ...firstCells(18).map((c) => strong.reduce((sum, s) => sum + s[c], 0)),
    );
    if (busiest > StreetStrip.luck(strong, covered, 60)) stoodOut++;
  }
  assert.ok(stoodOut <= 14, `${stoodOut} of 200 stood out`);
});

test('walks along part of a street are judged on that part', () => {
  // Eight walks along the first 150 m of a 500 m street. The first 45 s
  // (63 m) can't count, so reactions can only fall in the cells after that.
  const seen = [];
  const real = StreetStrip.luck;
  StreetStrip.luck = (strong, covered, n) => {
    seen.push(...covered);
    return real.call(StreetStrip, strong, covered, n);
  };
  try {
    const walks = Array.from({ length: 8 }, (_, k) =>
      fakeWalk(`p${k}`, line(0, 150), {
        z: (_t, x) => (Math.abs(x - 105) < 2 ? 3 : 0),
      }),
    );
    const st = StreetStrip.buildLine(line(0, 500));
    const d = StreetStrip.compute(st, walks);
    assert.strictEqual(d.rows.length, 8);
    assert.strictEqual(d.counts[10], 8);
  } finally {
    StreetStrip.luck = real;
  }
  for (const at of seen) {
    assert.ok(at[0] >= 6 && at[0] <= 7, `starts at cell ${at[0]}`);
    assert.ok(at[at.length - 1] <= 15, `ends at cell ${at[at.length - 1]}`);
  }
});

test('a street under 30 m is refused', () => {
  assert.strictEqual(StreetStrip.buildLine(line(0, 20)), null);
  assert.strictEqual(StreetStrip.buildLine([{ x: 0, y: 0 }]), null);
});

test('a note on arm 2 of a hairpin street stays on arm 2 even when slightly closer geometrically to arm 1', () => {
  // U-shaped street: arm 1 runs x: 0 -> 120 at y = 0, turn around x = 120 (y = 0 -> 16),
  // arm 2 runs x: 120 -> 0 at y = 16.
  const hairpin = [
    { x: 0, y: 0 },
    { x: 120, y: 0 },
    { x: 120, y: 16 },
    { x: 0, y: 16 },
  ];
  const st = StreetStrip.buildLine(hairpin);
  // Walk follows arm 1, around the bend, and back along arm 2, with a wobble
  // near (x=60) on arm 2 dipping to y=7 (closer geometrically to y=0 than y=16).
  const walkPath = [
    { x: 0, y: 0 },
    { x: 120, y: 0 },
    { x: 120, y: 16 },
    { x: 66, y: 16 },
    { x: 60, y: 7 },
    { x: 54, y: 16 },
    { x: 0, y: 16 },
  ];
  const tmpWalk = fakeWalk('hairpin', walkPath);
  // Find the row closest to the dip point (60, 7) on arm 2.
  let noteRow = -1;
  let bestD = Infinity;
  for (let i = 0; i < tmpWalk.placeX.length; i++) {
    const dist = Math.hypot(tmpWalk.placeX[i] - 60, tmpWalk.placeY[i] - 7);
    if (dist < bestD) {
      bestD = dist;
      noteRow = i;
    }
  }
  const noteTime = tmpWalk.t[noteRow];
  const w = fakeWalk('hairpin', walkPath, {
    labels: [[noteTime, 'on arm 2']],
  });
  const d = StreetStrip.compute(st, [w]);
  assert.strictEqual(d.rows.length, 1);
  assert.strictEqual(d.rows[0].notes.length, 1);
  // Arm 2 starts past 120 + 16 = 136 m -> cell >= 13 (arm 1 at x=60 would be cell 6).
  assert.ok(
    d.rows[0].notes[0].m > 136,
    `note should stay on arm 2 (> 136 m), got ${d.rows[0].notes[0].m} m`,
  );
});

test('each row counts for its own time, and a gap in the recording for two rows at most', () => {
  // 10 rows a second, with 5 s missing after the fourth row.
  const times = [0, 0.1, 0.2, 0.3, 5.3, 5.4];
  const analyzer = {
    raw: times.map((time) => ({ time })),
    sampleRate: 10,
    gsrConnectedMask: null,
    getCoordinates: () => ORIGIN,
    placeOf: () => ORIGIN,
    phasicZ: times.map(() => ({ val: 0 })),
    _userPeakLabels: new Map(),
  };
  const w = StreetStrip.prepareWalk({ id: 'g', analyzer }, frame);
  assert.deepStrictEqual(
    Array.from(w.dt, (s) => Math.round(s * 1000) / 1000),
    [0.1, 0.1, 0.1, 0.2, 0.1, 0.1],
  );
});
