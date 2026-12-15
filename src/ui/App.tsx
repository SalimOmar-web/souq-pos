import { useEffect, useState, useSyncExternalStore } from 'react';
import { Activity, ChartColumn, Clock, Factory, Lock, Moon, Package, Printer, ReceiptText, Settings as SettingsIcon, ShoppingCart, Sun, Wallet, type LucideIcon } from 'lucide-react';
import { isDark, setTheme, watchSystemTheme } from './theme';
import { roleAtLeast } from '../core/store';
import type { Role } from '../core/types';
import { fmtClock } from '../core/util';
import { InventoryScreen } from './Inventory';
import { ProductionScreen } from './Production';
import { MonitorScreen } from './Monitor';
import { CloudChip, ViewerEmpty } from './Cloud';
import { AttendanceScreen, openAttendance } from './Attendance';
import { UiHost, useStore } from './kit';
import { PrintArea } from './Receipt';
import { onPrinterChange, pairPrinter, printerConnected, usbPrintingSupported } from '../devices/usbPrinter';
import { toast } from './kit';
import { ReportsScreen } from './Reports';
import { SalesScreen } from './Sales';
import { Sell } from './Sell';
import { SettingsScreen } from './Settings';
import { Login, Setup } from './Setup';
import { ShiftScreen } from './Shift';

const ROUTES: { id: string; label: string; icon: LucideIcon; min: Role }[] = [
  { id: 'sell', label: 'البيع', icon: ShoppingCart, min: 'cashier' },
  { id: 'sales', label: 'الفواتير', icon: ReceiptText, min: 'cashier' },
  { id: 'shift', label: 'الوردية', icon: Wallet, min: 'cashier' },
  { id: 'attendance', label: 'الحضور', icon: Clock, min: 'supervisor' },
  { id: 'stock', label: 'المخزون', icon: Package, min: 'supervisor' },
  { id: 'production', label: 'الإنتاج', icon: Factory, min: 'supervisor' },
  { id: 'reports', label: 'التقارير', icon: ChartColumn, min: 'supervisor' },
  { id: 'monitor', label: 'المتابعة', icon: Activity, min: 'owner' },
  { id: 'settings', label: 'الإعدادات', icon: SettingsIcon, min: 'owner' },
];

const VIEWER = ['monitor', 'sales', 'attendance', 'stock', 'production', 'reports', 'settings'];

