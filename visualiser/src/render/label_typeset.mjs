/**
 * Pure typographic text measurement, English syllable hyphenation, and
 * balanced multi-line word wrapping for map annotations.
 *
 * No Leaflet and no spatial-index logic here — `label_placement.mjs` consumes
 * `wrapLabelText()` to size candidate boxes before 360° collision placement.
 */

import { hyphenationPoints } from './hyphenate.mjs';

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
  'i',
  'if',
  'up',
  'be',
  'do',
  'he',
  'me',
  'us',
  'are',
  'was',
  'our',
  'not',
  'with',
]);

const NBSP = '\u00a0';
// A word needs at least this many letters before it may be hyphenated; shorter
// words are cheaper to move whole than to split.
const MIN_HYPHEN_WORD = 7;
// Pieces left either side of a break. Three reads better than TeX's two on a
// block this narrow ("re-" or "-ly" alone look like mistakes).
const HYPHEN_LEFT_MIN = 3;
const HYPHEN_RIGHT_MIN = 3;
// A block reads best around this width : height ratio.
const IDEAL_ASPECT = 3.4;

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
        // The same list as --font-sans in styles.css, so widths match what is drawn.
        ctx.font =
          '600 10px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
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
    else if (ch === ' ' || ch === NBSP || ch === '.' || ch === ',') w += 3;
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

// ── Hyphenation and break points ─────────────────────────────────────────────

/**
 * Soft break points inside one word, as `{pos, quality}` (pos letters stay on
 * the left). Uses Liang's algorithm with the English pattern set, then applies
 * the editorial rules patterns don't know about:
 *  - a word needs MIN_HYPHEN_WORD letters or more;
 *  - ACRONYMS, mixed case (iPhone) and names after the first word stay whole;
 *  - words with digits, accents or symbols stay whole.
 *
 * @param {string} word one word, possibly with punctuation around it
 * @param {{first?: boolean}} [opts] `first`: it starts the label, so its capital is a sentence capital
 * @returns {Array<{pos: number, quality: number}>} positions index into `word`
 */
export function findHyphenPoints(word, opts = {}) {
  const m = /^([^A-Za-z0-9]*)([A-Za-z]+)([^A-Za-z0-9]*)$/.exec(word);
  if (!m) return [];
  const [, lead, core] = m;
  if (core.length < MIN_HYPHEN_WORD) return [];
  if (core === core.toUpperCase()) return [];
  if (/[A-Z]/.test(core.slice(1))) return [];
  if (/^[A-Z]/.test(core) && !opts.first) return [];
  return hyphenationPoints(core, {
    leftMin: HYPHEN_LEFT_MIN,
    rightMin: HYPHEN_RIGHT_MIN,
  }).map((h) => ({ pos: h.pos + lead.length, quality: h.quality }));
}

/**
 * Break a word that is too wide for any line anywhere at all, as a last
 * resort when it has no hyphenation point that helps.
 */
