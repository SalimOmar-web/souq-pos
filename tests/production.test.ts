import { describe, expect, it } from 'vitest';
import { emptyData, type Repo } from '../src/core/repo';
import { PosStore, newCart } from '../src/core/store';
import { capacity, costSheet, needs, onShelf, productionReport, runCosts } from '../src/core/production';
import { buildReport } from '../src/core/reports';
import { suggestFor } from '../src/core/recommend';
import type { Product, Recipe } from '../src/core/types';

class LocalLike implements Repo {
  kind = 'local' as const;
  async start() { return emptyData(); }
  async putMany() {}
  async remove() {}
  async wipe() {}
  status() { return { online: true, pending: 0, lastSync: null }; }
}

const P = (id: string, name: string, unit: 'kg' | 'pc', cost: number, extra: Partial<Product> = {}): Product =>
  ({ id, name, category: 'خامات', unit, price: 0, cost, barcodes: [], vat: 'S', active: true, updatedAt: 0, ...extra });

// Arabic coffee, 20 bags of 250 g a batch
const coffee = P('cof', 'بن محمص', 'kg', 6000, { kind: 'material' }); // 60 SAR/kg
const card = P('car', 'هيل', 'kg', 18000, { kind: 'material' }); // 180 SAR/kg
const saff = P('saf', 'زعفران', 'kg', 900000, { kind: 'material' }); // 9 SAR/g
const clove = P('clo', 'قرنفل', 'kg', 8000, { kind: 'material' });
const bag = P('bag', 'كيس مطبوع', 'pc', 55, { kind: 'packaging', barcodes: ['6280000000999'] });
const logo = P('logo', 'ملصق الشعار', 'pc', 20, { kind: 'packaging' });
const label = P('lbl', 'طباعة الملصق', 'pc', 15, { kind: 'packaging' });
const shaji = P('shaji', 'قهوة شاجي 250غ', 'pc', 0, { kind: undefined, category: 'قهوة', price: 4500, barcodes: ['6281111111111'] });
const recipe: Recipe = {
  id: 'r1', pid: 'shaji', out: 20_000, active: true, updatedAt: 0, shelfDays: 180,
  lines: [{ pid: 'cof', qty: 4600 }, { pid: 'car', qty: 400 }, { pid: 'saf', qty: 5 }, { pid: 'clo', qty: 50 },
    { pid: 'bag', qty: 1000, pack: true }, { pid: 'logo', qty: 1000, pack: true }, { pid: 'lbl', qty: 1000, pack: true }],
  costs: [{ name: 'أجور', amount: 3000, per: 'batch' }, { name: 'غاز', amount: 10, per: 'unit' }],
  steps: ['تحميص', 'طحن', 'خلط', 'تعبئة'],
};
const all = [coffee, card, saff, clove, bag, logo, label, shaji];
const byId = (id: string) => all.find((p) => p.id === id);

