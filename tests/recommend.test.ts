import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/core/repo';
import { suggestFor } from '../src/core/recommend';
import type { DataSet, Product, Sale } from '../src/core/types';

const P = (id: string, name: string, category: string, extra: Partial<Product> = {}): Product =>
  ({ id, name, category, unit: 'pc', price: 1000, cost: 500, barcodes: [], vat: 'S', active: true, updatedAt: 0, ...extra });
const NOW = Date.UTC(2026, 11, 12, 12);
let k = 0;
const sale = (pids: string[], daysAgo = 1): Sale => ({ id: 's' + ++k, ts: NOW - daysAgo * 86_400_000, lines: pids.map((pid) => ({ pid, qty: 1000, gross: 1000 })) } as unknown as Sale);
const data = (products: Product[], sales: Sale[]): DataSet => ({ ...emptyData(), products, sales });
const always = () => 10;

describe('suggestions before payment', () => {
  const prods = [P('coffee', 'قهوة عربية شقراء', 'قهوة'), P('card', 'هيل حب', 'بهارات'), P('saff', 'زعفران 1 غ', 'بهارات'), P('dates', 'تمر سكري', 'تمور'),
    P('alm', 'لوز محمص', 'مكسرات'), P('cash', 'كاجو محمص', 'مكسرات'), P('cum', 'كمون مطحون', 'بهارات'), P('tis', 'منديل', 'أخرى')];

  it('learns from the shop\'s invoices: products often bought with what is in the cart come first', () => {
    const sales = [
      ...Array.from({ length: 6 }, () => sale(['coffee', 'dates'])), ...Array.from({ length: 2 }, () => sale(['coffee'])),
      ...Array.from({ length: 10 }, () => sale(['alm'])), ...Array.from({ length: 4 }, () => sale(['tis'])),
    ];
    const r = suggestFor(data(prods, sales), ['coffee'], always, NOW);
    expect(r[0].p.id).toBe('dates'); expect(r[0].kind).toBe('pair');
    expect(r[0].why).toBe('75% ممن اشتروا «قهوة عربية شقراء» اشتروه أيضاً');
    expect(r.length).toBeLessThanOrEqual(3);
    expect(r.map((x) => x.p.id)).not.toContain('coffee');
  });

  it('a new shop with no history still gets sensible pairings', () => {
    const r = suggestFor(data(prods, []), ['coffee'], always, NOW);
    expect(r.map((x) => x.why)).toContain('يُقدَّم مع القهوة');
    expect(['card', 'saff', 'dates']).toContain(r[0].p.id);
    expect(suggestFor(data(prods, []), ['dates'], always, NOW)[0].p.id).toBe('coffee');
  });

  it('never suggests what is in the cart, archived or out of stock', () => {
    const list = [...prods.slice(0, 1), P('card', 'هيل حب', 'بهارات', { active: false }), P('saff', 'زعفران 1 غ', 'بهارات'), P('dates', 'تمر سكري', 'تمور')];
    const r = suggestFor(data(list, []), ['coffee', 'dates'], (id) => (id === 'saff' ? 0 : 5), NOW);
    expect(r.map((x) => x.p.id)).toEqual([]);
    expect(suggestFor(data(prods, []), [], always, NOW)).toEqual([]);
  });

  it('falls back to the month\'s best sellers', () => {
    const sales = [...Array.from({ length: 5 }, () => sale(['tis'])), sale(['alm'], 40)];
    const r = suggestFor(data(prods, sales), ['cum'], always, NOW);
    expect(r.some((x) => x.p.id === 'tis' && x.why === 'من الأكثر مبيعاً هذا الشهر')).toBe(true);
  });
});
