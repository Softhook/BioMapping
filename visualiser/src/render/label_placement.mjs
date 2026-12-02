/**
 * GSR Label Manager — cartographic label placement and HTML icon building,
 * kept apart from the Leaflet rendering that uses it.
 */

import { GSRNotices } from '../core/notices.mjs';
import { StatsMath } from '../signal/stats_math.mjs';

/**
 * @typedef {{box: {left: number, top: number, right: number, bottom: number},
 *   dir: string}} LabelSpot  A label's chosen box and its direction from the dot.
 */

/**
 * Uniform 1-D spatial index for equal-height axis-aligned boxes.
 *
 * Every box handed in is exactly `bandHeight` tall, so filing it under the
 * single key `floor(box.top / bandHeight)` is enough for overlap queries: two
 * boxes of that height that overlap vertically have their tops within
 * `bandHeight` of each other, so their keys differ by at most one. A query
 * therefore scans keys k-1..k+1 and sees every stored box that could overlap,
 * each exactly once (every box lives in exactly one band). No multi-band
 * membership, no de-duplication.
 *
 * add / remove are O(1); a query is O(boxes in the three scanned bands), which
 * for non-degenerate label layouts is a small constant.
 */
class YBandIndex {
  constructor(bandHeight, overlapFn) {
    this._h = bandHeight;
    this._overlap = overlapFn;
    this._bands = new Map(); // key:int → Set<box>
  }

  _key(box) {
    return Math.floor(box.top / this._h);
  }

  add(box) {
    const k = this._key(box);
    let band = this._bands.get(k);
    if (!band) {
      band = new Set();
      this._bands.set(k, band);
    }
    band.add(box);
  }

  remove(box) {
    const band = this._bands.get(this._key(box));
    if (band) band.delete(box);
  }

  clear() {
    this._bands.clear();
  }

  /** Count stored boxes that overlap `box`, ignoring the identical `skipBox`. */
  countOverlaps(box, skipBox) {
    const k = this._key(box);
    let n = 0;
    for (let dk = -1; dk <= 1; dk++) {
      const band = this._bands.get(k + dk);
      if (!band) continue;
      for (const other of band) {
        if (other !== skipBox && this._overlap(box, other)) n++;
      }
    }
    return n;
  }

  /** True as soon as any stored box overlaps `box`. */
  hasOverlap(box) {
    const k = this._key(box);
    for (let dk = -1; dk <= 1; dk++) {
      const band = this._bands.get(k + dk);
      if (!band) continue;
      for (const other of band) {
        if (this._overlap(box, other)) return true;
      }
    }
    return false;
  }
}

