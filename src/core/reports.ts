import { lineAmount, roundHalfUp } from './money';
import type { AgeBand, DataSet, PayMethod, Seg } from './types';
import { riyadhHour } from './util';

export interface Report {
  from: string; to: string;
  invoices: number; refundsCount: number;
  grossSales: number; // invoices incl. VAT, after discounts
  refundsGross: number;
  grossReceipts: number; // grossSales - refundsGross
  netSales: number; // excl. VAT, after discounts and returns
  vat: number; // output VAT after returns
  discounts: number;
  cogs: number; grossProfit: number; margin: number; avgBasket: number;
  waste: number; // cost of waste movements
  byMethod: Record<string, number>;
  byHour: number[]; // gross receipts per hour
  byProduct: { pid: string; name: string; qty: number; unit: string; net: number; cogs: number; gp: number }[];
  byCategory: { cat: string; net: number; gp: number }[];
  byUser: { name: string; invoices: number; gross: number }[];
  journal: { account: string; debit: number; credit: number }[];
  shiftVariance: number;
}

export const ACCOUNTS = {
  cash: '1010 الصندوق (نقدية)', card: '1020 مدفوعات الشبكة تحت التسوية', bank: '1030 البنك', inv: '1200 المخزون',
  vatIn: '1300 ضريبة المدخلات', payable: '2010 الموردون', vatOut: '2200 ضريبة المخرجات', owner: '3010 جاري المالك',
  sales: '4010 المبيعات', returns: '4020 مردودات المبيعات', cogs: '5010 تكلفة البضاعة المباعة',
  waste: '5020 التالف وفروقات الجرد', expense: '5100 مصروفات نقدية', overShort: '5200 عجز وزيادة الصندوق',
  /** materials used by production (debit) against the value of what was made (credit): the balance is labour and other costs carried into stock */
  production: '5300 تكاليف الإنتاج المحمّلة على المخزون',
};

