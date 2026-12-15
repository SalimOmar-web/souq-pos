import { allocate, computeTotals, fmt, lineAmount, roundHalfUp, refundShare, weightedAvg, vatFromGross } from './money';
import type { Repo } from './repo';
import type {
  CashMove, Coll, DataSet, Movement, MoveType, PayMethod, Payment, Product, Purchase, Punch, PunchPhoto, Refund, RefundLine,
  AgeBand, AuditEvent, Batch, Recipe, RemoteCmd, Role, Sale, ScanEvent, Seg, Settings, Shift, User,
} from './types';
import { lotNo } from './production';
import { defaultAttendance, defaultSettings } from './types';
import { nextKind } from './attendance';
import { hashPin, normAr, normDigits, riyadhDate, uid } from './util';
import { isoUtc, phase1Qr } from './zatca';

export interface CartLine { key: string; pid: string; qty: number; disc: number; price?: number; amount?: number; sug?: boolean }
export interface Cart { id: string; lines: CartLine[]; orderDisc: number; customer?: { name?: string; vatNo?: string } }
export const newCart = (): Cart => ({ id: uid(), lines: [], orderDisc: 0 });

const ROLE_RANK: Record<Role, number> = { staff: 0, cashier: 1, supervisor: 2, owner: 3 };
export const roleAtLeast = (r: Role, min: Role) => ROLE_RANK[r] >= ROLE_RANK[min];
/** sale-screen order: arranged products first, in their arranged order; the rest keep their order */
export const byPos = (a: Product, b: Product) => (a.pos ?? 1e9) - (b.pos ?? 1e9);
export const CARD_METHODS: PayMethod[] = ['mada', 'visa', 'mc', 'applepay', 'other'];

export class PosError extends Error {}

export class PosStore {
  data!: DataSet;
  user: User | null = null;
  private v = 0;
  private listeners = new Set<() => void>();
  /** stock on hand, kept up to date incrementally: sales, refunds and movements are append-only */
  private stockState: { arrs: unknown[]; n: number[]; map: Map<string, number> } | null = null;

  constructor(public repo: Repo, public device: string, public now: () => number = Date.now) {}

