/**
 * Unit tests for label_placement.mjs (GSRLabelManager) — pure cartographic
 * label placement logic.
 *
 * Run: node --test tests/render/test_label_placement.js  (or `npm test` for the whole suite)
 */

const assert = require('node:assert');
const test = require('node:test');

// buildLabelledIcon() calls the global Leaflet `L.divIcon`; stub it before
// requiring the module so the module-level code doesn't need Leaflet itself.
global.L = { divIcon: (opts) => opts };

const { GSRLabelManager } = require('../../src/render/label_placement.mjs');
const { hyphenationPoints } = require('../../src/render/hyphenate.mjs');
const { candidateShapes } = require('../../src/render/label_typeset.mjs');

test('textWidth: empty string returns just the padding', () => {
  assert.strictEqual(GSRLabelManager.textWidth(''), 8);
});

test('textWidth: grows with character count and character class', () => {
  const short = GSRLabelManager.textWidth('a');
  const long = GSRLabelManager.textWidth('aaaaaaaaaa');
  assert.ok(long > short, 'longer text should be wider');

  const upper = GSRLabelManager.textWidth('W'); // wide uppercase
  const narrow = GSRLabelManager.textWidth('i'); // narrow lowercase
  assert.ok(
    upper > narrow,
    'wide glyphs should measure wider than narrow glyphs',
  );
});

test('textWidth: caps at 160px for very long strings', () => {
  const huge = GSRLabelManager.textWidth('M'.repeat(200));
  assert.strictEqual(huge, 160);
});

test('textWidth: always returns an integer (Math.ceil applied)', () => {
  const w = GSRLabelManager.textWidth('Stress Peak 12.3');
  assert.strictEqual(w, Math.round(w));
});

test('computeLabelPositions: empty input returns empty Map', () => {
  const result = GSRLabelManager.computeLabelPositions([]);
  assert.ok(result instanceof Map);
  assert.strictEqual(result.size, 0);
});

test('computeLabelPositions: single peak gets a placed label with a valid box', () => {
  const result = GSRLabelManager.computeLabelPositions([
    { idx: 0, px: 100, py: 100, text: 'A' },
  ]);
  assert.strictEqual(result.size, 1);
  const placed = result.get(0);
  assert.ok(placed, 'peak idx 0 should have a placement');
  assert.ok(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW'].includes(placed.dir));
  const { box } = placed;
  assert.ok(Number.isFinite(box.left) && Number.isFinite(box.top));
  assert.ok(box.right > box.left, 'box should have positive width');
  assert.ok(box.bottom > box.top, 'box should have positive height');
});

test('computeLabelPositions: peak without text falls back to a default width candidate set', () => {
  // No `text` field — textWidth() is skipped in favour of a fixed 120px width.
  const result = GSRLabelManager.computeLabelPositions([
    { idx: 7, px: 50, py: 50 },
  ]);
  assert.strictEqual(result.size, 1);
  const { box } = result.get(7);
  assert.strictEqual(box.right - box.left, 120);
});

test('computeLabelPositions: widely-spaced peaks all get placed with non-overlapping boxes', () => {
  const peaks = [
    { idx: 0, px: 0, py: 0, text: 'Peak A' },
    { idx: 1, px: 500, py: 0, text: 'Peak B' },
    { idx: 2, px: 0, py: 500, text: 'Peak C' },
    { idx: 3, px: 500, py: 500, text: 'Peak D' },
  ];
  const result = GSRLabelManager.computeLabelPositions(peaks);
  assert.strictEqual(
    result.size,
    4,
    'all 4 well-separated peaks should be placed',
  );

  const boxes = [...result.values()].map((r) => r.box);
  const overlaps = (a, b) =>
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(
        !overlaps(boxes[i], boxes[j]),
        `boxes ${i} and ${j} should not overlap`,
      );
    }
  }
});

