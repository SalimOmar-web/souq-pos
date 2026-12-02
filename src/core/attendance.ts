// Attendance rules: pairing clock-ins with clock-outs, shift windows in Riyadh time (shifts may end after
// midnight), lateness, early leave, daily overtime against the legal standard, and missed clock-outs.
import type { AttendanceSettings, Punch, User } from './types';
import { addDays } from './util';

const RIYADH_OFFSET_MS = 3 * 3600_000; // UTC+3, no daylight saving
export const STALE_OPEN_MS = 20 * 3600_000; // an 'in' older than this without an 'out' is a missed clock-out

/** Start and end (UTC ms) of the scheduled shift that begins on `bizDate` (yyyy-mm-dd, Riyadh). */
export function shiftWindow(bizDate: string, start: string, end: string) {
  const [y, m, d] = bizDate.split('-').map(Number);
  const at = (hhmm: string, dayShift = 0) => {
    const [h, mi] = hhmm.split(':').map(Number);
    return Date.UTC(y, m - 1, d + dayShift, h, mi) - RIYADH_OFFSET_MS;
  };
  const s = at(start);
  let e = at(end);
  if (e <= s) e = at(end, 1); // e.g. 13:00 → 00:00 ends the next day
  return { start: s, end: e };
}
export const shiftMinutes = (start: string, end: string) => {
  const w = shiftWindow('2026-01-01', start, end);
  return Math.round((w.end - w.start) / 60000);
};

export interface Session {
  userId: string; userName: string; bizDate: string;
  inP?: Punch; outP?: Punch;
  minutes: number; // worked minutes (0 while open or incomplete)
  lateMin: number; earlyMin: number;
  open: boolean; // currently clocked in
  missingOut: boolean; missingIn: boolean;
  schedStart: number; schedEnd: number;
}

export function userShift(u: User | undefined, st: AttendanceSettings) {
  return { start: u?.shiftStart || st.shiftStart, end: u?.shiftEnd || st.shiftEnd };
}

/** Punches that still count: voids remove their target, and void records themselves are not punches. */
export function livePunches(all: Punch[]) {
  const voided = new Set(all.filter((p) => p.kind === 'void').map((p) => p.target));
  return all.filter((p) => p.kind !== 'void' && !voided.has(p.id));
}

export function buildSessions(all: Punch[], users: User[], st: AttendanceSettings, now: number): Session[] {
  const byUser = new Map<string, Punch[]>();
  for (const p of livePunches(all)) {
    const a = byUser.get(p.userId) || []; a.push(p); byUser.set(p.userId, a);
  }
  const out: Session[] = [];
  for (const [userId, list] of byUser) {
    list.sort((a, b) => a.ts - b.ts || a.createdAt - b.createdAt);
    const u = users.find((x) => x.id === userId);
    const sh = userShift(u, st);
    const make = (p: Punch, bizDate: string): Session => {
      const w = shiftWindow(bizDate, sh.start, sh.end);
      return { userId, userName: u?.name || p.userName, bizDate, minutes: 0, lateMin: 0, earlyMin: 0, open: false, missingOut: false, missingIn: false, schedStart: w.start, schedEnd: w.end };
    };
    let cur: Session | null = null;
    for (const p of list) {
      if (p.kind === 'in') {
        if (cur) { cur.missingOut = true; out.push(cur); }
        cur = make(p, p.bizDate);
        cur.inP = p;
        const graceEnd = cur.schedStart + st.graceMin * 60000;
        cur.lateMin = p.ts > graceEnd && p.ts < cur.schedEnd ? Math.round((p.ts - cur.schedStart) / 60000) : 0;
      } else if (p.kind === 'out') {
        if (cur && p.ts - cur.inP!.ts <= STALE_OPEN_MS + 6 * 3600_000) {
          cur.outP = p;
          cur.minutes = Math.max(0, Math.round((p.ts - cur.inP!.ts) / 60000));
          const graceStart = cur.schedEnd - st.graceMin * 60000;
          cur.earlyMin = p.ts < graceStart && p.ts > cur.schedStart ? Math.round((cur.schedEnd - p.ts) / 60000) : 0;
          out.push(cur); cur = null;
        } else {
          if (cur) { cur.missingOut = true; out.push(cur); cur = null; }
          const s = make(p, p.bizDate); s.outP = p; s.missingIn = true; out.push(s);
        }
      }
    }
    if (cur) {
      if (now - cur.inP!.ts > STALE_OPEN_MS) cur.missingOut = true; else cur.open = true;
      out.push(cur);
    }
  }
  return out.sort((a, b) => (b.inP?.ts ?? b.outP!.ts) - (a.inP?.ts ?? a.outP!.ts));
}

