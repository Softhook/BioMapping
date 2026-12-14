// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Spherical "mini-globe / fisheye orb" thumbnail generator for photo map pins.
 *
 * Distorts a square center-crop of a photograph onto a tiny circular orb using
 * radial spherical projection (r' = asin(r) / (π/2)), plus gentle limb shading
 * and a soft specular highlight. Conceptually, a spherical orb communicates an
 * omnidirectional "bubble of place" without implying a flat camera direction —
 * clicking the orb opens the full, undistorted photograph.
 */

const ORB_SIZE_PX = 72; // Rendered at ~34-36px on screen (2x retina crispness)
const SRC_SIZE_PX = 128;

/**
 * Apply spherical globe distortion to a square source canvas and return a PNG
 * data URL (or null if 2D canvas pixel APIs aren't available, e.g. jsdom).
 * @param {HTMLCanvasElement} srcCanvas
 * @returns {string|null}
 */
function renderOrbFromSquareCanvas(srcCanvas) {
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx || typeof srcCtx.getImageData !== 'function') return null;
  const srcData = srcCtx.getImageData(0, 0, SRC_SIZE_PX, SRC_SIZE_PX).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = ORB_SIZE_PX;
  outCanvas.height = ORB_SIZE_PX;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx || typeof outCtx.createImageData !== 'function') return null;

  const outImg = outCtx.createImageData(ORB_SIZE_PX, ORB_SIZE_PX);
  const dst = outImg.data;
  const half = ORB_SIZE_PX / 2;
  const radius = half - 1.5; // 1.5px soft outer edge margin
  const invHalfPi = 2 / Math.PI;
  const srcMax = SRC_SIZE_PX - 1;
  const srcHalf = srcMax / 2;

  for (let y = 0; y < ORB_SIZE_PX; y++) {
    const ny = (y + 0.5 - half) / radius;
    for (let x = 0; x < ORB_SIZE_PX; x++) {
      const nx = (x + 0.5 - half) / radius;
      const r = Math.hypot(nx, ny);
      const outIdx = (y * ORB_SIZE_PX + x) * 4;

      if (r >= 1.03) {
        dst[outIdx + 3] = 0;
        continue;
      }

      // Smooth anti-aliased edge over the outer ~1.5px
      const edgeAlpha =
        r > 0.96 ? Math.max(0, Math.min(1, (1.03 - r) / 0.07)) : 1;

      // Spherical projection: center bulges gently, edges curve around the orb
      const rClamped = Math.min(r, 0.9999);
      const rProj = rClamped > 1e-6 ? Math.asin(rClamped) * invHalfPi : 0;
      const scale = rClamped > 1e-6 ? rProj / rClamped : 0;

      // Zoom slightly (0.94) so corners stay rich even near the limb
      const sx = srcHalf + nx * scale * srcHalf * 0.94;
      const sy = srcHalf + ny * scale * srcHalf * 0.94;

      // Bilinear sample from source square
      const x0 = Math.max(0, Math.min(srcMax, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(srcMax, Math.floor(sy)));
      const x1 = Math.min(srcMax, x0 + 1);
      const y1 = Math.min(srcMax, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;

      const i00 = (y0 * SRC_SIZE_PX + x0) * 4;
      const i10 = (y0 * SRC_SIZE_PX + x1) * 4;
      const i01 = (y1 * SRC_SIZE_PX + x0) * 4;
      const i11 = (y1 * SRC_SIZE_PX + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      let R =
        srcData[i00] * w00 +
        srcData[i10] * w10 +
        srcData[i01] * w01 +
        srcData[i11] * w11;
      let G =
        srcData[i00 + 1] * w00 +
        srcData[i10 + 1] * w10 +
        srcData[i01 + 1] * w01 +
        srcData[i11 + 1] * w11;
      let B =
        srcData[i00 + 2] * w00 +
        srcData[i10 + 2] * w10 +
        srcData[i01 + 2] * w01 +
        srcData[i11 + 2] * w11;

      // Subtle spherical limb shading (darkens gently near the rim)
      const z = Math.sqrt(Math.max(0, 1 - rClamped * rClamped));
      const shade = 0.72 + 0.28 * z;
      R *= shade;
      G *= shade;
      B *= shade;

      // Soft top-left specular glass sheen
      const hx = nx + 0.34;
      const hy = ny + 0.36;
      const hDist2 = hx * hx + hy * hy;
      const spec = Math.exp(-hDist2 * 11) * 75;

      dst[outIdx] = Math.min(255, Math.round(R + spec));
      dst[outIdx + 1] = Math.min(255, Math.round(G + spec));
      dst[outIdx + 2] = Math.min(255, Math.round(B + spec));
      dst[outIdx + 3] = Math.round(edgeAlpha * 255);
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas.toDataURL('image/png');
}

/**
 * Create a spherical mini-globe thumbnail data URL for a photo Blob.
 * Resolves to null if running in a headless/jsdom environment or if image
 * decoding fails.
 * @param {Blob} blob
 * @returns {Promise<string|null>}
 */
export function createOrbThumbnail(blob) {
  if (
    !blob ||
    typeof Blob === 'undefined' ||
    !(blob instanceof Blob) ||
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 2500);
    img.onload = () => {
      try {
        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = SRC_SIZE_PX;
        srcCanvas.height = SRC_SIZE_PX;
        const ctx = srcCanvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        const side = Math.min(
          img.naturalWidth || img.width,
          img.naturalHeight || img.height,
        );
        const sx = ((img.naturalWidth || img.width) - side) / 2;
        const sy = ((img.naturalHeight || img.height) - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, SRC_SIZE_PX, SRC_SIZE_PX);
        finish(renderOrbFromSquareCanvas(srcCanvas));
      } catch {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = url;
  });
}

/**
 * Downscale a large camera photo to a web-friendly JPEG (default max 1600 px on
 * the longest edge, quality 0.82) for compact `.zip` project bundles. Returns
 * the original Blob untouched if it is already within `maxDim`, or if canvas
 * APIs are unavailable (e.g. Node/jsdom).
 * @param {Blob} blob
 * @param {number} [maxDim]
 * @param {number} [quality]
 * @returns {Promise<{ blob: Blob, mime: string }>}
 */
export function resizePhotoForExport(blob, maxDim = 1600, quality = 0.82) {
  const fallback = { blob, mime: blob?.type || 'image/jpeg' };
  if (
    !blob ||
    typeof Blob === 'undefined' ||
    !(blob instanceof Blob) ||
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(fallback);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(val);
    };
    const timer = setTimeout(() => finish(fallback), 3000);
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const longest = Math.max(w, h);
        if (!longest || (longest <= maxDim && blob.type === 'image/jpeg')) {
          finish(fallback);
          return;
        }
        const scale = Math.min(1, maxDim / longest);
        const outW = Math.max(1, Math.round(w * scale));
        const outH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx || typeof canvas.toBlob !== 'function') {
          finish(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, outW, outH);
        canvas.toBlob(
          (resized) => {
            if (resized && resized.size > 0 && resized.size < blob.size) {
              finish({ blob: resized, mime: 'image/jpeg' });
            } else {
              finish(fallback);
            }
          },
          'image/jpeg',
          quality,
        );
      } catch {
        finish(fallback);
      }
    };
    img.onerror = () => finish(fallback);
    img.src = url;
  });
}
