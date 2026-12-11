import React, { useEffect, useState } from 'react';
import qrcode from 'qrcode-generator';
import { renderToStaticMarkup } from 'react-dom/server';
import { fmt, fmtQty } from '../core/money';
import type { Refund, Sale, Settings } from '../core/types';
import { fmtTime } from '../core/util';
import { phase1Qr, isoUtc } from '../core/zatca';
import { METHOD_LABEL } from '../core/reports';
import { canPrint, saveFile } from '../platform';
import { toast } from './kit';
import { Download, Printer } from 'lucide-react';
import { escposRaster } from '../devices/escpos';
import { rasterizeElement } from '../devices/rasterize';
import { pairPrinter, printerConnected, sendToPrinter, usbPrintingSupported } from '../devices/usbPrinter';

export function QrSvg({ text, size = 132 }: { text: string; size?: number }) {
  const q = qrcode(0, 'M'); q.addData(text, 'Byte'); q.make();
  const n = q.getModuleCount(); let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
  return <svg className="qr" width={size} height={size} viewBox={`0 0 ${n + 4} ${n + 4}`} shapeRendering="crispEdges" role="img" aria-label="رمز الاستجابة السريعة للفاتورة"><rect width={n + 4} height={n + 4} fill="#fff" /><path d={d} fill="#000" /></svg>;
}

const Row = ({ k, v, b }: { k: string; v: string; b?: boolean }) => <div className={'r-row' + (b ? ' b' : '')}><span>{k}</span><span className="num" dir="ltr">{v}</span></div>;

export function SaleReceipt({ sale, st, copy }: { sale: Sale; st: Settings; copy?: boolean }) {
  const cash = sale.payments.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
  return (
    <div className={'receipt w' + st.receiptWidth}>
      {sale.demo && <div className="r-demo">نسخة تدريب — ليست فاتورة حقيقية</div>}
      <div className="r-head">
        <b className="r-store">{st.storeName}</b>
        {st.storeNameEn && <span dir="ltr">{st.storeNameEn}</span>}
        {st.address && <span>{st.address}</span>}
        {sale.taxInvoice && <span>الرقم الضريبي: <b dir="ltr">{st.vatNo}</b></span>}
        {st.crNo && <span>السجل التجاري: <span dir="ltr">{st.crNo}</span></span>}
      </div>
      <div className="r-title">{sale.taxInvoice ? 'فاتورة ضريبية مبسطة' : 'إيصال بيع'}{copy ? ' — نسخة' : ''}</div>
      <Row k="رقم الفاتورة" v={sale.no} />
      <Row k="التاريخ" v={fmtTime(sale.ts)} />
      <Row k="الكاشير" v={sale.userName} />
      {sale.customer?.vatNo && <Row k="الرقم الضريبي للعميل" v={sale.customer.vatNo} />}
      <table className="r-lines"><thead><tr><th>الصنف</th><th>الكمية</th><th>المبلغ</th></tr></thead><tbody>
        {sale.lines.map((l, i) => (
          <tr key={i}><td>{l.name}<small dir="ltr">{fmt(l.price)}{l.unit === 'kg' ? ' /kg' : ''}</small></td><td className="num">{fmtQty(l.qty, l.unit)}</td><td className="num" dir="ltr">{fmt(l.gross)}</td></tr>
        ))}
      </tbody></table>
      {sale.lines.some((l) => l.disc > 0) && <Row k="الخصم" v={'-' + fmt(sale.lines.reduce((a, l) => a + l.disc, 0))} />}
      {sale.taxInvoice && <><Row k="الإجمالي قبل الضريبة" v={fmt(sale.net)} /><Row k={`ضريبة القيمة المضافة ${st.vatRate / 100}%`} v={fmt(sale.vat)} /></>}
      <Row k="الإجمالي شامل الضريبة" v={fmt(sale.total) + ' SAR'} b />
      {sale.payments.map((p, i) => <Row key={i} k={METHOD_LABEL[p.method] + (p.approval ? ` (${p.approval})` : '')} v={fmt(p.amount)} />)}
      {cash > 0 && <><Row k="المدفوع نقداً" v={fmt(sale.tendered)} /><Row k="الباقي" v={fmt(sale.change)} /></>}
      {st.footer && <p className="r-foot">{st.footer}</p>}
      {st.returnPolicyOn && st.returnPolicy && <p className="r-policy">{st.returnPolicy}</p>}
      {sale.qr && <div className="r-qr"><QrSvg text={sale.qr} /></div>}
    </div>
  );
}

