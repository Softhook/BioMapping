/**
 * The Track Library's rows: GSRTrackManager.renderTrackList(), and renaming a
 * walk in its row.
 *
 * Run: node --test tests/ui/test_track_list_render.js
 */

const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');

const { window } = new JSDOM(
  '<div id="trackListContainer"><ul id="trackList"></ul></div>',
);
global.window = window;
global.document = window.document;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;
global.noLoop = () => {};
global.loop = () => {};
global.redraw = () => {};
global.windowResized = () => {};
global.requestAnimationFrame = () => {};

const { GSRTrackManager } = require('../../src/ui/tracks.mjs');
const { AppState } = require('../../src/core/app_state.mjs');

const list = document.getElementById('trackList');
const row = (id) => list.querySelector(`[data-track-id="${id}"]`);
const shownName = (id) => row(id).querySelector('.track-name');
const box = () => list.querySelector('.name-box');

function fakeTrack(id, name) {
  return {
    id,
    name,
    color: '#f00',
    enabled: true,
    filterParams: {},
    analyzer: { raw: [{ time: 0 }, { time: 10 }], integrity: null },
  };
}

function setup(...tracks) {
  AppState.dropZone = document.createElement('div');
  AppState.viewMode = 'single';
  AppState.collectiveManager = {
    tracks,
    getTrack: (id) => tracks.find((t) => t.id === id),
  };
  AppState.activeTrackId = tracks[0].id;
  AppState.analyzer = tracks[0].analyzer;
  GSRTrackManager.renderTrackList();
  return tracks;
}

function rename(id, typed) {
  row(id).querySelector('.edit-btn').click();
  box().value = typed;
}

function press(key) {
  box().dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
    }),
  );
}

test('the pencil puts a box with the name in place of the name', () => {
  setup(fakeTrack('a', 'Alpha'), fakeTrack('b', 'Beta'));
  row('b').querySelector('.edit-btn').click();
  assert.ok(row('b').contains(box()));
  assert.strictEqual(box().value, 'Beta');
  assert.strictEqual(document.activeElement, box());
  assert.strictEqual(shownName('b').hidden, true);
  assert.strictEqual(shownName('a').hidden, false);
});

test('Enter keeps the new name, without the spaces around it', () => {
  const [a] = setup(fakeTrack('a', 'Alpha'));
  rename('a', '  Canal walk ');
  press('Enter');
  assert.strictEqual(a.name, 'Canal walk');
  assert.strictEqual(shownName('a').textContent, 'Canal walk');
  assert.strictEqual(shownName('a').hidden, false);
  assert.strictEqual(box(), null);
});

test('Escape, or an empty box, keeps the old name', () => {
  const [a] = setup(fakeTrack('a', 'Alpha'));
  rename('a', 'not this');
  press('Escape');
  assert.strictEqual(a.name, 'Alpha');
  assert.strictEqual(shownName('a').hidden, false);
  rename('a', '   ');
  press('Enter');
  assert.strictEqual(a.name, 'Alpha');
  assert.strictEqual(shownName('a').textContent, 'Alpha');
});

test('a click elsewhere keeps the new name and still reaches what it was on', () => {
  const [a] = setup(fakeTrack('a', 'Alpha'), fakeTrack('b', 'Beta'));
  rename('a', 'Canal walk');
  // The box closes as the mouse button goes down. The click only follows if
  // the button under the mouse is still in the page by then.
  const pencil = row('b').querySelector('.edit-btn');
  box().blur();
  assert.strictEqual(a.name, 'Canal walk');
  assert.ok(pencil.isConnected, 'the list was not rebuilt');
  pencil.click();
  assert.ok(row('b').contains(box()));
});

test('renderTrackList rebuilds when a track was added, removed, or reordered', () => {
  const ids = () => [...list.children].map((li) => li.dataset.trackId);
  const tracks = setup(fakeTrack('a', 'A'), fakeTrack('b', 'B'));
  assert.deepStrictEqual(ids(), ['a', 'b']);
  tracks.reverse();
  GSRTrackManager.renderTrackList();
  assert.deepStrictEqual(ids(), ['b', 'a']);
  tracks.push(fakeTrack('c', 'C'));
  GSRTrackManager.renderTrackList();
  assert.deepStrictEqual(ids(), ['b', 'a', 'c']);
});

test("a row's pencil and bin are named for a screen reader, not by their icons", () => {
  setup(fakeTrack('a', 'Alpha'));
  for (const [button, name] of [
    ['.edit-btn', 'Rename track'],
    ['.delete-btn', 'Remove track'],
  ]) {
    const el = row('a').querySelector(button);
    assert.strictEqual(el.getAttribute('aria-label'), name);
    assert.strictEqual(
      el.querySelector('i').getAttribute('aria-hidden'),
      'true',
    );
  }
});

test('selecting text in the name box, and letting go below it, does not open the walk', () => {
  const real = GSRTrackManager.switchActiveTrack;
  const opened = [];
  GSRTrackManager.switchActiveTrack = (id) => opened.push(id);
  try {
    setup(fakeTrack('a', 'Alpha'), fakeTrack('b', 'Beta'));
    row('b').querySelector('.edit-btn').click();
    // The browser sends the click to what holds both ends of the drag, and the
    // box keeps the keyboard.
    row('b').querySelector('.track-details').click();
    assert.deepStrictEqual(opened, []);
    assert.ok(box(), 'still being typed');

    box().dispatchEvent(new window.Event('blur'));
    row('b').querySelector('.track-details').click();
    assert.deepStrictEqual(opened, ['b'], 'a click opens it as before');
  } finally {
    GSRTrackManager.switchActiveTrack = real;
  }
});

test('a recording that was cut short or damaged is marked in the list', () => {
  const withIntegrity = (id, integrity) => {
    const track = fakeTrack(id, id);
    track.analyzer.integrity = integrity;
    return track;
  };
  setup(
    withIntegrity('good', { status: 'verified' }),
    withIntegrity('cut', { status: 'incomplete', detail: 'no end line' }),
    withIntegrity('bad', { status: 'corrupt' }),
    withIntegrity('old', { status: 'none' }),
    fakeTrack('plain', 'plain'),
  );
  const mark = (id) => row(id).querySelector('.track-integrity')?.title ?? null;
  assert.strictEqual(mark('good'), 'Integrity verified');
  assert.strictEqual(
    mark('cut'),
    'Recording did not end cleanly — no end line',
  );
  assert.strictEqual(mark('bad'), 'Integrity check failed');
  assert.strictEqual(mark('old'), null);
  assert.strictEqual(mark('plain'), null);
});
