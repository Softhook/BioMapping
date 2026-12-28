const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

/**
 * Build a minimal valid JPEG ArrayBuffer containing an EXIF APP1 block with
 * DateTimeOriginal, optional OffsetTimeOriginal, and optional GPS `{ lat, lon }`.
 */
function buildSyntheticJpegExif(dateStr, offsetStr = null, gps = null) {
  const te = new TextEncoder();
  const dateBytes = te.encode(`${dateStr}\0`); // 20 bytes
  const offsetBytes = offsetStr ? te.encode(`${offsetStr}\0`) : null;

  const ifd0EntryCount = gps ? 2 : 1;
  const exifEntryCount = offsetBytes ? 2 : 1;
  const ifd0Offset = 8;
  const exifIfdOffset = ifd0Offset + 2 + ifd0EntryCount * 12 + 4;
  const gpsIfdOffset = exifIfdOffset + 2 + exifEntryCount * 12 + 4;
  const payloadOffset = gpsIfdOffset + (gps ? 2 + 4 * 12 + 4 : 0);
  const dateOff = payloadOffset;
  const offStrOff = dateOff + dateBytes.length;
  const latOff = offStrOff + (offsetBytes ? offsetBytes.length : 0);
  const lonOff = latOff + 24;
  const tiffLen = gps ? lonOff + 24 : latOff;

  // JPEG: SOI (2) + APP1 marker (2) + segLen (2) + "Exif\0\0" (6) + TIFF + EOI (2)
  const totalLen = 2 + 2 + 2 + 6 + tiffLen + 2;
  const buf = new ArrayBuffer(totalLen);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  view.setUint16(0, 0xffd8, false); // SOI
  view.setUint16(2, 0xffe1, false); // APP1
  view.setUint16(4, 2 + 6 + tiffLen, false); // segLen
  bytes.set(te.encode('Exif\0\0'), 6);

  const t = 12; // tiffStart
  bytes[t] = 0x49; // 'I'
  bytes[t + 1] = 0x49; // 'I'
  view.setUint16(t + 2, 42, true);
  view.setUint32(t + 4, ifd0Offset, true);

  // IFD0
  let p = t + ifd0Offset;
  view.setUint16(p, ifd0EntryCount, true);
  p += 2;
  view.setUint16(p, 0x8769, true); // ExifIFD
  view.setUint16(p + 2, 4, true);
  view.setUint32(p + 4, 1, true);
  view.setUint32(p + 8, exifIfdOffset, true);
  p += 12;
  if (gps) {
    view.setUint16(p, 0x8825, true); // GPSIFD
    view.setUint16(p + 2, 4, true);
    view.setUint32(p + 4, 1, true);
    view.setUint32(p + 8, gpsIfdOffset, true);
    p += 12;
  }
  view.setUint32(p, 0, true);

  // ExifIFD
  p = t + exifIfdOffset;
  view.setUint16(p, exifEntryCount, true);
  p += 2;
  view.setUint16(p, 0x9003, true); // DateTimeOriginal
  view.setUint16(p + 2, 2, true);
  view.setUint32(p + 4, dateBytes.length, true);
  view.setUint32(p + 8, dateOff, true);
  p += 12;
  if (offsetBytes) {
    view.setUint16(p, 0x9011, true); // OffsetTimeOriginal
    view.setUint16(p + 2, 2, true);
    view.setUint32(p + 4, offsetBytes.length, true);
    view.setUint32(p + 8, offStrOff, true);
    p += 12;
  }
  view.setUint32(p, 0, true);

  bytes.set(dateBytes, t + dateOff);
  if (offsetBytes) bytes.set(offsetBytes, t + offStrOff);

  if (gps) {
    const toDms = (deg) => {
      const a = Math.abs(deg);
      const d = Math.floor(a);
      const m = Math.floor((a - d) * 60);
      return [
        [d, 1],
        [m, 1],
        [Math.round(((a - d) * 60 - m) * 60 * 100), 100],
      ];
    };
    const writeDms = (off, dms) => {
      for (let i = 0; i < 3; i++) {
        view.setUint32(t + off + i * 8, dms[i][0], true);
        view.setUint32(t + off + i * 8 + 4, dms[i][1], true);
      }
    };
    p = t + gpsIfdOffset;
    view.setUint16(p, 4, true);
    p += 2;
    const gpsEntries = [
      [0x0001, 2, 2, gps.lat < 0 ? 'S' : 'N'],
      [0x0002, 5, 3, latOff],
      [0x0003, 2, 2, gps.lon < 0 ? 'W' : 'E'],
      [0x0004, 5, 3, lonOff],
    ];
    for (const [tag, type, count, val] of gpsEntries) {
      view.setUint16(p, tag, true);
      view.setUint16(p + 2, type, true);
      view.setUint32(p + 4, count, true);
      if (typeof val === 'string') bytes[p + 8] = val.charCodeAt(0);
      else view.setUint32(p + 8, val, true);
      p += 12;
    }
    view.setUint32(p, 0, true);
    writeDms(latOff, toDms(gps.lat));
    writeDms(lonOff, toDms(gps.lon));
  }

  view.setUint16(totalLen - 2, 0xffd9, false); // EOI
  return buf;
}

/**
 * Build a minimal valid MP4/M4A ArrayBuffer with `ftyp` + `moov` -> `mvhd` v0.
 */
function buildSyntheticM4a(
  utcEpochSec,
  durationSec = 14,
  modEpochSec = utcEpochSec,
) {
  const MP4_EPOCH_OFFSET_S = 2082844800;
  const ftypSize = 16;
  const mvhdSize = 36; // 8-byte header + 28-byte payload
  const moovSize = 8 + mvhdSize;
  const buf = new ArrayBuffer(ftypSize + moovSize);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  const te = new TextEncoder();

  // ftyp
  view.setUint32(0, ftypSize, false);
  bytes.set(te.encode('ftypM4A '), 4);

  // moov
  const moovOff = ftypSize;
  view.setUint32(moovOff, moovSize, false);
  bytes.set(te.encode('moov'), moovOff + 4);

  // mvhd (version 0)
  const mvhdOff = moovOff + 8;
  view.setUint32(mvhdOff, mvhdSize, false);
  bytes.set(te.encode('mvhd'), mvhdOff + 4);
  const payload = mvhdOff + 8;
  view.setUint8(payload, 0); // version 0
  view.setUint32(payload + 4, utcEpochSec + MP4_EPOCH_OFFSET_S, false);
  view.setUint32(
    payload + 8,
    modEpochSec ? modEpochSec + MP4_EPOCH_OFFSET_S : 0,
    false,
  );
  view.setUint32(payload + 12, 1000, false); // timescale = 1000 Hz
  view.setUint32(payload + 16, Math.round(durationSec * 1000), false);

  return buf;
}

const WALK_START = Date.UTC(2026, 11, 14, 10, 0, 0) / 1000;

/** A walk straight north for `seconds`, one point a second, with no media. */
function makeTrack({ seconds = 600, start = WALK_START } = {}) {
  const raw = Array.from({ length: seconds + 1 }, (_, t) => ({
    time: t,
    lat: 51.5 + t * 0.00001,
    lon: -0.1,
    val: 2 + t / 1000,
    origIdx: t,
  }));
  return {
    id: 't1',
    name: 'walk.csv',
    mediaItems: [],
    mediaOffsetSec: 0,
    mediaHidden: false,
    analyzer: {
      recordingStartTime: start,
      raw,
      findClosestIndex: (t) => Math.round(t),
      readingAt: (i) => i,
      getCoordinates: (t) => raw[Math.round(t)],
      formatClockTime: (t) => `clock ${Math.round(t)}`,
    },
  };
}

/** A photo file; its time is `exif` ("2026:12:14 10:05:00") or its name. */
function photoFile(name, exif = null, zone = '+00:00', size = 5000) {
  const buf = exif ? buildSyntheticJpegExif(exif, zone) : new ArrayBuffer(8);
  return {
    name,
    size,
    type: 'image/jpeg',
    lastModified: 1700000000000,
    arrayBuffer: async () => buf,
  };
}

/** A voice note that started at `startEpoch`. */
function voiceFile(name, startEpoch, durationSec) {
  const end = startEpoch + durationSec;
  const buf = buildSyntheticM4a(end, durationSec, end);
  return {
    name,
    size: 4000 + durationSec,
    type: 'audio/mp4',
    lastModified: 1700000000000,
    arrayBuffer: async () => buf,
  };
}

const model = () => import('../../src/media/track_media.mjs');
const files = () => import('../../src/media/media_files.mjs');

/** Read files and put them on the track, as the app does. */
async function add(track, list) {
  const { readMediaFiles, attachMediaItems } = await files();
  const read = await readMediaFiles(list, { known: track.mediaItems });
  return { ...read, added: attachMediaItems(track, read.items, null) };
}

