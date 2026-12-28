/**
 * Unit tests for marching_squares.mjs (MarchingSquares.getContourLines) —
 * pure isoline-extraction algorithm.
 *
 * Run: node --test tests/render/test_marching_squares.js
 */

const assert = require('node:assert');
const test = require('node:test');

const { MarchingSquares } = require('../../src/render/marching_squares.mjs');

const BOUNDS_UNIT = { minLat: 0, maxLat: 1, minLon: 0, maxLon: 1 };

test('getContourLines: uniform grid entirely above isolevel returns no lines', () => {
  const grid = [
    [5, 5],
    [5, 5],
  ];
  const lines = MarchingSquares.getContourLines(grid, 2, 2, BOUNDS_UNIT, 1);
  assert.strictEqual(lines.length, 0);
});

test('getContourLines: uniform grid entirely below isolevel returns no lines', () => {
  const grid = [
    [0, 0],
    [0, 0],
  ];
  const lines = MarchingSquares.getContourLines(grid, 2, 2, BOUNDS_UNIT, 1);
  assert.strictEqual(lines.length, 0);
});

test('getContourLines: single corner above threshold produces exactly one segment (case 1)', () => {
  // SW corner (r=1,c=0) high, rest low → cellIndex bit 0 set → case 1.
  const grid = [
    [0, 0],
    [10, 0],
  ];
  const lines = MarchingSquares.getContourLines(grid, 2, 2, BOUNDS_UNIT, 5);
  assert.strictEqual(lines.length, 1);
  const [p1, p2] = lines[0];
  for (const p of [p1, p2]) {
    assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon));
  }
});

test('getContourLines: diagonal saddle (case 5) produces two segments', () => {
  // NW and SE high, NE and SW low → cellIndex = 8|2 = 10... use values matching case 5 (NW+SE bits: 8+2=10 not 5).
  // case 5 = bits NW(8) + SE... recompute: bit3=NW(8), bit2=NE(4), bit1=SE(2), bit0=SW(1).
  // case 5 = 0b0101 = NE(4) + SW(1) high, NW/SE low.
  const grid = [
    [0, 10],
    [10, 0],
  ];
  const lines = MarchingSquares.getContourLines(grid, 2, 2, BOUNDS_UNIT, 5);
  assert.strictEqual(
    lines.length,
    2,
    'ambiguous saddle case should emit two disjoint segments',
  );
});

test('getContourLines: all-null grid produces no lines and does not throw', () => {
  const grid = [
    [null, null],
    [null, null],
  ];
  const lines = MarchingSquares.getContourLines(grid, 2, 2, BOUNDS_UNIT, 1);
  assert.strictEqual(lines.length, 0);
});

test('getContourLines: mixed null/NaN cells are treated as masked but do not crash neighbouring cells', () => {
  const grid = [
    [0, 10, 0],
    [10, null, 10],
    [0, 10, 0],
  ];
  assert.doesNotThrow(() => {
    const lines = MarchingSquares.getContourLines(grid, 3, 3, BOUNDS_UNIT, 5);
    assert.ok(Array.isArray(lines));
    for (const [p1, p2] of lines) {
      assert.ok(Number.isFinite(p1.lat) && Number.isFinite(p1.lon));
      assert.ok(Number.isFinite(p2.lat) && Number.isFinite(p2.lon));
    }
  });
});

test('getContourLines: interpolated points fall within the supplied lat/lon bounds', () => {
  const grid = [
    [0, 20, 0],
    [20, 0, 20],
    [0, 20, 0],
  ];
  const bounds = { minLat: 51.0, maxLat: 51.1, minLon: -0.2, maxLon: -0.1 };
  const lines = MarchingSquares.getContourLines(grid, 3, 3, bounds, 10);
  assert.ok(lines.length > 0);
  for (const [p1, p2] of lines) {
    for (const p of [p1, p2]) {
      assert.ok(p.lat >= bounds.minLat - 1e-9 && p.lat <= bounds.maxLat + 1e-9);
      assert.ok(p.lon >= bounds.minLon - 1e-9 && p.lon <= bounds.maxLon + 1e-9);
    }
  }
});

