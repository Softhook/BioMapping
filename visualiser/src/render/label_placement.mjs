/**
 * GSR Label Manager — cartographic label placement and HTML icon building,
 * kept apart from the Leaflet rendering that uses it.
 *
 * Text measurement, syllable hyphenation, and balanced multi-line wrapping live
 * in `label_typeset.mjs`. This module handles 360° collision avoidance and
 * Leaflet `divIcon` construction.
 */

import { GSRNotices } from '../core/notices.mjs';
import { StatsMath } from '../signal/stats_math.mjs';
import {
  candidateShapes,
  estimateRawPx,
  findHyphenPoints,
  MAX_LINES,
  wrapLabelText,
} from './label_typeset.mjs';

/**
 * @typedef {{left: number, top: number, right: number, bottom: number}} Box
 * @typedef {{box: Box, dir: string, dist?: number, gap?: number,
 *   lines?: string[], truncated?: boolean}} LabelSpot
 *   A label's chosen box, direction from the dot, and wrapped lines.
 */

const LABEL_SPACING_PX = 6; // minimum air between two placed text blocks
const OBSTACLE_AIR_PX = 2; // and around a pin or star, whose boxes have some too
const GAPS = [6, 12, 20, 30, 44]; // from a dot to its label
const BAND_H = 22;
// For labels keeping their spots (keepLabelPositions). How near two may come
// before one has to go:
const TOUCH_PX = 4;
// The air in a pin's box, which a label already placed may use up (shared with
// `collectLabelObstacles` in map/manager/peaks.mjs):
export const MEDIA_PIN_OBSTACLE_PAD_PX = 8;
const PIN_AIR_PX = MEDIA_PIN_OBSTACLE_PAD_PX;
// How many obstacle boxes a label may lie on, when nothing better is free, in a
// new spot and before its text goes. (A pin is one box, and several small ones
// along its line.) Far apart, or text would come and go with every small zoom.
const MOST_ON_NEW = 1;
const MOST_ON_OLD = 5;
// How much better (`dist`) a spot must be for a label to leave a good one.
const WORTH_MOVING_PX = 40;

/** `box` moved by (dx, dy), and grown by `air` on every side. */
const shifted = (box, dx, dy, air = 0) => ({
  left: box.left + dx - air,
  top: box.top + dy - air,
  right: box.right + dx + air,
  bottom: box.bottom + dy + air,
});

const boxesMeet = (a, b) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Uniform 1-D spatial index for variable-height axis-aligned boxes.
 */
class YBandIndex {
  constructor(bandHeight, overlapFn) {
    this._h = bandHeight;
    this._overlap = overlapFn;
    this._bands = new Map(); // key:int → Set<box>
  }

  _range(box) {
    return [Math.floor(box.top / this._h), Math.floor(box.bottom / this._h)];
  }

  add(box) {
    const [k0, k1] = this._range(box);
    for (let k = k0; k <= k1; k++) {
      let band = this._bands.get(k);
      if (!band) {
        band = new Set();
        this._bands.set(k, band);
      }
      band.add(box);
    }
  }

  remove(box) {
    const [k0, k1] = this._range(box);
    for (let k = k0; k <= k1; k++) {
      const band = this._bands.get(k);
      if (band) band.delete(box);
    }
  }

  clear() {
    this._bands.clear();
  }

  /** Count stored boxes that overlap `box`, ignoring the identical `skipBox`. */
  countOverlaps(box, skipBox = null) {
    const [k0, k1] = this._range(box);
    let n = 0;
    const seen = k1 > k0 ? new Set() : null;
    for (let k = k0; k <= k1; k++) {
      const band = this._bands.get(k);
      if (!band) continue;
      for (const other of band) {
        if (other === skipBox) continue;
        if (seen) {
          if (seen.has(other)) continue;
          seen.add(other);
        }
        if (this._overlap(box, other)) n++;
      }
    }
    return n;
  }

  /** True as soon as any stored box overlaps `box`. */
  hasOverlap(box) {
    const [k0, k1] = this._range(box);
    for (let k = k0; k <= k1; k++) {
      const band = this._bands.get(k);
      if (!band) continue;
      for (const other of band) {
        if (this._overlap(box, other)) return true;
      }
    }
    return false;
  }
}

