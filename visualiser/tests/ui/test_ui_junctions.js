/**
 * Unit tests for ui_junctions_table.mjs and junction analysis UI rendering.
 * Run: node --test tests/ui/test_ui_junctions.js
 */
const assert = require('node:assert');
const test = require('node:test');

const { AppState } = require('../../src/core/app_state.mjs');
const { JunctionsTableUI } = require('../../src/ui/ui_junctions_table.mjs');
const {
  EnvironmentalDashboardUI,
} = require('../../src/ui/ui_environmental_dashboard.mjs');

// The sort runs as part of GSRUI, which also holds the rule for which saved
// results go with the view (getEnvCacheTarget).
const UI = { ...EnvironmentalDashboardUI, ...JunctionsTableUI };

function makeClassList() {
  const set = new Set();
  return {
    add: (...cls) => {
      for (const c of cls) set.add(c);
    },
    remove: (...cls) => {
      for (const c of cls) set.delete(c);
    },
    contains: (c) => set.has(c),
  };
}

function setupDOM() {
  const elements = new Map();
  const summaryEl = {
    id: 'junctionSummaryRow',
    innerHTML: '',
  };
  const bannerEl = {
    id: 'junctionInsightBanner',
    innerHTML: '',
    style: {},
  };
  const cardsEl = {
    id: 'junctionCardsGrid',
    innerHTML: '',
  };
  const tbodyEl = {
    children: [],
    _html: '',
    get innerHTML() {
      return this._html;
    },
    set innerHTML(v) {
      this._html = v;
      if (v === '') this.children = [];
    },
    appendChild(child) {
      this.children.push(child);
    },
  };
  const ths = [
    {
      dataset: { sort: 'phase' },
      classList: makeClassList(),
      setAttribute() {},
      querySelector: () => ({ className: '' }),
    },
    {
      dataset: { sort: 'diff' },
      classList: makeClassList(),
      setAttribute() {},
      querySelector: () => ({ className: '' }),
    },
    {
      dataset: { sort: 'pVal' },
      classList: makeClassList(),
      setAttribute() {},
      querySelector: () => ({ className: '' }),
    },
  ];
  const tableEl = {
    id: 'junctionsTable',
    querySelectorAll(sel) {
      if (sel === 'thead th.sortable') return ths;
      return [];
    },
  };

  elements.set('junctionSummaryRow', summaryEl);
  elements.set('junctionInsightBanner', bannerEl);
  elements.set('junctionCardsGrid', cardsEl);
  elements.set('junctionsTable', tableEl);

  global.document = {
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '#junctionsTable tbody') return tbodyEl;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        innerHTML: '',
        style: {},
      };
    },
  };

  return { summaryEl, bannerEl, cardsEl, tbodyEl, ths };
}

