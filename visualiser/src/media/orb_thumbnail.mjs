// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Spherical "mini-globe / fisheye orb" thumbnail generator for photo map pins.
 *
 * Distorts a square center-crop of a photograph onto a tiny circular orb using
 * radial spherical projection (r' = asin(r) / (π/2)), plus gentle limb shading
 * and a soft specular highlight.
 */

const ORB_SIZE_PX = 72; // Rendered at ~34-36px on screen (2x retina crispness)
const SRC_SIZE_PX = 128;
const DECODE_TIMEOUT_MS = 10000;

let orbLut = null;

/** Precompute spherical warp geometry, shading, and specular once. */
function getOrbLut() {
  if (orbLut) return orbLut;
  const half = ORB_SIZE_PX / 2;
  const radius = half - 1.5;
  const invHalfPi = 2 / Math.PI;
  const srcMax = SRC_SIZE_PX - 1;
  const srcHalf = srcMax / 2;
  const pixels = [];

  for (let y = 0; y < ORB_SIZE_PX; y++) {
    const ny = (y + 0.5 - half) / radius;
    for (let x = 0; x < ORB_SIZE_PX; x++) {
      const nx = (x + 0.5 - half) / radius;
      const r = Math.hypot(nx, ny);
      if (r >= 1.03) continue;

      const rClamped = Math.min(r, 0.9999);
      const scale =
        rClamped > 1e-6 ? (Math.asin(rClamped) * invHalfPi) / rClamped : 0;
      const sx = srcHalf + nx * scale * srcHalf * 0.94;
      const sy = srcHalf + ny * scale * srcHalf * 0.94;
      const x0 = Math.max(0, Math.min(srcMax, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(srcMax, Math.floor(sy)));
      const x1 = Math.min(srcMax, x0 + 1);
      const y1 = Math.min(srcMax, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const hx = nx + 0.34;
      const hy = ny + 0.36;

      pixels.push([
        (y * ORB_SIZE_PX + x) * 4,
        (y0 * SRC_SIZE_PX + x0) * 4,
        (y0 * SRC_SIZE_PX + x1) * 4,
        (y1 * SRC_SIZE_PX + x0) * 4,
        (y1 * SRC_SIZE_PX + x1) * 4,
        (1 - fx) * (1 - fy),
        fx * (1 - fy),
        (1 - fx) * fy,
        fx * fy,
        0.72 + 0.28 * Math.sqrt(Math.max(0, 1 - rClamped * rClamped)),
        Math.exp(-(hx * hx + hy * hy) * 11) * 75,
        Math.round(
          (r > 0.96 ? Math.max(0, Math.min(1, (1.03 - r) / 0.07)) : 1) * 255,
        ),
      ]);
    }
  }
  orbLut = pixels;
  return orbLut;
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function toOrbDataUrl(canvas) {
  const webp = canvas.toDataURL('image/webp', 0.85);
  return typeof webp === 'string' && webp.startsWith('data:image/webp')
    ? webp
    : canvas.toDataURL('image/png');
}

/**
 * Apply spherical globe distortion to a square source canvas and return a WebP
 * or PNG data URL (or null if 2D canvas pixel APIs aren't available, e.g. jsdom).
 */
function renderOrbFromSquareCanvas(srcCanvas) {
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx || typeof srcCtx.getImageData !== 'function') return null;
  const src = srcCtx.getImageData(0, 0, SRC_SIZE_PX, SRC_SIZE_PX).data;

  const outCanvas = makeCanvas(ORB_SIZE_PX, ORB_SIZE_PX);
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx || typeof outCtx.createImageData !== 'function') return null;

  const outImg = outCtx.createImageData(ORB_SIZE_PX, ORB_SIZE_PX);
  const dst = outImg.data;
  for (const [
    o,
    a00,
    a10,
    a01,
    a11,
    w00,
    w10,
    w01,
    w11,
    sh,
    sp,
    a,
  ] of getOrbLut()) {
    for (let c = 0; c < 3; c++) {
      const v =
        (src[a00 + c] * w00 +
          src[a10 + c] * w10 +
          src[a01 + c] * w01 +
          src[a11 + c] * w11) *
          sh +
        sp;
      dst[o + c] = v > 255 ? 255 : Math.round(v);
    }
    dst[o + 3] = a;
  }
  outCtx.putImageData(outImg, 0, 0);
  return toOrbDataUrl(outCanvas);
}

/** False where there is no real browser canvas to draw on (Node, jsdom). */
function canDraw(blob) {
  return (
    typeof Blob !== 'undefined' &&
    blob instanceof Blob &&
    typeof document !== 'undefined' &&
    typeof Image !== 'undefined' &&
    typeof URL?.createObjectURL === 'function'
  );
}

/** Decode via `createImageBitmap` off the main thread when available, else `<img>`. */
async function decodeImage(blob) {
  if (typeof createImageBitmap === 'function') {
    let timer;
    try {
      const bitmap = await Promise.race([
        createImageBitmap(blob),
        new Promise((r) => {
          timer = setTimeout(() => r(null), DECODE_TIMEOUT_MS);
        }),
      ]);
      if (!bitmap) return null;
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close?.(),
      };
    } catch {
      // Fall through to <img> for codecs unsupported by createImageBitmap.
    } finally {
      clearTimeout(timer);
    }
  }
  const img = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const el = new Image();
    const settle = (fn, val) => {
      clearTimeout(timer);
      el.onload = null;
      el.onerror = null;
      URL.revokeObjectURL(url);
      fn(val);
    };
    const timer = setTimeout(() => settle(resolve, null), DECODE_TIMEOUT_MS);
    el.onload = () => settle(resolve, el);
    el.onerror = () => settle(reject, new Error('Not a picture we can show'));
    el.src = url;
  });
  return (
    img && {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => {},
    }
  );
}

