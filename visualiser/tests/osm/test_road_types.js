const assert = require('node:assert');
const test = require('node:test');

const { RoadTypes } = require('../../src/osm/road_types.mjs');
const {
  EnvironmentalStats,
} = require('../../src/spatial/environmental_stats.mjs');

test('RoadTypes.label maps OSM tags to plain UK English and passes unknown tags through', () => {
  assert.strictEqual(RoadTypes.label('trunk'), 'Major A-road');
  assert.strictEqual(RoadTypes.label('primary'), 'Main A-road');
  assert.strictEqual(RoadTypes.label('secondary'), 'B-road / Main local road');
  assert.strictEqual(RoadTypes.label('tertiary'), 'Local through-road');
  assert.strictEqual(RoadTypes.label('busway'), 'Busway');
  assert.strictEqual(RoadTypes.label('unclassified'), 'Minor road / Lane');
  assert.strictEqual(RoadTypes.label('residential'), 'Residential street');
  assert.strictEqual(
    RoadTypes.label('living_street'),
    'Home zone / Shared street',
  );
  assert.strictEqual(RoadTypes.label('service'), 'Service road / Access lane');
  assert.strictEqual(RoadTypes.label('footway'), 'Footpath / Pavement');
  assert.strictEqual(RoadTypes.label('path'), 'Multi-use / Park path');
  assert.strictEqual(RoadTypes.label('track'), 'Farm / Forestry track');
  assert.strictEqual(RoadTypes.label('bridleway'), 'Bridleway');
  assert.strictEqual(RoadTypes.label('corridor'), 'Indoor walkway');
  assert.strictEqual(RoadTypes.label('none'), 'Open ground / Off-path');
  assert.strictEqual(RoadTypes.label('PRIMARY'), 'Main A-road');
  assert.strictEqual(RoadTypes.label('custom_tag'), 'custom_tag');
});

test('RoadTypes.tierFor groups OSM tags into meaningful walking-environment tiers', () => {
  assert.strictEqual(RoadTypes.tierFor('motorway').label, 'Major roads');
  assert.strictEqual(RoadTypes.tierFor('trunk_link').label, 'Major roads');
  assert.strictEqual(RoadTypes.tierFor('primary').label, 'Major roads');

  assert.strictEqual(RoadTypes.tierFor('secondary').label, 'Busy local roads');
  assert.strictEqual(RoadTypes.tierFor('tertiary').label, 'Busy local roads');
  assert.strictEqual(RoadTypes.tierFor('busway').label, 'Busy local roads');

  assert.strictEqual(RoadTypes.tierFor('residential').label, 'Quiet streets');
  assert.strictEqual(RoadTypes.tierFor('unclassified').label, 'Quiet streets');
  assert.strictEqual(RoadTypes.tierFor('living_street').label, 'Quiet streets');
  assert.strictEqual(RoadTypes.tierFor('road').label, 'Quiet streets');

  assert.strictEqual(
    RoadTypes.tierFor('service').label,
    'Service & access ways',
  );

  assert.strictEqual(
    RoadTypes.tierFor('pedestrian').label,
    'Pedestrianised streets',
  );
  assert.strictEqual(
    RoadTypes.tierFor('corridor').label,
    'Pedestrianised streets',
  );

  assert.strictEqual(RoadTypes.tierFor('footway').label, 'Paths & cycleways');
  assert.strictEqual(RoadTypes.tierFor('path').label, 'Paths & cycleways');
  assert.strictEqual(RoadTypes.tierFor('cycleway').label, 'Paths & cycleways');

  assert.strictEqual(RoadTypes.tierFor('track').label, 'Tracks & bridleways');
  assert.strictEqual(
    RoadTypes.tierFor('bridleway').label,
    'Tracks & bridleways',
  );

  assert.strictEqual(RoadTypes.tierFor('steps').label, 'Steps');
  assert.strictEqual(RoadTypes.tierFor('none').label, 'Open ground');

  const custom = RoadTypes.tierFor('custom_csv_type');
  assert.strictEqual(custom.key, 'custom_csv_type');
  assert.strictEqual(custom.label, 'custom_csv_type');
});

