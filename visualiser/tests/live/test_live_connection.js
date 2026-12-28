/**
 * Live view and the Bluetooth connection: the button and its states, a packet
 * all the way from the device to the page, losing the device and finding it
 * again, and leaving the view.
 *
 * Run: node --test tests/live/test_live_connection.js
 */

const assert = require('node:assert');
const test = require('node:test');
const { bootLive } = require('../support/boot_live.js');
const {
  buildPacket,
  makeFakeBle,
  recordCanvas,
  recordingTimers,
  run,
  runJSON,
  settle,
  stopLoopAfter,
} = require('../support/live_helpers.js');

test('connectBtn is disabled during connecting/reconnecting, and enabled on disconnected', async () => {
  const { window, context } = await bootLive();
  const connectBtn = window.document.getElementById('connectBtn');
  assert.strictEqual(connectBtn.disabled, false, 'enabled when disconnected');

  run(context, "LiveState.setStatus('connecting')");
  assert.strictEqual(connectBtn.disabled, true, 'disabled when connecting');

  run(context, "LiveState.setStatus('reconnecting')");
  assert.strictEqual(connectBtn.disabled, true, 'disabled when reconnecting');

  run(context, "LiveState.setStatus('disconnected')");
  assert.strictEqual(
    connectBtn.disabled,
    false,
    're-enabled when disconnected',
  );
});

// renderStatus() — single connection button handles connect, reconnect,
// and disconnect across connection states.

test('renderStatus: connection button shows "Connect" on a fresh load (no device yet), "Reconnect" once attempted', async () => {
  const { window, context } = await bootLive();
  run(context, "renderStatus('disconnected')");

  const btn = window.document.getElementById('connectionBtn');
  assert.strictEqual(
    btn.style.display,
    '',
    'connection button is visible when disconnected',
  );
  assert.strictEqual(
    btn.textContent,
    'Connect',
    'shows "Connect" before any device is connected',
  );

  // stand-in for "attemptConnect() has run at least once" — bleManager is
  // real module-scope state on the converted live_view.mjs; a bare
  // `bleManager = ...` assignment against the shared realm's global no
  // longer reaches it (an ES module's exported `let` binding can't be
  // written from outside), so go through the test hook GSRLiveView already
  // exposes for exactly this.
  run(context, 'GSRLiveView._setBleManagerForTest({ device: {} })');
  run(context, "renderStatus('disconnected')");

  assert.strictEqual(btn.style.display, '', 'still visible');
  assert.strictEqual(
    btn.textContent,
    'Reconnect',
    'shows "Reconnect" once a prior device is known',
  );
});

test('renderStatus: connection button shows "Disconnect" while connected and "Reconnecting…" while reconnecting', async () => {
  const { window, context } = await bootLive();
  const btn = window.document.getElementById('connectionBtn');

  run(context, "renderStatus('connected')");
  assert.strictEqual(btn.textContent, 'Disconnect');
  assert.strictEqual(btn.disabled, false);

  run(context, "renderStatus('reconnecting')");
  assert.strictEqual(btn.textContent, 'Reconnecting…');
  assert.strictEqual(btn.disabled, true);
});

test('connectionBtn click: disconnects while connected, and does reconnect or new connection as needed', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  const btn = window.document.getElementById('connectionBtn');

  // Connect first
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  assert.strictEqual(btn.textContent, 'Disconnect');

  // Click single button while connected -> disconnects
  btn.click();
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.strictEqual(btn.textContent, 'Reconnect');

  // Click single button while disconnected -> calls manualReconnect() and resumes
  btn.click();
  await settle(() => run(context, 'LiveState.status') === 'connected');
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
});

test('connectionBtn click: flips to "New Connection" when manual reconnect fails, and next click triggers fresh connect', async (t) => {
  const { window, context } = await bootLive();
  const bleA = makeFakeBle(context, { reconnectFailures: 99 });
  window.navigator.bluetooth = bleA.bluetooth;
  const btn = window.document.getElementById('connectionBtn');

  // Initial connect to device A
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(btn.textContent, 'Disconnect');

  // Disconnect device A
  btn.click();
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.strictEqual(btn.textContent, 'Reconnect');

  // Click "Reconnect" -> manual reconnect fails because device A fails
  btn.click();
  await settle(
    () =>
      run(context, 'LiveState.status') === 'disconnected' &&
      btn.textContent === 'New Connection',
  );

  assert.strictEqual(
    btn.textContent,
    'New Connection',
    'flips to New Connection on reconnect failure',
  );
  assert.match(
    window.document.getElementById('reconnectErr').textContent,
    /Reconnect failed/,
  );

  // Now a new working device B is available
  const bleB = makeFakeBle(context);
  window.navigator.bluetooth = bleB.bluetooth;

  // Next click triggers attemptConnect() for a new connection
  btn.click();
  await settle(() => run(context, 'LiveState.status') === 'connected');
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  assert.strictEqual(btn.textContent, 'Disconnect');
});

test('abandon(): immediately aborts in-flight _waitBeforeRetry backoff without waiting or calling _subscribe', async (t) => {
  const { window, context } = await bootLive();
  const bleA = makeFakeBle(context);
  window.navigator.bluetooth = bleA.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  // Device drops — _handleDisconnect starts waiting in _waitBeforeRetry(500)
  const loopPromise = run(context, 'bleManager._handleDisconnect()');
  await settle(() => run(context, 'LiveState.status') === 'reconnecting');
  assert.strictEqual(
    bleA.subscribeCallCount(),
    1,
    'only initial connect so far',
  );

  // Abandon mid-wait
  const startTime = Date.now();
  run(context, 'bleManager.abandon()');
  await loopPromise;
  const elapsed = Date.now() - startTime;

  assert.ok(
    elapsed < 200,
    `abandon resolved wait immediately (${elapsed}ms) rather than waiting out delay`,
  );
  assert.strictEqual(
    bleA.subscribeCallCount(),
    1,
    'abandoned manager did not start a fresh _subscribe attempt',
  );
});

