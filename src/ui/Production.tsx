import { Fragment, useMemo, useState } from 'react';
import { Check, Factory, Play, Plus, Printer, TriangleAlert, X } from 'lucide-react';
import { fmt, fmtQty, lineAmount, roundHalfUp, sar, toH, vatFromGross } from '../core/money';
import { capacity, costSheet, daysLeft, needs, onShelf, productionReport, runCosts } from '../core/production';
import type { PosStore } from '../core/store';
import { roleAtLeast } from '../core/store';
import type { Batch, Product, Recipe, Unit, User } from '../core/types';
import { addDays, csv, fmtTime, normDigits, riyadhDate, uid } from '../core/util';
import { saveFile } from '../platform';
import { CountDlg, HistoryDlg, PurchaseDlg, WasteDlg, editProduct } from './Inventory';
import { Empty, Field, Modal, Stat, approve, askText, attempt, confirmDlg, openDialog, toast, useStore } from './kit';
import { printWithPairing } from './Receipt';

// ---------- small helpers ----------
type Tab = 'cost' | 'runs' | 'materials' | 'report';
const DEFAULT_STEPS = ['تحميص', 'طحن', 'خلط', 'تعبئة', 'تغليف ولصق الملصق'];
const COST_NAMES = ['أجور العمال', 'غاز التحميص', 'كهرباء', 'أجرة الطحن', 'نقل'];
const NEW = '__new__';
const plain = (h: number) => fmt(h).replace(/,/g, '');
const num = (v: string) => { const t = normDigits(v).replace('٫', '.').replace(/,/g, '').trim(); return t === '' ? NaN : Number(t); };
/** what one counted unit is called: the shop's packs, or pieces of packaging */
const word = (p?: Pick<Product, 'unit' | 'kind'>) => (p?.unit === 'kg' ? 'كغ' : p?.kind ? 'حبة' : 'عبوة');
const per = (p?: Pick<Product, 'unit'>) => (p?.unit === 'kg' ? 'كغ' : 'عبوة');
/** a quantity in milli-units, readable: grams under a kilo */
const qtyText = (milli: number, unit: Unit, w = 'حبة') => (unit === 'kg'
  ? (Math.abs(milli) >= 1000 ? `${+(milli / 1000).toFixed(3)} كغ` : `${+milli.toFixed(2)} غ`)
  : `${+(milli / 1000).toFixed(3)} ${w}`);
/** lot numbers read left to right inside Arabic text (L261214-1, never 1-L261214) */
const lot = (no: string) => '\u2066' + no + '\u2069';
const pct = (a: number, b: number) => (b ? `${((a * 100) / b).toFixed(1)}%` : '—');
const money = (h: number) => fmt(roundHalfUp(h));
const exVat = (s: PosStore, p: Product) => { const st = s.settings; const rate = st.vatRegistered && p.vat === 'S' ? st.vatRate : 0; return { ex: p.price - vatFromGross(p.price, rate), rate }; };

/** quantity typed in kg, g or pieces */
type QtyText = { t: string; u: 'kg' | 'g' | 'pc' };
const toQtyText = (milli: number, unit: Unit): QtyText => (unit === 'pc' ? { t: String(+(milli / 1000).toFixed(3)), u: 'pc' }
  : milli >= 1000 || milli === 0 ? { t: milli ? String(+(milli / 1000).toFixed(3)) : '', u: 'kg' } : { t: String(milli), u: 'g' });
/** an empty quantity in the unit that suits the material: pieces, grams for packaging, kilos for the mix */
const blankQ = (m: Product | undefined, pack: boolean): QtyText => (m?.unit === 'pc' ? { t: pack ? '1' : '', u: 'pc' } : { t: '', u: pack ? 'g' : 'kg' });
const fromQtyText = (q: QtyText) => { const n = num(q.t); if (q.t.trim() === '') return 0; if (!(n >= 0)) return NaN; return Math.round(q.u === 'g' ? n : n * 1000); };
function QtyInput({ q, unit, onChange, label, w = 'حبة' }: { q: QtyText; unit: Unit; onChange: (q: QtyText) => void; label: string; w?: string }) {
  const u = unit === 'pc' ? 'pc' : q.u === 'pc' ? 'kg' : q.u;
  return (
    <div className="qty-in">
      <input className="num" inputMode="decimal" aria-label={label} value={q.t} placeholder="0" onChange={(e) => onChange({ t: e.target.value, u })} />
      {unit === 'pc' ? <span className="qty-u">{w}</span>
        : <select aria-label={label + ' — الوحدة'} value={u} onChange={(e) => onChange({ t: q.t, u: e.target.value as 'kg' | 'g' })}><option value="kg">كغ</option><option value="g">غ</option></select>}
    </div>
  );
}

/** materials that can go into a recipe: raw materials, packaging, then the shop's own products */
function MatOptions({ s, exclude, packFirst }: { s: PosStore; exclude?: string; packFirst?: boolean }) {
  const act = s.activeProducts.filter((p) => p.id !== exclude).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const groups = [
    { label: 'خامات', list: act.filter((p) => p.kind === 'material') },
    { label: 'مواد التغليف', list: act.filter((p) => p.kind === 'packaging') },
  ];
  if (packFirst) groups.reverse();
  return (
    <>
      <option value="">اختر…</option>
      {groups.map((g) => g.list.length ? <optgroup key={g.label} label={g.label}>{g.list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup> : null)}
      {act.some((p) => !p.kind) && <optgroup label="منتجات المحل">{act.filter((p) => !p.kind).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
      <option value={NEW}>+ خامة أو مادة تغليف جديدة…</option>
    </>
  );
}

// =====================================================================
export function ProductionScreen() {
  const s = useStore();
  // the section is part of the address (#production/runs), so a link or a finished action can open it
  const sub = location.hash.split('/')[1] as Tab | undefined;
  const tab: Tab = sub && ['cost', 'runs', 'materials', 'report'].includes(sub) ? sub : 'cost';
  const go = (t: Tab) => { location.hash = '#production/' + t; };
  const recipes = s.data.recipes.filter((r) => r.active && s.product(r.pid));
  const materials = s.activeProducts.filter((p) => p.kind);
  const open = s.data.batches.filter((b) => b.status === 'open');
  const alerts = useExpiryAlerts(s);
  const fresh = !recipes.length && !materials.length;
  return (
    <div className="page">
      <div className="page-h"><h1>الإنتاج</h1>
        <div className="row gap wrap">
          {tab === 'cost' && <button className="btn primary" onClick={() => editRecipe(s)}><Plus className="ic" aria-hidden />وصفة منتج</button>}
          {tab === 'runs' && <button className="btn primary" disabled={!recipes.length} onClick={() => newRun(s)}><Plus className="ic" aria-hidden />دفعة إنتاج</button>}
          {tab === 'materials' && <>
            <button className="btn primary" onClick={() => editMaterial(s)}><Plus className="ic" aria-hidden />خامة أو مادة تغليف</button>
            <button className="btn ghost" disabled={!materials.length} onClick={() => buyMaterials(s)}>شراء خامات</button>
          </>}
        </div>
      </div>
      <div className="seg tabs-seg" role="tablist" aria-label="أقسام الإنتاج">
        {([['cost', 'المنتجات والتكلفة'], ['runs', 'دفعات الإنتاج'], ['materials', 'الخامات والتغليف'], ['report', 'التقرير']] as [Tab, string][]).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => go(k)}>
            {l}{k === 'runs' && open.length + alerts.length ? <span className={'count-pill num' + (alerts.length ? ' bad' : '')}>{open.length + alerts.length}</span> : null}
          </button>
        ))}
      </div>
      {fresh && tab !== 'report' ? <StartHere s={s} /> :
        tab === 'cost' ? <CostTab s={s} recipes={recipes} /> :
        tab === 'runs' ? <RunsTab s={s} alerts={alerts} /> :
        tab === 'materials' ? <MaterialsTab s={s} /> : <ReportTab s={s} />}
    </div>
  );
}

function StartHere({ s }: { s: PosStore }) {
  return (
    <div className="card start-here">
      <h2 className="sec"><Factory className="ic" aria-hidden /> ابدأ من هنا</h2>
      <ol className="steps-list">
        <li><b>أضف الخامات ومواد التغليف بتكلفتها</b><span className="muted">البن، الهيل، الزعفران… والكيس، ملصق الشعار، الطباعة.</span>
          <div className="row gap wrap"><button className="btn primary" onClick={() => quickMaterials(s)}>إضافة سريعة لخامات القهوة</button><button className="btn ghost" onClick={() => editMaterial(s)}>إضافة خامة</button></div></li>
        <li><b>اكتب وصفة كل منتج</b><span className="muted">ماذا تحتاج الدفعة الواحدة، وكم عبوة تنتج، وما التغليف لكل عبوة. تظهر لك تكلفة العبوة وربحها فوراً.</span></li>
        <li><b>سجّل كل دفعة إنتاج</b><span className="muted">تُخصم الخامات من المخزون، وتُضاف العبوات برقم دفعة وتاريخ صلاحية وتكلفتها الحقيقية.</span></li>
      </ol>
    </div>
  );
}

