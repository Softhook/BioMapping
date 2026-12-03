// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * MovementJolts — finds stretches where movement jolted the GSR reading,
 * so the graph can mark them underneath the signal.
 *
 * The sign is a "snap-back": the reading jumps up and then falls most of
 * the way back within a fraction of a second. Sweat can't do that. Even a
 * sharp real response falls back slowly, over seconds. Movement can: a
 * finger shifting or pressing in a cuff, a cuff bouncing with each
 * footstep, or a tug on the lead. These stretches turn up on walks but not
 * on still recordings.
 *
 * One snap-back on its own is not marked, because a sharp real response
 * can look like one. Only a run of them is: at least MIN_COUNT, each within
 * MAX_GAP_SEC of the one before.
 *
 * Context only: nothing else in the analysis reads these stretches, and
 * they say nothing about whether sweat responses happened at the same time.
 * Pure module — no DOM, no AppState.
 */
export const MovementJolts = {
  RISE_SEC: 0.2, // the jump up happens within this
  FALL_SEC: 0.3, // and comes straight back down within this
  MIN_JUMP_US: 0.04, // each way, at least 40 nS ...
  MIN_JUMP_SHARE: 0.01, // ... and at least 1 % of the reading
  MIN_FALL_BACK: 0.5, // the fall undoes at least this share of the jump
  MIN_COUNT: 5,
  MAX_GAP_SEC: 10,
  PAD_SEC: 0.5, // drawn this far either side of the first and last snap-back

  /**
   * The snap-backs: rows that sit well above the readings just before
   * them, where the reading then falls most of the way back.
   * @param {ArrayLike<number>} vals - GSR in µS
   * @param {number} fs - rows a second
   * @param {Uint8Array|null} [connected] - 0 where the cuffs were off
   * @returns {number[]} row indices
   */
  snapBacks(vals, fs, connected = null) {
    const C = MovementJolts;
    const back = Math.max(1, Math.round(C.RISE_SEC * fs));
    const ahead = Math.max(1, Math.round(C.FALL_SEC * fs));
    const n = vals.length;
    const out = [];
    for (let i = back; i < n - ahead; i++) {
      const v = vals[i];
      if (!Number.isFinite(v) || (connected && !connected[i])) continue;
      let before = Infinity;
      let after = Infinity;
      let ok = true;
      for (let j = i - back; j < i && ok; j++) {
        if (connected && !connected[j]) ok = false;
        else if (vals[j] < before) before = vals[j];
      }
      for (let j = i + 1; j <= i + ahead && ok; j++) {
        if (connected && !connected[j]) ok = false;
        else if (vals[j] < after) after = vals[j];
      }
      if (!ok) continue;
      const thr = Math.max(C.MIN_JUMP_US, C.MIN_JUMP_SHARE * v);
      const up = v - before;
      const down = v - after;
      if (up > thr && down > thr && down >= C.MIN_FALL_BACK * up) {
        out.push(i);
        i += ahead; // the fall belongs to this snap-back, not the next
      }
    }
    return out;
  },

  /**
   * Stretches of repeated snap-backs.
   * @param {ArrayLike<number>} vals - GSR in µS
   * @param {ArrayLike<number>} times - seconds
   * @param {number} fs - rows a second
   * @param {Uint8Array|null} [connected] - 0 where the cuffs were off
   * @returns {{ tStart: number, tEnd: number, count: number }[]}
   */
  find(vals, times, fs, connected = null) {
    const C = MovementJolts;
    const n = vals.length;
    if (n < 2 || !(fs > 0)) return [];
    const snaps = C.snapBacks(vals, fs, connected);
    const spans = [];
    let first = 0;
    for (let k = 1; k <= snaps.length; k++) {
      const endRun =
        k === snaps.length ||
        times[snaps[k]] - times[snaps[k - 1]] > C.MAX_GAP_SEC;
      if (!endRun) continue;
      const count = k - first;
      if (count >= C.MIN_COUNT) {
        spans.push({
          tStart: Math.max(times[0], times[snaps[first]] - C.PAD_SEC),
          tEnd: Math.min(times[n - 1], times[snaps[k - 1]] + C.PAD_SEC),
          count,
        });
      }
      first = k;
    }
    return spans;
  },

  /**
   * The stretch containing time `t`, or null.
   * @param {{ tStart: number, tEnd: number }[]} spans
   * @param {number} t
   */
  spanAt(spans, t) {
    if (!spans) return null;
    for (const s of spans) if (t >= s.tStart && t <= s.tEnd) return s;
    return null;
  },
};
