// The Cardputer's recording screens: what is on each one, where it sits
// (the layout), and how each is drawn.
//
// Each screen's draw() follows the firmware's step by step
// (cardputer/src/screen_cardputer.cpp: draw_normal(), draw_gps_gsr_large(),
// draw_gsr_only_large()), with the positions and sizes from the layout, as
// there: a change to one needs the same change to the other. `facts` are
// the readings and what is happening (recording, cuffs off...), from
// STATES.
//
// The numbers in DEFAULTS are the original layout, which "Back to the
// original layout" puts back. The layout file (../screens.json) overrides
// them.

import { COL } from './gfx.js';
import { MENU_DEFAULTS } from './menus.js';

const GRAPH_N = 126; // samples across the graph (core/biomap_types.h)
const TICK_HZ = 10;
const SCREEN_REDRAW_EVERY = 5;
const ARMED_START_HACC_M = 10; // armed_start.h: green at this accuracy or better
const GPS_ACCURACY_MAX_M = 50; // biomap_screen.h: no usable figure at or above this

const f32 = Math.fround;

// lroundf(): halves away from zero.
const lroundf = (v) => (v < 0 ? -Math.round(-v) : Math.round(v));

// ── A sample GSR wave: two responses on a slow sway ───────────────────────
// Whole numbers, so the check's reference program gets exactly the same.
export const SAMPLE_WAVE = [
  -29, -27, -24, -22, -20, -18, -16, -14, -13, -11, -10, -9, -8, -7, -7, -6, -6, -7,
  -7, -7, -8, -9, -9, -9, -8, -6, -2, 5, 13, 23, 34, 44, 53, 58, 58, 54,
  44, 32, 17, 2, -12, -23, -33, -40, -44, -47, -49, -50, -51, -51, -50, -50, -49, -47,
  -46, -45, -43, -41, -39, -37, -35, -33, -31, -28, -26, -24, -22, -20, -18, -16, -14, -12,
  -11, -10, -9, -8, -7, -6, -5, -4, -3, -1, 1, 5, 9, 15, 21, 28, 35, 41,
  45, 47, 47, 43, 37, 28, 18, 7, -3, -13, -22, -29, -35, -40, -44, -46, -48, -50,
  -50, -51, -51, -51, -51, -50, -49, -48, -47, -46, -44, -43, -41, -39, -37, -35, -33, -30,
];

// ── Sample states ─────────────────────────────────────────────────────────

const BASE = {
  gsr: true, // the GSR board answers
  cuffs: true, // the finger cuffs are on
  gps_fix: true,
  hacc: 4.2, // GPS accuracy, metres
  ns: 4321, // the skin reading
  ticks: 7230, // recording time: 12 min 3 s
  recording: false,
  armed: false,
  retrying: false, // a card write is being retried
  sd_error: false, // the card failed and the recording stopped
  hold: 'none', // 'hint' or 'holding': the hold-to-stop bar
  progress: 0.4, // how far through holding to stop
  zoom: 1.0,
  level: 0, // graph time scale: 0 = 12 s across
  samples: SAMPLE_WAVE,
};

// "Long text": the widest each changing text gets, to check it still fits.
const LONG = { hacc: 48.6, ns: 45210, ticks: 37230, level: 4 };

const ST = {
  rec: { label: 'Recording', facts: { recording: true } },
  idle: { label: 'Not recording', facts: {} },
  armed: { label: 'Armed (waiting for GPS)', facts: { armed: true, hacc: 18.3 } },
  cuffs: { label: 'Finger cuffs off', facts: { recording: true, cuffs: false } },
  nofix: { label: 'No GPS fix', facts: { recording: true, gps_fix: false } },
  retry: { label: 'Card write retrying', facts: { recording: true, retrying: true } },
  sd: { label: 'SD card error', facts: { sd_error: true } },
  hint: { label: 'Stop hint', facts: { recording: true, hold: 'hint' } },
  holding: { label: 'Holding to stop', facts: { recording: true, hold: 'holding' } },
};

function states(...ids) {
  return ids.map((id) => ({ id, label: ST[id].label, facts: ST[id].facts }));
}

export function factsFor(state, long) {
  return { ...BASE, ...state.facts, ...(long ? LONG : {}) };
}