// ---------- cost tab ----------
function CostTab({ s, recipes }: { s: PosStore; recipes: Recipe[] }) {
  if (!recipes.length) return <Empty>لا توجد وصفات بعد. <button className="link" onClick={() => editRecipe(s)}>أضف وصفة منتجك الأول</button></Empty>;
  return <>{recipes.map((r) => <RecipeCard key={r.id} s={s} r={r} />)}</>;
}

function RecipeCard({ s, r }: { s: PosStore; r: Recipe }) {
  const p = s.product(r.pid)!;
  const c = costSheet(r, (id) => s.product(id));
  const { ex, rate } = exVat(s, p);
  const profit = ex - c.total;
  const cap = capacity(r, (id) => s.stock(id), p.unit);
  const last = s.data.batches.filter((b) => b.recipeId === r.id && b.status === 'done').sort((a, b) => b.ts - a.ts)[0];
  const [target, setTarget] = useState('40');
  const m = num(target) / 100;
  const suggest = m > 0 && m < 1 ? Math.ceil(((c.total / (1 - m)) * (10000 + rate)) / 10000 / 50) * 50 : NaN;
  const groups: { title: string; rows: { name: string; qty: string; price: string; cost: number; missing?: boolean }[] }[] = [
    { title: 'المكونات', rows: c.lines.filter((l) => !l.pack).map((l) => ({ name: l.name, qty: qtyText(l.perUnit, l.unit, word(l)), price: `${fmt(l.unitCost)}/${word(l)}`, cost: l.perUnitCost, missing: l.missing })) },
    { title: 'التغليف', rows: c.lines.filter((l) => l.pack).map((l) => ({ name: l.name, qty: qtyText(l.perUnit, l.unit, word(l)), price: `${fmt(l.unitCost)}/${word(l)}`, cost: l.perUnitCost, missing: l.missing })) },
    { title: 'تكاليف أخرى', rows: c.extras.map((x) => ({ name: x.name, qty: x.per === 'batch' ? 'للدفعة' : `لكل ${per(p)}`, price: fmt(x.amount), cost: x.perUnitCost })) },
  ];
  const free = c.lines.filter((l) => !l.unitCost).map((l) => l.name);
  return (
    <section className="card recipe-card" aria-label={p.name}>
      <header className="rc-h">
        <div><h2>{p.name}</h2><span className="muted">الدفعة الواحدة تنتج <b className="num">{qtyText(r.out, p.unit, 'عبوة')}</b>{r.shelfDays ? ` · صلاحية ${r.shelfDays} يوماً` : ''}</span></div>
        <div className="row gap wrap">
          <button className="btn primary" onClick={() => newRun(s, r)}><Play className="ic" aria-hidden />دفعة إنتاج</button>
          <button className="btn ghost" onClick={() => editRecipe(s, r)}>تعديل الوصفة</button>
        </div>
      </header>
      <div className="stats">
        <Stat label={`تكلفة ال${per(p) === 'كغ' ? 'كيلو' : 'عبوة'}`} value={sar(roundHalfUp(c.total))} sub={`الدفعة ${sar(roundHalfUp(c.total * c.units))}`} />
        <Stat label="سعر البيع قبل الضريبة" value={p.price ? sar(ex) : '—'} sub={p.price ? `شامل الضريبة ${sar(p.price)}` : 'لم يُحدَّد سعر البيع'} />
        <Stat label={`الربح لكل ${per(p)}`} value={p.price ? sar(roundHalfUp(profit)) : '—'} tone={p.price ? (profit > 0 ? 'good' : 'bad') : undefined} sub={p.price ? `هامش ${pct(profit, ex)}` : undefined} />
        <Stat label="يمكن إنتاجه الآن" value={qtyText(cap.qty, p.unit, 'عبوة')} tone={cap.qty ? undefined : 'bad'} sub={cap.limit ? `ينفد أولاً: ${s.product(cap.limit)?.name}` : 'أضف أرصدة الخامات'} />
      </div>
      <SplitBar parts={[['المكونات', c.ingredients], ['التغليف', c.packaging], ['تكاليف أخرى', c.other]]} />
      <div className="table-wrap"><table className="tbl cost-tbl">
        <thead><tr><th>البند</th><th>لكل {per(p)}</th><th className="num">سعر الوحدة</th><th className="num">التكلفة</th><th className="num">من التكلفة</th></tr></thead>
        <tbody>{groups.map((g) => g.rows.length ? (
          <Fragment key={g.title}>
            <tr className="cat-row"><th colSpan={5}>{g.title} <span className="muted num">· {sar(roundHalfUp(g.rows.reduce((a, x) => a + x.cost, 0)))}</span></th></tr>
            {g.rows.map((x, i) => <tr key={i}><td>{x.name}{x.missing && <span className="pill warn">محذوف</span>}</td><td className="num">{x.qty}</td><td className="num">{x.price}</td><td className="num">{money(x.cost)}</td><td className="num muted">{pct(x.cost, c.total)}</td></tr>)}
          </Fragment>) : null)}
          <tr className="tot"><td colSpan={3}>تكلفة ال{per(p) === 'كغ' ? 'كيلو' : 'عبوة'}</td><td className="num">{money(c.total)}</td><td className="num">100%</td></tr>
        </tbody>
      </table></div>
      {free.length > 0 && <p className="note"><TriangleAlert className="ic" aria-hidden />بدون تكلفة: {free.join('، ')} — أدخل تكلفتها من «الخامات والتغليف» أو سجّل شراءها لتصح الحسبة.</p>}
      <div className="rc-foot">
        {last ? <span>آخر دفعة <b className="num">{lot(last.no)}</b>: <b className="num">{sar(last.unitCost)}</b> لل{per(p) === 'كغ' ? 'كيلو' : 'عبوة'}{c.total > 0 && <span className={last.unitCost > c.total * 1.02 ? 'neg' : last.unitCost < c.total * 0.98 ? 'pos' : 'muted'}> ({last.unitCost >= c.total ? '+' : ''}{(((last.unitCost - c.total) * 100) / c.total).toFixed(1)}% عن الوصفة)</span>}</span> : <span className="muted">لم تُسجَّل دفعات بعد.</span>}
        <label className="price-help">لهامش ربح <input className="num" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="هامش الربح المطلوب %" />% بِع بـ <b className="num">{suggest > 0 ? sar(suggest) : '—'}</b> شامل الضريبة</label>
      </div>
    </section>
  );
}

function SplitBar({ parts }: { parts: [string, number][] }) {
  const total = parts.reduce((a, [, v]) => a + v, 0);
  if (!(total > 0)) return null;
  return (
    <div className="split" aria-label="توزيع التكلفة">
      <div className="split-bar">{parts.map(([l, v], i) => v > 0 ? <i key={l} className={'c' + i} style={{ width: `${(v * 100) / total}%` }} title={`${l} ${pct(v, total)}`} /> : null)}</div>
      <div className="legend">{parts.map(([l, v], i) => <span key={l}><i className={'c' + i} aria-hidden />{l} <b className="num">{pct(v, total)}</b></span>)}</div>
    </div>
  );
}

// ---------- recipe editor ----------
type LineSt = { key: string; pid: string; q: QtyText; pack: boolean };
type CostSt = { key: string; name: string; amount: string; per: 'batch' | 'unit' };

export function editRecipe(s: PosStore, r?: Recipe) { return openDialog<void>((close) => <RecipeDlg s={s} r={r} close={close} />); }

