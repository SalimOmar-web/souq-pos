import type { DataSet, Product } from './types';
import { normAr } from './util';

/**
 * "Customers who bought this also bought" for the till, worked out on the device.
 *  1. From the shop's own sales: products often in the same invoice as what is in the cart
 *     (share of invoices with the cart item that also had the product, and how much more
 *     often than usual).
 *  2. While history is thin: sensible pairings for a coffee / dates / nuts / spices shop.
 *  3. Then the month's best sellers.
 * Never suggests what is already in the cart, archived products, or items out of stock.
 */
export interface Suggestion { p: Product; why: string; kind: 'pair' | 'rule' | 'top' }

const DAY = 86_400_000;
const has = (p: Product, re: RegExp) => re.test(normAr(`${p.name} ${p.category}`));
// pairings for the first weeks, before the shop's own sales can tell
const RULES: { when: RegExp; then: RegExp; why: string }[] = [
  { when: /قهوه|(^|\s)بن(\s|$)|اسبريسو/, then: /هيل|زعفران|قرنفل|تمر|معمول/, why: 'يُقدَّم مع القهوة' },
  { when: /تمر|معمول/, then: /قهوه عربيه|قهوه سعوديه|هيل/, why: 'يُقدَّم مع التمر' },
  { when: /هيل|زعفران|قرنفل/, then: /قهوه عربيه|قهوه سعوديه|تمر/, why: 'يكمل القهوة العربية' },
  { when: /مكسرات|لوز|كاجو|فستق|بندق|جوز|فول سوداني|لب|بذر/, then: /مكسرات|لوز|كاجو|فستق|بندق|زبيب|حلاوه/, why: 'يُطلب مع المكسرات' },
  { when: /بهارات|كمون|كركم|فلفل|قرفه|لومي|كبسه/, then: /بهارات|لومي|هيل|قرفه|ورق غار|كمون|زعفران/, why: 'يكمل البهارات' },
  { when: /حلويات|حلاوه|شوكولا|كعك|بسكويت/, then: /قهوه عربيه|قهوه|شاي|تمر/, why: 'يُقدَّم مع الحلويات' },
];

export function suggestFor(d: DataSet, cartPids: string[], stockOf: (pid: string) => number, now: number, max = 3): Suggestion[] {
  const cart = new Set(cartPids);
  if (!cart.size) return [];
  const byId = new Map(d.products.map((p) => [p.id, p]));
  const ok = (p?: Product): p is Product => !!p && p.active && !p.kind && !cart.has(p.id) && stockOf(p.id) > 0;
  const out: Suggestion[] = []; const taken = new Set<string>();
  const push = (p: Product, why: string, kind: Suggestion['kind']) => { if (out.length < max && !taken.has(p.id)) { taken.add(p.id); out.push({ p, why, kind }); } };

  // ---- 1. bought together, over the last 120 days (at most the latest 6,000 invoices)
  const since = now - 120 * DAY; const monthAgo = now - 30 * DAY;
  const freq = new Map<string, number>(); const month = new Map<string, number>();
  const co = new Map<string, Map<string, number>>(); // cart item → other product → invoices with both
  let n = 0;
  for (let i = d.sales.length - 1; i >= 0 && n < 6000; i--) {
    const s = d.sales[i]; if (s.ts < since) continue;
    n++;
    const pids = new Set(s.lines.map((l) => l.pid));
    for (const pid of pids) { freq.set(pid, (freq.get(pid) || 0) + 1); if (s.ts >= monthAgo) month.set(pid, (month.get(pid) || 0) + 1); }
    for (const c of pids) {
      if (!cart.has(c)) continue;
      let m = co.get(c); if (!m) co.set(c, (m = new Map()));
      for (const b of pids) if (!cart.has(b)) m.set(b, (m.get(b) || 0) + 1);
    }
  }
  const best = new Map<string, { score: number; why: string }>();
  for (const [c, m] of co) {
    const fc = freq.get(c) || 0; if (fc < 3) continue;
    for (const [b, both] of m) {
      if (both < 2) continue;
      const conf = both / fc; const lift = conf / ((freq.get(b) || 1) / n);
      if (conf < 0.15 || lift < 1.2) continue;
      const score = conf * Math.min(lift, 4);
      if (score > (best.get(b)?.score ?? 0)) best.set(b, { score, why: `${Math.round(conf * 100)}% ممن اشتروا «${byId.get(c)?.name ?? ''}» اشتروه أيضاً` });
    }
  }
  [...best.entries()].sort((a, b) => b[1].score - a[1].score).forEach(([pid, x]) => { const p = byId.get(pid); if (ok(p)) push(p, x.why, 'pair'); });

  // ---- 2. shop pairings (coffee → cardamom, dates → Arabic coffee, …), best sellers first
  if (out.length < max) {
    const inCart = cartPids.map((id) => byId.get(id)).filter(Boolean) as Product[];
    const pool = d.products.filter(ok).sort((a, b) => (month.get(b.id) || 0) - (month.get(a.id) || 0));
    for (const r of RULES) {
      if (!inCart.some((p) => has(p, r.when))) continue;
      for (const p of pool) if (has(p, r.then)) { push(p, r.why, 'rule'); break; } // one per pairing keeps the list varied
    }
  }
  // ---- 3. best sellers this month
  if (out.length < max) {
    [...month.entries()].sort((a, b) => b[1] - a[1]).forEach(([pid]) => { const p = byId.get(pid); if (ok(p)) push(p, 'من الأكثر مبيعاً هذا الشهر', 'top'); });
  }
  return out;
}
