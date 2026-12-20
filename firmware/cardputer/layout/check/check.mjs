// Checks that the layout editor draws the recording screens exactly as the
// Cardputer does, with any layout.
//
// It builds the Cardputer's real screen code for this computer
// (reference.cpp) twice: with the saved layout (../screens.json), and with
// a test layout where every position and size is different. For each, it
// draws every screen in every sample state, with normal and long texts,
// with the Cardputer's code and with the editor's (../web/), and compares
// them pixel by pixel: they must be the same. It moves one thing by a
// single pixel in the editor's copy, to show the check would notice. Last,
// it opens the editor page in Google Chrome (browser.mjs): with the saved
// layout the page must show exactly the pictures compared here, and
// dragging, nudging, undoing and saving must do what they should.
//
//   node firmware/cardputer/layout/check/check.mjs [--skip-browser]
//
// Writes build/report.html: each case side by side (Cardputer code,
// editor, and the differences in pink). Exits with 1 if anything differs.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeFonts, Screen, W, H } from '../web/gfx.js';
import { SCREENS, configureLayoutRules, factsFor, mergeLayout } from '../web/screens.js';
import { MENUS, MENU_DEFAULTS } from '../web/menus.js';
import { browserCheck } from './browser.mjs';
import { encodePng, readRgb565, rgb565ToRgb, rgb565ToScaledRgb } from './png.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(HERE, 'build');
const OUT = path.join(BUILD, 'out');
const SCALE = 3;
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--skip-browser')) {
  console.error('Usage: node firmware/cardputer/layout/check/check.mjs [--skip-browser]');
  process.exit(2);
}
const skipBrowser = args.includes('--skip-browser');

const LAYOUT_DIR = path.join(HERE, '..');
const SAVED_FILE = path.join(LAYOUT_DIR, 'screens.json');
configureLayoutRules(JSON.parse(fs.readFileSync(path.join(LAYOUT_DIR, 'rules.json'), 'utf8')));

fs.mkdirSync(OUT, { recursive: true });

execFileSync('python3', [
  '-m', 'unittest', 'discover', '-s', HERE, '-p', 'test_make_header.py',
], { stdio: 'inherit' });

// The editor's letters, from the screen library.
const fontsFile = path.join(BUILD, 'fonts.json');
execFileSync('python3', [path.join(HERE, '..', 'editor.py'), '--save-fonts', fontsFile], {
  stdio: 'inherit',
});
const fonts = makeFonts(JSON.parse(fs.readFileSync(fontsFile, 'utf8')));

// The original normal menu drew its selected row and Font 2 text at these
// coordinates. Keep the shared menu layout's defaults visually unchanged.
const menu = new Screen(fonts);
MENUS[0].draw(menu, MENU_DEFAULTS.menu_normal, {
  menu: 'options', index: 0,
  values: ['OFF', 'PED', 'AUTO', '', 'ON', 'NO >', 'ON', '20s', 'ON', '>', 'OFF', 'OFF', 'ON'],
});
const originalRow = new Screen(fonts);
originalRow.fillRect(2, 25, 236, 17, 0x02b3);
originalRow.fillRect(2, 25, 3, 17, 0x07ff);
originalRow.drawString('Large Interface', 10, 26, 'top_left', fonts['0'], 0xffff);
originalRow.drawString('OFF', 234 - originalRow.textWidth('OFF', fonts['0']), 26, 'top_left', fonts['0'], 0x8410);
for (let y = 25; y < 42; y++) {
  for (let x = 0; x < W; x++) {
    if (menu.px[y * W + x] !== originalRow.px[y * W + x]) {
      throw new Error(`Default menu row differs at ${x}, ${y}`);
    }
  }
}

const largeMain = new Screen(fonts);
MENUS[1].draw(largeMain, MENU_DEFAULTS.menu_large, {
  menu: 'main', index: 0,
  values: ['OFF', 'PED', 'AUTO', '', 'ON', 'NO >', 'ON', '20s', 'ON', '>', 'OFF', 'OFF', 'ON'],
});
const normalMain = new Screen(fonts);
MENUS[0].draw(normalMain, MENU_DEFAULTS.menu_normal, {
  menu: 'main', index: 0,
  values: ['OFF', 'PED', 'AUTO', '', 'ON', 'NO >', 'ON', '20s', 'ON', '>', 'OFF', 'OFF', 'ON'],
});
if (largeMain.px[36 * W + 120] !== 0x0000 || largeMain.px[121 * W + 120] !== 0x0000) {
  throw new Error('The Large Interface menu still draws its arrows');
}
if (largeMain.px[14 * W + 201] !== 0xffff) {
  throw new Error('The Large Interface main menu is missing its battery');
}
if (normalMain.px[11 * W + 208] !== 0xffff) {
  throw new Error('The normal main menu is missing its battery');
}

