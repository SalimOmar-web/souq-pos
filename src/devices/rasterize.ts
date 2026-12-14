// Draws a rendered receipt element onto a canvas at printer resolution.
// Text is drawn word by word at the exact positions the browser laid it out, so Arabic shaping,
// right-to-left order and the app's font are identical to the on-screen receipt.

import { type Bitmap, toBitmap, trimBottom } from './escpos';

export async function rasterizeElement(el: HTMLElement, dots: number): Promise<{ canvas: HTMLCanvasElement; bitmap: Bitmap }> {
  await document.fonts?.ready;
  const root = el.getBoundingClientRect();
  const scale = dots / root.width;
  const canvas = document.createElement('canvas');
  canvas.width = dots; canvas.height = Math.ceil(root.height * scale) + 4;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';
  const X = (v: number) => v - root.left, Y = (v: number) => v - root.top;

  // borders (dashed and solid rules, the demo box)
  for (const node of [el, ...Array.from(el.querySelectorAll<HTMLElement>('*'))]) {
    if (node instanceof SVGElement) continue;
    const cs = getComputedStyle(node); const r = node.getBoundingClientRect();
    const side = (w: string, style: string, x1: number, y1: number, x2: number, y2: number) => {
      const lw = parseFloat(w); if (!lw || style === 'none' || style === 'hidden') return;
      ctx.lineWidth = Math.max(lw, 1 / scale);
      ctx.setLineDash(style === 'dashed' ? [4, 3] : style === 'dotted' ? [1, 2] : []);
      ctx.beginPath(); ctx.moveTo(X(x1), Y(y1)); ctx.lineTo(X(x2), Y(y2)); ctx.stroke();
    };
    side(cs.borderTopWidth, cs.borderTopStyle, r.left, r.top + parseFloat(cs.borderTopWidth) / 2, r.right, r.top + parseFloat(cs.borderTopWidth) / 2);
    side(cs.borderBottomWidth, cs.borderBottomStyle, r.left, r.bottom - parseFloat(cs.borderBottomWidth) / 2, r.right, r.bottom - parseFloat(cs.borderBottomWidth) / 2);
    side(cs.borderLeftWidth, cs.borderLeftStyle, r.left + parseFloat(cs.borderLeftWidth) / 2, r.top, r.left + parseFloat(cs.borderLeftWidth) / 2, r.bottom);
    side(cs.borderRightWidth, cs.borderRightStyle, r.right - parseFloat(cs.borderRightWidth) / 2, r.top, r.right - parseFloat(cs.borderRightWidth) / 2, r.bottom);
  }
  ctx.setLineDash([]);

  // QR codes: drawn module by module from the SVG path so they stay pixel-sharp
  for (const svg of Array.from(el.querySelectorAll<SVGSVGElement>('svg.qr'))) {
    const r = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal; const cell = r.width / vb.width;
    const d = svg.querySelector('path')?.getAttribute('d') || '';
    for (const m of d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) ctx.fillRect(X(r.left + Number(m[1]) * cell), Y(r.top + Number(m[2]) * cell), cell + 0.02, cell + 0.02);
  }

  // 1D barcodes: every module drawn at the same whole number of printer dots, so bar widths stay exact
  for (const svg of Array.from(el.querySelectorAll<SVGSVGElement>('svg.bc'))) {
    const bars = svg.dataset.bars || ''; if (!bars) continue;
    const r = svg.getBoundingClientRect();
    const x0 = (r.left - root.left) * scale, w = r.width * scale;
    const mod = Math.max(1, Math.floor(w / bars.length));
    const start = Math.round(x0 + (w - mod * bars.length) / 2);
    const y = Math.round((r.top - root.top) * scale), h = Math.round(r.height * scale);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let i = 0; i < bars.length; i++) if (bars[i] === '1') ctx.fillRect(start + i * mod, y, mod, h);
    ctx.restore();
  }

  // text, word by word
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const parent = n.parentElement; if (!parent || !n.data.trim()) continue;
    const cs = getComputedStyle(parent);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    ctx.direction = cs.direction === 'rtl' ? 'rtl' : 'ltr';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const m of n.data.matchAll(/\S+/g)) {
      range.setStart(n, m.index!); range.setEnd(n, m.index! + m[0].length);
      const rects = range.getClientRects(); if (!rects.length) continue;
      // a word mixing digits and Arabic letters ("250غ") is laid out as two runs: centre it on both together
      const r = rects[0]; let left = r.left, right = r.right;
      for (let k = 1; k < rects.length; k++) if (Math.abs(rects[k].top - r.top) < r.height / 2) { left = Math.min(left, rects[k].left); right = Math.max(right, rects[k].right); }
      ctx.fillText(m[0], X((left + right) / 2), Y(r.top + r.height / 2));
    }
  }
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { canvas, bitmap: trimBottom(toBitmap(img.data, canvas.width, canvas.height)) };
}
