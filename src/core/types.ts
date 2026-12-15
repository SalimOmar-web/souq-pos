import type { VatCat } from './money';

export type Unit = 'pc' | 'kg';
export type Role = 'staff' | 'cashier' | 'supervisor' | 'owner'; // staff = attendance only, no till access
export type PayMethod = 'cash' | 'mada' | 'visa' | 'mc' | 'applepay' | 'other';

export interface Product {
  id: string; name: string; nameEn?: string; category: string; unit: Unit;
  price: number; // halalas per piece / per kg, VAT-inclusive
  cost: number; // moving weighted average cost per piece / per kg (excl. VAT)
  barcodes: string[]; sku?: string; plu?: string; vat: VatCat;
  minStock?: number; // milli
  fav?: boolean; active: boolean; updatedAt: number;
  /** place on the sale screen, set by «ترتيب الأصناف»; lower comes first */
  pos?: number;
  /** used to make the shop's own products and never sold at the till: an ingredient, or packaging (bag, sticker, printing) */
  kind?: 'material' | 'packaging';
}

export interface SaleLine {
  pid: string; name: string; unit: Unit; vat: VatCat; price: number; qty: number;
  disc: number; gross: number; vatAmt: number; cost: number; // cost = total cost of the line (halalas)
  /** added from the suggestions shown before payment */
  sug?: boolean;
}
/** sm/sf = Saudi male/female, nm/nf = non-Saudi male/female */
export type Seg = 'sm' | 'sf' | 'nm' | 'nf';
export type AgeBand = 'y' | 'a' | 's';
export interface Payment { method: PayMethod; amount: number; ref?: string; approval?: string }
export interface Sale {
  id: string; no: string; device: string; ts: number; bizDate: string; shiftId: string;
  userId: string; userName: string; lines: SaleLine[]; subtotal: number; orderDisc: number;
  total: number; vat: number; net: number; payments: Payment[]; tendered: number; change: number;
  taxInvoice: boolean; qr?: string; demo?: boolean; customer?: { name?: string; vatNo?: string };
  /** cashier's one-tap estimate of the customer, for sales analysis (absent = skipped) */
  seg?: Seg; age?: AgeBand;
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
export type MoveType = 'opening' | 'purchase' | 'count' | 'adjust' | 'waste' | 'transfer_out' | 'transfer_in'
  /** materials used by a production batch (negative), and what the batch made (positive) */
  | 'prod_out' | 'prod_in';
export interface Movement {
  id: string; pid: string; ts: number; bizDate: string; qty: number; type: MoveType;
  unitCost: number; ref?: string; reason?: string; userId: string; userName: string;
}
export interface Purchase {
  id: string; no: string; supplier: string; invoiceRef?: string; ts: number; bizDate: string;
  lines: { pid: string; name: string; qty: number; unitCost: number }[]; total: number; vatInput: number;
  paidBy: 'cash' | 'bank' | 'credit'; userId: string; userName: string;
  /** shipping, customs, printing plates, design…: spread over the lines by value and included in their unit cost and in `total` */
  extra?: number;
}
/**
 * A change made on the owner's phone, waiting for the shop's tablet to apply it.
 * Edits carry only the fields that changed, so they never undo what the tablet changed meanwhile.
 */
export interface RemoteCmd {
  id: string; ts: number; by: string; byId: string; dev: string; label: string;
  /** 1 while waiting for the tablet (the tablet listens for these), 0 once handled */
  open: 1 | 0; st: 'new' | 'done' | 'failed'; appliedAt?: number; error?: string;
  kind: 'product' | 'category';
  pid?: string; patch?: Partial<Product>; isNew?: boolean; opening?: number;
  name?: string;
}
/** Items taken off an invoice before payment, or an invoice cancelled: kept for the owner's review. */
export interface AuditEvent {
  id: string; ts: number; bizDate: string; device: string; kind: 'remove' | 'reduce' | 'clear';
  userId: string; userName: string; shiftId?: string; cart?: string;
  lines: { pid: string; name: string; qty: number; value: number }[]; value: number; // value: halalas at list price
}
export interface ScanEvent { id: string; ts: number; device: string; userId: string; flow: 'sale' | 'count' | 'lookup'; code: string; pid?: string; cart?: string }
export interface User {
  id: string; name: string; role: Role; pinHash: string; active: boolean;
  badge?: string; // code printed on the attendance badge (barcode + QR)
  shiftStart?: string; shiftEnd?: string; // 'HH:MM' Riyadh time; empty = shop default
}
/** Attendance record. Never edited: corrections are new records ('void' cancels a punch, manual punches carry a reason). */
export interface Punch {
  id: string; kind: 'in' | 'out' | 'void'; userId: string; userName: string; ts: number; bizDate: string; device: string;
  method: 'badge' | 'pin' | 'camera' | 'manual';
  photoId?: string; noPhoto?: boolean;
  target?: string; by?: string; reason?: string; createdAt: number;
}
export interface PunchPhoto { id: string; punchId: string; userId: string; ts: number; data: string }
export interface AttendanceSettings {
  enabled: boolean; shiftStart: string; shiftEnd: string; graceMin: number;
  photo: boolean; photoDays: number; ramadan: boolean; notice: string;
}
export interface Settings {
  id: 'main'; setupDone: boolean; demo: boolean;
  storeName: string; storeNameEn: string; vatNo: string; crNo: string; address: string; phone: string;
  vatRegistered: boolean; vatRate: number; // basis points
  footer: string; returnPolicy: string; receiptWidth: 58 | 80;
  /** print the return and exchange policy on receipts (off unless switched on) */
  returnPolicyOn?: boolean;
  /** suggest products to the customer before payment (on unless switched off) */
  suggestOff?: boolean;
  maxCashierDiscPct: number;
  scale: { enabled: boolean; prefix: string; pluLen: number; valLen: number; mode: 'weight' | 'price' };
  categories: string[];
  attendance: AttendanceSettings;
}

/** How the shop makes one of its products. Quantities are milli-units, like stock. */
export interface RecipeLine {
  pid: string;
  /** ingredients: quantity for one batch. packaging (`pack`): quantity for each unit made (each bag, or each kg) */
  qty: number; pack?: boolean;
}
export interface RecipeCost { name: string; amount: number; per: 'batch' | 'unit' } // halalas, excl. VAT
export interface Recipe {
  id: string; pid: string; // the product it makes
  out: number; // milli-units one batch makes (20 bags = 20000; 5 kg = 5000)
  lines: RecipeLine[]; costs: RecipeCost[]; steps: string[];
  shelfDays?: number; note?: string; active: boolean; updatedAt: number;
}
export interface BatchUse { pid: string; name: string; unit: Unit; qty: number; unitCost: number; cost: number; pack?: boolean }
export interface BatchStep { name: string; at?: number; by?: string }
/** One production run. Open while it is being made; stock changes only when it is finished. */
export interface Batch {
  id: string; no: string; // lot number printed on the bags, e.g. L261214-1
  recipeId: string; pid: string; name: string; unit: Unit;
  status: 'open' | 'done' | 'void';
  startedAt: number; ts: number; bizDate: string; // ts/bizDate: when finished (when started while open)
  plan: number; out: number; // milli-units planned / made
  use: BatchUse[]; costs: { name: string; amount: number }[];
  cost: number; unitCost: number; // total halalas; per whole unit (per bag / per kg)
  expiry?: string; steps: BatchStep[]; note?: string;
  userId: string; userName: string; doneBy?: string;
  voidBy?: string; voidReason?: string; voidAt?: number;
}

export interface DataSet {
  settings: Settings[]; users: User[]; products: Product[]; sales: Sale[]; refunds: Refund[];
  shifts: Shift[]; cashMoves: CashMove[]; movements: Movement[]; purchases: Purchase[]; scans: ScanEvent[];
  attendance: Punch[]; photos: PunchPhoto[]; recipes: Recipe[]; batches: Batch[]; audit: AuditEvent[];
}
export type Coll = keyof DataSet;
export const COLLS: Coll[] = ['settings', 'users', 'products', 'sales', 'refunds', 'shifts', 'cashMoves', 'movements', 'purchases', 'scans', 'attendance', 'photos', 'recipes', 'batches', 'audit'];
/** append-only, high-volume collections: stored in per-device, per-day buckets in the cloud edition */
export const BUCKETED: Coll[] = ['sales', 'refunds', 'cashMoves', 'movements', 'scans', 'attendance', 'audit'];

export const defaultSettings = (): Settings => ({
  id: 'main', setupDone: false, demo: false, storeName: '', storeNameEn: '', vatNo: '', crNo: '', address: '', phone: '',
  vatRegistered: true, vatRate: 1500, footer: 'شكراً لزيارتكم', returnPolicy: 'الاستبدال والاسترجاع خلال 7 أيام مع الفاتورة، والمنتج بحالته الأصلية.',
  receiptWidth: 80, maxCashierDiscPct: 5,
  scale: { enabled: true, prefix: '2', pluLen: 5, valLen: 5, mode: 'weight' },
  categories: ['مكسرات', 'بهارات', 'قهوة', 'حلويات', 'أخرى'],
  attendance: defaultAttendance(),
});
export const defaultAttendance = (): AttendanceSettings => ({
  enabled: true, shiftStart: '13:00', shiftEnd: '00:00', graceMin: 10, photo: true, photoDays: 60, ramadan: false,
  notice: 'تُلتقط صورة عند تسجيل الحضور والانصراف للتحقق من الهوية فقط، ولا يُستخدم التعرف على الوجه، وتُحذف الصور تلقائياً بعد 60 يوماً.',
});
