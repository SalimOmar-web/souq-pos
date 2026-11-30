// All money is integer halalas (1 SAR = 100). All quantities are integer milli-units
// (1 piece = 1000, 1 kg = 1000 g). Prices are per whole unit (per piece / per kg), VAT-inclusive.

export type VatCat = 'S' | 'Z' | 'E' | 'O'; // standard, zero-rated, exempt, out of scope

export const roundHalfUp = (x: number): number => (x < 0 ? -Math.round(-x - 1e-9) : Math.round(x + 1e-9));

/** gross (VAT-inclusive) amount for a quantity of a unit-priced item */
export const lineAmount = (pricePerUnit: number, qtyMilli: number): number => roundHalfUp((pricePerUnit * qtyMilli) / 1000);

/** VAT contained in a VAT-inclusive gross amount. rateBp: 1500 = 15% */
export const vatFromGross = (gross: number, rateBp: number): number => roundHalfUp((gross * rateBp) / (10000 + rateBp));

/** Split `total` across `weights` proportionally, exact to the halala (largest remainder). */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const base = raw.map((r) => Math.floor(r));
  let rest = total - base.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; rest > 0 && k < order.length; k++, rest--) base[order[k][1]]++;
  return base;
}

export interface PricedLine {
  price: number; // per unit incl. VAT
  qty: number; // milli
  disc: number; // line discount, halalas
  vat: VatCat;
  /** fixed VAT-inclusive amount for the line (sold "by amount" or from a price-embedded scale label) */
  fixed?: number;
}
export interface LineResult { listGross: number; gross: number; vatAmt: number; net: number }
export interface Totals {
  lines: LineResult[];
  subtotal: number; // after line discounts, before order discount
  orderDisc: number;
  total: number; // gross due incl. VAT
  vat: number;
  net: number;
  byCat: Record<string, { gross: number; vat: number; net: number }>;
}

/**
 * Totals for a VAT-inclusive retail cart. Order discount is allocated across lines by value,
 * VAT is computed per tax category on the category's gross and then spread back to lines,
 * so line VAT always sums exactly to document VAT.
 */
export function computeTotals(lines: PricedLine[], orderDisc: number, rateBp: number, vatRegistered: boolean): Totals {
  const listGross = lines.map((l) => (l.fixed !== undefined ? l.fixed : lineAmount(l.price, l.qty)));
  const afterLine = listGross.map((g, i) => Math.max(0, g - Math.min(g, lines[i].disc)));
  const subtotal = afterLine.reduce((a, b) => a + b, 0);
  const od = Math.max(0, Math.min(orderDisc, subtotal));
  const share = allocate(od, afterLine);
  const gross = afterLine.map((g, i) => g - share[i]);
  const vatAmt = new Array(lines.length).fill(0);
  const byCat: Totals['byCat'] = {};
  const cats = Array.from(new Set(lines.map((l) => l.vat)));
  for (const c of cats) {
    const idx = lines.map((l, i) => (l.vat === c ? i : -1)).filter((i) => i >= 0);
    const g = idx.reduce((a, i) => a + gross[i], 0);
    const v = vatRegistered && c === 'S' ? vatFromGross(g, rateBp) : 0;
    const spread = allocate(v, idx.map((i) => gross[i]));
    idx.forEach((i, k) => (vatAmt[i] = spread[k]));
    byCat[c] = { gross: g, vat: v, net: g - v };
  }
  const total = gross.reduce((a, b) => a + b, 0);
  const vat = vatAmt.reduce((a, b) => a + b, 0);
  return {
    lines: lines.map((_, i) => ({ listGross: listGross[i], gross: gross[i], vatAmt: vatAmt[i], net: gross[i] - vatAmt[i] })),
    subtotal, orderDisc: od, total, vat, net: total - vat, byCat,
  };
}

/** Proportional share of a line for a partial refund; the last refund takes the exact remainder. */
export function refundShare(lineValue: number, lineQty: number, alreadyQty: number, alreadyValue: number, qty: number): number {
  if (alreadyQty + qty >= lineQty) return lineValue - alreadyValue;
  return roundHalfUp((lineValue * qty) / lineQty);
}

/** Moving weighted average cost per unit after receiving `qty` at `unitCost`. */
export function weightedAvg(onHand: number, avg: number, qty: number, unitCost: number): number {
  const oh = Math.max(0, onHand);
  if (oh + qty <= 0) return unitCost;
  return roundHalfUp((oh * avg + qty * unitCost) / (oh + qty));
}

// ---------- formatting / parsing ----------
export const fmt = (h: number): string => {
  const s = (Math.abs(h) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (h < 0 ? '-' : '') + s;
};
export const sar = (h: number) => `${fmt(h)} ر.س`;
export const toH = (sarText: string | number): number => {
  const t = String(sarText).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[,\s]/g, '').replace('٫', '.');
  if (t === '' || isNaN(Number(t))) return NaN;
  return roundHalfUp(Number(t) * 100);
};
export const fmtQty = (milli: number, unit: 'pc' | 'kg'): string => {
  if (unit === 'pc') return String(+(milli / 1000).toFixed(3));
  if (Math.abs(milli) < 1000) return `${milli} غ`;
  return `${+(milli / 1000).toFixed(3)} كغ`;
};