describe('When a photo or voice note was made', () => {
  it('reads the time and time zone of a photo', async () => {
    const { parseJpegExif } = await import('../../src/media/exif_reader.mjs');
    const res = parseJpegExif(
      buildSyntheticJpegExif('2026:12:14 11:30:15', '+01:00'),
    );
    assert.equal(res.wallEpoch, Date.UTC(2026, 11, 14, 11, 30, 15) / 1000);
    assert.equal(res.utcEpoch, Date.UTC(2026, 11, 14, 10, 30, 15) / 1000);
  });

  it('works out when a voice note started, however the recorder dates it', async () => {
    const { extractAudioTimestamp } = await import(
      '../../src/media/audio_time_reader.mjs'
    );
    const at = Date.UTC(2026, 11, 14, 10, 32, 0) / 1000;
    const startOf = (durationSec, modified) => {
      const res = extractAudioTimestamp(
        buildSyntheticM4a(at, durationSec, modified),
        'My recording.m4a',
      );
      assert.equal(res.source, 'mvhd');
      assert.equal(res.durationSec, durationSec);
      return res.utcEpoch;
    };
    assert.equal(startOf(18.5, at), at - 18.5, 'dated when it finished');
    assert.equal(startOf(60, at + 60), at, 'dated when it started');
    assert.equal(startOf(4, at + 2), at - 4, 'finished, then saved 2 s later');
  });

  it('reads the time in a file name, with or without milliseconds', async () => {
    const { parseFilenameTimestamp } = await import(
      '../../src/media/audio_time_reader.mjs'
    );
    const want = Date.UTC(2026, 11, 14, 10, 55, 12) / 1000;
    for (const name of [
      'Recording_20261214_105512.m4a',
      'Voice 261214_105512.m4a',
      'PXL_20261214_105512123.jpg',
      'IMG_20261214_105512123_HDR.jpg',
    ]) {
      assert.equal(parseFilenameTimestamp(name)?.wallEpoch, want, name);
    }
    assert.equal(parseFilenameTimestamp('IMG_0042.jpg'), null);
  });

  it('finds the header of a long recording without reading the sound', async () => {
    const { readMp4Header, parseMp4CreationTime } = await import(
      '../../src/media/audio_time_reader.mjs'
    );
    const small = new Uint8Array(buildSyntheticM4a(WALK_START, 14));
    const sound = new Uint8Array(3_000_000);
    new DataView(sound.buffer).setUint32(0, sound.length, false);
    sound.set(new TextEncoder().encode('mdat'), 4);
    // ftyp, then the sound, then moov: how phones write it.
    const blob = new Blob([small.slice(0, 16), sound, small.slice(16)]);
    let bytesRead = 0;
    const file = {
      size: blob.size,
      slice: (a, b) => {
        const part = blob.slice(a, b);
        bytesRead += part.size;
        return part;
      },
    };
    const header = await readMp4Header(file);
    assert.equal(parseMp4CreationTime(header).utcEpoch, WALK_START);
    assert.ok(bytesRead < 1000, `read ${bytesRead} bytes`);
    assert.equal(await readMp4Header(new Blob(['not a recording'])), null);
  });

  it('takes a photo with no time zone as local time', async () => {
    // The phone and this computer both said 10:05 when it was taken.
    const start = new Date(2026, 6, 14, 10, 0, 0).getTime() / 1000;
    const track = makeTrack({ start });
    const { added } = await add(track, [
      photoFile('a.jpg', '2026:07:14 10:05:00', null),
    ]);
    assert.equal(added[0].time, 300);
  });

  it('takes a photo with a time zone at its word', async () => {
    // Taken at 10:05 British Summer Time (09:05 UTC), an hour before the walk.
    // The same digits read as UTC would fall 5 minutes into it.
    const start = Date.UTC(2026, 6, 14, 10, 0, 0) / 1000;
    const track = makeTrack({ start });
    const photo = photoFile('a.jpg', '2026:07:14 10:05:00', '+01:00');
    const { added, items } = await add(track, [photo]);
    assert.equal(added[0].matched, false);
    assert.equal(added[0].sourceTimeEpoch, start - 55 * 60);

    const { matchTrackForMedia } = await model();
    assert.equal(matchTrackForMedia([track], items[0].times), null);
  });
});

describe('Where it goes on the walk', () => {
  it('offers a whole-hour move only when nothing fits by its own clock', async () => {
    const { suggestHourOffset, setTrackMediaOffset } = await model();
    const late = [
      photoFile('b.jpg', '2026:12:14 11:05:00'),
      photoFile('c.jpg', '2026:12:14 11:06:00'),
    ];
    const track = makeTrack();
    await add(track, late);
    const hours = suggestHourOffset(track);
    assert.equal(hours.shiftHours, -1);
    assert.equal(hours.wouldMatch, 2);
    setTrackMediaOffset(track, hours.shiftSec);
    assert.deepEqual(
      track.mediaItems.map((m) => m.time),
      [300, 360],
    );
    assert.equal(suggestHourOffset(track), null, 'nothing left to fix');

    const mixed = makeTrack();
    await add(mixed, [photoFile('a.jpg', '2026:12:14 10:05:00'), ...late]);
    assert.equal(
      suggestHourOffset(mixed),
      null,
      'one fits, so the clocks agree: the others are from another time',
    );
  });

  it('keeps a voice note that was already running when the walk started', async () => {
    const track = makeTrack();
    const { added } = await add(track, [
      voiceFile('early.m4a', WALK_START - 40, 60),
      voiceFile('finished_just_before.m4a', WALK_START - 25, 20),
      voiceFile('gone.m4a', WALK_START - 100, 60),
    ]);
    const early = added.find((m) => m.name === 'early.m4a');
    assert.equal(early.matched, true);
    assert.equal(early.time, 0);
    assert.equal(early.leadSec, 40);
    assert.equal(
      added.find((m) => m.name === 'finished_just_before.m4a').matched,
      false,
      'finished 5 s before the walk began: must not match with leadSec > durationSec',
    );
    assert.equal(added.find((m) => m.name === 'gone.m4a').matched, false);
  });

  it('drops a pin on the near leg of a there-and-back walk', async () => {
    const { snapLatLngToTrackTime } = await model();
    const route = [];
    for (let t = 0; t <= 1200; t += 10) {
      const along = t <= 600 ? t : 1200 - t;
      route.push({ time: t, lat: 51.5 + (along / 600) * 0.005, lon: -0.1 });
    }
    const at = 51.5 + (360 / 600) * 0.005; // passed at 360 s and at 840 s
    const snap = (nearTime) =>
      snapLatLngToTrackTime(at, -0.1, nearTime, null, route).time;
    assert.equal(snap(300), 360);
    assert.equal(snap(900), 840);
  });

  it('moves the others like the one put right, and leaves hand-moved ones', async () => {
    const m = await model();
    const track = makeTrack();
    const { added } = await add(track, [
      photoFile('a.jpg', '2026:12:14 10:01:00'),
      photoFile('b.jpg', '2026:12:14 10:02:00'),
      photoFile('c.jpg', '2026:12:14 10:03:00'),
      photoFile('no_time.jpg'),
    ]);
    const [a, b, c] = added;
    const free = added[3];
    free.sourceTimeEpoch = null;
    m.setMediaItemTime(track, free.id, 400);
    m.setMediaItemTime(track, c.id, 200); // put right by hand earlier
    m.setMediaItemTime(track, a.id, 70);
    m.setMediaItemTime(track, a.id, 74); // two drags count as one move
    assert.deepEqual(m.unmovedItems(track), [b]);

    m.moveOthersLike(track, a.id);
    assert.deepEqual(
      [a, b, c, free].map((x) => x.time),
      [74, 134, 200, 400],
    );
    assert.equal(track.mediaOffsetSec, 14);
    assert.equal(m.isMoved(a), false);

    const before = m.timingOf(b);
    m.setMediaItemTime(track, b.id, 10);
    m.restoreTiming(track, b.id, before);
    assert.equal(b.time, 134, 'undo');
  });

  it('says how far off something is, in words', async () => {
    const { describeItemTime } = await model();
    const track = makeTrack();
    const { added } = await add(track, [
      photoFile('on.jpg', '2026:12:14 10:05:00'),
      photoFile('after.jpg', '2026:12:14 12:20:00'),
      photoFile('before.jpg', '2026:12:10 10:00:00'),
      { ...photoFile('copied.jpg'), lastModified: (WALK_START + 60) * 1000 },
    ]);
    const say = (name, opts) =>
      describeItemTime(
        track,
        added.find((m) => m.name === name),
        opts,
      );
    assert.equal(say('on.jpg'), 'clock 300');
    assert.equal(say('after.jpg'), '2h 10m after the walk');
    assert.equal(say('after.jpg', { brief: true }), '2h 10m after');
    assert.equal(say('before.jpg'), '4 days before the walk');
    assert.equal(say('copied.jpg'), 'clock 60 (file date)');
  });
});

