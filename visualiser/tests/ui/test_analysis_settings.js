/**
 * The analysis settings on the real page: a slider at its "off" value looks
 * off, and the detector tick boxes always show the one in use.
 *
 * Run: node --test tests/ui/test_analysis_settings.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

test('a slider is dimmed at the value that turns it off, and only there', async () => {
  const { window, document } = await bootApp();
  window.setup();
  const dimmedAt = (id, value) => {
    const slider = document.getElementById(id);
    slider.value = String(value);
    window.GSREvents.updateFilterDim(slider);
    return slider.closest('.slider-group').classList.contains('filter-off');
  };
  assert.strictEqual(dimmedAt('lpfWindow', 0), true, 'no smoothing');
  assert.strictEqual(dimmedAt('lpfWindow', 0.5), false);
  // "From at least 1 walk" leaves nothing out, so 1 is off here, not 0.
  assert.strictEqual(dimmedAt('minPlaceWalks', 1), true);
  assert.strictEqual(dimmedAt('minPlaceWalks', 2), false);
});

test('Full-Scan is ticked exactly when no other detector is', async () => {
  const { window } = await bootApp();
  window.setup();
  const S = window.AppState.sliders;
  const others = [
    'usePeakProminence',
    'useDeconvolution',
    'useCvxEDA',
    'useSparsEDA',
  ].filter((key) => S[key]);
  assert.ok(others.length >= 3, `${others}`);
  const fullScanWith = (on) => {
    for (const key of others) S[key].checked = key === on;
    window.GSREvents.syncDetectorDependentControls();
    return S.useFullScanDetector.checked;
  };
  assert.strictEqual(fullScanWith(null), true);
  for (const key of others) assert.strictEqual(fullScanWith(key), false, key);
  assert.strictEqual(fullScanWith(null), true);
});
