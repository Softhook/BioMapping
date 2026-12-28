// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Verifies standardised popup structure, headers and close buttons.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bootApp } = require('../support/boot_app');

const APP_DIR = path.join(__dirname, '..', '..');

test('index.html loads leaflet.css before styles.css and standardises static close buttons', () => {
  const html = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
  assert.ok(
    html.indexOf('href="vendor/leaflet/leaflet.css"') <
      html.indexOf('href="styles.css"'),
    'leaflet.css must load before styles.css',
  );

  const dom = new JSDOM(html);
  const doc = dom.window.document;
  try {
    for (const id of [
      'btnGsrMediaCardClose',
      'g3dTourMediaClose',
      'svModalCloseBtn',
      'btnMediaViewerClose',
    ]) {
      const btn = doc.getElementById(id);
      assert.ok(btn?.classList.contains('popup-close-btn'), `#${id}`);
      assert.strictEqual(btn.getAttribute('aria-label'), 'Close', `#${id}`);
      assert.strictEqual(btn.textContent.trim(), '', `#${id} uses CSS cross`);
    }
    const svDialog = doc.querySelector('#streetviewModal [role="dialog"]');
    assert.strictEqual(svDialog?.getAttribute('aria-modal'), 'true');
    assert.strictEqual(
      svDialog?.getAttribute('aria-labelledby'),
      'streetviewModalTitle',
    );
  } finally {
    dom.window.close();
  }
});

