/**
 * Color scale and LUT helpers for the Bio Mapping GSR analyser map.
 */
import { GSR_CONST } from '../core/constants.mjs';
import { ResponseDynamics } from '../signal/response_dynamics.mjs';
import { DEFAULT_GRADIENT, Gradients } from './gradients.mjs';

function normalize(val, minVal, maxVal) {
  if (maxVal === minVal) return 0;
  return Math.max(0, Math.min(1, (val - minVal) / (maxVal - minVal)));
}

const RAW_FIELD_MAP = (() => {
  const map = new Map([
    ['gsr', 'val'],
    ['hdopQuality', 'hdop'],
    ['em_fog', 'em_fog'],
    ['emFog', 'em_fog'],
  ]);
  for (const table of [GSR_CONST.OSM_METRICS, GSR_CONST.SATELLITE_METRICS]) {
    if (!Array.isArray(table)) continue;
    for (const m of table) {
      if (m?.key) map.set(m.key, m.field);
    }
  }
  return map;
})();

export const MapColors = {
  _colorLutCache: new Map(),

  /**
   * Colouring metric -> per-sample analyzer series property name.
   * Shared by the 2D path renderer, 3D globe wall, and 3D exporters.
   */
  SERIES_FIELD: {
    phasic: 'phasic',
    tonic: 'tonic',
    peakDensity: 'peakDensity',
    phasicAUC: 'phasicAUC',
    arousalIndex: 'arousalIndex',
    triIndex: 'triIndex',
    edasymp: 'edasymp',
    responseDynamics: 'responseDynamics',
    motionEffort: 'motionEffort',
    em_fog: 'em_fog',
    emFog: 'em_fog',
  },

  /**
   * Colouring metrics that are electrodermal skin data and should be shifted
   * along the route by the track's Response delay (`ResponseDelay.byPlace` /
   * `readingAt`) so colour lines up with peak markers. Shared by the 2D path
   * renderer, 3D globe wall, and 3D exporters. Everything else — physical
   * effort (MAD), EM fog, HDOP, OSM, and satellite metrics — stays where it
   * was measured.
   */
  BODY_METRICS: new Set([
    'gsr',
    'phasic',
    'tonic',
    'peakDensity',
    'phasicAUC',
    'arousalIndex',
    'triIndex',
    'edasymp',
    'responseDynamics',
  ]),

  /**
   * Colourings that follow the Colours and Colour Spread choices: the body and
   * movement readings, where the question is which places stand out. The others
   * keep their own colours in equal steps, because those stand for real
   * distances, shares or accuracy.
   */
  CHOICE_METRICS: new Set([
    'gsr',
    'tonic',
    'phasic',
    'peakDensity',
    'phasicAUC',
    'arousalIndex',
    'triIndex',
    'edasymp',
    'motionEffort',
  ]),

  /**
   * Colourings whose values change when the detected peaks change. A
   * peak-slider drag redraws the path for these; for any other colouring it
   * redraws only the peak markers (GSRMapRender.canRefreshPeaksWithoutPath).
   * tests/app/test_shortcut_lists_complete.js fails if one is missing.
   */
  PEAK_DEPENDENT_METRICS: new Set([
    'peakDensity',
    'triIndex',
    'responseDynamics',
  ]),

  /**
   * The grey of a stretch with no reading: the cuffs were off, the recording
   * ended before the response could arrive, or the GPS or motion sensor sent
   * nothing. Never one of the scale's own colours (see gradients.mjs).
   */
  NO_READING: '#9ca3af',

  /** Whether the path and the 3D wall draw this colouring's gaps in NO_READING. */
  marksNoReading(metric) {
    return (
      MapColors.BODY_METRICS.has(metric) ||
      metric === 'motionEffort' ||
      metric === 'em_fog' ||
      metric === 'hdopQuality'
    );
  },

  /**
   * True when `metric` is categorical/discrete rather than a continuous range.
   */
  isDiscreteMetric(metric) {
    return (
      metric === 'roadClass' ||
      metric === 'inPark' ||
      metric === 'responseDynamics'
    );
  },

  /**
   * True when `v` is missing, NaN, the 999 m "none within radius" distance
   * sentinel, or the HDOP the GPS sends while it has no fix (99.9 or 100).
   */
  isNoDataValue(metric, v) {
    if (v === undefined || v === null || (typeof v === 'number' && isNaN(v))) {
      return true;
    }
    if (
      metric === 'distMajorRoad' ||
      metric === 'distWater' ||
      metric === 'distGreen'
    ) {
      return v >= 999;
    }
    if (metric === 'hdopQuality') return v >= 50;
    return false;
  },

  ROAD_COLORS: {
    motorway: '#ff0055',
    trunk: '#ff4400',
    primary: '#ff6600',
    secondary: '#ffaa00',
    tertiary: '#ffd500',
    residential: '#0099ff',
    pedestrian: '#00ffc4',
    footway: '#0d9488',
    path: '#80e500',
    cycleway: '#00ffd5',
    living_street: '#9b5de5',
    service: '#b8c0ff',
    track: '#a0522d',
    unclassified: '#8899aa',
    steps: '#cc9966',
  },

  /**
   * Convert a #rrggbb hex color to an rgba(...) string at the given alpha.
   */
  hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  },

  getHslColor(ratio, saturation = 100, lightness = 50) {
    const r = Math.max(0, Math.min(1, ratio));
    const hue = (1.0 - r) * 120;
    return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
  },

  /**
   * Convert HSL color values to integer [r, g, b] channels (0..255).
   *
   * @param {number} h - Hue [0, 360).
   * @param {number} [s=100] - Saturation [0, 100].
   * @param {number} [l=50] - Lightness [0, 100].
   * @returns {[number, number, number]} RGB byte channels.
   */
  hslToRgb(h, s = 100, l = 50) {
    const lFrac = l / 100;
    const a = (s * Math.min(lFrac, 1 - lFrac)) / 100;
    const h30 = h / 30;
    const k0 = h30 % 12;
    const k8 = (8 + h30) % 12;
    const k4 = (4 + h30) % 12;
    const r = Math.round(
      255 * (lFrac - a * Math.max(Math.min(k0 - 3, 9 - k0, 1), -1)),
    );
    const g = Math.round(
      255 * (lFrac - a * Math.max(Math.min(k8 - 3, 9 - k8, 1), -1)),
    );
    const b = Math.round(
      255 * (lFrac - a * Math.max(Math.min(k4 - 3, 9 - k4, 1), -1)),
    );
    return [r, g, b];
  },

  /**
   * Resolve the row field name for a non-derived colouring metric
   * (e.g. `'greenPct'` → `'osm_green_pct_50m'`, `'hdopQuality'` → `'hdop'`).
   * Returns `null` when unknown.
   */
  rawFieldFor(metric) {
    return RAW_FIELD_MAP.get(metric) ?? null;
  },

  /**
   * Convert HSL color values to hex string (#rrggbb).
   *
   * @param {number} h - Hue [0, 360).
   * @param {number} [s=100] - Saturation [0, 100].
   * @param {number} [l=50] - Lightness [0, 100].
   * @returns {string} Hex color string.
   */
  hslToHex(h, s = 100, l = 50) {
    return `#${MapColors.hslToRgb(h, s, l)
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')}`;
  },

  /**
   * Parse an hsl(...) color string to hex (#rrggbb).
   *
   * @param {string} hslStr - HSL string.
   * @returns {string} Hex string.
   */
  hslStringToHex(hslStr) {
    if (!hslStr || typeof hslStr !== 'string' || !hslStr.startsWith('hsl('))
      return hslStr;
    const m = hslStr.match(
      /hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)/i,
    );
    if (m) {
      return MapColors.hslToHex(
        parseFloat(m[1]),
        parseFloat(m[2]),
        parseFloat(m[3]),
      );
    }
    return hslStr;
  },

  /**
   * Map value to HSL color (Green = 120 -> Yellow -> Red = 0)
   */
  getColorForValue(val, minVal, maxVal) {
    if (maxVal === minVal) return 'hsl(120, 90%, 50%)'; // default green
    const ratio = (val - minVal) / (maxVal - minVal);
    return MapColors.getHslColor(ratio, 90, 50);
  },

  /**
   * @param {string} metric
   * @param {any} val
   * @param {number} minVal
   * @param {number} maxVal
   * @param {string} [gradient] - a GRADIENTS key, for a CHOICE_METRICS
   *   colouring. The default one leaves each colouring its own colours: green
   *   to red, or teal to orange-red for Physical Effort.
   */
  getColorForMetric(metric, val, minVal, maxVal, gradient = DEFAULT_GRADIENT) {
    if (gradient !== DEFAULT_GRADIENT && MapColors.CHOICE_METRICS.has(metric)) {
      return Gradients.hex(gradient, normalize(val, minVal, maxVal));
    }

    // Raw GSR and the four derived arousal metrics (Phasic, Tonic, Peak
    // Density, Phasic AUC, Combined Arousal Index) all share the same
    // low=green / high=red gradient — they're all "how aroused" on
    // different scales, so a consistent gradient keeps them comparable.
    if (
      metric === 'gsr' ||
      metric === 'phasic' ||
      metric === 'tonic' ||
      metric === 'peakDensity' ||
      metric === 'phasicAUC' ||
      metric === 'arousalIndex' ||
      metric === 'triIndex' ||
      metric === 'edasymp'
    ) {
      return MapColors.getColorForValue(val, minVal, maxVal);
    }

    if (metric === 'motionEffort') {
      const ratio = normalize(val, minVal, maxVal);
      const hue = 185 - ratio * 170; // Teal (185) -> Lime (100) -> Orange-Red (15)
      return `hsl(${hue}, 80%, 48%)`;
    }

    if (metric === 'em_fog' || metric === 'emFog') {
      const ratio = normalize(val, minVal, maxVal);
      const hue = 220 + ratio * 80; // Blue (220) -> Purple/Magenta (300)
      return `hsl(${hue}, 90%, 55%)`;
    }

    if (metric === 'responseDynamics') {
      return ResponseDynamics.getColor(val);
    }

    if (metric === 'roadClass') {
      return MapColors.ROAD_COLORS[val] || '#666666';
    }

    if (metric === 'inPark') {
      return val === 1 ? '#00e575' : '#666666';
    }

    if (metric === 'hdopQuality') {
      // Low HDOP = good accuracy (green), high HDOP = poor accuracy (red).
      // Sentinel 99.9 (no data) rendered grey.
      if (isNaN(val) || val >= 50) return '#888888';
      const ratio = normalize(val, minVal, maxVal);
      const hue = Math.round((1.0 - ratio) * 120);
      return `hsl(${hue}, 90%, 45%)`;
    }

    const ratio = normalize(val, minVal, maxVal);

    if (metric === 'greenPct') {
      // Brown (0%) to Green (100%)
      const hue = 30 + ratio * 100;
      return `hsl(${hue}, 80%, 45%)`;
    }

    if (metric === 'distGreen') {
      // In / next to green space (vivid green) → far from any green (muted brown).
      const hue = 130 - ratio * 95;
      const sat = 70 - ratio * 40;
      return `hsl(${hue}, ${sat}%, 45%)`;
    }

    if (metric === 'canopyPct') {
      // Open sky (pale) → dense tree canopy (deep forest green).
      const hue = 95 + ratio * 40;
      const sat = 25 + ratio * 55;
      const light = 55 - ratio * 22;
      return `hsl(${hue}, ${sat}%, ${light}%)`;
    }

    if (metric === 'buildingDensity') {
      // Green (low density) to Red (high density)
      const hue = (1.0 - ratio) * 120;
      return `hsl(${hue}, 85%, 50%)`;
    }

    if (metric === 'distMajorRoad') {
      // Close (Red) to Far (Green)
      const hue = ratio * 120;
      return `hsl(${hue}, 85%, 50%)`;
    }

    if (metric === 'distWater') {
      // Close (Cyan/Blue) to Far (Brown/Grey)
      const hue = 200 - ratio * 170;
      return `hsl(${hue}, 80%, 45%)`;
    }

    if (metric === 'treeDensity') {
      // None (Grey) to Many (Emerald Green)
      const hue = 60 + ratio * 80;
      const sat = 30 + ratio * 60;
      return `hsl(${hue}, ${sat}%, 45%)`;
    }

    if (metric === 'amenityCount') {
      // None (Grey) to Many (Purple/Red)
      const hue = 240 - ratio * 240;
      return `hsl(${hue}, 85%, 55%)`;
    }

    if (metric === 'ndvi' || metric === 'ndvi_50m') {
      // Barren / built (earthy tan) to lush vegetation (deep canopy green)
      const hue = 35 + ratio * 95;
      const sat = 50 + ratio * 35;
      const light = 50 - ratio * 15;
      return `hsl(${hue}, ${sat}%, ${light}%)`;
    }

    return '#666666';
  },

  getColorLut(metric, minVal, maxVal, gradient = DEFAULT_GRADIENT) {
    const cacheKey = `${metric}|${minVal.toFixed(4)}|${maxVal.toFixed(4)}|${gradient}`;
    let lut = MapColors._colorLutCache.get(cacheKey);
    if (lut) return lut;

    lut = new Array(30);
    const range = maxVal - minVal;
    for (let b = 0; b < 30; b++) {
      const ratio = range > 1e-9 ? (b + 0.5) / 30 : 0.5;
      lut[b] = MapColors.getColorForMetric(
        metric,
        minVal + ratio * range,
        minVal,
        maxVal,
        gradient,
      );
    }
    MapColors._colorLutCache.set(cacheKey, lut);
    // Limit cache size
    if (MapColors._colorLutCache.size > 50) {
      const firstKey = MapColors._colorLutCache.keys().next().value;
      MapColors._colorLutCache.delete(firstKey);
    }
    return lut;
  },
};
