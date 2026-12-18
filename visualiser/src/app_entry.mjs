/**
 * index.html's entry point. Imports the app's startup roots — ES module
 * imports pull in the rest of the module graph automatically.
 *
 * `ui/events.mjs` and `ui/media_ui.mjs` are imported for their side effects:
 * they register `Controllers.events` and `Controllers.mediaUi` so `sketch.mjs`
 * and `events.mjs` can reach them without circular imports.
 *
 * One set of names has to escape onto `window`: p5.js "global mode" looks
 * for `window.setup` / `window.draw` / etc., and sketch.mjs and
 * sketch_input.mjs export those as ordinary module exports, so they are
 * re-exposed below.
 */
import './ui/events.mjs';
import './ui/media_ui.mjs';

import { draw, setup, windowResized } from './render/sketch.mjs';
import {
  mouseDragged,
  mouseMoved,
  mousePressed,
  mouseReleased,
  mouseWheel,
} from './render/sketch_input.mjs';

Object.assign(window, {
  setup,
  draw,
  windowResized,
  mousePressed,
  mouseDragged,
  mouseReleased,
  mouseMoved,
  mouseWheel,
});
