// Code 128 encoder (set C for even-length digit strings, set B otherwise). Returns the module pattern
// ('1' = bar, '0' = space) including the 10-module quiet zones, ready to draw at whole-dot widths.
const P = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

export function code128Values(text: string): number[] {
  const digitsC = /^\d+$/.test(text) && text.length % 2 === 0;
  const vals = [digitsC ? 105 : 104];
  if (digitsC) for (let i = 0; i < text.length; i += 2) vals.push(Number(text.slice(i, i + 2)));
  else for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error('Code 128 B: unsupported character');
    vals.push(c - 32);
  }
  const check = vals.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
  return [...vals, check, 106];
}

export function code128Modules(text: string): string {
  let bars = '0'.repeat(10);
  for (const v of code128Values(text)) {
    const w = P[v];
    for (let i = 0; i < w.length; i++) bars += (i % 2 === 0 ? '1' : '0').repeat(Number(w[i]));
  }
  return bars + '0'.repeat(10);
}
