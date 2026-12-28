/**
 * What the live view's tests share: reading and running things on the live
 * page, a packet as the device sends it, a pretend Bluetooth device and timers
 * that run by hand.
 */
const vm = require('node:vm');

/**
 * Run `expr` on the live page. Its top-level names are plain names here, so
 * the first argument isn't needed; tests pass the page's `context`.
 */
function run(_context, expr) {
  return vm.runInThisContext(expr);
}

/** The same, as a plain copy that assert.deepStrictEqual() can compare. */
function runJSON(_context, expr) {
  return JSON.parse(JSON.stringify(vm.runInThisContext(expr)));
}

/**
 * One valid packet (layout: bt_stream_pack_packet() in
 * firmware/core/biomap_format.c), as a plain list of bytes.
 */
function buildPacket({
  timestampMs = 1000,
  lat = 51.5074,
  lon = -0.1278,
  gsrRaw = 1234.5,
  hdop = 1.2,
  pdop = 1.8,
  speedKts = 3.4,
  courseDeg = 270.0,
  sats = 9,
  fixType = 3,
  valid = 1,
  hacc = 1.5,
} = {}) {
  const buf = new Uint8Array(49);
  const view = new DataView(buf.buffer);
  buf[0] = 0x42;
  buf[1] = 0x4e;
  view.setUint32(2, timestampMs, true);
  view.setFloat64(6, lat, true);
  view.setFloat64(14, lon, true);
  view.setFloat32(22, gsrRaw, true);
  view.setFloat32(26, hdop, true);
  view.setFloat32(30, pdop, true);
  view.setFloat32(34, speedKts, true);
  view.setFloat32(38, courseDeg, true);
  buf[42] = sats;
  buf[43] = fixType;
  buf[44] = valid;
  view.setFloat32(45, hacc, true);
  return Array.from(buf);
}

// A fake Web Bluetooth stack: navigator.bluetooth.requestDevice() ->
// device.gatt.connect() -> server.getPrimaryService() -> getCharacteristic()
// -> startNotifications(), plus hooks to fire a 'characteristicvaluechanged'
// notification and a 'gattserverdisconnected' event. Only as faithful as
// GSRLiveBluetoothManager's own call sequence needs — not a real GATT
// implementation.
//
// opts.missingService      — getPrimaryService() always throws (UUID mismatch).
// opts.reconnectFailures   — the first N _subscribe() calls AFTER the initial
//                            connect() throw, to exercise _handleDisconnect()'s
//                            retry loop. getCharacteristic() is the throw point
//                            (getPrimaryService() succeeds), so this doesn't
//                            also trip _logDiscoveredServices().
// opts.watchAdvertisements — 'yes' (default): device.watchAdvertisements()
//                            exists and fireAdvertisement() dispatches
//                            'advertisementreceived' to it, matching the
//                            reconnect-resilience layers in live_bluetooth.mjs.
//                            'no': the method doesn't exist at all, so
//                            feature-detection falls back to plain timers —
//                            exercises that every layer degrades cleanly on
//                            a platform without it (e.g. iOS/Bluefy).
// opts.getDevices           — 'self' (default): navigator.bluetooth.getDevices()
//                            resolves with [device] (as if the platform still
//                            remembers this exact previously-granted device).
//                            'empty': resolves with [] (nothing remembered).
//                            'no': the method doesn't exist (unsupported
//                            platform) — tryResumeDevice() must fall back.
let fakeDeviceCounter = 0;

let cachedBytesToDataView;

