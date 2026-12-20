// The layout editor: shows one recording screen as the Cardputer draws it,
// and lets you move and resize what is on it. Save writes ../screens.json
// through editor.py.

import { makeFonts, Screen, W, H } from './gfx.js';
import {
  DEFAULTS, SCREENS, configureLayoutRules, factsFor, layoutNeedsUpdate, mergeLayout, sharedRulesFor,
} from './screens.js';
import { MENUS, MENU_ITEMS } from './menus.js';
import { MARGIN, HANDLE, handlesOf, drawOverlay as paintOverlay } from './overlay.js';

const ALL_SCREENS = [
  MENUS[0], ...SCREENS.filter((s) => !s.large),
  MENUS[1], ...SCREENS.filter((s) => s.large),
];

const SIZES = [0, 9, 12, 18, 24];
const SIZE_NAMES = { 0: 'Normal', 9: '9 point bold', 12: '12 point bold', 18: '18 point bold', 24: '24 point bold' };
const ALIGN_NAMES = { left: 'Left end', centre: 'Middle', right: 'Right end' };
const SNAP = 3; // screen pixels

const $ = (id) => document.getElementById(id);

const app = {
  fonts: null,
  layout: null,
  savedJson: '',
  fileMissing: false,
  fileNeedsUpdate: false,
  screen: MENUS[0],
  stateByScreen: {},
  long: false,
  zoom: 4,
  outlines: true,
  selected: null,
  hover: null,
  regions: [],
  shownIn: {}, // element -> first state that shows it
  undo: [],
  redo: [],
  lastNudge: null,
  drag: null,
  guides: [],
  menuSelection: { main: 0, options: 0, calibration: 0 },
  menuValues: ['OFF', 'PED', 'AUTO', '', 'ON', 'NO >', 'ON', '20s', 'ON', '>', 'OFF', 'OFF', 'ON'],
  journeyMessage: '',
  fromMenu: false,
  mode: 'navigate',
  holdTimer: null,
  saving: false,
};

// ── Helpers ───────────────────────────────────────────────────────────────

const layoutHere = () => app.layout[app.screen.id];
const defaultsHere = () => DEFAULTS[app.screen.id];
const kindOf = (eid) => app.screen.elements[eid]?.kind;
const metaOf = (eid) => app.screen.elements[eid];
const aspectOf = (eid) => metaOf(eid)?.aspect || null;
const state = () =>
  app.screen.states.find((s) => s.id === app.stateByScreen[app.screen.id]) || app.screen.states[0];
const facts = () => app.screen.menu ? menuFacts(state()) : factsFor(state(), app.long);
const menuFacts = (st) => ({
  menu: st.id, index: app.menuSelection[st.id], values: app.menuValues,
});
const dirty = () => JSON.stringify(app.layout) !== app.savedJson;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clampInt = (v, lo, hi) => Math.min(Math.max(Math.round(v), lo), hi);

function sharedRules(eid) {
  return sharedRulesFor(app.screen.id, eid);
}

function setElementFields(eid, fields) {
  const rules = sharedRules(eid);
  if (!rules.length) rules.push({ items: [[app.screen.id, eid]] });
  const changed = new Map();
  for (const rule of rules) {
    const allowed = rule.fields ? new Set(rule.fields) : new Set(Object.keys(fields));
    for (const [screenId, itemId] of rule.items) {
      for (const [key, value] of Object.entries(fields)) {
        if (allowed.has(key) && Object.hasOwn(app.layout[screenId][itemId], key)) {
          changed.set(`${screenId}.${itemId}.${key}`, { screenId, itemId, key, value });
        }
      }
    }
  }
  for (const { screenId, itemId, key, value } of changed.values()) {
    app.layout[screenId][itemId][key] = value;
  }
}

function replaceElement(eid, source) {
  const rules = sharedRules(eid);
  if (!rules.length) rules.push({ items: [[app.screen.id, eid]] });
  for (const rule of rules) {
    const keys = rule.fields || Object.keys(source);
    for (const [screenId, itemId] of rule.items) {
      for (const key of keys) {
        if (Object.hasOwn(app.layout[screenId][itemId], key) && Object.hasOwn(source, key)) {
          app.layout[screenId][itemId][key] = source[key];
        }
      }
    }
  }
}

// Which x a drag or nudge changes: the reading's second position while
// recording, else x.
function xKey(eid) {
  const el = layoutHere()[eid];
  return 'x_rec' in el && facts().recording ? 'x_rec' : 'x';
}

function pushUndo() {
  if ($('status').className === 'error') $('status').className = '';
  app.undo.push(JSON.stringify(app.layout));
  if (app.undo.length > 300) app.undo.shift();
  app.redo = [];
  app.lastNudge = null;
}

function restore(json) {
  if ($('status').className === 'error') $('status').className = '';
  app.layout = JSON.parse(json);
  render();
}

function draw(screen, L, f) {
  const g = new Screen(app.fonts);
  const regions = screen.draw(g, L, f);
  return { g, regions };
}