describe('Files in and out', () => {
  it('skips files it has and files it cannot read, and adds the rest', async () => {
    const { isMediaFile, isUnsupportedHeicFile } = await files();
    const track = makeTrack();
    const good = photoFile('good.jpg', '2026:12:14 10:05:00');
    const bad = {
      ...photoFile('bad.jpg'),
      arrayBuffer: async () => {
        throw new Error('gone');
      },
    };
    const first = await add(track, [bad, good]);
    assert.deepEqual(first.unreadable, ['bad.jpg']);
    assert.equal(first.added.length, 1);
    const again = await add(track, [good]);
    assert.equal(again.duplicates, 1);
    assert.equal(track.mediaItems.length, 1);

    assert.equal(isUnsupportedHeicFile({ name: 'IMG_1.HEIC', type: '' }), true);
    assert.equal(isMediaFile({ name: 'walk.csv', type: 'text/csv' }), false);
  });

  it('comes back from a project the same, and still knows its own files', async () => {
    const JSZip = require('jszip');
    const { serializeTrackMediaForZip, restoreTrackMediaFromZip } =
      await files();
    const { renameMediaItem, setMediaItemTime, setTrackMediaOffset } =
      await model();
    const track = makeTrack();
    const photo = photoFile('bridge view.jpg', '2026:12:14 10:02:00');
    const { added } = await add(track, [
      photo,
      voiceFile('note.m4a', WALK_START + 180, 14),
    ]);
    for (const m of added) m.blob = new Blob(['data'], { type: m.mime });
    setTrackMediaOffset(track, -12);
    setMediaItemTime(track, added[0].id, 112);
    added[0].directionDeg = 90;
    renameMediaItem(added[0], 'Tower Bridge');

    const zip = new JSZip();
    const { fields, failed } = await serializeTrackMediaForZip(
      track,
      '01_walk',
      zip,
    );
    assert.deepEqual(failed, []);
    assert.equal(
      fields.media.find((m) => m.type === 'photo').file,
      'media/01_walk/photos/001_bridge_view.jpg',
    );
    const reopened = await JSZip.loadAsync(
      await zip.generateAsync({ type: 'uint8array' }),
    );
    const back = makeTrack();
    const lost = await restoreTrackMediaFromZip(
      back,
      JSON.parse(JSON.stringify(fields)),
      reopened,
    );
    assert.deepEqual(lost, []);
    assert.equal(back.mediaOffsetSec, -12);
    const [p, v] = back.mediaItems;
    assert.deepEqual(
      [p.name, p.label, p.time, p.directionDeg],
      ['bridge view.jpg', 'Tower Bridge', 112, 90],
    );
    assert.deepEqual([v.name, v.time, v.durationSec], ['note.m4a', 168, 14]);
    assert.equal(v.label, '');
    assert.equal(
      (await add(back, [photo])).duplicates,
      1,
      'a renamed photo is still known by its file',
    );
  });

  it('loses only the item that cannot be saved or opened', async () => {
    const JSZip = require('jszip');
    const { serializeTrackMediaForZip, restoreTrackMediaFromZip } =
      await files();
    const track = makeTrack();
    const { added } = await add(track, [
      photoFile('moved_away.jpg', '2026:12:14 10:02:00', '+00:00', 1),
      photoFile('fine.jpg', '2026:12:14 10:03:00', '+00:00', 2),
      photoFile('damaged.jpg', '2026:12:14 10:04:00', '+00:00', 3),
    ]);
    Object.defineProperty(added[2], 'type', {
      get() {
        throw new Error('damaged');
      },
    });
    added[0].blob = {
      arrayBuffer: () => Promise.reject(new Error('NotReadableError')),
    };
    added[1].blob = new Blob(['data'], { type: 'image/jpeg' });
    const zip = new JSZip();
    const { fields, failed } = await serializeTrackMediaForZip(track, 'w', zip);
    assert.deepEqual(failed, ['moved_away.jpg', 'damaged.jpg']);
    assert.deepEqual(
      fields.media.map((m) => m.name),
      ['fine.jpg'],
    );

    // A damaged project: a missing file, a broken entry, and a hostile id.
    fields.media[0].id = '"] evil';
    fields.media.push({ name: 'missing.jpg', type: 'photo', file: 'x' }, null);
    const back = makeTrack();
    const lost = await restoreTrackMediaFromZip(back, fields, zip);
    assert.deepEqual(lost, ['missing.jpg', 'unnamed file']);
    assert.equal(back.mediaItems.length, 1);
    assert.match(back.mediaItems[0].id, /^media_\d+$/);
  });
});

describe('Pins on the 2D map', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { JSDOM } = require('jsdom');

  /** Run `fn` with a real Leaflet map in a page of its own. */
  async function withMap(fn) {
    const dom = new JSDOM(
      '<!doctype html><div id="map" style="width:600px;height:400px"></div>',
      { runScripts: 'outside-only', pretendToBeVisual: true },
    );
    const { window } = dom;
    const before = { document: global.document, L: global.L };
    window.eval(
      fs.readFileSync(
        path.join(__dirname, '../../vendor/leaflet/leaflet.js'),
        'utf8',
      ),
    );
    global.document = window.document;
    global.L = window.L;
    const { Controllers } = await import('../../src/core/controllers.mjs');
    const realUi = Controllers.mediaUi;
    const mm = { map: global.L.map('map').setView([51.5, -0.1], 16) };
    try {
      Controllers.mediaUi = { selectItem: () => {}, dropOnMap: () => {} };
      const pinsModule = await import('../../src/media/media_map_layer.mjs');
      await fn({ window, mm, ...pinsModule });
    } finally {
      mm.map.remove();
      Controllers.mediaUi = realUi;
      Object.assign(global, before);
      window.close();
    }
  }

  it('are left alone by a redraw, so an open popup stays open', () =>
    withMap(async ({ window, mm, syncMediaOnMap, closeMediaPopups }) => {
      const { setMediaItemTime, removeMediaItem } = await model();
      const track = makeTrack();
      const { added } = await add(track, [
        photoFile('a.jpg', '2026:12:14 10:01:00'),
        voiceFile('b.m4a', WALK_START + 120, 10),
      ]);
      const [a, b] = added;
      const pins = () => window.document.querySelectorAll('.media-pin');
      const popup = () => window.document.querySelector('.media-popup');

      assert.equal(syncMediaOnMap(mm, track), true, 'pins appeared');
      assert.equal(pins().length, 2);
      assert.equal(syncMediaOnMap(mm, track), false, 'the same pins again');
      pins()[1].click();
      const audio = popup().querySelector('audio');
      assert.ok(audio, 'the voice note is open');
      const putBack = [...popup().querySelectorAll('button')].find(
        (x) => x.textContent === 'Put back',
      );
      assert.equal(putBack.hidden, true);

      setMediaItemTime(track, b.id, 130);
      assert.equal(syncMediaOnMap(mm, track), true, 'one moved');
      assert.equal(popup().querySelector('audio'), audio, 'still the same one');
      assert.match(popup().textContent, /clock 130/);
      assert.equal(putBack.hidden, false);

      closeMediaPopups(mm);
      assert.equal(popup(), null);

      removeMediaItem(track, a.id);
      syncMediaOnMap(mm, track);
      assert.equal(pins().length, 1);
      track.mediaHidden = true;
      assert.equal(syncMediaOnMap(mm, track), true, 'pins went');
      assert.equal(pins().length, 0);
      track.mediaHidden = false;
      syncMediaOnMap(mm, track);
      syncMediaOnMap(mm, null); // another view, or no walk
      assert.equal(pins().length, 0);
    }));

  it('hang clear of the star on their place and of each other', () =>
    withMap(async ({ window, mm, syncMediaOnMap, roomBelowRoute }) => {
      const { setMediaItemTime } = await model();
      const track = makeTrack();
      assert.equal(roomBelowRoute(track), 0, 'no photos, no extra room');
      const { added } = await add(
        track,
        [1, 2, 3, 4, 5].map((i) =>
          photoFile(`${i}.jpg`, `2026:12:14 10:0${i}:00`, '+00:00', i),
        ),
      );
      assert.ok(roomBelowRoute(track) > 0);
      // From each pin's place to its middle: the icon's margins, the other way.
      const middles = () =>
        [...window.document.querySelectorAll('.media-pin')].map((p) => ({
          x: parseFloat(p.style.marginLeft) + 19,
          y: parseFloat(p.style.marginTop) + 19,
        }));
      const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const PLACE = { x: 0, y: 0 };
      const STAR_RADIUS = 14;
      const PIN_RADIUS = 19;

      syncMediaOnMap(mm, track);
      for (const m of middles()) {
        assert.equal(m.x, 0, 'a lone pin hangs straight down');
        assert.ok(m.y >= STAR_RADIUS + PIN_RADIUS);
      }

      // All five at one place: they fan out, none above it.
      for (const m of added) setMediaItemTime(track, m.id, 100);
      syncMediaOnMap(mm, track);
      const fan = middles();
      fan.forEach((a, i) => {
        assert.ok(a.y >= -1, 'below the label');
        assert.ok(far(a, PLACE) >= STAR_RADIUS + PIN_RADIUS);
        for (const b of fan.slice(i + 1)) {
          assert.ok(far(a, b) >= 2 * PIN_RADIUS, 'no pin covers another');
        }
      });
    }));

  it('pauses a voice-note popup audio when the popup closes or pins are cleared', () =>
    withMap(async ({ window, mm, syncMediaOnMap }) => {
      const track = makeTrack();
      await add(track, [voiceFile('note.m4a', WALK_START + 120, 30)]);
      syncMediaOnMap(mm, track);
      window.document.querySelector('.media-pin').click();
      const audio = window.document.querySelector('.media-popup-audio');
      assert.ok(audio);
      let pauses = 0;
      audio.pause = () => pauses++;

      mm.map.closePopup();
      assert.equal(pauses, 1, 'closing the popup pauses audio');

      syncMediaOnMap(mm, null);
      assert.equal(pauses, 2, 'clearing the layer also pauses audio');
    }));
});

