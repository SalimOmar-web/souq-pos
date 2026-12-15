import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { allocate, fmt, fmtQty, lineAmount, roundHalfUp, sar, toH, vatFromGross } from '../core/money';
import type { VatCat } from '../core/money';
import type { PosStore } from '../core/store';
import type { Product, Purchase, Unit } from '../core/types';
import { csv, fmtTime, normAr, normDigits, uid } from '../core/util';
import { saveFile } from '../platform';
import { Empty, Field, Modal, Stat, askText, attempt, confirmDlg, openDialog, toast, useStore } from './kit';
import { scanBarcode } from './Scanner';
import { englishName, improveEnglish } from './translateOnline';
import { Package, ScanBarcode, Scale, SlidersHorizontal, X } from 'lucide-react';

const VAT_LABEL: Record<VatCat, string> = { S: 'خاضع 15%', Z: 'نسبة صفرية', E: 'معفى', O: 'خارج النطاق' };
const MOVE_LABEL: Record<string, string> = { opening: 'رصيد افتتاحي', purchase: 'استلام', count: 'جرد', adjust: 'تسوية', waste: 'تالف', sale: 'بيع', refund: 'مرتجع', prod_out: 'صرف للإنتاج', prod_in: 'إنتاج' };
/** how a counted item is called: the shop's packs, or pieces of packaging */
export const pcWord = (p: Product) => (p.kind ? 'حبة' : 'عبوة');

