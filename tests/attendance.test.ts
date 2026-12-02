import { describe, expect, it } from 'vitest';
import { buildSessions, shiftMinutes, shiftWindow, summarize } from '../src/core/attendance';
import { MemoryRepo } from '../src/core/repo';
import { PosStore } from '../src/core/store';
import { uid } from '../src/core/util';

const R = (iso: string) => Date.parse(iso + '+03:00'); // Riyadh local time → ms

async function shop(start = '2026-12-01T09:00') {
  let t = R(start);
  const s = await new PosStore(new MemoryRepo(), 'A', () => t).init();
  await s.setup({ storeName: 'م' , vatRegistered: false }, { name: 'المالك', pin: '1234' });
  const staff = await s.saveUser({ id: uid(), name: 'أحمد', role: 'staff', active: true }, '5555');
  const cashier = await s.saveUser({ id: uid(), name: 'سالم', role: 'cashier', active: true }, '7777');
  return { s, staff, cashier, at: (iso: string) => { t = R(iso); } };
}

describe('shift window', () => {
  it('13:00 → 00:00 ends after midnight and lasts 11 hours', () => {
    const w = shiftWindow('2026-12-02', '13:00', '00:00');
    expect(new Date(w.start).toISOString()).toBe('2026-12-02T10:00:00.000Z');
    expect(new Date(w.end).toISOString()).toBe('2026-12-02T21:00:00.000Z');
    expect(shiftMinutes('13:00', '00:00')).toBe(660);
  });
});

describe('clocking in and out', () => {
  it('badges are unique, staff cannot use the till, and a PIN identifies the employee', async () => {
    const { s, staff, cashier } = await shop();
    expect(staff.badge).toMatch(/^99\d{8}$/);
    expect(staff.badge).not.toBe(cashier.badge);
    const arabicDigits = staff.badge!.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
    expect(s.userByBadge(arabicDigits)?.id).toBe(staff.id);
    expect((await s.userByPin('5555'))?.id).toBe(staff.id);
    expect(await s.login(staff.id, '5555')).toBe(false);
    expect(await s.approver('5555', 'cashier')).toBeNull();
  });

  it('on time in, double scan ignored, out after midnight: 11h05 worked, 3h05 overtime', async () => {
    const { s, staff, at } = await shop();
    at('2026-12-02T13:05');
    const a = await s.punch(staff, 'badge', 'data:image/jpeg;base64,AAA');
    expect(a.punch.kind).toBe('in'); expect(a.punch.photoId).toBeTruthy();
    at('2026-12-02T13:06');
    expect((await s.punch(staff, 'badge', null)).duplicate).toBe(true);
    at('2026-12-03T00:10');
    const b = await s.punch(staff, 'pin', null);
    expect(b.punch.kind).toBe('out'); expect(b.punch.noPhoto).toBe(true);
    const ses = buildSessions(s.data.attendance, s.data.users, s.settings.attendance, R('2026-12-03T01:00'));
    expect(ses).toHaveLength(1);
    expect(ses[0]).toMatchObject({ bizDate: '2026-12-02', minutes: 665, lateMin: 0, earlyMin: 0, open: false, missingOut: false });
    const sum = summarize(ses, s.settings.attendance, '2026-12-02', '2026-12-02')[0];
    expect(sum).toMatchObject({ days: 1, minutes: 665, overtimeMin: 185, lateCount: 0 });
  });

  it('flags late arrival after the 10-minute grace and early leave', async () => {
    const { s, staff, at } = await shop();
    at('2026-12-02T13:25'); await s.punch(staff, 'badge', null);
    at('2026-12-02T23:00'); await s.punch(staff, 'badge', null);
    const [x] = buildSessions(s.data.attendance, s.data.users, s.settings.attendance, R('2026-12-03T01:00'));
    expect(x.lateMin).toBe(25); expect(x.earlyMin).toBe(60); expect(x.minutes).toBe(575);
  });

  it('missed clock-out is flagged, then fixed by a supervisor with a reason; a wrong punch can be voided', async () => {
    const { s, staff, at } = await shop();
    at('2026-12-02T13:00'); await s.punch(staff, 'badge', null);
    at('2026-12-03T12:58'); const second = await s.punch(staff, 'badge', null); // forgot to clock out yesterday
    expect(second.punch.kind).toBe('in');
    let ses = buildSessions(s.data.attendance, s.data.users, s.settings.attendance, R('2026-12-03T13:30'));
    expect(ses.find((x) => x.bizDate === '2026-12-02')!.missingOut).toBe(true);
    expect(ses.find((x) => x.bizDate === '2026-12-03')!.open).toBe(true);
    s.logout();
    await expect(s.manualPunch(staff.id, 'out', R('2026-12-03T00:00'), 'نسي التسجيل')).rejects.toThrow(); // nobody logged in
    await s.login(s.data.users.find((u) => u.role === 'owner')!.id, '1234');
    await expect(s.manualPunch(staff.id, 'out', R('2026-12-03T00:00'), '')).rejects.toThrow();
    await s.manualPunch(staff.id, 'out', R('2026-12-03T00:00'), 'نسي تسجيل الانصراف');
    ses = buildSessions(s.data.attendance, s.data.users, s.settings.attendance, R('2026-12-03T13:30'));
    const d1 = ses.find((x) => x.bizDate === '2026-12-02')!;
    expect(d1).toMatchObject({ minutes: 660, missingOut: false });
    expect(d1.outP!.by).toBe('المالك');
    await s.voidPunch(second.punch.id, 'تسجيل بالخطأ');
    ses = buildSessions(s.data.attendance, s.data.users, s.settings.attendance, R('2026-12-03T13:30'));
    expect(ses.some((x) => x.bizDate === '2026-12-03')).toBe(false);
    expect(s.data.attendance.some((p) => p.id === second.punch.id)).toBe(true); // original kept on record
  });

  it('Ramadan uses the 6-hour day; weeks over 48 hours are counted', async () => {
    const { s, staff, at } = await shop('2026-11-29T09:00');
    for (let d = 29; d <= 33; d++) { // Sun 29 Nov → Thu 3 Dec, 11 h each = 55 h
      const day = d <= 30 ? `2026-11-${d}` : `2026-12-0${d - 30}`;
      at(`${day}T13:00`); await s.punch(staff, 'badge', null);
      at(`${day}T23:59`); await s.punch(staff, 'badge', null);
    }
    const st = s.settings.attendance;
    const ses = buildSessions(s.data.attendance, s.data.users, st, R('2026-12-04T09:00'));
    const sum = summarize(ses, st, '2026-11-29', '2026-12-03')[0];
    expect(sum.days).toBe(5); expect(sum.weeksOver).toBe(1); expect(sum.overtimeMin).toBe(5 * (659 - 480));
    const ram = summarize(ses, { ...st, ramadan: true }, '2026-11-29', '2026-12-03')[0];
    expect(ram.overtimeMin).toBe(5 * (659 - 360));
  });

  it('deletes photos after 60 days and keeps the attendance record', async () => {
    const { s, staff, at } = await shop();
    at('2026-10-01T13:00'); await s.punch(staff, 'badge', 'data:image/jpeg;base64,OLD');
    at('2026-11-30T13:00'); await s.punch(staff, 'badge', 'data:image/jpeg;base64,NEW');
    at('2026-12-02T09:00');
    expect(await s.purgePhotos()).toBe(1);
    expect(s.data.photos.map((p) => p.data)).toEqual(['data:image/jpeg;base64,NEW']);
    expect(s.data.attendance.filter((p) => p.kind !== 'void')).toHaveLength(2);
  });
});
