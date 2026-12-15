import { useRef, useState, useSyncExternalStore } from 'react';
import type { Role, Settings, User } from '../core/types';
import { normDigits, uid } from '../core/util';
import { validVatNo } from '../core/zatca';
import { TARGET, canPrint, canSaveFiles, getDevice, isNative, saveFile, setDevice } from '../platform';
import { forgetPrinter, getPref, onPrinterChange, pairPrinter, printerConnected, printerLabel, setPref, usbPrintingSupported } from '../devices/usbPrinter';
import { Field, Modal, PinPad, attempt, confirmDlg, openDialog, toast, useStore } from './kit';
import { printNode } from './Receipt';
import { setSoundOn, soundOn } from './feedback';
import { getTheme, setTheme, type ThemeChoice } from './theme';
import { AttendanceSettingsCard, ROLE_LABEL, ShiftOverride, printBadge } from './Attendance';
import { CloudCard } from './Cloud';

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
  // the owner's remote view changes nothing in the shop: only its own connection and look
  if (s.repo.readOnly) return (
    <div className="page narrow">
      <h1>الإعدادات</h1>
      <CloudCard />
      <section className="card"><h2 className="sec">هذا الجهاز</h2><ThemePicker /></section>
      <p className="hint center">{__BUILD__}</p>
    </div>
  );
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
          <Field group label="عرض الإيصال"><div className="seg"><button className={f.receiptWidth === 80 ? 'on' : ''} onClick={() => set('receiptWidth', 80)}>80 مم</button><button className={f.receiptWidth === 58 ? 'on' : ''} onClick={() => set('receiptWidth', 58)}>58 مم</button></div></Field>
          <label className="check"><input type="checkbox" checked={!f.suggestOff} onChange={(e) => set('suggestOff', !e.target.checked)} /> اقتراح منتجات على العميل قبل الدفع (لزيادة المبيعات)</label>
          <Field label="أقصى خصم للكاشير بدون اعتماد (%)"><input className="num" inputMode="decimal" value={String(f.maxCashierDiscPct)} onChange={(e) => set('maxCashierDiscPct', Number(normDigits(e.target.value)) || 0)} /></Field>
          <Field label="تذييل الفاتورة"><input value={f.footer} onChange={(e) => set('footer', e.target.value)} /></Field>
          <label className="check"><input type="checkbox" checked={!!f.returnPolicyOn} onChange={(e) => set('returnPolicyOn', e.target.checked)} /> طباعة سياسة الاستبدال والاسترجاع على الفاتورة</label>
          {f.returnPolicyOn && <Field label="سياسة الاستبدال والاسترجاع (تظهر على الفاتورة)"><textarea rows={2} value={f.returnPolicy} onChange={(e) => set('returnPolicy', e.target.value)} /></Field>}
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

      <Devices />

      <Users />

      <AttendanceSettingsCard />

      <section className="card"><h2 className="sec">هذا الجهاز</h2>
        <ThemePicker />
        <div className="t-row"><span>رمز الجهاز (بادئة أرقام الفواتير)</span><b className="num">{s.device}</b></div>
        <div className="t-row"><span>التخزين</span><span>{s.repo.kind === 'cloud' ? 'سحابي — يتزامن مع كل الأجهزة' : 'على هذا الجهاز (يعمل بدون إنترنت)'}</span></div>
        {s.repo.kind === 'cloud' && <div className="t-row"><span>بانتظار الرفع</span><span>{status.pending}</span></div>}
        <div className="row gap wrap">
          <button className="btn ghost" onClick={async () => {
            const code = await openDialog<string | null>((close) => <DeviceDlg close={close} />);
            if (code) { setDevice(code); toast('سيُطبّق بعد إعادة فتح التطبيق'); }
          }}>تغيير رمز الجهاز</button>
        </div>
      </section>

      {TARGET === 'pwa' && <CloudCard />}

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
      {s.data.users.map((u) => <div key={u.id} className="t-row"><span>{u.name} · {ROLE_LABEL[u.role]}{u.active ? '' : ' (موقوف)'}{u.badge ? <span className="muted num"> · بطاقة {u.badge}</span> : null}</span><span className="row gap">{u.badge && <button className="link" onClick={() => printBadge(s, u)}>طباعة البطاقة</button>}<button className="link" onClick={() => edit(u)}>تعديل</button></span></div>)}
      <button className="btn ghost" onClick={() => edit()}>+ موظف</button>
      <p className="hint">حضور فقط: يسجل حضوره وانصرافه ولا يدخل الكاشير. الكاشير: بيع وورديات. المشرف: + اعتماد الخصم والاسترجاع والحضور. المالك: + المخزون (يفتحه غيره برمز المالك) والإعدادات والتقارير الكاملة. لكل موظف بطاقة حضور تُطبع من هنا.</p>
    </section>
  );
}
function UserDlg({ u, close }: { u?: User; close: () => void }) {
  const s = useStore();
  const [name, setName] = useState(u?.name || ''); const [role, setRole] = useState<Role>(u?.role || 'cashier');
  const [active, setActive] = useState(u?.active ?? true); const [pin, setPin] = useState('');
  const [shift, setShift] = useState<{ shiftStart?: string; shiftEnd?: string }>({ shiftStart: u?.shiftStart, shiftEnd: u?.shiftEnd });
  const [badge, setBadge] = useState(u?.badge);
  const isLastOwner = u?.role === 'owner' && s.data.users.filter((x) => x.role === 'owner' && x.active).length === 1;
  return (
    <Modal title={u ? 'تعديل موظف' : 'موظف جديد'} onClose={close} footer={<button className="btn primary" onClick={async () => {
      if (!name.trim()) return toast('الاسم مطلوب', true);
      if (!u && !pin) return toast('اختر رقماً سرياً', true);
      if (isLastOwner && (role !== 'owner' || !active)) return toast('يجب بقاء مالك واحد نشط على الأقل', true);
      const saved = await attempt(() => s.saveUser({ id: u?.id || uid(), name: name.trim(), role, active, pinHash: u?.pinHash, badge, ...shift }, pin || undefined), 'تم الحفظ');
      if (saved !== undefined) { close(); if (!u && typeof saved === 'object') printBadge(s, saved as User); }
    }}>حفظ</button>}>
      <Field label="الاسم"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="field"><span className="lbl">الصلاحية</span><div className="seg">{(['staff', 'cashier', 'supervisor', 'owner'] as Role[]).map((r) => <button key={r} className={role === r ? 'on' : ''} onClick={() => setRole(r)}>{ROLE_LABEL[r]}</button>)}</div></div>
      {u && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> نشط</label>}
      <ShiftOverride u={shift} onChange={setShift} st={s.settings} />
      {u && <div className="t-row"><span>بطاقة الحضور <b className="num">{badge}</b></span><button className="link" onClick={() => { setBadge(s.newBadge()); toast('سيُلغى رمز البطاقة القديمة عند الحفظ — اطبع البطاقة الجديدة'); }}>إصدار بطاقة جديدة (بطاقة مفقودة)</button></div>}
      {!u && <p className="hint">بعد الحفظ تُطبع بطاقة الحضور للموظف تلقائياً.</p>}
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
        <tr><td>عرض سياسة الاستبدال والاسترجاع على الفاتورة</td>{st.returnPolicyOn && st.returnPolicy ? <td className="pos">مفعّل</td> : <td className="warn">غير مفعّل — وزارة التجارة تُلزم المتجر بسياسة استبدال واسترجاع واضحة للعميل</td>}</tr>
        <tr><td>بيانات العملاء: البيع بدون اسم أو جوال افتراضياً (تقليل البيانات الشخصية)</td><td className="pos">مفعّل</td></tr>
        <tr><td>الدفع بالبطاقة: جهاز مستقل، يُسجَّل رقم الموافقة فقط — لا تُجمع أرقام البطاقات</td><td className="pos">مفعّل</td></tr>
      </tbody></table>
      <p className="hint">هذا البرنامج لا يغني عن التسجيل لدى الهيئة أو مراجعة محاسب. قبل موعد ربط منشأتك استخدم حلاً معتمداً للمرحلة الثانية أو اطلب إضافة الربط مع بيانات بوابة فاتورة الخاصة بك.</p>
    </details>
  );
}

