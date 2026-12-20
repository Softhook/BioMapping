// The Cardputer's screen, drawn the way its screen library (M5GFX) draws it.
//
// A 240 x 135 grid of RGB565 colours, and the few drawing routines the
// recording screens use, each a copy of M5GFX's own (lgfx/v1/LGFXBase.cpp
// and lgfx_fonts.cpp), so every pixel lands where it does on the Cardputer.
// The letters are the Cardputer's own: editor.py reads them from M5GFX.
// check/check.mjs compares this with the real screen code run on a
// computer.

export const W = 240;
export const H = 135;

// The colours the recording screens use (M5GFX's TFT_* and ui_theme.h).
export const COL = {
  BLACK: 0x0000,
  WHITE: 0xffff,
  RED: 0xf800,
  YELLOW: 0xffe0,
  GREEN: 0x07e0,
  ORANGE: 0xfda0,
  CYAN: 0x07ff,
  LIGHTGREY: 0xd69a,
  DARKGREY: 0x7bef,
  HEADER_BG: 0x10a4, // UI_COL_HEADER_BG
  FOOTER_BG: 0x1082, // UI_COL_FOOTER_BG
  MUTED: 0x8410, // UI_COL_MUTED
  FRAME: 0x2965, // UI_COL_FRAME
  GRID: 0x10a2, // UI_COL_GRID
};

// ── Letters ───────────────────────────────────────────────────────────────

// Font 2, the normal text: a bitmap per letter, the same height for all.
class BmpFont {
  constructor(d) {
    this.height = d.height;
    this.baseline = d.baseline;
    this.widths = d.widths;
    this.chars = d.chars.map((c) => Uint8Array.from(c));
  }
  // Default metrics (BaseFont::getDefaultMetric).
  metrics() {
    return { baseline: this.baseline, yOffset: 0, height: this.height };
  }
  // BMPfont::updateFontMetric: a letter outside the font is a space.
  glyph(code) {
    let i = code - 0x20;
    if (i < 0 || i >= 0x60) i = 0;
    const w = this.widths[i];
    return { xOffset: 0, width: w, xAdvance: w, index: i };
  }
  // BMPfont::drawChar: rows of (width + 6) >> 3 bytes, the last column
  // always blank.
  drawChar(g, x, y, code, col) {
    const { index, width } = this.glyph(code);
    const data = this.chars[index];
    const bpr = (width + 6) >> 3;
    for (let row = 0; row < this.height; row++) {
      for (let c = 0; c < width - 1; c++) {
        if (data[row * bpr + (c >> 3)] & (0x80 >> (c & 7))) g.drawPixel(x + c, y + row, col);
      }
    }
    return width;
  }
}

// A FreeSansBold size: Adafruit GFX font, one bit per pixel.
class GfxFont {
  constructor(d) {
    this.first = d.first;
    this.last = d.last;
    this.bitmap = Uint8Array.from(d.bitmap);
    this.glyphs = d.glyphs;
    // GFXfont::getDefaultMetric: the tallest letter above and below the
    // baseline. Its loop stops one letter short of the last ('~'), so this
    // one does too.
    let ab = 0;
    let bb = 0;
    for (let c = 0; c < this.last - this.first; c++) {
      const [, , h, , , yOff] = this.glyphs[c];
      const a = -yOff;
      if (a > ab) ab = a;
      if (h - a > bb) bb = h - a;
    }
    this.baseline = ab;
    this.height = ab + bb;
  }
  metrics() {
    return { baseline: this.baseline, yOffset: -this.baseline, height: this.height };
  }
  glyph(code) {
    let gl = code >= this.first && code <= this.last ? this.glyphs[code - this.first] : null;
    if (!gl) gl = this.glyphs[0]; // a space
    const [offset, width, height, xAdvance, xOffset, yOffset] = gl;
    return { offset, width, height, xAdvance, xOffset, yOffset };
  }
  // GFXfont::drawChar at scale 1: `y` is the top of the line (baseline -
  // this.baseline); bits run on from row to row.
  drawChar(g, x, y, code, col) {
    const gl = this.glyph(code);
    const top = y + this.baseline + gl.yOffset;
    let bit = gl.offset * 8;
    for (let r = 0; r < gl.height; r++) {
      for (let c = 0; c < gl.width; c++, bit++) {
        if (this.bitmap[bit >> 3] & (0x80 >> (bit & 7))) g.drawPixel(x + gl.xOffset + c, top + r, col);
      }
    }
    return gl.xAdvance;
  }
}

export function makeFonts(json) {
  const fonts = {};
  for (const [k, d] of Object.entries(json)) {
    fonts[k] = d.type === 'bmp' ? new BmpFont(d) : new GfxFont(d);
  }
  return fonts;
}

