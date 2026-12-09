// Direct USB printing (WebUSB) from the app installed through Chrome on Android, Windows or macOS.
// Not available inside the Android APK (WebView has no WebUSB) or in the claude.ai cloud page.

import { isNative, TARGET } from '../platform';

const EPSON = 0x04b8;
type UsbEndpoint = { endpointNumber: number; direction: 'in' | 'out'; type: string };
type UsbAlt = { interfaceClass: number; endpoints: UsbEndpoint[] };
type UsbIface = { interfaceNumber: number; alternate: UsbAlt; alternates: UsbAlt[]; claimed: boolean };
type UsbDevice = {
  vendorId: number; productId: number; productName?: string; manufacturerName?: string; serialNumber?: string; opened: boolean;
  configuration: { interfaces: UsbIface[] } | null;
  open(): Promise<void>; close(): Promise<void>; selectConfiguration(n: number): Promise<void>;
  claimInterface(n: number): Promise<void>; transferOut(ep: number, data: Uint8Array): Promise<{ status: string; bytesWritten: number }>; forget?(): Promise<void>;
};

const usb = (): any => (navigator as any).usb;
export const usbPrintingSupported = () => TARGET === 'pwa' && !isNative() && !!usb();

let device: UsbDevice | null = null;
let endpoint = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
export const onPrinterChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const printerConnected = () => !!device;
export const printerLabel = () => (device ? `${device.manufacturerName || 'USB'} ${device.productName || ''}`.trim() : '');

function pickInterface(d: UsbDevice): { iface: number; ep: number } | null {
  const ifs = d.configuration?.interfaces || [];
  const scored = ifs.map((i) => {
    const alt = i.alternate || i.alternates[0];
    const ep = alt?.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
    return { i, alt, ep, score: !ep ? -1 : alt.interfaceClass === 7 ? 2 : alt.interfaceClass === 0xff ? 1 : 0 };
  }).filter((x) => x.score >= 0).sort((a, b) => b.score - a.score);
  return scored[0] ? { iface: scored[0].i.interfaceNumber, ep: scored[0].ep!.endpointNumber } : null;
}

async function ready(): Promise<UsbDevice> {
  if (!device) throw new Error('لا توجد طابعة USB موصولة — اربطها من الإعدادات');
  const d = device;
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(1);
  const pick = pickInterface(d);
  if (!pick) throw new Error('الطابعة لا تعرض منفذ طباعة USB');
  const iface = d.configuration!.interfaces.find((i) => i.interfaceNumber === pick.iface)!;
  if (!iface.claimed) await d.claimInterface(pick.iface);
  endpoint = pick.ep;
  return d;
}

/** Ask the user to choose the printer (must run from a tap). */
export async function pairPrinter(): Promise<string> {
  if (!usbPrintingSupported()) throw new Error('الطباعة المباشرة عبر USB تعمل في التطبيق المثبّت من Chrome فقط');
  let d: UsbDevice;
  try {
    d = await usb().requestDevice({ filters: [{ vendorId: EPSON }, { classCode: 7 }] });
  } catch (e: any) {
    if (e?.name === 'NotFoundError') throw new Error('لم يتم اختيار طابعة — تأكد أن الطابعة موصولة ومشغّلة');
    throw e;
  }
  device = d;
  try { await ready(); } catch (e) { device = null; emit(); throw e; }
  emit();
  return printerLabel();
}

/** Reconnect silently to a printer that was paired before (no tap needed). */
export async function restorePrinter() {
  if (!usbPrintingSupported()) return;
  try {
    const list: UsbDevice[] = await usb().getDevices();
    device = list.find((d) => d.vendorId === EPSON) || list.find((d) => pickInterface(d) || !d.configuration) || null;
  } catch { device = null; }
  emit();
  const u = usb();
  u.addEventListener?.('connect', (ev: any) => { if (!device) { device = ev.device; emit(); } });
  u.addEventListener?.('disconnect', (ev: any) => { if (device && ev.device === device) { device = null; emit(); } });
}

export async function forgetPrinter() {
  const d = device; device = null; emit();
  try { if (d?.opened) await d.close(); await d?.forget?.(); } catch { /* ignore */ }
}

export async function sendToPrinter(bytes: Uint8Array) {
  let d: UsbDevice;
  try { d = await ready(); } catch (e: any) {
    if (!device) throw e;
    // the tablet slept or the cable was re-plugged: reopen once before giving up
    try { await device.close(); } catch { /* already closed */ }
    try { d = await ready(); } catch { throw new Error('تعذّر الاتصال بالطابعة — افصل كابل USB وأعد توصيله ثم اطبع مرة أخرى'); }
  }
  for (let i = 0; i < bytes.length; i += 16384) {
    let r: { status: string };
    try { r = await d.transferOut(endpoint, bytes.subarray(i, i + 16384)); }
    catch { throw new Error(device ? 'انقطع الاتصال بالطابعة أثناء الطباعة — اطبع مرة أخرى' : 'الطابعة فُصلت — أعد توصيل كابل USB'); }
    if (r.status !== 'ok') throw new Error('توقفت الطباعة — تأكد من الورق وغطاء الطابعة');
  }
}

// per-device preferences
const K = 'souqpos.printer.';
export const getPref = (k: 'auto', def = false) => { try { const v = localStorage.getItem(K + k); return v === null ? def : v === '1'; } catch { return def; } };
export const setPref = (k: 'auto', v: boolean) => { try { localStorage.setItem(K + k, v ? '1' : '0'); } catch { /* ignore */ } emit(); };
