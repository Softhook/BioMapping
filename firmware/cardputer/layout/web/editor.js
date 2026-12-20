// The layout editor: shows one recording screen as the Cardputer draws it,
// and lets you move and resize what is on it. Save writes ../screens.json
// through editor.py.

import { makeFonts, Screen, W, H } from './gfx.js';
import { DEFAULTS, SCREENS, factsFor, mergeLayout } from './screens.js';

const SIZES = [0, 9, 12, 18, 24];
const SIZE_NAMES = { 0: 'Normal', 9: '9 point bold', 12: '12 point bold', 18: '18 point bold', 24: '24 point bold' };
const ALIGN_NAMES = { left: 'Left end', centre: 'Middle', right: 'Right end' };
const MARGIN = 28; // room around the screen for handles, in page pixels
const SNAP = 3; // screen pixels
const HANDLE = 7; // page pixels

const $ = (id) => document.getElementById(id);

const app = {
  fonts: null,
  layout: null,
  savedJson: '',
  fileMissing: false,
  screen: SCREENS[0],
  stateByScreen: {},
  long: false,
  zoom: 4,
  outlines: true,
  grid: false,
  selected: null,
  hover: null,
  regions: [],
  shownIn: {}, // element -> first state that shows it
  undo: [],
  redo: [],
  lastNudge: null,
  drag: null,
  guides: [],
};

// ── Helpers ───────────────────────────────────────────────────────────────

const layoutHere = () => app.layout[app.screen.id];
const defaultsHere = () => DEFAULTS[app.screen.id];
const kindOf = (eid) => app.screen.elements[eid]?.kind;
const state = () =>
  app.screen.states.find((s) => s.id === app.stateByScreen[app.screen.id]) || app.screen.states[0];
const facts = () => factsFor(state(), app.long);
const dirty = () => JSON.stringify(app.layout) !== app.savedJson;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clampInt = (v, lo, hi) => Math.min(Math.max(Math.round(v), lo), hi);

// Which x a drag or nudge changes: the reading's second position while
// recording, else x.
function xKey(eid) {
  const el = layoutHere()[eid];
  return 'x_rec' in el && facts().recording ? 'x_rec' : 'x';
}

function pushUndo() {
  app.undo.push(JSON.stringify(app.layout));
  if (app.undo.length > 300) app.undo.shift();
  app.redo = [];
  app.lastNudge = null;
}

function restore(json) {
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
    const { regions } = draw(app.screen, layoutHere(), factsFor(st, app.long));
    for (const r of regions) if (!(r.id in app.shownIn)) app.shownIn[r.id] = st;
  }
}

// ── Drawing ───────────────────────────────────────────────────────────────

const toPage = (v) => MARGIN + v * app.zoom;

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

function handlesOf(r) {
  const x0 = toPage(r.x);
  const y0 = toPage(r.y);
  const x1 = toPage(r.x + r.w);
  const y1 = toPage(r.y + r.h);
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  return [
    ['nw', x0, y0], ['n', xm, y0], ['ne', x1, y0], ['e', x1, ym],
    ['se', x1, y1], ['s', xm, y1], ['sw', x0, y1], ['w', x0, ym],
  ];
}

