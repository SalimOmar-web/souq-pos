import type { VatCat } from './money';

export type Unit = 'pc' | 'kg';
export type Role = 'cashier' | 'supervisor' | 'owner';
export type PayMethod = 'cash' | 'mada' | 'visa' | 'mc' | 'applepay' | 'other';

export interface Product {
  id: string; name: string; nameEn?: string; category: string; unit: Unit;
  price: number; // halalas per piece / per kg, VAT-inclusive
  cost: number; // moving weighted average cost per piece / per kg (excl. VAT)
  barcodes: string[]; sku?: string; plu?: string; vat: VatCat;
  minStock?: number; // milli
  fav?: boolean; active: boolean; updatedAt: number;
}

export interface SaleLine {
  pid: string; name: string; unit: Unit; vat: VatCat; price: number; qty: number;
  disc: number; gross: number; vatAmt: number; cost: number; // cost = total cost of the line (halalas)
}
export interface Payment { method: PayMethod; amount: number; ref?: string; approval?: string }
export interface Sale {
  id: string; no: string; device: string; ts: number; bizDate: string; shiftId: string;
  userId: string; userName: string; lines: SaleLine[]; subtotal: number; orderDisc: number;
  total: number; vat: number; net: number; payments: Payment[]; tendered: number; change: number;
  taxInvoice: boolean; qr?: string; demo?: boolean; customer?: { name?: string; vatNo?: string };
}
export interface RefundLine { idx: number; pid: string; name: string; unit: Unit; qty: number; gross: number; vatAmt: number; cost: number; restock: boolean }
export interface Refund {
  id: string; no: string; saleId: string; saleNo: string; device: string; ts: number; bizDate: string;
  shiftId: string; userId: string; userName: string; approvedBy?: string; lines: RefundLine[];
  total: number; vat: number; net: number; method: 'cash' | 'card'; reason: string; demo?: boolean;
}
export interface Shift {
  id: string; device: string; userId: string; userName: string; openedAt: number; bizDate: string; float: number;
  closedAt?: number; closedBy?: string; counted?: number; expected?: number; variance?: number; note?: string;
  cardSettled?: number; cardExpected?: number;
}
export interface CashMove { id: string; shiftId: string; ts: number; bizDate: string; kind: 'in' | 'out'; amount: number; reason: string; userId: string; userName: string }
export type MoveType = 'opening' | 'purchase' | 'count' | 'adjust' | 'waste' | 'transfer_out' | 'transfer_in';
export interface Movement {
  id: string; pid: string; ts: number; bizDate: string; qty: number; type: MoveType;
  unitCost: number; ref?: string; reason?: string; userId: string; userName: string;
}
export interface Purchase {
  id: string; no: string; supplier: string; invoiceRef?: string; ts: number; bizDate: string;
  lines: { pid: string; name: string; qty: number; unitCost: number }[]; total: number; vatInput: number;
  paidBy: 'cash' | 'bank' | 'credit'; userId: string; userName: string;
}
export interface ScanEvent { id: string; ts: number; device: string; userId: string; flow: 'sale' | 'count' | 'lookup'; code: string; pid?: string; cart?: string }
export interface User { id: string; name: string; role: Role; pinHash: string; active: boolean }
export interface Settings {
  id: 'main'; setupDone: boolean; demo: boolean;
  storeName: string; storeNameEn: string; vatNo: string; crNo: string; address: string; phone: string;
  vatRegistered: boolean; vatRate: number; // basis points
  footer: string; returnPolicy: string; receiptWidth: 58 | 80;
  maxCashierDiscPct: number;
  scale: { enabled: boolean; prefix: string; pluLen: number; valLen: number; mode: 'weight' | 'price' };
  categories: string[];
}

export interface DataSet {
  settings: Settings[]; users: User[]; products: Product[]; sales: Sale[]; refunds: Refund[];
  shifts: Shift[]; cashMoves: CashMove[]; movements: Movement[]; purchases: Purchase[]; scans: ScanEvent[];
}
export type Coll = keyof DataSet;
export const COLLS: Coll[] = ['settings', 'users', 'products', 'sales', 'refunds', 'shifts', 'cashMoves', 'movements', 'purchases', 'scans'];
/** append-only, high-volume collections: stored in per-device, per-day buckets in the cloud edition */
export const BUCKETED: Coll[] = ['sales', 'refunds', 'cashMoves', 'movements', 'scans'];

export const defaultSettings = (): Settings => ({
  id: 'main', setupDone: false, demo: false, storeName: '', storeNameEn: '', vatNo: '', crNo: '', address: '', phone: '',
  vatRegistered: true, vatRate: 1500, footer: 'شكراً لزيارتكم', returnPolicy: 'الاستبدال والاسترجاع خلال 7 أيام مع الفاتورة، والمنتج بحالته الأصلية.',
  receiptWidth: 80, maxCashierDiscPct: 5,
  scale: { enabled: true, prefix: '2', pluLen: 5, valLen: 5, mode: 'weight' },
  categories: ['مكسرات', 'بهارات', 'قهوة', 'حلويات', 'أخرى'],
});
