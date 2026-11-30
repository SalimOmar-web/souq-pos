import { useState } from 'react';
import type { Role, Settings, User } from '../core/types';
import { normDigits, uid } from '../core/util';
import { validVatNo } from '../core/zatca';
import { TARGET, canPrint, canSaveFiles, getDevice, saveFile, setDevice } from '../platform';
import { Field, Modal, PinPad, attempt, confirmDlg, openDialog, toast, useStore } from './kit';
import { printNode } from './Receipt';

export function SettingsScreen() {
  const s = useStore();
  const st = s.settings;
  const [f, setF] = useState<Settings>(st);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF({ ...f, [k]: v });
  const [cats, setCats] = useState(st.categories.join('، '));
  const status = s.repo.status();
  const save = () => {
    if (f.vatRegistered && !validVatNo(f.vatNo)) return toast('الرقم الضريبي غير صحيح', true);
    attempt(() => s.saveSettings({ ...f, categories: cats.split(/[،,\n]/).map((x) => x.trim()).filter(Boolean) }), 'تم حفظ الإعدادات');
  };
  return (
    <div className="page narrow">
      <h1>الإعدادات</h1>
      {st.demo && <div className="note"><b>وضع التجربة.</b> كل الفواتير موسومة «تدريب». عند الجاهزية امسح بيانات التجربة وابدأ متجرك بسجل فارغ.
        <button className="btn danger sm" onClick={async () => { if (await confirmDlg('سيُحذف كل شيء: المنتجات والفواتير والمستخدمون. متابعة؟', 'مسح وبدء متجري', true)) await attempt(() => s.wipeAll(), 'تم المسح'); }}>مسح التجربة وبدء متجري</button></div>}

      <section className="card"><h2 className="sec">المنشأة والفاتورة</h2>
        <div className="form-grid">
          <Field label="اسم المنشأة"><input value={f.storeName} onChange={(e) => set('storeName', e.target.value)} /></Field>
          <Field label="الاسم بالإنجليزي"><input dir="ltr" value={f.storeNameEn} onChange={(e) => set('storeNameEn', e.target.value)} /></Field>
          <Field label="العنوان"><input value={f.address} onChange={(e) => set('address', e.target.value)} /></Field>
          <Field label="السجل التجاري"><input dir="ltr" value={f.crNo} onChange={(e) => set('crNo', normDigits(e.target.value))} /></Field>
          <label className="check"><input type="checkbox" checked={f.vatRegistered} onChange={(e) => set('vatRegistered', e.target.checked)} /> مسجل في ضريبة القيمة المضافة</label>
          {f.vatRegistered && <Field label="الرقم الضريبي"><input dir="ltr" className="num" value={f.vatNo} maxLength={15} onChange={(e) => set('vatNo', normDigits(e.target.value))} /></Field>}
          <Field label="عرض الإيصال"><div className="seg"><button className={f.receiptWidth === 80 ? 'on' : ''} onClick={() => set('receiptWidth', 80)}>80 مم</button><button className={f.receiptWidth === 58 ? 'on' : ''} onClick={() => set('receiptWidth', 58)}>58 مم</button></div></Field>
          <Field label="أقصى خصم للكاشير بدون اعتماد (%)"><input className="num" inputMode="decimal" value={String(f.maxCashierDiscPct)} onChange={(e) => set('maxCashierDiscPct', Number(normDigits(e.target.value)) || 0)} /></Field>
          <Field label="تذييل الفاتورة"><input value={f.footer} onChange={(e) => set('footer', e.target.value)} /></Field>
          <Field label="سياسة الاستبدال والاسترجاع (تظهر على الفاتورة)"><textarea rows={2} value={f.returnPolicy} onChange={(e) => set('returnPolicy', e.target.value)} /></Field>
          <Field label="الفئات (افصل بفاصلة)"><input value={cats} onChange={(e) => setCats(e.target.value)} /></Field>
        </div>
        <h3>باركود الميزان</h3>
        <div className="form-grid">
          <label className="check"><input type="checkbox" checked={f.scale.enabled} onChange={(e) => set('scale', { ...f.scale, enabled: e.target.checked })} /> قراءة ملصقات الميزان</label>
          <Field label="البادئة"><input dir="ltr" className="num" value={f.scale.prefix} onChange={(e) => set('scale', { ...f.scale, prefix: normDigits(e.target.value) })} /></Field>
          <Field label="خانات رقم الصنف PLU"><input className="num" inputMode="numeric" value={String(f.scale.pluLen)} onChange={(e) => set('scale', { ...f.scale, pluLen: Number(e.target.value) || 5 })} /></Field>
          <Field label="القيمة في الملصق"><select value={f.scale.mode} onChange={(e) => set('scale', { ...f.scale, mode: e.target.value as any })}><option value="weight">الوزن بالغرام</option><option value="price">السعر بالهللة</option></select></Field>
        </div>
        <p className="hint">مثال: 2 00012 00250 8 = الصنف 12 بوزن 250 غ.</p>
        <button className="btn primary" onClick={save}>حفظ</button>
      </section>

      <Users />

      <section className="card"><h2 className="sec">هذا الجهاز</h2>
        <div className="t-row"><span>رمز الجهاز (بادئة أرقام الفواتير)</span><b className="num">{s.device}</b></div>
        <div className="t-row"><span>التخزين</span><span>{s.repo.kind === 'cloud' ? 'سحابي — يتزامن مع كل الأجهزة' : 'على هذا الجهاز (يعمل بدون إنترنت)'}</span></div>
        {s.repo.kind === 'cloud' && <div className="t-row"><span>بانتظار الرفع</span><span>{status.pending}</span></div>}
        <div className="row gap wrap">
          <button className="btn ghost" onClick={async () => {
            const code = await openDialog<string | null>((close) => <DeviceDlg close={close} />);
            if (code) { setDevice(code); toast('سيُطبّق بعد إعادة فتح التطبيق'); }
          }}>تغيير رمز الجهاز</button>
          {canPrint() && <button className="btn ghost" onClick={() => printNode(<div className={'receipt w' + st.receiptWidth}><div className="r-head"><b className="r-store">اختبار الطابعة</b><span>{st.storeName}</span></div><p className="r-title">العربية 1234567890 ABC</p><p className="center">إذا ظهرت الحروف العربية متصلة وصحيحة فالطابعة جاهزة.</p></div>, st.receiptWidth)}>اختبار الطابعة</button>}
        </div>
      </section>

      <section className="card"><h2 className="sec">النسخ الاحتياطي</h2>
        <p className="muted">{s.repo.kind === 'local' ? 'البيانات محفوظة على هذا الجهاز فقط. خذ نسخة احتياطية يومياً وأرسلها لبريدك أو Google Drive.' : 'البيانات محفوظة في السحابة. يمكنك أيضاً تنزيل نسخة كاملة.'}</p>
        <div className="row gap wrap">
          {canSaveFiles() && <button className="btn primary" onClick={() => attempt(() => saveFile(`souq-pos-backup-${new Date().toISOString().slice(0, 10)}.json`, s.exportAll(), 'application/json'), 'تم حفظ النسخة')}>تنزيل نسخة احتياطية</button>}
          <label className="btn ghost">استعادة من نسخة<input type="file" accept=".json,application/json" hidden onChange={async (e) => {
            const file = e.target.files?.[0]; if (!file) return;
            if (!(await confirmDlg('دمج النسخة الاحتياطية مع البيانات الحالية؟ الفواتير الموجودة لن تُستبدل.', 'استعادة'))) return;
            const n = await attempt(async () => s.restoreAll(await file.text()));
            if (n !== undefined) toast(`تمت استعادة ${n} سجل`);
          }} /></label>
        </div>
      </section>

      <Compliance />
      <p className="hint center">نسخة {TARGET === 'cloud' ? 'سحابية' : 'أندرويد'} · {__BUILD__}</p>
    </div>
  );
}