export function buildReport(d: DataSet, from: string, to: string, productCat: (pid: string) => string): Report {
  const inR = (x: { bizDate: string }) => x.bizDate >= from && x.bizDate <= to;
  const sales = d.sales.filter(inR);
  const refunds = d.refunds.filter(inR);
  const J = new Map<string, { debit: number; credit: number }>();
  const post = (acc: string, dr: number, cr: number) => {
    const e = J.get(acc) || { debit: 0, credit: 0 };
    e.debit += dr; e.credit += cr; J.set(acc, e);
  };

  const byMethod: Record<string, number> = {};
  const byHour = new Array(24).fill(0);
  const prod = new Map<string, Report['byProduct'][number]>();
  const users = new Map<string, Report['byUser'][number]>();
  let discounts = 0, cogs = 0;
  const P = (pid: string, name: string, unit: string) => {
    let e = prod.get(pid);
    if (!e) { e = { pid, name, qty: 0, unit, net: 0, cogs: 0, gp: 0 }; prod.set(pid, e); }
    return e;
  };

  for (const s of sales) {
    for (const p of s.payments) byMethod[p.method] = (byMethod[p.method] || 0) + p.amount;
    byHour[riyadhHour(s.ts)] += s.total;
    const u = users.get(s.userName) || { name: s.userName, invoices: 0, gross: 0 };
    u.invoices++; u.gross += s.total; users.set(s.userName, u);
    for (const l of s.lines) {
      discounts += lineAmount(l.price, l.qty) - l.gross;
      cogs += l.cost;
      const e = P(l.pid, l.name, l.unit); e.qty += l.qty; e.net += l.gross - l.vatAmt; e.cogs += l.cost;
    }
    const cash = s.payments.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
    post(ACCOUNTS.cash, cash, 0); post(ACCOUNTS.card, s.total - cash, 0);
    post(ACCOUNTS.sales, 0, s.net); post(ACCOUNTS.vatOut, 0, s.vat);
    const c = s.lines.reduce((a, l) => a + l.cost, 0);
    post(ACCOUNTS.cogs, c, 0); post(ACCOUNTS.inv, 0, c);
  }
  for (const r of refunds) {
    byMethod[r.method === 'cash' ? 'cash' : 'refund_card'] = (byMethod[r.method === 'cash' ? 'cash' : 'refund_card'] || 0) - r.total;
    byHour[riyadhHour(r.ts)] -= r.total;
    post(ACCOUNTS.returns, r.net, 0); post(ACCOUNTS.vatOut, r.vat, 0);
    post(r.method === 'cash' ? ACCOUNTS.cash : ACCOUNTS.card, 0, r.total);
    for (const l of r.lines) {
      const e = P(l.pid, l.name, l.unit); e.qty -= l.qty; e.net -= l.gross - l.vatAmt;
      if (l.restock) { cogs -= l.cost; e.cogs -= l.cost; post(ACCOUNTS.inv, l.cost, 0); post(ACCOUNTS.cogs, 0, l.cost); }
    }
  }
  // cash movements, purchases, stock adjustments, shift variances
  for (const m of d.cashMoves.filter(inR)) {
    if (m.kind === 'out') { post(ACCOUNTS.expense, m.amount, 0); post(ACCOUNTS.cash, 0, m.amount); }
    else { post(ACCOUNTS.cash, m.amount, 0); post(ACCOUNTS.owner, 0, m.amount); }
  }
  for (const p of d.purchases.filter(inR)) {
    const credit = p.paidBy === 'cash' ? ACCOUNTS.cash : p.paidBy === 'bank' ? ACCOUNTS.bank : ACCOUNTS.payable;
    post(ACCOUNTS.inv, p.total, 0); if (p.vatInput) post(ACCOUNTS.vatIn, p.vatInput, 0);
    post(credit, 0, p.total + p.vatInput);
  }
  let waste = 0;
  for (const m of d.movements.filter(inR)) {
    const v = roundHalfUp((m.qty * m.unitCost) / 1000);
    if (m.type === 'opening') { post(ACCOUNTS.inv, v, 0); post(ACCOUNTS.owner, 0, v); }
    if (m.type === 'waste' || m.type === 'count' || m.type === 'adjust') {
      if (m.type === 'waste') waste += -v;
      if (v < 0) { post(ACCOUNTS.waste, -v, 0); post(ACCOUNTS.inv, 0, -v); } else { post(ACCOUNTS.inv, v, 0); post(ACCOUNTS.waste, 0, v); }
    }
    if (m.type === 'prod_out' || m.type === 'prod_in') {
      if (v < 0) { post(ACCOUNTS.production, -v, 0); post(ACCOUNTS.inv, 0, -v); } else { post(ACCOUNTS.inv, v, 0); post(ACCOUNTS.production, 0, v); }
    }
  }
  let shiftVariance = 0;
  for (const s of d.shifts.filter((x) => x.closedAt && inR(x))) {
    const v = s.variance || 0; shiftVariance += v;
    if (v < 0) { post(ACCOUNTS.overShort, -v, 0); post(ACCOUNTS.cash, 0, -v); }
    if (v > 0) { post(ACCOUNTS.cash, v, 0); post(ACCOUNTS.overShort, 0, v); }
  }

  const grossSales = sales.reduce((a, s) => a + s.total, 0);
  const refundsGross = refunds.reduce((a, r) => a + r.total, 0);
  const netSales = sales.reduce((a, s) => a + s.net, 0) - refunds.reduce((a, r) => a + r.net, 0);
  const vat = sales.reduce((a, s) => a + s.vat, 0) - refunds.reduce((a, r) => a + r.vat, 0);
  const byProduct = Array.from(prod.values()).map((e) => ({ ...e, gp: e.net - e.cogs })).sort((a, b) => b.net - a.net);
  const cats = new Map<string, { cat: string; net: number; gp: number }>();
  for (const p of byProduct) {
    const c = productCat(p.pid) || 'أخرى';
    const e = cats.get(c) || { cat: c, net: 0, gp: 0 };
    e.net += p.net; e.gp += p.gp; cats.set(c, e);
  }
  const journal = Array.from(J.entries()).map(([account, v]) => ({ account, ...v })).sort((a, b) => a.account.localeCompare(b.account));
  return {
    from, to, invoices: sales.length, refundsCount: refunds.length, grossSales, refundsGross,
    grossReceipts: grossSales - refundsGross, netSales, vat, discounts, cogs, grossProfit: netSales - cogs,
    margin: netSales ? (netSales - cogs) / netSales : 0, avgBasket: sales.length ? Math.round(grossSales / sales.length) : 0,
    waste, byMethod, byHour, byProduct, byCategory: Array.from(cats.values()).sort((a, b) => b.net - a.net),
    byUser: Array.from(users.values()).sort((a, b) => b.gross - a.gross), journal, shiftVariance,
  };
}

