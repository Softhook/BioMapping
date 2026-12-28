/**
 * BioMapping 2.0 — 3D Globe camera, pointer, and keyboard controls
 * Copyright (c) 2026 Christian Nold
 * Licensed under the Bio Mapping Community Licence 1.0.
 *
 * Collaborator owned by GSRGlobeBase (./globe3d_base.mjs): configures Cesium's
 * Google-Earth-style camera gestures, canvas click/double-click/hover picking,
 * WASD/Arrow flight navigation, render-on-demand wake hooks, WebGL context
 * loss/restore listeners, and camera pitch clamping.
 */

import { GSRNotices } from '../../core/notices.mjs';

// How long the pointer must rest before asking whether it is on a peak, and how
// far it can then stray and still count as on it.
const POINTER_REST_MS = 100;
const PEAK_REACH_PX = 5;

export class GlobeCameraControls {
  constructor(globe) {
    this.globe = globe;

    this._screenSpaceHandler = null;
    this._keyDownHandler = null;
    this._keyUpHandler = null;
    this._flightTickRemover = null;
    this._wakeHandlers = null;
    this._postRenderRemover = null;
    this._pitchClampRemover = null;
    this._onContextLost = null;
    this._onContextRestored = null;
    this._canvasPointerDownHandler = null;
    this._canvasPointerUpHandler = null;
    this._windowPointerUpHandler = null;
    this._scrubHoverLeaveHandler = null;
    this._isDraggingGlobe = false;
    this._hoverRaf = 0;
    this._pendingHoverPos = null;
    this._overTrack = false;
    this._peakAskTimer = undefined;
    this._peakPos = null; // where the pointer last rested on a peak
    this._minPitchRad = undefined;
    this._maxPitchRad = undefined;
  }

