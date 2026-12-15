/**
 * Liang's hyphenation algorithm (the one TeX uses), over a table of
 * letter-and-digit patterns. Pure and dependency-free apart from the pattern
 * table, so the same code serves any language by swapping that table.
 */

import { LEFT_MIN, PATTERNS, RIGHT_MIN } from './hyphenation_en.mjs';

/** @typedef {{table: Map<string, number[]>, longest: number}} PatternSet */

/** @type {PatternSet|null} */
let defaultSet = null;

/** @param {string} source space-separated patterns @returns {PatternSet} */
function buildTable(source) {
  const table = new Map();
  let longest = 0;
  for (const pat of source.split(' ')) {
    if (!pat) continue;
    let letters = '';
    const vals = [0];
    for (const ch of pat) {
      if (ch >= '0' && ch <= '9') vals[vals.length - 1] = Number(ch);
      else {
        letters += ch;
        vals.push(0);
      }
    }
    table.set(letters, vals);
    if (letters.length > longest) longest = letters.length;
  }
  return { table, longest };
}

/**
 * Where a lower-case ASCII word may be broken, with how good each break is.
 * `quality` is the winning pattern digit: 1 is acceptable, 3 is good, 5 or
 * more is a clear syllable or prefix boundary.
 *
 * @param {string} word letters only
 * @param {{leftMin?: number, rightMin?: number, patterns?: string}} [opts] `patterns` replaces the English set (for tests)
 * @returns {Array<{pos: number, quality: number}>} `pos` letters stay left of the break
 */
export function hyphenationPoints(word, opts = {}) {
  const leftMin = opts.leftMin ?? LEFT_MIN;
  const rightMin = opts.rightMin ?? RIGHT_MIN;
  if (!defaultSet) defaultSet = buildTable(PATTERNS);
  const { table, longest } = opts.patterns
    ? buildTable(opts.patterns)
    : defaultSet;
  const w = word.toLowerCase();
  if (!/^[a-z]+$/.test(w) || w.length < leftMin + rightMin) return [];

  const padded = `.${w}.`;
  const pts = new Array(padded.length + 1).fill(0);
  for (let s = 0; s < padded.length; s++) {
    const maxLen = Math.min(longest, padded.length - s);
    for (let len = 1; len <= maxLen; len++) {
      const vals = table.get(padded.substr(s, len));
      if (!vals) continue;
      for (let k = 0; k < vals.length; k++) {
        if (vals[k] > pts[s + k]) pts[s + k] = vals[k];
      }
    }
  }

  const out = [];
  for (let pos = leftMin; pos <= w.length - rightMin; pos++) {
    const q = pts[pos + 1];
    if (q % 2 === 1) out.push({ pos, quality: q });
  }
  return out;
}