  async init() {
    this.data = await this.repo.start(() => this.bump());
    // housekeeping after start-up so it never delays opening the till
    setTimeout(() => this.purgePhotos().catch(() => {}), this.repo.purgeOlder ? 20_000 : 0);
    return this;
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.v;
  bump() {
    if (this.repo.snapshot) this.data = this.repo.snapshot();
    this.v++;
    this.listeners.forEach((f) => f());
  }

  private async write(items: [Coll, { id: string }][]) {
    if (this.repo.readOnly) {
      // the owner's phone: products, prices and categories go to the tablet; nothing else
      if (this.repo.remoteWrite) { const cmds = this.toRemote(items); if (cmds) { if (cmds.length) await this.repo.remoteWrite(cmds); this.bump(); return; } }
      throw new PosError('من جهاز المتابعة تُعدَّل المنتجات والأسعار فقط — البيع والجرد والاستلام من جهاز المحل');
    }
    if (this.repo.snapshot) {
      // cloud: the adapter updates its cache synchronously, then uploads with retries (shown as pending)
      const p = this.repo.putMany(items);
      this.bump();
      p.catch(() => this.bump());
      return;
    }
    // on-device: commit the whole business action in one durable transaction first, then show it
    await this.repo.putMany(items);
    this.applyLocal(items);
    this.bump();
  }
  private applyLocal(items: [Coll, { id: string }][]) {
    const index = new Map<Coll, Map<string, number>>();
    for (const [c, r] of items) {
      const arr = this.data[c] as { id: string }[];
      let i: number;
      if (items.length > 20) { // bulk (restore, import): index once instead of searching per record
        let ix = index.get(c); if (!ix) { ix = new Map(arr.map((x, k) => [x.id, k])); index.set(c, ix); }
        i = ix.get(r.id) ?? -1; if (i < 0) ix.set(r.id, arr.length);
      } else i = arr.findIndex((x) => x.id === r.id);
      if (i >= 0) { arr[i] = r; if (c === 'sales' || c === 'refunds' || c === 'movements') this.stockState = null; } else arr.push(r);
    }
  }
  /** Saves records that change nothing on screen (the scan log) without redrawing the till. */
  private writeQuiet(items: [Coll, { id: string }][]) {
    if (this.repo.readOnly) return Promise.resolve();
    if (this.repo.snapshot) return this.repo.putMany(items);
    this.applyLocal(items);
    return this.repo.putMany(items);
  }

  // ---------- lookups ----------
  get settings(): Settings {
    const saved = (this.data.settings[0] || {}) as Partial<Settings>;
    return { ...defaultSettings(), ...saved, attendance: { ...defaultAttendance(), ...(saved.attendance || {}) } };
  }
  product(id: string) { return this.data.products.find((p) => p.id === id); }
  get activeProducts() { return this.data.products.filter((p) => p.active); }
  /** what the till sells: raw materials and packaging used for production are left out */
  get saleProducts() { return this.data.products.filter((p) => p.active && !p.kind); }

  stockMap(): Map<string, number> {
    // the owner's remote view holds recent records only: stock is the shop's own figure
    const remote = this.repo.stockLevels?.();
    if (remote) return remote;
    const d = this.data; const arrs = [d.movements, d.sales, d.refunds];
    let st = this.stockState;
    if (!st || st.arrs.some((a, i) => a !== arrs[i] || st!.n[i] > arrs[i].length)) st = this.stockState = { arrs, n: [0, 0, 0], map: new Map() };
    const m = st.map;
    const add = (pid: string, q: number) => m.set(pid, (m.get(pid) || 0) + q);
    for (let i = st.n[0]; i < d.movements.length; i++) add(d.movements[i].pid, d.movements[i].qty);
    for (let i = st.n[1]; i < d.sales.length; i++) for (const l of d.sales[i].lines) add(l.pid, -l.qty);
    for (let i = st.n[2]; i < d.refunds.length; i++) for (const l of d.refunds[i].lines) if (l.restock) add(l.pid, l.qty);
    st.n = [d.movements.length, d.sales.length, d.refunds.length];
    return m;
  }
  stock(pid: string) { return this.stockMap().get(pid) || 0; }

  currentShift(): Shift | undefined {
    return this.data.shifts.filter((s) => s.device === this.device && !s.closedAt).sort((a, b) => b.openedAt - a.openedAt)[0];
  }

  resolveCode(raw: string): { product: Product; qty?: number; amount?: number } | null {
    const code = raw.trim();
    if (!code) return null;
    const ps = this.saleProducts;
    const exact = ps.find((p) => p.barcodes.includes(code)) || ps.find((p) => p.sku && p.sku === code);
    if (exact) return { product: exact };
    const sc = this.settings.scale;
    if (sc.enabled && /^\d{12,13}$/.test(code) && code.startsWith(sc.prefix)) {
      const plu = code.substr(sc.prefix.length, sc.pluLen);
      const val = Number(code.substr(sc.prefix.length + sc.pluLen, sc.valLen));
      const p = ps.find((x) => x.plu && Number(x.plu) === Number(plu));
      if (p) {
        if (sc.mode === 'weight') return { product: p, qty: val };
        const qty = p.price > 0 ? roundHalfUp((val * 1000) / p.price) : 0;
        return { product: p, qty, amount: val };
      }
    }
    return null;
  }

  // ---------- users ----------
  async login(userId: string, pin: string) {
    const u = this.data.users.find((x) => x.id === userId && x.active && x.role !== 'staff');
    if (!u) return false;
    if ((await hashPin(pin, u.id)) !== u.pinHash) return false;
    this.user = u; this.bump();
    return true;
  }
  logout() { this.user = null; this.bump(); }
  /** someone with at least `min` role confirms with their PIN */
  async approver(pin: string, min: Role): Promise<User | null> {
    for (const u of this.data.users) {
      if (u.active && roleAtLeast(u.role, min) && (await hashPin(pin, u.id)) === u.pinHash) return u;
    }
    return null;
  }
  async saveUser(u: Omit<User, 'pinHash'> & { pinHash?: string }, pin?: string) {
    const rec: User = { ...u, badge: u.badge || this.newBadge(), pinHash: pin ? await hashPin(pin, u.id) : u.pinHash || '' } as User;
    if (this.data.users.some((x) => x.id !== rec.id && x.badge === rec.badge)) rec.badge = this.newBadge();
    if (!rec.pinHash) throw new PosError('الرقم السري مطلوب');
    if (pin && this.data.users.some((x) => x.id !== u.id && x.active)) {
      for (const x of this.data.users) if (x.id !== u.id && x.active && (await hashPin(pin, x.id)) === x.pinHash) throw new PosError('هذا الرقم السري مستخدم لموظف آخر');
    }
    await this.write([['users', rec]]);
    return rec;
  }
  private me(): User {
    if (!this.user) throw new PosError('سجّل الدخول أولاً');
    return this.user;
  }
  require(min: Role) {
    if (!roleAtLeast(this.me().role, min)) throw new PosError('هذه العملية تتطلب صلاحية أعلى');
  }

  // ---------- setup & settings ----------
  async setup(s: Partial<Settings>, owner: { name: string; pin: string }) {
    const settings: Settings = { ...defaultSettings(), ...s, id: 'main', setupDone: true };
    const u: User = { id: uid(), name: owner.name, role: 'owner', active: true, pinHash: '' };
    u.pinHash = await hashPin(owner.pin, u.id);
    await this.write([['settings', settings], ['users', u]]);
    this.user = u; this.bump();
  }
  /** Adds a product category (supervisor or owner). A name that already exists is returned as is. */
  async addCategory(name: string): Promise<string> {
    this.require('supervisor');
    const n = name.replace(/\s+/g, ' ').trim();
    if (!n) throw new PosError('اكتب اسم الفئة');
    if (n.length > 30) throw new PosError('اسم الفئة طويل — 30 حرفاً كحد أقصى');
    const have = this.settings.categories.find((c) => normAr(c) === normAr(n));
    if (have) return have;
    const next: Settings = { ...this.settings, categories: [...this.settings.categories, n] };
    await this.write([['settings', { ...next, id: 'main' }]]);
    return n;
  }

  /**
   * Saves a new order (and favourites) for the products shown on the sale screen. `ids` is the new order of
   * the products that were on screen; they take the places those products held, every other product keeps its place.
   */
  async arrangeProducts(ids: string[], favs: Record<string, boolean> = {}) {
    this.require('supervisor');
    const all = [...this.saleProducts].sort(byPos);
    const index = new Map(all.map((p, i) => [p.id, i]));
    const moved = ids.filter((id) => index.has(id));
    const slots = moved.map((id) => index.get(id)!).sort((a, b) => a - b);
    const next = [...all];
    moved.forEach((id, k) => { next[slots[k]] = all[index.get(id)!]; });
    const now = this.now(); const items: [Coll, Product][] = [];
    next.forEach((p, i) => {
      const fav = Object.prototype.hasOwnProperty.call(favs, p.id) ? favs[p.id] : p.fav;
      if (p.pos !== i || !!fav !== !!p.fav) items.push(['products', { ...p, pos: i, fav, updatedAt: now }]);
    });
    if (items.length) await this.write(items);
    return items.length;
  }

  async saveSettings(patch: Partial<Settings>) {
    this.require('owner');
    if (patch.vatRegistered !== undefined || patch.vatNo !== undefined) {
      if (this.currentShift() && (patch.vatRegistered !== this.settings.vatRegistered)) throw new PosError('أغلق الوردية قبل تغيير حالة التسجيل في الضريبة');
    }
    await this.write([['settings', { ...this.settings, ...patch, id: 'main' }]]);
  }

  // ---------- products ----------
  async saveProduct(p: Product, openingQty = 0) {
    this.require('supervisor');
    for (const b of p.barcodes) {
      const dup = this.data.products.find((x) => x.id !== p.id && x.active && x.barcodes.includes(b));
      if (dup) throw new PosError(`الباركود ${b} مستخدم للمنتج «${dup.name}»`);
    }
    const items: [Coll, { id: string }][] = [['products', { ...p, updatedAt: this.now() } as Product]];
    if (openingQty) items.push(['movements', this.mv(p.id, openingQty, 'opening', p.cost, 'رصيد افتتاحي')]);
    await this.write(items);
  }
  private mv(pid: string, qty: number, type: MoveType, unitCost: number, reason?: string, ref?: string): Movement {
    const u = this.me(); const ts = this.now();
    return { id: uid(), pid, ts, bizDate: riyadhDate(ts), qty, type, unitCost, reason, ref, userId: u.id, userName: u.name };
  }
  async importProducts(rows: { product: Product; opening: number }[]) {
    this.require('supervisor');
    const items: [Coll, { id: string }][] = [];
    for (const r of rows) {
      items.push(['products', { ...r.product, updatedAt: this.now() } as Product]);
      if (r.opening) items.push(['movements', this.mv(r.product.id, r.opening, 'opening', r.product.cost, 'استيراد')]);
    }
    await this.write(items);
  }

  // ---------- shifts & cash ----------
  async openShift(float: number) {
    const u = this.me();
    if (this.currentShift()) throw new PosError('توجد وردية مفتوحة على هذا الجهاز');
    if (!(float >= 0)) throw new PosError('مبلغ الافتتاح غير صحيح');
    const ts = this.now();
    const s: Shift = { id: uid(), device: this.device, userId: u.id, userName: u.name, openedAt: ts, bizDate: riyadhDate(ts), float };
    await this.write([['shifts', s]]);
    return s;
  }
  async cashMove(kind: 'in' | 'out', amount: number, reason: string) {
    const u = this.me(); const sh = this.currentShift();
    if (!sh) throw new PosError('لا توجد وردية مفتوحة');
    if (!(amount > 0)) throw new PosError('المبلغ غير صحيح');
    if (!reason.trim()) throw new PosError('اذكر السبب');
    const m: CashMove = { id: uid(), shiftId: sh.id, ts: this.now(), bizDate: sh.bizDate, kind, amount, reason, userId: u.id, userName: u.name };
    await this.write([['cashMoves', m]]);
  }
  shiftSummary(sh: Shift) {
    const sales = this.data.sales.filter((s) => s.shiftId === sh.id);
    const refunds = this.data.refunds.filter((r) => r.shiftId === sh.id);
    const moves = this.data.cashMoves.filter((m) => m.shiftId === sh.id);
    const byMethod: Record<string, number> = {};
    for (const s of sales) for (const p of s.payments) byMethod[p.method] = (byMethod[p.method] || 0) + p.amount;
    const cashSales = byMethod.cash || 0;
    const cashRefunds = refunds.filter((r) => r.method === 'cash').reduce((a, r) => a + r.total, 0);
    const cardRefunds = refunds.filter((r) => r.method === 'card').reduce((a, r) => a + r.total, 0);
    const paidIn = moves.filter((m) => m.kind === 'in').reduce((a, m) => a + m.amount, 0);
    const paidOut = moves.filter((m) => m.kind === 'out').reduce((a, m) => a + m.amount, 0);
    const expected = sh.float + cashSales - cashRefunds + paidIn - paidOut;
    const cardTotal = CARD_METHODS.reduce((a, m) => a + (byMethod[m] || 0), 0) - cardRefunds;
    return {
      sales: sales.length, refunds: refunds.length, gross: sales.reduce((a, s) => a + s.total, 0) - refunds.reduce((a, r) => a + r.total, 0),
      byMethod, cashSales, cashRefunds, cardRefunds, paidIn, paidOut, expected, cardTotal, moves,
    };
  }
  async closeShift(counted: number, note: string, cardSettled?: number) {
    const u = this.me(); const sh = this.currentShift();
    if (!sh) throw new PosError('لا توجد وردية مفتوحة');
    if (!(counted >= 0)) throw new PosError('أدخل المبلغ المعدود');
    const sum = this.shiftSummary(sh);
    const variance = counted - sum.expected;
    if (variance !== 0 && !note.trim()) throw new PosError('يوجد فرق في الصندوق — اكتب ملاحظة توضح السبب');
    const closed: Shift = { ...sh, closedAt: this.now(), closedBy: u.name, counted, expected: sum.expected, variance, note, cardExpected: sum.cardTotal, cardSettled };
    await this.write([['shifts', closed]]);
    return closed;
  }

  // ---------- selling ----------
  priceCart(cart: Cart) {
    const st = this.settings;
    const lines = cart.lines.map((l) => {
      const p = this.product(l.pid);
      if (!p) throw new PosError('منتج غير موجود');
      return { p, l, price: l.price ?? p.price };
    });
    const t = computeTotals(lines.map((x) => ({ price: x.price, qty: x.l.qty, disc: x.l.disc, vat: x.p.vat, fixed: x.l.price === undefined ? x.l.amount : undefined })), cart.orderDisc, st.vatRate, st.vatRegistered);
    return { lines, t };
  }
  /** discount needing approval? returns the % of list value */
  discountPct(cart: Cart) {
    const { lines, t } = this.priceCart(cart);
    const list = t.lines.reduce((a, x) => a + x.listGross, 0);
    const priceOverride = lines.some((x) => x.l.price !== undefined && x.l.price < x.p.price);
    const disc = list - t.total;
    return { pct: list ? (disc * 100) / list : 0, disc, priceOverride };
  }

  async completeSale(cart: Cart, payments: Payment[], tendered: number, approvedBy?: User, profile?: { seg?: Seg; age?: AgeBand }): Promise<Sale> {
    const u = this.me(); const st = this.settings; const sh = this.currentShift();
    if (!sh) throw new PosError('افتح الوردية أولاً');
    if (!cart.lines.length) throw new PosError('السلة فارغة');
    const { lines, t } = this.priceCart(cart);
    if (t.total <= 0) throw new PosError('إجمالي الفاتورة يجب أن يكون أكبر من صفر');
    const { pct, priceOverride } = this.discountPct(cart);
    if ((pct > st.maxCashierDiscPct + 1e-9 || priceOverride) && !roleAtLeast(u.role, 'supervisor') && !approvedBy) throw new PosError('الخصم يتجاوز الحد المسموح — يلزم اعتماد مشرف');
    const pays = payments.filter((p) => p.amount > 0);
    const paid = pays.reduce((a, p) => a + p.amount, 0);
    if (paid !== t.total) throw new PosError('مجموع الدفعات لا يساوي الإجمالي');
    for (const p of pays) if (p.method !== 'cash' && !(p.approval || '').trim()) throw new PosError('أدخل رقم الموافقة من جهاز الشبكة');
    const cash = pays.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
    const tend = cash ? Math.max(tendered || cash, cash) : 0;
    const ts = this.now();
    const no = this.nextNo(this.data.sales.filter((s) => s.device === this.device).map((s) => s.no), `${this.device}-`);
    const taxInvoice = st.vatRegistered;
    const sale: Sale = {
      id: uid(), no, device: this.device, ts, bizDate: sh.bizDate, shiftId: sh.id, userId: u.id, userName: u.name,
      lines: lines.map(({ p, l, price }, i) => ({
        pid: p.id, name: p.name, unit: p.unit, vat: p.vat, price, qty: l.qty, disc: t.lines[i].listGross - t.lines[i].gross,
        gross: t.lines[i].gross, vatAmt: t.lines[i].vatAmt, cost: roundHalfUp((p.cost * l.qty) / 1000), ...(l.sug ? { sug: true } : {}),
      })),
      subtotal: t.subtotal, orderDisc: t.orderDisc, total: t.total, vat: t.vat, net: t.net,
      payments: pays, tendered: tend, change: tend - cash, taxInvoice, demo: st.demo || undefined,
      customer: cart.customer, seg: profile?.seg, age: profile?.age,
    };
    if (taxInvoice) sale.qr = phase1Qr({ seller: st.storeName, vatNo: st.vatNo, isoTime: isoUtc(ts), total: sale.total, vat: sale.vat });
    await this.write([['sales', sale]]);
    return sale;
  }

  private nextNo(existing: string[], prefix: string) {
    let max = 0;
    for (const n of existing) if (n.startsWith(prefix)) max = Math.max(max, Number(n.slice(prefix.length)) || 0);
    return prefix + String(max + 1).padStart(6, '0');
  }

  refundedQty(sale: Sale, idx: number) {
    let q = 0, g = 0, v = 0, c = 0;
    for (const r of this.data.refunds) if (r.saleId === sale.id) for (const l of r.lines) if (l.idx === idx) { q += l.qty; g += l.gross; v += l.vatAmt; c += l.cost; }
    return { q, g, v, c };
  }

  async refund(sale: Sale, req: { idx: number; qty: number; restock: boolean }[], method: 'cash' | 'card', reason: string, approvedBy?: User) {
    const u = this.me(); const sh = this.currentShift();
    if (!sh) throw new PosError('افتح الوردية أولاً');
    if (!roleAtLeast(u.role, 'supervisor') && !approvedBy) throw new PosError('الاسترجاع يتطلب اعتماد مشرف');
    if (!reason.trim()) throw new PosError('اذكر سبب الاسترجاع');
    const lines: RefundLine[] = [];
    for (const r of req) {
      if (r.qty <= 0) continue;
      const l = sale.lines[r.idx];
      const done = this.refundedQty(sale, r.idx);
      if (r.qty > l.qty - done.q) throw new PosError(`الكمية المسترجعة أكبر من المتبقي لـ «${l.name}»`);
      lines.push({
        idx: r.idx, pid: l.pid, name: l.name, unit: l.unit, qty: r.qty, restock: r.restock,
        gross: refundShare(l.gross, l.qty, done.q, done.g, r.qty),
        vatAmt: refundShare(l.vatAmt, l.qty, done.q, done.v, r.qty),
        cost: refundShare(l.cost, l.qty, done.q, done.c, r.qty),
      });
    }
    if (!lines.length) throw new PosError('اختر صنفاً واحداً على الأقل');
    const total = lines.reduce((a, l) => a + l.gross, 0);
    const vat = lines.reduce((a, l) => a + l.vatAmt, 0);
    if (method === 'cash') {
      const cashPaid = sale.payments.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
      const cashBack = this.data.refunds.filter((r) => r.saleId === sale.id && r.method === 'cash').reduce((a, r) => a + r.total, 0);
      if (cashPaid - cashBack < total && !roleAtLeast(approvedBy?.role || u.role, 'supervisor')) throw new PosError('المبلغ أكبر من المدفوع نقداً — يلزم اعتماد مشرف');
    }
    const ts = this.now();
    const no = this.nextNo(this.data.refunds.filter((r) => r.device === this.device).map((r) => r.no), `R${this.device}-`);
    const ref: Refund = {
      id: uid(), no, saleId: sale.id, saleNo: sale.no, device: this.device, ts, bizDate: sh.bizDate, shiftId: sh.id,
      userId: u.id, userName: u.name, approvedBy: approvedBy?.name, lines, total, vat, net: total - vat, method, reason, demo: sale.demo,
    };
    await this.write([['refunds', ref]]);
    return ref;
  }

  async recordScan(code: string, flow: ScanEvent['flow'], pid?: string, cart?: string) {
    const u = this.user; if (!u) return;
    const e: ScanEvent = { id: uid(), ts: this.now(), device: this.device, userId: u.id, flow, code, pid, cart };
    this.writeQuiet([['scans', e]]).catch(() => {});
  }

  // ---------- stock ----------
  async receivePurchase(p: { supplier: string; invoiceRef?: string; lines: { pid: string; qty: number; unitCost: number }[]; vatInput: number; paidBy: Purchase['paidBy']; extra?: number }) {
    this.require('supervisor');
    const u = this.me(); const ts = this.now();
    const lines = p.lines.filter((l) => l.qty > 0);
    if (!lines.length) throw new PosError('أضف صنفاً واحداً على الأقل');
    if (lines.some((l) => !(l.unitCost >= 0))) throw new PosError('تكلفة غير صحيحة');
    const extra = Math.max(0, p.extra || 0);
    if (isNaN(extra)) throw new PosError('التكاليف الإضافية غير صحيحة');
    // shipping, printing plates, design…: spread over the lines by value (by quantity when everything is free)
    const values = lines.map((l) => lineAmount(l.unitCost, l.qty));
    const share = allocate(extra, values.some((v) => v > 0) ? values : lines.map((l) => l.qty));
    const landed = lines.map((l, i) => (share[i] ? roundHalfUp(((values[i] + share[i]) * 1000) / l.qty) : l.unitCost));
    const no = this.nextNo(this.data.purchases.map((x) => x.no), 'P-');
    const items: [Coll, { id: string }][] = [];
    const costs = new Map<string, number>();
    const onHand = new Map<string, number>();
    lines.forEach((l, i) => {
      const pr = this.product(l.pid)!;
      const oh = onHand.get(l.pid) ?? this.stock(l.pid);
      costs.set(l.pid, weightedAvg(oh, costs.get(l.pid) ?? pr.cost, l.qty, landed[i]));
      onHand.set(l.pid, oh + l.qty);
      items.push(['movements', this.mv(l.pid, l.qty, 'purchase', landed[i], p.supplier, no)]);
    });
    for (const [pid, cost] of costs) items.push(['products', { ...this.product(pid)!, cost, updatedAt: ts } as Product]);
    const total = values.reduce((a, v) => a + v, 0) + extra;
    const pur: Purchase = {
      id: uid(), no, supplier: p.supplier, invoiceRef: p.invoiceRef, ts, bizDate: riyadhDate(ts),
      lines: lines.map((l) => ({ ...l, name: this.product(l.pid)!.name })), total, vatInput: p.vatInput, paidBy: p.paidBy, userId: u.id, userName: u.name,
      ...(extra ? { extra } : {}),
    };
    items.push(['purchases', pur]);
    await this.write(items);
    return pur;
  }
  /** counted = physical quantity now; creates a variance movement */
  async countStock(pid: string, counted: number, reason: string) {
    this.require('supervisor');
    const p = this.product(pid)!;
    const diff = counted - this.stock(pid);
    if (diff === 0) return null;
    const m = this.mv(pid, diff, 'count', p.cost, reason || 'جرد');
    await this.write([['movements', m]]);
    return m;
  }
  async waste(pid: string, qty: number, reason: string) {
    this.require('supervisor');
    if (!(qty > 0)) throw new PosError('الكمية غير صحيحة');
    if (!reason.trim()) throw new PosError('اذكر السبب');
    const p = this.product(pid)!;
    await this.write([['movements', this.mv(pid, -qty, 'waste', p.cost, reason)]]);
  }

  // ---------- production ----------
  /** Saves how a product is made. One active recipe per product. */
  async saveRecipe(r: Recipe) {
    this.require('supervisor');
    const p = this.product(r.pid);
    if (!p) throw new PosError('اختر المنتج الذي تصنعه');
    if (!(r.out > 0)) throw new PosError('أدخل الكمية التي تنتجها الدفعة الواحدة');
    if (p.unit === 'pc' && r.out % 1000) throw new PosError('عدد العبوات في الدفعة يجب أن يكون رقماً صحيحاً');
    const lines = r.lines.filter((l) => l.pid && l.qty > 0);
    if (r.active && !lines.some((l) => !l.pack)) throw new PosError('أضف مكوناً واحداً على الأقل');
    if (lines.some((l) => l.pid === r.pid)) throw new PosError('المنتج لا يمكن أن يكون مكوناً في وصفته');
    if (lines.some((l) => !this.product(l.pid))) throw new PosError('أحد المكونات غير موجود');
    const costs = r.costs.map((c) => ({ ...c, name: c.name.trim() })).filter((c) => c.name && c.amount > 0);
    if (r.active) {
      const other = this.data.recipes.find((x) => x.active && x.id !== r.id && x.pid === r.pid);
      if (other) throw new PosError(`يوجد وصفة لـ «${p.name}» — عدّلها بدلاً من إضافة وصفة جديدة`);
    }
    const rec: Recipe = { ...r, lines, costs, steps: r.steps.map((x) => x.trim()).filter(Boolean), updatedAt: this.now() };
    await this.write([['recipes', rec]]);
    return rec;
  }
  recipe(id: string) { return this.data.recipes.find((r) => r.id === id); }

  private newBatch(r: Recipe, plan: number, note?: string): Batch {
    const u = this.me(); const p = this.product(r.pid);
    if (!p) throw new PosError('المنتج غير موجود');
    if (!r.active) throw new PosError('هذه الوصفة مؤرشفة');
    if (!(plan > 0)) throw new PosError('أدخل الكمية المطلوب إنتاجها');
    if (p.unit === 'pc' && plan % 1000) throw new PosError('عدد العبوات يجب أن يكون رقماً صحيحاً');
    const ts = this.now();
    return {
      id: uid(), no: lotNo(this.data.batches.map((b) => b.no), ts), recipeId: r.id, pid: p.id, name: p.name, unit: p.unit,
      status: 'open', startedAt: ts, ts, bizDate: riyadhDate(ts), plan, out: 0, use: [], costs: [], cost: 0, unitCost: 0,
      steps: r.steps.map((name) => ({ name })), note: note?.trim() || undefined, userId: u.id, userName: u.name,
    };
  }
  /** Starts a production run; nothing leaves stock until it is finished. */
  async startBatch(recipeId: string, plan: number, note?: string) {
    this.require('supervisor');
    const r = this.recipe(recipeId); if (!r) throw new PosError('الوصفة غير موجودة');
    const b = this.newBatch(r, plan, note);
    await this.write([['batches', b]]);
    return b;
  }
  /** Ticks (or unticks) a stage of an open run. */
  async batchStep(id: string, idx: number) {
    this.require('supervisor');
    const b = this.data.batches.find((x) => x.id === id);
    if (!b || b.status !== 'open' || !b.steps[idx]) throw new PosError('الدفعة غير موجودة أو منتهية');
    const u = this.me();
    const steps = b.steps.map((st, i) => (i !== idx ? st : st.at ? { name: st.name } : { name: st.name, at: this.now(), by: u.name }));
    await this.write([['batches', { ...b, steps } as Batch]]);
  }
  /**
   * Finishes a run (an open one, or a new one recorded after the fact): the materials used leave stock at
   * their average cost, the product made enters stock at what this run cost, and its average cost is updated.
   */
  async finishBatch(src: { id: string } | { recipeId: string; plan: number }, f: { out: number; use: { pid: string; qty: number; pack?: boolean }[]; costs: { name: string; amount: number }[]; expiry?: string; note?: string }) {
    this.require('supervisor');
    const u = this.me(); const ts = this.now();
    let b: Batch;
    if ('id' in src) {
      const x = this.data.batches.find((y) => y.id === src.id);
      if (!x || x.status !== 'open') throw new PosError('الدفعة غير موجودة أو منتهية');
      b = x;
    } else {
      const r = this.recipe(src.recipeId); if (!r) throw new PosError('الوصفة غير موجودة');
      b = this.newBatch(r, src.plan);
    }
    const p = this.product(b.pid); if (!p) throw new PosError('المنتج غير موجود');
    if (!(f.out > 0)) throw new PosError('أدخل الكمية المنتجة فعلاً');
    if (p.unit === 'pc' && f.out % 1000) throw new PosError('عدد العبوات المنتجة يجب أن يكون رقماً صحيحاً');
    const merged = new Map<string, { pid: string; qty: number; pack: boolean }>();
    for (const l of f.use) {
      if (!(l.qty >= 0) || !Number.isFinite(l.qty)) throw new PosError('كمية غير صحيحة في المواد المستخدمة');
      if (!l.qty) continue;
      if (l.pid === b.pid) throw new PosError('المنتج لا يمكن أن يكون مكوناً في دفعته');
      const k = l.pid + (l.pack ? '|p' : '');
      const e = merged.get(k) || { pid: l.pid, qty: 0, pack: !!l.pack }; e.qty += l.qty; merged.set(k, e);
    }
    const use = [...merged.values()].map((l) => {
      const m = this.product(l.pid); if (!m) throw new PosError('أحد المكونات غير موجود');
      return { pid: m.id, name: m.name, unit: m.unit, qty: l.qty, unitCost: m.cost, cost: lineAmount(m.cost, l.qty), ...(l.pack ? { pack: true } : {}) };
    });
    if (!use.length) throw new PosError('أدخل المواد المستخدمة');
    const costs = f.costs.map((c) => ({ name: c.name.trim(), amount: c.amount })).filter((c) => c.name && c.amount > 0);
    if (costs.some((c) => !Number.isFinite(c.amount))) throw new PosError('مبلغ غير صحيح في التكاليف الأخرى');
    const cost = use.reduce((a, l) => a + l.cost, 0) + costs.reduce((a, c) => a + c.amount, 0);
    const unitCost = roundHalfUp((cost * 1000) / f.out);
    const items: [Coll, { id: string }][] = [];
    for (const l of use) items.push(['movements', this.mv(l.pid, -l.qty, 'prod_out', l.unitCost, 'إنتاج: ' + b.name, b.no)]);
    items.push(['movements', this.mv(b.pid, f.out, 'prod_in', unitCost, 'إنتاج', b.no)]);
    items.push(['products', { ...p, cost: weightedAvg(this.stock(p.id), p.cost, f.out, unitCost), updatedAt: ts } as Product]);
    const done: Batch = {
      ...b, status: 'done', ts, bizDate: riyadhDate(ts), out: f.out, use, costs, cost, unitCost,
      expiry: f.expiry || undefined, note: f.note?.trim() || b.note, doneBy: u.name,
      steps: b.steps.map((st) => (st.at ? st : { ...st, at: ts, by: u.name })),
    };
    items.push(['batches', done]);
    await this.write(items);
    return done;
  }
  /**
   * Cancels a run. An open run is simply dropped. A finished run (owner only) is reversed: the materials go
   * back to stock and the product made comes out, which is refused once part of it has been sold.
   */
  async voidBatch(id: string, reason: string, approvedBy?: User) {
    this.require('supervisor');
    const u = this.me();
    const b = this.data.batches.find((x) => x.id === id);
    if (!b || b.status === 'void') throw new PosError('الدفعة غير موجودة');
    if (!reason.trim()) throw new PosError('اذكر سبب الإلغاء');
    const ts = this.now();
    const voided: Batch = { ...b, status: 'void', voidBy: approvedBy?.name || u.name, voidReason: reason.trim(), voidAt: ts };
    if (b.status === 'open') { await this.write([['batches', voided]]); return voided; }
    if (!roleAtLeast(approvedBy?.role || u.role, 'owner')) throw new PosError('إلغاء دفعة منتهية يتطلب اعتماد المالك');
    const p = this.product(b.pid);
    const have = this.stock(b.pid);
    if (have < b.out) throw new PosError(`بيع جزء من هذه الدفعة (الرصيد الآن ${have / 1000}) — صحّح بالجرد بدلاً من الإلغاء`);
    const items: [Coll, { id: string }][] = [];
    for (const l of b.use) {
      items.push(['movements', this.mv(l.pid, l.qty, 'prod_out', l.unitCost, 'إلغاء إنتاج: ' + b.name, b.no)]);
      const m = this.product(l.pid);
      if (m) items.push(['products', { ...m, cost: weightedAvg(this.stock(m.id), m.cost, l.qty, l.unitCost), updatedAt: ts } as Product]);
    }
    items.push(['movements', this.mv(b.pid, -b.out, 'prod_in', b.unitCost, 'إلغاء إنتاج', b.no)]);
    if (p) {
      // take this run's cost back out of the average; nothing left means the average stays as it was
      const rest = have - b.out;
      const back = rest > 0 ? roundHalfUp((have * p.cost - b.out * b.unitCost) / rest) : p.cost;
      items.push(['products', { ...p, cost: back >= 0 ? back : p.cost, updatedAt: ts } as Product]);
    }
    items.push(['batches', voided]);
    await this.write(items);
    return voided;
  }

  async wipeAll() {
    await this.repo.wipe();
    if (!this.repo.snapshot) for (const c of Object.keys(this.data)) (this.data as any)[c] = [];
    this.user = null; this.bump();
  }

  // ---------- attendance ----------
  newBadge(): string {
    // '99' + 8 digits: digits read correctly whatever keyboard language the tablet uses
    for (;;) {
      let c = '99'; for (let i = 0; i < 8; i++) c += Math.floor(Math.random() * 10);
      if (!this.data.users.some((u) => u.badge === c) && !this.data.products.some((p) => p.barcodes.includes(c) || p.sku === c)) return c;
    }
  }
  userByBadge(code: string) {
    const c = normDigits(code).trim();
    return c ? this.data.users.find((u) => u.active && u.badge === c) || null : null;
  }
  async userByPin(pin: string) {
    for (const u of this.data.users) if (u.active && u.pinHash && (await hashPin(pin, u.id)) === u.pinHash) return u;
    return null;
  }
  /** Clock an employee in or out (decided automatically). Works without anyone logged in to the till. */
  async punch(u: User, method: Punch['method'], photo: string | null): Promise<{ punch: Punch; duplicate: boolean }> {
    if (!this.settings.attendance.enabled) throw new PosError('الحضور والانصراف غير مفعّل');
    const ts = this.now();
    const last = this.data.attendance.filter((p) => p.userId === u.id && p.kind !== 'void').sort((a, b) => b.ts - a.ts)[0];
    if (last && ts - last.ts < 120_000) return { punch: last, duplicate: true };
    const kind = nextKind(this.data.attendance, u.id, ts);
    const p: Punch = { id: uid(), kind, userId: u.id, userName: u.name, ts, bizDate: riyadhDate(ts), device: this.device, method, createdAt: ts };
    const items: [Coll, { id: string }][] = [];
    if (photo) {
      const ph: PunchPhoto = { id: uid(), punchId: p.id, userId: u.id, ts, data: photo };
      p.photoId = ph.id; items.push(['photos', ph]);
    } else p.noPhoto = true;
    items.push(['attendance', p]);
    await this.write(items);
    this.purgePhotos().catch(() => {});
    return { punch: p, duplicate: false };
  }
  /** Supervisor adds a forgotten clock-in/out. The record keeps who added it and why. */
  async manualPunch(userId: string, kind: 'in' | 'out', ts: number, reason: string) {
    this.require('supervisor');
    const me = this.me(); const u = this.data.users.find((x) => x.id === userId);
    if (!u) throw new PosError('الموظف غير موجود');
    if (!reason.trim()) throw new PosError('اذكر سبب التعديل');
    if (!(ts > 0) || ts > this.now() + 60_000) throw new PosError('الوقت غير صحيح');
    const p: Punch = { id: uid(), kind, userId, userName: u.name, ts, bizDate: riyadhDate(ts), device: this.device, method: 'manual', by: me.name, reason, createdAt: this.now() };
    await this.write([['attendance', p]]);
    return p;
  }
  /** Supervisor cancels a wrong punch; the original stays on record. */
  async voidPunch(punchId: string, reason: string) {
    this.require('supervisor');
    const me = this.me(); const t = this.data.attendance.find((p) => p.id === punchId);
    if (!t || t.kind === 'void') throw new PosError('السجل غير موجود');
    if (!reason.trim()) throw new PosError('اذكر سبب الإلغاء');
    const ts = this.now();
    const v: Punch = { id: uid(), kind: 'void', userId: t.userId, userName: t.userName, ts, bizDate: riyadhDate(ts), device: this.device, method: 'manual', target: t.id, by: me.name, reason, createdAt: ts };
    await this.write([['attendance', v]]);
  }
  photo(id?: string) { return id ? this.data.photos.find((p) => p.id === id) || this.photoCache.get(id) : undefined; }
  private photoCache = new Map<string, PunchPhoto>();
  /** reads a photo that is kept on disk only (on-device storage loads photos on demand) */
  async loadPhoto(id?: string): Promise<PunchPhoto | undefined> {
    if (!id) return undefined;
    const have = this.photo(id); if (have || !this.repo.get) return have;
    const p = await this.repo.get('photos', id).catch(() => undefined);
    if (p) this.photoCache.set(id, p);
    return p;
  }
  /** Deletes attendance photos older than the retention period (default 60 days). */
  async purgePhotos() {
    if (this.repo.readOnly) return 0;
    const days = this.settings.attendance.photoDays || 60;
    const cutoff = this.now() - days * 86400_000;
    if (this.repo.purgeOlder && this.repo.lazy?.includes('photos')) {
      const n = await this.repo.purgeOlder('photos', cutoff);
      this.data.photos = this.data.photos.filter((p) => p.ts >= cutoff);
      for (const [k, p] of this.photoCache) if (p.ts < cutoff) this.photoCache.delete(k);
      return n;
    }
    const old = this.data.photos.filter((p) => p.ts < cutoff);
    if (!old.length) return 0;
    for (const p of old) await this.repo.remove('photos', p.id);
    if (!this.repo.snapshot) this.data.photos = this.data.photos.filter((p) => p.ts >= cutoff);
    this.bump();
    return old.length;
  }

  // ---------- changes from the owner's phone ----------
  /** Turns a save on the owner's phone into change instructions, or null when it is not allowed from there. */
  private toRemote(items: [Coll, { id: string }][]): RemoteCmd[] | null {
    const u = this.me(); const ts = this.now();
    const base = { by: u.name, byId: u.id, dev: this.device, open: 1 as const, st: 'new' as const };
    const cmds: RemoteCmd[] = [];
    const opening = new Map<string, number>();
    for (const [c, r] of items) {
      if (c === 'movements') { const m = r as Movement; if (m.type !== 'opening') return null; opening.set(m.pid, (opening.get(m.pid) || 0) + m.qty); }
      else if (c !== 'products' && c !== 'settings') return null;
    }
    for (const [c, r] of items) {
      if (c === 'settings') {
        const next = r as Settings; const cur = this.settings;
        const { categories: a, ...restNext } = next; const { categories: b, ...restCur } = { ...cur, id: 'main' };
        if (JSON.stringify(restNext) !== JSON.stringify(restCur)) return null; // only new categories may be added
        for (const name of a.filter((x) => !b.includes(x))) cmds.push({ ...base, id: uid(), ts, kind: 'category', name, label: `فئة جديدة «${name}»` });
      } else if (c === 'products') {
        const p = r as Product; const cur = this.product(p.id);
        if (!cur) {
          const { updatedAt, ...rec } = p;
          cmds.push({ ...base, id: uid(), ts, kind: 'product', pid: p.id, isNew: true, patch: rec, opening: opening.get(p.id) || undefined, label: `منتج جديد «${p.name}» بسعر ${fmt(p.price)}` });
          continue;
        }
        const diff: Partial<Product> = {};
        for (const k of new Set([...Object.keys(p), ...Object.keys(cur)]) as Set<keyof Product>) {
          if (k === 'updatedAt' || k === 'cost') continue; // cost follows purchases on the tablet
          if (JSON.stringify(p[k]) !== JSON.stringify(cur[k])) (diff as any)[k] = p[k] ?? null;
        }
        if (!Object.keys(diff).length) continue;
        const label = diff.price !== undefined ? `سعر «${cur.name}» ${fmt(cur.price)} ← ${fmt(p.price)}`
          : diff.active === false ? `أرشفة «${cur.name}»` : diff.active === true ? `إعادة تفعيل «${cur.name}»` : `تعديل «${p.name}»`;
        cmds.push({ ...base, id: uid(), ts, kind: 'product', pid: p.id, patch: diff, label });
      }
    }
    return cmds;
  }

  /**
   * The tablet applies a change sent from the owner's phone. It runs even while the till is locked,
   * so it checks the change itself rather than who is signed in.
   */
  async applyRemote(c: RemoteCmd) {
    const ts = this.now();
    if (c.kind === 'category') {
      const n = (c.name || '').replace(/\s+/g, ' ').trim();
      if (!n) throw new PosError('اسم الفئة فارغ');
      if (this.settings.categories.some((x) => normAr(x) === normAr(n))) return;
      await this.write([['settings', { ...this.settings, id: 'main', categories: [...this.settings.categories, n] } as Settings]]);
      return;
    }
    const cur = c.pid ? this.product(c.pid) : undefined;
    if (!cur && !c.isNew) throw new PosError('المنتج غير موجود في المحل');
    const patch = Object.fromEntries(Object.entries(c.patch || {}).map(([k, v]) => [k, v === null ? undefined : v]));
    const rec = { ...(cur || {}), ...patch, id: c.pid!, updatedAt: ts } as Product;
    if (!rec.name?.trim()) throw new PosError('اسم المنتج فارغ');
    if (!(Number.isInteger(rec.price) && rec.price >= 0)) throw new PosError('سعر غير صحيح');
    if (rec.unit !== 'kg' && rec.unit !== 'pc') throw new PosError('وحدة غير صحيحة');
    for (const b of rec.barcodes || []) {
      const dup = this.data.products.find((x) => x.id !== rec.id && x.active && x.barcodes.includes(b));
      if (dup) throw new PosError(`الباركود ${b} مستخدم للمنتج «${dup.name}» في المحل`);
    }
    const items: [Coll, { id: string }][] = [['products', rec]];
    if (!cur && c.opening) items.push(['movements', { id: 'op-' + c.id, pid: rec.id, ts, bizDate: riyadhDate(ts), qty: c.opening, type: 'opening', unitCost: rec.cost || 0, reason: 'رصيد افتتاحي (من جوال المالك)', userId: c.byId, userName: c.by } as Movement]);
    await this.write(items);
  }

  // ---------- removals log ----------
  /**
   * Records items taken off an invoice before payment (or a whole invoice cancelled) for the owner's review.
   * Nothing is blocked: the cashier works as before, the owner sees who removed what, when and its value.
   */
  logCartChange(kind: AuditEvent['kind'], lines: { pid: string; qty: number }[], cart?: string) {
    const u = this.user; if (!u) return;
    const ls = lines.filter((l) => l.qty > 0).map((l) => {
      const p = this.product(l.pid);
      return { pid: l.pid, name: p?.name || '؟', qty: l.qty, value: p ? lineAmount(p.price, l.qty) : 0 };
    });
    if (!ls.length) return;
    const ts = this.now();
    const e: AuditEvent = {
      id: uid(), ts, bizDate: riyadhDate(ts), device: this.device, kind, userId: u.id, userName: u.name,
      shiftId: this.currentShift()?.id, cart, lines: ls, value: ls.reduce((a, l) => a + l.value, 0),
    };
    this.writeQuiet([['audit', e]]).catch(() => {});
  }

  /** A replacement tablet takes the shop's records from the cloud (only on a device not yet set up). */
  async restoreFromCloud(data: DataSet) {
    if (this.settings.setupDone) throw new PosError('هذا الجهاز مُعدّ مسبقاً');
    if (!data.settings?.[0]) throw new PosError('لا توجد بيانات لهذا الحساب في السحابة');
    const items: [Coll, { id: string }][] = [];
    for (const c of Object.keys(data) as Coll[]) for (const r of (data[c] as { id: string }[]) || []) items.push([c, r]);
    await this.write(items);
    return items.length;
  }

  // ---------- backup ----------
  exportAll() { return JSON.stringify({ app: 'souq-pos', version: 1, exportedAt: this.now(), data: this.data }); }
  async restoreAll(json: string) {
    this.require('owner');
    const obj = JSON.parse(json);
    if (obj?.app !== 'souq-pos' || !obj.data) throw new PosError('ملف النسخة الاحتياطية غير صالح');
    const items: [Coll, { id: string }][] = [];
    for (const c of Object.keys(obj.data) as Coll[]) for (const r of obj.data[c] || []) {
      // never overwrite an issued document that already exists
      if ((c === 'sales' || c === 'refunds') && (this.data[c] as { id: string }[]).some((x) => x.id === r.id)) continue;
      items.push([c, r]);
    }
    await this.write(items);
    return items.length;
  }
}

export { vatFromGross };