// ── The two layouts ────────────────────────────────────────────────────────

const SIZES = [0, 9, 12, 18, 24];
const NEXT_ALIGN = { left: 'centre', centre: 'right', right: 'left' };

// Every value changed: moved, resized, a size bigger and lined up
// differently.
function movedLayout(layout) {
  const out = structuredClone(layout);
  for (const [sid, els] of Object.entries(out)) {
    for (const [eid, el] of Object.entries(els)) {
      el.x += 3;
      el.y += 2;
      if ('w' in el) {
        el.w -= 4;
        el.h = eid === 'mark' ? el.w : el.h - 3;
        if (eid === 'mark' && !['gps_gsr', 'gsr_only', 'gsr_only_large'].includes(sid)) {
          throw new Error(`Unexpected square shape ${sid}.${eid}`);
        }
      } else {
        el.size = SIZES[(SIZES.indexOf(el.size) + 1) % SIZES.length];
        el.align = NEXT_ALIGN[el.align];
        el.maxw -= 7;
        if ('x_rec' in el) el.x_rec += 5;
      }
    }
  }
  return mergeLayout(out);
}

const saved = mergeLayout(JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8')).screens);
const separated = structuredClone(saved);
separated.gsr_only_large.reading.y = 70;
const markAway = structuredClone(saved);
markAway.gsr_only_large.mark.y = 70;
const VARIANTS = [
  { name: 'saved', title: 'Your saved layout (screens.json)', layout: saved },
  { name: 'moved', title: 'A test layout with every position and size changed', layout: movedLayout(saved) },
  { name: 'separated', title: 'A reading moved away from the recording time and square', layout: separated },
  { name: 'mark_away', title: 'The recording square moved to another row', layout: markAway },
];

// Each layout's header, made by make_header.py as for the firmware, and a
// reference program built with it.
for (const v of VARIANTS) {
  const dir = path.join(BUILD, `layout_${v.name}`);
  fs.mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'screens.json');
  fs.writeFileSync(json, JSON.stringify({ screens: v.layout }, null, 1));
  execFileSync(
    'python3',
    [path.join(LAYOUT_DIR, 'make_header.py'), '--layout', json, '--out', path.join(dir, 'screen_layout_values.h')],
    { stdio: 'inherit' },
  );
  execFileSync(path.join(HERE, 'build_reference.sh'), [v.name, dir], { stdio: 'inherit' });
}

// ── The cases ──────────────────────────────────────────────────────────────

const cases = [];
for (const screen of SCREENS) {
  for (const state of screen.states) {
    for (const long of [false, true]) {
      const name = `${screen.id}__${state.id}${long ? '__long' : ''}`;
      cases.push({ name, screen, state, long, facts: factsFor(state, long) });
    }
  }
}

const separatedCase = cases.find((c) => c.name === 'gsr_only_large__rec__long');
const separatedRegions = separatedCase.screen.draw(new Screen(fonts), separated.gsr_only_large, separatedCase.facts);
if (separatedRegions.find((r) => r.id === 'reading')?.pt !== 18) {
  throw new Error('A reading on another row was unnecessarily reduced');
}
const markAwayRegions = separatedCase.screen.draw(new Screen(fonts), markAway.gsr_only_large, separatedCase.facts);
if (markAwayRegions.find((r) => r.id === 'reading')?.pt !== 18) {
  throw new Error('Moving the square away did not free space for the reading');
}
const defaultRegions = separatedCase.screen.draw(new Screen(fonts), saved.gsr_only_large, separatedCase.facts);
if (defaultRegions.find((r) => r.id === 'reading')?.pt !== 12) {
  throw new Error('The long reading should shrink to leave room for the square');
}

function caseLine(c) {
  const f = c.facts;
  const b = (v) => (v ? 1 : 0);
  return [
    c.name,
    `mode=${c.screen.mode}`,
    `large=${b(c.screen.large)}`,
    `recording=${b(f.recording)}`,
    `armed=${b(f.armed)}`,
    `gsr=${b(f.gsr)}`,
    `cuffs=${b(f.cuffs)}`,
    `gps_fix=${b(f.gps_fix)}`,
    `hacc=${f.hacc}`,
    `ns=${f.ns}`,
    `ticks=${f.ticks}`,
    `retrying=${b(f.retrying)}`,
    `sd_error=${b(f.sd_error)}`,
    `hold=${f.hold}`,
    `progress=${f.progress}`,
    `zoom=${f.zoom}`,
    `level=${f.level}`,
    `samples=${f.samples.join(',')}`,
  ].join(' ');
}