// For the element list: the first state each element shows in.
function findShownIn() {
  app.shownIn = {};
  for (const st of app.screen.states) {
    const indexes = app.screen.menu ? MENU_ITEMS[st.id].map((_, i) => i) : [null];
    for (const index of indexes) {
      const f = app.screen.menu ? { ...menuFacts(st), index } : factsFor(st, app.long);
      const { regions } = draw(app.screen, layoutHere(), f);
      for (const r of regions) {
        if (!(r.id in app.shownIn)) app.shownIn[r.id] = { state: st, index };
      }
    }
  }
}

// ── Drawing ───────────────────────────────────────────────────────────────

function drawScreen() {
  const { g, regions } = draw(app.screen, layoutHere(), facts());
  app.regions = regions;
  const canvas = $('screen');
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  g.toImageData(img);
  ctx.putImageData(img, 0, 0);
  canvas.style.width = `${W * app.zoom}px`;
  canvas.style.height = `${H * app.zoom}px`;
  canvas.style.left = `${MARGIN}px`;
  canvas.style.top = `${MARGIN}px`;
}

function regionOf(eid) {
  return app.regions.find((r) => r.id === eid);
}

function drawOverlay() {
  const editing = app.mode === 'edit';
  const region = editing && app.selected && regionOf(app.selected);
  const selection = region && {
    id: app.selected,
    region,
    element: layoutHere()[app.selected],
    kind: kindOf(app.selected),
    xKey: xKey(app.selected),
  };
  paintOverlay($('overlay'), $('stage'), {
    zoom: app.zoom, outlines: editing && app.outlines,
    regions: app.regions, hover: editing && app.hover, selection, guides: app.guides,
  });
}

// ── The side panels ───────────────────────────────────────────────────────

function button(label, onClick, cls = '') {
  const b = document.createElement('button');
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}

function screenMoved(sid) {
  return !same(app.layout[sid], DEFAULTS[sid]);
}

function renderScreens() {
  const box = $('screens');
  box.textContent = '';
  let group = null;
  for (const s of ALL_SCREENS) {
    if (s.group !== group) {
      group = s.group;
      const g = document.createElement('div');
      g.className = 'group';
      g.textContent = group;
      box.append(g);
    }
    const b = button(s.title, () => {
      chooseScreen(s);
      if (app.mode === 'navigate') $('stage').focus({ preventScroll: true });
    }, s === app.screen ? 'on' : '');
    b.dataset.focusKey = s.id;
    b.setAttribute('aria-pressed', String(s === app.screen));
    if (screenMoved(s.id)) {
      const m = document.createElement('span');
      m.className = 'moved';
      m.textContent = '•';
      m.title = 'Changed from the original layout';
      b.append(m);
    }
    box.append(b);
  }
}

function renderStates() {
  const select = $('states');
  select.textContent = '';
  for (const st of app.screen.states) {
    const option = document.createElement('option');
    option.value = st.id;
    option.textContent = st.label;
    option.selected = st === state();
    select.append(option);
  }
  select.onchange = () => {
    chooseState(app.screen.states.find((st) => st.id === select.value));
    if (app.mode === 'navigate') $('stage').focus({ preventScroll: true });
  };
}

function renderJourney() {
  const isMenu = app.screen.menu;
  const navigating = app.mode === 'navigate';
  document.body.dataset.mode = app.mode;
  $('mode-navigate').setAttribute('aria-pressed', String(navigating));
  $('mode-edit').setAttribute('aria-pressed', String(!navigating));
  $('mode-help').textContent = navigating
    ? 'Use the arrow keys and Enter; Esc goes back.'
    : 'Select an item, then drag or use the arrow keys.';
  $('stage').setAttribute('aria-label', navigating ? 'Device preview; use arrow keys and Enter' : 'Screen layout; click an item to edit');
  $('journey').hidden = !navigating || (!isMenu && !app.fromMenu);
  for (const id of ['nav-up', 'nav-down', 'nav-left', 'nav-right']) $(id).disabled = !isMenu;
  $('nav-enter').disabled = !isMenu && !app.fromMenu;
  $('nav-hold').hidden = isMenu || !app.fromMenu || !facts().recording;
  $('long').disabled = isMenu;
  $('long-option').hidden = isMenu;
  $('outlines-option').hidden = navigating;
  const menu = isMenu && state().id;
  const index = isMenu && app.menuSelection[menu];
  const optionValue = menu === 'options' ? app.menuValues[index] : '';
  $('journey-info').textContent = app.journeyMessage || (isMenu
    ? `${state().label}: ${MENU_ITEMS[menu][index]}${optionValue ? ` — ${optionValue}` : ''}. Preview only.`
    : 'Enter starts a sample recording. Back returns to the menu.');
}

