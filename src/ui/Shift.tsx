import { useState } from 'react';
import { fmt, sar, toH } from '../core/money';
import type { Shift as ShiftT, Settings } from '../core/types';
import { fmtTime } from '../core/util';
import { METHOD_LABEL } from '../core/reports';
import type { PosStore } from '../core/store';
import { Field, Modal, Stat, attempt, openDialog, useStore } from './kit';
import { ReceiptActions } from './Receipt';

export function OpenShift() {
  const s = useStore();
  const [f, setF] = useState('');
  const v = f === '' ? NaN : toH(f);
  return (
    <div className="center-card">
      <h1>فتح الوردية</h1>
      <p className="muted">أدخل المبلغ النقدي الموجود في الدرج قبل البدء.</p>
      <Field label="مبلغ الافتتاح (ريال)"><input className="big-input num" inputMode="decimal" value={f} onChange={(e) => setF(e.target.value)} placeholder="200" autoFocus /></Field>
      <div className="quick">{[0, 100, 200, 500].map((x) => <button key={x} className="btn ghost" onClick={() => setF(String(x))}>{x}</button>)}</div>
      <button className="btn primary xl block" disabled={!(v >= 0)} onClick={() => attempt(() => s.openShift(v), 'تم فتح الوردية')}>فتح الوردية</button>
    </div>
  );
}

const DENOMS = [50000, 20000, 10000, 5000, 1000, 500, 100, 50, 25, 10, 5];

export function ShiftScreen() {
  const s = useStore();
  const sh = s.currentShift();
  const closed = s.data.shifts.filter((x) => x.closedAt).sort((a, b) => b.closedAt! - a.closedAt!).slice(0, 30);
  return (
    <div className="page">
      {sh ? <CurrentShift sh={sh} /> : <OpenShift />}
      <h2 className="sec">الورديات السابقة</h2>
      <div className="table-wrap"><table className="tbl stack">
        <thead><tr><th>التاريخ</th><th>الكاشير</th><th>المتوقع</th><th>المعدود</th><th>الفرق</th><th></th></tr></thead>
        <tbody>{closed.map((x) => (
          <tr key={x.id}><td>{fmtTime(x.openedAt)}</td><td>{x.userName}</td><td className="num">{fmt(x.expected || 0)}</td><td className="num">{fmt(x.counted || 0)}</td>
            <td className={'num ' + ((x.variance || 0) < 0 ? 'neg' : (x.variance || 0) > 0 ? 'pos' : '')}>{fmt(x.variance || 0)}</td>
            <td><button className="link" onClick={() => showZ(s, x)}>تقرير Z</button></td></tr>
        ))}</tbody>
      </table>{!closed.length && <p className="muted">لا توجد ورديات مغلقة بعد.</p>}</div>
    </div>
  );
}

