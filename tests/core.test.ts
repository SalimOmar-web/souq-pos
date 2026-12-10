import { describe, expect, it } from 'vitest';
import { allocate, computeTotals, vatFromGross, lineAmount } from '../src/core/money';
import { decodeTlv, phase1Qr, validVatNo } from '../src/core/zatca';
import { MemoryRepo } from '../src/core/repo';
import { PosStore, newCart } from '../src/core/store';
import { buildReport, buildSegments } from '../src/core/reports';
import type { Product } from '../src/core/types';

describe('money', () => {
  it('extracts 15% VAT from inclusive prices', () => {
    expect(vatFromGross(11500, 1500)).toBe(1500);
    expect(vatFromGross(1150, 1500)).toBe(150);
    expect(vatFromGross(100, 1500)).toBe(13); // 1.00 incl -> 0.13 VAT
  });
  it('prices by weight', () => {
    expect(lineAmount(8000, 250)).toBe(2000); // 80 SAR/kg * 250 g
    expect(lineAmount(6750, 333)).toBe(2248); // 22.4775 -> 22.48
  });
  it('allocates exactly', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
  });
  it('allocates order discount across tax categories; line VAT sums to document VAT', () => {
    const t = computeTotals([
      { price: 2300, qty: 1000, disc: 0, vat: 'S' },
      { price: 1000, qty: 2000, disc: 0, vat: 'Z' },
      { price: 777, qty: 3000, disc: 100, vat: 'S' },
    ], 500, 1500, true);
    expect(t.subtotal).toBe(2300 + 2000 + 2231);
    expect(t.total).toBe(t.subtotal - 500);
    expect(t.lines.reduce((a, l) => a + l.vatAmt, 0)).toBe(t.vat);
    expect(t.byCat.Z.vat).toBe(0);
    expect(t.vat).toBe(vatFromGross(t.byCat.S.gross, 1500));
  });
  it('charges no VAT when not registered', () => {
    const t = computeTotals([{ price: 1150, qty: 1000, disc: 0, vat: 'S' }], 0, 1500, false);
    expect(t.vat).toBe(0); expect(t.total).toBe(1150);
  });
});

describe('zatca phase 1', () => {
  it('builds a decodable TLV QR', () => {
    const q = phase1Qr({ seller: 'محمصة الروضة', vatNo: '310122393500003', isoTime: '2026-11-30T08:00:00Z', total: 11500, vat: 1500 });
    const d = decodeTlv(q);
    expect(d[1]).toBe('محمصة الروضة'); expect(d[2]).toBe('310122393500003'); expect(d[4]).toBe('115.00'); expect(d[5]).toBe('15.00');
  });
  it('validates VAT numbers', () => {
    expect(validVatNo('310122393500003')).toBe(true);
    expect(validVatNo('210122393500003')).toBe(false);
  });
});