function renderElementList() {
  const box = $('element-list');
  box.textContent = '';
  const shown = new Set(app.regions.map((r) => r.id));
  for (const [eid, meta] of Object.entries(app.screen.elements)) {
    const cls = [eid === app.selected ? 'on' : '', shown.has(eid) ? '' : 'absent'].join(' ').trim();
    const b = button(meta.label, () => selectFromList(eid), cls);
    b.dataset.focusKey = eid;
    b.setAttribute('aria-pressed', String(eid === app.selected));
    if (!shown.has(eid)) {
      b.title = 'Not shown in this state; select to show it';
      b.setAttribute('aria-label', `${meta.label}, not shown in this state`);
    }
    if (!same(layoutHere()[eid], defaultsHere()[eid])) {
      const m = document.createElement('span');
      m.className = 'moved';
      m.textContent = '•';
      m.title = 'Changed from the original layout';
      b.append(m);
    }
    if (sharedRulesFor(app.screen.id, eid).length) {
      const linked = document.createElement('span');
      linked.className = 'linked';
      linked.textContent = '↔';
      linked.title = sharedRulesFor(app.screen.id, eid).map((rule) => rule.label).join('\n');
      b.append(linked);
    }
    box.append(b);
  }
}

function numberRow(label, eid, key, lo, hi, inUse = true, linkedKeys = []) {
  const row = document.createElement('div');
  row.className = 'row' + (inUse ? ' inuse' : '');
  const l = document.createElement('label');
  l.textContent = label;
  const input = document.createElement('input');
  input.type = 'number';
  l.append(input);
  input.min = lo;
  input.max = hi;
  input.step = 1;
  input.value = layoutHere()[eid][key];
  input.dataset.key = key;
  let pushed = false;
  input.addEventListener('focus', () => (pushed = false));
  input.addEventListener('input', () => {
    const v = parseInt(input.value, 10);
    if (Number.isNaN(v)) return;
    if (!pushed) {
      pushUndo();
      pushed = true;
    }
    const next = clampInt(v, lo, hi);
    const fields = { [key]: next };
    for (const linkedKey of linkedKeys) fields[linkedKey] = next;
    setElementFields(eid, fields);
    render({ keepPanel: true });
  });
  input.addEventListener('change', () => (input.value = layoutHere()[eid][key]));
  row.append(l);
  return row;
}

function selectRow(label, eid, key, options) {
  const row = document.createElement('div');
  row.className = 'row inuse';
  const l = document.createElement('label');
  l.textContent = label;
  const sel = document.createElement('select');
  sel.dataset.key = key;
  for (const [value, name] of options) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = name;
    sel.append(o);
  }
  sel.value = String(layoutHere()[eid][key]);
  sel.addEventListener('change', () => {
    pushUndo();
    const v = sel.value;
    setElementFields(eid, { [key]: typeof layoutHere()[eid][key] === 'number' ? Number(v) : v });
    render();
  });
  l.append(sel);
  row.append(l);
  return row;
}

function para(cls, text) {
  const p = document.createElement('p');
  p.className = cls;
  p.textContent = text;
  return p;
}

function renderProps() {
  const box = $('props');
  box.textContent = '';
  if (app.selected && !app.screen.elements[app.selected]) app.selected = null;
  const eid = app.selected;
  if (!eid) {
    box.append(para('help', 'Choose an item on the screen or from the list.'));
    return;
  }
  const meta = app.screen.elements[eid];
  const el = layoutHere()[eid];
  const r = regionOf(eid);
  const title = document.createElement('h3');
  title.textContent = meta.label;
  title.style.margin = '0 0 4px';
  box.append(title, para('help', meta.help));
  const rules = sharedRules(eid);
  if (rules.length) {
    const labels = rules.map((rule) => rule.label);
    box.append(para(
      'rule',
      `Shared rules: ${labels.join('; ')}. Editing a shared field changes every listed slot together.`,
    ));
  }

  if (!r) {
    const target = app.shownIn[eid];
    const st = target?.state;
    const note = para('note', st ? `Not shown in this state. It shows in “${st.label}”.` : 'Not shown in any of the sample states.');
    box.append(note);
    if (st) box.append(button(`Show “${st.label}”`, () => selectFromList(eid)));
    return;
  }

  if (meta.kind === 'box') {
    box.append(
      numberRow('Across', eid, 'x', -100, 340),
      numberRow('Down', eid, 'y', -100, 235),
    );
    if (meta.aspect === 1) {
      box.append(numberRow('Square size', eid, 'w', 1, 135, true, ['h']));
      box.append(para('ratio', `Always 1:1 — ${el.w} × ${el.h} pixels.`));
    } else {
      box.append(
        numberRow('Width', eid, 'w', 1, 240),
        numberRow('Height', eid, 'h', 1, 135),
      );
    }
  } else {
    const k = xKey(eid);
    if ('x_rec' in el) {
      box.append(
        numberRow('Across when idle', eid, 'x', -100, 340, k === 'x'),
        numberRow('Across when recording', eid, 'x_rec', -100, 340, k === 'x_rec'),
      );
    } else {
      box.append(numberRow('Across', eid, 'x', -100, 340));
    }
    box.append(
      numberRow('Down', eid, 'y', -100, 235),
      selectRow('Text alignment', eid, 'align', Object.entries(ALIGN_NAMES)),
      selectRow('Text size', eid, 'size', SIZES.map((s) => [String(s), SIZE_NAMES[s]])),
      numberRow('Maximum width', eid, 'maxw', 1, 240),
    );
  }
  const feedback = document.createElement('div');
  feedback.id = 'props-feedback';
  box.append(feedback);
  renderFeedback();
  const actions = document.createElement('div');
  actions.className = 'actions';
  const def = defaultsHere()[eid];
  const reset = button('Reset this item', () => {
    pushUndo();
    replaceElement(eid, def);
    render();
  });
  reset.id = 'reset-element';
  reset.disabled = same(el, def);
  actions.append(reset);
  box.append(actions);
}