export function RefundReceipt({ r, st }: { r: Refund; st: Settings }) {
  const tax = st.vatRegistered && r.vat >= 0;
  const qr = tax ? phase1Qr({ seller: st.storeName, vatNo: st.vatNo, isoTime: isoUtc(r.ts), total: r.total, vat: r.vat }) : '';
  return (
    <div className={'receipt w' + st.receiptWidth}>
      {r.demo && <div className="r-demo">نسخة تدريب — ليست فاتورة حقيقية</div>}
      <div className="r-head"><b className="r-store">{st.storeName}</b>{tax && <span>الرقم الضريبي: <b dir="ltr">{st.vatNo}</b></span>}</div>
      <div className="r-title">{tax ? 'إشعار دائن مبسط (مرتجع)' : 'إيصال مرتجع'}</div>
      <Row k="رقم الإشعار" v={r.no} />
      <Row k="مرجع الفاتورة الأصلية" v={r.saleNo} />
      <Row k="التاريخ" v={fmtTime(r.ts)} />
      <Row k="السبب" v={r.reason} />
      <table className="r-lines"><thead><tr><th>الصنف</th><th>الكمية</th><th>المبلغ</th></tr></thead><tbody>
        {r.lines.map((l, i) => <tr key={i}><td>{l.name}</td><td className="num">{fmtQty(l.qty, l.unit)}</td><td className="num" dir="ltr">{fmt(l.gross)}</td></tr>)}
      </tbody></table>
      {tax && <><Row k="الإجمالي قبل الضريبة" v={fmt(r.net)} /><Row k="ضريبة القيمة المضافة" v={fmt(r.vat)} /></>}
      <Row k={r.method === 'cash' ? 'المبلغ المعاد نقداً' : 'المبلغ المعاد للبطاقة'} v={fmt(r.total) + ' SAR'} b />
      {qr && <div className="r-qr"><QrSvg text={qr} /></div>}
    </div>
  );
}

// ---------- printing ----------
type PrintJob = { node: React.ReactNode; dots?: number };
let setJob: ((j: PrintJob | null) => void) | null = null;
let onRendered: (() => void) | null = null;
export function PrintArea() {
  const [job, setJ] = useState<PrintJob | null>(null);
  useEffect(() => { setJob = setJ; return () => { setJob = null; }; }, []);
  useEffect(() => { if (job && onRendered) { const f = onRendered; onRendered = null; requestAnimationFrame(() => requestAnimationFrame(f)); } }, [job]);
  return (
    <>
      <div id="print-area" aria-hidden>{job && !job.dots ? job.node : null}</div>
      {job?.dots ? <div id="raster-area" aria-hidden style={{ width: job.dots / 2 }}>{job.node}</div> : null}
    </>
  );
}
function pageSize() {
  let el = document.getElementById('page-size') as HTMLStyleElement | null;
  if (!el) { el = document.createElement('style'); el.id = 'page-size'; el.media = 'print'; document.head.appendChild(el); }
  return el;
}
const renderJob = (job: PrintJob) => new Promise<void>((res) => { onRendered = res; setJob!(job); });

// jobs run one after another, so a reprint tapped during auto-print never mixes two receipts
let queue: Promise<unknown> = Promise.resolve();

/** Prints on the paired USB receipt printer when there is one, otherwise through the system print dialog. */
export function printNode(node: React.ReactNode, width: 58 | 80 | 'a4' = 80): Promise<void> {
  const job = queue.then(() => printNow(node, width));
  queue = job.catch(() => {});
  return job;
}