// End-to-end BLE receive path: a Web Bluetooth notification -> the binary
// parser -> LiveState.addPacket -> footer stats + live map. The parser
// (test_live_binary_parser.js) and LiveState (above) are each covered in
// isolation; nothing else exercises the join — GSRLiveBluetoothManager
// ._subscribe() wiring the characteristic's 'characteristicvaluechanged'
// event through to a drawn map segment.

test('attemptConnect: a real BLE notification flows through the parser to LiveState, the footer, and the live map', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;

  run(context, 'showMap()'); // updateLiveMap() only draws once liveMap exists
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  assert.ok(
    window.document
      .getElementById('connectOverlay')
      .classList.contains('hidden'),
    'a successful connect hides the connect overlay',
  );
  assert.strictEqual(
    ble.notificationHandlerCount(),
    1,
    '_subscribe() should register exactly one characteristicvaluechanged listener',
  );

  // First fix: sets the map view and drops the position marker, no segment yet.
  ble.fireNotification(
    buildPacket({
      timestampMs: 300,
      lat: 51.5074,
      lon: -0.1278,
      gsrRaw: 1000,
      sats: 9,
      fixType: 3,
    }),
  );

  assert.strictEqual(run(context, 'LiveState.packets.length'), 1);
  assert.strictEqual(
    window.document.getElementById('statPackets').textContent,
    'Packets: 1',
  );
  assert.strictEqual(
    window.document.getElementById('statGps').textContent,
    'GPS: 3D (9 sat)',
  );
  assert.strictEqual(
    window.document.getElementById('exportBtn').disabled,
    false,
  );
  assert.strictEqual(
    run(context, 'liveMap.getZoom()'),
    18,
    'first fix zooms to LIVE_ZOOM',
  );
  assert.strictEqual(
    run(
      context,
      'liveMap._layers.filter(l => l.options && l.options.radius).length',
    ),
    1,
    'first fix creates the position marker',
  );

  // Second fix a cadence-step later, new position, no gap -> one track segment.
  ble.fireNotification(
    buildPacket({
      timestampMs: 600,
      lat: 51.5076,
      lon: -0.1276,
      gsrRaw: 1200,
      sats: 9,
      fixType: 3,
    }),
  );

  assert.strictEqual(run(context, 'LiveState.packets.length'), 2);
  assert.strictEqual(run(context, 'LiveState.gapCount'), 0);
  assert.strictEqual(
    run(context, 'liveMap._layers.filter(l => l.latlngs).length'),
    1,
    'the second consecutive fix draws exactly one polyline segment',
  );
  assert.strictEqual(
    run(context, 'liveMap._layers.find(l => l.latlngs).options.weight'),
    3,
    'desktop live follow-map polyline uses default weight 3',
  );

  run(context, "drawGraph(); LiveState.setStatus('disconnected')"); // render once, then stop the RAF loop
  // Readout is in µS (raw nS ÷ 1000), matching the single-track view.
  assert.match(
    window.document.getElementById('graphValue').textContent,
    /-?\d+\.\d{2} μS$/,
  );
});

test('attemptConnect: a service-UUID mismatch fails the connect and surfaces the discovered UUIDs, without marking the session connected', async () => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { missingService: true });
  window.navigator.bluetooth = ble.bluetooth;

  await run(context, 'attemptConnect()');

  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.ok(
    !window.document
      .getElementById('connectOverlay')
      .classList.contains('hidden'),
    'a failed connect leaves the connect overlay up',
  );
  assert.strictEqual(
    ble.notificationHandlerCount(),
    0,
    'no characteristic was ever subscribed',
  );
  // _logDiscoveredServices() routes the discovery hint through onStatusText,
  // which attemptConnect() mirrors into reconnectErr (connectErr is then
  // overwritten by the thrown error's own message in the catch).
  assert.match(
    window.document.getElementById('reconnectErr').textContent,
    /Service UUID mismatch/,
  );
});

test('_handleDisconnect: retries then recovers — status ends "connected", loop stops early on the first successful re-subscribe', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { reconnectFailures: 2 }); // 2 fail, 3rd succeeds
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();

  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  assert.strictEqual(
    run(context, 'bleManager._reconnecting'),
    false,
    'the guard flag must be cleared on success',
  );
  // 1 initial connect + 3 reconnect attempts (fail, fail, succeed).
  assert.strictEqual(ble.subscribeCallCount(), 4);
  // Backoff waited before attempts 1..3 only — no wait after the success.
  // Each _subscribe() also arms (and, since the fake connect() resolves
  // immediately, promptly clears) a BLE_SUBSCRIBE_TIMEOUT_MS watchdog timer —
  // filter those out to isolate the backoff schedule itself.
  const gattTimeout = run(context, 'BLE_SUBSCRIBE_TIMEOUT_MS');
  assert.deepStrictEqual(
    timers.delays.filter((d) => d !== gattTimeout),
    [500, 1000, 2000],
  );
});