function drawOverlay() {
  const c = $('overlay');
  const dpr = window.devicePixelRatio || 1;
  const cw = W * app.zoom + 2 * MARGIN;
  const ch = H * app.zoom + 2 * MARGIN;
  c.width = cw * dpr;
  c.height = ch * dpr;
  c.style.width = `${cw}px`;
  c.style.height = `${ch}px`;
  $('stage').style.width = `${cw}px`;
  $('stage').style.height = `${ch}px`;
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);

  if (app.grid && app.zoom >= 3) {
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= W; x++) {
      ctx.moveTo(toPage(x) + 0.5, toPage(0));
      ctx.lineTo(toPage(x) + 0.5, toPage(H));
    }
    for (let y = 0; y <= H; y++) {
      ctx.moveTo(toPage(0), toPage(y) + 0.5);
      ctx.lineTo(toPage(W), toPage(y) + 0.5);
    }
    ctx.stroke();
  }

  const rect = (r) => [toPage(r.x) + 0.5, toPage(r.y) + 0.5, r.w * app.zoom - 1, r.h * app.zoom - 1];

  if (app.outlines) {
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (const r of app.regions) ctx.strokeRect(...rect(r));
    ctx.setLineDash([]);
  }

  if (app.hover && app.hover !== app.selected) {
    const r = regionOf(app.hover);
    if (r) {
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1;
      ctx.strokeRect(...rect(r));
    }
  }

  const sel = app.selected && regionOf(app.selected);
  if (sel) {
    const el = layoutHere()[app.selected];
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.strokeRect(toPage(sel.x), toPage(sel.y), sel.w * app.zoom, sel.h * app.zoom);
    if (kindOf(app.selected) === 'box') {
      ctx.fillStyle = '#22d3ee';
      for (const [, hx, hy] of handlesOf(sel)) {
        ctx.fillRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
      }
    } else {
      // The room it has before it gets smaller, and its anchor point.
      const x = el[xKey(app.selected)];
      const left = el.align === 'left' ? x : el.align === 'right' ? x - el.maxw : x - Math.floor(el.maxw / 2);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(34,211,238,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(toPage(left) + 0.5, toPage(sel.y) - 3.5, el.maxw * app.zoom, sel.h * app.zoom + 6);
      ctx.setLineDash([]);
      const ax = toPage(x + 0.5);
      const ay = toPage(el.y + 0.5);
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ax - 6, ay);
      ctx.lineTo(ax + 6, ay);
      ctx.moveTo(ax, ay - 6);
      ctx.lineTo(ax, ay + 6);
      ctx.stroke();
    }
  }

  ctx.strokeStyle = '#f472b6';
  ctx.lineWidth = 1;
  for (const g of app.guides) {
    ctx.beginPath();
    if (g.x !== undefined) {
      ctx.moveTo(toPage(g.x) + 0.5, 0);
      ctx.lineTo(toPage(g.x) + 0.5, H * app.zoom + 2 * MARGIN);
    } else {
      ctx.moveTo(0, toPage(g.y) + 0.5);
      ctx.lineTo(W * app.zoom + 2 * MARGIN, toPage(g.y) + 0.5);
    }
    ctx.stroke();
  }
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
  for (const s of SCREENS) {
    if (s.group !== group) {
      group = s.group;
      const g = document.createElement('div');
      g.className = 'group';
      g.textContent = group;
      box.append(g);
    }
    const b = button(s.title, () => chooseScreen(s), s === app.screen ? 'on' : '');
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
  const box = $('states');
  box.textContent = '';
  for (const st of app.screen.states) {
    box.append(button(st.label, () => chooseState(st), st === state() ? 'on' : ''));
  }
}

function renderElementList() {
  const box = $('element-list');
  box.textContent = '';
  const shown = new Set(app.regions.map((r) => r.id));
  for (const [eid, meta] of Object.entries(app.screen.elements)) {
    const cls = [eid === app.selected ? 'on' : '', shown.has(eid) ? '' : 'absent'].join(' ').trim();
    const b = button(meta.label, () => selectFromList(eid), cls);
    if (!shown.has(eid)) b.title = 'Not shown in this state';
    if (!same(layoutHere()[eid], defaultsHere()[eid])) {
      const m = document.createElement('span');
      m.className = 'moved';
      m.textContent = '•';
      m.title = 'Changed from the original layout';
      b.append(m);
    }
    box.append(b);
  }
}

function numberRow(label, eid, key, lo, hi, inUse = true) {
  const row = document.createElement('div');
  row.className = 'row' + (inUse ? ' inuse' : '');
  const l = document.createElement('label');
  l.textContent = label;
  const input = document.createElement('input');
  input.type = 'number';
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
    layoutHere()[eid][key] = clampInt(v, lo, hi);
    render({ keepPanel: true });
  });
  input.addEventListener('change', () => (input.value = layoutHere()[eid][key]));
  row.append(l, input);
  return row;
}

