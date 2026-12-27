/**
 * GSRGlobeManager — replay tour: a sped-up real-time replay of the walk.
 * Class layer for GSRGlobeManager's replay tour
 * (`GSRGlobeReplayTour extends GSRGlobeHotspotTour`). One of two tours; the
 * shared controls (stopTour, pauseTour, tourNext, …) live in globe3d/tour.mjs
 * and dispatch to this layer's _stop/_pause/_resume/_stepReplayTour while
 * `this._tourMode === 'replay'`.
 *
 * A replay clock runs through the walk at REPLAY_BASE_SPEED × real time
 * (scaled by the shared Up/Down `_autoCameraSpeed` dial). Only the part of the
 * walk the clock has reached is drawn:
 *   - the arousal wall is rebuilt with one hidden GeometryInstance per segment
 *     (see the `globe._replay` branch of GlobeTrackWall.render in
 *     ./track_wall.mjs, which also records `this._replaySegs`), and each
 *     segment is shown once the clock passes its end time, then fades away
 *     with age (see trailOpacity);
 *   - the segment the clock is currently inside is drawn by a small dynamic
 *     "head" wall entity that grows smoothly from the segment start to the
 *     clock position;
 *   - peak circles/labels and hotspot stars appear once the clock reaches
 *     the place they are drawn at (the Response delay before the peak).
 * A chase camera follows the head from behind and to one side, easing round
 * as the walk turns while keeping whatever zoom/tilt the user gives it.
 * Stopping the replay (or reaching the end) rebuilds the normal full, merged
 * wall.
 */
import { GeoUtils } from '../../gps/geo_utils.mjs';
import { GSRGlobeHotspotTour } from './hotspot_tour.mjs';

// Walk seconds replayed per real second at the default 1× auto-camera speed.
// The Up/Down shortcuts scale it 0.25×–4× (5×–80× real time).
const REPLAY_BASE_SPEED = 20;
// Matches the wall's own time-gap rule (GlobeTrackWall.render): a pause or lost
// fix longer than this is skipped straight over rather than replayed as dead air.
const GAP_SKIP_S = 15.0;
// Longest real-time step one frame may take, so a backgrounded tab doesn't
// leap the replay forward on return.
const MAX_FRAME_S = 0.25;
// Chase-camera defaults; the user's own zoom/tilt replaces them once they touch
// the camera. The camera sits behind and to the right of the walker, looking
// this far left of the direction of travel: straight behind would see the
// wall edge-on and hide its height profile.
const CHASE_SIDE_DEG = -58.0;
const CHASE_RANGE_M = 260.0;
const CHASE_PITCH_DEG = -28.0;
// The direction of travel runs from where the route was last this far from the
// walker to where it next will be. A distance, not a time: GPS wander while
// the walker stands still, and small wiggles in the line, then don't swing the
// camera round.
const BEARING_REACH_M = 40.0;
// Exponential ease rate (1/s, real time) of the camera heading towards the
// direction of travel, applied twice so a turn starts and ends gently — ~2 s
// to cover most of it.
const HEADING_EASE_PER_S = 1.0;
// Same kind of ease (1/s, real time) for the camera's aim height. The wall's
// height follows the GSR signal sample-to-sample, so aiming straight at it
// bobs the camera up and down; this lags it by ~1.5 s instead.
const AIM_HEIGHT_EASE_PER_S = 0.7;
// The camera's ground aim point is the route averaged over a window centred on
// the replay head (triangular weights, AIM_WINDOW_SAMPLES per side), not the
// head itself: uneven GPS point spacing makes the head speed up and slow down
// point-to-point, which jerks the camera forwards and backwards. The route
// ahead is already recorded, so a centred window smooths without any lag. The
// half-width is AIM_WINDOW_REAL_S of real time at the current replay speed,
// but never under AIM_WINDOW_MIN_S of walk time.
const AIM_WINDOW_REAL_S = 1.0;
const AIM_WINDOW_MIN_S = 4.0;
const AIM_WINDOW_SAMPLES = 6;
// Left/Right hotspot jumps land this many walk seconds before the hotspot so
// its rise is seen being drawn.
const HOTSPOT_LEAD_S = 4.0;
// The track behind the walker fades away with age. It is whole for this share
// of `trailSeconds` (the Replay Track Fade slider), then thins out to nothing.
const TRAIL_WHOLE_SHARE = 0.4;
// It thins out in this many steps: too small to see, and a piece of track is
// redrawn only when it takes one.
const TRAIL_STEPS = 64;