  /**
   * Configure Google Earth style camera interactions & keyboard flight controls
   */
  attach() {
    const globe = this.globe;
    const scene = globe.viewer.scene;
    const controller = scene.screenSpaceCameraController;

    // Enable full 6-DOF controls
    controller.enableRotate = true;
    controller.enableTranslate = true;
    controller.enableZoom = true;
    controller.enableTilt = true;
    controller.enableLook = true;
    controller.enableCollisionDetection = true;

    // Google Earth fluid inertia settings
    controller.inertiaSpin = 0.85;
    controller.inertiaTranslate = 0.85;
    controller.inertiaZoom = 0.8;

    // Zoom ranges: allow zooming right down to street/ground level
    controller.minimumZoomDistance = 1.0;
    controller.maximumZoomDistance = 40000000.0;

    // Tilt/orbit pivot: Cesium's tilt3D() picks its centre of rotation two
    // different ways — the point under the CURSOR when the drag started (its
    // low-altitude tilt3DOnTerrain path), or the point at the CENTRE OF THE
    // CANVAS (its high-altitude tilt3DOnEllipsoid path, gated on
    // minimumCollisionTerrainHeight, 15 km on WGS84). This view always sits well
    // below 15 km, so the default gave an unpredictable cursor-anchored pivot.
    // Forcing the gate negative keeps tilt on the canvas-centre pivot at every
    // altitude — the predictable Google Earth style orbit. Cost: the same
    // constant also gates terrain collision height-adjustment, so the pivot now
    // rides the ellipsoid (sea level) rather than the terrain surface;
    // negligible on the near-flat urban tracks this view shows, and
    // minimumZoomDistance still stops the camera at the surface.
    controller.minimumCollisionTerrainHeight = -1;

    // Mouse button mappings (Google Earth standard):
    // 1. Left Drag -> Pan / Rotate globe
    controller.rotateEventTypes = [Cesium.CameraEventType.LEFT_DRAG];

    // 2. Right Drag or Wheel -> Smooth Zoom
    controller.zoomEventTypes = [
      Cesium.CameraEventType.RIGHT_DRAG,
      Cesium.CameraEventType.WHEEL,
      Cesium.CameraEventType.PINCH,
    ];

    // 3. Middle Click Drag OR Shift+Left Drag OR Ctrl+Left Drag -> 3D Tilt & Orbit
    controller.tiltEventTypes = [
      Cesium.CameraEventType.MIDDLE_DRAG,
      Cesium.CameraEventType.PINCH,
      {
        eventType: Cesium.CameraEventType.LEFT_DRAG,
        modifier: Cesium.KeyboardEventModifier.SHIFT,
      },
      {
        eventType: Cesium.CameraEventType.LEFT_DRAG,
        modifier: Cesium.KeyboardEventModifier.CTRL,
      },
      {
        eventType: Cesium.CameraEventType.RIGHT_DRAG,
        modifier: Cesium.KeyboardEventModifier.CTRL,
      },
    ];

    // 4. Alt + Left Drag -> Free look
    controller.lookEventTypes = [
      {
        eventType: Cesium.CameraEventType.LEFT_DRAG,
        modifier: Cesium.KeyboardEventModifier.ALT,
      },
    ];

    // 5. Canvas click handlers — bound to the viewer's own canvas, never
    // document — kept in _screenSpaceHandler for destroy().
    this._screenSpaceHandler = new Cesium.ScreenSpaceEventHandler(scene.canvas);

    // 5a. LEFT_CLICK on a peak spire -> report its analyzer.peaks index to the
    // host, the 3D equivalent of clicking a peak marker on the 2D map. Only
    // fires on a click without a meaningful drag, so it doesn't fight camera
    // rotation. Non-peak clicks are ignored (camera nav still works).
    this._screenSpaceHandler.setInputAction((click) => {
      if (!globe._peakClickCb && !globe._mediaClickCb) return;
      const picked = scene.pick(click.position);
      const mediaId = picked?.id?._biomapMediaId;
      if (typeof mediaId === 'string' && globe._mediaClickCb) {
        globe._mediaClickCb(mediaId);
        return;
      }
      const idx = picked?.id?._biomapPeakIndex;
      if (typeof idx === 'number' && globe._peakClickCb) {
        globe._peakClickCb(idx, { x: click.position.x, y: click.position.y });
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    // 5b. Double-Click to fly to point (Google Earth style).
    if (globe.doubleClickFly) {
      this._screenSpaceHandler.setInputAction((click) => {
        const ray = globe.viewer.camera.getPickRay(click.position);
        const targetPos = scene.globe.pick(ray, scene);
        if (targetPos) {
          const cartographic = Cesium.Cartographic.fromCartesian(targetPos);
          // cartographic.height is the terrain elevation at the picked point
          // (globe.pick hits the terrain surface). Add it so the camera never
          // lands inside a hillside when zooming into steep terrain.
          const terrainHeight = cartographic.height || 0;
          const curHeight = globe.viewer.camera.positionCartographic.height;
          const targetHeight = Math.max(
            terrainHeight + 150.0,
            curHeight * 0.45,
          );
          globe.viewer.camera.flyTo({
            destination: Cesium.Cartesian3.fromRadians(
              cartographic.longitude,
              cartographic.latitude,
              targetHeight,
            ),
            duration: 1.2,
          });
        }
      }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    }

    // 5c. MOUSE_MOVE over the 3D track -> report the nearest drawPoint's series
    // index to the host, the 3D counterpart of hovering the 2D map path, and
    // dynamically update the cursor when hovering peaks (pointer), the track (crosshair),
    // or the globe surface (grab / grabbing).
    this._pendingHoverPos = null;
    this._hoverRaf = 0;
    this._isDraggingGlobe = false;
    const raf =
      typeof window !== 'undefined' && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : (fn) => setTimeout(fn, 16);
    const runHoverPick = () => {
      this._hoverRaf = 0;
      const pos = this._pendingHoverPos;
      this._pendingHoverPos = null;
      if (!pos) return;

      const hit = globe._pickTrackPoint(pos);
      if (globe._scrubHoverCb) {
        globe._scrubHoverCb(
          hit ? hit.origIdx : null,
          hit ? { lat: hit.lat, lon: hit.lon } : undefined,
        );
      }

      const p = this._peakPos;
      if (p && Math.hypot(pos.x - p.x, pos.y - p.y) > PEAK_REACH_PX)
        this._peakPos = null;
      this._overTrack = Boolean(hit);
      this._showCursor();

      clearTimeout(this._peakAskTimer);
      this._peakAskTimer = setTimeout(
        () => this._askForPeak(pos),
        POINTER_REST_MS,
      );
    };
    this._screenSpaceHandler.setInputAction((movement) => {
      this._pendingHoverPos = {
        x: movement.endPosition.x,
        y: movement.endPosition.y,
      };
      if (!this._hoverRaf) this._hoverRaf = raf(runHoverPick);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    this._canvasPointerDownHandler = () => {
      this._isDraggingGlobe = true;
      if (scene.canvas?.style) scene.canvas.style.cursor = 'grabbing';
    };
    this._canvasPointerUpHandler = () => {
      this._isDraggingGlobe = false;
      if (scene.canvas?.style) scene.canvas.style.cursor = 'grab';
    };
    this._windowPointerUpHandler = () => {
      if (this._isDraggingGlobe) {
        this._isDraggingGlobe = false;
        if (scene.canvas?.style) scene.canvas.style.cursor = 'grab';
      }
    };

    if (scene.canvas && typeof scene.canvas.addEventListener === 'function') {
      scene.canvas.addEventListener(
        'pointerdown',
        this._canvasPointerDownHandler,
      );
      scene.canvas.addEventListener('pointerup', this._canvasPointerUpHandler);
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('pointerup', this._windowPointerUpHandler);
    }

    // The pointer leaving the canvas entirely fires no MOUSE_MOVE — clear the
    // hover explicitly so the graph scrubber doesn't stick and restore default cursor.
    this._scrubHoverLeaveHandler = () => {
      if (this._hoverRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._hoverRaf);
      }
      this._hoverRaf = 0;
      this._pendingHoverPos = null;
      clearTimeout(this._peakAskTimer);
      this._peakPos = null;
      this._isDraggingGlobe = false;
      if (scene.canvas?.style) scene.canvas.style.cursor = 'default';
      if (globe._scrubHoverCb) globe._scrubHoverCb(null);
    };
    if (scene.canvas && typeof scene.canvas.addEventListener === 'function') {
      scene.canvas.addEventListener('mouseleave', this._scrubHoverLeaveHandler);
    }

    // 6. Real-time WASD / Arrow Key flying controls (opt-out for shared-page hosts)
    if (globe.keyboardFlight) {
      this._setupKeyboardFlight();
    }

    // 7. Render-on-demand smoothness bridge (see _wakeRenderLoop). Pointer/wheel
    // input on the canvas starts a continuous-render burst; a per-frame camera
    // watcher keeps it alive for as long as the camera is actually moving
    // (inertia tail, flyTo, keyboard flight), then the idle timer retires it.
    if (globe.requestRenderMode) {
      const canvas = scene.canvas;
      this._wakeHandlers = ['pointerdown', 'wheel'].map((type) => {
        const h = () => globe._wakeRenderLoop();
        canvas.addEventListener(type, h, { passive: true });
        return { type, h };
      });
      let lastCam = null;
      this._postRenderRemover = scene.postRender.addEventListener(() => {
        const p = globe.viewer.camera.positionWC;
        if (lastCam && Cesium.Cartesian3.equalsEpsilon(p, lastCam, 1e-9))
          return;
        lastCam = Cesium.Cartesian3.clone(p, lastCam);
        globe._wakeRenderLoop();
      });
    }

    // 8. WebGL context loss/restore. A long-lived embedded viewer can lose its
    // GL context (GPU reset, tab backgrounded on some drivers, too many live
    // contexts). Without this the canvas just freezes black. preventDefault on
    // 'lost' lets the browser hand the context back; on 'restored' rebuild the
    // scene contents Cesium can't restore itself (our raw primitives).
    this._onContextLost = (e) => {
      if (e?.preventDefault) e.preventDefault();
    };
    this._onContextRestored = () => {
      if (!globe.viewer) return;
      try {
        globe.setBasemap(globe._currentBasemap || 'satellite');
        globe._refreshTrack();
        globe._requestRender();
      } catch (err) {
        GSRNotices.report(err, 'globe3d', 'Could not restore 3D globe view');
      }
    };
    scene.canvas.addEventListener(
      'webglcontextlost',
      this._onContextLost,
      false,
    );
    scene.canvas.addEventListener(
      'webglcontextrestored',
      this._onContextRestored,
      false,
    );

    // 9. Camera pitch clamping: constrain camera pitch so the view can never tilt
    // completely level with the ground (0° / horizon) or into the sky (>0°),
    // which breaks the ground-intersection ray and makes it very difficult to
    // tilt back down. Clamped between -89.9° (top-down) and -10.0° (low-angle ground).
    if (
      scene.preRender &&
      typeof scene.preRender.addEventListener === 'function'
    ) {
      this._pitchClampRemover = scene.preRender.addEventListener(() =>
        this.enforcePitchBounds(),
      );
    }
  }

  /**
   * Find out whether the resting pointer is on a peak, for the hand shape. Only
   * the graphics chip knows, and the next picture waits while it answers (about
   * 15 ms). So it is not asked while the pointer moves, nor in a drag, an orbit
   * or a running tour, where the whole view moves.
   */
  _askForPeak(pos) {
    const globe = this.globe;
    const moving =
      this._isDraggingGlobe ||
      globe._isOrbiting ||
      (globe._isTouring && !globe._isPaused);
    if (moving) return;
    const picked = globe.viewer.scene.pick(pos);
    const onPeak = typeof picked?.id?._biomapPeakIndex === 'number';
    this._peakPos = onPeak ? pos : null;
    this._showCursor();
  }

  /**
   * The pointer's shape: a pointing hand on a peak, a cross on the track, an
   * open hand elsewhere, a closed one in a drag.
   */
  _showCursor() {
    const { style } = this.globe.viewer.scene.canvas;
    if (!style) return;
    if (this._isDraggingGlobe) style.cursor = 'grabbing';
    else if (this._peakPos) style.cursor = 'pointer';
    else style.cursor = this._overTrack ? 'crosshair' : 'grab';
  }

  /**
   * Smooth WASD / Arrow Keys flight navigation
   */
  _setupKeyboardFlight() {
    const globe = this.globe;
    const flags = {
      moveForward: false,
      moveBackward: false,
      moveUp: false,
      moveDown: false,
      moveLeft: false,
      moveRight: false,
      yawLeft: false,
      yawRight: false,
    };

    const getFlagForKey = (code) => {
      switch (code) {
        case 'KeyW':
        case 'ArrowUp':
          return 'moveForward';
        case 'KeyS':
        case 'ArrowDown':
          return 'moveBackward';
        case 'KeyA':
        case 'ArrowLeft':
          return 'moveLeft';
        case 'KeyD':
        case 'ArrowRight':
          return 'moveRight';
        case 'KeyR':
        case 'PageUp':
          return 'moveUp';
        case 'KeyF':
        case 'PageDown':
          return 'moveDown';
        case 'KeyQ':
          return 'yawLeft';
        case 'KeyE':
          return 'yawRight';
        default:
          return null;
      }
    };

    // Listeners are stored as instance refs so destroy() can remove them exactly.
    this._keyDownHandler = (e) => {
      if (
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(
          document.activeElement?.tagName,
        )
      )
        return;
      const flag = getFlagForKey(e.code);
      if (flag) {
        flags[flag] = true;
        e.preventDefault();
      } else if (e.code === 'KeyN') {
        globe.resetNorth();
      }
    };
    this._keyUpHandler = (e) => {
      const flag = getFlagForKey(e.code);
      if (flag) {
        flags[flag] = false;
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', this._keyDownHandler);
    window.addEventListener('keyup', this._keyUpHandler);

    // Animate camera on each frame
    const flightTick = () => {
      const camera = globe.viewer.camera;
      const cameraHeight = camera.positionCartographic.height;
      const moveRate = Math.max(2.0, cameraHeight * 0.15);
      const rotateRate = 0.02;

      if (flags.moveForward) camera.moveForward(moveRate);
      if (flags.moveBackward) camera.moveBackward(moveRate);
      if (flags.moveUp) camera.moveUp(moveRate * 0.8);
      if (flags.moveDown) camera.moveDown(moveRate * 0.8);
      if (flags.moveLeft) camera.moveLeft(moveRate);
      if (flags.moveRight) camera.moveRight(moveRate);
      if (flags.yawLeft) camera.lookLeft(rotateRate);
      if (flags.yawRight) camera.lookRight(rotateRate);
      if (globe.requestRenderMode) globe.viewer.scene.requestRender();
    };
    this._flightTickRemover =
      globe.viewer.clock.onTick.addEventListener(flightTick);
  }

  /**
   * Constrain camera pitch within [-89.9°, -10.0°] so the view cannot tilt
   * completely level with the ground (0° / horizon) or into the sky (>0°),
   * which causes ray intersection with the globe to fail and makes it very
   * difficult or impossible to tilt back down.
   */
  enforcePitchBounds() {
    const globe = this.globe;
    if (!globe.viewer?.camera || globe._isOrbiting) return;
    const camera = globe.viewer.camera;
    const pitch = camera.pitch;
    if (typeof pitch !== 'number' || isNaN(pitch)) return;

    // Runs on every preRender frame — compute the fixed bounds once.
    if (this._minPitchRad === undefined) {
      const toRad = (deg) => (deg * Math.PI) / 180;
      this._minPitchRad = toRad(-89.9);
      this._maxPitchRad = toRad(-10.0);
    }
    const MIN_PITCH_RAD = this._minPitchRad;
    const MAX_PITCH_RAD = this._maxPitchRad;

    if (pitch > MAX_PITCH_RAD || pitch < MIN_PITCH_RAD) {
      const clampedPitch = Math.max(
        MIN_PITCH_RAD,
        Math.min(MAX_PITCH_RAD, pitch),
      );
      camera.setView({
        orientation: {
          heading: camera.heading,
          pitch: clampedPitch,
          roll: 0.0,
        },
      });
    }
  }

  /** Remove every canvas/window/scene/clock listener and handler created by attach(). */
  destroy() {
    const canvas = this.globe.viewer?.scene?.canvas;
    if (this._scrubHoverLeaveHandler && canvas) {
      canvas.removeEventListener('mouseleave', this._scrubHoverLeaveHandler);
    }
    if (this._canvasPointerDownHandler && canvas) {
      canvas.removeEventListener('pointerdown', this._canvasPointerDownHandler);
    }
    if (this._canvasPointerUpHandler && canvas) {
      canvas.removeEventListener('pointerup', this._canvasPointerUpHandler);
    }
    if (this._windowPointerUpHandler && typeof window !== 'undefined') {
      window.removeEventListener('pointerup', this._windowPointerUpHandler);
    }
    this._canvasPointerDownHandler = null;
    this._canvasPointerUpHandler = null;
    this._windowPointerUpHandler = null;
    this._scrubHoverLeaveHandler = null;

    if (canvas) {
      if (this._onContextLost)
        canvas.removeEventListener(
          'webglcontextlost',
          this._onContextLost,
          false,
        );
      if (this._onContextRestored)
        canvas.removeEventListener(
          'webglcontextrestored',
          this._onContextRestored,
          false,
        );
    }
    this._onContextLost = null;
    this._onContextRestored = null;

    if (
      typeof window !== 'undefined' &&
      window.cancelAnimationFrame &&
      this._hoverRaf
    ) {
      window.cancelAnimationFrame(this._hoverRaf);
    }
    this._hoverRaf = 0;
    this._pendingHoverPos = null;
    clearTimeout(this._peakAskTimer);

    if (this._keyDownHandler) {
      window.removeEventListener('keydown', this._keyDownHandler);
      this._keyDownHandler = null;
    }
    if (this._keyUpHandler) {
      window.removeEventListener('keyup', this._keyUpHandler);
      this._keyUpHandler = null;
    }
    if (this._flightTickRemover) {
      this._flightTickRemover();
      this._flightTickRemover = null;
    }
    if (this._postRenderRemover) {
      this._postRenderRemover();
      this._postRenderRemover = null;
    }
    if (this._pitchClampRemover) {
      this._pitchClampRemover();
      this._pitchClampRemover = null;
    }
    if (this._wakeHandlers && canvas) {
      this._wakeHandlers.forEach(({ type, h }) => {
        canvas.removeEventListener(type, h);
      });
    }
    this._wakeHandlers = null;
    if (this._screenSpaceHandler && !this._screenSpaceHandler.isDestroyed()) {
      this._screenSpaceHandler.destroy();
    }
    this._screenSpaceHandler = null;
  }
}
