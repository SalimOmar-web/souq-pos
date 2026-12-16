// What the shop needs from a cloud database, so Firebase can be swapped for a test double (or another provider).
// Paths are relative to the signed-in account's own store: stores/<uid>/<path>.
import { BUCKETED, type Coll } from '../core/types';

export interface CloudUser { uid: string; email: string }
export type WriteOp =
  | { t: 'set'; path: string; data: any }
  /** adds records to an append-only day document, creating it with `fields` if needed */
  | { t: 'append'; path: string; items: any[]; fields: Record<string, unknown> }
  | { t: 'del'; path: string };
export interface Range { field: string; gte?: string | number; lt?: string | number }
export interface Change { id: string; data: any | null } // null = removed

export interface CloudBackend {
  currentUser(): CloudUser | null;
  /** resolves once a saved sign-in has been restored (or not) */
  ready(): Promise<CloudUser | null>;
  signIn(email: string, password: string): Promise<CloudUser>;
  signUp(email: string, password: string): Promise<CloudUser>;
  resetPassword(email: string): Promise<void>;
  signOut(): Promise<void>;
  /** all-or-nothing */
  commit(ops: WriteOp[]): Promise<void>;
  list(coll: string, range?: Range): Promise<{ id: string; data: any }[]>;
  get(path: string): Promise<any | undefined>;
  watch(coll: string, range: Range | undefined, cb: (changes: Change[]) => void, onError: (e: unknown) => void): () => void;
}

/** what goes to the cloud: everything except the scanner diagnostics log */
export const CLOUD_COLLS = (c: Coll) => c !== 'scans';
/** append-only records, packed by day and device; the security rules forbid shortening or deleting them */
export const APPEND: Coll[] = BUCKETED.filter((c) => c !== 'scans');
export const isAppend = (c: Coll) => APPEND.includes(c);

/** Arabic message for a cloud error */
export function cloudError(e: any): string {
  const code = String(e?.code || '');
  const msg = String(e?.message || e || '');
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(code)) return 'البريد أو كلمة المرور غير صحيحة';
  if (code.includes('email-already-in-use')) return 'هذا البريد مسجّل من قبل — استخدم «لدي حساب»';
  if (code.includes('weak-password')) return 'كلمة المرور قصيرة — 6 أحرف على الأقل';
  if (code.includes('invalid-email')) return 'البريد الإلكتروني غير صحيح';
  if (code.includes('too-many-requests')) return 'محاولات كثيرة — انتظر قليلاً ثم أعد المحاولة';
  if (code.includes('network-request-failed') || code === 'unavailable' || /offline|network/i.test(msg)) return 'لا يوجد اتصال بالإنترنت';
  if (code.includes('permission-denied')) return 'رفضت السحابة الطلب — تأكد من نشر قواعد الأمان';
  if (code.includes('operation-not-allowed')) return 'تسجيل الدخول بالبريد غير مفعّل في Firebase';
  if (code.includes('unauthorized-domain')) return 'عنوان التطبيق غير مضاف في Firebase (Authorized domains)';
  if (code.includes('api-key') || /API key not valid/i.test(msg)) return 'مفتاح Firebase غير صحيح — أرسل صورة إعدادات التطبيق من جديد';
  if (/database .*does not exist|not-found/i.test(code + ' ' + msg)) return 'قاعدة البيانات غير منشأة — Firebase: Firestore ← Create database';
  if (code.includes('configuration-not-found')) return 'تسجيل الدخول غير مفعّل — Firebase: Authentication ← Get started'
    ;
  return msg.slice(0, 160) || 'خطأ غير معروف';
}
export const isSizeError = (e: any) => /maximum allowed size|exceeds.*size|too large/i.test(String(e?.message || e));