const printerSnap = () => `${printerLabel()}|${getPref('auto')}`;

function Devices() {
  const s = useStore(); const st = s.settings;
  useSyncExternalStore(onPrinterChange, printerSnap);
  const [busy, setBusy] = useState(false);
  const connected = printerConnected();
  const testPrint = () => printNode(
    <div className={'receipt w' + st.receiptWidth}>
      <div className="r-head"><b className="r-store">اختبار الطابعة</b><span>{st.storeName}</span></div>
      <div className="r-title">العربية 1234567890 ABC</div>
      <div className="r-row"><span>لوز محمص 250 غ</span><span className="num" dir="ltr">21.25</span></div>
      <div className="r-row b"><span>الإجمالي</span><span className="num" dir="ltr">21.25 SAR</span></div>
      <p className="r-foot">إذا ظهرت الحروف العربية متصلة وصحيحة فالطابعة جاهزة.</p>
    </div>, st.receiptWidth,
  ).then(() => { if (printerConnected()) toast('تم إرسال صفحة الاختبار'); }, (e) => toast(e?.message || 'تعذّرت الطباعة', true));
  return (
    <section className="card"><h2 className="sec">الطابعة وقارئ الباركود</h2>
      <h3>طابعة الإيصالات (USB)</h3>
      {usbPrintingSupported() ? <>
        <div className="t-row"><span>الحالة</span><b className={connected ? 'pos' : 'muted'}>{connected ? `متصلة: ${printerLabel()}` : 'غير متصلة'}</b></div>
        <div className="row gap wrap">
          {!connected && <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); const n = await attempt(() => pairPrinter()); setBusy(false); if (n) toast('تم ربط الطابعة: ' + n); }}>ربط طابعة USB</button>}
          {connected && <button className="btn primary" onClick={testPrint}>طباعة تجريبية</button>}
          {connected && <button className="btn ghost" onClick={() => forgetPrinter()}>إلغاء الربط</button>}
        </div>
        {connected && <label className="check"><input type="checkbox" checked={getPref('auto')} onChange={(e) => setPref('auto', e.target.checked)} /> طباعة الفاتورة تلقائياً بعد كل بيع</label>}
        <p className="hint">وصّل الطابعة بالجهاز بكابل USB (عبر موزّع USB‑C للتابلت)، شغّلها، ثم اضغط «ربط طابعة USB» واختر EPSON. سيطلب أندرويد السماح لـ Chrome بالوصول للجهاز — اختر «موافق».</p>
      </> : <>
        <p className="muted">{isNative() ? 'الطباعة المباشرة عبر USB غير متاحة في نسخة APK. استخدم التطبيق المثبّت من Chrome للطباعة المباشرة.' : 'هذا المتصفح لا يدعم الطباعة المباشرة عبر USB. استخدم Chrome.'}</p>
        {canPrint() && <button className="btn ghost" onClick={testPrint}>طباعة تجريبية (طباعة النظام)</button>}
      </>}
      <h3>قارئ الباركود</h3>
      <SoundToggle />
      <ScannerTest />
    </section>
  );
}

