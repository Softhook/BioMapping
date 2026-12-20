import { W, H } from './gfx.js';

export const MARGIN = 28;
export const HANDLE = 7;

const toPage = (v, zoom) => MARGIN + v * zoom;

export function handlesOf(r, zoom) {
  const x0 = toPage(r.x, zoom);
  const y0 = toPage(r.y, zoom);
  const x1 = toPage(r.x + r.w, zoom);
  const y1 = toPage(r.y + r.h, zoom);
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  return [
    ['nw', x0, y0], ['n', xm, y0], ['ne', x1, y0], ['e', x1, ym],
    ['se', x1, y1], ['s', xm, y1], ['sw', x0, y1], ['w', x0, ym],
  ];
}

export function drawOverlay(canvas, stage, { zoom, grid, outlines, regions, hover, selection, guides }) {
  const dpr = window.devicePixelRatio || 1;
  const cw = W * zoom + 2 * MARGIN;
  const ch = H * zoom + 2 * MARGIN;
  canvas.width = cw * dpr;
  canvas.height = ch * dpr;
  canvas.style.width = `${cw}px`;
  canvas.style.height = `${ch}px`;
  stage.style.width = `${cw}px`;
  stage.style.height = `${ch}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const page = (v) => toPage(v, zoom);

  if (grid && zoom >= 3) {
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= W; x++) {
      ctx.moveTo(page(x) + 0.5, page(0));
      ctx.lineTo(page(x) + 0.5, page(H));
    }
    for (let y = 0; y <= H; y++) {
      ctx.moveTo(page(0), page(y) + 0.5);
      ctx.lineTo(page(W), page(y) + 0.5);
    }
    ctx.stroke();
  }

  const rect = (r) => [page(r.x) + 0.5, page(r.y) + 0.5, r.w * zoom - 1, r.h * zoom - 1];
  if (outlines) {
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (const r of regions) ctx.strokeRect(...rect(r));
    ctx.setLineDash([]);
  }

  if (hover && hover !== selection?.id) {
    const r = regions.find((region) => region.id === hover);
    if (r) {
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1;
      ctx.strokeRect(...rect(r));
    }
  }

  if (selection) {
    const { region: sel, element: el, kind, xKey } = selection;
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.strokeRect(page(sel.x), page(sel.y), sel.w * zoom, sel.h * zoom);
    if (kind === 'box') {
      ctx.fillStyle = '#22d3ee';
      for (const [, hx, hy] of handlesOf(sel, zoom)) {
        ctx.fillRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
      }
    } else {
      const x = el[xKey];
      const left = el.align === 'left' ? x : el.align === 'right' ? x - el.maxw : x - Math.floor(el.maxw / 2);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(34,211,238,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(page(left) + 0.5, page(sel.y) - 3.5, el.maxw * zoom, sel.h * zoom + 6);
      ctx.setLineDash([]);
      const ax = page(x + 0.5);
      const ay = page((sel.anchorY ?? el.y) + 0.5);
      ctx.strokeStyle = '#f5b942';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ax - 6, ay);
      ctx.lineTo(ax + 6, ay);
      ctx.moveTo(ax, ay - 6);
      ctx.lineTo(ax, ay + 6);
      ctx.stroke();
    }
  }

  ctx.strokeStyle = '#f472b6';
  ctx.lineWidth = 1;
  for (const g of guides) {
    ctx.beginPath();
    if (g.x !== undefined) {
      ctx.moveTo(page(g.x) + 0.5, 0);
      ctx.lineTo(page(g.x) + 0.5, H * zoom + 2 * MARGIN);
    } else {
      ctx.moveTo(0, page(g.y) + 0.5);
      ctx.lineTo(W * zoom + 2 * MARGIN, page(g.y) + 0.5);
    }
    ctx.stroke();
  }
}
