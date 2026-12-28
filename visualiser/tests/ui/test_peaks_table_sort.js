/**
 * Tests for Skin Conductance Response (SCR) Events table column sorting.
 * Verifies sorting by No./index, label, amplitude, rise time, quality, and exclusion status,
 * ensuring UI header indicators and row event bindings remain accurate and non-destructive.
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');
const { withJoin } = require('../support/join_for_stand_in.js');

function createSampleAnalyzer() {
  return withJoin({
    raw: [
      { time: 0, gsr: 2.0, hasGps: true, lat: 51.5, lon: -0.1 },
      { time: 10, gsr: 3.5, hasGps: true, lat: 51.501, lon: -0.101 },
      { time: 20, gsr: 2.2, hasGps: true, lat: 51.502, lon: -0.102 },
      { time: 30, gsr: 4.1, hasGps: true, lat: 51.503, lon: -0.103 },
      { time: 40, gsr: 2.5, hasGps: true, lat: 51.504, lon: -0.104 },
    ],
    peaks: [
      {
        index: 1,
        time: 10,
        onsetTime: 8,
        amplitude: 1.5,
        riseTime: 2.0,
        qualityScore: 85,
        excluded: false,
        label: 'Traffic shock',
      },
      {
        index: 3,
        time: 30,
        onsetTime: 26,
        amplitude: 2.8,
        riseTime: 4.0,
        qualityScore: 95,
        excluded: false,
        label: 'Barking dog',
      },
      {
        index: 4,
        time: 40,
        onsetTime: 39,
        amplitude: 0.4,
        riseTime: 1.0,
        qualityScore: 60,
        excluded: true,
        label: 'Acoustic siren',
      },
    ],
    relabelPeak(peak, label) {
      peak.label = label;
    },
    getCoordinates(idx) {
      return { lat: 51.5 + idx * 0.001, lon: -0.1 - idx * 0.001 };
    },
    findClosestIndex(t) {
      if (!this.raw || this.raw.length === 0) return -1;
      let closest = 0;
      let minDiff = Math.abs(this.raw[0].time - t);
      for (let i = 1; i < this.raw.length; i++) {
        const diff = Math.abs(this.raw[i].time - t);
        if (diff < minDiff) {
          minDiff = diff;
          closest = i;
        }
      }
      return closest;
    },
    setPeakExcluded(idx, excluded) {
      if (this.peaks[idx]) this.peaks[idx].excluded = excluded;
    },
  });
}

test('an empty peaks table says whether there is no walk or no peaks in it', async () => {
  const { window } = await bootApp();
  window.setup();
  for (const [raw, message] of [
    [[], /^No data loaded yet\./],
    [[{ time: 0, gsr: 1 }], /^No peaks detected\./],
  ]) {
    window.AppState.analyzer = { raw, peaks: [] };
    window.GSRUI.updatePeaksTable();
    const rows = window.document.querySelectorAll('#peaksTable tbody tr');
    assert.strictEqual(rows.length, 1);
    assert.ok(rows[0].classList.contains('empty-row'));
    assert.match(rows[0].textContent, message);
  }
});

test('peaks table renders in default chronological index order', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();
  window.AppState.peakSortColumn = 'index';
  window.AppState.peakSortDirection = 'asc';

  window.GSRUI.updatePeaksTable();
  const rows = window.document.querySelectorAll('#peaksTable tbody tr');
  assert.strictEqual(rows.length, 3);

  // First row: Peak 1 (orig index 0, amplitude 1.5)
  assert.strictEqual(rows[0].id, 'peakRow-0');
  assert.strictEqual(rows[0].children[0].textContent, '1');
  assert.ok(
    rows[0].children[1]
      .querySelector('textarea')
      .value.includes('Traffic shock'),
  );

  // Second row: Peak 2 (orig index 1, amplitude 2.8)
  assert.strictEqual(rows[1].id, 'peakRow-1');
  assert.strictEqual(rows[1].children[0].textContent, '2');

  // Third row: Peak 3 (orig index 2, amplitude 0.4)
  assert.strictEqual(rows[2].id, 'peakRow-2');
  assert.strictEqual(rows[2].children[0].textContent, '3');
});

test('sorting peaks table by amplitude ascending and descending', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();

  // Sort by amplitude ascending
  window.GSRUI.sortPeaksTable('amplitude');
  assert.strictEqual(window.AppState.peakSortColumn, 'amplitude');
  assert.strictEqual(window.AppState.peakSortDirection, 'asc');

  let rows = window.document.querySelectorAll('#peaksTable tbody tr');
  // Order: 0.4 (Peak 3, orig index 2), 1.5 (Peak 1, orig index 0), 2.8 (Peak 2, orig index 1)
  assert.strictEqual(rows[0].id, 'peakRow-2');
  assert.strictEqual(rows[0].children[0].textContent, '3'); // Shows original peak number #3
  assert.strictEqual(rows[0].children[2].textContent, '0.4000');

  assert.strictEqual(rows[1].id, 'peakRow-0');
  assert.strictEqual(rows[1].children[0].textContent, '1');
  assert.strictEqual(rows[1].children[2].textContent, '1.5000');

  assert.strictEqual(rows[2].id, 'peakRow-1');
  assert.strictEqual(rows[2].children[0].textContent, '2');
  assert.strictEqual(rows[2].children[2].textContent, '2.8000');

  // Second click toggles to descending
  window.GSRUI.sortPeaksTable('amplitude');
  assert.strictEqual(window.AppState.peakSortColumn, 'amplitude');
  assert.strictEqual(window.AppState.peakSortDirection, 'desc');

  rows = window.document.querySelectorAll('#peaksTable tbody tr');
  // Order: 2.8 (orig index 1), 1.5 (orig index 0), 0.4 (orig index 2)
  assert.strictEqual(rows[0].id, 'peakRow-1');
  assert.strictEqual(rows[0].children[2].textContent, '2.8000');
  assert.strictEqual(rows[1].id, 'peakRow-0');
  assert.strictEqual(rows[1].children[2].textContent, '1.5000');
  assert.strictEqual(rows[2].id, 'peakRow-2');
  assert.strictEqual(rows[2].children[2].textContent, '0.4000');
});

test('sorting peaks table by label (alphabetical)', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();

  window.GSRUI.sortPeaksTable('label');
  assert.strictEqual(window.AppState.peakSortColumn, 'label');
  assert.strictEqual(window.AppState.peakSortDirection, 'asc');

  let rows = window.document.querySelectorAll('#peaksTable tbody tr');
  // Order: Acoustic siren (orig 2), Barking dog (orig 1), Traffic shock (orig 0)
  assert.strictEqual(rows[0].id, 'peakRow-2');
  assert.strictEqual(rows[1].id, 'peakRow-1');
  assert.strictEqual(rows[2].id, 'peakRow-0');

  // Descending
  window.GSRUI.sortPeaksTable('label');
  rows = window.document.querySelectorAll('#peaksTable tbody tr');
  assert.strictEqual(rows[0].id, 'peakRow-0');
  assert.strictEqual(rows[1].id, 'peakRow-1');
  assert.strictEqual(rows[2].id, 'peakRow-2');
});

test('sorting peaks table by rise time', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();

  window.GSRUI.sortPeaksTable('riseTime');
  assert.strictEqual(window.AppState.peakSortColumn, 'riseTime');
  assert.strictEqual(window.AppState.peakSortDirection, 'asc');

  const rows = window.document.querySelectorAll('#peaksTable tbody tr');
  // Rise times: 1.0 (orig 2), 2.0 (orig 0), 4.0 (orig 1)
  assert.strictEqual(rows[0].id, 'peakRow-2');
  assert.strictEqual(rows[1].id, 'peakRow-0');
  assert.strictEqual(rows[2].id, 'peakRow-1');
});

test('sorting peaks table by quality score', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();

  window.GSRUI.sortPeaksTable('quality');
  let rows = window.document.querySelectorAll('#peaksTable tbody tr');
  // Quality: 60 (orig 2), 85 (orig 0), 95 (orig 1)
  assert.strictEqual(rows[0].id, 'peakRow-2');
  assert.strictEqual(rows[1].id, 'peakRow-0');
  assert.strictEqual(rows[2].id, 'peakRow-1');

  // Descending
  window.GSRUI.sortPeaksTable('quality');
  rows = window.document.querySelectorAll('#peaksTable tbody tr');
  assert.strictEqual(rows[0].id, 'peakRow-1');
  assert.strictEqual(rows[1].id, 'peakRow-0');
  assert.strictEqual(rows[2].id, 'peakRow-2');
});

test('sorting peaks table by exclusion status', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();

  window.GSRUI.sortPeaksTable('excluded');
  const rows = window.document.querySelectorAll('#peaksTable tbody tr');
  // Not excluded first: orig 0, orig 1, then excluded orig 2
  assert.strictEqual(rows[0].id, 'peakRow-0');
  assert.strictEqual(rows[1].id, 'peakRow-1');
  assert.strictEqual(rows[2].id, 'peakRow-2');
});

test('table headers update sort classes and icons on click', async () => {
  const { window } = await bootApp();
  window.setup();
  window.AppState.analyzer = createSampleAnalyzer();

  const doc = window.document;
  const thAmp = doc.querySelector('th[data-sort="amplitude"]');
  const thLabel = doc.querySelector('th[data-sort="label"]');

  assert.ok(thAmp && thLabel);

  // Click Amplitude
  const btnAmp = thAmp.querySelector('.th-sort-btn');
  const btnLabel = thLabel.querySelector('.th-sort-btn');
  assert.ok(btnAmp && btnAmp.tagName === 'BUTTON' && btnAmp.type === 'button');
  assert.ok(
    btnLabel && btnLabel.tagName === 'BUTTON' && btnLabel.type === 'button',
  );
  btnAmp.click();
  assert.strictEqual(window.AppState.peakSortColumn, 'amplitude');
  assert.strictEqual(window.AppState.peakSortDirection, 'asc');
  assert.ok(thAmp.classList.contains('sort-asc'));
  assert.strictEqual(thAmp.getAttribute('aria-sort'), 'ascending');
  assert.strictEqual(thLabel.getAttribute('aria-sort'), 'none');
  assert.ok(thAmp.querySelector('.sort-icon').classList.contains('fa-sort-up'));
  assert.ok(!thLabel.classList.contains('sort-asc'));

  // Click Amplitude again (toggle desc)
  btnAmp.click();
  assert.strictEqual(window.AppState.peakSortDirection, 'desc');
  assert.ok(thAmp.classList.contains('sort-desc'));
  assert.strictEqual(thAmp.getAttribute('aria-sort'), 'descending');
  assert.ok(
    thAmp.querySelector('.sort-icon').classList.contains('fa-sort-down'),
  );

  // Click Label
  btnLabel.click();
  assert.strictEqual(window.AppState.peakSortColumn, 'label');
  assert.strictEqual(window.AppState.peakSortDirection, 'asc');
  assert.ok(thLabel.classList.contains('sort-asc'));
  assert.strictEqual(thLabel.getAttribute('aria-sort'), 'ascending');
  assert.strictEqual(thAmp.getAttribute('aria-sort'), 'none');
  assert.ok(
    !thAmp.classList.contains('sort-asc') &&
      !thAmp.classList.contains('sort-desc'),
  );
  assert.ok(thAmp.querySelector('.sort-icon').classList.contains('fa-sort'));
});

test("sorted table: clicks and typing on a row act on that row's own peak", async () => {
  const { window } = await bootApp();
  window.setup();
  const analyzer = createSampleAnalyzer();
  window.AppState.analyzer = analyzer;

  // Sort by amplitude descending, so the first row is Peak 2 (orig index 1).
  window.GSRUI.sortPeaksTable('amplitude');
  window.GSRUI.sortPeaksTable('amplitude');

  const doc = window.document;
  const tbody = doc.querySelector('#peaksTable tbody');
  const row = (i) => doc.getElementById(`peakRow-${i}`);
  assert.strictEqual(tbody.rows[0].id, 'peakRow-1');
  // The rows carry no on*= text handlers: real listeners on the table body
  // do the work, so the page needs no global GSRUI.
  assert.strictEqual(/\son[a-z]+=/.test(tbody.innerHTML), false);

  // Count focusOnPeak calls (Controllers.ui is this same object).
  const focusCalls = [];
  const realFocus = window.GSRUI.focusOnPeak;
  window.GSRUI.focusOnPeak = function (...args) {
    focusCalls.push(args);
    return realFocus.apply(this, args);
  };

  // Clicking into the label box doesn't jump to the peak.
  const box = row(1).querySelector('.peak-label-input');
  assert.strictEqual(box.value.trim(), 'Barking dog');
  box.click();
  assert.strictEqual(focusCalls.length, 0);

  // Typing updates peak 1 as you type.
  box.value = 'Dog ';
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.strictEqual(analyzer.peaks[1].label, 'Dog ');
  assert.strictEqual(analyzer.peaks[0].label, 'Traffic shock');

  // Leaving the box saves the tidied label.
  box.value = '  Dog at\ngate  ';
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.strictEqual(analyzer.peaks[1].label, 'Dog at gate');

  // Enter saves too, without adding a new line.
  box.value = 'Dog by gate';
  const enter = new window.KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
  });
  box.dispatchEvent(enter);
  assert.ok(enter.defaultPrevented);
  assert.strictEqual(analyzer.peaks[1].label, 'Dog by gate');
  // Other keys are left alone.
  const keyA = new window.KeyboardEvent('keydown', {
    key: 'a',
    bubbles: true,
    cancelable: true,
  });
  row(1).querySelector('.peak-label-input').dispatchEvent(keyA);
  assert.ok(!keyA.defaultPrevented);
  assert.strictEqual(focusCalls.length, 0);

  // The exclude button toggles peak 1 only, without jumping to it.
  row(1).querySelector('.btn-exclude').click();
  assert.strictEqual(analyzer.peaks[1].excluded, true);
  assert.strictEqual(analyzer.peaks[0].excluded, false);
  assert.strictEqual(focusCalls.length, 0);

  // The View button shows peak 1, once.
  row(1).querySelector('.btn-table-action').click();
  assert.deepStrictEqual(focusCalls, [[1, 'table']]);
  assert.strictEqual(window.AppState.activePeakIndex, 1);
  assert.ok(row(1).classList.contains('active-row'));

  // A click anywhere else on a row shows that row's peak.
  row(0).children[2].click();
  assert.deepStrictEqual(focusCalls[1], [0, 'table']);
  assert.strictEqual(window.AppState.activePeakIndex, 0);

  window.GSRUI.focusOnPeak = realFocus;
});

// What a browser does when you click somewhere else after typing in a label
// box: mouse button down on the new spot, the box is left so it saves
// ('change'), then the button comes up and the click arrives.
function clickAfterEditing(window, box, target) {
  target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  target.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
}

function countFocusCalls(window) {
  const calls = [];
  const real = window.GSRUI.focusOnPeak;
  window.GSRUI.focusOnPeak = function (...args) {
    calls.push(args);
    return real.apply(this, args);
  };
  return calls;
}

test('after typing a label, the first click on another row is not lost', async () => {
  const { window } = await bootApp();
  window.setup();
  const analyzer = createSampleAnalyzer();
  window.AppState.analyzer = analyzer;
  window.GSRUI.updatePeaksTable();
  const doc = window.document;
  const focusCalls = countFocusCalls(window);

  const box = doc.querySelector('#peakRow-0 .peak-label-input');
  box.value = '  Busy\njunction ';
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
  const cell = doc.querySelector('#peakRow-2 td:nth-child(3)');
  clickAfterEditing(window, box, cell);

  // The label is saved and shown tidied in the same box.
  assert.strictEqual(analyzer.peaks[0].label, 'Busy junction');
  assert.ok(box.isConnected, 'the edited row was replaced');
  assert.strictEqual(box.value, 'Busy junction');
  // The row that was clicked is still there, and the click reached it.
  assert.ok(cell.isConnected, 'the clicked row was replaced mid-click');
  assert.deepStrictEqual(focusCalls, [[2, 'table']]);
  assert.strictEqual(window.AppState.activePeakIndex, 2);
});

test('after typing a label, clicking straight into another label box keeps that box', async () => {
  const { window } = await bootApp();
  window.setup();
  const analyzer = createSampleAnalyzer();
  window.AppState.analyzer = analyzer;
  window.GSRUI.updatePeaksTable();
  const doc = window.document;

  const first = doc.querySelector('#peakRow-0 .peak-label-input');
  const second = doc.querySelector('#peakRow-1 .peak-label-input');
  first.value = 'Gate';
  first.dispatchEvent(new window.Event('input', { bubbles: true }));
  clickAfterEditing(window, first, second);

  assert.strictEqual(analyzer.peaks[0].label, 'Gate');
  assert.ok(second.isConnected, 'the box clicked into was replaced');
  assert.strictEqual(doc.querySelector('#peakRow-1 .peak-label-input'), second);
});

test('sorted by label: an edited row moves to its new place only after the click', async () => {
  const { window } = await bootApp();
  window.setup();
  const analyzer = createSampleAnalyzer();
  window.AppState.analyzer = analyzer;
  window.GSRUI.sortPeaksTable('label');
  const doc = window.document;
  const ids = () =>
    [...doc.querySelectorAll('#peaksTable tbody tr')].map((r) => r.id);
  // Acoustic siren, Barking dog, Traffic shock.
  assert.deepStrictEqual(ids(), ['peakRow-2', 'peakRow-1', 'peakRow-0']);
  const focusCalls = countFocusCalls(window);

  // Rename the first row so it sorts last, then click the middle row.
  const box = doc.querySelector('#peakRow-2 .peak-label-input');
  box.value = 'Zebra crossing';
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
  const cell = doc.querySelector('#peakRow-1 td:nth-child(3)');
  cell.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  // Nothing moves while the button is down.
  assert.deepStrictEqual(ids(), ['peakRow-2', 'peakRow-1', 'peakRow-0']);
  cell.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
  cell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepStrictEqual(focusCalls, [[1, 'table']]);

  // Then the renamed row moves to the end, as a fresh sort would put it.
  await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(ids(), ['peakRow-1', 'peakRow-0', 'peakRow-2']);
  assert.ok(box.isConnected && cell.isConnected);
  window.GSRUI.updatePeaksTable();
  assert.deepStrictEqual(ids(), ['peakRow-1', 'peakRow-0', 'peakRow-2']);
});

test('sorted by label: a label saved from the map moves its row straight away', async () => {
  const { window } = await bootApp();
  window.setup();
  const analyzer = createSampleAnalyzer();
  window.AppState.analyzer = analyzer;
  window.GSRUI.sortPeaksTable('label');
  const doc = window.document;
  const ids = () =>
    [...doc.querySelectorAll('#peaksTable tbody tr')].map((r) => r.id);

  window.GSRUI.updatePeakLabel(0, 'Alley');
  assert.deepStrictEqual(ids(), ['peakRow-2', 'peakRow-0', 'peakRow-1']);
  assert.strictEqual(
    doc.querySelector('#peakRow-0 .peak-label-input').value,
    'Alley',
  );
});

test('a slider drag rebuilds the table once it pauses, or at once on release', async () => {
  const { window } = await bootApp();
  window.setup();
  const UI = window.GSRUI;
  window.AppState.analyzer = { peaks: [] };
  UI.updatePeaksTable();
  const rowCount = () =>
    window.document.querySelectorAll('#peaksTable tbody tr:not(.empty-row)')
      .length;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  // Drag steps: the table waits.
  window.AppState.analyzer = createSampleAnalyzer();
  UI.updatePeaksTableSoon(30);
  UI.updatePeaksTableSoon(30);
  assert.strictEqual(rowCount(), 0, 'not rebuilt during the drag');
  await pause(80);
  assert.strictEqual(rowCount(), 3, 'rebuilt once the drag pauses');

  // Release: flush rebuilds straight away and nothing is left waiting.
  window.AppState.analyzer = { ...createSampleAnalyzer(), peaks: [] };
  UI.updatePeaksTableSoon(30);
  UI.flushPeaksTable();
  assert.strictEqual(rowCount(), 0, 'flushed at once');
  // Peaks change with no update asked for: a leftover timer would show them.
  window.AppState.analyzer = createSampleAnalyzer();
  await pause(80);
  assert.strictEqual(rowCount(), 0, 'nothing left waiting after the flush');

  // Nothing waiting: flush does nothing.
  UI.flushPeaksTable();
  assert.strictEqual(rowCount(), 0);
});
