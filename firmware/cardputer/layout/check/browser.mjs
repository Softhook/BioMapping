// The browser half of the check (check.mjs): opens the real editor page in
// Google Chrome, through editor.py, and
//   1. with a copy of the saved layout, reads back the pixels the page
//      shows for every case, which must be exactly what check.mjs compared
//      with the Cardputer's code, and
//   2. starting again from the original layout, drags, nudges, resizes,
//      undoes and saves with the mouse and keys, as a person would, and
//      checks what ends up in the saved file.
// It works on a scratch file in build/, never on the real screens.json.
// Uses puppeteer-core from the visualiser's node_modules.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..', '..', '..');
const CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);

function loadPuppeteer() {
  try {
    return createRequire(path.join(REPO, 'visualiser', 'package.json'))('puppeteer-core');
  } catch {
    return null;
  }
}

// Starts editor.py on a free port with a scratch layout file.
function startEditor(layoutFile) {
  return new Promise((resolve, reject) => {
    const proc = spawn('python3', [
      path.join(HERE, '..', 'editor.py'), '--no-browser', '--port', '0', '--layout', layoutFile,
    ]);
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/(http:\/\/127\.0\.0\.1:\d+\/)/);
      if (m) resolve({ url: m[1], stop: () => proc.kill() });
    });
    proc.stderr.on('data', (d) => process.stderr.write(d));
    proc.on('exit', (code) => reject(new Error(`editor.py stopped (${code})`)));
  });
}

// Returns null if Chrome or puppeteer isn't there (the check then says so),
// else { pixels: name -> Uint16Array, problems: [...] }.
export async function browserCheck(cases, buildDir, layoutFile) {
  const puppeteer = loadPuppeteer();
  const chrome = CHROME_PATHS.find((p) => fs.existsSync(p));
  if (!puppeteer || !chrome) return null;

  const scratch = path.join(buildDir, 'scratch_screens.json');
  fs.copyFileSync(layoutFile, scratch);
  const editor = await startEditor(scratch);
  // Chrome's profile and temporary files go in build/ too, not the
  // computer's temporary folder, which a terminal can have pointed
  // somewhere it may not write to.
  const chromeDir = path.join(buildDir, 'chrome');
  fs.rmSync(chromeDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(chromeDir, 'tmp'), { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: 'new',
    userDataDir: path.join(chromeDir, 'profile'),
    env: { ...process.env, TMPDIR: path.join(chromeDir, 'tmp') },
  });
  const problems = [];
  const pixels = {};
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1500, height: 950 });
    page.on('pageerror', (e) => problems.push(`page error: ${e}`));
    await page.goto(editor.url, { waitUntil: 'networkidle0' });
    await page.evaluate(() => window.layoutEditor.ready);

    // 1. What the page shows.
    for (const c of cases) {
      const px = await page.evaluate(
        (sid, st, long) => {
          window.layoutEditor.show(sid, st, long);
          const d = document.getElementById('screen').getContext('2d').getImageData(0, 0, 240, 135).data;
          const out = [];
          for (let i = 0; i < d.length; i += 4) out.push(((d[i] >> 3) << 11) | ((d[i + 1] >> 2) << 5) | (d[i + 2] >> 3));
          return out;
        },
        c.screen.id,
        c.state.id,
        c.long,
      );
      pixels[c.name] = Uint16Array.from(px);
    }

    // 2. Using it, from the original layout: with no file, the editor
    // starts from it.
    fs.rmSync(scratch);
    await page.goto(editor.url, { waitUntil: 'networkidle0' });
    await page.evaluate(() => window.layoutEditor.ready);
    const L = () => page.evaluate(() => window.layoutEditor.layout());
    const expect = (what, got, want) => {
      if (got !== want) problems.push(`${what}: got ${got}, expected ${want}`);
    };
    // Page position of a point on the Cardputer's screen.
    const at = async (x, y) => {
      const { left, top, zoom, margin } = await page.evaluate(() => window.layoutEditor.geometry());
      return [left + margin + x * zoom, top + margin + y * zoom];
    };
    const drag = async (from, to) => {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 3 });
      await page.mouse.move(...to, { steps: 3 });
      await page.mouse.up();
    };

    await page.evaluate(() => window.layoutEditor.show('gps_gsr_large', 'rec', false));
    const zoom = (await page.evaluate(() => window.layoutEditor.geometry())).zoom;
    // Drag the GPS line 10 pixels down (it starts at 120, 94).
    await drag(await at(120, 94), await at(120.2, 104));
    expect('GPS line after dragging down 10', (await L()).gps_gsr_large.gps.y, 104);
    expect('GPS line stays in the middle (snap)', (await L()).gps_gsr_large.gps.x, 120);
    // Two presses of the left arrow, then a size smaller.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    expect('GPS line after two left arrows', (await L()).gps_gsr_large.gps.x, 118);
    await page.keyboard.press('-');
    expect('GPS line size after "-"', (await L()).gps_gsr_large.gps.size, 12);
    // Undo three things: the size, the arrows (one step), the drag.
    await page.keyboard.down('Meta');
    await page.keyboard.press('z');
    await page.keyboard.up('Meta');
    expect('size after one undo', (await L()).gps_gsr_large.gps.size, 18);
    await page.keyboard.down('Meta');
    await page.keyboard.press('z');
    await page.keyboard.up('Meta');
    expect('across after two undos', (await L()).gps_gsr_large.gps.x, 120);
    await page.keyboard.down('Meta');
    await page.keyboard.press('z');
    await page.keyboard.up('Meta');
    expect('down after three undos', (await L()).gps_gsr_large.gps.y, 94);
    await page.keyboard.down('Meta');
    await page.keyboard.down('Shift');
    await page.keyboard.press('z');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Meta');
    expect('down after redo', (await L()).gps_gsr_large.gps.y, 104);
    // Make the top band 8 pixels taller by its bottom edge.
    await page.mouse.click(...(await at(10, 5)));
    expect('selected after clicking the band', await page.evaluate(() => window.layoutEditor.selected()), 'band');
    const [bx, by] = await at(120, 34);
    await drag([bx, by - 1], [bx, by - 1 + 8 * zoom]);
    expect('band height after dragging its edge', (await L()).gps_gsr_large.band.h, 42);
    // The reading's second position: dragged while recording, only it moves.
    await page.evaluate(() => window.layoutEditor.show('gps_gsr', 'rec', false));
    await drag(await at(200, 15), await at(190, 15));
    expect('reading while recording', (await L()).gps_gsr.reading.x_rec, 206);
    expect('reading when not recording, untouched', (await L()).gps_gsr.reading.x, 235);
    // Save with Cmd+S.
    await page.keyboard.down('Meta');
    await page.keyboard.press('s');
    await page.keyboard.up('Meta');
    await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved'));
    const saved = JSON.parse(fs.readFileSync(scratch, 'utf8')).screens;
    expect('saved GPS line down', saved.gps_gsr_large.gps.y, 104);
    expect('saved band height', saved.gps_gsr_large.band.h, 42);
    expect('saved reading while recording', saved.gps_gsr.reading.x_rec, 206);
    expect('saved untouched time', saved.gps_gsr.time.x, 95);
    await page.screenshot({ path: path.join(buildDir, 'editor_after_test.png') });
  } finally {
    await browser.close();
    editor.stop();
  }
  return { pixels, problems };
}