test('computeLabelPositions: crowded cluster never returns more placements than input peaks', () => {
  // Many peaks crammed into a tiny area — some may be dropped by the greedy
  // pack step, but the result can never exceed the input count, and every
  // idx present must trace back to an input peak.
  const peaks = [];
  for (let i = 0; i < 12; i++) {
    peaks.push({
      idx: i,
      px: 10 + (i % 3),
      py: 10 + Math.floor(i / 3),
      text: `P${i}`,
    });
  }
  const result = GSRLabelManager.computeLabelPositions(peaks);
  assert.ok(result.size <= peaks.length);
  for (const idx of result.keys()) {
    assert.ok(peaks.some((p) => p.idx === idx));
  }
});

test('computeLabelPositions: a long horizontal row of peaks (all sharing Y bands) places every label without overlap', () => {
  // Exercises the Y-band overlap index at its worst case — every candidate box
  // sits in the same one or two vertical bands, so a naive band scan would meet
  // each neighbour in several bands. Spacing is generous enough that all fit.
  const peaks = [];
  for (let i = 0; i < 16; i++) {
    peaks.push({ idx: i, px: i * 90, py: 200, text: `P${i}` });
  }
  const result = GSRLabelManager.computeLabelPositions(peaks);
  assert.strictEqual(
    result.size,
    peaks.length,
    'every peak in the row should be placed',
  );

  const boxes = [...result.values()].map((r) => r.box);
  const overlaps = (a, b) =>
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(
        !overlaps(boxes[i], boxes[j]),
        `boxes ${i} and ${j} must not overlap`,
      );
    }
  }
});

test('computeLabelPositions: result never contains an overlapping pair, even for a dense grid', () => {
  const peaks = [];
  for (let i = 0; i < 40; i++) {
    peaks.push({
      idx: i,
      px: (i % 8) * 22,
      py: Math.floor(i / 8) * 16,
      text: `Peak ${i}`,
    });
  }
  const boxes = [...GSRLabelManager.computeLabelPositions(peaks).values()].map(
    (r) => r.box,
  );
  const overlaps = (a, b) =>
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(
        !overlaps(boxes[i], boxes[j]),
        `kept boxes ${i} and ${j} overlap — greedy pack filter failed`,
      );
    }
  }
});

test('computeLabelPositions: the same labels always get the same layout, so labels stay put when the map redraws', () => {
  // A crowded cluster, where labels compete for room and some are left off.
  const peaks = () => {
    const out = [];
    for (let i = 0; i < 30; i++) {
      out.push({
        idx: i,
        px: (i * 37) % 160,
        py: (i * 23) % 90,
        text: `Note ${i}`,
      });
    }
    return out;
  };
  const layout = () =>
    JSON.stringify([...GSRLabelManager.computeLabelPositions(peaks())]);
  const first = layout();
  for (let run = 0; run < 5; run++) {
    assert.strictEqual(layout(), first, `redraw ${run + 1} moved a label`);
  }
});

test('computeLabelPositions: handles 60+ labels cleanly without throwing or duplicating placements', () => {
  const peaks = Array.from({ length: 65 }, (_, i) => ({
    idx: i,
    px: (i * 29) % 240,
    py: (i * 19) % 160,
    text: `Label ${i}`,
  }));
  const res = GSRLabelManager.computeLabelPositions(peaks);
  assert.ok(res instanceof Map);
  assert.ok(res.size > 0 && res.size <= 65);
});

test('buildLabelledIcon: returns a Leaflet divIcon config with correct icon anchor/size', () => {
  const dirResult = {
    dir: 'N',
    box: { left: 90, top: 60, right: 150, bottom: 78 },
  };
  const icon = GSRLabelManager.buildLabelledIcon(
    100,
    100,
    'Stress 12.3',
    dirResult,
  );

  assert.ok(Array.isArray(icon.iconSize) && icon.iconSize.length === 2);
  assert.ok(Array.isArray(icon.iconAnchor) && icon.iconAnchor.length === 2);
  assert.strictEqual(typeof icon.html, 'string');
  assert.ok(icon.html.includes('Stress 12.3'));
  assert.ok(icon.html.includes('stress-peak-icon-wrapper'));
  assert.ok(icon.html.includes('peak-glow-ring'), 'showGlow defaults to true');
});