const casesFile = path.join(BUILD, 'cases.txt');
fs.writeFileSync(casesFile, cases.map(caseLine).join('\n') + '\n');
for (const v of VARIANTS) {
  fs.mkdirSync(path.join(OUT, v.name), { recursive: true });
  execFileSync(path.join(BUILD, `reference_${v.name}`), [casesFile, path.join(OUT, v.name)], { stdio: 'inherit' });
}

// ── Compare ────────────────────────────────────────────────────────────────

function drawEditor(c, layout) {
  const g = new Screen(fonts);
  c.screen.draw(g, layout[c.screen.id], c.facts);
  return g.px;
}

function compare(a, b) {
  let n = 0;
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < W * H; i++) {
    if (a[i] !== b[i]) {
      n++;
      const x = i % W;
      const y = Math.trunc(i / W);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return { n, box: n ? [x0, y0, x1, y1] : null };
}

// Retry indicators are also checked in the dark half of their blink.
const blinkCases = cases.filter((c) =>
  c.screen.mode === 'gsr_only' && c.state.id === 'retry' && !c.long)
  .map((c) => ({ ...c, name: `${c.name}__blink_off`, facts: { ...c.facts, ticks: c.facts.ticks + 5 } }));
const blinkFile = path.join(BUILD, 'blink_cases.txt');
fs.writeFileSync(blinkFile, blinkCases.map(caseLine).join('\n') + '\n');
for (const v of VARIANTS) {
  execFileSync(path.join(BUILD, `reference_${v.name}`), [blinkFile, path.join(OUT, v.name)], { stdio: 'inherit' });
  for (const c of blinkCases) {
    const ref = readRgb565(fs.readFileSync(path.join(OUT, v.name, `${c.name}.rgb565`)), W, H);
    if (compare(ref, drawEditor(c, v.layout)).n) throw new Error(`${v.name}: ${c.name} differs`);
    const regions = c.screen.draw(new Screen(fonts), v.layout[c.screen.id], c.facts);
    if (regions.some((r) => r.id === 'mark')) throw new Error(`${c.name}: square should be off`);
  }
}

// The Cardputer's picture faded, with every differing pixel in pink.
function diffPicture(ref, ed) {
  const out = new Uint16Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (ref[i] !== ed[i]) out[i] = 0xf81f;
    else {
      const [r, g, b] = rgb565ToRgb(ref[i]);
      const k = 0.3;
      out[i] = ((Math.round(r * k) >> 3) << 11) | ((Math.round(g * k) >> 2) << 5) | (Math.round(b * k) >> 3);
    }
  }
  return out;
}

function savePng(file, px) {
  fs.writeFileSync(path.join(OUT, file), encodePng(W * SCALE, H * SCALE, rgb565ToScaledRgb(px, W, H, SCALE)));
}

const readRef = (v, c) => readRgb565(fs.readFileSync(path.join(OUT, v.name, `${c.name}.rgb565`)), W, H);

// For the saved layout, pictures of every case; for the test layout, of
// the ones that differ.
for (const v of VARIANTS) {
  v.results = [];
  for (const c of cases) {
    const ref = readRef(v, c);
    const ed = drawEditor(c, v.layout);
    const { n, box } = compare(ref, ed);
    if (v.name === 'saved' || n) {
      savePng(`${v.name}/${c.name}__cardputer.png`, ref);
      savePng(`${v.name}/${c.name}__editor.png`, ed);
      savePng(`${v.name}/${c.name}__diff.png`, diffPicture(ref, ed));
    }
    v.results.push({ c, n, box, ed });
  }
}
const unexpected = VARIANTS.reduce((k, v) => k + v.results.filter((r) => r.n).length, 0);

// ── Would it notice? ───────────────────────────────────────────────────────
// One pixel down for the Large Interface GPS line: the check must see it.
const nudged = structuredClone(saved);
nudged.gps_gsr_large.gps.y += 1;
const probe = cases.find((c) => c.name === 'gps_gsr_large__rec');
const probeRef = readRef(VARIANTS[0], probe);
const noticed = compare(probeRef, drawEditor(probe, nudged));
savePng('noticed__diff.png', diffPicture(probeRef, drawEditor(probe, nudged)));

