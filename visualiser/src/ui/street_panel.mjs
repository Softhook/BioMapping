/**
 * Street view's strip panel, under the map. From the top: the answer in
 * words; how many passes reacted strongly at each 10 m (with the luck line)
 * and any notes; the distance along the street; then one row per pass.
 * Pointing at anything shows a small card beside the pointer; clicking a
 * square opens that moment in Single Track view.
 *
 * The methods are mixed into GSRStreetView (ui_street_view.mjs), which owns
 * the state they read (_street, _data, _hover, colourBy). StreetLook holds
 * the colours and wording shared with the map.
 */
import { GSRNotices } from '../core/notices.mjs';
import { StreetStrip } from '../spatial/street_strip.mjs';

const esc = (s) => GSRNotices.escapeHtml(String(s));
const $ = (id) => document.getElementById(id);

// Squares: walked with no reaction (a light warm grey) → strong (deep red).
const LO = [242, 238, 232];
const MID = [240, 160, 122];
const HI = [179, 18, 42];
const mix = (a, b, u) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * u)).join(',')})`;
const RED = `rgb(${HI.join(',')})`;
// The street on the map: light grey → dark grey as more passes reacted.
const GREY_LO = [226, 225, 219];
const GREY_HI = [96, 95, 89];

// Strip layout (px).
const GROUP_H = 22;
const GROUP_GAP = 6;
const ROW_H = 14;
const NOTES_H = 18;
const BARS_H = 48;
const BARS_TOP = 6;

const fmtM = (m) => `${Math.round(m).toLocaleString('en-GB')} m`;

export const StreetLook = {
  INK: '#111111',
  RED,
  BAR: '#c4c2ba',
  RULE: '#e4e3dd',
  /** The street's colour while there are too few passes to count. */
  PLAIN: '#8c8b85',
  DRAFT: '#005bc4',

  esc,
  fmtM,
  fmtMin(min) {
    const s = Math.round(min * 60);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  },
  plural: (n, one, many) => `${n} ${n === 1 ? one : many}`,

  /** 0–1 on the square scale. */
  scale(t) {
    const u = Math.max(0, Math.min(1, t));
    return u < 0.5 ? mix(LO, MID, u / 0.5) : mix(MID, HI, (u - 0.5) / 0.5);
  },

  /** Phasic z → 0–1: below 0.3 is "no reaction", 4 is the top. */
  peakT: (z) => (z - 0.3) / (4 - 0.3),

  /**
   * One 10 m of street on the map, matching the bars in the strip: grey,
   * darker as more passes reacted strongly there, red past what luck alone
   * reaches 1 time in 20.
   */
  countColour(count, luck) {
    if (count > luck) return RED;
    return mix(GREY_LO, GREY_HI, luck > 0 ? Math.min(1, count / luck) : 0);
  },

  /** "very strong" … "none" for a phasic z. */
  strength(z) {
    if (!Number.isFinite(z)) return 'no reading';
    if (z >= 3) return 'very strong';
    if (z >= StreetStrip.STRONG_Z) return 'strong';
    if (z >= 1) return 'small';
    return 'none';
  },

  /**
   * A walk's name in the strip: its date and start time ("7 Jul · 07:43")
   * when it still has its file name and a clock, else the name it was given.
   */
  walkLabel(track, withYear) {
    const a = track.analyzer;
    if (!/\.csv$/i.test(track.name) || !(a?.recordingStartTime >= 86400))
      return track.name;
    const [d, mon, y] = a.formatDateUK(0).split(' ');
    return `${parseInt(d, 10)} ${mon}${withYear ? ` ${y}` : ''} · ${a
      .formatTimeOnly(0)
      .slice(0, 5)}`;
  },

  /** "520–530 m" for one 10 m of a street `L` metres long. */
  cellRange(col, L) {
    const s0 = col * StreetStrip.CELL_M;
    return `${Math.round(s0)}–${fmtM(Math.min(L, s0 + StreetStrip.CELL_M))}`;
  },
};

const { plural, fmtMin } = StreetLook;

export const StreetPanel = {
  /** Whole panel: header facts, the words, the chart. */
  _renderPanel() {
    const body = $('streetBody');
    if (!body) return;
    this._hideTip();
    const s = this._active();
    const st = this._street;
    const d = this._data;
    $('streetTitle').textContent = s ? s.name : 'Street';
    const facts = $('streetFacts');
    const hasRows = !!(st && d?.rows.length);
    const enable = (id, on) => {
      const b = /** @type {HTMLButtonElement} */ ($(id));
      if (b) b.disabled = !on;
    };
    enable('streetColourPeak', hasRows);
    enable('streetColourTime', hasRows);
    enable('btnStreetSwap', !!st);
    const empty = (html) => {
      facts.textContent = '';
      body.innerHTML = `<div class="street-empty-state">${html}</div>`;
    };
    if (!this._walks.length)
      return empty(
        '<span>Load walks with GPS to use Street view. Every loaded walk counts.</span>',
      );
    if (!s)
      return empty(
        '<span>Draw a street on the map to line up every walk along it, 10 m at a time.</span><button class="btn btn-primary" type="button" id="btnStreetNewEmpty"><i class="fa-solid fa-plus"></i> New street</button>',
      );
    if (!st)
      return empty(
        '<span>This street is shorter than 30 m. Drag its ends further apart, or draw it again.</span>',
      );
    const n = d.rows.length;
    facts.textContent = `${fmtM(st.L)} · ${plural(n, 'pass', 'passes')} from ${plural(d.walksOn, 'walk', 'walks')}`;
    body.innerHTML = `${this._headlineHtml()}${
      n
        ? `${this._legendHtml()}
      <div class="street-chart">
        <div class="street-top">
          <div class="street-lab" id="streetTopLabels"></div>
          <div class="street-plot"><canvas id="streetProfile"></canvas><div class="street-axis" id="streetAxis"></div></div>
        </div>
        <div class="street-rows">
          <div class="street-lab" id="streetLabels"></div>
          <div class="street-plot"><canvas id="streetCanvas"></canvas></div>
        </div>
      </div>`
        : ''
    }`;
    if (!n) return;
    this._layoutStrip();
    this._drawStrip();
    for (const id of ['streetCanvas', 'streetProfile']) {
      const cv = $(id);
      cv.addEventListener('mousemove', (e) => this._onStripMove(e, id));
      cv.addEventListener('mouseleave', () => this._setHover(null));
      cv.addEventListener('click', (e) => this._onStripClick(e, id));
    }
  },

  /** The answer in plain words, above the chart. */
  _headlineHtml() {
    const d = this._data;
    const st = this._street;
    const n = d.rows.length;
    let html;
    if (!n)
      html =
        '<b>No walk follows this street far enough.</b> A walk needs to cover at least a quarter of it to count. Draw a stretch your walks share.';
    else if (n < StreetStrip.FEW_PASSES)
      html = `<b>Only ${plural(n, 'pass', 'passes')} so far.</b> That is too few to tell a real spot from luck, so the counts are hidden. Each row still shows what happened on that walk.`;
    else if (d.spots.length) {
      const range = (sp) =>
        `${Math.round(sp.from * StreetStrip.CELL_M)}–${fmtM(Math.min(st.L, (sp.to + 1) * StreetStrip.CELL_M))}`;
      const luck = `Luck alone rarely gets more than ${d.luck} at any one spot.`;
      if (d.spots.length === 1) {
        const sp = d.spots[0];
        html = `<b>One stretch stands out: ${range(sp)}.</b> Up to ${sp.best} of ${n} passes reacted strongly there. ${luck}`;
      } else {
        const list = d.spots.map(
          (sp) => `${range(sp)} (${sp.best} of ${n} passes)`,
        );
        html = `<b>${d.spots.length} stretches stand out:</b> ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]} had passes react strongly. ${luck}`;
      }
    } else {
      const best = Math.max(...d.counts);
      const col = d.counts.indexOf(best);
      const at =
        col === 0
          ? 'right at the A end'
          : col === st.nCells - 1
            ? 'right at the B end'
            : `at ${StreetLook.cellRange(col, st.L)}`;
      html = best
        ? `<b>No spot stands out yet.</b> The busiest 10 m, ${at}, had ${best} of ${n} passes react strongly. Luck alone could do that.`
        : `<b>No spot stands out.</b> None of the ${n} passes reacted strongly anywhere on this street.`;
    }
    const tn = d.touched.length;
    const left = tn
      ? `<span class="street-aside">${
          tn > 3
            ? `${tn} other walks`
            : d.touched.map((w) => esc(w.track.name)).join(', ')
        } only ${tn > 1 ? 'touch' : 'touches'} this street for a short way, so ${tn > 1 ? 'they are' : 'it is'} left out.</span>`
      : '';
    return `<p class="street-headline">${html}${left}</p>`;
  },

  _legendHtml() {
    const peak = this.colourBy === 'peak';
    const bars =
      this._data.rows.length >= StreetStrip.FEW_PASSES
        ? '<span class="key"><span class="sw red"></span>More passes than luck</span>'
        : '';
    return `<div class="street-legend">
      <span class="key"><span class="grad"></span>${peak ? 'No reaction → strong' : '0 → 30 s or more here'}</span>
      <span class="key"><span class="sw gone"></span>Not on the street</span>
      <span class="key"><span class="sw faded"></span>First 45 s, not counted</span>
      <span class="key"><span class="sw stop"></span>Stopped 30 s or more</span>
      <span class="key"><span class="sw note"></span>Note</span>
      ${bars}
    </div>`;
  },

  /** Notes by column: Map col → [{ row, note }]. */
  _notesByCol() {
    const out = new Map();
    for (const r of this._data.rows)
      for (const nt of r.notes) {
        if (!out.has(nt.cell)) out.set(nt.cell, []);
        out.get(nt.cell).push({ row: r, note: nt });
      }
    return out;
  },

  /** Sizes the canvases and places the labels and the distance axis. */
  _layoutStrip() {
    const d = this._data;
    const st = this._street;
    const rowsPlot = document.querySelector(
      '#streetBody .street-rows .street-plot',
    );
    if (!rowsPlot) return;
    const W = Math.max(60, Math.floor(rowsPlot.clientWidth));
    this._W = W;
    this._cw = W / st.nCells;
    const dpr = window.devicePixelRatio || 1;
    const size = (cv, h) => {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${W}px`;
      cv.style.height = `${h}px`;
    };
    const withYear =
      new Set(
        d.rows.map(
          (r) => r.walk.track.analyzer.formatDateUK?.(0).split(' ')[2],
        ),
      ).size > 1;

    // The rows, grouped by direction.
    const rowH = this._rowHeight();
    const lay = [];
    let y = 0;
    for (const dir of [1, -1]) {
      const rows = d.rows.filter((r) => r.dir === dir);
      if (!rows.length) continue;
      lay.push({ type: 'group', y, h: GROUP_H, dir, n: rows.length });
      y += GROUP_H;
      for (const r of rows) {
        lay.push({ type: 'row', y, h: rowH, row: r });
        y += rowH;
      }
      y += GROUP_GAP;
    }
    this._lay = lay;
    size($('streetCanvas'), y);
    const labels = $('streetLabels');
    labels.style.height = `${y}px`;
    labels.innerHTML = lay
      .map((it) => {
        const pos = `top:${it.y}px;height:${it.h}px`;
        if (it.type === 'group') {
          const [a, b] = it.dir > 0 ? ['A', 'B'] : ['B', 'A'];
          return `<div class="lab grp" style="${pos}"><span class="street-end">${a}</span><i class="fa-solid fa-arrow-right-long"></i><span class="street-end">${b}</span><span class="n">${plural(it.n, 'pass', 'passes')}</span></div>`;
        }
        const r = it.row;
        const t = r.walk.track;
        const covers =
          r.share < 0.9
            ? ` · covers ${Math.round(r.share * 100)}% of the street`
            : '';
        return `<div class="lab row" data-id="${esc(t.id)}" style="${pos}" title="${esc(t.name)}${covers}"><span class="dot" style="background:${esc(t.color)}"></span><span class="nm">${esc(StreetLook.walkLabel(t, withYear))}</span></div>`;
      })
      .join('');

    // Above the rows: notes, then the bars (when there are enough passes).
    const notes = this._notesByCol();
    const notesH = notes.size ? NOTES_H : 0;
    const barsH = d.rows.length >= StreetStrip.FEW_PASSES ? BARS_H : 0;
    const topH = notesH + (barsH ? BARS_TOP + barsH : 0);
    this._top = { notes, notesH, barsY: notesH + BARS_TOP, barsH, h: topH };
    const prof = $('streetProfile');
    prof.hidden = !topH;
    size(prof, topH);
    const topLabels = $('streetTopLabels');
    let tl = '';
    if (notesH)
      tl += `<div class="lab top" style="top:0;height:${notesH}px">Notes</div>`;
    if (barsH)
      tl += `<div class="lab top bars" style="top:${this._top.barsY}px;height:${barsH}px"><span>Strong reactions</span><small>passes · dashed line = luck</small></div>`;
    topLabels.innerHTML = tl;
    topLabels.style.height = `${topH + 20}px`;

    // Distance along the street, ticks at least ~60 px apart.
    const pxPerM = W / st.L;
    const every =
      [25, 50, 100, 200, 250, 500, 1000, 2000].find((m) => m * pxPerM >= 60) ||
      5000;
    const axis = $('streetAxis');
    let ax = '';
    for (let m = 0; m <= st.L + 0.01; m += every)
      ax += `<span style="left:${m * pxPerM}px">${m === 0 ? '0 m' : m.toLocaleString('en-GB')}</span>`;
    axis.innerHTML = ax;
  },

  /**
   * Row height. Full screen, the rows grow to fill the height left over (up
   * to 3× the usual); otherwise they stay small and the panel scrolls (a
   * panel sized by its content would chase its own size).
   */
  _rowHeight() {
    const panel = $('streetPanel');
    const body = $('streetBody');
    const rowsBlock = /** @type {HTMLElement} */ (
      body?.querySelector('.street-rows')
    );
    if (!panel?.closest('.panel-fullscreen-overlay') || !rowsBlock)
      return ROW_H;
    const d = this._data;
    // Everything in the panel body but the rows (measured, not scrollHeight:
    // a body taller than its content reports its own height).
    const style = getComputedStyle(body);
    const kids = [...body.children];
    let others =
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      (parseFloat(style.rowGap) || 0) * (kids.length - 1);
    for (const el of kids)
      others += /** @type {HTMLElement} */ (el).offsetHeight;
    others -= rowsBlock.offsetHeight;
    const groups = new Set(d.rows.map((r) => r.dir)).size;
    const room = body.clientHeight - others - groups * (GROUP_H + GROUP_GAP);
    const fit = Math.floor(room / d.rows.length);
    return Math.max(ROW_H, Math.min(ROW_H * 3, fit));
  },

  /** Left edge (px) of column c, on whole pixels. */
  _x(c) {
    return Math.round(c * this._cw);
  },

  _drawStrip() {
    if (!this._data?.rows.length) return;
    this._drawRows();
    this._drawTop();
    const h = this._hover;
    for (const el of document.querySelectorAll('#streetLabels .lab.row'))
      el.classList.toggle(
        'hl',
        !!h?.row &&
          /** @type {HTMLElement} */ (el).dataset.id ===
            String(h.row.walk.track.id),
      );
  },

  _drawRows() {
    const cv = /** @type {HTMLCanvasElement} */ ($('streetCanvas'));
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const n = this._street.nCells;
    const gap = this._cw >= 4 ? 1 : 0;
    const { INK, RULE } = StreetLook;
    const peak = this.colourBy === 'peak';
    for (const it of this._lay) {
      if (it.type !== 'row') continue;
      const r = it.row;
      const y = it.y + 1;
      const h = it.h - 2;
      // A faint line through the row: where there is no square, the walk
      // wasn't on the street.
      ctx.fillStyle = RULE;
      ctx.fillRect(0, Math.round(y + h / 2), this._W, 1);
      for (let c = 0; c < n; c++) {
        const cell = r.cells[c];
        if (!cell) continue;
        const x = this._x(c);
        const w = Math.max(1, this._x(c + 1) - x - gap);
        ctx.fillStyle = peak
          ? StreetLook.scale(StreetLook.peakT(cell.peak))
          : StreetLook.scale(cell.secs / StreetStrip.STOP_S);
        // The first 45 s of a recording is faded: most walks jump there
        // whatever the street, so it isn't counted.
        ctx.globalAlpha = cell.start ? 0.3 : 1;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 1;
        if (cell.secs > StreetStrip.STOP_S) {
          ctx.fillStyle = INK;
          ctx.fillRect(x, y + h - 2, w, 2);
        }
      }
      // A note: a small dark dot, as in the notes lane and on the map.
      for (const nt of r.notes) {
        const cx = (this._x(nt.cell) + this._x(nt.cell + 1) - gap) / 2;
        ctx.beginPath();
        ctx.arc(
          cx,
          y + h / 2,
          Math.max(3, Math.min(5, h * 0.18)),
          0,
          Math.PI * 2,
        );
        ctx.fillStyle = INK;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fill();
      }
    }
    const hv = this._hover;
    if (!hv) return;
    const rows = this._lay.filter((it) => it.type === 'row');
    const x = this._x(hv.col);
    const w = Math.max(2, this._x(hv.col + 1) - x - gap);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      x - 1.5,
      rows[0].y - 0.5,
      w + 3,
      rows[rows.length - 1].y + rows[rows.length - 1].h - rows[0].y + 1,
    );
    if (hv.row) {
      const it = rows.find((l) => l.row === hv.row);
      if (it) {
        ctx.lineWidth = 2;
        ctx.strokeRect(x - 2, it.y - 1, w + 4, it.h + 2);
      }
    }
  },

  /** Notes and bars above the rows. */
  _drawTop() {
    const cv = /** @type {HTMLCanvasElement} */ ($('streetProfile'));
    const top = this._top;
    if (!cv || !top?.h) return;
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const d = this._data;
    const n = this._street.nCells;
    const gap = this._cw >= 4 ? 1 : 0;
    const { INK, BAR, RED, RULE } = StreetLook;
    const hv = this._hover;
    if (hv) {
      const x = this._x(hv.col);
      ctx.fillStyle = 'rgba(17, 17, 17, 0.07)';
      ctx.fillRect(x - 1, 0, this._x(hv.col + 1) - x + 2, top.h);
    }
    for (const [c, list] of top.notes) {
      const cx = (this._x(c) + this._x(c + 1)) / 2;
      const cy = top.notesH / 2;
      const many = list.length > 1;
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(cx, cy, many ? 6.5 : 4.5, 0, Math.PI * 2);
      ctx.fill();
      if (many) {
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 9px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(list.length), cx, cy + 0.5);
      }
    }
    if (!top.barsH) return;
    const base = top.barsY + top.barsH;
    const max = Math.max(d.luck + 1, ...d.counts);
    for (let c = 0; c < n; c++) {
      const v = d.counts[c];
      if (!v) continue;
      const h = (v / max) * top.barsH;
      const x = this._x(c);
      ctx.fillStyle = v > d.luck ? RED : BAR;
      ctx.fillRect(x, base - h, Math.max(1, this._x(c + 1) - x - gap), h);
    }
    ctx.fillStyle = RULE;
    ctx.fillRect(0, base - 0.5, this._W, 1);
    const ly = Math.round(base - (d.luck / max) * top.barsH) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = INK;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, ly);
    ctx.lineTo(this._W, ly);
    ctx.stroke();
    ctx.restore();
  },

  /** What the pointer is over: { col, row, top, lane }. */
  _hit(e, id) {
    const cv = $(id);
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const col = Math.max(
      0,
      Math.min(this._street.nCells - 1, Math.floor(x / this._cw)),
    );
    if (id === 'streetProfile')
      return { col, row: null, top: true, lane: y < this._top.notesH };
    const it = this._lay.find((l) => y >= l.y && y < l.y + l.h);
    return { col, row: it?.type === 'row' ? it.row : null };
  },

  _onStripMove(e, id) {
    const h = this._hit(e, id);
    const o = this._hover;
    if (
      !o ||
      o.fromMap ||
      h.col !== o.col ||
      h.row !== o.row ||
      h.lane !== o.lane
    )
      this._setHover(h);
    this._placeTip(e);
  },

  _onStripClick(e, id) {
    const h = this._hit(e, id);
    if (h.lane) {
      const first = this._top.notes.get(h.col)?.[0];
      if (first) this._openMoment(first.row.walk.track, first.note.i);
      return;
    }
    const cell = h.row?.cells[h.col];
    if (cell) this._openMoment(h.row.walk.track, cell.peakRow);
  },

  // ── The card beside the pointer ─────────────────────────────────────────

  _hideTip() {
    const tip = $('streetTip');
    if (tip) tip.hidden = true;
  },

  /** Fills the card for the current hover (strip hovers only). */
  _renderTip() {
    const tip = $('streetTip');
    if (!tip) return;
    const h = this._hover;
    if (!h || h.fromMap || !this._data) {
      tip.hidden = true;
      return;
    }
    tip.innerHTML = this._tipHtml(h);
    tip.hidden = false;
  },

  /** Puts the card beside the pointer, kept inside the panel. */
  _placeTip(e) {
    const tip = $('streetTip');
    const panel = $('streetPanel');
    if (!tip || tip.hidden || !panel) return;
    const pr = panel.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = e.clientX - pr.left + 14;
    let y = e.clientY - pr.top + 14;
    if (x + tw > pr.width - 6) x = e.clientX - pr.left - tw - 14;
    if (y + th > pr.height - 6) y = e.clientY - pr.top - th - 14;
    tip.style.left = `${Math.max(6, x)}px`;
    tip.style.top = `${Math.max(6, y)}px`;
  },

  /** "5 of 14 passes reacted strongly here." for one column. */
  _columnLine(col) {
    const d = this._data;
    const n = d.rows.length;
    if (n < StreetStrip.FEW_PASSES) {
      const k = d.rows.filter((r) => r.cells[col]).length;
      return `${k} of ${plural(n, 'pass', 'passes')} went through here.`;
    }
    return `${d.counts[col]} of ${n} passes reacted strongly here.`;
  },

  _tipHtml(h) {
    const d = this._data;
    const st = this._street;
    const where = StreetLook.cellRange(h.col, st.L);
    const noteLine = (r, nt) =>
      `<li><span class="dot" style="background:${esc(r.walk.track.color)}"></span><span>“${esc(nt.text)}”</span></li>`;
    if (h.top) {
      const list = this._top.notes.get(h.col) || [];
      const luck =
        d.rows.length >= StreetStrip.FEW_PASSES && !h.lane
          ? `<div class="muted">${d.counts[h.col] > d.luck ? 'More than luck alone gets' : 'Luck alone can do that'} (it rarely gets more than ${d.luck}).</div>`
          : '';
      return `<div class="tip-head">${where}</div>
        <div>${this._columnLine(h.col)}</div>${luck}
        ${list.length ? `<ul class="tip-notes">${list.map((x) => noteLine(x.row, x.note)).join('')}</ul><div class="tip-foot">Click to open the note in Single Track view</div>` : ''}`;
    }
    const r = h.row;
    if (!r)
      return `<div class="tip-head">${where}</div><div>${this._columnLine(h.col)}</div>`;
    const t = r.walk.track;
    const head = `<div class="tip-head"><span class="dot" style="background:${esc(t.color)}"></span>${esc(StreetLook.walkLabel(t, true))}<span class="muted">${r.dir > 0 ? 'A → B' : 'B → A'}</span></div>`;
    const cell = r.cells[h.col];
    if (!cell)
      return `${head}<div>${where}</div><div class="muted">Not on the street here.</div>`;
    const strength = StreetLook.strength(cell.peak);
    const notes = r.notes.filter((nt) => nt.cell === h.col);
    return `${head}
      <div>${where} · ${fmtMin(cell.minute)} into the walk</div>
      <div><b>${strength === 'none' || strength === 'no reading' ? `Reaction: ${strength}` : `${strength[0].toUpperCase()}${strength.slice(1)} reaction`}</b> · ${Math.round(cell.secs)} s here${cell.secs > StreetStrip.STOP_S ? ' (stopped)' : ''}</div>
      ${cell.start ? '<div class="muted">First 45 s of the recording: not counted, as most walks jump at the start.</div>' : ''}
      ${notes.length ? `<ul class="tip-notes">${notes.map((nt) => noteLine(r, nt)).join('')}</ul>` : ''}
      <div class="tip-foot">${this._columnLine(h.col)}<br>Click to open this moment in Single Track view</div>`;
  },
};
