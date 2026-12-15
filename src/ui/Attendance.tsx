import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, Clock, Download, Plus, ScanBarcode, UserRound } from 'lucide-react';
import { buildSessions, fmtHours, fmtMin, shiftMinutes, summarize, userShift, type Session } from '../core/attendance';
import type { PosStore } from '../core/store';
import type { Punch, Role, Settings, User } from '../core/types';
import { addDays, csv, fmtClock, fmtTime, riyadhDate } from '../core/util';
import { hasLiveCamera, saveFile } from '../platform';
import { Empty, Field, Modal, PinPad, Stat, attempt, openDialog, toast, useStore } from './kit';
import { QrSvg, printNode } from './Receipt';
import { scanBarcode } from './Scanner';
import { code128Modules } from './code128';

export const ROLE_LABEL: Record<Role, string> = { owner: 'مالك', supervisor: 'مشرف', cashier: 'كاشير', staff: 'حضور فقط' };
const METHOD_AR: Record<Punch['method'], string> = { badge: 'بطاقة', pin: 'رقم سري', camera: 'كاميرا', manual: 'يدوي' };

// ================= clock-in / clock-out window =================
export function openAttendance(s: PosStore, preset?: User, method: Punch['method'] = 'badge') {
  if (!s.settings.attendance.enabled) { toast('الحضور والانصراف غير مفعّل — فعّله من الإعدادات', true); return; }
  if (document.querySelector('.kiosk')) return;
  openDialog<void>((close) => <KioskDlg s={s} preset={preset} method={method} close={close} />);
}

type Step = { k: 'id' } | { k: 'photo'; u: User; m: Punch['method'] } | { k: 'done'; u: User; punch: Punch; dup: boolean; ses?: Session };

function KioskDlg({ s, preset, method, close }: { s: PosStore; preset?: User; method: Punch['method']; close: () => void }) {
  const st = s.settings.attendance;
  const [step, setStep] = useState<Step>({ k: 'id' });
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);

  const record = async (u: User, m: Punch['method'], photo: string | null) => {
    const r = await attempt(() => s.punch(u, m, photo));
    if (!r) { setStep({ k: 'id' }); return; }
    const ses = buildSessions(s.data.attendance.filter((p) => p.userId === u.id), s.data.users, st, Date.now())
      .find((x) => x.inP?.id === r.punch.id || x.outP?.id === r.punch.id);
    navigator.vibrate?.(40);
    setStep({ k: 'done', u, punch: r.punch, dup: r.duplicate, ses });
  };
  const identified = (u: User | null, m: Punch['method']) => {
    if (!u) { setErr(m === 'pin' ? 'رقم سري غير صحيح' : 'البطاقة غير معروفة'); navigator.vibrate?.([60, 60, 60]); return; }
    setErr('');
    if (st.photo && hasLiveCamera()) setStep({ k: 'photo', u, m }); else record(u, m, null);
  };
  useEffect(() => { if (preset) identified(preset, method); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // barcode scanner (keyboard wedge) while this window is the top-most one
  useEffect(() => {
    if (step.k !== 'id') return;
    let buf = ''; let last = 0;
    const h = (e: KeyboardEvent) => {
      const overlays = document.querySelectorAll('.overlay');
      if (overlays[overlays.length - 1] !== box.current?.closest('.overlay')) return;
      const now = e.timeStamp || performance.now(); // when the key arrived, not when we got to it (busy moments must not split a scan) if (now - last > 80) buf = ''; last = now;
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); if (buf.length >= 4) identified(s.userByBadge(buf), 'badge'); buf = ''; return; }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  });
  useEffect(() => { if (step.k === 'done') { const t = setTimeout(close, 4500); return () => clearTimeout(t); } }, [step.k, close]);

  return (
    <Modal title="الحضور والانصراف" onClose={close}>
      <div className="kiosk" ref={box}>
        {step.k === 'id' && <>
          <div className="kiosk-hero"><ScanBarcode aria-hidden /><b>امسح بطاقتك بالقارئ</b><span className="muted">أو استخدم الكاميرا أو رقمك السري</span></div>
          <button className="btn block" onClick={async () => { const c = await scanBarcode({ facing: 'user', badge: true }); if (c) identified(s.userByBadge(c), 'camera'); }}><ScanBarcode className="ic" aria-hidden />مسح البطاقة بكاميرا التابلت</button>
          <PinPad keyboard={false} label="أو أدخل رقمك السري" onDone={async (pin) => identified(await s.userByPin(pin), 'pin')} />
          {err && <p className="err center">{err}</p>}
          {st.photo && <p className="hint center">{st.notice}</p>}
        </>}
        {step.k === 'photo' && <PhotoStep name={step.u.name} onDone={(img) => record(step.u, step.m, img)} />}
        {step.k === 'done' && <Done step={step} />}
      </div>
    </Modal>
  );
}