test('RoadTypes.tierTooltip includes tier meaning and per-road-type walk breakdown', () => {
  const tip = RoadTypes.tierTooltip({
    name: 'Major roads',
    description: 'Motorways and A-roads.',
    breakdown: [
      { raw: 'primary', label: 'Main A-road', timeSpent: 140 },
      { raw: 'trunk', label: 'Major A-road', timeSpent: 35 },
    ],
  });
  assert.ok(tip.includes('Major roads: Motorways and A-roads.'));
  assert.ok(
    tip.includes(
      'In this walk: Main A-road [OSM: primary] (2 min 20 s), Major A-road [OSM: trunk] (35 s)',
    ),
  );
});

test('EnvironmentalStats.roadProfile merges OSM tags into tiers and preserves breakdown', () => {
  const raw = [];
  const phasic = [];
  const tonic = [];
  const tags = [
    ...Array(10).fill('primary'),
    ...Array(10).fill('trunk'),
    ...Array(10).fill('footway'),
    ...Array(10).fill('pedestrian'),
    ...Array(10).fill('unclassified'),
  ];
  tags.forEach((tag, i) => {
    raw.push({
      time: i,
      val: 5,
      osm_road_class: tag,
      speedKts: 2,
    });
    phasic.push({
      time: i,
      val: tag === 'primary' || tag === 'trunk' ? 0.5 : 0.1,
    });
    tonic.push({ time: i, val: 5 });
  });
  const track = {
    id: 't1',
    analyzer: {
      isEnriched: true,
      raw,
      phasic,
      tonic,
      peaks: [
        { index: 2, time: 2, excluded: false },
        { index: 12, time: 12, excluded: false },
      ],
      gsrDisconnectSpans: [],
      placeRowOf: (i) => i,
    },
  };

  const { roadProfile } = EnvironmentalStats.compute([track]);
  assert.strictEqual(roadProfile.length, 4);

  const major = roadProfile.find((r) => r.key === 'major_roads');
  assert.ok(major);
  assert.strictEqual(major.name, 'Major roads');
  assert.strictEqual(major.timeSpent, 20);
  assert.strictEqual(major.breakdown.length, 2);
  // Both peaks (one on primary, one on trunk) count toward Major roads: 2 peaks / (20/60 min) = 6/min
  assert.strictEqual(major.peakRate, 6);

  const paths = roadProfile.find((r) => r.key === 'paths_cycleways');
  assert.ok(paths);
  assert.strictEqual(paths.name, 'Paths & cycleways');
  assert.strictEqual(paths.timeSpent, 10);

  const ped = roadProfile.find((r) => r.key === 'pedestrian_zones');
  assert.ok(ped);
  assert.strictEqual(ped.name, 'Pedestrianised streets');
  assert.strictEqual(ped.timeSpent, 10);

  const quiet = roadProfile.find((r) => r.key === 'quiet_streets');
  assert.ok(quiet);
  assert.strictEqual(quiet.name, 'Quiet streets');
  assert.strictEqual(quiet.timeSpent, 10);
  assert.strictEqual(quiet.breakdown[0].label, 'Minor road / Lane');
});