function renderFeedback() {
  const box = $('props-feedback');
  const eid = app.selected;
  const r = eid && regionOf(eid);
  if (!box || !r) return;
  const el = layoutHere()[eid];
  box.textContent = '';
  if (kindOf(eid) === 'text') {
    box.append(para('info', `Here it is ${SIZE_NAMES[r.pt].toLowerCase()} and ${r.w} pixels wide.`));
    if (r.pt < el.size) {
      box.append(para('note', `Too wide for ${SIZE_NAMES[el.size].toLowerCase()} here, so the Cardputer shows it smaller.`));
    }
  } else if (aspectOf(eid) === 1) {
    box.append(para('info', `This shape stays square at ${el.w} × ${el.h} Cardputer pixels.`));
  }
  if (r.x < 0 || r.y < 0 || r.x + r.w > W || r.y + r.h > H) {
    box.append(para('note', 'Part of it is off the edge of the screen.'));
  }
  if (app.screen.id === 'gsr_only_large' && ['reading', 'time', 'mark'].includes(eid)) {
    for (const other of ['reading', 'time', 'mark']) {
      const o = other !== eid && regionOf(other);
      if (o && r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h) {
        box.append(para('note', `Overlaps ${app.screen.elements[other].label.toLowerCase()} in this state.`));
      }
    }
  }
}

// Only the numbers, while one of them is being typed in.
function refreshPropValues() {
  const eid = app.selected;
  if (!eid) return;
  for (const input of $('props').querySelectorAll('input[data-key]')) {
    if (input !== document.activeElement) input.value = layoutHere()[eid][input.dataset.key];
  }
  const reset = $('reset-element');
  if (reset) reset.disabled = same(layoutHere()[eid], defaultsHere()[eid]);
  renderFeedback();
}

function renderStatus() {
  const s = $('status');
  if (app.saving) {
    s.textContent = 'Saving…';
    s.className = '';
  } else if (s.className === 'error') {
    // Keep a failed save visible until the next save attempt.
  } else if (dirty()) {
    s.textContent = 'Not saved';
    s.className = 'dirty';
  } else if (app.fileMissing) {
    s.textContent = 'No screens.json yet';
    s.className = '';
  } else if (app.fileNeedsUpdate) {
    s.textContent = 'Save to update layout items';
    s.className = 'dirty';
  } else if (s.className !== 'saved' && s.className !== 'error') {
    s.textContent = 'Saved';
    s.className = '';
  }
  $('undo').hidden = !app.undo.length;
  $('redo').hidden = !app.redo.length;
  $('revert').hidden = !dirty();
  $('save').disabled = app.saving || (!dirty() && !app.fileMissing && !app.fileNeedsUpdate);
}

function render({ keepPanel = false } = {}) {
  const focused = document.activeElement;
  const list = focused?.closest('#screens, #states, #element-list');
  const key = focused?.dataset?.focusKey;
  const propKey = focused?.closest('#props') ? focused.dataset.key : null;
  drawScreen();
  drawOverlay();
  renderScreens();
  renderStates();
  renderJourney();
  renderElementList();
  if (keepPanel) refreshPropValues();
  else renderProps();
  renderStatus();
  if (list && key) {
    [...list.querySelectorAll('button')].find((b) => b.dataset.focusKey === key)?.focus({ preventScroll: true });
  } else if (propKey && !keepPanel) {
    [...$('props').querySelectorAll('[data-key]')]
      .find((el) => el.dataset.key === propKey)?.focus({ preventScroll: true });
  }
}

// ── Choosing ──────────────────────────────────────────────────────────────

function chooseScreen(s, journey = false) {
  if (!s) return;
  if (!journey) {
    app.fromMenu = false;
    app.mode = s.menu ? 'navigate' : 'edit';
  }
  if (s.menu) app.menuValues[0] = s.large ? 'ON' : 'OFF';
  app.screen = s;
  app.selected = null;
  app.hover = null;
  localStorage.setItem('layout-editor-screen', s.id);
  findShownIn();
  render();
}

