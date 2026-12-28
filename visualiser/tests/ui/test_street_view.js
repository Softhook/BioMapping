/**
 * Street view on the real page: what the panel and the street list say about a
 * street and the walks along it, its buttons, and the click that opens a
 * moment in Single Track view. The sums behind the strip are tested in
 * test_street_strip.js, unsaved streets in test_street_unsaved.js.
 *
 * Run: node --test tests/ui/test_street_view.js
 */
const assert = require('node:assert');
const test = require('node:test');
const { bootApp } = require('../support/boot_app.js');

const LAT = 51.5;
const LON = -0.1;
const M_EAST = 1 / (111320 * Math.cos((LAT * Math.PI) / 180));

/** A walk 400 m east at 1.25 m/s, with a skin response at `reactAt` metres. */
function walkCsv(reactAt, { hour = 10, from = 0, to = 400 } = {}) {
  const lines = [
    `# RecordingStartTime:${Date.UTC(2026, 5, 1, hour) / 1000}`,
    'timestamp,lat,lon,hdop,pdop,sats,fix_type,speed_kts,course_deg,gsr_raw,hacc_m',
  ];
  for (let i = 0; i <= ((to - from) / 1.25) * 10; i++) {
    const t = i / 10;
    const since = t - (reactAt - from) / 1.25;
    const skin =
      5 + (since > 0 ? 2 * (Math.exp(-since / 4) - Math.exp(-since)) : 0);
    lines.push(
      `${t.toFixed(2)},${LAT},${(LON + (from + t * 1.25) * M_EAST).toFixed(7)},1.0,1.5,9,3,2.4,90.0,${(skin * 1000).toFixed(1)},2.0`,
    );
  }
  return lines.join('\n');
}

const street = (name, from, to) => ({
  name,
  mode: 'straight',
  points: [
    [LAT, LON + from * M_EAST],
    [LAT, LON + to * M_EAST],
  ],
});

/** The page with `walks` loaded and Street view open. */
async function openStreetView(walks) {
  const { window, document } = await bootApp();
  const pen = new Proxy(
    {},
    { get: (o, k) => (k in o ? o[k] : () => ({ width: 10 })) },
  );
  window.HTMLCanvasElement.prototype.getContext = () => pen;
  window.setup();
  const TM = window.GSRTrackManager;
  walks.forEach((csv, i) => {
    TM._addParsedTrack(csv, `w${i}`, `walk ${i}.csv`);
  });
  if (walks.length) TM.switchActiveTrack('w0');
  document.getElementById('btnStreetView').click();
  const view = window.GSRStreetView;
  const text = (id) =>
    document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
  const show = (...streets) => {
    view.importStreets({ streets, activeIndex: 0 });
    view._select(view.streets[0].id, false);
  };
  return { window, document, view, text, show };
}

test('with nothing to show, the panel says what to do next', async () => {
  const empty = await openStreetView([]);
  assert.match(empty.text('streetBody'), /^Load walks with GPS/);

  const { document, view, text, show } = await openStreetView([walkCsv(200)]);
  assert.match(text('streetBody'), /^Draw a street on the map/);
  assert.strictEqual(document.getElementById('btnStreetSwap').disabled, true);

  // The button in the middle of the panel starts a street like the one above
  // the map.
  view._syncModeButtons('straight');
  document.getElementById('btnStreetNewEmpty').click();
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(view._drawing?.points, []);
  assert.strictEqual(document.getElementById('btnStreetNew').disabled, true);
  view._cancelDraw();
  assert.strictEqual(document.getElementById('btnStreetNew').disabled, false);

  show(street('Stub', 100, 120));
  assert.match(text('streetBody'), /^This street is shorter than 30 m/);
});

test('the panel and the list give the length and how many walks went along it', async () => {
  const { document, view, text, show } = await openStreetView([
    walkCsv(200),
    walkCsv(250, { hour: 11 }),
    walkCsv(90, { hour: 12, from: 80, to: 130 }),
  ]);
  show(street('High Street', 100, 400), street('Low Street', 0, 100));
  assert.strictEqual(text('streetTitle'), 'High Street');
  assert.strictEqual(text('streetFacts'), '300 m · 2 passes from 2 walks');
  assert.match(text('streetBody'), /Only 2 passes so far\./);
  assert.match(text('streetBody'), /only touches this street/);
  assert.strictEqual(document.getElementById('btnStreetSwap').disabled, false);

  const list = () =>
    [...document.querySelectorAll('#streetList .meta')].map(
      (el) => el.textContent,
    );
  assert.strictEqual(list()[0], '300 m · 2 passes');
  // The other street's count shows once it has been opened.
  assert.strictEqual(list()[1], '100 m');
  document.querySelector('#streetList button.street-item').click();
  assert.strictEqual(text('streetTitle'), 'Low Street');
  assert.match(list()[1], /^100 m · \d passes$/);
  assert.strictEqual(list()[0], '300 m · 2 passes', 'and is kept');

  // Turned round, the street starts at its other end.
  const before = view._active().points.map((p) => p.lon);
  document.getElementById('btnStreetSwap').click();
  assert.deepStrictEqual(
    view._active().points.map((p) => p.lon),
    before.reverse(),
  );
});

test('a stretch where most walks reacted is named, and a street with none says so', async () => {
  const { text, show } = await openStreetView(
    Array.from({ length: 8 }, (_, i) =>
      walkCsv(250 + (i % 3), { hour: 8 + i }),
    ),
  );
  show(street('High Street', 100, 400));
  const [, from, to, best] = text('streetBody').match(
    /One stretch stands out: (\d+)–(\d+) m\. Up to (\d+) of 8 passes/,
  );
  // The reaction is at 250 m along the walks: 150 m along the street.
  assert.ok(Number(from) >= 130 && Number(to) <= 180, `${from} to ${to} m`);
  assert.ok(Number(best) >= 6, `${best} of 8`);

  show(street('Quiet end', 290, 400));
  assert.match(text('streetBody'), /No spot stands out/);
});

test('pointing at a square describes it, and clicking it opens that moment', async () => {
  const { window, document, view, text, show } = await openStreetView([
    walkCsv(250),
    walkCsv(250, { hour: 11 }),
  ]);
  show(street('High Street', 100, 400));
  const strip = document.getElementById('streetCanvas');
  // Without a layout every box is at 0, 0; the second row starts further down.
  const second = view._lay.filter((l) => l.type === 'row')[1];
  const col = 15; // 150 m along
  const at = {
    clientX: (col + 0.5) * view._cw,
    clientY: second.y + 1,
    bubbles: true,
  };
  strip.dispatchEvent(new window.MouseEvent('mousemove', at));
  const tip = document.getElementById('streetTip');
  assert.strictEqual(tip.hidden, false);
  assert.match(text('streetTip'), /A → B/);
  assert.match(text('streetTip'), /150–160 m/);
  assert.match(text('streetTip'), /strong reaction/i);
  strip.dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.strictEqual(tip.hidden, true);

  const track = second.row.walk.track;
  const row = second.row.cells[col].peakRow;
  strip.dispatchEvent(new window.MouseEvent('click', at));
  const App = window.AppState;
  assert.strictEqual(App.viewMode, 'single');
  assert.strictEqual(App.activeTrackId, track.id);
  const shown =
    track.analyzer.raw[row].time - (track.analyzer.responseDelay || 0);
  assert.ok(
    Math.abs(App.viewStartTime + App.viewDuration / 2 - shown) < 0.01,
    'the graph is centred on it',
  );
});
