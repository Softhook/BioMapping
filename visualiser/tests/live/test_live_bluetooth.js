/**
 * GSRLiveBluetoothManager (src/live/live_bluetooth.mjs) on its own, with a
 * small fake device and a fake clock. test_live_connection.js covers most of its
 * behaviour through the whole Live page; these are the cases deliberate
 * mistakes in the manager showed it does not pin:
 *   - Disconnect during a retry wait stops the reconnect loop at once, and
 *     no connection attempt follows, also on phones without
 *     watchAdvertisements (iOS / Bluefy), where the wait is a plain timer;
 *   - a successful Reconnect switches the background watch off;
 *   - a retired manager (abandon) leaves no listener on the device, and a
 *     failed resume leaves no device behind;
 *   - the give-up times the hang fix relies on (5 s per attempt, 3.5 s for
 *     a silent resume).
 *
 * Run: node --test tests/live/test_live_bluetooth.js
 */

const assert = require('node:assert');
const test = require('node:test');
const {
  GSRLiveBluetoothManager,
  BLE_SUBSCRIBE_TIMEOUT_MS,
} = require('../../src/live/live_bluetooth.mjs');

// ── A fake Web Bluetooth device ──────────────────────────────────────────
let deviceCount = 0;

/**
 * mode: 'ok' connects, 'fail' rejects, 'hang' never settles (the Android
 * case the timeouts exist for). watch: whether watchAdvertisements exists.
 */
function fakeDevice({ watch = true } = {}) {
  const listeners = new Map(); // type -> Set<fn>
  const dev = {
    id: `dev-${++deviceCount}`,
    mode: 'ok',
    connectCalls: 0,
    disconnectCalls: 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    fire(type) {
      for (const fn of [...(listeners.get(type) || [])]) fn({});
    },
    listenerCount: (type) => listeners.get(type)?.size || 0,
  };
  const characteristic = {
    addEventListener() {},
    removeEventListener() {},
    startNotifications: async () => characteristic,
    stopNotifications: async () => {},
  };
  const service = { getCharacteristic: async () => characteristic };
  const server = {
    getPrimaryService: async () => service,
    getPrimaryServices: async () => [],
  };
  dev.gatt = {
    connected: false,
    connect() {
      dev.connectCalls++;
      if (dev.mode === 'hang') return new Promise(() => {});
      if (dev.mode === 'fail') return Promise.reject(new Error('out of range'));
      dev.gatt.connected = true;
      return Promise.resolve(server);
    },
    // Like the real thing: the event fires only if a link was up.
    disconnect() {
      dev.disconnectCalls++;
      if (!dev.gatt.connected) return;
      dev.gatt.connected = false;
      dev.fire('gattserverdisconnected');
    },
  };
  if (watch) dev.watchAdvertisements = async () => {};
  /** The link drops on its own (walked out of range). */
  dev.dropLink = () => {
    dev.gatt.connected = false;
    dev.fire('gattserverdisconnected');
  };
  return dev;
}

/** navigator.bluetooth handing out `chosen` from the chooser. */
function useBluetooth(chosen, remembered = [chosen]) {
  Object.defineProperty(globalThis.navigator, 'bluetooth', {
    value: {
      requestDevice: async () => chosen,
      getDevices: async () => remembered,
    },
    configurable: true,
    writable: true,
  });
}

function manager() {
  const statuses = [];
  const texts = [];
  const m = new GSRLiveBluetoothManager((s) => texts.push(s), {
    onStatusChange: (s) => statuses.push(s),
    onPacket: () => {},
  });
  m.statuses = statuses;
  m.texts = texts;
  return m;
}

// ── The fake clock ───────────────────────────────────────────────────────
// Only setTimeout is faked; setImmediate stays real, so flush() lets the
// promise chains run between clock steps.
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
async function advance(t, ms, step = 100) {
  for (let done = 0; done < ms; done += step) {
    t.mock.timers.tick(Math.min(step, ms - done));
    await flush();
  }
}
/** Tracks whether a promise has settled yet. */
function watchPromise(p) {
  const s = { settled: false, value: undefined, error: undefined };
  p.then(
    (v) => {
      s.settled = true;
      s.value = v;
    },
    (e) => {
      s.settled = true;
      s.error = e;
    },
  );
  return s;
}

// ── Disconnect during a retry wait ───────────────────────────────────────