export const GSRLabelManager = {
  /**
   * Estimate pixel width of label text at font-size 10px (Inter proportionals).
   */
  textWidth(t) {
    let w = 0;
    for (const ch of t) {
      if (ch >= 'A' && ch <= 'Z') w += 7.5;
      else if (ch >= 'a' && ch <= 'z') w += 5.5;
      else if (ch >= '0' && ch <= '9') w += 5.5;
      else if (ch === ' ' || ch === '.' || ch === ',') w += 3;
      else if (ch === 'i' || ch === 'l' || ch === 'I') w += 4;
      else if (ch === 'm' || ch === 'w' || ch === 'W' || ch === 'M') w += 8.5;
      else w += 5;
    }
    return Math.ceil(Math.min(w + 8, 160)); // 8px padding, sane cap
  },

  /**
   * Compute 360° label positions using simulated annealing — the standard
   * cartographic approach for point-feature label placement. Its random
   * choices come from a fixed sequence, so the same labels at the same dots
   * always get the same layout: labels stay put when the map redraws.
   *
   * @param {Array} peaksWithCoords — array of { idx, px, py, text }
   * @returns {Map<number, LabelSpot>} map from peakIndex to positioned candidate
   */
  computeLabelPositions(peaksWithCoords) {
    if (peaksWithCoords.length === 0) return new Map();

    const H = 18; // label box height (px)
    const BASE = 3,
      STEP = 4,
      TIERS = 3; // gaps: 3, 7, 11 px
    const OVERLAP_PENALTY = 100;
    const DIST_FACTOR = 1.0;

    const overlap = (a, b) =>
      a.left < b.right &&
      a.right > b.left &&
      a.top < b.bottom &&
      a.bottom > b.top;

    // ── Build candidate sets (per-label width) ────────────────────────────
    const items = peaksWithCoords.map((p) => {
      const W = p.text ? GSRLabelManager.textWidth(p.text) : 120;
      p.tw = W; // cache for later use
      const halfW = W / 2;
      /** @type {Array<[string, (px: number, py: number, g: number) => number, (px: number, py: number, g: number) => number]>} */
      const gens = [
        ['S', (px, _py, _g) => px - halfW, (_px, py, g) => py + g],
        ['N', (px, _py, _g) => px - halfW, (_px, py, g) => py - H - g],
        ['E', (px, _py, g) => px + g, (_px, py, _g) => py - H / 2],
        ['W', (px, _py, g) => px - W - g, (_px, py, _g) => py - H / 2],
        ['SE', (px, _py, g) => px + g, (_px, py, g) => py + g],
        ['SW', (px, _py, g) => px - W - g, (_px, py, g) => py + g],
        ['NE', (px, _py, g) => px + g, (_px, py, g) => py - H - g],
        ['NW', (px, _py, g) => px - W - g, (_px, py, g) => py - H - g],
      ];

      const candidates = [];
      for (let tier = 0; tier < TIERS; tier++) {
        const gap = BASE + tier * STEP;
        for (const [dir, lf, tf] of gens) {
          const left = lf(p.px, p.py, gap);
          const top = tf(p.px, p.py, gap);
          const box = { left, top, right: left + W, bottom: top + H };
          const dist = Math.hypot(left + halfW - p.px, top + H / 2 - p.py);
          candidates.push({ dir, box, dist });
        }
      }
      candidates.sort((a, b) => a.dist - b.dist);
      return { idx: p.idx, px: p.px, py: p.py, candidates };
    });

    // Index the placed label boxes by vertical band so overlap tests scan only
    // a few nearby boxes, not all of them. Every candidate box is exactly H
    // tall, which is what lets YBandIndex file each box under a single key and
    // still answer overlap queries exactly (see its doc comment).
    const yIndex = new YBandIndex(H, overlap);

    // ── Initialise via fast greedy pass ───────────────────────────────────
    const state = []; // [{ item, candIdx, cand }]
    const unplaced = new Set(items.map((_, i) => i));

    while (unplaced.size > 0) {
      let bestI = -1,
        bestC = null,
        bestD = Infinity;
      for (const i of unplaced) {
        for (const c of items[i].candidates) {
          if (!yIndex.hasOverlap(c.box)) {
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
    // Any remaining items get their first candidate (will be penalised)
    for (const i of unplaced) {
      state.push({ item: items[i], candIdx: 0, cand: items[i].candidates[0] });
      yIndex.add(items[i].candidates[0].box);
    }

    // ── Simulated annealing ───────────────────────────────────────────────
    // The live placement is state[si].cand plus its matching box in yIndex.
    const N = state.length;

    const ITERS = Math.max(300, N * 30);
    let T = 50;
    const rand = StatsMath.seededRandom(1);

    for (let k = 0; k < ITERS; k++) {
      const si = Math.floor(rand() * N);
      const st = state[si];
      const oldBox = st.cand.box;

      // Overlap counts come from the band index — a few nearby boxes, not all N.
      // oldBox is in the index, so skip it; cand.box is not yet in, so nothing
      // to skip there beyond oldBox (this label's current entry).
      const oldScore =
        st.cand.dist * DIST_FACTOR +
        yIndex.countOverlaps(oldBox, oldBox) * OVERLAP_PENALTY;

      // Pick a random different candidate
      const newIdx =
        (st.candIdx +
          1 +
          Math.floor(rand() * (st.item.candidates.length - 1))) %
        st.item.candidates.length;
      const cand = st.item.candidates[newIdx];

      const newScore =
        cand.dist * DIST_FACTOR +
        yIndex.countOverlaps(cand.box, oldBox) * OVERLAP_PENALTY;

      const delta = newScore - oldScore;

      if (delta < 0 || rand() < Math.exp(-delta / T)) {
        // Accept — swap this label's box in the index
        yIndex.remove(oldBox);
        yIndex.add(cand.box);
        st.candIdx = newIdx;
        st.cand = cand;
      }

      T *= 0.995;
      if (T < 0.01) T = 50; // reheat if stuck
    }

    // ── Build result: greedy-pack by distance to keep the most labels ─────
    // Reuse the index, rebuilt from the kept boxes only, as the running
    // "already placed" set for the overlap filter.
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

  /**
   * Build a Leaflet divIcon that renders both the peak dot and its label,
   * positioned via 360° collision avoidance.
   * @param {number} px - Dot center X (pixel)
   * @param {number} py - Dot center Y (pixel)
   * @param {string} labelText - Label text
   * @param {LabelSpot} dirResult - Direction result with bounding box
   * @param {object} [opts] - Optional styling overrides
   * @param {number} [opts.dotSize=24] - Icon-box sizing/positioning reference (not the visible dot diameter — see dotPx)
   * @param {string} [opts.wrapperClass='stress-peak-icon-wrapper'] - Container CSS class
   * @param {string} [opts.dotClass='peak-dot'] - Dot CSS class
   * @param {string} [opts.dotExtraStyle=''] - Extra inline styles for the dot
   * @param {boolean} [opts.showGlow=true] - Whether to show the animated glow ring
   * @param {number} [opts.dotPx=10] - Actual rendered dot diameter in pixels
   * @param {string} [opts.labelFontSize='10px'] - Label font size
   * @param {string} [opts.labelFontWeight='600'] - Label font weight
   * @param {string} [opts.labelExtraStyle=''] - Extra inline styles for the label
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
    const W = box.right - box.left;
    const DS = dotSize;

    const dotL = px - DS / 2,
      dotR = px + DS / 2;
    const dotT = py - DS / 2,
      dotB = py + DS / 2;
    const cLeft = Math.min(dotL, box.left);
    const cRight = Math.max(dotR, box.right);
    const cTop = Math.min(dotT, box.top);
    const cBottom = Math.max(dotB, box.bottom);
    const cW = cRight - cLeft;
    const cH = cBottom - cTop;
    const dotCx = px - cLeft,
      dotCy = py - cTop;
    const labelL = box.left - cLeft,
      labelT = box.top - cTop;

    const escapedLabel = GSRNotices.escapeHtml(labelText);

    const html = [
      '<div class="',
      wrapperClass,
      '" style="position:relative;width:',
      cW,
      'px;height:',
      cH,
      'px;">',
      showGlow
        ? '<div class="peak-glow-ring" style="position:absolute;top:' +
          (dotCy - 12) +
          'px;left:' +
          (dotCx - 12) +
          'px;"></div>'
        : '',
      '<div class="',
      dotClass,
      '" style="position:absolute;top:',
      dotCy - dotPx / 2,
      'px;left:',
      dotCx - dotPx / 2,
      'px;width:',
      dotPx,
      'px;height:',
      dotPx,
      'px;',
      dotExtraStyle,
      '"></div>',
      '<div class="peak-map-label" style="position:absolute;top:',
      labelT,
      'px;left:',
      labelL,
      'px;width:',
      W,
      'px;text-align:center;font-size:',
      labelFontSize,
      ';font-weight:',
      labelFontWeight,
      ';',
      labelExtraStyle,
      '">',
      escapedLabel,
      '</div>',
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
