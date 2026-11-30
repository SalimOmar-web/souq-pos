// Differences between the installable Android app (PWA, on-device storage) and the cloud edition (claude.ai page).
export const TARGET: 'pwa' | 'cloud' = (import.meta as any).env?.VITE_TARGET === 'cloud' ? 'cloud' : 'pwa';

let downloadsNs: any = null;
export function setDownloads(ns: any) { downloadsNs = ns; }

/** running inside the Android APK (Capacitor WebView) */
export const isNative = () => !!(window as any).Capacitor?.isNativePlatform?.();
export const canPrint = () => TARGET === 'pwa' && !isNative() && typeof window.print === 'function';
export const canSaveFiles = () => TARGET === 'pwa' || !!downloadsNs;
export const hasLiveCamera = () => TARGET === 'pwa' && !!navigator.mediaDevices?.getUserMedia;
export const hasBarcodeDetector = () => 'BarcodeDetector' in window;

export async function saveFile(filename: string, data: string | Blob, mime = 'text/plain;charset=utf-8') {
  const blob = typeof data === 'string' ? new Blob([data], { type: mime }) : data;
  if (TARGET === 'cloud') {
    if (!downloadsNs) throw new Error('تنزيل الملفات غير متاح في هذا العرض');
    const buf = new Uint8Array(await blob.arrayBuffer());
    await downloadsNs.save({ filename, data: buf });
    return;
  }
  if (isNative()) {
    // APK: write to the app cache, then open Android's share sheet (Drive, WhatsApp, email, a printer app…)
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const res = await Filesystem.writeFile({ path: filename, data: btoa(bin), directory: Directory.Cache });
    await Share.share({ title: filename, url: res.uri });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function shareText(title: string, text: string): Promise<boolean> {
  if (TARGET === 'pwa' && (navigator as any).share) {
    try { await (navigator as any).share({ title, text }); return true; } catch { return false; }
  }
  return false;
}

export function getDevice(): string {
  try {
    let d = localStorage.getItem('souqpos.device');
    if (!d) { d = 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)] + String(Math.floor(Math.random() * 9) + 1); localStorage.setItem('souqpos.device', d); }
    return d;
  } catch { return 'W' + String(Math.floor(Math.random() * 9) + 1); }
}
export function setDevice(code: string) { try { localStorage.setItem('souqpos.device', code); } catch { /* ignore */ } }
