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
