/**
 * Smoke-test harness: boots the REAL app (real index.html DOM + real
 * src/app_entry.mjs module graph, unmodified) inside jsdom, with a
 * hand-rolled stand-in for the CDN libraries (Leaflet, p5, JSZip) instead of
 * loading them for real.
 *
 * This is deliberately NOT trying to be a faithful Leaflet/p5 reimplementation
 * — per-function unit coverage of the DOM/Leaflet/p5 rendering glue
 * (the map, ui, events, sketch and layout modules) was explicitly scoped
 * OUT in favor of lighter smoke coverage: "does the real app boot and run its
 * core flows without throwing." `superMock()` below is a universal auto-mock:
 * any property access or function call on it returns another superMock,
 * infinitely chainable, never throws, and numeric coercion (Symbol.toPrimitive)
 * resolves to 0 so downstream arithmetic (canvas sizing, coordinate math)
 * degrades to harmless zeros instead of throwing or producing NaN-typed
 * errors. That's intentional — it means every Leaflet/p5 call the app makes
 * "succeeds" harmlessly without us having to hand-implement Leaflet/p5's API
 * surface. The tradeoff: these tests catch "the app throws an uncaught
 * exception" and "app-level state ends up wrong" bugs, NOT "the map renders
 * the wrong pixels" bugs — that class of bug is out of scope here by design
 * (the real-Chrome smoke check covers it).
 *
 * Every src/ file is a real ES module: `bootApp()` dynamically `import()`s
 * `src/app_entry.mjs` in the same jsdom-bridged realm (see realm_bridge.js)
 * and reflects the loaded modules' exports onto `window`/`global` so
 * post-boot test code can read a class/singleton back via `window.X`/
 * `global.X` without doing its own `require()`. `bootApp()` is async as a
 * direct consequence — dynamic `import()` has no synchronous form in Node.
 */

const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { installMatchMedia } = require('./matchmedia_stub.js');
const {
  superMock,
  installJsdomGlobals,
  clearPreviousBoot,
  loadEntryModule,
} = require('./realm_bridge.js');

const APP_DIR = path.join(__dirname, '..', '..');

// p5 "global mode" functions/constants referenced as bare identifiers by
// the render/ files (grepped from source, not guessed).
const P5_GLOBAL_NAMES = [
  'background',
  'beginShape',
  'color',
  'constrain',
  'curveVertex',
  'endShape',
  'fill',
  'line',
  'noFill',
  'noLoop',
  'noStroke',
  'push',
  'pop',
  'rect',
  'redraw',
  'resizeCanvas',
  'stroke',
  'strokeWeight',
  'text',
  'textAlign',
  'textSize',
  'textFont',
  'textStyle',
  'vertex',
  'loop',
  // p5 mouse/canvas state, also referenced bare — must exist on `window` at
  // boot time so installJsdomGlobals's live accessor bridge picks them up; a
  // test that later does `window.mouseX = ...` then needs no extra wiring to
  // be seen by the render/ files' bare `mouseX` reference.
  'saveCanvas',
  'drawingContext',
  'winMouseX',
  'winMouseY',
  'mouseX',
  'mouseY',
  'circle',
  'triangle',
  'textWidth',
  'width',
  'height',
];
const P5_CONSTANTS = {
  CENTER: 'center',
  LEFT: 'left',
  RIGHT: 'right',
  TOP: 'top',
  BOTTOM: 'bottom',
  CLOSE: 'close',
  BOLD: 'bold',
  NORMAL: 'normal',
};

/**
 * Boots the real app in a fresh jsdom window and returns { window, document }.
 * Each call is fully isolated (new jsdom instance, new AppState, etc).
 *
 * @param {{compact?: boolean}} [opts] - `compact: true` simulates a mobile
 *   device for GSRLiveView.isCompactLayout() (and anything else reading
 *   window.matchMedia) via installMatchMedia(). Defaults to `false` (desktop)
 *   so every existing caller is unaffected.
 */
async function bootApp({ compact = false } = {}) {
  clearPreviousBoot();
  const html = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
  // runScripts: "outside-only" parses the real DOM (every real element ID
  // intact) but does NOT execute any <script> tag itself — including the 4
  // CDN <script src="https://..."> tags, so no network access happens.
  const dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const window = dom.window;

  installMatchMedia(window, { compact });
  window.L = superMock();
  // jsdom doesn't implement ResizeObserver (a real browser API) — a no-op
  // stand-in is enough since these tests don't simulate element resizing.
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // jsdom doesn't implement the Blob-URL pair either (browser-only, used by
  // file_saver.mjs's direct-download fallback) — a no-op stand-in is enough
  // since these tests don't need the resulting URL to be dereferenceable.
  window.URL.createObjectURL =
    window.URL.createObjectURL || (() => 'blob:mock-url');
  window.URL.revokeObjectURL = window.URL.revokeObjectURL || (() => {});

  for (const name of P5_GLOBAL_NAMES) window[name] = superMock();
  for (const [name, value] of Object.entries(P5_CONSTANTS))
    window[name] = value;
  // createCanvas needs a real DOM node: sketch.mjs calls real DOM APIs on the
  // result (`.elt.addEventListener(...)`, `.elt.oncontextmenu = ...`), which
  // a generic superMock would harmlessly no-op but a real jsdom <canvas>
  // handles faithfully (real listeners actually fire on real dispatched
  // events, useful if a later test wants to simulate a canvas interaction).
  window.createCanvas = (w, h) => ({
    parent: () => {},
    elt: window.document.createElement('canvas'),
    width: w,
    height: h,
  });
  window.map = (value, start1, stop1, start2, stop2) =>
    start2 + (stop2 - start2) * ((value - start1) / (stop1 - start1)); // p5's real remap semantics — cheap and worth getting right since it's plain arithmetic

  window.JSZip = require('jszip');

  installJsdomGlobals(window);

  await loadEntryModule(APP_DIR, 'src/app_entry.mjs', window);

  return { window, document: window.document };
}

module.exports = { bootApp };