// ── In Chrome ──────────────────────────────────────────────────────────────

const inBrowser = skipBrowser ? null : await browserCheck(cases, BUILD, SAVED_FILE);
let browserLine;
let browserBad = 0;
if (skipBrowser) {
  browserLine = 'Chrome checks were explicitly skipped with --skip-browser.';
} else if (!inBrowser) {
  browserLine = "Couldn't check the page in Chrome: Google Chrome or the visualiser's node_modules isn't there.";
  browserBad = 1;
} else {
  const differ = VARIANTS[0].results.filter((r) => compare(inBrowser.pixels[r.c.name], r.ed).n !== 0);
  browserBad = differ.length + inBrowser.problems.length;
  browserLine =
    `In Chrome, with the saved layout, the editor page showed ` +
    `${differ.length ? `different pictures for ${differ.length} cases` : `exactly these pictures for all ${cases.length} cases`}; ` +
    'using it with the mouse and keys: ' +
    (inBrowser.problems.length ? `${inBrowser.problems.length} problems` : 'everything as expected') + '.';
}

// ── Report ─────────────────────────────────────────────────────────────────

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const sameCount = (v) => v.results.filter((r) => r.n === 0).length;
const section = (v, { c, n, box }) => {
  const verdict = n === 0 ? '<b class="same">Same</b>' : `<b class="bad">${n} pixels differ</b>`;
  const where = box ? ` (x ${box[0]}–${box[2]}, y ${box[1]}–${box[3]})` : '';
  const pic = (kind) => `out/${v.name}/${c.name}__${kind}.png`;
  return `<section><h3>${esc(c.screen.group)}: ${esc(c.screen.title)} — ${esc(c.state.label)}${c.long ? ', long texts' : ''}</h3>
<p>${verdict}${where}</p>
<div class="pics"><figure><img src="${pic('cardputer')}"><figcaption>Cardputer code</figcaption></figure>
<figure><img src="${pic('editor')}"><figcaption>Editor</figcaption></figure>
<figure><img src="${pic('diff')}"><figcaption>Differences (pink)</figcaption></figure></div></section>`;
};
const parts = VARIANTS.map((v) => {
  const shown = v.name === 'saved' ? v.results : v.results.filter((r) => r.n);
  return `<h2>${esc(v.title)}: ${sameCount(v)} of ${v.results.length} the same</h2>
${shown.map((r) => section(v, r)).join('\n')}`;
});
const total = VARIANTS.reduce((k, v) => k + v.results.length, 0);
fs.writeFileSync(
  path.join(BUILD, 'report.html'),
  `<!doctype html><meta charset="utf-8"><title>Layout editor check</title>
<style>body{font:15px system-ui;background:#111;color:#ddd;margin:24px}h1{font-size:20px}h2{font-size:18px;margin:36px 0 4px}h3{font-size:15px;margin:28px 0 4px}
.pics{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0}img{image-rendering:pixelated;width:360px;border:1px solid #333}
figcaption{font-size:12px;color:#999}.same{color:#5d5}.bad{color:#f55}</style>
<h1>Layout editor check: ${total - unexpected} of ${total} pictures the same</h1>
<p>Each screen drawn by the Cardputer's real screen code (built for this computer) and by the layout editor, with the same layout.</p>
<p>The check moved the Large Interface GPS line down by one pixel to make sure it would notice: it found ${noticed.n} different pixels.</p>
<img src="out/noticed__diff.png">
<p>${esc(browserLine)}</p>${inBrowser ? inBrowser.problems.map((p) => `<p class="bad">${esc(p)}</p>`).join('') : ''}
${parts.join('\n')}`,
);

// ── Summary ────────────────────────────────────────────────────────────────

console.log('');
for (const v of VARIANTS) {
  console.log(`${v.title}: ${sameCount(v)} of ${v.results.length} pictures are the same.`);
  for (const { c, n, box } of v.results) {
    if (n) console.log(`  DIFFERENT: ${c.name}: ${n} pixels, x ${box[0]}-${box[2]} y ${box[1]}-${box[3]}`);
  }
}
console.log(`Moving one thing by a pixel changed ${noticed.n} pixels: the check ${noticed.n ? 'notices' : 'MISSED IT'}.`);
console.log(browserLine);
if (inBrowser) for (const p of inBrowser.problems) console.log(`  PROBLEM: ${p}`);
console.log(`Pictures: ${path.join(BUILD, 'report.html')}`);
process.exit(unexpected || !noticed.n || browserBad ? 1 : 0);