export function InventoryScreen() {
  const s = useStore();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'low' | 'archived'>('all');
  const [cat, setCat] = useState('*'); // '*' = all categories, shown in sections
  const catOf = (p: Product) => p.category || 'بدون فئة';
  // raw materials and packaging are managed in the production tab
  const goods = s.activeProducts.filter((p) => !p.kind);
  const base = useMemo(() => s.data.products
    .filter((p) => !p.kind)
    .filter((p) => (filter === 'archived' ? !p.active : p.active))
    .filter((p) => filter !== 'low' || (p.minStock !== undefined && s.stock(p.id) <= p.minStock)), [s.getVersion(), filter]); // eslint-disable-line react-hooks/exhaustive-deps
  // categories in the order set in Settings, then any others the products use
  const { cats, counts } = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of base) counts.set(catOf(p), (counts.get(catOf(p)) || 0) + 1);
    // with no filter every category is listed, even an empty new one; with a filter only those that have items
    const known = s.settings.categories.filter((c) => counts.has(c) || filter === 'all');
    return { cats: [...known, ...[...counts.keys()].filter((c) => !known.includes(c)).sort((a, b) => a.localeCompare(b))], counts };
  }, [base, s.settings.categories.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = normAr(q);
  const curCat = cat !== '*' && !cats.includes(cat) ? '*' : cat;
  // column filters and sorting (all filters apply together)
  const [sort, setSort] = useState<{ k: SortKey; d: 1 | -1 }>({ k: 'category', d: 1 });
  const [fx, setFx] = useState(NO_FILTERS);
  const [showF, setShowF] = useState(false);
  const nF = [fx.pMin || fx.pMax, fx.cMin || fx.cMax, fx.st !== 'all'].filter(Boolean).length;
  const filtering = !!n || curCat !== '*' || JSON.stringify(fx) !== JSON.stringify(NO_FILTERS);
  const clearFilters = () => { setQ(''); setCat('*'); setFx(NO_FILTERS); };
  const list = useMemo(() => {
    const order = new Map(cats.map((c, i) => [c, i]));
    const inRange = (v: number, a: string, b: string) => { const lo = toH(a), hi = toH(b); return (isNaN(lo) || v >= lo) && (isNaN(hi) || v <= hi); };
    const stockOk = (p: Product) => { const q0 = s.stock(p.id); return fx.st === 'all' || (fx.st === 'out' ? q0 <= 0 : fx.st === 'low' ? q0 > 0 && p.minStock !== undefined && q0 <= p.minStock : q0 > 0); };
    const byName = (a: Product, b: Product) => a.name.localeCompare(b.name, 'ar');
    const cmp: Record<SortKey, (a: Product, b: Product) => number> = {
      category: (a, b) => (order.get(catOf(a))! - order.get(catOf(b))!) || byName(a, b),
      name: byName, price: (a, b) => a.price - b.price, cost: (a, b) => a.cost - b.cost, stock: (a, b) => s.stock(a.id) - s.stock(b.id),
    };
    return base
      .filter((p) => !n || normAr(p.name).includes(n) || normAr(p.nameEn || '').includes(n) || p.barcodes.some((b) => b.includes(n)) || p.sku === n)
      .filter((p) => curCat === '*' || catOf(p) === curCat)
      .filter((p) => inRange(p.price, fx.pMin, fx.pMax) && inRange(p.cost, fx.cMin, fx.cMax) && stockOk(p))
      .sort((a, b) => sort.d * cmp[sort.k](a, b) || byName(a, b));
  }, [base, cats, n, curCat, fx, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = sort.k === 'category' && curCat === '*';
  const inList = useMemo(() => { const m = new Map<string, number>(); for (const p of list) m.set(catOf(p), (m.get(catOf(p)) || 0) + 1); return m; }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  const sortTh = (k: SortKey, label: string, num?: boolean) => (
    <th className={num ? 'num' : ''} aria-sort={sort.k === k ? (sort.d === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className={'th-sort' + (sort.k === k ? ' on' : '')} onClick={() => setSort((x) => (x.k === k ? { k, d: x.d === 1 ? -1 : 1 } : { k, d: 1 }))}>
        {label}<span className="sort-ic" aria-hidden>{sort.k === k ? (sort.d === 1 ? '▲' : '▼') : '⇅'}</span>
      </button>
    </th>
  );
  const range = (a: 'pMin' | 'cMin', b: 'pMax' | 'cMax', what: string) => (
    <div className="f-range">
      <input className="num" inputMode="decimal" placeholder="من" aria-label={`${what} من`} value={fx[a]} onChange={(e) => setFx({ ...fx, [a]: e.target.value })} />
      <input className="num" inputMode="decimal" placeholder="إلى" aria-label={`${what} إلى`} value={fx[b]} onChange={(e) => setFx({ ...fx, [b]: e.target.value })} />
    </div>
  );
  const value = goods.reduce((a, p) => a + roundHalfUp((Math.max(0, s.stock(p.id)) * p.cost) / 1000), 0);
  const low = goods.filter((p) => p.minStock !== undefined && s.stock(p.id) <= p.minStock).length;
  // the owner's phone: products and prices can be changed; counting and receiving stay at the shop
  const remote = !!s.repo.readOnly;
  const pending = s.repo.pendingIds?.() || new Set<string>();
  return (
    <div className="page">
      <div className="page-h"><h1>المخزون</h1>
        <div className="row gap wrap">
          <button className="btn primary" onClick={() => editProduct(s)}>+ منتج</button>
          {!remote && <button className="btn ghost" onClick={() => openDialog<void>((c) => <PurchaseDlg close={c} pool={goods} />)}>استلام بضاعة</button>}
          <button className="btn ghost" onClick={() => openDialog<void>((c) => <ImportDlg close={c} />)}>استيراد Excel</button>
          <button className="btn ghost" onClick={() => exportProducts(s)}>تصدير</button>
        </div>
      </div>
      <div className="stats">
        <Stat label="أصناف نشطة" value={String(goods.length)} />
        <Stat label="قيمة المخزون (بالتكلفة)" value={sar(value)} />
        <Stat label="تحت حد الطلب" value={String(low)} tone={low ? 'bad' : 'good'} />
      </div>
      {remote && <RemoteChanges />}
      <div className="row gap">
        <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالاسم أو الباركود" />
        <button className={'btn ghost' + (showF || nF ? ' on' : '')} aria-expanded={showF} onClick={() => setShowF(!showF)}><SlidersHorizontal className="ic" aria-hidden />فلترة{nF ? <span className="count-pill num">{nF}</span> : null}</button>
        <div className="seg">{(['all', 'low', 'archived'] as const).map((f) => <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'all' ? 'الكل' : f === 'low' ? 'ناقص' : 'مؤرشف'}</button>)}</div>
      </div>
      {cats.length > 0 && <div className="chips scroll" role="tablist" aria-label="الفئات">
        {['*', ...cats].map((c) => <button key={c} role="tab" aria-selected={curCat === c} className={'chip' + (curCat === c ? ' on' : '')} onClick={() => setCat(c)}>
          {c === '*' ? 'كل الأصناف' : c}<span className="chip-n num">{c === '*' ? base.length : counts.get(c) || 0}</span></button>)}
        <button className="chip add" onClick={() => newCategory(s).then((c) => { if (c) { setCat(c); setQ(''); setFx(NO_FILTERS); } })}>+ فئة</button>
      </div>}
      <div className="table-wrap"><table className="tbl stack">
        <thead>
          <tr>{sortTh('name', 'المنتج')}{sortTh('category', 'الفئة')}{sortTh('price', 'السعر', true)}{sortTh('cost', 'التكلفة', true)}{sortTh('stock', 'الرصيد', true)}<th></th></tr>
          {showF && <tr className="filters">
            <th className="f-lbl">فلترة حسب العمود</th>
            <th><select className="f-in" value={curCat} onChange={(e) => setCat(e.target.value)} aria-label="تصفية الفئة"><option value="*">الكل</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select></th>
            <th>{range('pMin', 'pMax', 'السعر')}</th>
            <th>{range('cMin', 'cMax', 'التكلفة')}</th>
            <th><select className="f-in" value={fx.st} onChange={(e) => setFx({ ...fx, st: e.target.value as StockF })} aria-label="تصفية الرصيد"><option value="all">الكل</option><option value="in">متوفر</option><option value="low">تحت حد الطلب</option><option value="out">نفد</option></select></th>
            <th>{filtering && <button className="link" onClick={clearFilters}>مسح الفلاتر</button>}</th>
          </tr>}
        </thead>
        <tbody>{list.map((p, i) => {
          const st = s.stock(p.id); const isLow = p.minStock !== undefined && st <= p.minStock;
          const head = sections && (i === 0 || catOf(list[i - 1]) !== catOf(p));
          return (
            <Fragment key={p.id}>
            {head && <tr className="cat-row"><th colSpan={6}><button className="link" onClick={() => setCat(catOf(p))}>{catOf(p)}</button> <span className="muted num">· {inList.get(catOf(p))} صنف</span></th></tr>}
            <tr>
              <td><button className="link strong" onClick={() => editProduct(s, p)}>{p.name}</button>{pending.has(p.id) && <span className="pill warn">بانتظار المحل</span>}{p.barcodes[0] && <small className="muted block num" dir="ltr">{p.barcodes[0]}</small>}</td>
              <td>{p.category}</td>
              <td className="num">{fmt(p.price)}{p.unit === 'kg' ? '/كغ' : '/عبوة'}</td>
              <td className="num">{fmt(p.cost)}</td>
              <td className={'num ' + (st <= 0 ? 'neg' : isLow ? 'warn' : '')}>{fmtQty(st, p.unit)}{p.unit === 'pc' ? ' عبوة' : ''}</td>
              <td className="actions">
                {!remote && <button className="link" onClick={() => openDialog<void>((c) => <CountDlg p={p} close={c} />)}>جرد</button>}
                {!remote && <button className="link" onClick={() => openDialog<void>((c) => <WasteDlg p={p} close={c} />)}>تالف</button>}
                <button className="link" onClick={() => openDialog<void>((c) => <HistoryDlg p={p} close={c} />)}>الحركة</button>
              </td>
            </tr>
            </Fragment>
          );
        })}</tbody>
      </table>{s.data.products.some((p) => p.kind && p.active) && <p className="hint">الخامات ومواد التغليف تجدها في تبويب <a className="link" href="#production/materials">الإنتاج</a>.</p>}{!list.length && <Empty>{filtering ? <>لا توجد منتجات تطابق البحث والفلاتر. <button className="link" onClick={clearFilters}>مسح الفلاتر</button></> : 'لا توجد منتجات هنا.'}</Empty>}</div>
    </div>
  );
}

type SortKey = 'category' | 'name' | 'price' | 'cost' | 'stock';
type StockF = 'all' | 'in' | 'low' | 'out';
const NO_FILTERS = { pMin: '', pMax: '', cMin: '', cMax: '', st: 'all' as StockF };

const NEW_CAT = '__new_category__';
/** New category from the stock screen or the product form; returns its name, or null. */
async function newCategory(s: PosStore): Promise<string | null> {
  const name = await askText('فئة جديدة', 'اسم الفئة', 'مثال: تمور');
  if (!name) return null;
  const c = await attempt(() => s.addCategory(name));
  if (c) toast(`تمت إضافة الفئة «${c}»`);
  return c || null;
}

// ---------- product form ----------
export function editProduct(s: PosStore, p?: Product, barcode?: string) {
  return openDialog<void>((close) => <ProductDlg s={s} p={p} barcode={barcode} close={close} />);
}
function ProductDlg({ s, p, barcode, close }: { s: PosStore; p?: Product; barcode?: string; close: () => void }) {
  const st = s.settings;
  const [f, setF] = useState({
    name: p?.name || '', nameEn: p?.nameEn || '', category: p?.category || st.categories[0] || 'أخرى', unit: (p?.unit || 'kg') as Unit,
    price: p ? fmt(p.price).replace(/,/g, '') : '', priceEx: '', cost: p ? fmt(p.cost).replace(/,/g, '') : '',
    barcodes: (p?.barcodes || (barcode ? [barcode] : [])).join('\n'), sku: p?.sku || '', plu: p?.plu || '', vat: (p?.vat || 'S') as VatCat,
    minStock: p?.minStock !== undefined ? String(p.unit === 'kg' ? p.minStock / 1000 : p.minStock / 1000) : '', fav: !!p?.fav, opening: '',
  });
  const set = (k: keyof typeof f, v: any) => setF({ ...f, [k]: v });
  // selling price with and without VAT stay in step: typing either one fills the other
  const rateOf = (vat: VatCat) => (st.vatRegistered && vat === 'S' ? st.vatRate : 0);
  const rate = rateOf(f.vat);
  const plain = (h: number) => fmt(h).replace(/,/g, '');
  const exOf = (gross: string, bp: number) => { const g = toH(gross); return gross.trim() === '' || !(g >= 0) ? '' : plain(g - vatFromGross(g, bp)); };
  const grossOf = (ex: string, bp: number) => { const e = toH(ex); return ex.trim() === '' || !(e >= 0) ? '' : plain(roundHalfUp((e * (10000 + bp)) / 10000)); };
  useEffect(() => { if (p) setF((x) => ({ ...x, priceEx: exOf(x.price, rateOf(x.vat)) })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const gross = toH(f.price);
  const vatIn = gross >= 0 ? vatFromGross(gross, rate) : NaN;
  // English name follows the Arabic one until the user types their own English name
  const [enAuto, setEnAuto] = useState(!p?.nameEn);
  const autoRef = useRef(enAuto); autoRef.current = enAuto;
  const req = useRef(0); const idle = useRef(0);
  const fillEnglish = (name: string) => {
    const { now, unknown } = englishName(name);
    setF((x) => ({ ...x, name, nameEn: now }));
    const id = ++req.current;
    clearTimeout(idle.current);
    // ask online only once typing pauses, and only for words the glossary does not know
    if (unknown.length) idle.current = window.setTimeout(() => improveEnglish(name).then((better) => {
      if (better && id === req.current && autoRef.current) setF((x) => (x.name === name ? { ...x, nameEn: better } : x));
    }), 900);
  };
  useEffect(() => () => clearTimeout(idle.current), []);
  const onName = (v: string) => { if (enAuto) fillEnglish(v); else set('name', v); };
  useEffect(() => { if (p && !p.nameEn && p.name) fillEnglish(p.name); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (archive?: boolean) => {
    const price = toH(f.price), cost = f.cost ? toH(f.cost) : 0;
    if (!f.name.trim()) return toast('اسم المنتج مطلوب', true);
    if (!(price >= 0)) return toast('السعر غير صحيح', true);
    const min = f.minStock ? Math.round(Number(normDigits(f.minStock)) * 1000) : undefined;
    const prod: Product = {
      id: p?.id || uid(), name: f.name.trim(), nameEn: f.nameEn.trim() || undefined, category: f.category, unit: f.unit, price, cost: isNaN(cost) ? 0 : cost,
      barcodes: Array.from(new Set(f.barcodes.split(/[\n,|]/).map((b) => normDigits(b).trim()).filter(Boolean))),
      sku: f.sku.trim() || undefined, plu: f.plu.trim() || undefined, vat: f.vat, minStock: min, fav: f.fav,
      active: archive === undefined ? p?.active ?? true : !archive, updatedAt: Date.now(),
    };
    const openN = f.opening ? Number(normDigits(f.opening)) : 0;
    if (!p && f.opening && !(openN >= 0)) return toast('الرصيد الافتتاحي غير صحيح', true);
    if (!p && f.unit === 'pc' && !Number.isInteger(openN)) return toast('عدد العبوات يجب أن يكون رقماً صحيحاً', true);
    const opening = !p ? Math.round(openN * 1000) : 0;
    if (p && p.unit !== f.unit && s.stock(p.id) !== 0) {
      const now = fmtQty(s.stock(p.id), p.unit) + (p.unit === 'pc' ? ' عبوة' : '');
      const ok = await confirmDlg(`رصيد هذا المنتج الآن ${now}. بعد تغيير طريقة البيع سيُقرأ الرقم نفسه ${f.unit === 'pc' ? 'كعدد عبوات' : 'بالكيلو'}، فقم بجرد المنتج بعد الحفظ لتصحيح الرصيد.`, 'متابعة');
      if (!ok) return;
    }
    if ((await attempt(() => s.saveProduct(prod, opening), 'تم الحفظ')) !== undefined) close();
  };
  return (
    <Modal wide title={p ? 'تعديل منتج' : 'منتج جديد'} onClose={close} footer={<>
      {p && <button className="btn ghost" onClick={() => save(p.active)}>{p.active ? 'أرشفة' : 'إعادة تفعيل'}</button>}
      <button className="btn primary" onClick={() => save()}>حفظ</button></>}>
      <div className="form-grid">
        <Field label="الاسم بالعربي"><input value={f.name} onChange={(e) => onName(e.target.value)} autoFocus /></Field>
        <div className="field">
          <label className="lbl" htmlFor="name-en">الاسم بالإنجليزي</label>
          <input id="name-en" dir="ltr" value={f.nameEn} onChange={(e) => { set('nameEn', e.target.value); setEnAuto(e.target.value.trim() === ''); }} />
          {enAuto ? <span className="hint">يُكتب تلقائياً من الاسم العربي، ويمكنك تعديله</span>
            : <button className="link hint-link" onClick={() => { setEnAuto(true); fillEnglish(f.name); }}>ترجمة تلقائية من الاسم العربي</button>}
        </div>
        <Field label="الفئة"><select value={f.category} onChange={async (e) => { const v = e.target.value; if (v !== NEW_CAT) return set('category', v); const c = await newCategory(s); if (c) setF((x) => ({ ...x, category: c })); }}>{Array.from(new Set([...st.categories, f.category])).map((c) => <option key={c}>{c}</option>)}<option value={NEW_CAT}>+ فئة جديدة…</option></select></Field>
        <Field group label="طريقة البيع"><div className="choice2">
          <button className={f.unit === 'kg' ? 'on' : ''} aria-pressed={f.unit === 'kg'} onClick={() => set('unit', 'kg')}><Scale className="ic" aria-hidden /><b>بالوزن</b><small>غرام / كيلو</small></button>
          <button className={f.unit === 'pc' ? 'on' : ''} aria-pressed={f.unit === 'pc'} onClick={() => set('unit', 'pc')}><Package className="ic" aria-hidden /><b>بالعبوة</b><small>كيس / علبة</small></button>
        </div></Field>
        <Field label={f.unit === 'kg' ? 'سعر الكيلو شامل الضريبة' : 'سعر العبوة شامل الضريبة'}><input className="num" inputMode="decimal" value={f.price} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, price: v, priceEx: exOf(v, rate) })); }} /></Field>
        <Field label={f.unit === 'kg' ? 'سعر الكيلو قبل الضريبة' : 'سعر العبوة قبل الضريبة'} hint={rate ? (vatIn >= 0 && f.price ? `الضريبة ${rate / 100}%: ${sar(vatIn)}` : `يُحسب من السعر شامل الضريبة (${rate / 100}%)`) : 'لا ضريبة على هذا المنتج'}><input className="num" inputMode="decimal" value={f.priceEx} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, priceEx: v, price: grossOf(v, rate) })); }} /></Field>
        <Field label={f.unit === 'kg' ? 'تكلفة شراء الكيلو (بدون ضريبة)' : 'تكلفة شراء العبوة (بدون ضريبة)'} hint="سعر الشراء من المورد، لحساب الربح. يتحدث تلقائياً عند الاستلام"><input className="num" inputMode="decimal" value={f.cost} onChange={(e) => set('cost', e.target.value)} /></Field>
        <Field label="الباركود (سطر لكل باركود)"><div className="row gap"><textarea dir="ltr" className="num" rows={2} value={f.barcodes} onChange={(e) => set('barcodes', e.target.value)} />
          <button className="icon-btn big" onClick={async () => { const c = await scanBarcode(); if (c) set('barcodes', (f.barcodes ? f.barcodes + '\n' : '') + c); }} aria-label="مسح"><ScanBarcode className="ic" aria-hidden /></button></div></Field>
        <Field label="رقم الميزان PLU" hint="لباركود الميزان الذي يبدأ بـ 2"><input dir="ltr" className="num" value={f.plu} onChange={(e) => set('plu', normDigits(e.target.value))} /></Field>
        <Field label="رمز الصنف SKU"><input dir="ltr" value={f.sku} onChange={(e) => set('sku', e.target.value)} /></Field>
        <Field label="المعاملة الضريبية"><select value={f.vat} onChange={(e) => { const v = e.target.value as VatCat; setF((x) => ({ ...x, vat: v, priceEx: exOf(x.price, rateOf(v)) })); }}>{(Object.keys(VAT_LABEL) as VatCat[]).map((k) => <option key={k} value={k}>{VAT_LABEL[k]}</option>)}</select></Field>
        <Field label={f.unit === 'kg' ? 'حد إعادة الطلب (كغ)' : 'حد إعادة الطلب (عدد العبوات)'}><input className="num" inputMode="decimal" value={f.minStock} onChange={(e) => set('minStock', e.target.value)} /></Field>
        {!p && <Field label={f.unit === 'kg' ? 'الرصيد الافتتاحي (كغ)' : 'الرصيد الافتتاحي (عدد العبوات)'} hint={f.unit === 'kg' ? 'بالكيلو، مثل 2.5' : 'عدد الأكياس أو العلب الموجودة، مثل 40'}><input className="num" inputMode={f.unit === 'kg' ? 'decimal' : 'numeric'} value={f.opening} onChange={(e) => set('opening', e.target.value)} /></Field>}
        <label className="check"><input type="checkbox" checked={f.fav} onChange={(e) => set('fav', e.target.checked)} /> يظهر في المفضلة بشاشة البيع</label>
      </div>
    </Modal>
  );
}