function drawToCanvas(img, width, height, sx, sy, sw, sh) {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
  return canvas;
}

/**
 * A photo's mini-globe thumbnail, as a data URL, and its shape: `aspect` is its
 * width divided by its height. Null where there is no canvas to draw it on;
 * throws if the file isn't a picture the browser can show.
 * @param {Blob} blob
 * @returns {Promise<{thumbUrl: string|null, aspect: number}|null>}
 */
export async function createOrbThumbnail(blob) {
  if (!canDraw(blob)) return null;
  const decoded = await decodeImage(blob);
  if (!decoded) return null;
  try {
    const { source, width: w, height: h } = decoded;
    const side = Math.min(w, h);
    if (!side) return null;
    const square = drawToCanvas(
      source,
      SRC_SIZE_PX,
      SRC_SIZE_PX,
      (w - side) / 2,
      (h - side) / 2,
      side,
      side,
    );
    return {
      thumbUrl: square && renderOrbFromSquareCanvas(square),
      aspect: w / h,
    };
  } catch {
    return null;
  } finally {
    decoded.close();
  }
}

/**
 * Shrink a camera photo for a project .zip: at most `maxDim` px on its longest
 * edge, as JPEG. The original is kept if that wouldn't make it smaller, or if
 * it can't be redrawn.
 * @param {Blob} blob
 * @param {number} [maxDim]
 * @param {number} [quality]
 * @returns {Promise<{ blob: Blob, mime: string }>}
 */
export async function resizePhotoForExport(
  blob,
  maxDim = 1600,
  quality = 0.82,
) {
  const original = { blob, mime: blob.type || 'image/jpeg' };
  if (!canDraw(blob)) return original;
  const decoded = await decodeImage(blob).catch(() => null);
  if (!decoded) return original;
  try {
    const { source, width: w, height: h } = decoded;
    const longest = Math.max(w, h);
    if (!longest || (longest <= maxDim && blob.type === 'image/jpeg')) {
      return original;
    }
    const scale = Math.min(1, maxDim / longest);
    const canvas = drawToCanvas(
      source,
      Math.max(1, Math.round(w * scale)),
      Math.max(1, Math.round(h * scale)),
      0,
      0,
      w,
      h,
    );
    if (!canvas || typeof canvas.toBlob !== 'function') return original;
    /** @type {Blob|null} */
    const small = await new Promise((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
    );
    return small?.size > 0 && small.size < blob.size
      ? { blob: small, mime: 'image/jpeg' }
      : original;
  } catch {
    return original;
  } finally {
    decoded.close();
  }
}