function useHash() {
  const [h, setH] = useState(() => location.hash.slice(1) || 'sell');
  useEffect(() => { const f = () => setH(location.hash.slice(1) || 'sell'); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return h;
}

export function App({ warning }: { warning?: string }) {
  const s = useStore();
  const route = useHash();
  const [, tick] = useState(0);
  useEffect(() => watchSystemTheme(() => tick((x) => x + 1)), []);
  // the cashier sees when the owner changes a price from his phone
  useEffect(() => { const f = (e: Event) => toast('من جوال المالك: ' + (e as CustomEvent).detail); window.addEventListener('souq-remote', f); return () => window.removeEventListener('souq-remote', f); }, []);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 15000); const on = () => tick((x) => x + 1); window.addEventListener('online', on); window.addEventListener('offline', on); return () => { clearInterval(t); window.removeEventListener('online', on); window.removeEventListener('offline', on); }; }, []);
  const st = s.settings;
  const viewer = !!s.repo.readOnly;
  let body;
  if (viewer && (!st.setupDone || !s.data.users.length)) body = <ViewerEmpty />;
  else if (!st.setupDone || !s.data.users.length) body = <Setup />;
  else if (!s.user) body = <Login />;
  else {
    // the owner's remote view: watching screens only, the dashboard first
    const allowed = (viewer ? VIEWER.map((id) => ROUTES.find((r) => r.id === id)!) : ROUTES).filter((r) => roleAtLeast(s.user!.role, r.min));
    const cur = allowed.find((r) => r.id === route.split('/')[0]) || allowed[0];
    const sync = s.repo.status();
    const chip = viewer ? null : s.repo.kind === 'cloud'
      ? (sync.error ? { t: sync.error, c: 'bad' } : sync.pending ? { t: `يرفع ${sync.pending}…`, c: 'warn' } : { t: sync.lastSync ? `متزامن ${fmtClock(sync.lastSync)}` : 'سحابي', c: 'good' })
      : (s.repo.kind === 'memory' ? { t: 'غير محفوظ!', c: 'bad' } : { t: navigator.onLine ? 'محفوظ على الجهاز' : 'بدون إنترنت — يعمل', c: 'good' });
    body = (
      <div className="shell">
        <header className="top">
          <div className="brand"><span className="brand-mark sm" aria-hidden>س</span><b>{st.storeName}</b></div>
          {chip && <span className={'chip-status ' + chip.c} title="حالة الحفظ">{chip.t}</span>}
          <CloudChip />
          {!viewer && <PrinterChip />}
          <div className="who">{st.attendance.enabled && !viewer && <button className="btn sm ghost-inv" onClick={() => openAttendance(s)} title="تسجيل حضور / انصراف"><Clock className="ic" aria-hidden /><span className="only-wide">الحضور</span></button>}<span>{s.user.name}</span><button className="icon-btn" onClick={() => { setTheme(isDark() ? 'light' : 'dark'); tick((x) => x + 1); }} aria-label={isDark() ? 'الوضع الفاتح' : 'الوضع الداكن'} title={isDark() ? 'الوضع الفاتح' : 'الوضع الداكن'}>{isDark() ? <Sun className="ic" aria-hidden /> : <Moon className="ic" aria-hidden />}</button><button className="btn sm ghost-inv" onClick={() => s.logout()}><Lock className="ic" aria-hidden />قفل</button></div>
        </header>
        {(st.demo || warning) && <div className={'banner' + (warning ? ' bad' : '')}>{warning || 'وضع التجربة — الفواتير ليست حقيقية'}</div>}
        {viewer && <div className="banner view">وضع المتابعة عن بُعد — يمكنك تعديل المنتجات والأسعار. البيع والجرد والاستلام من جهاز المحل.</div>}
        <main className="main">{
          cur.id === 'sell' ? <Sell /> : cur.id === 'sales' ? <SalesScreen /> : cur.id === 'shift' ? <ShiftScreen /> :
          cur.id === 'stock' ? <InventoryScreen /> : cur.id === 'production' ? <ProductionScreen /> : cur.id === 'monitor' ? <MonitorScreen /> : cur.id === 'attendance' ? <AttendanceScreen /> : cur.id === 'reports' ? <ReportsScreen /> : <SettingsScreen />
        }</main>
        <nav className="nav" aria-label="التنقل">
          {allowed.map((r) => <a key={r.id} href={'#' + r.id} className={cur.id === r.id ? 'on' : ''} aria-current={cur.id === r.id ? 'page' : undefined}><span className="ni" aria-hidden><r.icon className="ic" /></span>{r.label}</a>)}
        </nav>
      </div>
    );
  }
  return <>{body}<UiHost /><PrintArea /></>;
}

/** Receipt printer status, always in sight. When it is not connected, one tap reconnects it. */
function PrinterChip() {
  const on = useSyncExternalStore(onPrinterChange, printerConnected);
  if (!usbPrintingSupported()) return null;
  if (on) return <span className="chip-status good printer-chip" title="الطابعة متصلة"><Printer className="ic" aria-hidden /><span className="only-wide">الطابعة متصلة</span></span>;
  return (
    <button className="chip-status bad printer-chip" onClick={() => pairPrinter().then((n) => toast('تم ربط الطابعة: ' + n), (e) => toast(e?.message || 'تعذّر ربط الطابعة', true))}>
      <Printer className="ic" aria-hidden />الطابعة غير متصلة — اضغط للربط
    </button>
  );
}
