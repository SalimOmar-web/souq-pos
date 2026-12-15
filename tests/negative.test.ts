import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../src/core/repo';
import { PosStore, newCart } from '../src/core/store';
import type { Product } from '../src/core/types';

describe('selling when the recorded stock is 0', () => {
  it('the sale goes through, and the next delivery covers what was sold', async () => {
    const s = await new PosStore(new MemoryRepo(), 'A').init();
    await s.setup({ storeName: 'محل', vatNo: '310122393500003', vatRegistered: true }, { name: 'سالم', pin: '1234' });
    const bag: Product = { id: 'b', name: 'قهوة شاجي', category: 'قهوة', unit: 'pc', price: 4500, cost: 2000, barcodes: [], vat: 'S', active: true, updatedAt: 0 };
    const nuts: Product = { ...bag, id: 'n', name: 'لوز', unit: 'kg', price: 9000 };
    await s.saveProduct(bag, 0); await s.saveProduct(nuts, 0);
    await s.openShift(0);
    const c = newCart();
    c.lines.push({ key: '1', pid: 'b', qty: 3000, disc: 0 }, { key: '2', pid: 'n', qty: 750, disc: 0 });
    const total = s.priceCart(c).t.total;
    await s.completeSale(c, [{ method: 'cash', amount: total }], total);
    expect(s.stock('b')).toBe(-3000); // 3 bags sold with none recorded
    expect(s.stock('n')).toBe(-750);
    await s.receivePurchase({ supplier: 'مورد', lines: [{ pid: 'b', qty: 10_000, unitCost: 2200 }, { pid: 'n', qty: 5000, unitCost: 6000 }], vatInput: 0, paidBy: 'cash' });
    expect(s.stock('b')).toBe(7000); // 10 received − 3 already sold
    expect(s.stock('n')).toBe(4250); // 5 kg − 750 g
    expect(s.product('b')!.cost).toBe(2200); // nothing was on hand, so the new cost is the delivery's
  });
});