test('Roads Profile UI renders 5 clean columns (incl. Tonic), brief badges, plain summary, and collapsible stats', async () => {
  const { bootApp } = require('../support/boot_app.js');
  const { window, document } = await bootApp();
  window.setup();

  const profile = [
    {
      key: 'major_roads',
      name: 'Major roads',
      description: 'Motorways and A-roads.',
      breakdown: [{ raw: 'primary', label: 'Main A-road', timeSpent: 120 }],
      timeSpent: 120,
      effSamples: 20,
      meanPhasic: 0.4,
      stdPhasic: 0.1,
      ciPhasic: 0.04,
      meanTonic: 5,
      ciTonic: 0.2,
      peakRate: 4.5,
    },
    {
      key: 'steps',
      name: 'Steps',
      description: 'Flights of steps.',
      breakdown: [{ raw: 'steps', label: 'Steps', timeSpent: 15 }],
      timeSpent: 15,
      effSamples: 3,
      meanPhasic: 0.2,
      stdPhasic: 0.08,
      ciPhasic: 0.12,
      meanTonic: 5,
      ciTonic: 0.3,
      peakRate: 1.5,
    },
  ];
  const comparison = {
    highKey: 'major_roads',
    lowKey: 'steps',
    highName: 'Major roads',
    lowName: 'Steps',
    t: 3.12,
    df: 18,
    p: 0.006,
    pAdj: 0.006,
    nGroups: 2,
    nWalks: 1,
  };

  window.GSRUI.renderRoadProfile(profile, comparison);

  const headers = document.querySelectorAll('#roadArousalTable thead th');
  assert.strictEqual(headers.length, 5);
  assert.deepStrictEqual(
    [...headers].map((h) => h.dataset.sort),
    ['name', 'peakRate', 'meanPhasic', 'meanTonic', 'timeSpent'],
  );

  const rows = document.querySelectorAll('#roadArousalTable tbody tr');
  assert.strictEqual(rows.length, 2);
  const firstCells = rows[0].querySelectorAll('td');
  assert.ok(firstCells[1].textContent.includes('4.5 / min'));
  assert.ok(firstCells[2].textContent.includes('0.400 μS'));
  assert.ok(firstCells[3].textContent.includes('5.000 μS'));
  assert.ok(firstCells[4].textContent.includes('2 min'));
  assert.ok(rows[1].className.includes('road-row-limited'));
  assert.ok(rows[1].textContent.includes('brief'));

  const bars = document.querySelectorAll(
    '#roadBarChartContainer .road-bar-row',
  );
  assert.strictEqual(bars.length, 2);
  assert.ok(bars[1].className.includes('is-limited'));
  assert.strictEqual(
    bars[0].querySelector('.road-bar-val').textContent.trim(),
    '0.400 μS',
  );
  assert.strictEqual(bars[0].querySelector('.road-bar-time'), null);

  const summary = document.getElementById('roadInterpretationText').textContent;
  assert.ok(summary.includes('Major roads'));
  assert.ok(summary.includes('4.5 peaks/min'));
  assert.ok(!summary.includes('Welch'));
  assert.ok(!summary.includes('df ≈'));

  const details = document.getElementById('roadStatsDetails').textContent;
  assert.ok(details.includes('Welch'));
  assert.ok(details.includes('p = 0.006'));

  // Clicking Peak Rate / Mean Tonic / Time column headers updates the bar chart underneath.
  window.AppState.analyzer = {
    _cachedEnvStats: { roadProfile: profile, roadComparison: comparison },
  };
  window.GSRUI.sortRoadArousalTable('peakRate');
  assert.strictEqual(
    document.getElementById('roadChartHeading').textContent,
    'Peak Rate by Street Environment',
  );
  assert.ok(
    document
      .getElementById('roadBarChartContainer')
      .textContent.includes('4.5 / min'),
  );

  window.GSRUI.sortRoadArousalTable('meanTonic');
  assert.strictEqual(
    document.getElementById('roadChartHeading').textContent,
    'Mean Tonic by Street Environment',
  );
  assert.ok(
    document
      .getElementById('roadBarChartContainer')
      .textContent.includes('5.000 μS'),
  );

  // Sorting alphabetically by Street Environment preserves the active chart metric.
  window.GSRUI.sortRoadArousalTable('name');
  assert.strictEqual(
    document.getElementById('roadChartHeading').textContent,
    'Mean Tonic by Street Environment',
  );

  window.GSRUI.sortRoadArousalTable('timeSpent');
  assert.strictEqual(
    document.getElementById('roadChartHeading').textContent,
    'Time Spent by Street Environment',
  );
  assert.ok(
    document
      .getElementById('roadBarChartContainer')
      .textContent.includes('2 min'),
  );
});

