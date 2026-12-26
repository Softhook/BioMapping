/**
 * Central application state — single source of truth for all shared globals.
 *
 * All files access state through `AppState.xxx` instead of bare globals.
 */

import { ResponseDelay } from '../signal/response_delay.mjs';
import { GSR_CONST } from './constants.mjs';

export const AppState = {
  // ── Core engine instances ──────────────────────────────────────────────────
  analyzer: null, // GSRAnalyzer (current active track)
  collectiveManager: null, // GSRCollectiveManager
  mapManager: null, // GSRMapManager (Leaflet controller)

  // ── Track library ───────────────────────────────────────────────────────────
  activeTrackId: null,
  viewMode: 'single', // 'single' | 'collective' | 'street' | 'live' — set only by GSREvents.showView()

  /** The walk open in Single view, or null when none is. */
  get activeTrack() {
    if (!this.activeTrackId) return null;
    return this.collectiveManager?.getTrack(this.activeTrackId) ?? null;
  },

  // Settings live in one place each: a walk's own in track.filterParams and
  // track.gpsFilterParams, and Collective view's Arousal Places settings here
  // (saved in project files; Places is Collective-only). The sliders only show
  // them: moving one saves it straight into the open walk (or here), and
  // everything else reads the saved settings, never the sliders. See
  // ui/tracks.mjs (save / load) and ui/storage.mjs.
  collectivePlaces: {
    placeMergeDistance: GSR_CONST.AROUSAL_PLACES.mergeM,
    maxArousalPlaces: GSR_CONST.AROUSAL_PLACES.maxPlaces,
    minPlaceWalks: GSR_CONST.AROUSAL_PLACES.minWalks,
  },
  // The project's Response delay (s): how far back along the route every
  // walk's body data is shown (signal/response_delay.mjs). One value for all
  // walks; set it with setResponseDelay() so every walk follows.
  responseDelay: ResponseDelay.DEFAULT_S,
  surfaceView: 'map', // 'map' | 'globe'          (render surface — see globe3d_view.mjs)
  isDisplayMode: false,

  // ── Track colour palette ─────────────────────────────────────────────────
  // 14 colours distinct on the light basemap, so a typical multi-walk project
  // doesn't repeat. No pure red: that is the peak / hotspot colour on the map.
  trackColors: [
    '#005bc4', // Classic blue
    '#008f3c', // Rich green
    '#7b00cc', // Deep purple
    '#e59e00', // Amber yellow
    '#cc0088', // Magenta pink
    '#0099aa', // Teal
    '#e56a00', // Dark orange
    '#8c510a', // Brown
    '#1f2f6b', // Navy
    '#6b7f00', // Olive
    '#4aa3df', // Sky blue
    '#5a6570', // Slate grey
    '#f472b6', // Light pink
    '#9b8ae0', // Lavender
  ],
  trackColorIndex: 0,

  getNextTrackColor() {
    const c = AppState.trackColors[AppState.trackColorIndex];
    AppState.trackColorIndex =
      (AppState.trackColorIndex + 1) % AppState.trackColors.length;
    return c;
  },

  /**
   * Set the project's Response delay and show every walk at it. The graph's
   * axis starts at −delay, so its view is kept inside the new axis (a view
   * showing the whole walk keeps showing the whole walk).
   */
  setResponseDelay(s) {
    const wasWhole = AppState.viewDuration >= AppState.timeAxisSpan - 1e-9;
    AppState.responseDelay = ResponseDelay.normalise(s);
    for (const t of AppState.collectiveManager?.tracks || []) {
      t.analyzer?.setResponseDelay(AppState.responseDelay);
    }
    AppState.analyzer?.setResponseDelay?.(AppState.responseDelay);
    if (wasWhole) {
      AppState.viewDuration = AppState.timeAxisSpan;
      AppState.viewStartTime = AppState.timeAxisStart;
    } else {
      AppState.viewDuration = Math.min(
        AppState.viewDuration,
        AppState.timeAxisSpan,
      );
      AppState.viewStartTime = AppState.clampViewStart(AppState.viewStartTime);
    }
  },

  // ── p5.js canvas ──────────────────────────────────────────────────────────
  myCanvas: null,

  // ── Timeline / viewport ────────────────────────────────────────────────────
  yTimelineTop: 0,
  yTimelineBottom: 0,
  yGraphBottom: 0,
  isDraggingTimeline: false,

  totalDuration: 120.0,

  // The graph's time axis is place time (docs/findings/time_offsets_review.md, "One
  // clock on screen"): the time the walker was at each place. The skin data
  // is drawn the Response delay earlier, so the axis starts that far before
  // 0 — the first seconds of readings, which have no place, are shown greyed
  // there — and ends at the end of the walk.
  get timeAxisStart() {
    const delay = this.analyzer?.responseDelay || 0;
    return delay ? -delay : 0;
  },
  get timeAxisSpan() {
    return this.totalDuration - this.timeAxisStart;
  },
  /** A view start kept inside the axis for the current view duration. */
  clampViewStart(t) {
    const lo = this.timeAxisStart;
    return Math.max(
      lo,
      Math.min(t, Math.max(lo, this.totalDuration - this.viewDuration)),
    );
  },

  _viewStartTime: 0.0,
  get viewStartTime() {
    return this._viewStartTime;
  },
  set viewStartTime(t) {
    if (typeof t !== 'number' || isNaN(t)) return;
    this._viewStartTime = Math.max(
      this.timeAxisStart,
      Math.min(t, this.totalDuration),
    );
  },

  _viewDuration: 120.0,
  get viewDuration() {
    return this._viewDuration;
  },
  set viewDuration(d) {
    if (typeof d !== 'number' || isNaN(d)) return;
    const minDur = GSR_CONST.ZOOM_MIN_DURATION;
    this._viewDuration = Math.max(minDur, Math.min(d, this.timeAxisSpan));
  },

  // ── Curve visibility toggles ────────────────────────────────────────────────
  showRaw: true,
  showFiltered: true,
  showTonic: true,
  showPhasic: false, // Phasic (SCR) overlaid on the Signal graph at the same µS scale
  showPeaks: true,
  showHotspots: true, // "Hotspots" = analyzer.memorableEvents, drawn via drawHotspotMarkers()
  showOsmContext: false, // Background environmental bands (road hierarchy / parks) behind GSR graph
  showNdviContext: false, // Background NDVI (vegetation) gradient bands behind GSR graph
  showEmFogContext: false, // Background EM Fog (RF exposure) gradient bands behind GSR graph

  // ── Graph view selector ────────────────────────────────────────────────────
  // Which single full-height plot the canvas shows:
  //   'signal'                              — Raw/Filtered/Tonic (+ optional Phasic) overlaid (µS)
  //   'tonic' | 'phasic' | 'peakDensity' | 'phasicAUC' | 'arousalIndex' | 'triIndex' | 'edasymp'
  //                                         — that one series on its own axis
  // Picking a metric view also arms it as lowerGraphMode.
  graphView: 'signal',

  // ── Graph metric selector ──────────────────────────────────────────────────
  // 'tonic' | 'phasic' | 'peakDensity' | 'phasicAUC' | 'arousalIndex' | 'triIndex' | 'edasymp'
  // — see GSR_CONST.LOWER_GRAPH_MODES for display config. The plotted series when
  // graphView is a metric view.
  lowerGraphMode: 'phasic',

  // ── Interaction state ──────────────────────────────────────────────────────
  isDragging: false,
  dragStartMouseX: 0,
  dragStartViewStart: 0,
  hoveredIndex: -1,
  activePeakIndex: -1,
  selectedMediaId: null, // the photo or voice note picked on the map, graph or card
  mouseOverCanvas: true,
  // Which surface currently owns the scrub cursor: 'graph' (hovering the GSR
  // graph), 'globe' (hovering the 3D track) or null (nobody). The ownership
  // token keeps handleScrubber()'s per-frame mouse hit-test from fighting a
  // scrub driven from the 3D globe, and vice versa. See handleScrubber()
  // (render/renderer_interaction.mjs), GSRGlobe3DView._onScrubHover() and the
  // 'scrub' event.
  scrubSource: null,
  // Place time (s) of a running 3D tour's position — the replay head, or the
  // hotspot tour's current stop — else null; the GSR graph draws its
  // playhead there (see sketch.mjs).
  tourHeadTime: null,
  // True while either 3D tour (replay or hotspot) runs: the tour moves the
  // graph hover along the walk, so the graph hides the hover-only peak
  // labels and exclude buttons (see renderer_markers.mjs).
  tourRunning: false,

  // ── SCR Peaks table sort state ─────────────────────────────────────────────
  peakSortColumn: 'index', // 'index' | 'label' | 'amplitude' | 'riseTime' | 'quality' | 'excluded'
  peakSortDirection: 'asc', // 'asc' | 'desc'

  // ── Environmental tables sorting ───────────────────────────────────────────
  corrSortColumn: null, // null preserves default order; or 'name'|'rPhasic'|'rTonic'|'rPeaks'|'interpretation'
  corrSortDirection: 'asc',
  corrChartMetric: 'rPhasic',
  roadSortColumn: 'meanPhasic',
  roadSortDirection: 'desc',
  roadChartMetric: 'meanPhasic',
  junctionSortColumn: null, // null preserves default order; or 'phase'|'metric'|'meanTurn'|'meanStraight'|'meanControl'|'diff'|'diffJunction'|'pVal'
  junctionSortDirection: 'asc',

  // ── DOM element cache (populated by cacheDOMElements) ──────────────────────
  sliders: {},
  statFields: {},
  tableBody: null,

  fileInput: null,
  dropZone: null,

  // ── Minimal event notification ──────────────────────────────────────────
  // A handful of named events, not a generic pub-sub library: plain
  // array-of-listeners per event name. Lets a mutation point (e.g.
  // deleteTrack) announce what happened once instead of every caller having
  // to remember every downstream consumer to notify by hand.
  _listeners: {},
  on(event, fn) {
    AppState._listeners[event] ??= [];
    AppState._listeners[event].push(fn);
  },
  emit(event, ...args) {
    (AppState._listeners[event] || []).forEach((fn) => {
      fn(...args);
    });
  },
};

