import { describe, expect, it } from 'vitest';
import { emptyData, type Repo } from '../src/core/repo';
import { PosStore, byPos, newCart } from '../src/core/store';
import type { DataSet, Product } from '../src/core/types';

/** behaves like the on-device database: no live snapshot, writes land in the store's own arrays */
class LocalLike implements Repo {
  kind = 'local' as const; writes = 0;
  async start() { return emptyData(); }
  async putMany() { this.writes++; }
  async remove() {}
  async wipe() {}
  status() { return { online: true, pending: 0, lastSync: null }; }
}
const brute = (d: DataSet, pid: string) => {
  let q = 0;
  for (const m of d.movements) if (m.pid === pid) q += m.qty;
  for (const s of d.sales) for (const l of s.lines) if (l.pid === pid) q -= l.qty;
  for (const r of d.refunds) for (const l of r.lines) if (l.pid === pid && l.restock) q += l.qty;
  return q;
};

describe('stock on hand stays exact while updated incrementally', () => {
  it('after sales, refunds, purchases, counts and a restore that rewrites a movement', async () => {
    let t = Date.UTC(2026, 11, 10, 6, 0, 0);
    const repo = new LocalLike();
    const s = await new PosStore(repo, 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'محمصة', vatNo: '310122393500003', vatRegistered: true }, { name: 'م', pin: '1234' });
    const p: Product = { id: 'p', name: 'لوز', category: 'مكسرات', unit: 'kg', price: 8500, cost: 5000, barcodes: [], plu: '101', vat: 'S', active: true, updatedAt: 0 };
    const q: Product = { id: 'q', name: 'زعفران', category: 'بهارات', unit: 'pc', price: 2500, cost: 1500, barcodes: ['6281000000017'], vat: 'S', active: true, updatedAt: 0 };
    await s.saveProduct(p, 10_000); await s.saveProduct(q, 30_000);
    await s.openShift(0);
    expect(s.stock('p')).toBe(10_000);
    const sales = [];
    for (let i = 0; i < 25; i++) {
      const c = newCart(); c.lines.push({ key: 'a', pid: 'p', qty: 250, disc: 0 }, { key: 'b', pid: 'q', qty: 1000, disc: 0 });
      const total = s.priceCart(c).t.total;
      sales.push(await s.completeSale(c, [{ method: 'cash', amount: total }], total));
      expect(s.stock('p')).toBe(brute(s.data, 'p')); expect(s.stock('q')).toBe(brute(s.data, 'q'));
    }
    await s.refund(sales[3], [{ idx: 0, qty: 250, restock: true }, { idx: 1, qty: 1000, restock: false }], 'cash', 'عميل');
    await s.receivePurchase({ supplier: 'مورد', lines: [{ pid: 'p', qty: 2000, unitCost: 5200 }], vatInput: 0, paidBy: 'cash' });
    expect(s.stock('p')).toBe(brute(s.data, 'p')); expect(s.stock('q')).toBe(brute(s.data, 'q'));
    // restore a backup in which an existing movement carries a different quantity
    const backup = JSON.parse(JSON.stringify({ app: 'souq-pos', data: s.data }));
    backup.data.movements[0].qty += 5000;
    await s.restoreAll(JSON.stringify(backup));
    expect(s.stock('p')).toBe(brute(s.data, 'p')); expect(s.stock('q')).toBe(brute(s.data, 'q'));
    // the scan log is saved without redrawing the till
    const v = s.getVersion(); const w = repo.writes;
    await s.recordScan('6281000000017', 'sale', 'q');
    expect(s.getVersion()).toBe(v); expect(repo.writes).toBe(w + 1); expect(s.data.scans.length).toBe(1);
  });

  it('a large restore is indexed, not searched record by record', async () => {
    let t = Date.UTC(2026, 11, 10, 6, 0, 0);
    const s = await new PosStore(new LocalLike(), 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'محمصة', vatNo: '310122393500003' }, { name: 'م', pin: '1234' });
    const scans = Array.from({ length: 60_000 }, (_, i) => ({ id: 'x' + i, ts: i, device: 'A', userId: 'u', flow: 'sale', code: '1' }));
    const t0 = performance.now();
    await s.restoreAll(JSON.stringify({ app: 'souq-pos', data: { scans } }));
    await s.restoreAll(JSON.stringify({ app: 'souq-pos', data: { scans } })); // same records again: replaced, not duplicated
    expect(s.data.scans.length).toBe(60_000);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe('categories', () => {
  it('supervisor adds a category; the same name again is not duplicated; a cashier cannot add', async () => {
    let t = Date.UTC(2026, 11, 11, 6, 0, 0);
    const s = await new PosStore(new LocalLike(), 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'محمصة', vatNo: '310122393500003' }, { name: 'م', pin: '1234' });
    const before = s.settings.categories.length;
    expect(await s.addCategory('  تمور  ')).toBe('تمور');
    expect(await s.addCategory('تمور')).toBe('تمور');
    expect(s.settings.categories.length).toBe(before + 1);
    await expect(s.addCategory(' ')).rejects.toThrow('اكتب اسم الفئة');
    const cashier = await s.saveUser({ id: 'c1', name: 'كاشير', role: 'cashier', active: true }, '5678');
    s.logout(); await s.login(cashier.id, '5678');
    await expect(s.addCategory('هدايا')).rejects.toThrow();
  });
});

describe('sale screen arrangement', () => {
  it('moves the arranged products into the places they held; others keep theirs; favourites saved', async () => {
    let t = Date.UTC(2026, 11, 11, 6, 0, 0);
    const s = await new PosStore(new LocalLike(), 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'محمصة', vatNo: '310122393500003' }, { name: 'م', pin: '1234' });
    const mk = (id: string, category: string): Product => ({ id, name: id, category, unit: 'pc', price: 1000, cost: 500, barcodes: [], vat: 'S', active: true, updatedAt: 0 });
    for (const [id, c] of [['a', 'x'], ['b', 'y'], ['c', 'x'], ['d', 'y'], ['e', 'x']]) await s.saveProduct(mk(id, c));
    const order = () => [...s.activeProducts].sort(byPos).map((p) => p.id).join('');
    expect(order()).toBe('abcde');
    // arrange only category x (a, c, e) as e, a, c and star c
    await s.arrangeProducts(['e', 'a', 'c'], { c: true });
    expect(order()).toBe('ebadc');
    expect(s.data.products.find((p) => p.id === 'c')!.fav).toBe(true);
    // nothing changed → nothing written
    expect(await s.arrangeProducts(['e', 'a', 'c'])).toBe(0);
  });
});
