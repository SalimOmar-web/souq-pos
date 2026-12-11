import { useMemo, useState } from 'react';
import { fmt, fmtQty, sar } from '../core/money';
import { AGE_LABEL, SEG_KEYS, SEG_LABEL, buildReport, buildSegments, METHOD_LABEL } from '../core/reports';
import type { PosStore } from '../core/store';
import { addDays, csv, fmtTime, riyadhDate } from '../core/util';
import { canSaveFiles, saveFile } from '../platform';
import { Field, Stat, attempt, useStore } from './kit';

type Preset = 'today' | 'yesterday' | '7' | 'month' | 'custom';

export function ReportsScreen() {
  const s = useStore();
  const today = riyadhDate(Date.now());
  const [preset, setPreset] = useState<Preset>('today');
  const [cf, setCf] = useState(addDays(today, -30)); const [ct, setCt] = useState(today);
  const [from, to] = preset === 'today' ? [today, today] : preset === 'yesterday' ? [addDays(today, -1), addDays(today, -1)]
    : preset === '7' ? [addDays(today, -6), today] : preset === 'month' ? [today.slice(0, 8) + '01', today] : [cf, ct];
  const r = useMemo(() => buildReport(s.data, from, to, (pid) => s.product(pid)?.category || ''), [s.getVersion(), from, to]);
  const sg = useMemo(() => buildSegments(s.data, from, to), [s.getVersion(), from, to]);
  const maxHour = Math.max(1, ...r.byHour);
  const hours = r.byHour.map((v, h) => ({ h, v })).filter((x) => x.v !== 0 || (x.h >= 8 && x.h <= 23));
  const unknown = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of s.data.scans) if (!e.pid && riyadhDate(e.ts) >= from && riyadhDate(e.ts) <= to) m.set(e.code, (m.get(e.code) || 0) + 1);
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20);
  }, [s.getVersion(), from, to]);
  const low = s.activeProducts.filter((p) => p.minStock !== undefined && s.stock(p.id) <= p.minStock);
  // what the suggestions shown before payment brought in
  const sug = useMemo(() => {
    let amount = 0, items = 0, invoices = 0;
    for (const x of s.data.sales) {
      if (x.bizDate < from || x.bizDate > to) continue;
      const l = x.lines.filter((y) => y.sug); if (!l.length) continue;
      invoices++; items += l.length; amount += l.reduce((a, y) => a + y.gross, 0);
    }
    return { amount, items, invoices };
  }, [s.getVersion(), from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const dr = r.journal.reduce((a, j) => a + j.debit, 0), cr = r.journal.reduce((a, j) => a + j.credit, 0);
  const st = s.repo.status();

  return (
    <div className="page">
      <div className="page-h"><h1>التقارير</h1>
        <div className="seg wrap">{(['today', 'yesterday', '7', 'month', 'custom'] as Preset[]).map((p) => <button key={p} className={preset === p ? 'on' : ''} onClick={() => setPreset(p)}>{{ today: 'اليوم', yesterday: 'أمس', '7': '7 أيام', month: 'هذا الشهر', custom: 'مخصص' }[p]}</button>)}</div>
      </div>
      {preset === 'custom' && <div className="row gap"><Field label="من"><input type="date" value={cf} onChange={(e) => setCf(e.target.value)} /></Field><Field label="إلى"><input type="date" value={ct} onChange={(e) => setCt(e.target.value)} /></Field></div>}
      <p className="muted small">الفترة {from} → {to} حسب يوم العمل (توقيت الرياض) · البيانات محدثة {st.lastSync ? fmtTime(st.lastSync) : 'الآن'}{s.repo.kind === 'cloud' ? ' من السحابة' : ' على هذا الجهاز'}</p>

      <div className="stats">
        <Stat label="صافي المبيعات" value={sar(r.netSales)} sub="بدون ضريبة، بعد الخصم والمرتجع" />
        <Stat label="مجمل الربح" value={sar(r.grossProfit)} sub={`هامش ${(r.margin * 100).toFixed(1)}%`} tone={r.grossProfit >= 0 ? 'good' : 'bad'} />
        <Stat label="المقبوضات شامل الضريبة" value={sar(r.grossReceipts)} sub={`${r.invoices} فاتورة · ${r.refundsCount} مرتجع`} />
        <Stat label="ضريبة المخرجات" value={sar(r.vat)} />
        <Stat label="تكلفة المبيعات" value={sar(r.cogs)} />
        <Stat label="متوسط الفاتورة" value={sar(r.avgBasket)} />
        <Stat label="مبيعات من الاقتراحات" value={sar(sug.amount)} sub={sug.items ? `${sug.items} صنف في ${sug.invoices} فاتورة` : 'لم يُضف شيء من الاقتراحات بعد'} tone={sug.amount > 0 ? 'good' : undefined} />
        <Stat label="الخصومات" value={sar(r.discounts)} />
        <Stat label="فروقات الصندوق" value={sar(r.shiftVariance)} tone={r.shiftVariance === 0 ? undefined : 'bad'} />
      </div>

      <div className="two">
        <section className="card"><h2 className="sec">المبيعات حسب الساعة</h2>
          <div className="bars">{hours.map((x) => <div key={x.h} className="bar-row"><span className="num">{String(x.h).padStart(2, '0')}:00</span><span className="bar"><i style={{ width: `${Math.max(0, (x.v / maxHour) * 100)}%` }} /></span><span className="num">{x.v ? fmt(x.v) : ''}</span></div>)}</div>
        </section>
        <section className="card"><h2 className="sec">طرق الدفع</h2>
          {Object.entries(r.byMethod).map(([m, v]) => <div key={m} className="t-row"><span>{METHOD_LABEL[m as keyof typeof METHOD_LABEL] || m}</span><span className="num">{fmt(v)}</span></div>)}
          {!Object.keys(r.byMethod).length && <p className="muted">لا مبيعات</p>}
          <h2 className="sec">حسب الموظف</h2>
          {r.byUser.map((u) => <div key={u.name} className="t-row"><span>{u.name} · {u.invoices} فاتورة</span><span className="num">{fmt(u.gross)}</span></div>)}
          <h2 className="sec">حسب الفئة</h2>
          {r.byCategory.map((c) => <div key={c.cat} className="t-row"><span>{c.cat}</span><span className="num">{fmt(c.net)} · ربح {fmt(c.gp)}</span></div>)}
        </section>
      </div>

      <section className="card"><h2 className="sec">الأصناف</h2>
        <div className="table-wrap"><table className="tbl stack"><thead><tr><th>الصنف</th><th>الكمية</th><th>صافي المبيعات</th><th>التكلفة</th><th>الربح</th><th>الهامش</th></tr></thead><tbody>
          {r.byProduct.slice(0, 60).map((p) => <tr key={p.pid}><td>{p.name}</td><td className="num">{fmtQty(p.qty, p.unit as any)}</td><td className="num">{fmt(p.net)}</td><td className="num">{fmt(p.cogs)}</td><td className={'num ' + (p.gp < 0 ? 'neg' : '')}>{fmt(p.gp)}</td><td className="num">{p.net ? ((p.gp / p.net) * 100).toFixed(0) + '%' : '—'}</td></tr>)}
        </tbody></table>{!r.byProduct.length && <p className="muted">لا مبيعات في الفترة</p>}</div>
      </section>

      <section className="card"><h2 className="sec">من هم عملاؤنا؟ (تقدير الكاشير)</h2>
        <p className="muted small">{sg.total ? `${sg.tagged} من ${sg.total} فاتورة محددة الشريحة (${(sg.rate * 100).toFixed(0)}%)${sg.rate < 0.85 ? ' — نسبة التخطي مرتفعة، الأرقام تقريبية' : ''}` : 'لا مبيعات في الفترة'}</p>
        <div className="table-wrap"><table className="tbl stack"><thead><tr><th>الشريحة</th><th>الفواتير</th><th>صافي المبيعات</th><th>متوسط الفاتورة</th><th>أكثر الأصناف</th></tr></thead><tbody>
          {sg.rows.filter((x) => x.invoices).map((x) => <tr key={x.key}><td>{SEG_LABEL[x.key]}</td><td className="num">{x.invoices}</td><td className="num">{fmt(x.net)}</td><td className="num">{fmt(x.avg)}</td><td>{x.top.slice(0, 3).map((t) => t.name).join('، ')}</td></tr>)}
        </tbody></table></div>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>الفئة العمرية</th><th>الفواتير</th><th>صافي المبيعات</th></tr></thead><tbody>
          {sg.ages.filter((x) => x.invoices).map((x) => <tr key={x.key}><td>{AGE_LABEL[x.key]}</td><td className="num">{x.invoices}</td><td className="num">{fmt(x.net)}</td></tr>)}
        </tbody></table></div>
        <h2 className="sec">الصنف × الشريحة (صافي المبيعات)</h2>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>الصنف</th>{SEG_KEYS.map((k) => <th key={k}>{SEG_LABEL[k]}</th>)}<th>{SEG_LABEL.none}</th></tr></thead><tbody>
          {sg.matrix.map((p) => <tr key={p.name}><td>{p.name}</td>{[...SEG_KEYS, 'none' as const].map((k) => <td key={k} className="num">{p.cells[k] ? fmt(p.cells[k]) : ''}</td>)}</tr>)}
        </tbody></table></div>
      </section>

      <div className="two">
        <section className="card"><h2 className="sec">نواقص المخزون ({low.length})</h2>
          {low.slice(0, 30).map((p) => <div key={p.id} className="t-row"><span>{p.name}</span><span className="num neg">{fmtQty(s.stock(p.id), p.unit)} / {fmtQty(p.minStock!, p.unit)}</span></div>)}
          {!low.length && <p className="muted">لا نواقص</p>}
          <h2 className="sec">باركود غير معروف</h2>
          {unknown.map(([c, n]) => <div key={c} className="t-row"><span className="num" dir="ltr">{c}</span><span>{n} مرة</span></div>)}
          {!unknown.length && <p className="muted">لا يوجد</p>}
        </section>
        <section className="card"><h2 className="sec">القيود المحاسبية للفترة</h2>
          <div className="table-wrap"><table className="tbl"><thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th></tr></thead><tbody>
            {r.journal.map((j) => <tr key={j.account}><td>{j.account}</td><td className="num">{j.debit ? fmt(j.debit) : ''}</td><td className="num">{j.credit ? fmt(j.credit) : ''}</td></tr>)}
            <tr className="tot"><td>المجموع {dr === cr ? '✓ متوازن' : '⚠ غير متوازن'}</td><td className="num">{fmt(dr)}</td><td className="num">{fmt(cr)}</td></tr>
          </tbody></table></div>
        </section>
      </div>

      {canSaveFiles() && <section className="card"><h2 className="sec">تصدير (CSV يفتح في Excel)</h2>
        <div className="row gap wrap">
          <button className="btn ghost" onClick={() => exportInvoices(s, from, to)}>الفواتير والمرتجعات</button>
          <button className="btn ghost" onClick={() => exportLines(s, from, to)}>بنود المبيعات</button>
          <button className="btn ghost" onClick={() => exportMoves(s, from, to)}>حركات المخزون</button>
          <button className="btn ghost" onClick={() => exportScans(s, from, to)}>سجل المسح</button>
          <button className="btn ghost" onClick={() => attempt(() => saveFile(`journal-${from}-${to}.csv`, csv([['الحساب', 'مدين', 'دائن'], ...r.journal.map((j) => [j.account, fmt(j.debit), fmt(j.credit)])]), 'text/csv'), 'تم')}>القيود</button>
        </div></section>}

      <details className="card"><summary>تعريف المؤشرات</summary>
        <ul className="defs">
          <li><b>صافي المبيعات</b>: مجموع الفواتير بدون الضريبة بعد خصومات الأصناف والفاتورة، ناقص صافي المرتجعات في نفس الفترة.</li>
          <li><b>المقبوضات شامل الضريبة</b>: إجمالي الفواتير شامل الضريبة ناقص إجمالي المرتجعات.</li>
          <li><b>تكلفة المبيعات</b>: تكلفة الأصناف المباعة بمتوسط التكلفة المرجح لحظة البيع؛ المرتجع الذي يعود للمخزون يُخصم بتكلفته التاريخية.</li>
          <li><b>مجمل الربح</b> = صافي المبيعات − تكلفة المبيعات. <b>الهامش</b> = مجمل الربح ÷ صافي المبيعات.</li>
          <li><b>متوسط الفاتورة</b> = إجمالي الفواتير شامل الضريبة ÷ عدد الفواتير (المرتجعات لا تُحسب فواتير).</li>
          <li>كل الأرقام حسب «يوم العمل» = تاريخ فتح الوردية بتوقيت الرياض، لذلك الوردية التي تتجاوز منتصف الليل تُحسب كاملة ليومها.</li>
        </ul>
      </details>
    </div>
  );
}

const inR = (from: string, to: string) => (x: { bizDate: string }) => x.bizDate >= from && x.bizDate <= to;
function exportInvoices(s: PosStore, from: string, to: string) {
  const rows: (string | number)[][] = [['النوع', 'الرقم', 'المرجع', 'التاريخ', 'يوم العمل', 'الجهاز', 'الكاشير', 'قبل الضريبة', 'الضريبة', 'الإجمالي', 'نقداً', 'شبكة', 'أرقام الموافقة', 'الشريحة', 'الفئة العمرية']];
  for (const x of s.data.sales.filter(inR(from, to))) {
    const cash = x.payments.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
    rows.push(['فاتورة', x.no, '', fmtTime(x.ts), x.bizDate, x.device, x.userName, fmt(x.net), fmt(x.vat), fmt(x.total), fmt(cash), fmt(x.total - cash), x.payments.map((p) => p.approval).filter(Boolean).join(' '), SEG_LABEL[x.seg || 'none'], AGE_LABEL[x.age || 'none']]);
  }
  for (const x of s.data.refunds.filter(inR(from, to))) rows.push(['مرتجع', x.no, x.saleNo, fmtTime(x.ts), x.bizDate, x.device, x.userName, '-' + fmt(x.net), '-' + fmt(x.vat), '-' + fmt(x.total), x.method === 'cash' ? '-' + fmt(x.total) : '0', x.method === 'card' ? '-' + fmt(x.total) : '0', '', '', '']);
  return attempt(() => saveFile(`invoices-${from}-${to}.csv`, csv(rows), 'text/csv'), 'تم التصدير');
}
function exportLines(s: PosStore, from: string, to: string) {
  const rows: (string | number)[][] = [['الفاتورة', 'التاريخ', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'الخصم', 'الإجمالي', 'الضريبة', 'التكلفة', 'الفئة الضريبية', 'الشريحة', 'الفئة العمرية']];
  for (const x of s.data.sales.filter(inR(from, to))) for (const l of x.lines) rows.push([x.no, fmtTime(x.ts), l.name, l.unit === 'kg' ? 'كغ' : 'عبوة', l.qty / 1000, fmt(l.price), fmt(l.disc), fmt(l.gross), fmt(l.vatAmt), fmt(l.cost), l.vat, SEG_LABEL[x.seg || 'none'], AGE_LABEL[x.age || 'none']]);
  return attempt(() => saveFile(`sale-lines-${from}-${to}.csv`, csv(rows), 'text/csv'), 'تم التصدير');
}
function exportMoves(s: PosStore, from: string, to: string) {
  const rows: (string | number)[][] = [['التاريخ', 'الصنف', 'النوع', 'الكمية', 'تكلفة الوحدة', 'المرجع', 'السبب', 'بواسطة']];
  for (const m of s.data.movements.filter(inR(from, to))) rows.push([fmtTime(m.ts), s.product(m.pid)?.name || m.pid, m.type, m.qty / 1000, fmt(m.unitCost), m.ref || '', m.reason || '', m.userName]);
  for (const x of s.data.sales.filter(inR(from, to))) for (const l of x.lines) rows.push([fmtTime(x.ts), l.name, 'sale', -l.qty / 1000, '', x.no, '', x.userName]);
  for (const x of s.data.refunds.filter(inR(from, to))) for (const l of x.lines) if (l.restock) rows.push([fmtTime(x.ts), l.name, 'refund', l.qty / 1000, '', x.no, x.reason, x.userName]);
  return attempt(() => saveFile(`stock-moves-${from}-${to}.csv`, csv(rows), 'text/csv'), 'تم التصدير');
}
function exportScans(s: PosStore, from: string, to: string) {
  const rows: (string | number)[][] = [['الوقت', 'الجهاز', 'المستخدم', 'العملية', 'الباركود', 'الصنف', 'السلة']];
  for (const e of s.data.scans) { const d = riyadhDate(e.ts); if (d < from || d > to) continue; rows.push([fmtTime(e.ts), e.device, s.data.users.find((u) => u.id === e.userId)?.name || '', e.flow, e.code, e.pid ? s.product(e.pid)?.name || '' : 'غير معروف', e.cart || '']); }
  return attempt(() => saveFile(`scans-${from}-${to}.csv`, csv(rows), 'text/csv'), 'تم التصدير');
}
