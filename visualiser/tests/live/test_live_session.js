/**
 * The live walk itself: gaps in what arrives, starting again on a new
 * connection, a walk that has not been saved, and saving it as a CSV.
 *
 * Run: node --test tests/live/test_live_session.js
 */

const assert = require('node:assert');
const test = require('node:test');
const vm = require('node:vm');
const { bootLive } = require('../support/boot_live.js');
const { run, runJSON, settle } = require('../support/live_helpers.js');

// Clicks the button labelled `label` in the GSRNotices dialog once it is up.
async function answerDialog(window, label) {
  const find = () =>
    [...window.document.querySelectorAll('button')].find(
      (b) => b.textContent === label,
    );
  await settle(() => !!find());
  const btn = find();
  assert.ok(btn, `dialog button "${label}" shown`);
  btn.click();
}

// exportCsv() — the "Export CSV" button. Must go through GSRFileSaver (the
// same OS "Save location" dialog the rest of the app uses) and hand it a file
// byte-compatible with a firmware-written track: the `# Integrity: crc32 v1`
// marker, biomap_format.c's per-row number formatting, and a `# End …`
// trailer with a real CRC32. buildLiveCsv() itself is covered in depth by
// test_live_csv.js — these pin the wiring.

// Intercepts GSRFileSaver.saveFile(content, name) and records its arguments,
// so a test sees exactly the text/filename the Export button would save
// without jsdom needing showSaveFilePicker or a real <a download>.
function captureCsvExport(context) {
  vm.runInThisContext(
    'GSRFileSaver.saveFile = (content, name) => { globalThis.__savedCsv = { text: content, name }; return Promise.resolve(true); };',
  );
  return {
    get text() {
      return run(
        context,
        'globalThis.__savedCsv && globalThis.__savedCsv.text',
      );
    },
    get name() {
      return run(
        context,
        'globalThis.__savedCsv && globalThis.__savedCsv.name',
      );
    },
  };
}

// LiveState.addPacket() — gap detection

test('addPacket: no gap for packets arriving at the expected cadence', async () => {
  const { context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  run(context, 'LiveState.addPacket({ timestamp: 0.3, gsrRaw: 2 })');
  const gaps = runJSON(context, 'LiveState.packets.map(p => !!p.gap)');
  assert.deepStrictEqual(gaps, [false, false]);
  assert.strictEqual(run(context, 'LiveState.gapCount'), 0);
});

test('addPacket: flags a real dropped/disconnected interval as a gap', async () => {
  const { context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  run(context, 'LiveState.addPacket({ timestamp: 5.0, gsrRaw: 2 })'); // way past 2x the 0.3s interval
  const gaps = runJSON(context, 'LiveState.packets.map(p => !!p.gap)');
  assert.deepStrictEqual(gaps, [false, true]);
  assert.strictEqual(run(context, 'LiveState.gapCount'), 1);
});

test('addPacket: regression — a timestamp that resets lower than the previous packet is a gap, not a silently-accepted negative delta', async () => {
  // The wire timestamp is device-uptime ms, not wall-clock. Reconnecting to
  // a different (or power-cycled) device restarts that counter near zero,
  // so a plain `delta > threshold` check misses it (a negative delta never
  // exceeds a positive threshold) and would let the map/graph draw a bogus
  // line connecting two unrelated sessions.
  const { context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 100.0, gsrRaw: 1 })');
  run(context, 'LiveState.addPacket({ timestamp: 0.5, gsrRaw: 2 })'); // device restarted its clock
  const gaps = runJSON(context, 'LiveState.packets.map(p => !!p.gap)');
  assert.deepStrictEqual(gaps, [false, true]);
});

test('addPacket: an exactly-equal timestamp (duplicate delivery) is also treated as a gap, not a divide-by-zero-shaped edge case', async () => {
  const { context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 1.0, gsrRaw: 1 })');
  run(context, 'LiveState.addPacket({ timestamp: 1.0, gsrRaw: 2 })');
  assert.strictEqual(run(context, 'LiveState.packets[1].gap'), true);
});