function makeFakeBle(
  _context,
  {
    failRequestDevice = false,
    missingService = false,
    reconnectFailures = 0,
    watchAdvertisements = 'yes',
    getDevices = 'self',
  } = {},
) {
  // Same realm as live.html now (see run()'s comment above), so any
  // Uint8Array/DataView built here already IS what `new
  // Uint8Array(e.target.value.buffer)` inside live.html consumes — cached
  // once at module scope since the expression is realm-invariant, not
  // per-bootLive()-call.
  cachedBytesToDataView ??= vm.runInThisContext(
    '(bytes => new DataView(Uint8Array.from(bytes).buffer))',
  );
  const bytesToDataView = cachedBytesToDataView;

  const charHandlers = [];
  // type -> Set<fn> — a real EventTarget's shape, needed here (unlike the
  // single-handler-per-type shortcut this used to be) because
  // 'advertisementreceived' listeners are added/removed repeatedly across a
  // single reconnect loop's lifetime, alongside the one-time
  // 'gattserverdisconnected' listener from connect()/tryResumeDevice().
  const deviceHandlers = {};
  function onDevice(type, fn) {
    if (!deviceHandlers[type]) deviceHandlers[type] = new Set();
    deviceHandlers[type].add(fn);
  }
  function offDevice(type, fn) {
    if (deviceHandlers[type]) deviceHandlers[type].delete(fn);
  }
  function fireDevice(type) {
    if (deviceHandlers[type])
      [...deviceHandlers[type]].forEach((fn) => {
        fn();
      });
  }
  let subscribeCalls = 0; // getCharacteristic() calls == _subscribe() attempts
  let subscribeGate = null; // when set, the next getCharacteristic() awaits it

  const characteristic = {
    addEventListener(type, fn) {
      if (type === 'characteristicvaluechanged') charHandlers.push(fn);
    },
    removeEventListener(type, fn) {
      if (type !== 'characteristicvaluechanged') return;
      const i = charHandlers.indexOf(fn);
      if (i !== -1) charHandlers.splice(i, 1);
    },
    async startNotifications() {
      return this;
    },
  };
  const service = {
    async getCharacteristic() {
      subscribeCalls++;
      if (subscribeGate) {
        const g = subscribeGate;
        subscribeGate = null;
        await g;
      }
      if (subscribeCalls > 1 && subscribeCalls <= 1 + reconnectFailures) {
        throw new Error(`reconnect attempt ${subscribeCalls - 1} failed`);
      }
      return characteristic;
    },
  };
  const server = {
    async getPrimaryService() {
      if (missingService) throw new Error('service not found');
      return service;
    },
    async getPrimaryServices() {
      return [{ uuid: 'aaaa1111-0000-1000-8000-00805f9b34fb' }];
    },
  };
  let disconnectCalls = 0;
  let watchAdvertisementsCalls = 0;
  const device = {
    // Unique per fake stack so tryResumeDevice()'s `d.id === candidateDevice.id`
    // match only succeeds when a test deliberately reuses the SAME fake
    // (simulating "the platform still remembers this exact device") — two
    // independent makeFakeBle() calls (different physical devices, or the
    // "New Connection" picked something else) never accidentally match.
    id: `fake-device-${++fakeDeviceCounter}`,
    gatt: {
      connected: false,
      async connect() {
        this.connected = true;
        return server;
      },
      // Real Web Bluetooth fires 'gattserverdisconnected' as a result of an
      // explicit disconnect() too — reproduce that so the manager's
      // _intentionalClose guard is exercised.
      disconnect() {
        disconnectCalls++;
        this.connected = false;
        fireDevice('gattserverdisconnected');
      },
    },
    addEventListener: onDevice,
    removeEventListener: offDevice,
  };
  if (watchAdvertisements === 'yes') {
    // Real watchAdvertisements() just arms the OS-level scan; events arrive
    // later via 'advertisementreceived' (fireAdvertisement() below), and
    // cancellation is via the AbortSignal, not this promise settling.
    device.watchAdvertisements = async () => {
      watchAdvertisementsCalls++;
    };
  }
  return {
    bluetooth: {
      async requestDevice() {
        if (failRequestDevice)
          throw new Error('user cancelled the device chooser');
        return device;
      },
      ...(getDevices !== 'no'
        ? {
            async getDevices() {
              return getDevices === 'empty' ? [] : [device];
            },
          }
        : {}),
    },
    device,
    gattDisconnectCallCount: () => disconnectCalls,
    watchAdvertisementsCallCount: () => watchAdvertisementsCalls,
    fireNotification(byteArray) {
      const value = bytesToDataView(byteArray);
      charHandlers.forEach((fn) => {
        fn({ target: { value } });
      });
    },
    fireDisconnect() {
      fireDevice('gattserverdisconnected');
    },
    fireAdvertisement() {
      fireDevice('advertisementreceived');
    },
    notificationHandlerCount: () => charHandlers.length,
    advertisementHandlerCount: () =>
      deviceHandlers.advertisementreceived
        ? deviceHandlers.advertisementreceived.size
        : 0,
    subscribeCallCount: () => subscribeCalls,
    // Blocks the NEXT getCharacteristic() until the returned function is
    // called — lets a test hold _handleDisconnect() mid-attempt.
    blockNextSubscribe() {
      let release;
      subscribeGate = new Promise((r) => {
        release = r;
      });
      return release;
    },
  };
}