test('_handleDisconnect: gives up after exactly 6 attempts, drops to "disconnected", and surfaces the last error via onStatusText', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { reconnectFailures: 99 }); // every reconnect fails
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  run(
    context,
    'globalThis.__statusSeen = []; LiveState.on("status", (s) => globalThis.__statusSeen.push(s))',
  );

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();

  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.strictEqual(run(context, 'bleManager._reconnecting'), false);
  assert.strictEqual(
    ble.subscribeCallCount(),
    1 + 6,
    'exactly 6 reconnect attempts, then it stops',
  );
  // The cap: 500, 1000, 2000, 4000, then clamped at 8000 — filtering out the
  // per-attempt BLE_SUBSCRIBE_TIMEOUT_MS watchdog timers (see the test above).
  const gattTimeout = run(context, 'BLE_SUBSCRIBE_TIMEOUT_MS');
  assert.deepStrictEqual(
    timers.delays.filter((d) => d !== gattTimeout),
    [500, 1000, 2000, 4000, 8000, 8000],
  );

  const seen = runJSON(context, 'globalThis.__statusSeen');
  assert.deepStrictEqual(
    seen,
    ['reconnecting', 'disconnected'],
    'one reconnecting, then one disconnected — no flicker',
  );
  assert.match(
    window.document.getElementById('reconnectErr').textContent,
    /Auto-reconnect failed: reconnect attempt 6 failed/,
  );
});

// Reconnect resilience — three feature-detected layers added on top of the
// bounded backoff above: an early wake on 'advertisementreceived' during
// each backoff wait, a passive post-exhaustion watch that auto-recovers
// without the user clicking Reconnect, and (further below, alongside the
// "New Connection" tests) a silent same-device resume via getDevices() that
// skips the requestDevice() chooser. Each degrades to today's plain-timer
// behaviour where the underlying API is unsupported — see the last test in
// this block.

test('_waitBeforeRetry: wakes early on advertisementreceived instead of waiting out the full delay', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const start = Date.now();
  // A delay long enough that "it returned quickly" is unambiguous — this
  // test uses the real clock (not recordingTimers) specifically so an early
  // wake and "the timer just fired" are distinguishable.
  const waitPromise = run(context, 'bleManager._waitBeforeRetry(5000)');
  await new Promise((r) => setImmediate(r)); // let the listener attach
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    1,
    'a listener was armed for this wait',
  );
  assert.strictEqual(ble.watchAdvertisementsCallCount(), 1);

  ble.fireAdvertisement();
  await waitPromise;
  const elapsed = Date.now() - start;

  assert.ok(
    elapsed < 1000,
    `expected an early wake well under the 5000ms delay, took ${elapsed}ms`,
  );
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    0,
    'the listener is cleaned up once the wait resolves',
  );
});

test('background watch: after auto-reconnect exhausts, the device reappearing later triggers an automatic reconnect with no user action', async (t) => {
  const { window, context } = await bootLive();
  // Exactly enough failures to exhaust the bounded loop (subscribeCalls
  // 2..7, matching its 6 attempts) — the 8th call, made by the background
  // watch's own reconnect attempt, then succeeds.
  const ble = makeFakeBle(context, { reconnectFailures: 6 });
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    1,
    'a passive background watch is armed after giving up',
  );

  run(
    context,
    'globalThis.__statusSeen = []; LiveState.on("status", (s) => globalThis.__statusSeen.push(s))',
  );
  ble.fireAdvertisement();
  await settle(() => run(context, 'LiveState.status') === 'connected');

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'the device reappearing reconnected automatically',
  );
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    0,
    'the watch is retired on success',
  );
  assert.deepStrictEqual(runJSON(context, 'globalThis.__statusSeen'), [
    'reconnecting',
    'connected',
  ]);
});

test('background watch: re-arms itself if the triggered reconnect attempt fails, instead of giving up for good', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { reconnectFailures: 99 }); // every attempt fails, including the background one
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();
  assert.strictEqual(ble.advertisementHandlerCount(), 1);

  ble.fireAdvertisement();
  await settle(
    () => ble.subscribeCallCount() > 7 && ble.advertisementHandlerCount() === 1,
  );

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'disconnected',
    'the background attempt itself failed, as arranged',
  );
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    1,
    'the watch was re-armed rather than abandoned after one failed attempt',
  );
});

test('background watch: a subsequent intentional disconnect (deactivate) stops it — the user leaving the view must not still auto-reconnect', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { reconnectFailures: 99 });
  window.navigator.bluetooth = ble.bluetooth;
  run(context, 'showMap()');
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();
  assert.strictEqual(ble.advertisementHandlerCount(), 1);

  run(context, 'GSRLiveView.deactivate()');
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    0,
    'deactivate() tears down the passive watch too',
  );

  ble.fireAdvertisement(); // must be a no-op now — nothing is listening
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'disconnected',
    'no auto-reconnect after the user left the view',
  );
});

test('reconnect resilience degrades gracefully when watchAdvertisements is unsupported (e.g. iOS/Bluefy) — same bounded backoff as before, no background watch', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, {
    reconnectFailures: 99,
    watchAdvertisements: 'no',
  });
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();

  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  const gattTimeout = run(context, 'BLE_SUBSCRIBE_TIMEOUT_MS');
  assert.deepStrictEqual(
    timers.delays.filter((d) => d !== gattTimeout),
    [500, 1000, 2000, 4000, 8000, 8000],
    'identical plain backoff schedule to a platform with watchAdvertisements — this layer is pure addition, not a behaviour change',
  );
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    0,
    'no background watch armed without watchAdvertisements support',
  );
});