function RecipeDlg({ s, r, close }: { s: PosStore; r?: Recipe; close: () => void }) {
  useStore();
  const made = s.data.recipes.filter((x) => x.active && x.id !== r?.id).map((x) => x.pid);
  const [pid, setPid] = useState(r?.pid || '');
  const prod = s.product(pid);
  const [out, setOut] = useState(r ? String(r.out / 1000) : '');
  const [lines, setLines] = useState<LineSt[]>(() => r
    ? r.lines.map((l) => ({ key: uid(), pid: l.pid, pack: !!l.pack, q: toQtyText(l.qty, s.product(l.pid)?.unit || 'kg') }))
    : [{ key: uid(), pid: '', q: { t: '', u: 'kg' }, pack: false }, { key: uid(), pid: '', q: { t: '1', u: 'pc' }, pack: true }]);
  const [costs, setCosts] = useState<CostSt[]>(() => r
    ? r.costs.map((c) => ({ key: uid(), name: c.name, amount: plain(c.amount), per: c.per }))
    : [{ key: uid(), name: 'أجور العمال', amount: '', per: 'batch' }]);
  const [steps, setSteps] = useState<string[]>(r?.steps || DEFAULT_STEPS);
  const [step, setStep] = useState('');
  const [shelf, setShelf] = useState(r?.shelfDays ? String(r.shelfDays) : '180');
  const [note, setNote] = useState(r?.note || '');
  const outN = num(out);
  const outMilli = outN > 0 ? Math.round(outN * 1000) : 0;
  const draft: Recipe = {
    id: r?.id || uid(), pid, out: outMilli, active: true, updatedAt: 0, steps, note: note.trim() || undefined,
    shelfDays: num(shelf) > 0 ? Math.round(num(shelf)) : undefined,
    // the mix first, then packaging, whatever order the rows were added in
    lines: [...lines.filter((l) => !l.pack), ...lines.filter((l) => l.pack)].filter((l) => l.pid).map((l) => ({ pid: l.pid, qty: fromQtyText(l.q), ...(l.pack ? { pack: true } : {}) })).filter((l) => l.qty > 0),
    costs: costs.map((c) => ({ name: c.name, amount: toH(c.amount || '0'), per: c.per })).filter((c) => c.name.trim() && c.amount > 0),
  };
  const sheet = outMilli && prod ? costSheet(draft, (id) => s.product(id)) : null;
  const setLine = (key: string, patch: Partial<LineSt>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pick = async (l: LineSt, v: string) => {
    if (v !== NEW) { const m = s.product(v); return setLine(l.key, { pid: v, q: m && m.unit !== (l.q.u === 'pc' ? 'pc' : 'kg') ? blankQ(m, l.pack) : l.q }); }
    const m = await editMaterial(s, undefined, l.pack ? 'packaging' : 'material');
    if (m) setLine(l.key, { pid: m.id, q: blankQ(m, l.pack) });
  };
  const pickProduct = async (v: string) => {
    if (v !== NEW) return setPid(v);
    const before = new Set(s.data.products.map((p) => p.id));
    await editProduct(s);
    const added = s.data.products.find((p) => !before.has(p.id) && !p.kind);
    if (added) setPid(added.id);
  };
  const save = async (archive?: boolean) => {
    if (!prod) return toast('اختر المنتج الذي تصنعه', true);
    if (!(outN > 0)) return toast('أدخل الكمية التي تنتجها الدفعة الواحدة', true);
    const bad = lines.find((l) => l.pid && isNaN(fromQtyText(l.q)));
    if (bad) return toast(`كمية غير صحيحة: ${s.product(bad.pid)?.name}`, true);
    const zero = lines.find((l) => l.pid && fromQtyText(l.q) === 0 && l.q.t.trim() !== '');
    if (zero) return toast(`الكمية صغيرة جداً: ${s.product(zero.pid)?.name} — اكتبها بالغرام`, true);
    if (costs.some((c) => c.amount.trim() && !(toH(c.amount) >= 0))) return toast('مبلغ غير صحيح في التكاليف الأخرى', true);
    if (archive && !(await confirmDlg(`أرشفة وصفة «${prod.name}»؟ تبقى الدفعات السابقة في السجل.`, 'أرشفة'))) return;
    if ((await attempt(() => s.saveRecipe({ ...draft, active: !archive }), archive ? 'تمت الأرشفة' : 'تم حفظ الوصفة')) !== undefined) close();
  };
  const unitW = prod ? per(prod) : 'عبوة';
  const section = (pack: boolean) => {
    const rows = lines.filter((l) => l.pack === pack);
    return (
      <div className="rec-sec">
        <h3 className="sec">{pack ? `التغليف — لكل ${unitW}` : 'المكونات — للدفعة الواحدة'}</h3>
        <p className="hint">{pack ? 'الكيس، ملصق الشعار، الطباعة… والكمية التي تحتاجها كل عبوة (عادة 1).' : 'كل ما يدخل في الخلطة، بالكمية التي تحتاجها الدفعة كاملة.'}</p>
        {rows.map((l) => {
          const m = s.product(l.pid); const q = fromQtyText(l.q);
          const lineCost = m && q > 0 ? (m.cost * q) / 1000 : 0;
          return (
            <div key={l.key} className="rec-line">
              <select aria-label={pack ? 'مادة التغليف' : 'المكوّن'} value={l.pid} onChange={(e) => pick(l, e.target.value)}><MatOptions s={s} exclude={pid} packFirst={pack} /></select>
              <QtyInput q={l.q} unit={m?.unit || 'kg'} w={word(m)} label={(m?.name || 'المكوّن') + ' — الكمية'} onChange={(q2) => setLine(l.key, { q: q2 })} />
              <span className="num muted rec-cost">{m ? `${money(lineCost)} ر.س` : ''}</span>
              <button className="icon-btn" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label="حذف السطر"><X className="ic" aria-hidden /></button>
            </div>
          );
        })}
        <button className="link" onClick={() => setLines((ls) => [...ls, { key: uid(), pid: '', q: pack ? { t: '1', u: 'pc' } : { t: '', u: 'kg' }, pack }])}>{pack ? '+ مادة تغليف' : '+ مكوّن'}</button>
      </div>
    );
  };
  return (
    <Modal wide title={r ? 'تعديل الوصفة' : 'وصفة منتج جديد'} onClose={close} footer={<>
      {sheet && <span className="rec-sum">تكلفة ال{unitW === 'كغ' ? 'كيلو' : 'عبوة'} <b className="num">{sar(roundHalfUp(sheet.total))}</b> · الدفعة <b className="num">{sar(roundHalfUp(sheet.total * sheet.units))}</b></span>}
      {r && <button className="btn ghost" onClick={() => save(true)}>أرشفة</button>}
      <button className="btn primary" onClick={() => save()}>حفظ الوصفة</button></>}>
      <div className="form-grid">
        <Field label="المنتج الذي تصنعه" hint="المنتج الذي يُباع في المحل، أو منتج وسيط مثل «بن محمص»">
          <select value={pid} onChange={(e) => pickProduct(e.target.value)} autoFocus={!r}>
            <option value="">اختر…</option>
            <optgroup label="منتجات المحل">{s.activeProducts.filter((p) => !p.kind && !made.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'ar')).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
            <optgroup label="منتج وسيط (خامة تصنعها)">{s.activeProducts.filter((p) => p.kind === 'material' && !made.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
            <option value={NEW}>+ منتج جديد للبيع…</option>
          </select>
        </Field>
        <Field label={`الدفعة الواحدة تنتج (${prod?.unit === 'kg' ? 'كغ' : prod?.kind ? 'حبة' : 'عدد العبوات'})`} hint={prod?.unit === 'pc' ? 'عدد الأكياس أو العلب التي تخرج من دفعة واحدة' : 'الوزن الناتج بعد التحميص والطحن'}>
          <input className="num" inputMode="decimal" value={out} onChange={(e) => setOut(e.target.value)} placeholder="20" />
        </Field>
      </div>
      {section(false)}
      {section(true)}
      <div className="rec-sec">
        <h3 className="sec">تكاليف أخرى</h3>
        <p className="hint">أجور، غاز، كهرباء، أجرة طحن… مبلغ للدفعة كاملة أو لكل {unitW}. (بدون ضريبة)</p>
        <datalist id="cost-names">{COST_NAMES.map((n) => <option key={n} value={n} />)}</datalist>
        {costs.map((c) => (
          <div key={c.key} className="rec-line cost">
            <input list="cost-names" value={c.name} placeholder="البند" aria-label="البند" onChange={(e) => setCosts((cs) => cs.map((x) => (x.key === c.key ? { ...x, name: e.target.value } : x)))} />
            <input className="num" inputMode="decimal" value={c.amount} placeholder="0.00" aria-label={`${c.name} — المبلغ`} onChange={(e) => setCosts((cs) => cs.map((x) => (x.key === c.key ? { ...x, amount: e.target.value } : x)))} />
            <select value={c.per} aria-label={`${c.name} — لكل`} onChange={(e) => setCosts((cs) => cs.map((x) => (x.key === c.key ? { ...x, per: e.target.value as CostSt['per'] } : x)))}><option value="batch">للدفعة</option><option value="unit">لكل {unitW}</option></select>
            <button className="icon-btn" onClick={() => setCosts((cs) => cs.filter((x) => x.key !== c.key))} aria-label="حذف التكلفة"><X className="ic" aria-hidden /></button>
          </div>
        ))}
        <button className="link" onClick={() => setCosts((cs) => [...cs, { key: uid(), name: '', amount: '', per: 'batch' }])}>+ تكلفة</button>
      </div>
      <div className="rec-sec">
        <h3 className="sec">مراحل الإنتاج</h3>
        <p className="hint">تظهر في كل دفعة ليُعلَّم ما انتهى منها، فتعرف أين وصل الإنتاج.</p>
        <div className="chips wrap">{steps.map((x, i) => <span key={i} className="chip step-chip">{i + 1}. {x}<button className="chip-x" onClick={() => setSteps(steps.filter((_, j) => j !== i))} aria-label={`حذف ${x}`}><X className="ic" aria-hidden /></button></span>)}</div>
        <div className="row gap"><input value={step} placeholder="مرحلة جديدة، مثل: تبريد" aria-label="مرحلة جديدة" onChange={(e) => setStep(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && step.trim()) { setSteps([...steps, step.trim()]); setStep(''); } }} />
          <button className="btn ghost" disabled={!step.trim()} onClick={() => { setSteps([...steps, step.trim()]); setStep(''); }}>إضافة</button></div>
      </div>
      <div className="form-grid">
        <Field label="مدة الصلاحية (يوم)" hint="لحساب تاريخ الانتهاء لكل دفعة"><input className="num" inputMode="numeric" value={shelf} onChange={(e) => setShelf(e.target.value)} /></Field>
        <Field label="ملاحظات الوصفة"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="درجة التحميص، نعومة الطحن…" /></Field>
      </div>
    </Modal>
  );
}

// ---------- materials ----------
function MaterialsTab({ s }: { s: PosStore }) {
  const recipes = s.data.recipes.filter((r) => r.active);
  const usedIn = new Map<string, string[]>();
  for (const r of recipes) for (const l of r.lines) { const n = s.product(r.pid)?.name || ''; const a = usedIn.get(l.pid) || []; if (!a.includes(n)) a.push(n); usedIn.set(l.pid, a); }
  const groups = [
    { title: 'المكونات الخام', list: s.activeProducts.filter((p) => p.kind === 'material') },
    { title: 'مواد التغليف', list: s.activeProducts.filter((p) => p.kind === 'packaging') },
    { title: 'من منتجات المحل (تدخل في الوصفات)', list: s.activeProducts.filter((p) => !p.kind && usedIn.has(p.id)) },
  ].map((g) => ({ ...g, list: g.list.sort((a, b) => a.name.localeCompare(b.name, 'ar')) }));
  const own = [...groups[0].list, ...groups[1].list];
  const value = own.reduce((a, p) => a + roundHalfUp((Math.max(0, s.stock(p.id)) * p.cost) / 1000), 0);
  const low = own.filter((p) => p.minStock !== undefined && s.stock(p.id) <= p.minStock);
  const archived = s.data.products.filter((p) => p.kind && !p.active);
  if (!own.length) return <Empty>لا توجد خامات بعد. <button className="link" onClick={() => quickMaterials(s)}>إضافة سريعة لخامات القهوة</button> أو <button className="link" onClick={() => editMaterial(s)}>أضف خامة</button></Empty>;
  return (
    <>
      <div className="stats">
        <Stat label="خامات ومواد تغليف" value={String(own.length)} />
        <Stat label="قيمتها بالتكلفة" value={sar(value)} />
        <Stat label="تحت حد الطلب" value={String(low.length)} tone={low.length ? 'bad' : 'good'} sub={low.slice(0, 3).map((p) => p.name).join('، ') || undefined} />
      </div>
      <div className="table-wrap"><table className="tbl stack">
        <thead><tr><th>المادة</th><th className="num">الرصيد</th><th className="num">تكلفة الوحدة</th><th className="num">القيمة</th><th>تدخل في</th><th></th></tr></thead>
        <tbody>{groups.map((g) => g.list.length ? (
          <Fragment key={g.title}>
            <tr className="cat-row"><th colSpan={6}>{g.title} <span className="muted num">· {g.list.length}</span></th></tr>
            {g.list.map((p) => {
              const st = s.stock(p.id); const isLow = p.minStock !== undefined && st <= p.minStock;
              return (
                <tr key={p.id}>
                  <td><button className="link strong" onClick={() => (p.kind ? editMaterial(s, p) : editProduct(s, p))}>{p.name}</button>{!p.cost && <span className="pill warn">بدون تكلفة</span>}</td>
                  <td className={'num ' + (st <= 0 ? 'neg' : isLow ? 'warn' : '')}>{qtyText(st, p.unit, word(p))}</td>
                  <td className="num">{fmt(p.cost)}/{word(p)}</td>
                  <td className="num">{fmt(roundHalfUp((Math.max(0, st) * p.cost) / 1000))}</td>
                  <td className="small">{(usedIn.get(p.id) || []).join('، ') || <span className="muted">—</span>}</td>
                  <td className="actions">
                    <button className="link" onClick={() => buyMaterials(s, p.id)}>شراء</button>
                    <button className="link" onClick={() => openDialog<void>((c) => <CountDlg p={p} close={c} />)}>جرد</button>
                    <button className="link" onClick={() => openDialog<void>((c) => <WasteDlg p={p} close={c} />)}>تالف</button>
                    <button className="link" onClick={() => openDialog<void>((c) => <HistoryDlg p={p} close={c} />)}>الحركة</button>
                  </td>
                </tr>
              );
            })}
          </Fragment>) : null)}</tbody>
      </table></div>
      <p className="hint">الطباعة والشعار: إن كان الكيس يصلك مطبوعاً فسجّله كمادة واحدة بسعره، وإن كانت الطباعة أو ملصق الشعار منفصلة فأضف كلاً منها كمادة تغليف بتكلفة الحبة. تكاليف التصميم وقوالب الطباعة تُضاف في «شراء خامات» كتكاليف إضافية فتتوزع على الحبات.</p>
      {archived.length > 0 && <p className="hint">مؤرشفة: {archived.map((p, i) => <Fragment key={p.id}>{i ? '، ' : ''}<button className="link" onClick={() => editMaterial(s, p)}>{p.name}</button></Fragment>)}</p>}
    </>
  );
}

function buyMaterials(s: PosStore, first?: string) {
  const used = new Set(s.data.recipes.filter((r) => r.active).flatMap((r) => r.lines.map((l) => l.pid)));
  const pool = s.activeProducts.filter((p) => p.kind || used.has(p.id));
  return openDialog<void>((c) => <PurchaseDlg close={c} pool={pool} first={first} title="شراء خامات ومواد تغليف" />);
}

export function editMaterial(s: PosStore, p?: Product, kind: 'material' | 'packaging' = 'material') {
  return openDialog<Product | null>((close) => <MaterialDlg s={s} p={p} kind0={kind} close={close} />);
}
function MaterialDlg({ s, p, kind0, close }: { s: PosStore; p?: Product; kind0: 'material' | 'packaging'; close: (p: Product | null) => void }) {
  const [name, setName] = useState(p?.name || '');
  const [kind, setKind] = useState<'material' | 'packaging'>(p?.kind || kind0);
  const [unit, setUnit] = useState<Unit>(p?.unit || (kind0 === 'packaging' ? 'pc' : 'kg'));
  const [cost, setCost] = useState(p ? plain(p.cost) : '');
  const [min, setMin] = useState(p?.minStock !== undefined ? String(p.minStock / 1000) : '');
  const [opening, setOpening] = useState('');
  const w = unit === 'kg' ? 'الكيلو' : 'الحبة';
  const save = async (archive?: boolean) => {
    const c = cost.trim() ? toH(cost) : 0;
    if (!name.trim()) return toast('اكتب اسم المادة', true);
    if (!(c >= 0)) return toast('التكلفة غير صحيحة', true);
    const o = opening.trim() ? num(opening) : 0;
    if (!(o >= 0)) return toast('الرصيد غير صحيح', true);
    if (unit === 'pc' && !Number.isInteger(o)) return toast('عدد الحبات يجب أن يكون رقماً صحيحاً', true);
    const m = min.trim() ? num(min) : NaN;
    if (archive && p && s.data.recipes.some((r) => r.active && r.lines.some((l) => l.pid === p.id))) return toast('هذه المادة تدخل في وصفة — احذفها من الوصفة أولاً', true);
    if (p && p.unit !== unit && s.stock(p.id) !== 0 && !(await confirmDlg('تغيير الوحدة لمادة لها رصيد سيقرأ الرقم نفسه بالوحدة الجديدة؛ قم بجردها بعد الحفظ.', 'متابعة'))) return;
    const rec: Product = {
      ...(p || { id: uid(), barcodes: [], price: 0, vat: 'S' as const }), name: name.trim(), kind, unit, cost: c,
      category: kind === 'packaging' ? 'مواد تغليف' : 'خامات', minStock: m >= 0 ? Math.round(m * 1000) : undefined,
      active: archive === undefined ? p?.active ?? true : !archive, updatedAt: Date.now(),
    } as Product;
    if ((await attempt(() => s.saveProduct(rec, p ? 0 : Math.round(o * 1000)), 'تم الحفظ')) !== undefined) close(rec);
  };
  return (
    <Modal title={p ? 'تعديل مادة' : kind === 'packaging' ? 'مادة تغليف جديدة' : 'خامة جديدة'} onClose={() => close(null)} footer={<>
      {p && <button className="btn ghost" onClick={() => save(p.active)}>{p.active ? 'أرشفة' : 'إعادة تفعيل'}</button>}
      <button className="btn primary" onClick={() => save()}>حفظ</button></>}>
      <Field label="الاسم"><input value={name} onChange={(e) => setName(e.target.value)} autoFocus={!p} placeholder={kind === 'packaging' ? 'كيس قهوة مطبوع 250غ، ملصق الشعار…' : 'بن هرري محمص، هيل، زعفران…'} /></Field>
      <Field group label="النوع"><div className="choice2">
        <button className={kind === 'material' ? 'on' : ''} aria-pressed={kind === 'material'} onClick={() => setKind('material')}><b>مكوّن خام</b><small>يدخل في الخلطة</small></button>
        <button className={kind === 'packaging' ? 'on' : ''} aria-pressed={kind === 'packaging'} onClick={() => { setKind('packaging'); if (!p) setUnit('pc'); }}><b>مادة تغليف</b><small>كيس، ملصق، طباعة</small></button>
      </div></Field>
      <Field group label="تُحسب"><div className="choice2">
        <button className={unit === 'kg' ? 'on' : ''} aria-pressed={unit === 'kg'} onClick={() => setUnit('kg')}><b>بالوزن</b><small>كيلو / غرام</small></button>
        <button className={unit === 'pc' ? 'on' : ''} aria-pressed={unit === 'pc'} onClick={() => setUnit('pc')}><b>بالعدد</b><small>حبة</small></button>
      </div></Field>
      <div className="form-grid">
        <Field label={`تكلفة ${w} (بدون ضريبة)`} hint="تتحدث تلقائياً عند تسجيل الشراء"><input className="num" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.00" /></Field>
        <Field label={unit === 'kg' ? 'حد إعادة الطلب (كغ)' : 'حد إعادة الطلب (حبة)'}><input className="num" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
        {!p && <Field label={unit === 'kg' ? 'الرصيد الموجود الآن (كغ)' : 'الرصيد الموجود الآن (حبة)'}><input className="num" inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} /></Field>}
      </div>
    </Modal>
  );
}

/** One screen to add the usual Arabic coffee materials with their cost and stock. */
const QUICK: { name: string; kind: 'material' | 'packaging'; unit: Unit }[] = [
  { name: 'بن خام (أخضر)', kind: 'material', unit: 'kg' }, { name: 'بن محمص', kind: 'material', unit: 'kg' },
  { name: 'هيل', kind: 'material', unit: 'kg' }, { name: 'زعفران', kind: 'material', unit: 'kg' },
  { name: 'قرنفل', kind: 'material', unit: 'kg' }, { name: 'زنجبيل مطحون', kind: 'material', unit: 'kg' },
  { name: 'كيس قهوة', kind: 'packaging', unit: 'pc' }, { name: 'طباعة على الكيس', kind: 'packaging', unit: 'pc' },
  { name: 'ملصق الشعار', kind: 'packaging', unit: 'pc' }, { name: 'ملصق البيانات والصلاحية', kind: 'packaging', unit: 'pc' },
];
function quickMaterials(s: PosStore) { return openDialog<void>((close) => <QuickDlg s={s} close={close} />); }
function QuickDlg({ s, close }: { s: PosStore; close: () => void }) {
  const have = new Set(s.data.products.map((p) => p.name));
  const [rows, setRows] = useState(QUICK.filter((q) => !have.has(q.name)).map((q) => ({ ...q, on: false, cost: '', stock: '' })));
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    const pick = rows.filter((r) => r.on);
    if (!pick.length) return toast('اختر مادة واحدة على الأقل', true);
    for (const r of pick) {
      const c = r.cost.trim() ? toH(r.cost) : 0; const o = r.stock.trim() ? num(r.stock) : 0;
      if (!(c >= 0) || !(o >= 0)) return toast(`رقم غير صحيح في «${r.name}»`, true);
      if (r.unit === 'pc' && !Number.isInteger(o)) return toast(`عدد الحبات يجب أن يكون رقماً صحيحاً في «${r.name}»`, true);
    }
    const ok = await attempt(async () => {
      for (const r of pick) {
        const rec = { id: uid(), name: r.name, kind: r.kind, unit: r.unit, cost: r.cost.trim() ? toH(r.cost) : 0, category: r.kind === 'packaging' ? 'مواد تغليف' : 'خامات', barcodes: [], price: 0, vat: 'S', active: true, updatedAt: Date.now() } as Product;
        await s.saveProduct(rec, Math.round((r.stock.trim() ? num(r.stock) : 0) * 1000));
      }
    }, `تمت إضافة ${pick.length} مادة`);
    if (ok !== undefined) close();
  };
  return (
    <Modal wide title="إضافة سريعة لخامات القهوة" onClose={close} footer={<button className="btn primary block" onClick={save}>إضافة المحدد ({rows.filter((r) => r.on).length})</button>}>
      <p className="hint">علّم ما تستخدمه، واكتب تكلفة الكيلو أو الحبة (بدون ضريبة) والرصيد الموجود. يمكن تعديل كل شيء لاحقاً.</p>
      <div className="table-wrap"><table className="tbl quick-tbl">
        <thead><tr><th></th><th>المادة</th><th>التكلفة</th><th>الرصيد الآن</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={r.name} className={r.on ? '' : 'muted'}>
            <td><input type="checkbox" checked={r.on} onChange={(e) => set(i, { on: e.target.checked })} aria-label={r.name} /></td>
            <td><input value={r.name} aria-label="الاسم" onChange={(e) => set(i, { name: e.target.value, on: true })} /><small className="muted block">{r.kind === 'packaging' ? 'تغليف' : 'خامة'} · {r.unit === 'kg' ? 'بالكيلو' : 'بالحبة'}</small></td>
            <td><input className="num" inputMode="decimal" value={r.cost} placeholder={r.unit === 'kg' ? 'للكيلو' : 'للحبة'} aria-label={`${r.name} — التكلفة`} onChange={(e) => set(i, { cost: e.target.value, on: true })} /></td>
            <td><input className="num" inputMode="decimal" value={r.stock} placeholder={r.unit === 'kg' ? 'كغ' : 'حبة'} aria-label={`${r.name} — الرصيد`} onChange={(e) => set(i, { stock: e.target.value, on: true })} /></td>
          </tr>))}</tbody>
      </table></div>
      {!rows.length && <Empty>كل المواد الشائعة مضافة.</Empty>}
    </Modal>
  );
}

