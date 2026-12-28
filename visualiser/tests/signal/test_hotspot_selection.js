/**
 * Hotspot ("memorable event") selection — GSRAnalyzer._selectMemorableEvents.
 *
 * Contract:
 *   - ranked by peak amplitude, descending (biggest response first);
 *   - count target = round(activePeaks * hotspotPercentile), at least 1;
 *   - no two hotspots closer than MEMORABLE_EVENTS.MIN_SEPARATION_M — the
 *     biggest in any neighbourhood wins, nearby smaller ones are dropped;
 *   - peaks with no GPS fix, and excluded peaks, are skipped;
 *   - a spatially compact recording can yield fewer than the target.
 *
 * Run: node --test tests/signal/test_hotspot_selection.js
 */

const { assert } = require('../support/asserts.js');
const test = require('node:test');
const { GSR_CONST } = require('../../src/core/constants.mjs');
const { GeoUtils } = require('../../src/gps/geo_utils.mjs');
const { GSRAnalyzer } = require('../../src/signal/analyzer.mjs');

const MIN_SEP = GSR_CONST.MEMORABLE_EVENTS.MIN_SEPARATION_M; // 30 m

// Build an analyzer with a hand-placed peak list. `spec` entries:
//   { amp, lat, lon, excluded?, noGps? }
function makeAnalyzer(spec) {
  const a = new GSRAnalyzer();
  // Ranking and spacing only: shown at a Response delay of 0, so any peak
  // with a position may be a hotspot. (The rule that a hotspot needs a place
  // at every delay up to 8 s is tested in test_response_delay.js.)
  a.maxResponseDelay = 0;
  a.raw = [];
  a.peaks = [];
  a.filteredGps = [];
  spec.forEach((s, i) => {
    a.raw[i] = s.noGps
      ? { time: i, val: 1 }
      : { time: i, val: 1, lat: s.lat, lon: s.lon };
    a.peaks.push({
      index: i,
      time: i,
      amplitude: s.amp,
      excluded: !!s.excluded,
      salienceScore: 0.5,
    });
  });
  return a;
}

const A = { lat: 51.5, lon: -0.1 };
const A5 = { lat: 51.50004, lon: -0.1 }; // ~4.4 m north of A
const B = { lat: 51.51, lon: -0.1 }; // ~1.1 km from A
const C = { lat: 51.5, lon: -0.11 }; // ~700 m from A
const Dp = { lat: 51.49, lon: -0.1 };

test('hotspots are the biggest responses, biggest first', () => {
  const a = makeAnalyzer([
    { amp: 0.3, ...A },
    { amp: 0.9, ...B },
    { amp: 0.5, ...C },
    { amp: 1.0, ...Dp },
    { amp: 0.1, lat: 51.48, lon: -0.1 },
  ]);
  const hs = a._selectMemorableEvents({ hotspotPercentile: 0.6 }); // target 3
  assert(hs.length === 3, `picks the target count (got ${hs.length})`);
  assert(
    hs.map((p) => p.amplitude).join(',') === '1,0.9,0.5',
    `picks the 3 biggest, amplitude-descending (got ${hs.map((p) => p.amplitude).join(',')})`,
  );
});

test('of two peaks a few metres apart only the bigger is a hotspot', () => {
  const a = makeAnalyzer([
    { amp: 1.0, ...A }, // biggest, at A
    { amp: 0.9, ...A5 }, // 2nd biggest, ~4 m from A -> dropped
    { amp: 0.8, ...B }, // far -> kept
    { amp: 0.7, ...C }, // far -> kept
  ]);
  const hs = a._selectMemorableEvents({ hotspotPercentile: 0.75 }); // target 3
  assert(
    hs.length === 3,
    `fills the target from well-separated peaks (got ${hs.length})`,
  );
  assert(
    hs.map((p) => p.amplitude).join(',') === '1,0.8,0.7',
    `the 0.90 peak ~4 m from the 1.00 peak is skipped (got ${hs.map((p) => p.amplitude).join(',')})`,
  );
});

test('every pair of hotspots is at least the minimum distance apart', () => {
  const a = makeAnalyzer([
    { amp: 1.0, ...A },
    { amp: 0.95, ...A5 },
    { amp: 0.9, ...B },
    { amp: 0.85, ...C },
    { amp: 0.8, ...Dp },
  ]);
  const hs = a._selectMemorableEvents({ hotspotPercentile: 1.0 }); // target = all 5
  const coords = hs.map((p) => a.getCoordinates(p.index));
  let minPair = Infinity;
  for (let i = 0; i < coords.length; i++)
    for (let j = i + 1; j < coords.length; j++)
      minPair = Math.min(
        minPair,
        GeoUtils.haversineMeters(
          coords[i].lat,
          coords[i].lon,
          coords[j].lat,
          coords[j].lon,
        ),
      );
  assert(
    minPair >= MIN_SEP,
    `closest selected pair >= ${MIN_SEP} m (got ${minPair.toFixed(1)} m)`,
  );
  assert(
    hs.length === 4,
    `the crowded 2nd peak is excluded, 4 of 5 kept (got ${hs.length})`,
  );
});

test('a recording in one small spot gives fewer hotspots than asked for', () => {
  const a = makeAnalyzer([
    { amp: 1.0, ...A },
    { amp: 0.9, ...A5 },
    { amp: 0.8, lat: 51.50008, lon: -0.1 }, // ~9 m from A
    { amp: 0.7, lat: 51.50012, lon: -0.1 }, // ~13 m from A
  ]);
  const hs = a._selectMemorableEvents({ hotspotPercentile: 1.0 }); // target 4
  assert(
    hs.length === 1,
    `only the single biggest survives when all peaks are within ${MIN_SEP} m (got ${hs.length})`,
  );
  assert(hs[0].amplitude === 1.0, 'and it is the largest one');
});

test('peaks without a position and excluded peaks are never hotspots', () => {
  const a = makeAnalyzer([
    { amp: 1.0, noGps: true }, // biggest but unrenderable -> skipped
    { amp: 0.9, ...A, excluded: true }, // excluded -> skipped
    { amp: 0.8, ...B }, // kept
    { amp: 0.7, ...C }, // kept
  ]);
  const hs = a._selectMemorableEvents({ hotspotPercentile: 1.0 });
  assert(
    hs.map((p) => p.amplitude).join(',') === '0.8,0.7',
    `no-GPS and excluded peaks are skipped (got ${hs.map((p) => p.amplitude).join(',')})`,
  );
});

test('no peaks, or all of them excluded, gives no hotspots', () => {
  assert(
    new GSRAnalyzer()._selectMemorableEvents({}).length === 0,
    'no peaks -> empty',
  );
  const a = makeAnalyzer([{ amp: 1.0, ...A, excluded: true }]);
  assert(
    a._selectMemorableEvents({}).length === 0,
    'all peaks excluded -> empty',
  );
});

test('a minimum distance of 0 turns the spacing off', () => {
  const saved = GSR_CONST.MEMORABLE_EVENTS.MIN_SEPARATION_M;
  GSR_CONST.MEMORABLE_EVENTS.MIN_SEPARATION_M = 0;
  const a = makeAnalyzer([
    { amp: 1.0, ...A },
    { amp: 0.9, ...A5 },
    { amp: 0.8, ...B },
  ]);
  const hs = a._selectMemorableEvents({ hotspotPercentile: 1.0 });
  GSR_CONST.MEMORABLE_EVENTS.MIN_SEPARATION_M = saved;
  assert(
    hs.length === 3,
    `spacing off -> all 3 kept including the ~4 m pair (got ${hs.length})`,
  );
});
