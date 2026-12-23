/**
 * The colour reader the SVG export uses to copy the page's own colours:
 * Illustrator does not understand rgba(), so every colour leaves as a hex
 * value plus a separate opacity.
 */
const assert = require('node:assert');
const test = require('node:test');

test('cssColour: opaque and see-through colours become hex plus opacity', async () => {
  const { cssColour } = await import('../src/map/map_exporter_dom.mjs');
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
  const { cssColour } = await import('../src/map/map_exporter_dom.mjs');
  assert.strictEqual(cssColour('rgba(0, 0, 0, 0)'), null);
  assert.strictEqual(cssColour('transparent'), null);
  assert.strictEqual(cssColour(''), null);
  assert.strictEqual(cssColour(undefined), null);
});

test('cssColour: reads the form a browser gives a mixed colour', async () => {
  const { cssColour } = await import('../src/map/map_exporter_dom.mjs');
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
  const { solidColourBehind } = await import('../src/map/map_exporter_dom.mjs');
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
