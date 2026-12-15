import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { ROLE_LABEL, openAttendance } from './Attendance';
import { validVatNo } from '../core/zatca';
import { normDigits, uid } from '../core/util';
import { seedDemo } from '../demo';
import { Field, PinPad, attempt, toast, useStore } from './kit';
import { SetupCloudButtons } from './Cloud';

export function Setup() {
  const s = useStore();
  const [step, setStep] = useState<'choose' | 'store' | 'pin'>('choose');
  const [f, setF] = useState({ storeName: '', storeNameEn: '', vatRegistered: true, vatNo: '', crNo: '', address: '', phone: '', owner: '' });
  const [pin1, setPin1] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: any) => setF({ ...f, [k]: v });

  const demo = async () => {
    setBusy(true);
    await attempt(async () => {
      await s.setup({ storeName: 'محمصة الروضة (تجريبي)', storeNameEn: 'Al Rawdah Roastery (DEMO)', vatNo: '399999999900003', vatRegistered: true, address: 'طريق خريص، الروضة، الرياض', demo: true }, { name: 'المالك', pin: '1234' });
      await s.saveUser({ id: uid(), name: 'كاشير', role: 'cashier', active: true }, '0000');
      await seedDemo(s);
    }, 'جاهز — بيانات تجريبية');
    setBusy(false);
  };

  if (step === 'choose') return (
    <div className="setup">
      <div className="brand-mark" aria-hidden>س</div>
      <h1>نقطة بيع سوق</h1>
      <p className="lead">نقطة بيع عربية للمحامص ومحلات المكسرات والبهارات والتجزئة: بيع بالوزن والباركود، فاتورة ضريبية مبسطة مع رمز QR، ورديات، مخزون وتقارير أرباح.</p>
      <button className="btn primary xl block" onClick={() => setStep('store')}>إعداد متجري</button>
      <button className="btn ghost block" disabled={busy} onClick={demo}>{busy ? 'جارٍ التجهيز…' : 'تجربة ببيانات تجريبية'}</button>
      <SetupCloudButtons />
      <p className="hint">التجربة تُنشئ محمصة وهمية: المالك رمزه 1234، والكاشير رمزه 0000. كل فواتيرها موسومة «تدريب». يمكنك مسحها لاحقاً من الإعدادات وبدء متجرك الحقيقي بسجل فارغ.</p>
    </div>
  );

  if (step === 'store') {
    const vatOk = !f.vatRegistered || validVatNo(f.vatNo);
    return (
      <div className="setup wide">
        <h1>بيانات المتجر</h1>
        <div className="form-grid">
          <Field label="اسم المنشأة بالعربي (كما في السجل)"><input value={f.storeName} onChange={(e) => set('storeName', e.target.value)} autoFocus /></Field>
          <Field label="الاسم بالإنجليزي (اختياري)"><input dir="ltr" value={f.storeNameEn} onChange={(e) => set('storeNameEn', e.target.value)} /></Field>
          <Field label="العنوان"><input value={f.address} onChange={(e) => set('address', e.target.value)} placeholder="طريق خريص، الروضة، الرياض" /></Field>
          <Field label="الجوال"><input dir="ltr" inputMode="tel" value={f.phone} onChange={(e) => set('phone', normDigits(e.target.value))} /></Field>
          <Field label="السجل التجاري"><input dir="ltr" inputMode="numeric" value={f.crNo} onChange={(e) => set('crNo', normDigits(e.target.value))} /></Field>
          <label className="check"><input type="checkbox" checked={f.vatRegistered} onChange={(e) => set('vatRegistered', e.target.checked)} /> المنشأة مسجلة في ضريبة القيمة المضافة</label>
          {f.vatRegistered && <Field label="الرقم الضريبي (15 رقماً)" hint={f.vatNo && !vatOk ? 'الرقم يجب أن يبدأ وينتهي بـ 3' : 'يظهر على الفاتورة وفي رمز QR'}><input dir="ltr" className="num" inputMode="numeric" maxLength={15} value={f.vatNo} onChange={(e) => set('vatNo', normDigits(e.target.value))} /></Field>}
          <Field label="اسم المالك"><input value={f.owner} onChange={(e) => set('owner', e.target.value)} /></Field>
        </div>
        {!f.vatRegistered && <p className="note">غير المسجّل لا يحصّل ضريبة ولا يصدر فاتورة ضريبية — سيطبع البرنامج «إيصال بيع» بدون ضريبة.</p>}
        <div className="row gap"><button className="btn ghost" onClick={() => setStep('choose')}>رجوع</button>
          <button className="btn primary" disabled={!f.storeName.trim() || !f.owner.trim() || !vatOk} onClick={() => setStep('pin')}>التالي</button></div>
      </div>
    );
  }

  return (
    <div className="setup">
      <h1>{pin1 ? 'أعد إدخال الرقم السري' : 'رقم سري للمالك'}</h1>
      <p className="muted">4 إلى 8 أرقام. يُستخدم للدخول واعتماد الخصومات والمرتجعات.</p>
      <PinPad busy={busy} onDone={async (p) => {
        if (!pin1) return setPin1(p);
        if (p !== pin1) { setPin1(''); return toast('الرقمان غير متطابقين', true); }
        setBusy(true);
        await attempt(() => s.setup({ storeName: f.storeName.trim(), storeNameEn: f.storeNameEn.trim(), vatRegistered: f.vatRegistered, vatNo: f.vatNo, crNo: f.crNo, address: f.address, phone: f.phone }, { name: f.owner.trim(), pin: p }), 'تم إنشاء المتجر');
        setBusy(false);
      }} />
    </div>
  );
}