function PhotoStep({ name, onDone }: { name: string; onDone: (img: string | null) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [n, setN] = useState(3);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null; let stopped = false; let timer = 0;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
        if (stopped || !video.current) return;
        video.current.srcObject = stream; await video.current.play();
        let left = 3;
        timer = window.setInterval(() => {
          left--; setN(left);
          if (left > 0) return;
          clearInterval(timer);
          const v = video.current!; const w = 320; const h = Math.round((w * (v.videoHeight || 240)) / (v.videoWidth || 320));
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          c.getContext('2d')!.drawImage(v, 0, 0, w, h);
          const img = c.toDataURL('image/jpeg', 0.62);
          stream?.getTracks().forEach((t) => t.stop());
          onDone(img.length > 1000 ? img : null);
        }, 1000);
      } catch {
        setMsg('تعذّر فتح الكاميرا — سيُسجَّل بدون صورة');
        setTimeout(() => onDone(null), 1400);
      }
    })();
    return () => { stopped = true; clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="kiosk-photo">
      <p className="lead center">أهلاً <b>{name}</b> — انظر إلى الكاميرا</p>
      <div className="cam selfie"><video ref={video} playsInline muted />{n > 0 && !msg && <span className="countdown num">{n}</span>}</div>
      {msg && <p className="err center">{msg}</p>}
    </div>
  );
}

function Done({ step }: { step: Extract<Step, { k: 'done' }> }) {
  const { u, punch, dup, ses } = step;
  const inK = punch.kind === 'in';
  return (
    <div className={'kiosk-done ' + (inK ? 'in' : 'out')} role="status">
      <CircleCheck aria-hidden />
      <b className="kd-name">{u.name}</b>
      <span className="kd-kind">{dup ? 'تم تسجيلك قبل لحظات' : inK ? 'تم تسجيل الحضور' : 'تم تسجيل الانصراف'}</span>
      <span className="kd-time num">{fmtClock(punch.ts)}</span>
      {!dup && inK && ses && ses.lateMin > 0 && <span className="pill warn">تأخير {ses.lateMin} دقيقة</span>}
      {!dup && !inK && ses?.inP && <span className="pill">مدة العمل اليوم {fmtMin(ses.minutes)}</span>}
      {!dup && !inK && ses && ses.earlyMin > 0 && <span className="pill warn">خروج قبل نهاية الوردية بـ {ses.earlyMin} دقيقة</span>}
    </div>
  );
}

// ================= badge =================
export function Code128Svg({ value }: { value: string }) {
  const bars = code128Modules(value);
  let x = 0; const rects: JSX.Element[] = [];
  for (let i = 0; i < bars.length;) {
    let j = i; while (j < bars.length && bars[j] === bars[i]) j++;
    if (bars[i] === '1') rects.push(<rect key={i} x={i} y={0} width={j - i} height={40} />);
    i = j; x = j;
  }
  return <svg className="bc" data-bars={bars} viewBox={`0 0 ${x} 40`} preserveAspectRatio="none" role="img" aria-label={`باركود ${value}`}>{rects}</svg>;
}

export function BadgeCard({ u, st }: { u: User; st: Settings }) {
  return (
    <div className={'receipt badge-card w' + st.receiptWidth}>
      <div className="r-head"><b className="r-store">{st.storeName}</b><span>بطاقة الحضور والانصراف</span></div>
      <div className="r-title">{u.name}</div>
      <div className="bc-wrap"><Code128Svg value={u.badge || ''} /></div>
      <div className="center num" dir="ltr">{u.badge}</div>
      <div className="r-qr"><QrSvg text={u.badge || ''} /></div>
      <p className="r-policy">امسح البطاقة عند الحضور وعند الانصراف. البطاقة شخصية ولا تُعار.</p>
    </div>
  );
}
export const printBadge = (s: PosStore, u: User) =>
  printNode(<BadgeCard u={u} st={s.settings} />, s.settings.receiptWidth).then(() => toast('تم إرسال البطاقة للطابعة'), (e) => toast(e?.message || 'تعذّرت الطباعة', true));