for (const watch of [true, false]) {
  const where = watch
    ? 'with advertisement watching'
    : 'without advertisement watching (iOS / Bluefy)';
  test(`Disconnect during a retry wait stops the reconnect loop at once and no attempt follows, ${where}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const dev = fakeDevice({ watch });
    useBluetooth(dev);
    const m = manager();
    await m.connect();
    assert.strictEqual(m.statuses.at(-1), 'connected');

    dev.mode = 'fail';
    dev.gatt.connected = false;
    const loop = watchPromise(m._handleDisconnect()); // waiting 500 ms now
    await flush();
    assert.strictEqual(m.statuses.at(-1), 'reconnecting');
    const connectsBefore = dev.connectCalls;

    m.disconnect();
    await flush(); // no clock time passes
    assert.ok(loop.settled, 'the loop ends without waiting out its timer');

    // Even if the device comes back and time passes, nothing reconnects.
    dev.mode = 'ok';
    await advance(t, 60_000, 1000);
    assert.strictEqual(dev.connectCalls, connectsBefore, 'no new attempt');
    assert.strictEqual(m.statuses.at(-1), 'disconnected');
  });
}

// ── The background watch after a successful Reconnect ───────────────────

test('after auto-reconnect gives up, a successful Reconnect click switches the background watch off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dev = fakeDevice();
  useBluetooth(dev);
  const m = manager();
  await m.connect();

  dev.mode = 'fail';
  dev.gatt.connected = false;
  const loop = watchPromise(m._handleDisconnect());
  await advance(t, 30_000, 250); // 6 attempts: 0.5+1+2+4+8+8 s of waits
  assert.ok(loop.settled, 'auto-reconnect gave up');
  assert.match(m.texts.at(-1), /Auto-reconnect failed/);
  assert.strictEqual(
    dev.listenerCount('advertisementreceived'),
    1,
    'the background watch is armed',
  );

  dev.mode = 'ok';
  assert.strictEqual(await m.manualReconnect(), true);
  assert.strictEqual(m.statuses.at(-1), 'connected');
  assert.strictEqual(
    dev.listenerCount('advertisementreceived'),
    0,
    'the watch is off once connected',
  );

  // The device advertising again must not start a second connection.
  const connects = dev.connectCalls;
  dev.fire('advertisementreceived');
  await flush();
  assert.strictEqual(dev.connectCalls, connects);
});

// ── Retiring a manager, and a failed resume ──────────────────────────────

test('abandon(): the retired manager leaves no listener on the device, so New Connection cycles do not pile them up', async () => {
  const dev = fakeDevice();
  useBluetooth(dev);
  for (let cycle = 0; cycle < 3; cycle++) {
    const m = manager();
    if (cycle === 0) await m.connect();
    else assert.strictEqual(await m.tryResumeDevice(dev), true);
    assert.strictEqual(dev.listenerCount('gattserverdisconnected'), 1);
    m.abandon();
    assert.strictEqual(
      dev.listenerCount('gattserverdisconnected'),
      0,
      `cycle ${cycle}: listener removed`,
    );
    assert.deepStrictEqual(
      m.statuses.filter((s) => s === 'disconnected'),
      [],
      'a retired manager reports nothing',
    );
  }
});

test('tryResumeDevice: a resume that hangs gives up at 3.5 s and leaves no device or listener behind', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dev = fakeDevice();
  dev.mode = 'hang';
  useBluetooth(dev);
  const m = manager();
  const resume = watchPromise(m.tryResumeDevice(dev));
  await flush(); // the device list is read; the 3.5 s timer starts now
  await advance(t, 3400);
  assert.ok(!resume.settled, 'still trying at 3.4 s');
  await advance(t, 100);
  assert.ok(resume.settled, 'given up by 3.5 s');
  assert.strictEqual(resume.value, false);
  assert.strictEqual(m.device, null, 'Reconnect will not aim at it');
  assert.strictEqual(dev.listenerCount('gattserverdisconnected'), 0);
});

// ── Give-up time for a hung connection attempt ───────────────────────────

test('a hung connection attempt is given up at 5 s, not left hanging (the Android BLE case)', async (t) => {
  assert.strictEqual(BLE_SUBSCRIBE_TIMEOUT_MS, 5000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dev = fakeDevice();
  dev.mode = 'hang';
  useBluetooth(dev);
  const m = manager();
  const attempt = watchPromise(m.connect());
  await flush(); // the device is chosen; the 5 s timer starts now
  await advance(t, 4900);
  assert.ok(!attempt.settled, 'still trying at 4.9 s');
  await advance(t, 100);
  assert.ok(attempt.settled, 'given up by 5 s');
  assert.match(String(attempt.error?.message), /timed out/);
  assert.ok(dev.disconnectCalls >= 1, 'the pending connect is cancelled');
});

// ── A reconnect that needed a retry ──────────────────────────────────────

test('after a reconnect that needed a retry, the next drop is still recovered on its own', async (t) => {
  // A failed attempt marks its own clean-up close as on purpose. A device
  // that never connected sends no "disconnected" event to use that mark up,
  // so the success that follows must clear it, or the next real drop is
  // taken for a deliberate one and nothing reconnects.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dev = fakeDevice();
  useBluetooth(dev);
  const m = manager();
  await m.connect();

  dev.mode = 'fail';
  dev.dropLink();
  await advance(t, 600); // attempt 1 (after 0.5 s) fails
  dev.mode = 'ok';
  await advance(t, 1100); // attempt 2 (after 1 s more) succeeds
  assert.strictEqual(m.statuses.at(-1), 'connected');

  dev.dropLink();
  await flush();
  assert.strictEqual(m.statuses.at(-1), 'reconnecting');
  await advance(t, 600);
  assert.strictEqual(m.statuses.at(-1), 'connected');
});

// ── Notifications and in-flight subscribe after disconnect/abandon ──────

test('_onCharValue ignores notifications after disconnect() or abandon()', () => {
  const m = manager();
  const appended = [];
  m.parser = { append: (bytes) => appended.push(bytes) };

  const evt = {
    target: { value: new DataView(new Uint8Array([1, 2]).buffer) },
  };
  m._onCharValue(evt);
  assert.strictEqual(appended.length, 1);

  m.disconnect();
  m._onCharValue(evt);
  assert.strictEqual(appended.length, 1, 'ignored after disconnect');

  const m2 = manager();
  const appended2 = [];
  m2.parser = { append: (bytes) => appended2.push(bytes) };
  m2.abandon();
  m2._onCharValue(evt);
  assert.strictEqual(appended2.length, 0, 'ignored after abandon');
});

test('abandon() mid-_doSubscribe aborts cleanly, stops notifications, and does not report connected', async () => {
  let releaseNotifications;
  let stopCalled = 0;
  let removeCalled = 0;
  const char = {
    addEventListener() {},
    removeEventListener() {
      removeCalled++;
    },
    startNotifications: () =>
      new Promise((resolve) => {
        releaseNotifications = resolve;
      }),
    stopNotifications: async () => {
      stopCalled++;
    },
  };
  const dev = {
    id: 'dev-mid-sub',
    addEventListener() {},
    removeEventListener() {},
    gatt: {
      connected: true,
      connect: async () => ({
        getPrimaryService: async () => ({
          getCharacteristic: async () => char,
        }),
      }),
      disconnect() {
        this.connected = false;
      },
    },
  };
  useBluetooth(dev);
  const m = manager();
  const connectPromise = watchPromise(m.connect());
  await flush();
  assert.strictEqual(typeof releaseNotifications, 'function');

  m.abandon();
  releaseNotifications(char);
  await flush();

  assert.ok(connectPromise.settled, 'connect settles instead of hanging');
  assert.ok(connectPromise.error, 'connect rejects as cancelled');
  assert.ok(!m.statuses.includes('connected'), 'never reports connected');
  assert.ok(removeCalled >= 1, 'notification listener removed');
  assert.ok(
    stopCalled >= 1,
    'stopNotifications called on stale characteristic',
  );
});

test('sliced DataView in characteristicvaluechanged feeds only byteOffset..byteOffset+byteLength to parser', async () => {
  function encodePacket(
    targetView,
    { tsMs, lat, lon, gsrRaw, sats, fixType, valid, hacc },
  ) {
    targetView.setUint8(0, 0x42); // 'B'
    targetView.setUint8(1, 0x4e); // 'N'
    targetView.setUint32(2, tsMs, true);
    targetView.setFloat64(6, lat, true);
    targetView.setFloat64(14, lon, true);
    targetView.setFloat32(22, gsrRaw, true);
    targetView.setFloat32(26, 0.9, true);
    targetView.setFloat32(30, 1.4, true);
    targetView.setFloat32(34, 2.5, true);
    targetView.setFloat32(38, 180.0, true);
    targetView.setUint8(42, sats);
    targetView.setUint8(43, fixType);
    targetView.setUint8(44, valid ? 1 : 0);
    targetView.setFloat32(45, hacc, true);
  }

  // Real packet split across two sliced DataViews (25 bytes + 24 bytes).
  const realBytes = new Uint8Array(49);
  encodePacket(new DataView(realBytes.buffer), {
    tsMs: 12345,
    lat: 51.5074,
    lon: -0.1278,
    gsrRaw: 4200.5,
    sats: 8,
    fixType: 3,
    valid: true,
    hacc: 1.8,
  });

  // Chunk 1 buffer has a complete DECOY packet in bytes 0..48 BEFORE byteOffset=50,
  // and 0xAA garbage AFTER the 25-byte slice (bytes 75..85).
  const buf1 = new ArrayBuffer(50 + 25 + 11);
  new Uint8Array(buf1).fill(0xaa);
  encodePacket(new DataView(buf1, 0, 49), {
    tsMs: 99999,
    lat: 10.0,
    lon: 20.0,
    gsrRaw: 111.0,
    sats: 1,
    fixType: 1,
    valid: true,
    hacc: 9.9,
  });
  new Uint8Array(buf1, 50, 25).set(realBytes.subarray(0, 25));
  const slice1 = new DataView(buf1, 50, 25);

  // Chunk 2 buffer has 0xAA padding before byteOffset=7 and after the 24-byte slice.
  const buf2 = new ArrayBuffer(7 + 24 + 9);
  new Uint8Array(buf2).fill(0xaa);
  new Uint8Array(buf2, 7, 24).set(realBytes.subarray(25, 49));
  const slice2 = new DataView(buf2, 7, 24);

  let charListener = null;
  const char = {
    addEventListener(type, fn) {
      if (type === 'characteristicvaluechanged') charListener = fn;
    },
    removeEventListener() {},
    startNotifications: async () => char,
    stopNotifications: async () => {},
  };
  const dev = {
    id: 'dev-sliced-dv',
    addEventListener() {},
    removeEventListener() {},
    gatt: {
      connected: true,
      connect: async () => ({
        getPrimaryService: async () => ({
          getCharacteristic: async () => char,
        }),
      }),
      disconnect() {
        this.connected = false;
      },
    },
  };
  useBluetooth(dev);

  const parsed = [];
  const m = new GSRLiveBluetoothManager(() => {}, {
    onStatusChange: () => {},
    onPacket: (pkt) => parsed.push(pkt),
  });
  await m.connect();
  assert.strictEqual(typeof charListener, 'function');

  charListener({ target: { value: slice1 } });
  charListener({ target: { value: slice2 } });
  assert.strictEqual(
    parsed.length,
    1,
    'only the split sliced packet parsed (no decoy)',
  );
  assert.ok(Math.abs(parsed[0].timestamp - 12.345) < 1e-6);
  assert.ok(Math.abs(parsed[0].lat - 51.5074) < 1e-6);
  assert.ok(Math.abs(parsed[0].lon - -0.1278) < 1e-6);
  assert.ok(Math.abs(parsed[0].gsrRaw - 4200.5) < 1e-3);
  assert.strictEqual(parsed[0].sats, 8);
  assert.strictEqual(parsed[0].fixType, 3);
  assert.strictEqual(parsed[0].valid, true);
  assert.ok(Math.abs(parsed[0].hacc - 1.8) < 1e-5);
});

test('a connection that comes through after Disconnect was pressed is closed again, not used', async () => {
  const dev = fakeDevice();
  useBluetooth(dev);
  const m = manager();
  // The link takes a while; Disconnect is pressed meanwhile.
  let linkUp;
  const connect = dev.gatt.connect;
  dev.gatt.connect = () =>
    new Promise((resolve) => {
      linkUp = () => connect().then(resolve);
    });
  const attempt = watchPromise(m.connect());
  await flush();
  m.disconnect();
  await linkUp();
  await flush();
  assert.ok(attempt.settled, 'the attempt ends');
  assert.strictEqual(dev.gatt.connected, false, 'the late link is closed');
  assert.ok(!m.statuses.includes('connected'));
  assert.strictEqual(m.statuses.at(-1), 'disconnected');
});