describe('In the 3D tours', () => {
  const { JSDOM } = require('jsdom');
  const CARD = `<!doctype html><div id="g3dTourMediaCard" hidden>
    <button id="g3dTourMediaClose"></button>
    <div data-slot="photo"></div><div data-slot="voice"></div></div>`;

  /** Run `fn` with the tour card in the page and a pretend sound player. */
  async function withCard(fn) {
    const { window } = new JSDOM(CARD);
    const realDocument = global.document;
    global.document = window.document;
    const player = { blocked: false, playing: 0 };
    Object.assign(window.HTMLMediaElement.prototype, {
      play() {
        player.playing++;
        return player.blocked
          ? Promise.reject(new Error('NotAllowedError'))
          : Promise.resolve();
      },
      pause() {},
    });
    const { GSRGlobe3DMedia } = await import(
      '../../src/media/globe3d_media.mjs'
    );
    const card = window.document.getElementById('g3dTourMediaCard');
    GSRGlobe3DMedia.init();
    try {
      await fn({ media: GSRGlobe3DMedia, card, player, window });
    } finally {
      GSRGlobe3DMedia.onTourEnd();
      global.document = realDocument;
      window.close();
    }
  }

  async function walkWithMedia() {
    const track = makeTrack();
    await add(track, [
      photoFile('bridge.jpg', '2026:12:14 10:01:40'), // 100 s
      photoFile('same.jpg', '2026:12:14 10:02:29', '+00:00', 2), // 149 s
      voiceFile('note.m4a', WALK_START + 150, 12),
      photoFile('during.jpg', '2026:12:14 10:02:35', '+00:00', 3), // 155 s
    ]);
    return track;
  }

  it('the replay shows every photo it passes, also while a note plays', () =>
    withCard(async ({ media, card, player, window }) => {
      const track = await walkWithMedia();
      const manager = { tourVoice: null };
      const step = (t, opts) => media.onReplayProgress(manager, track, t, opts);
      const shown = () => card.querySelector('[data-slot="photo"] img')?.alt;

      step(0);
      assert.equal(card.hidden, true);
      step(101);
      assert.equal(shown(), 'bridge');
      assert.equal(card.textContent.trim(), '', 'the photo alone, no text');
      assert.equal(manager.tourVoice, null);

      step(153); // one step passes a photo, then the start of a note
      assert.equal(shown(), 'same');
      assert.equal(player.playing, 1);
      assert.match(card.textContent, /· 12s$/);
      assert.doesNotMatch(card.textContent, /note/, 'no file name');
      assert.equal(manager.tourVoice.walkTime(), 150, 'the clock waits for it');
      step(150);
      step(155.2);
      assert.equal(shown(), 'during');
      assert.ok(card.querySelector('audio'), 'and the note carries on');

      const audio = card.querySelector('audio');
      audio.currentTime = 4.5;
      assert.equal(
        manager.tourVoice.walkTime(),
        154.5,
        'walkTime advances with audio.currentTime',
      );
      let pauses = 0;
      audio.pause = () => pauses++;
      manager.tourVoice.pause();
      assert.equal(pauses, 1);
      manager.tourVoice.resume();
      assert.equal(player.playing, 2);

      audio.dispatchEvent(new window.Event('ended'));
      assert.equal(manager.tourVoice, null);
      assert.equal(card.querySelector('audio'), null);

      step(90, { jumped: true });
      assert.equal(card.hidden, true);
      step(100);
      assert.equal(shown(), 'bridge', 'shown again after going back');
    }));

  it('nothing leaves a tour waiting for a note that cannot finish', () =>
    withCard(async ({ media, card, player }) => {
      const track = await walkWithMedia();
      const manager = { tourVoice: null };
      const stop = (time) => ({ origIdx: time });
      let released = 0;
      const arrive = (at) => {
        media.onHotspotStep(manager, track, at);
        manager.tourVoice?.whenDone(() => released++);
      };

      arrive(stop(150));
      assert.ok(card.querySelector('[data-slot="photo"] img'));
      card.querySelector('#g3dTourMediaClose').click();
      assert.equal(released, 1, 'closed by hand');
      assert.equal(card.hidden, true);

      arrive(stop(151));
      track.mediaHidden = true;
      media.render(manager, track);
      assert.equal(released, 2, 'hidden with the eye button');
      track.mediaHidden = false;

      player.blocked = true;
      arrive(stop(152));
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(released, 3, 'the browser refused to play it');
      player.blocked = false;

      const here = stop(153);
      arrive(here);
      const audio = card.querySelector('audio');
      media.onHotspotStep(manager, track, here); // a paused tour goes on
      assert.equal(card.querySelector('audio'), audio, 'not started again');
      media.onHotspotStep(manager, track, stop(400));
      assert.equal(manager.tourVoice, null);
      assert.equal(released, 3, 'moving on is not the note finishing');
    }));
});