// ================= report =================
type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'custom';

export function AttendanceScreen() {
  const s = useStore(); const st = s.settings.attendance;
  const today = riyadhDate(Date.now());
  const [preset, setPreset] = useState<Preset>('today');
  const [cf, setCf] = useState(addDays(today, -30)); const [ct, setCt] = useState(today);
  const dow = new Date(today + 'T12:00:00Z').getUTCDay();
  const [from, to] = preset === 'today' ? [today, today] : preset === 'yesterday' ? [addDays(today, -1), addDays(today, -1)]
    : preset === 'week' ? [addDays(today, -dow), today] : preset === 'month' ? [today.slice(0, 8) + '01', today] : [cf, ct];
  const sessions = useMemo(() => buildSessions(s.data.attendance, s.data.users, st, Date.now()), [s.getVersion(), st]);
  const inNow = sessions.filter((x) => x.open);
  const rows = sessions.filter((x) => x.bizDate >= from && x.bizDate <= to);
  const sum = summarize(sessions, st, from, to);
  const missing = rows.filter((x) => x.missingOut || x.missingIn).length;
  const shiftLen = shiftMinutes(st.shiftStart, st.shiftEnd);

  return (
    <div className="page">
      <div className="page-h"><h1>الحضور والانصراف</h1>
        <div className="row gap wrap">
          <button className="btn primary" onClick={() => openAttendance(s)}><Clock className="ic" aria-hidden />تسجيل حضور / انصراف</button>
          <button className="btn" onClick={() => openDialog<void>((c) => <ManualDlg close={c} />)}><Plus className="ic" aria-hidden />تسجيل يدوي</button>
          <button className="btn" onClick={() => exportCsv(s, rows, from, to)}><Download className="ic" aria-hidden />تصدير</button>
        </div>
      </div>
      {!st.enabled && <div className="note">الحضور والانصراف غير مفعّل. فعّله من الإعدادات.</div>}
      <p className="muted small">الوردية {st.shiftStart}–{st.shiftEnd} ({fmtHours(shiftLen)} ساعة) · مهلة التأخير {st.graceMin} دقيقة · اليوم القانوني {st.ramadan ? '6 ساعات (رمضان)' : '8 ساعات'}؛ ما زاد يظهر كعمل إضافي</p>

      <section className="card"><h2 className="sec">الموجودون الآن ({inNow.length})</h2>
        {inNow.length ? <div className="who-in">{inNow.map((x) => <div key={x.userId} className="who-chip"><Thumb s={s} p={x.inP} /><b>{x.userName}</b><span className="muted num">منذ {fmtClock(x.inP!.ts)}</span></div>)}</div>
          : <p className="muted">لا يوجد أحد مسجّل حضوره الآن.</p>}
      </section>

      <div className="page-h"><div className="seg wrap">{(['today', 'yesterday', 'week', 'month', 'custom'] as Preset[]).map((p) => <button key={p} className={preset === p ? 'on' : ''} onClick={() => setPreset(p)}>{{ today: 'اليوم', yesterday: 'أمس', week: 'هذا الأسبوع', month: 'هذا الشهر', custom: 'مخصص' }[p]}</button>)}</div></div>
      {preset === 'custom' && <div className="row gap"><Field label="من"><input type="date" value={cf} onChange={(e) => setCf(e.target.value)} /></Field><Field label="إلى"><input type="date" value={ct} onChange={(e) => setCt(e.target.value)} /></Field></div>}
      <div className="stats">
        <Stat label="ساعات العمل" value={fmtMin(sum.reduce((a, x) => a + x.minutes, 0))} />
        <Stat label="عمل إضافي" value={fmtMin(sum.reduce((a, x) => a + x.overtimeMin, 0))} sub={`فوق ${st.ramadan ? 6 : 8} ساعات يومياً`} />
        <Stat label="مرات التأخير" value={String(sum.reduce((a, x) => a + x.lateCount, 0))} tone={sum.some((x) => x.lateCount) ? 'bad' : undefined} />
        <Stat label="تسجيل ناقص" value={String(missing)} tone={missing ? 'bad' : 'good'} sub={missing ? 'يحتاج تصحيحاً' : undefined} />
      </div>

      <section className="card"><h2 className="sec">ملخص الموظفين</h2>
        <div className="table-wrap"><table className="tbl stack">
          <thead><tr><th>الموظف</th><th className="num">أيام</th><th className="num">الساعات</th><th className="num">إضافي</th><th className="num">تأخير</th><th className="num">خروج مبكر</th><th className="num">ناقص</th><th className="num">أسابيع فوق {st.ramadan ? 36 : 48} س</th></tr></thead>
          <tbody>{sum.map((x) => <tr key={x.userId}><td>{x.userName}</td><td className="num">{x.days}</td><td className="num">{fmtMin(x.minutes)}</td><td className="num">{fmtMin(x.overtimeMin)}</td>
            <td className={'num ' + (x.lateCount ? 'warn' : '')}>{x.lateCount ? `${x.lateCount} (${x.lateMin} د)` : '—'}</td>
            <td className={'num ' + (x.earlyCount ? 'warn' : '')}>{x.earlyCount ? `${x.earlyCount} (${x.earlyMin} د)` : '—'}</td>
            <td className={'num ' + (x.missing ? 'neg' : '')}>{x.missing || '—'}</td><td className="num">{x.weeksOver || '—'}</td></tr>)}</tbody>
        </table>{!sum.length && <Empty>لا يوجد حضور في هذه الفترة.</Empty>}</div>
      </section>

      <section className="card"><h2 className="sec">السجل</h2>
        <div className="table-wrap"><table className="tbl stack">
          <thead><tr><th>الموظف</th><th>يوم العمل</th><th>الحضور</th><th>الانصراف</th><th className="num">المدة</th><th>ملاحظات</th><th></th></tr></thead>
          <tbody>{rows.map((x, i) => (
            <tr key={`${x.inP?.id ?? x.outP?.id ?? ''}-${i}`}>
              <td>{x.userName}</td><td className="num">{x.bizDate}</td>
              <td>{x.inP ? <span className="punch"><Thumb s={s} p={x.inP} /><span className="num">{fmtClock(x.inP.ts)}</span></span> : <span className="neg">غير مسجل</span>}</td>
              <td>{x.outP ? <span className="punch"><Thumb s={s} p={x.outP} /><span className="num">{fmtClock(x.outP.ts)}</span></span> : x.open ? <span className="pill good">موجود</span> : <span className="neg">لم يسجل انصراف</span>}</td>
              <td className="num">{x.minutes ? fmtMin(x.minutes) : '—'}</td>
              <td><div className="flags">
                {x.lateMin > 0 && <span className="pill warn">تأخير {x.lateMin} د</span>}
                {x.earlyMin > 0 && <span className="pill warn">خروج مبكر {x.earlyMin} د</span>}
                {[x.inP, x.outP].map((p) => p?.method === 'manual' ? <span key={p.id} className="pill">يدوي: {p.by} — {p.reason}</span> : p?.noPhoto && st.photo ? <span key={p.id} className="pill">بدون صورة</span> : null)}
              </div></td>
              <td><button className="link" onClick={() => openDialog<void>((c) => <FixDlg ses={x} close={c} />)}>تصحيح</button></td>
            </tr>
          ))}</tbody>
        </table>{!rows.length && <Empty>لا يوجد سجل في هذه الفترة.</Empty>}</div>
      </section>
    </div>
  );
}

