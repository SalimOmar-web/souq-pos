import { useMemo, useState } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { buildMonitor, type Alert } from '../core/monitor';
import { fmt, sar } from '../core/money';
import { fmtClock, fmtTime } from '../core/util';
import { Thumb } from './Attendance';
import { ago } from './Cloud';
import { Empty, Stat, useStore } from './kit';

const KINDS: [Alert['kind'] | 'all', string][] = [['all', 'الكل'], ['variance', 'عجز وزيادة'], ['refund', 'مرتجعات'], ['removal', 'حذف'], ['clear', 'إلغاء فاتورة'], ['late', 'تأخير'], ['discount', 'خصومات'], ['payout', 'صرف']];
const DAY = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const weekday = (iso: string) => DAY[new Date(iso + 'T12:00:00Z').getUTCDay()];

/** The owner's dashboard: today, who is on shift, cash expected in the drawer, and what deserves a second look. */
export function MonitorScreen() {
  const s = useStore();
  const now = Date.now();
  const m = useMemo(() => buildMonitor(s, now), [s.getVersion(), Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const [kind, setKind] = useState<Alert['kind'] | 'all'>('all');
  const devs = s.repo.remoteDevices?.() || [];
  const last = Math.max(0, ...devs.map((d) => d.at));
  const shown = m.alerts.filter((a) => kind === 'all' || a.kind === kind);
  const maxDay = Math.max(1, ...m.week.map((w) => w.net));
  return (
    <div className="page monitor">
      <div className="page-h"><div><h1>المتابعة</h1>
        <p className="muted small">{s.repo.readOnly ? <>آخر ما وصل من المحل: <b>{ago(last || null, now)}</b>{devs.some((d) => d.pending) ? ` · بانتظار الإرسال في المحل: ${devs.reduce((a, d) => a + d.pending, 0)}` : ''}</> : 'بيانات هذا الجهاز'} · اليوم {m.today}</p></div></div>
      <div className="stats">
        <Stat label="صافي مبيعات اليوم" value={sar(m.net)} sub={`${m.invoices} فاتورة · متوسط ${fmt(m.avg)}`} />
        <Stat label="نقداً / شبكة" value={`${fmt(m.cash)} / ${fmt(m.card)}`} />
        <Stat label="المرتجعات اليوم" value={m.refunds ? `${m.refunds} · ${fmt(m.refundAmt)}` : '0'} tone={m.refunds ? 'bad' : undefined} />
        <Stat label="حُذف قبل الدفع اليوم" value={m.removals ? `${m.removals} · ${fmt(m.removedValue)}` : '0'} tone={m.removals ? 'bad' : 'good'} sub="أصناف أو فواتير أُلغيت قبل الدفع" />
      </div>
      <div className="mon-grid">
        <div>
          <section className="card"><h2 className="sec">الوردية الآن</h2>
            {m.open.length ? m.open.map(({ sh, sum }) => (
              <div key={sh.id} className="mon-shift">
                <div><b>{sh.userName}</b> <span className="muted small">منذ {fmtClock(sh.openedAt)} · جهاز {sh.device}</span></div>
                <div className="t-row"><span>فواتير الوردية</span><span className="num">{sum.sales} · {fmt(sum.gross)}</span></div>
                <div className="t-row"><span>النقد المتوقع في الدرج الآن</span><b className="num">{sar(sum.expected)}</b></div>
                <p className="hint">العهدة {fmt(sh.float)} + نقد المبيعات {fmt(sum.cashSales)} − المرتجع نقداً {fmt(sum.cashRefunds)} + إيداع {fmt(sum.paidIn)} − صرف {fmt(sum.paidOut)}</p>
              </div>
            )) : <p className="muted">لا توجد وردية مفتوحة.</p>}
          </section>
          <section className="card"><h2 className="sec">حسب الموظف — اليوم</h2>
            {m.byUser.length ? <div className="table-wrap"><table className="tbl">
              <thead><tr><th>الموظف</th><th className="num">الفواتير</th><th className="num">المبيعات</th><th className="num">مرتجعات</th><th className="num">حذف قبل الدفع</th><th className="num">خصومات</th></tr></thead>
              <tbody>{m.byUser.map((u) => <tr key={u.userId}><td>{u.name}</td><td className="num">{u.invoices}</td><td className="num">{fmt(u.gross)}</td>
                <td className={'num ' + (u.refunds ? 'warn' : '')}>{u.refunds ? `${u.refunds} · ${fmt(u.refundAmt)}` : '—'}</td>
                <td className={'num ' + (u.removals ? 'warn' : '')}>{u.removals ? `${u.removals} · ${fmt(u.removedValue)}` : '—'}</td>
                <td className="num">{u.discounts ? fmt(u.discounts) : '—'}</td></tr>)}</tbody>
            </table></div> : <p className="muted">لا مبيعات اليوم بعد.</p>}
          </section>
          <section className="card"><h2 className="sec">آخر 7 أيام</h2>
            <div className="bars">{m.week.map((w) => <div key={w.day} className="bar-row" title={`${w.day}: ${w.invoices} فاتورة`}><span>{w.day === m.today ? 'اليوم' : weekday(w.day)}</span><div className="bar"><i style={{ width: `${(Math.max(0, w.net) * 100) / maxDay}%` }} /></div><span className="num">{fmt(w.net)}</span></div>)}</div>
          </section>
          <section className="card"><h2 className="sec">آخر الفواتير</h2>
            {m.latest.length ? <div className="table-wrap"><table className="tbl">
              <thead><tr><th>الوقت</th><th>الفاتورة</th><th>الكاشير</th><th>الدفع</th><th className="num">المبلغ</th></tr></thead>
              <tbody>{m.latest.map((x) => <tr key={x.id}><td className="num">{x.bizDate === m.today ? fmtClock(x.ts) : fmtTime(x.ts)}</td><td className="num">{x.no}</td><td>{x.userName}</td><td>{x.payments.map((p) => (p.method === 'cash' ? 'نقد' : 'شبكة')).join(' + ')}</td><td className="num">{fmt(x.total)}</td></tr>)}</tbody>
            </table></div> : <p className="muted">لا توجد فواتير.</p>}
          </section>
        </div>
        <div>
          <section className="card"><h2 className="sec">يستحق المراجعة — آخر 7 أيام</h2>
            <div className="chips wrap" role="group" aria-label="نوع التنبيه">{KINDS.map(([k, l]) => { const n = k === 'all' ? m.alerts.length : m.alerts.filter((a) => a.kind === k).length; return n || k === 'all' ? <button key={k} className={'chip' + (kind === k ? ' on' : '')} aria-pressed={kind === k} onClick={() => setKind(k)}>{l} <span className="chip-n num">{n}</span></button> : null; })}</div>
            {shown.length ? <ul className="alerts">{shown.map((a, i) => (
              <li key={i} className={'al ' + a.tone}>
                {a.tone === 'bad' ? <CircleAlert className="ic" aria-label="مهم" /> : a.tone === 'warn' ? <TriangleAlert className="ic" aria-label="تنبيه" /> : <Info className="ic" aria-label="معلومة" />}
                <div><b>{a.who}</b> {a.text}<small className="muted num">{fmtTime(a.ts)}</small></div>
              </li>))}</ul> : <Empty>لا شيء يستحق المراجعة.</Empty>}
          </section>
          <section className="card"><h2 className="sec">الحضور اليوم</h2>
            {m.attendance.length ? <ul className="att-today">{m.attendance.map((ss, i) => (
              <li key={i}><Thumb s={s} p={ss.inP} /><div><b>{ss.userName}</b>
                <span className="muted small">حضور {ss.inP ? fmtClock(ss.inP.ts) : '—'}{ss.outP ? ` · انصراف ${fmtClock(ss.outP.ts)}` : ss.open ? ' · ما زال في العمل' : ''}</span>
                {ss.lateMin > 0 && <span className="pill warn">متأخر {ss.lateMin} د</span>}</div>{ss.outP && <Thumb s={s} p={ss.outP} />}</li>))}</ul> : <p className="muted">لم يسجّل أحد حضوره اليوم.</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