describe('In the app', () => {
  const { bootApp } = require('../support/boot_app.js');

  // `walkedAt` is how many seconds' worth of walking is done by time t.
  function walkCsv(seconds = 120, walkedAt = (t) => t) {
    const lines = [
      `# RecordingStartTime:${WALK_START}`,
      'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
    ];
    for (let t = 0; t <= seconds; t++) {
      lines.push(
        `${t.toFixed(2)},${(51.5 + walkedAt(t) * 0.00002).toFixed(7)},-0.1000000,1.0,1.5,8,3,1.5,0.0,${(2 + Math.sin(t / 10) * 0.3).toFixed(2)},3.0`,
      );
    }
    return lines.join('\n');
  }

  async function bootWithWalk(csv = walkCsv()) {
    const { window } = await bootApp();
    globalThis.width = window.width = 1000;
    globalThis.height = window.height = 400;
    window.setup();
    const track = window.GSRTrackManager._addTrackFromCsv(
      csv,
      'walk_1',
      'walk.csv',
    );
    window.GSRTrackManager.switchActiveTrack(track.id);
    return {
      window,
      track,
      $: (id) => window.document.getElementById(id),
      ui: window.GSRMediaUI,
      App: window.AppState,
    };
  }

  const two = () => [
    photoFile('one.jpg', '2026:12:14 10:00:30', '+00:00', 1),
    photoFile('two.jpg', '2026:12:14 10:01:15', '+00:00', 2),
  ];

  it('the card follows the walk and the view', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    const card = $('mediaCard');
    const rows = () => $('mediaItemList').children.length;
    assert.equal(card.hidden, true);

    await ui.addFiles(two());
    assert.equal(card.hidden, false);
    assert.equal(rows(), 2);
    assert.equal(track.hasUnsavedMedia, true);

    window.GSREvents.showView('collective');
    assert.equal(card.hidden, true);
    // Added from Collective view: matches the walk by clock time and stays in Collective view.
    await ui.addFiles([photoFile('three.jpg', '2026:12:14 10:01:40')]);
    assert.equal(window.AppState.viewMode, 'collective');
    assert.equal(track.mediaItems.length, 3);

    window.GSREvents.showView('single');
    assert.equal(card.hidden, false);
    assert.equal(rows(), 3);

    for (const item of [...track.mediaItems]) ui.removeItem(item.id);
    assert.equal(card.hidden, true);
    assert.equal(rows(), 0);
    assert.equal(track.hasUnsavedMedia, false, 'nothing left to save');
  });

  it('photos keep their place, and go where they are dropped, when the drawn line is simplified', async () => {
    // A straight walk with a minute's stop, from 20 s to 80 s.
    const { track, ui, App } = await bootWithWalk(
      walkCsv(120, (t) => Math.min(t, 20) + Math.max(0, t - 80)),
    );
    const metresNorth = (lat) => (lat - 51.5) * 111320;
    await ui.addFiles(two());
    const [item] = track.mediaItems;
    assert.equal(item.time, 30);
    const before = metresNorth(item.lat);

    track.gpsFilterParams = { ...track.gpsFilterParams, rdpTolerance: 5 };
    ui.sync();
    const { drawPoints } = App.mapManager._getOrBuildDrawPoints(
      track.id,
      track.analyzer,
      track.gpsFilterParams,
    );
    assert.equal(drawPoints.length, 2, 'only the two ends are left');
    assert.ok(
      Math.abs(metresNorth(item.lat) - before) < 0.5,
      `the pin moved from ${before} m to ${metresNorth(item.lat)} m`,
    );

    const { lat, lon } = track.analyzer.filteredGps[100];
    ui.dropOnMap(item.id, lat, lon);
    assert.ok(Math.abs(item.time - 100) <= 1, `dropped at ${item.time} s`);
  });

  it('sync offset +/- buttons, slider, and reset shift all media together', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    await ui.addFiles(two());
    const t0 = track.mediaItems[0].time;
    const slider = $('mediaOffsetSlider');
    const val = $('valMediaOffset');
    const reset = $('btnMediaOffsetReset');

    assert.equal(reset.hidden, true);
    $('btnMediaShiftPlus5s').click();
    assert.equal(track.mediaOffsetSec, 5);
    assert.equal(track.mediaItems[0].time, t0 + 5);
    assert.equal(reset.hidden, false);
    assert.match(val.textContent, /\+5s/);

    // Slide +10 s from the current +5 s anchor -> +15 s, then release resets slider to 0.
    slider.dispatchEvent(new window.Event('mousedown'));
    slider.value = '10';
    slider.dispatchEvent(new window.Event('input'));
    assert.equal(track.mediaOffsetSec, 15);
    window.dispatchEvent(new window.Event('mouseup'));
    assert.equal(slider.value, '0');

    reset.click();
    assert.equal(track.mediaOffsetSec, 0);
    assert.equal(track.mediaItems[0].time, t0);
    assert.equal(reset.hidden, true);
  });

  it('the offset slider moved with the arrow keys starts from the offset already set', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    await ui.addFiles(two());
    const slider = $('mediaOffsetSlider');
    $('btnMediaShiftPlus5s').click();
    for (const [step, total] of [
      ['1', 6],
      ['2', 7],
    ]) {
      slider.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Up' }));
      slider.value = step;
      slider.dispatchEvent(new window.Event('input'));
      assert.equal(track.mediaOffsetSec, total);
    }
    slider.dispatchEvent(new window.Event('blur'));
    assert.equal(slider.value, '0', 'back to the middle, ready for more');
    assert.equal(track.mediaOffsetSec, 7);
  });

  it('files added from Collective view are answered: added, there already, or not a picture', async () => {
    const { window, ui } = await bootWithWalk();
    const { GSRNotices } = await import('../../src/core/notices.mjs');
    const said = [];
    const { info, warn } = GSRNotices;
    GSRNotices.info = (text) => said.push(['info', text]);
    GSRNotices.warn = (text) => said.push(['warn', text]);
    try {
      window.GSREvents.showView('collective');
      await ui.addFiles(two());
      await ui.addFiles(two());
      await ui.addFiles([
        {
          ...photoFile('broken.jpg', '2026:12:14 10:00:40'),
          arrayBuffer: async () => {
            throw new Error('cannot be read');
          },
        },
      ]);
    } finally {
      Object.assign(GSRNotices, { info, warn });
    }
    assert.match(said[0][1], /^Added 2 photos/);
    assert.deepEqual(said[1], ['info', '2 already added.']);
    assert.equal(said[2][0], 'warn');
    assert.match(said[2][1], /can’t open broken\.jpg/);
  });

  it('a photo is renamed by clicking its name', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    await ui.addFiles([
      photoFile('IMG_20261214_100030.jpg', '2026:12:14 10:00:30', '+00:00', 1),
      photoFile('two.jpg', '2026:12:14 10:01:15', '+00:00', 2),
    ]);
    const [item] = track.mediaItems;
    const box = () => window.document.querySelector('.name-box');
    const press = (key) =>
      box().dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    const row = () => $('mediaItemList').children[0];
    const rowName = () => row().querySelector('.track-name');
    const caption = $('mediaViewerCaption');
    const inViewer = () => caption.querySelector('.media-name');

    ui.openViewer(item);
    assert.equal(inViewer().textContent, 'Photo');
    track.hasUnsavedMedia = false;

    inViewer().click();
    assert.equal(box().value, 'Photo');
    assert.equal(inViewer().hidden, true);
    box().value = 'not this';
    press('Escape');
    assert.equal(box(), null);
    assert.equal(inViewer().textContent, 'Photo');
    assert.equal($('mediaViewer').hasAttribute('open'), true, 'still open');
    assert.equal(window.document.activeElement, inViewer());
    assert.equal(track.hasUnsavedMedia, false);

    inViewer().click();
    box().value = '  Canal bridge ';
    press('Enter');
    assert.equal(box(), null);
    assert.match(caption.textContent, /^Canal bridge · /);
    assert.equal(rowName().textContent, 'Canal bridge', 'in the list too');
    assert.equal(item.name, 'IMG_20261214_100030.jpg', 'the file keeps its');
    assert.equal(track.hasUnsavedMedia, true);

    // An empty name goes back to the first one; leaving the box keeps it.
    inViewer().click();
    box().value = ' ';
    box().dispatchEvent(new window.Event('blur'));
    assert.equal(inViewer().textContent, 'Photo');

    // Text selected by dragging, and let go of over the dark area: the browser
    // sends the click there, and the box keeps the keyboard.
    inViewer().click();
    $('mediaViewer').click();
    assert.equal($('mediaViewer').hasAttribute('open'), true, 'still open');
    assert.ok(box(), 'still being typed');
    press('Escape');
    $('mediaViewer').click();
    assert.equal($('mediaViewer').hasAttribute('open'), false, 'a click shuts');

    // In the list, as in the Track Library: the name opens it, the pencil renames.
    rowName().click();
    assert.equal(box(), null);
    assert.ok(row().classList.contains('active'));
    row().querySelector('.edit-btn').click();
    assert.ok(row().contains(box()));
    box().value = 'From the list';
    press('Enter');
    assert.equal(rowName().textContent, 'From the list');
    assert.equal(rowName().hidden, false);
  });

  it('reopening the media viewer while open is not blanked by a queued close event', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    await ui.addFiles(two());
    const dialog = $('mediaViewer');
    const body = $('mediaViewerBody');
    let closedA = 0;
    let closedB = 0;

    // Simulate real browser <dialog>: showModal sets open, close() queues async 'close'.
    dialog.showModal = () => {
      dialog.setAttribute('open', '');
    };
    dialog.close = () => {
      dialog.removeAttribute('open');
      setTimeout(() => dialog.dispatchEvent(new window.Event('close')), 0);
    };

    ui.openViewer(track.mediaItems[0], () => closedA++);
    assert.equal(body.querySelector('img')?.alt, 'one');

    ui.openViewer(track.mediaItems[1], () => closedB++);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(closedA, 1, 'first viewer callback ran once');
    assert.equal(
      closedB,
      0,
      'second viewer was not closed by first close event',
    );
    assert.equal(body.querySelector('img')?.alt, 'two');
  });

  it('media viewer steps between sibling items with buttons and arrow keys without firing whenClosed', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    // Three, so that a step left and a step right land on different photos.
    await ui.addFiles([
      ...two(),
      photoFile('three.jpg', '2026:12:14 10:01:40', '+00:00', 3),
    ]);
    const dialog = $('mediaViewer');
    const body = $('mediaViewerBody');
    const prevBtn = $('btnMediaViewerPrev');
    const nextBtn = $('btnMediaViewerNext');
    const counter = $('mediaViewerCounter');
    let closed = 0;

    dialog.showModal = () => {
      dialog.setAttribute('open', '');
    };
    dialog.close = () => {
      dialog.removeAttribute('open');
      dialog.dispatchEvent(new window.Event('close'));
    };

    const arrow = (key) =>
      dialog.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );

    ui.openViewer(track.mediaItems[0], () => closed++);
    assert.equal(prevBtn.hidden, false);
    assert.equal(nextBtn.hidden, false);
    assert.equal(counter.hidden, false);
    assert.equal(counter.textContent, '1 / 3');
    assert.equal(body.querySelector('img')?.alt, 'one');

    nextBtn.click();
    assert.equal(counter.textContent, '2 / 3');
    assert.equal(body.querySelector('img')?.alt, 'two');
    assert.equal(closed, 0, 'stepping does not close the viewer');

    arrow('ArrowLeft');
    assert.equal(counter.textContent, '1 / 3');
    assert.equal(body.querySelector('img')?.alt, 'one');
    assert.equal(closed, 0);

    // Do not step while renaming inside .name-box.
    $('mediaViewerCaption').querySelector('.media-name').click();
    arrow('ArrowRight');
    assert.equal(counter.textContent, '1 / 3');
    assert.equal(body.querySelector('img')?.alt, 'one');

    // Stepping on after a rename replaces the name that had the keyboard: it
    // stays in the viewer, or the next key would go to the page behind.
    $('mediaViewerCaption')
      .querySelector('.name-box')
      .dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    assert.ok(window.document.activeElement.matches('.media-name'));
    arrow('ArrowRight');
    assert.equal(counter.textContent, '2 / 3');
    assert.ok(dialog.contains(window.document.activeElement));

    // Deleting a sibling while open prunes navState and hides the arrows.
    ui.openViewer(track.mediaItems[0], () => closed++);
    window.GSRMediaViewer.closeIfMissing([track.mediaItems[0]]);
    assert.equal(prevBtn.hidden, true);
    assert.equal(nextBtn.hidden, true);
    assert.equal(counter.hidden, true);
    assert.equal(body.querySelector('img')?.alt, 'one');
    dialog.close();
    assert.equal(closed, 2);
  });

  it('on the graph a photo has a dot on teal and a voice note a music note on purple', async () => {
    const { window, ui, App } = await bootWithWalk();
    await ui.addFiles([
      photoFile('one.jpg', '2026:12:14 10:00:30'),
      voiceFile('note.m4a', WALK_START + 60, 5),
    ]);
    App.graphView = 'signal';
    App.viewStartTime = 0;
    App.viewDuration = 100;
    const real = { fill: globalThis.fill, circle: globalThis.circle };
    const realText = globalThis.text;
    let colour = null;
    let badge = null;
    const drawn = {};
    globalThis.fill = (c) => (colour = c);
    globalThis.circle = () => (badge = colour);
    globalThis.text = (sign) => {
      if (sign === '●' || sign === '♪') drawn[sign] = badge;
    };
    try {
      window.draw();
    } finally {
      Object.assign(globalThis, real, { text: realText });
    }
    assert.deepEqual(drawn, {
      '●': 'rgb(13, 148, 136)',
      '♪': 'rgb(124, 58, 237)',
    });
  });

  it('a badge sits at its place time and can be dragged and undone', async () => {
    const { window, track, $, ui, App } = await bootWithWalk();
    const { GSRMediaGraph, GSR_CONST } = window;
    await ui.addFiles(two());
    const item = track.mediaItems[0];
    const left = GSR_CONST.MARGIN.left;
    const plotW = window.width - left - GSR_CONST.MARGIN.right;
    const xAt = (t) => left + (t / 100) * plotW;
    const look = (view, delay) => {
      App.graphView = view;
      App.setResponseDelay(delay);
      App.viewStartTime = 0;
      App.viewDuration = 100;
      window.draw();
    };
    const y = () => {
      for (let i = 0; i < window.height; i++) {
        if (GSRMediaGraph.isOver(xAt(item.time), i)) return i + 6;
      }
      return null;
    };
    for (const view of ['signal', 'phasic', 'motion']) {
      for (const delay of [5, 0]) {
        look(view, delay);
        assert.ok(y(), `${view}: drawn at its place with a ${delay} s delay`);
        assert.equal(GSRMediaGraph.isOver(xAt(item.time) + 14, y()), false);
      }
    }

    const grabbedAt = xAt(30) + 4; // a little off its centre
    const badgeY = y();
    assert.equal(GSRMediaGraph.press(grabbedAt, badgeY), true);
    assert.equal(GSRMediaGraph.drag(grabbedAt + 2), false, 'not a drag yet');
    assert.equal(GSRMediaGraph.drag(grabbedAt + plotW * 0.1), true);
    GSRMediaGraph.release();
    assert.equal(GSRMediaGraph.dragging, false);
    assert.ok(Math.abs(item.time - 40) < 1e-6, `${item.time}`);
    assert.match($('mediaBanner').textContent, /10s later/);

    const press = (label) =>
      [...$('mediaBanner').querySelectorAll('button')]
        .find((b) => b.textContent.startsWith(label))
        .click();
    press('Undo');
    assert.equal(item.time, 30);
    assert.equal($('mediaBanner').hidden, true);

    ui.nudgeItem(item.id, 10);
    press('Move the other one');
    assert.deepEqual(
      track.mediaItems.map((m) => Math.round(m.time)),
      [40, 85],
    );
  });

  it('asks before losing photos that are not in a saved project', async () => {
    const { window, track, ui } = await bootWithWalk();
    const { GSRNotices, GSRCollectiveProject, GSRFileSaver } = window;
    await ui.addFiles(two());
    const leave = () => {
      const e = new window.Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    assert.equal(leave(), true);

    const open = () =>
      window.AppState.collectiveManager.getTrack(track.id) !== undefined &&
      window.AppState.collectiveManager.getTrack(track.id) !== null;
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const realDialog = GSRNotices.dialog;
    const realSave = GSRFileSaver.saveFile;
    const realZip = globalThis.JSZip;
    globalThis.JSZip = require('jszip');
    try {
      for (const item of track.mediaItems) {
        item.blob = {
          type: item.mime,
          arrayBuffer: async () => new ArrayBuffer(4),
        };
      }
      GSRNotices.dialog = async () => null; // Cancel
      window.GSRTrackManager.deleteTrack(track.id);
      await settle();
      assert.equal(open(), true);

      GSRNotices.dialog = async () => 'save';
      GSRFileSaver.saveFile = async () => false; // the save box was cancelled
      window.GSRTrackManager.deleteTrack(track.id);
      await settle();
      assert.equal(open(), true, 'not closed when it was not saved');

      GSRFileSaver.saveFile = async () => true;
      assert.equal(await GSRCollectiveProject.exportProject(), true);
      assert.equal(track.hasUnsavedMedia, false);
      assert.equal(leave(), false);
      window.GSRTrackManager.deleteTrack(track.id);
      assert.equal(open(), false, 'saved, so no question');
    } finally {
      GSRNotices.dialog = realDialog;
      GSRFileSaver.saveFile = realSave;
      globalThis.JSZip = realZip;
    }
  });

  it('a fault in the media code stops nothing else, and is told once', async () => {
    const { window, track, ui, App } = await bootWithWalk();
    await ui.addFiles(two());
    const warnings = [];
    const errors = [];
    const { GSRNotices } = window;
    const real = { warn: GSRNotices.warn, error: console.error };
    GSRNotices.warn = (msg) => warnings.push(msg);
    console.error = (...args) => errors.push(args);
    // Anything that looks at this item fails.
    track.mediaItems.unshift(
      new Proxy(
        {},
        {
          get() {
            throw new Error('broken on purpose');
          },
        },
      ),
    );
    try {
      let scrubbers = 0;
      const { GSRRenderer, GSRMediaGraph } = window;
      const realScrubber = GSRRenderer.handleScrubber;
      GSRRenderer.handleScrubber = () => scrubbers++;
      window.draw();
      window.draw();
      GSRRenderer.handleScrubber = realScrubber;
      assert.equal(scrubbers, 2, 'the graph is drawn to the end');

      let rendered = 0;
      App.on('map:rendered', () => rendered++);
      App.mapManager.renderData(track.analyzer, track.gpsFilterParams);
      assert.equal(rendered, 1, 'the map is drawn, and the 3D view told');

      window.GSREvents.showView('collective');
      window.GSREvents.showView('single');
      assert.equal(App.viewMode, 'single');
      GSRMediaGraph.press(1, 1);
      GSRMediaGraph.drag(50);
      GSRMediaGraph.release();
      window.GSRGlobe3DMedia.onReplayProgress({}, track, 5);
      window.GSRGlobe3DMedia.render({ viewer: {} }, track);

      assert.ok(errors.length > 2, 'the faults are in the console');
      assert.ok(
        warnings.length >= 2,
        'at least two distinct fault kinds warned',
      );
      assert.equal(
        warnings.length,
        new Set(warnings).size,
        'each kind is told once',
      );
      assert.ok(warnings.every((w) => /not affected/.test(w)));
    } finally {
      Object.assign(GSRNotices, { warn: real.warn });
      console.error = real.error;
    }
  });

  it('photos dropped with a walk that will not open go nowhere', async () => {
    const { window, track } = await bootWithWalk();
    const { GSRNotices, GSRTrackManager } = window;
    const real = { warn: GSRNotices.warn, report: GSRNotices.report };
    const told = [];
    GSRNotices.warn = (msg) => told.push(msg);
    GSRNotices.report = () => {};
    try {
      GSRTrackManager.handleIncomingFiles([
        new window.File(['not a walk'], 'broken.csv', { type: 'text/csv' }),
        two()[0],
      ]);
      for (let i = 0; i < 50 && !told.length; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.match(told.join(), /were not added/);
      assert.equal(track.mediaItems.length, 0);
    } finally {
      Object.assign(GSRNotices, real);
    }
  });

  it('a video or an .AAE file dropped with photos does not take them', async () => {
    const { window, track, App } = await bootWithWalk();
    const { GSRNotices, GSRTrackManager } = window;
    const realWarn = GSRNotices.warn;
    const told = [];
    GSRNotices.warn = (msg) => told.push(msg);
    const video = new window.File(
      [new Uint8Array([0, 0, 0, 20, 102, 10, 7, 44, 9, 10, 1, 44, 2, 10])],
      'IMG_0002.MOV',
      { type: 'video/quicktime' },
    );
    const edits = new window.File(['<?xml?>\n<plist/>\n'], 'IMG_0001.AAE');
    const settle = async (n) => {
      for (let i = 0; i < 50 && track.mediaItems.length < n; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    try {
      GSRTrackManager.handleIncomingFiles([video, ...two(), edits]);
      await settle(2);
      assert.equal(track.mediaItems.length, 2, 'on the walk that was open');
      assert.equal(App.collectiveManager.tracks.length, 1, 'no junk walk');
      assert.equal(told.length, 1);
      assert.match(told[0], /“IMG_0002.MOV”, “IMG_0001.AAE”/);

      // On their own: told, and nothing else.
      GSRTrackManager.handleIncomingFiles([video]);
      assert.equal(told.length, 2);
      assert.equal(App.collectiveManager.tracks.length, 1);

      // A real walk with them still opens, and still gets the photos.
      GSRTrackManager.handleIncomingFiles([
        video,
        new window.File([walkCsv()], 'Second.CSV'),
        photoFile('three.jpg', '2026:12:14 10:01:40'),
      ]);
      const second = () => App.collectiveManager.tracks[1];
      for (let i = 0; i < 50 && !second()?.mediaItems.length; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(second().name, 'Second.CSV');
      assert.equal(second().mediaItems.length, 1);
      assert.equal(track.mediaItems.length, 2);
    } finally {
      GSRNotices.warn = realWarn;
    }
  });

  it('files can be dropped anywhere, but not in Live view or from the page itself', async () => {
    const { window, $, App } = await bootWithWalk();
    const { GSRTrackManager } = window;
    const real = GSRTrackManager.handleIncomingFiles;
    const got = [];
    GSRTrackManager.handleIncomingFiles = (list) => got.push(list[0].name);
    const file = { name: 'p.jpg' };
    const send = (type, el = window.document.body) => {
      const e = new window.Event(type, { bubbles: true, cancelable: true });
      const item = { kind: 'file', type: 'image/jpeg', getAsFile: () => file };
      const dataTransfer = { types: ['Files'], items: [item], files: [file] };
      Object.defineProperty(e, 'dataTransfer', { value: dataTransfer });
      el.dispatchEvent(e);
      return e;
    };
    const overlay = $('fileDropOverlay');
    const settle = () => new Promise((r) => setTimeout(r, 0));
    try {
      send('dragenter');
      send('dragenter', $('mapPanel'));
      assert.equal(overlay.hidden, false);
      assert.match(overlay.textContent, /Drop to add to “walk.csv”/);
      send('dragleave');
      assert.equal(overlay.hidden, false, 'still over the page');
      send('drop', $('mapPanel'));
      await settle();
      assert.equal(overlay.hidden, true);
      assert.deepEqual(got, ['p.jpg']);

      send('dragstart');
      send('dragenter');
      assert.equal(overlay.hidden, true, 'one of the page’s own pictures');
      send('drop');
      send('dragend');

      // In Collective view each file goes to the walk it was made on, so the
      // overlay must not name the one that happens to be open.
      App.viewMode = 'collective';
      send('dragenter');
      assert.match(overlay.textContent, /the walk it was made on/);
      assert.doesNotMatch(overlay.textContent, /walk\.csv/);
      send('dragleave');

      App.viewMode = 'live';
      send('dragenter');
      assert.equal(overlay.hidden, true);
      const drop = send('drop');
      assert.equal(drop.defaultPrevented, true, 'the browser must not open it');
      await settle();
      assert.deepEqual(got, ['p.jpg'], 'neither was opened');
    } finally {
      GSRTrackManager.handleIncomingFiles = real;
    }
  });

  function gsrOnlyCsv(seconds = 120) {
    const lines = [
      `# RecordingStartTime:${WALK_START}`,
      '# Mode:GSR Only',
      'timestamp,gsr_raw',
    ];
    for (let t = 0; t <= seconds; t++) {
      lines.push(`${t.toFixed(2)},${(2 + Math.sin(t / 10) * 0.3).toFixed(2)}`);
    }
    return lines.join('\n');
  }

  function buildSyntheticMp4WithVideo(handlerType = 'vide') {
    const te = new TextEncoder();
    const box = (type, payload) => {
      const out = new Uint8Array(8 + payload.byteLength);
      new DataView(out.buffer).setUint32(0, out.byteLength, false);
      out.set(te.encode(type), 4);
      out.set(new Uint8Array(payload), 8);
      return out;
    };
    const hdlr = new Uint8Array(12);
    hdlr.set(te.encode(handlerType), 8);
    const ftyp = box('ftyp', te.encode('isom\0\0\0\0'));
    const moov = box('moov', box('trak', box('mdia', box('hdlr', hdlr))));
    const out = new Uint8Array(ftyp.byteLength + moov.byteLength);
    out.set(ftyp, 0);
    out.set(moov, ftyp.byteLength);
    return out.buffer;
  }

  it('GSR-only mode opens geotagged photos and voice notes in the docked graph card', async () => {
    const { window, $, ui, App } = await bootWithWalk();
    const track = window.GSRTrackManager._addTrackFromCsv(
      gsrOnlyCsv(),
      'gsr_only_1',
      'gsr_only.csv',
    );
    window.GSRTrackManager.switchActiveTrack(track.id);
    assert.equal(
      $('mapPanel').classList.contains('collapsed'),
      true,
      'map auto-collapses for GSR-only walk',
    );

    const geotaggedBuf = buildSyntheticJpegExif('2026:12:14 10:00:30', null, {
      lat: 51.5074,
      lon: -0.1278,
    });
    const geotaggedPhoto = {
      name: 'geo.jpg',
      size: 6000,
      type: 'image/jpeg',
      lastModified: 1700000000000,
      arrayBuffer: async () => geotaggedBuf,
    };
    const note = voiceFile('voice.m4a', WALK_START + 60, 20);
    // Simulate a collapsed map that still reports a layout width (visibility:hidden).
    const origContainer = App.mapManager.map.getContainer;
    App.mapManager.map.getContainer = () => ({
      offsetWidth: 900,
      closest: (sel) => (sel === '#mapPanel' ? $('mapPanel') : null),
    });
    const origShowModal = $('mediaViewer').showModal;
    let viewerOpened = 0;
    $('mediaViewer').showModal = () => {
      viewerOpened++;
      $('mediaViewer').setAttribute('open', '');
    };
    try {
      await ui.addFiles([geotaggedPhoto, note]);
      const card = $('gsrMediaCard');
      const body = $('gsrMediaCardBody');
      const photoItem = track.mediaItems.find((m) => m.name === 'geo.jpg');
      const voiceItem = track.mediaItems.find((m) => m.name === 'voice.m4a');

      assert.ok(Number.isFinite(photoItem.exifLat), 'photo has EXIF GPS');
      ui.selectItem(photoItem.id);
      assert.equal(card.hidden, false, 'docked graph card opened for photo');
      assert.equal(viewerOpened, 0, 'did not block graph with modal');
      assert.equal(body.querySelector('img')?.alt, 'geo');
      assert.match(body.textContent, /μS/);

      // Clicking the preview button opens the full-size lightbox.
      body.querySelector('.media-popup-photo').click();
      assert.equal(viewerOpened, 1, 'lightbox opened from card preview');
      $('btnMediaViewerClose').click();

      // Voice note opens in the docked card without blocking the graph, and
      // nudging +1s updates its subtitle in place without recreating <audio>.
      ui.selectItem(voiceItem.id);
      const audioEl = body.querySelector('audio');
      assert.ok(audioEl, 'inline audio player in docked card');
      assert.equal(viewerOpened, 1, 'did not open modal for voice note');
      const plus1 = [...body.querySelectorAll('button')].find(
        (b) => b.textContent === '+1s',
      );
      plus1.click();
      assert.equal(body.querySelector('audio'), audioEl, 'same audio element');

      // Even if surfaceView was left on 'globe' from an earlier GPS walk,
      // a collapsed map still routes audio to the docked graph card.
      App.surfaceView = 'globe';
      ui.selectItem(voiceItem.id);
      assert.equal(card.hidden, false);
      assert.ok(body.querySelector('audio'));
      assert.equal($('g3dTourMediaCard').hidden, true);
    } finally {
      App.mapManager.map.getContainer = origContainer;
      $('mediaViewer').showModal = origShowModal;
    }
  });

  it('fullscreen graph overlay routes badge selection to the docked card', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    await ui.addFiles(two());
    const overlay = window.document.createElement('div');
    overlay.className = 'panel-fullscreen-overlay';
    const gsrPanel = $('gsrPanel');
    const parent = gsrPanel.parentNode;
    const next = gsrPanel.nextSibling;
    overlay.appendChild(gsrPanel);
    window.document.body.appendChild(overlay);
    try {
      ui.selectItem(track.mediaItems[0].id);
      assert.equal(
        $('gsrMediaCard').hidden,
        false,
        'opens docked card while graph is fullscreen',
      );

      const esc = (el) => {
        const e = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent(e);
        return e;
      };
      // While its name is typed, Esc drops the typing and nothing else.
      const [item] = track.mediaItems;
      const label = item.label;
      $('gsrMediaCard').querySelector('.media-name').click();
      const box = $('gsrMediaCard').querySelector('.name-box');
      box.value = 'typed by mistake';
      esc(box);
      assert.equal(item.label, label, 'the typed name is dropped');
      assert.equal($('gsrMediaCard').querySelector('.name-box'), null);
      assert.equal($('gsrMediaCard').hidden, false, 'the card stays');

      // A message box on top: Esc is for that, not for the card under it.
      const answer = window.GSRNotices.dialog({ title: 'Go on?', buttons: [] });
      esc(window.document.activeElement);
      assert.equal(await answer, null);
      assert.equal($('gsrMediaCard').hidden, false, 'the card stays');

      // Then Esc shuts the card, wherever the focus is, and is marked used, so
      // the graph stays full screen.
      const used = esc(window.document.body);
      assert.equal($('gsrMediaCard').hidden, true, 'Esc shuts the card');
      assert.ok(used.defaultPrevented, 'the graph stays full screen');
    } finally {
      parent.insertBefore(gsrPanel, next);
      overlay.remove();
    }
  });

  it('seeks leadSec, tracks live playhead, and closes viewer when item is removed', async () => {
    const { window, track, $, ui } = await bootWithWalk();
    const { getActivePlayhead, bindPlayheadAudio, seekAudioLead } =
      await import('../../src/media/media_playback.mjs');
    await ui.addFiles([voiceFile('early.m4a', WALK_START - 15, 45)]);
    const note = track.mediaItems[0];
    assert.equal(note.leadSec, 15);

    const audio = window.document.createElement('audio');
    Object.defineProperty(audio, 'readyState', {
      value: 0,
      configurable: true,
    });
    let paused = true;
    Object.defineProperty(audio, 'paused', {
      get: () => paused,
      configurable: true,
    });
    seekAudioLead(audio, note.leadSec);
    audio.dispatchEvent(new window.Event('loadedmetadata'));
    assert.equal(audio.currentTime, 15);

    bindPlayheadAudio(audio, note, () => {});
    paused = false;
    audio.currentTime = 22.5;
    audio.dispatchEvent(new window.Event('play'));
    assert.deepEqual(getActivePlayhead(), { itemId: note.id, time: 7.5 });

    paused = true;
    audio.dispatchEvent(new window.Event('pause'));
    assert.equal(getActivePlayhead(), null);

    // Removing the item while the viewer is open closes the viewer.
    const dialog = $('mediaViewer');
    dialog.showModal = () => dialog.setAttribute('open', '');
    dialog.close = () => dialog.removeAttribute('open');
    ui.openViewer(note);
    assert.equal(dialog.open, true);
    ui.removeItem(note.id);
    assert.equal(dialog.open, false);
  });

  it('hides scrubber while dragging a badge and skips beginMove on plain clicks', async () => {
    const { window, track, ui, App } = await bootWithWalk();
    const { GSRMediaGraph, GSR_CONST, GSRRenderer } = window;
    await ui.addFiles(two());
    const item = track.mediaItems[0];
    const left = GSR_CONST.MARGIN.left;
    const plotW = window.width - left - GSR_CONST.MARGIN.right;
    const xAt = (t) => left + (t / 100) * plotW;

    App.viewStartTime = 0;
    App.viewDuration = 100;
    window.draw();
    let badgeY = null;
    for (let i = 0; i < window.height; i++) {
      if (GSRMediaGraph.isOver(xAt(item.time), i)) {
        badgeY = i + 6;
        break;
      }
    }
    assert.ok(badgeY !== null);

    let begins = 0;
    let ends = 0;
    const origBegin = ui.beginMove;
    const origEnd = ui.endMove;
    ui.beginMove = (...a) => {
      begins++;
      return origBegin(...a);
    };
    ui.endMove = (...a) => {
      ends++;
      return origEnd(...a);
    };
    try {
      GSRMediaGraph.press(xAt(item.time), badgeY);
      assert.equal(
        begins,
        0,
        'press does not start a move before drag threshold',
      );
      assert.equal(GSRMediaGraph.dragging, true);

      // Scrubber clears while dragging a badge.
      let cleared = 0;
      const origClear = GSRRenderer._clearScrub;
      GSRRenderer._clearScrub = () => cleared++;
      GSRRenderer.handleScrubber(0, 100, 0, 10, 20, 300);
      GSRRenderer._clearScrub = origClear;
      assert.equal(cleared, 1, 'scrubber cleared during badge drag');

      GSRMediaGraph.release();
      assert.equal(begins, 0);
      assert.equal(ends, 0, 'plain click skips endMove');
    } finally {
      ui.beginMove = origBegin;
      ui.endMove = origEnd;
    }
  });

  it('rejects videos/HEIC, invalid EXIF GPS/time, malformed 64-bit MP4 box, and skips unmatched Collective thumbnails', async () => {
    const { isAudioFile, isPhotoFile, readMediaFiles } = await files();
    const { mp4HasVideoTrack, readMp4Header } = await import(
      '../../src/media/audio_time_reader.mjs'
    );
    const { parseJpegExif } = await import('../../src/media/exif_reader.mjs');

    // Browsers label these voice notes video/*, so the name counts too.
    for (const [name, type] of [
      ['note.mp4', 'video/mp4'],
      ['note.webm', 'video/webm'],
      ['note.3gp', 'video/3gpp'],
    ]) {
      assert.equal(isAudioFile({ name, type }), true, name);
    }
    assert.equal(
      isAudioFile({ name: 'clip.mov', type: 'video/quicktime' }),
      false,
    );
    assert.equal(isPhotoFile({ name: 'IMG.HEIC', type: 'image/heic' }), false);

    const videoBuf = buildSyntheticMp4WithVideo('vide');
    const audioBuf = buildSyntheticM4a(WALK_START, 12);
    assert.equal(mp4HasVideoTrack(videoBuf), true);
    assert.equal(mp4HasVideoTrack(audioBuf), false);

    const mislabelled = await readMediaFiles([
      {
        name: 'clip.mp4',
        size: videoBuf.byteLength,
        type: 'video/mp4',
        lastModified: 1700000000000,
        arrayBuffer: async () => videoBuf,
      },
    ]);
    assert.deepEqual(mislabelled.unreadable, ['clip.mp4']);
    assert.equal(mislabelled.items.length, 0);

    // Malformed 64-bit box with size < 16 returns null.
    const bad64 = new ArrayBuffer(16);
    const bv = new DataView(bad64);
    bv.setUint32(0, 1, false);
    new Uint8Array(bad64).set(new TextEncoder().encode('ftyp'), 4);
    bv.setUint32(8, 0, false);
    bv.setUint32(12, 8, false);
    assert.equal(
      await readMp4Header({
        size: 16,
        slice: (a, b) => ({ arrayBuffer: async () => bad64.slice(a, b) }),
      }),
      null,
    );

    // EXIF rejects (0, 0) GPS and invalid time digits.
    const zeroGps = parseJpegExif(
      buildSyntheticJpegExif('2026:12:14 25:99:99', null, { lat: 0, lon: 0 }),
    );
    assert.equal(zeroGps.wallEpoch, null);
    assert.equal(zeroGps.lat, null);
    assert.equal(zeroGps.lon, null);

    // Valid GPS is kept.
    const validGps = parseJpegExif(
      buildSyntheticJpegExif('2026:12:14 10:05:00', null, {
        lat: 51.5,
        lon: -0.1,
      }),
    );
    assert.ok(Math.abs(validGps.lat - 51.5) < 0.001);
    assert.ok(Math.abs(validGps.lon + 0.1) < 0.001);

    // Collective view skipThumbnails defers thumbnail generation.
    const deferred = await readMediaFiles(
      [photoFile('outside.jpg', '2026:12:14 18:00:00')],
      { skipThumbnails: true },
    );
    assert.equal(deferred.items.length, 1);
    assert.equal(deferred.items[0].item.thumbUrl, null);
  });
});
