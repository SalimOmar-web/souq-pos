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
    try { repo = new IdbRepo(); } catch { repo = new MemoryRepo(); warning = 'المتصفح لا يسمح بالتخزين — البيانات لن تُحفظ.'; }
  }
  let store: PosStore;
  try { store = await new PosStore(repo, device).init(); }
  catch { store = await new PosStore(new MemoryRepo(), device).init(); warning = 'تعذّر فتح قاعدة البيانات — البيانات لن تُحفظ.'; }
  window.addEventListener('beforeunload', (e) => { if (store.repo.status().pending) { e.preventDefault(); e.returnValue = ''; } });
  restorePrinter();
  root.render(<StoreCtx.Provider value={store}><App warning={warning} /></StoreCtx.Provider>);
}

boot().catch((e) => { root.render(<div className="setup"><h1>تعذّر التشغيل</h1><p>{String(e?.message || e)}</p></div>); });