describe('recipe costing', () => {
  it('cost of one bag, split into ingredients, packaging and other costs', () => {
    const c = costSheet(recipe, byId);
    expect(c.units).toBe(20);
    expect(c.lines.find((l) => l.pid === 'cof')!.perUnit).toBe(230); // g per bag
    expect(c.lines.find((l) => l.pid === 'saf')!.perUnitCost).toBeCloseTo(225); // 0.25 g × 9 SAR
    expect(c.ingredients).toBeCloseTo(1380 + 360 + 225 + 20);
    expect(c.packaging).toBeCloseTo(90);
    expect(c.other).toBeCloseTo(150 + 10);
    expect(c.total).toBeCloseTo(2235); // 22.35 SAR a bag
  });
  it('materials for a run: the mix follows the plan, packaging follows what was filled', () => {
    const n = needs(recipe, 40_000, 41_000);
    const q = (pid: string) => n.find((x) => x.pid === pid)!.qty;
    expect([q('cof'), q('car'), q('saf'), q('clo')]).toEqual([9200, 800, 10, 100]);
    expect([q('bag'), q('logo'), q('lbl')]).toEqual([41_000, 41_000, 41_000]);
    expect(runCosts(recipe, 40_000, 41_000)).toEqual([{ name: 'أجور', amount: 6000 }, { name: 'غاز', amount: 410 }]);
  });
  it('how many bags the stock allows, and what runs out first', () => {
    const stock: Record<string, number> = { cof: 10_000, car: 1000, saf: 10, clo: 500, bag: 100_000, logo: 100_000, lbl: 100_000 };
    expect(capacity(recipe, (id) => stock[id] || 0, 'pc')).toEqual({ qty: 40_000, limit: 'saf' });
    stock.bag = 12_000;
    expect(capacity(recipe, (id) => stock[id] || 0, 'pc')).toEqual({ qty: 12_000, limit: 'bag' });
  });
  it('stock on the shelf is assumed to come from the newest runs', () => {
    const b = (id: string, ts: number, out: number) => ({ id, pid: 'shaji', status: 'done', ts, out } as any);
    const left = onShelf([b('a', 1, 20_000), b('b', 2, 20_000), b('c', 3, 10_000)], 'shaji', 25_000);
    expect([left.get('c'), left.get('b'), left.get('a')]).toEqual([10_000, 15_000, 0]);
  });
});