export const METHOD_LABEL: Record<PayMethod | 'refund_card', string> = {
  cash: 'نقداً', mada: 'مدى', visa: 'فيزا', mc: 'ماستركارد', applepay: 'Apple Pay', other: 'بطاقة أخرى', refund_card: 'مرتجع بطاقة',
};

export const SEG_KEYS: Seg[] = ['sm', 'sf', 'nm', 'nf'];
export const SEG_LABEL: Record<Seg | 'none', string> = { sm: 'سعودي ذكر', sf: 'سعودية أنثى', nm: 'غير سعودي ذكر', nf: 'غير سعودية أنثى', none: 'لم يُحدد' };
export const AGE_LABEL: Record<AgeBand | 'none', string> = { y: 'شاب (أقل من 25)', a: 'بالغ (25–50)', s: 'كبير (50+)', none: 'لم يُحدد' };

export interface SegReport {
  total: number; tagged: number; rate: number; // share of invoices that carry a segment
  rows: { key: Seg | 'none'; invoices: number; net: number; avg: number; top: { name: string; net: number }[] }[];
  ages: { key: AgeBand | 'none'; invoices: number; net: number }[];
  matrix: { name: string; unit: string; cells: Record<Seg | 'none', number>; net: number }[]; // net sales (halalas) per product per segment
}
/** who buys what: invoices, sales and product mix per customer segment (returns are not attributed to a segment) */
export function buildSegments(d: DataSet, from: string, to: string): SegReport {
  const sales = d.sales.filter((x) => x.bizDate >= from && x.bizDate <= to);
  const keys: (Seg | 'none')[] = [...SEG_KEYS, 'none'];
  const agg = new Map<Seg | 'none', { invoices: number; net: number; prod: Map<string, number> }>(keys.map((k) => [k, { invoices: 0, net: 0, prod: new Map() }]));
  const ages = new Map<AgeBand | 'none', { invoices: number; net: number }>((['y', 'a', 's', 'none'] as const).map((k) => [k, { invoices: 0, net: 0 }]));
  const prods = new Map<string, { name: string; unit: string; cells: Record<Seg | 'none', number>; net: number }>();
  for (const s of sales) {
    const k = s.seg || 'none'; const a = agg.get(k)!;
    a.invoices++; a.net += s.net;
    const g = ages.get(s.age || 'none')!; g.invoices++; g.net += s.net;
    for (const l of s.lines) {
      const n = l.gross - l.vatAmt;
      a.prod.set(l.name, (a.prod.get(l.name) || 0) + n);
      const p = prods.get(l.pid) || { name: l.name, unit: l.unit, cells: { sm: 0, sf: 0, nm: 0, nf: 0, none: 0 }, net: 0 };
      p.cells[k] += n; p.net += n; prods.set(l.pid, p);
    }
  }
  const tagged = sales.filter((x) => x.seg).length;
  return {
    total: sales.length, tagged, rate: sales.length ? tagged / sales.length : 0,
    rows: keys.map((key) => { const a = agg.get(key)!; return { key, invoices: a.invoices, net: a.net, avg: a.invoices ? Math.round(a.net / a.invoices) : 0, top: Array.from(a.prod.entries()).map(([name, net]) => ({ name, net })).sort((x, y) => y.net - x.net).slice(0, 5) }; }),
    ages: (['y', 'a', 's', 'none'] as const).map((key) => ({ key, ...ages.get(key)! })),
    matrix: Array.from(prods.values()).sort((a, b) => b.net - a.net).slice(0, 20),
  };
}