/**
 * Opacity, 0 to 1, of what the walker passed `ageS` walk seconds ago; 0 for
 * what is still ahead (a negative age). `trailSeconds` Infinity = no fading.
 */
const trailOpacity = (ageS, trailSeconds) => {
  if (ageS < 0) return 0;
  if (ageS <= trailSeconds * TRAIL_WHOLE_SHARE) return 1;
  const left = (trailSeconds - ageS) / (trailSeconds * (1 - TRAIL_WHOLE_SHARE));
  return Math.max(0, Math.round(left * TRAIL_STEPS) / TRAIL_STEPS);
};

/** Exponential ease of `from` towards `to` at `ratePerSec` over `dtSec`. */
const ease = (from, to, ratePerSec, dtSec) =>
  from + (to - from) * (1 - Math.exp(-ratePerSec * dtSec));

const nowMs = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

export class GSRGlobeReplayTour extends GSRGlobeHotspotTour {
  /**
   * Register a progress callback for the replay, fired every tick with
   * `{ time, lat, lon, origIdx, drawIdx }` for the replay head, and with
   * `null` once the replay stops.
   */
  onReplayTourProgress(cb) {
    this._replayCallback = typeof cb === 'function' ? cb : null;
  }

  /**
   * Toggle the replay tour. Starting it stops a running hotspot tour first,
   * so the button always ends up running this one unless it already was.
   */
  toggleReplayTour() {
    if (this._isTouring && this._tourMode === 'replay') this.stopTour();
    else this.startReplayTour();
    return this._isTouring;
  }

  /** Start the replay from the beginning of the walk. */
  startReplayTour() {
    const pts = this.currentDrawPoints;
    if (!this.viewer || !pts || pts.length < 2) return;
    if (this._isTouring) this.stopTour();
    if (this._isOrbiting) this.stopOrbit();
    this.releaseFollowScrub();
    // A flight still landing, such as the one that opens the 3D view, would
    // fight the chase camera for the view.
    this._cancelTourFlight();

    this._isTouring = true;
    this._isPaused = false;
    this._tourMode = 'replay';
    this._replay = {
      time: pts[0].time,
      lastTickMs: null,
      // Chase camera. `target` is the last look-at point, so the user's zoom
      // can be read back as the camera's distance to it; `setHeading` and
      // `setPitch` are the camera's angles just after that look, so a drag or
      // tilt shows as a change from them.
      target: null,
      setHeading: null,
      setPitch: null,
      range: CHASE_RANGE_M,
      pitch: Cesium.Math.toRadians(CHASE_PITCH_DEG),
      heading: null,
      // `heading` eases towards `turnTo`, which eases towards `chaseHeading`,
      // the last clear direction of travel.
      turnTo: null,
      chaseHeading: null,
      aimHeight: null,
      // Only segments [from, to) of _replaySegs are drawn on `wallRef`; reset
      // when a rebuild swaps the wall primitive.
      from: 0,
      to: 0,
      wallRef: null,
      headSeg: null,
    };

    // Rebuild in replay mode: per-segment hidden wall, no ground path, and
    // markers hidden until reached (_rebuildLayers applies the reveal).
    this._rebuildLayers();
    this._addReplayHead();

    this._holdContinuousRender();
    this._replayRemoveTick = this.viewer.clock.onTick.addEventListener(() =>
      this._replayTick(nowMs()),
    );
  }

  /** Stop the replay and put the normal full track back (via stopTour). */
  _stopReplayTour() {
    const wasRunning = Boolean(this._replay);
    this._isTouring = false;
    this._isPaused = false;
    this._tourMode = null;
    if (!wasRunning) return;

    this.tourVoice?.stop();
    this._replay = null;
    this._replaySegs = [];
    if (this._replayRemoveTick) {
      this._replayRemoveTick();
      this._replayRemoveTick = null;
    }
    if (this.viewer) {
      if (this._replayHeadEntity) {
        this.viewer.entities.remove(this._replayHeadEntity);
      }
      this.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      this._releaseContinuousRender();
      if (this.currentAnalyzer && this.currentDrawPoints?.length >= 2) {
        this._rebuildLayers();
      }
    }
    this._replayHeadEntity = null;
    if (this._replayCallback) this._replayCallback(null);
  }

