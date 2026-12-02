import { describe, expect, it } from 'vitest';
import { code128Modules, code128Values } from '../src/ui/code128';

describe('Code 128', () => {
  it('uses set C for even digit strings with the right checksum', () => {
    // start C(105) + 12 34 56 78 90; check = (105 + 12*1 + 34*2 + 56*3 + 78*4 + 90*5) mod 103
    const v = code128Values('1234567890');
    expect(v.slice(0, 6)).toEqual([105, 12, 34, 56, 78, 90]);
    expect(v[6]).toBe((105 + 12 + 68 + 168 + 312 + 450) % 103);
    expect(v[7]).toBe(106);
  });
  it('uses set B for text and every symbol is 11 modules (stop 13) between quiet zones', () => {
    const m = code128Modules('PJJ123C'); // weighted sum mod 103
    expect(code128Values('PJJ123C')[8]).toBe((104 + 48 * 1 + 42 * 2 + 42 * 3 + 17 * 4 + 18 * 5 + 19 * 6 + 35 * 7) % 103);
    expect(m.length).toBe(10 + 11 * 9 + 13 + 10);
    expect(m.startsWith('0000000000' + '11010010000')).toBe(true); // Start B pattern 211214
    expect(m.endsWith('1100011101011' + '0000000000')).toBe(true); // Stop pattern 2331112
  });
});
