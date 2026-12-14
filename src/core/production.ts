// Production: recipes (bill of materials), what a run needs, what each unit costs, and the production report.
// Quantities are milli-units (1 bag = 1000, 1 kg = 1000 g), money is halalas, costs exclude VAT.
import { roundHalfUp } from './money';
import type { Batch, DataSet, Product, Recipe, Unit } from './types';
import { riyadhDate } from './util';

export interface CostLine {
  pid: string; name: string; unit: Unit; kind?: Product['kind']; pack: boolean;
  /** milli-units for one unit made (one bag, or one kg), not rounded */
  perUnit: number;
  unitCost: number; // halalas per whole unit of the material (per kg / per piece), its average cost now
  perUnitCost: number; // halalas for one unit made, not rounded
  missing?: boolean;
}
export interface CostSheet {
  units: number; // whole units one batch makes
  lines: CostLine[];
  extras: { name: string; amount: number; per: 'batch' | 'unit'; perUnitCost: number }[];
  ingredients: number; packaging: number; other: number; total: number; // per unit made, halalas, not rounded
}

/** Standard cost of one unit made, from the recipe and today's average material costs. */
export function costSheet(r: Recipe, product: (id: string) => Product | undefined): CostSheet {
  const units = r.out / 1000;
  const lines: CostLine[] = r.lines.map((l) => {
    const p = product(l.pid);
    const perUnit = l.pack ? l.qty : units > 0 ? l.qty / units : 0;
    const unitCost = p?.cost ?? 0;
    return { pid: l.pid, name: p?.name ?? '؟', unit: p?.unit ?? 'kg', kind: p?.kind, pack: !!l.pack, perUnit, unitCost, perUnitCost: (unitCost * perUnit) / 1000, missing: !p };
  });
  const extras = r.costs.map((c) => ({ ...c, perUnitCost: c.per === 'unit' ? c.amount : units > 0 ? c.amount / units : 0 }));
  const ingredients = lines.filter((l) => !l.pack).reduce((a, l) => a + l.perUnitCost, 0);
  const packaging = lines.filter((l) => l.pack).reduce((a, l) => a + l.perUnitCost, 0);
  const other = extras.reduce((a, c) => a + c.perUnitCost, 0);
  return { units, lines, extras, ingredients, packaging, other, total: ingredients + packaging + other };
}

/**
 * Materials for a run. Ingredients follow the planned quantity (the mix is made for the plan);
 * packaging follows what was actually made (one bag per bag filled).
 */
export function needs(r: Recipe, plan: number, made = plan): { pid: string; qty: number; pack: boolean }[] {
  const out = new Map<string, { pid: string; qty: number; pack: boolean }>();
  for (const l of r.lines) {
    const q = l.pack ? (l.qty * made) / 1000 : r.out > 0 ? (l.qty * plan) / r.out : 0;
    const k = l.pid + (l.pack ? '|p' : '');
    const e = out.get(k) || { pid: l.pid, qty: 0, pack: !!l.pack };
    e.qty += q; out.set(k, e);
  }
  return [...out.values()].map((e) => ({ ...e, qty: roundHalfUp(e.qty) }));
}

/** Extra costs (labour, gas, …) for a run: per-batch costs follow the plan, per-unit costs what was made. */
export function runCosts(r: Recipe, plan: number, made = plan) {
  return r.costs.map((c) => ({ name: c.name, amount: roundHalfUp(c.per === 'unit' ? (c.amount * made) / 1000 : r.out > 0 ? (c.amount * plan) / r.out : 0) }));
}

/** How much can be made from stock on hand now (milli-units of the product), and which material runs out first. */
export function capacity(r: Recipe, stockOf: (pid: string) => number, unit: Unit): { qty: number; limit?: string } {
  const per = new Map<string, number>(); // material milli-units per 1 milli-unit made
  for (const l of r.lines) {
    const k = l.pack ? l.qty / 1000 : r.out > 0 ? l.qty / r.out : 0;
    per.set(l.pid, (per.get(l.pid) || 0) + k);
  }
  let best = Infinity; let limit: string | undefined;
  for (const [pid, k] of per) {
    if (!(k > 0)) continue;
    const can = Math.max(0, stockOf(pid)) / k;
    if (can < best) { best = can; limit = pid; }
  }
  if (!isFinite(best)) return { qty: 0 };
  const qty = unit === 'pc' ? Math.floor(best / 1000 + 1e-9) * 1000 : Math.floor(best + 1e-9);
  return { qty, limit };
}

