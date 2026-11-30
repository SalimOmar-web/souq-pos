import { useMemo, useState } from 'react';
import { fmt, fmtQty, sar } from '../core/money';
import { roleAtLeast } from '../core/store';
import type { Refund, Sale } from '../core/types';
import { addDays, fmtTime, normDigits, riyadhDate } from '../core/util';
import { Field, Modal, approve, attempt, openDialog, useStore } from './kit';
import { ReceiptActions, RefundReceipt, SaleReceipt } from './Receipt';

export function SalesScreen() {
  const s = useStore();
  const [q, setQ] = useState('');
  const [range, setRange] = useState<'today' | '7' | 'all'>('today');
  const today = riyadhDate(Date.now());
  const from = range === 'today' ? today : range === '7' ? addDays(today, -6) : '0000';
  const rows = useMemo(() => {
    const n = normDigits(q).trim().toUpperCase();
    const all: ({ k: 'sale'; d: Sale } | { k: 'ref'; d: Refund })[] = [
      ...s.data.sales.map((d) => ({ k: 'sale' as const, d })), ...s.data.refunds.map((d) => ({ k: 'ref' as const, d })),
    ];
    return all.filter((r) => (n ? r.d.no.toUpperCase().includes(n) || (r.k === 'ref' && r.d.saleNo.includes(n)) : r.d.bizDate >= from))
      .sort((a, b) => b.d.ts - a.d.ts).slice(0, 300);
  }, [s.getVersion(), q, from]);
  return (
    <div className="page">
      <div className="page-h"><h1>الفواتير</h1>
        <div className="seg">{(['today', '7', 'all'] as const).map((r) => <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>{r === 'today' ? 'اليوم' : r === '7' ? '7 أيام' : 'الكل'}</button>)}</div>
      </div>
      <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث برقم الفاتورة" inputMode="search" />
      <ul className="doc-list">
        {rows.map((r) => (
          <li key={r.d.id}><button className="doc" onClick={() => (r.k === 'sale' ? viewSale(r.d) : viewRefund(r.d))}>
            <span className={'badge ' + (r.k === 'ref' ? 'neg' : '')}>{r.k === 'ref' ? 'مرتجع' : 'بيع'}</span>
            <span className="num" dir="ltr">{r.d.no}</span>
            <span className="muted">{fmtTime(r.d.ts)} · {r.d.userName}</span>
            <b className={'num ' + (r.k === 'ref' ? 'neg' : '')}>{r.k === 'ref' ? '-' : ''}{fmt(r.d.total)}</b>
          </button></li>
        ))}
        {!rows.length && <li className="empty">لا توجد فواتير في هذه الفترة</li>}
      </ul>
    </div>
  );

  function viewSale(sale: Sale) {
    const st = s.settings;
    const node = <SaleReceipt sale={sale} st={st} copy />;
    const refunded = s.data.refunds.filter((r) => r.saleId === sale.id);
    openDialog<void>((close) => (
      <Modal title={`فاتورة ${sale.no}`} onClose={() => close()} footer={<>
        <ReceiptActions node={node} name={`invoice-${sale.no}`} width={st.receiptWidth} />
        <button className="btn danger" onClick={() => { close(); doRefund(sale); }}>استرجاع</button></>}>
        {refunded.length > 0 && <p className="note">مرتجعات على هذه الفاتورة: {refunded.map((r) => r.no).join('، ')}</p>}
        <div className="receipt-wrap">{node}</div>
      </Modal>
    ));
  }
  function viewRefund(r: Refund) {
    const st = s.settings;
    const node = <RefundReceipt r={r} st={st} />;
    openDialog<void>((close) => <Modal title={`إشعار ${r.no}`} onClose={() => close()} footer={<ReceiptActions node={node} name={`credit-${r.no}`} width={st.receiptWidth} />}><div className="receipt-wrap">{node}</div></Modal>);
  }
  async function doRefund(sale: Sale) {
    if (!s.currentShift()) { await attempt(() => { throw new Error('افتح الوردية أولاً لتسجيل الاسترجاع'); }); return; }
    let approver = undefined;
    if (!roleAtLeast(s.user!.role, 'supervisor')) {
      const u = await approve(s, 'supervisor', `استرجاع على الفاتورة ${sale.no}`);
      if (!u) return; approver = u;
    }
    const r = await openDialog<Refund | null>((close) => <RefundDlg sale={sale} approver={approver} close={close} />);
    if (r) viewRefund(r);
  }
}

function RefundDlg({ sale, approver, close }: { sale: Sale; approver?: any; close: (r: Refund | null) => void }) {
  const s = useStore();
  const [sel, setSel] = useState<Record<number, { qty: string; restock: boolean }>>({});
  const [method, setMethod] = useState<'cash' | 'card'>(sale.payments.some((p) => p.method === 'cash') ? 'cash' : 'card');
  const [reason, setReason] = useState('');
  const req = sale.lines.map((l, idx) => {
    const v = sel[idx]; if (!v || !v.qty) return { idx, qty: 0, restock: true };
    const n = Number(normDigits(v.qty));
    return { idx, qty: l.unit === 'kg' ? Math.round(n) : Math.round(n * 1000), restock: v.restock };
  });
  return (
    <Modal wide title={`استرجاع من ${sale.no}`} onClose={() => close(null)} footer={
      <button className="btn danger block" onClick={async () => { const r = await attempt(() => s.refund(sale, req, method, reason, approver), 'تم الاسترجاع'); if (r) close(r); }}>تنفيذ الاسترجاع</button>}>
      <table className="tbl"><thead><tr><th>الصنف</th><th>المباع</th><th>المتبقي</th><th>{'الكمية المسترجعة'}</th><th>يعود للمخزون</th></tr></thead><tbody>
        {sale.lines.map((l, idx) => {
          const left = l.qty - s.refundedQty(sale, idx).q;
          const v = sel[idx] || { qty: '', restock: true };
          return (
            <tr key={idx}><td>{l.name}</td><td className="num">{fmtQty(l.qty, l.unit)}</td><td className="num">{fmtQty(left, l.unit)}</td>
              <td><input className="num sm" inputMode="decimal" disabled={left <= 0} value={v.qty} placeholder={l.unit === 'kg' ? 'غرام' : '0'} onChange={(e) => setSel({ ...sel, [idx]: { ...v, qty: e.target.value } })} />
                {left > 0 && <button className="link" onClick={() => setSel({ ...sel, [idx]: { ...v, qty: String(l.unit === 'kg' ? left : left / 1000) } })}>الكل</button>}</td>
              <td><input type="checkbox" checked={v.restock} onChange={(e) => setSel({ ...sel, [idx]: { ...v, restock: e.target.checked } })} aria-label="يعود للمخزون" /></td></tr>
          );
        })}
      </tbody></table>
      <p className="hint">ألغِ «يعود للمخزون» للمنتج التالف أو المفتوح الذي لا يُعاد بيعه.</p>
      <div className="seg"><button className={method === 'cash' ? 'on' : ''} onClick={() => setMethod('cash')}>إعادة نقداً</button><button className={method === 'card' ? 'on' : ''} onClick={() => setMethod('card')}>إعادة للبطاقة (من جهاز الشبكة)</button></div>
      <Field label="سبب الاسترجاع"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="المنتج غير مناسب للعميل" /></Field>
      <p className="muted">المبلغ الأصلي {sar(sale.total)}</p>
    </Modal>
  );
}
