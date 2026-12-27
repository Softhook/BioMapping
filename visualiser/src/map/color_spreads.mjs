/**
 * How readings are shared out over the colours: the Colour Spread choices in the
 * Map Display panel, for the Single path and the Collective surface.
 *
 * To add one, add an entry to SPREADS. The panel, both maps, the 3D view, the
 * colour key and the SVG export all read this list.
 *
 *   label  Its name in the panel.
 *   help   What it does, shown below its name.
 *   build  Given the readings in rising order (never all alike), returns
 *            ratio  A reading's place on the colours: 0 the first, 1 the last.
 *            low    The reading at the first colour, if not the lowest one.
 *            high   The reading at the last colour, if not the highest one.
 *          or null for equal steps from the lowest reading to the highest.
 */

const TRIM = 0.02;
const USUAL_ENDS = 0.05;
const MAX_STRETCH = 3;
const BINS = 256;

export const SPREADS = {
  even: {
    label: 'Even',
    help: 'Equal steps from the lowest reading to the highest, so the colour shows the true size. One very tall spike can leave everything else nearly one colour.',
    build: () => null,
  },

  // The "percent clip" of map software such as QGIS.
  trimmed: {
    label: 'Trimmed',
    help: "Like Even, but the lowest 2% and highest 2% of readings are left out when the steps are set, so one freak spike can't hide everything else. The top 2% all get the same colour.",
    build: trimmed,
  },

  // Contrast-limited histogram equalisation (Pizer et al. 1987, Zuiderveld
  // 1994), over all the readings at once.
  balanced: {
    label: 'Balanced',
    help: 'Where many readings are close together, they get more of the colours, so smaller differences show up. A limit stops tiny wobbles from looking important, and tall spikes still stand out.',
    build: balanced,
  },

  // Full histogram equalisation, as recommended for colour coding by Tominski
  // et al. 2008.
  ranked: {
    label: 'Ranked',
    help: 'Colours by order, not by size: the lowest tenth of the readings gets the first tenth of the colours, and so on. Shows the smallest differences, but a calm walk looks as strong as a stressful one.',
    build: ranked,
  },

  // A diverging scale around the median.
  usual: {
    label: 'Above and below usual',
    help: 'The middle colour is the usual level: half the readings are higher and half are lower. Stronger places go towards the top colour, calmer places towards the bottom one. The strongest and calmest 5% get the end colours.',
    build: usual,
  },
};

/** The spread the maps start with. */
export const DEFAULT_SPREAD = 'balanced';

const clamp01 = (r) => (r < 0 ? 0 : r > 1 ? 1 : r);

/** The reading a share `p` (0 to 1) of the way through the sorted readings. */
function quantile(sorted, p) {
  const at = p * (sorted.length - 1);
  const i = Math.floor(at);
  const next = sorted[Math.min(i + 1, sorted.length - 1)];
  return sorted[i] + (next - sorted[i]) * (at - i);
}

