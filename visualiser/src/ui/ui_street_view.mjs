/**
 * Street view: draw a street on the map with as many points as its bends
 * need, then see every walk along it lined up 10 m at a time in the strip
 * under the map. The maths is in spatial/street_strip.mjs; this file is the
 * map drawing, the sidebar list of streets and the strip panel.
 *
 * A street is its clicked points plus the path between them (both lat/lon),
 * saved in the project file (collective_project.mjs). "Follow the roads"
 * takes the shortest way along the OpenStreetMap roads between two clicks
 * (spatial/road_network.mjs), loaded the same way as the map's OSM button
 * (and from the same cache); "Straight lines" joins them directly. The path
 * is kept with the street, so a saved street shows without loading roads.
 * The walks are Collective view's: every loaded walk, each analysed with its
 * own settings, placed with the project's Response delay.
 *
 * Drawing: New street, click where it starts, click on each bend, then
 * double-click, press Enter or Finish. Backspace takes the last point back,
 * Esc stops. Following the roads, a click lands on the nearest road within
 * 40 m. After that the points can be dragged.
 */
import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { RoadNetwork } from '../spatial/road_network.mjs';
import { StreetStrip } from '../spatial/street_strip.mjs';

const esc = (s) => GSRNotices.escapeHtml(String(s));

// One white → red scale for the squares and the map line.
const LO = [255, 255, 255];
const MID = [243, 162, 124];
const HI = [179, 18, 42];
const INK = '#111111';
const EMPTY = '#efeee9';
const BAR = '#c9c7bf';
const RULE = '#dcdbd3';
const HATCH = 'rgba(17, 17, 17, 0.35)';
const QUIET = '#ffffff';
const DRAFT = '#005bc4';