describe('acceptance: one shift from sale to accounting (PDF section 7)', () => {
  it('matches every expected figure', async () => {
    let t = Date.UTC(2026, 10, 30, 6, 0, 0);
    const s = await new PosStore(new MemoryRepo(), 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'متجر الاختبار', vatNo: '310122393500003', vatRegistered: true }, { name: 'المالك', pin: '1234' });
    const p: Product = { id: 'p1', name: 'علبة لوز', category: 'مكسرات', unit: 'pc', price: 1150, cost: 600, barcodes: ['0012345'], vat: 'S', active: true, updatedAt: 0 };
    await s.saveProduct(p, 20000);
    expect(s.resolveCode('0012345')?.product.id).toBe('p1'); // leading zeros preserved
    await s.openShift(20000);
    const cart = newCart(); cart.lines.push({ key: 'k', pid: 'p1', qty: 10000, disc: 0 });
    const sale = await s.completeSale(cart, [{ method: 'cash', amount: 4000 }, { method: 'mada', amount: 7500, approval: '123456' }], 5000);
    expect(sale.total).toBe(11500); expect(sale.vat).toBe(1500); expect(sale.change).toBe(1000);
    await s.refund(sale, [{ idx: 0, qty: 1000, restock: true }], 'cash', 'تغيير رأي العميل');
    expect(s.stock('p1')).toBe(11000);
    const sum = s.shiftSummary(s.currentShift()!);
    expect(sum.expected).toBe(22850);
    const closed = await s.closeShift(22800, 'عجز نصف ريال');
    expect(closed.variance).toBe(-50);
    const day = closed.bizDate;
    const r = buildReport(s.data, day, day, () => 'مكسرات');
    expect(r.netSales).toBe(9000); expect(r.vat).toBe(1350); expect(r.cogs).toBe(5400); expect(r.grossProfit).toBe(3600);
    const dr = r.journal.reduce((a, j) => a + j.debit, 0), cr = r.journal.reduce((a, j) => a + j.credit, 0);
    expect(dr).toBe(cr);
    await expect(s.refund(sale, [{ idx: 0, qty: 10000, restock: true }], 'cash', 'x')).rejects.toThrow(); // over-refund blocked
  });

  it('weighted sale, scale barcode, purchase at weighted average cost', async () => {
    let t = Date.UTC(2026, 10, 30, 6, 0, 0);
    const s = await new PosStore(new MemoryRepo(), 'B', () => (t += 1000)).init();
    await s.setup({ storeName: 'محمصة', vatNo: '310122393500003' }, { name: 'م', pin: '1111' });
    await s.saveProduct({ id: 'k', name: 'كاجو', category: 'مكسرات', unit: 'kg', price: 9000, cost: 5000, barcodes: [], plu: '00012', vat: 'S', active: true, updatedAt: 0 }, 2000);
    const hit = s.resolveCode('2000120025008');
    expect(hit?.product.id).toBe('k'); expect(hit?.qty).toBe(250);
    await s.receivePurchase({ supplier: 'مورد', lines: [{ pid: 'k', qty: 2000, unitCost: 6000 }], vatInput: 0, paidBy: 'bank' });
    expect(s.product('k')!.cost).toBe(5500);
    await s.openShift(0);
    const c = newCart(); c.lines.push({ key: 'a', pid: 'k', qty: 250, disc: 0 });
    const sale = await s.completeSale(c, [{ method: 'cash', amount: 2250 }], 2250);
    expect(sale.lines[0].cost).toBe(1375); expect(s.stock('k')).toBe(3750);
  });
});

describe('sell by amount', () => {
  it('charges exactly the requested amount for a weighed item', async () => {
    const s = await new PosStore(new MemoryRepo(), 'C').init();
    await s.setup({ storeName: 'م', vatNo: '310122393500003' }, { name: 'م', pin: '1111' });
    await s.saveProduct({ id: 'h', name: 'هيل', category: 'بهارات', unit: 'kg', price: 21000, cost: 14000, barcodes: [], vat: 'S', active: true, updatedAt: 0 }, 1000);
    await s.openShift(0);
    const c = newCart(); c.lines.push({ key: 'a', pid: 'h', qty: 95, disc: 0, amount: 2000 });
    const sale = await s.completeSale(c, [{ method: 'cash', amount: 2000 }], 2000);
    expect(sale.total).toBe(2000); expect(sale.lines[0].qty).toBe(95); expect(sale.vat).toBe(261);
  });
});

describe('customer segments', () => {
  it('stores the cashier tag on the sale and reports who buys what', async () => {
    let t = Date.UTC(2026, 10, 30, 6, 0, 0);
    const s = await new PosStore(new MemoryRepo(), 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'متجر الاختبار', vatNo: '310122393500003', vatRegistered: true }, { name: 'المالك', pin: '1234' });
    await s.saveProduct({ id: 'p1', name: 'لوز', category: 'مكسرات', unit: 'pc', price: 1150, cost: 600, barcodes: ['1'], vat: 'S', active: true, updatedAt: 0 }, 20000);
    await s.openShift(20000);
    const sell = (profile?: { seg?: 'sm' | 'sf' | 'nm' | 'nf'; age?: 'y' | 'a' | 's' }) => {
      const c = newCart(); c.lines.push({ key: 'k' + Math.random(), pid: 'p1', qty: 1000, disc: 0 });
      return s.completeSale(c, [{ method: 'cash', amount: 1150 }], 1150, undefined, profile);
    };
    const a = await sell({ seg: 'sf', age: 'a' }); await sell({ seg: 'sf' }); await sell({ seg: 'nm' }); await sell({}); await sell();
    expect(a.seg).toBe('sf'); expect(a.age).toBe('a');
    const day = a.bizDate; const r = buildSegments(s.data, day, day);
    expect(r.total).toBe(5); expect(r.tagged).toBe(3); expect(r.rate).toBeCloseTo(0.6);
    expect(r.rows.find((x) => x.key === 'sf')!.invoices).toBe(2);
    expect(r.rows.find((x) => x.key === 'none')!.invoices).toBe(2);
    expect(r.matrix[0].cells.sf).toBe(2000); expect(r.matrix[0].cells.nm).toBe(1000);
  });
});