export function Login() {
  const s = useStore();
  const users = s.data.users.filter((u) => u.active && u.role !== 'staff');
  const [padKey, setPadKey] = useState(0);
  useEffect(() => { // an employee scanning their badge on the lock screen clocks in/out
    let buf = ''; let last = 0;
    const h = (e: KeyboardEvent) => {
      if (document.querySelector('.overlay')) return;
      const now = e.timeStamp || performance.now(); // when the key arrived, not when we got to it (busy moments must not split a scan) if (now - last > 80) buf = ''; last = now;
      if (e.key === 'Enter' || e.key === 'Tab') {
        const u = buf.length >= 4 ? s.userByBadge(buf) : null; buf = '';
        if (u) { e.preventDefault(); e.stopPropagation(); setPadKey((k) => k + 1); openAttendance(s, u, 'badge'); }
        return;
      }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, [s]);
  const [uidSel, setUid] = useState<string | null>(users.length === 1 ? users[0].id : null);
  const [err, setErr] = useState('');
  const u = users.find((x) => x.id === uidSel);
  return (
    <div className="setup">
      <div className="brand-mark" aria-hidden>س</div>
      <h1>{s.settings.storeName}</h1>
      {!u ? <div className="user-grid">{users.map((x) => <button key={x.id} className="user-tile" onClick={() => { setUid(x.id); setErr(''); }}><b>{x.name}</b><span>{ROLE_LABEL[x.role]}</span></button>)}</div>
        : <>
          <p className="lead">{u.name}</p>
          <PinPad key={padKey} onDone={async (p) => { if (!(await s.login(u.id, p))) setErr('رقم سري غير صحيح'); }} />
          {err && <p className="err center">{err}</p>}
          {users.length > 1 && <button className="link" onClick={() => setUid(null)}>مستخدم آخر</button>}
        </>}
      {s.settings.attendance.enabled && !s.repo.readOnly && <button className="btn xl block attend-btn" onClick={() => openAttendance(s)}><Clock className="ic" aria-hidden />الحضور والانصراف</button>}
    </div>
  );
}