function setMode(mode) {
  clearTimeout(app.holdTimer);
  app.holdTimer = null;
  if (mode === 'navigate' && !app.screen.menu && !app.fromMenu) {
    const menu = MENUS[app.screen.large ? 1 : 0];
    app.stateByScreen[menu.id] = 'main';
    chooseScreen(menu, true);
  }
  app.mode = mode;
  app.hover = null;
  $('where').textContent = '';
  render();
  $('stage').focus({ preventScroll: true });
}

function chooseState(st) {
  app.stateByScreen[app.screen.id] = st.id;
  app.journeyMessage = '';
  findShownIn();
  render();
}

function navigate(action) {
  if (!app.screen.menu) {
    if (action === 'back' && app.fromMenu) {
      if (facts().recording) {
        app.stateByScreen[app.screen.id] = 'hint';
        app.journeyMessage = 'A recording must be stopped before going back. Hold Enter or Esc on the device.';
        render();
      } else {
        app.fromMenu = false;
        app.journeyMessage = '';
        chooseScreen(MENUS[app.screen.large ? 1 : 0], true);
      }
    } else if (action === 'enter' && app.fromMenu) {
      const recording = facts().recording;
      app.stateByScreen[app.screen.id] = recording ? 'hint' : 'rec';
      app.journeyMessage = recording ? 'Hold Enter to stop the sample recording.' : '';
      findShownIn();
      render();
    } else if (action === 'hold' && app.fromMenu && facts().recording) {
      app.stateByScreen[app.screen.id] = 'idle';
      app.journeyMessage = 'Sample recording stopped.';
      findShownIn();
      render();
    }
    return;
  }
  const menu = state().id;
  const items = MENU_ITEMS[menu];
  const i = app.menuSelection[menu];
  app.journeyMessage = '';
  if (action === 'up' || action === 'down') {
    app.menuSelection[menu] = (i + (action === 'up' ? -1 : 1) + items.length) % items.length;
  } else if (action === 'back') {
    if (menu === 'calibration') app.stateByScreen[app.screen.id] = 'options';
    else if (menu === 'options') app.stateByScreen[app.screen.id] = 'main';
    else app.journeyMessage = 'Already at the main menu.';
  } else if (action === 'enter' && menu === 'main') {
    if (i === 5) app.stateByScreen[app.screen.id] = 'options';
    else if (i < 2) {
      app.fromMenu = true;
      const id = (i === 0 ? 'gps_gsr' : 'gsr_only') + (app.screen.large ? '_large' : '');
      app.stateByScreen[id] = 'idle';
      chooseScreen(SCREENS.find((s) => s.id === id), true);
      return;
    } else app.journeyMessage = `${items[i]} is not simulated in this editor.`;
  } else if (['enter', 'left', 'right'].includes(action) && menu === 'options') {
    if (i === 5) {
      if (action !== 'enter') return;
      app.menuSelection.calibration = 0;
      app.stateByScreen[app.screen.id] = 'calibration';
    } else if (i === 0) {
      const target = MENUS[app.screen.large ? 0 : 1];
      app.menuValues[0] = target.large ? 'ON' : 'OFF';
      app.stateByScreen[target.id] = 'options';
      chooseScreen(target, true);
      return;
    } else {
      const choices = {
        1: ['PED', 'WRIST', 'VEHICLE', 'STATION', 'SEA', 'BIKE', 'FLIGHT'],
        2: ['AUTO', 'OFF'], 4: ['ON', 'OFF'], 6: ['ON', 'DIM'],
        7: ['20s', '60s', 'OFF'], 8: ['ON', 'OFF'], 10: ['OFF', 'ON'], 11: ['OFF', 'ON'],
      }[i];
      if (choices) {
        const direction = action === 'left' ? -1 : 1;
        app.menuValues[i] = choices[(choices.indexOf(app.menuValues[i]) + direction + choices.length) % choices.length];
      } else if (action === 'enter') app.journeyMessage = `${items[i]} is not simulated in this editor.`;
    }
  } else if (action === 'enter') {
    app.journeyMessage = `${items[i]} is not simulated in this editor.`;
  }
  findShownIn();
  render();
}

function selectFromList(eid) {
  app.mode = 'edit';
  app.selected = eid;
  const shown = new Set(app.regions.map((r) => r.id));
  const target = app.shownIn[eid];
  if (!shown.has(eid) && target) {
    if (target.index !== null) app.menuSelection[target.state.id] = target.index;
    chooseState(target.state);
  } else render();
}

// ── Mouse ─────────────────────────────────────────────────────────────────

function screenPoint(e) {
  const rect = $('overlay').getBoundingClientRect();
  return {
    px: (e.clientX - rect.left - MARGIN) / app.zoom,
    py: (e.clientY - rect.top - MARGIN) / app.zoom,
    pageX: e.clientX - rect.left,
    pageY: e.clientY - rect.top,
  };
}