// resetSession() — the fix for cross-session state leaking into a fresh
// BLE connection (see attemptConnect()'s call site).

test('resetSession: clears accumulated packets/gaps/position/color-range state', async () => {
  const { context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 10 })');
  run(context, 'LiveState.addPacket({ timestamp: 5.0, gsrRaw: 20 })'); // creates a gap
  run(context, 'liveLastLatLng = [51.5, -0.12]');
  run(context, 'gsrMin = 5; gsrMax = 25');
  run(context, 'lastPacketTimestamp = 5.0; lastPacketArrivalTime = 123456');

  run(context, 'resetSession()');

  assert.strictEqual(run(context, 'LiveState.packets.length'), 0);
  assert.strictEqual(run(context, 'LiveState.gapCount'), 0);
  assert.strictEqual(run(context, 'liveLastLatLng'), null);
  assert.strictEqual(run(context, 'gsrMin'), Infinity);
  assert.strictEqual(run(context, 'gsrMax'), -Infinity);
  assert.strictEqual(run(context, 'lastPacketTimestamp'), 0);
  assert.strictEqual(run(context, 'lastPacketArrivalTime'), 0);
});

test('resetSession: puts the footer stats and export button back to their pre-connection state, and empties the analyser buffer', async () => {
  const { window, context } = await bootLive();
  window.document.getElementById('exportBtn').disabled = false;
  window.document.getElementById('statPackets').textContent = 'Packets: 42';
  window.document.getElementById('statGaps').textContent = 'Gaps: 3';
  window.document.getElementById('statGps').textContent = 'GPS: 3D (9 sat)';
  window.document.getElementById('statLastSeen').textContent = 'Last: 12.3s';
  // Give the analyser a non-empty buffer so we can prove reset drops it.
  run(
    context,
    'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 10, valid: false });' +
      'LiveState.addPacket({ timestamp: 0.3, gsrRaw: 12, valid: false });' +
      'feedLiveAnalyzer();',
  );
  assert.ok(
    run(context, 'liveAnalyzer && liveAnalyzer.raw.length') > 0,
    'analyser has rows before reset',
  );

  run(context, 'resetSession()');

  assert.strictEqual(
    window.document.getElementById('statPackets').textContent,
    'Packets: 0',
  );
  assert.strictEqual(
    window.document.getElementById('statGaps').textContent,
    'Gaps: 0',
  );
  assert.strictEqual(
    window.document.getElementById('statGps').textContent,
    'GPS: --',
  );
  assert.strictEqual(
    window.document.getElementById('statLastSeen').textContent,
    '--',
  );
  assert.strictEqual(
    window.document.getElementById('exportBtn').disabled,
    true,
  );
  assert.strictEqual(run(context, 'liveAnalyzer.raw.length'), 0);
});