test('buildLabelledIcon: escapes HTML-significant characters in the label text', () => {
  const dirResult = {
    dir: 'N',
    box: { left: 90, top: 60, right: 150, bottom: 78 },
  };
  const icon = GSRLabelManager.buildLabelledIcon(
    100,
    100,
    '<script>"x"</script>',
    dirResult,
  );
  assert.ok(!icon.html.includes('<script>'));
  assert.ok(icon.html.includes('&lt;script&gt;'));
  assert.ok(icon.html.includes('&quot;x&quot;'));
});

test('buildLabelledIcon: showGlow=false omits the glow ring element', () => {
  const dirResult = {
    dir: 'S',
    box: { left: 90, top: 110, right: 150, bottom: 128 },
  };
  const icon = GSRLabelManager.buildLabelledIcon(100, 100, 'X', dirResult, {
    showGlow: false,
  });
  assert.ok(!icon.html.includes('peak-glow-ring'));
});

test('buildLabelledIcon: respects custom wrapper/dot class and dot pixel size overrides', () => {
  const dirResult = {
    dir: 'E',
    box: { left: 110, top: 92, right: 170, bottom: 110 },
  };
  const icon = GSRLabelManager.buildLabelledIcon(100, 100, 'X', dirResult, {
    wrapperClass: 'custom-wrapper',
    dotClass: 'custom-dot',
    dotPx: 20,
  });
  assert.ok(icon.html.includes('custom-wrapper'));
  assert.ok(icon.html.includes('custom-dot'));
  assert.ok(icon.html.includes('width:20px;height:20px'));
});

test('wrapLabelText: follows typographic rules (no single-word lines, no stranded connectors, balanced widths)', () => {
  const short = GSRLabelManager.wrapLabelText('Bus stop');
  assert.deepStrictEqual(short.lines, ['Bus stop']);
  assert.strictEqual(short.truncated, false);

  // Phrases that naive greedy wrapping turns into a lone orphan word on line 2
  const phrases = [
    'Loud bus squeezing past cyclists right at the corner',
    'Very noisy delivery van reversing into the narrow side street',
    'Stopped to listen to the birds singing in the plane trees',
    'Sudden siren from the ambulance turning left',
  ];
  for (const phrase of phrases) {
    const res = GSRLabelManager.wrapLabelText(phrase);
    assert.ok(res.lines.length >= 2 && res.lines.length <= 4);
    assert.strictEqual(res.truncated, false);
    for (const line of res.lines) {
      const words = line.split(' ');
      assert.ok(
        words.length >= 2,
        `expected no single-word line in "${phrase}", got: ${JSON.stringify(res.lines)}`,
      );
    }
    for (let i = 0; i < res.lines.length - 1; i++) {
      const lastWord = res.lines[i]
        .split(' ')
        .at(-1)
        .toLowerCase()
        .replace(/[^a-z]/g, '');
      assert.ok(
        !['a', 'an', 'the', 'of', 'to', 'in'].includes(lastWord),
        `should not strand connector "${lastWord}" at end of line in ${JSON.stringify(res.lines)}`,
      );
    }
  }

  const huge = GSRLabelManager.wrapLabelText(
    'This is an extraordinarily long field observation note taken during a busy evening walk through the market square with sirens, delivery vans, street musicians, and crowds spilling off the pavement into the cycle lane.',
  );
  assert.strictEqual(huge.lines.length, 4);
  assert.strictEqual(huge.truncated, true);
  assert.ok(huge.lines[3].endsWith('…'));
});

test('computeLabelPositions: steers multi-line blocks clear of fixed media pin obstacles', () => {
  const obstacle = { left: 75, top: 102, right: 125, bottom: 152 };
  const result = GSRLabelManager.computeLabelPositions(
    [
      {
        idx: 't1:0',
        px: 100,
        py: 100,
        text: 'Sudden siren from ambulance turning onto the high street',
      },
    ],
    { obstacles: [obstacle] },
  );
  const placed = result.get('t1:0');
  assert.ok(placed, 'label should still be placed around the obstacle');
  const b = placed.box;
  const overlaps =
    b.left < obstacle.right &&
    b.right > obstacle.left &&
    b.top < obstacle.bottom &&
    b.bottom > obstacle.top;
  assert.strictEqual(
    overlaps,
    false,
    'placed label must not overlap media pin obstacle',
  );
});