test('renderJunctionsTable: empty stats renders appropriate notice and 0 passages', () => {
  const { summaryEl, tbodyEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable({
    passages: [],
    responses: [],
    comparison: [],
  });

  assert.ok(summaryEl.innerHTML.includes('0 total'));
  assert.strictEqual(tbodyEl.children.length, 1);
  assert.ok(
    tbodyEl.children[0].innerHTML.includes('No junction passages detected'),
  );
});

function mockRow(phase, metric, over) {
  return {
    phase,
    metric,
    nTurn: 40,
    nStraight: 100,
    nTracks: 3,
    meanTurn: 0.3,
    meanStraight: 0.25,
    diff: 0.05,
    pairedN: 0,
    test: 'pooled',
    p: 0.5,
    q: 0.8,
    verdict: 'none',
    ...over,
  };
}

const baseStats = (comparison) => ({
  passages: [
    { key: 'J1', time: 1, decision: 'turn' },
    { key: 'J1', time: 9, decision: 'straight' },
    { key: 'J2', time: 20, decision: 'straight' }, // no response -> dropped
    { key: 'J3', time: 30, decision: 'reverse' },
    { key: 'J4', time: 40, decision: 'ambiguous' },
  ],
  responses: [
    { key: 'J1', time: 1, decision: 'turn' },
    { key: 'J1', time: 9, decision: 'straight' },
  ],
  comparison,
});

test('renderJunctionsTable: counts passages, dropped windows and exclusions', () => {
  const { summaryEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable(
    baseStats([mockRow('after', 'meanPhasic', {})]),
  );
  assert.ok(summaryEl.innerHTML.includes('5 total'));
  assert.ok(summaryEl.innerHTML.includes('1 Turns'));
  assert.ok(summaryEl.innerHTML.includes('2 Straight'));
  assert.ok(summaryEl.innerHTML.includes('3 excluded'));
  assert.ok(
    summaryEl.innerHTML.includes(
      'No clean window: 0 of 1 turns, 1 of 2 straights',
    ),
  );
  assert.ok(summaryEl.innerHTML.includes('2 reverse/ambiguous not compared'));
});

test('renderJunctionsTable: a null result says so, and never claims an effect', () => {
  const { bannerEl, cardsEl, tbodyEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable(
    baseStats([
      mockRow('before', 'meanPhasic', {}),
      mockRow('after', 'meanPhasic', {
        meanTurn: 0.303,
        meanStraight: 0.252,
        diff: 0.051,
      }),
    ]),
  );
  assert.strictEqual(bannerEl.style.display, 'block');
  assert.ok(bannerEl.innerHTML.includes('No clear difference'));
  assert.ok(!/increased|reduced|caused/.test(bannerEl.innerHTML));
  assert.ok(bannerEl.innerHTML.includes('not evidence of no effect'));
  assert.ok(!/caused/.test(cardsEl.innerHTML));
  assert.strictEqual(tbodyEl.children.length, 2);
  assert.ok(tbodyEl.children[1].innerHTML.includes('No clear difference'));
  assert.ok(!tbodyEl.children[1].innerHTML.includes('Supported'));
});

test('renderJunctionsTable: uncorrected p<0.05 with q>=0.05 is only a weak hint', () => {
  const { bannerEl, tbodyEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable(
    baseStats([
      mockRow('before', 'meanPhasic', {
        p: 0.029,
        q: 0.196,
        verdict: 'suggestive',
        test: 'paired',
        pairedN: 8,
      }),
    ]),
  );
  assert.ok(bannerEl.innerHTML.includes('No clear difference — slight hint'));
  assert.ok(tbodyEl.children[0].innerHTML.includes('Weak hint'));
  assert.ok(!tbodyEl.children[0].innerHTML.includes('Supported'));
});

test('renderJunctionsTable: only a q<0.05 row is reported as supported', () => {
  const { bannerEl, tbodyEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable(
    baseStats([
      mockRow('before', 'meanPhasic', {}),
      mockRow('after', 'meanPhasic', {
        meanTurn: 0.6,
        meanStraight: 0.3,
        diff: 0.3,
        p: 0.001,
        q: 0.007,
        verdict: 'supported',
      }),
    ]),
  );
  assert.ok(bannerEl.innerHTML.includes('differ in 1 of 2 measures'));
  assert.ok(bannerEl.innerHTML.includes('association'));
  assert.ok(tbodyEl.children[1].innerHTML.includes('>Supported<'));
  assert.ok(tbodyEl.children[1].innerHTML.includes('adjusted q=0.007'));
});

test('sortJunctionsTable: toggles sort column and direction and re-renders from _cachedJunctionStats', () => {
  const { tbodyEl } = setupDOM();
  AppState.viewMode = 'single';
  AppState.analyzer = {
    _cachedJunctionStats: {
      stats: baseStats([
        mockRow('before', 'meanPhasic', { diff: 0.1 }),
        mockRow('after', 'meanPhasic', { diff: 0.4 }),
      ]),
    },
  };
  AppState.junctionSortColumn = null;
  AppState.junctionSortDirection = 'asc';

  UI.sortJunctionsTable('diff');
  assert.strictEqual(AppState.junctionSortColumn, 'diff');
  assert.strictEqual(AppState.junctionSortDirection, 'desc');
  assert.strictEqual(tbodyEl.children.length, 2);
  assert.ok(tbodyEl.children[0].innerHTML.includes('After'));

  UI.sortJunctionsTable('diff');
  assert.strictEqual(AppState.junctionSortColumn, 'diff');
  assert.strictEqual(AppState.junctionSortDirection, 'asc');
  assert.ok(tbodyEl.children[0].innerHTML.includes('Before'));
});

test('renderJunctionsTable: percentages are hidden on null rows and near-zero baselines', () => {
  AppState.junctionSortColumn = null;
  const { cardsEl, tbodyEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable(
    baseStats([
      mockRow('after', 'meanPhasic', {
        meanTurn: 0.6,
        meanStraight: 0.05,
        diff: 0.55,
      }),
      mockRow('before', 'meanPhasic', {
        meanTurn: 0.6,
        meanStraight: 0.3,
        diff: 0.3,
        p: 0.001,
        q: 0.004,
        verdict: 'supported',
      }),
    ]),
  );
  assert.ok(!/%\)/.test(tbodyEl.children[0].innerHTML));
  assert.ok(/\(\+100%\)/.test(tbodyEl.children[1].innerHTML));
  assert.ok(!/\+1100%/.test(cardsEl.innerHTML));
});

test('renderJunctionsTable: per-class dropped counts and an uneven-loss warning', () => {
  const { summaryEl } = setupDOM();
  const passages = [];
  const responses = [];
  for (let i = 0; i < 10; i++)
    passages.push({ key: `T${i}`, time: i, decision: 'turn' });
  for (let i = 0; i < 10; i++)
    passages.push({ key: `S${i}`, time: i, decision: 'straight' });
  for (let i = 0; i < 8; i++)
    responses.push({ key: `S${i}`, time: i, decision: 'straight' });
  responses.push({ key: 'T0', time: 0, decision: 'turn' });
  JunctionsTableUI.renderJunctionsTable({
    passages,
    responses,
    comparison: [mockRow('after', 'meanPhasic', {})],
  });
  assert.ok(summaryEl.innerHTML.includes('9 of 10 turns, 2 of 10 straights'));
  assert.ok(summaryEl.innerHTML.includes('Uneven loss'));
});

test('renderJunctionsTable: never shows a percentage on a change (delta) row', () => {
  AppState.junctionSortColumn = null;
  const { tbodyEl } = setupDOM();
  JunctionsTableUI.renderJunctionsTable(
    baseStats([
      mockRow('delta', 'meanPhasic', {
        meanTurn: 0.9,
        meanStraight: 0.3,
        diff: 0.6,
        p: 0.001,
        q: 0.004,
        verdict: 'supported',
      }),
    ]),
  );
  assert.ok(!/%\)/.test(tbodyEl.children[0].innerHTML));
});

test('renderJunctionsTable: renders open road control chip, moment card bar, and table columns', () => {
  const { summaryEl, cardsEl, tbodyEl } = setupDOM();
  const passages = [
    { key: 'J1', time: 1, decision: 'turn' },
    { key: 'J1', time: 9, decision: 'straight' },
    { key: 'C1', time: 25, decision: 'control' },
  ];
  const responses = [
    { key: 'J1', time: 1, decision: 'turn' },
    { key: 'J1', time: 9, decision: 'straight' },
    { key: 'C1', time: 25, decision: 'control' },
  ];
  const row = mockRow('after', 'meanPhasic', {
    meanTurn: 0.5,
    meanStraight: 0.4,
    meanControl: 0.2,
    diff: 0.1,
    diffJunction: 0.2,
    verdict: 'supported',
    verdictJunction: 'supported',
  });
  JunctionsTableUI.renderJunctionsTable({
    passages,
    responses,
    comparison: [row],
  });

  assert.ok(summaryEl.innerHTML.includes('1 Plain road'));
  assert.ok(cardsEl.innerHTML.includes('Plain road'));
  assert.ok(cardsEl.innerHTML.includes('0.200 μS'));
  assert.ok(
    tbodyEl.children[0].innerHTML.includes('Plain road baseline: 0.200 μS'),
  );
  assert.ok(tbodyEl.children[0].innerHTML.includes('+0.200 μS'));
});

test('renderJunctionsTable: sorting safely handles rows with NaN diffJunction or meanControl', () => {
  const { tbodyEl } = setupDOM();
  const rowWithControl = mockRow('before', 'meanPhasic', {
    meanTurn: 0.5,
    meanStraight: 0.3,
    meanControl: 0.2,
    diff: 0.2,
    diffJunction: 0.1,
  });
  const rowWithoutControl = mockRow('after', 'meanPhasic', {
    meanTurn: 0.6,
    meanStraight: 0.4,
    meanControl: NaN,
    diff: 0.2,
    diffJunction: NaN,
  });

  // Sort by diffJunction descending
  AppState.junctionSortColumn = 'diffJunction';
  AppState.junctionSortDirection = 'desc';

  JunctionsTableUI.renderJunctionsTable(
    baseStats([rowWithoutControl, rowWithControl]),
  );

  // The row with finite diffJunction should be first, NaN second
  assert.strictEqual(tbodyEl.children.length, 2);
  assert.ok(tbodyEl.children[0].innerHTML.includes('Before (10 s)'));
  assert.ok(tbodyEl.children[1].innerHTML.includes('After (10 s)'));

  // Sort by diffJunction ascending — finite first (or NaN sink to bottom)
  const { tbodyEl: tbodyElAsc } = setupDOM();
  AppState.junctionSortDirection = 'asc';
  JunctionsTableUI.renderJunctionsTable(
    baseStats([rowWithoutControl, rowWithControl]),
  );
  assert.strictEqual(tbodyElAsc.children.length, 2);
  assert.ok(tbodyElAsc.children[0].innerHTML.includes('Before (10 s)'));
  assert.ok(tbodyElAsc.children[1].innerHTML.includes('After (10 s)'));
});

test('sortJunctionsTable: pVal defaults to asc and tie-breaks on raw p', () => {
  setupDOM();
  // Switching to pVal should set direction to asc
  AppState.junctionSortColumn = 'diff';
  AppState.junctionSortDirection = 'desc';
  UI.sortJunctionsTable('pVal');
  assert.strictEqual(AppState.junctionSortColumn, 'pVal');
  assert.strictEqual(AppState.junctionSortDirection, 'asc');

  // Verify sorting order: equal q (0.05) tie-breaks on raw p (0.01 vs 0.04)
  const rowA = mockRow('before', 'meanPhasic', {
    q: 0.05,
    p: 0.04,
  });
  const rowB = mockRow('after', 'meanPhasic', {
    q: 0.05,
    p: 0.01,
  });
  const { tbodyEl } = setupDOM();
  AppState.junctionSortColumn = 'pVal';
  AppState.junctionSortDirection = 'asc';
  JunctionsTableUI.renderJunctionsTable(baseStats([rowA, rowB]));

  // rowB has lower raw p, so should appear first
  assert.strictEqual(tbodyEl.children.length, 2);
  assert.ok(tbodyEl.children[0].innerHTML.includes('After (10 s)'));
  assert.ok(tbodyEl.children[1].innerHTML.includes('Before (10 s)'));
});

test('renderJunctionsTable: junction diff badge includes informative title tooltip', () => {
  const { tbodyEl } = setupDOM();
  const row = mockRow('after', 'meanPhasic', {
    diffJunction: 0.25,
    pJunction: 0.012,
    qJunction: 0.034,
    testJunction: 'pooled',
    verdictJunction: 'supported',
    nTurn: 5,
    nStraight: 5,
    nControl: 10,
  });
  JunctionsTableUI.renderJunctionsTable(baseStats([row]));
  const rowHtml = tbodyEl.children[0].innerHTML;
  assert.ok(rowHtml.includes('Plain road baseline:'));
  assert.ok(rowHtml.includes('p=0.012, q=0.034'));
});

test('renderJunctionOverview: shows junction-vs-plain-road box with verdict and counts', () => {
  setupDOM();
  const box = { innerHTML: '', style: {} };
  const inner = global.document.getElementById;
  global.document.getElementById = (id) =>
    id === 'junctionOverviewBox' ? box : inner(id);
  const row = (metric, over) => ({
    metric,
    nJunction: 120,
    nRoad: 40,
    nTracks: 4,
    meanJunction: 0.3,
    meanRoad: 0.25,
    diff: 0.05,
    p: 0.5,
    q: 0.8,
    verdict: 'none',
    ...over,
  });
  JunctionsTableUI.renderJunctionOverview({
    overview: [
      row('meanPhasic'),
      row('peakRate', {
        meanJunction: 13.4,
        meanRoad: 12.6,
        diff: 0.8,
        p: 0.03,
        q: 0.2,
        verdict: 'suggestive',
      }),
      row('change'),
    ],
  });
  assert.strictEqual(box.style.display, 'block');
  assert.ok(box.innerHTML.includes('No clear difference'));
  assert.ok(box.innerHTML.includes('higher peak rate near junctions'));
  assert.ok(
    box.innerHTML.includes(
      '120 junction passages vs. 40 plain-road spots across 4 walk(s)',
    ),
  );

  // nothing to show → hidden
  JunctionsTableUI.renderJunctionOverview({ overview: [] });
  assert.strictEqual(box.style.display, 'none');
  assert.strictEqual(box.innerHTML, '');
});

test('renderJunctionOverview: no plain road → explains why instead of an empty table', () => {
  setupDOM();
  const box = { innerHTML: '', style: {} };
  const inner = global.document.getElementById;
  global.document.getElementById = (id) =>
    id === 'junctionOverviewBox' ? box : inner(id);
  const row = (metric) => ({
    metric,
    nJunction: 0,
    nRoad: 0,
    nTracks: 0,
    meanJunction: Number.NaN,
    meanRoad: Number.NaN,
    diff: Number.NaN,
    p: 1,
    q: 1,
    verdict: 'none',
  });
  const responses = [
    ...Array.from({ length: 28 }, () => ({ decision: 'turn' })),
    { decision: 'straight' },
  ];
  JunctionsTableUI.renderJunctionOverview({
    overview: [row('meanPhasic'), row('peakRate'), row('change')],
    responses,
  });
  assert.strictEqual(box.style.display, 'block');
  assert.ok(box.innerHTML.includes("Can't compare"));
  assert.ok(box.innerHTML.includes('No plain-road spot was found'));
  assert.ok(box.innerHTML.includes('29 junction passage(s) and 0 plain-road'));
  assert.ok(!box.innerHTML.includes('<table'));
});

test('renderJunctionsTable: a difference is coloured higher or lower only when it is supported and big enough', () => {
  const badge = (over) => {
    const { tbodyEl } = setupDOM();
    JunctionsTableUI.renderJunctionsTable(
      baseStats([mockRow('after', 'meanPhasic', over)]),
    );
    return tbodyEl.children[0].innerHTML.match(
      /class="[^"]*\b(higher|lower|neutral)\b/,
    )?.[1];
  };
  const found = { verdict: 'supported', p: 0.001, q: 0.01 };
  assert.strictEqual(badge({ ...found, diff: 0.05 }), 'higher');
  assert.strictEqual(badge({ ...found, diff: -0.05 }), 'lower');
  assert.strictEqual(badge({ ...found, diff: 0.01 }), 'neutral', 'tiny');
  assert.strictEqual(badge({ diff: 0.05 }), 'neutral', 'could be chance');
});
