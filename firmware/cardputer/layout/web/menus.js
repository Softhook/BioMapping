// The three list menus share a layout on the device. Values shown here are
// examples; navigating this preview never changes a device or its settings.
import { COL } from './gfx.js';

const T = (label, help) => ({ kind: 'text', label, help });
const B = (label, help) => ({ kind: 'box', label, help });
const t = (x, y, align, size, maxw) => ({ x, y, align, size, maxw });

export const MENU_DEFAULTS = {
  menu_normal: {
    row: { x: 2, y: 25, w: 236, h: 17 },
    label: t(10, 34, 'left', 0, 220),
    value: t(234, 34, 'right', 0, 220),
  },
  menu_large: {
    label: t(120, 80, 'centre', 18, 232),
    label_with_value: t(120, 66, 'centre', 18, 232),
    value: t(120, 100, 'centre', 12, 232),
  },
};

export const MENU_ITEMS = {
  main: ['GPS + GSR', 'GSR Only', 'Live Stream', 'Wi-Fi Files', 'GSR Audio', 'Options'],
  options: ['Large Interface', 'GPS Profile', 'Super-S', 'Cold Reset GPS', 'Auto-zoom GSR',
    'GSR Calibration', 'Backlight', 'Screen Timeout', 'Sound', 'Diagnostics', 'Debug Fields',
    'Battery Log', 'Start-up Intro'],
  calibration: ['Start Wizard', 'Reset to Default', 'Show Current', 'Resistor Test'],
};

export const MENU_STATES = [
  { id: 'main', label: 'Main menu', facts: {} },
  { id: 'options', label: 'Options', facts: {} },
  { id: 'calibration', label: 'GSR Calibration', facts: {} },
];

const NORMAL_ELEMENTS = {
  row: B('Selected row', 'The highlight shared by all menu rows. Its height also sets the row spacing.'),
  label: T('Item labels', 'Position and size of every menu item. The other rows follow the first.'),
  value: T('Item values', 'Settings and badges at the right of each row.'),
};
const LARGE_ELEMENTS = {
  label: T('Item without a value', 'The centred item when no value or warning appears below it.'),
  label_with_value: T('Item with a value', 'The item when a setting or warning is shown below it.'),
  value: T('Item value', 'The setting or warning below the item.'),
};

function valueFor(menu, index, values) {
  if (menu === 'main') {
    return [['', COL.MUTED], ['', COL.MUTED], ['BLE', COL.CYAN],
      ['WiFi', COL.CYAN], ['Sound', COL.CYAN], ['>', COL.CYAN]][index];
  }
  if (menu === 'calibration') return ['', COL.MUTED];
  const v = values[index];
  const col = v === 'OFF' || v === 'DIM' ? COL.MUTED
    : v === 'NO >' ? COL.YELLOW : ['PED', '>', '20s'].includes(v) ? COL.CYAN : COL.GREEN;
  return [v, col];
}

function drawText(g, out, id, el, str, colour, dy = 0) {
  const r = g.largeText(str, colour, el.x, el.y + dy, el.size, el.maxw, el.align);
  if (id) out.push({ id, x: r.left, y: r.top, w: r.w, h: r.h, pt: r.pt, anchorY: el.y + dy });
}

function drawHeaderBattery(g, large) {
  const pct = 72;
  const w = large ? 30 : 24;
  const h = large ? 15 : 12;
  const line = large ? 2 : 1;
  const radius = line + 1;
  const yMid = large ? 14 : 11;
  const x = 240 - 6 - (line + 1) - w;
  const y = yMid - Math.trunc(h / 2);

  if (large) {
    g.fillRoundRect(x, y, w, h, radius, COL.WHITE);
    g.fillRoundRect(x + line, y + line, w - 2 * line, h - 2 * line, radius - line, COL.BLACK);
  } else {
    g.drawRoundRect(x, y, w, h, radius, COL.WHITE);
  }
  const nubW = line + 1;
  g.fillRect(x + w, y + Math.trunc((h - Math.trunc(h / 2)) / 2),
    nubW, Math.trunc(h / 2), COL.WHITE);

  const gap = line * 2;
  const inside = { x: x + gap, y: y + gap, w: w - 2 * gap, h: h - 2 * gap };
  g.fillRect(inside.x, inside.y, Math.trunc(inside.w * pct / 100), inside.h, COL.WHITE);

  const textX = x - 5;
  if (large) g.largeText(`${pct}%`, COL.WHITE, textX, yMid, 9, textX, 'right');
  else {
    const font = g.fonts['0'];
    g.drawString(`${pct}%`, textX, yMid + 1 - Math.trunc(font.height / 2),
      'top_right', font, COL.WHITE);
  }
}