  /** Freeze the replay clock; the camera stays free to look around. */
  _pauseReplayTour() {
    this._isPaused = true;
  }

  _resumeReplayTour() {
    this._isPaused = false;
  }

  /**
   * Jump the clock to just before the next (`delta` > 0) or previous hotspot,
   * implicitly un-pausing. Past the last one Next is a no-op; before the
   * first, Previous goes back to the start of the walk.
   */
  _stepReplayTour(delta) {
    const r = this._replay;
    if (!r) return;
    const times = this._replayHotspotTimes();
    let t;
    if (delta > 0) {
      t = times.find((h) => h > r.time + 0.5);
    } else {
      const earlier = times.filter((h) => h < r.time - 1.0);
      t = earlier.length
        ? earlier[earlier.length - 1]
        : this.currentDrawPoints[0].time;
    }
    if (t === undefined) return;
    this.tourVoice?.stop();
    r.time = t;
    r.jumped = true;
    this._isPaused = false;
    this._applyReplayReveal();
  }

  /**
   * Hotspot jump targets (walk seconds), ascending: the time the walker was
   * at each curated hotspot's place, less HOTSPOT_LEAD_S. Falls back to plain peaks when
   * the walk has no hotspots.
   */
  _replayHotspotTimes() {
    const hotspots = this._tourHotspots();
    const events = hotspots.length ? hotspots : this.currentPeaks || [];
    const start = this.currentDrawPoints[0].time;
    const delay = this.currentAnalyzer?.responseDelay || 0;
    return events
      .filter((pk) => pk && !pk.excluded && typeof pk.time === 'number')
      .map((pk) => Math.max(start, pk.time - delay - HOTSPOT_LEAD_S))
      .sort((x, y) => x - y);
  }

  /**
   * One replay frame: advance the clock (unless paused or the wall is still
   * compiling), skip time gaps, reveal, move the camera, report progress.
   */
  _replayTick(tickMs) {
    const r = this._replay;
    const pts = this.currentDrawPoints;
    if (!r || !this.viewer || !pts || pts.length < 2) return;
    const dt =
      r.lastTickMs == null
        ? 0
        : Math.min(MAX_FRAME_S, (tickMs - r.lastTickMs) / 1000);
    r.lastTickMs = tickMs;

    const wallReady = !this.wallPrimitive || this.wallPrimitive.ready;
    if (!this._isPaused && wallReady) {
      // While a voice note plays, the walk goes at its pace: the clock is
      // wherever the note has got to, so the two can't drift apart.
      const heard = this.tourVoice?.walkTime();
      if (Number.isFinite(heard)) {
        r.time = heard;
      } else {
        r.time += dt * this._replaySpeed();
        r.time = this._skipReplayGap(r.time);
      }
    }

    if (r.time >= pts[pts.length - 1].time) {
      this.stopTour();
      this.flyToTrack(false);
      return;
    }

    this._applyReplayReveal();
    const head = this._replayHeadPoint(r.time);
    if (!this._isPaused) this._updateReplayCamera(head, dt);
    // The scrub dot rides the wall's growing tip, so it glides with it
    // rather than snapping to the nearest recorded point; in a skipped gap
    // (no head segment) it sits at the head.
    const tip = r.tip;
    if (tip) this.setScrubPosition(tip.lat, tip.lon, tip.height);
    else this.setScrubPosition(head.lat, head.lon);
    // Cesium has already placed this frame's entities (the dot and the wall's
    // tip) by the time this tick runs. Place them again, or they are drawn a
    // frame behind the camera and jerk back whenever a frame is slow.
    this.viewer.dataSourceDisplay?.update(this.viewer.clock.currentTime);
    if (this._replayCallback) {
      const jumped = Boolean(r.jumped);
      r.jumped = false;
      this._replayCallback(jumped ? { ...head, jumped: true } : head);
    }
  }

  /** Walk seconds replayed per real second right now. */
  _replaySpeed() {
    if (this.tourVoice) return 1.0; // a voice note is heard at real speed
    return REPLAY_BASE_SPEED * (this._autoCameraSpeed || 1.0);
  }

  // ── Replay clock → track position ────────────────────────────────────────