function DeviceDlg({ close }: { close: (v: string | null) => void }) {
  const [v, setV] = useState(getDevice());
  const ok = /^[A-Z][0-9A-Z]{0,2}$/.test(v);
  return <Modal title="رمز الجهاز" onClose={() => close(null)} footer={<button className="btn primary" disabled={!ok} onClick={() => close(v)}>حفظ</button>}>
    <p className="muted">حرف إنجليزي ثم رقم (مثل A1). اجعل لكل جهاز رمزاً مختلفاً حتى لا تتكرر أرقام الفواتير.</p>
    <input dir="ltr" className="big-input" value={v} maxLength={3} onChange={(e) => setV(e.target.value.toUpperCase())} />
  </Modal>;
}

function Users() {
  const s = useStore();
  const edit = (u?: User) => openDialog<void>((close) => <UserDlg u={u} close={close} />);
  return (
    <section className="card"><h2 className="sec">الموظفون والصلاحيات</h2>
      {s.data.users.map((u) => <div key={u.id} className="t-row"><span>{u.name} · {{ owner: 'مالك', supervisor: 'مشرف', cashier: 'كاشير' }[u.role]}{u.active ? '' : ' (موقوف)'}</span><button className="link" onClick={() => edit(u)}>تعديل</button></div>)}
      <button className="btn ghost" onClick={() => edit()}>+ موظف</button>
      <p className="hint">الكاشير: بيع وورديات. المشرف: + اعتماد الخصم والاسترجاع والمخزون. المالك: + الإعدادات والتقارير الكاملة.</p>
    </section>
  );
}
function UserDlg({ u, close }: { u?: User; close: () => void }) {
  const s = useStore();
  const [name, setName] = useState(u?.name || ''); const [role, setRole] = useState<Role>(u?.role || 'cashier');
  const [active, setActive] = useState(u?.active ?? true); const [pin, setPin] = useState('');
  const isLastOwner = u?.role === 'owner' && s.data.users.filter((x) => x.role === 'owner' && x.active).length === 1;
  return (
    <Modal title={u ? 'تعديل موظف' : 'موظف جديد'} onClose={close} footer={<button className="btn primary" onClick={async () => {
      if (!name.trim()) return toast('الاسم مطلوب', true);
      if (!u && !pin) return toast('اختر رقماً سرياً', true);
      if (isLastOwner && (role !== 'owner' || !active)) return toast('يجب بقاء مالك واحد نشط على الأقل', true);
      if ((await attempt(() => s.saveUser({ id: u?.id || uid(), name: name.trim(), role, active, pinHash: u?.pinHash }, pin || undefined), 'تم الحفظ')) !== undefined) close();
    }}>حفظ</button>}>
      <Field label="الاسم"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="الصلاحية"><div className="seg">{(['cashier', 'supervisor', 'owner'] as Role[]).map((r) => <button key={r} className={role === r ? 'on' : ''} onClick={() => setRole(r)}>{{ owner: 'مالك', supervisor: 'مشرف', cashier: 'كاشير' }[r]}</button>)}</div></Field>
      {u && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> نشط</label>}
      <p className="lbl">{u ? 'رقم سري جديد (اتركه فارغاً للإبقاء)' : 'الرقم السري'}{pin ? ' ✓' : ''}</p>
      <PinPad onDone={(p) => { setPin(p); toast('تم تحديد الرقم السري'); }} />
    </Modal>
  );
}