const NUM_RE = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
const RGB_COMMA_RE = new RegExp(
  `^rgba?\\([ \\t]*${NUM_RE}%?[ \\t]*,[ \\t]*${NUM_RE}%?[ \\t]*,[ \\t]*${NUM_RE}%?(?:[ \\t]*,[ \\t]*${NUM_RE}%?)?[ \\t]*\\)$`,
  'i',
);
const RGB_SPACE_RE = new RegExp(
  `^rgba?\\([ \\t]*${NUM_RE}%?[ \\t]+${NUM_RE}%?[ \\t]+${NUM_RE}%?(?:[ \\t]*\\/[ \\t]*${NUM_RE}%?)?[ \\t]*\\)$`,
  'i',
);
const HSL_COMMA_RE = new RegExp(
  `^hsla?\\([ \\t]*${NUM_RE}(?:deg|rad|grad|turn)?[ \\t]*,[ \\t]*${NUM_RE}%[ \\t]*,[ \\t]*${NUM_RE}%(?:[ \\t]*,[ \\t]*${NUM_RE}%?)?[ \\t]*\\)$`,
  'i',
);
const HSL_SPACE_RE = new RegExp(
  `^hsla?\\([ \\t]*${NUM_RE}(?:deg|rad|grad|turn)?[ \\t]+${NUM_RE}%[ \\t]+${NUM_RE}%(?:[ \\t]*\\/[ \\t]*${NUM_RE}%?)?[ \\t]*\\)$`,
  'i',
);