describe('production runs in the store', () => {
  const make = async () => {
    let t = Date.UTC(2026, 11, 14, 6, 0, 0);
    const s = await new PosStore(new LocalLike(), 'A', () => (t += 1000)).init();
    await s.setup({ storeName: 'محمصة', vatNo: '310122393500003', vatRegistered: true }, { name: 'سالم', pin: '1234' });
    for (const p of all) await s.saveProduct({ ...p }, { cof: 10_000, car: 2000, saf: 20, clo: 500, bag: 100_000, logo: 100_000, lbl: 100_000 }[p.id] || 0);
    return s;
  };

  it('raw materials and packaging never reach the till or the suggestions', async () => {
    const s = await make();
    expect(s.saleProducts.map((p) => p.id)).toEqual(['shaji']);
    expect(s.resolveCode('6280000000999')).toBeNull();
    expect(s.resolveCode('6281111111111')?.product.id).toBe('shaji');
    const sug = suggestFor(s.data, ['shaji'], () => 5000, Date.now());
    expect(sug.some((x) => x.p.kind)).toBe(false);
  });

  it('a recipe is checked before it is saved', async () => {
    const s = await make();
    await expect(s.saveRecipe({ ...recipe, lines: [{ pid: 'shaji', qty: 10 }] })).rejects.toThrow('مكوناً في وصفته');
    await expect(s.saveRecipe({ ...recipe, out: 20_500 })).rejects.toThrow('رقماً صحيحاً');
    await expect(s.saveRecipe({ ...recipe, lines: recipe.lines.filter((l) => l.pack) })).rejects.toThrow('مكوناً واحداً');
    await s.saveRecipe(recipe);
    await expect(s.saveRecipe({ ...recipe, id: 'r2' })).rejects.toThrow('يوجد وصفة');
  });

  it('start → stages → finish: materials leave stock, bags arrive at what the run cost', async () => {
    const s = await make();
    await s.saveRecipe(recipe);
    const b = await s.startBatch('r1', 40_000);
    expect(b.no).toBe('L261214-1');
    expect(s.stock('cof')).toBe(10_000); // nothing moves until it is finished
    await s.batchStep(b.id, 0);
    expect(s.data.batches[0].steps[0].at).toBeGreaterThan(0);
    const use = needs(recipe, 40_000, 41_000);
    const done = await s.finishBatch({ id: b.id }, { out: 41_000, use, costs: runCosts(recipe, 40_000, 41_000), expiry: '2027-06-12' });
    expect(done.status).toBe('done');
    expect(s.stock('cof')).toBe(800);
    expect(s.stock('saf')).toBe(10);
    expect(s.stock('bag')).toBe(59_000);
    expect(s.stock('shaji')).toBe(41_000);
    // 9.2 kg × 60 + 0.8 × 180 + 10 g × 900 + 0.1 × 80 + 41 bags × 0.90 + 60 + 4.10
    const expected = 55200 + 14400 + 9000 + 800 + 41 * 90 + 6000 + 410;
    expect(done.cost).toBe(expected);
    expect(done.unitCost).toBe(Math.round((expected * 1000) / 41_000));
    expect(s.product('shaji')!.cost).toBe(done.unitCost); // nothing on hand before, so the average is this run
    expect(done.steps.every((x) => x.at)).toBe(true);
    // a second run the same day gets the next lot number
    const b2 = await s.startBatch('r1', 20_000);
    expect(b2.no).toBe('L261214-2');
    await s.voidBatch(b2.id, 'خطأ');
    expect(s.data.batches.find((x) => x.id === b2.id)!.status).toBe('void');

    // the books: material value out of stock, finished value in, labour carried into stock
    const r = buildReport(s.data, '2026-12-14', '2026-12-14', () => '');
    const dr = r.journal.reduce((a, j) => a + j.debit, 0), cr = r.journal.reduce((a, j) => a + j.credit, 0);
    expect(dr).toBe(cr);
    const prod = r.journal.find((j) => j.account.startsWith('5300'))!;
    expect(prod.credit - prod.debit).toBeGreaterThan(6000); // labour 60 + gas 4.10, ± rounding
    expect(prod.credit - prod.debit).toBeLessThan(6420);

    // report
    const rep = productionReport(s.data, '2026-12-01', '2026-12-31');
    expect(rep.batches).toBe(1);
    expect(rep.units[0]).toMatchObject({ pid: 'shaji', runs: 1, out: 41_000, plan: 40_000, cost: expected });
    expect(rep.ingredients + rep.packaging + rep.other).toBe(expected);
    expect(rep.materials[0].pid).toBe('cof');
  });

  it('a finished run can be reversed by the owner until part of it is sold', async () => {
    const s = await make();
    await s.saveRecipe(recipe);
    const plan = 20_000;
    const b = await s.finishBatch({ recipeId: 'r1', plan }, { out: plan, use: needs(recipe, plan), costs: runCosts(recipe, plan) });
    expect(s.stock('shaji')).toBe(20_000);
    await s.voidBatch(b.id, 'وزن خاطئ');
    expect(s.stock('shaji')).toBe(0);
    expect(s.stock('cof')).toBe(10_000);
    expect(s.stock('bag')).toBe(100_000);
    expect(s.product('cof')!.cost).toBe(6000);

    const b2 = await s.finishBatch({ recipeId: 'r1', plan }, { out: plan, use: needs(recipe, plan), costs: [] });
    await s.openShift(0);
    const c = newCart(); c.lines.push({ key: 'x', pid: 'shaji', qty: 1000, disc: 0 });
    const total = s.priceCart(c).t.total;
    const sale = await s.completeSale(c, [{ method: 'cash', amount: total }], total);
    expect(sale.lines[0].cost).toBe(b2.unitCost); // the bag sold carries the production cost
    await expect(s.voidBatch(b2.id, 'x')).rejects.toThrow('بيع جزء');
  });

  it('extra costs on a supplier invoice go into the unit cost', async () => {
    const s = await make();
    // 1,000 printed bags at 0.50 + 1,000 stickers at 0.20, plus 70 SAR printing plates
    await s.receivePurchase({ supplier: 'مطبعة', lines: [{ pid: 'bag', qty: 1_000_000, unitCost: 50 }, { pid: 'logo', qty: 1_000_000, unitCost: 20 }], vatInput: 0, paidBy: 'bank', extra: 7000 });
    const pur = s.data.purchases[0];
    expect(pur.total).toBe(50_000 + 20_000 + 7000);
    const mv = s.data.movements.filter((m) => m.ref === pur.no);
    expect(mv.find((m) => m.pid === 'bag')!.unitCost).toBe(55); // 50 + 5 share
    expect(mv.find((m) => m.pid === 'logo')!.unitCost).toBe(22);
  });
});
