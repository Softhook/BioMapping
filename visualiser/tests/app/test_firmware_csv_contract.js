/**
 * Firmware ⇄ visualiser SAVE-PROTOCOL CONTRACT.
 *
 * The live view has to write a CSV byte-compatible with a file the Flipper's
 * SD logger writes, and decode a wire packet byte-identical to the one the
 * firmware packs. Both sides currently keep hand-copied mirrors of firmware
 * constants (visualiser/src/live/live_csv.mjs, .../live_binary_parser.mjs) —
 * nothing else stops them drifting when the firmware format changes.
 *
 * This test reads the firmware source directly and asserts the visualiser
 * still matches it:
 *   • the `# Integrity: crc32 v1` marker            (core/sd_logger.c)
 *   • the GPS+GSR column header                     (biomap_config.h)
 *   • per-row number formatting, fix + no-fix       (biomap_format.c)
 *   • the `# End …` trailer's token layout          (core/sd_logger.c)
 *   • the metadata header prefixes                  (core/biomap_session.c)
 *   • the 49-byte wire packet's field offsets       (core/biomap_format.{c,h})
 *
 * When the firmware changes any of these, this test goes red with an
 * actionable message — reconcile visualiser/src/live/ (and
 * docs/csv_schema.md) against the new firmware source, update this test's
 * anchors if the firmware was refactored, and the two stay locked together.
 *
 * The firmware side has its own guard: biomap_format.c is LINKED by
 * firmware/tests/test_firmware.c (golden-output assertions), so it can't
 * silently diverge from its own format either. This closes the JS half.
 *
 * Run: node --test tests/app/test_firmware_csv_contract.js  (or `npm test`)
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..', '..');
const FW = path.join(REPO, 'firmware');
const LIVE = path.join(__dirname, '..', '..', 'src', 'live');

// A partial checkout (visualiser/ without firmware/) can't run this — skip
// loudly rather than fail. In the monorepo both are always present.
if (!fs.existsSync(FW)) {
  test('firmware ⇄ visualiser save-protocol contract', {
    skip: 'firmware/ not present in this checkout',
  }, () => {});
} else {
  runContractTests();
}

function runContractTests() {
  const { buildLiveCsv } = require('../../src/live/live_csv.mjs');
  const { GSRCSVParser } = (() => {
    global.window = global;
    global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
    global.GSRAnalyzer = { calcEmFog: () => NaN };
    return require('../../src/signal/csv_parser.mjs');
  })();

  const readFw = (rel) => fs.readFileSync(path.join(FW, rel), 'utf8');
  const readLive = (name) => fs.readFileSync(path.join(LIVE, name), 'utf8');

  // Fail with an actionable message when a firmware anchor can't be found —
  // that means the firmware was refactored and this test + the visualiser
  // mirrors both need reconciling against the new source.
  function locate(text, re, whatAndFile) {
    const m = text.match(re);
    if (!m) {
      assert.fail(
        `SAVE-PROTOCOL CONTRACT: could not locate ${whatAndFile}. The ` +
          `firmware save format was refactored — re-anchor this test, then ` +
          `reconcile visualiser/src/live/ (live_csv.mjs / live_binary_parser.mjs) ` +
          `and docs/csv_schema.md against the current firmware source.`,
      );
    }
    return m;
  }

  // Concatenate adjacent C string literals, applying the escapes these
  // format strings actually use.
  function cStr(chunk) {
    return (chunk.match(/"(?:[^"\\]|\\.)*"/g) || [])
      .map((s) =>
        s
          .slice(1, -1)
          .replace(/\\n/g, '\n')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\'),
      )
      .join('');
  }

  // The full logical line at the first line matching `anchor`, following C
  // backslash-newline continuations (for multi-line #defines).
  function logicalLine(src, anchor) {
    const lines = src.split('\n');
    let i = lines.findIndex((l) => anchor.test(l));
    if (i === -1) return null;
    const out = [lines[i]];
    while (/\\\s*$/.test(lines[i]) && i + 1 < lines.length) {
      i++;
      out.push(lines[i]);
    }
    return out.join('\n');
  }

  // One printf conversion spec → a regex fragment matching one formatted field.
  function specFrag(spec) {
    if (spec === '') return '';
    if (spec === '%d' || spec === '%u') return '-?\\d+';
    const f = spec.match(/^%\.(\d+)f$/);
    if (f) return `-?\\d+\\.\\d{${f[1]}}`;
    throw new Error(
      `SAVE-PROTOCOL CONTRACT: unhandled printf spec "${spec}" — extend specFrag().`,
    );
  }

  const SAMPLE_NOW_MS = 1_700_000_123_456;
  const emptyExport = () => buildLiveCsv([], SAMPLE_NOW_MS).split('\n');

  // ── CSV: integrity marker ───────────────────────────────────────────────
  test('CSV: the integrity marker is verbatim firmware SD_LOGGER_INTEGRITY_LINE', () => {
    const sd = readFw('core/sd_logger.c');
    const fwMarker = cStr(
      locate(
        sd,
        /#define\s+SD_LOGGER_INTEGRITY_LINE\s+("(?:[^"\\]|\\.)*")/,
        'SD_LOGGER_INTEGRITY_LINE in core/sd_logger.c',
      )[1],
    );
    const liveMarker = `${emptyExport()[0]}\n`;
    assert.strictEqual(
      liveMarker,
      fwMarker,
      'live_csv.mjs LIVE_INTEGRITY_MARKER has drifted from the firmware marker (version bump?)',
    );
  });

  // ── CSV: column header ─────────────────────────────────────────────────
  test('CSV: the GPS+GSR column header equals firmware BIOMAP_CSV_COLS_GPS_GSR_PROD', () => {
    const cfg = readFw('core/biomap_config.h');
    const line = logicalLine(cfg, /#define\s+BIOMAP_CSV_COLS_GPS_GSR_PROD\b/);
    if (!line) {
      assert.fail(
        'SAVE-PROTOCOL CONTRACT: BIOMAP_CSV_COLS_GPS_GSR_PROD not found in ' +
          'biomap_config.h — reconcile live_csv.mjs LIVE_CSV_COLUMNS.',
      );
    }
    const fwCols = cStr(line);
    const liveCols = `${emptyExport()[4]}\n`;
    assert.strictEqual(
      liveCols,
      fwCols,
      'live_csv.mjs LIVE_CSV_COLUMNS has drifted from the firmware GPS+GSR schema',
    );
  });

  // ── GSR: the highest reading the device treats as real skin ───────────
  test('GSR: GSR_CONST.GSR_VALID_MAX_US equals firmware GSR_VALID_MAX_NS', () => {
    const m = locate(
      readFw('core/gsr_sensor.h'),
      /#define\s+GSR_VALID_MAX_NS\s+([\d.]+)f?/,
      'GSR_VALID_MAX_NS in core/gsr_sensor.h',
    );
    assert.strictEqual(
      global.GSR_CONST.GSR_VALID_MAX_US * 1000,
      parseFloat(m[1]),
      'constants.mjs GSR_VALID_MAX_US no longer matches firmware GSR_VALID_MAX_NS',
    );
  });

  // ── CSV: per-row number formatting ────────────────────────────────────
  test("CSV: a valid-fix row matches biomap_format_gps_row()'s printf layout", () => {
    const fmt = readFw('core/biomap_format.c');
    const fn = locate(
      fmt,
      /int\s+biomap_format_gps_row\s*\([\s\S]*?\n\}/,
      'biomap_format_gps_row() in biomap_format.c',
    )[0];
    // The valid-fix row ("%.2f,%.7f,%.7f,%.1f,%.1f,%d,%d,%s,%s,%.1f,%.1f")
    // takes speed_kts and course_deg as strings, each formatted on its own
    // (and left empty when unknown — which the BLE wire can't signal: speed
    // and course arrive as 0, not NaN, so live always has both). Substitute
    // those two formatters' precision back into the row's %s slots.
    const fieldSpec = (name) =>
      cStr(
        locate(
          fn,
          new RegExp(`snprintf\\(${name},[^,]+,\\s*("(?:[^"\\\\]|\\\\.)*")`),
          `the ${name} snprintf format in biomap_format_gps_row()`,
        )[1],
      );
    const velSpecs = [fieldSpec('speed'), fieldSpec('course')];
    const fwSpecs = cStr(
      locate(
        fn,
        /snprintf\([^,]+,[^,]+,\s*("%\.2f,%\.7f(?:[^"\\]|\\.)*")/,
        'the valid-fix snprintf format in biomap_format_gps_row()',
      )[1],
    )
      .split(',')
      .map((s) => (s === '%s' ? velSpecs.shift() : s));
    assert.strictEqual(
      fwSpecs.length,
      11,
      'firmware valid-fix row is 11 columns',
    );

    const row = buildLiveCsv(
      [
        {
          timestamp: 0.3,
          valid: true,
          lat: 51.5074,
          lon: -0.1278,
          hdop: 1.2,
          pdop: 1.8,
          sats: 9,
          fixType: 3,
          speedKts: 3.4,
          courseDeg: 270,
          gsrRaw: 1234.5,
          hacc: 2.5,
        },
      ],
      SAMPLE_NOW_MS,
    ).split('\n')[5];

    // Every column must match the firmware spec's precision exactly.
    const re = new RegExp(`^${fwSpecs.map(specFrag).join(',')}$`);
    assert.match(
      row,
      re,
      `live valid-fix row "${row}" no longer matches firmware specs ${JSON.stringify(fwSpecs)}`,
    );
  });

  test("CSV: a no-fix row matches biomap_format_gps_row()'s empty-GPS-columns branch", () => {
    const fmt = readFw('core/biomap_format.c');
    const fn = locate(
      fmt,
      /int\s+biomap_format_gps_row\s*\([\s\S]*?\n\}/,
      'biomap_format_gps_row() in biomap_format.c',
    )[0];
    // The no-fix branch: "%.2f,,,,,,,,,%.1f," — timestamp + gsr_raw only.
    const fwSpecs = cStr(
      locate(
        fn,
        /snprintf\([^,]+,[^,]+,\s*("%\.2f,,+[^"]*")/,
        'the no-fix snprintf format in biomap_format_gps_row()',
      )[1],
    ).split(',');

    const row = buildLiveCsv(
      [
        {
          timestamp: 12.6,
          valid: false,
          lat: NaN,
          lon: NaN,
          hdop: 99.9,
          pdop: 99.9,
          sats: 0,
          fixType: 1,
          speedKts: 0,
          courseDeg: 0,
          gsrRaw: 800,
        },
      ],
      SAMPLE_NOW_MS,
    ).split('\n')[5];

    const re = new RegExp(`^${fwSpecs.map(specFrag).join(',')}$`);
    assert.match(
      row,
      re,
      `live no-fix row "${row}" no longer matches firmware specs ${JSON.stringify(fwSpecs)}`,
    );
  });

  // ── CSV: metadata header prefixes ────────────────────────────────────
  test('CSV: the metadata header lines match firmware core/biomap_session.c', () => {
    const sess = readFw('core/biomap_session.c');
    locate(
      sess,
      /"# RecordingStartTime:%lu\\n"/,
      '"# RecordingStartTime:" line in core/biomap_session.c',
    );
    locate(
      sess,
      /"# DeviceName:%s\\n"/,
      '"# DeviceName:" line in core/biomap_session.c',
    );
    // Firmware and HardwareAddress (docs/csv_schema.md): kept verbatim
    // with the other device lines, so exports carry them over.
    locate(
      sess,
      /"# Firmware:%s\\n"/,
      '"# Firmware:" line in core/biomap_session.c',
    );
    locate(
      sess,
      /"# HardwareAddress:%s\\n"/,
      '"# HardwareAddress:" line in core/biomap_session.c',
    );
    // Mode: each mode's name comes from biomap_mode_name(); the live save
    // uses the Live Stream one, and the parser's "no GSR" mode is GPS + RF.
    locate(sess, /"# Mode:%s\\n"/, '"# Mode:" line in core/biomap_session.c');
    const fmt = readFw('core/biomap_format.c');
    const modeName = (mode) =>
      locate(
        fmt,
        new RegExp(`case\\s+${mode}:\\s*return\\s+"([^"]*)";`),
        `${mode}'s name in biomap_mode_name() (core/biomap_format.c)`,
      )[1];
    assert.strictEqual(
      global.GSR_CONST.GPS_RF_MODE,
      modeName('BioMapModeGpsOnly'),
      'constants.mjs GPS_RF_MODE no longer matches the firmware mode name',
    );

    const lines = emptyExport();
    assert.match(lines[1], /^# RecordingStartTime:\d+$/);
    assert.match(lines[2], /^# DeviceName:/);
    assert.strictEqual(
      lines[3],
      `# Mode:${modeName('BioMapModeLiveStream')}`,
      'live_csv.mjs Mode line no longer matches the firmware Live Stream name',
    );
  });

  // ── CSV: the "# End" trailer token layout ────────────────────────────
  test('CSV: the "# End" trailer token order matches sd_logger_write_trailer()', () => {
    const sd = readFw('core/sd_logger.c');
    const endFmt = cStr(
      locate(
        sd,
        /("# End rows:[^"]*\\n")/,
        'the "# End" trailer format in core/sd_logger.c',
      )[1],
    ).trimEnd();
    // "# End rows:%lu bytes:%lu crc32:%08lx %soverflows:%lu flush_fails:%lu"
    // The bare "%s" slot is where end_time_tok ("end_time:%lu ") is spliced.
    const fwTokens = [];
    for (let part of endFmt.replace(/^# End\s+/, '').split(/\s+/)) {
      if (part.startsWith('%s')) {
        fwTokens.push('end_time');
        part = part.slice(2);
      }
      const m = part.match(/^([a-z0-9_]+):/);
      if (m) fwTokens.push(m[1]);
    }
    assert.deepStrictEqual(
      fwTokens,
      ['rows', 'bytes', 'crc32', 'end_time', 'overflows', 'flush_fails'],
      'firmware trailer token list changed — update this expectation and live_csv.mjs',
    );
    // crc32:%08lx  →  lower-case, zero-padded to 8 hex digits
    assert.ok(
      /crc32:%08lx/.test(endFmt),
      'firmware crc32 token is still %08lx (lower hex, width 8)',
    );

    const trailer = buildLiveCsv(
      [
        {
          timestamp: 0,
          valid: false,
          lat: NaN,
          lon: NaN,
          hdop: 99.9,
          pdop: 99.9,
          sats: 0,
          fixType: 1,
          speedKts: 0,
          courseDeg: 0,
          gsrRaw: 1,
        },
      ],
      SAMPLE_NOW_MS,
    )
      .trimEnd()
      .split('\n')
      .pop();
    const liveTokens = [
      ...trailer.replace(/^# End\s+/, '').matchAll(/([a-z0-9_]+):/g),
    ].map((m) => m[1]);
    assert.deepStrictEqual(
      liveTokens,
      fwTokens,
      `live trailer "${trailer}" token order no longer matches the firmware trailer`,
    );
    assert.match(
      trailer,
      /crc32:[0-9a-f]{8}(?:\s|$)/,
      'live trailer crc32 must be 8 lower-case hex digits, like the firmware %08lx',
    );
  });

  // ── CSV: a full round-trip still verifies ────────────────────────────
  test('CSV: buildLiveCsv output parses + integrity-verifies through GSRCSVParser', () => {
    const packets = [];
    for (let i = 0; i < 12; i++) {
      packets.push({
        timestamp: i * 0.3,
        valid: i % 4 !== 0,
        lat: i % 4 !== 0 ? 51.5 + i * 1e-4 : NaN,
        lon: i % 4 !== 0 ? -0.12 + i * 1e-4 : NaN,
        hdop: 1.1,
        pdop: 1.7,
        sats: 8,
        fixType: 3,
        speedKts: 1.5,
        courseDeg: 42,
        hacc: 1.5,
        gsrRaw: 1000 + i,
      });
    }
    const result = GSRCSVParser.parse(buildLiveCsv(packets, SAMPLE_NOW_MS));
    assert.strictEqual(
      result.integrity.status,
      'verified',
      result.integrity.detail,
    );
    assert.strictEqual(result.raw.length, packets.length);
  });

  // ── CSV: Cardputer motion columns parse cleanly without colliding ────
  test('CSV: Cardputer BIOMAP_CSV_COLS_MOTION spliced into GPS+GSR and GSR Only headers parses cleanly', () => {
    const cfg = readFw('core/biomap_config.h');
    const motionCols = cStr(
      locate(
        cfg,
        /#define\s+BIOMAP_CSV_COLS_MOTION\s+("(?:[^"\\]|\\.)*")/,
        'BIOMAP_CSV_COLS_MOTION in core/biomap_config.h',
      )[1],
    );
    const splice = (prodName, fullName) => {
      const prod = cStr(
        logicalLine(cfg, new RegExp(`#define\\s+${prodName}\\b`)),
      );
      const full = cStr(
        logicalLine(cfg, new RegExp(`#define\\s+${fullName}\\b`)),
      );
      const own = prod.length - 1;
      return full.slice(0, own) + motionCols + full.slice(own);
    };

    const gpsMotionHdr = splice(
      'BIOMAP_CSV_COLS_GPS_GSR_PROD',
      'BIOMAP_CSV_COLS_GPS_GSR_DEBUG',
    );
    const gpsCsv =
      '# RecordingStartTime:1700000000\n# DeviceName:Cardputer\n# Mode:GPS + GSR\n' +
      gpsMotionHdr +
      '0.00,51.5074000,-0.1278000,0.9,1.3,12,3,2.50,180.0,4200.0,2.4,-12,34,-1027,0.25,-1.50,12.75,' +
      '100,0,0,0,998.5,2,0,0,15,512,1024,0,0,1,0,22,4.50\n' +
      // A row with no new GPS fix, after the motion sensor's memory
      // overflowed: empty GPS and empty motion cells.
      '0.10,,,,,,,,,4210.0,,,,,,,,0,0,0,0,998.5,2,0,0,15,600,1024,0,0,1,0,22,4.50\n';
    const gpsParsed = GSRCSVParser.parse(gpsCsv);
    assert.strictEqual(gpsParsed.raw.length, 2);
    assert.strictEqual(gpsParsed.raw[0].val, 4.2);
    assert.strictEqual(gpsParsed.raw[0].lat, 51.5074);
    assert.strictEqual(gpsParsed.raw[0].hacc, 2.4);
    assert.strictEqual(gpsParsed.raw[1].val, 4.21);
    assert.ok(Number.isNaN(gpsParsed.raw[1].lat));

    const gsrMotionHdr = splice(
      'BIOMAP_CSV_COLS_GSR_ONLY_PROD',
      'BIOMAP_CSV_COLS_GSR_ONLY_PROD',
    );
    const gsrCsv =
      '# RecordingStartTime:1700000000\n# DeviceName:Cardputer\n# Mode:GSR Only\n' +
      gsrMotionHdr +
      '0.00,5000.0,0,0,-1000,0.00,0.00,0.00\n' +
      '0.10,5100.0,,,,,,\n';
    const gsrParsed = GSRCSVParser.parse(gsrCsv);
    assert.strictEqual(gsrParsed.raw.length, 2);
    assert.strictEqual(gsrParsed.raw[0].val, 5.0);
    assert.strictEqual(gsrParsed.raw[1].val, 5.1);
  });

  // ── WIRE: the 49-byte BLE packet ────────────────────────────────────
  test('WIRE: live_binary_parser.mjs field offsets + size match firmware bt_stream_pack_packet() (core/biomap_format.{c,h})', () => {
    const btc = readFw('core/biomap_format.c');
    const bth = readFw('core/biomap_format.h');
    const parser = readLive('live_binary_parser.mjs');

    // Packet size.
    const fwSize = Number(
      locate(
        bth,
        /#define\s+BT_STREAM_PACKET_SIZE\s+(\d+)/,
        'BT_STREAM_PACKET_SIZE in core/biomap_format.h',
      )[1],
    );
    const jsSize = Number(
      locate(
        parser,
        /\bPACKET_SIZE\s*=\s*(\d+)/,
        'PACKET_SIZE in live_binary_parser.mjs',
      )[1],
    );
    assert.strictEqual(jsSize, fwSize, 'wire packet size drifted');

    // Magic bytes (out[0]/out[1] = 0x..).
    const fwMagic = [];
    for (const m of btc.matchAll(/out\[([01])\]\s*=\s*0x([0-9a-fA-F]+)/g))
      fwMagic[Number(m[1])] = parseInt(m[2], 16);
    const jsMagic = [
      Number(
        locate(
          parser,
          /MAGIC_0\s*=\s*(0x[0-9a-fA-F]+)/,
          'MAGIC_0 in live_binary_parser.mjs',
        )[1],
      ),
      Number(
        locate(
          parser,
          /MAGIC_1\s*=\s*(0x[0-9a-fA-F]+)/,
          'MAGIC_1 in live_binary_parser.mjs',
        )[1],
      ),
    ];
    assert.deepStrictEqual(jsMagic, fwMagic, 'wire magic bytes drifted');

    // Every packed-field byte offset on the firmware side: memcpy(out + N, …)
    // plus the trailing single-byte out[N] = … stores. Drop 0/1 (magic,
    // asserted above).
    const fwOffsets = new Set();
    for (const m of btc.matchAll(/memcpy\(out\s*\+\s*(\d+)\s*,/g))
      fwOffsets.add(Number(m[1]));
    for (const m of btc.matchAll(/\bout\[(\d+)\]\s*=/g))
      fwOffsets.add(Number(m[1]));
    fwOffsets.delete(0);
    fwOffsets.delete(1);

    // Parser side: DataView getter → byte width, keyed by offset.
    const WIDTH = {
      getUint8: 1,
      getInt8: 1,
      getUint16: 2,
      getInt16: 2,
      getUint32: 4,
      getInt32: 4,
      getFloat32: 4,
      getFloat64: 8,
    };
    const jsFields = [...parser.matchAll(/view\.(get\w+)\((\d+)/g)]
      .map((m) => ({ off: Number(m[2]), w: WIDTH[m[1]] }))
      .sort((a, b) => a.off - b.off);
    for (const f of jsFields) {
      assert.ok(
        f.w,
        `live_binary_parser.mjs uses an unmapped DataView getter at offset ${f.off}`,
      );
    }

    assert.deepStrictEqual(
      [...new Set(jsFields.map((f) => f.off))].sort((a, b) => a - b),
      [...fwOffsets].sort((a, b) => a - b),
      'wire field byte offsets no longer match firmware bt_stream_pack_packet()',
    );

    // Parser fields must tile the packet contiguously from byte 2 (after the
    // magic pair) to PACKET_SIZE — this catches a field type/size change
    // that keeps the same start offset.
    let cursor = 2;
    for (const f of jsFields) {
      assert.strictEqual(
        f.off,
        cursor,
        `live_binary_parser.mjs field at offset ${f.off} leaves a gap/overlap (expected ${cursor})`,
      );
      cursor += f.w;
    }
    assert.strictEqual(
      cursor,
      jsSize,
      'live_binary_parser.mjs fields do not fill the packet exactly',
    );
  });
}
