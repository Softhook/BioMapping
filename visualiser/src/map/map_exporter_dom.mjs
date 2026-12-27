/**
 * Map export, the parts that copy what the page draws as HTML: peak text
 * panels and their leader lines, photo and voice-note pins, the colour key and
 * the credit line. Each is read back from the live page (position, size,
 * colours) and written as plain SVG shapes and text, so the export follows
 * whatever the screen shows without a second copy of the layout rules.
 */
import { esc, fontAttrs, imgTag, inlineImg } from './map_exporter_svg.mjs';

let uid = 0;
const nextId = (prefix) => `${prefix}${++uid}`;

// The two ways a browser writes a colour it has worked out: rgb() / rgba() with
// parts from 0 to 255, and color(srgb …) from 0 to 1 (what color-mix() becomes).
const COLOUR =
  /(rgb|color)a?\(\s*(?:srgb\s+)?([\d.e-]+)[ ,]+([\d.e-]+)[ ,]+([\d.e-]+)(?:[ ,/]+([\d.]+%?))?\s*\)/;

/** "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" → { hex, opacity }; null if clear. */
export function cssColour(value) {
  const m = COLOUR.exec(value || '');
  if (!m) return null;
  let opacity = 1;
  if (m[5] !== undefined) {
    opacity = m[5].endsWith('%') ? parseFloat(m[5]) / 100 : parseFloat(m[5]);
  }
  if (!(opacity > 0)) return null;
  const full = m[1] === 'color' ? 255 : 1;
  const hex = [m[2], m[3], m[4]]
    .map((v) =>
      Math.round(Math.max(0, Math.min(255, parseFloat(v) * full)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  return { hex: `#${hex}`, opacity };
}

/** Every colour in a CSS gradient, in order. */
const gradientColours = (image) =>
  (String(image || '').match(new RegExp(COLOUR, 'g')) || [])
    .map(cssColour)
    .filter(Boolean);

/**
 * The one solid colour seen behind `el` where nothing is drawn on it: its own
 * background over its parents', down to the first that isn't see-through.
 */
export function solidColourBehind(el) {
  const layers = [];
  for (let e = el; e; e = e.parentElement) {
    const c = cssColour(window.getComputedStyle(e).backgroundColor);
    if (!c) continue;
    layers.push(c);
    if (c.opacity >= 1) break;
  }
  const part = (hex, i) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  let rgb = [255, 255, 255]; // what a browser paints behind a page
  for (const c of layers.reverse()) {
    rgb = rgb.map((v, i) => v + (part(c.hex, i) - v) * c.opacity);
  }
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

const attrs = (c, name = 'fill') =>
  `${name}="${c.hex}"${c.opacity < 1 ? ` ${name}-opacity="${c.opacity.toFixed(3)}"` : ''}`;

const fixed = (n) => (+n).toFixed(3);

/** Every non-empty text node under `root` with the box it is drawn in. */
function textRuns(root) {
  const runs = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // Only the words: a space before them is part of the gap, not of the text.
    const raw = n.textContent;
    const range = document.createRange();
    range.setStart(n, raw.length - raw.trimStart().length);
    range.setEnd(n, raw.trimEnd().length);
    const rect = range.getBoundingClientRect();
    if (!(rect.width > 0)) continue;
    runs.push({ text, rect, el: n.parentElement });
  }
  return runs;
}

function hidden(el) {
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
    const s = window.getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden') return true;
  }
  return false;
}

/**
 * Where a line of text goes. The exported font (Arial) is narrower than the
 * page's, so the line is pinned by the edge it is aligned to (`align`: start,
 * end or middle) rather than always by its left.
 */
function textStart({ rect }, at, align) {
  const edge =
    align === 'end'
      ? rect.right
      : align === 'middle'
        ? rect.left + rect.width / 2
        : rect.left;
  const p = at({ left: edge, top: rect.top });
  return `x="${fixed(p.x)}" y="${fixed(p.y + rect.height * 0.78)}"`;
}

function textOpenTag(s, align, extra = '') {
  const fill = cssColour(s.color) || { hex: '#000000', opacity: 1 };
  return (
    `<text${extra} font-size="${parseFloat(s.fontSize) || 11}px"` +
    fontAttrs(s.fontWeight) +
    ` ${attrs(fill)} text-anchor="${align}">`
  );
}

/** One line of text drawn where the page draws it. */
function textSvg(run, at, align = 'start') {
  const s = window.getComputedStyle(run.el);
  return `${textOpenTag(s, align, ` ${textStart(run, at, align)}`)}${esc(run.text)}</text>`;
}

/**
 * The lines of one text block as a single text object, one `tspan` per line
 * at its own position. Illustrator writes its own multi-line text this way,
 * so it comes back in as one editable block with its line breaks, not a
 * separate text object for every line.
 */
function textBlockSvg(runs, at, align, id) {
  const s = window.getComputedStyle(runs[0].el);
  const lines = runs.map(
    (run) => `<tspan ${textStart(run, at, align)}>${esc(run.text)}</tspan>`,
  );
  return `${textOpenTag(s, align, ` id="${id}"`)}${lines.join('')}</text>`;
}

/** A name for a layer in Illustrator: letters, digits and underscores only. */
function layerName(prefix, text) {
  const slug = String(text || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return nextId(`${prefix}_${slug ? `${slug}_` : ''}`);
}

/** A box's own background and border as one rectangle (null if it has neither). */
function boxSvg(el, at) {
  const s = window.getComputedStyle(el);
  const fill = cssColour(s.backgroundColor);
  const edge =
    parseFloat(s.borderTopWidth) > 0 ? cssColour(s.borderTopColor) : null;
  if (!fill && !edge) return null;
  const r = el.getBoundingClientRect();
  const p = at(r);
  return (
    `<rect x="${fixed(p.x)}" y="${fixed(p.y)}"` +
    ` width="${fixed(r.width)}" height="${fixed(r.height)}"` +
    ` rx="${parseFloat(s.borderTopLeftRadius) || 0}"` +
    (fill ? ` ${attrs(fill)}` : ' fill="none"') +
    (edge
      ? ` ${attrs(edge, 'stroke')} stroke-width="${parseFloat(s.borderTopWidth)}"`
      : '') +
    ' />'
  );
}

/**
 * Maps a DOM rect into export coordinates anchored to `anchor` (the export
 * position of `latlng`), using the page's own map frame (`frame`) so canvas
 * expansion doesn't shift DOM elements relative to their geographic anchor.
 */
function makeDomMapper(ctx, frame, latlng, anchor) {
  const place = ctx.map.latLngToContainerPoint(latlng);
  return (r) => ({
    x: anchor.x + (r.left - frame.left) - place.x,
    y: anchor.y + (r.top - frame.top) - place.y,
  });
}

/**
 * A map text block as the page shows it: its panel, one text line per line
 * drawn, and the thin leader line back to its dot. `cx, cy` is where the dot
 * is in the export; the block keeps its on-screen distance and direction
 * from the dot.
 */
export function labelSvg(ctx, marker, el, cx, cy, opacity) {
  const lbl = el.querySelector('.peak-map-label');
  if (!lbl || hidden(lbl)) return null;
  // The page's own map frame, not ctx.r: the export canvas can be larger
  // than the page's map and ctx.r is shifted to match.
  const frame = ctx.el.getBoundingClientRect();
  const at = makeDomMapper(ctx, frame, marker.getLatLng(), { x: cx, y: cy });

  const parts = [];
  const leader = el.querySelector('.peak-map-leader');
  if (leader && !hidden(leader)) {
    const colour = cssColour(window.getComputedStyle(leader).backgroundColor);
    const e = barEnds(leader, { x: cx, y: cy });
    if (e && colour) {
      parts.push(
        `<line x1="${cx}" y1="${cy}"` +
          ` x2="${fixed(e.x)}"` +
          ` y2="${fixed(e.y)}"` +
          ` stroke="${colour.hex}" stroke-opacity="${fixed(colour.opacity * 0.7)}" stroke-width="1" />`,
      );
    }
  }
  const panel = boxSvg(lbl, at);
  if (panel) parts.push(panel);
  const textAlign = window.getComputedStyle(lbl).textAlign;
  const align =
    textAlign === 'right' || textAlign === 'end'
      ? 'end'
      : textAlign === 'center'
        ? 'middle'
        : 'start';
  const runs = textRuns(lbl);
  const name = layerName('Label', runs.map((r) => r.text).join(' '));
  if (runs.length) {
    parts.push(textBlockSvg(runs, at, align, `${name}_text`));
  }
  return `<g id="${name}" opacity="${opacity}">${parts.join('')}</g>`;
}

// ───────────────────────────── Photo and voice pins ─────────────────────────────

/** The solid rings a pin draws with box-shadow (no offset, no blur), painted outermost first. */
function ringsOf(style) {
  const rings = [];
  const re =
    /(rgba?\([^)]*\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px\s+([\d.]+)px/g;
  const text = style.boxShadow || '';
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const colour = cssColour(m[1]);
    if (colour && +m[2] === 0 && +m[3] === 0 && +m[4] === 0 && +m[5] > 0) {
      rings.push({ colour, spread: +m[5] });
    }
  }
  // CSS paints the first shadow on top, so paint the last one first.
  return rings.reverse();
}

function micSvg(cx, cy, r) {
  const w = r * 0.34;
  const h = r * 0.6;
  return (
    `<g fill="none" stroke="#ffffff" stroke-width="${fixed(r * 0.12)}" stroke-linecap="round">` +
    `<rect x="${fixed(cx - w / 2)}" y="${fixed(cy - r * 0.5)}" width="${fixed(w)}" height="${fixed(h)}" rx="${fixed(w / 2)}" fill="#ffffff" />` +
    `<path d="M${fixed(cx - w)} ${fixed(cy + r * 0.02)} a${fixed(w)} ${fixed(w * 1.1)} 0 0 0 ${fixed(w * 2)} 0" />` +
    `<path d="M${fixed(cx)} ${fixed(cy + r * 0.3)} v${fixed(r * 0.2)} m${fixed(-w * 0.6)} 0 h${fixed(w * 1.2)}" />` +
    `</g>`
  );
}

/** Where a thin rotated bar (leader, stem, hover thread) ends, or null if zero-length. */
function barEnds(el, S) {
  const s = window.getComputedStyle(el);
  const len = el.offsetWidth || parseFloat(el.style.width) || 0;
  if (!(len > 0)) return null;
  let ang = 0;
  if (typeof DOMMatrixReadOnly === 'function') {
    const m = new DOMMatrixReadOnly(
      s.transform === 'none' ? undefined : s.transform,
    );
    ang = Math.atan2(m.b, m.a);
  } else {
    const m = /rotate\(([-\d.e]+)rad\)/.exec(
      el.style.transform || s.transform || '',
    );
    ang = m ? parseFloat(m[1]) : 0;
  }
  return { x: S.x + len * Math.cos(ang), y: S.y + len * Math.sin(ang) };
}

function stemSvg(el, S) {
  const colour = cssColour(window.getComputedStyle(el).backgroundColor);
  const e = barEnds(el, S);
  if (!colour || !e) return '';
  const line = (w, extra) =>
    `<line x1="${fixed(S.x)}" y1="${fixed(S.y)}" x2="${fixed(e.x)}" y2="${fixed(e.y)}" ${extra} stroke-width="${w}" />`;
  return (
    line(4, 'stroke="#ffffff" stroke-opacity="0.85"') +
    line(2, attrs(colour, 'stroke')) +
    `<circle cx="${fixed(e.x)}" cy="${fixed(e.y)}" r="4" ${attrs(colour)} stroke="#ffffff" stroke-width="1" />`
  );
}

function traceSvg(el, S) {
  const s = window.getComputedStyle(el);
  if (el.hidden || !(parseFloat(s.opacity) > 0.05)) return '';
  const colour = cssColour(s.borderTopColor);
  const e = barEnds(el, S);
  if (!colour || !e) return '';
  return (
    `<line x1="${fixed(S.x)}" y1="${fixed(S.y)}" x2="${fixed(e.x)}" y2="${fixed(e.y)}" ${attrs(colour, 'stroke')} stroke-width="2" stroke-dasharray="4 3" opacity="${s.opacity}" />` +
    `<circle cx="${fixed(e.x)}" cy="${fixed(e.y)}" r="4" ${attrs(colour)} stroke="#ffffff" stroke-width="1.5" />`
  );
}

/**
 * A photo cropped to fill a circle (like the page's object-fit: cover), as a
 * PNG with clear corners. Null when it can't be drawn.
 */
async function roundPhoto(url, img) {
  try {
    const pic = new Image();
    pic.src = url;
    await pic.decode();
    const nw = pic.naturalWidth || img.naturalWidth;
    const nh = pic.naturalHeight || img.naturalHeight;
    if (!nw || !nh) return null;
    const side = Math.min(nw, nh, 512);
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const g = canvas.getContext('2d');
    if (!g) return null;
    g.beginPath();
    g.arc(side / 2, side / 2, side / 2, 0, Math.PI * 2);
    g.closePath();
    g.clip();
    const k = Math.max(side / nw, side / nh);
    g.drawImage(pic, (side - nw * k) / 2, (side - nh * k) / 2, nw * k, nh * k);
    return canvas.toDataURL('image/png');
  } catch (_err) {
    return null;
  }
}

async function photoPinSvg(body, c, r) {
  const parts = [
    `<circle cx="${fixed(c.x)}" cy="${fixed(c.y)}" r="${fixed(r)}" fill="#cbd5e1" />`,
  ];
  const img = body.querySelector('img');
  const url = img ? await inlineImg(img) : null;
  if (url) {
    // Cut to a circle in the picture itself (clear corners), so the file
    // needs no clipping path: SVG Tiny and simple importers have none.
    const round = await roundPhoto(url, img);
    parts.push(
      imgTag(
        +fixed(c.x - r),
        +fixed(c.y - r),
        +fixed(2 * r),
        +fixed(2 * r),
        round ?? url,
      ),
    );
  }
  return parts;
}

function voicePinSvg(bs, c, r, defs) {
  const stops = gradientColours(bs.backgroundImage);
  let fill = stops[0] ? attrs(stops[0]) : 'fill="#7c3aed"';
  if (stops.length > 1) {
    const id = nextId('pinGrad');
    defs.push(
      `<linearGradient id="${id}" x1="0.21" y1="0.09" x2="0.79" y2="0.91">` +
        `<stop offset="0" stop-color="${stops[0].hex}" />` +
        `<stop offset="1" stop-color="${stops[stops.length - 1].hex}" />` +
        `</linearGradient>`,
    );
    fill = `fill="url(#${id})"`;
  }
  return [
    `<circle cx="${fixed(c.x)}" cy="${fixed(c.y)}" r="${fixed(r)}" ${fill} />`,
    micSvg(c.x, c.y, r),
  ];
}

/**
 * Photo and voice-note pins (single and Collective) with their stems, hover
 * threads and place halos, bottom layer first. Photos are copied into the
 * file, so the export needs nothing outside itself.
 * @returns {Promise<{defs: string[], items: string[]}>}
 */
export async function mediaPinsSvg(ctx) {
  const defs = [];
  const items = [];
  const pane = ctx.el.querySelector('.leaflet-marker-pane');
  if (!pane || typeof ctx.map?.layerPointToLatLng !== 'function') {
    return { defs, items };
  }
  const frame = ctx.el.getBoundingClientRect();
  const pins = Array.from(pane.querySelectorAll('.media-pin'))
    .filter((el) => el._leaflet_pos && !hidden(el))
    .sort(
      (a, b) =>
        (parseInt(a.style.zIndex, 10) || 0) -
        (parseInt(b.style.zIndex, 10) || 0),
    );

  for (const el of pins) {
    const body = el.querySelector('.media-pin-photo, .media-pin-voice');
    if (!body) continue;
    const latlng = ctx.map.layerPointToLatLng(el._leaflet_pos);
    const home = ctx.project(latlng);
    if (!home || typeof home.x !== 'number') continue;
    const at = makeDomMapper(ctx, frame, latlng, home);
    const box = el.getBoundingClientRect();
    const S = at({
      left: box.left + box.width / 2,
      top: box.top + box.height / 2,
    });

    const parts = [];
    const trace = el.querySelector('.media-pin-trace');
    if (trace) parts.push(traceSvg(trace, S));
    const stem = el.querySelector('.media-pin-stem');
    if (stem) parts.push(stemSvg(stem, S));

    const bs = window.getComputedStyle(body);
    const br = body.getBoundingClientRect();
    const c = at({
      left: br.left + br.width / 2,
      top: br.top + br.height / 2,
    });
    const r = br.width / 2;
    for (const ring of ringsOf(bs)) {
      parts.push(
        `<circle cx="${fixed(c.x)}" cy="${fixed(c.y)}" r="${fixed(r + ring.spread)}" ${attrs(ring.colour)} />`,
      );
    }

    const isPhoto = body.classList.contains('media-pin-photo');
    parts.push(
      ...(isPhoto
        ? await photoPinSvg(body, c, r)
        : voicePinSvg(bs, c, r, defs)),
    );
    items.push(
      `<g id="${layerName(isPhoto ? 'Photo' : 'Voice', el.title)}">${parts.join('')}</g>`,
    );
  }
  return { defs, items };
}

// ───────────────────────────── Colour key and credit ─────────────────────────────

/**
 * A map control (the colour key, the credit line) copied with the same
 * distance from the bottom-right corner it has on screen.
 * @returns {{defs: string[], items: string[]}}
 */
export function cornerControlSvg(ctx, control) {
  const defs = [];
  const items = [];
  if (!control || hidden(control)) return { defs, items };
  // The page's own corner, not ctx.r: the export canvas can be larger than
  // the page's map, and these controls belong in its bottom-right corner.
  const frame = ctx.el.getBoundingClientRect();
  const at = (r) => ({
    x: ctx.w - (frame.right - r.left),
    y: ctx.h - (frame.bottom - r.top),
  });
  const parts = [];
  const panel = boxSvg(control, at);
  if (panel) parts.push(panel);

  for (const el of control.querySelectorAll('*')) {
    if (hidden(el)) continue;
    const s = window.getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) continue;
    const p = at(r);
    const radius = parseFloat(s.borderTopLeftRadius) || 0;
    const stops = gradientColours(s.backgroundImage);
    if (s.backgroundImage.includes('linear-gradient') && stops.length > 1) {
      const id = nextId('keyGrad');
      defs.push(
        `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="0">` +
          stops
            .map(
              (g, i) =>
                `<stop offset="${fixed(i / (stops.length - 1))}" stop-color="${g.hex}" />`,
            )
            .join('') +
          `</linearGradient>`,
      );
      parts.push(
        `<rect x="${fixed(p.x)}" y="${fixed(p.y)}" width="${fixed(r.width)}" height="${fixed(r.height)}" rx="${radius}" fill="url(#${id})" />`,
      );
    } else if (el.children.length === 0 && !el.textContent.trim()) {
      const fill = cssColour(s.backgroundColor);
      if (fill) {
        parts.push(
          `<rect x="${fixed(p.x)}" y="${fixed(p.y)}" width="${fixed(r.width)}" height="${fixed(r.height)}" rx="${radius}" ${attrs(fill)} />`,
        );
      }
    }
  }
  for (const run of textRuns(control)) {
    // Values in a "low … high" row stay against their edge; a middle value
    // stays centred under the bar.
    const row = run.el.parentElement;
    const textAlign = window.getComputedStyle(run.el).textAlign;
    const isSpaceBetween =
      row && window.getComputedStyle(row).justifyContent === 'space-between';
    const align =
      textAlign === 'center'
        ? 'middle'
        : textAlign === 'right' ||
            textAlign === 'end' ||
            (isSpaceBetween &&
              row.firstElementChild !== run.el &&
              row.lastElementChild === run.el)
          ? 'end'
          : isSpaceBetween && row.firstElementChild !== run.el
            ? 'middle'
            : 'start';
    parts.push(textSvg(run, at, align));
  }
  items.push(`<g id="${nextId('Control_')}">${parts.join('')}</g>`);
  return { defs, items };
}