// ---------- stock dialogs ----------
function qtyInput(unit: Unit, v: string) { const n = Number(normDigits(v)); return unit === 'kg' ? Math.round(n * 1000) : Math.round(n * 1000); }

/** owner's phone: changes sent to the shop and whether the tablet has applied them */
function RemoteChanges() {
  const s = useStore();
  const list = (s.repo.remoteCmds?.() || []).slice(0, 8);
  const waiting = list.filter((c) => c.st === 'new').length;
  return (
    <section className="card remote-changes">
      <h2 className="sec">تغييراتك من الجوال</h2>
      <p className="hint">تعديل الأسعار والمنتجات من هنا يصل جهاز المحل خلال ثوانٍ ما دام متصلاً بالإنترنت. الجرد والاستلام والتالف من جهاز المحل.</p>
      {list.length ? <ul className="rc-list">{list.map((c) => (
        <li key={c.id} className={c.st}>
          <span className={'pill ' + (c.st === 'done' ? 'good' : c.st === 'failed' ? 'bad' : 'warn')}>{c.st === 'done' ? 'طُبّق في المحل' : c.st === 'failed' ? 'لم يُطبَّق' : 'بانتظار المحل'}</span>
          <span>{c.label}{c.error && <small className="neg block">{c.error}</small>}</span>
          <small className="muted num">{fmtTime(c.ts)}</small>
        </li>))}</ul> : <p className="muted">لا تغييرات بعد.</p>}
      {waiting > 0 && <p className="hint">إن طال الانتظار فجهاز المحل غير متصل بالإنترنت أو مغلق — يُطبَّق عند اتصاله.</p>}
    </section>
  );
}