function hitElement(px, py) {
  const inside = (r, pad) => px >= r.x - pad && px < r.x + r.w + pad && py >= r.y - pad && py < r.y + r.h + pad;
  for (const kind of ['text', 'box']) {
    for (let i = app.regions.length - 1; i >= 0; i--) {
      const r = app.regions[i];
      if (kindOf(r.id) === kind && inside(r, kind === 'text' ? 1 : 0)) return r.id;
    }
  }
  return null;
}

function hitHandle(pageX, pageY) {
  if (!app.selected || kindOf(app.selected) !== 'box') return null;
  const r = regionOf(app.selected);
  if (!r) return null;
  for (const [name, hx, hy] of handlesOf(r, app.zoom)) {
    if (Math.abs(pageX - hx) <= HANDLE && Math.abs(pageY - hy) <= HANDLE) return name;
  }
  return null;
}

const CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

function onMouseDown(e) {
  if (e.button !== 0) return;
  app.mode = 'edit';
  $('stage').focus({ preventScroll: true });
  const p = screenPoint(e);
  const handle = hitHandle(p.pageX, p.pageY);
  const eid = handle ? app.selected : hitElement(p.px, p.py);
  if (!eid) {
    app.selected = null;
    render();
    return;
  }
  app.selected = eid;
  const el = layoutHere()[eid];
  app.drag = {
    eid,
    handle,
    startX: p.px,
    startY: p.py,
    start: structuredClone(el),
    startLayout: JSON.stringify(app.layout),
    xKey: xKey(eid),
    pushed: false,
  };
  render();
  e.preventDefault();
}

function snapMove(eid, el, xk, alt) {
  app.guides = [];
  if (alt) return;
  const mid = W / 2;
  if (kindOf(eid) === 'text') {
    if (el.align === 'centre' && Math.abs(el[xk] - mid) <= SNAP) {
      el[xk] = mid;
      app.guides.push({ x: mid });
    }
    return;
  }
  const cx = el.x + el.w / 2;
  if (Math.abs(cx - mid) <= SNAP) {
    el.x = Math.round(mid - el.w / 2);
    app.guides.push({ x: mid });
  } else if (Math.abs(el.x) <= SNAP) {
    el.x = 0;
    app.guides.push({ x: 0 });
  } else if (Math.abs(el.x + el.w - W) <= SNAP) {
    el.x = W - el.w;
    app.guides.push({ x: W });
  }
  if (Math.abs(el.y) <= SNAP) {
    el.y = 0;
    app.guides.push({ y: 0 });
  } else if (Math.abs(el.y + el.h - H) <= SNAP) {
    el.y = H - el.h;
    app.guides.push({ y: H });
  }
}

function onMouseMove(e) {
  const p = screenPoint(e);
  const inScreen = p.px >= 0 && p.py >= 0 && p.px < W && p.py < H;
  const d = app.drag;
  if (!d) {
    if (app.mode !== 'edit') {
      $('overlay').style.cursor = 'pointer';
      return;
    }
    const handle = hitHandle(p.pageX, p.pageY);
    const over = handle ? app.selected : hitElement(p.px, p.py);
    $('overlay').style.cursor = handle ? CURSORS[handle] : over ? 'move' : 'default';
    if (over !== app.hover) {
      app.hover = over;
      drawOverlay();
    }
    $('where').textContent = inScreen
      ? `Pointer: ${Math.floor(p.px)} across, ${Math.floor(p.py)} down` +
        (over ? ` — ${app.screen.elements[over].label}` : '')
      : '';
    return;
  }
  const dx = Math.round(p.px - d.startX);
  const dy = Math.round(p.py - d.startY);
  const el = layoutHere()[d.eid];
  const before = JSON.stringify(el);
  const s = d.start;
  if (!d.handle) {
    el[d.xKey] = clampInt(s[d.xKey] + dx, -100, 340);
    el.y = clampInt(s.y + dy, -100, 235);
    snapMove(d.eid, el, d.xKey, e.altKey);
  } else {
    let { x, y, w, h } = s;
    if (d.handle.includes('w')) {
      const right = x + w;
      x = clampInt(x + dx, Math.max(-100, right - 240), Math.min(340, right - 1));
      w = right - x;
    }
    if (d.handle.includes('e')) w = clampInt(w + dx, 1, 240);
    if (d.handle.includes('n')) {
      const bottom = y + h;
      y = clampInt(y + dy, Math.max(-100, bottom - 135), Math.min(235, bottom - 1));
      h = bottom - y;
    }
    if (d.handle.includes('s')) h = clampInt(h + dy, 1, 135);
    const aspect = aspectOf(d.eid);
    if (aspect) {
      const horizontalOnly = 'ew'.includes(d.handle);
      const verticalOnly = 'ns'.includes(d.handle);
      const useWidth = horizontalOnly
        || (!verticalOnly && Math.abs(w - s.w) / s.w >= Math.abs(h - s.h) / s.h);
      const maxW = Math.min(240, Math.floor(135 * aspect));
      const maxH = Math.min(135, Math.floor(240 / aspect));
      if (useWidth) {
        w = clampInt(w, 1, maxW);
        h = clampInt(Math.round(w / aspect), 1, maxH);
        w = clampInt(Math.round(h * aspect), 1, maxW);
      } else {
        h = clampInt(h, 1, maxH);
        w = clampInt(Math.round(h * aspect), 1, maxW);
        h = clampInt(Math.round(w / aspect), 1, maxH);
      }
      x = d.handle.includes('w') ? s.x + s.w - w : x;
      y = d.handle.includes('n') ? s.y + s.h - h : y;
    }
    Object.assign(el, { x, y, w, h });
  }
  replaceElement(d.eid, el);
  if (JSON.stringify(el) !== before) {
    if (!d.pushed) {
      const now = JSON.stringify(app.layout);
      app.layout = JSON.parse(d.startLayout);
      pushUndo();
      app.layout = JSON.parse(now);
      d.pushed = true;
    }
    render({ keepPanel: true });
  } else {
    drawOverlay();
  }
  const cur = layoutHere()[d.eid];
  $('where').textContent = d.handle
    ? `${app.screen.elements[d.eid].label}: ${cur.w} × ${cur.h} at ${cur.x}, ${cur.y}`
    : `${app.screen.elements[d.eid].label}: ${cur[d.xKey]} across, ${cur.y} down`;
}

