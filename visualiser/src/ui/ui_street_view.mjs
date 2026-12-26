/**
 * Street view: draw a street on the map with as many points as its bends
 * need, then see every walk along it lined up 10 m at a time in the strip
 * under the map. The maths is in spatial/street_strip.mjs; the strip panel
 * is street_panel.mjs (mixed in below); this file is the map, the drawing,
 * the sidebar list of streets and the project file.
 *
 * A street is its clicked points plus the path between them (both lat/lon),
 * saved in the project file (collective_project.mjs). "Follow the roads"
 * takes the shortest way along the OpenStreetMap roads between two clicks
 * (spatial/road_network.mjs), loaded the same way as the map's OSM button
 * (and from the same cache); "Straight lines" joins them directly. The path
 * is kept with the street, so a saved street shows without loading roads.
 * The walks are Collective view's: every loaded walk, each analysed with its
 * own settings, on its own smoothed GPS path (snapped to the roads when Snap
 * to Roads is on), placed with the project's Response delay.
 *
 * On the map the street is coloured like the bars in the strip: grey, darker
 * where more passes reacted strongly, red where more than luck alone gets.
 * Notes sit on the street as small labels with a stem to their spot.
 *
 * Drawing: New street, click where it starts, click on each bend, then
 * double-click, press Enter or Finish. Backspace takes the last point back,
 * Esc stops. Following the roads, a click lands on the nearest road within
 * 40 m. After that the points can be dragged.
 *
 * Nothing here may break the rest of the app: entering, leaving, saving and
 * loading are each guarded, so a fault in Street view shows as a notice and
 * the other views carry on.
 */
import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { RoadNetwork } from '../spatial/road_network.mjs';
import { StreetStrip } from '../spatial/street_strip.mjs';
import { StreetLook, StreetPanel } from './street_panel.mjs';

const { esc, fmtM, plural, INK, DRAFT } = StreetLook;
const CONTEXT = 'Street view';

/** Rough length (m) of a lat/lon path, for the sidebar list. */
function pathLength(path) {
  let L = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const k = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
    L += Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * k);
  }
  return L;
}