test('_handleDisconnect: a second gattserverdisconnected while a reconnect loop is already running is a no-op (the _reconnecting guard)', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(ble.subscribeCallCount(), 1);

  const timers = recordingTimers(window);
  const releaseSubscribe = ble.blockNextSubscribe(); // hold the first reconnect mid-attempt

  const firstLoop = run(context, 'bleManager._handleDisconnect()'); // don't await yet
  await settle(() => ble.subscribeCallCount() === 2); // wait until it's blocked in getCharacteristic()

  assert.strictEqual(run(context, 'bleManager._reconnecting'), true);
  assert.strictEqual(run(context, 'LiveState.status'), 'reconnecting');
  assert.strictEqual(
    ble.subscribeCallCount(),
    2,
    'the first reconnect attempt is in flight',
  );

  // Re-entrant call — must bail immediately on the guard, starting nothing.
  await run(context, 'bleManager._handleDisconnect()');
  assert.strictEqual(
    ble.subscribeCallCount(),
    2,
    'the second call started no new attempt',
  );

  releaseSubscribe();
  await firstLoop;
  timers.restore();

  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  assert.strictEqual(run(context, 'bleManager._reconnecting'), false);
});

// Regression test: _subscribe() used to add a fresh
// 'characteristicvaluechanged' closure on every call — and it's called again
// on each auto-reconnect (live.html:340) / manualReconnect (live.html:359),
// with no removeEventListener. Chrome's Web Bluetooth returns the SAME
// characteristic object across a disconnect/reconnect on the same
// BluetoothDevice, so the stale listener stayed live: after one auto-
// reconnect every notification was parsed twice (three times after two, …).
// Duplicated packets carry an identical device-uptime timestamp, so
// addPacket() also flagged each as a gap (timestamp <= prev), inflating
// gapCount and drawing spurious breaks. Fixed by binding the handler once in
// the constructor and remove-then-add'ing it in _subscribe().
test('_handleDisconnect: after a successful auto-reconnect, one BLE notification yields exactly one packet', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { reconnectFailures: 1 });
  window.navigator.bluetooth = ble.bluetooth;
  run(context, 'showMap()');
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  assert.strictEqual(
    ble.notificationHandlerCount(),
    1,
    'the reconnect re-subscribes with exactly one listener, not a stack of them',
  );

  ble.fireNotification(
    buildPacket({ timestampMs: 900, gsrRaw: 1111, sats: 8, fixType: 3 }),
  );

  assert.strictEqual(
    run(context, 'LiveState.packets.length'),
    1,
    'a re-subscribe must not leave a stale listener that double-parses every notification',
  );
  assert.strictEqual(
    run(context, 'LiveState.gapCount'),
    0,
    'the duplicate is not a real gap',
  );
});

// Regression tests for the reported "reconnect just hangs" bug:
// BluetoothRemoteGATTServer.connect() / getPrimaryService() /
// getCharacteristic() / startNotifications() have no built-in timeout and
// have been observed on real devices to never settle when the peripheral
// isn't actually reachable or its GATT cache is stale (e.g. right after the
// Flipper's BLE co-processor restart). Without a cap, one hung step blocked
// the whole retry loop forever instead of surfacing "disconnected" + a
// working New Connection. Two variants below: the hang can happen at the
// initial connect, or later during service/characteristic discovery — both
// must be bounded, since _subscribe() now wraps the whole pipeline in one
// timeout rather than just the connect step.
test('_subscribe: a hung gatt.connect() times out instead of blocking the caller forever, and cancels the pending native connect', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(ble.gattDisconnectCallCount(), 0);

  // Simulate the real-world hang: gatt.connect() never resolves or rejects.
  run(context, 'bleManager.device.gatt.connect = () => new Promise(() => {})');

  const timers = recordingTimers(window);
  let threw = false;
  try {
    await run(context, 'bleManager._subscribe()');
  } catch (_e) {
    threw = true;
  }
  timers.restore();

  assert.strictEqual(
    threw,
    true,
    'a hung connect() must eventually reject rather than hang the caller forever',
  );
  const timeoutMs = run(context, 'BLE_SUBSCRIBE_TIMEOUT_MS');
  assert.deepStrictEqual(
    timers.delays,
    [timeoutMs],
    'bounded by exactly one BLE_SUBSCRIBE_TIMEOUT_MS watchdog',
  );
  assert.strictEqual(
    ble.gattDisconnectCallCount(),
    1,
    'the pending native connect was cancelled so the adapter/peripheral is freed for the next attempt',
  );
});

test('_subscribe: a hung getPrimaryService() (connect succeeds, discovery never settles) is bounded too, not just the initial connect', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(ble.gattDisconnectCallCount(), 0);

  // gatt.connect() itself resolves fine; it's service discovery on the
  // resulting server that never settles — a distinct real-world hang point
  // from the connect-itself-hangs case above.
  run(
    context,
    `
    bleManager.device.gatt.connect = async () => ({
      getPrimaryService: () => new Promise(() => {}),
      getPrimaryServices: () => new Promise(() => {}),
    });
  `,
  );

  const timers = recordingTimers(window);
  let threw = false;
  try {
    await run(context, 'bleManager._subscribe()');
  } catch (_e) {
    threw = true;
  }
  timers.restore();

  assert.strictEqual(
    threw,
    true,
    'a hung getPrimaryService() must eventually reject rather than hang the caller forever',
  );
  const timeoutMs = run(context, 'BLE_SUBSCRIBE_TIMEOUT_MS');
  assert.deepStrictEqual(timers.delays, [timeoutMs]);
  assert.strictEqual(
    ble.gattDisconnectCallCount(),
    1,
    'the GATT link was torn down to cancel the stuck discovery call',
  );
});