export function Thumb({ s, p }: { s: PosStore; p?: Punch }) {
  const [ph, setPh] = useState(() => s.photo(p?.photoId));
  useEffect(() => { let live = true; if (!ph && p?.photoId) s.loadPhoto(p.photoId).then((x) => { if (live && x) setPh(x); }); return () => { live = false; }; }, [p?.photoId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ph) return <span className="thumb none" aria-hidden><UserRound /></span>;
  return <button className="thumb" onClick={() => openDialog<void>((c) => <Modal title={`${p!.userName} — ${p!.kind === 'in' ? 'حضور' : 'انصراف'} ${fmtTime(p!.ts)}`} onClose={() => c()}><img className="photo-big" src={ph.data} alt={`صورة ${p!.userName}`} /></Modal>)} aria-label={`صورة ${p!.userName}`}><img src={ph.data} alt="" /></button>;
}

const localInput = (ms: number) => `${riyadhDate(ms)}T${fmtClock(ms)}`;
const fromLocal = (v: string) => Date.parse(v + ':00+03:00');

function FixDlg({ ses, close }: { ses: Session; close: () => void }) {
  const s = useStore();
  const [outAt, setOutAt] = useState(localInput(Math.min(ses.schedEnd, Date.now())));
  const [reason, setReason] = useState('');
  const punches = [ses.inP, ses.outP].filter(Boolean) as Punch[];
  return (
    <Modal title={`تصحيح سجل ${ses.userName} — ${ses.bizDate}`} onClose={close}>
      {punches.map((p) => (
        <div key={p.id} className="t-row"><span>{p.kind === 'in' ? 'حضور' : 'انصراف'} <b className="num">{fmtTime(p.ts)}</b> · {METHOD_AR[p.method]}{p.by ? ` · ${p.by}: ${p.reason}` : ''}</span>
          <button className="link danger-t" onClick={async () => { if (!reason.trim()) return toast('اكتب سبب الإلغاء أولاً', true); if ((await attempt(() => s.voidPunch(p.id, reason), 'تم الإلغاء')) !== undefined) close(); }}>إلغاء هذا التسجيل</button></div>
      ))}
      {(ses.missingOut || ses.open) && ses.inP && <Field label="وقت الانصراف الصحيح"><input type="datetime-local" value={outAt} onChange={(e) => setOutAt(e.target.value)} /></Field>}
      <Field label="السبب (مطلوب)"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="نسي تسجيل الانصراف" /></Field>
      {(ses.missingOut || ses.open) && ses.inP && <button className="btn primary block" onClick={async () => { if ((await attempt(() => s.manualPunch(ses.userId, 'out', fromLocal(outAt), reason), 'تمت إضافة الانصراف')) !== undefined) close(); }}>إضافة الانصراف</button>}
      <p className="hint">التصحيحات لا تحذف السجل الأصلي؛ يبقى مع اسم من عدّل والسبب.</p>
    </Modal>
  );
}

function ManualDlg({ close }: { close: () => void }) {
  const s = useStore();
  const staff = s.data.users.filter((u) => u.active);
  const [uid, setUid] = useState(staff[0]?.id || '');
  const [kind, setKind] = useState<'in' | 'out'>('in');
  const [at, setAt] = useState(localInput(Date.now()));
  const [reason, setReason] = useState('');
  return (
    <Modal title="تسجيل يدوي" onClose={close} footer={<button className="btn primary block" onClick={async () => { if ((await attempt(() => s.manualPunch(uid, kind, fromLocal(at), reason), 'تم التسجيل')) !== undefined) close(); }}>حفظ</button>}>
      <Field label="الموظف"><select value={uid} onChange={(e) => setUid(e.target.value)}>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      <div className="field"><span className="lbl">النوع</span><div className="seg"><button className={kind === 'in' ? 'on' : ''} onClick={() => setKind('in')}>حضور</button><button className={kind === 'out' ? 'on' : ''} onClick={() => setKind('out')}>انصراف</button></div></div>
      <Field label="الوقت (توقيت الرياض)"><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
      <Field label="السبب (مطلوب)"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="الجهاز كان مغلقاً" /></Field>
    </Modal>
  );
}

function exportCsv(s: PosStore, rows: Session[], from: string, to: string) {
  const data: (string | number)[][] = [['الموظف', 'يوم العمل', 'الحضور', 'الانصراف', 'المدة (ساعة)', 'التأخير (دقيقة)', 'الخروج المبكر (دقيقة)', 'طريقة الحضور', 'ملاحظات']];
  for (const x of rows.slice().reverse()) {
    const notes = [x.missingOut ? 'لم يسجل انصراف' : '', x.missingIn ? 'انصراف بدون حضور' : '', ...[x.inP, x.outP].map((p) => (p?.method === 'manual' ? `يدوي (${p.by}: ${p.reason})` : ''))].filter(Boolean).join(' | ');
    data.push([x.userName, x.bizDate, x.inP ? fmtTime(x.inP.ts) : '', x.outP ? fmtTime(x.outP.ts) : '', (x.minutes / 60).toFixed(2), x.lateMin, x.earlyMin, x.inP ? METHOD_AR[x.inP.method] : '', notes]);
  }
  return attempt(() => saveFile(`attendance-${from}-${to}.csv`, csv(data), 'text/csv'), 'تم التصدير');
}

// ================= settings =================
export function AttendanceSettingsCard() {
  const s = useStore();
  const [a, setA] = useState(s.settings.attendance);
  const set = <K extends keyof typeof a>(k: K, v: (typeof a)[K]) => setA({ ...a, [k]: v });
  const len = shiftMinutes(a.shiftStart, a.shiftEnd);
  const limit = (a.ramadan ? 6 : 8) * 60;
  return (
    <section className="card"><h2 className="sec">الحضور والانصراف</h2>
      <label className="check"><input type="checkbox" checked={a.enabled} onChange={(e) => set('enabled', e.target.checked)} /> تفعيل تسجيل الحضور والانصراف</label>
      <div className="form-grid">
        <Field label="بداية الوردية"><input type="time" value={a.shiftStart} onChange={(e) => set('shiftStart', e.target.value)} /></Field>
        <Field label="نهاية الوردية"><input type="time" value={a.shiftEnd} onChange={(e) => set('shiftEnd', e.target.value)} /></Field>
        <Field label="مهلة قبل احتساب التأخير (دقائق)"><input className="num" inputMode="numeric" value={String(a.graceMin)} onChange={(e) => set('graceMin', Math.max(0, Number(e.target.value) || 0))} /></Field>
        <Field label="مدة حفظ الصور"><select value={String(a.photoDays)} onChange={(e) => set('photoDays', Number(e.target.value))}><option value="30">30 يوماً</option><option value="60">60 يوماً</option><option value="90">90 يوماً</option></select></Field>
      </div>
      <p className={len > limit ? 'note' : 'muted'}>مدة الوردية {fmtHours(len)} ساعة.{len > limit ? ` تتجاوز ${a.ramadan ? 6 : 8} ساعات اليوم النظامي؛ الساعات الزائدة تظهر في التقرير كعمل إضافي (يُدفع بنسبة 150% من الأجر).` : ''}</p>
      <label className="check"><input type="checkbox" checked={a.photo} onChange={(e) => set('photo', e.target.checked)} /> التقاط صورة بالكاميرا الأمامية عند كل تسجيل (للتحقق فقط، بدون تعرف على الوجه)</label>
      <label className="check"><input type="checkbox" checked={a.ramadan} onChange={(e) => set('ramadan', e.target.checked)} /> شهر رمضان: اليوم النظامي 6 ساعات (36 أسبوعياً)</label>
      <Field label="إشعار الموظفين (يظهر في شاشة التسجيل)"><textarea rows={2} value={a.notice} onChange={(e) => set('notice', e.target.value)} /></Field>
      <button className="btn primary" onClick={() => attempt(() => s.saveSettings({ attendance: a }), 'تم الحفظ')}>حفظ</button>
    </section>
  );
}

export function ShiftOverride({ u, onChange, st }: { u: { shiftStart?: string; shiftEnd?: string }; onChange: (v: { shiftStart?: string; shiftEnd?: string }) => void; st: Settings }) {
  const sh = userShift(u as User, st.attendance);
  return (
    <div className="form-grid">
      <Field label="بداية ورديته" hint={u.shiftStart ? '' : `الافتراضي ${st.attendance.shiftStart}`}><input type="time" value={u.shiftStart || ''} onChange={(e) => onChange({ ...u, shiftStart: e.target.value || undefined })} /></Field>
      <Field label="نهاية ورديته" hint={u.shiftEnd ? '' : `الافتراضي ${st.attendance.shiftEnd}`}><input type="time" value={u.shiftEnd || ''} onChange={(e) => onChange({ ...u, shiftEnd: e.target.value || undefined })} /></Field>
      <p className="hint">المدة {fmtHours(shiftMinutes(sh.start, sh.end))} ساعة</p>
    </div>
  );
}