test('computeLabelPositions: a row of labels above a row of pins all find their free spots', () => {
  for (const [count, step] of [
    [8, 30],
    [12, 50],
    [16, 60],
  ]) {
    const peaks = Array.from({ length: count }, (_, i) => ({
      idx: i,
      px: i * step,
      py: 0,
      text: 'Crossing the road',
    }));
    const obstacles = peaks.map((p) => ({
      left: p.px - 20,
      right: p.px + 20,
      top: 14,
      bottom: 54,
    }));
    const spots = GSRLabelManager.computeLabelPositions(peaks, { obstacles });
    assert.strictEqual(spots.size, count, `${count} labels, ${step} px apart`);
    for (const { box } of spots.values()) {
      assert.ok(
        !obstacles.some(
          (o) =>
            box.left < o.right &&
            box.right > o.left &&
            box.top < o.bottom &&
            box.bottom > o.top,
        ),
        'one is on a pin',
      );
    }
  }
});

test('buildLabelledIcon: renders multi-line block, directional alignment, leader, and no colour bar', () => {
  const dirResult = {
    dir: 'W',
    gap: 20,
    lines: ['Loud bus squeezing', 'past the corner'],
    box: { left: 10, top: 85, right: 115, bottom: 119 },
  };
  const icon = GSRLabelManager.buildLabelledIcon(
    130,
    100,
    'Loud bus squeezing past the corner',
    dirResult,
    { showGlow: false },
  );
  assert.ok(icon.html.includes('peak-map-label-block'));
  assert.ok(icon.html.includes('Loud bus squeezing<br>past the corner'));
  assert.ok(icon.html.includes('text-align:right'));
  assert.ok(icon.html.includes('peak-map-leader'));
  assert.ok(!icon.html.includes('border-left:'));
  assert.ok(!icon.html.includes('border-right:'));
  assert.ok(!icon.html.includes('width:105px'));
});

test('hyphenationPoints: Liang rule — odd digits allow a break, even forbid, min pieces respected', () => {
  // "hy3ph": break between y and p (3). "4n1a": no break before n (4), a weak
  // one between n and a (1). "2ti" has an even digit: no break there.
  const patterns = 'hy3ph 4n1a 2ti';
  const pts = hyphenationPoints('hyphenation', {
    patterns,
    leftMin: 2,
    rightMin: 3,
  });
  assert.deepStrictEqual(pts, [
    { pos: 2, quality: 3 },
    { pos: 6, quality: 1 },
  ]);
  const strict = hyphenationPoints('hyphenation', {
    patterns,
    leftMin: 3,
    rightMin: 3,
  });
  assert.deepStrictEqual(
    strict,
    [{ pos: 6, quality: 1 }],
    'a break only 2 letters in is refused when leftMin is 3',
  );
  assert.deepStrictEqual(hyphenationPoints('ab', { patterns }), []);
  assert.deepStrictEqual(hyphenationPoints("it's", { patterns }), []);
});

test('hyphenationPoints: the built-in patterns that belong at the start or end of a word are used there', async () => {
  const { PATTERNS } = await import('../../src/render/hyphenation_en.mjs');
  // A word is looked up between two full stops, so a word's edge has to be
  // written as "." in the table; any other mark there would never match.
  assert.match(PATTERNS, /^[a-z0-9. ]+$/);
  assert.ok(PATTERNS.split(' ').filter((p) => p.includes('.')).length > 400);
  assert.deepStrictEqual(
    hyphenationPoints('photograph').map((b) => b.pos),
    [3, 5],
    'pho-to-graph, not pho-tograph',
  );
});