export function CountDlg({ p, close }: { p: Product; close: () => void }) {
  const s = useStore();
  const [v, setV] = useState(''); const [r, setR] = useState('');
  const cur = s.stock(p.id);
  const counted = v === '' ? NaN : qtyInput(p.unit, v);
  return (
    <Modal title={`جرد: ${p.name}`} onClose={close} footer={<button className="btn primary block" disabled={isNaN(counted)} onClick={async () => { s.recordScan(p.barcodes[0] || p.id, 'count', p.id); if ((await attempt(() => s.countStock(p.id, counted, r), 'تم اعتماد الجرد')) !== undefined) close(); }}>اعتماد الجرد</button>}>
      <p>رصيد النظام الآن: <b className="num">{fmtQty(cur, p.unit)}</b></p>
      <Field label={p.unit === 'kg' ? 'الكمية الفعلية (كغ)' : `الكمية الفعلية (عدد ال${pcWord(p) === 'حبة' ? 'حبات' : 'عبوات'})`}><input className="big-input num" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} autoFocus /></Field>
      {!isNaN(counted) && <p>الفرق: <b className={'num ' + (counted - cur < 0 ? 'neg' : 'pos')}>{fmtQty(counted - cur, p.unit)}</b> بقيمة {sar(roundHalfUp(((counted - cur) * p.cost) / 1000))}</p>}
      <Field label="ملاحظة"><input value={r} onChange={(e) => setR(e.target.value)} placeholder="جرد نهاية الشهر" /></Field>
      <p className="hint">يُحتسب الفرق مقابل الرصيد لحظة الاعتماد، فالمبيعات أثناء العدّ لا تُفسد النتيجة إذا اعتمدت فور الانتهاء.</p>
    </Modal>
  );
}
export function WasteDlg({ p, close }: { p: Product; close: () => void }) {
  const s = useStore();
  const [v, setV] = useState(''); const [r, setR] = useState('');
  return (
    <Modal title={`تالف: ${p.name}`} onClose={close} footer={<button className="btn danger block" onClick={async () => { if ((await attempt(() => s.waste(p.id, qtyInput(p.unit, v), r), 'تم التسجيل')) !== undefined) close(); }}>تسجيل التالف</button>}>
      <Field label={p.unit === 'kg' ? 'الكمية (كغ)' : `الكمية (عدد ال${pcWord(p) === 'حبة' ? 'حبات' : 'عبوات'})`}><input className="num" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} autoFocus /></Field>
      <Field label="السبب"><input value={r} onChange={(e) => setR(e.target.value)} placeholder="رطوبة / انتهاء صلاحية / عينة تذوق" /></Field>
    </Modal>
  );
}
export function HistoryDlg({ p, close }: { p: Product; close: () => void }) {
  const s = useStore();
  const rows: { ts: number; type: string; qty: number; ref: string; by: string }[] = [];
  for (const m of s.data.movements) if (m.pid === p.id) rows.push({ ts: m.ts, type: MOVE_LABEL[m.type] || m.type, qty: m.qty, ref: m.reason || m.ref || '', by: m.userName });
  for (const x of s.data.sales) x.lines.forEach((l) => { if (l.pid === p.id) rows.push({ ts: x.ts, type: 'بيع', qty: -l.qty, ref: x.no, by: x.userName }); });
  for (const x of s.data.refunds) x.lines.forEach((l) => { if (l.pid === p.id && l.restock) rows.push({ ts: x.ts, type: 'مرتجع', qty: l.qty, ref: x.no, by: x.userName }); });
  rows.sort((a, b) => b.ts - a.ts);
  return (
    <Modal wide title={`حركة: ${p.name}`} onClose={close}>
      <p>الرصيد الحالي <b className="num">{fmtQty(s.stock(p.id), p.unit)}</b></p>
      <div className="table-wrap"><table className="tbl"><thead><tr><th>التاريخ</th><th>النوع</th><th>الكمية</th><th>المرجع</th><th>بواسطة</th></tr></thead>
        <tbody>{rows.slice(0, 200).map((r, i) => <tr key={i}><td className="num">{fmtTime(r.ts)}</td><td>{r.type}</td><td className={'num ' + (r.qty < 0 ? 'neg' : 'pos')}>{fmtQty(r.qty, p.unit)}</td><td>{r.ref}</td><td>{r.by}</td></tr>)}</tbody></table></div>
    </Modal>
  );
}