function onMouseUp() {
  if (!app.drag) return;
  app.drag = null;
  app.guides = [];
  render();
}

// ── Keys ──────────────────────────────────────────────────────────────────

function nudge(dx, dy) {
  const eid = app.selected;
  if (!eid || !regionOf(eid)) return;
  const el = layoutHere()[eid];
  const xk = xKey(eid);
  const now = Date.now();
  const key = `${app.screen.id}.${eid}.${xk}`;
  const x = clampInt(el[xk] + dx, -100, 340);
  const y = clampInt(el.y + dy, -100, 235);
  if (x === el[xk] && y === el.y) return;
  // A run of presses on the same thing is one step to undo.
  if (!app.lastNudge || app.lastNudge.key !== key || now - app.lastNudge.at > 1500) {
    pushUndo();
  }
  setElementFields(eid, { [xk]: x, y });
  app.lastNudge = { key, at: now };
  render();
}

function stepSize(dir) {
  const eid = app.selected;
  if (!eid || kindOf(eid) !== 'text') return;
  const el = layoutHere()[eid];
  const i = SIZES.indexOf(el.size) + dir;
  if (i < 0 || i >= SIZES.length) return;
  pushUndo();
  setElementFields(eid, { size: SIZES[i] });
  render();
}

function onKey(e) {
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
    return;
  }
  if (mod && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    if (e.shiftKey) doRedo();
    else doUndo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y' && !typing) {
    e.preventDefault();
    doRedo();
    return;
  }
  if (typing || mod) return;
  if (app.mode === 'navigate') {
    const actions = {
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
      Enter: 'enter', Escape: 'back', Backspace: 'back',
    };
    const action = actions[e.key];
    if (!action) return;
    const focused = document.activeElement;
    if (focused?.tagName === 'BUTTON' && (e.key === 'Enter' || !$('journey').contains(focused))) return;
    e.preventDefault();
    if (e.repeat) return;
    const recording = !app.screen.menu && app.fromMenu && facts().recording;
    navigate(action);
    if (recording && (action === 'enter' || action === 'back')) {
      clearTimeout(app.holdTimer);
      app.holdTimer = setTimeout(() => {
        app.holdTimer = null;
        if (app.mode !== 'navigate' || app.screen.menu || !app.fromMenu || !facts().recording) return;
        navigate('hold');
        if (action === 'back') navigate('back');
      }, 2000);
    }
    return;
  }
  const step = e.shiftKey ? 10 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const canEdit = document.activeElement?.tagName !== 'BUTTON' || $('element-list').contains(document.activeElement);
  if (moves[e.key] && app.selected && regionOf(app.selected) && canEdit) {
    e.preventDefault();
    nudge(...moves[e.key]);
  } else if ((e.key === '+' || e.key === '=') && canEdit) {
    stepSize(1);
  } else if ((e.key === '-' || e.key === '_') && canEdit) {
    stepSize(-1);
  } else if (e.key === 'Escape') {
    app.selected = null;
    render();
  }
}

// ── Undo, save ────────────────────────────────────────────────────────────

function doUndo() {
  if (!app.undo.length) return;
  app.redo.push(JSON.stringify(app.layout));
  app.lastNudge = null;
  restore(app.undo.pop());
}

function doRedo() {
  if (!app.redo.length) return;
  app.undo.push(JSON.stringify(app.layout));
  app.lastNudge = null;
  restore(app.redo.pop());
}