test('findHyphenPoints: leaves short words, acronyms, names, mixed case and digits whole', () => {
  assert.deepStrictEqual(GSRLabelManager.findHyphenPoints('street'), []);
  assert.deepStrictEqual(GSRLabelManager.findHyphenPoints('CONSTRUCTION'), []);
  assert.deepStrictEqual(GSRLabelManager.findHyphenPoints('Construction'), []);
  assert.deepStrictEqual(GSRLabelManager.findHyphenPoints('constRuction'), []);
  assert.deepStrictEqual(GSRLabelManager.findHyphenPoints('construction2'), []);
});

test('wrapLabelText: breaks after an existing hyphen without adding a second one', () => {
  const r = GSRLabelManager.wrapLabelText(
    'A well-known quiet courtyard behind the old market hall today',
    { maxWidth: 100 },
  );
  assert.ok(!r.lines.some((l) => l.includes('--')), JSON.stringify(r.lines));
  assert.ok(r.lines.length >= 2);
});

test('wrapLabelText: a number stays with its unit, and a title with its name', () => {
  const r = GSRLabelManager.wrapLabelText(
    'Skin jumped by 12 μS right beside Dr Okafor near the fountain',
    { maxWidth: 112 },
  );
  const text = r.lines.join('\n');
  assert.ok(!/12\n/.test(text) && !/Dr\n/.test(text), JSON.stringify(r.lines));
  assert.ok(text.includes('12\u00a0μS'));
});

test('candidateShapes: width follows text length and the best shape comes first', () => {
  const short = candidateShapes('Bus stop');
  assert.strictEqual(short[0].lines.length, 1);
  assert.strictEqual(short[0].penalty, 0);

  const mid = candidateShapes(
    'Loud bus squeezing past cyclists right at the corner',
  );
  const long = candidateShapes(
    'This is an extraordinarily long field observation note taken during a busy evening walk through the market square with sirens and street musicians',
  );
  assert.ok(mid[0].width <= 176 && long[0].width <= 176);
  assert.ok(long[0].lines.length >= mid[0].lines.length);
  for (const set of [mid, long]) {
    assert.strictEqual(set[0].penalty, 0);
    assert.ok(set.length <= 3);
    for (let i = 1; i < set.length; i++) {
      assert.ok(set[i].penalty >= set[i - 1].penalty);
    }
  }
  // A block is never wider than the text inside it needs plus padding.
  for (const shape of mid) {
    assert.ok(shape.width <= 176);
    assert.ok(shape.lines.length <= 4);
  }
});

test('candidateShapes: no shape leaves a piece of a word alone on a line when the whole word fits', () => {
  for (const text of [
    'Crossing the road by the old supermarket 26',
    'Sebastian climbing the wall by the station',
    'Photographing the cathedral tower',
    'Beautiful sunset over the reservoir',
  ]) {
    for (const { lines } of candidateShapes(text)) {
      assert.ok(
        !lines.some((l) => /^[A-Za-z]+-$/.test(l)),
        `piece of a word alone: ${lines.join(' | ')}`,
      );
    }
  }
});

test('buildLabelledIcon: a single line gets the same panel as a block', () => {
  const icon = GSRLabelManager.buildLabelledIcon(
    100,
    100,
    'Bus stop',
    {
      dir: 'E',
      gap: 6,
      lines: ['Bus stop'],
      box: { left: 106, top: 89, right: 170, bottom: 111 },
    },
    { showGlow: false },
  );
  assert.ok(icon.html.includes('peak-map-label-block'));
});

test('wrapLabelText: a number is not glued to a following small word', () => {
  const r = GSRLabelManager.wrapLabelText(
    'Counted 12 and then 5 at the lights',
  );
  assert.ok(!r.lines.join(' ').includes('12\u00a0and'));
});

// ── Keeping spots as the map zooms (keepLabelPositions) ─────────────────────