/** Goods (or raw materials) received from a supplier. `pool` = the items that can be picked; the first is preselected. */
export function PurchaseDlg({ close, pool, title = 'استلام بضاعة من مورد', first }: { close: () => void; pool?: Product[]; title?: string; first?: string }) {
  const s = useStore();
  const prods = (pool || s.activeProducts).slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const [sup, setSup] = useState(''); const [ref, setRef] = useState('');
  const [lines, setLines] = useState<{ pid: string; qty: string; cost: string }[]>([{ pid: first || prods[0]?.id || '', qty: '', cost: '' }]);
  const [vat, setVat] = useState(''); const [paid, setPaid] = useState<Purchase['paidBy']>('bank');
  const [extra, setExtra] = useState('');
  const parsed = lines.map((l) => { const p = s.product(l.pid); return { pid: l.pid, qty: p ? qtyInput(p.unit, l.qty || '0') : 0, unitCost: toH(l.cost || '0') }; });
  const ex = extra ? toH(extra) : 0;
  const values = parsed.map((l) => (isNaN(l.unitCost) ? 0 : lineAmount(l.unitCost, l.qty)));
  const total = values.reduce((a, v) => a + v, 0) + (ex > 0 ? ex : 0);
  // unit cost once the extra costs are spread over the items, as the store will record it
  const shares = ex > 0 ? allocate(ex, values.some((v) => v > 0) ? values : parsed.map((l) => l.qty)) : [];
  return (
    <Modal wide title={title} onClose={close} footer={<button className="btn primary block" onClick={async () => {
      if (!sup.trim()) return toast('اسم المورد مطلوب', true);
      if (extra && !(ex >= 0)) return toast('التكاليف الإضافية غير صحيحة', true);
      if ((await attempt(() => s.receivePurchase({ supplier: sup.trim(), invoiceRef: ref, lines: parsed, vatInput: vat ? toH(vat) : 0, paidBy: paid, extra: ex > 0 ? ex : 0 }), 'تم الاستلام وتحديث التكلفة')) !== undefined) close();
    }}>استلام ({sar(total)})</button>}>
      <div className="form-grid">
        <Field label="المورد"><input value={sup} onChange={(e) => setSup(e.target.value)} list="sup-list" autoFocus /><datalist id="sup-list">{Array.from(new Set(s.data.purchases.map((p) => p.supplier))).map((x) => <option key={x} value={x} />)}</datalist></Field>
        <Field label="رقم فاتورة المورد"><input dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
      </div>
      {lines.map((l, i) => {
        const p = s.product(l.pid);
        return (
          <div key={i} className="pur-line">
            <select value={l.pid} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, pid: e.target.value } : x)))}>{prods.map((p2) => <option key={p2.id} value={p2.id}>{p2.name}</option>)}</select>
            <input className="num" inputMode="decimal" placeholder={p?.unit === 'kg' ? 'كغ' : 'عدد'} aria-label="الكمية" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
            <input className="num" inputMode="decimal" placeholder={p?.unit === 'kg' ? 'تكلفة الكيلو' : p ? 'تكلفة ال' + pcWord(p) : 'التكلفة'} aria-label="تكلفة الوحدة" value={l.cost} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, cost: e.target.value } : x)))} />
            <button className="icon-btn" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="حذف"><X className="ic" aria-hidden /></button>
          </div>
        );
      })}
      <button className="link" onClick={() => setLines([...lines, { pid: prods[0]?.id || '', qty: '', cost: '' }])}>+ صنف آخر</button>
      <div className="form-grid">
        <Field label="تكاليف إضافية على الفاتورة (بدون ضريبة)" hint="شحن، تصميم، قوالب طباعة… توزَّع على الأصناف حسب قيمتها وتدخل في تكلفتها"><input className="num" inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="0.00" /></Field>
      </div>
      {ex > 0 && <p className="hint">التكلفة بعد التوزيع: {parsed.map((l, i) => { const p = s.product(l.pid); return p && l.qty > 0 ? `${p.name} ${fmt(roundHalfUp(((values[i] + shares[i]) * 1000) / l.qty))} ر.س/${p.unit === 'kg' ? 'كغ' : pcWord(p)}` : ''; }).filter(Boolean).join(' · ')}</p>}
      <div className="form-grid">
        <Field label="ضريبة المدخلات في فاتورة المورد"><input className="num" inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} placeholder="0.00" /></Field>
        <Field label="طريقة السداد"><select value={paid} onChange={(e) => setPaid(e.target.value as any)}><option value="bank">تحويل بنكي</option><option value="cash">نقداً (من خارج الدرج)</option><option value="credit">آجل على المورد</option></select></Field>
      </div>
    </Modal>
  );
}