/** How many sorted readings are below `v`, or at or below it. */
function countBelow(sorted, v, orEqual) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (orEqual ? sorted[m] <= v : sorted[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function trimmed(sorted) {
  const low = quantile(sorted, TRIM);
  const high = quantile(sorted, 1 - TRIM);
  if (!(high > low)) return null;
  return { ratio: (v) => clamp01((v - low) / (high - low)), low, high };
}

/** A reading's colour is the share of readings below it, plus half its equals. */
function ranked(sorted) {
  return {
    ratio: (v) =>
      (countBelow(sorted, v, false) + countBelow(sorted, v, true)) /
      (2 * sorted.length),
  };
}

function balanced(sorted) {
  const low = sorted[0];
  const binWidth = (sorted[sorted.length - 1] - low) / BINS;
  // How crowded each bin is: 1 = its even share of the readings.
  const crowd = new Float64Array(BINS);
  for (const v of sorted) {
    const b = Math.min(BINS - 1, Math.floor((v - low) / binWidth));
    crowd[b] += BINS / sorted.length;
  }
  // Cap the crowded bins, so that no difference is stretched more than
  // MAX_STRETCH times, and share the excess among the others. That can push
  // some of those over the cap: repeat until nothing is left over.
  for (;;) {
    let excess = 0;
    let room = 0;
    for (const c of crowd) {
      if (c > MAX_STRETCH) excess += c - MAX_STRETCH;
      if (c < MAX_STRETCH) room++;
    }
    if (excess < 1e-6) break;
    for (let b = 0; b < BINS; b++) {
      crowd[b] =
        crowd[b] >= MAX_STRETCH ? MAX_STRETCH : crowd[b] + excess / room;
    }
  }
  // Running total: the colour at each bin's lower edge.
  const edge = new Float64Array(BINS + 1);
  for (let b = 0; b < BINS; b++) edge[b + 1] = edge[b] + crowd[b];
  const total = edge[BINS];
  return {
    ratio: (v) => {
      const at = clamp01((v - low) / binWidth / BINS) * BINS;
      const b = Math.min(BINS - 1, Math.floor(at));
      return (edge[b] + (edge[b + 1] - edge[b]) * (at - b)) / total;
    },
  };
}

/**
 * Each side of the usual level has its own half of the colours, up to the
 * reading that only USUAL_ENDS of them go beyond. A side so bunched up that this
 * is the usual level itself runs to its furthest reading instead.
 */
function usual(sorted) {
  const middle = quantile(sorted, 0.5);
  const lowEnd = quantile(sorted, USUAL_ENDS);
  const highEnd = quantile(sorted, 1 - USUAL_ENDS);
  const low = lowEnd < middle ? lowEnd : sorted[0];
  const high = highEnd > middle ? highEnd : sorted[sorted.length - 1];
  const ratio = (v) => {
    if (v > middle) return 0.5 + clamp01((v - middle) / (high - middle)) / 2;
    if (v < middle) return 0.5 - clamp01((middle - v) / (middle - low)) / 2;
    return 0.5;
  };
  return { ratio, low, high };
}

/** The reading at the middle colour, found by halving (ratio only rises). */
function middleReading(ratio, low, high) {
  let lo = low;
  let hi = high;
  for (let i = 0; i < 50; i++) {
    const m = (lo + hi) / 2;
    if (ratio(m) < 0.5) lo = m;
    else hi = m;
  }
  return hi;
}

/**
 * A spread worked out for one set of readings.
 *
 * @typedef {object} ColorScale
 * @property {(v: number) => number} ratio - A reading's place on the colours, 0 to 1.
 * @property {number} low - The reading at the first colour.
 * @property {number} mid - The reading at the middle colour.
 * @property {number} high - The reading at the last colour.
 * @property {boolean} cutLow - Some readings lie below `low`.
 * @property {boolean} cutHigh - Some readings lie above `high`.
 */

export const ColorSpreads = {
  /**
   * @param {string} id - a SPREADS key
   * @param {ArrayLike<number|null|undefined>} values - in any order, gaps included
   * @returns {ColorScale|null} null for equal steps from lowest to highest (also
   *   when the readings are all alike, so there is nothing to spread)
   */
  scaleFor(id, values) {
    const sorted = Float64Array.from(
      Array.prototype.filter.call(values, Number.isFinite),
    ).sort();
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    if (!(max > min)) return null;
    const built = SPREADS[id].build(sorted);
    if (!built) return null;
    const { ratio, low = min, high = max } = built;
    return {
      ratio,
      low,
      mid: middleReading(ratio, low, high),
      high,
      cutLow: low > min,
      cutHigh: high < max,
    };
  },

  /**
   * A reading's place on the colours, 0 to 1, as a function of the reading: the
   * scale's own, or equal steps from `min` to `max` when there is none.
   *
   * @param {ColorScale|null|undefined} scale
   * @param {number} min
   * @param {number} max
   * @returns {(v: number) => number}
   */
  ratioOf(scale, min, max) {
    if (scale) return scale.ratio;
    const range = max - min;
    return range > 1e-9 ? (v) => (v - min) / range : () => 0.5;
  },
};