// The other half of the same bug: a stuck connect attempt left the radio
// wedged even when the user backed out via "New Connection" or navigating
// away, because disconnect() only cancelled the link when gatt.connected was
// already true — a connect() still in flight hasn't set that flag yet.
test('disconnect: cancels the GATT link even while "connected" is still false (a pending connect attempt)', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(ble.gattDisconnectCallCount(), 0);

  run(context, 'bleManager.device.gatt.connected = false'); // pending connect, not yet established

  run(context, 'bleManager.disconnect()');

  assert.strictEqual(
    ble.gattDisconnectCallCount(),
    1,
    'disconnect() must not skip cancelling just because "connected" is still false',
  );
});

// SCENARIO — "New Connection" clicked while the PREVIOUS manager's own
// auto-reconnect loop is still in flight (mid-backoff wait, or blocked
// inside its own _subscribe() timeout race). LiveState.setStatus() is a
// module-level singleton shared by every manager instance, so without
// abandon() marking the old
// one superseded, its loop finishing later — success or exhaustion alike —
// would silently overwrite whatever the brand new connection already set:
// the UI would flip back to "Disconnected" (or, in the success race, briefly
// paper over an actually-failed new connection with a stale "Live") even
// though the new link the user is actually looking at is fine. Confirmed
// this was a real, reproducible bug before abandon() existed — this test
// pins the fixed behavior.
test('attemptConnect ("New Connection"): a stale reconnect loop from a superseded manager must not clobber the new connection\'s status', async (t) => {
  const { window, context } = await bootLive();
  const bleA = makeFakeBle(context, { reconnectFailures: 99 }); // A never recovers on its own
  window.navigator.bluetooth = bleA.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');
  run(context, 'globalThis.__managerA = bleManager');

  const timers = recordingTimers(window);
  // A real link drop on device A — starts A's bounded auto-reconnect loop.
  // Deliberately not awaited: this is exactly how the real
  // 'gattserverdisconnected' listener fires it (fire-and-forget).
  run(context, 'globalThis.__loopA = bleManager._handleDisconnect()');
  await settle(() => run(context, 'LiveState.status') === 'reconnecting');

  // The user gives up on the lightweight Reconnect and does "New Connection"
  // to a working device while A's loop is still mid-backoff in the background.
  const bleB = makeFakeBle(context);
  window.navigator.bluetooth = bleB.bluetooth;
  await run(context, 'attemptConnect()');
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'the fresh connection is live',
  );
  assert.strictEqual(
    run(context, 'globalThis.__managerA._abandoned'),
    true,
    'the old manager was marked superseded',
  );
  assert.strictEqual(
    run(context, 'bleManager === globalThis.__managerA'),
    false,
    'a new manager instance took over',
  );

  // Let A's orphaned loop run to exhaustion.
  await run(context, 'globalThis.__loopA');
  timers.restore();

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    "the superseded manager's own eventual give-up must not overwrite the live status of the new connection",
  );
});

// Same hazard, the other direction: A's already-in-flight _subscribe() call
// (started before abandon() ran) happens to succeed AFTER B has taken over
// and B has itself already failed — A reporting "connected" must not paper
// over B's real "disconnected" state. The loop-top _abandoned check (added
// alongside abandon()) stops A from STARTING further attempts once
// superseded, but this covers the narrower case of an attempt already
// committed to when abandonment happens mid-flight.
test('attemptConnect ("New Connection"): a superseded manager\'s already-in-flight reconnect succeeding must not resurrect its status either', async (t) => {
  const { window, context } = await bootLive();
  const bleA = makeFakeBle(context); // A's reconnect attempt will succeed once unblocked
  window.navigator.bluetooth = bleA.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  run(context, 'globalThis.__managerA = bleManager');

  const timers = recordingTimers(window);
  const releaseA = bleA.blockNextSubscribe(); // hold A's reconnect mid-attempt, already committed to it
  run(context, 'globalThis.__loopA = bleManager._handleDisconnect()');
  await settle(() => bleA.subscribeCallCount() === 2);

  // "New Connection" supersedes A while its attempt is blocked, then B itself fails.
  const bleB = makeFakeBle(context, { failRequestDevice: true });
  window.navigator.bluetooth = bleB.bluetooth;
  await run(context, 'attemptConnect()');
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'disconnected',
    'B failed to connect at all',
  );

  // Now let A's already-in-flight attempt through — it succeeds, on a
  // manager nobody is looking at anymore.
  releaseA();
  await run(context, 'globalThis.__loopA');
  timers.restore();

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'disconnected',
    'A\'s late success must not resurrect a "connected" status over B\'s real failure',
  );
});

// tryResumeDevice() — the third resilience layer: "New Connection" tries a
// silent same-device resume via navigator.bluetooth.getDevices() before
// falling back to the requestDevice() chooser. This is the direct fix for
// "I click New Connection and don't even see the device in the list" —
// when the platform still remembers the permission grant, there's no list
// to fail to show it in.
test('tryResumeDevice: "New Connection" silently reacquires the same previously-permitted device, skipping the chooser', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context); // getDevices() defaults to resolving [device] — "platform remembers it"
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');

  let requestDeviceCalls = 0;
  const realRequestDevice = ble.bluetooth.requestDevice.bind(ble.bluetooth);
  ble.bluetooth.requestDevice = async (...args) => {
    requestDeviceCalls++;
    return realRequestDevice(...args);
  };

  // The user clicks "New Connection" -> Connect again.
  await run(context, 'attemptConnect()');

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'reconnected via tryResumeDevice()',
  );
  assert.strictEqual(
    requestDeviceCalls,
    0,
    'the chooser (requestDevice()) was never invoked',
  );
  assert.strictEqual(
    ble.subscribeCallCount(),
    2,
    'one fresh _subscribe() for the resumed device, not a whole new pairing flow',
  );
});