// Standard CSS Color Module Level 4 named colors (excluding CSS keywords like
// transparent / currentcolor / inherit / initial / unset).
const CSS_NAMED_COLORS = new Set([
  'aliceblue',
  'antiquewhite',
  'aqua',
  'aquamarine',
  'azure',
  'beige',
  'bisque',
  'black',
  'blanchedalmond',
  'blue',
  'blueviolet',
  'brown',
  'burlywood',
  'cadetblue',
  'chartreuse',
  'chocolate',
  'coral',
  'cornflowerblue',
  'cornsilk',
  'crimson',
  'cyan',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgray',
  'darkgreen',
  'darkgrey',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorange',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkslategrey',
  'darkturquoise',
  'darkviolet',
  'deeppink',
  'deepskyblue',
  'dimgray',
  'dimgrey',
  'dodgerblue',
  'firebrick',
  'floralwhite',
  'forestgreen',
  'fuchsia',
  'gainsboro',
  'ghostwhite',
  'gold',
  'goldenrod',
  'gray',
  'green',
  'greenyellow',
  'grey',
  'honeydew',
  'hotpink',
  'indianred',
  'indigo',
  'ivory',
  'khaki',
  'lavender',
  'lavenderblush',
  'lawngreen',
  'lemonchiffon',
  'lightblue',
  'lightcoral',
  'lightcyan',
  'lightgoldenrodyellow',
  'lightgray',
  'lightgreen',
  'lightgrey',
  'lightpink',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightslategray',
  'lightslategrey',
  'lightsteelblue',
  'lightyellow',
  'lime',
  'limegreen',
  'linen',
  'magenta',
  'maroon',
  'mediumaquamarine',
  'mediumblue',
  'mediumorchid',
  'mediumpurple',
  'mediumseagreen',
  'mediumslateblue',
  'mediumspringgreen',
  'mediumturquoise',
  'mediumvioletred',
  'midnightblue',
  'mintcream',
  'mistyrose',
  'moccasin',
  'navajowhite',
  'navy',
  'oldlace',
  'olive',
  'olivedrab',
  'orange',
  'orangered',
  'orchid',
  'palegoldenrod',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'papayawhip',
  'peachpuff',
  'peru',
  'pink',
  'plum',
  'powderblue',
  'purple',
  'rebeccapurple',
  'red',
  'rosybrown',
  'royalblue',
  'saddlebrown',
  'salmon',
  'sandybrown',
  'seagreen',
  'seashell',
  'sienna',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'slategrey',
  'snow',
  'springgreen',
  'steelblue',
  'tan',
  'teal',
  'thistle',
  'tomato',
  'turquoise',
  'violet',
  'wheat',
  'white',
  'whitesmoke',
  'yellow',
  'yellowgreen',
]);

/**
 * Validate a CSS color string before storing it on a track or interpolating
 * into inline style attributes. Allows hex (#rgb/#rgba/#rrggbb/#rrggbbaa),
 * well-formed rgb()/rgba()/hsl()/hsla(), and standard CSS named colors.
 */
export function sanitizeTrackColor(color) {
  if (typeof color !== 'string') return null;
  const trimmed = color.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed))
    return trimmed;
  if (
    RGB_COMMA_RE.test(trimmed) ||
    RGB_SPACE_RE.test(trimmed) ||
    HSL_COMMA_RE.test(trimmed) ||
    HSL_SPACE_RE.test(trimmed)
  )
    return trimmed;
  if (CSS_NAMED_COLORS.has(trimmed.toLowerCase())) return trimmed;
  return null;
}