// ---------- import / export ----------
const HEAD: Record<string, string[]> = {
  name: ['name', 'الاسم', 'اسم المنتج'], nameEn: ['name_en', 'الاسم بالانجليزي', 'الاسم بالإنجليزي'], category: ['category', 'الفئة', 'التصنيف'],
  unit: ['unit', 'الوحدة'], price: ['price', 'السعر', 'سعر البيع'], cost: ['cost', 'التكلفة'], barcode: ['barcode', 'الباركود'],
  sku: ['sku', 'رمز الصنف'], plu: ['plu', 'رقم الميزان'], vat: ['vat', 'الضريبة'], min: ['min_stock', 'حد الطلب'], opening: ['opening_stock', 'الكمية الافتتاحية', 'الرصيد'],
};
const TEMPLATE_HEAD = ['الاسم', 'الاسم بالإنجليزي', 'الفئة', 'الوحدة', 'السعر', 'التكلفة', 'الباركود', 'رمز الصنف', 'رقم الميزان', 'الضريبة', 'حد الطلب', 'الكمية الافتتاحية'];

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

interface Parsed { row: number; product?: Product; opening: number; errors: string[]; update: boolean }

function analyse(s: PosStore, grid: string[][]): Parsed[] {
  const head = grid[0].map((h) => normAr(h));
  const col = (k: string) => head.findIndex((h) => HEAD[k].some((x) => normAr(x) === h));
  const idx = Object.fromEntries(Object.keys(HEAD).map((k) => [k, col(k)]));
  const seen = new Map<string, number>();
  return grid.slice(1).map((r, i) => {
    const g = (k: string) => (idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '');
    const errors: string[] = [];
    const name = g('name'); if (!name) errors.push('الاسم مفقود');
    const unitRaw = normAr(g('unit'));
    const unit: Unit = /^(kg|كيلو|كغ|كجم|وزن)/.test(unitRaw) ? 'kg' : 'pc';
    const price = toH(g('price')); if (!(price >= 0)) errors.push('السعر غير صحيح');
    const cost = g('cost') ? toH(g('cost')) : 0; if (isNaN(cost)) errors.push('التكلفة غير صحيحة');
    const barcodes = g('barcode').split(/[|\s]+/).map((b) => normDigits(b)).filter(Boolean);
    for (const b of barcodes) { if (seen.has(b)) errors.push(`باركود مكرر في الملف (سطر ${seen.get(b)})`); seen.set(b, i + 2); }
    const vr = normAr(g('vat'));
    const vat: VatCat = /^(z|0|صفر)/.test(vr) ? 'Z' : /^(e|معفي)/.test(vr) ? 'E' : /^(o|خارج)/.test(vr) ? 'O' : 'S';
    const existing = s.data.products.find((p) => (barcodes.length && p.barcodes.some((b) => barcodes.includes(b))) || (g('sku') && p.sku === g('sku')) || normAr(p.name) === normAr(name));
    if (existing && barcodes.some((b) => s.data.products.some((p) => p.id !== existing.id && p.barcodes.includes(b)))) errors.push('الباركود مسجل لمنتج آخر');
    const min = g('min') ? Math.round(Number(normDigits(g('min'))) * 1000) : undefined;
    const opening = !existing && g('opening') ? Math.round(Number(normDigits(g('opening'))) * 1000) : 0;
    const product: Product = {
      id: existing?.id || uid(), name, nameEn: g('nameEn') || existing?.nameEn, category: g('category') || existing?.category || 'أخرى', unit, price, cost: isNaN(cost) ? 0 : cost,
      barcodes: barcodes.length ? barcodes : existing?.barcodes || [], sku: g('sku') || existing?.sku, plu: g('plu') || existing?.plu, vat, minStock: min ?? existing?.minStock,
      fav: existing?.fav, active: true, updatedAt: Date.now(),
    };
    return { row: i + 2, product: errors.length ? undefined : product, opening, errors, update: !!existing };
  });
}