test('attemptConnect: after "Discard and Connect" on an unsaved walk, resets session state as soon as a device is requested, so a "New Connection" never carries its packets over — even if the new connection attempt itself then fails', async () => {
  const { window, context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  run(context, 'LiveState.addPacket({ timestamp: 0.3, gsrRaw: 2 })');
  assert.strictEqual(run(context, 'LiveState.packets.length'), 2);

  window.navigator.bluetooth = {
    requestDevice: async () => {
      throw new Error('user cancelled the device chooser');
    },
  };

  const connecting = run(context, 'attemptConnect()');
  await answerDialog(window, 'Discard and Connect');
  await connecting;

  assert.strictEqual(run(context, 'LiveState.packets.length'), 0);
  assert.match(
    window.document.getElementById('connectErr').textContent,
    /cancelled/,
  );
});

test('attemptConnect: an unsaved live walk is kept when the user cancels the new connection', async () => {
  const { window, context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  let requested = 0;
  window.navigator.bluetooth = {
    requestDevice: async () => {
      requested++;
      throw new Error('should not be reached');
    },
  };

  const connecting = run(context, 'attemptConnect()');
  await answerDialog(window, 'Cancel');
  await connecting;

  assert.strictEqual(run(context, 'LiveState.packets.length'), 1);
  assert.strictEqual(requested, 0, 'no device chooser opened');
});

test('attemptConnect: "Save CSV" saves the walk without connecting; the next connect then needs no prompt', async () => {
  const { window, context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  run(context, 'LiveState.addPacket({ timestamp: 0.3, gsrRaw: 2 })');
  const saved = [];
  run(context, 'GSRFileSaver').saveFile = async (text) => {
    saved.push(text);
    return true;
  };
  let requested = 0;
  window.navigator.bluetooth = {
    requestDevice: async () => {
      requested++;
      throw new Error('user cancelled the device chooser');
    },
  };

  const connecting = run(context, 'attemptConnect()');
  await answerDialog(window, 'Save CSV');
  await connecting;

  assert.strictEqual(saved.length, 1, 'CSV saved once');
  assert.match(saved[0], /^# Integrity: crc32 v1/);
  assert.strictEqual(requested, 0, 'saving does not also connect');
  assert.strictEqual(run(context, 'LiveState.packets.length'), 2);
  assert.strictEqual(run(context, 'hasUnsavedRecording()'), false);

  // Saved: connecting again goes straight through (no dialog to answer).
  await run(context, 'attemptConnect()');
  assert.strictEqual(requested, 1);
  assert.strictEqual(run(context, 'LiveState.packets.length'), 0);
});

test('attemptConnect: a cancelled save leaves the walk unsaved', async () => {
  const { window, context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  run(context, 'GSRFileSaver').saveFile = async () => false;
  window.navigator.bluetooth = { requestDevice: async () => ({}) };

  const connecting = run(context, 'attemptConnect()');
  await answerDialog(window, 'Save CSV');
  await connecting;

  assert.strictEqual(run(context, 'hasUnsavedRecording()'), true);
  assert.strictEqual(run(context, 'LiveState.packets.length'), 1);
});

test('beforeunload: warns only while the live walk has unsaved packets', async () => {
  const { window, context } = await bootLive();
  const fire = () => {
    const e = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  assert.strictEqual(fire(), false, 'nothing recorded yet');
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  assert.strictEqual(fire(), true, 'unsaved walk');
  run(context, 'GSRFileSaver').saveFile = async () => true;
  await run(context, 'exportCsv()');
  assert.strictEqual(fire(), false, 'saved');
  run(context, 'LiveState.addPacket({ timestamp: 0.3, gsrRaw: 2 })');
  assert.strictEqual(fire(), true, 'new packets since the save');
});

test('attemptConnect: leaves existing session data alone when Web Bluetooth is not available at all (nothing was actually attempted)', async () => {
  const { window, context } = await bootLive();
  run(context, 'LiveState.addPacket({ timestamp: 0.0, gsrRaw: 1 })');
  window.navigator.bluetooth = undefined;

  await run(context, 'attemptConnect()');

  assert.strictEqual(run(context, 'LiveState.packets.length'), 1);
  assert.match(
    window.document.getElementById('connectErr').textContent,
    /Web Bluetooth/,
  );
});

test('exportCsv: hands GSRFileSaver a .csv name and the full buildLiveCsv text (integrity bracket included)', async () => {
  const { context } = await bootLive();
  const csv = captureCsvExport(context);
  run(context, 'Date.now = () => 1700000123456'); // -> epoch seconds 1700000123

  run(
    context,
    `
    LiveState.packets = [
      { timestamp: 0.30, valid: true,  lat: 51.5074, lon: -0.1278,
        hdop: 1.2, pdop: 1.8, sats: 9, fixType: 3, speedKts: 3.4, courseDeg: 270.0, hacc: 1.5, gsrRaw: 1234.5 },
      { timestamp: 12.60, valid: false, lat: NaN, lon: NaN,
        hdop: 99.9, pdop: 99.9, sats: 0, fixType: 1, speedKts: 0, courseDeg: 0, hacc: 1.5, gsrRaw: 800.0 },
    ];
  `,
  );

  run(context, 'exportCsv()');
  const lines = csv.text.split('\n');

  assert.match(csv.name, /^biomap_live_.*\.csv$/, 'saved with a .csv filename');
  // firmware/core/sd_logger.c SD_LOGGER_INTEGRITY_LINE is the file's first line.
  assert.strictEqual(lines[0], '# Integrity: crc32 v1');
  assert.strictEqual(lines[1], '# RecordingStartTime:1700000111'); // 1700000123 - floor(12.60)
  assert.strictEqual(lines[2], '# DeviceName:LiveStream');
  assert.strictEqual(lines[3], '# Mode:Live Stream');
  assert.strictEqual(
    lines[4],
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
  );

  // Valid fix: biomap_format_gps_row() "%.2f,%.7f,%.7f,%.1f,%.1f,%d,%d,%.2f,%.1f,%.1f,%.1f"
  // — speed_kts is 2 dp; hacc_m (final field) is empty on the wire.
  assert.strictEqual(
    lines[5],
    '0.30,51.5074000,-0.1278000,1.2,1.8,9,3,3.40,270.0,1234.5,1.5',
  );
  // No-fix sample: firmware's "%.2f,,,,,,,,,%.1f," branch — every GPS column
  // empty, only timestamp + gsr_raw carry a value.
  assert.strictEqual(lines[6], '12.60,,,,,,,,,800.0,');

  // Trailer last, with sd_logger_write_trailer()'s token layout (overflows /
  // flush_fails are a truthful 0 for a card-less live session).
  assert.match(
    csv.text,
    /\n# End rows:2 bytes:\d+ crc32:[0-9a-f]{8} end_time:1700000123 overflows:0 flush_fails:0\n$/,
  );
});

test("exportCsv: RecordingStartTime is wall-clock-now minus the last packet's device uptime, floored", async () => {
  const { context } = await bootLive();
  const csv = captureCsvExport(context);
  run(context, 'Date.now = () => 1_699_999_999_000'); // epoch seconds 1699999999
  run(
    context,
    'LiveState.packets = [{ timestamp: 100.9, valid: false, lat: NaN, lon: NaN, hdop: 99.9, pdop: 99.9, sats: 0, fixType: 0, speedKts: 0, courseDeg: 0, hacc: 1.5, gsrRaw: 1 }]',
  );

  run(context, 'exportCsv()');

  // 1699999999 - floor(100.9) == 1699999899
  assert.match(
    csv.text,
    /^# Integrity: crc32 v1\n# RecordingStartTime:1699999899\n/,
  );
});

test('exportCsv: a session with no packets still produces a valid file (header + zero-row trailer)', async () => {
  const { context } = await bootLive();
  const csv = captureCsvExport(context);
  run(context, 'Date.now = () => 1700000000000');

  run(context, 'exportCsv()');

  assert.match(
    csv.text,
    /^# Integrity: crc32 v1\n# RecordingStartTime:1700000000\n# DeviceName:LiveStream\n# Mode:Live Stream\ntimestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m\n# End rows:0 bytes:\d+ crc32:[0-9a-f]{8} end_time:1700000000 overflows:0 flush_fails:0\n$/,
  );
});

test('exportCsv uses lastPacketArrivalTime rather than a later Date.now()', async () => {
  const { context } = await bootLive();
  const csv = captureCsvExport(context);
  run(context, 'Date.now = () => 1_700_000_010_000');
  run(
    context,
    'LiveState.addPacket({ timestamp: 10.0, valid: false, lat: NaN, lon: NaN, hdop: 99.9, pdop: 99.9, sats: 0, fixType: 0, speedKts: 0, courseDeg: 0, hacc: 1.5, gsrRaw: 1 })',
  );
  run(context, 'Date.now = () => 1_700_000_610_000'); // 10 min later

  run(context, 'exportCsv()');
  assert.match(
    csv.text,
    /# RecordingStartTime:1700000000\n/,
    'RecordingStartTime stays anchored to last packet arrival',
  );
  assert.match(
    csv.text,
    /end_time:1700000010 /,
    'trailer end_time matches last packet arrival',
  );
});
