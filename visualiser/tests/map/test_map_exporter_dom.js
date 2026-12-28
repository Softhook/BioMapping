/**
 * The colour reader the SVG export uses to copy the page's own colours:
 * Illustrator does not understand rgba(), so every colour leaves as a hex
 * value plus a separate opacity.
 */
const assert = require('node:assert');
const test = require('node:test');

test('cssColour: opaque and see-through colours become hex plus opacity', async () => {
  const { cssColour } = await import('../../src/map/map_exporter_dom.mjs');
  assert.deepStrictEqual(cssColour('rgb(255, 23, 68)'), {
    hex: '#ff1744',
    opacity: 1,
  });
  assert.deepStrictEqual(cssColour('rgba(15, 23, 42, 0.3)'), {
    hex: '#0f172a',
    opacity: 0.3,
  });
  assert.deepStrictEqual(cssColour('rgb(0 0 0 / 50%)'), {
    hex: '#000000',
    opacity: 0.5,
  });
});

test('cssColour: fully clear or unreadable colours give null', async () => {
  const { cssColour } = await import('../../src/map/map_exporter_dom.mjs');
  assert.strictEqual(cssColour('rgba(0, 0, 0, 0)'), null);
  assert.strictEqual(cssColour('transparent'), null);
  assert.strictEqual(cssColour(''), null);
  assert.strictEqual(cssColour(undefined), null);
});

test('cssColour: reads the form a browser gives a mixed colour', async () => {
  const { cssColour } = await import('../../src/map/map_exporter_dom.mjs');
  assert.deepStrictEqual(cssColour('color(srgb 1 0.5 0)'), {
    hex: '#ff8000',
    opacity: 1,
  });
  assert.deepStrictEqual(cssColour('color(srgb 0 0 0 / 0.25)'), {
    hex: '#000000',
    opacity: 0.25,
  });
  assert.deepStrictEqual(cssColour('color(srgb -0.1 1.2 0.5)'), {
    hex: '#00ff80',
    opacity: 1,
  });
});

test('solidColourBehind: see-through backgrounds are laid over what is behind them', async () => {
  const { JSDOM } = require('jsdom');
  const { solidColourBehind } = await import(
    '../../src/map/map_exporter_dom.mjs'
  );
  const { window } = new JSDOM(
    `<body><div id="clear"></div>
     <div style="background-color:rgb(0, 0, 0)">
       <div style="background-color:rgba(255, 255, 255, 0.2)">
         <div id="glass"></div>
       </div>
     </div></body>`,
  );
  const before = global.window;
  global.window = window;
  try {
    const at = (id) => solidColourBehind(window.document.getElementById(id));
    assert.strictEqual(at('clear'), '#ffffff', 'a bare page is white');
    assert.strictEqual(at('glass'), '#333333');
  } finally {
    global.window = before;
  }
});

test('cornerControlSvg: anchors 3-label legend spans start / middle / end and 2-label spans start / end', async () => {
  const { JSDOM } = require('jsdom');
  const { cornerControlSvg } = await import(
    '../../src/map/map_exporter_dom.mjs'
  );
  const { window } = new JSDOM(
    `<body>
      <div id="map">
        <div id="legend3" class="map-legend">
          <div class="legend-labels with-middle" style="display:flex;justify-content:space-between">
            <span>0.00</span><span>0.50</span><span>4.80 μS</span>
          </div>
        </div>
        <div id="legend2" class="map-legend">
          <div class="legend-labels" style="display:flex;justify-content:space-between">
            <span>0.0</span><span>4.8 μS</span>
          </div>
        </div>
      </div>
    </body>`,
  );
  const rect = {
    left: 0,
    top: 0,
    right: 120,
    bottom: 20,
    width: 120,
    height: 20,
  };
  window.Element.prototype.getBoundingClientRect = () => rect;
  window.Range.prototype.getBoundingClientRect = () => rect;
  const savedWindow = global.window;
  const savedDocument = global.document;
  const savedNodeFilter = global.NodeFilter;
  global.window = window;
  global.document = window.document;
  global.NodeFilter = window.NodeFilter;
  try {
    const ctx = {
      el: window.document.getElementById('map'),
      w: 800,
      h: 600,
    };
    const anchorsOf = (id) => {
      const svg = cornerControlSvg(ctx, window.document.getElementById(id));
      return [...svg.items.join('').matchAll(/text-anchor="(\w+)"/g)].map(
        (m) => m[1],
      );
    };
    assert.deepStrictEqual(anchorsOf('legend3'), ['start', 'middle', 'end']);
    assert.deepStrictEqual(anchorsOf('legend2'), ['start', 'end']);
  } finally {
    global.window = savedWindow;
    global.document = savedDocument;
    global.NodeFilter = savedNodeFilter;
  }
});