function ImportDlg({ close }: { close: () => void }) {
  const s = useStore();
  const [rows, setRows] = useState<Parsed[] | null>(null);
  const read = async (f?: File) => {
    if (!f) return;
    let grid: string[][];
    if (/\.csv$|\.txt$/i.test(f.name)) grid = parseCsv(await f.text());
    else {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      grid = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' }).map((r) => r.map((x) => String(x)));
    }
    if (grid.length < 2) return toast('الملف فارغ', true);
    setRows(analyse(s, grid));
  };
  const good = rows?.filter((r) => r.product) || [];
  const bad = rows?.filter((r) => !r.product) || [];
  const cats = Array.from(new Set(good.map((r) => r.product!.category)));
  return (
    <Modal wide title="استيراد المنتجات" onClose={close} footer={rows ? <button className="btn primary block" disabled={!good.length} onClick={async () => {
      const st = s.settings; const newCats = cats.filter((c) => !st.categories.includes(c));
      if (newCats.length && s.user?.role === 'owner') await s.saveSettings({ categories: [...st.categories, ...newCats] });
      if ((await attempt(() => s.importProducts(good.map((r) => ({ product: r.product!, opening: r.opening }))), `تم استيراد ${good.length} منتج`)) !== undefined) close();
    }}>استيراد {good.length} صف{bad.length ? ` (تجاهل ${bad.length} خطأ)` : ''}</button> : undefined}>
      {!rows ? <>
        <p>ارفع ملف Excel أو CSV بالأعمدة التالية (الترتيب غير مهم):</p>
        <p className="muted small">{TEMPLATE_HEAD.join(' · ')}</p>
        <p className="hint">الوحدة: «كيلو» للبيع بالوزن، أو «عبوة» (أو كيس / علبة / حبة) للبيع بالعدد. الضريبة: 15 أو صفر أو معفى. اجعل عمود الباركود «نص» حتى تبقى الأصفار في البداية. افصل الباركودات المتعددة بـ |</p>
        <div className="row gap wrap">
          <label className="btn primary">اختر الملف<input type="file" accept=".xlsx,.xls,.csv,.txt" hidden onChange={(e) => read(e.target.files?.[0])} /></label>
          <button className="btn ghost" onClick={() => downloadTemplate()}>تنزيل القالب</button>
        </div>
      </> : <>
        <p><b>{good.filter((r) => !r.update).length}</b> جديد · <b>{good.filter((r) => r.update).length}</b> تحديث · <b className="neg">{bad.length}</b> أخطاء</p>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>سطر</th><th>المنتج</th><th>السعر</th><th>الباركود</th><th>الحالة</th></tr></thead><tbody>
          {rows.slice(0, 300).map((r) => <tr key={r.row} className={r.errors.length ? 'row-bad' : ''}><td className="num">{r.row}</td><td>{r.product?.name || '—'}</td><td className="num">{r.product ? fmt(r.product.price) : ''}</td><td className="num" dir="ltr">{r.product?.barcodes.join(' | ')}</td><td>{r.errors.length ? r.errors.join('، ') : r.update ? 'تحديث' : 'جديد'}</td></tr>)}
        </tbody></table></div>
      </>}
    </Modal>
  );
}

