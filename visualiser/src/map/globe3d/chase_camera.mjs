/**
 * The replay tour's chase camera (see ./replay_tour.mjs): follows the replay
 * head from behind and to one side, easing round as the walk turns while
 * keeping whatever zoom and tilt the user gives it.
 *
 * One is made for each replay. It reads the walk and the replay clock through
 * the manager it is given.
 */
import { GeoUtils } from '../../gps/geo_utils.mjs';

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

/** Exponential ease of `from` towards `to` at `ratePerSec` over `dtSec`. */
const ease = (from, to, ratePerSec, dtSec) =>
  from + (to - from) * (1 - Math.exp(-ratePerSec * dtSec));

export class ReplayChaseCamera {
  constructor(globe, gapSkipS = 15.0) {
    this.globe = globe;
    this.gapSkipS = gapSkipS;
    // The last look-at point, so the user's zoom can be read back as the
    // camera's distance to it.
    this.target = null;
    // The camera's angles just after that look, so a drag or tilt shows as a
    // change from them.
    this.lookHeading = null;
    this.lookPitch = null;
    this.range = CHASE_RANGE_M;
    this.pitch = Cesium.Math.toRadians(CHASE_PITCH_DEG);
    // `heading` eases towards `turnTo`, which eases towards `chaseHeading`,
    // the last clear direction of travel.
    this.heading = null;
    this.turnTo = null;
    this.chaseHeading = null;
    this.aimHeight = null;
  }

  /**
   * Look at the (smoothed) replay head from behind and to one side
   * (CHASE_SIDE_DEG), heading eased round as the walk turns. What the user
   * does to the camera is read back each frame, so a wheel-zoom or tilt
   * sticks; a heading drag is gently steered back.
   */
  update(head, dtSec) {
    const globe = this.globe;
    const camera = globe.viewer.camera;
    this._readBackUserCamera(camera);

    // Aim at the wall's mid-height so its top and base both stay in frame,
    // eased so the camera doesn't bounce with the GSR.
    const aimHeight = globe._getPointHeight(head.origIdx) * 0.5;
    this.aimHeight =
      this.aimHeight == null
        ? aimHeight
        : ease(this.aimHeight, aimHeight, AIM_HEIGHT_EASE_PER_S, dtSec);

    this.chaseHeading = this._headingAt(head) ?? this.chaseHeading;
    if (this.heading == null) {
      this.heading = this.turnTo = this.chaseHeading ?? 0;
    } else if (this.chaseHeading != null) {
      const turn = (from, to) =>
        ease(
          from,
          globe._shortestHeadingTo(to, from),
          HEADING_EASE_PER_S,
          dtSec,
        );
      this.turnTo = turn(this.turnTo, this.chaseHeading);
      this.heading = turn(this.heading, this.turnTo);
    }

    const ground = this._aimPointAt(head);
    this.target = Cesium.Cartesian3.fromDegrees(
      ground.lon,
      ground.lat,
      this.aimHeight,
    );
    camera.lookAt(
      this.target,
      new Cesium.HeadingPitchRange(this.heading, this.pitch, this.range),
    );
    this.lookHeading = camera.heading;
    this.lookPitch = camera.pitch;
  }

  /**
   * Adopt whatever the user did to the camera since the last frame: its
   * distance to the last target (wheel-zoom), and the change in its pitch
   * (tilt, clamped to [-89°, -10°]) and heading (drag). No-op on the first
   * frame. Only the change is taken: Cesium reports both angles for the
   * camera's own spot on the curved Earth, a hair off the ones asked for at the
   * target, and copying them back every frame would slowly tip the view over.
   */
  _readBackUserCamera(camera) {
    if (!this.target) return;
    const d = Cesium.Cartesian3.distance(camera.positionWC, this.target);
    if (typeof d === 'number' && isFinite(d) && d > 20) this.range = d;
    const tilted = camera.pitch - this.lookPitch;
    if (isFinite(tilted)) {
      this.pitch = Math.min(
        Cesium.Math.toRadians(-10),
        Math.max(Cesium.Math.toRadians(-89), this.pitch + tilted),
      );
    }
    const turned = camera.heading - this.lookHeading;
    if (isFinite(turned)) this.heading += turned;
  }

  /**
   * The chase heading (radians) at the replay head: the direction of travel
   * over BEARING_REACH_M of route each way, turned CHASE_SIDE_DEG. Null when
   * that gives no clear direction: a turn-round, where both ends are the same
   * way, or a walk that goes nowhere.
   */
  _headingAt(head) {
    const pts = this.globe.currentDrawPoints;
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
    while (
      i > 0 &&
      pts[i].time - pts[i - 1].time <= this.gapSkipS &&
      distSq(pts[i], head) < reachSq
    )
      i--;
    let j = head.drawIdx;
    if (j < pts.length - 1 && pts[j + 1].time - pts[j].time <= this.gapSkipS) {
      j++;
      while (
        j < pts.length - 1 &&
        pts[j + 1].time - pts[j].time <= this.gapSkipS &&
        distSq(pts[j], head) < reachSq
      )
        j++;
    }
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
   * Smoothed ground aim point at the replay `head`: the route averaged over a
   * centred, triangular-weighted window (see AIM_WINDOW_REAL_S), clamped to
   * the current contiguous leg so it stops at `> this.gapSkipS` gaps.
   */
  _aimPointAt(head) {
    const globe = this.globe;
    const pts = globe.currentDrawPoints;
    const time = head.time;
    const half = Math.max(
      AIM_WINDOW_MIN_S,
      AIM_WINDOW_REAL_S * globe._replaySpeed(),
    );
    const loTime = time - half;
    const hiTime = time + half;
    let i = head.drawIdx;
    while (
      i > 0 &&
      pts[i].time > loTime &&
      pts[i].time - pts[i - 1].time <= this.gapSkipS
    )
      i--;
    let j = head.drawIdx;
    while (
      j < pts.length - 1 &&
      pts[j].time < hiTime &&
      pts[j + 1].time - pts[j].time <= this.gapSkipS
    )
      j++;
    const tMax = Math.min(hiTime, pts[j].time);
    // Keep tMin <= tMax even if head.time ever sits inside a gap past pts[j].
    const tMin = Math.min(tMax, Math.max(loTime, pts[i].time));

    let lat = 0;
    let lon = 0;
    let wSum = 0;
    for (let k = -AIM_WINDOW_SAMPLES; k <= AIM_WINDOW_SAMPLES; k++) {
      const f = k / (AIM_WINDOW_SAMPLES + 1);
      const w = 1 - Math.abs(f);
      const sampleTime = Math.min(tMax, Math.max(tMin, time + f * half));
      const p = globe._replayHeadPoint(sampleTime);
      lat += w * p.lat;
      lon += w * p.lon;
      wSum += w;
    }
    return { lat: lat / wSum, lon: lon / wSum };
  }
}