/** What the next scan for this employee should record. */
export function nextKind(all: Punch[], userId: string, now: number): 'in' | 'out' {
  const mine = livePunches(all).filter((p) => p.userId === userId).sort((a, b) => b.ts - a.ts);
  const last = mine[0];
  return last && last.kind === 'in' && now - last.ts <= STALE_OPEN_MS ? 'out' : 'in';
}

export interface DaySummary { userId: string; bizDate: string; minutes: number; overtimeMin: number }
export interface UserSummary {
  userId: string; userName: string; days: number; minutes: number; overtimeMin: number;
  lateCount: number; lateMin: number; earlyCount: number; earlyMin: number; missing: number; weeksOver: number;
}

/** Daily standard: 8 h (6 h in Ramadan); weekly standard 48 h (36 h in Ramadan). */
export const dailyLimitMin = (st: AttendanceSettings) => (st.ramadan ? 6 : 8) * 60;
export const weeklyLimitMin = (st: AttendanceSettings) => (st.ramadan ? 36 : 48) * 60;

export function summarize(sessions: Session[], st: AttendanceSettings, from: string, to: string): UserSummary[] {
  const inRange = sessions.filter((s) => s.bizDate >= from && s.bizDate <= to);
  const days = new Map<string, DaySummary>();
  for (const s of inRange) {
    const k = s.userId + '|' + s.bizDate;
    const d = days.get(k) || { userId: s.userId, bizDate: s.bizDate, minutes: 0, overtimeMin: 0 };
    d.minutes += s.minutes; days.set(k, d);
  }
  for (const d of days.values()) d.overtimeMin = Math.max(0, d.minutes - dailyLimitMin(st));
  const weeks = new Map<string, number>(); // user|week-start(Sunday) → minutes
  for (const d of days.values()) {
    const dow = new Date(d.bizDate + 'T12:00:00Z').getUTCDay();
    const k = d.userId + '|' + addDays(d.bizDate, -dow);
    weeks.set(k, (weeks.get(k) || 0) + d.minutes);
  }
  const res = new Map<string, UserSummary>();
  for (const s of inRange) {
    const r = res.get(s.userId) || { userId: s.userId, userName: s.userName, days: 0, minutes: 0, overtimeMin: 0, lateCount: 0, lateMin: 0, earlyCount: 0, earlyMin: 0, missing: 0, weeksOver: 0 };
    r.minutes += s.minutes;
    if (s.lateMin) { r.lateCount++; r.lateMin += s.lateMin; }
    if (s.earlyMin) { r.earlyCount++; r.earlyMin += s.earlyMin; }
    if (s.missingOut || s.missingIn) r.missing++;
    res.set(s.userId, r);
  }
  for (const d of days.values()) { const r = res.get(d.userId)!; if (d.minutes > 0) r.days++; r.overtimeMin += d.overtimeMin; }
  for (const [k, m] of weeks) { const r = res.get(k.split('|')[0]); if (r && m > weeklyLimitMin(st)) r.weeksOver++; }
  return Array.from(res.values()).sort((a, b) => a.userName.localeCompare(b.userName));
}

export const fmtMin = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
/** shift length for sentences: 660 → "11", 630 → "10:30" */
export const fmtHours = (m: number) => (m % 60 ? fmtMin(m) : String(m / 60));