test('MapPopups builds .popup-header rows for single, hotspot, collective, and Arousal Place popups', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  window.L = {
    ...window.L,
    DomUtil: {
      create(tag, className, parent) {
        const el = doc.createElement(tag);
        if (className) el.className = className;
        if (parent) parent.appendChild(el);
        return el;
      },
    },
    DomEvent: {
      on(el, ev, fn) {
        el.addEventListener(ev, fn);
      },
      stopPropagation(e) {
        e?.stopPropagation?.();
      },
      disableClickPropagation() {},
    },
  };
  const marker = { closePopup() {}, getPopup: () => null };
  const peak = { index: 0, time: 10, label: 'Bridge', excluded: false };
  const hotspot = { index: 1, time: 20, label: '', excluded: false };
  const analyzer = {
    raw: [{ lat: 51.5, lon: -0.1, val: 1 }],
    peaks: [peak, hotspot],
    memorableEvents: [hotspot],
    sampleRate: 1,
    formatClockTime: () => '10:02:13',
    getCoordinates: () => ({ lat: 51.5, lon: -0.1 }),
    placeRowOf: (i) => i,
  };

  const single = window.MapPopups.buildSinglePeakPopup(
    analyzer,
    peak,
    0,
    { lat: 51.5, lon: -0.1 },
    marker,
  );
  assert.match(single.firstElementChild.textContent, /Peak #1/);
  assert.ok(single.querySelector('.popup-dot'), 'peak uses a red dot');
  assert.strictEqual(
    single.querySelector('.fa-wave-square'),
    null,
    'peak does not use the square-wave icon',
  );
  assert.strictEqual(
    single.querySelector('textarea').getAttribute('aria-label'),
    'Peak label',
  );
  for (const b of single.querySelectorAll('button')) {
    assert.strictEqual(b.getAttribute('type'), 'button');
  }

  const hot = window.MapPopups.buildSinglePeakPopup(
    analyzer,
    hotspot,
    1,
    { lat: 51.5, lon: -0.1 },
    marker,
  );
  assert.match(hot.firstElementChild.textContent, /Hotspot #2/);
  assert.ok(hot.querySelector('.fa-star'), 'hotspot keeps the star icon');

  const prevOpenSV = window.GSRUI.openStreetView;
  let svLabel = null;
  window.GSRUI.openStreetView = (_lat, _lon, label) => {
    svLabel = label;
  };
  try {
    hot.querySelector('.streetview').click();
  } finally {
    window.GSRUI.openStreetView = prevOpenSV;
  }
  assert.strictEqual(
    svLabel,
    'Hotspot #2',
    'unlabeled hotspot passes Hotspot #2 to Street View',
  );

  const col = window.MapPopups.buildCollectivePeakPopup(
    { id: 't1', name: 'Canal Walk', color: '#0d9488', analyzer },
    peak,
    0,
    51.5,
    -0.1,
    marker,
  );
  assert.ok(col.querySelector('.popup-dot'));
  assert.match(col.firstElementChild.textContent, /Canal Walk · Peak #1/);

  const record = {
    label: 'Market Square',
    memberCount: 3,
    trackCount: 1,
    visitCount: 2,
    provisional: true,
    rate: 1.5,
    energy: 4.2,
    dwellSeconds: 75,
    meanAmp: 0.4,
    maxAmp: 0.8,
    firstTime: 30,
    osm: null,
  };
  const popupFor = (activeTrackCount) =>
    window.MapPopups.buildArousalPlacePopup(record, { activeTrackCount });
  const place = popupFor(1);
  assert.ok(place.firstElementChild.classList.contains('popup-header'));
  assert.match(place.firstElementChild.textContent, /3 peaks/);
  assert.doesNotMatch(place.textContent, /Walks reacted/);
  assert.match(
    popupFor(2).textContent,
    /Walks reacted:1 of 2 that passed \(provisional\)/,
  );
});

test('the graph card opens with a header that names the photo without its file extension', async () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="gsrMediaCard" hidden><div id="gsrMediaCardBody"></div></div>
  </body>`);
  const prevDoc = global.document;
  global.document = dom.window.document;
  try {
    const { GSRGraphMediaCard } = await import('../../src/ui/media_viewer.mjs');
    const item = {
      id: 'm1',
      type: 'photo',
      name: 'harbour.jpg',
      aspect: 4 / 3,
      time: 10,
      matched: true,
      objectUrl: 'blob:test',
    };
    const voice = {
      id: 'm2',
      type: 'audio',
      name: 'note.m4a',
      aspect: 0,
      time: 12,
      matched: true,
      objectUrl: 'blob:audio',
    };
    const track = {
      id: 't1',
      analyzer: {
        raw: [{ val: 2.5 }],
        filtered: [{ val: 2.5 }],
        findClosestIndex: () => 0,
        readingAt: () => 0,
      },
      mediaItems: [item, voice],
    };
    GSRGraphMediaCard.open(track, item);
    const body = dom.window.document.getElementById('gsrMediaCardBody');
    const header = body.firstElementChild;
    assert.ok(header.classList.contains('popup-header'));
    assert.ok(header.querySelector('.fa-camera'));
    assert.strictEqual(header.textContent, 'harbour');
    assert.doesNotMatch(body.innerHTML, /\.jpg/, 'no file extension anywhere');
    assert.match(
      body.querySelector('.media-popup-sub').textContent,
      /2\.50 μS/,
    );
    assert.ok(body.style.width, 'as wide as its photo');
    assert.ok(body.style.getPropertyValue('--photo-height'));
    const removeBtn = body.querySelector('.media-popup-btn.delete-btn');
    assert.strictEqual(
      removeBtn?.getAttribute('aria-label'),
      'Remove it from this walk',
    );
    assert.strictEqual(
      removeBtn?.querySelector('i')?.getAttribute('aria-hidden'),
      'true',
    );

    GSRGraphMediaCard.open(track, voice);
    assert.strictEqual(body.style.width, '');
    assert.strictEqual(
      body.style.getPropertyValue('--photo-height'),
      '',
      'switching to a voice note clears stale --photo-height',
    );
  } finally {
    global.document = prevDoc;
    dom.window.close();
  }
});

test('the arrows of the graph card are hidden when there is only one photo', () => {
  const css = fs.readFileSync(path.join(APP_DIR, 'styles.css'), 'utf8');
  assert.match(
    css,
    /\.gsr-media-card-nav\[hidden\][^{}]*\{\s*display:\s*none;/,
  );
  assert.match(css, /\.media-viewer-nav\[hidden\][^{}]*\{\s*display:\s*none;/);
});

test('mediaName drops the file extension, and calls a camera-numbered photo "Photo"', async () => {
  const { mediaName } = await import('../../src/media/track_media.mjs');
  for (const [file, name] of [
    ['IMG_20261215_084108644_HDR.jpg', 'Photo'],
    ['PXL_20261214_105512123.MP.jpg', 'Photo'],
    ['20261214_105512.jpg', 'Photo'],
    ['IMG_0042.jpeg', 'Photo'],
    ['DSC01234.JPG', 'Photo'],
    ['IMG-20261214-WA0001.jpg', 'Photo'],
    ['WhatsApp Image 2026-12-14 at 10.55.12.jpeg', 'Photo'],
    ['IMG_20261215 bridge.jpg', 'IMG_20261215 bridge'],
    ['Bridge 2026.jpg', 'Bridge 2026'],
    ['Мост 2026.jpg', 'Мост 2026'],
    ['St. Mary.v2.JPEG', 'St. Mary.v2'],
    ['no extension', 'no extension'],
    ['.jpg', '.jpg'],
  ]) {
    assert.strictEqual(mediaName({ type: 'photo', name: file }), name);
  }
  for (const [file, name] of [
    ['My recording 5.m4a', 'My recording 5'],
    ['20261214_105512.m4a', '20261214_105512'],
  ]) {
    assert.strictEqual(mediaName({ type: 'audio', name: file }), name);
  }
});

test('Street View takes the keyboard focus, and gives it back when shut', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const opener = doc.createElement('button');
  doc.body.append(opener);
  opener.focus();
  window.GSRUI.openStreetView(51.5, -0.1, 'Bridge', 90);
  assert.strictEqual(doc.activeElement.id, 'svTabGoogle');
  window.GSRUI.closeStreetViewModal();
  assert.strictEqual(doc.activeElement, opener);
});

test('peak popup renders a compact .popup-peak-meta summary when measurements exist', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  window.L = {
    ...window.L,
    DomUtil: {
      create(tag, className, parent) {
        const el = doc.createElement(tag);
        if (className) el.className = className;
        if (parent) parent.appendChild(el);
        return el;
      },
    },
    DomEvent: {
      on(el, ev, fn) {
        el.addEventListener(ev, fn);
      },
      stopPropagation(e) {
        e?.stopPropagation?.();
      },
      disableClickPropagation() {},
    },
  };
  const marker = { closePopup() {}, getPopup: () => null };
  const formattedTimes = [];
  const analyzer = {
    raw: [{ lat: 51.5, lon: -0.1, val: 1 }],
    peaks: [],
    memorableEvents: [],
    sampleRate: 1,
    responseDelay: 2,
    formatClockTime: (t) => {
      formattedTimes.push(t);
      return '10:02:13';
    },
    getCoordinates: () => ({ lat: 51.5, lon: -0.1 }),
    placeRowOf: (i) => i,
  };
  const full = window.MapPopups.buildSinglePeakPopup(
    analyzer,
    {
      index: 0,
      time: 135,
      onsetTime: 133,
      amplitude: 0.4567,
      qualityScore: 0.85,
      label: '',
    },
    0,
    { lat: 51.5, lon: -0.1 },
    marker,
  );
  assert.ok(full.firstElementChild.classList.contains('popup-header'));
  assert.deepStrictEqual(formattedTimes, [133]);
  assert.strictEqual(
    full.querySelector('.popup-peak-meta')?.textContent,
    '10:02:13 · 0.457 µS · 2.0 s rise · 85% quality',
  );

  const bare = window.MapPopups.buildSinglePeakPopup(
    analyzer,
    { index: 0, label: '' },
    0,
    { lat: 51.5, lon: -0.1 },
    marker,
  );
  assert.strictEqual(bare.querySelector('.popup-peak-meta'), null);
});

test('Street View switches between its two tabs, and a click outside shuts it', async () => {
  const { window } = await bootApp();
  window.setup();
  const $ = (id) => window.document.getElementById(id);
  window.GSRUI.openStreetView(51.5, -0.1, 'Bridge', 90);
  const active = () =>
    ['svTabGoogle', 'svTabMapillary'].filter((id) =>
      $(id).classList.contains('active'),
    );
  assert.deepStrictEqual(active(), ['svTabGoogle']);
  $('svTabMapillary').click();
  assert.deepStrictEqual(active(), ['svTabMapillary']);
  $('svTabGoogle').click();
  assert.deepStrictEqual(active(), ['svTabGoogle']);
  $('streetviewModal').click();
  assert.strictEqual($('streetviewModal').style.display, 'none');
});

test('going to the next item in the viewer stops the voice note that was playing', async () => {
  const { window } = await bootApp();
  const { GSRMediaViewer } = await import('../../src/ui/media_viewer.mjs');
  const paused = [];
  const proto = window.HTMLMediaElement.prototype;
  proto.play = function () {
    this._on = true;
    return Promise.resolve();
  };
  proto.pause = function () {
    this._on = false;
    paused.push(this);
  };
  Object.defineProperty(proto, 'paused', {
    configurable: true,
    get() {
      return !this._on;
    },
  });
  const item = (id, type) => ({
    id,
    type,
    name: id,
    time: 10,
    durationSec: 5,
    leadSec: 0,
    matched: true,
    objectUrl: `blob:${id}`,
  });
  const items = [item('note', 'audio'), item('photo', 'photo')];
  GSRMediaViewer.open(items[0], {}, null, { items, captionFor: () => ({}) });
  const player = window.document.querySelector('#mediaViewerBody audio');
  await player.play();
  player.dispatchEvent(new window.Event('play'));
  assert.strictEqual(player.paused, false);
  GSRMediaViewer.step(1);
  assert.ok(window.document.querySelector('#mediaViewerBody img'), 'the photo');
  assert.strictEqual(player.paused, true, 'no sound under the photo');
  GSRMediaViewer.close();
});