// ---------- runs ----------
function useExpiryAlerts(s: PosStore) {
  const today = riyadhDate(Date.now());
  const out: { b: Batch; left: number; days: number }[] = [];
  const pids = new Set(s.data.batches.filter((b) => b.status === 'done' && b.expiry).map((b) => b.pid));
  for (const pid of pids) {
    const left = onShelf(s.data.batches, pid, s.stock(pid));
    for (const b of s.data.batches) {
      if (b.pid !== pid || b.status !== 'done' || !b.expiry) continue;
      const l = left.get(b.id) || 0; const d = daysLeft(b.expiry, today);
      if (l > 0 && d <= 30) out.push({ b, left: l, days: d });
    }
  }
  return out.sort((a, b) => a.days - b.days);
}

function RunsTab({ s, alerts }: { s: PosStore; alerts: ReturnType<typeof useExpiryAlerts> }) {
  const open = s.data.batches.filter((b) => b.status === 'open').sort((a, b) => b.startedAt - a.startedAt);
  const past = s.data.batches.filter((b) => b.status !== 'open').sort((a, b) => b.ts - a.ts);
  const shelf = useMemo(() => {
    const m = new Map<string, number>();
    for (const pid of new Set(past.map((b) => b.pid))) for (const [id, q] of onShelf(s.data.batches, pid, s.stock(pid))) m.set(id, q);
    return m;
  }, [s.getVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
  const today = riyadhDate(Date.now());
  if (!open.length && !past.length) return <Empty>لم تُسجَّل دفعات بعد. ابدأ دفعة من زر «دفعة إنتاج»، أو من بطاقة المنتج في «المنتجات والتكلفة».</Empty>;
  return (
    <>
      {alerts.length > 0 && <div className="note bad-note" role="alert"><TriangleAlert className="ic" aria-hidden />
        <span>{alerts.map((a) => `${a.b.name} — دفعة ${lot(a.b.no)}: ${a.days < 0 ? 'منتهية الصلاحية' : a.days === 0 ? 'تنتهي اليوم' : `تنتهي خلال ${a.days} يوماً`} (على الرف تقريباً ${qtyText(a.left, a.b.unit, 'عبوة')})`).join(' · ')}</span></div>}
      {open.length > 0 && <h2 className="sec">قيد التنفيذ</h2>}
      {open.map((b) => <OpenRun key={b.id} s={s} b={b} />)}
      {past.length > 0 && <>
        <h2 className="sec">الدفعات المنتهية</h2>
        <div className="table-wrap"><table className="tbl stack">
          <thead><tr><th>الدفعة</th><th>المنتج</th><th>التاريخ</th><th className="num">الكمية</th><th className="num">المردود</th><th className="num">تكلفة الوحدة</th><th className="num">الإجمالي</th><th>الصلاحية</th><th className="num">على الرف</th></tr></thead>
          <tbody>{past.slice(0, 200).map((b) => {
            const d = b.expiry ? daysLeft(b.expiry, today) : null; const left = shelf.get(b.id) || 0;
            return (
              <tr key={b.id} className={b.status === 'void' ? 'void-row' : ''}>
                <td><button className="link strong num" onClick={() => showRun(s, b)}>{lot(b.no)}</button>{b.status === 'void' && <span className="pill">ملغاة</span>}</td>
                <td>{b.name}</td>
                <td className="num">{b.bizDate}</td>
                <td className="num">{b.status === 'void' && !b.out ? '—' : qtyText(b.out, b.unit, 'عبوة')}</td>
                <td className={'num ' + (b.out && b.out < b.plan * 0.97 ? 'warn' : '')}>{b.out ? pct(b.out, b.plan) : '—'}</td>
                <td className="num">{b.out ? fmt(b.unitCost) : '—'}</td>
                <td className="num">{b.out ? fmt(b.cost) : '—'}</td>
                <td className={'num ' + (left && d !== null && d < 0 ? 'neg' : left && d !== null && d <= 30 ? 'warn' : '')}>{b.expiry || '—'}</td>
                <td className="num">{b.status === 'done' ? qtyText(left, b.unit, 'عبوة') : '—'}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
        <p className="hint">«على الرف» تقدير: يُفترض أن الأقدم يُباع أولاً، فالمتبقي من المخزون يُنسب لأحدث الدفعات.</p>
      </>}
    </>
  );
}

function OpenRun({ s, b }: { s: PosStore; b: Batch }) {
  const r = s.recipe(b.recipeId);
  const done = b.steps.filter((x) => x.at).length;
  return (
    <section className="card run-card" aria-label={`دفعة ${lot(b.no)}`}>
      <header className="rc-h">
        <div><h3><span className="num">{lot(b.no)}</span> · {b.name}</h3>
          <span className="muted">المخطط <b className="num">{qtyText(b.plan, b.unit, 'عبوة')}</b> · بدأت {fmtTime(b.startedAt)} · {b.userName}{b.note ? ` · ${b.note}` : ''}</span></div>
        <div className="row gap wrap">
          <button className="btn primary" disabled={!r} onClick={() => finishRun(s, { batch: b })}><Check className="ic" aria-hidden />إنهاء وتسجيل الإنتاج</button>
          <button className="btn ghost" onClick={() => cancelRun(s, b)}>إلغاء</button>
        </div>
      </header>
      {b.steps.length > 0 && <>
        <div className="progress" aria-label={`${done} من ${b.steps.length} مراحل`}><i style={{ width: `${(done * 100) / b.steps.length}%` }} /></div>
        <div className="run-steps">{b.steps.map((st, i) => (
          <button key={i} className={'run-step' + (st.at ? ' on' : '')} aria-pressed={!!st.at} onClick={() => attempt(() => s.batchStep(b.id, i))}>
            <span className="rs-n">{st.at ? <Check className="ic" aria-hidden /> : i + 1}</span><b>{st.name}</b>{st.at && <small className="num">{fmtTime(st.at).slice(-5)} · {st.by}</small>}
          </button>))}</div>
      </>}
    </section>
  );
}

async function cancelRun(s: PosStore, b: Batch) {
  const why = await askText(`إلغاء الدفعة ${lot(b.no)}`, 'سبب الإلغاء', 'مثال: تأجيل الإنتاج');
  if (!why) return;
  await attempt(() => s.voidBatch(b.id, why), 'تم إلغاء الدفعة');
}

function newRun(s: PosStore, r?: Recipe) { return openDialog<void>((close) => <NewRunDlg s={s} r0={r} close={close} />); }
function NewRunDlg({ s, r0, close }: { s: PosStore; r0?: Recipe; close: () => void }) {
  useStore();
  const recipes = s.data.recipes.filter((r) => r.active && s.product(r.pid));
  const [rid, setRid] = useState(r0?.id || recipes[0]?.id || '');
  const r = s.recipe(rid); const p = r ? s.product(r.pid) : undefined;
  const [qty, setQty] = useState(r0 ? String(r0.out / 1000) : recipes[0] ? String(recipes[0].out / 1000) : '');
  const [note, setNote] = useState('');
  const plan = num(qty) > 0 ? Math.round(num(qty) * 1000) : 0;
  const list = r && plan ? needs(r, plan) : [];
  const short = list.filter((l) => s.stock(l.pid) < l.qty);
  const est = r && plan ? list.reduce((a, l) => a + lineAmount(s.product(l.pid)?.cost || 0, l.qty), 0) + runCosts(r, plan).reduce((a, c) => a + c.amount, 0) : 0;
  const ok = () => {
    if (!r || !p) { toast('اختر المنتج', true); return false; }
    if (!(plan > 0)) { toast('أدخل الكمية المطلوب إنتاجها', true); return false; }
    if (p.unit === 'pc' && plan % 1000) { toast('عدد العبوات يجب أن يكون رقماً صحيحاً', true); return false; }
    return true;
  };
  return (
    <Modal wide title="دفعة إنتاج جديدة" onClose={close} footer={<>
      <button className="btn ghost" onClick={async () => { if (!ok()) return; close(); await finishRun(s, { recipe: r!, plan }); }}>تسجيل دفعة منتهية الآن</button>
      <button className="btn primary" onClick={async () => { if (!ok()) return; if ((await attempt(() => s.startBatch(rid, plan, note), 'بدأت الدفعة — علّم مراحلها كلما انتهت')) !== undefined) { close(); location.hash = '#production/runs'; } }}><Play className="ic" aria-hidden />بدء الدفعة</button></>}>
      <div className="form-grid">
        <Field label="المنتج"><select value={rid} onChange={(e) => { const x = s.recipe(e.target.value); setRid(e.target.value); if (x) setQty(String(x.out / 1000)); }}>{recipes.map((x) => <option key={x.id} value={x.id}>{s.product(x.pid)?.name}</option>)}</select></Field>
        <Field label={`الكمية المطلوب إنتاجها (${p?.unit === 'kg' ? 'كغ' : 'عبوة'})`}><input className="num big-input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      </div>
      {r && <div className="chips">{[1, 2, 3, 5].map((k) => <button key={k} className={'chip' + (plan === r.out * k ? ' on' : '')} onClick={() => setQty(String((r.out * k) / 1000))}>{k === 1 ? 'دفعة واحدة' : `${k} دفعات`} <span className="chip-n num">{(r.out * k) / 1000}</span></button>)}</div>}
      {list.length > 0 && <div className="table-wrap"><table className="tbl">
        <thead><tr><th>المادة</th><th className="num">المطلوب</th><th className="num">المتوفر</th><th></th></tr></thead>
        <tbody>{list.map((l) => {
          const m = s.product(l.pid); const have = s.stock(l.pid); const miss = have < l.qty;
          return <tr key={l.pid + l.pack} className={miss ? 'row-bad' : ''}><td>{m?.name}{l.pack && <small className="muted"> · تغليف</small>}</td><td className="num">{qtyText(l.qty, m?.unit || 'kg', word(m))}</td><td className="num">{qtyText(have, m?.unit || 'kg', word(m))}</td><td>{miss ? <span className="neg">ينقص {qtyText(l.qty - have, m?.unit || 'kg', word(m))}</span> : <span className="pos">✓</span>}</td></tr>;
        })}</tbody>
      </table></div>}
      {short.length > 0 && <p className="note"><TriangleAlert className="ic" aria-hidden />المخزون المسجل لا يكفي — اشترِ الناقص أو صحّح الرصيد بالجرد قبل إنهاء الدفعة.</p>}
      {est > 0 && p && <p>التكلفة المتوقعة <b className="num">{sar(est)}</b> · لل{per(p) === 'كغ' ? 'كيلو' : 'عبوة'} <b className="num">{sar(roundHalfUp((est * 1000) / plan))}</b>{r?.shelfDays ? <> · الصلاحية حتى <b className="num" dir="ltr">{addDays(riyadhDate(Date.now()), r.shelfDays)}</b></> : null}</p>}
      <Field label="ملاحظة (اختياري)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: طلبية فندق" /></Field>
      <p className="hint">«بدء الدفعة» يتيح متابعة مراحلها (تحميص، طحن، تعبئة…) ولا يخصم شيئاً حتى تنهيها. «تسجيل دفعة منتهية» إن كانت جاهزة الآن.</p>
    </Modal>
  );
}

type FinishFrom = { batch: Batch } | { recipe: Recipe; plan: number };
function finishRun(s: PosStore, from: FinishFrom) { return openDialog<void>((close) => <FinishDlg s={s} from={from} close={close} />); }
function FinishDlg({ s, from, close }: { s: PosStore; from: FinishFrom; close: () => void }) {
  useStore();
  const r = 'batch' in from ? s.recipe(from.batch.recipeId)! : from.recipe;
  const plan = 'batch' in from ? from.batch.plan : from.plan;
  const p = s.product(r.pid)!;
  const [outT, setOutT] = useState(String(plan / 1000));
  const outN = num(outT); const out = outN > 0 ? Math.round(outN * 1000) : 0;
  type Row = { key: string; pid: string; pack: boolean; q: QtyText; edited: boolean };
  const [rows, setRows] = useState<Row[]>(() => needs(r, plan, plan).sort((x, y) => Number(x.pack) - Number(y.pack)).map((l) => ({ key: uid(), pid: l.pid, pack: l.pack, q: toQtyText(l.qty, s.product(l.pid)?.unit || 'kg'), edited: false })));
  const [costs, setCosts] = useState(() => runCosts(r, plan, plan).map((c, i) => ({ key: uid(), name: c.name, amount: plain(c.amount), unit: r.costs[i]?.per === 'unit', edited: false })));
  const [expiry, setExpiry] = useState(r.shelfDays ? addDays(riyadhDate(Date.now()), r.shelfDays) : '');
  const [note, setNote] = useState('batch' in from ? from.batch.note || '' : '');
  // packaging and per-unit costs follow the quantity made, until edited by hand
  const onOut = (v: string) => {
    setOutT(v);
    const n = num(v); if (!(n > 0)) return;
    const made = Math.round(n * 1000);
    const want = new Map(needs(r, plan, made).filter((l) => l.pack).map((l) => [l.pid, l.qty]));
    setRows((rs) => rs.map((x) => (x.pack && !x.edited && want.has(x.pid) ? { ...x, q: toQtyText(want.get(x.pid)!, s.product(x.pid)?.unit || 'pc') } : x)));
    const rc = runCosts(r, plan, made);
    setCosts((cs) => cs.map((c, i) => (c.unit && !c.edited && rc[i] ? { ...c, amount: plain(rc[i].amount) } : c)));
  };
  const use = rows.map((x) => ({ pid: x.pid, pack: x.pack, qty: fromQtyText(x.q) }));
  const bad = use.some((u) => isNaN(u.qty)) || costs.some((c) => c.amount.trim() && !(toH(c.amount) >= 0));
  const total = bad ? 0 : use.reduce((a, u) => a + lineAmount(s.product(u.pid)?.cost || 0, u.qty), 0) + costs.reduce((a, c) => a + (toH(c.amount || '0') || 0), 0);
  const unitCost = out ? roundHalfUp((total * 1000) / out) : 0;
  const std = costSheet(r, (id) => s.product(id)).total;
  const short = use.filter((u) => u.qty > s.stock(u.pid));
  const submit = async () => {
    if (!(out > 0)) return toast('أدخل الكمية المنتجة فعلاً', true);
    if (p.unit === 'pc' && out % 1000) return toast('عدد العبوات يجب أن يكون رقماً صحيحاً', true);
    if (bad) return toast('يوجد رقم غير صحيح', true);
    if (short.length && !(await confirmDlg(`الرصيد المسجل لا يكفي: ${short.map((u) => s.product(u.pid)?.name).join('، ')}. سيصبح رصيدها بالسالب حتى تسجّل الشراء أو الجرد. متابعة؟`, 'متابعة'))) return;
    const src = 'batch' in from ? { id: from.batch.id } : { recipeId: r.id, plan };
    const done = await attempt(() => s.finishBatch(src, { out, use, costs: costs.map((c) => ({ name: c.name, amount: toH(c.amount || '0') })), expiry, note }));
    if (done && typeof done === 'object') { toast(`تم تسجيل ${qtyText(done.out, done.unit, 'عبوة')} — تكلفة الوحدة ${sar(done.unitCost)}`); close(); location.hash = '#production/runs'; }
  };
  return (
    <Modal wide title={`إنهاء الإنتاج: ${p.name}`} onClose={close} footer={<>
      <span className="rec-sum">الإجمالي <b className="num">{sar(total)}</b> · لل{per(p) === 'كغ' ? 'كيلو' : 'عبوة'} <b className="num">{out ? sar(unitCost) : '—'}</b></span>
      <button className="btn primary" onClick={submit}><Check className="ic" aria-hidden />تسجيل الإنتاج</button></>}>
      <div className="form-grid">
        <Field label={`الكمية المنتجة فعلاً (${p.unit === 'kg' ? 'كغ' : 'عبوة'})`} hint={`المخطط ${qtyText(plan, p.unit, 'عبوة')}${out ? ` · المردود ${pct(out, plan)}` : ''}`}><input className="num big-input" inputMode="decimal" value={outT} onChange={(e) => onOut(e.target.value)} autoFocus /></Field>
        <Field label="تاريخ انتهاء الصلاحية"><input type="date" dir="ltr" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></Field>
      </div>
      <h3 className="sec">المواد المستخدمة فعلاً</h3>
      <p className="hint">معبأة من الوصفة؛ عدّل ما اختلف (زيادة، هدر، كيس تالف).</p>
      {rows.map((x) => {
        const m = s.product(x.pid); const q = fromQtyText(x.q); const miss = q > s.stock(x.pid);
        return (
          <div key={x.key} className="rec-line">
            {x.pid ? <span className="rec-name">{m?.name}{x.pack && <small className="muted"> · تغليف</small>}</span>
              : <select aria-label="مادة إضافية" value="" onChange={async (e) => { let v = e.target.value; if (v === NEW) { const mm = await editMaterial(s); if (!mm) return; v = mm.id; } const mm = s.product(v); setRows((rs) => rs.map((y) => (y.key === x.key ? { ...y, pid: v, q: toQtyText(0, mm?.unit || 'kg') } : y))); }}><MatOptions s={s} exclude={p.id} /></select>}
            <QtyInput q={x.q} unit={m?.unit || 'kg'} w={word(m)} label={(m?.name || 'المادة') + ' — الكمية'} onChange={(q2) => setRows((rs) => rs.map((y) => (y.key === x.key ? { ...y, q: q2, edited: true } : y)))} />
            <span className={'num rec-cost ' + (miss ? 'neg' : 'muted')}>{m && q > 0 ? `${fmt(lineAmount(m.cost, q))} ر.س` : ''}{miss ? ' · الرصيد لا يكفي' : ''}</span>
            <button className="icon-btn" onClick={() => setRows((rs) => rs.filter((y) => y.key !== x.key))} aria-label="حذف السطر"><X className="ic" aria-hidden /></button>
          </div>
        );
      })}
      <button className="link" onClick={() => setRows((rs) => [...rs, { key: uid(), pid: '', pack: false, q: { t: '', u: 'kg' }, edited: true }])}>+ مادة أخرى</button>
      <h3 className="sec">تكاليف أخرى لهذه الدفعة</h3>
      {costs.map((c) => (
        <div key={c.key} className="rec-line cost2">
          <input value={c.name} aria-label="البند" onChange={(e) => setCosts((cs) => cs.map((y) => (y.key === c.key ? { ...y, name: e.target.value } : y)))} />
          <input className="num" inputMode="decimal" value={c.amount} aria-label={`${c.name} — المبلغ`} onChange={(e) => setCosts((cs) => cs.map((y) => (y.key === c.key ? { ...y, amount: e.target.value, edited: true } : y)))} />
          <button className="icon-btn" onClick={() => setCosts((cs) => cs.filter((y) => y.key !== c.key))} aria-label="حذف التكلفة"><X className="ic" aria-hidden /></button>
        </div>
      ))}
      <button className="link" onClick={() => setCosts((cs) => [...cs, { key: uid(), name: '', amount: '', unit: false, edited: true }])}>+ تكلفة</button>
      <Field label="ملاحظة"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: البن أرطب من المعتاد" /></Field>
      {out > 0 && std > 0 && <p className="hint">تكلفة الوحدة حسب الوصفة {sar(roundHalfUp(std))} — هذه الدفعة {sar(unitCost)} ({unitCost >= std ? '+' : ''}{(((unitCost - std) * 100) / std).toFixed(1)}%).</p>}
    </Modal>
  );
}

function showRun(s: PosStore, b: Batch) { return openDialog<void>((close) => <RunDlg s={s} id={b.id} close={close} />); }
function RunDlg({ s, id, close }: { s: PosStore; id: string; close: () => void }) {
  useStore();
  const b = s.data.batches.find((x) => x.id === id)!;
  const left = b.status === 'done' ? onShelf(s.data.batches, b.pid, s.stock(b.pid)).get(b.id) || 0 : 0;
  const width = s.settings.receiptWidth;
  const voidIt = async () => {
    const why = await askText(`إلغاء الدفعة ${lot(b.no)}`, 'سبب الإلغاء', 'مثال: الكمية سُجلت خطأ');
    if (!why) return;
    const ok = await confirmDlg(`ستعود المواد إلى المخزون وتُخصم ${qtyText(b.out, b.unit, 'عبوة')} من «${b.name}». متابعة؟`, 'إلغاء الدفعة', true);
    if (!ok) return;
    let by: User | null = null;
    if (!roleAtLeast(s.user!.role, 'owner')) { by = await approve(s, 'owner', 'إلغاء دفعة إنتاج منتهية'); if (!by) return; }
    if ((await attempt(() => s.voidBatch(b.id, why, by || undefined), 'تم إلغاء الدفعة')) !== undefined) close();
  };
  const pack = b.use.filter((u) => u.pack); const ingr = b.use.filter((u) => !u.pack);
  return (
    <Modal wide title={`دفعة ${lot(b.no)}`} onClose={close} footer={<>
      {b.status === 'done' && <button className="btn ghost danger-t" onClick={voidIt}>إلغاء الدفعة</button>}
      {b.status !== 'open' && <button className="btn primary" onClick={() => printWithPairing(<RunSlip s={s} b={b} />, width)}><Printer className="ic" aria-hidden />طباعة سجل الدفعة</button>}</>}>
      <dl className="kv">
        <dt>المنتج</dt><dd>{b.name}</dd>
        <dt>الحالة</dt><dd>{b.status === 'done' ? 'منتهية' : b.status === 'open' ? 'قيد التنفيذ' : `ملغاة — ${b.voidReason} (${b.voidBy})`}</dd>
        <dt>البدء</dt><dd className="num">{fmtTime(b.startedAt)} · {b.userName}</dd>
        {b.status !== 'open' && b.out > 0 && <><dt>الانتهاء</dt><dd className="num">{fmtTime(b.ts)} · {b.doneBy}</dd></>}
        <dt>الكمية</dt><dd className="num">{b.out ? `${qtyText(b.out, b.unit, 'عبوة')} من ${qtyText(b.plan, b.unit, 'عبوة')} مخطط (المردود ${pct(b.out, b.plan)})` : qtyText(b.plan, b.unit, 'عبوة') + ' مخطط'}</dd>
        {b.expiry && <><dt>الصلاحية حتى</dt><dd className="num">{b.expiry}</dd></>}
        {b.status === 'done' && <><dt>على الرف (تقدير)</dt><dd className="num">{qtyText(left, b.unit, 'عبوة')}</dd></>}
        {b.out > 0 && <><dt>التكلفة</dt><dd className="num">{sar(b.cost)} · للوحدة {sar(b.unitCost)}</dd></>}
        {b.note && <><dt>ملاحظة</dt><dd>{b.note}</dd></>}
      </dl>
      {b.use.length > 0 && <div className="table-wrap"><table className="tbl">
        <thead><tr><th>المادة</th><th className="num">الكمية</th><th className="num">تكلفة الوحدة</th><th className="num">التكلفة</th></tr></thead>
        <tbody>
          {[['المكونات', ingr], ['التغليف', pack]].map(([t, list]) => (list as typeof b.use).length ? <Fragment key={t as string}>
            <tr className="cat-row"><th colSpan={4}>{t as string}</th></tr>
            {(list as typeof b.use).map((u) => <tr key={u.pid + u.pack}><td>{u.name}</td><td className="num">{qtyText(u.qty, u.unit)}</td><td className="num">{fmt(u.unitCost)}</td><td className="num">{fmt(u.cost)}</td></tr>)}
          </Fragment> : null)}
          {b.costs.length > 0 && <><tr className="cat-row"><th colSpan={4}>تكاليف أخرى</th></tr>{b.costs.map((c, i) => <tr key={i}><td colSpan={3}>{c.name}</td><td className="num">{fmt(c.amount)}</td></tr>)}</>}
          <tr className="tot"><td colSpan={3}>الإجمالي</td><td className="num">{fmt(b.cost)}</td></tr>
        </tbody>
      </table></div>}
      {b.steps.length > 0 && <><h3 className="sec">المراحل</h3><ul className="step-log">{b.steps.map((st, i) => <li key={i} className={st.at ? '' : 'muted'}>{st.at ? '✓' : '○'} {st.name}{st.at && <span className="muted num"> — {fmtTime(st.at)} · {st.by}</span>}</li>)}</ul></>}
    </Modal>
  );
}

/** Production record printed on the receipt roll: lot, dates, materials and cost. */
function RunSlip({ s, b }: { s: PosStore; b: Batch }) {
  const st = s.settings;
  return (
    <div className={'receipt' + (st.receiptWidth === 58 ? ' w58' : '')} dir="rtl">
      <div className="r-head"><b className="r-store">{st.storeName}</b></div>
      <div className="r-title">سجل دفعة إنتاج</div>
      <div className="r-row b"><span>رقم الدفعة</span><span className="num" dir="ltr">{b.no}</span></div>
      <div className="r-row"><span>المنتج</span><span>{b.name}</span></div>
      <div className="r-row"><span>الكمية</span><span className="num">{fmtQty(b.out, b.unit)}{b.unit === 'pc' ? ' عبوة' : ''}</span></div>
      <div className="r-row"><span>تاريخ الإنتاج</span><span className="num">{b.bizDate}</span></div>
      {b.expiry && <div className="r-row"><span>تاريخ الانتهاء</span><span className="num">{b.expiry}</span></div>}
      <div className="r-row"><span>المسؤول</span><span>{b.doneBy || b.userName}</span></div>
      <table className="r-lines"><thead><tr><th>المادة</th><th>الكمية</th><th>التكلفة</th></tr></thead>
        <tbody>{b.use.map((u) => <tr key={u.pid + u.pack}><td>{u.name}</td><td className="num">{qtyText(u.qty, u.unit)}</td><td className="num">{fmt(u.cost)}</td></tr>)}
          {b.costs.map((c, i) => <tr key={'c' + i}><td>{c.name}</td><td></td><td className="num">{fmt(c.amount)}</td></tr>)}</tbody></table>
      <div className="r-row b"><span>التكلفة الإجمالية</span><span className="num">{fmt(b.cost)}</span></div>
      <div className="r-row"><span>تكلفة الوحدة</span><span className="num">{fmt(b.unitCost)}</span></div>
      {b.status === 'void' && <div className="r-demo">ملغاة: {b.voidReason}</div>}
    </div>
  );
}

// ---------- report ----------
type Period = 'month' | '30' | 'year' | 'all';
function ReportTab({ s }: { s: PosStore }) {
  const today = riyadhDate(Date.now());
  const [pr, setPr] = useState<Period>('month');
  const [from, to] = pr === 'month' ? [today.slice(0, 8) + '01', today] : pr === '30' ? [addDays(today, -29), today] : pr === 'year' ? [today.slice(0, 5) + '01-01', today] : ['2000-01-01', today];
  const r = useMemo(() => productionReport(s.data, from, to), [s.getVersion(), from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const maxTrend = Math.max(1, ...r.trend.map((t) => t.unitCost));
  const exportRuns = () => {
    const rows: (string | number)[][] = [['الدفعة', 'المنتج', 'الحالة', 'تاريخ الإنتاج', 'المخطط', 'المنتج فعلاً', 'التكلفة', 'تكلفة الوحدة', 'الصلاحية', 'المواد']];
    for (const b of s.data.batches.filter((x) => x.bizDate >= from && x.bizDate <= to).sort((a, c) => a.ts - c.ts)) {
      rows.push([b.no, b.name, b.status === 'done' ? 'منتهية' : b.status === 'open' ? 'قيد التنفيذ' : 'ملغاة', b.bizDate, b.plan / 1000, b.out / 1000, plain(b.cost), plain(b.unitCost), b.expiry || '', b.use.map((u) => `${u.name} ${qtyText(u.qty, u.unit)}`).join(' | ')]);
    }
    return attempt(() => saveFile(`production-${from}-${to}.csv`, csv(rows), 'text/csv;charset=utf-8'), 'تم التصدير');
  };
  return (
    <>
      <div className="row gap wrap between">
        <div className="seg">{([['month', 'هذا الشهر'], ['30', 'آخر 30 يوماً'], ['year', 'هذه السنة'], ['all', 'الكل']] as [Period, string][]).map(([k, l]) => <button key={k} className={pr === k ? 'on' : ''} onClick={() => setPr(k)}>{l}</button>)}</div>
        <button className="btn ghost" onClick={exportRuns}>تصدير الدفعات</button>
      </div>
      <div className="stats">
        <Stat label="دفعات منتهية" value={String(r.batches)} />
        <Stat label="تكلفة الإنتاج" value={sar(r.cost)} />
        <Stat label="المردود" value={r.plan ? pct(r.out, r.plan) : '—'} sub="المنتج فعلاً ÷ المخطط" tone={r.plan && r.out < r.plan * 0.97 ? 'bad' : undefined} />
      </div>
      {r.cost > 0 && <div className="card"><h2 className="sec">أين تذهب التكلفة</h2><SplitBar parts={[['المكونات', r.ingredients], ['التغليف', r.packaging], ['تكاليف أخرى', r.other]]} /></div>}
      <h2 className="sec">حسب المنتج</h2>
      {r.units.length ? <div className="table-wrap"><table className="tbl stack">
        <thead><tr><th>المنتج</th><th className="num">الدفعات</th><th className="num">المُنتَج</th><th className="num">متوسط تكلفة الوحدة</th><th className="num">أقل – أعلى</th><th className="num">المباع</th><th className="num">صافي المبيعات</th><th className="num">الربح الإجمالي</th></tr></thead>
        <tbody>{r.units.map((u) => <tr key={u.pid}>
          <td>{u.name}</td><td className="num">{u.runs}</td><td className="num">{qtyText(u.out, u.unit, 'عبوة')}</td>
          <td className="num">{u.out ? fmt(roundHalfUp((u.cost * 1000) / u.out)) : '—'}</td><td className="num">{u.runs ? `${fmt(u.min)} – ${fmt(u.max)}` : '—'}</td>
          <td className="num">{qtyText(u.sold, u.unit, 'عبوة')}</td><td className="num">{fmt(u.soldNet)}</td><td className={'num ' + (u.soldNet - u.soldCost < 0 ? 'neg' : '')}>{fmt(u.soldNet - u.soldCost)}</td>
        </tr>)}</tbody>
      </table></div> : <Empty>لا توجد دفعات منتهية في هذه الفترة.</Empty>}
      {r.materials.length > 0 && <>
        <h2 className="sec">المواد المستهلكة</h2>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th>المادة</th><th className="num">الكمية</th><th className="num">التكلفة</th><th className="num">من الإجمالي</th></tr></thead>
          <tbody>{r.materials.map((m) => <tr key={m.pid + m.pack}><td>{m.name}{m.pack && <small className="muted"> · تغليف</small>}</td><td className="num">{qtyText(m.qty, m.unit)}</td><td className="num">{fmt(m.cost)}</td><td className="num muted">{pct(m.cost, r.cost)}</td></tr>)}</tbody>
        </table></div>
      </>}
      {r.trend.length > 1 && <div className="card"><h2 className="sec">تكلفة الوحدة في آخر الدفعات</h2>
        <div className="bars">{r.trend.map((t) => <div key={t.no} className="bar-row trend"><span className="num">{lot(t.no)}</span><div className="bar" title={t.name}><i style={{ width: `${(t.unitCost * 100) / maxTrend}%` }} /></div><span className="num">{fmt(t.unitCost)}</span></div>)}</div></div>}
    </>
  );
}