// ── Texts, as the firmware writes them ────────────────────────────────────

// screen_gps_accuracy_m(): the module's own estimate, or "none".
const gpsAccuracy = (f) => (f32(f.hacc) < GPS_ACCURACY_MAX_M ? f32(f.hacc) : 999);

const nsText = (f) => `${f32(f.ns).toFixed(0)} nS`;
const zoomText = (f) => `${f32(f.zoom).toFixed(1)}x`;

// render_gps_badge().
function gpsBadge(f) {
  if (!f.gps_fix) return 'No fix';
  const m = gpsAccuracy(f);
  return m < GPS_ACCURACY_MAX_M ? `${m.toFixed(1)}m` : '3D Fix';
}

// gps_text() in screen_cardputer.cpp: the text and its colour.
function gpsLine(f) {
  if (!f.gps_fix) return ['No GPS fix', COL.RED];
  const m = gpsAccuracy(f);
  const col = m <= ARMED_START_HACC_M ? COL.GREEN : COL.YELLOW;
  if (m >= GPS_ACCURACY_MAX_M) return ['GPS fix', col];
  return [`GPS ${m.toFixed(0)} m`, col];
}

// screen_time_span_text(): how much time the graph spans.
function spanText(f) {
  const t = Math.trunc((GRAPH_N * (1 << f.level)) / TICK_HZ);
  return t >= 60 ? `${Math.trunc(t / 60)}m${t % 60}s` : `${t}s`;
}