test('Correlation Matrix UI renders 5 clean columns, plain summary, and interactive diverging bar chart', async () => {
  const { bootApp } = require('../support/boot_app.js');
  const { window, document } = await bootApp();
  window.setup();

  const matrix = [
    {
      name: 'Green Space %',
      key: 'osm_green_pct_50m',
      featureWalks: 1,
      hasVariance: true,
      rPhasic: -0.24,
      rTonic: -0.18,
      rPeaks: -0.12,
      pPhasic: 0.002,
      pTonic: 0.01,
      pPeaks: 0.2,
      qPhasic: 0.01,
      qTonic: 0.03,
      qPeaks: 0.4,
      mPhasic: 'single',
      mTonic: 'single',
      mPeaks: 'single',
      kPhasic: 1,
      kTonic: 1,
      kPeaks: 1,
    },
    {
      name: 'Building Density',
      key: 'osm_building_density_50m',
      featureWalks: 1,
      hasVariance: true,
      rPhasic: 0.15,
      rTonic: 0.04,
      rPeaks: 0.22,
      pPhasic: 0.3,
      pTonic: 0.7,
      pPeaks: 0.004,
      qPhasic: 0.5,
      qTonic: 0.8,
      qPeaks: 0.02,
      mPhasic: 'single',
      mTonic: 'single',
      mPeaks: 'single',
      kPhasic: 1,
      kTonic: 1,
      kPeaks: 1,
    },
    {
      name: 'In Park',
      key: 'osm_in_park',
      featureWalks: 1,
      hasVariance: false,
      rPhasic: 0,
      rTonic: 0,
      rPeaks: 0,
      mPhasic: 'single',
      mTonic: 'single',
      mPeaks: 'single',
    },
  ];

  window.AppState.analyzer = {
    _cachedEnvStats: { correlationMatrix: matrix, trackCount: 1 },
  };
  window.GSRUI.renderCorrelationTable(matrix, 1, 1);

  const headers = document.querySelectorAll('#correlationTable thead th');
  assert.strictEqual(headers.length, 5);
  assert.deepStrictEqual(
    [...headers].map((h) => h.dataset.sort),
    ['name', 'rPhasic', 'rTonic', 'rPeaks', 'interpretation'],
  );

  const rows = document.querySelectorAll('#correlationTable tbody tr');
  assert.strictEqual(rows.length, 3);
  assert.ok(rows[2].className.includes('corr-row-muted'));

  const summary = document.getElementById('correlationSummaryText').textContent;
  assert.ok(summary.includes('Green Space %'));
  assert.ok(summary.includes('moderate'));

  // Only the 2 varying factors appear in the diverging bar chart.
  const bars = document.querySelectorAll(
    '#correlationBarChartContainer .corr-bar-row',
  );
  assert.strictEqual(bars.length, 2);
  assert.ok(bars[0].querySelector('.corr-bar-fill.is-neg'));
  assert.ok(!bars[0].className.includes('is-limited'));
  assert.ok(bars[1].querySelector('.corr-bar-fill.is-pos'));
  assert.ok(bars[1].className.includes('is-limited'));

  // Clicking Tonic / Peaks column headers switches the diverging bar chart.
  window.GSRUI.sortCorrelationTable('rTonic');
  assert.strictEqual(
    document.getElementById('correlationChartHeading').textContent,
    'Tonic Level Correlation by Factor',
  );
  window.GSRUI.sortCorrelationTable('rPeaks');
  assert.strictEqual(
    document.getElementById('correlationChartHeading').textContent,
    'Peak Rate Correlation by Factor',
  );
  // Sorting alphabetically preserves the active chart channel.
  window.GSRUI.sortCorrelationTable('name');
  assert.strictEqual(
    document.getElementById('correlationChartHeading').textContent,
    'Peak Rate Correlation by Factor',
  );

  // Distance factors spell out direction ("further from a major road") so
  // positive/negative correlations aren't ambiguous.
  window.GSRUI.renderCorrelationTable(
    [
      {
        name: 'Distance from Major Road',
        key: 'osm_dist_major_road',
        featureWalks: 1,
        hasVariance: true,
        rPhasic: -0.22,
        rTonic: -0.05,
        rPeaks: -0.02,
        pPhasic: 0.002,
        qPhasic: 0.01,
        mPhasic: 'single',
        mTonic: 'single',
        mPeaks: 'single',
        kPhasic: 1,
      },
    ],
    1,
    1,
  );
  const distRow = document.querySelector('#correlationTable tbody tr');
  assert.ok(distRow.textContent.includes('further from a major road'));
  assert.ok(
    document
      .getElementById('correlationSummaryText')
      .textContent.includes('walking further from a major road'),
  );
});
