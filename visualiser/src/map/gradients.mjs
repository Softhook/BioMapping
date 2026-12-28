/**
 * The colour gradients offered in the Map Display panel.
 *
 * To add one, add an entry to GRADIENTS. The panel, the Single and Collective
 * maps, the 3D view, the colour key and the SVG export all read this list.
 *
 *   label  Its name in the panel.
 *   stops  Two or more [red, green, blue] colours (0-255), evenly spaced from
 *          the lowest reading to the highest.
 *
 * What makes a good one: it gets steadily darker or steadily lighter, or it has
 * two sides that both darken away from a pale middle; red-green colour-blind
 * people can tell its parts apart; its palest colour still shows on the light
 * street map; and no part of it looks like the grey of "no reading" (#9ca3af).
 * tests/map/test_color_spreads.js measures the second and the last.
 */
export const GRADIENTS = {
  greenRed: {
    label: 'Green to red',
    stops: [
      [0, 255, 0],
      [255, 255, 0],
      [255, 0, 0],
    ],
  },
  blueRed: {
    label: 'Blue to red',
    // The middle is a warm pale grey, and the blues before it stay clear blues,
    // to keep both apart from the blue-grey of a stretch with no reading.
    stops: [
      [33, 102, 172],
      [61, 147, 219],
      [147, 200, 243],
      [216, 209, 200],
      [240, 168, 147],
      [223, 94, 85],
      [200, 20, 40],
    ],
  },
  blueYellowRed: {
    label: 'Blue, yellow, red',
    // The warm-and-cool look of green to red, in colours that red-green
    // colour-blind people can tell apart (after ColorBrewer's RdYlBu).
    stops: [
      [36, 80, 159],
      [47, 143, 212],
      [134, 208, 222],
      [243, 210, 80],
      [242, 152, 58],
      [222, 85, 48],
      [171, 15, 46],
    ],
  },
  purpleOrange: {
    label: 'Purple to orange',
    // Two-sided like blue to red (after ColorBrewer's PuOr): the easiest
    // two-sided pair for colour-blind people.
    stops: [
      [85, 40, 143],
      [139, 95, 208],
      [201, 169, 236],
      [222, 211, 203],
      [243, 185, 120],
      [232, 129, 42],
      [176, 74, 0],
    ],
  },
  yellowPurple: {
    label: 'Yellow to purple',
    // Steadily darker, so high readings stand out on the light street map and
    // the order survives black-and-white printing (after CARTO's Sunset).
    stops: [
      [245, 200, 66],
      [242, 142, 83],
      [220, 90, 120],
      [160, 63, 151],
      [84, 48, 140],
    ],
  },
  mintNavy: {
    label: 'Mint to navy',
    // Steadily darker too, all cool: the red peak dots stand out on it (after
    // CARTO's BluYl).
    stops: [
      [159, 219, 143],
      [79, 192, 156],
      [26, 154, 168],
      [27, 105, 153],
      [39, 57, 122],
    ],
  },
  purpleGold: {
    label: 'Purple to gold',
    // Steadily lighter, so high readings stand out on the dark satellite
    // picture in 3D.
    stops: [
      [91, 42, 140],
      [160, 51, 138],
      [220, 74, 104],
      [245, 132, 64],
      [247, 195, 60],
    ],
  },
};

/** The gradient the maps start with. */
export const DEFAULT_GRADIENT = 'greenRed';

export const Gradients = {
  /**
   * The colour at `ratio` (0 = lowest reading, 1 = highest) as [r, g, b].
   *
   * @param {string} id - a GRADIENTS key
   * @param {number} ratio - clamped to 0..1
   * @param {number} [lightness] - 50 leaves the colour as it is; 0 is black and
   *   100 is white (used for the relief on the Collective surface)
   * @returns {[number, number, number]}
   */
  rgb(id, ratio, lightness = 50) {
    const { stops } = GRADIENTS[id];
    const at = (ratio > 0 ? Math.min(ratio, 1) : 0) * (stops.length - 1);
    const i = Math.min(Math.floor(at), stops.length - 2);
    const [a, b] = [stops[i], stops[i + 1]];
    const t = at - i;
    const dark = Math.min(lightness, 50) / 50;
    const white = Math.max(lightness - 50, 0) / 50;
    const channel = (k) => {
      const c = (a[k] + (b[k] - a[k]) * t) * dark;
      return Math.round(c + (255 - c) * white);
    };
    return [channel(0), channel(1), channel(2)];
  },

  /** rgb() as #rrggbb. */
  hex(id, ratio, lightness) {
    return `#${Gradients.rgb(id, ratio, lightness)
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')}`;
  },

  /** The whole gradient, low to high, as a CSS background. */
  css(id) {
    const last = GRADIENTS[id].stops.length - 1;
    const colours = GRADIENTS[id].stops.map((_, i) =>
      Gradients.hex(id, i / last),
    );
    return `linear-gradient(90deg, ${colours.join(', ')})`;
  },
};