// The sizes large_ui_text() tries, biggest first, with their capital
// letters' height (large_ui_cardputer.cpp), and Font 2's.
export const LARGE_SIZES = [
  { pt: 24, cap: 34 },
  { pt: 18, cap: 26 },
  { pt: 12, cap: 18 },
  { pt: 9, cap: 13 },
];
const FONT2_CAP_H = 10;

// ── The screen ────────────────────────────────────────────────────────────

export class Screen {
  constructor(fonts) {
    this.fonts = fonts;
    this.px = new Uint16Array(W * H);
  }

  fill(col) {
    this.px.fill(col);
  }

  drawPixel(x, y, col) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    this.px[y * W + x] = col;
  }

  // _adjust_abs + the clip: a negative width counts back from x.
  fillRect(x, y, w, h, col) {
    if (w < 0) {
      x += w + 1;
      w = -w;
    }
    if (h < 0) {
      y += h + 1;
      h = -h;
    }
    if (!w || !h) return;
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(W, x + w);
    const y1 = Math.min(H, y + h);
    for (let yy = y0; yy < y1; yy++) {
      this.px.fill(col, yy * W + x0, yy * W + Math.max(x0, x1));
    }
  }

  hline(x, y, w, col) {
    this.fillRect(x, y, w, 1, col);
  }

  vline(x, y, h, col) {
    this.fillRect(x, y, 1, h, col);
  }

  // LGFXBase::drawRect.
  drawRect(x, y, w, h, col) {
    if (w < 0) {
      x += w + 1;
      w = -w;
    }
    if (h < 0) {
      y += h + 1;
      h = -h;
    }
    if (!w || !h) return;
    this.hline(x, y, w, col);
    if (--h) {
      this.hline(x, y + h, w, col);
      if (--h) {
        this.vline(x, ++y, h, col);
        this.vline(x + w - 1, y, h, col);
      }
    }
  }

  // LGFXBase::drawRoundRect.
  drawRoundRect(x, y, w, h, r, col) {
    if (!w || !h) return;
    w--;
    h--;
    let len = (r << 1) + 1;
    const y1 = y + h - r;
    const y0 = y + r;
    this.vline(x, y0 + 1, h - len, col);
    this.vline(x + w, y0 + 1, h - len, col);
    const x1 = x + w - r;
    const x0 = x + r;
    this.hline(x0 + 1, y, w - len, col);
    this.hline(x0 + 1, y + h, w - len, col);

    let f = 1 - r;
    let ddFy = -(r << 1);
    let ddFx = 1;
    len = 0;
    for (let i = 0; i <= r; i++) {
      len++;
      if (f >= 0) {
        this.hline(x0 - i, y0 - r, len, col);
        this.hline(x0 - i, y1 + r, len, col);
        this.hline(x1 + i - len + 1, y1 + r, len, col);
        this.hline(x1 + i - len + 1, y0 - r, len, col);
        this.vline(x1 + r, y1 + i - len + 1, len, col);
        this.vline(x0 - r, y1 + i - len + 1, len, col);
        this.vline(x1 + r, y0 - i, len, col);
        this.vline(x0 - r, y0 - i, len, col);
        len = 0;
        r--;
        ddFy += 2;
        f += ddFy;
      }
      ddFx += 2;
      f += ddFx;
    }
  }

  // LGFXBase::fillRoundRect.
  fillRoundRect(x, y, w, h, r, col) {
    const y2 = y + r;
    const y1 = y + h - r - 1;
    let ddFy = -(r << 1);
    const delta = w + ddFy;
    this.fillRect(x, y2, w, h + ddFy, col);
    const x0 = x + r;
    let f = 1 - r;
    let ddFx = 1;
    let len = 0;
    for (let i = 0; i <= r; i++) {
      len++;
      if (f >= 0) {
        this.fillRect(x0 - r, y2 - i, (r << 1) + delta, len, col);
        this.fillRect(x0 - r, y1 + i - len + 1, (r << 1) + delta, len, col);
        if (i === r) break;
        len = 0;
        this.hline(x0 - i, y1 + r, (i << 1) + delta, col);
        ddFy += 2;
        f += ddFy;
        this.hline(x0 - i, y2 - r, (i << 1) + delta, col);
        r--;
      }
      ddFx += 2;
      f += ddFx;
    }
  }

  // LGFXBase::fillCircle and fillCircleHelper.
  fillCircle(x, y, r, col) {
    this.hline(x - r, y, (r << 1) + 1, col);
    if (r <= 0) return;
    const delta = 1;
    let f = 1 - r;
    let ddFy = -(r << 1);
    let ddFx = 1;
    let i = 0;
    do {
      let len = 0;
      while (f < 0) {
        f += ddFx += 2;
        ++len;
      }
      i += len;
      f += ddFy += 2;
      if (len) this.fillRect(x - r, y + i - len + 1, (r << 1) + delta, len, col);
      this.hline(x - i, y + r, (i << 1) + delta, col);
      this.hline(x - i, y - r, (i << 1) + delta, col);
      if (len) this.fillRect(x - r, y - i, (r << 1) + delta, len, col);
    } while (i < --r);
  }

  // LGFXBase::text_width.
  textWidth(text, font) {
    let left = 0;
    let right = 0;
    for (const ch of text) {
      const gl = font.glyph(ch.charCodeAt(0));
      if (left === 0 && right === 0 && gl.xOffset < 0) left = right = -gl.xOffset;
      right = left + Math.max(gl.xAdvance, gl.width + gl.xOffset);
      left += gl.xAdvance;
    }
    return right;
  }

  // LGFXBase::draw_string, with the text's colour only (no background).
  // `datum`: 'top_left' or 'baseline_left' / '_center' / '_right'. Returns
  // where the line of text sits: { left, top, w, h }.
  drawString(text, x, y, datum, font, col) {
    const m = font.metrics();
    const w = this.textWidth(text, font);
    let sumX = 0;
    if (text.length) {
      const gl = font.glyph(text.charCodeAt(0));
      if (gl.xOffset < 0) sumX = -gl.xOffset;
    }
    if (datum.startsWith('baseline')) y -= m.baseline;
    if (datum.endsWith('center')) x -= w >> 1;
    else if (datum.endsWith('right')) x -= w;
    y -= m.yOffset;
    // GFXfont::drawChar adds the yOffset back: `top` is the line's top.
    const top = y + m.yOffset;
    for (const ch of text) {
      sumX += font.drawChar(this, x + sumX, top, ch.charCodeAt(0), col);
    }
    return { left: x, top, w, h: m.height };
  }

  // The font and bounds used by large_ui_text().
  measureLargeText(text, x, yMid, biggestPt, maxW, align = 'centre') {
    let font = this.fonts['0'];
    let cap = FONT2_CAP_H;
    let pt = 0;
    for (const s of LARGE_SIZES) {
      if (s.pt > biggestPt) continue;
      if (this.textWidth(text, this.fonts[String(s.pt)]) <= maxW) {
        font = this.fonts[String(s.pt)];
        cap = s.cap;
        pt = s.pt;
        break;
      }
    }
    const w = this.textWidth(text, font);
    const m = font.metrics();
    const left = align === 'left' ? x : align === 'right' ? x - w : x - (w >> 1);
    return { left, top: yMid + Math.trunc(cap / 2) - m.baseline, w, h: m.height, pt };
  }

  // Draw at the middle of the capitals, shrinking to fit maxW.
  largeText(text, col, x, yMid, biggestPt, maxW, align = 'centre') {
    const r = this.measureLargeText(text, x, yMid, biggestPt, maxW, align);
    const cap = LARGE_SIZES.find((s) => s.pt === r.pt)?.cap ?? FONT2_CAP_H;
    const datum =
      align === 'left' ? 'baseline_left' : align === 'right' ? 'baseline_right' : 'baseline_center';
    this.drawString(text, x, yMid + Math.trunc(cap / 2), datum, this.fonts[String(r.pt)], col);
    return r;
  }

  // ui_draw_dashed_hline().
  dashedHline(x0, x1, y, col, step = 4) {
    for (let x = x0; x < x1; x += step) {
      this.drawPixel(x, y, col);
      if (x + 1 < x1) this.drawPixel(x + 1, y, col);
    }
  }

  // ui_draw_glow_span().
  glowSpan(x, yPrev, yCur, yMin, yMax, col, glow) {
    const lo = Math.min(yPrev, yCur);
    const hi = Math.max(yPrev, yCur);
    if (lo > yMin) this.drawPixel(x, lo - 1, glow);
    if (hi < yMax) this.drawPixel(x, hi + 1, glow);
    this.vline(x, lo, hi - lo + 1, col);
  }

  // RGB565 to 8-bit colour, into a canvas ImageData.
  toImageData(img) {
    const d = img.data;
    for (let i = 0; i < W * H; i++) {
      const p = this.px[i];
      const r = (p >> 11) & 0x1f;
      const g = (p >> 5) & 0x3f;
      const b = p & 0x1f;
      d[4 * i] = (r << 3) | (r >> 2);
      d[4 * i + 1] = (g << 2) | (g >> 4);
      d[4 * i + 2] = (b << 3) | (b >> 2);
      d[4 * i + 3] = 255;
    }
  }
}
