/**
 * The live view's controls: the phone's round button and its menu, the skin
 * line chosen, and the keyboard.
 *
 * Run: node --test tests/live/test_live_controls.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootLive } = require('../support/boot_live.js');
const { run } = require('../support/live_helpers.js');

// The mobile floating action button (#liveFab) — CSS (not exercised by
// these DOM-only jsdom tests) is what actually hides it on desktop; what IS
// testable here is that its menu content is always a function of
// `mapVisible`, and that its chips drive the exact same setLiveGraphMetric()/
// setMapVisible() the desktop header controls do.

test('the FAB menu offers ordered chips: Graph, toggles, metrics, and Full Screen while map is showing', async () => {
  const { window } = await bootLive({ compact: true }); // map shown by default
  const menu = window.document.getElementById('liveFabMenu');
  const chips = [...menu.querySelectorAll('button')];
  assert.deepStrictEqual(
    chips.map((b) => b.dataset.metric || b.dataset.action || b.dataset.toggle),
    [
      'graph',
      'showPeaks',
      'showHotspots',
      'signal',
      'tonic',
      'phasic',
      'enter-fullscreen',
    ],
  );
  assert.ok(
    chips[1].classList.contains('active'),
    'Peaks is active by default',
  );
  assert.ok(
    chips[2].classList.contains('active'),
    'Hotspots is active by default',
  );
  assert.ok(
    chips[3].classList.contains('active'),
    '"signal" is the default active metric',
  );
  assert.ok(!chips[4].classList.contains('active'));
  assert.ok(!chips[5].classList.contains('active'));
});

test('the FAB menu offers Map chip instead of Graph once the graph is fullscreen (map hidden)', async () => {
  const { window } = await bootLive(); // desktop default: graph-first, map hidden
  const menu = window.document.getElementById('liveFabMenu');
  const chips = [...menu.querySelectorAll('button')];
  assert.deepStrictEqual(
    chips.map((b) => b.dataset.metric || b.dataset.action || b.dataset.toggle),
    [
      'map',
      'showPeaks',
      'showHotspots',
      'signal',
      'tonic',
      'phasic',
      'enter-fullscreen',
    ],
  );
});

test('tapping a FAB metric chip sets the shared metric (same as the #liveGraphView dropdown) and closes the menu', async () => {
  const { window, context } = await bootLive({ compact: true });
  const toggle = window.document.getElementById('liveFabToggle');
  const menu = window.document.getElementById('liveFabMenu');
  toggle.click();
  assert.ok(menu.classList.contains('open'));

  menu.querySelector('[data-metric="phasic"]').click();

  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'phasic');
  assert.strictEqual(
    window.document.getElementById('liveGraphView').value,
    'phasic',
  );
  assert.ok(!menu.classList.contains('open'), 'menu closes after a chip tap');
  // Re-rendered menu still reflects the map-mode chip set, now highlighting phasic.
  assert.ok(
    menu.querySelector('[data-metric="phasic"]').classList.contains('active'),
  );
});

test("tapping the FAB's Graph chip switches to the fullscreen graph (mapVisible false); tapping Map from there switches back", async () => {
  const { window } = await bootLive({ compact: true }); // starts map-visible
  const app = window.document.getElementById('app');
  const menu = window.document.getElementById('liveFabMenu');

  menu.querySelector('[data-action="graph"]').click();
  assert.ok(
    app.classList.contains('no-map'),
    "Graph chip behaves exactly like today's .no-map fullscreen graph",
  );
  assert.deepStrictEqual(
    [...menu.querySelectorAll('button')].map(
      (b) => b.dataset.metric || b.dataset.action || b.dataset.toggle,
    ),
    [
      'map',
      'showPeaks',
      'showHotspots',
      'signal',
      'tonic',
      'phasic',
      'enter-fullscreen',
    ],
  );

  menu.querySelector('[data-action="map"]').click();
  assert.ok(!app.classList.contains('no-map'));
  assert.deepStrictEqual(
    [...menu.querySelectorAll('button')].map(
      (b) => b.dataset.metric || b.dataset.action || b.dataset.toggle,
    ),
    [
      'graph',
      'showPeaks',
      'showHotspots',
      'signal',
      'tonic',
      'phasic',
      'enter-fullscreen',
    ],
    'back to Graph + 2 toggles + 3 metrics + Full Screen',
  );
});

test('tapping a FAB toggle chip flips the GSR layer on/off and syncs the header toggle', async () => {
  const { window, context } = await bootLive({ compact: true });
  const toggle = window.document.getElementById('liveFabToggle');
  const menu = window.document.getElementById('liveFabMenu');
  toggle.click();

  assert.strictEqual(run(context, 'liveGsrView.showPeaks'), true);
  const peaksChip = menu.querySelector('[data-toggle="showPeaks"]');
  assert.ok(peaksChip.classList.contains('active'));

  peaksChip.click();
  assert.strictEqual(
    run(context, 'liveGsrView.showPeaks'),
    false,
    'showPeaks toggled off',
  );
  const updatedPeaksChip = menu.querySelector('[data-toggle="showPeaks"]');
  assert.ok(
    !updatedPeaksChip.classList.contains('active'),
    'chip lost active class',
  );

  // Desktop header button syncs
  const headerPeaksBtn = window.document.getElementById('liveBtnTogglePeaks');
  assert.ok(
    !headerPeaksBtn.classList.contains('active'),
    'header button in sync',
  );
});

test('tapping anywhere outside the FAB closes an open menu', async () => {
  const { window } = await bootLive({ compact: true });
  const toggle = window.document.getElementById('liveFabToggle');
  const menu = window.document.getElementById('liveFabMenu');
  toggle.click();
  assert.ok(menu.classList.contains('open'));

  window.document
    .getElementById('liveMap')
    .dispatchEvent(new window.Event('click', { bubbles: true }));

  assert.ok(!menu.classList.contains('open'));
});

// Map-track colouring follows the shared Signal/Tonic/Phasic metric
// (setLiveGraphMetric()) instead of always settling on phasic — switching
// metric mid-session immediately recolours the WHOLE track via
// recolorAllTrackSegments(), not just segments drawn after the switch.

test("setLiveGraphMetric: switching to phasic immediately recolours every already-drawn segment from its packet's .phasic value", async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');
  // Packets already carry a .phasic value, standing in for what
  // feedLiveAnalyzer() would normally have mirrored onto them by now.
  run(
    context,
    `
    updateLiveMap({ valid: true, lat: 51.0, lon: 0.0, gsrRaw: 1000, phasic: 0.1, hdop: 1.0, fixType: 3, sats: 8, gap: false });
    updateLiveMap({ valid: true, lat: 51.1, lon: 0.1, gsrRaw: 1200, phasic: 0.1, hdop: 1.0, fixType: 3, sats: 8, gap: false });
    updateLiveMap({ valid: true, lat: 51.2, lon: 0.2, gsrRaw: 1400, phasic: 0.5, hdop: 1.0, fixType: 3, sats: 8, gap: false });
  `,
  );
  assert.strictEqual(
    run(context, 'allTrackSegments.length'),
    2,
    'first fix anchors the view, the next two each draw a segment',
  );

  run(context, "setLiveGraphMetric('phasic')");

  const colors = JSON.parse(
    run(
      context,
      'JSON.stringify(allTrackSegments.map(s => s.line._style.color))',
    ),
  );
  // getColorForValue against the session's phasic range [0, 0.5]: the first
  // segment's packet is 0.1 -> ratio 0.2 -> hue 96; the second is 0.5 ->
  // ratio 1.0 -> hue 0 (matches the hue formula the existing
  // flushSettledSegments test below already pins for this codebase).
  assert.strictEqual(colors[0], 'hsl(96, 90%, 50%)');
  assert.strictEqual(colors[1], 'hsl(0, 90%, 50%)');
});

test("setLiveGraphMetric: switching to tonic immediately recolours every already-drawn segment from its packet's .tonic value", async () => {
  const { context } = await bootLive();
  run(context, 'showMap()');
  run(
    context,
    `
    updateLiveMap({ valid: true, lat: 51.0, lon: 0.0, gsrRaw: 1000, tonic: 1.0, hdop: 1.0, fixType: 3, sats: 8, gap: false });
    updateLiveMap({ valid: true, lat: 51.1, lon: 0.1, gsrRaw: 1200, tonic: 1.0, hdop: 1.0, fixType: 3, sats: 8, gap: false });
    updateLiveMap({ valid: true, lat: 51.2, lon: 0.2, gsrRaw: 1400, tonic: 2.0, hdop: 1.0, fixType: 3, sats: 8, gap: false });
  `,
  );
  assert.strictEqual(run(context, 'allTrackSegments.length'), 2);

  run(context, "setLiveGraphMetric('tonic')");

  const colors = JSON.parse(
    run(
      context,
      'JSON.stringify(allTrackSegments.map(s => s.line._style.color))',
    ),
  );
  assert.strictEqual(colors[0], 'hsl(120, 90%, 50%)');
  assert.strictEqual(colors[1], 'hsl(0, 90%, 50%)');
});

test('setLiveGraphMetric: a repeated/unknown metric is a no-op (no redundant recolour pass, no throw)', async () => {
  const { context } = await bootLive();
  run(context, "setLiveGraphMetric('signal')"); // already the default
  assert.doesNotThrow(() =>
    run(context, "setLiveGraphMetric('not-a-real-metric')"),
  );
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'signal');
});

test('the #liveGraphView dropdown change event drives the exact same setLiveGraphMetric() the FAB chips call', async () => {
  const { window, context } = await bootLive();
  const sel = window.document.getElementById('liveGraphView');
  sel.value = 'tonic';
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'tonic');
});

test('keyboard: "m" toggles the map exactly like the Show/Hide Map button', async () => {
  const { window, context } = await bootLive();
  const fire = (key, target) =>
    (target || window).dispatchEvent(
      new window.KeyboardEvent('keydown', { key, bubbles: true }),
    );

  assert.ok(window.document.getElementById('app').classList.contains('no-map'));

  fire('m');
  assert.ok(
    !window.document.getElementById('app').classList.contains('no-map'),
    'm shows the map',
  );
  assert.strictEqual(run(context, 'mapVisible'), true);
  assert.strictEqual(
    window.document.getElementById('toggleMapBtn').textContent,
    'Hide Map',
  );

  fire('M'); // capital works too
  assert.ok(
    window.document.getElementById('app').classList.contains('no-map'),
    'M hides it again',
  );
  assert.strictEqual(run(context, 'mapVisible'), false);
});

test('keyboard: "p" toggles the Phasic overlay layer via its button', async () => {
  const { window, context } = await bootLive();
  const fire = (key) =>
    window.dispatchEvent(
      new window.KeyboardEvent('keydown', { key, bubbles: true }),
    );

  assert.strictEqual(
    run(context, 'liveGsrView.showPhasic'),
    true,
    'desktop default: phasic under the signal',
  );
  fire('p');
  assert.strictEqual(run(context, 'liveGsrView.showPhasic'), false);
  assert.ok(
    !window.document
      .getElementById('liveBtnTogglePhasic')
      .classList.contains('active'),
  );
  fire('P'); // capital works too
  assert.strictEqual(run(context, 'liveGsrView.showPhasic'), true);
});

test('keyboard: shortcuts are suppressed while the user is typing in an input element', async () => {
  const { window, context } = await bootLive();
  const input = window.document.createElement('input');
  window.document.body.appendChild(input);

  input.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'p', bubbles: true }),
  );
  input.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'm', bubbles: true }),
  );

  assert.strictEqual(
    run(context, 'liveGsrView.showPhasic'),
    true,
    'typing "p" into an input does not toggle the Phasic layer',
  );
  assert.ok(
    window.document.getElementById('app').classList.contains('no-map'),
    'typing "m" into an input does not toggle the map',
  );
});

test('liveMetricGroup: segmented buttons switch metric and sync with liveGsrView and FAB', async () => {
  const { window, context } = await bootLive();
  const tonicBtn = window.document.getElementById('liveMetricTonic');
  const phasicBtn = window.document.getElementById('liveMetricPhasic');
  const signalBtn = window.document.getElementById('liveMetricSignal');

  tonicBtn.click();
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'tonic');
  assert.ok(tonicBtn.classList.contains('active'));
  assert.ok(!signalBtn.classList.contains('active'));

  phasicBtn.click();
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'phasic');
  assert.ok(phasicBtn.classList.contains('active'));
  assert.ok(!tonicBtn.classList.contains('active'));

  signalBtn.click();
  assert.strictEqual(run(context, 'liveGsrView.graphView'), 'signal');
  assert.ok(signalBtn.classList.contains('active'));
});

// The live view has no self-fullscreen affordance: in-app GSRLayoutManager
// owns the F key / display mode for the whole app (pinned in
// test_live_view_switch.js), and standalone live.html no longer ships a
// toolbar button or an F shortcut of its own.

test('the live view binds no fullscreen control — no #toggleFullscreenBtn, and F does nothing here', async () => {
  const { window } = await bootLive();
  assert.strictEqual(
    window.document.getElementById('toggleFullscreenBtn'),
    null,
    'no fullscreen button',
  );
  let reqs = 0;
  window.document.documentElement.requestFullscreen = () => {
    reqs++;
    return Promise.resolve();
  };
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f' }));
  assert.strictEqual(reqs, 0, 'F is not wired to fullscreen in the live view');
});

test('map buttons keep their keyboard shortcuts in the tooltip, not the label', async () => {
  const { window } = await bootLive();
  const { document } = window;
  for (const [id, label, key] of [
    ['cacheMapBtn', 'Cache Map', '(C)'],
    ['toggleMapBtn', 'Show Map', '(M)'],
  ]) {
    const btn = document.getElementById(id);
    assert.strictEqual(btn.textContent, label);
    assert.ok(btn.title.includes(key), `${id} tooltip names its shortcut`);
  }
});

test('orientation change resets window scroll position to (0, 0)', async () => {
  const { window } = await bootLive();
  let scrolledTo = null;
  window.scrollTo = (x, y) => {
    scrolledTo = [x, y];
  };

  window.dispatchEvent(new window.Event('orientationchange'));
  assert.deepStrictEqual(
    scrolledTo,
    [0, 0],
    'orientation change resets scroll drift to origin',
  );
});

test('Live keyboard shortcuts leave the browser its own (Ctrl/Cmd/Alt)', async () => {
  const { window, context } = await bootLive();
  const doc = window.document;
  const app = doc.getElementById('app');
  assert.ok(app.classList.contains('no-map'));

  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
    for (const key of ['m', 'p']) {
      window.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key,
          [mod]: true,
          bubbles: true,
        }),
      );
    }
    assert.ok(app.classList.contains('no-map'), `${mod}+M: the map stays`);
    assert.strictEqual(
      run(context, 'liveGsrView.showPhasic'),
      true,
      `${mod}+P: the phasic line stays`,
    );
  }
});
