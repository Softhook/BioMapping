// Small helpers for the check: RGB565 pixels to colours, and PNG files.

import zlib from 'node:zlib';

// RGB565 to 8-bit red, green, blue, the way the editor's page shows it
// (and close to how the Cardputer's screen does).
export function rgb565ToRgb(p) {
  const r = (p >> 11) & 0x1f;
  const g = (p >> 5) & 0x3f;
  const b = p & 0x1f;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

// Reads a .rgb565 file (2 bytes a pixel, low byte first) into numbers.
export function readRgb565(buf, w, h) {
  const out = new Uint16Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = buf[2 * i] | (buf[2 * i + 1] << 8);
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// A PNG from a Buffer of 8-bit RGB rows (w * h * 3 bytes).
export function encodePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h); // each row starts with filter 0
  for (let y = 0; y < h; y++) {
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// RGB565 pixels to an RGB buffer, each pixel made `scale` x `scale`.
export function rgb565ToScaledRgb(px, w, h, scale) {
  const W = w * scale;
  const out = Buffer.alloc(W * h * scale * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = rgb565ToRgb(px[y * w + x]);
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const o = ((y * scale + dy) * W + x * scale + dx) * 3;
          out[o] = r;
          out[o + 1] = g;
          out[o + 2] = b;
        }
      }
    }
  }
  return out;
}