function selectRow(label, eid, key, options) {
  const row = document.createElement('div');
  row.className = 'row inuse';
  const l = document.createElement('label');
  l.textContent = label;
  const sel = document.createElement('select');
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
    layoutHere()[eid][key] = typeof layoutHere()[eid][key] === 'number' ? Number(v) : v;
    render();
  });
  row.append(l, sel);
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
    box.append(para('help', 'Click something on the screen, or in the list on the left, to change it.'));
    return;
  }
  const meta = app.screen.elements[eid];
  const el = layoutHere()[eid];
  const r = regionOf(eid);
  const title = document.createElement('h3');
  title.textContent = meta.label;
  title.style.margin = '0 0 4px';
  box.append(title, para('help', meta.help));

  if (!r) {
    const st = app.shownIn[eid];
    const note = para('note', st ? `Not shown in this state. It shows in “${st.label}”.` : 'Not shown in any of the sample states.');
    box.append(note);
    if (st) box.append(button(`Show “${st.label}”`, () => chooseState(st)));
    return;
  }

  if (meta.kind === 'box') {
    box.append(
      numberRow('Across (from the left)', eid, 'x', -100, 340),
      numberRow('Down (from the top)', eid, 'y', -100, 235),
      numberRow('Width', eid, 'w', 1, 240),
      numberRow('Height', eid, 'h', 1, 135),
    );
  } else {
    const k = xKey(eid);
    if ('x_rec' in el) {
      box.append(
        numberRow('Across, not recording', eid, 'x', -100, 340, k === 'x'),
        numberRow('Across, while recording', eid, 'x_rec', -100, 340, k === 'x_rec'),
      );
    } else {
      box.append(numberRow('Across (from the left)', eid, 'x', -100, 340));
    }
    box.append(
      numberRow('Down (middle of the letters)', eid, 'y', -100, 235),
      selectRow('Lined up by its', eid, 'align', Object.entries(ALIGN_NAMES)),
      selectRow('Biggest size', eid, 'size', SIZES.map((s) => [String(s), SIZE_NAMES[s]])),
      numberRow('Gets smaller if wider than', eid, 'maxw', 1, 240),
    );
    box.append(para('info', `Here it is ${SIZE_NAMES[r.pt].toLowerCase()} and ${r.w} pixels wide.`));
    if (r.pt < el.size) {
      box.append(para('note', `Too wide for ${SIZE_NAMES[el.size].toLowerCase()} here, so the Cardputer shows it smaller.`));
    }
  }
  if (r.x < 0 || r.y < 0 || r.x + r.w > W || r.y + r.h > H) {
    box.append(para('note', 'Part of it is off the edge of the screen.'));
  }
  const actions = document.createElement('div');
  actions.className = 'actions';
  const def = defaultsHere()[eid];
  const reset = button('Back to the original layout', () => {
    pushUndo();
    layoutHere()[eid] = structuredClone(def);
    render();
  });
  reset.disabled = same(el, def);
  actions.append(reset);
  box.append(actions);
}

// Only the numbers, while one of them is being typed in.
function refreshPropValues() {
  const eid = app.selected;
  if (!eid) return;
  for (const input of $('props').querySelectorAll('input[data-key]')) {
    if (input !== document.activeElement) input.value = layoutHere()[eid][input.dataset.key];
  }
}

function renderStatus() {
  const s = $('status');
  if (dirty()) {
    s.textContent = 'Not saved';
    s.className = 'dirty';
  } else if (app.fileMissing) {
    s.textContent = 'No screens.json yet';
    s.className = '';
  } else if (s.className !== 'saved' && s.className !== 'error') {
    s.textContent = 'Saved';
    s.className = '';
  }
  $('undo').disabled = !app.undo.length;
  $('redo').disabled = !app.redo.length;
  $('revert').disabled = !dirty();
}

function render({ keepPanel = false } = {}) {
  drawScreen();
  drawOverlay();
  renderScreens();
  renderStates();
  renderElementList();
  if (keepPanel) refreshPropValues();
  else renderProps();
  renderStatus();
}

// ── Choosing ──────────────────────────────────────────────────────────────

function chooseScreen(s) {
  app.screen = s;
  app.selected = null;
  app.hover = null;
  localStorage.setItem('layout-editor-screen', s.id);
  findShownIn();
  render();
}

function chooseState(st) {
  app.stateByScreen[app.screen.id] = st.id;
  render();
}

