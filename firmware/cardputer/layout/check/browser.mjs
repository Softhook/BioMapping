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
    fs.copyFileSync(layoutFile, scratch);
    const originalFile = fs.readFileSync(scratch, 'utf8');
    const originalScreens = JSON.parse(originalFile).screens;
    for (const [label, change, error] of [
      ['missing screen', (screens) => { delete screens.menu_large; }, 'missing screen menu_large'],
      ['missing item', (screens) => { delete screens.gsr_only_large.mark; }, 'missing layout item gsr_only_large.mark'],
      ['wrong item kind', (screens) => { screens.menu_normal.row = screens.menu_normal.label; }, 'menu_normal.row must be a box'],
      ['square aspect ratio', (screens) => { screens.gsr_only.mark.w -= 1; }, 'gsr_only.mark must stay square (width and height must match)'],
      ['shared layout rule', (screens) => { screens.gsr_only.time.x -= 1; }, 'gsr_only.time must match gps_gsr.time for the shared rule \'normal_time\''],
    ]) {
      const screens = structuredClone(originalScreens);
      change(screens);
      const result = await page.evaluate(async (data) => {
        const response = await fetch('/api/layout', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ screens: data }),
        });
        return { status: response.status, body: await response.json() };
      }, screens);
      expect(`${label} is rejected`, result.status, 400);
      expect(`${label} is explained`, result.body.error, error);
      expect(`${label} leaves the layout unchanged`, fs.readFileSync(scratch, 'utf8'), originalFile);
    }
    fs.rmSync(scratch);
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
    await drag(await at(0, 21), await at(10, 21));
    expect('band left edge moves when resized', (await L()).gps_gsr_large.band.x, 10);
    await drag(await at(10, 21), await at(-20, 21));
    expect('left resize stops at maximum width', (await L()).gps_gsr_large.band.x, 0);
    expect('left resize keeps the opposite edge fixed', (await L()).gps_gsr_large.band.w, 240);
    // The reading's second position: dragged while recording, only it moves.
    await page.evaluate(() => window.layoutEditor.show('gps_gsr', 'rec', false));
    await drag(await at(200, 15), await at(190, 15));
    expect('reading while recording', (await L()).gps_gsr.reading.x_rec, 206);
    expect('reading when not recording, untouched', (await L()).gps_gsr.reading.x, 235);
    expect('reading slot follows in GSR Only', (await L()).gsr_only.reading.x_rec, 206);
    await page.evaluate(() => window.layoutEditor.show('gsr_only', 'rec', false));
    expect('shared normal rule is explained',
      await page.$eval('#element-list button[data-focus-key="reading"]', (e) => e.textContent.includes('↔')), true);
    await page.click('#element-list button[data-focus-key="reading"]');
    expect('shared normal rule is shown in properties',
      await page.$eval('#props .rule', (e) => e.textContent.includes('Normal skin reading')), true);

    // The large GSR recording indicator is a separate editable square.
    await page.evaluate(() => window.layoutEditor.show('gsr_only_large', 'idle', false));
    await page.click('#element-list button[data-focus-key="mark"]');
    expect('selecting the hidden square shows recording',
      await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Recording');
    expect('recording square is selected', await page.evaluate(() => window.layoutEditor.selected()), 'mark');
    const colourAt = (x, y) => page.evaluate((x, y) =>
      [...document.getElementById('screen').getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3).join(','), x, y);
    expect('recording square is red', await colourAt(148, 16), '255,0,0');
    await drag(await at(148, 16), await at(153, 16));
    expect('recording square moves independently', (await L()).gsr_only_large.mark.x, 145);
    expect('moving the square leaves the time alone', (await L()).gsr_only_large.time.x, 236);
    const markWidth = await page.$('#props input[data-key="w"]');
    await markWidth.click({ clickCount: 3 });
    await markWidth.press('Backspace');
    await markWidth.type('19');
    expect('recording square resizes', (await L()).gsr_only_large.mark.w, 19);
    expect('recording square height follows width', (await L()).gsr_only_large.mark.h, 19);
    await markWidth.click({ clickCount: 3 });
    await markWidth.press('Backspace');
    await markWidth.type('40');
    expect('overlap warning updates while editing', await page.$eval('#props-feedback', (e) => e.textContent.includes('Overlaps recording time')), true);
    expect('large square still has a 1:1 ratio', (await L()).gsr_only_large.mark.h, 40);
    await markWidth.click({ clickCount: 3 });
    await markWidth.press('Backspace');
    await markWidth.type('19');
    expect('overlap warning clears when corrected', await page.$eval('#props-feedback', (e) => e.textContent.includes('Overlaps recording time')), false);
    await page.focus('#stage');
    await page.keyboard.down('Meta');
    await page.keyboard.press('z');
    await page.keyboard.up('Meta');
    expect('square resize can be undone', (await L()).gsr_only_large.mark.w, 17);
    await page.keyboard.down('Meta');
    await page.keyboard.down('Shift');
    await page.keyboard.press('z');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Meta');
    expect('square resize can be redone', (await L()).gsr_only_large.mark.w, 19);
    await page.evaluate(() => window.layoutEditor.show('gsr_only_large', 'retry', false));
    expect('retry square is orange', await colourAt(148, 16), '255,182,0');
    await page.evaluate(() => window.layoutEditor.show('gsr_only_large', 'idle', false));
    expect('recording square is hidden when idle', await colourAt(148, 16), '0,0,0');

    // Save with Cmd+S.
    await page.keyboard.down('Meta');
    await page.keyboard.press('s');
    await page.keyboard.up('Meta');
    await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved'));
    const saved = JSON.parse(fs.readFileSync(scratch, 'utf8')).screens;
    expect('saved GPS line down', saved.gps_gsr_large.gps.y, 104);
    expect('saved band height', saved.gps_gsr_large.band.h, 42);
    expect('saved reading while recording', saved.gps_gsr.reading.x_rec, 206);
    expect('saved untouched time', saved.gps_gsr.time.x, 98);
    expect('saved large recording square position', saved.gsr_only_large.mark.x, 145);
    expect('saved large recording square width', saved.gsr_only_large.mark.w, 19);
    await page.reload({ waitUntil: 'networkidle0' });
    await page.evaluate(() => window.layoutEditor.ready);
    await page.evaluate(() => window.layoutEditor.show('gsr_only_large', 'rec', false));
    expect('square position survives reload', (await L()).gsr_only_large.mark.x, 145);
    expect('saved square is visible after reload', await colourAt(148, 16), '255,0,0');

    // Walk through the menu hierarchy with the keyboard. Navigation must
    // not move the editable items underneath the preview.
    await page.evaluate(() => window.layoutEditor.show('menu_normal', 'main', false));
    const menuBefore = JSON.stringify((await L()).menu_normal);
    await page.focus('#nav-up');
    await page.keyboard.press('Tab');
    expect('Tab moves to the next control', await page.evaluate(() => document.activeElement.id), 'nav-down');
    await page.focus('#screens button');
    await page.keyboard.press('Enter');
    expect('choosing a menu gives the preview keyboard focus', await page.evaluate(() => document.activeElement.id), 'stage');
    await page.keyboard.press('ArrowUp'); // wraps from GPS + GSR to Options
    await page.keyboard.press('Enter');
    expect('Options opens from main menu', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Options');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    expect('right changes an option', await page.$eval('#journey-info', (e) => e.textContent.includes('WRIST')), true);
    await page.keyboard.press('ArrowLeft');
    expect('left reverses an option', await page.$eval('#journey-info', (e) => e.textContent.includes('PED')), true);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter'); // turn Large Interface on
    expect('Large Interface opens large menu', await page.$eval('#element-list button', (e) => e.textContent), 'Item without a value');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect('calibration submenu opens', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'GSR Calibration');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    expect('back returns to main menu', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Main menu');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect('GSR Only opens idle', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Not recording');
    await page.keyboard.press('Enter');
    expect('Enter starts sample recording', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Recording');
    await page.keyboard.press('Escape');
    expect('back while recording shows hold hint', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Stop hint');
    await page.keyboard.down('Enter');
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await page.keyboard.up('Enter');
    expect('hold stops sample recording', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Not recording');
    await page.keyboard.press('Enter');
    await page.keyboard.down('Escape');
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await page.keyboard.up('Escape');
    expect('holding Escape stops and returns to menu', await page.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Main menu');
    expect('navigation does not move menu items', JSON.stringify((await L()).menu_normal), menuBefore);

    // A selected menu label is shared by the device's list screens.
    await page.evaluate(() => window.layoutEditor.show('menu_normal', 'main', false));
    await page.click('#mode-edit');
    await page.click('#element-list button:nth-child(3)');
    expect('hidden menu value opens a state where it is visible',
      await page.$eval('#props .help', (e) => e.textContent.includes('Settings and badges')), true);
    expect('hidden menu value is editable', await page.$eval('#props input[data-key="x"]', (e) => e.value), '234');
    await page.click('#element-list button:nth-child(2)');
    expect('selecting an item enters edit mode', await page.$eval('#mode-edit', (e) => e.getAttribute('aria-pressed')), 'true');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    expect('arrows move the selected item in edit mode', (await L()).menu_normal.label.x, 12);
    expect('item list keeps keyboard focus', await page.evaluate(() => document.activeElement.textContent.startsWith('Item labels')), true);
    await page.focus('#props select[data-key="align"]');
    await page.select('#props select[data-key="align"]', 'right');
    expect('changing a setting keeps keyboard focus', await page.evaluate(() => document.activeElement.dataset.key), 'align');
    await page.select('#props select[data-key="align"]', 'left');
    const across = await page.$('#props input[data-key="x"]');
    await across.click({ clickCount: 3 });
    await across.press('Backspace');
    await across.type('15');
    expect('menu label is editable', (await L()).menu_normal.label.x, 15);
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved'));
    expect('menu edit is saved', JSON.parse(fs.readFileSync(scratch, 'utf8')).screens.menu_normal.label.x, 15);

    // Saving a snapshot must not mark edits made while the request is in
    // flight as saved.
    await across.click({ clickCount: 3 });
    await across.press('Backspace');
    await across.type('16');
    await page.evaluate(() => {
      window.originalFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/layout' && args[1]?.method === 'POST'
        ? Promise.resolve(new Response(JSON.stringify({ error: 'Test failure' }), { status: 500 }))
        : window.originalFetch(...args);
    });
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').className === 'error');
    expect('failed save stays visible', await page.$eval('#status', (e) => e.textContent), 'Not saved: Test failure');
    await across.click({ clickCount: 3 });
    await across.press('Backspace');
    await across.type('17');
    expect('editing clears an outdated save error', await page.$eval('#status', (e) => e.textContent), 'Not saved');
    await across.click({ clickCount: 3 });
    await across.press('Backspace');
    await across.type('16');
    await page.evaluate(() => { window.fetch = window.originalFetch; });
    await page.evaluate(() => {
      const originalFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/layout' && args[1]?.method === 'POST'
        ? new Promise((resolve, reject) => {
          window.releaseSave = () => originalFetch(...args).then(resolve, reject);
        })
        : originalFetch(...args);
    });
    await page.click('#save');
    await across.click({ clickCount: 3 });
    await across.press('Backspace');
    await across.type('17');
    await page.evaluate(() => window.releaseSave());
    await page.waitForFunction(() => !document.getElementById('save').disabled);
    expect('edit during save remains unsaved', await page.$eval('#status', (e) => e.textContent), 'Not saved');
    expect('only snapshot was saved', JSON.parse(fs.readFileSync(scratch, 'utf8')).screens.menu_normal.label.x, 16);
    await page.screenshot({ path: path.join(buildDir, 'editor_after_test.png') });

    // A small screen starts with a fitting zoom, and navigation stays usable.
    const small = await browser.newPage();
    try {
      await small.setViewport({ width: 375, height: 800 });
      await small.goto(editor.url, { waitUntil: 'networkidle0' });
      await small.evaluate(() => window.layoutEditor.ready);
      expect('small screen starts at a fitting zoom', await small.$eval('#zoom', (e) => e.value), '1');
      expect('small screen has no page-wide horizontal overflow',
        await small.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await small.select('#zoom', '6');
      await small.click('#zoom-fit');
      expect('fit width restores a usable zoom', await small.$eval('#zoom', (e) => e.value), '1');
      await small.click('#mode-navigate');
      await small.keyboard.press('ArrowUp');
      await small.keyboard.press('Enter');
      expect('keyboard navigation works on a small screen',
        await small.$eval('#states', (e) => e.selectedOptions[0].textContent), 'Options');
    } finally {
      await small.close();
    }

    // Older layouts need an explicit save before the new firmware can use
    // the square; keep their other positions intact.
    const legacy = JSON.parse(fs.readFileSync(scratch, 'utf8'));
    delete legacy.screens.gsr_only_large.mark;
    legacy.screens.future_screen = { future_box: { x: 1, y: 2, w: 3, h: 4 } };
    legacy.screens.menu_normal.future_item = { x: 5, y: 6, w: 7, h: 8 };
    fs.writeFileSync(scratch, JSON.stringify(legacy));
    const legacyPage = await browser.newPage();
    try {
      await legacyPage.goto(editor.url, { waitUntil: 'networkidle0' });
      await legacyPage.evaluate(() => window.layoutEditor.ready);
      expect('older layout requests a save', await legacyPage.$eval('#status', (e) => e.textContent), 'Save to update layout items');
      await legacyPage.click('#save');
      await legacyPage.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved'));
      const upgraded = JSON.parse(fs.readFileSync(scratch, 'utf8')).screens;
      expect('saving adds the square to an older layout', upgraded.gsr_only_large.mark.x, 140);
      expect('saving keeps the older menu layout', upgraded.menu_normal.label.x, 16);
      expect('saving keeps an unfamiliar screen', upgraded.future_screen.future_box.x, 1);
      expect('saving keeps an unfamiliar item', upgraded.menu_normal.future_item.x, 5);
      expect('saving aligns the normal top bar', upgraded.gps_gsr.time.x, upgraded.gsr_only.time.x);
    } finally {
      await legacyPage.close();
    }

    const malformed = JSON.parse(fs.readFileSync(scratch, 'utf8'));
    malformed.screens.gps_gsr.graph.x = 'bad';
    fs.writeFileSync(scratch, JSON.stringify(malformed));
    const malformedPage = await browser.newPage();
    try {
      await malformedPage.goto(editor.url, { waitUntil: 'networkidle0' });
      await malformedPage.evaluate(() => window.layoutEditor.ready);
      expect('wrong saved value type requests a save',
        await malformedPage.$eval('#status', (e) => e.textContent), 'Save to update layout items');
      await malformedPage.click('#save');
      await malformedPage.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved'));
      expect('saving repairs a wrong saved value type',
        JSON.parse(fs.readFileSync(scratch, 'utf8')).screens.gps_gsr.graph.x, 0);
    } finally {
      await malformedPage.close();
    }
  } finally {
    await browser.close();
    editor.stop();
  }
  return { pixels, problems };
}