// Replaces setTimeout with one that fires (near-)immediately and records
// the delay it was asked for, so a test can await _handleDisconnect()'s
// whole retry loop in ~no time and still assert the real backoff schedule.
// Returns { delays, restore }.
//
// Patches `global.setTimeout`, not `window.setTimeout`: live_bluetooth.mjs's
// bare `setTimeout(...)` calls resolve through the shared realm's `global`
// (see boot_app.js's header comment on the realm-model bridge), which is
// tests/support/realm_bridge.js's own leak-tracking wrapper around the
// REAL native setTimeout, not anything reachable via `window`. `real` here
// IS that wrapper, so delegating to it on every recorded call keeps this
// test's own fired timers covered by the cross-boot leak sweep same as
// everything else — only the requested delay is intercepted.
function recordingTimers(_window) {
  const delays = [];
  const real = global.setTimeout;
  global.setTimeout = (fn, ms) => {
    delays.push(ms);
    return real(fn, 0);
  };
  return {
    delays,
    restore() {
      global.setTimeout = real;
    },
  };
}

// GSRLiveBluetoothManager._handleDisconnect() — the bounded auto-reconnect
// loop behind a 'gattserverdisconnected' event (live.html ~L332). Its own
// doc comment says an unbounded retry loop is "a documented way to make
// requestDevice() itself stop responding afterward", so the attempt cap,
// the backoff schedule, and the _reconnecting re-entrancy guard are all
// load-bearing — and none of it was covered.

// Yields the event loop until `pred()` is true, for at most 2 seconds — for
// stepping through _handleDisconnect()'s awaits, which span a macrotask (the
// recordingTimers setTimeout) plus several microtasks per attempt. Timed, not
// a count of turns, which can run out before a timer has fired; and not by
// Date.now(), which some tests here freeze.
async function settle(pred) {
  const end = process.uptime() + 2;
  while (!pred() && process.uptime() < end)
    await new Promise((r) => setImmediate(r));
}

// Every test here reaches 'connected'/'reconnecting', which starts live.html's
// requestAnimationFrame loop (jsdom's rAF is a non-unref'd timer) — a failing
// assertion that skips the explicit reset would hang `npm test`. t.after()
// runs regardless, so the loop always stops.
function stopLoopAfter(t, _context) {
  t.after(() => {
    try {
      vm.runInThisContext("LiveState.setStatus('disconnected')");
    } catch {
      /* torn down */
    }
  });
}

// drawGraph() — the rolling GSR canvas. Since the GSRAnalyzer integration it
// is a PURE renderer: it reads liveAnalyzer.filtered/.tonic/.phasic/.peaks/…
// (populated once per packet by feedLiveAnalyzer(), off the draw path) and
// plots the selected #liveGraphView within the last GRAPH_WINDOW_S seconds.
// Covered here:
//  1. drawGraph() itself runs NO analysis — no analyze(), no
//     decomposeTonicPhasic() — so the 60fps loop cost is independent of
//     session length;
//  2. feedLiveAnalyzer() throttles to every 2nd packet past
//     LIVE_ANALYZE_THROTTLE_ROWS so per-packet cost stays flat on a long walk;
//  3. a gap packet lifts the pen in the plotted curve, so the line never
//     bridges a dropout;
//  4. the layer toggles + view dropdown switch the plotted series, the value
//     readout and the label together.
// The canvas 2D context is a fixed no-op stub in boot_live.js; tests that
// need to see what was drawn install their own recording context first.

function recordCanvas(window) {
  const calls = [];
  const rec =
    (name) =>
    (...args) => {
      calls.push({ name, args });
    };
  window.HTMLCanvasElement.prototype.getContext = () => ({
    setTransform: rec('setTransform'),
    clearRect: rec('clearRect'),
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    arc: rec('arc'),
    stroke: rec('stroke'),
    fill: rec('fill'),
    fillText: rec('fillText'),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    save: () => {},
    restore: () => {},
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
  });
  return calls;
}

module.exports = {
  buildPacket,
  makeFakeBle,
  recordCanvas,
  recordingTimers,
  run,
  runJSON,
  settle,
  stopLoopAfter,
};