function forceSplit(frag, maxPx) {
  if (measureRawPx(`${frag}-`) <= maxPx) return [frag];
  const parts = [];
  let cur = '';
  for (const ch of frag) {
    if (cur && measureRawPx(`${cur}${ch}-`) > maxPx) {
      parts.push(cur);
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

/**
 * Cut the words into atoms, the smallest pieces a line may start or end at.
 * `brk` says what follows an atom: a 'space' (the word ends), a 'soft' break
 * (a hyphen is added if the line ends here), or a 'hard' break (the word
 * already has a hyphen or slash there, so nothing is added). `pen` rates a
 * break, 0 for a space up to 1 for a poor syllable break.
 */
function buildBreakAtoms(words, innerMax) {
  const hyphenW = measureRawPx('-') || 3.5;
  const atoms = [];
  const push = (text, brk, pen) =>
    atoms.push({
      text,
      width: measureRawPx(text),
      brk,
      pen,
      joinNext: brk !== 'space',
      endsHyphen: brk === 'soft',
    });

  words.forEach((w, wi) => {
    // Break after a hyphen, en dash or slash that is already in the word.
    const chunks = w.match(/[^\-–/]+[-–/]*|[-–/]+/g) ?? [w];
    chunks.forEach((chunk, ci) => {
      const lastChunk = ci === chunks.length - 1;
      const tail = lastChunk ? 'space' : 'hard';
      const letters = chunk.replace(/[-–/]+$/, '');
      // Fragments never get wider than a line: hyphenate them, then if a
      // piece is still too wide, split it by force.
      const pts = findHyphenPoints(letters, { first: wi === 0 && ci === 0 });
      const cuts = [0];
      for (const h of pts) cuts.push(h.pos);
      cuts.push(chunk.length);
      for (let k = 0; k < cuts.length - 1; k++) {
        const frag = chunk.slice(cuts[k], cuts[k + 1]);
        const isEnd = k === cuts.length - 2;
        const quality = isEnd ? 0 : (pts[k]?.quality ?? 1);
        const pieces =
          measureRawPx(frag) + (isEnd ? 0 : hyphenW) > innerMax
            ? forceSplit(frag, innerMax)
            : [frag];
        pieces.forEach((piece, pi) => {
          const pieceEnd = pi === pieces.length - 1;
          if (pieceEnd && isEnd) push(piece, tail, tail === 'hard' ? 0.15 : 0);
          else if (pieceEnd)
            push(piece, 'soft', quality >= 5 ? 0.4 : quality >= 3 ? 0.7 : 1);
          else push(piece, 'soft', 1);
        });
      }
    });
  });
  return atoms;
}

function renderAtomRange(atoms, i, j) {
  let out = '';
  for (let k = i; k <= j; k++) {
    out += atoms[k].text;
    if (k < j && atoms[k].brk === 'space') out += ' ';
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
  const allAtoms = buildBreakAtoms(words, innerMax);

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
          const isHard = atoms[j].brk === 'hard' && j < m - 1;
          const effW = lineW + (isHyphen ? hyphenW : 0);
          if (j > i && effW > innerMax) break;

          const isLast = j === m - 1;
          const wordCount = countWordsInRange(atoms, i, j);
          const diff = idealW - effW;
          let cost = diff * diff;

          // One word alone on a line reads badly, and part of a word worse.
          if (wordCount === 1 && totalWords >= 2 && effW < innerMax * 0.78) {
            cost += innerMax * innerMax * (isLast || isHyphen ? 4.5 : 3.0);
          }

          if (!isLast && !isHyphen && !isHard) {
            const endWord = atoms[j].text.toLowerCase().replace(/[^a-z]/g, '');
            if (NO_BREAK_AFTER.has(endWord)) {
              cost += innerMax * innerMax * 0.6;
            }
          }

          const hyphenBasePenalty =
            innerMax * innerMax * 0.2 * (isHyphen || isHard ? atoms[j].pen : 0);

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
 * Collapse runs of whitespace and bind the words that must not be split by a
 * line break with a no-break space: a number and its unit ("4 m", "12 μS"), a
 * title and the name after it ("Dr Smith", "St. James").
 */
function tidyText(text) {
  return String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      /(\d) (?!(?:and|the|or|of|in|on|at|to|by|for|but|was|are|not|so|is|it|as|a|an)\b)(?=[A-Za-zµμ°%]{1,3}(?![A-Za-z]))/g,
      `$1${NBSP}`,
    )
    .replace(/\b(Mr|Mrs|Ms|Dr|St|Mt|No)(\.?) (?=[A-Z0-9])/g, `$1$2${NBSP}`);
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
  const cleaned = tidyText(text);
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
    words.push(w);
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

/**
 * A few differently shaped blocks for one label, best first, so placement can
 * pick whichever fits the space around the dot. How wide a block is follows
 * how long the text is: text that fits one line stays on one line; longer text
 * is set at the widths that give two, three and four balanced lines, each judged
 * by how close its shape is to a comfortable reading block and how much it
 * crops. `penalty` is how much worse a shape is than the best one (0 = best).
 *
 * @param {string} text
 * @param {{maxLines?: number, maxShapes?: number}} [opts]
 * @returns {Array<{lines: string[], width: number, height: number, truncated: boolean, penalty: number}>}
 */
export function candidateShapes(text, opts = {}) {
  const maxLines = opts.maxLines ?? MAX_LINES;
  const maxShapes = opts.maxShapes ?? 3;
  const cleaned = tidyText(text);
  const innerMax = DEFAULT_MAX_WIDTH - BOX_PAD_X;
  const rawW = measureRawPx(cleaned);

  if (rawW <= innerMax) {
    const one = wrapLabelText(cleaned);
    const shapes = [{ ...one, penalty: 0 }];
    // A medium line can also be folded in two to squeeze into a tight gap.
    if (rawW > 84) {
      const two = wrapLabelText(cleaned, {
        maxWidth: Math.ceil(rawW / 2) + BOX_PAD_X + 10,
      });
      if (two.lines.length === 2 && two.width < one.width - 12) {
        shapes.push({ ...two, penalty: 6 });
      }
    }
    return shapes;
  }

  const minLines = Math.min(maxLines, Math.ceil(rawW / innerMax));
  // A block narrower than its longest word would force that word apart.
  const longestWord = Math.max(
    ...cleaned.split(' ').map((w) => Math.ceil(measureRawPx(w))),
  );
  const seen = new Set();
  const scored = [];
  for (let n = minLines; n <= Math.min(maxLines, minLines + 2); n++) {
    const inner = Math.min(
      innerMax,
      Math.max(60, longestWord, (rawW / n) * 1.08 + 6),
    );
    const shape = wrapLabelText(cleaned, { maxWidth: inner + BOX_PAD_X });
    const key = shape.lines.join('\n');
    if (seen.has(key)) continue;
    seen.add(key);
    const aspect = shape.width / shape.height;
    const score =
      6 * Math.abs(Math.log(aspect / IDEAL_ASPECT)) +
      (shape.lines.length - minLines) * 2 +
      (shape.truncated ? 40 : 0);
    scored.push({ shape, score });
  }
  scored.sort((a, b) => a.score - b.score);
  const best = scored[0].score;
  return scored
    .slice(0, maxShapes)
    .map(({ shape, score }) => ({ ...shape, penalty: score - best }));
}
