/**
 * Pure typographic text measurement, English syllable hyphenation, and
 * balanced multi-line word wrapping for map annotations.
 *
 * No Leaflet and no spatial-index logic here — `label_placement.mjs` consumes
 * `wrapLabelText()` to size candidate boxes before 360° collision placement.
 */

export const LINE_HEIGHT_PX = 14;
export const BOX_PAD_X = 14; // .peak-map-label-block padding (6px×2) + border (1px×2)
export const BOX_PAD_Y = 8; // .peak-map-label-block padding (3px×2) + border (1px×2)
export const DEFAULT_MAX_WIDTH = 176;
export const NARROW_MAX_WIDTH = 128;
export const MAX_LINES = 4;

// Short function words that should not be left stranded at the end of a line.
const NO_BREAK_AFTER = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'or',
  'and',
  'but',
  'as',
  'is',
  'it',
  'my',
  'we',
  'so',
  'no',
]);

// ── Text measurement (real canvas metrics in browser, fallback in Node) ──────

/** @type {CanvasRenderingContext2D|null|undefined} */
let measureCtx;

function getMeasureCtx() {
  if (measureCtx !== undefined) return measureCtx;
  try {
    if (
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function'
    ) {
      const c = document.createElement('canvas');
      const ctx = c.getContext?.('2d') ?? null;
      if (ctx && typeof ctx.measureText === 'function') {
        ctx.font = '600 10px Inter, system-ui, -apple-system, sans-serif';
        if (ctx.measureText('M').width > 0) {
          measureCtx = ctx;
          return measureCtx;
        }
      }
    }
  } catch {
    // Fall back to proportional estimate below.
  }
  measureCtx = null;
  return null;
}

/** Proportional fallback width of `t` at 10px Inter 600 (no padding, no cap). */
export function estimateRawPx(t) {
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
  return w;
}

/** Measure single-line pixel width (uses real browser font metrics when available). */
function measureRawPx(t) {
  if (!t) return 0;
  const ctx = getMeasureCtx();
  if (ctx) return ctx.measureText(t).width + t.length * 0.1;
  return estimateRawPx(t);
}

// ── Lightweight English syllable hyphenation ─────────────────────────────────

const HYPHEN_PREFIXES = [
  'under',
  'inter',
  'trans',
  'super',
  'micro',
  'multi',
  'over',
  'semi',
  'anti',
  'auto',
  'pre',
  'pro',
  'dis',
  'mis',
  'non',
  'sub',
  'out',
  'con',
  'com',
];

const HYPHEN_SUFFIXES = [
  'tions',
  'sions',
  'ments',
  'tion',
  'sion',
  'ment',
  'ness',
  'able',
  'ible',
  'ious',
  'eous',
  'ical',
  'ward',
  'less',
  'full',
  'ing',
  'ful',
  'est',
  'ist',
  'ism',
  'ity',
  'ous',
  'ive',
];

const VOWELS = /[aeiouy]/i;

/**
 * Find typographically valid hyphenation split indices for an English word:
 * word >= 9 letters, minimum 3 letters each side, splitting at prefixes,
 * suffixes, double consonants, or V-CV syllable boundaries.
 *
 * @param {string} word
 * @returns {number[]}
 */
export function findHyphenPoints(word) {
  if (word.length < 9 || /[-/._:@]/.test(word)) return [];
  const lower = word.toLowerCase();
  if (lower.replace(/[^a-z]/g, '').length < 9) return [];

  const MIN_LEFT = 3;
  const MIN_RIGHT = 3;
  const points = new Set();

  for (const pre of HYPHEN_PREFIXES) {
    if (
      lower.startsWith(pre) &&
      pre.length >= MIN_LEFT &&
      word.length - pre.length >= MIN_RIGHT
    ) {
      points.add(pre.length);
      break;
    }
  }

  for (const suf of HYPHEN_SUFFIXES) {
    if (
      lower.endsWith(suf) &&
      word.length - suf.length >= MIN_LEFT &&
      suf.length >= MIN_RIGHT
    ) {
      points.add(word.length - suf.length);
      break;
    }
  }

  for (let i = MIN_LEFT; i <= word.length - MIN_RIGHT; i++) {
    const prev = lower[i - 1];
    const curr = lower[i];
    if (
      prev === curr &&
      prev >= 'a' &&
      prev <= 'z' &&
      !VOWELS.test(prev) &&
      VOWELS.test(lower.slice(0, i)) &&
      VOWELS.test(lower.slice(i))
    ) {
      points.add(i);
    }
  }

  if (points.size === 0) {
    const mid = Math.floor(word.length / 2);
    for (let delta = 0; delta <= 2; delta++) {
      for (const i of [mid - delta, mid + delta]) {
        if (i < MIN_LEFT || i > word.length - MIN_RIGHT) continue;
        const a = lower[i - 1];
        const b = lower[i];
        const c = lower[i + 1];
        if (
          (!VOWELS.test(a) && !VOWELS.test(b)) ||
          (VOWELS.test(a) && !VOWELS.test(b) && VOWELS.test(c))
        ) {
          points.add(i);
        }
      }
      if (points.size > 0) break;
    }
  }

  return [...points].sort((a, b) => a - b);
}

