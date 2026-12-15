// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * The safety wrapper around every place the rest of the app calls into the
 * photo and voice-note code. Those calls sit inside the graph's draw loop, the
 * map's render and the 3D tours' clock, so an error thrown here would take
 * them down with it. guard() logs the error, tells the person once, and lets
 * the caller carry on as if the walk had no media.
 */
import { GSRNotices } from '../core/notices.mjs';

const told = new Set();

/**
 * @template T
 * @param {string} what - what was being done, in plain words ("drawing on the graph")
 * @param {() => T} fn
 * @param {T} [fallback] - returned if fn throws
 * @returns {T}
 */
export function guard(what, fn, fallback) {
  try {
    return fn();
  } catch (err) {
    console.error(`Photos and voice notes: ${what} failed`, err);
    // Once per kind of fault: some of these run on every frame.
    if (!told.has(what)) {
      told.add(what);
      GSRNotices.warn(
        `Photos and voice notes: ${what} went wrong. The rest of the app is not affected.`,
      );
    }
    return fallback;
  }
}