async function save() {
  if (app.saving) return;
  const s = $('status');
  const snapshot = JSON.stringify(app.layout);
  app.saving = true;
  s.textContent = 'Saving…';
  s.className = '';
  $('save').disabled = true;
  try {
    const res = await fetch('/api/layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: `{"screens":${snapshot}}`,
    });
    const reply = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(reply.error || `the editor said ${res.status}`);
    app.savedJson = snapshot;
    app.fileMissing = false;
    app.fileNeedsUpdate = false;
    s.textContent = 'Saved to screens.json';
    s.className = 'saved';
  } catch (err) {
    s.textContent = `Not saved: ${err.message.includes('fetch') ? 'is editor.py still running?' : err.message}`;
    s.className = 'error';
  }
  app.saving = false;
  renderStatus();
}

function revert() {
  if (!dirty()) return;
  if (!confirm('Throw away the changes since the last save?')) return;
  pushUndo();
  restore(app.savedJson);
}

// ── Start ─────────────────────────────────────────────────────────────────

async function start() {
  let fontsJson;
  let rules;
  let file;
  try {
    const get = async (url) => {
      const response = await fetch(url);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      return data;
    };
    [fontsJson, rules, file] = await Promise.all([
      get('/api/fonts'),
      get('/api/rules'),
      get('/api/layout'),
    ]);
  } catch (err) {
    const message = document.createElement('p');
    message.id = 'error';
    message.textContent = `Couldn't load the editor: ${err.message}. Is editor.py running?`;
    document.body.replaceChildren(message);
    return;
  }
  configureLayoutRules(rules);
  app.fonts = makeFonts(fontsJson);
  app.fileMissing = !file.screens || !Object.keys(file.screens).length;
  app.layout = mergeLayout(file.screens);
  app.fileNeedsUpdate = !app.fileMissing && layoutNeedsUpdate(file.screens);
  app.savedJson = JSON.stringify(app.layout);
  const fitZoom = () => {
    const main = document.querySelector('main');
    const style = getComputedStyle(main);
    const gutter = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    return clampInt(Math.floor((main.clientWidth - gutter - 2 * MARGIN) / W), 1, 6);
  };
  app.zoom = Number(localStorage.getItem('layout-editor-zoom')) || Math.min(fitZoom(), 4);
  $('zoom').value = String(app.zoom);
  app.screen = ALL_SCREENS.find((s) => s.id === localStorage.getItem('layout-editor-screen')) || MENUS[0];
  app.mode = app.screen.menu ? 'navigate' : 'edit';

  $('undo').addEventListener('click', doUndo);
  $('redo').addEventListener('click', doRedo);
  $('save').addEventListener('click', save);
  $('revert').addEventListener('click', revert);
  for (const mode of ['navigate', 'edit']) {
    $(`mode-${mode}`).addEventListener('click', () => setMode(mode));
  }
  for (const action of ['up', 'down', 'left', 'right', 'enter', 'hold', 'back']) {
    $(`nav-${action}`).addEventListener('click', () => {
      navigate(action);
      $('stage').focus({ preventScroll: true });
    });
  }
  $('long').addEventListener('change', (e) => {
    app.long = e.target.checked;
    findShownIn();
    render();
  });
  $('outlines').addEventListener('change', (e) => {
    app.outlines = e.target.checked;
    drawOverlay();
  });
  $('zoom').addEventListener('change', (e) => {
    app.zoom = Number(e.target.value);
    localStorage.setItem('layout-editor-zoom', String(app.zoom));
    render({ keepPanel: true });
  });
  $('zoom-fit').addEventListener('click', () => {
    app.zoom = fitZoom();
    $('zoom').value = String(app.zoom);
    localStorage.setItem('layout-editor-zoom', String(app.zoom));
    render({ keepPanel: true });
  });
  const ov = $('overlay');
  ov.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  ov.addEventListener('mouseleave', () => {
    if (app.drag) return;
    app.hover = null;
    $('where').textContent = '';
    drawOverlay();
  });
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', (e) => {
    if (['Enter', 'Escape', 'Backspace'].includes(e.key)) {
      clearTimeout(app.holdTimer);
      app.holdTimer = null;
    }
  });
  window.addEventListener('blur', () => {
    clearTimeout(app.holdTimer);
    app.holdTimer = null;
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty()) e.preventDefault();
  });

  findShownIn();
  render();
}

// For check/browser.mjs, which tests the page in Chrome.
window.layoutEditor = {
  show(screenId, stateId, long) {
    app.long = long;
    $('long').checked = long;
    app.stateByScreen[screenId] = stateId;
    const s = ALL_SCREENS.find((x) => x.id === screenId);
    if (s !== app.screen) chooseScreen(s);
    else {
      findShownIn();
      render();
    }
  },
  layout: () => structuredClone(app.layout),
  selected: () => app.selected,
  geometry() {
    const r = $('overlay').getBoundingClientRect();
    return { left: r.left, top: r.top, zoom: app.zoom, margin: MARGIN };
  },
  ready: start(),
};