/**
 * Every spot a label may take around its dot, nearest first: 8 directions at 5
 * gaps, for each shape its text can be wrapped in.
 * @param {{px: number, py: number, text?: string}} p
 * @returns {LabelSpot[]}
 */
function labelCandidates(p) {
  /** @type {Array<{lines: string[], width: number, height: number, truncated: boolean, penalty: number}>} */
  const shapes = p.text
    ? candidateShapes(p.text, { maxLines: MAX_LINES })
    : [{ lines: [], width: 120, height: 18, truncated: false, penalty: 0 }];

  const candidates = [];
  for (const shape of shapes) {
    const W = shape.width;
    const H = shape.height;
    const halfW = W / 2;
    const halfH = H / 2;
    /** @type {Array<[string, (px: number, py: number, g: number) => number, (px: number, py: number, g: number) => number]>} */
    const gens = [
      ['S', (px, _py, _g) => px - halfW, (_px, py, g) => py + g],
      ['N', (px, _py, _g) => px - halfW, (_px, py, g) => py - H - g],
      ['E', (px, _py, g) => px + g, (_px, py, _g) => py - halfH],
      ['W', (px, _py, g) => px - W - g, (_px, py, _g) => py - halfH],
      ['SE', (px, _py, g) => px + g, (_px, py, g) => py + g],
      ['SW', (px, _py, g) => px - W - g, (_px, py, g) => py + g],
      ['NE', (px, _py, g) => px + g, (_px, py, g) => py - H - g],
      ['NW', (px, _py, g) => px - W - g, (_px, py, g) => py - H - g],
    ];
    for (const gap of GAPS) {
      for (const [dir, lf, tf] of gens) {
        const left = lf(p.px, p.py, gap);
        const top = tf(p.px, p.py, gap);
        const box = { left, top, right: left + W, bottom: top + H };
        const nearX = Math.max(left, Math.min(p.px, left + W));
        const nearY = Math.max(top, Math.min(p.py, top + H));
        const edgeDist = Math.hypot(nearX - p.px, nearY - p.py);
        const centerDist = Math.hypot(left + halfW - p.px, top + halfH - p.py);
        const dist = edgeDist + centerDist * 0.25 + shape.penalty;
        candidates.push({
          dir,
          box,
          dist,
          gap,
          lines: shape.lines,
          truncated: shape.truncated,
        });
      }
    }
  }
  return candidates.sort((a, b) => a.dist - b.dist);
}

/** Text alignment for a label placed in direction `dir`. */
function alignmentFor(dir, lineCount) {
  if (dir === 'E' || dir === 'NE' || dir === 'SE') return 'left';
  if (dir === 'W' || dir === 'NW' || dir === 'SW') return 'right';
  return lineCount >= 3 ? 'left' : 'center';
}