export const GSRStreetView = {
  // The strip panel's drawing (street_panel.mjs) works on the same state.
  ...StreetPanel,
  /** @type {{ id: number, name: string, mode: string, points: { lat: number, lon: number }[], path: { lat: number, lon: number }[] }[]} */
  streets: [],
  activeId: null,
  /** Streets drawn, changed or deleted since the project was last saved. */
  _unsaved: false,
  colourBy: 'peak',
  /** "Between your clicks": 'road' or 'straight'. */
  _drawMode: 'road',
  /** The map header's Tracks and Background switches (walks; map tiles). */
  showWalks: true,
  showBasemap: true,
  _nextId: 1,
  _frame: null,
  _roadSourceRefs: null,
  _walks: [],
  _results: new Map(),
  /** Passes per street id, from the last time it was worked out. */
  _passCount: new Map(),
  _street: null,
  _data: null,
  _drawing: null,
  _draftFrame: null,
  _dragging: false,
  _hover: null,
  _layers: null,
  _key: null,
  _mapLeave: null,
  _walkLines: new Map(),
  _lay: [],
  _top: null,
  _cw: 6,
  _W: 0,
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

  /** True when there are streets that closing the page would lose. */
  hasUnsavedStreets() {
    return this._unsaved && this.streets.length > 0;
  },

  /** The project file now holds the streets as they are. */
  markStreetsSaved() {
    this._unsaved = false;
  },

  // ── Entering and leaving ────────────────────────────────────────────────

  enter() {
    try {
      this._bindOnce();
      const mm = AppState.mapManager;
      mm?.clearAll();
      const map = mm?.map;
      if (map && !this._layers) {
        this._layers = {
          walks: L.layerGroup().addTo(map),
          street: L.layerGroup().addTo(map),
          hl: L.layerGroup().addTo(map),
          notes: L.layerGroup().addTo(map),
          draft: L.layerGroup().addTo(map),
        };
        this._key = this._makeKey().addTo(map);
        map.on('click', this._onMapClick, this);
        map.on('dblclick', this._onMapDblClick, this);
        map.on('mousemove', this._onMapMove, this);
        map.on('mouseout', this._onMapOut, this);
        map.on('zoomend', this._drawNotes, this);
        // Leaflet's own mouseout can miss a quick exit over a label, so the
        // map's hover also clears when the pointer leaves the map itself.
        this._mapLeave = () => {
          if (this._hover?.fromMap) this._setHover(null);
        };
        map.getContainer().addEventListener('mouseleave', this._mapLeave);
      }
      // The OSM buildings overlay hides in Street view.
      Controllers.ui?.syncOsmOverlay?.();
      this._syncMapSwitches();
      this._refreshNow(true);
    } catch (err) {
      GSRNotices.report(err, CONTEXT, 'Could not open Street view');
    }
  },

  leave() {
    try {
      this._cancelDraw();
      clearTimeout(this._refreshTimer);
      cancelAnimationFrame(this._draftFrame);
      this._draftFrame = null;
      this._hideTip();
      this._renderHint();
    } finally {
      // The map is shared with the other views: always hand it back clean.
      const map = AppState.mapManager?.map;
      if (map && this._layers) {
        for (const g of Object.values(this._layers)) map.removeLayer(g);
        this._key?.remove();
        map.off('click', this._onMapClick, this);
        map.off('dblclick', this._onMapDblClick, this);
        map.off('mousemove', this._onMapMove, this);
        map.off('mouseout', this._onMapOut, this);
        map.off('zoomend', this._drawNotes, this);
        map.getContainer().removeEventListener('mouseleave', this._mapLeave);
        map.doubleClickZoom.enable();
        map
          .getContainer()
          .classList.remove('street-drawing', 'street-no-basemap');
      }
      this._layers = null;
      this._key = null;
      this._walkLines.clear();
      this._hover = null;
      // viewMode is already the next view's, so the OSM overlay returns if on.
      Controllers.ui?.syncOsmOverlay?.();
    }
  },

  /** Walks or their settings changed: work everything out again, shortly. */
  refresh() {
    if (!this.isActive()) return;
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => {
      try {
        this._refreshNow(false);
      } catch (err) {
        GSRNotices.report(err, CONTEXT, 'Could not update Street view');
      }
    }, 150);
  },

  _refreshNow(fit) {
    if (!this.isActive()) return;
    this._prepareWalks();
    if (!this._frame) this._cancelDraw();
    this._select(this.activeId, fit);
  },

  /** Every loaded walk with a position, analysed and in the metre grid. */
  _prepareWalks(origin) {
    const tracks = AppState.collectiveManager?.getActiveTracks() || [];
    for (const t of tracks) {
      const a = t.analyzer;
      if (a.raw.length && a.phasicZ?.length !== a.raw.length)
        a.analyze(t.filterParams || GSR_CONST.GSR_DEFAULT);
      // The walk's path as Collective's map draws it (its own GPS settings,
      // on the roads after Snap to Roads). Built here too: nothing else
      // rebuilds it in Street view after the walks are snapped or unsnapped.
      GpsPipeline.ensureFilteredGps(a, t.gpsFilterParams || {});
    }
    let o = origin || this._active()?.points[0] || null;
    if (!o)
      for (const t of tracks) {
        for (let i = 0; i < t.analyzer.raw.length && !o; i++)
          o = t.analyzer.getCoordinates(i);
        if (o) break;
      }
    const roadSourcesChanged =
      !this._roadSourceRefs ||
      this._roadSourceRefs.length !== tracks.length ||
      tracks.some((t, i) => {
        const prev = this._roadSourceRefs[i];
        return (
          !prev || prev.id !== t.id || prev.osmJson !== t.analyzer?.osmJson
        );
      });
    if (roadSourcesChanged) {
      this._roadSourceRefs = tracks.map((t) => ({
        id: t.id,
        osmJson: t.analyzer?.osmJson,
      }));
      this._roadGeoms = null;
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
      if (!this._roadsSkipped && this.isActive()) GSRNotices.warn(msg, CONTEXT);
    };
    this._roadsLoading = (async () => {
      say('Loading roads from OpenStreetMap…');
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
            ? 'The walks cover too large an area to load its roads. Drawing with straight lines instead.'
            : "Couldn't load the roads from OpenStreetMap (no connection?). Drawing with straight lines instead.",
        );
        return false;
      } catch (err) {
        console.warn('Street view: loading roads failed', err);
        warn(
          "Couldn't load the roads from OpenStreetMap. Drawing with straight lines instead.",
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
      if (!this.streets.includes(s)) return;
      s.mode = 'straight';
      this._syncModeButtons(s.mode);
    }
    if (!this.isActive() || !this._frame || !this.streets.includes(s)) return;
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
          ? 'Each click lands on the nearest road, and the line follows the roads in between.'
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

  _llToXY(ll) {
    return this._frame.toXY(ll.lat, ll.lng);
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
    if (s && this._data) this._passCount.set(s.id, this._data.rows.length);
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

  /** One hover state for map and strip: { col, row, fromMap, top, lane }. */
  _setHover(h) {
    this._hover = h;
    if (!this._data?.rows.length) return;
    this._drawStrip();
    this._styleWalks();
    this._drawHighlight();
    this._renderTip();
  },

  // ── Map ─────────────────────────────────────────────────────────────────

  _drawMap() {
    if (!this._layers) return;
    this._drawWalks();
    this._drawStreet();
    this._drawNotes();
    this._drawHighlight();
    this._drawDraft();
  },

  _drawWalks() {
    const g = this._layers.walks;
    g.clearLayers();
    this._walkLines.clear();
    if (!this.showWalks) return;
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

  /**
   * With a street chosen the walks step back (faint, thin), and pointing at
   * a row brings that one walk forward.
   */
  _styleWalks() {
    const s = this._active();
    const inStrip =
      s && this._data && !this._drawing
        ? new Set(this._data.rows.map((r) => r.walk))
        : null;
    const lit = this._hover?.row?.walk || null;
    for (const [w, line] of this._walkLines) {
      let opacity = 0.6;
      let weight = 2;
      if (inStrip) {
        opacity = inStrip.has(w) ? 0.35 : 0.12;
        weight = 1.5;
      }
      if (lit) {
        opacity = w === lit ? 1 : 0.08;
        weight = w === lit ? 3 : 1.5;
      }
      line.setStyle({ opacity, weight });
      if (w === lit) line.bringToFront();
    }
  },

  /** The point `s` metres along the street (metre grid). */
  _at(s) {
    const line = this._street.line;
    for (let k = 1; k < line.length; k++)
      if (line[k].s >= s) {
        const A = line[k - 1];
        const B = line[k];
        const u = (s - A.s) / (B.s - A.s || 1);
        return { x: A.x + (B.x - A.x) * u, y: A.y + (B.y - A.y) * u };
      }
    return line[line.length - 1];
  },

  /** The street's line between s0 and s1 (m along it), as map points. */
  _between(s0, s1) {
    const pts = [this._at(s0)];
    for (const q of this._street.line) if (q.s > s0 && q.s < s1) pts.push(q);
    pts.push(this._at(s1));
    return pts.map((q) => this._ll(q));
  },

  _cellLine(c) {
    const s0 = c * StreetStrip.CELL_M;
    return this._between(s0, Math.min(this._street.L, s0 + StreetStrip.CELL_M));
  },

  /** Colour of one 10 m on the map (matches the strip's bars). */
  _cellColour(c) {
    const d = this._data;
    if (!d || d.rows.length < StreetStrip.FEW_PASSES) return StreetLook.PLAIN;
    return StreetLook.countColour(d.counts[c], d.luck);
  },

  _drawStreet() {
    const g = this._layers.street;
    g.clearLayers();
    const s = this._active();
    this._syncKey();
    if (!s || this._drawing) return;
    const st = this._street;
    if (st) {
      // A dark edge, then the street in runs of one colour.
      L.polyline(
        st.line.map((q) => this._ll(q)),
        {
          color: INK,
          weight: 9,
          opacity: 0.9,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        },
      ).addTo(g);
      let c0 = 0;
      for (let c = 1; c <= st.nCells; c++) {
        if (c < st.nCells && this._cellColour(c) === this._cellColour(c0))
          continue;
        L.polyline(
          this._between(
            c0 * StreetStrip.CELL_M,
            Math.min(st.L, c * StreetStrip.CELL_M),
          ),
          {
            color: this._cellColour(c0),
            weight: 5,
            opacity: 1,
            lineCap: 'butt',
            lineJoin: 'round',
            interactive: false,
          },
        ).addTo(g);
        c0 = c;
      }
    }
    for (let i = 0; i < s.points.length; i++)
      this._addHandle(g, s, s.points[i], i);
  },

  _addHandle(g, s, p, i) {
    const end = i === 0 || i === s.points.length - 1;
    const size = end ? 20 : 12;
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
      this._layers?.notes.clearLayers();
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
          { color: DRAFT, weight: 6, opacity: 0.9, interactive: false },
        ).addTo(hl);
      }
    });
    m.on('dragend', () => {
      this._dragging = false;
      const ll = m.getLatLng();
      s.points[i] = { lat: ll.lat, lon: ll.lng };
      this._unsaved = true;
      this._rebuildPath(s);
    });
  },

  /**
   * Notes as small labels standing on the street, a stem down to the spot.
   * Labels that would overlap at this zoom join into one ("Busy crossing
   * +2"); pointing at a label lists every note in it.
   */
  _drawNotes() {
    const g = this._layers?.notes;
    if (!g) return;
    g.clearLayers();
    const d = this._data;
    if (!this._street || !d || this._drawing || this._dragging) return;
    const map = AppState.mapManager.map;
    const items = [];
    for (const r of d.rows)
      for (const nt of r.notes) {
        const ll = this._ll(this._at(nt.m));
        items.push({ r, nt, ll, px: map.latLngToContainerPoint(ll) });
      }
    if (!items.length) return;
    items.sort((p, q) => p.nt.m - q.nt.m);
    const chipW = (text) => Math.min(170, 30 + text.length * 6.2);
    const groups = [];
    for (const it of items) {
      const gr = groups.find(
        (x) =>
          Math.abs(x.items[0].px.x - it.px.x) <
            (chipW(x.items[0].nt.text) + chipW(it.nt.text)) / 2 + 6 &&
          Math.abs(x.items[0].px.y - it.px.y) < 26,
      );
      if (gr) gr.items.push(it);
      else groups.push({ items: [it] });
    }
    for (const gr of groups) {
      const first = gr.items[0];
      const more = gr.items.length - 1;
      const marker = L.marker(first.ll, {
        keyboard: false,
        zIndexOffset: 500,
        icon: L.divIcon({
          className: 'street-note',
          html: `<span class="street-note-chip"><i class="fa-solid fa-comment"></i><span class="tx">${esc(first.nt.text)}</span>${more ? `<b>+${more}</b>` : ''}</span><span class="street-note-stem"></span><span class="street-note-dot"></span>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
          tooltipAnchor: [0, -46],
        }),
      }).addTo(g);
      marker.bindTooltip(
        `<ul class="street-note-list">${gr.items
          .map(
            (x) =>
              `<li><span class="dot" style="background:${esc(x.r.walk.track.color)}"></span><span><b>${esc(StreetLook.walkLabel(x.r.walk.track, true))}</b> · ${x.nt.m} m<br>“${esc(x.nt.text)}”</span></li>`,
          )
          .join(
            '',
          )}</ul><div class="street-note-foot">Click to open ${more ? 'the first one' : 'it'} in Single Track view</div>`,
        { direction: 'top', className: 'street-note-tip', opacity: 1 },
      );
      marker.on('mouseover', () =>
        this._setHover({
          col: first.nt.cell,
          row: null,
          fromMap: true,
          note: true,
        }),
      );
      marker.on('mouseout', () => {
        if (this._hover?.note) this._setHover(null);
      });
      marker.on('click', () =>
        this._openMoment(first.r.walk.track, first.nt.i),
      );
    }
  },

  /** The spot being pointed at: a ring on the street, plus that pass's readings. */
  _drawHighlight() {
    const g = this._layers?.hl;
    if (!g || this._dragging) return;
    g.clearLayers();
    const h = this._hover;
    if (!h || !this._street || this._drawing) return;
    const mid = this._ll(this._at((h.col + 0.5) * StreetStrip.CELL_M));
    L.polyline(this._cellLine(h.col), {
      color: INK,
      weight: 5,
      opacity: 1,
      lineCap: 'butt',
      interactive: false,
    }).addTo(g);
    L.circleMarker(mid, {
      radius: 10,
      color: INK,
      weight: 2.5,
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
    if (h.fromMap && !h.note)
      L.tooltip({
        permanent: true,
        direction: 'top',
        offset: [0, -12],
        className: 'street-map-tip',
        interactive: false,
      })
        .setLatLng(mid)
        .setContent(
          `<b>${StreetLook.cellRange(h.col, this._street.L)}</b><br>${this._columnLine(h.col)}`,
        )
        .addTo(g);
  },

  /** The map's small key: what the street's colours mean. */
  _makeKey() {
    const Key = L.Control.extend({
      options: { position: 'bottomleft' },
      onAdd: () => {
        const div = L.DomUtil.create('div', 'street-map-key');
        div.hidden = true;
        L.DomEvent.disableClickPropagation(div);
        return div;
      },
    });
    return new Key();
  },

  _syncKey() {
    const div = this._key?.getContainer?.();
    if (!div) return;
    const d = this._data;
    if (!this._street || !d?.rows.length || this._drawing) {
      div.hidden = true;
      return;
    }
    div.hidden = false;
    div.innerHTML =
      d.rows.length < StreetStrip.FEW_PASSES
        ? '<span>Too few passes to count reactions along this street.</span>'
        : `<span class="ramp"></span><span>More passes reacted strongly</span><span class="sw"></span><span>More than luck</span>`;
  },

  _onMapClick(e) {
    if (!this._drawing || !this._frame) return;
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
    d.push(this._snapClick(this._llToXY(e.latlng), this._drawMode));
    this._drawDraft();
    this._renderHint();
  },

  _onMapDblClick() {
    if (this._drawing) this._finishDraw();
  },

  _onMapMove(e) {
    if (this._drawing && this._frame) {
      this._drawing.cursor = this._snapClick(
        this._llToXY(e.latlng),
        this._drawMode,
      );
      if (!this._draftFrame)
        this._draftFrame = requestAnimationFrame(() => {
          this._draftFrame = null;
          this._drawDraft();
        });
      return;
    }
    if (!this._street || !this._data?.rows.length || this._dragging) return;
    // Over a note's label the note's own card shows, not the street's.
    if (e.originalEvent?.target?.closest?.('.street-note')) return;
    const map = AppState.mapManager.map;
    const q = this._llToXY(e.latlng);
    const p = StreetStrip.project(this._street, q.x, q.y);
    const metresPerPx =
      map.distance(
        map.containerPointToLatLng([0, 0]),
        map.containerPointToLatLng([10, 0]),
      ) / 10;
    if (p.off < Math.max(15, 10 * metresPerPx)) {
      const col = Math.min(
        this._street.nCells - 1,
        Math.floor(p.s / StreetStrip.CELL_M),
      );
      if (this._hover?.col !== col || !this._hover?.fromMap)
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

  async _startDraw() {
    if (!this.isActive() || !this._layers || this._drawing) return;
    if (!this._walks.length) {
      GSRNotices.warn(
        'Load walks with GPS first: a street is drawn where they went.',
        CONTEXT,
      );
      return;
    }
    // A street is drawn on the map above, so expand it right away (before
    // waiting on Overpass) so the map and status hint are immediately visible.
    const mapPanel = document.getElementById('mapPanel');
    if (mapPanel?.classList.contains('collapsed')) {
      document.getElementById('btnMapCollapse')?.click();
      AppState.mapManager?.map?.invalidateSize?.();
    }
    if (this._drawMode === 'road' && !(await this._waitForRoads()))
      this._syncModeButtons('straight');
    if (!this.isActive() || !this._layers || this._drawing) return;
    // A street is drawn along the roads the walks took, so show both again
    // if either switch was off (the buttons turn on to match).
    this.showWalks = true;
    this.showBasemap = true;
    this._syncMapSwitches();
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
        CONTEXT,
      );
      return;
    }
    const mode = this._drawMode;
    const path = this._pathOf(d.points, mode);
    if (!StreetStrip.buildLine(path)) {
      GSRNotices.warn(
        'That street is shorter than 30 m. Add a point further along.',
        CONTEXT,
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
    this._unsaved = true;
    this._endDraw();
    this._select(s.id, false);
  },

  _draftLength() {
    const d = this._drawing;
    if (!d || d.points.length < 2) return 0;
    const line = StreetStrip.resample(
      this._pathOf(d.points, this._drawMode),
      5,
    );
    return line[line.length - 1].s;
  },

  _drawDraft() {
    const g = this._layers?.draft;
    if (!g) return;
    g.clearLayers();
    const d = this._drawing;
    if (!d) return;
    const mode = this._drawMode;
    if (d.points.length > 1)
      L.polyline(
        this._pathOf(d.points, mode).map((q) => this._ll(q)),
        { color: DRAFT, weight: 5, opacity: 0.9, interactive: false },
      ).addTo(g);
    const last = d.points[d.points.length - 1];
    if (last && d.cursor) {
      const next = this._piece(last, d.cursor, mode);
      L.polyline(
        next.map((q) => this._ll(q)),
        {
          color: DRAFT,
          weight: 3,
          opacity: 0.8,
          dashArray: '6 6',
          interactive: false,
        },
      ).addTo(g);
    }
    d.points.forEach((q, i) => {
      L.circleMarker(this._ll(q), {
        radius: i === 0 ? 6 : 4.5,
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
        opacity: 0.3,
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
      hint.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span class="street-hint-busy">${esc(busy)}</span>${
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
    const cancel =
      '<button class="btn" type="button" data-act="cancel">Cancel</button>';
    const undo =
      '<button class="btn" type="button" data-act="undo" title="Backspace">Undo</button>';
    if (!n) {
      hint.innerHTML = `<span class="street-hint-text"><b>Click where the street starts</b></span>${cancel}`;
      return;
    }
    if (n === 1) {
      const how =
        this._drawMode === 'road'
          ? ' (the line follows the roads)'
          : ', and on each bend on the way';
      hint.innerHTML = `<span class="street-hint-text"><b>Now click where it ends</b><span class="muted">${how}</span></span>${undo}${cancel}`;
      return;
    }
    hint.innerHTML = `<span class="street-hint-text"><b>${fmtM(this._draftLength())}</b><span class="muted"> · keep clicking, or double-click to finish</span></span>${undo}<button class="btn fill" type="button" data-act="finish" title="Enter">Finish</button>${cancel}`;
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
        const len =
          s.id === this.activeId && this._street
            ? this._street.L
            : pathLength(s.path);
        const passes = this._passCount.get(s.id);
        const meta = `${fmtM(len)}${passes != null ? ` · ${plural(passes, 'pass', 'passes')}` : ''}`;
        if (s.id !== this.activeId)
          return `<li><button type="button" class="street-item" data-id="${s.id}"><span class="nm">${esc(s.name)}</span><span class="meta">${meta}</span></button></li>`;
        // The chosen street: its name can be typed over, and it can go.
        return `<li><div class="street-item active" data-id="${s.id}"><input id="streetNameInput" class="nm" type="text" aria-label="Street name" title="Click to rename" value="${esc(s.name)}"><span class="meta">${this._street ? meta : 'Not along any loaded walk'}</span><button class="track-action-btn street-delete" type="button" id="btnStreetDelete" title="Delete this street"><i class="fa-solid fa-trash-can"></i></button></div></li>`;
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
    this._unsaved = true;
    this._passCount.delete(s.id);
    const next = this.streets[Math.max(0, i - 1)];
    this._select(next ? next.id : null, false);
  },

  /** Single Track view on that walk, the graph centred on that reading. */
  _openMoment(track, row) {
    Controllers.events?.showView('single');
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

  /** Streets for the project file (null if they can't be written). */
  exportStreets() {
    try {
      return {
        streets: this.streets.map((s) => ({
          name: s.name,
          mode: s.mode,
          points: s.points.map((p) => [+p.lat.toFixed(7), +p.lon.toFixed(7)]),
          path: s.path.map((p) => [+p.lat.toFixed(7), +p.lon.toFixed(7)]),
        })),
        activeIndex: this.streets.findIndex((s) => s.id === this.activeId),
      };
    } catch (err) {
      // A bad street must never stop the project being saved.
      GSRNotices.report(err, CONTEXT, 'Could not save streets in the project');
      return null;
    }
  },

  /** Replace the streets with a project file's (none if it has none). */
  importStreets(saved) {
    try {
      this._cancelDraw();
      this.streets = [];
      this.activeId = null;
      this._unsaved = false;
      this._passCount.clear();
      const latLons = (list) =>
        (Array.isArray(list) ? list : [])
          .filter(
            (p) =>
              Array.isArray(p) &&
              Number.isFinite(p[0]) &&
              Number.isFinite(p[1]),
          )
          .map(([lat, lon]) => ({ lat, lon }));
      for (const s of Array.isArray(saved?.streets) ? saved.streets : []) {
        const points = latLons(s?.points);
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
    } catch (err) {
      // A bad street must never stop the rest of the project loading.
      GSRNotices.report(
        err,
        CONTEXT,
        'Could not load streets from the project',
      );
    }
  },

  // ── Controls ────────────────────────────────────────────────────────────

  _syncColourButtons() {
    for (const b of document.querySelectorAll('[data-street-colour]')) {
      const on =
        /** @type {HTMLElement} */ (b).dataset.streetColour === this.colourBy;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  },

  /**
   * The map header's Tracks and Background switches: their buttons, the
   * walks on the map and the map tiles under them (hidden by a class on the
   * map, which leave() takes off, so the other views always get their map).
   */
  _syncMapSwitches() {
    for (const [id, on] of /** @type {[string, boolean][]} */ ([
      ['btnStreetTracks', this.showWalks],
      ['btnStreetBasemap', this.showBasemap],
    ])) {
      const b = document.getElementById(id);
      b?.classList.toggle('active', on);
      b?.setAttribute('aria-pressed', String(on));
    }
    AppState.mapManager?.map
      ?.getContainer()
      .classList.toggle('street-no-basemap', !this.showBasemap);
  },

  _bindOnce() {
    if (this._bound) return;
    this._bound = true;
    const on = (id, ev, fn) =>
      document.getElementById(id)?.addEventListener(ev, fn);
    on('btnStreetNew', 'click', () => this._startDraw());
    on('btnStreetTracks', 'click', () => {
      this.showWalks = !this.showWalks;
      this._syncMapSwitches();
      if (this._layers) this._drawWalks();
    });
    on('btnStreetBasemap', 'click', () => {
      this.showBasemap = !this.showBasemap;
      this._syncMapSwitches();
    });
    this._syncModeButtons(this._drawMode);
    this._syncColourButtons();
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
      this._unsaved = true;
      document.getElementById('streetTitle').textContent = s.name;
    });
    on('streetList', 'keydown', (e) => {
      const t = /** @type {HTMLInputElement} */ (e.target);
      if (t.id === 'streetNameInput' && e.key === 'Enter') t.blur();
    });
    for (const [id, mode] of [
      ['streetModeRoad', 'road'],
      ['streetModeStraight', 'straight'],
    ])
      on(id, 'click', async () => {
        if (mode === this._drawMode) return;
        this._syncModeButtons(mode);
        if (this._drawing) {
          if (this._drawMode === 'road' && !(await this._waitForRoads())) {
            if (!this._drawing) return;
            this._syncModeButtons('straight');
          }
          if (!this._drawing) return;
          this._drawDraft();
          this._renderHint();
          return;
        }
        const s = this._active();
        if (s) {
          s.mode = this._drawMode;
          this._unsaved = true;
          this._rebuildPath(s);
        }
      });
    on('btnStreetSwap', 'click', () => {
      const s = this._active();
      if (!s) return;
      s.points.reverse();
      s.path.reverse();
      this._unsaved = true;
      this._select(s.id, false);
    });
    for (const b of document.querySelectorAll('[data-street-colour]'))
      b.addEventListener('click', () => {
        const v = /** @type {HTMLElement} */ (b).dataset.streetColour;
        if (v === this.colourBy) return;
        this.colourBy = v;
        this._syncColourButtons();
        this._renderPanel();
      });
    // Heard before the page's other keys (capture), so Esc while drawing only
    // stops the drawing: it is marked used, and a full-screen map stays full
    // screen (GSRLayoutManager skips a used Esc).
    document.addEventListener(
      'keydown',
      (e) => {
        if (!this._drawing || !this.isActive()) return;
        const typing = /** @type {HTMLElement} */ (e.target)?.closest?.(
          'input, textarea, select',
        );
        if (e.key === 'Escape') {
          e.preventDefault();
          this._cancelDraw();
        } else if (e.key === 'Enter' && !typing) this._finishDraw();
        else if (e.key === 'Backspace' && !typing) {
          e.preventDefault();
          this._undoPoint();
        }
      },
      true,
    );
    const panel = document.getElementById('streetPanel');
    if (panel && typeof ResizeObserver !== 'undefined') {
      let frame = 0;
      new ResizeObserver(() => {
        if (frame || !this.isActive() || !this._data?.rows.length) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          this._hideTip();
          this._layoutStrip();
          this._drawStrip();
        });
      }).observe(panel);
    }
  },
};

Controllers.street = GSRStreetView;
