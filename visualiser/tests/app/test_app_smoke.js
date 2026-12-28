/**
 * App-level smoke tests: boots the real app (see tests/support/boot_app.js for
 * how — real index.html DOM, every real source file unmodified, Leaflet/
 * p5/JSZip stubbed) and exercises the core user-facing flows end to end,
 * checking that nothing throws and that AppState ends up in the expected shape.
 * This is deliberately breadth-over-depth: it does NOT try to unit- test every
 * function in the DOM/Leaflet/p5 rendering layer — see tests/manual/smoke/ for
 * the real-browser check, and tests/support/boot_app.js's header comment for
 * exactly what these tests can and can't catch.
 *
 * Run: node --test tests/app/test_app_smoke.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

const SAMPLE_CSV = [
  'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
  '0.0,51.5074,-0.1278,1.0,1.5,8,3,0.5,90,10000,3.0',
  '0.1,51.5075,-0.1277,1.0,1.5,8,3,0.5,90,10500,3.0',
  '0.2,51.5076,-0.1276,1.0,1.5,8,3,0.5,90,15000,3.0',
  '0.3,51.5077,-0.1275,1.0,1.5,8,3,0.5,90,10200,3.0',
  '0.4,51.5078,-0.1274,1.0,1.5,8,3,0.5,90,10100,3.0',
].join('\n');

// Minimal synchronous FileReader-like stand-in, matching the pattern already
// established in tests/ui/test_tracks.js for feeding CSV text through the real
// handleIncomingFiles()/loadFilesSequentially() code path without a real
// browser File/FileReader (neither exists in Node).
function makeFakeFile(name, text) {
  return { name, _text: text };
}
function installFakeFileReader(window) {
  window.FileReader = class {
    readAsText(file) {
      setTimeout(() => {
        this.result = file._text;
        if (this.onload) this.onload({ target: this });
      }, 0);
    }
  };
}

test('app boots via setup() without throwing, and wires up AppState', async () => {
  const { window } = await bootApp();
  assert.doesNotThrow(() => window.setup());
  assert.ok(
    window.AppState.analyzer,
    'AppState.analyzer should be constructed',
  );
  assert.ok(
    window.AppState.collectiveManager,
    'AppState.collectiveManager should be constructed',
  );
  assert.ok(
    window.AppState.mapManager,
    'AppState.mapManager should be constructed',
  );
});

// Each Controllers slot is filled by its own module as it loads. src/app_entry.mjs
// names only a few start-up modules, so most of these load only because some
// other module happens to import them; if a later change drops the last such
// import, the slot stays empty and nothing else would say so.
test('every Controllers slot is filled once the app has loaded', async () => {
  const { window } = await bootApp();
  const empty = Object.entries(window.Controllers)
    .filter(([, value]) => value === undefined)
    .map(([name]) => name);
  assert.deepStrictEqual(empty, [], `empty Controllers slots: ${empty}`);
});

test('windowResized() makes the graph the size of its box', async () => {
  const { window, document } = await bootApp();
  window.setup();
  const box = document.getElementById('canvasContainer');
  Object.defineProperty(box, 'clientWidth', { value: 640 });
  Object.defineProperty(box, 'clientHeight', { value: 210 });
  const sizes = [];
  window.resizeCanvas = (w, h) => sizes.push([w, h]);
  window.windowResized();
  assert.deepStrictEqual(sizes, [[640, 210]]);
});

test('loading a track via the real file-drop pipeline adds it to AppState.collectiveManager', async () => {
  const { window } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  const file = makeFakeFile('track1.csv', SAMPLE_CSV);
  await new Promise((resolve, reject) => {
    try {
      window.GSRTrackManager.loadFilesSequentially([file]);
      // loadFilesSequentially is internally async (FileReader-driven); poll
      // briefly for the track to land rather than assuming synchronous completion.
      const start = Date.now();
      const check = () => {
        if (window.AppState.collectiveManager.tracks.length > 0)
          return resolve();
        if (Date.now() - start > 2000)
          return reject(new Error('track never loaded within 2s'));
        setTimeout(check, 10);
      };
      check();
    } catch (e) {
      reject(e);
    }
  });

  assert.strictEqual(window.AppState.collectiveManager.tracks.length, 1);
  const track = window.AppState.collectiveManager.tracks[0];
  assert.strictEqual(track.name, 'track1.csv');
  assert.ok(
    track.analyzer.filtered && track.analyzer.filtered.length > 0,
    'the loaded track should have been analyzed',
  );
});

test('loading a track while in collective view mode refreshes the collective map (via switchActiveTrack -> runAnalysis, not a separate call)', async () => {
  const { window, document } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  document
    .getElementById('btnCollectiveView')
    .dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.strictEqual(window.AppState.viewMode, 'collective');

  let updateCalls = 0;
  const original = window.GSRUI.updateCollectiveMap;
  window.GSRUI.updateCollectiveMap = (...args) => {
    updateCalls++;
    return original.apply(window.GSRUI, args);
  };

  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('track1.csv', SAMPLE_CSV),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length > 0) return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('track never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });

  window.GSRUI.updateCollectiveMap = original;
  assert.ok(
    updateCalls > 0,
    'updateCollectiveMap should have been triggered by the trackAdded listener',
  );
});

test('Deconvolution and Prominence detector toggles are mutually exclusive via the real wired-up DOM', async () => {
  const { window, document } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('track1.csv', SAMPLE_CSV),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length > 0) return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('track never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });

  const decon = document.getElementById('useDeconvolution');
  const prom = document.getElementById('usePeakProminence');
  const fireChange = (el) =>
    el.dispatchEvent(new window.Event('change', { bubbles: true }));

  // Turn Deconvolution on.
  decon.checked = true;
  assert.doesNotThrow(() => fireChange(decon));
  assert.strictEqual(decon.checked, true);
  assert.strictEqual(prom.checked, false);

  // Turn Prominence on — Deconvolution must switch off.
  prom.checked = true;
  assert.doesNotThrow(() => fireChange(prom));
  assert.strictEqual(prom.checked, true);
  assert.strictEqual(
    decon.checked,
    false,
    'enabling Prominence disables Deconvolution',
  );

  // Turn Deconvolution back on — Prominence must switch off.
  decon.checked = true;
  assert.doesNotThrow(() => fireChange(decon));
  assert.strictEqual(decon.checked, true);
  assert.strictEqual(
    prom.checked,
    false,
    'enabling Deconvolution disables Prominence',
  );

  // Turn Deconvolution off — neither is on (default trough-to-peak).
  decon.checked = false;
  assert.doesNotThrow(() => fireChange(decon));
  assert.strictEqual(decon.checked, false);
  assert.strictEqual(prom.checked, false);
});

test('the "Driver (ISCR)" graph view is enabled only while a deconvolution/cvxEDA detector is active', async () => {
  const { window, document } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('track1.csv', SAMPLE_CSV),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length > 0) return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('track never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });

  const graphView = document.getElementById('graphView');
  const driverOpt = graphView.querySelector('option[value="phasicDriver"]');
  const decon = document.getElementById('useDeconvolution');
  const fireChange = (el) =>
    el.dispatchEvent(new window.Event('change', { bubbles: true }));

  assert.ok(driverOpt, 'the #graphView dropdown has a phasicDriver option');
  assert.strictEqual(
    driverOpt.disabled,
    true,
    'disabled by default (no deconvolution driver yet)',
  );

  // Enable deconvolution → a driver series is produced → the option unlocks.
  // (The toggle handler yields a frame so the busy spinner can paint first.)
  const settle = () => new Promise((r) => setTimeout(r, 120));
  decon.checked = true;
  fireChange(decon);
  await settle();
  assert.strictEqual(
    driverOpt.disabled,
    false,
    'enabled once deconvolution populates analyzer.phasicDriver',
  );

  // Select it, then turn the detector back off: the view must fall back to
  // 'signal' rather than plotting an empty series, and the option re-locks.
  graphView.value = 'phasicDriver';
  fireChange(graphView);
  assert.strictEqual(window.AppState.graphView, 'phasicDriver');

  const fullScan = document.getElementById('useFullScanDetector');
  fullScan.checked = true;
  fireChange(fullScan);
  await settle();
  assert.strictEqual(
    driverOpt.disabled,
    true,
    're-locked when no detector produces a driver',
  );
  assert.strictEqual(
    graphView.value,
    'signal',
    'selection dropped back to Signal',
  );
  assert.strictEqual(window.AppState.graphView, 'signal');
});

test('deleteTrack removes the track and leaves a clean, consistent AppState', async () => {
  const { window } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('track1.csv', SAMPLE_CSV),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length > 0) return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('track never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });

  const trackId = window.AppState.collectiveManager.tracks[0].id;
  assert.doesNotThrow(() => window.GSRTrackManager.deleteTrack(trackId));
  assert.strictEqual(window.AppState.collectiveManager.tracks.length, 0);
  assert.strictEqual(window.AppState.activeTrackId, null);
});

test('toggling view mode (single <-> collective) via the real wired-up DOM buttons preserves viewport without refitting', async () => {
  const { window, document } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('track1.csv', SAMPLE_CSV),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length > 0) return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('track never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });

  const collectiveBtn = document.getElementById('btnCollectiveView');
  const singleBtn = document.getElementById('btnSingleView');
  assert.ok(
    collectiveBtn,
    'btnCollectiveView should exist in the real index.html markup',
  );
  assert.ok(
    singleBtn,
    'btnSingleView should exist in the real index.html markup',
  );

  let invalidates = 0;
  let fitCalls = 0;
  window.AppState.mapManager.map.invalidateSize = (opts) => {
    invalidates++;
    assert.strictEqual(
      opts?.pan,
      false,
      'invalidateSize should be called with pan: false on mode switch',
    );
  };
  window.AppState.mapManager.map.flyToBounds = () => {
    fitCalls++;
  };
  window.AppState.mapManager.map.fitBounds = () => {
    fitCalls++;
  };

  // Switching to collective mode should NOT refit the viewport (map data stays in place)
  collectiveBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.strictEqual(window.AppState.viewMode, 'collective');
  assert.strictEqual(
    fitCalls,
    0,
    'Switching to collective mode must not re-fit viewport',
  );
  assert.ok(
    invalidates >= 1,
    'map.invalidateSize should run synchronously on collective mode switch',
  );

  // Switching back to single mode should NOT refit the viewport
  singleBtn.dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.strictEqual(window.AppState.viewMode, 'single');
  assert.strictEqual(
    fitCalls,
    0,
    'Switching to single mode must not re-fit viewport',
  );
  assert.ok(
    invalidates >= 2,
    'map.invalidateSize should run synchronously on single mode switch',
  );
});

test('GSRCollectiveProject.exportProject() with a loaded track writes a real zip archive containing manifest.json and the track CSV', async () => {
  const { window } = await bootApp();
  installFakeFileReader(window);
  window.setup();

  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('track1.csv', SAMPLE_CSV),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length > 0) return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('track never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });

  const reportedErrors = [];
  const origReport = window.GSRNotices.report;
  window.GSRNotices.report = (msg) => reportedErrors.push(msg);

  let savedBlob = null;
  let savedName = null;
  const origSaveFile = window.GSRFileSaver.saveFile;
  window.GSRFileSaver.saveFile = async (blob, name) => {
    savedBlob = blob;
    savedName = name;
    return true;
  };
  try {
    const ok = await window.GSRCollectiveProject.exportProject();
    assert.strictEqual(ok, true, 'exportProject() must return true on success');
    assert.deepStrictEqual(
      reportedErrors,
      [],
      `export should not report errors: ${JSON.stringify(reportedErrors)}`,
    );
    assert.match(savedName, /^biomapping_project_\d{4}-\d{2}-\d{2}\.zip$/);
    assert.ok(savedBlob, 'saveFile must receive a zip blob');
    const bytes = new Uint8Array(await savedBlob.arrayBuffer());
    assert.ok(bytes.length > 0, 'zip archive must be non-empty');
    const reopened = await window.JSZip.loadAsync(bytes);
    const manifestRaw = await reopened.file('manifest.json')?.async('string');
    assert.ok(manifestRaw, 'zip must contain manifest.json');
    const manifest = JSON.parse(manifestRaw);
    assert.strictEqual(manifest.tracks.length, 1);
    assert.ok(
      reopened.file(manifest.tracks[0].file),
      `zip must contain track CSV ${manifest.tracks[0].file}`,
    );
  } finally {
    window.GSRNotices.report = origReport;
    window.GSRFileSaver.saveFile = origSaveFile;
  }
});

test('GSRCollectiveProject: full 2-track exportProject() -> importProject() roundtrip preserves tracks, params, responseDelay, peak labels, and exclusions', async () => {
  const { window: w1 } = await bootApp();
  installFakeFileReader(w1);
  w1.setup();

  // Build a longer CSV with a clear SCR bump so peak detection produces a real peak.
  const rows = [
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
  ];
  for (let i = 0; i < 160; i++) {
    const t = i * 0.3;
    let us = 5;
    const d = t - 10;
    if (d > 0) us += 1.5 * Math.exp(-d / 4) * (1 - Math.exp(-d / 0.6));
    rows.push(
      `${t.toFixed(1)},${(51.5074 + i * 1e-5).toFixed(6)},${(-0.1278 + i * 1e-5).toFixed(6)},1.0,1.5,8,3,0.5,90,${(us * 1000).toFixed(1)},3.0`,
    );
  }
  const scrCsv = (gsr, gps) =>
    `# FilterParams:${JSON.stringify(gsr)}\n# GpsFilterParams:${JSON.stringify(gps)}\n${rows.join('\n')}`;

  await new Promise((resolve, reject) => {
    w1.GSRTrackManager.loadFilesSequentially([
      makeFakeFile(
        'anna.csv',
        scrCsv({ peakThreshold: 0.2 }, { maxSpeed: 2.0 }),
      ),
      makeFakeFile(
        'ben.csv',
        scrCsv({ peakThreshold: 0.05 }, { maxSpeed: 6.0 }),
      ),
    ]);
    const start = Date.now();
    const check = () => {
      if (w1.AppState.collectiveManager.tracks.length === 2) return resolve();
      if (Date.now() - start > 3000)
        return reject(new Error('tracks never loaded within 3s'));
      setTimeout(check, 10);
    };
    check();
  });

  w1.AppState.setResponseDelay(2.5);
  w1.AppState.collectivePlaces.placeMergeDistance = 42;
  w1.AppState.collectivePlaces.maxArousalPlaces = 7;
  w1.AppState.collectivePlaces.minPlaceWalks = 3;
  const w1PeaksBtn = w1.document.getElementById('btnToggleMapPeaks');
  const w1HotspotsBtn = w1.document.getElementById('btnToggleMapHotspots');
  assert.ok(w1PeaksBtn, 'btnToggleMapPeaks must exist');
  assert.ok(w1HotspotsBtn, 'btnToggleMapHotspots must exist');
  assert.strictEqual(w1PeaksBtn.classList.contains('active'), true);
  assert.strictEqual(w1HotspotsBtn.classList.contains('active'), true);
  w1PeaksBtn.classList.remove('active');
  w1HotspotsBtn.classList.remove('active');
  const [anna, ben] = w1.AppState.collectiveManager.tracks;
  anna.color = '#005bc4';
  ben.color = '#c42b00';
  assert.ok(anna.analyzer.peaks.length > 0, 'anna must have at least one peak');
  anna.analyzer.relabelPeak(anna.analyzer.peaks[0], 'Busy crossing');
  anna.analyzer.setPeakExcluded(0, true);
  // Hidden peak label at a timestamp with no detected peak.
  anna.analyzer.setPeakLabel(35.0, 'Quiet bench');

  const exportErrors = [];
  w1.GSRNotices.report = (msg) => exportErrors.push(msg);
  let zipBytes = null;
  w1.GSRFileSaver.saveFile = async (blob) => {
    zipBytes = new Uint8Array(await blob.arrayBuffer());
    return true;
  };
  const exported = await w1.GSRCollectiveProject.exportProject();
  assert.strictEqual(exported, true);
  assert.deepStrictEqual(exportErrors, []);
  assert.ok(zipBytes && zipBytes.length > 0);

  // Import into a completely fresh app instance.
  const { window: w2 } = await bootApp();
  w2.setup();
  const importErrors = [];
  w2.GSRNotices.report = (msg) => importErrors.push(msg);
  await w2.GSRCollectiveProject.importProject(zipBytes);

  assert.deepStrictEqual(
    importErrors,
    [],
    `import should not report errors: ${JSON.stringify(importErrors)}`,
  );
  assert.strictEqual(w2.AppState.responseDelay, 2.5);
  assert.strictEqual(w2.AppState.collectivePlaces.placeMergeDistance, 42);
  assert.strictEqual(w2.AppState.collectivePlaces.maxArousalPlaces, 7);
  assert.strictEqual(w2.AppState.collectivePlaces.minPlaceWalks, 3);
  const w2PeaksBtn = w2.document.getElementById('btnToggleMapPeaks');
  const w2HotspotsBtn = w2.document.getElementById('btnToggleMapHotspots');
  assert.ok(w2PeaksBtn, 'btnToggleMapPeaks must exist after import');
  assert.ok(w2HotspotsBtn, 'btnToggleMapHotspots must exist after import');
  assert.strictEqual(
    w2PeaksBtn.classList.contains('active'),
    false,
    'btnToggleMapPeaks inactive toggle must roundtrip',
  );
  assert.strictEqual(
    w2HotspotsBtn.classList.contains('active'),
    false,
    'btnToggleMapHotspots inactive toggle must roundtrip',
  );
  const byName = new Map(
    w2.AppState.collectiveManager.tracks.map((t) => [t.name, t]),
  );
  assert.strictEqual(byName.size, 2);
  assert.deepStrictEqual(
    [...w2.document.querySelectorAll('#trackList .track-name')].map(
      (el) => el.textContent,
    ),
    ['anna.csv', 'ben.csv'],
    'both walks are in the list on the page',
  );
  const anna2 = byName.get('anna.csv');
  const ben2 = byName.get('ben.csv');
  assert.ok(anna2 && ben2);
  assert.strictEqual(anna2.color, '#005bc4');
  assert.strictEqual(ben2.color, '#c42b00');
  assert.strictEqual(anna2.filterParams.peakThreshold, 0.2);
  assert.strictEqual(anna2.gpsFilterParams.maxSpeed, 2.0);
  assert.strictEqual(ben2.filterParams.peakThreshold, 0.05);
  assert.strictEqual(ben2.gpsFilterParams.maxSpeed, 6.0);
  const labeledPeak = anna2.analyzer.peaks.find(
    (p) => p.label === 'Busy crossing',
  );
  assert.ok(labeledPeak, 'peak label must survive export -> import roundtrip');
  assert.strictEqual(
    labeledPeak.excluded,
    true,
    'peak exclusion must survive export -> import roundtrip',
  );
  assert.ok(
    anna2.analyzer.hiddenPeakLabels().some((h) => h.label === 'Quiet bench'),
    'hidden peak label must survive export -> import roundtrip',
  );
});

// ── Collective view: each track keeps its own settings ────────────────────
// Two walks whose CSVs carry different GSR + GPS settings.
const csvWith = (gsr, gps) =>
  `# FilterParams:${JSON.stringify(gsr)}\n# GpsFilterParams:${JSON.stringify(gps)}\n${SAMPLE_CSV}`;
const ANNA = csvWith({ peakThreshold: 0.2, shapeMinSnr: 4 }, { maxSpeed: 2.0 });
const BEN = csvWith(
  { peakThreshold: 0.045, shapeMinSnr: 2.5 },
  { maxSpeed: 6.0 },
);

async function bootWithAnnaAndBen() {
  const { window, document } = await bootApp();
  installFakeFileReader(window);
  window.setup();
  await new Promise((resolve, reject) => {
    window.GSRTrackManager.loadFilesSequentially([
      makeFakeFile('anna.csv', ANNA),
      makeFakeFile('ben.csv', BEN),
    ]);
    const start = Date.now();
    const check = () => {
      if (window.AppState.collectiveManager.tracks.length === 2)
        return resolve();
      if (Date.now() - start > 2000)
        return reject(new Error('tracks never loaded within 2s'));
      setTimeout(check, 10);
    };
    check();
  });
  const [anna, ben] = window.AppState.collectiveManager.tracks;
  const click = (id) =>
    document.getElementById(id).dispatchEvent(new window.Event('click'));
  return { window, document, anna, ben, click };
}

test("collective view: clicking tracks never overwrites another track's GSR settings; each analyses with its own", async () => {
  const { window, anna, ben, click } = await bootWithAnnaAndBen();
  click('btnCollectiveView');

  const seen = new Map();
  for (const t of [anna, ben]) {
    const orig = t.analyzer.analyze.bind(t.analyzer);
    t.analyzer.analyze = (params, pl) => {
      seen.set(t, params.peakThreshold);
      return orig(params, pl);
    };
  }

  window.GSRTrackManager.switchActiveTrack(ben.id);
  window.GSRTrackManager.switchActiveTrack(anna.id);
  window.GSRTrackManager.switchActiveTrack(ben.id);

  assert.strictEqual(anna.filterParams.peakThreshold, 0.2);
  assert.strictEqual(anna.filterParams.shapeMinSnr, 4);
  assert.strictEqual(ben.filterParams.peakThreshold, 0.045);
  assert.strictEqual(
    seen.get(anna),
    0.2,
    'Anna analysed with her own threshold',
  );
  assert.strictEqual(
    seen.get(ben),
    0.045,
    'Ben analysed with his own threshold',
  );
});

test("collective view: Places sliders are Collective view's own setting — no walk's is changed", async () => {
  const { window, document, anna, ben, click } = await bootWithAnnaAndBen();
  const slider = document.getElementById('placeMergeDistance');
  assert.strictEqual(anna.gpsFilterParams.placeMergeDistance, undefined);
  assert.strictEqual(ben.gpsFilterParams.placeMergeDistance, undefined);
  click('btnCollectiveView');

  slider.value = '55';
  slider.dispatchEvent(new window.Event('input'));
  await new Promise((r) => setTimeout(r, 50)); // rafCoalesce

  assert.strictEqual(window.AppState.collectivePlaces.placeMergeDistance, 55);
  assert.strictEqual(anna.gpsFilterParams.placeMergeDistance, undefined);
  assert.strictEqual(ben.gpsFilterParams.placeMergeDistance, undefined);

  window.GSRTrackManager.switchActiveTrack(anna.id);
  assert.strictEqual(slider.value, '55', 'not reset by a click');

  // Switching to Single view and back leaves Collective's Places setting alone.
  click('btnSingleView');
  assert.strictEqual(window.AppState.collectivePlaces.placeMergeDistance, 55);
  assert.strictEqual(slider.value, '55');
  click('btnCollectiveView');
  assert.strictEqual(slider.value, '55');
});

test('collective view: unrelated actions (map re-render) do not push collective values onto tracks', async () => {
  const { window, anna, ben, click } = await bootWithAnnaAndBen();
  click('btnCollectiveView');
  window.GSRTrackManager.switchActiveTrack(anna.id);
  window.GSRUI.rerenderMap();
  window.GSRTrackManager.saveActiveGpsParams();
  assert.strictEqual(anna.gpsFilterParams.maxSpeed, 2.0);
  assert.strictEqual(ben.gpsFilterParams.maxSpeed, 6.0);
});

test("returning to Single view restores the active track's own settings into the sliders", async () => {
  const { window, document, anna, click } = await bootWithAnnaAndBen();
  click('btnCollectiveView');
  window.GSRTrackManager.switchActiveTrack(anna.id);
  click('btnSingleView');
  assert.strictEqual(document.getElementById('peakThreshold').value, '0.2');
  assert.strictEqual(document.getElementById('gpsMaxSpeed').value, '2');
  assert.strictEqual(anna.filterParams.peakThreshold, 0.2);
});

test('collective view: no walk is selected; clicking one zooms the map to it without selecting or re-analysing', async () => {
  const { window, document, anna, ben, click } = await bootWithAnnaAndBen();
  const singleViewTrack = window.AppState.activeTrackId;
  click('btnCollectiveView');

  assert.strictEqual(
    document.querySelectorAll('#trackList .track-item.active').length,
    0,
    'no highlighted walk in collective view',
  );

  const zoomed = [];
  window.AppState.mapManager.zoomToTrack = (t) => {
    zoomed.push(t);
    return true;
  };
  let analyses = 0;
  for (const t of [anna, ben]) {
    const orig = t.analyzer.analyze.bind(t.analyzer);
    t.analyzer.analyze = (...a) => {
      analyses++;
      return orig(...a);
    };
  }
  const row = [...document.querySelectorAll('#trackList .track-item')].find(
    (li) => li.dataset.trackId === ben.id,
  );
  row.querySelector('.track-details').dispatchEvent(new window.Event('click'));

  assert.deepStrictEqual(zoomed, [ben], 'map zoomed to the clicked walk');
  assert.strictEqual(window.AppState.activeTrackId, singleViewTrack);
  assert.strictEqual(analyses, 0, 'a click does not re-analyse anything');

  click('btnSingleView');
  const active = document.querySelectorAll('#trackList .track-item.active');
  assert.strictEqual(active.length, 1, 'Single view shows its walk again');
  assert.strictEqual(active[0].dataset.trackId, singleViewTrack);
});

test('a click in the name box of a walk that is not open leaves it being renamed', async () => {
  const { window, document, anna, ben } = await bootWithAnnaAndBen();
  const openWalk = window.AppState.activeTrackId;
  const other = openWalk === anna.id ? ben : anna;
  const row = document.querySelector(
    `#trackList [data-track-id="${other.id}"]`,
  );
  row.querySelector('.edit-btn').click();
  const box = row.querySelector('.name-box');
  box.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(window.AppState.activeTrackId, openWalk);
  assert.ok(row.contains(box));
});

test('collective view: radius/snap re-enrichment checks every walk for OSM data, not a hidden selection', async () => {
  const { window, anna, ben, click } = await bootWithAnnaAndBen();
  click('btnCollectiveView');
  const other = window.AppState.activeTrackId === anna.id ? ben : anna;
  assert.strictEqual(window.GSRUI.hasOsmData(), false);
  other.analyzer.osmJson = { elements: [] };
  assert.strictEqual(window.GSRUI.hasOsmData(), true);
});

test('the Response delay is one value for the whole project, the same in both views', async () => {
  const { window, document, anna, ben, click } = await bootWithAnnaAndBen();
  const slider = document.getElementById('responseDelay');
  slider.value = '3.5';
  slider.dispatchEvent(new window.Event('input'));
  assert.strictEqual(window.AppState.responseDelay, 3.5);
  assert.strictEqual(anna.analyzer.responseDelay, 3.5);
  assert.strictEqual(ben.analyzer.responseDelay, 3.5);

  click('btnCollectiveView');
  window.GSRUI.runAnalysis();
  assert.strictEqual(slider.value, '3.5', 'the same value in collective view');
  assert.strictEqual(anna.analyzer.responseDelay, 3.5);
  assert.strictEqual(ben.analyzer.responseDelay, 3.5);
  window.GSRTrackManager.switchActiveTrack(anna.id);
  assert.strictEqual(slider.value, '3.5', 'switching walks keeps it');
});

test('track list: a walk shows its recording date only when it has a real start clock', async () => {
  const { window, document } = await bootWithAnnaAndBen();
  const TM = window.GSRTrackManager;
  const metaOf = (track) =>
    [...document.querySelectorAll('#trackList .track-item')]
      .find((li) => li.dataset.trackId === track.id)
      .querySelector('.track-meta').textContent;
  const [walk] = window.AppState.collectiveManager.tracks;

  walk.analyzer.recordingStartTime = 0; // relative timestamps only
  TM.renderTrackList();
  assert.strictEqual(metaOf(walk), '');

  // 3 Mar 2026, 08:00:00 UTC
  walk.analyzer.recordingStartTime = Date.UTC(2026, 2, 3, 8) / 1000;
  TM.renderTrackList();
  assert.strictEqual(
    metaOf(walk),
    `3rd Mar 2026, ${walk.analyzer.formatTimeOnly(0)}`,
  );
});