function scale(t) {
  const u0 = Math.max(0, Math.min(1, t));
  const [a, b, u] =
    u0 < 0.5 ? [LO, MID, u0 / 0.5] : [MID, HI, (u0 - 0.5) / 0.5];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * u)).join(',')})`;
}
/** Phasic z → 0–1 on the scale: below 0.3 is "no reaction", 4 is the top. */
const peakT = (z) => (z - 0.3) / (4 - 0.3);
const fmtM = (m) => `${Math.round(m).toLocaleString('en-GB')} m`;
const fmtMin = (min) => {
  const s = Math.round(min * 60);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Strip layout (px): group heading, row, count bars, gap above the bars.
const GROUP_H = 24;
const ROW_H = 14;
const BARS_H = 64;
const BARS_GAP = 12;

export const GSRStreetView = {
  /** @type {{ id: number, name: string, mode: string, points: { lat: number, lon: number }[], path: { lat: number, lon: number }[] }[]} */
  streets: [],
  activeId: null,
  colourBy: 'peak',
  /** "Between your clicks": 'road' or 'straight'. */
  _drawMode: 'road',
  _nextId: 1,
  _frame: null,
  _walks: [],
  _results: new Map(),
  _street: null,
  _data: null,
  _drawing: null,
  _draftFrame: null,
  _dragging: false,
  _hover: null,
  _layers: null,
  _walkLines: new Map(),
  _lay: [],
  _cw: 6,
  _refreshTimer: null,
  _bound: false,
  _deleteArmed: null,
  // The road network in the current grid, the OSM shapes it was built from,
  // and the load in progress (if any).
  _net: null,
  _roadGeoms: null,
  _roadsLoading: null,
  _roadsSkipped: false,
  _stopWaiting: null,

  isActive() {
    return AppState.viewMode === 'street';
  },

  _active() {
    return this.streets.find((s) => s.id === this.activeId) || null;
  },

  // ── Entering and leaving ────────────────────────────────────────────────

  enter() {
    this._bindOnce();
    const mm = AppState.mapManager;
    mm?.clearAll();
    const map = mm?.map;
    if (map && !this._layers) {
      this._layers = {
        walks: L.layerGroup().addTo(map),
        street: L.layerGroup().addTo(map),
        hl: L.layerGroup().addTo(map),
        draft: L.layerGroup().addTo(map),
      };
      map.on('click', this._onMapClick, this);
      map.on('dblclick', this._onMapDblClick, this);
      map.on('mousemove', this._onMapMove, this);
      map.on('mouseout', this._onMapOut, this);
    }
    // The OSM buildings overlay hides in Street view.
    Controllers.ui?.syncOsmOverlay?.();
    this._refreshNow(true);
  },

  leave() {
    this._cancelDraw();
    clearTimeout(this._refreshTimer);
    cancelAnimationFrame(this._draftFrame);
    this._draftFrame = null;
    this._renderHint();
    const map = AppState.mapManager?.map;
    if (map && this._layers) {
      for (const g of Object.values(this._layers)) map.removeLayer(g);
      map.off('click', this._onMapClick, this);
      map.off('dblclick', this._onMapDblClick, this);
      map.off('mousemove', this._onMapMove, this);
      map.off('mouseout', this._onMapOut, this);
    }
    this._layers = null;
    this._walkLines.clear();
    this._hover = null;
    // viewMode is already the next view's, so the OSM overlay returns if on.
    Controllers.ui?.syncOsmOverlay?.();
  },

  /** Walks or their settings changed: work everything out again, shortly. */
  refresh() {
    if (!this.isActive()) return;
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => this._refreshNow(false), 150);
  },

  _refreshNow(fit) {
    if (!this.isActive()) return;
    this._prepareWalks();
    this._select(this.activeId, fit);
  },

  /** Every loaded walk with a position, analysed and in the metre grid. */
  _prepareWalks(origin) {
    const tracks = AppState.collectiveManager?.getActiveTracks() || [];
    for (const t of tracks) {
      const a = t.analyzer;
      if (a.raw.length && a.phasicZ?.length !== a.raw.length)
        a.analyze(t.filterParams || GSR_CONST.GSR_DEFAULT);
    }
    let o = origin || this._active()?.points[0] || null;
    if (!o)
      for (const t of tracks) {
        for (let i = 0; i < t.analyzer.raw.length && !o; i++)
          o = t.analyzer.getCoordinates(i);
        if (o) break;
      }
    this._frame = o ? StreetStrip.frame({ lat: o.lat, lon: o.lon }) : null;
    this._walks = this._frame
      ? tracks
          .map((t) => StreetStrip.prepareWalk(t, this._frame))
          .filter((w) => w.pathX.some(Number.isFinite))
      : [];
    this._net =
      this._roadGeoms && this._frame
        ? RoadNetwork.build(this._roadGeoms, this._frame)
        : null;
    this._results.clear();
  },

  // ── Roads ───────────────────────────────────────────────────────────────

  /**
   * Load the roads around the walks (OSM, through the app's shared cache).
   * Resolves true when there are roads to follow.
   */
  _ensureRoads() {
    if (this._net && RoadNetwork.size(this._net) > 0)
      return Promise.resolve(true);
    if (this._roadsLoading) return this._roadsLoading;
    this._roadsSkipped = false;
    // Progress shows in the step bar unless the person chose straight lines
    // meanwhile (the load carries on, for next time).
    const say = (msg) => {
      if (msg && !this._roadsSkipped) this._renderHint(msg);
    };
    // No warning once the person chose straight lines or left Street view.
    const warn = (msg) => {
      if (!this._roadsSkipped && this.isActive())
        GSRNotices.warn(msg, 'Street view');
    };
    this._roadsLoading = (async () => {
      say('Loading streets from OpenStreetMap…');
      try {
        const res = await Controllers.ui?.ensureOsmGeoms?.(say);
        const tracks = AppState.collectiveManager?.getActiveTracks() || [];
        const geoms = tracks.map((t) => t.analyzer.osmGeoms).filter(Boolean);
        if (geoms.length && this._frame) {
          this._roadGeoms = geoms;
          this._net = RoadNetwork.build(geoms, this._frame);
        }
        if (RoadNetwork.size(this._net) > 0) return true;
        warn(
          res?.tooBig
            ? 'The walks cover too large an area to load its streets. Drawing with straight lines instead.'
            : "Couldn't load the streets from OpenStreetMap (no connection?). Drawing with straight lines instead.",
        );
        return false;
      } catch (err) {
        console.warn('Street view: loading roads failed', err);
        warn(
          "Couldn't load the streets from OpenStreetMap. Drawing with straight lines instead.",
        );
        return false;
      } finally {
        this._roadsLoading = null;
        this._renderHint();
      }
    })();
    return this._roadsLoading;
  },

  /**
   * Wait for the roads, unless the person presses "Use straight lines" in the
   * step bar first (a slow or unreachable map server can take minutes to give
   * up). Resolves true when there are roads to follow.
   */
  _waitForRoads() {
    const stop = new Promise((resolve) => {
      this._stopWaiting = () => {
        this._roadsSkipped = true;
        resolve(false);
      };
    });
    return Promise.race([this._ensureRoads(), stop]).finally(() => {
      this._stopWaiting = null;
    });
  },

  /** A clicked place: on the nearest road when following the roads. */
  _snapClick(q, mode) {
    if (mode !== 'road') return q;
    const p = RoadNetwork.snap(this._net, q);
    return p ? { x: p.x, y: p.y } : q;
  },

  /** The line between two points: along the roads, else straight. */
  _piece(P, Q, mode) {
    if (mode === 'road' && this._net) {
      const a = RoadNetwork.snap(this._net, P);
      const b = RoadNetwork.snap(this._net, Q);
      const r = a && b ? RoadNetwork.route(this._net, a, b) : null;
      if (r) return r;
    }
    return [P, Q];
  },

  /** The whole path through `points` (metres). */
  _pathOf(points, mode) {
    const out = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const piece = this._piece(points[i - 1], points[i], mode);
      for (let k = 1; k < piece.length; k++) out.push(piece[k]);
    }
    return out;
  },

  /** Work a street's path out again from its points (after a move or mode change). */
  async _rebuildPath(s) {
    if (s.mode === 'road' && !(await this._waitForRoads())) {
      s.mode = 'straight';
      this._syncModeButtons(s.mode);
    }
    const pts = s.points.map((p) => this._xy(p));
    const snapped = pts.map((q) => this._snapClick(q, s.mode));
    s.points = snapped.map((q) => this._frame.toLatLon(q.x, q.y));
    s.path = this._pathOf(snapped, s.mode).map((q) =>
      this._frame.toLatLon(q.x, q.y),
    );
    this._select(s.id, false);
  },

  /** Show `mode` as the chosen "Between your clicks" button. */
  _syncModeButtons(mode) {
    this._drawMode = mode === 'straight' ? 'straight' : 'road';
    for (const [id, m] of [
      ['streetModeRoad', 'road'],
      ['streetModeStraight', 'straight'],
    ]) {
      const b = document.getElementById(id);
      if (!b) continue;
      b.classList.toggle('active', m === this._drawMode);
      b.setAttribute('aria-pressed', String(m === this._drawMode));
    }
    const help = document.getElementById('streetModeHelp');
    if (help)
      help.textContent =
        this._drawMode === 'road'
          ? 'The line follows the roads on the map (OpenStreetMap), so a bend needs no extra click. The roads load the first time.'
          : 'The line goes straight from click to click, so click on every bend.';
  },

  _xy(p) {
    return this._frame.toXY(p.lat, p.lon);
  },

  /** @returns {[number, number]} */
  _ll(q) {
    const p = this._frame.toLatLon(q.x, q.y);
    return [p.lat, p.lon];
  },

  /** The line and strip for one street (kept until the walks change). */
  _result(s) {
    const key = `${s.id}|${s.path.map((p) => `${p.lat},${p.lon}`).join(';')}`;
    if (!this._results.has(key)) {
      const street = this._frame
        ? StreetStrip.buildLine(s.path.map((p) => this._xy(p)))
        : null;
      this._results.set(key, {
        street,
        data: street ? StreetStrip.compute(street, this._walks) : null,
      });
    }
    return this._results.get(key);
  },

  _select(id, fit) {
    this.activeId = id;
    this._hover = null;
    this._deleteArmed = null;
    const s = this._active();
    // A street far from the grid's origin (another town) gets its own grid.
    if (s && this._frame) {
      const o = this._frame.origin;
      const p = s.points[0];
      if (Math.abs(o.lat - p.lat) > 0.2 || Math.abs(o.lon - p.lon) > 0.3)
        this._prepareWalks(p);
    }
    const r = s ? this._result(s) : null;
    this._street = r?.street || null;
    this._data = r?.data || null;
    if (s) this._syncModeButtons(s.mode);
    this._drawMap();
    this._renderList();
    this._renderPanel();
    if (fit) this._fit();
  },

  _fit() {
    const map = AppState.mapManager?.map;
    if (!map) return;
    let pts = [];
    if (this._street) pts = this._street.line.map((q) => this._ll(q));
    else
      for (const w of this._walks)
        for (let i = 0; i < w.n; i += 20)
          if (Number.isFinite(w.pathX[i]))
            pts.push(this._ll({ x: w.pathX[i], y: w.pathY[i] }));
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [30, 30] });
  },

  // ── Map ─────────────────────────────────────────────────────────────────

  _drawMap() {
    if (!this._layers) return;
    this._drawWalks();
    this._drawStreet();
    this._drawHighlight();
    this._drawDraft();
  },

  _drawWalks() {
    const g = this._layers.walks;
    g.clearLayers();
    this._walkLines.clear();
    for (const w of this._walks) {
      const stride = Math.max(1, Math.ceil(w.n / 1500));
      const parts = [];
      let part = [];
      for (let i = 0; i < w.n; i += stride) {
        if (!Number.isFinite(w.pathX[i])) {
          if (part.length > 1) parts.push(part);
          part = [];
          continue;
        }
        part.push(this._ll({ x: w.pathX[i], y: w.pathY[i] }));
      }
      if (part.length > 1) parts.push(part);
      if (!parts.length) continue;
      const line = L.polyline(parts, {
        color: w.track.color,
        weight: 2,
        opacity: 0.55,
        interactive: false,
      }).addTo(g);
      this._walkLines.set(w, line);
    }
    this._styleWalks();
  },

  _styleWalks() {
    const inStrip =
      this._data && !this._drawing
        ? new Set(this._data.rows.map((r) => r.walk))
        : null;
    const lit = this._hover?.row?.walk || null;
    for (const [w, line] of this._walkLines) {
      let opacity = 0.55;
      let weight = 2;
      if (inStrip && !inStrip.has(w)) opacity = 0.15;
      if (lit) {
        opacity = w === lit ? 1 : 0.1;
        weight = w === lit ? 3 : 2;
      }
      line.setStyle({ opacity, weight });
    }
  },

  /** The street's line between s0 and s1 (m along it), as map points. */
  _between(s0, s1) {
    const line = this._street.line;
    const at = (s) => {
      for (let k = 1; k < line.length; k++)
        if (line[k].s >= s) {
          const A = line[k - 1];
          const B = line[k];
          const u = (s - A.s) / (B.s - A.s || 1);
          return { x: A.x + (B.x - A.x) * u, y: A.y + (B.y - A.y) * u };
        }
      return line[line.length - 1];
    };
    const pts = [at(s0)];
    for (const q of line) if (q.s > s0 && q.s < s1) pts.push(q);
    pts.push(at(s1));
    return pts.map((q) => this._ll(q));
  },

  _cellLine(c) {
    const s0 = c * StreetStrip.CELL_M;
    return this._between(s0, Math.min(this._street.L, s0 + StreetStrip.CELL_M));
  },

  _drawStreet() {
    const g = this._layers.street;
    g.clearLayers();
    const s = this._active();
    if (!s || this._drawing) return;
    const st = this._street;
    const d = this._data;
    if (st) {
      L.polyline(
        st.line.map((q) => this._ll(q)),
        { color: INK, weight: 11, opacity: 0.85, interactive: false },
      ).addTo(g);
      const few = d.rows.length < StreetStrip.FEW_PASSES;
      for (let c = 0; c < st.nCells; c++) {
        let color = QUIET;
        if (few) color = DRAFT;
        else if (d.counts[c] > d.luck)
          color = scale(
            0.55 +
              0.45 *
                Math.min(
                  1,
                  (d.counts[c] - d.luck) / Math.max(1, d.rows.length * 0.4),
                ),
          );
        L.polyline(this._cellLine(c), {
          color,
          weight: 7,
          opacity: 1,
          lineCap: 'butt',
          interactive: false,
        }).addTo(g);
      }
      const seen = new Set();
      for (const r of d.rows)
        for (const n of r.notes) {
          if (seen.has(n.cell)) continue;
          seen.add(n.cell);
          const mid = this._cellLine(n.cell);
          L.marker(mid[Math.floor(mid.length / 2)], {
            icon: L.divIcon({
              className: 'street-note-pin',
              html: 'N',
              iconSize: [16, 16],
              iconAnchor: [-6, 22],
            }),
            keyboard: false,
          })
            .bindTooltip(esc(n.text))
            .addTo(g);
        }
    }
    for (let i = 0; i < s.points.length; i++)
      this._addHandle(g, s, s.points[i], i);
  },

  _addHandle(g, s, p, i) {
    const end = i === 0 || i === s.points.length - 1;
    const size = end ? 22 : 14;
    const m = L.marker([p.lat, p.lon], {
      draggable: true,
      keyboard: false,
      zIndexOffset: 1000,
      title: 'Drag to move this point',
      icon: L.divIcon({
        className: `street-handle${end ? ' end' : ''}`,
        html: end ? (i === 0 ? 'A' : 'B') : '',
        iconSize: [size, size],
      }),
    }).addTo(g);
    m.on('dragstart', () => {
      this._dragging = true;
      this._setHover(null);
      if (s.mode === 'road') this._ensureRoads();
    });
    m.on('drag', () => {
      // While dragging, only the outline follows: the strip waits for the
      // drop. Just the two pieces either side of this point change.
      const here = this._snapClick(this._llToXY(m.getLatLng()), s.mode);
      const hl = this._layers.hl;
      hl.clearLayers();
      for (const k of [i - 1, i + 1]) {
        if (k < 0 || k >= s.points.length) continue;
        const piece = this._piece(here, this._xy(s.points[k]), s.mode);
        L.polyline(
          piece.map((q) => this._ll(q)),
          { color: DRAFT, weight: 7, opacity: 0.9, interactive: false },
        ).addTo(hl);
      }
    });
    m.on('dragend', () => {
      this._dragging = false;
      const ll = m.getLatLng();
      s.points[i] = { lat: ll.lat, lon: ll.lng };
      this._rebuildPath(s);
    });
  },

  _llToXY(ll) {
    return this._frame.toXY(ll.lat, ll.lng);
  },

  _drawHighlight() {
    const g = this._layers?.hl;
    if (!g || this._dragging) return;
    g.clearLayers();
    const h = this._hover;
    if (!h || !this._street || this._drawing) return;
    const seg = this._cellLine(h.col);
    L.polyline(seg, {
      color: INK,
      weight: 20,
      opacity: 0.28,
      interactive: false,
    }).addTo(g);
    L.circleMarker(seg[Math.floor(seg.length / 2)], {
      radius: 16,
      color: INK,
      weight: 2,
      fill: false,
      interactive: false,
    }).addTo(g);
    const cell = h.row?.cells[h.col];
    if (cell) {
      const w = h.row.walk;
      const stride = Math.max(1, Math.ceil(cell.rows.length / 60));
      for (let k = 0; k < cell.rows.length; k += stride) {
        const i = cell.rows[k];
        L.circleMarker(this._ll({ x: w.placeX[i], y: w.placeY[i] }), {
          radius: 3,
          color: '#ffffff',
          weight: 1,
          fillColor: w.track.color,
          fillOpacity: 1,
          interactive: false,
        }).addTo(g);
      }
    }
  },

  _onMapClick(e) {
    if (!this._drawing) return;
    const map = AppState.mapManager.map;
    const d = this._drawing.points;
    const last = d[d.length - 1];
    // A second click on (almost) the same spot finishes: that is also how a
    // double-click ends the street.
    if (
      last &&
      map.latLngToContainerPoint(this._ll(last)).distanceTo(e.containerPoint) <
        10
    ) {
      this._finishDraw();
      return;
    }
    d.push(this._snapClick(this._llToXY(e.latlng), this._mode()));
    this._drawDraft();
    this._renderHint();
  },

  _onMapDblClick() {
    if (this._drawing) this._finishDraw();
  },

  _onMapMove(e) {
    if (this._drawing) {
      this._drawing.cursor = this._snapClick(
        this._llToXY(e.latlng),
        this._mode(),
      );
      if (!this._draftFrame)
        this._draftFrame = requestAnimationFrame(() => {
          this._draftFrame = null;
          this._drawDraft();
        });
      return;
    }
    if (!this._street || !this._data?.rows.length || this._dragging) return;
    const map = AppState.mapManager.map;
    const q = this._llToXY(e.latlng);
    const p = StreetStrip.project(this._street, q.x, q.y);
    const metresPerPx =
      map.distance(
        map.containerPointToLatLng([0, 0]),
        map.containerPointToLatLng([10, 0]),
      ) / 10;
    if (p.off < Math.max(20, 12 * metresPerPx)) {
      const col = Math.min(
        this._street.nCells - 1,
        Math.floor(p.s / StreetStrip.CELL_M),
      );
      if (this._hover?.col !== col || this._hover?.row)
        this._setHover({ col, row: null, fromMap: true });
    } else if (this._hover?.fromMap) this._setHover(null);
  },

  _onMapOut() {
    if (this._drawing) {
      this._drawing.cursor = null;
      this._drawDraft();
    } else if (this._hover?.fromMap) this._setHover(null);
  },

  // ── Drawing a new street ────────────────────────────────────────────────

  _mode() {
    return this._drawMode;
  },

  async _startDraw() {
    if (!this.isActive() || !this._layers || this._drawing) return;
    if (!this._walks.length) {
      GSRNotices.warn(
        'Load walks with GPS first: a street is drawn where they went.',
        'Street view',
      );
      return;
    }
    if (this._mode() === 'road' && !(await this._waitForRoads()))
      this._syncModeButtons('straight');
    if (!this.isActive() || !this._layers || this._drawing) return;
    this._drawing = { points: [], cursor: null };
    this._setHover(null);
    const map = AppState.mapManager.map;
    map.doubleClickZoom.disable();
    map.getContainer().classList.add('street-drawing');
    this._setNewButtonsDisabled(true);
    this._drawMap();
    this._renderHint();
  },

  _endDraw() {
    this._drawing = null;
    const map = AppState.mapManager?.map;
    if (map) {
      map.doubleClickZoom.enable();
      map.getContainer().classList.remove('street-drawing');
    }
    this._setNewButtonsDisabled(false);
    this._renderHint();
  },

  _cancelDraw() {
    if (!this._drawing) return;
    this._endDraw();
    this._drawMap();
  },

  _undoPoint() {
    if (!this._drawing) return;
    this._drawing.points.pop();
    this._drawDraft();
    this._renderHint();
  },

  _finishDraw() {
    const d = this._drawing;
    if (!d) return;
    if (d.points.length < 2) {
      GSRNotices.warn(
        'Click at least two points: where the street starts and where it ends.',
        'Street view',
      );
      return;
    }
    const mode = this._mode();
    const path = this._pathOf(d.points, mode);
    if (!StreetStrip.buildLine(path)) {
      GSRNotices.warn(
        'That street is shorter than 30 m. Add a point further along.',
        'Street view',
      );
      return;
    }
    const used = new Set(this.streets.map((s) => s.name));
    let k = this.streets.length + 1;
    while (used.has(`Street ${k}`)) k++;
    const s = {
      id: this._nextId++,
      name: `Street ${k}`,
      mode,
      points: d.points.map((q) => this._frame.toLatLon(q.x, q.y)),
      path: path.map((q) => this._frame.toLatLon(q.x, q.y)),
    };
    this.streets.push(s);
    this._endDraw();
    this._select(s.id, false);
  },

  _draftLength() {
    const d = this._drawing;
    if (!d || d.points.length < 2) return 0;
    const line = StreetStrip.resample(this._pathOf(d.points, this._mode()), 5);
    return line[line.length - 1].s;
  },

  _drawDraft() {
    const g = this._layers?.draft;
    if (!g) return;
    g.clearLayers();
    const d = this._drawing;
    if (!d) return;
    const mode = this._mode();
    if (d.points.length > 1)
      L.polyline(
        this._pathOf(d.points, mode).map((q) => this._ll(q)),
        { color: DRAFT, weight: 6, opacity: 0.9, interactive: false },
      ).addTo(g);
    const last = d.points[d.points.length - 1];
    if (last && d.cursor) {
      const next = this._piece(last, d.cursor, mode);
      L.polyline(
        next.map((q) => this._ll(q)),
        {
          color: DRAFT,
          weight: 4,
          opacity: 0.8,
          dashArray: '8 6',
          interactive: false,
        },
      ).addTo(g);
    }
    d.points.forEach((q, i) => {
      L.circleMarker(this._ll(q), {
        radius: i === 0 ? 7 : 5,
        color: DRAFT,
        weight: 2.5,
        fillColor: i === 0 ? DRAFT : '#ffffff',
        fillOpacity: 1,
        interactive: false,
      }).addTo(g);
    });
    if (d.cursor)
      L.circleMarker(this._ll(d.cursor), {
        radius: 4,
        color: DRAFT,
        weight: 6,
        opacity: 0.35,
        fillColor: DRAFT,
        fillOpacity: 1,
        interactive: false,
      }).addTo(g);
  },

  /** The step bar over the map; `busy` shows a loading message instead. */
  _renderHint(busy) {
    const hint = document.getElementById('streetHint');
    if (!hint) return;
    // Roads can still be loading after leaving Street view: the bar sits on
    // the shared map, so it shows only here.
    if (!this.isActive()) {
      hint.hidden = true;
      return;
    }
    if (busy) {
      hint.hidden = false;
      // Only the words change while loading, so the button stays put under
      // the pointer.
      const words = hint.querySelector('.street-hint-busy');
      if (
        words &&
        !!hint.querySelector('[data-act="straight"]') === !!this._stopWaiting
      ) {
        words.textContent = busy;
        return;
      }
      hint.innerHTML = `<span class="street-hint-busy">${esc(busy)}</span>${
        this._stopWaiting
          ? '<button class="btn" type="button" data-act="straight">Use straight lines</button>'
          : ''
      }`;
      return;
    }
    const d = this._drawing;
    hint.hidden = !d;
    if (!d) return;
    const n = d.points.length;
    if (!n) {
      hint.innerHTML =
        '<span><b>Start:</b> click where the street starts</span><button class="btn" type="button" data-act="cancel">Cancel</button>';
      return;
    }
    hint.innerHTML = `<span><b>${plural(n, 'point', 'points')}${n > 1 ? ` · ${fmtM(this._draftLength())}` : ''}</b> Click on each bend. Double-click or Enter to finish.</span>
      <button class="btn" type="button" data-act="undo">Undo point</button>
      <button class="btn fill" type="button" data-act="finish"${n < 2 ? ' disabled' : ''}>Finish</button>
      <button class="btn" type="button" data-act="cancel">Cancel</button>`;
  },

  _setNewButtonsDisabled(on) {
    for (const id of ['btnStreetNew', 'btnStreetNewEmpty']) {
      const b = /** @type {HTMLButtonElement} */ (document.getElementById(id));
      if (b) b.disabled = on;
    }
  },

  // ── Sidebar ─────────────────────────────────────────────────────────────

  _renderList() {
    const ul = document.getElementById('streetList');
    const empty = document.getElementById('streetListEmpty');
    if (!ul) return;
    if (empty) empty.hidden = this.streets.length > 0;
    ul.innerHTML = this.streets
      .map((s) => {
        if (s.id !== this.activeId) {
          const meta = plural(s.points.length, 'point', 'points');
          return `<li><button type="button" class="street-item" data-id="${s.id}"><span class="nm">${esc(s.name)}</span><span class="meta">${meta}</span></button></li>`;
        }
        // The chosen street: its name can be typed over, and it can go.
        const meta = this._street
          ? `${fmtM(this._street.L)} · ${plural(this._data.rows.length, 'pass', 'passes')}`
          : 'Not along any loaded walk';
        return `<li><div class="street-item active" data-id="${s.id}"><input id="streetNameInput" class="nm" type="text" aria-label="Street name" title="Click to rename" value="${esc(s.name)}"><span class="meta">${meta}</span><button class="track-action-btn street-delete" type="button" id="btnStreetDelete" title="Delete this street"><i class="fa-solid fa-trash"></i></button></div></li>`;
      })
      .join('');
  },

  _deleteActive(btn) {
    const s = this._active();
    if (!s) return;
    if (this._deleteArmed !== s.id) {
      this._deleteArmed = s.id;
      btn.classList.add('armed');
      btn.textContent = 'Delete?';
      btn.title = 'Click again to delete this street';
      setTimeout(() => {
        if (this._deleteArmed === s.id) {
          this._deleteArmed = null;
          if (btn.isConnected) this._renderList();
        }
      }, 3000);
      return;
    }
    const i = this.streets.indexOf(s);
    this.streets.splice(i, 1);
    const next = this.streets[Math.max(0, i - 1)];
    this._select(next ? next.id : null, false);
  },

  // ── Strip panel ─────────────────────────────────────────────────────────

  _renderPanel() {
    const body = document.getElementById('streetBody');
    if (!body) return;
    const s = this._active();
    const st = this._street;
    const d = this._data;
    document.getElementById('streetTitle').textContent = s ? s.name : 'Street';
    const facts = document.getElementById('streetFacts');
    for (const id of ['btnStreetSwap', 'streetColourBy']) {
      const control = /** @type {HTMLButtonElement} */ (
        document.getElementById(id)
      );
      control.disabled = !st;
    }
    if (!this._walks.length) {
      facts.textContent = '';
      body.innerHTML =
        '<div class="street-empty-state">Load walks with GPS to use Street view. Every loaded walk counts.</div>';
      return;
    }
    if (!s) {
      facts.textContent = '';
      body.innerHTML =
        '<div class="street-empty-state"><span>Draw a street on the map to line up every walk along it, 10 m at a time.</span><button class="btn btn-primary" type="button" id="btnStreetNewEmpty">New street</button></div>';
      return;
    }
    if (!st) {
      facts.textContent = '';
      body.innerHTML =
        '<div class="street-empty-state">This street is shorter than 30 m. Drag its points further apart, or draw it again.</div>';
      return;
    }
    facts.innerHTML = `<span class="street-end">A</span>→<span class="street-end">B</span> ${fmtM(st.L)} · ${plural(s.points.length, 'point', 'points')} · ${plural(d.rows.length, 'pass', 'passes')} from ${plural(d.walksOn, 'walk', 'walks')}`;

    const n = d.rows.length;
    let summary;
    if (!n)
      summary =
        '<p class="street-summary warn">No walk goes along more than a quarter of this street. Draw a stretch your walks share.</p>';
    else if (n < StreetStrip.FEW_PASSES)
      summary = `<p class="street-summary warn">Only ${plural(n, 'pass', 'passes')} along this street. That is too few to tell a real spot from luck, so the counts are hidden. Each row still shows what happened on that walk.</p>`;
    else if (!d.spots.length)
      summary = `<p class="street-summary">No 10 m of this street stands out. The busiest spot has ${Math.max(...d.counts)} passes with a strong reaction; luck alone gets up to ${d.luck}, 1 time in 20.</p>`;
    else
      summary = `<p class="street-summary">${d.spots
        .map(
          (sp) =>
            `<b>${fmtM(sp.from * StreetStrip.CELL_M)}–${fmtM(Math.min(st.L, (sp.to + 1) * StreetStrip.CELL_M))}</b>: ${sp.best} of ${n} passes had a strong reaction (luck alone gets up to ${d.luck}, 1 time in 20)`,
        )
        .join('. ')}.</p>`;
    const tn = d.touched.length;
    if (tn)
      summary += `<p class="street-facts">${
        tn > 3
          ? `${tn} other walks`
          : d.touched.map((w) => esc(w.track.name)).join(', ')
      } only ${tn > 1 ? 'touch' : 'touches'} this street for a short way, so ${tn > 1 ? 'they are' : 'it is'} left out.</p>`;

    body.innerHTML = `${summary}${
      n
        ? `<div class="street-grid">
        <div class="street-labels" id="streetLabels"></div>
        <div class="street-scroller" id="streetScroller"><canvas id="streetCanvas"></canvas><div class="street-axis" id="streetAxis"></div></div>
      </div>
      <div class="street-legend">
        <span class="key"><span class="grad"></span>${this.colourBy === 'peak' ? 'No reaction → strong' : '0 → 30 s or more'}</span>
        <span class="key"><span class="sw empty"></span>Not on the street</span>
        <span class="key"><span class="sw start"></span>First 45 s of a recording (left out of the counts)</span>
        <span class="key"><span class="sw stop"></span>Stopped over 30 s</span>
        <span class="key"><span class="sw note"></span>Note</span>
        ${n >= StreetStrip.FEW_PASSES ? '<span class="key"><span class="luck"></span>Luck alone, 1 time in 20</span>' : ''}
      </div>
      <div class="street-info" id="streetInfo"></div>`
        : ''
    }`;
    if (!n) return;
    this._layoutStrip();
    this._drawStrip();
    this._renderInfo();
    const cv = document.getElementById('streetCanvas');
    cv.addEventListener('mousemove', (e) => {
      const h = this._hit(e);
      if (
        !this._hover ||
        h.col !== this._hover.col ||
        h.row !== this._hover.row
      )
        this._setHover(h);
    });
    cv.addEventListener('mouseleave', () => this._setHover(null));
    cv.addEventListener('click', (e) => this._onStripClick(e));
  },

  _layoutStrip() {
    const d = this._data;
    const st = this._street;
    const scroller = document.getElementById('streetScroller');
    if (!scroller) return;
    this._cw = Math.max(5, scroller.clientWidth / st.nCells);
    const { rowH, barsH } = this._rowSizes();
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
      y += 4;
    }
    if (barsH) {
      y += BARS_GAP;
      lay.push({ type: 'bars', y, h: barsH });
      y += barsH;
    }
    this._lay = lay;
    const W = Math.ceil(this._cw * st.nCells);
    const dpr = window.devicePixelRatio || 1;
    const cv = /** @type {HTMLCanvasElement} */ (
      document.getElementById('streetCanvas')
    );
    cv.width = W * dpr;
    cv.height = y * dpr;
    cv.style.width = `${W}px`;
    cv.style.height = `${y}px`;

    const labels = document.getElementById('streetLabels');
    labels.style.height = `${y + 22}px`;
    labels.innerHTML = lay
      .map((it) => {
        const pos = `top:${it.y}px;height:${it.h}px`;
        if (it.type === 'group') {
          const [a, b] = it.dir > 0 ? ['A', 'B'] : ['B', 'A'];
          return `<div class="lab grp" style="${pos}"><span class="street-end">${a}</span>→<span class="street-end">${b}</span><span class="n">${plural(it.n, 'pass', 'passes')}</span></div>`;
        }
        if (it.type === 'row') {
          const r = it.row;
          const part =
            r.share < 0.9
              ? ` <span class="part" title="This pass covers ${Math.round(r.share * 100)}% of the street">${Math.round(r.share * 100)}%</span>`
              : '';
          return `<div class="lab row" data-id="${esc(r.walk.track.id)}" style="${pos}" title="${esc(r.walk.track.name)}"><span class="dot" style="background:${esc(r.walk.track.color)}"></span><span class="nm">${esc(r.walk.track.name)}</span>${part}</div>`;
        }
        return `<div class="lab bars" style="${pos}">Strong reactions<small>Red bars: more than luck</small></div>`;
      })
      .join('');

    const axis = document.getElementById('streetAxis');
    axis.style.width = `${W}px`;
    const every = this._cw * 10 < 7 ? 200 : 100;
    let ax = '';
    for (let m = 0; m <= st.L; m += every)
      ax += `<span style="left:${(m / StreetStrip.CELL_M) * this._cw}px">${m}</span>`;
    axis.innerHTML = ax;
  },

  /**
   * Row and bar heights. Full screen, the rows grow to fill the height left
   * over (up to 3× the usual); otherwise they stay small and the panel
   * scrolls.
   */
  _rowSizes() {
    const d = this._data;
    const showBars = d.rows.length >= StreetStrip.FEW_PASSES;
    const small = { rowH: ROW_H, barsH: showBars ? BARS_H : 0 };
    const panel = document.getElementById('streetPanel');
    const body = document.getElementById('streetBody');
    const grid = body?.querySelector('.street-grid');
    if (!panel?.closest('.panel-fullscreen-overlay') || !grid) return small;
    const header = /** @type {HTMLElement} */ (
      panel.querySelector('.panel-header')
    );
    const bodyStyle = getComputedStyle(body);
    const gap = parseFloat(bodyStyle.rowGap) || 0;
    let other =
      parseFloat(bodyStyle.paddingTop) + parseFloat(bodyStyle.paddingBottom);
    for (const el of body.children)
      if (el !== grid) other += /** @type {HTMLElement} */ (el).offsetHeight;
    other += gap * (body.children.length - 1);
    // Room for the grid, less its axis (22 px) and a scrollbar's worth.
    const room =
      panel.clientHeight - (header?.offsetHeight || 0) - other - 22 - 16;
    const groups = new Set(d.rows.map((r) => r.dir)).size;
    let fixed = groups * (GROUP_H + 4);
    if (showBars) fixed += BARS_GAP + BARS_H;
    const fit = Math.floor((room - fixed) / d.rows.length);
    return { ...small, rowH: Math.max(ROW_H, Math.min(ROW_H * 3, fit)) };
  },

  _drawStrip() {
    const cv = /** @type {HTMLCanvasElement} */ (
      document.getElementById('streetCanvas')
    );
    if (!cv || !this._data) return;
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const d = this._data;
    const n = this._street.nCells;
    const cw = this._cw;
    const gap = cw >= 6 ? 1 : 0.5;
    for (const it of this._lay) {
      if (it.type === 'row') {
        const r = it.row;
        const y = it.y + 1;
        const h = it.h - 2;
        for (let c = 0; c < n; c++) {
          const x = c * cw;
          const w = cw - gap;
          const cell = r.cells[c];
          if (!cell) {
            ctx.fillStyle = EMPTY;
            ctx.fillRect(x, y, w, h);
            continue;
          }
          ctx.fillStyle =
            this.colourBy === 'peak'
              ? scale(peakT(cell.peak))
              : scale(cell.secs / StreetStrip.STOP_S);
          ctx.fillRect(x, y, w, h);
          if (cell.start) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
            ctx.strokeStyle = HATCH;
            ctx.lineWidth = 1;
            for (let k = -h; k < w; k += 3) {
              ctx.beginPath();
              ctx.moveTo(x + k, y + h);
              ctx.lineTo(x + k + h, y);
              ctx.stroke();
            }
            ctx.restore();
          }
          if (cell.secs > StreetStrip.STOP_S) {
            ctx.fillStyle = INK;
            for (const dy of [h * 0.3, h * 0.7]) {
              ctx.beginPath();
              ctx.arc(x + w / 2, y + dy, 1.1, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
        for (const nt of r.notes) {
          const x = nt.cell * cw + cw - gap;
          ctx.fillStyle = INK;
          ctx.beginPath();
          ctx.moveTo(x, it.y + 1);
          ctx.lineTo(x - 5, it.y + 1);
          ctx.lineTo(x, it.y + 6);
          ctx.closePath();
          ctx.fill();
        }
      } else if (it.type === 'bars') {
        const total = d.rows.length;
        for (let c = 0; c < n; c++) {
          const v = d.counts[c];
          if (!v) continue;
          const h = (v / total) * it.h;
          ctx.fillStyle = v > d.luck ? `rgb(${HI.join(',')})` : BAR;
          ctx.fillRect(c * cw, it.y + it.h - h, cw - gap, h);
        }
        const ly = it.y + it.h - (d.luck / total) * it.h;
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = INK;
        ctx.globalAlpha = 0.6;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, ly);
        ctx.lineTo(n * cw, ly);
        ctx.stroke();
        ctx.restore();
        ctx.strokeStyle = RULE;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, it.y + it.h + 0.5);
        ctx.lineTo(n * cw, it.y + it.h + 0.5);
        ctx.stroke();
      }
    }
    const h = this._hover;
    if (h) {
      const first = this._lay.find((it) => it.type === 'row');
      const last = this._lay[this._lay.length - 1];
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        h.col * cw - 0.75,
        first.y - 0.25,
        cw + 0.5,
        last.y + last.h - first.y + 0.5,
      );
      if (h.row) {
        const it = this._lay.find((l) => l.row === h.row);
        ctx.lineWidth = 2;
        ctx.strokeRect(h.col * cw - 1, it.y, cw + 1, it.h);
      }
    }
    document.querySelectorAll('#streetLabels .lab.row').forEach((el) => {
      el.classList.toggle(
        'hl',
        !!h?.row &&
          /** @type {HTMLElement} */ (el).dataset.id ===
            String(h.row.walk.track.id),
      );
    });
  },

  _hit(e) {
    const r = document.getElementById('streetCanvas').getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const col = Math.max(
      0,
      Math.min(this._street.nCells - 1, Math.floor(x / this._cw)),
    );
    const it = this._lay.find((l) => y >= l.y && y < l.y + l.h);
    return { col, row: it?.type === 'row' ? it.row : null };
  },

  _setHover(h) {
    this._hover = h;
    if (!this._data?.rows.length) return;
    this._drawStrip();
    this._styleWalks();
    this._drawHighlight();
    this._renderInfo();
    if (h?.fromMap) {
      const sc = document.getElementById('streetScroller');
      if (sc) {
        const x = h.col * this._cw;
        if (x < sc.scrollLeft + 20 || x > sc.scrollLeft + sc.clientWidth - 20)
          sc.scrollLeft = x - sc.clientWidth / 2;
      }
    }
  },

  _renderInfo() {
    const box = document.getElementById('streetInfo');
    if (!box) return;
    const d = this._data;
    const st = this._street;
    const h = this._hover;
    const notesNear = (col) => {
      const items = [];
      for (const r of d.rows)
        for (const nt of r.notes)
          if (Math.abs(nt.cell - col) <= 3)
            items.push(
              `<li>${esc(r.walk.track.name)}: “${esc(nt.text)}” <span class="muted">${nt.m} m</span></li>`,
            );
      return `<h4>Notes within 30 m</h4>${items.length ? `<ul>${items.join('')}</ul>` : '<span class="muted">None</span>'}`;
    };
    if (!h) {
      const all = d.rows.reduce((k, r) => k + r.notes.length, 0);
      box.innerHTML = `<div><div class="main-line">Point at a square</div><div class="sub">to see that moment and where it was on the map. Click it to open that walk there in Single Track view.</div><div class="muted">On the map the street turns red where more passes reacted than luck alone gets 1 time in 20.</div></div><div><h4>Notes on this street</h4><span class="sub">${
        all
          ? `${all}, marked with a corner on the strip and N on the map.`
          : 'None yet. Notes are added to reactions in Single Track view.'
      }</span></div>`;
      return;
    }
    const s0 = h.col * StreetStrip.CELL_M;
    const where = `${fmtM(s0)}–${fmtM(Math.min(st.L, s0 + StreetStrip.CELL_M))}`;
    const colLine =
      d.rows.length >= StreetStrip.FEW_PASSES
        ? `${d.counts[h.col]} of ${d.rows.length} passes had a strong reaction here (luck alone gets up to ${d.luck} at the busiest spot, 1 time in 20).`
        : `${plural(d.rows.filter((r) => r.cells[h.col]).length, 'pass', 'passes')} went through here.`;
    const cell = h.row?.cells[h.col];
    let left;
    if (h.row && cell) {
      const z = cell.peak;
      const strength = !Number.isFinite(z)
        ? 'no reading'
        : z >= 3
          ? 'very strong'
          : z >= StreetStrip.STRONG_Z
            ? 'strong'
            : z >= 1
              ? 'small'
              : 'none';
      left = `<div class="main-line"><span style="color:${esc(h.row.walk.track.color)}">●</span> ${esc(h.row.walk.track.name)}, ${h.row.dir > 0 ? 'A → B' : 'B → A'}</div>
        <div class="sub">${where}</div>
        <div class="sub">Quick reaction: ${strength}${Number.isFinite(z) ? ` <span class="muted">(z ${z.toFixed(1)})</span>` : ''} · ${Math.round(cell.secs)} s here${cell.secs > StreetStrip.STOP_S ? ' (stopped)' : ''} · ${fmtMin(cell.minute)} into the walk</div>
        ${cell.start ? '<div class="muted">In the first 45 s of the recording, when most walks show a jump. Left out of the counts.</div>' : ''}
        <div class="muted">${colLine}</div>`;
    } else if (h.row)
      left = `<div class="main-line">${esc(h.row.walk.track.name)} wasn't on this street here</div><div class="sub">${where}</div><div class="muted">${colLine}</div>`;
    else
      left = `<div class="main-line">${where}</div><div class="sub">${colLine}</div>`;
    box.innerHTML = `<div>${left}</div><div>${notesNear(h.col)}</div>`;
  },

  _onStripClick(e) {
    const h = this._hit(e);
    const cell = h.row?.cells[h.col];
    if (!cell) return;
    this._openMoment(h.row.walk.track, cell.peakRow);
  },

  /** Single Track view on that walk, the graph centred on that reading. */
  _openMoment(track, row) {
    document.getElementById('btnSingleView')?.click();
    if (AppState.activeTrackId !== track.id)
      Controllers.trackManager?.switchActiveTrack(track.id);
    const a = track.analyzer;
    if (!a.raw[row]) return;
    // The graph's axis is place time: a reading is drawn the Response delay
    // earlier than its own time.
    const t = a.raw[row].time - (a.responseDelay || 0);
    AppState.viewDuration = Math.min(60, AppState.timeAxisSpan);
    AppState.viewStartTime = AppState.clampViewStart(
      t - AppState.viewDuration / 2,
    );
    AppState.zoomFactor = AppState.timeAxisSpan / AppState.viewDuration;
    redraw();
    const p = a.placeOf(row);
    if (p)
      AppState.emit('scrub', {
        lat: p.lat,
        lon: p.lon,
        index: row,
        source: 'graph',
      });
  },

  // ── Project file ────────────────────────────────────────────────────────

  /** Streets for the project file. */
  exportStreets() {
    return {
      streets: this.streets.map((s) => ({
        name: s.name,
        mode: s.mode,
        points: s.points.map((p) => [+p.lat.toFixed(7), +p.lon.toFixed(7)]),
        path: s.path.map((p) => [+p.lat.toFixed(7), +p.lon.toFixed(7)]),
      })),
      activeIndex: this.streets.findIndex((s) => s.id === this.activeId),
    };
  },

  /** Replace the streets with a project file's (none if it has none). */
  importStreets(saved) {
    this._cancelDraw();
    this.streets = [];
    this.activeId = null;
    const latLons = (list) =>
      (list || [])
        .filter(
          (p) =>
            Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
        )
        .map(([lat, lon]) => ({ lat, lon }));
    for (const s of saved?.streets || []) {
      const points = latLons(s.points);
      if (points.length < 2) continue;
      const path = latLons(s.path);
      this.streets.push({
        id: this._nextId++,
        name: String(s.name || `Street ${this.streets.length + 1}`),
        mode: s.mode === 'straight' ? 'straight' : 'road',
        points,
        path: path.length >= 2 ? path : points.slice(),
      });
    }
    const active = this.streets[saved?.activeIndex] || this.streets[0];
    this.activeId = active ? active.id : null;
    if (this.isActive()) this._refreshNow(true);
    else this._renderList();
  },

  // ── Controls ────────────────────────────────────────────────────────────

  _bindOnce() {
    if (this._bound) return;
    this._bound = true;
    const on = (id, ev, fn) =>
      document.getElementById(id)?.addEventListener(ev, fn);
    on('btnStreetNew', 'click', () => this._startDraw());
    this._syncModeButtons(this._drawMode);
    on('streetBody', 'click', (e) => {
      if (/** @type {HTMLElement} */ (e.target).closest('#btnStreetNewEmpty'))
        this._startDraw();
    });
    on('streetHint', 'click', (e) => {
      const act = /** @type {HTMLElement} */ (e.target)
        .closest('[data-act]')
        ?.getAttribute('data-act');
      if (act === 'undo') this._undoPoint();
      else if (act === 'finish') this._finishDraw();
      else if (act === 'cancel') this._cancelDraw();
      else if (act === 'straight') this._stopWaiting?.();
    });
    on('streetList', 'click', (e) => {
      const t = /** @type {HTMLElement} */ (e.target);
      if (t.closest('#btnStreetDelete')) {
        this._deleteActive(t.closest('#btnStreetDelete'));
        return;
      }
      const item = t.closest('.street-item');
      if (!item || this._drawing) return;
      const id = Number(item.getAttribute('data-id'));
      if (id !== this.activeId) this._select(id, true);
    });
    on('streetList', 'input', (e) => {
      const t = /** @type {HTMLInputElement} */ (e.target);
      const s = this._active();
      if (t.id !== 'streetNameInput' || !s) return;
      s.name = t.value.trim() || 'Untitled street';
      document.getElementById('streetTitle').textContent = s.name;
    });
    for (const [id, mode] of [
      ['streetModeRoad', 'road'],
      ['streetModeStraight', 'straight'],
    ])
      on(id, 'click', async () => {
        if (mode === this._drawMode) return;
        this._syncModeButtons(mode);
        if (this._drawing) {
          if (this._mode() === 'road' && !(await this._waitForRoads()))
            this._syncModeButtons('straight');
          this._drawDraft();
          this._renderHint();
          return;
        }
        const s = this._active();
        if (s) {
          s.mode = this._mode();
          this._rebuildPath(s);
        }
      });
    on('btnStreetSwap', 'click', () => {
      const s = this._active();
      if (!s) return;
      s.points.reverse();
      s.path.reverse();
      this._select(s.id, false);
    });
    on('streetColourBy', 'change', (e) => {
      this.colourBy = /** @type {HTMLSelectElement} */ (e.target).value;
      this._renderPanel();
    });
    document.addEventListener('keydown', (e) => {
      if (!this._drawing || !this.isActive()) return;
      const typing = /** @type {HTMLElement} */ (e.target)?.closest?.(
        'input, textarea, select',
      );
      if (e.key === 'Escape') this._cancelDraw();
      else if (e.key === 'Enter' && !typing) this._finishDraw();
      else if (e.key === 'Backspace' && !typing) {
        e.preventDefault();
        this._undoPoint();
      }
    });
    const panel = document.getElementById('streetPanel');
    if (panel && typeof ResizeObserver !== 'undefined') {
      let frame = 0;
      new ResizeObserver(() => {
        if (frame || !this.isActive() || !this._data?.rows.length) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          this._layoutStrip();
          this._drawStrip();
        });
      }).observe(panel);
    }
  },
};

Controllers.street = GSRStreetView;
