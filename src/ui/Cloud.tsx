import { useState, useSyncExternalStore } from 'react';
import { Cloud, CloudOff } from 'lucide-react';
import type { PosStore } from '../core/store';
import { fmtTime } from '../core/util';
import { cloudError } from '../cloud/backend';
import { cloudCfg, cloudReady, connectTill, connectViewer, disconnectTill, getBackend, getSync, leaveViewer, onSyncChange, saveCfg, startTillSync } from '../cloud/runtime';
import { downloadAll } from '../cloud/viewRepo';
import { Field, Modal, attempt, confirmDlg, openDialog, toast, useStore } from './kit';

/** "2 minutes ago" in Arabic */
export function ago(ts: number | null | undefined, now = Date.now()) {
  if (!ts) return 'لم يحدث بعد';
  const m = Math.floor((now - ts) / 60_000);
  if (m < 1) return 'الآن';
  if (m < 60) return `قبل ${m} د`;
  const h = Math.floor(m / 60);
  if (h < 24) return `قبل ${h} س`;
  return fmtTime(ts);
}

type AuthMode = 'till' | 'viewer' | 'restore';
export function cloudSignIn(s: PosStore, mode: AuthMode) { return openDialog<boolean>((close) => <AuthDlg s={s} mode={mode} close={close} />); }

function AuthDlg({ s, mode, close }: { s: PosStore; mode: AuthMode; close: (ok: boolean) => void }) {
  const [create, setCreate] = useState(false);
  const [email, setEmail] = useState(''); const [pw, setPw] = useState(''); const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const title = mode === 'till' ? 'ربط هذا الجهاز بحساب المتجر' : mode === 'viewer' ? 'متابعة متجري من هذا الجهاز' : 'استعادة المتجر من السحابة';
  const go = async () => {
    setErr('');
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setErr('اكتب بريداً إلكترونياً صحيحاً');
    if (pw.length < 6) return setErr('كلمة المرور 6 أحرف على الأقل');
    if (create && pw !== pw2) return setErr('كلمتا المرور غير متطابقتين');
    setBusy(true);
    try {
      if (mode === 'till') {
        await connectTill(s, email, pw, create);
        toast('تم الربط — يجري إرسال بيانات المحل');
        close(true);
      } else if (mode === 'viewer') {
        await connectViewer(email, pw);
        location.hash = '#monitor'; location.reload();
      } else {
        const b = await getBackend(false);
        const u = await b.signIn(email, pw);
        const data = await downloadAll(b);
        const n = await s.restoreFromCloud(data);
        saveCfg({ mode: 'till', uid: u.uid, email: u.email });
        await startTillSync(s, { backfill: false });
        toast(`تمت استعادة ${n} سجل — هذا الجهاز يرسل للسحابة الآن`);
        close(true);
      }
    } catch (e) { setErr(cloudError(e)); } finally { setBusy(false); }
  };
  const reset = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setErr('اكتب بريدك أولاً');
    try { await (await getBackend()).resetPassword(email); toast('أرسلنا رابط تعيين كلمة المرور إلى بريدك'); } catch (e) { setErr(cloudError(e)); }
  };
  return (
    <Modal title={title} onClose={() => close(false)} footer={<button className="btn primary block" disabled={busy} onClick={go}>{busy ? 'لحظة…' : create ? 'إنشاء الحساب وربط الجهاز' : 'دخول'}</button>}>
      <p className="hint">{mode === 'till'
        ? 'حساب واحد للمتجر يملكه المالك. هذا الجهاز سيرسل إليه المبيعات والورديات والمرتجعات والحضور والمخزون. لا تعطِ كلمة المرور للكاشير.'
        : mode === 'viewer' ? 'ادخل بنفس الحساب الذي رُبط به جهاز المحل. هذا الجهاز للمتابعة فقط ولا يغيّر شيئاً في المحل.'
          : 'لجهاز محل جديد بدل جهاز تعطل: تُنزَّل كل بيانات المتجر إليه، ثم يتابع الإرسال منه.'}</p>
      {mode === 'till' && <div className="seg"><button className={!create ? 'on' : ''} onClick={() => setCreate(false)}>لدي حساب</button><button className={create ? 'on' : ''} onClick={() => setCreate(true)}>حساب جديد</button></div>}
      <Field label="البريد الإلكتروني"><input type="email" dir="ltr" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
      <Field label="كلمة المرور"><input type="password" dir="ltr" autoComplete={create ? 'new-password' : 'current-password'} value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !create) go(); }} /></Field>
      {create && <Field label="تأكيد كلمة المرور"><input type="password" dir="ltr" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>}
      {err && <p className="note bad-note" role="alert">{err}</p>}
      {!create && <button className="link" onClick={reset}>نسيت كلمة المرور</button>}
    </Modal>
  );
}

function useSyncState() {
  useSyncExternalStore(onSyncChange, () => getSync());
  const sync = getSync();
  useSyncExternalStore((f) => (sync ? sync.subscribe(f) : () => {}), () => sync?.state);
  return sync;
}

