import '@fontsource/ibm-plex-sans-arabic/arabic-400.css';
import '@fontsource/ibm-plex-sans-arabic/arabic-600.css';
import '@fontsource/ibm-plex-sans-arabic/arabic-700.css';
import '@fontsource/ibm-plex-sans-arabic/latin-400.css';
import '@fontsource/ibm-plex-sans-arabic/latin-600.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { CloudRepo } from './core/cloudRepo';
import { IdbRepo } from './core/idbRepo';
import { MemoryRepo, type Repo } from './core/repo';
import { PosStore } from './core/store';
import { TARGET, getDevice, setDownloads } from './platform';
import { App } from './ui/App';
import { restorePrinter } from './devices/usbPrinter';
import { applyTheme } from './ui/theme';
import { cloudCfg, cloudReady, getBackend, saveCfg, startTillSync } from './cloud/runtime';

applyTheme();
import { StoreCtx } from './ui/kit';

const root = createRoot(document.getElementById('root')!);
const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

async function waitForClaude(ms: number): Promise<any> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const c = (window as any).claude; if (c?.use) return c; await new Promise((r) => setTimeout(r, 100)); }
  return null;
}

async function boot() {
  const device = getDevice();
  let repo: Repo; let warning: string | undefined;
  if (TARGET === 'cloud') {
    const claude = await waitForClaude(4000);
    const db = claude ? await withTimeout(claude.use('db').catch(() => null), 10000, null) : null;
    if (claude) claude.use('downloads').then(setDownloads, () => {});
    if (db) repo = new CloudRepo(db, device);
    else {
      warning = 'تعذّر الاتصال بالتخزين السحابي — سجّل الدخول إلى claude.ai. البيانات الآن مؤقتة على هذا المتصفح.';
      repo = typeof indexedDB !== 'undefined' ? new IdbRepo('souq-pos-cloud-fallback') : new MemoryRepo();
    }
  } else {
    const cfg = cloudReady() ? cloudCfg() : null;
    repo = undefined as unknown as Repo;
    if (cfg?.mode === 'viewer') {
      // the owner's phone: a live, read-only view of the shop from the cloud
      try {
        const b = await getBackend(true);
        const u = await withTimeout(b.ready(), 8000, null);
        if (u && u.uid === cfg.uid) { const { CloudViewRepo } = await import('./cloud/viewRepo'); repo = new CloudViewRepo(b, cfg.days || 35); }
        else { saveCfg(null); warning = 'انتهت جلسة المتابعة — سجّل الدخول من جديد.'; }
      } catch { warning = 'تعذّر الاتصال بالسحابة — تحقق من الإنترنت ثم أعد فتح التطبيق.'; }
    }
    if (!repo) {
      try {
        const idb = new IdbRepo(); repo = idb;
        // the shop's tablet: every change is also queued for the cloud, in the same transaction
        if (cfg?.mode === 'till') idb.syncOn = true;
      } catch { repo = new MemoryRepo(); warning = 'المتصفح لا يسمح بالتخزين — البيانات لن تُحفظ.'; }
    }
  }
  let store: PosStore;
  try { store = await new PosStore(repo, device).init(); }
  catch { store = await new PosStore(new MemoryRepo(), device).init(); warning = 'تعذّر فتح قاعدة البيانات — البيانات لن تُحفظ.'; }
  window.addEventListener('beforeunload', (e) => { if (store.repo.status().pending) { e.preventDefault(); e.returnValue = ''; } });
  restorePrinter();
  root.render(<StoreCtx.Provider value={store}><App warning={warning} /></StoreCtx.Provider>);
  // sending to the cloud starts after the till is on screen, and never holds it up
  if (TARGET === 'pwa' && cloudReady() && cloudCfg()?.mode === 'till' && store.repo instanceof IdbRepo) {
    setTimeout(() => startTillSync(store).catch((e) => console.warn('cloud sync', e)), 1500);
  }
}

boot().catch((e) => { root.render(<div className="setup"><h1>تعذّر التشغيل</h1><p>{String(e?.message || e)}</p></div>); });
