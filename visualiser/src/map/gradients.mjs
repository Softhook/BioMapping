/**
 * The colour gradients offered in the Map Display panel.
 *
 * To add one, add an entry to GRADIENTS. The panel, the Single and Collective
 * maps, the 3D view, the colour key and the SVG export all read this list.
 *
 *   label  Its name in the panel.
 *   stops  Two or more [red, green, blue] colours (0-255), evenly spaced from
 *          the lowest reading to the highest.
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
    // The middle is a warm pale grey, to keep it apart from the blue-grey of a
    // stretch with no reading.
    stops: [
      [33, 102, 172],
      [216, 209, 200],
      [200, 20, 40],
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