function selectFromList(eid) {
  app.selected = eid;
  const shown = new Set(app.regions.map((r) => r.id));
  if (!shown.has(eid) && app.shownIn[eid]) chooseState(app.shownIn[eid]);
  else render();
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
  for (const [name, hx, hy] of handlesOf(r)) {
    if (Math.abs(pageX - hx) <= HANDLE && Math.abs(pageY - hy) <= HANDLE) return name;
  }
  return null;
}

const CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

function onMouseDown(e) {
  if (e.button !== 0) return;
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
      const nx = Math.min(x + dx, x + w - 1);
      w += x - nx;
      x = nx;
    }
    if (d.handle.includes('e')) w = Math.max(1, w + dx);
    if (d.handle.includes('n')) {
      const ny = Math.min(y + dy, y + h - 1);
      h += y - ny;
      y = ny;
    }
    if (d.handle.includes('s')) h = Math.max(1, h + dy);
    Object.assign(el, { x, y, w: Math.min(w, 340), h: Math.min(h, 235) });
  }
  if (JSON.stringify(el) !== before) {
    if (!d.pushed) {
      // The undo point is the element as it was when the drag started.
      const now = structuredClone(el);
      layoutHere()[d.eid] = structuredClone(d.start);
      pushUndo();
      layoutHere()[d.eid] = now;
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
  const key = `${app.screen.id}.${eid}`;
  // A run of presses on the same thing is one step to undo.
  if (!app.lastNudge || app.lastNudge.key !== key || now - app.lastNudge.at > 1500) {
    pushUndo();
  }
  el[xk] = clampInt(el[xk] + dx, -100, 340);
  el.y = clampInt(el.y + dy, -100, 235);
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
  el.size = SIZES[i];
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
  const step = e.shiftKey ? 10 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[e.key]) {
    e.preventDefault();
    nudge(...moves[e.key]);
  } else if (e.key === '+' || e.key === '=') {
    stepSize(1);
  } else if (e.key === '-' || e.key === '_') {
    stepSize(-1);
  } else if (e.key === 'Escape') {
    app.selected = null;
    render();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const ids = app.regions.map((r) => r.id);
    if (!ids.length) return;
    const i = ids.indexOf(app.selected);
    app.selected = ids[(i + (e.shiftKey ? -1 : 1) + ids.length) % ids.length];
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
  const s = $('status');
  s.textContent = 'Saving…';
  s.className = '';
  try {
    const res = await fetch('/api/layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screens: app.layout }),
    });
    const reply = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(reply.error || `the editor said ${res.status}`);
    app.savedJson = JSON.stringify(app.layout);
    app.fileMissing = false;
    s.textContent = 'Saved to screens.json';
    s.className = 'saved';
  } catch (err) {
    s.textContent = `Not saved: ${err.message.includes('fetch') ? 'is editor.py still running?' : err.message}`;
    s.className = 'error';
  }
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
  let file;
  try {
    [fontsJson, file] = await Promise.all([
      fetch('/api/fonts').then((r) => r.json()),
      fetch('/api/layout').then((r) => r.json()),
    ]);
  } catch (err) {
    document.body.innerHTML = `<p id="error">Couldn't load the editor: ${err.message}. Is editor.py running?</p>`;
    return;
  }
  app.fonts = makeFonts(fontsJson);
  app.fileMissing = !file.screens || !Object.keys(file.screens).length;
  app.layout = mergeLayout(file.screens);
  app.savedJson = JSON.stringify(app.layout);
  app.zoom = Number(localStorage.getItem('layout-editor-zoom')) || 4;
  $('zoom').value = String(app.zoom);
  app.screen = SCREENS.find((s) => s.id === localStorage.getItem('layout-editor-screen')) || SCREENS[0];

  $('undo').addEventListener('click', doUndo);
  $('redo').addEventListener('click', doRedo);
  $('save').addEventListener('click', save);
  $('revert').addEventListener('click', revert);
  $('long').addEventListener('change', (e) => {
    app.long = e.target.checked;
    findShownIn();
    render();
  });
  $('outlines').addEventListener('change', (e) => {
    app.outlines = e.target.checked;
    drawOverlay();
  });
  $('grid').addEventListener('change', (e) => {
    app.grid = e.target.checked;
    drawOverlay();
  });
  $('zoom').addEventListener('change', (e) => {
    app.zoom = Number(e.target.value);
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
    const s = SCREENS.find((x) => x.id === screenId);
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