function CurrentShift({ sh }: { sh: ShiftT }) {
  const s = useStore();
  const sum = s.shiftSummary(sh);
  const move = (kind: 'in' | 'out') => openDialog<void>((close) => <CashMoveDlg kind={kind} close={close} />);
  return (
    <>
      <div className="page-h"><h1>الوردية الحالية</h1><span className="muted">فُتحت {fmtTime(sh.openedAt)} · {sh.userName} · يوم العمل {sh.bizDate}</span></div>
      <div className="stats">
        <Stat label="فواتير" value={String(sum.sales)} sub={sum.refunds ? `${sum.refunds} مرتجع` : undefined} />
        <Stat label="صافي المقبوضات" value={sar(sum.gross)} />
        <Stat label="الشبكة" value={sar(sum.cardTotal)} />
        <Stat label="المتوقع في الدرج" value={sar(sum.expected)} />
      </div>
      <div className="card">
        <div className="t-row"><span>مبلغ الافتتاح</span><span className="num">{fmt(sh.float)}</span></div>
        <div className="t-row"><span>مبيعات نقدية</span><span className="num">+{fmt(sum.cashSales)}</span></div>
        <div className="t-row"><span>مرتجعات نقدية</span><span className="num">-{fmt(sum.cashRefunds)}</span></div>
        <div className="t-row"><span>إيداع في الدرج</span><span className="num">+{fmt(sum.paidIn)}</span></div>
        <div className="t-row"><span>صرف من الدرج</span><span className="num">-{fmt(sum.paidOut)}</span></div>
        <div className="t-row grand"><span>المتوقع</span><b className="num">{sar(sum.expected)}</b></div>
        {Object.entries(sum.byMethod).filter(([m]) => m !== 'cash').map(([m, v]) => <div key={m} className="t-row"><span>{METHOD_LABEL[m as keyof typeof METHOD_LABEL]}</span><span className="num">{fmt(v)}</span></div>)}
      </div>
      {sum.moves.length > 0 && <div className="card">{sum.moves.map((m) => <div key={m.id} className="t-row"><span>{m.kind === 'in' ? 'إيداع' : 'صرف'} · {m.reason} · {m.userName}</span><span className="num">{fmt(m.amount)}</span></div>)}</div>}
      <div className="row gap wrap">
        <button className="btn ghost" onClick={() => move('in')}>+ إيداع نقدي</button>
        <button className="btn ghost" onClick={() => move('out')}>− صرف نقدي (مصروف)</button>
        <button className="btn primary" onClick={() => openDialog<void>((close) => <CloseDlg sh={sh} close={close} />)}>إغلاق الوردية وعدّ الدرج</button>
      </div>
    </>
  );
}

function CashMoveDlg({ kind, close }: { kind: 'in' | 'out'; close: () => void }) {
  const s = useStore();
  const [a, setA] = useState(''); const [r, setR] = useState('');
  return (
    <Modal title={kind === 'in' ? 'إيداع نقدي في الدرج' : 'صرف نقدي من الدرج'} onClose={close} footer={<button className="btn primary block" onClick={async () => { if (await attempt(() => s.cashMove(kind, toH(a), r), 'تم التسجيل') !== undefined) close(); }}>تسجيل</button>}>
      <Field label="المبلغ"><input className="num" inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} autoFocus /></Field>
      <Field label="السبب"><input value={r} onChange={(e) => setR(e.target.value)} placeholder={kind === 'in' ? 'فكّة من البنك' : 'شراء أكياس تغليف'} /></Field>
    </Modal>
  );
}

function CloseDlg({ sh, close }: { sh: ShiftT; close: () => void }) {
  const s = useStore();
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [total, setTotal] = useState('');
  const [card, setCard] = useState('');
  const [note, setNote] = useState('');
  const [revealed, setRevealed] = useState(false);
  const byDenoms = DENOMS.reduce((a, d) => a + d * (Number(counts[d]) || 0), 0);
  const counted = total ? toH(total) : byDenoms;
  const sum = s.shiftSummary(sh);
  const variance = counted - sum.expected;
  return (
    <Modal wide title="إغلاق الوردية" onClose={close} footer={!revealed
      ? <button className="btn primary block" disabled={!(counted >= 0)} onClick={() => setRevealed(true)}>تأكيد العدّ</button>
      : <button className="btn primary block" onClick={async () => { const r = await attempt(() => s.closeShift(counted, note, card ? toH(card) : undefined), 'تم إغلاق الوردية'); if (r) { close(); showZ(s, r); } }}>إغلاق الوردية</button>}>
      {!revealed ? <>
        <p className="muted">عدّ النقود في الدرج دون النظر إلى المبلغ المتوقع. أدخل عدد كل فئة أو الإجمالي مباشرة.</p>
        <div className="denoms">{DENOMS.map((d) => <label key={d} className="denom"><span className="num">{d >= 100 ? d / 100 : fmt(d)}</span><input className="num" inputMode="numeric" value={counts[d] || ''} onChange={(e) => setCounts({ ...counts, [d]: e.target.value })} placeholder="0" /></label>)}</div>
        <Field label="أو الإجمالي المعدود"><input className="big-input num" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} placeholder={fmt(byDenoms)} /></Field>
        <Field label="إجمالي تسوية جهاز الشبكة (اختياري)" hint="من إيصال إغلاق اليوم في جهاز الدفع"><input className="num" inputMode="decimal" value={card} onChange={(e) => setCard(e.target.value)} /></Field>
      </> : <>
        <div className="stats">
          <Stat label="المعدود" value={sar(counted)} />
          <Stat label="المتوقع" value={sar(sum.expected)} />
          <Stat label={variance < 0 ? 'عجز' : variance > 0 ? 'زيادة' : 'مطابق'} value={sar(variance)} tone={variance === 0 ? 'good' : 'bad'} />
          {card && <Stat label="فرق الشبكة" value={sar(toH(card) - sum.cardTotal)} tone={toH(card) === sum.cardTotal ? 'good' : 'bad'} />}
        </div>
        <Field label={variance !== 0 ? 'ملاحظة (مطلوبة بسبب الفرق)' : 'ملاحظة'}><textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} /></Field>
        <button className="link" onClick={() => setRevealed(false)}>إعادة العدّ</button>
      </>}
    </Modal>
  );
}