/** Settings → remote monitoring */
export function CloudCard() {
  const s = useStore();
  const cfg = cloudCfg();
  const sync = useSyncState();
  if (!cloudReady()) return (
    <section className="card"><h2 className="sec">المتابعة عن بُعد</h2>
      <p className="muted">تُفعَّل بعد ربط مشروع Firebase الخاص بالمتجر. بعدها ترى المبيعات والورديات والحضور من جوالك في أي مدينة.</p>
    </section>
  );
  if (s.repo.readOnly) return (
    <section className="card"><h2 className="sec">المتابعة عن بُعد</h2>
      <p>هذا الجهاز في <b>وضع المتابعة</b> لحساب <b dir="ltr">{cfg?.email}</b> — للقراءة فقط.</p>
      <div className="t-row"><span>الفترة المحمّلة</span><span>
        <select value={cfg?.days || 35} aria-label="الفترة المحمّلة" onChange={(e) => { if (cfg) { saveCfg({ ...cfg, days: Number(e.target.value) }); location.reload(); } }}>
          {[[7, 'آخر 7 أيام'], [35, 'آخر 35 يوماً'], [100, 'آخر 100 يوم'], [400, 'آخر سنة']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select></span></div>
      <p className="hint">فترة أطول تعني تحميلاً أبطأ واستهلاكاً أكبر للإنترنت. المخزون يظهر دائماً كما هو في المحل.</p>
      <button className="btn ghost" onClick={async () => { if (await confirmDlg('الخروج من وضع المتابعة على هذا الجهاز؟', 'خروج')) { await leaveViewer(); location.hash = ''; location.reload(); } }}>الخروج من وضع المتابعة</button>
    </section>
  );
  if (cfg?.mode === 'till') {
    const st = sync?.state;
    return (
      <section className="card"><h2 className="sec">المتابعة عن بُعد</h2>
        <div className="t-row"><span>الحساب</span><b dir="ltr">{cfg.email}</b></div>
        <div className="t-row"><span>الحالة</span><span className={st?.error ? 'neg' : 'pos'}>{!sync ? 'يجري الاتصال…' : st?.error || (st?.pending ? `يُرسل… (${st.pending})` : 'متصل — كل شيء مُرسل')}</span></div>
        <div className="t-row"><span>آخر إرسال</span><span className="num">{ago(st?.lastOk)}</span></div>
        <p className="hint">كل عملية تُحفظ على الجهاز أولاً ثم تُرسل. إن انقطع الإنترنت يستمر البيع، وتُرسل العمليات عند عودته.</p>
        <div className="row gap wrap">
          <button className="btn ghost" disabled={!sync} onClick={() => sync?.flush(true).then((ok) => toast(ok ? 'تم الإرسال' : sync.state.error || 'تعذّر الإرسال', !ok))}>إرسال الآن</button>
          <button className="btn ghost" disabled={!sync} onClick={async () => { const n = await sync!.backfill(s.data, { photos: await (s.repo as any).all('photos') }); toast(`سيُعاد إرسال ${n} سجل`); }}>إعادة إرسال كل البيانات</button>
          <button className="btn ghost danger-t" onClick={async () => { if (await confirmDlg('إيقاف الإرسال من هذا الجهاز؟ ما أُرسل يبقى في السحابة.', 'فصل', true)) await attempt(() => disconnectTill(s), 'تم الفصل'); }}>فصل هذا الجهاز</button>
        </div>
      </section>
    );
  }
  return (
    <section className="card"><h2 className="sec">المتابعة عن بُعد</h2>
      <p>اربط جهاز المحل بحساب المتجر، ثم افتح التطبيق على جوالك واختر «متابعة متجري» لترى المبيعات والورديات والمرتجعات والحضور مباشرة من أي مدينة.</p>
      <button className="btn primary" onClick={() => cloudSignIn(s, 'till')}><Cloud className="ic" aria-hidden />ربط هذا الجهاز بحساب المتجر</button>
    </section>
  );
}

/** top-bar status: the till's sending, or the owner's view of the shop */
export function CloudChip() {
  const s = useStore();
  const sync = useSyncState();
  if (s.repo.readOnly) {
    const devs = s.repo.remoteDevices?.() || [];
    const last = Math.max(0, ...devs.map((d) => d.at));
    const stale = !last || Date.now() - last > 15 * 60_000;
    return <span className={'chip-status ' + (stale ? 'warn' : 'good')} title="آخر مرة وصل فيها شيء من المحل">{stale ? <CloudOff className="ic" aria-hidden /> : <Cloud className="ic" aria-hidden />}<span>المحل: {ago(last || null)}</span></span>;
  }
  if (!sync) return null;
  const st = sync.state;
  const c = st.error ? 'bad' : st.pending ? 'warn' : 'good';
  return <span className={'chip-status ' + c} title={st.error || 'الإرسال للسحابة'}>{st.error ? <CloudOff className="ic" aria-hidden /> : <Cloud className="ic" aria-hidden />}<span className="only-wide">{st.error ? 'السحابة: لم يُرسل' : st.pending ? `يُرسل ${st.pending}` : 'مُرسل للسحابة'}</span></span>;
}

/** first screen of a device that is not set up: the owner's phone, or a replacement tablet */
export function SetupCloudButtons() {
  const s = useStore();
  if (!cloudReady()) return null;
  return (
    <div className="setup-cloud">
      <button className="btn ghost block" onClick={() => cloudSignIn(s, 'viewer')}><Cloud className="ic" aria-hidden />متابعة متجري من هذا الجهاز (للمالك)</button>
      <button className="link" onClick={() => cloudSignIn(s, 'restore')}>جهاز محل جديد؟ استعادة المتجر من السحابة</button>
    </div>
  );
}

/** owner's device signed in, but the shop has sent nothing yet */
export function ViewerEmpty() {
  const cfg = cloudCfg();
  return (
    <div className="setup">
      <div className="brand-mark" aria-hidden>س</div>
      <h1>لا توجد بيانات من المحل بعد</h1>
      <p className="lead">الحساب <b dir="ltr">{cfg?.email}</b> لم يُربط به جهاز المحل. على جهاز المحل: الإعدادات ← المتابعة عن بُعد ← «ربط هذا الجهاز بحساب المتجر» بنفس الحساب. تظهر البيانات هنا تلقائياً.</p>
      <button className="btn ghost" onClick={async () => { await leaveViewer(); location.hash = ''; location.reload(); }}>خروج</button>
    </div>
  );
}