/** Lot number for a run started at `ts`: L + yymmdd (Riyadh) + '-' + run of the day. */
export function lotNo(existing: string[], ts: number) {
  const d = riyadhDate(ts).replace(/-/g, '').slice(2);
  const pre = `L${d}-`;
  let max = 0;
  for (const n of existing) if (n.startsWith(pre)) max = Math.max(max, Number(n.slice(pre.length)) || 0);
  return pre + (max + 1);
}

/**
 * Which runs the stock on the shelf most likely came from, assuming the oldest is sold first:
 * the newest runs hold what is left. Returns milli-units left per batch id.
 */
export function onShelf(batches: Batch[], pid: string, stock: number) {
  const left = new Map<string, number>();
  let rest = Math.max(0, stock);
  for (const b of batches.filter((x) => x.pid === pid && x.status === 'done').sort((a, b) => b.ts - a.ts)) {
    const take = Math.min(b.out, rest); left.set(b.id, take); rest -= take;
  }
  return left;
}

/** Days from `today` to the expiry date (negative = expired). */
export const daysLeft = (expiry: string, today: string) =>
  Math.round((Date.parse(expiry + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400_000);

export interface ProductionReport {
  batches: number; units: { pid: string; name: string; unit: Unit; runs: number; out: number; plan: number; cost: number; min: number; max: number; sold: number; soldNet: number; soldCost: number }[];
  materials: { pid: string; name: string; unit: Unit; pack: boolean; qty: number; cost: number }[];
  ingredients: number; packaging: number; other: number; cost: number; out: number; plan: number;
  trend: { no: string; name: string; unitCost: number; bizDate: string }[];
}

export function productionReport(d: DataSet, from: string, to: string): ProductionReport {
  const done = d.batches.filter((b) => b.status === 'done' && b.bizDate >= from && b.bizDate <= to).sort((a, b) => a.ts - b.ts);
  const units = new Map<string, ProductionReport['units'][number]>();
  const mats = new Map<string, ProductionReport['materials'][number]>();
  let ingredients = 0, packaging = 0, other = 0;
  for (const b of done) {
    const e = units.get(b.pid) || { pid: b.pid, name: b.name, unit: b.unit, runs: 0, out: 0, plan: 0, cost: 0, min: Infinity, max: 0, sold: 0, soldNet: 0, soldCost: 0 };
    e.runs++; e.out += b.out; e.plan += b.plan; e.cost += b.cost; e.min = Math.min(e.min, b.unitCost); e.max = Math.max(e.max, b.unitCost);
    units.set(b.pid, e);
    for (const u of b.use) {
      const k = u.pid + (u.pack ? '|p' : '');
      const m = mats.get(k) || { pid: u.pid, name: u.name, unit: u.unit, pack: !!u.pack, qty: 0, cost: 0 };
      m.qty += u.qty; m.cost += u.cost; mats.set(k, m);
      if (u.pack) packaging += u.cost; else ingredients += u.cost;
    }
    other += b.costs.reduce((a, c) => a + c.amount, 0);
  }
  // what was sold of the products made, in the same period
  const made = new Set(d.batches.filter((b) => b.status === 'done').map((b) => b.pid));
  const soldOf = (pid: string) => {
    let e = units.get(pid);
    if (!e) {
      const b = d.batches.find((x) => x.pid === pid); if (!b) return undefined;
      e = { pid, name: b.name, unit: b.unit, runs: 0, out: 0, plan: 0, cost: 0, min: Infinity, max: 0, sold: 0, soldNet: 0, soldCost: 0 }; units.set(pid, e);
    }
    return e;
  };
  for (const s of d.sales) if (s.bizDate >= from && s.bizDate <= to) for (const l of s.lines) if (made.has(l.pid)) { const e = soldOf(l.pid)!; e.sold += l.qty; e.soldNet += l.gross - l.vatAmt; e.soldCost += l.cost; }
  for (const r of d.refunds) if (r.bizDate >= from && r.bizDate <= to) for (const l of r.lines) if (made.has(l.pid)) { const e = soldOf(l.pid)!; e.sold -= l.qty; e.soldNet -= l.gross - l.vatAmt; if (l.restock) e.soldCost -= l.cost; }
  const list = [...units.values()].map((e) => ({ ...e, min: isFinite(e.min) ? e.min : 0 })).sort((a, b) => b.cost - a.cost || b.soldNet - a.soldNet);
  return {
    batches: done.length, units: list,
    materials: [...mats.values()].sort((a, b) => b.cost - a.cost),
    ingredients, packaging, other, cost: ingredients + packaging + other,
    out: done.reduce((a, b) => a + b.out, 0), plan: done.reduce((a, b) => a + b.plan, 0),
    trend: done.slice(-12).map((b) => ({ no: b.no, name: b.name, unitCost: b.unitCost, bizDate: b.bizDate })),
  };
}
