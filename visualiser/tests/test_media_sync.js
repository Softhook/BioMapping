const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

/**
 * Build a minimal valid JPEG ArrayBuffer containing an EXIF APP1 block with
 * DateTimeOriginal and optional OffsetTimeOriginal.
 */
function buildSyntheticJpegExif(dateStr, offsetStr = null) {
  const te = new TextEncoder();
  const dateBytes = te.encode(`${dateStr}\0`); // 20 bytes
  const offsetBytes = offsetStr ? te.encode(`${offsetStr}\0`) : null;

  // Layout inside TIFF (little-endian):
  //   0..7   : TIFF header ("II", 42, ifd0Offset=8)
  //   8..25  : IFD0 (1 entry: ExifIFD pointer) + 4-byte nextIFD=0 -> 18 bytes (ends at 26)
  //   26..   : ExifIFD (1 or 2 entries) + 4-byte nextIFD=0
  const exifEntryCount = offsetBytes ? 2 : 1;
  const ifd0Offset = 8;
  const exifIfdOffset = ifd0Offset + 2 + 12 + 4; // 26
  const payloadOffset = exifIfdOffset + 2 + exifEntryCount * 12 + 4;
  const dateOff = payloadOffset;
  const offStrOff = dateOff + dateBytes.length;
  const tiffLen = offStrOff + (offsetBytes ? offsetBytes.length : 0);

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

  // IFD0: 1 entry -> TAG_EXIF_IFD (0x8769)
  view.setUint16(t + ifd0Offset, 1, true);
  view.setUint16(t + ifd0Offset + 2, 0x8769, true);
  view.setUint16(t + ifd0Offset + 4, 4, true); // LONG
  view.setUint32(t + ifd0Offset + 6, 1, true);
  view.setUint32(t + ifd0Offset + 10, exifIfdOffset, true);
  view.setUint32(t + ifd0Offset + 14, 0, true);

  // ExifIFD
  let p = t + exifIfdOffset;
  view.setUint16(p, exifEntryCount, true);
  p += 2;
  // DateTimeOriginal (0x9003)
  view.setUint16(p, 0x9003, true);
  view.setUint16(p + 2, 2, true); // ASCII
  view.setUint32(p + 4, dateBytes.length, true);
  view.setUint32(p + 8, dateOff, true);
  p += 12;
  if (offsetBytes) {
    // OffsetTimeOriginal (0x9011)
    view.setUint16(p, 0x9011, true);
    view.setUint16(p + 2, 2, true); // ASCII
    view.setUint32(p + 4, offsetBytes.length, true);
    view.setUint32(p + 8, offStrOff, true);
    p += 12;
  }
  view.setUint32(p, 0, true);

  bytes.set(dateBytes, t + dateOff);
  if (offsetBytes) bytes.set(offsetBytes, t + offStrOff);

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

describe('Synchronized media timestamp readers & track matching', () => {
  it('parses EXIF DateTimeOriginal and OffsetTimeOriginal from JPEG', async () => {
    const { parseJpegExif } = await import('../src/media/exif_reader.mjs');
    const buf = buildSyntheticJpegExif('2026:12:14 11:30:15', '+01:00');
    const res = parseJpegExif(buf);
    assert.ok(res);
    assert.equal(res.wallEpoch, Date.UTC(2026, 11, 14, 11, 30, 15) / 1000);
    assert.equal(res.utcEpoch, Date.UTC(2026, 11, 14, 10, 30, 15) / 1000);
    assert.equal(res.offsetStr, '+01:00');
  });

  it('parses MP4/M4A mvhd creation time and duration', async () => {
    const { parseMp4CreationTime, extractAudioTimestamp } = await import(
      '../src/media/audio_time_reader.mjs'
    );
    const targetUtc = Date.UTC(2026, 11, 14, 10, 32, 0) / 1000;
    // Standard Android/iOS recorder: creation_time === modification_time (end of clip)
    const buf = buildSyntheticM4a(targetUtc, 18.5, targetUtc);
    const res = parseMp4CreationTime(buf);
    assert.ok(res);
    assert.equal(res.utcEpoch, targetUtc);
    assert.equal(res.modificationEpoch, targetUtc);
    assert.equal(res.durationSec, 18.5);

    const extracted = extractAudioTimestamp(buf, 'My recording 1.m4a');
    assert.equal(extracted.source, 'mvhd');
    assert.equal(extracted.durationSec, 18.5);
    assert.equal(extracted.utcEpoch, targetUtc - 18.5);

    // Recorder that writes creation_time at start and modification_time at end
    const startWrittenBuf = buildSyntheticM4a(targetUtc, 60, targetUtc + 60);
    const extractedStart = extractAudioTimestamp(
      startWrittenBuf,
      'My recording 2.m4a',
    );
    assert.equal(extractedStart.source, 'mvhd');
    assert.equal(extractedStart.utcEpoch, targetUtc);

    // Short 4s clip with a 2s save delay (modSpan=2 != 4) still treats creation as end
    const shortDelayedBuf = buildSyntheticM4a(targetUtc, 4, targetUtc + 2);
    const extractedShort = extractAudioTimestamp(
      shortDelayedBuf,
      'My recording 3.m4a',
    );
    assert.equal(extractedShort.source, 'mvhd');
    assert.equal(extractedShort.utcEpoch, targetUtc - 4);
  });

  it('parses common Android voice recorder filenames', async () => {
    const { parseFilenameTimestamp } = await import(
      '../src/media/audio_time_reader.mjs'
    );
    const a = parseFilenameTimestamp('Recording_20261214_105512.m4a');
    assert.equal(a.wallEpoch, Date.UTC(2026, 11, 14, 10, 55, 12) / 1000);

    const b = parseFilenameTimestamp('Voice 261214_105512.m4a');
    assert.equal(b.wallEpoch, Date.UTC(2026, 11, 14, 10, 55, 12) / 1000);
  });

  it('matches media to track, detects whole-hour timezone shifts, and snaps out-and-back drags to local time', async () => {
    const {
      ingestMediaFiles,
      suggestHourOffset,
      shiftTrackMediaOffset,
      snapLatLngToTrackTime,
      nudgeMediaItem,
      removeMediaItem,
    } = await import('../src/media/track_media.mjs');

    const walkStart = Date.UTC(2026, 11, 14, 10, 0, 0) / 1000;
    // Out-and-back walk: 0..600s going north, 600..1200s returning south along the same street
    const drawPoints = [];
    for (let t = 0; t <= 600; t += 10) {
      drawPoints.push({ time: t, lat: 51.5 + (t / 600) * 0.005, lon: -0.1 });
    }
    for (let t = 610; t <= 1200; t += 10) {
      drawPoints.push({
        time: t,
        lat: 51.5 + ((1200 - t) / 600) * 0.005,
        lon: -0.1,
      });
    }

    const track = {
      id: 't1',
      name: 'test_walk.csv',
      mediaItems: [],
      mediaOffsetSec: 0,
      analyzer: {
        recordingStartTime: walkStart,
        raw: drawPoints,
        getCoordinates: () => null,
      },
    };

    // Drop a photo 1 hour ahead (simulating a timezone shift)
    const shiftedJpeg = buildSyntheticJpegExif('2026:12:14 11:05:00', '+00:00');
    const fakePhoto = {
      name: 'PXL_shifted.jpg',
      type: 'image/jpeg',
      lastModified: 0,
      arrayBuffer: async () => shiftedJpeg,
    };

    const res = await ingestMediaFiles(track, [fakePhoto], drawPoints);
    assert.equal(res.matchedCount, 0);
    assert.equal(res.unmatchedCount, 1);
    assert.ok(res.hourSuggestion);
    assert.equal(res.hourSuggestion.shiftHours, -1);

    // Apply the suggested -1h shift
    shiftTrackMediaOffset(track, res.hourSuggestion.shiftSec, drawPoints);
    const item = track.mediaItems[0];
    assert.equal(item.matched, true);
    assert.equal(item.time, 300); // 10:05:00 -> 300s into walk
    assert.equal(suggestHourOffset(track), null);

    // Out-and-back snap test: near t=300s, dragging slightly north snaps to ~360s (outbound), NOT ~840s (return)
    const snapped = snapLatLngToTrackTime(
      51.5 + (360 / 600) * 0.005,
      -0.1,
      item.time,
      track.analyzer,
      drawPoints,
    );
    assert.ok(snapped);
    assert.equal(snapped.time, 360);

    // Per-item nudge + duplicate guard + HEIC guard + remove
    nudgeMediaItem(track, item.id, -5, drawPoints);
    assert.equal(item.time, 295);

    const { isUnsupportedHeicFile } = await import(
      '../src/media/track_media.mjs'
    );
    assert.equal(
      isUnsupportedHeicFile({ name: 'IMG_001.HEIC', type: '' }),
      true,
    );
    assert.equal(
      isUnsupportedHeicFile({ name: 'IMG_001.jpg', type: 'image/jpeg' }),
      false,
    );

    const dupPhoto = {
      name: 'PXL_dup.jpg',
      size: 12345,
      type: 'image/jpeg',
      lastModified: 1700000000000,
      arrayBuffer: async () => shiftedJpeg,
    };
    const r1 = await ingestMediaFiles(track, [dupPhoto], drawPoints);
    const r2 = await ingestMediaFiles(track, [dupPhoto], drawPoints);
    assert.equal(r1.added.length, 1);
    assert.equal(r2.added.length, 0);
    assert.equal(r2.skippedDuplicates, 1);

    assert.equal(removeMediaItem(track, item.id), true);
    assert.equal(track.mediaItems.length, 1);
  });

  it('GSRGlobe3DMedia triggers elastic-time slowdown on replay voice notes and clears on tour end', async () => {
    const { GSRGlobe3DMedia } = await import('../src/media/globe3d_media.mjs');
    const manager = { _mediaSlowdown: false };
    const track = {
      mediaHidden: false,
      mediaItems: [
        {
          id: 'p1',
          type: 'photo',
          name: 'bridge.jpg',
          time: 100,
          matched: true,
        },
        {
          id: 'a1',
          type: 'audio',
          name: 'note.m4a',
          time: 150,
          durationSec: 12,
          matched: true,
        },
      ],
    };

    GSRGlobe3DMedia.onTourEnd(manager);
    // Replay passes photo at t=100 (no document in Node -> no-op card, no slowdown)
    GSRGlobe3DMedia.onReplayProgress(manager, track, 99);
    GSRGlobe3DMedia.onReplayProgress(manager, track, 100.5);
    assert.equal(manager._mediaSlowdown, false);
    assert.equal(GSRGlobe3DMedia._seenReplayIds.has('p1'), true);

    // Replay passes audio at t=150 with overshoot to 153 — a later item at t=152
    // must NOT be prematurely marked seen when snapping back to t=150
    track.mediaItems.push({
      id: 'p_after',
      type: 'photo',
      name: 'later.jpg',
      time: 152,
      matched: true,
    });
    GSRGlobe3DMedia.onReplayProgress(manager, track, 153);
    assert.equal(GSRGlobe3DMedia._seenReplayIds.has('a1'), true);
    assert.equal(GSRGlobe3DMedia._seenReplayIds.has('p_after'), false);

    // Forward hotspot jump (`jumped: true`) skips earlier unseen items cleanly
    track.mediaItems.push({
      id: 'a_skipped',
      type: 'audio',
      name: 'skipped.m4a',
      time: 170,
      durationSec: 10,
      matched: true,
    });
    GSRGlobe3DMedia.onReplayProgress(manager, track, 220, { jumped: true });
    assert.equal(GSRGlobe3DMedia._seenReplayIds.has('a_skipped'), true);

    // Hiding media tears down any active audio sync
    manager._mediaSlowdown = true;
    manager._mediaAudioSync = { audio: null, startTime: 150 };
    track.mediaHidden = true;
    GSRGlobe3DMedia.onReplayProgress(manager, track, 221);
    assert.equal(manager._mediaSlowdown, false);
    assert.equal(manager._mediaAudioSync, null);
    track.mediaHidden = false;

    // Tour end resets seen IDs and slowdown
    manager._mediaSlowdown = true;
    GSRGlobe3DMedia.onTourEnd(manager);
    assert.equal(manager._mediaSlowdown, false);
    assert.equal(GSRGlobe3DMedia._seenReplayIds.size, 0);
  });

  it('GSRGlobeReplayTour locks replay clock to synced audio, links pause/resume, and stops audio on hotspot step', async () => {
    const { GSRGlobeReplayTour } = await import(
      '../src/map/globe3d/replay_tour.mjs'
    );

    const pts = [
      { time: 0, lat: 51.5, lon: -0.1, origIdx: 0 },
      { time: 100, lat: 51.501, lon: -0.1, origIdx: 1 },
      { time: 200, lat: 51.502, lon: -0.1, origIdx: 2 },
    ];
    let stopped = false;
    const fakeAudio = {
      currentTime: 0,
      paused: false,
      ended: false,
      pause() {
        this.paused = true;
      },
      play() {
        this.paused = false;
        return Promise.resolve();
      },
    };

    const mgr = Object.create(GSRGlobeReplayTour.prototype);
    mgr.viewer = {};
    mgr.currentDrawPoints = pts;
    mgr.currentPeaks = [{ time: 160, excluded: false }];
    mgr.currentAnalyzer = { responseDelay: 2 };
    mgr.wallPrimitive = null;
    mgr._isPaused = false;
    mgr._autoCameraSpeed = 1.0;
    mgr._mediaSlowdown = true;
    let audioStart = 30;
    mgr._mediaAudioSync = {
      audio: fakeAudio,
      startTime: 30,
      getStartTime: () => audioStart,
      stop: () => {
        stopped = true;
        fakeAudio.pause();
        mgr._mediaAudioSync = null;
        mgr._mediaSlowdown = false;
      },
    };
    mgr._replay = { time: 34, lastTickMs: 1000, tip: null };
    mgr._applyReplayReveal = () => {};
    mgr._updateReplayCamera = () => {};
    mgr.setScrubPosition = () => {};
    mgr._tourHotspots = () => [];
    mgr._replayCallback = null;

    // Audio at 0s -> snaps replay clock from overshot 34s back to 30s
    mgr._replayTick(1200);
    assert.equal(mgr._replay.time, 30);

    // Audio advances to 12.5s -> replay clock locks to 42.5s regardless of frame dt
    fakeAudio.currentTime = 12.5;
    mgr._replayTick(1216);
    assert.equal(mgr._replay.time, 42.5);

    // Live nudge (-5s) shifts synced replay clock immediately to 37.5s
    audioStart = 25;
    mgr._replayTick(1224);
    assert.equal(mgr._replay.time, 37.5);
    audioStart = 30;

    // Scrubbing audio backward to 5s pulls replay clock back to 35s
    fakeAudio.currentTime = 5.0;
    mgr._replayTick(1232);
    assert.equal(mgr._replay.time, 35.0);

    // Pause/resume tour links to audio
    mgr._pauseReplayTour();
    assert.equal(fakeAudio.paused, true);
    mgr._resumeReplayTour();
    assert.equal(fakeAudio.paused, false);

    // Stepping to next hotspot invokes stop() teardown cleanly
    mgr._stepReplayTour(1);
    assert.equal(stopped, true);
    assert.equal(mgr._mediaAudioSync, null);
    assert.equal(mgr._mediaSlowdown, false);
    assert.equal(fakeAudio.paused, true);
    assert.equal(mgr._replay.time, 154); // 160 - 2 (responseDelay) - 4 (HOTSPOT_LEAD_S)
  });

  it('round-trips synchronized photos, voice notes, and offsets through JSZip', async () => {
    const JSZip = require('jszip');
    const {
      serializeTrackMediaForZip,
      restoreTrackMediaFromZip,
      cleanupTrackMedia,
    } = await import('../src/media/track_media.mjs');

    const walkStart = Date.UTC(2026, 11, 14, 10, 0, 0) / 1000;
    const raw = [
      { time: 0, lat: 51.5, lon: -0.1 },
      { time: 600, lat: 51.505, lon: -0.1 },
    ];
    const jpegBytes = new Uint8Array(
      buildSyntheticJpegExif('2026:12:14 10:02:00', '+00:00'),
    );
    const m4aBytes = new Uint8Array(buildSyntheticM4a(walkStart + 180, 14));

    const sourceTrack = {
      id: 't1',
      name: 'morning_walk.csv',
      mediaOffsetSec: -12,
      mediaHidden: false,
      analyzer: {
        recordingStartTime: walkStart,
        raw,
        getCoordinates: (t) => ({
          lat: 51.5 + (t / 600) * 0.005,
          lon: -0.1,
        }),
      },
      mediaItems: [
        {
          id: 'p1',
          type: 'photo',
          name: 'bridge.jpg',
          mime: 'image/jpeg',
          blob: new Blob([jpegBytes], { type: 'image/jpeg' }),
          sourceTimeEpoch: walkStart + 120,
          timeSource: 'exif',
          itemOffsetSec: 4,
          manualTime: null,
          durationSec: 0,
          exifLat: 51.501,
          exifLon: -0.1,
          directionDeg: 90,
        },
        {
          id: 'a1',
          type: 'audio',
          name: 'Voice_100300.m4a',
          mime: 'audio/mp4',
          blob: new Blob([m4aBytes], { type: 'audio/mp4' }),
          sourceTimeEpoch: walkStart + 180,
          timeSource: 'mvhd',
          itemOffsetSec: 0,
          manualTime: null,
          durationSec: 14,
          exifLat: null,
          exifLon: null,
          directionDeg: null,
        },
      ],
    };

    const zip = new JSZip();
    const meta = await serializeTrackMediaForZip(
      sourceTrack,
      '01_morning_walk',
      zip,
      { resizePhotos: false },
    );
    assert.ok(meta);
    assert.equal(meta.mediaOffsetSec, -12);
    assert.equal(meta.media.length, 2);
    assert.equal(
      meta.media[0].file,
      'media/01_morning_walk/photos/001_bridge.jpg',
    );
    assert.equal(
      meta.media[1].file,
      'media/01_morning_walk/audio/001_Voice_100300.m4a',
    );

    // Generate real zip binary and reload it cleanly
    const zipBytes = await zip.generateAsync({ type: 'uint8array' });
    const reloadedZip = await JSZip.loadAsync(zipBytes);

    const restoredTrack = {
      id: 't2',
      name: 'morning_walk.csv',
      mediaOffsetSec: 0,
      mediaItems: [],
      analyzer: sourceTrack.analyzer,
    };
    await restoreTrackMediaFromZip(restoredTrack, meta, reloadedZip);

    assert.equal(restoredTrack.mediaOffsetSec, -12);
    assert.equal(restoredTrack.mediaItems.length, 2);
    const p = restoredTrack.mediaItems.find((m) => m.type === 'photo');
    const a = restoredTrack.mediaItems.find((m) => m.type === 'audio');
    assert.equal(p.name, 'bridge.jpg');
    assert.equal(p.matched, true);
    assert.equal(p.time, 112); // 120 - 12 + 4
    assert.equal(p.directionDeg, 90);
    assert.equal(a.name, 'Voice_100300.m4a');
    assert.equal(a.matched, true);
    assert.equal(a.time, 168); // 180 - 12
    assert.equal(a.durationSec, 14);

    cleanupTrackMedia(restoredTrack);
    assert.equal(restoredTrack.mediaItems.length, 0);
  });

  it('bootApp integration: Media card hides when empty, shows on media add, hides on view switch, and hides cleanly when deleting the last item', async () => {
    const { bootApp } = require('./support/boot_app.js');
    const env = await bootApp();
    try {
      const { window } = env;
      window.setup();
      const { AppState, GSRTrackManager, GSRMediaUI } = window;
      const doc = window.document;

      const walkStart = Date.UTC(2026, 11, 14, 10, 0, 0) / 1000;
      const csvLines = [
        `# RecordingStartTime:${walkStart}`,
        'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
      ];
      for (let t = 0; t <= 120; t += 1) {
        csvLines.push(
          `${t.toFixed(2)},${(51.5 + t * 0.00002).toFixed(7)},-0.1000000,1.0,1.5,8,3,1.5,0.0,${(2.0 + Math.sin(t / 10) * 0.3).toFixed(2)},3.0`,
        );
      }

      const track = GSRTrackManager._addTrackFromCsv(
        csvLines.join('\n'),
        'track_media_test',
        'media_walk.csv',
      );
      assert.ok(track);
      GSRTrackManager.switchActiveTrack(track.id);

      const card = doc.getElementById('mediaCard');
      assert.ok(card);
      // Hidden before any media is attached
      assert.equal(card.hidden, true);

      // Drop 2 photos onto the open track
      const jpg1 = buildSyntheticJpegExif('2026:12:14 10:00:30', '+00:00');
      const jpg2 = buildSyntheticJpegExif('2026:12:14 10:01:15', '+00:00');
      const files = [
        {
          name: 'photo1.jpg',
          size: jpg1.byteLength,
          type: 'image/jpeg',
          lastModified: 1700000001000,
          arrayBuffer: async () => jpg1,
        },
        {
          name: 'photo2.jpg',
          size: jpg2.byteLength,
          type: 'image/jpeg',
          lastModified: 1700000002000,
          arrayBuffer: async () => jpg2,
        },
      ];
      await GSRMediaUI.addFilesToActiveTrack(files);

      assert.equal(card.hidden, false);
      assert.equal(track.mediaItems.length, 2);
      assert.equal(doc.querySelectorAll('#mediaItemList li').length, 2);

      // Switching away from Single View hides the Media card
      AppState.viewMode = 'collective';
      GSRMediaUI.refresh();
      assert.equal(card.hidden, true);

      // Switching back to Single View restores it
      AppState.viewMode = 'single';
      GSRMediaUI.refresh();
      assert.equal(card.hidden, false);

      // Delete first photo -> 1 left
      GSRMediaUI.removeItem(track.mediaItems[0].id);
      assert.equal(track.mediaItems.length, 1);
      assert.equal(card.hidden, false);
      assert.equal(doc.querySelectorAll('#mediaItemList li').length, 1);

      // Delete the LAST photo -> 0 left, card hides, list is cleared
      GSRMediaUI.removeItem(track.mediaItems[0].id);
      assert.equal(track.mediaItems.length, 0);
      assert.equal(card.hidden, true);
      assert.equal(doc.querySelectorAll('#mediaItemList li').length, 0);

      // Regression: media markers & audio duration bands must plot on place time
      // (viewStartTime..viewEndTime), not shifted by the GSR Response delay.
      globalThis.width = window.width = 1000;
      globalThis.height = window.height = 400;
      track.mediaItems.push({
        id: 'audio-delay-test',
        type: 'audio',
        name: 'voice_note.m4a',
        time: 30,
        durationSec: 12,
        matched: true,
        manualTime: 30,
        itemOffsetSec: 0,
      });
      AppState.viewStartTime = 0;
      AppState.viewDuration = 100;
      const expectedX =
        window.GSR_CONST.MARGIN.left +
        ((30 - 0) / 100) *
          (window.width -
            window.GSR_CONST.MARGIN.left -
            window.GSR_CONST.MARGIN.right);

      for (const graphView of ['signal', 'phasic', 'motion']) {
        AppState.graphView = graphView;
        AppState.setResponseDelay(5);
        AppState.viewStartTime = 0;
        AppState.viewDuration = 100;
        window.draw();
        const targetDelayed = AppState._mediaClickTargets.find(
          (t) => t.id === 'audio-delay-test',
        );
        assert.ok(
          targetDelayed,
          `media marker should be drawn in ${graphView} view`,
        );
        assert.ok(
          Math.abs(targetDelayed.x - expectedX) < 1e-6,
          `${graphView} view: expected place-time x=${expectedX}, got ${targetDelayed.x}`,
        );

        AppState.setResponseDelay(0);
        AppState.viewStartTime = 0;
        AppState.viewDuration = 100;
        window.draw();
        const targetZero = AppState._mediaClickTargets.find(
          (t) => t.id === 'audio-delay-test',
        );
        assert.ok(targetZero);
        assert.ok(
          Math.abs(targetDelayed.x - targetZero.x) < 1e-6,
          `${graphView} view: media marker x should not move with Response delay`,
        );
      }
    } finally {
      env.cleanup?.();
    }
  });
});