function ScannerTest() {
  const s = useStore();
  const [v, setV] = useState('');
  const [res, setRes] = useState<{ code: string; name?: string; fast: boolean; arabic: boolean; end: string } | null>(null);
  const times = useRef<number[]>([]);
  return (
    <>
      <Field label="امسح أي باركود هنا للاختبار" hint="القارئ يعمل كلوحة مفاتيح؛ لا يحتاج تعريفاً.">
        <input dir="ltr" className="num" value={v} placeholder="امسح هنا" autoComplete="off"
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key.length === 1) times.current.push(e.timeStamp || performance.now());
            if (e.key !== 'Enter' && e.key !== 'Tab') return;
            e.preventDefault();
            const t = times.current; times.current = [];
            const gaps = t.slice(1).map((x, i) => x - t[i]);
            const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 999;
            const code = normDigits(v).trim();
            const hit = s.resolveCode(code);
            setRes({ code, name: hit?.product.name, fast: avg < 40, arabic: /[\u0600-\u06FF]/.test(v), end: e.key === 'Tab' ? 'Tab' : 'Enter' });
            setV('');
          }} />
      </Field>
      {res && <div className="card">
        <div className="t-row"><span>الباركود المقروء</span><b className="num" dir="ltr">{res.code || '—'}</b></div>
        <div className="t-row"><span>المنتج</span><span>{res.name || 'غير مسجل في المنتجات'}</span></div>
        <div className="t-row"><span>نهاية الرمز</span><span>{res.end} ✓</span></div>
        {res.arabic ? <p className="err">ظهرت حروف عربية بدل الأرقام/الحروف الإنجليزية: غيّر لغة لوحة المفاتيح الفعلية إلى English من إعدادات أندرويد.</p>
          : res.fast ? <p className="pos">القارئ يعمل بشكل صحيح.</p>
          : <p className="muted">تبدو كتابة يدوية؛ جرّب المسح بالقارئ.</p>}
      </div>}
    </>
  );
}

function SoundToggle() {
  const [on, setOn] = useState(soundOn());
  return <label className="check"><input type="checkbox" checked={on} onChange={(e) => { setSoundOn(e.target.checked); setOn(e.target.checked); }} /> صوت تنبيه عند المسح (نغمة قصيرة للصنف المعروف، ونغمتان للباركود غير المعروف)</label>;
}

function ThemePicker() {
  const [t, setT] = useState<ThemeChoice>(getTheme());
  const pick = (v: ThemeChoice) => { setTheme(v); setT(v); };
  return (
    <div className="field" role="group" aria-label="المظهر">
      <span className="lbl">المظهر</span>
      <div className="seg">{([['light', 'فاتح'], ['dark', 'داكن'], ['system', 'حسب إعداد الجهاز']] as [ThemeChoice, string][]).map(([v, l]) => <button key={v} className={t === v ? 'on' : ''} aria-pressed={t === v} onClick={() => pick(v)}>{l}</button>)}</div>
      <span className="hint">يمكن أيضاً التبديل بين الفاتح والداكن من أيقونة الشمس/القمر أعلى الشاشة.</span>
    </div>
  );
}