// render_elapsed(): "45s", "12m", "1h02m".
function elapsedShort(f) {
  const s = Math.trunc(f.ticks / TICK_HZ);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.trunc(s / 60)}m`;
  return `${Math.trunc(s / 3600)}h${String(Math.trunc((s % 3600) / 60)).padStart(2, '0')}m`;
}

// format_elapsed(): "4:05", "12:34", "1:02:03".
function elapsedLong(f) {
  const s = Math.trunc(f.ticks / TICK_HZ);
  const p2 = (v) => String(v).padStart(2, '0');
  if (s < 3600) return `${Math.trunc(s / 60)}:${p2(s % 60)}`;
  return `${Math.trunc(s / 3600)}:${p2(Math.trunc(s / 60) % 60)}:${p2(s % 60)}`;
}

// ── Drawing pieces ────────────────────────────────────────────────────────

// Draws a text element and notes where it went, for the editor.
function text(g, out, id, el, str, col, extra = {}) {
  const r = g.largeText(str, col, el.x + (extra.dx || 0), el.y, el.size, extra.maxw ?? el.maxw, el.align);
  out.push({ id, x: r.left, y: r.top, w: r.w, h: r.h, pt: r.pt });
  return r;
}

function box(g, out, id, el, col) {
  g.fillRect(el.x, el.y, el.w, el.h, col);
  out.push({ id, x: el.x, y: el.y, w: el.w, h: el.h });
}

function recordingMark(g, out, L, f) {
  if (!f.retrying || Math.floor(f.ticks / SCREEN_REDRAW_EVERY) % 2 === 0) {
    box(g, out, 'mark', L.mark, f.retrying ? COL.ORANGE : COL.RED);
  }
}

// draw_graph(): the frame, faint lines, 10-second marks above it, and the
// smooth curve. Floating point one step at a time (f32), as the Cardputer
// does it. Smaller than GRAPH_MIN_PX either way, only the frame.
const GRAPH_MIN_PX = 8;

function graph(g, out, id, el, f, visible) {
  const { x: gx, y: gy, w: gw, h: gh } = el;
  if (gw >= GRAPH_MIN_PX && gh >= GRAPH_MIN_PX) graphInside(g, gx, gy, gw, gh, f, visible);
  g.drawRect(gx, gy, gw, gh, COL.FRAME);
  const top = Math.max(gy - 5, 0);
  out.push({ id, x: gx, y: top, w: gw, h: gh + gy - top });
}

function graphInside(g, gx, gy, gw, gh, f, visible) {
  const y0 = gy + 2;
  const y1 = gy + gh - 3;
  const cy = Math.floor((y0 + y1) / 2);
  const COL_ZERO_LINE = 0x2124;
  const COL_GLOW = 0x0451;
  const COL_CURVE = 0x3fff;

  const qh = Math.trunc((y1 - y0) / 4);
  g.hline(gx + 1, cy - qh, gw - 2, COL.GRID);
  g.hline(gx + 1, cy + qh, gw - 2, COL.GRID);
  g.dashedHline(gx + 4, gx + gw - 2, cy, COL_ZERO_LINE);

  // The marks, with the graph just stepped (no glide), as in the check.
  const n = GRAPH_N;
  const div = 1 << f.level;
  const phase = 0;
  const samplesPerNotch = f32((10 * TICK_HZ) / div);
  if (samplesPerNotch > 2) {
    const pxPerSample = f32(f32(gw - 3) / f32(n - 2));
    const pxPerNotch = f32(samplesPerNotch * pxPerSample);
    const ageSamples = 0;
    const right = f32(gx + gw - 2);
    let xf = f32(right + f32(f32(f32(1 - ageSamples) - phase) * pxPerSample));
    const notchTop = gy >= 5 ? gy - 5 : 0;
    for (; xf > f32(gx + 2); xf = f32(xf - pxPerNotch)) {
      if (xf > right) continue;
      g.vline(Math.trunc(f32(xf + 0.5)), notchTop, gy - notchTop, COL.DARKGREY);
    }
  }

  if (visible) {
    const s = f.samples;
    const filt = new Array(n);
    for (let i = 0; i < n; i++) {
      if (i === 0) filt[i] = f32(f32(0.75 * s[0]) + f32(0.25 * s[1]));
      else if (i === n - 1) filt[i] = f32(f32(0.25 * s[n - 2]) + f32(0.75 * s[n - 1]));
      else filt[i] = f32(f32(f32(0.25 * s[i - 1]) + f32(0.5 * s[i])) + f32(0.25 * s[i + 1]));
    }
    const scale = f32(f32(f.zoom) * f32(f32(Math.trunc((y1 - y0) / 2) - 2) / 100));
    const plotW = gw - 2;
    let prevY = cy;
    for (let px = 0; px < plotW; px++) {
      const u = f32(f32(f32(px / (plotW - 1)) * (n - 2)) + phase);
      let idx = Math.trunc(u);
      let t = f32(u - idx);
      if (idx < 0) {
        idx = 0;
        t = 0;
      }
      if (idx > n - 2) {
        idx = n - 2;
        t = 1;
      }
      const p0 = filt[idx > 0 ? idx - 1 : 0];
      const p1 = filt[idx];
      const p2 = filt[idx + 1];
      const p3 = filt[idx + 2 < n ? idx + 2 : n - 1];
      const val = f32(catmullRom(p0, p1, p2, p3, t) * scale);
      const yCur = Math.min(Math.max(lroundf(f32(cy - val)), y0), y1);
      if (px === 0) prevY = yCur;
      g.glowSpan(gx + 1 + px, prevY, yCur, y0, y1, COL_CURVE, COL_GLOW);
      prevY = yCur;
    }
  }
}

// catmull_rom() in single precision, left to right.
function catmullRom(p0, p1, p2, p3, t) {
  const t2 = f32(t * t);
  const t3 = f32(t2 * t);
  const a = f32(2 * p1);
  const b = f32(f32(-p0 + p2) * t);
  const c = f32(f32(f32(f32(f32(2 * p0) - f32(5 * p1)) + f32(4 * p2)) - p3) * t2);
  const d = f32(f32(f32(f32(-p0 + f32(3 * p1)) - f32(3 * p2)) + p3) * t3);
  return f32(0.5 * f32(f32(f32(a + b) + c) + d));
}

// screen_cardputer_draw_hold(): the bar along the bottom while stopping.
// The editor shows the recording modes' words; Live Stream says "Hold Esc
// to stop" instead.
function holdBar(g, out, L, f) {
  if (f.hold === 'none') return;
  const holding = f.hold === 'holding';
  const b = L.hold_bar;
  g.fillRect(b.x, b.y, b.w, b.h, COL.FOOTER_BG);
  if (holding) {
    const w = Math.min(Math.max(lroundf(f32(f32(f.progress) * b.w)), 0), b.w);
    g.fillRect(b.x, b.y, w, b.h, COL.RED);
  }
  g.hline(b.x, b.y, b.w, holding ? COL.RED : COL.YELLOW);
  out.push({ id: 'hold_bar', x: b.x, y: b.y, w: b.w, h: b.h });
  text(g, out, 'hold_text', L.hold_text, holding ? 'Keep holding to stop' : 'Hold Enter or Esc to stop',
    holding ? COL.WHITE : COL.YELLOW);
}

// ── The normal screens: draw_normal() ─────────────────────────────────────

function drawNormal(g, L, f, gpsMode) {
  const out = [];
  g.fill(COL.BLACK);
  const visible = f.gsr && f.cuffs;
  graph(g, out, 'graph', L.graph, f, visible);
  if (visible) text(g, out, 'zoom', L.zoom, zoomText(f), COL.LIGHTGREY);
  if (f.gsr) {
    if (visible) {
      if (gpsMode) text(g, out, 'gps', L.gps, gpsBadge(f), COL.WHITE);
      else text(g, out, 'span', L.span, spanText(f), COL.WHITE);
      const r = L.reading;
      text(g, out, 'reading', r, nsText(f), COL.WHITE, { dx: (f.recording ? r.x_rec : r.x) - r.x });
    } else {
      text(g, out, 'cuffs1', L.cuffs1, 'Finger cuffs', COL.WHITE);
      text(g, out, 'cuffs2', L.cuffs2, 'disconnected', COL.WHITE);
    }
  }
  if (f.recording) {
    text(g, out, 'time', L.time, elapsedShort(f), COL.WHITE);
    recordingMark(g, out, L, f);
  }
  if (f.sd_error) {
    box(g, out, 'sd_band', L.sd_band, COL.RED);
    text(g, out, 'sd_text', L.sd_text, 'REC STOPPED - SD ERROR', COL.WHITE);
  }
  if (gpsMode && f.armed) {
    box(g, out, 'armed_bar', L.armed_bar, COL.YELLOW);
    text(g, out, 'armed_text', L.armed_text, 'ARMED: records when GPS ready', COL.BLACK);
  }
  holdBar(g, out, L, f);
  return out;
}

// ── Large Interface: draw_gps_gsr_large() ─────────────────────────────────

function drawGpsGsrLarge(g, L, f) {
  const out = [];
  g.fill(COL.BLACK);
  let bandBg = COL.HEADER_BG;
  let bandFg = COL.LIGHTGREY;
  let band = 'Not recording';
  if (f.sd_error) {
    bandBg = COL.RED;
    bandFg = COL.WHITE;
    band = 'SD ERROR';
  } else if (f.recording) {
    bandBg = f.retrying ? COL.ORANGE : COL.RED;
    bandFg = COL.WHITE;
    band = 'RECORDING';
  } else if (f.armed) {
    bandBg = COL.YELLOW;
    bandFg = COL.BLACK;
    band = 'ARMED';
  }
  box(g, out, 'band', L.band, bandBg);
  text(g, out, 'status', L.status, band, bandFg);

  if (f.recording) text(g, out, 'time', L.time, elapsedLong(f), COL.WHITE);
  else if (f.sd_error) text(g, out, 'message', L.message, 'Recording stopped', COL.WHITE);
  else if (f.armed) text(g, out, 'message', L.message, 'Waiting for GPS', COL.WHITE);
  else text(g, out, 'message', L.message, 'Enter: record', COL.LIGHTGREY);

  const [gps, gpsCol] = gpsLine(f);
  text(g, out, 'gps', L.gps, gps, gpsCol);
  if (f.gsr && !f.cuffs) text(g, out, 'cuffs', L.cuffs, 'Finger cuffs off', COL.RED);
  holdBar(g, out, L, f);
  return out;
}

// ── Large Interface: draw_gsr_only_large() ────────────────────────────────

function drawGsrOnlyLarge(g, L, f) {
  const out = [];
  g.fill(COL.BLACK);
  const visible = f.gsr && f.cuffs;
  graph(g, out, 'graph', L.graph, f, visible);
  if (visible) {
    text(g, out, 'zoom', L.zoom, zoomText(f), COL.LIGHTGREY);
    text(g, out, 'span', L.span, spanText(f), COL.MUTED);
  } else if (f.gsr) {
    text(g, out, 'cuffs1', L.cuffs1, 'Finger cuffs', COL.YELLOW);
    text(g, out, 'cuffs2', L.cuffs2, 'disconnected', COL.YELLOW);
  }
  if (f.sd_error) {
    box(g, out, 'sd_band', L.sd_band, COL.RED);
    text(g, out, 'sd_text', L.sd_text, 'SD ERROR: stopped', COL.WHITE);
  } else {
    let time;
    if (f.recording) {
      time = text(g, out, 'time', L.time, elapsedLong(f), COL.WHITE);
      recordingMark(g, out, L, f);
    }
    if (visible) {
      let maxw = L.reading.maxw;
      if (f.recording && L.reading.align === 'left') {
        const r = g.measureLargeText(nsText(f), L.reading.x, L.reading.y,
          L.reading.size, maxw, L.reading.align);
        for (const obstacle of [
          { x: time.left, y: time.top, h: time.h },
          L.mark,
        ]) {
          if (r.top < obstacle.y + obstacle.h && obstacle.y < r.top + r.h && obstacle.x > L.reading.x) {
            maxw = Math.min(maxw, obstacle.x - L.reading.x - 4);
          }
        }
      }
      text(g, out, 'reading', L.reading, nsText(f), COL.WHITE, { maxw });
    }
  }
  holdBar(g, out, L, f);
  return out;
}

// ── The four screens ──────────────────────────────────────────────────────
// Each element: `kind` 'box' or 'text', a name, and a line of help. Text
// elements have x, y (the middle of the capital letters), align (where x
// is: the left end, middle or right end), size (biggest size: 0 = normal,
// 9, 12, 18 or 24 point bold; it drops a size, down to normal, when the
// text is wider than maxw) and maxw.

const T = (label, help, extra = {}) => ({ kind: 'text', label, help, ...extra });
const B = (label, help, aspect = null, extra = {}) => ({ kind: 'box', label, help, aspect, ...extra });
const SQUARE = (label, help, extra = {}) => B(label, help, 1, extra);
let sharedRules = [];

export function configureLayoutRules(data) {
  if (!Array.isArray(data?.groups)) throw new Error('layout rules have no groups');
  sharedRules = data.groups;
}

export function sharedRulesFor(screenId, eid) {
  return sharedRules.filter((rule) =>
    rule.items.some(([sid, itemId]) => sid === screenId && itemId === eid));
}

const HOLD_ELEMENTS = {
  hold_bar: B('Stop bar', 'The bar along the bottom while stopping a recording.'),
  hold_text: T('Stop bar words', '"Hold Enter or Esc to stop", or "Keep holding to stop".'),
};

export const SCREENS = [
  {
    id: 'gps_gsr',
    title: 'GPS + GSR',
    group: 'Normal',
    mode: 'gps_gsr',
    large: false,
    draw: (g, L, f) => drawNormal(g, L, f, true),
    states: states('rec', 'idle', 'armed', 'cuffs', 'nofix', 'retry', 'sd', 'hint', 'holding'),
    elements: {
      graph: B('GSR graph', 'The live graph. Its 10-second marks sit just above it.'),
      zoom: T('Zoom', 'How far the graph is zoomed in.'),
      gps: T('GPS accuracy', 'How close the GPS position is, in metres. It shares its slot with Graph time span.'),
      reading: T('Skin reading', 'The reading in nS. It has a second position while recording, to make room for the red square.'),
      time: T('Recording time', 'How long it has been recording.'),
      mark: SQUARE('Recording square', 'Red while recording. Orange and blinking while a card write is retried.'),
      cuffs1: T('Cuffs off, line 1', 'Shown instead of the graph when the finger cuffs are off.'),
      cuffs2: T('Cuffs off, line 2', 'Shown instead of the graph when the finger cuffs are off.'),
      sd_band: B('SD error band', 'Covers the top when the card fails and the recording stops.'),
      sd_text: T('SD error words', 'The words on the SD error band.'),
      armed_bar: B('Armed bar', 'Along the bottom when a recording waits for the GPS.'),
      armed_text: T('Armed bar words', 'The words on the armed bar.'),
      ...HOLD_ELEMENTS,
    },
  },
  {
    id: 'gsr_only',
    title: 'GSR Only',
    group: 'Normal',
    mode: 'gsr_only',
    large: false,
    draw: (g, L, f) => drawNormal(g, L, f, false),
    states: states('rec', 'idle', 'cuffs', 'retry', 'sd', 'hint', 'holding'),
    elements: {
      graph: B('GSR graph', 'The live graph. Its 10-second marks sit just above it.'),
      zoom: T('Zoom', 'How far the graph is zoomed in.'),
      span: T('Graph time span', 'How much time the graph shows, side to side. It shares its slot with GPS accuracy.'),
      reading: T('Skin reading', 'The reading in nS. It has a second position while recording, to make room for the red square.'),
      time: T('Recording time', 'How long it has been recording.'),
      mark: SQUARE('Recording square', 'Red while recording. Orange and blinking while a card write is retried.'),
      cuffs1: T('Cuffs off, line 1', 'Shown instead of the graph when the finger cuffs are off.'),
      cuffs2: T('Cuffs off, line 2', 'Shown instead of the graph when the finger cuffs are off.'),
      sd_band: B('SD error band', 'Covers the top when the card fails and the recording stops.'),
      sd_text: T('SD error words', 'The words on the SD error band.'),
      ...HOLD_ELEMENTS,
    },
  },
  {
    id: 'gps_gsr_large',
    title: 'GPS + GSR',
    group: 'Large Interface',
    mode: 'gps_gsr',
    large: true,
    draw: drawGpsGsrLarge,
    states: states('rec', 'idle', 'armed', 'cuffs', 'nofix', 'retry', 'sd', 'hint', 'holding'),
    elements: {
      band: B('Top band', 'Red while recording, yellow when armed, dark blue when not recording.'),
      status: T('Band words', '"RECORDING", "ARMED", "Not recording" or "SD ERROR".'),
      time: T('Recording time', 'How long it has been recording.'),
      message: T('Message', 'In place of the time when not recording: "Enter: record", "Waiting for GPS" or "Recording stopped".'),
      gps: T('GPS line', 'How close the GPS position is: green at 10 m or better.'),
      cuffs: T('Cuffs off warning', 'Shown when the finger cuffs are off.'),
      ...HOLD_ELEMENTS,
    },
  },
  {
    id: 'gsr_only_large',
    title: 'GSR Only',
    group: 'Large Interface',
    mode: 'gsr_only',
    large: true,
    draw: drawGsrOnlyLarge,
    states: states('rec', 'idle', 'cuffs', 'retry', 'sd', 'hint', 'holding'),
    elements: {
      graph: B('GSR graph', 'The live graph. Its 10-second marks sit just above it.'),
      zoom: T('Zoom', 'How far the graph is zoomed in.'),
      span: T('Graph time span', 'How much time the graph shows, side to side.'),
      reading: T('Skin reading', 'The reading in nS. Left-aligned text shrinks when needed to make room for the recording time and square.'),
      time: T('Recording time', 'How long it has been recording.'),
      mark: SQUARE('Recording square', 'Red while recording. Orange and blinking while a card write is retried.'),
      cuffs1: T('Cuffs off, line 1', 'Shown instead of the graph when the finger cuffs are off.'),
      cuffs2: T('Cuffs off, line 2', 'Shown instead of the graph when the finger cuffs are off.'),
      sd_band: B('SD error band', 'Covers the top when the card fails and the recording stops.'),
      sd_text: T('SD error words', 'The words on the SD error band.'),
      ...HOLD_ELEMENTS,
    },
  },
];

// ── The original layout ───────────────────────────────────────────────────

const t = (x, y, align, size, maxw) => ({ x, y, align, size, maxw });
const b = (x, y, w, h) => ({ x, y, w, h });

const HOLD_NORMAL = { hold_bar: b(0, 113, 240, 22), hold_text: t(120, 124, 'centre', 0, 232) };
const HOLD_LARGE = { hold_bar: b(0, 113, 240, 22), hold_text: t(120, 124, 'centre', 9, 232) };

export const DEFAULTS = {
  ...MENU_DEFAULTS,
  gps_gsr: {
    graph: b(0, 34, 240, 101),
    zoom: t(5, 125, 'left', 0, 80),
    gps: t(2, 15, 'left', 0, 80),
    reading: { ...t(235, 15, 'right', 0, 120), x_rec: 216 },
    time: t(98, 15, 'centre', 0, 80),
    mark: b(221, 2, 17, 17),
    cuffs1: t(119, 70, 'centre', 0, 232),
    cuffs2: t(120, 89, 'centre', 0, 232),
    sd_band: b(0, 0, 240, 23),
    sd_text: t(4, 13, 'left', 0, 232),
    armed_bar: b(0, 113, 240, 22),
    armed_text: t(119, 124, 'centre', 0, 232),
    ...HOLD_NORMAL,
  },
  gsr_only: {
    graph: b(0, 34, 240, 101),
    zoom: t(5, 125, 'left', 0, 80),
    span: t(2, 15, 'left', 0, 80),
    reading: { ...t(235, 15, 'right', 0, 120), x_rec: 216 },
    time: t(98, 15, 'centre', 0, 80),
    mark: b(221, 2, 17, 17),
    cuffs1: t(119, 70, 'centre', 0, 232),
    cuffs2: t(120, 89, 'centre', 0, 232),
    sd_band: b(0, 0, 240, 23),
    sd_text: t(4, 13, 'left', 0, 232),
    ...HOLD_NORMAL,
  },
  gps_gsr_large: {
    band: b(0, 0, 240, 34),
    status: t(120, 17, 'centre', 18, 232),
    time: t(120, 59, 'centre', 24, 232),
    message: t(120, 59, 'centre', 18, 232),
    gps: t(120, 94, 'centre', 18, 232),
    cuffs: t(120, 124, 'centre', 12, 232),
    ...HOLD_LARGE,
  },
  gsr_only_large: {
    graph: b(0, 36, 240, 99),
    zoom: t(5, 123, 'left', 9, 80),
    span: t(234, 123, 'right', 9, 80),
    reading: t(4, 16, 'left', 18, 226),
    time: t(236, 16, 'right', 12, 90),
    mark: b(140, 8, 17, 17),
    cuffs1: t(120, 71, 'centre', 18, 232),
    cuffs2: t(120, 101, 'centre', 18, 232),
    sd_band: b(0, 0, 240, 34),
    sd_text: t(120, 16, 'centre', 18, 232),
    ...HOLD_LARGE,
  },
};

function alignSharedLayout(layout) {
  for (const rule of sharedRules) {
    const [sourceScreen, sourceId] = rule.items[0];
    const source = layout[sourceScreen][sourceId];
    for (const [screenId, eid] of rule.items.slice(1)) {
      if (rule.fields) {
        for (const field of rule.fields) layout[screenId][eid][field] = source[field];
      } else {
        layout[screenId][eid] = structuredClone(source);
      }
    }
  }
  return layout;
}

// The layout file's numbers over the defaults: anything missing from the
// file keeps its original value. Keep unfamiliar items when saving.
export function mergeLayout(file) {
  const out = structuredClone(file || {});
  for (const [sid, els] of Object.entries(DEFAULTS)) {
    out[sid] = { ...out[sid] };
    for (const [eid, def] of Object.entries(els)) {
      const saved = file?.[sid]?.[eid] || {};
      out[sid][eid] = { ...saved };
      for (const k of Object.keys(def)) {
        const v = saved[k];
        out[sid][eid][k] = typeof v === typeof def[k] ? v : def[k];
      }
    }
  }
  return alignSharedLayout(out);
}

export function layoutNeedsUpdate(file) {
  for (const [sid, els] of Object.entries(DEFAULTS)) {
    for (const [eid, def] of Object.entries(els)) {
      const saved = file?.[sid]?.[eid];
      if (!saved || typeof saved !== 'object') return true;
      for (const [key, value] of Object.entries(def)) {
        if (!Object.hasOwn(saved, key) || typeof saved[key] !== typeof value) return true;
      }
    }
  }
  return JSON.stringify(file) !== JSON.stringify(mergeLayout(file));
}
