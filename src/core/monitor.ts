// The owner's view of the shop: today at a glance, who is on shift, and anything worth a second look.
import { buildSessions, type Session } from './attendance';
import { fmt } from './money';
import { CARD_METHODS, type PosStore } from './store';
import type { Sale, Shift } from './types';
import { addDays, riyadhDate } from './util';

export type Tone = 'bad' | 'warn' | 'info';
export interface Alert { ts: number; kind: 'variance' | 'refund' | 'removal' | 'clear' | 'payout' | 'discount' | 'late'; tone: Tone; who: string; text: string }
export interface UserDay { userId: string; name: string; invoices: number; gross: number; refunds: number; refundAmt: number; removals: number; removedValue: number; discounts: number }

const sar = (h: number) => `${fmt(h)} ر.س`;
const disc = (s: Sale) => s.orderDisc + s.lines.reduce((a, l) => a + (l.disc || 0), 0);

export function buildMonitor(s: PosStore, now: number, alertDays = 7) {
  const d = s.data; const today = riyadhDate(now); const from = addDays(today, -(alertDays - 1));
  const sales = d.sales.filter((x) => x.bizDate === today);
  const refunds = d.refunds.filter((x) => x.bizDate === today);
  const audit = d.audit.filter((x) => x.bizDate === today);
  let cash = 0, card = 0;
  for (const x of sales) for (const p of x.payments) { if (p.method === 'cash') cash += p.amount; else if (CARD_METHODS.includes(p.method)) card += p.amount; }
  const gross = sales.reduce((a, x) => a + x.total, 0);
  const refundAmt = refunds.reduce((a, x) => a + x.total, 0);

  // per cashier, today
  const users = new Map<string, UserDay>();
  const u = (id: string, name: string) => { let e = users.get(id); if (!e) { e = { userId: id, name, invoices: 0, gross: 0, refunds: 0, refundAmt: 0, removals: 0, removedValue: 0, discounts: 0 }; users.set(id, e); } return e; };
  for (const x of sales) { const e = u(x.userId, x.userName); e.invoices++; e.gross += x.total; e.discounts += disc(x); }
  for (const x of refunds) { const e = u(x.userId, x.userName); e.refunds++; e.refundAmt += x.total; }
  for (const x of audit) { const e = u(x.userId, x.userName); e.removals++; e.removedValue += x.value; }

  // shifts open now, on any device
  const open = d.shifts.filter((x) => !x.closedAt).sort((a, b) => b.openedAt - a.openedAt).map((sh) => ({ sh, sum: s.shiftSummary(sh) }));

  // last 7 days, net of refunds
  const week: { day: string; net: number; invoices: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const day = addDays(today, -i);
    week.push({ day, net: d.sales.filter((x) => x.bizDate === day).reduce((a, x) => a + x.total, 0) - d.refunds.filter((x) => x.bizDate === day).reduce((a, x) => a + x.total, 0), invoices: d.sales.filter((x) => x.bizDate === day).length });
  }

  // things worth a second look
  const alerts: Alert[] = [];
  for (const sh of d.shifts as Shift[]) {
    if (!sh.closedAt || riyadhDate(sh.closedAt) < from || !sh.variance) continue;
    alerts.push({ ts: sh.closedAt, kind: 'variance', tone: sh.variance < 0 ? 'bad' : 'warn', who: sh.userName, text: `${sh.variance < 0 ? 'عجز' : 'زيادة'} ${sar(Math.abs(sh.variance))} عند إغلاق الوردية (المتوقع ${sar(sh.expected || 0)}، المعدود ${sar(sh.counted || 0)})` });
  }
  for (const r of d.refunds) if (r.bizDate >= from) alerts.push({ ts: r.ts, kind: 'refund', tone: 'warn', who: r.userName, text: `أرجع ${sar(r.total)} ${r.method === 'cash' ? 'نقداً' : 'على البطاقة'} من الفاتورة ${r.saleNo}${r.reason ? ` — ${r.reason}` : ''}${r.approvedBy ? ` (باعتماد ${r.approvedBy})` : ''}` });
  for (const a of d.audit) {
    if (a.bizDate < from) continue;
    const names = a.lines.map((l) => l.name).join('، ');
    alerts.push(a.kind === 'clear'
      ? { ts: a.ts, kind: 'clear', tone: 'warn', who: a.userName, text: `ألغى فاتورة قبل الدفع: ${a.lines.length} ${a.lines.length > 2 ? 'أصناف' : 'صنف'} بقيمة ${sar(a.value)} (${names})` }
      : { ts: a.ts, kind: 'removal', tone: 'warn', who: a.userName, text: `${a.kind === 'remove' ? 'حذف' : 'أنقص'} «${names}» من الفاتورة قبل الدفع (${sar(a.value)})` });
  }
  for (const m of d.cashMoves) if (m.bizDate >= from && m.kind === 'out') alerts.push({ ts: m.ts, kind: 'payout', tone: 'info', who: m.userName, text: `صرف ${sar(m.amount)} من الصندوق — ${m.reason || 'بدون سبب'}` });
  for (const x of d.sales) { const v = disc(x); if (x.bizDate >= from && v > 0) alerts.push({ ts: x.ts, kind: 'discount', tone: 'info', who: x.userName, text: `خصم ${sar(v)} على الفاتورة ${x.no} (${sar(x.total)} بعد الخصم)` }); }
  let sessions: Session[] = [];
  try { sessions = buildSessions(d.attendance, d.users, s.settings.attendance, now); } catch { /* attendance off or empty */ }
  for (const ss of sessions) if (ss.bizDate >= from && ss.lateMin > 0 && ss.inP) alerts.push({ ts: ss.inP.ts, kind: 'late', tone: 'warn', who: ss.userName, text: `تأخر ${ss.lateMin} دقيقة عن بداية الوردية` });
  alerts.sort((a, b) => b.ts - a.ts);

  return {
    today, gross, refundAmt, net: gross - refundAmt, invoices: sales.length, avg: sales.length ? Math.round(gross / sales.length) : 0,
    cash, card, refunds: refunds.length, removals: audit.length, removedValue: audit.reduce((a, x) => a + x.value, 0),
    byUser: [...users.values()].sort((a, b) => b.gross - a.gross),
    open, week, alerts: alerts.slice(0, 80),
    attendance: sessions.filter((x) => x.bizDate === today || x.open).sort((a, b) => (a.inP?.ts || 0) - (b.inP?.ts || 0)),
    latest: [...d.sales].sort((a, b) => b.ts - a.ts).slice(0, 12),
  };
}
export type Monitor = ReturnType<typeof buildMonitor>;