function ZReport({ sh, s, st }: { sh: ShiftT; s: PosStore; st: Settings }) {
  const sum = s.shiftSummary(sh);
  return (
    <div className={'receipt w' + st.receiptWidth}>
      <div className="r-head"><b className="r-store">{st.storeName}</b><span>تقرير إغلاق وردية (Z)</span></div>
      <div className="r-row"><span>الجهاز</span><span>{sh.device}</span></div>
      <div className="r-row"><span>فتح</span><span className="num" dir="ltr">{fmtTime(sh.openedAt)}</span></div>
      <div className="r-row"><span>إغلاق</span><span className="num" dir="ltr">{sh.closedAt ? fmtTime(sh.closedAt) : '—'}</span></div>
      <div className="r-row"><span>الكاشير</span><span>{sh.userName}</span></div>
      <div className="r-title">الملخص</div>
      <div className="r-row"><span>عدد الفواتير</span><span>{sum.sales}</span></div>
      <div className="r-row"><span>عدد المرتجعات</span><span>{sum.refunds}</span></div>
      <div className="r-row"><span>صافي المقبوضات</span><span className="num">{fmt(sum.gross)}</span></div>
      {Object.entries(sum.byMethod).map(([m, v]) => <div key={m} className="r-row"><span>{METHOD_LABEL[m as keyof typeof METHOD_LABEL]}</span><span className="num">{fmt(v)}</span></div>)}
      <div className="r-title">الدرج</div>
      <div className="r-row"><span>الافتتاح</span><span className="num">{fmt(sh.float)}</span></div>
      <div className="r-row"><span>المرتجع نقداً</span><span className="num">{fmt(sum.cashRefunds)}</span></div>
      <div className="r-row"><span>إيداع / صرف</span><span className="num">{fmt(sum.paidIn)} / {fmt(sum.paidOut)}</span></div>
      <div className="r-row b"><span>المتوقع</span><span className="num">{fmt(sh.expected ?? sum.expected)}</span></div>
      <div className="r-row"><span>المعدود</span><span className="num">{fmt(sh.counted ?? 0)}</span></div>
      <div className="r-row b"><span>الفرق</span><span className="num">{fmt(sh.variance ?? 0)}</span></div>
      {sh.cardSettled !== undefined && <div className="r-row"><span>تسوية الشبكة / المتوقع</span><span className="num">{fmt(sh.cardSettled)} / {fmt(sh.cardExpected || 0)}</span></div>}
      {sh.note && <p className="r-policy">ملاحظة: {sh.note}</p>}
    </div>
  );
}

export function showZ(s: PosStore, sh: ShiftT) {
  const st = s.settings;
  const node = <ZReport sh={sh} s={s} st={st} />;
  openDialog<void>((close) => <Modal title="تقرير Z" onClose={() => close()} footer={<ReceiptActions node={node} name={`z-${sh.bizDate}-${sh.device}`} width={st.receiptWidth} />}><div className="receipt-wrap">{node}</div></Modal>);
}