function Compliance() {
  const s = useStore(); const st = s.settings;
  return (
    <details className="card"><summary>حالة الالتزام النظامي</summary>
      <table className="tbl"><tbody>
        <tr><td>فاتورة ضريبية مبسطة بالعربية مع رمز QR (المرحلة الأولى — الإصدار)</td><td className="pos">{st.vatRegistered ? 'مفعّل' : 'غير مطلوب (غير مسجل)'}</td></tr>
        <tr><td>ضريبة 15% شاملة في السعر، تقريب لكل فئة ضريبية، إظهار المبلغ قبل الضريبة والضريبة والإجمالي</td><td className="pos">مفعّل</td></tr>
        <tr><td>إشعار دائن مرتبط بالفاتورة الأصلية للمرتجع، ومنع تعديل أو حذف الفواتير الصادرة</td><td className="pos">مفعّل</td></tr>
        <tr><td><b>المرحلة الثانية (الربط مع منصة فاتورة):</b> XML بصيغة UBL، ختم تشفيري، شهادة CSID، الإبلاغ خلال 24 ساعة</td><td className="neg">غير متوفر في هذا الإصدار</td></tr>
        <tr><td>الموجة 25: كل من تجاوزت إيراداته الخاضعة 187,500 ريال في 2022–2025 يلزمه الربط بحلول 1 فبراير 2027</td><td className="warn">تحقّق من إشعار الهيئة لمنشأتك</td></tr>
        <tr><td>عرض سياسة الاستبدال والاسترجاع على الفاتورة</td><td className="pos">{st.returnPolicy ? 'مفعّل' : 'أضفها في الإعدادات'}</td></tr>
        <tr><td>بيانات العملاء: البيع بدون اسم أو جوال افتراضياً (تقليل البيانات الشخصية)</td><td className="pos">مفعّل</td></tr>
        <tr><td>الدفع بالبطاقة: جهاز مستقل، يُسجَّل رقم الموافقة فقط — لا تُجمع أرقام البطاقات</td><td className="pos">مفعّل</td></tr>
      </tbody></table>
      <p className="hint">هذا البرنامج لا يغني عن التسجيل لدى الهيئة أو مراجعة محاسب. قبل موعد ربط منشأتك استخدم حلاً معتمداً للمرحلة الثانية أو اطلب إضافة الربط مع بيانات بوابة فاتورة الخاصة بك.</p>
    </details>
  );
}