function drawMenu(g, L, f, large) {
  const out = [];
  const items = MENU_ITEMS[f.menu];
  const index = f.index;
  const [value, valueCol] = valueFor(f.menu, index, f.values);
  const title = f.menu === 'main' ? 'Cardputer' : f.menu === 'options' ? 'Options' : 'GSR Calibration';
  const font = g.fonts['0'];
  g.fill(COL.BLACK);
  g.fillRect(0, 0, 240, large ? 28 : 22, COL.HEADER_BG);
  g.hline(0, large ? 28 : 22, 240, COL.CYAN);
  if (large) {
    g.largeText(title, COL.WHITE, 6, 14, 9, 170, 'left');
    if (f.menu === 'main') drawHeaderBattery(g, true);
    // Main menu badges are not shown in Large Interface.
    const shownValue = f.menu === 'main' ? '' : value;
    const key = shownValue ? 'label_with_value' : 'label';
    drawText(g, out, key, L[key], items[index], COL.WHITE);
    if (shownValue) drawText(g, out, 'value', L.value, shownValue, valueCol);
  } else {
    g.drawString(title, 6, 3, 'top_left', font, COL.WHITE);
    g.drawString(title, 7, 3, 'top_left', font, COL.WHITE);
    if (f.menu === 'main') drawHeaderBattery(g, false);
    if (f.menu === 'options') {
      g.drawString(`${index + 1}/${items.length}`, 210, 3, 'top_left', font, COL.MUTED);
    } else if (f.menu === 'calibration') {
      g.drawString('Default', 190, 3, 'top_left', font, COL.MUTED);
    }
    const visible = f.menu === 'main' ? 4 : 5;
    const top = Math.max(0, index - visible + 1);
    for (let i = top; i < items.length && i < top + visible; i++) {
      const offset = (i - top) * (L.row.h + 1);
      if (i === index) {
        g.fillRect(L.row.x, L.row.y + offset, L.row.w, L.row.h, 0x02b3);
        g.fillRect(L.row.x, L.row.y + offset, 3, L.row.h, COL.CYAN);
        out.push({ id: 'row', x: L.row.x, y: L.row.y + offset, w: L.row.w, h: L.row.h });
      }
      drawText(g, out, i === index ? 'label' : null, L.label, items[i],
        i === index ? COL.WHITE : COL.LIGHTGREY, offset);
      const [v, col] = valueFor(f.menu, i, f.values);
      if (v) drawText(g, out, i === index ? 'value' : null, L.value, v, col, offset);
    }
    if (f.menu === 'main') {
      g.hline(6, 98, 228, COL.DARKGREY);
      g.drawString('No recordings yet', 6, 100, 'top_left', font, COL.LIGHTGREY);
      g.drawString('GPS asleep', 136, 100, 'top_left', font, COL.MUTED);
    }
    g.fillRect(0, 117, 240, 18, COL.FOOTER_BG);
    g.hline(0, 116, 240, COL.DARKGREY);
    const footer = f.menu === 'main' ? 'Enter: Select' : f.menu === 'options'
      ? 'Enter: Toggle/Open   Esc: Back' : 'Enter: Select   Esc: Back';
    g.drawString(footer, 6, 118, 'top_left', font, COL.LIGHTGREY);
  }
  return out;
}

export const MENUS = [
  { id: 'menu_normal', title: 'Menus', group: 'Normal', large: false, menu: true,
    states: MENU_STATES, elements: NORMAL_ELEMENTS, draw: (g, L, f) => drawMenu(g, L, f, false) },
  { id: 'menu_large', title: 'Menus', group: 'Large Interface', large: true, menu: true,
    states: MENU_STATES, elements: LARGE_ELEMENTS, draw: (g, L, f) => drawMenu(g, L, f, true) },
];