async function printNow(node: React.ReactNode, width: 58 | 80 | 'a4') {
  if (!setJob) return;
  if (printerConnected() && width !== 'a4') {
    const dots = width === 58 ? 384 : 576; // printable dots at 203 dpi
    await renderJob({ node, dots });
    // a printer out of paper or with the cover open holds the data until it is fixed; say so instead of waiting silently
    const stall = setTimeout(() => toast('الطابعة لا تستجيب — تحقق من الورق وغطاء الطابعة، وستكمل الطباعة تلقائياً', true), 6000);
    try {
      const el = document.querySelector<HTMLElement>('#raster-area .receipt');
      if (!el) throw new Error('تعذّر تجهيز الإيصال للطباعة');
      const { bitmap } = await rasterizeElement(el, dots);
      await sendToPrinter(escposRaster(bitmap));
    } finally { clearTimeout(stall); setJob(null); }
    return;
  }
  document.documentElement.dataset.paper = String(width);
  pageSize().textContent = '';
  if (width !== 'a4' && !/Android/i.test(navigator.userAgent)) {
    // Android's print dialog picks the paper itself; there the receipt simply fills the chosen paper width.
    // measure the receipt at the roll width (96 px per inch) and ask for a page that long; printers that
    // honour CSS page sizes print it edge to edge, others (Android's dialog) still get a full-width receipt
    const mm = width === 58 ? 58 : 80;
    await renderJob({ node, dots: Math.round((mm / 25.4) * 96 * 2) });
    const h = document.querySelector<HTMLElement>('#raster-area .receipt')?.getBoundingClientRect().height || 600;
    pageSize().textContent = `@page { size: ${mm}mm ${Math.ceil((h * 25.4) / 96) + 10}mm; margin: 0 }`;
  }
  await renderJob({ node });
  window.print();
}

const RECEIPT_CSS = `body{font-family:'IBM Plex Sans Arabic',Tahoma,sans-serif;margin:0;display:flex;justify-content:center;background:#eee}
.receipt{background:#fff;color:#000;padding:10px 12px;width:76mm;font-size:12px;line-height:1.45}.receipt.w58{width:54mm}
.r-head{display:flex;flex-direction:column;align-items:center;text-align:center}.r-store{font-size:16px}
.r-title{text-align:center;font-weight:700;border-block:1px dashed #000;margin:6px 0;padding:3px 0}
.r-row{display:flex;justify-content:space-between;gap:8px}.r-row.b{font-weight:700;font-size:14px;border-top:1px dashed #000;margin-top:4px;padding-top:3px}
.r-lines{width:100%;border-collapse:collapse;margin:6px 0}.r-lines th{border-bottom:1px solid #000;text-align:start;font-size:11px}.r-lines td{vertical-align:top;padding:2px 0}.r-lines td:nth-child(2),.r-lines th:nth-child(2){text-align:center;white-space:nowrap;padding:0 8px}.r-lines td:nth-child(3),.r-lines th:nth-child(3){text-align:end;white-space:nowrap}.r-lines td small{display:block;color:#444}
.r-qr{display:flex;justify-content:center;margin:8px 0}.r-foot,.r-policy{text-align:center;margin:4px 0}.r-policy{font-size:10px}
.r-demo{text-align:center;border:2px solid #000;font-weight:700;margin-bottom:6px}.num{font-variant-numeric:tabular-nums}`;

export async function downloadReceipt(node: React.ReactElement, name: string) {
  const html = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${name}</title><style>${RECEIPT_CSS}</style></head><body>${renderToStaticMarkup(node)}</body></html>`;
  await saveFile(name + '.html', html, 'text/html;charset=utf-8');
}

/** Print button: on a tablet with USB printing it reconnects the printer first if needed (the tap allows Chrome to ask). */
export async function printWithPairing(node: React.ReactNode, width: 58 | 80) {
  try {
    if (usbPrintingSupported() && !printerConnected()) await pairPrinter();
    await printNode(node, width);
    if (printerConnected()) toast('تمت الطباعة');
  } catch (e: any) { toast(e?.message || 'تعذّرت الطباعة', true); }
}

export function ReceiptActions({ node, name, width, secondary }: { node: React.ReactElement; name: string; width: 58 | 80; secondary?: boolean }) {
  return (
    <>
      {canPrint() && <button className={'btn ' + (secondary ? 'ghost' : 'primary')} onClick={() => printWithPairing(node, width)}><Printer className="ic" aria-hidden />طباعة</button>}
      <button className="btn ghost" onClick={() => downloadReceipt(node, name).then(() => toast('تم الحفظ'), (e) => toast(e?.message || 'تعذّر الحفظ', true))}><Download className="ic" aria-hidden />حفظ نسخة</button>
    </>
  );
}
