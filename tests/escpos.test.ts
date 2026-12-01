import { describe, expect, it } from 'vitest';
import { decodeRaster, escposRaster, toBitmap, trimBottom } from '../src/devices/escpos';

describe('ESC/POS raster encoding', () => {
  it('round-trips an image exactly, in bands, with init, feed and partial cut', () => {
    const w = 576, h = 450; // taller than one 200-row band
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = (x * 7 + y * 13) % 5 === 0 ? 1 : 0;
    const bytes = escposRaster({ width: w, height: h, data });
    expect(Array.from(bytes.slice(0, 2))).toEqual([0x1b, 0x40]);
    expect(Array.from(bytes.slice(-4))).toEqual([0x1d, 0x56, 0x42, 0x00]);
    let bands = 0; for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) bands++;
    expect(bands).toBe(3);
    const back = decodeRaster(bytes);
    expect(back.width).toBe(w); expect(back.height).toBe(h);
    expect(Buffer.from(back.data).equals(Buffer.from(data))).toBe(true);
  });
  it('pads widths that are not a multiple of 8 and can open the drawer', () => {
    const bytes = escposRaster({ width: 10, height: 1, data: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 1, 1]) }, { openDrawer: true });
    const back = decodeRaster(bytes);
    expect(back.width).toBe(16);
    expect(Array.from(back.data.slice(0, 10))).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
    expect(Array.from(bytes.slice(-5))).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);
  });
  it('thresholds to black and white and trims blank paper at the end', () => {
    const rgba = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 200, 200, 200, 255, 255, 255, 255, 255]);
    const bm = toBitmap(rgba, 2, 2);
    expect(Array.from(bm.data)).toEqual([1, 0, 0, 0]);
    expect(trimBottom(bm).height).toBe(1);
  });
});