// ── Balanced DP word wrapping ────────────────────────────────────────────────

function splitLongWord(word, maxPx) {
  if (measureRawPx(word) <= maxPx) return [word];
  const parts = [];
  let cur = '';
  for (const ch of word) {
    if (cur && measureRawPx(`${cur}${ch}-`) > maxPx) {
      parts.push(`${cur}-`);
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

function ellipsizeLine(line, maxPx) {
  const ell = '…';
  if (measureRawPx(line + ell) <= maxPx) return line + ell;
  let out = line;
  while (out.length > 1 && measureRawPx(out + ell) > maxPx) {
    out = out.slice(0, -1).trimEnd();
  }
  return `${out}${ell}`;
}

function buildBreakAtoms(words) {
  const atoms = [];
  for (const w of words) {
    const pts = findHyphenPoints(w);
    if (!pts.length) {
      atoms.push({
        text: w,
        width: measureRawPx(w),
        joinNext: false,
        endsHyphen: false,
      });
      continue;
    }
    let prev = 0;
    for (const p of pts) {
      const frag = w.slice(prev, p);
      atoms.push({
        text: frag,
        width: measureRawPx(frag),
        joinNext: true,
        endsHyphen: true,
      });
      prev = p;
    }
    const tail = w.slice(prev);
    atoms.push({
      text: tail,
      width: measureRawPx(tail),
      joinNext: false,
      endsHyphen: false,
    });
  }
  return atoms;
}

function renderAtomRange(atoms, i, j) {
  let out = '';
  for (let k = i; k <= j; k++) {
    out += atoms[k].text;
    if (k < j && !atoms[k].joinNext) out += ' ';
  }
  if (atoms[j].endsHyphen) out += '-';
  return out;
}

function countWordsInRange(atoms, i, j) {
  let count = 1;
  for (let k = i; k < j; k++) {
    if (!atoms[k].joinNext) count++;
  }
  return count;
}

function wrapWordsBalanced(words, innerMax, maxLines) {
  const spaceW = measureRawPx(' ') || 3;
  const hyphenW = measureRawPx('-') || 3.5;
  const allAtoms = buildBreakAtoms(words);

  let greedyLines = 1;
  let curW = 0;
  let fitCount = 0;
  for (let i = 0; i < allAtoms.length; i++) {
    const a = allAtoms[i];
    const addSpace = curW > 0 && !allAtoms[i - 1].joinNext ? spaceW : 0;
    const endHyphen = a.endsHyphen ? hyphenW : 0;
    if (curW === 0) {
      curW = a.width;
      fitCount = i + 1;
    } else if (curW + addSpace + a.width + endHyphen <= innerMax) {
      curW += addSpace + a.width;
      fitCount = i + 1;
    } else if (greedyLines < maxLines) {
      greedyLines++;
      curW = a.width;
      fitCount = i + 1;
    } else {
      break;
    }
  }

  const truncated = fitCount < allAtoms.length;
  if (truncated) {
    while (fitCount > 1 && allAtoms[fitCount - 1].joinNext) fitCount--;
  }

  const atoms = truncated ? allAtoms.slice(0, fitCount) : allAtoms;
  const m = atoms.length;
  let totalW = 0;
  for (let i = 0; i < m; i++) {
    totalW += atoms[i].width + (i > 0 && !atoms[i - 1].joinNext ? spaceW : 0);
  }

  const minLinesNeeded = Math.min(
    maxLines,
    Math.max(1, Math.ceil(totalW / innerMax)),
  );
  const lineCountsToTry = [minLinesNeeded];
  if (minLinesNeeded < maxLines) lineCountsToTry.push(minLinesNeeded + 1);

  const INF = 1e15;
  let bestResult = null;
  let bestScore = INF;
  const totalWords = countWordsInRange(atoms, 0, m - 1);

  for (const targetLines of lineCountsToTry) {
    const idealW = Math.min(innerMax, (totalW / targetLines) * 1.04);
    const dp = Array.from({ length: targetLines + 1 }, () =>
      Array.from({ length: m + 1 }, () => [INF, INF]),
    );
    const nextBreak = Array.from({ length: targetLines + 1 }, () =>
      Array.from({ length: m + 1 }, () => [m, m]),
    );
    dp[0][m][0] = 0;
    dp[0][m][1] = 0;

    for (let linesLeft = 1; linesLeft <= targetLines; linesLeft++) {
      for (let i = m - 1; i >= 0; i--) {
        let lineW = 0;
        for (let j = i; j < m; j++) {
          const addSpace = j > i && !atoms[j - 1].joinNext ? spaceW : 0;
          lineW += addSpace + atoms[j].width;
          const isHyphen = atoms[j].endsHyphen && j < m - 1;
          const effW = lineW + (isHyphen ? hyphenW : 0);
          if (j > i && effW > innerMax) break;

          const isLast = j === m - 1;
          const wordCount = countWordsInRange(atoms, i, j);
          const diff = idealW - effW;
          let cost = diff * diff;

          if (
            wordCount === 1 &&
            totalWords >= 2 &&
            effW < innerMax * 0.78 &&
            !isHyphen
          ) {
            cost += innerMax * innerMax * (isLast ? 4.5 : 3.0);
          }

          if (!isLast && !isHyphen) {
            const endWord = atoms[j].text.toLowerCase().replace(/[^a-z]/g, '');
            if (NO_BREAK_AFTER.has(endWord)) {
              cost += innerMax * innerMax * 0.6;
            }
          }

          const hyphenBasePenalty = isHyphen ? innerMax * innerMax * 0.14 : 0;

          if (isLast && effW < idealW * 0.48) {
            cost += (idealW - effW) * (idealW - effW) * 1.4;
          }

          const nextH = isHyphen ? 1 : 0;
          const tail = dp[linesLeft - 1][j + 1][nextH];
          if (tail >= INF) continue;

          for (let prevH = 0; prevH <= 1; prevH++) {
            const consecPenalty =
              prevH === 1 && isHyphen ? innerMax * innerMax * 0.8 : 0;
            const total = cost + hyphenBasePenalty + consecPenalty + tail;
            if (total < dp[linesLeft][i][prevH]) {
              dp[linesLeft][i][prevH] = total;
              nextBreak[linesLeft][i][prevH] = j + 1;
            }
          }
        }
      }
    }

    const score = dp[targetLines][0][0] + (targetLines - minLinesNeeded) * 900;
    if (score < bestScore && dp[targetLines][0][0] < INF) {
      bestScore = score;
      const lines = [];
      let idx = 0;
      let rem = targetLines;
      let prevH = 0;
      while (idx < m && rem > 0) {
        const end = nextBreak[rem][idx][prevH];
        const safeEnd = end > idx ? end : idx + 1;
        lines.push(renderAtomRange(atoms, idx, safeEnd - 1));
        prevH = atoms[safeEnd - 1].endsHyphen && safeEnd < m ? 1 : 0;
        idx = safeEnd;
        rem--;
      }
      bestResult = lines;
    }
  }

  const lines = bestResult ?? [renderAtomRange(atoms, 0, m - 1)];
  if (truncated && lines.length > 0) {
    lines[lines.length - 1] = ellipsizeLine(lines[lines.length - 1], innerMax);
  }
  return { lines, truncated };
}

/**
 * Wrap `text` into a balanced multi-line editorial block, following
 * typographic rules (no single-word widows/orphans, no stranded connectors,
 * syllable hyphenation for long words), cropping cleanly with `…` only when
 * the text exceeds `maxLines`.
 *
 * @param {string} text
 * @param {{maxWidth?: number, maxLines?: number}} [opts]
 * @returns {{lines: string[], width: number, height: number, truncated: boolean}}
 */
export function wrapLabelText(text, opts = {}) {
  const maxWidth = opts.maxWidth ?? DEFAULT_MAX_WIDTH;
  const maxLines = opts.maxLines ?? MAX_LINES;
  const cleaned = String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) {
    return {
      lines: [],
      width: BOX_PAD_X,
      height: LINE_HEIGHT_PX + BOX_PAD_Y,
      truncated: false,
    };
  }

  const innerMax = Math.max(52, maxWidth - BOX_PAD_X);
  const rawW = measureRawPx(cleaned);
  if (rawW <= innerMax) {
    return {
      lines: [cleaned],
      width: Math.ceil(rawW + BOX_PAD_X),
      height: LINE_HEIGHT_PX + BOX_PAD_Y,
      truncated: false,
    };
  }

  const words = [];
  for (const w of cleaned.split(' ')) {
    words.push(...splitLongWord(w, innerMax));
  }

  const { lines, truncated } = wrapWordsBalanced(words, innerMax, maxLines);
  let maxLineW = 0;
  for (const line of lines) {
    const lw = measureRawPx(line);
    if (lw > maxLineW) maxLineW = lw;
  }
  return {
    lines,
    width: Math.ceil(Math.min(maxLineW + BOX_PAD_X, maxWidth)),
    height: Math.max(1, lines.length) * LINE_HEIGHT_PX + BOX_PAD_Y,
    truncated,
  };
}
