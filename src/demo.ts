import type { PosStore } from './core/store';
import { newCart } from './core/store';
import type { Product } from './core/types';
import { uid } from './core/util';

type P = [name: string, cat: string, unit: 'kg' | 'pc', price: number, cost: number, code: string, stock: number, fav?: boolean];
const ITEMS: P[] = [
  ['لوز محمص', 'مكسرات', 'kg', 85, 52, '00101', 12, true], ['كاجو محمص', 'مكسرات', 'kg', 95, 60, '00102', 10, true],
  ['فستق حلبي', 'مكسرات', 'kg', 120, 78, '00103', 8, true], ['بندق محمص', 'مكسرات', 'kg', 90, 55, '00104', 6],
  ['مكسرات مشكلة فاخرة', 'مكسرات', 'kg', 75, 45, '00105', 15, true], ['فول سوداني مملح', 'مكسرات', 'kg', 28, 14, '00106', 20],
  ['بذر عباد الشمس', 'مكسرات', 'kg', 32, 16, '00107', 1.5],
  ['هيل حب', 'بهارات', 'kg', 210, 140, '00201', 4, true], ['كمون مطحون', 'بهارات', 'kg', 60, 30, '00202', 5],
  ['كركم', 'بهارات', 'kg', 45, 20, '00203', 5], ['فلفل أسود', 'بهارات', 'kg', 80, 45, '00204', 3],
  ['بهارات كبسة', 'بهارات', 'kg', 70, 32, '00205', 6], ['قرفة عيدان', 'بهارات', 'kg', 55, 28, '00206', 2],
  ['زعفران 1 غ', 'بهارات', 'pc', 25, 15, '6281000000017', 30],
  ['قهوة عربية شقراء', 'قهوة', 'kg', 110, 62, '00301', 10, true], ['قهوة عربية بالهيل', 'قهوة', 'kg', 125, 70, '00302', 8, true],
  ['بن برازيلي محمص', 'قهوة', 'kg', 95, 55, '00303', 7], ['إسبريسو إثيوبي', 'قهوة', 'kg', 140, 82, '00304', 4],
  ['تمر سكري 1 كغ', 'حلويات', 'pc', 45, 28, '6281000000024', 20], ['معمول بالتمر', 'حلويات', 'pc', 24, 14, '6281000000031', 18],
];

export async function seedDemo(s: PosStore) {
  const prods: { product: Product; opening: number }[] = ITEMS.map(([name, category, unit, price, cost, code, stock, fav]) => ({
    product: {
      id: uid(), name, category, unit, price: price * 100, cost: cost * 100, vat: 'S', active: true, fav, updatedAt: Date.now(),
      barcodes: unit === 'pc' ? [code] : [], plu: unit === 'kg' ? code : undefined, minStock: unit === 'kg' ? 2000 : 5000,
    },
    opening: stock * 1000,
  }));
  const realNow = s.now;
  let t = Date.now() - 26 * 3600_000; // yesterday morning
  s.now = () => (t += 60_000);
  try {
    await s.importProducts(prods);
    await s.openShift(20000);
    const pick = (i: number) => prods[i % prods.length].product;
    for (let n = 0; n < 24; n++) {
      t += 22 * 60_000;
      const c = newCart();
      const k = 1 + (n % 3);
      for (let j = 0; j < k; j++) {
        const p = pick(n * 7 + j * 3);
        c.lines.push({ key: uid(), pid: p.id, qty: p.unit === 'kg' ? [250, 500, 125, 1000][(n + j) % 4] : 1000, disc: 0 });
      }
      const total = s.priceCart(c).t.total;
      const card = n % 3 !== 0;
      await s.completeSale(c, card ? [{ method: n % 5 === 0 ? 'applepay' : 'mada', amount: total, approval: String(100000 + n * 137) }] : [{ method: 'cash', amount: total }], card ? 0 : Math.ceil(total / 5000) * 5000);
    }
    const sum = s.shiftSummary(s.currentShift()!);
    await s.closeShift(sum.expected - 50, 'عجز بسيط — تدريب');
  } finally { s.now = realNow; }
}
