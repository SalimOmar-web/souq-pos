// ESC/POS raster encoding for Epson TM receipt printers (TM-T20III etc.).
// Receipts are sent as a 1-bit image so Arabic text is shaped and joined exactly as on screen.

export interface Bitmap { width: number; height: number; data: Uint8Array } // one byte per pixel, 1 = black

const BAND = 200; // rows per GS v 0 command, well inside every TM model's limit

export function escposRaster(bm: Bitmap, opts: { cut?: boolean; feedLines?: number; openDrawer?: boolean } = {}): Uint8Array {
  const rowBytes = Math.ceil(bm.width / 8);
  const bands = Math.ceil(bm.height / BAND);
  const out = new Uint8Array(5 + bands * 8 + rowBytes * bm.height + 3 + 4 + 5);
  let o = 0;
  const put = (...b: number[]) => { for (const x of b) out[o++] = x; };
  put(0x1b, 0x40); // ESC @  initialise
  put(0x1b, 0x61, 0x00); // ESC a 0  left-justify the image
  for (let y0 = 0; y0 < bm.height; y0 += BAND) {
    const rows = Math.min(BAND, bm.height - y0);
    put(0x1d, 0x76, 0x30, 0x00, rowBytes & 0xff, rowBytes >> 8, rows & 0xff, rows >> 8); // GS v 0 m=0
    for (let y = y0; y < y0 + rows; y++) {
      const row = y * bm.width;
      for (let bx = 0; bx < rowBytes; bx++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = bx * 8 + bit;
          if (x < bm.width && bm.data[row + x]) byte |= 0x80 >> bit;
        }
        out[o++] = byte;
      }
    }
  }
  put(0x1b, 0x64, opts.feedLines ?? 4); // ESC d n  feed
  if (opts.cut !== false) put(0x1d, 0x56, 0x42, 0x00); // GS V 66 0  feed to cutter, partial cut
  if (opts.openDrawer) put(0x1b, 0x70, 0x00, 0x19, 0xfa); // ESC p 0  drawer kick, pin 2
  return out.slice(0, o);
}

/** Reads back the raster image from ESC/POS bytes (used by tests to prove the encoding is lossless). */
export function decodeRaster(bytes: Uint8Array): Bitmap {
  let width = 0; const rows: Uint8Array[] = [];
  for (let i = 0; i < bytes.length;) {
    if (bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) {
      const rowBytes = bytes[i + 4] | (bytes[i + 5] << 8);
      const n = bytes[i + 6] | (bytes[i + 7] << 8);
      width = rowBytes * 8; i += 8;
      for (let r = 0; r < n; r++) {
        const row = new Uint8Array(width);
        for (let x = 0; x < width; x++) row[x] = (bytes[i + (x >> 3)] >> (7 - (x & 7))) & 1;
        rows.push(row); i += rowBytes;
      }
    } else i++;
  }
  const data = new Uint8Array(width * rows.length);
  rows.forEach((r, y) => data.set(r, y * width));
  return { width, height: rows.length, data };
}

/** RGBA pixels → 1-bit bitmap. Slightly dark threshold keeps thin Arabic strokes solid on thermal paper. */
export function toBitmap(rgba: Uint8ClampedArray, width: number, height: number, threshold = 170): Bitmap {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3] / 255;
    const lum = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) * a + 255 * (1 - a);
    data[i] = lum < threshold ? 1 : 0;
  }
  return { width, height, data };
}

/** Trims blank rows at the bottom so the paper is not wasted. */
export function trimBottom(bm: Bitmap): Bitmap {
  let last = bm.height - 1;
  outer: for (; last >= 0; last--) for (let x = 0; x < bm.width; x++) if (bm.data[last * bm.width + x]) break outer;
  const h = Math.max(1, last + 1);
  return { width: bm.width, height: h, data: bm.data.slice(0, h * bm.width) };
}
