/**
 * Shared SVG string and image-inlining primitives used by both
 * `map_exporter.mjs` and `map_exporter_dom.mjs`.
 */
import { GSRNotices } from '../core/notices.mjs';

export function esc(v) {
  return GSRNotices.escapeHtml(v);
}

export function imgTag(x, y, w, h, url) {
  const u = esc(url);
  return `<image href="${u}" xlink:href="${u}" x="${x}" y="${y}" width="${w}" height="${h}" />`;
}

/**
 * Font attributes for exported text. The app's CSS font stack ("Inter",
 * -apple-system, …) names fonts Illustrator usually doesn't have, so it
 * raised a missing-typeface warning on import. Arial is installed on every
 * Mac and Windows machine; the PostScript name comes first because that's
 * what Illustrator matches on.
 */
export function fontAttrs(weight) {
  const bold = (parseInt(weight, 10) || 400) >= 600;
  return bold
    ? ' font-family="Arial-BoldMT, Arial, Helvetica, sans-serif" font-weight="700"'
    : ' font-family="ArialMT, Arial, Helvetica, sans-serif" font-weight="400"';
}

/** Resolves true once `img` has pixel data, false on error or after `timeoutMs`. */
function whenImgLoaded(img, timeoutMs) {
  if (img.complete) return Promise.resolve(img.naturalWidth > 0);
  return new Promise((resolve) => {
    const finish = (ok) => {
      clearTimeout(timer);
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      resolve(ok);
    };
    const onLoad = () => finish(img.naturalWidth > 0);
    const onError = () => finish(false);
    img.addEventListener('load', onLoad);
    img.addEventListener('error', onError);
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

export async function inlineImg(img) {
  const src = img.getAttribute('src') || img.src;
  if (!src) return null;
  if (src.startsWith('data:')) return src;

  // A tile still downloading draws as nothing, so copying it now would
  // export a transparent square (the dark background shows through as a
  // black tile). Margin tiles fetched by _ensureTileCoverage load last and
  // often aren't in yet, so wait for this one; if it never arrives, skip
  // the canvas copy and fetch the tile directly below.
  const loaded = await whenImgLoaded(img, 20000);

  if (loaded) {
    try {
      const c = Object.assign(document.createElement('canvas'), {
        width: img.naturalWidth,
        height: img.naturalHeight,
      });
      c.getContext('2d').drawImage(img, 0, 0);
      const u = c.toDataURL('image/png');
      if (u?.startsWith('data:')) return u;
    } catch (err) {
      // Canvas is tainted (cross-origin tiles) — fall through to the fetch path below.
      console.warn('Canvas tainted, falling back to CORS tile fetch:', err);
    }
  }

  try {
    // A stalled tile server must not hang the whole export.
    const res = await fetch(src, {
      mode: 'cors',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onloadend = () => resolve(fr.result);
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  } catch (err) {
    GSRNotices.report(
      `Could not include map image in SVG export: ${err?.message || err}`,
      'map_exporter:rasterizeImage(fetch)',
    );
    return null;
  }
}