async function downloadTemplate() {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet([TEMPLATE_HEAD,
    ['لوز محمص', 'Roasted almonds', 'مكسرات', 'كيلو', '85', '52', '', '', '00101', '15', '2', '10'],
    ['هيل حب 250غ', 'Cardamom 250g', 'بهارات', 'عبوة', '39.5', '24', '06281234567890', 'CAR-250', '', '15', '5', '24']]);
  for (let r = 1; r <= 2; r++) { const a = XLSX.utils.encode_cell({ r, c: 6 }); if (ws[a]) { ws[a].t = 's'; ws[a].z = '@'; } const b = XLSX.utils.encode_cell({ r, c: 8 }); if (ws[b]) { ws[b].t = 's'; ws[b].z = '@'; } }
  ws['!cols'] = TEMPLATE_HEAD.map(() => ({ wch: 16 }));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'المنتجات');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  await attempt(() => saveFile('products-template.xlsx', new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })), 'تم تنزيل القالب');
}

export async function exportProducts(s: PosStore) {
  const rows = [TEMPLATE_HEAD.concat(['الرصيد الحالي', 'المعرف'])];
  for (const p of s.data.products.filter((x) => !x.kind)) rows.push([p.name, p.nameEn || '', p.category, p.unit === 'kg' ? 'كيلو' : 'عبوة', fmt(p.price).replace(/,/g, ''), fmt(p.cost).replace(/,/g, ''),
    p.barcodes.join('|'), p.sku || '', p.plu || '', p.vat === 'S' ? '15' : p.vat === 'Z' ? 'صفر' : p.vat === 'E' ? 'معفى' : 'خارج', p.minStock !== undefined ? String(p.minStock / 1000) : '', '', String(s.stock(p.id) / 1000), p.id]);
  await attempt(() => saveFile('products.csv', csv(rows), 'text/csv;charset=utf-8'), 'تم التصدير');
}