test('tryResumeDevice: falls back to the normal requestDevice() chooser when getDevices() has no match', async (t) => {
  const { window, context } = await bootLive();
  const bleA = makeFakeBle(context);
  window.navigator.bluetooth = bleA.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  // "New Connection" to a DIFFERENT fake stack — its getDevices() has no
  // knowledge of A's device (different fake, different id).
  const bleB = makeFakeBle(context);
  window.navigator.bluetooth = bleB.bluetooth;
  await run(context, 'attemptConnect()');

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'fell through to the chooser and connected to B',
  );
  assert.strictEqual(
    bleB.subscribeCallCount(),
    1,
    'a full fresh connect() (chooser) ran, not a resume',
  );
});

// SCENARIO — unlike the abandon() races above (a superseded manager racing a
// BRAND NEW one), tryResumeDevice() and connect()'s fallback run on the SAME
// manager instance: connect() only replaces bleManager itself, not the
// resume attempt already running inside it. If tryResumeDevice()'s own outer
// 3500ms timeout loses the race to its inner _subscribe() call's 15s one,
// that _subscribe() call keeps running in the background — against the same
// `this.device` the fallback connect() is about to reuse (getDevices()/a
// re-picked chooser selection commonly hand back the identical
// BluetoothDevice for the same physical peripheral). When its own timeout
// eventually fires, its catch used to unconditionally read `this.device` and
// call `.gatt.disconnect()` on it — silently killing the newer, already-
// working connection nobody asked to close, and marking the fallout
// "intentional" (suppressing the auto-reconnect a real drop should get).
test('tryResumeDevice: an orphaned resume attempt that later times out must not disconnect a newer successful connection on the same instance', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context); // getDevices() resolves [device] by default — a remembered device
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()'); // initial pairing — no previousDevice, no tryResumeDevice() involved
  stopLoopAfter(t, context);
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');

  const timers = recordingTimers(window);

  // Capture the FIRST _subscribe() call's promise across the class (not the
  // current bleManager var — "New Connection" replaces it with a fresh
  // instance before tryResumeDevice() even runs) so the test can await the
  // orphaned attempt's own eventual settlement directly, rather than guess
  // how many ticks its background timer needs.
  run(
    context,
    `
    globalThis.__origSubscribe = GSRLiveBluetoothManager.prototype._subscribe;
    globalThis.__subscribeCalls = 0;
    GSRLiveBluetoothManager.prototype._subscribe = function () {
      globalThis.__subscribeCalls++;
      const p = globalThis.__origSubscribe.call(this);
      if (globalThis.__subscribeCalls === 1) globalThis.__orphanSubscribe = p.catch(() => {});
      return p;
    };
  `,
  );
  // Blocks the NEXT getCharacteristic() call indefinitely — the "New
  // Connection" click's tryResumeDevice() attempt below, which never gets
  // released, so only its own 15s internal timeout (accelerated by
  // recordingTimers) settles it.
  ble.blockNextSubscribe();

  // "New Connection", same remembered device: tryResumeDevice()'s 3500ms
  // outer timeout loses the race to the blocked inner call and returns
  // false, so connect() falls through to a fresh requestDevice() +
  // _subscribe() — which succeeds immediately (the gate only holds the
  // FIRST getCharacteristic() call).
  await run(context, 'attemptConnect()');
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'the fresh fallback connection is live',
  );
  const disconnectsBeforeOrphanSettles = ble.gattDisconnectCallCount();

  // Let the orphaned resume attempt's own 15s timeout fire.
  await run(context, 'globalThis.__orphanSubscribe');
  run(
    context,
    'GSRLiveBluetoothManager.prototype._subscribe = globalThis.__origSubscribe',
  );

  assert.strictEqual(
    ble.gattDisconnectCallCount(),
    disconnectsBeforeOrphanSettles,
    'the orphaned resume attempt must not tear down the newer, live connection when it finally times out',
  );
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'status must still reflect the real, live connection',
  );

  // And the manager must still be armed for a genuine future disconnect — the
  // orphaned attempt must not have left _intentionalClose stuck true, which
  // would silently swallow this real drop instead of auto-reconnecting.
  // Called directly (rather than via ble.fireDisconnect()) so the full retry
  // loop is awaited to completion here, under the still-accelerated timers,
  // instead of left running detached against real backoff delays.
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'a real subsequent drop must still auto-recover, not be swallowed as "intentional"',
  );
});

test('tryResumeDevice: falls back cleanly when navigator.bluetooth.getDevices is unsupported', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { getDevices: 'no' });
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(run(context, 'LiveState.status'), 'connected');

  await run(context, 'attemptConnect()'); // "New Connection" again, same unsupported-getDevices stack

  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'still reconnects via the normal chooser flow',
  );
  assert.strictEqual(
    ble.subscribeCallCount(),
    2,
    'a second full connect() ran (no silent resume attempted)',
  );
});

// Wire-up characterisation (renderStatus / the animation loop / keyboard
// shortcuts / setMapVisible / the geolocation "My Location" button).
//
// These sit at live.html's DOM-binding layer — top-level getElementById
// bindings, window-level keydown/resize/visibilitychange listeners, and the
// requestAnimationFrame loop. That layer is exactly what the planned
// integration into index.html has to restructure (globals -> a
// container-scoped view controller), so pin its observable behaviour now:
// same status labels, same loop start/stop gating, same key handling, same
// map-visibility bookkeeping.