export const GSRLabelManager = {
  /** Estimate pixel width of single-line label text at font-size 10px (Inter). */
  textWidth(t) {
    return Math.ceil(Math.min(estimateRawPx(t) + 8, 160));
  },

  findHyphenPoints,
  wrapLabelText,

  /**
   * Compute 360° label positions using greedy initialisation + simulated
   * annealing (skipped automatically when greedy seats every label cleanly).
   *
   * Fixed obstacles (media pins, hotspot stars) steer labels into clear
   * slots during placement without ever deleting a label when no obstacle-free
   * slot exists.
   *
   * @param {Array} peaksWithCoords - array of { idx, px, py, text }
   * @param {{obstacles?: Box[]}} [opts] - fixed obstacle rects (media pins, stars)
   * @returns {Map<any, LabelSpot>} map from peak key/index to positioned candidate
   */
  computeLabelPositions(peaksWithCoords, opts = {}) {
    if (peaksWithCoords.length === 0) return new Map();

    const OVERLAP_PENALTY = 120;
    const OBSTACLE_PENALTY = 180;
    const DIST_FACTOR = 1.0;

    const labelsOverlap = (a, b) =>
      a.left - LABEL_SPACING_PX < b.right &&
      a.right + LABEL_SPACING_PX > b.left &&
      a.top - LABEL_SPACING_PX < b.bottom &&
      a.bottom + LABEL_SPACING_PX > b.top;

    const hitsObstacle = (a, b) =>
      a.left - OBSTACLE_AIR_PX < b.right &&
      a.right + OBSTACLE_AIR_PX > b.left &&
      a.top - OBSTACLE_AIR_PX < b.bottom &&
      a.bottom + OBSTACLE_AIR_PX > b.top;

    const items = peaksWithCoords.map((p) => ({
      idx: p.idx,
      candidates: labelCandidates(p),
    }));

    const yIndex = new YBandIndex(BAND_H, labelsOverlap);
    const obstacleIndex = new YBandIndex(BAND_H, hitsObstacle);
    for (const ob of opts.obstacles || []) {
      if (
        ob &&
        Number.isFinite(ob.left) &&
        Number.isFinite(ob.top) &&
        Number.isFinite(ob.right) &&
        Number.isFinite(ob.bottom)
      ) {
        obstacleIndex.add(ob);
      }
    }
    const hasObstacles = (opts.obstacles?.length ?? 0) > 0;
    const isClear = (box) =>
      !yIndex.hasOverlap(box) &&
      (!hasObstacles || !obstacleIndex.hasOverlap(box));
    // How poor a spot is: far from its dot, on other labels (its own present
    // box, `ownBox`, left out) or on obstacles.
    const costOf = (cand, ownBox) =>
      cand.dist * DIST_FACTOR +
      yIndex.countOverlaps(cand.box, ownBox) * OVERLAP_PENALTY +
      (hasObstacles
        ? obstacleIndex.countOverlaps(cand.box, null) * OBSTACLE_PENALTY
        : 0);

    // ── Greedy initialisation ──────────────────────────────────────────────
    const state = [];
    const unplaced = new Set(items.map((_, i) => i));

    while (unplaced.size > 0) {
      let bestI = -1,
        bestC = null,
        bestD = Infinity;
      for (const i of unplaced) {
        for (const c of items[i].candidates) {
          if (isClear(c.box)) {
            if (c.dist < bestD) {
              bestD = c.dist;
              bestI = i;
              bestC = c;
            }
            break;
          }
        }
      }
      if (bestI < 0) break;
      const idx = items[bestI].candidates.indexOf(bestC);
      state.push({ item: items[bestI], candIdx: idx, cand: bestC });
      yIndex.add(bestC.box);
      unplaced.delete(bestI);
    }

    const greedyAllClean = unplaced.size === 0;
    for (const i of unplaced) {
      const fallback =
        items[i].candidates.find((c) => !yIndex.hasOverlap(c.box)) ??
        items[i].candidates[0];
      const idx = items[i].candidates.indexOf(fallback);
      state.push({ item: items[i], candIdx: idx, cand: fallback });
      yIndex.add(fallback.box);
    }

    // Fast path: when greedy already seated every label at its best clear slot,
    // skip simulated annealing entirely.
    if (greedyAllClean && state.every((st) => st.candIdx === 0)) {
      const results = new Map();
      for (const st of state) results.set(st.item.idx, st.cand);
      return results;
    }

    // ── Simulated annealing ────────────────────────────────────────────────
    const N = state.length;
    const ITERS = Math.max(300, N * 30);
    let T = 50;
    const rand = StatsMath.seededRandom(1);

    for (let k = 0; k < ITERS; k++) {
      const si = Math.floor(rand() * N);
      const st = state[si];
      const oldBox = st.cand.box;

      const newIdx =
        (st.candIdx +
          1 +
          Math.floor(rand() * (st.item.candidates.length - 1))) %
        st.item.candidates.length;
      const cand = st.item.candidates[newIdx];

      const delta = costOf(cand, oldBox) - costOf(st.cand, oldBox);
      if (delta < 0 || rand() < Math.exp(-delta / T)) {
        yIndex.remove(oldBox);
        yIndex.add(cand.box);
        st.candIdx = newIdx;
        st.cand = cand;
      }

      T *= 0.995;
      // Heat it up again on a long run: a crowded map seats more labels so.
      if (T < 0.01) T = 50;
    }

    // ── Settle ─────────────────────────────────────────────────────────────
    // The annealing stops at a random step, so a label can be left on a pin
    // with a free spot beside it. Move each to its best spot among the others.
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const st of state) {
        const ownBox = st.cand.box;
        let best = st.cand;
        let bestCost = costOf(best, ownBox);
        for (const cand of st.item.candidates) {
          if (cand.dist * DIST_FACTOR >= bestCost) break; // nearest come first
          const cost = costOf(cand, ownBox);
          if (cost < bestCost) {
            bestCost = cost;
            best = cand;
          }
        }
        if (best === st.cand) continue;
        yIndex.remove(ownBox);
        yIndex.add(best.box);
        st.cand = best;
        moved = true;
      }
      if (!moved) break;
    }

    // ── Final greedy pack (prevents label-vs-label overlap only) ──────────
    yIndex.clear();
    const results = new Map();
    const ranked = [...state].sort((a, b) => a.cand.dist - b.cand.dist);
    for (const st of ranked) {
      if (!yIndex.hasOverlap(st.cand.box)) {
        yIndex.add(st.cand.box);
        results.set(st.item.idx, st.cand);
      }
    }
    return results;
  },

  /** A label's spot measured from its dot, so that it holds at any zoom. */
  spotFromDot(spot, px, py) {
    return spot ? { ...spot, box: shifted(spot.box, -px, -py) } : null;
  },

  /**
   * Where labels go once the map has moved under them: each stays where it is
   * beside its dot. Only when two come to touch, or one comes to lie on a pin,
   * does one go: to the nearest spot that is free. With none free its text
   * goes, until there is. No label ever makes way for another, so one move
   * never sets off the next.
   *
   * @param {Array<{idx: any, px: number, py: number, text: string}>} peaks
   * @param {Map<any, LabelSpot|null>} before - the spot of each label now,
   *   measured from its dot; none when its text is not shown
   * @param {{obstacles?: Box[], hold?: any}} [opts] - `hold`: the `idx` of a
   *   label that must stay as it is
   * @returns {Map<any, LabelSpot>} likewise measured from the dots. A label
   *   that keeps its spot keeps the same object.
   */
  keepLabelPositions(peaks, before, { obstacles = [], hold } = {}) {
    const labels = new YBandIndex(BAND_H, boxesMeet);
    const pins = new YBandIndex(BAND_H, boxesMeet);
    for (const ob of obstacles) pins.add(ob);

    /** @type {Map<any, LabelSpot>} */
    const spots = new Map();
    const boxes = new Map();
    const put = (p, spot) => {
      const box = shifted(spot.box, p.px, p.py);
      labels.add(box);
      boxes.set(p.idx, box);
      spots.set(p.idx, spot);
    };
    const lift = (p) => {
      labels.remove(boxes.get(p.idx));
      boxes.delete(p.idx);
      spots.delete(p.idx);
    };
    /** The nearest spot (`dist` under `limit`) clear of other labels, on as few pins as can be. */
    const freeSpot = (p, most, limit = Infinity) => {
      let best = null;
      let fewest = most + 1;
      for (const spot of labelCandidates({ ...p, px: 0, py: 0 })) {
        if (fewest === 0 || spot.dist >= limit) break;
        const at = (air) => shifted(spot.box, p.px, p.py, air);
        if (labels.hasOverlap(at(LABEL_SPACING_PX))) continue;
        const on = pins.countOverlaps(at(OBSTACLE_AIR_PX));
        if (on < fewest) {
          fewest = on;
          best = spot;
        }
      }
      return best;
    };

    // Those nearest their dots have the best claim to stay.
    const rank = (p) => (p.idx === hold ? -1 : before.get(p.idx).dist);
    const shown = peaks
      .filter((p) => before.get(p.idx))
      .sort((a, b) => rank(a) - rank(b));
    const homeless = [];
    for (const p of shown) {
      const spot = before.get(p.idx);
      if (labels.hasOverlap(shifted(spot.box, p.px, p.py, TOUCH_PX))) {
        homeless.push(p);
      } else {
        put(p, spot);
      }
    }
    for (const p of peaks) {
      if (!before.get(p.idx) && p.idx !== hold) homeless.push(p);
    }

    for (const p of shown) {
      const spot = spots.get(p.idx);
      if (!spot || p.idx === hold) continue;
      const on = pins.countOverlaps(shifted(spot.box, p.px, p.py, -PIN_AIR_PX));
      if (!on && spot.dist < WORTH_MOVING_PX) continue;
      lift(p);
      const better = on
        ? freeSpot(p, 0)
        : freeSpot(p, 0, spot.dist - WORTH_MOVING_PX);
      if (better) put(p, better);
      else if (on <= MOST_ON_OLD) put(p, spot);
    }
    for (const p of homeless) {
      const spot = freeSpot(p, MOST_ON_NEW);
      if (spot) put(p, spot);
    }
    return spots;
  },

  /**
   * Build a Leaflet divIcon rendering both the peak dot and its wrapped label.
   * @param {number} px
   * @param {number} py
   * @param {string} labelText
   * @param {LabelSpot} dirResult
   * @param {object} [opts]
   * @param {number} [opts.dotSize=24]
   * @param {string} [opts.wrapperClass='stress-peak-icon-wrapper']
   * @param {string} [opts.dotClass='peak-dot']
   * @param {string} [opts.dotExtraStyle='']
   * @param {boolean} [opts.showGlow=true]
   * @param {number} [opts.dotPx=10]
   * @param {string} [opts.labelFontSize='10px']
   * @param {string} [opts.labelFontWeight='600']
   * @param {string} [opts.labelExtraStyle='']
   */
  buildLabelledIcon(px, py, labelText, dirResult, opts = {}) {
    const {
      dotSize = 24,
      wrapperClass = 'stress-peak-icon-wrapper',
      dotClass = 'peak-dot',
      dotExtraStyle = '',
      showGlow = true,
      dotPx = 10,
      labelFontSize = '10px',
      labelFontWeight = '600',
      labelExtraStyle = '',
    } = opts;

    const box = dirResult.box;
    const DS = dotSize;
    const cLeft = Math.min(px - DS / 2, box.left);
    const cRight = Math.max(px + DS / 2, box.right);
    const cTop = Math.min(py - DS / 2, box.top);
    const cBottom = Math.max(py + DS / 2, box.bottom);
    const cW = cRight - cLeft;
    const cH = cBottom - cTop;
    const dotCx = px - cLeft;
    const dotCy = py - cTop;
    const labelL = box.left - cLeft;
    const labelT = box.top - cTop;

    const lines = dirResult.lines?.length ? dirResult.lines : [labelText];
    const align = alignmentFor(dirResult.dir, lines.length);
    const escapedHtml = lines
      .map((line) => GSRNotices.escapeHtml(line))
      .join('<br>');

    let leaderHtml = '';
    if ((dirResult.gap ?? 0) >= 18) {
      const nearX = Math.max(box.left, Math.min(px, box.right)) - cLeft;
      const nearY = Math.max(box.top, Math.min(py, box.bottom)) - cTop;
      const len = Math.hypot(nearX - dotCx, nearY - dotCy);
      if (len > 4) {
        const ang = Math.atan2(nearY - dotCy, nearX - dotCx);
        leaderHtml = `<span class="peak-map-leader" style="left:${dotCx}px;top:${dotCy}px;width:${len.toFixed(1)}px;transform:rotate(${ang.toFixed(4)}rad);"></span>`;
      }
    }

    const labelClass = 'peak-map-label peak-map-label-block';
    const horizPos =
      align === 'right'
        ? `right:${cRight - box.right}px;`
        : `left:${labelL}px;`;

    const html = [
      '<div class="',
      wrapperClass,
      '" style="position:relative;width:',
      cW,
      'px;height:',
      cH,
      'px;">',
      leaderHtml,
      showGlow
        ? `<div class="peak-glow-ring" style="position:absolute;top:${dotCy - 12}px;left:${dotCx - 12}px;"></div>`
        : '',
      `<div class="${dotClass}" style="position:absolute;top:${dotCy - dotPx / 2}px;left:${dotCx - dotPx / 2}px;width:${dotPx}px;height:${dotPx}px;${dotExtraStyle}"></div>`,
      `<div class="${labelClass}" style="position:absolute;top:${labelT}px;${horizPos}text-align:${align};font-size:${labelFontSize};font-weight:${labelFontWeight};${labelExtraStyle}">${escapedHtml}</div>`,
      '</div>',
    ].join('');

    return L.divIcon({
      className: '',
      html,
      iconSize: [cW, cH],
      iconAnchor: [px - cLeft, py - cTop],
    });
  },
};