const overlapping = (a, b) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const onMap = (p, spot) => ({
  left: spot.box.left + p.px,
  top: spot.box.top + p.py,
  right: spot.box.right + p.px,
  bottom: spot.box.bottom + p.py,
});
/** Labels as first placed, each spot measured from its dot. */
function firstSpots(peaks, opts) {
  const at = GSRLabelManager.computeLabelPositions(peaks, opts);
  return new Map(
    peaks.map((p) => [
      p.idx,
      GSRLabelManager.spotFromDot(at.get(p.idx), p.px, p.py),
    ]),
  );
}
const peakAt = (idx, px, py, text = `Label ${idx}`) => ({ idx, px, py, text });

test('keepLabelPositions: when one label has to go, every other one stays', () => {
  // Five labels in a row, well apart.
  const peaks = [0, 1, 2, 3, 4].map((i) => peakAt(i, i * 150, 100));
  const before = firstSpots(peaks);
  const calm = GSRLabelManager.keepLabelPositions(peaks, before);
  for (const p of peaks) {
    assert.strictEqual(calm.get(p.idx), before.get(p.idx), 'all as it was');
  }

  // Dot 2 comes up against dot 1 (as when zooming out).
  peaks[2].px = peaks[1].px + 8;
  const after = GSRLabelManager.keepLabelPositions(peaks, before);
  const moved = peaks.filter((p) => after.get(p.idx) !== before.get(p.idx));
  assert.strictEqual(moved.length, 1, 'only one of the two that touch');
  assert.strictEqual(after.size, 5, 'and it found another spot');
  const boxes = peaks.map((p) => onMap(p, after.get(p.idx)));
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(0, i)) assert.ok(!overlapping(a, b));
  });

  // Asked again, nothing more happens.
  const again = GSRLabelManager.keepLabelPositions(peaks, after);
  for (const p of peaks) {
    assert.strictEqual(again.get(p.idx), after.get(p.idx));
  }
});

test('keepLabelPositions: text with no room goes, and is back once there is', () => {
  const crowd = (gap) =>
    Array.from({ length: 30 }, (_, i) =>
      peakAt(i, (i % 6) * gap, Math.floor(i / 6) * gap),
    );
  let spots = firstSpots(crowd(200));
  const zoomTo = (gap) => {
    const peaks = crowd(gap);
    const next = GSRLabelManager.keepLabelPositions(peaks, spots);
    spots = new Map(peaks.map((p) => [p.idx, next.get(p.idx) ?? null]));
    return next.size;
  };
  assert.strictEqual(zoomTo(200), 30);
  const few = zoomTo(20);
  assert.ok(few > 0 && few < 30, `some have room, not all: ${few}`);
  assert.strictEqual(zoomTo(200), 30);
});

test('keepLabelPositions: a label on a photo pin steps off it, one beside it stays', () => {
  const peaks = [peakAt('a', 0, 0), peakAt('b', 300, 0)];
  const before = firstSpots(peaks);
  const b = onMap(peaks[1], before.get('b'));
  const pinOver = (box) => ({
    left: box.left + 10,
    top: box.top - 10,
    right: box.left + 50,
    bottom: box.top + 30,
  });
  const obstacles = [
    pinOver(onMap(peaks[0], before.get('a'))),
    // Within the air around a pin, not on the pin itself.
    { left: b.right - 5, top: b.top, right: b.right + 40, bottom: b.bottom },
  ];
  const after = GSRLabelManager.keepLabelPositions(peaks, before, {
    obstacles,
  });
  assert.strictEqual(after.get('b'), before.get('b'));
  assert.notStrictEqual(after.get('a'), before.get('a'));
  assert.ok(!overlapping(onMap(peaks[0], after.get('a')), obstacles[0]));
});

test('keepLabelPositions: a label sent far off comes back when there is room', () => {
  const far = GSRLabelManager.spotFromDot(
    {
      dir: 'E',
      gap: 44,
      dist: 70,
      box: { left: 44, top: -11, right: 104, bottom: 11 },
      lines: ['Label a'],
    },
    0,
    0,
  );
  const after = GSRLabelManager.keepLabelPositions(
    [peakAt('a', 0, 0)],
    new Map([['a', far]]),
  );
  assert.ok(after.get('a').dist < 20, `now ${after.get('a').dist}`);
});
