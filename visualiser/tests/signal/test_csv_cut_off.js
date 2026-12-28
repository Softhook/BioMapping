/**
 * Device recordings that were cut off (battery out, card pulled): the last
 * whole row is kept, and a part row or old data left on the card is not.
 *
 * Run: node --test tests/signal/test_csv_cut_off.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { GSRCSVParser } = require('../../src/signal/csv_parser.mjs');
const deviceFile = (lastRow) => {
  const lines = [
    '# Integrity: crc32 v1',
    '# RecordingStartTime:1785792563',
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw',
  ];
  for (let i = 0; i < 100; i++) {
    lines.push(
      `${(i / 10).toFixed(2)},51.5538002,-0.0690060,1.0,1.5,18,3,2.50,200.0,${(4900 + i).toFixed(1)}`,
    );
  }
  return `${lines.join('\n')}\n${lastRow}`;
};
const parseQuiet = (csv) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return GSRCSVParser.parse(csv);
  } finally {
    console.warn = warn;
  }
};
// What a card can hold after a recording that lost power: the end of an old,
// deleted recording, then zeros. The device's reserved space always ends in
// a zero byte.
const oldRows = (fromS, n) =>
  Array.from(
    { length: n },
    (_, i) =>
      `${(fromS + i / 10).toFixed(2)},52.1000000,-1.2000000,1.0,1.5,18,3,2.50,200.0,900.0\n`,
  ).join('');
const OLD_END = '# End rows:900 bytes:60000 crc32:1234abcd overflows:0\n';
const ownRows = (r) =>
  r.raw.every((d) => d.val > 4.8) && r.raw.at(-1).time < 10;

test('a device recording cut off mid-row leaves that row out', () => {
  // Cut before the GSR value, and cut inside it (5000.0 → "50").
  for (const cut of [
    '10.00,51.5538002,-0.0690060,1.0',
    '10.00,51.5538002,-0.0690060,1.0,1.5,18,3,2.50,200.0,50',
  ]) {
    const r = parseQuiet(deviceFile(cut));
    assert.strictEqual(r.raw.length, 100, cut);
    assert.ok(Math.abs(r.raw[99].val - 4.999) < 1e-9, `last ${r.raw[99].val}`);
    assert.ok(r.warnings.some((w) => w.includes('cut off')));
    assert.strictEqual(r.integrity.status, 'incomplete');
  }
});

test('old recordings left on the card are not read into a cut-off one', () => {
  const cases = {
    'old rows, earlier times': `10.00,51.55,2.10,52.1,-1.2,1.0,900.0\n${oldRows(3, 50)}${OLD_END}\0`,
    'old rows, later times': `.10,52.1,-1.2,1.0,900.0\n${oldRows(700, 50)}${OLD_END}\0\0\0`,
    'a row half ours and half old, with the right number of commas': `10.00,51.5538002,-0.0690060,1.0,1.5,18,3,2.50,200.0,900.0\n${oldRows(300, 50)}\0`,
    'the same, and the old rows only a few seconds later': `10.00,51.5538002,-0.0690060,1.0,1.5,18,3,2.50,200.0,900.0\n${oldRows(14, 50)}\0`,
    'zeros only': '10.00,51.5538\0\0\0\0',
    'zeros, then an old recording': `10.00,51.5538\0\0\0\n${oldRows(10, 50)}${OLD_END}\0`,
    'another whole recording': `${deviceFile(OLD_END)}\0`,
  };
  for (const [name, tail] of Object.entries(cases)) {
    const r = parseQuiet(deviceFile(tail));
    assert.ok(ownRows(r), `${name}: last row at ${r.raw.at(-1).time}`);
    assert.ok(r.raw.length >= 99, `${name}: ${r.raw.length} rows kept`);
    assert.strictEqual(r.integrity.status, 'incomplete', name);
    assert.ok(
      r.warnings.some((w) => w.includes('cut off')),
      name,
    );
  }
});

test('a finished recording whose unused space was not given back still checks out', () => {
  const body = deviceFile('');
  const crc = GSRCSVParser.crc32(body).toString(16).padStart(8, '0');
  const end = `# End rows:100 bytes:${body.length} crc32:${crc} overflows:0 flush_fails:0\n`;
  const r = parseQuiet(`${body}${end}${oldRows(700, 50)}${OLD_END}\0`);
  assert.strictEqual(r.raw.length, 100);
  assert.strictEqual(r.integrity.status, 'verified');
  assert.strictEqual(r.warnings, null);
});

test('a device file edited by hand keeps every row, gaps included', () => {
  // No zero byte at the end, so nothing is taken for leftovers.
  const r = parseQuiet(deviceFile(`${oldRows(700, 50)}${OLD_END}`));
  assert.strictEqual(r.raw.length, 150);
  assert.strictEqual(r.integrity.status, 'corrupt');
});

test('a complete last row and an end marker are both still read normally', () => {
  const whole = '10.00,51.5538002,-0.0690060,1.0,1.5,18,3,2.50,200.0,5000.0\n';
  const r = parseQuiet(deviceFile(whole));
  assert.strictEqual(r.raw.length, 101);
  assert.strictEqual(r.warnings, null);
  // A trailer with no newline after it is not a cut-off row.
  const withTrailer = parseQuiet(
    deviceFile(`${whole}# End rows:101 bytes:1 crc32:00000000`),
  );
  assert.strictEqual(withTrailer.raw.length, 101);
  // A file from elsewhere (no integrity marker) keeps its last line.
  const other = parseQuiet(
    'timestamp,gsr_raw\n0.0,5000.0\n0.1,5001.0\n0.2,5002.0',
  );
  assert.strictEqual(other.raw.length, 3);
});
