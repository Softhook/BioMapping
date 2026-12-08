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
  // When motion-sensor data is present:
  // - Hard knock / impact threshold (deviation of |a| from 1 g, in g). Normal
  //   walking on 10 Hz averaged rows stays around 0.2–0.55 g, so 0.8 g catches
  //   sharp knocks, stumbles, or drops without flagging ordinary walking.
  MOTION_KNOCK_G: 0.8,
  // - Window (±s) around a GSR snap-back to check whether the motion sensor
  //   confirms movement, letting even an isolated snap-back be flagged.
  MOTION_CORROBORATE_SEC: 0.5,
  // - Merge nearby/overlapping spans within this gap (s) into one amber bar.
  MERGE_GAP_SEC: 1.0,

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
   * Whether row `i` of a Cardputer motion summary is a device flip/handling
   * event or a hard knock (not ordinary walking). Shared by MovementJolts,
   * the Motion graph view, and its hover tooltip.
   *
   * @param {import('../gps/motion_imu.mjs').MotionSummary|null|undefined} motion
   * @param {number} i
   */
  isMotionJolt(motion, i) {
    return !!(
      motion?.valid[i] === 1 &&
      (!motion.turnValid[i] ||
        Math.abs(motion.amagG[i] - 1) >= MovementJolts.MOTION_KNOCK_G)
    );
  },

  /**
   * Stretches where movement jolted the reading:
   *   1. Runs of repeated GSR snap-backs (MIN_COUNT within MAX_GAP_SEC) —
   *      works on every recording, including Flipper and desk finger-flexing.
   *   2. When motion-sensor data (`motion`) is supplied:
   *      - Isolated GSR snap-backs (outside a MIN_COUNT run) are flagged if the
   *        motion sensor shows the device wasn't still within ±MOTION_CORROBORATE_SEC.
   *      - Direct device flips/handling (`!turnValid`) and hard knocks
   *        (`| |a| - 1 g | >= MOTION_KNOCK_G`) while the cuffs are connected.
   * Overlapping or nearby spans are merged in time order.
   *
   * @param {ArrayLike<number>} vals - GSR in µS
   * @param {ArrayLike<number>} times - seconds
   * @param {number} fs - rows a second
   * @param {Uint8Array|null} [connected] - 0 where the cuffs were off
   * @param {import('../gps/motion_imu.mjs').MotionSummary|null} [motion]
   * @returns {{ tStart: number, tEnd: number, count: number }[]}
   */
  find(vals, times, fs, connected = null, motion = null) {
    const C = MovementJolts;
    const n = vals.length;
    if (n < 2 || !(fs > 0)) return [];
    const snaps = C.snapBacks(vals, fs, connected);
    const spans = [];
    const isolatedSnaps = [];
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
      } else {
        for (let m = first; m < k; m++) isolatedSnaps.push(snaps[m]);
      }
      first = k;
    }

    if (motion && motion.valid?.length === n) {
      const corHalf = Math.max(1, Math.round(C.MOTION_CORROBORATE_SEC * fs));
      // 1. Corroborated isolated GSR snap-backs: even one snap-back counts when
      //    the motion sensor confirms the device was moving at that moment.
      for (const idx of isolatedSnaps) {
        const lo = Math.max(0, idx - corHalf);
        const hi = Math.min(n - 1, idx + corHalf);
        let movingNearby = false;
        for (let j = lo; j <= hi; j++) {
          if (motion.valid[j] && !motion.isStill[j]) {
            movingNearby = true;
            break;
          }
        }
        if (movingNearby) {
          spans.push({
            tStart: Math.max(times[0], times[idx] - C.PAD_SEC),
            tEnd: Math.min(times[n - 1], times[idx] + C.PAD_SEC),
            count: 1,
          });
        }
      }

      // 2. Hard knocks or device flips/handling while cuffs are connected.
      //    Flips (!turnValid) are already padded by ±FLIP_PAD_S in MotionImu,
      //    so only pad runs shorter than 2*PAD_SEC (e.g. single-row knocks).
      let runStart = -1;
      for (let i = 0; i <= n; i++) {
        const isJolt =
          i < n &&
          (!connected || connected[i] === 1) &&
          C.isMotionJolt(motion, i);
        if (isJolt && runStart < 0) {
          runStart = i;
        } else if (!isJolt && runStart >= 0) {
          const t0 = times[runStart];
          const t1 = times[i - 1];
          const pad = t1 - t0 < 2 * C.PAD_SEC ? C.PAD_SEC : 0;
          spans.push({
            tStart: Math.max(times[0], t0 - pad),
            tEnd: Math.min(times[n - 1], t1 + pad),
            count: i - runStart,
          });
          runStart = -1;
        }
      }
    }

    if (spans.length <= 1) return spans;
    spans.sort((a, b) => a.tStart - b.tStart);
    const merged = [spans[0]];
    for (let i = 1; i < spans.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = spans[i];
      if (cur.tStart <= prev.tEnd + C.MERGE_GAP_SEC) {
        if (cur.tEnd > prev.tEnd) prev.tEnd = cur.tEnd;
        prev.count += cur.count;
      } else {
        merged.push(cur);
      }
    }
    return merged;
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
