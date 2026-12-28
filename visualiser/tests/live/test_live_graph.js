/**
 * The live graph: what is worked out and when, what is drawn, and its look.
 *
 * Run: node --test tests/live/test_live_graph.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootLive } = require('../support/boot_live.js');
const { recordCanvas, run, runJSON } = require('../support/live_helpers.js');

// drawGraph() styling — the live graph is meant to read like the
// single-track GSR view (src/render/): one primary trace in the
// app's --color-filtered blue, or --color-phasic green in phasic-only mode,
// over a faint grid. Capture the stroke state at each stroke() call.

function recordStrokes(window) {
  const strokes = [];
  const ctx = {
    setTransform() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() {},
    fillText() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    save() {},
    restore() {},
    stroke() {
      strokes.push({
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
      });
    },
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineJoin: '',
    font: '',
    textAlign: '',
    textBaseline: '',
  };
  window.HTMLCanvasElement.prototype.getContext = () => ctx;
  return strokes;
}

test('drawGraph: runs no analysis on the draw path — analyze() and decomposeTonicPhasic() are never called from a redraw', async () => {
  const { context } = await bootLive();
  run(
    context,
    `
    for (let i = 0; i < 200; i++) {
      LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12, gsrRaw: 1000 + (i % 40),
        hdop: 1.0, pdop: 1.5, speedKts: 2, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    }
  `,
  );
  // Spy AFTER the packet feed, so only draw-path calls are counted.
  run(
    context,
    `
    globalThis.__calls = { analyze: 0, decomp: 0 };
    const __origAnalyze = liveAnalyzer.analyze.bind(liveAnalyzer);
    liveAnalyzer.analyze = (...a) => { globalThis.__calls.analyze++; return __origAnalyze(...a); };
    const __origDecomp = GsrFilter.decomposeTonicPhasic.bind(GsrFilter);
    GsrFilter.decomposeTonicPhasic = (...a) => { globalThis.__calls.decomp++; return __origDecomp(...a); };
  `,
  );

  run(context, 'drawGraph(); drawGraph(); drawGraph();');

  const calls = runJSON(context, 'globalThis.__calls');
  assert.strictEqual(calls.analyze, 0, 'drawGraph() must not run analyze()');
  assert.strictEqual(
    calls.decomp,
    0,
    'drawGraph() must not run decomposeTonicPhasic()',
  );
});

test('feedLiveAnalyzer: analyses every packet through the warmup, then wall-clock-throttles', async () => {
  const { context } = await bootLive();
  // Shrink the warmup so the test stays fast: 20 rows instead of 400.
  run(context, 'GSRLiveView._setLiveAnalyzeTuningForTest(20);');
  run(
    context,
    `
    globalThis.__n = 0;
    var __orig = GSRAnalyzer.prototype.analyze;
    GSRAnalyzer.prototype.analyze = function (...a) { globalThis.__n++; return __orig.apply(this, a); };
    for (let i = 0; i < 60; i++) {
      LiveState.addPacket({ valid: false, gsrRaw: 1000 + (i % 30), timestamp: i * 0.3 });
    }
  `,
  );
  // The 60 packets arrive in one synchronous burst, so Date.now() never
  // advances past LIVE_ANALYZE_MIN_INTERVAL_MS: the first 20 (warmup) each
  // analyse, the remaining 40 are all inside one throttle window → 0 more.
  assert.strictEqual(run(context, 'globalThis.__n'), 20);
});

test('feedLiveAnalyzer: a new analyze() runs once the throttle interval has elapsed', async () => {
  const { context } = await bootLive();
  run(context, 'GSRLiveView._setLiveAnalyzeTuningForTest(5, 1000);');
  run(
    context,
    `
    globalThis.__n = 0;
    var __orig = GSRAnalyzer.prototype.analyze;
    GSRAnalyzer.prototype.analyze = function (...a) { globalThis.__n++; return __orig.apply(this, a); };
    globalThis.__now = 10000;
    globalThis.__realNow = Date.now;
    Date.now = () => globalThis.__now;
    for (let i = 0; i < 5; i++) LiveState.addPacket({ valid: false, gsrRaw: 1000 + i, timestamp: i * 0.3 });
  `,
  );
  assert.strictEqual(
    run(context, 'globalThis.__n'),
    5,
    'warmup: one analyze per packet',
  );

  // Two more packets in the same throttle window → no new analyze.
  run(
    context,
    `
    for (let i = 5; i < 7; i++) LiveState.addPacket({ valid: false, gsrRaw: 1000 + i, timestamp: i * 0.3 });
  `,
  );
  assert.strictEqual(
    run(context, 'globalThis.__n'),
    5,
    'throttled inside the interval',
  );

  // Advance the clock past the interval → the next packet analyses.
  run(
    context,
    `
    globalThis.__now += 1200;
    LiveState.addPacket({ valid: false, gsrRaw: 2000, timestamp: 7 * 0.3 });
    Date.now = globalThis.__realNow;
  `,
  );
  assert.strictEqual(
    run(context, 'globalThis.__n'),
    6,
    'one more analyze after the interval elapsed',
  );
});

test('feedLiveAnalyzer: analyses only a trailing LIVE_ANALYZE_WINDOW_S slice, not the whole session', async () => {
  const { context } = await bootLive();
  run(context, 'GSRLiveView._setLiveAnalyzeTuningForTest(100000);'); // disable the throttle so every feed re-windows
  run(
    context,
    `
    for (let i = 0; i < 1600; i++) {
      LiveState.addPacket({ valid: false, gsrRaw: 1000 + (i % 50), timestamp: i * 0.3 });
    }
  `,
  );
  const winS = run(context, 'LIVE_ANALYZE_WINDOW_S'); // 300
  const rawLen = run(context, 'liveAnalyzer.raw.length');
  const base = run(context, 'liveAnalyzerBase');
  const pktLen = run(context, 'LiveState.packets.length');
  const expectRows = Math.round(winS / 0.3); // ~1000

  assert.strictEqual(
    pktLen,
    1600,
    'every packet is retained in LiveState (Export CSV needs them)',
  );
  assert.ok(
    Math.abs(rawLen - expectRows) <= 2,
    `analyser buffer ~${expectRows} rows, got ${rawLen}`,
  );
  assert.ok(
    rawLen < pktLen,
    'analyser works on a slice, not the whole session',
  );
  assert.ok(
    Math.abs(base - (pktLen - rawLen)) <= 1,
    `liveAnalyzerBase points at raw[0]'s packet, got ${base}`,
  );
  // The pooled series match the windowed buffer, not the session.
  assert.strictEqual(run(context, 'liveAnalyzer.filtered.length'), rawLen);
});

test('drawGraph: a gap still breaks the trace after the analysis window has slid past the session start', async () => {
  const { window, context } = await bootLive();
  const calls = recordCanvas(window);
  run(context, 'GSRLiveView._setLiveAnalyzeTuningForTest(100000);');
  // ~1500 packets (~450s) so the 300s window no longer starts at packet 0;
  // a single +10s discontinuity at i=1450, inside the visible 120s window.
  run(
    context,
    `
    for (let i = 0; i < 1500; i++) {
      const t = i < 1450 ? i * 0.3 : i * 0.3 + 10;
      LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12, gsrRaw: 1000,
        hdop: 1.0, pdop: 1.5, speedKts: 2, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: t });
    }
  `,
  );
  assert.ok(
    run(context, 'liveAnalyzerBase') > 0,
    'window has slid past the session start',
  );

  calls.length = 0;
  run(context, 'drawGraph()');

  const names = calls.map((c) => c.name);
  const curveStart = names.lastIndexOf('beginPath');
  const curveEnd = names.indexOf('stroke', curveStart);
  assert.ok(curveStart !== -1 && curveEnd !== -1, 'found the curve draw');
  const moveTos = calls
    .slice(curveStart, curveEnd)
    .filter((c) => c.name === 'moveTo').length;
  // 2 == initial pen-down + one gap-forced pen-up. Would be 1 if the gap
  // lookup used the raw analyser index instead of liveAnalyzerBase + i.
  assert.strictEqual(
    moveTos,
    2,
    'the base offset is applied to the gap lookup',
  );
});

test('drawGraph: a gap packet lifts the pen in the plotted curve, so the line never bridges a dropout', async () => {
  const { window, context } = await bootLive();
  const calls = recordCanvas(window);

  // 30 packets at the 0.3s cadence with a single +10s discontinuity at
  // i=15 — only that one packet crosses 2x the interval, so exactly one gap.
  run(
    context,
    `
    for (let i = 0; i < 30; i++) {
      LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12, gsrRaw: 1000,
        hdop: 1.0, pdop: 1.5, speedKts: 2, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3,
        timestamp: i < 15 ? i * 0.3 : i * 0.3 + 10 });
    }
  `,
  );
  assert.strictEqual(
    run(context, 'LiveState.packets.filter(p => p.gap).length'),
    1,
    'exactly one gap packet',
  );

  calls.length = 0;
  run(context, 'drawGraph()');

  // The GSR curve is the final beginPath()...stroke() pair (live.html
  // ~534-546); everything after it is just text. Within it: one initial
  // pen-down (moveTo) plus one more where the gap forces the pen up == 2.
  // Without the `|| visiblePkts[i].gap` branch every point after the first
  // is a lineTo and this would be 1.
  const names = calls.map((c) => c.name);
  const curveStart = names.lastIndexOf('beginPath');
  const curveEnd = names.indexOf('stroke', curveStart);
  assert.ok(curveStart !== -1 && curveEnd !== -1, 'found the curve draw');
  const moveTos = calls
    .slice(curveStart, curveEnd)
    .filter((c) => c.name === 'moveTo').length;
  assert.strictEqual(
    moveTos,
    2,
    'initial pen-down + exactly one gap-forced pen-up',
  );
});

test('GSR controls: the view dropdown offers only Signal / Tonic / Phasic — no session-normalised metric views', async () => {
  const { window, context } = await bootLive();
  const opts = [...window.document.getElementById('liveGraphView').options].map(
    (o) => o.value,
  );
  assert.deepStrictEqual(opts, ['signal', 'tonic', 'phasic']);
  // LIVE_GRAPH_VIEWS is the matching lookup — same three keys, nothing else.
  assert.deepStrictEqual(
    runJSON(context, 'Object.keys(LIVE_GRAPH_VIEWS).sort()'),
    ['phasic', 'signal', 'tonic'],
  );
});

test('GSR controls: the view dropdown switches the plotted series, the value readout and the label together', async () => {
  const { window, context } = await bootLive();

  // A step up partway so tonic/phasic decomposition has a real, non-zero
  // phasic residual to show rather than a flat signal.
  run(
    context,
    `
    for (let i = 0; i < 60; i++) {
      LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
        gsrRaw: i < 20 ? 1000 : 1600,
        hdop: 1.0, pdop: 1.5, speedKts: 2, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    }
    drawGraph();
  `,
  );

  // Default 'signal' view — readout is the latest RAW value in µS (1600 nS ÷ 1000).
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'signal');
  assert.strictEqual(
    window.document.getElementById('graphValue').textContent,
    '1.60 μS',
  );
  assert.match(
    window.document.getElementById('graphLabel').textContent,
    /^GSR \(μS\) —/,
  );

  // Switch to the Phasic (SCR) view via the dropdown.
  const sel = window.document.getElementById('liveGraphView');
  sel.value = 'phasic';
  sel.dispatchEvent(new window.Event('change'));

  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'phasic');
  assert.match(
    window.document.getElementById('graphLabel').textContent,
    /^Phasic \(SCR\) —/,
  );
  // Readout is now the latest phasic value: clamped >= 0 and well under the
  // raw 1.6 µS (the fast residual once tonic has begun catching the step).
  const phasicVal = Number(
    window.document.getElementById('graphValue').textContent.replace(' μS', ''),
  );
  assert.ok(
    Number.isFinite(phasicVal) && phasicVal >= 0 && phasicVal < 1.6,
    `phasic readout is a bounded residual, got ${phasicVal}`,
  );

  // The Phasic layer toggle (and its P shortcut) flips the overlay flag on the
  // 'signal' view without touching the dropdown.
  sel.value = 'signal';
  sel.dispatchEvent(new window.Event('change'));
  assert.strictEqual(
    run(context, 'liveGsrView.showPhasic'),
    true,
    'desktop default: phasic under the signal',
  );
  window.document.getElementById('liveBtnTogglePhasic').click();
  assert.strictEqual(run(context, 'liveGsrView.showPhasic'), false);
  assert.ok(
    !window.document
      .getElementById('liveBtnTogglePhasic')
      .classList.contains('active'),
  );
});

test('drawGraph: the secondary stats line reports Peaks/min from A.peakDensity and Mean SCL from the visible tonic window', async () => {
  const { window, context } = await bootLive();

  // Three step-ups spaced well apart so full-scan detects distinct SCRs
  // (peaks/min > 0) and the tonic (SCL) trace has settled to a non-zero level.
  run(
    context,
    `
    for (let i = 0; i < 90; i++) {
      LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
        gsrRaw: (i % 30 < 3) ? 1800 : 1000,
        hdop: 1.0, pdop: 1.5, speedKts: 2, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    }
    drawGraph();
  `,
  );

  const statsText = window.document.getElementById(
    'graphSecondaryStats',
  ).textContent;
  assert.match(
    statsText,
    /^Peaks\/min: \d+\.\d · Mean SCL: (--|\d+\.\d{2} μS)$/,
    statsText,
  );

  const peakRate = Number(statsText.match(/Peaks\/min: ([\d.]+)/)[1]);
  assert.ok(
    peakRate > 0,
    `expected a positive NS-SCR rate off repeated step-ups, got ${peakRate}`,
  );

  // Mean SCL matches the tonic series averaged over the same GRAPH_WINDOW_S
  // window drawGraph() itself plots from (t0 = lastT - GRAPH_WINDOW_S).
  const expected = runJSON(
    context,
    `(() => {
      const A = liveAnalyzer;
      const lastT = lastPacketTimestamp;
      const t0 = lastT - GRAPH_WINDOW_S;
      let sum = 0, n = 0;
      for (const pt of A.tonic) if (pt.time >= t0) { sum += pt.val; n++; }
      return n ? sum / n : null;
    })()`,
  );
  const meanScl = Number(statsText.match(/Mean SCL: ([\d.]+)/)[1]);
  assert.ok(
    expected !== null,
    'test setup should have produced a tonic window',
  );
  assert.ok(
    Math.abs(meanScl - expected) < 0.01,
    `Mean SCL readout ${meanScl} should match the recomputed window mean ${expected}`,
  );
});

test('drawGraph: the primary GSR trace is the app\'s --color-filtered blue at weight 2.2 (single-view "Signal" styling)', async () => {
  const { window, context } = await bootLive();
  const strokes = recordStrokes(window);
  // A monotonic ramp — no SCR peaks, so no peak/hotspot dot strokes; the
  // Filtered layer is the last stroke() (drawn on top of Raw + Tonic).
  run(
    context,
    `
    for (let i = 0; i < 40; i++) LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
      gsrRaw: 1000 + i * 5, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    drawGraph();
  `,
  );

  const trace = strokes[strokes.length - 1];
  assert.strictEqual(
    trace.strokeStyle,
    '#005bc4',
    'trace uses --color-filtered',
  );
  assert.strictEqual(trace.lineWidth, 2.2);
});

test('drawGraph: the Phasic (SCR) view draws its trace in --color-phasic green at weight 2', async () => {
  const { window, context } = await bootLive();
  const strokes = recordStrokes(window);
  run(
    context,
    `
    for (let i = 0; i < 60; i++) LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
      gsrRaw: i < 20 ? 1000 : 1000 + i * 3, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    liveGsrView.graphView = 'phasic';
    drawGraph();
  `,
  );

  const trace = strokes[strokes.length - 1];
  assert.strictEqual(trace.strokeStyle, '#008f3c', 'trace uses --color-phasic');
  assert.strictEqual(trace.lineWidth, 2);
});

test('drawGraph: a hotspot renders as a hollow --color-hotspot ring (weight 2) with a ★, matching the single-track graph', async () => {
  const { window, context } = await bootLive();
  const rec = { strokes: [], texts: [] };
  const ctx = {
    setTransform() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() {},
    fillText(t) {
      rec.texts.push(t);
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    save() {},
    restore() {},
    stroke() {
      rec.strokes.push({
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
      });
    },
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineJoin: '',
    font: '',
    textAlign: '',
    textBaseline: '',
  };
  window.HTMLCanvasElement.prototype.getContext = () => ctx;

  // A flat baseline then one sharp SCR (rise from ~t6s, slow decay) → one
  // detected peak; HOTSPOT_PERCENTILE's "at least 1" makes that peak a
  // memorable event. It sits well before the 8s unsettled tail.
  run(
    context,
    `
    for (let i = 0; i < 140; i++) {
      const t = i * 0.3;
      let us = 5;
      const d = t - 6;
      if (d > 0) us += 1.2 * Math.exp(-d / 4) * (1 - Math.exp(-d / 0.6));
      LiveState.addPacket({ valid: true, lat: 51.5 + i * 1e-5, lon: -0.12 + i * 1e-5,
        gsrRaw: us * 1000, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: t });
    }
    drawGraph();
  `,
  );

  assert.ok(
    run(context, 'liveAnalyzer.memorableEvents.length') > 0,
    'the SCR was picked as a hotspot',
  );
  const ring = rec.strokes.find(
    (s) => s.strokeStyle === '#ff1744' && s.lineWidth === 2,
  );
  assert.ok(ring, 'hotspot ring is stroked in --color-hotspot at weight 2');
  assert.ok(rec.texts.includes('★'), 'hotspot is marked with a ★ glyph');
  // Plain peaks stay the small --color-peak dot — no peak-red ring stroke.
  assert.ok(
    !rec.strokes.some((s) => s.strokeStyle === '#d10024'),
    'plain peaks are filled dots, not stroked rings',
  );
});

test('drawGraph: draws the grid, then the axis, then the curves, with the signal last on top', async () => {
  const { window, context } = await bootLive();
  const strokes = recordStrokes(window);
  run(
    context,
    `
    for (let i = 0; i < 40; i++) LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
      gsrRaw: 1000 + i * 5, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    drawGraph();
  `,
  );
  assert.deepStrictEqual(
    strokes.map((s) => s.strokeStyle),
    [
      'rgba(17, 17, 17, 0.06)', // grid lines across
      'rgba(17, 17, 17, 0.06)', // grid lines down
      'rgba(17, 17, 17, 0.15)', // axis
      '#a30091', // tonic
      '#008f3cc8', // phasic
      '#005bc4', // the signal itself
    ],
  );
});

test('niceStep: yields 1/2/5 x 10^n steps giving roughly five divisions', async () => {
  const { context } = await bootLive();
  const step = (span) => run(context, `niceStep(${span})`);
  assert.strictEqual(step(10), 2); // rough 2  -> 2
  assert.strictEqual(step(50), 10); // rough 10 -> 10
  assert.strictEqual(step(1000), 200); // rough 200 -> 2e2
  assert.strictEqual(step(2500), 500); // rough 500 -> 5e2
  assert.strictEqual(step(9000), 1000); // rough 1800 -> 1e3
  assert.strictEqual(step(0), 1); // degenerate span
  assert.strictEqual(step(-5), 1);
});

test('drawGraph updates numeric readouts even when #graphWrap is 0x0 without painting canvas', async () => {
  const { window, context } = await bootLive();
  const strokes = recordStrokes(window);
  const wrap = window.document.getElementById('graphWrap');
  Object.defineProperty(wrap, 'clientWidth', { value: 0, configurable: true });
  Object.defineProperty(wrap, 'clientHeight', { value: 0, configurable: true });
  run(
    context,
    `
    for (let i = 0; i < 40; i++) LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
      gsrRaw: 1000 + i * 5, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    drawGraph();
  `,
  );
  assert.strictEqual(strokes.length, 0, 'no canvas strokes when hidden (0x0)');
  assert.match(
    window.document.getElementById('graphValue').textContent,
    /\d+\.\d{2} μS$/,
    'readout still updates when graph is hidden',
  );
});

test('drawGraph: a higher skin reading is drawn higher up', async () => {
  const { window, context } = await bootLive();
  let path = [];
  let trace = null;
  const ctx = new Proxy(
    {
      beginPath() {
        path = [];
      },
      moveTo(x, y) {
        path.push({ x, y });
      },
      lineTo(x, y) {
        path.push({ x, y });
      },
      stroke() {
        if (this.lineWidth === 2.2) trace = path;
      },
      createLinearGradient: () => ({ addColorStop() {} }),
    },
    { get: (o, k) => (k in o ? o[k] : () => {}) },
  );
  window.HTMLCanvasElement.prototype.getContext = () => ctx;
  run(
    context,
    `
    for (let i = 0; i < 40; i++) LiveState.addPacket({ valid: true, lat: 51.5, lon: -0.12,
      gsrRaw: 2000 + i * 100, hdop: 1, pdop: 1, speedKts: 1, courseDeg: 90, hacc: 1.5, sats: 9, fixType: 3, timestamp: i * 0.3 });
    drawGraph();
  `,
  );
  assert.ok(trace?.length > 10, 'the skin line was drawn');
  const [first, last] = [trace[0], trace.at(-1)];
  assert.ok(last.x > first.x, 'later is further right');
  assert.ok(last.y < first.y - 20, `it rises: ${first.y} to ${last.y}`);
});