test('renderStatus: maps each connection status to its badge label and modifier class', async () => {
  const { window, context } = await bootLive();
  const badge = window.document.getElementById('statusBadge');

  run(context, "renderStatus('connecting')");
  assert.strictEqual(badge.textContent, 'Connecting…');
  assert.strictEqual(badge.className, 'badge');

  run(context, "renderStatus('connected')");
  assert.strictEqual(badge.textContent, 'Live');
  assert.strictEqual(badge.className, 'badge live');

  run(context, "renderStatus('reconnecting')");
  assert.strictEqual(badge.textContent, 'Reconnecting…');
  assert.strictEqual(badge.className, 'badge warn');

  run(context, "renderStatus('disconnected')");
  assert.strictEqual(badge.textContent, 'Disconnected');
  assert.strictEqual(badge.className, 'badge bad');

  // Unknown / initial state falls back to the neutral "Not connected".
  run(context, "renderStatus('something-else')");
  assert.strictEqual(badge.textContent, 'Not connected');
  assert.strictEqual(badge.className, 'badge');
});

test('renderStatus: also updates #appHeaderStatusBadge when mounted in index.html', async () => {
  const { window, context } = await bootLive();
  const headerBadge = window.document.createElement('span');
  headerBadge.id = 'appHeaderStatusBadge';
  headerBadge.className = 'badge';
  window.document.body.appendChild(headerBadge);

  run(context, "renderStatus('connected')");
  assert.strictEqual(headerBadge.textContent, 'Live');
  assert.strictEqual(headerBadge.className, 'badge live');

  run(context, "renderStatus('disconnected')");
  assert.strictEqual(headerBadge.textContent, 'Disconnected');
  assert.strictEqual(headerBadge.className, 'badge bad');
});

test('the animation loop starts only while connected/reconnecting and stops (with one final redraw) otherwise', async (t) => {
  const { context } = await bootLive();
  stopLoopAfter(t, context);

  assert.strictEqual(run(context, 'animationFrameId'), null, 'idle on load');

  run(context, "LiveState.setStatus('connected')");
  assert.notStrictEqual(
    run(context, 'animationFrameId'),
    null,
    'connected -> loop running',
  );

  run(context, "LiveState.setStatus('disconnected')");
  assert.strictEqual(
    run(context, 'animationFrameId'),
    null,
    'disconnected -> loop stopped',
  );

  run(context, "LiveState.setStatus('reconnecting')");
  assert.notStrictEqual(
    run(context, 'animationFrameId'),
    null,
    'reconnecting also keeps the loop running',
  );

  run(context, "LiveState.setStatus('disconnected')");
  assert.strictEqual(run(context, 'animationFrameId'), null);
});

test('mount: pre-populates connectErr when Web Bluetooth is not supported', async () => {
  const { window } = await bootLive();
  // boot_live has window.navigator.bluetooth = undefined by default
  const errEl = window.document.getElementById('connectErr');
  assert.match(errEl.textContent, /Web Bluetooth/);
  assert.match(errEl.textContent, /Bluefy/);
});

// GSRLiveView.activate() / deactivate() — the lifecycle hooks index.html's
// view switcher calls when the Live tab gains / loses the screen. Standalone
// live.html never calls them (viewActive stays true from load). deactivate()
// stops the redraw loop AND drops the BLE link (a walk isn't a background
// activity) — but keeps the accumulated packet buffer so Reconnect can
// resume the same session and Export CSV still works.

test('deactivate: stops the redraw loop, clears viewActive, and drops to "disconnected"', async (t) => {
  const { context } = await bootLive();
  stopLoopAfter(t, context);

  assert.strictEqual(
    run(context, 'viewActive'),
    true,
    'active by default (standalone semantics)',
  );

  run(context, "LiveState.setStatus('connected')"); // starts the RAF loop
  assert.notStrictEqual(
    run(context, 'animationFrameId'),
    null,
    'loop running while connected',
  );

  run(context, 'GSRLiveView.deactivate()');
  assert.strictEqual(run(context, 'viewActive'), false);
  assert.strictEqual(
    run(context, 'animationFrameId'),
    null,
    'deactivate stops the loop',
  );
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'disconnected',
    'deactivate drops the link',
  );

  run(context, 'GSRLiveView.activate()');
  assert.strictEqual(run(context, 'viewActive'), true);
  assert.strictEqual(
    run(context, 'animationFrameId'),
    null,
    'activate does not resume a loop for a now-disconnected session',
  );
});

test('deactivate: disconnects the BLE radio but keeps the session buffer (Reconnect can resume it)', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  run(context, 'showMap()');
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  ble.fireNotification(
    buildPacket({
      timestampMs: 300,
      lat: 51.5074,
      lon: -0.1278,
      gsrRaw: 1000,
      sats: 9,
      fixType: 3,
    }),
  );
  ble.fireNotification(
    buildPacket({
      timestampMs: 600,
      lat: 51.5076,
      lon: -0.1276,
      gsrRaw: 1200,
      sats: 9,
      fixType: 3,
    }),
  );
  assert.strictEqual(run(context, 'LiveState.packets.length'), 2);

  run(context, 'GSRLiveView.deactivate()');

  assert.strictEqual(
    ble.gattDisconnectCallCount(),
    1,
    'the GATT link was closed',
  );
  assert.strictEqual(
    ble.notificationHandlerCount(),
    0,
    'the characteristic listener was removed',
  );
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.strictEqual(
    run(context, 'LiveState.packets.length'),
    2,
    'the packet buffer is kept',
  );
  assert.strictEqual(
    run(context, 'bleManager') === null,
    false,
    'the manager/device reference is kept for Reconnect',
  );
  assert.strictEqual(
    window.document.getElementById('exportBtn').disabled,
    false,
    'Export CSV stays usable',
  );

  // A further notification off a now-dead link must not accumulate.
  ble.fireNotification(
    buildPacket({
      timestampMs: 900,
      lat: 51.5078,
      lon: -0.1274,
      gsrRaw: 1300,
      sats: 9,
      fixType: 3,
    }),
  );
  assert.strictEqual(
    run(context, 'LiveState.packets.length'),
    2,
    'no packets arrive after disconnect',
  );
});