  /** Index of the last drawn point at or before `time` (binary search). */
  _drawIndexAtTime(time) {
    const pts = this.currentDrawPoints;
    let lo = 0;
    let hi = pts.length - 1;
    if (time <= pts[0].time) return 0;
    if (time >= pts[hi].time) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].time <= time) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Jump over a >GAP_SKIP_S pause/lost-fix gap to the next recorded point. */
  _skipReplayGap(time) {
    const pts = this.currentDrawPoints;
    const i = this._drawIndexAtTime(time);
    const next = pts[i + 1];
    if (next && next.time - pts[i].time > GAP_SKIP_S) return next.time;
    return time;
  }

  /**
   * Full-resolution replay head at `time`: position interpolated between the
   * two surrounding drawn points, plus the origIdx of the one at/before it
   * (for the graph cursor).
   */
  _replayHeadPoint(time) {
    const pts = this.currentDrawPoints;
    const i = this._drawIndexAtTime(time);
    const p = pts[i];
    const q = pts[i + 1];
    let f = 0;
    if (q && q.time > p.time && q.time - p.time <= GAP_SKIP_S) {
      f = Math.min(1, Math.max(0, (time - p.time) / (q.time - p.time)));
    }
    return {
      time,
      lat: q ? p.lat + (q.lat - p.lat) * f : p.lat,
      lon: q ? p.lon + (q.lon - p.lon) * f : p.lon,
      origIdx: p.origIdx,
      drawIdx: i,
    };
  }

  // ── Reveal: wall segments, growing head, markers ─────────────────────────

  /**
   * Bring the wall segments' and markers' visibility in line with the replay
   * clock. Called every tick, on a seek, and by _rebuildLayers after a
   * mid-replay rebuild.
   */
  _applyReplayReveal() {
    const r = this._replay;
    if (!r) return;
    this._drawReplayWall(r);
    this._locateReplayHeadSegment(r);
    this._applyReplayMarkers(r.time);
  }

  /** Index of the first wall segment that ends after walk time `time`. */
  _firstSegmentAfter(time) {
    const segs = this._replaySegs || [];
    let lo = 0;
    let hi = segs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].t1 <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Draw the walked wall segments, each at the opacity for its age. Looks only
   * at those drawn last time or due now, so a jump either way, or a new
   * `trailSeconds`, needs nothing extra. Waits (draws nothing) while the
   * primitive is still compiling.
   */
  _drawReplayWall(r) {
    const prim = this.wallPrimitive;
    if (prim !== r.wallRef) {
      r.wallRef = prim;
      r.from = 0;
      r.to = 0;
    }
    if (
      !prim?.ready ||
      typeof prim.getGeometryInstanceAttributes !== 'function'
    )
      return;
    const from = this._firstSegmentAfter(r.time - this.trailSeconds);
    const to = this._firstSegmentAfter(r.time);
    const end = Math.max(to, r.to);
    for (let i = Math.min(from, r.from); i < end; i++) {
      const seg = this._replaySegs[i];
      const opacity = trailOpacity(r.time - seg.t1, this.trailSeconds);
      if (opacity === seg.opacity) continue;
      seg.opacity = opacity;
      const attrs = prim.getGeometryInstanceAttributes(seg.id);
      if (!attrs) continue;
      attrs.show = Cesium.ShowGeometryInstanceAttribute.toValue(opacity > 0);
      attrs.color = Cesium.ColorGeometryInstanceAttribute.toValue(
        seg.color.withAlpha(seg.color.alpha * opacity),
      );
    }
    r.from = from;
    r.to = to;
  }

  /**
   * The head segment: the first one not yet fully passed, if the clock has
   * actually entered it (it may be sitting in a gap before it). Sets
   * `r.headSeg`, and `r.tip` ({lat, lon, height} of the
   * wall's growing end, or null) for the head wall entity and scrub dot.
   */
  _locateReplayHeadSegment(r) {
    const seg = this._replaySegs?.[this._firstSegmentAfter(r.time)];
    if (seg && seg.t0 <= r.time && seg.t1 > seg.t0) {
      const f = (r.time - seg.t0) / (seg.t1 - seg.t0);
      r.headSeg = seg;
      r.tip = {
        lat: seg.a.lat + (seg.b.lat - seg.a.lat) * f,
        lon: seg.a.lon + (seg.b.lon - seg.a.lon) * f,
        height: seg.h1 + (seg.h2 - seg.h1) * f,
      };
    } else {
      r.headSeg = null;
      r.tip = null;
    }
  }

  /**
   * Show a peak circle / label / delay connector / hotspot star only once
   * the replay reaches the place it is drawn at, and fade it with the track
   * under it. Every marker carries its analyzer.peaks index — directly or in
   * its pick `id` — see globe3d/peaks.mjs.
   */
  _applyReplayMarkers(t) {
    const peaks = this.currentAnalyzer?.peaks || [];
    // The replay clock runs along the route (place time); a marker sits where
    // its peak was caused, the Response delay before the peak.
    const delay = this.currentAnalyzer?.responseDelay || 0;
    const apply = (o) => {
      if (!o) return;
      const idx = o._biomapPeakIndex ?? o.id?._biomapPeakIndex;
      const pk = peaks[idx];
      if (!pk || typeof pk.time !== 'number') return;
      const opacity = trailOpacity(t - (pk.time - delay), this.trailSeconds);
      const show = opacity > 0;
      // Also checked every time: focusing a peak switches its circle's `show`.
      if (o.show !== show) o.show = show;
      if (!show || o._biomapOpacity === opacity) return;
      o._biomapOpacity = opacity;
      // A circle has `color`, a label or star `fillColor`; both an outline.
      for (const k of ['color', 'fillColor', 'outlineColor'])
        if (o[k]?.withAlpha) o[k] = o[k].withAlpha(opacity);
    };
    (this.peakEntities || []).forEach(apply);
    (this.hotspotEntities || []).forEach(apply);
    const labels = this._peakLabels;
    if (labels && typeof labels.get === 'function') {
      for (let i = 0; i < labels.length; i++) apply(labels.get(i));
    }
  }

  /**
   * The growing tip of the wall: one dynamic two-point wall entity spanning
   * the current head segment from its start to the clock position, in that
   * segment's colour. Kept outside trackEntities so a mid-replay rebuild
   * doesn't remove it.
   *
   * With no tip to draw it is an unseen metre of wall at the start of the walk,
   * never nothing at all: every two seconds Cesium throws away the shader
   * programs nothing is using, and building this wall's again stalls the replay.
   */
  _addReplayHead() {
    if (!this.viewer?.entities) return;
    const start = this.currentDrawPoints[0];
    const unseen = Cesium.Cartesian3.fromDegreesArray([
      start.lon,
      start.lat,
      start.lon,
      start.lat + 0.00001,
    ]);
    // The head segment, once enough of it is walked to form a wall
    // (WallGeometry drops coincident points).
    const walkedSegment = () => {
      const { headSeg, tip } = this._replay ?? {};
      if (!headSeg || !tip) return null;
      const { a } = headSeg;
      return GeoUtils.haversineMeters(a.lat, a.lon, tip.lat, tip.lon) < 0.3
        ? null
        : headSeg;
    };
    const positions = () => {
      const s = walkedSegment();
      if (!s) return unseen;
      const { tip } = this._replay;
      return Cesium.Cartesian3.fromDegreesArray([
        s.a.lon,
        s.a.lat,
        tip.lon,
        tip.lat,
      ]);
    };
    const heights = () => {
      const s = walkedSegment();
      return s ? [s.h1, this._replay.tip.height] : [1, 1];
    };
    const color = () => walkedSegment()?.color ?? Cesium.Color.TRANSPARENT;
    this._replayHeadEntity = this.viewer.entities.add({
      name: 'Biomap Replay Head',
      wall: {
        positions: new Cesium.CallbackProperty(positions, false),
        maximumHeights: new Cesium.CallbackProperty(heights, false),
        minimumHeights: [0, 0],
        material: new Cesium.ColorMaterialProperty(
          new Cesium.CallbackProperty(color, false),
        ),
      },
    });
  }

  // ── Chase camera ─────────────────────────────────────────────────────────

  /**
   * Chase camera: look at the (smoothed) replay head from behind and to one
   * side (CHASE_SIDE_DEG), heading eased round as the walk turns. What the
   * user does to the camera is read back each frame, so a wheel-zoom or tilt
   * sticks; a heading drag is gently steered back.
   */
  _updateReplayCamera(head, dtSec) {
    const r = this._replay;
    const camera = this.viewer.camera;
    this._readBackUserCamera(r, camera);

    // Aim at the wall's mid-height so its top and base both stay in frame,
    // eased so the camera doesn't bounce with the GSR.
    const aimHeight = this._getPointHeight(head.origIdx) * 0.5;
    r.aimHeight =
      r.aimHeight == null
        ? aimHeight
        : ease(r.aimHeight, aimHeight, AIM_HEIGHT_EASE_PER_S, dtSec);

    r.chaseHeading = this._chaseHeadingAt(head.time) ?? r.chaseHeading;
    if (r.heading == null) {
      r.heading = r.turnTo = r.chaseHeading ?? 0;
    } else if (r.chaseHeading != null) {
      const turn = (from, to) =>
        ease(
          from,
          this._shortestHeadingTo(to, from),
          HEADING_EASE_PER_S,
          dtSec,
        );
      r.turnTo = turn(r.turnTo, r.chaseHeading);
      r.heading = turn(r.heading, r.turnTo);
    }

    const ground = this._replayAimPoint(head.time);
    r.target = Cesium.Cartesian3.fromDegrees(
      ground.lon,
      ground.lat,
      r.aimHeight,
    );
    camera.lookAt(
      r.target,
      new Cesium.HeadingPitchRange(r.heading, r.pitch, r.range),
    );
    r.setHeading = camera.heading;
    r.setPitch = camera.pitch;
  }

  /**
   * Adopt whatever the user did to the camera since the last frame: its
   * distance to the last target (wheel-zoom), and the change in its pitch
   * (tilt, clamped to [-89°, -10°]) and heading (drag). No-op on the first
   * frame. Only the change is taken: Cesium reports both angles for the
   * camera's own spot on the curved Earth, a hair off the ones asked for at the
   * target, and copying them back every frame would slowly tip the view over.
   */
  _readBackUserCamera(r, camera) {
    if (!r.target) return;
    const d = Cesium.Cartesian3.distance(camera.positionWC, r.target);
    if (typeof d === 'number' && isFinite(d) && d > 20) r.range = d;
    const tilted = camera.pitch - r.setPitch;
    if (isFinite(tilted)) {
      r.pitch = Math.min(
        Cesium.Math.toRadians(-10),
        Math.max(Cesium.Math.toRadians(-89), r.pitch + tilted),
      );
    }
    const turned = camera.heading - r.setHeading;
    if (isFinite(turned)) r.heading += turned;
  }

  /**
   * The chase heading (radians) at replay `time`: the direction of travel over
   * BEARING_REACH_M of route each way, turned CHASE_SIDE_DEG. Null when that
   * gives no clear direction: a turn-round, where both ends are the same way,
   * or a walk that goes nowhere.
   */
  _chaseHeadingAt(time) {
    const pts = this.currentDrawPoints;
    const head = this._replayHeadPoint(time);
    // Plain sums: a long stop has thousands of points to look past each frame.
    const { degToMeterLat, degToMeterLon } = GeoUtils.getGeodesicScale(
      head.lat,
    );
    const distSq = (p, q) => {
      const dy = (p.lat - q.lat) * degToMeterLat;
      const dx = (p.lon - q.lon) * degToMeterLon;
      return dx * dx + dy * dy;
    };
    const reachSq = BEARING_REACH_M * BEARING_REACH_M;
    let i = head.drawIdx;
    while (i > 0 && distSq(pts[i], head) < reachSq) i--;
    let j = Math.min(head.drawIdx + 1, pts.length - 1);
    while (j < pts.length - 1 && distSq(pts[j], head) < reachSq) j++;
    const back = pts[i];
    const ahead = pts[j];
    if (distSq(back, ahead) < reachSq / 4) return null;
    const bearing = GeoUtils.bearingDeg(
      back.lat,
      back.lon,
      ahead.lat,
      ahead.lon,
    );
    return Cesium.Math.toRadians(bearing + CHASE_SIDE_DEG);
  }

  /**
   * Smoothed ground aim point for the chase camera at replay `time`: the
   * route averaged over a centred, triangular-weighted window (see
   * AIM_WINDOW_REAL_S).
   */
  _replayAimPoint(time) {
    const half = Math.max(
      AIM_WINDOW_MIN_S,
      AIM_WINDOW_REAL_S * this._replaySpeed(),
    );
    let lat = 0;
    let lon = 0;
    let wSum = 0;
    for (let k = -AIM_WINDOW_SAMPLES; k <= AIM_WINDOW_SAMPLES; k++) {
      const f = k / (AIM_WINDOW_SAMPLES + 1);
      const w = 1 - Math.abs(f);
      const p = this._replayHeadPoint(time + f * half);
      lat += w * p.lat;
      lon += w * p.lon;
      wSum += w;
    }
    return { lat: lat / wSum, lon: lon / wSum };
  }
}
