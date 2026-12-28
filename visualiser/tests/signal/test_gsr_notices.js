/**
 * What the app says about a recording's GSR: out-of-range or missing
 * readings, stretches with the cuffs off, and the device's own set-up lines.
 *
 * Run: node --test tests/signal/test_gsr_notices.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');
const { GSRCSVParser } = require('../../src/signal/csv_parser.mjs');
const parseQuiet = (csv) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return GSRCSVParser.parse(csv);
  } finally {
    console.warn = warn;
  }
};

test('GSR range warnings judge a µS file and an nS file the same way', () => {
  const rows = (hdr, f) =>
    `timestamp,${hdr}\n${Array.from({ length: 200 }, (_, i) => `${(i / 10).toFixed(1)},${f(i)}`).join('\n')}\n`;
  const wave = (i) => Math.abs(Math.sin(i / 9));
  const has = (r, text) => (r.warnings || []).some((w) => w.includes(text));

  // A low but normal reading: 0.05–0.09 µS = 50–90 nS.
  const lowUs = parseQuiet(
    rows('Raw Conductance (uS)', (i) => (0.05 + 0.04 * wave(i)).toFixed(4)),
  );
  const lowNs = parseQuiet(
    rows('gsr_raw', (i) => (50 + 40 * wave(i)).toFixed(1)),
  );
  assert.ok(!has(lowUs, 'near-zero'), 'µS file must not be flagged');
  assert.ok(!has(lowNs, 'near-zero'));

  // High but inside the device's limit (75 µS): 60 µS = 60 000 nS.
  const midUs = parseQuiet(
    rows('Raw Conductance (uS)', (i) => (60 + wave(i)).toFixed(4)),
  );
  const midNs = parseQuiet(
    rows('gsr_raw', (i) => (60000 + 1000 * wave(i)).toFixed(1)),
  );
  assert.ok(
    !has(midUs, 'more than skin conducts'),
    'µS file must not be flagged',
  );
  assert.ok(!has(midNs, 'more than skin conducts'));

  // Past the top of the range: 80 µS = 80 000 nS.
  const highUs = parseQuiet(
    rows('Raw Conductance (uS)', (i) => (80 + wave(i)).toFixed(4)),
  );
  const highNs = parseQuiet(
    rows('gsr_raw', (i) => (80000 + 1000 * wave(i)).toFixed(1)),
  );
  assert.ok(has(highUs, 'more than skin conducts'), 'µS file must be flagged');
  assert.ok(has(highNs, 'more than skin conducts'));

  // A real disconnect floor in either unit.
  const zeroUs = parseQuiet(
    rows('Raw Conductance (uS)', (i) =>
      (i === 50 ? 0 : 5 + wave(i)).toFixed(4),
    ),
  );
  assert.ok(has(zeroUs, 'near-zero'));
});

test('a file whose every GSR reading is 0 is reported as having no GSR, not as an electrode problem', () => {
  // What GPS + RF mode (and a device that can't reach its GSR sensor) writes:
  // the usual GPS+GSR+RF columns with gsr_raw 0.0 on every row. No Mode line
  // here, as in a file from before the line existed.
  const lines = [
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m,rssi_815,rssi_868,rssi_915',
  ];
  for (let i = 0; i < 200; i++) {
    const lat = (51.5 + i * 1e-5).toFixed(7);
    lines.push(
      `${(i / 10).toFixed(2)},${lat},-0.0700000,0.8,1.2,12,3,1.20,90.0,0.0,2.5,-90.0,-88.5,-91.0`,
    );
  }
  const r = parseQuiet(`${lines.join('\n')}\n`);
  const warnings = r.warnings || [];
  assert.strictEqual(r.hasGsrData, false);
  assert.ok(
    warnings.some((w) => w.includes('no GSR readings')),
    'says the file has no GSR',
  );
  for (const blame of ['near-zero', 'flat', 'skin contact', 'disconnected']) {
    assert.ok(
      !warnings.some((w) => w.includes(blame)),
      `no "${blame}" warning: ${JSON.stringify(warnings)}`,
    );
  }

  // One real reading among the zeros is a GSR file again.
  const one = parseQuiet(
    `${lines.join('\n').replace(/,0\.0,2\.5,/, ',5000.0,2.5,')}\n`,
  );
  assert.strictEqual(one.hasGsrData, true);
});

test('a stretch with the cuffs off is reported, with or without a device calibration', () => {
  const has = (r, text) => (r.warnings || []).some((w) => w.includes(text));
  // 60 s walk; rows 200-399 (20 s) read the flat open-circuit value.
  const file = (floor) =>
    `timestamp,gsr_raw\n${Array.from({ length: 600 }, (_, i) => {
      const v = i >= 200 && i < 400 ? floor : 5000 + 300 * Math.sin(i / 9);
      return `${(i / 10).toFixed(2)},${v.toFixed(1)}`;
    }).join('\n')}\n`;

  // Uncalibrated floor (16.9 nS) and a calibrated one (the offset, 107 nS,
  // which is above the firmware's 100 nS line).
  for (const floor of [16.9, 107.0]) {
    const r = parseQuiet(file(floor));
    assert.ok(has(r, 'looks disconnected for about 2'), `floor ${floor}`);
    assert.ok(has(r, 'in the middle (1 stretch)'));
    assert.ok(has(r, 'bridges it.'));
  }

  // Cuffs put on after pressing record (first 15 s flat) and taken off
  // before stopping (last 10 s flat): said by position, with no repair
  // advice, since neither can be bridged.
  const edges = parseQuiet(
    `timestamp,gsr_raw\n${Array.from({ length: 600 }, (_, i) => {
      const v = i < 150 || i >= 500 ? 16.9 : 5000 + 300 * Math.sin(i / 9);
      return `${(i / 10).toFixed(2)},${v.toFixed(1)}`;
    }).join('\n')}\n`,
  );
  const edgeMsg = (edges.warnings || []).find((w) =>
    w.includes('looks disconnected'),
  );
  assert.ok(edgeMsg, 'start/end stretches reported');
  assert.match(
    edgeMsg,
    /about the first 1\d s and the last \d+ s of this recording\.$/,
  );
  assert.ok(!edgeMsg.includes('Repair'), edgeMsg);
  // The same walk with no flat stretch has nothing to report.
  const clean = parseQuiet(
    `timestamp,gsr_raw\n${Array.from({ length: 600 }, (_, i) => `${(i / 10).toFixed(2)},${(5000 + 300 * Math.sin(i / 9)).toFixed(1)}`).join('\n')}\n`,
  );
  assert.strictEqual(clean.warnings, null);
});

test('track averages and peak rate leave out the disconnected stretch', () => {
  const { AnalyzerStats } = require('../../src/signal/analyzer_stats.mjs');
  // 100 s at 1 Hz. Rows 0-49 are a disconnected stretch at the floor
  // (0.017 µS); rows 50-100 read 4 µS. Three peaks: one inside the stretch
  // (the reconnect jump), two in the connected part (two, so a mean can be
  // told apart from a sum).
  const series = (on, off) =>
    Array.from({ length: 101 }, (_, i) => ({
      time: i,
      val: i < 50 ? off : on,
    }));
  const raw = series(4, 0.017);
  const peaks = [
    { index: 49, amplitude: 3, excluded: false },
    { index: 80, amplitude: 0.5, excluded: false },
    { index: 90, amplitude: 1.5, excluded: false },
  ];
  const auc = series(10, 0);
  const off = [{ startIdx: 0, endIdx: 49 }];

  const s = AnalyzerStats.getStats(raw, raw, peaks, auc, off);
  assert.strictEqual(s.duration, 100, 'duration is still the whole recording');
  assert.strictEqual(s.connectedDuration, 51);
  assert.strictEqual(s.meanSCL, 4, 'floor rows are not averaged in');
  assert.strictEqual(
    s.peakCount,
    2,
    'the peak inside the stretch is not counted',
  );
  assert.strictEqual(s.meanPeakAmplitude, 1, 'mean of 0.5 and 1.5');
  assert.ok(
    Math.abs(s.peakFrequency - (2 * 60) / 51) < 1e-9,
    'peaks per connected minute',
  );
  assert.strictEqual(s.meanPhasicAUC, 10);

  // No stretches: same as before (whole-track means).
  const all = AnalyzerStats.getStats(raw, raw, peaks, auc, []);
  assert.strictEqual(all.peakCount, 3);
  assert.ok(Math.abs(all.meanPeakAmplitude - 5 / 3) < 1e-9);
  assert.ok(Math.abs(all.meanSCL - (50 * 0.017 + 51 * 4) / 101) < 1e-9);

  // Everything disconnected: falls back to the whole track, not zeros.
  const flat = AnalyzerStats.getStats(raw, raw, peaks, auc, [
    { startIdx: 0, endIdx: 100 },
  ]);
  assert.strictEqual(flat.peakCount, 3);
  assert.strictEqual(flat.connectedDuration, 100);

  // No peaks at all: zeros, not NaN from 0 / 0.
  const none = AnalyzerStats.getStats(raw, raw, [], auc, off);
  assert.strictEqual(none.peakCount, 0);
  assert.strictEqual(none.meanPeakAmplitude, 0);
  assert.strictEqual(none.peakFrequency, 0);

  // End to end: a walk whose first 30 s are the open-circuit floor. The
  // analyser's average skin conductance must come from the connected part.
  const lines = ['timestamp,gsr_raw'];
  for (let i = 0; i < 1200; i++) {
    const nS = i < 300 ? 16.9 : 5000 + 300 * Math.sin(i / 9);
    lines.push(`${(i / 10).toFixed(2)},${nS.toFixed(1)}`);
  }
  const a = new GSRAnalyzer();
  const warn = console.warn;
  console.warn = () => {};
  try {
    a.parseCSV(lines.join('\n'));
    a.analyze(JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT)));
  } finally {
    console.warn = warn;
  }
  assert.ok(a.gsrDisconnectSpans.length >= 1, 'the floor stretch is found');
  const st = a.getStats();
  // Tonic sits a little under the raw ~5 µS (peaks ride on top of it), and
  // its 45 s smoothing drags the floor into the first ~10 s after the
  // reconnect, so ~4.4 µS. Averaging the floor rows in as well would give
  // ~3.3 µS.
  const allTonic = a.tonic.reduce((acc, d) => acc + d.val, 0) / a.tonic.length;
  assert.ok(
    st.meanSCL > 4 && st.meanSCL > allTonic * 1.2,
    `mean SCL ${st.meanSCL} µS (whole track ${allTonic}) should not be pulled down by the floor`,
  );
  assert.ok(st.connectedDuration < st.duration);
});

test('rows without a GSR value are counted as missing, not as readings', () => {
  // GPS on every row, GSR on one row in four.
  const lines = ['timestamp,lat,lon,gsr_raw'];
  for (let i = 0; i < 200; i++) {
    lines.push(
      `${(i / 10).toFixed(1)},51.5,-0.07,${i % 4 === 0 ? (5000 + i).toFixed(1) : ''}`,
    );
  }
  const r = parseQuiet(`${lines.join('\n')}\n`);
  assert.ok(
    r.warnings.some((w) => w.includes('Only 50/200 rows have GSR data')),
    JSON.stringify(r.warnings),
  );
});

test('a GPS + RF recording (its Mode line) has no GSR and gets no GSR notice; another mode reading all 0 says the sensor was not found', () => {
  const body = (mode) => {
    const lines = [
      '# RecordingStartTime:1795165687',
      '# DeviceName:Tester',
      `# Mode:${mode}`,
      'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m,rssi_815,rssi_868,rssi_915',
    ];
    for (let i = 0; i < 200; i++) {
      const lat = (51.5 + i * 1e-5).toFixed(7);
      lines.push(
        `${(i / 10).toFixed(2)},${lat},-0.0700000,0.8,1.2,12,3,1.20,90.0,0.0,2.5,-90.0,-88.5,-91.0`,
      );
    }
    return `${lines.join('\n')}\n`;
  };

  const radio = parseQuiet(body(GSR_CONST.GPS_RF_MODE));
  assert.strictEqual(radio.recordingMode, 'GPS + RF');
  assert.strictEqual(radio.hasGsrData, false);
  assert.ok(
    !(radio.warnings || []).some((w) => /GSR|sensor|electrode/i.test(w)),
    `no GSR notice for a radio recording: ${JSON.stringify(radio.warnings)}`,
  );
  // Kept with the device lines, so a processed export still says it.
  assert.ok(radio.deviceHeaderLines.includes('# Mode:GPS + RF'));

  const broken = parseQuiet(body('GPS + GSR + RF'));
  assert.strictEqual(broken.hasGsrData, false);
  assert.deepStrictEqual(
    (broken.warnings || []).filter((w) => w.includes('no GSR readings')),
    [
      "This recording has no GSR readings (every value is 0): the GSR sensor wasn't found.",
    ],
  );
});

test('the GSR Calibration and GSR Bias header lines are read into gsrSetup and kept for export', () => {
  const file = (extra) =>
    `${[
      '# RecordingStartTime:1795165687',
      '# DeviceName:Tester',
      ...extra,
      'timestamp,gsr_raw',
      ...Array.from(
        { length: 60 },
        (_, i) =>
          `${(i / 10).toFixed(2)},${(5000 + 50 * Math.sin(i / 4)).toFixed(1)}`,
      ),
    ].join('\n')}\n`;

  const cal =
    '# GSR Calibration: gain:1.0123,zero_counts:-321.4,r2:0.9991,noise_ns:0.40,1.10,2.39,cal_time:1790000000';
  const both = parseQuiet(
    file([cal, '# GSR Bias: measured_mv:498.6,used_mv:498.6']),
  );
  assert.deepStrictEqual(both.gsrSetup, {
    calibration: {
      gain: 1.0123,
      zeroCounts: -321.4,
      r2: 0.9991,
      noiseNs: [0.4, 1.1, 2.39],
      calTime: 1790000000,
    },
    bias: { measuredMv: 498.6, usedMv: 498.6 },
  });
  assert.ok(both.deviceHeaderLines.includes(cal));

  // A failed check is written "none"; uncalibrated has no calibration line.
  const failed = parseQuiet(
    file(['# GSR Bias: measured_mv:none,used_mv:500.0']),
  );
  assert.deepStrictEqual(failed.gsrSetup, {
    calibration: null,
    bias: { measuredMv: null, usedMv: 500 },
  });

  // Neither line (a file from elsewhere): nothing to say.
  assert.strictEqual(parseQuiet(file([])).gsrSetup, null);
  assert.strictEqual(parseQuiet(file([])).recordingMode, null);
});
