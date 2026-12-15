/**
 * A peak label with no room on the map becomes a hover tooltip. Leaflet
 * renders a string tooltip as HTML and labels can arrive in an imported CSV,
 * so the tooltip text must be escaped.
 */
const test = require('node:test');
const assert = require('node:assert');

global.GSR_CONST = require('../src/core/constants.mjs').GSR_CONST;
const { GSRMapPeaks } = require('../src/map/manager/peaks.mjs');

test('_buildPeakMarker: unplaceable label reaches the tooltip HTML-escaped', () => {
  let tooltip = null;
  // The unplaceable-label peak is a canvas dot (an L.CircleMarker subclass).
  const dot = {
    bindTooltip(content) {
      tooltip = content;
    },
  };
  global.L = {
    CircleMarker: {
      extend: () =>
        function PeakDot() {
          return dot;
        },
    },
  };
  try {
    const label = '<img src=x onerror="alert(1)">';
    const marker = GSRMapPeaks.prototype._buildPeakMarker.call(
      {},
      51,
      0,
      label,
      null, // all 8 label positions overlapped
      0,
      0,
    );
    assert.strictEqual(marker.hasLabel, true);
    assert.ok(!tooltip.includes('<img'), `unescaped tooltip: ${tooltip}`);
    assert.ok(tooltip.includes('&lt;img'));
  } finally {
    delete global.L;
  }
});

test('relayoutPeakLabels: the hover text comes and goes with the "…" as a label changes shape', () => {
  const { GSRLabelManager } = require('../src/render/label_placement.mjs');
  const tooltips = [];
  const text = 'Very <b>long</b> text';
  const placed = (left, truncated) => ({
    dir: 'R',
    box: { left, top: 0, right: left + 80, bottom: 20 },
    truncated,
  });
  const entry = {
    key: 1,
    peak: { label: text },
    coords: { lat: 0, lon: 0 },
    dirResult: placed(10, false),
    sig: '',
    marker: {
      setIcon() {},
      bindTooltip: (html) => tooltips.push(html),
      unbindTooltip: () => tooltips.push(null),
    },
  };
  const mgr = Object.assign(Object.create(GSRMapPeaks.prototype), {
    map: { latLngToLayerPoint: () => ({ x: 0, y: 0 }) },
    _lastLabelRelayout: { mode: 'single', track: null },
    _labelledPeakEntries: [entry],
  });
  const real = {
    positions: GSRLabelManager.computeLabelPositions,
    icon: GSRLabelManager.buildLabelledIcon,
  };
  const relayout = (left, truncated) => {
    GSRLabelManager.computeLabelPositions = () =>
      new Map([[1, placed(left, truncated)]]);
    mgr.relayoutPeakLabels();
  };
  GSRLabelManager.buildLabelledIcon = () => ({});
  try {
    relayout(20, true); // cropped now
    relayout(30, true); // moved, still cropped
    relayout(40, false); // all of it fits again
  } finally {
    GSRLabelManager.computeLabelPositions = real.positions;
    GSRLabelManager.buildLabelledIcon = real.icon;
  }
  assert.strictEqual(tooltips.length, 2, 'bound once, then taken off');
  assert.match(tooltips[0], /&lt;b&gt;long/);
  assert.strictEqual(tooltips[1], null);
});