test('getContourLines: a corner exactly at the level counts as inside', () => {
  // NOTE: this grid does NOT actually exercise interpolate()'s
  // `|v1-v2| < 1e-9` guard. With this NW=NE=5, isolevel=5 grid, cellIndex
  // works out to 13 (case: getB()+getR()), so the tied NW/NE pair (the top
  // edge) is never interpolated at all.
  //
  // In fact that guard is structurally unreachable through getContourLines()
  // for any non-masked grid: cellIndex bits come from the SAME `v >= isolevel`
  // predicate applied to both endpoints of every edge the switch table can
  // select, so two equal values always classify identically (both high or
  // both low) — meaning the switch table can never pick an edge whose own
  // two corners are numerically tied (a "crossing" edge, by construction,
  // needs corners on opposite sides of isolevel, which requires them to
  // differ). The guard only matters for interpolate() as a defensively
  // written helper (e.g. against a future edit to the case table), not for
  // any input reachable via the public API today.
  //
  // What this grid does check: the two corners at exactly 5 are inside, so the
  // line cuts off only the corner at 0, and ends on the corner that is at 5.
  const grid = [
    [5, 5],
    [10, 0],
  ];
  assert.deepStrictEqual(
    MarchingSquares.getContourLines(grid, 2, 2, BOUNDS_UNIT, 5),
    [
      [
        { lat: 1, lon: 0.5 },
        { lat: 0, lon: 1 },
      ],
    ],
  );
});

test('getContourLines: larger grid with a Gaussian-like bump produces a closed-ish ring of segments', () => {
  const rows = 10,
    cols = 10;
  const grid = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) {
      const dx = c - 4.5,
        dy = r - 4.5;
      row.push(100 * Math.exp(-(dx * dx + dy * dy) / 10));
    }
    grid.push(row);
  }
  const lines = MarchingSquares.getContourLines(
    grid,
    rows,
    cols,
    BOUNDS_UNIT,
    50,
  );
  assert.ok(
    lines.length >= 4,
    'a bump crossing the isolevel should yield multiple boundary segments',
  );
});

test('getContourLines and getContourLinesMulti give identical segments on random grids with saddles, nulls and NaN', () => {
  // The two are separate loops (the single-level one is kept apart for
  // speed), so this pins them together: same segments, same order, same
  // direction, for every level — including saddle cells (5/10), masked
  // corners, and levels that sit exactly on grid values.
  let seed = 11;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  let saddles = 0;
  for (let trial = 0; trial < 300; trial++) {
    const rows = 2 + Math.floor(rnd() * 9);
    const cols = 2 + Math.floor(rnd() * 9);
    const grid = Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => {
        const x = rnd();
        if (x < 0.08) return null;
        if (x < 0.12) return NaN;
        return Math.round(rnd() * 8) / 2; // 0–4 in halves: many exact ties
      }),
    );
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = grid[r][c];
        const b = grid[r][c + 1];
        const d = grid[r + 1][c];
        const e = grid[r + 1][c + 1];
        if ([a, b, d, e].every(Number.isFinite) && a > b && e > d && a > d)
          saddles++;
      }
    }
    const levels = [0.5, 1, 1.75, 2.5, 3];
    const multi = MarchingSquares.getContourLinesMulti(
      grid,
      rows,
      cols,
      BOUNDS_UNIT,
      levels,
    );
    for (const lv of levels) {
      assert.deepStrictEqual(
        MarchingSquares.getContourLines(grid, rows, cols, BOUNDS_UNIT, lv),
        multi.get(lv),
        `trial ${trial}, level ${lv}`,
      );
    }
  }
  assert.ok(saddles > 50, 'the random grids include plenty of saddle cells');
});

test('marching-squares saddles are disambiguated the same way on both diagonals', () => {
  const b = { minLat: 0, maxLat: 1, minLon: 0, maxLon: 1 };
  // Centre mean 0.7 ≥ 0.5 → highs joined → the two LOW corners are cut off.
  const lowCorners = (g) =>
    MarchingSquares.getContourLines(g, 2, 2, b, 0.5).map((seg) => {
      const lat = seg[0].lat + seg[1].lat < 1 ? 0 : 1;
      const lon = seg[0].lon + seg[1].lon < 1 ? 0 : 1;
      return `${lat}${lon}`;
    });
  const case5 = [
    [0.4, 1.0],
    [1.0, 0.4],
  ];
  const case10 = [
    [1.0, 0.4],
    [0.4, 1.0],
  ];
  assert.deepStrictEqual(lowCorners(case5).sort(), ['00', '11']);
  assert.deepStrictEqual(lowCorners(case10).sort(), ['01', '10']);
  for (const g of [case5, case10]) {
    assert.deepStrictEqual(
      MarchingSquares.getContourLines(g, 2, 2, b, 0.5),
      MarchingSquares.getContourLinesMulti(g, 2, 2, b, [0.5]).get(0.5),
    );
  }
});