test('deactivate: the intentional disconnect does not trigger the auto-reconnect backoff', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);
  assert.strictEqual(ble.subscribeCallCount(), 1);

  run(context, 'GSRLiveView.deactivate()'); // fires gattserverdisconnected via gatt.disconnect()
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(
    run(context, 'bleManager._reconnecting'),
    false,
    'no reconnect loop started',
  );
  assert.strictEqual(ble.subscribeCallCount(), 1, 'no re-subscribe attempt');
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
});

test('after an intentional disconnect, Reconnect resumes the same session and re-arms auto-reconnect', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context);
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  run(context, 'GSRLiveView.deactivate()');
  await new Promise((r) => setImmediate(r));
  // The guard is consumed synchronously by the gattserverdisconnected event
  // that disconnect() itself fires — its job is done by the time we get here.
  assert.strictEqual(run(context, 'bleManager._intentionalClose'), false);
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');

  await run(context, 'bleManager.manualReconnect()');
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'the same manager reconnected',
  );

  // A genuine drop now must still auto-recover — the intentional-close path
  // didn't leave the guard stuck.
  const timers = recordingTimers(window);
  await run(context, 'bleManager._handleDisconnect()');
  timers.restore();
  assert.strictEqual(
    run(context, 'LiveState.status'),
    'connected',
    'auto-reconnect ran and recovered',
  );
  assert.ok(ble.subscribeCallCount() >= 3, 'a re-subscribe attempt was made');
});

test('activate: does not start the loop when no session is live', async (t) => {
  const { context } = await bootLive();
  stopLoopAfter(t, context);

  run(context, 'GSRLiveView.deactivate()');
  run(context, 'GSRLiveView.activate()'); // status is still "disconnected"

  assert.strictEqual(
    run(context, 'animationFrameId'),
    null,
    'nothing to animate while disconnected',
  );
});

test('activate: re-measures the Leaflet map (invalidateSize) — it may have been sized while the panel was hidden', async () => {
  const { context } = await bootLive();
  run(context, 'showMap()'); // builds liveMap
  const before = run(context, 'liveMap.calls.invalidateSize');

  run(context, 'GSRLiveView.deactivate()');
  run(context, 'GSRLiveView.activate()');

  assert.ok(
    run(context, 'liveMap.calls.invalidateSize') > before,
    'activate() calls liveMap.invalidateSize()',
  );
});

test('activate: is a safe no-op before any map exists', async () => {
  const { context } = await bootLive();
  assert.strictEqual(run(context, 'liveMap'), null);
  assert.doesNotThrow(() =>
    run(context, 'GSRLiveView.deactivate(); GSRLiveView.activate()'),
  );
});

test('a status change while deactivated arms the loop, but no frame draws until re-activated', async (t) => {
  const { window, context } = await bootLive();
  stopLoopAfter(t, context);
  const calls = recordCanvas(window);

  run(context, 'GSRLiveView.deactivate()');
  calls.length = 0;
  run(context, "LiveState.setStatus('connected')"); // status handler re-arms startAnimationLoop()

  // The RAF callback fires on the next tick; give it a moment.
  return new Promise((resolve) =>
    setTimeout(() => {
      const drewWhileHidden = calls.some(
        (c) => c.name === 'clearRect' || c.name === 'stroke',
      );
      assert.ok(
        !drewWhileHidden,
        'the frame() guard skips drawGraph while viewActive is false',
      );
      resolve();
    }, 30),
  );
});

test('disconnect(): immediately aborts in-flight retry wait and does not arm passive background watch', async (t) => {
  const { window, context } = await bootLive();
  const ble = makeFakeBle(context, { reconnectFailures: 99 });
  window.navigator.bluetooth = ble.bluetooth;
  await run(context, 'attemptConnect()');
  stopLoopAfter(t, context);

  // Start _handleDisconnect() and let it enter the first backoff wait
  const loop = run(context, 'bleManager._handleDisconnect()');
  await settle(() => ble.advertisementHandlerCount() === 1);

  assert.strictEqual(run(context, 'bleManager._reconnecting'), true);
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    1,
    'wait listener armed during backoff',
  );

  // User explicitly clicks disconnect / calls disconnect()
  run(context, 'bleManager.disconnect()');
  await loop;

  assert.strictEqual(run(context, 'bleManager._userDisconnected'), true);
  assert.strictEqual(run(context, 'bleManager._reconnecting'), false);
  assert.strictEqual(run(context, 'LiveState.status'), 'disconnected');
  assert.strictEqual(
    ble.advertisementHandlerCount(),
    0,
    'passive background watch must not be armed after user disconnect',
  );
});

test('clicking #connectBtn does not pass the MouseEvent as forceNewChooser', async () => {
  const { context, window } = await bootLive();
  const fakeBle = makeFakeBle(context);
  let getDevicesCalls = 0;
  window.navigator.bluetooth = {
    async requestDevice() {
      return fakeBle.device;
    },
    async getDevices() {
      getDevicesCalls++;
      return [fakeBle.device];
    },
  };
  window.GSRLiveView._setBleManagerForTest({
    device: fakeBle.device,
    abandon() {},
    disconnect() {},
  });
  window.document
    .getElementById('connectBtn')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  run(context, "LiveState.setStatus('disconnected')");
  assert.strictEqual(
    getDevicesCalls,
    1,
    'connectBtn click keeps previousDevice and calls tryResumeDevice() -> getDevices()',
  );
});
