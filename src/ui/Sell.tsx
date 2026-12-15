import React, { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, CreditCard, GripVertical, Lightbulb, History, LayoutGrid, Minus, Pause, Plus, ScanBarcode, Search, ShoppingCart, Star, Trash2, X } from 'lucide-react';
import { fmt, fmtQty, lineAmount, roundHalfUp, sar, toH } from '../core/money';
import { byPos, newCart, roleAtLeast } from '../core/store';
import { suggestFor, type Suggestion } from '../core/recommend';
import type { Cart, CartLine } from '../core/store';
import type { AgeBand, PayMethod, Payment, Product, Sale, Seg } from '../core/types';
import { normAr, normDigits, uid } from '../core/util';
import { AGE_LABEL, METHOD_LABEL } from '../core/reports';
import { Field, Modal, NumDisplay, NumPad, StoreCtx, approve, attempt, confirmDlg, openDialog, toast, useAutoFocus, useDebounced, useStore } from './kit';
import { ReceiptActions, SaleReceipt, printNode } from './Receipt';
import { getPref, printerConnected, usbPrintingSupported } from '../devices/usbPrinter';
import { scanBarcode } from './Scanner';
import { scanFeedback } from './feedback';
import { openAttendance } from './Attendance';
import { editProduct } from './Inventory';
import { OpenShift } from './Shift';

const HELD_KEY = 'souqpos.held';
const loadHeld = (): Cart[] => { try { return JSON.parse(localStorage.getItem(HELD_KEY) || '[]'); } catch { return []; } };
const saveHeld = (h: Cart[]) => { try { localStorage.setItem(HELD_KEY, JSON.stringify(h)); } catch { /* memory only */ } };

export function Sell() {
  const s = useStore();
  const shift = s.currentShift();
  const [cart, setCart] = useState<Cart>(newCart);
  const [held, setHeld] = useState<Cart[]>(loadHeld);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>('★');
  const [sheet, setSheet] = useState(false);
  const dq = useDebounced(q, 120);
  const [flash, setFlash] = useState<{ key: string; n: number }>({ key: '', n: 0 });
  const prevLines = useRef(cart.lines);
  useEffect(() => {
    const prev = new Map(prevLines.current.map((l) => [l.key, l.qty]));
    const changed = cart.lines.find((l) => !prev.has(l.key) || prev.get(l.key)! < l.qty);
    prevLines.current = cart.lines;
    if (changed) {
      setFlash((f) => ({ key: changed.key, n: f.n + 1 }));
      requestAnimationFrame(() => document.querySelector(`[data-k="${changed.key}"]`)?.scrollIntoView({ block: 'nearest' }));
    }
  }, [cart.lines]);
  const search = useRef<HTMLInputElement>(null);
  const cartRef = useRef(cart); cartRef.current = cart;
  const paying = useRef(false); // a double tap on «الدفع» must not open two payment windows
  const suggested = useRef(new Set<string>()); // suggestions are offered once per invoice
  const payNowRef = useRef<() => Promise<void>>(async () => {});
  const st = s.settings;

  const priced = useMemo(() => { try { return s.priceCart(cart); } catch { return null; } }, [cart, s, s.getVersion()]);
  const v = s.getVersion();
  const products = useMemo(() => [...s.saleProducts].sort(byPos), [s, v]);
  const [arranging, setArranging] = useState(false);
  const canArrange = !!s.user && roleAtLeast(s.user.role, 'supervisor');
  const hasFav = products.some((p) => p.fav);
  const shown = useMemo(() => {
    const n = normAr(dq);
    let list = products;
    if (n) list = list.filter((p) => normAr(p.name).includes(n) || (p.nameEn || '').toLowerCase().includes(n) || p.barcodes.some((b) => b.includes(n)) || p.sku === n || p.plu === n);
    else if (cat === '★') list = hasFav ? list.filter((p) => p.fav) : list;
    else if (cat !== '*') list = list.filter((p) => p.category === cat);
    return list.slice(0, 120);
  }, [products, dq, cat, hasFav]);

  const addLine = useCallback((p: Product, qty: number, amount?: number, sug?: boolean) => {
    setCart((c) => {
      const i = amount !== undefined ? -1 : c.lines.findIndex((l) => l.pid === p.id && l.price === undefined && !l.disc && p.unit === 'pc');
      if (i >= 0) { const lines = [...c.lines]; lines[i] = { ...lines[i], qty: lines[i].qty + qty }; return { ...c, lines }; }
      return { ...c, lines: [...c.lines, { key: uid(), pid: p.id, qty, disc: 0, amount, ...(sug ? { sug } : {}) }] };
    });
    navigator.vibrate?.(15);
  }, []);

  const tapProduct = useCallback(async (p: Product) => {
    if (p.unit === 'kg') { const w = await askWeight(p); if (w) addLine(p, w.qty, w.amount); }
    else addLine(p, 1000);
  }, [addLine]);

  const handleCode = useCallback(async (raw: string) => {
    const code = normDigits(raw).trim();
    if (!code) return false;
    const staff = s.userByBadge(code);
    if (staff) { openAttendance(s, staff, 'badge'); return true; } // an employee badge, not a product
    const hit = s.resolveCode(code);
    s.recordScan(code, 'sale', hit?.product.id, cartRef.current.id);
    scanFeedback(!!hit);
    if (!hit) {
      toast(`باركود غير معروف: ${code}`, true);
      if (s.user && roleAtLeast(s.user.role, 'supervisor')) {
        if (await confirmDlg(`الباركود ${code} غير مسجل. إضافة منتج جديد بهذا الباركود؟`, 'إضافة منتج')) editProduct(s, undefined, code);
      }
      return true;
    }
    if (hit.qty) addLine(hit.product, hit.qty, hit.amount);
    else if (hit.product.unit === 'kg') { const w = await askWeight(hit.product); if (w) addLine(hit.product, w.qty, w.amount); }
    else addLine(hit.product, 1000);
    return true;
  }, [s, addLine]);

  // keyboard-wedge scanners typing while focus is outside the search box
  useEffect(() => {
    let buf = ''; let last = 0;
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || document.querySelector('.overlay'))) return;
      const now = e.timeStamp || performance.now(); // when the key arrived, not when we got to it (busy moments must not split a scan)
      if (now - last > 60) buf = '';
      last = now;
      if (e.key === 'Enter' || e.key === 'Tab') { if (buf.length >= 4) { e.preventDefault(); handleCode(buf); } buf = ''; return; }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [handleCode]);

  const onSearchKey = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' && e.key !== 'Tab') return; // scanners end a code with Enter or Tab
    const v = q.trim(); if (!v) return;
    e.preventDefault();
    if (s.resolveCode(normDigits(v)) || /^\d{6,14}$/.test(normDigits(v))) { await handleCode(v); setQ(''); return; }
    if (shown.length === 1) { await tapProduct(shown[0]); setQ(''); }
  };

  if (!shift) return <OpenShift />;

  const count = cart.lines.length;
  const total = priced?.t.total || 0;
  const setLines = (lines: CartLine[]) => setCart((c) => ({ ...c, lines }));
  // items taken off before payment are logged for the owner (nothing is blocked)
  const removed = (l: CartLine, left = 0) => { if (l.qty > left) s.logCartChange(left ? 'reduce' : 'remove', [{ pid: l.pid, qty: l.qty - left }], cart.id); };
  const hold = () => {
    if (!count) return;
    const h = [...held, cart]; setHeld(h); saveHeld(h); setCart(newCart()); toast('تم تعليق الفاتورة');
  };
  const recall = async () => {
    const pick = await openDialog<Cart | null>((close) => (
      <Modal title="الفواتير المعلّقة" onClose={() => close(null)}>
        {held.length ? held.map((h) => {
          let t = 0; try { t = s.priceCart(h).t.total; } catch { /* product removed */ }
          return <button key={h.id} className="list-btn" onClick={() => close(h)}><span>{h.lines.length} أصناف</span><b className="num">{sar(t)}</b></button>;
        }) : <p className="muted">لا توجد فواتير معلّقة</p>}
      </Modal>
    ));
    if (!pick) return;
    const rest = held.filter((h) => h.id !== pick.id);
    if (count) rest.push(cart);
    setHeld(rest); saveHeld(rest); setCart(pick);
  };
  const clear = async () => {
    if (count && await confirmDlg('إلغاء الفاتورة الحالية؟ لن يتأثر المخزون.', 'إلغاء الفاتورة', true)) {
      s.logCartChange('clear', cart.lines.map((l) => ({ pid: l.pid, qty: l.qty })), cart.id);
      setCart(newCart());
    }
  };

  const pay = async () => {
    if (!priced || !count || paying.current) return;
    paying.current = true;
    try {
      // before payment, once per invoice: products this customer may also want
      if (!st.suggestOff && !suggested.current.has(cart.id)) {
        suggested.current.add(cart.id);
        const stocked = new Set(s.data.movements.map((m) => m.pid)); // items never stocked are not treated as sold out
        const list = suggestFor(s.data, cart.lines.map((l) => l.pid), (id) => (stocked.has(id) ? s.stock(id) : Infinity), Date.now());
        if (list.length) {
          const go = await openDialog<boolean>((close) => <SuggestDlg items={list} onAdd={addSuggested} onScan={handleCode} close={close} />);
          if (!go) return; // closed with X: back to the invoice
          await new Promise((r) => setTimeout(r, 0)); // let the invoice update with what was added
        }
      }
      await payNowRef.current();
    } finally { paying.current = false; }
  };
  const addSuggested = async (p: Product) => {
    if (p.unit === 'kg') { const w = await askWeight(p); if (!w) return false; addLine(p, w.qty, w.amount, true); return true; }
    addLine(p, 1000, undefined, true); return true;
  };
  const payNow = async () => {
    if (!priced) return;
    const d = s.discountPct(cart);
    let approver = undefined;
    if ((d.pct > st.maxCashierDiscPct + 1e-9 || d.priceOverride) && !roleAtLeast(s.user!.role, 'supervisor')) {
      const u = await approve(s, 'supervisor', `خصم ${d.pct.toFixed(1)}% يتجاوز الحد المسموح (${st.maxCashierDiscPct}%)`);
      if (!u) return; approver = u;
    }
    // one tap on who the customer is (for sales analysis) before the payment window; closing it with X cancels the payment
    const profile = await openDialog<{ seg?: Seg; age?: AgeBand } | null>((close) => <CustomerDlg close={close} />);
    if (!profile) return;
    const sale = await openDialog<Sale | null>((close) => <PayDlg total={priced.t.total} close={close} onPay={(pays, tendered) => s.completeSale(cart, pays, tendered, approver, profile)} />);
    if (!sale) return;
    setCart(newCart()); setSheet(false);
    if (getPref('auto')) {
      // start printing just after the receipt window has appeared, so the cashier sees the change amount at once
      if (printerConnected()) setTimeout(() => printNode(<SaleReceipt sale={sale} st={st} />, st.receiptWidth).catch((e) => toast(e?.message || 'تعذّرت الطباعة', true)), 80);
      else if (usbPrintingSupported()) toast('الطابعة غير متصلة — لم تُطبع الفاتورة. اضغط «طباعة» لإعادة الربط', true);
    }
    // scanning the next customer's first item closes the receipt and starts the new sale
    const next = await openDialog<string | undefined>((close) => <DoneDlg sale={sale} close={close} />);
    if (next) handleCode(next);
  };
  payNowRef.current = payNow;

  const cats = ['★', '*', ...st.categories];
  return (
    <div className="sell">
      <section className="catalog">
        <div className="searchbar">
          <div className="search-wrap">
            <Search className="ic" aria-hidden />
            <input ref={search} className="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey}
              placeholder="ابحث بالاسم أو امسح الباركود" inputMode="search" autoComplete="off" aria-label="بحث أو باركود" />
          </div>
          <button className="icon-btn big" onClick={async () => { const c = await scanBarcode(); if (c) handleCode(c); }} aria-label="مسح بالكاميرا"><ScanBarcode className="ic" aria-hidden /></button>
        </div>
        <div className={'chips scroll' + (arranging ? ' locked' : '')} role="tablist">
          {cats.map((c) => <button key={c} role="tab" disabled={arranging} aria-selected={cat === c && !dq} className={'chip' + (cat === c && !dq ? ' on' : '')} onClick={() => { setCat(c); setQ(''); }}>{c === '★' ? (hasFav ? 'المفضلة' : 'الكل') : c === '*' ? 'كل الأصناف' : c}</button>)}
          {canArrange && !arranging && shown.length > 1 && <button className="chip arrange" onClick={() => { setQ(''); setArranging(true); }}><LayoutGrid className="ic" aria-hidden />ترتيب الأصناف</button>}
        </div>
        {arranging
          ? <ArrangeGrid key={cat} items={shown} onCancel={() => setArranging(false)} onSave={async (ids, favs) => { if ((await attempt(() => s.arrangeProducts(ids, favs), 'تم حفظ الترتيب')) !== undefined) setArranging(false); }} />
          : <ProductGrid shown={shown} any={products.length > 0} v={v} onTap={tapProduct} />}
      </section>

      <button className="cart-bar" onClick={() => setSheet(true)} disabled={!count}>
        <span>{count ? `${count} صنف` : 'السلة فارغة'}</span><b className="num">{sar(total)}</b><span>{count ? 'عرض السلة والدفع' : ''}</span>
      </button>

      <aside className={'cart' + (sheet ? ' open' : '')} aria-label="السلة">
        <header className="cart-h">
          <h2>الفاتورة {count > 0 && <span className="count-pill num">{count}</span>}</h2>
          <div className="row gap">
            <button className="btn sm ghost" onClick={recall}><History className="ic" aria-hidden />المعلّقة{held.length ? ` (${held.length})` : ''}</button>
            <button className="btn sm ghost" onClick={hold} disabled={!count}><Pause className="ic" aria-hidden />تعليق</button>
            <button className="btn sm ghost danger-t" onClick={clear} disabled={!count}><Trash2 className="ic" aria-hidden />إلغاء</button>
            <button className="icon-btn only-phone" onClick={() => setSheet(false)} aria-label="إغلاق السلة"><X className="ic" aria-hidden /></button>
          </div>
        </header>
        <ul className="lines">
          {cart.lines.map((l, i) => {
            const p = s.product(l.pid); if (!p) return null;
            const res = priced?.t.lines[i];
            return (
              <li key={l.key} data-k={l.key} className={flash.key === l.key ? (flash.n % 2 ? 'flash-a' : 'flash-b') : undefined}>
                <button className="line" onClick={async () => { const nl = await editLine(p, l); if (nl === null) { removed(l); setLines(cart.lines.filter((x) => x.key !== l.key)); } else if (nl) { removed(l, nl.qty); setLines(cart.lines.map((x) => (x.key === l.key ? nl : x))); } }}>
                  <span className="l-name">{p.name}</span>
                  <span className="l-qty num">{fmtQty(l.qty, p.unit)} × {fmt(l.price ?? p.price)}</span>
                  <b className="l-total num">{fmt(res?.gross ?? 0)}</b>
                  {!!l.disc && <span className="l-disc">خصم {fmt(l.disc)}</span>}
                </button>
                {p.unit === 'pc' && <div className="stepper">
                  <button onClick={() => setLines(cart.lines.map((x) => (x.key === l.key ? { ...x, qty: x.qty + 1000 } : x)))} aria-label="زيادة"><Plus className="ic" aria-hidden /></button>
                  <button onClick={() => { removed(l, l.qty <= 1000 ? 0 : l.qty - 1000); setLines(l.qty <= 1000 ? cart.lines.filter((x) => x.key !== l.key) : cart.lines.map((x) => (x.key === l.key ? { ...x, qty: x.qty - 1000 } : x))); }} aria-label="إنقاص"><Minus className="ic" aria-hidden /></button>
                </div>}
              </li>
            );
          })}
          {!count && <li className="cart-empty"><ShoppingCart aria-hidden /><b>السلة فارغة</b><span>امسح باركوداً أو اختر صنفاً من القائمة</span></li>}
        </ul>
        <div className="totals">
          {priced && priced.t.lines.reduce((a, x) => a + x.listGross, 0) !== priced.t.total && <div className="t-row"><span>قبل الخصم</span><span className="num">{fmt(priced.t.lines.reduce((a, x) => a + x.listGross, 0))}</span></div>}
          <div className="t-row">
            <button className="link" disabled={!count} onClick={async () => { const d = await askAmount('خصم على الفاتورة', cart.orderDisc, priced?.t.subtotal); if (d !== null) setCart({ ...cart, orderDisc: d }); }}>
              خصم الفاتورة</button><span className="num">{cart.orderDisc ? '-' + fmt(priced?.t.orderDisc || 0) : '—'}</span>
          </div>
          {st.vatRegistered && <div className="t-row"><span>الضريبة {st.vatRate / 100}% (ضمن السعر)</span><span className="num">{fmt(priced?.t.vat || 0)}</span></div>}
          <div className="t-row grand"><span>الإجمالي</span><b className="num">{sar(total)}</b></div>
          <button className="btn pay xl block" onClick={pay} disabled={!count}>الدفع{count ? <span className="num">· {sar(total)}</span> : null}</button>
        </div>
      </aside>
    </div>
  );
}

/** Product tiles. Redrawn only when the list or stock changes, not on every keystroke or scan. */
const ProductGrid = memo(function ProductGrid({ shown, any, onTap }: { shown: Product[]; any: boolean; v: number; onTap: (p: Product) => void }) {
  const s = useContext(StoreCtx);
  return (
    <div className="grid">
      {shown.map((p) => {
        const stock = s.stock(p.id); const low = p.minStock !== undefined && stock <= p.minStock;
        return (
          <button key={p.id} className={'tile' + (p.unit === 'kg' ? ' kg' : '')} onClick={() => onTap(p)}>
            <span className="t-name">{p.name}</span>
            <span className="t-price num">{fmt(p.price)}<small>{p.unit === 'kg' ? ' / كغ' : ''}</small></span>
            <span className="t-meta">
              <span className={'t-stock' + (stock <= 0 ? ' out' : low ? ' low' : '')}>{stock <= 0 ? 'نفد · ' : ''}{fmtQty(stock, p.unit)}</span>
            </span>
          </button>
        );
      })}
      {!shown.length && <div className="empty">{any ? 'لا توجد نتائج' : 'لا توجد منتجات بعد — أضفها من شاشة المخزون أو استوردها من Excel.'}</div>}
    </div>
  );
});

/**
 * Arrange mode. Two products swap places, nothing else moves:
 * drag one by its handle onto another, or tap one and then tap the other.
 * Star pins a product to «المفضلة». Arrow keys on the handle swap with the neighbour.
 */
function ArrangeGrid({ items, onSave, onCancel }: { items: Product[]; onSave: (ids: string[], favs: Record<string, boolean>) => void; onCancel: () => void }) {
  const [order, setOrder] = useState(items);
  const [favs, setFavs] = useState<Record<string, boolean>>({});
  const [pick, setPick] = useState<string | null>(null); // tapped first, waiting for the second tap
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const lastY = useRef(0);
  const isFav = (p: Product) => favs[p.id] ?? !!p.fav;
  const swap = (a: string, b: string) => setOrder((o) => {
    const i = o.findIndex((p) => p.id === a), j = o.findIndex((p) => p.id === b);
    if (i < 0 || j < 0 || i === j) return o;
    const n = [...o]; [n[i], n[j]] = [n[j], n[i]]; return n;
  });
  const tapTile = (id: string) => {
    if (!pick) return setPick(id);
    if (pick !== id) swap(pick, id);
    setPick(null);
  };
  const tileAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-pid]')?.getAttribute('data-pid') || null;
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const moved = drag.moved || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8;
    if (moved !== drag.moved) setDrag({ ...drag, moved });
    if (!moved) return;
    // scroll only when the finger is moving towards the top or bottom edge, not merely starting near it
    const g = grid.current; const dy = e.clientY - lastY.current; lastY.current = e.clientY;
    if (g) { const r = g.getBoundingClientRect(); if (dy < 0 && e.clientY < r.top + 36) g.scrollTop -= 16; else if (dy > 0 && e.clientY > r.bottom - 36) g.scrollTop += 16; }
    const t = tileAt(e.clientX, e.clientY);
    setOver(t && t !== drag.id ? t : null);
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag) {
      // the tile under the finger when it is lifted (not the last one highlighted: that may lag behind)
      const moved = drag.moved || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8;
      const target = moved ? tileAt(e.clientX, e.clientY) : null;
      if (moved) { if (target && target !== drag.id) swap(drag.id, target); setPick(null); }
      else tapTile(drag.id); // a tap on the handle counts as a tap on the tile
    }
    setDrag(null); setOver(null);
  };
  const changed = order.some((p, i) => p.id !== items[i]?.id) || Object.keys(favs).length > 0;
  return (
    <>
      <div className="arrange-bar" role="status">
        <span>{pick ? <>اضغط المكان الجديد لـ «{order.find((p) => p.id === pick)?.name}» — سيتبادل الصنفان المكان</>
          : <>اضغط صنفاً ثم صنفاً آخر ليتبادلا المكان (أو اسحب <GripVertical className="ic" aria-hidden /> إليه) · <Star className="ic" aria-hidden /> للمفضلة</>}</span>
        <span className="row gap">
          <button className="btn ghost" onClick={onCancel}>إلغاء</button>
          <button className="btn primary" disabled={!changed} onClick={() => onSave(order.map((p) => p.id), favs)}>حفظ الترتيب</button>
        </span>
      </div>
      <div className="grid arranging" ref={grid} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { setDrag(null); setOver(null); }}>
        {order.map((p, i) => (
          <div key={p.id} data-pid={p.id} role="button" tabIndex={-1} onClick={() => tapTile(p.id)}
            className={'tile' + (p.unit === 'kg' ? ' kg' : '') + (drag?.moved && drag.id === p.id ? ' dragging' : '') + (over === p.id ? ' drop' : '') + (pick === p.id ? ' picked' : '')}>
            <button className="t-grip" aria-label={`نقل ${p.name} (الموضع ${i + 1})`}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); try { grid.current?.setPointerCapture(e.pointerId); } catch { /* capture is optional */ } lastY.current = e.clientY; setDrag({ id: p.id, x: e.clientX, y: e.clientY, moved: false }); }}
              onKeyDown={(e) => { const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? 1 : 0; const nb = order[i + d]; if (d && nb) { e.preventDefault(); swap(p.id, nb.id); } }}>
              <GripVertical aria-hidden />
            </button>
            <button className={'t-star' + (isFav(p) ? ' on' : '')} aria-pressed={isFav(p)} aria-label={`المفضلة: ${p.name}`} onClick={(e) => { e.stopPropagation(); setFavs((f) => ({ ...f, [p.id]: !isFav(p) })); }}><Star aria-hidden /></button>
            <span className="t-name">{p.name}</span>
            <span className="t-price num">{fmt(p.price)}<small>{p.unit === 'kg' ? ' / كغ' : ''}</small></span>
          </div>
        ))}
      </div>
    </>
  );
}

/** Before payment: up to three products to offer the customer, each added with one tap. */
function SuggestDlg({ items, onAdd, onScan, close }: { items: Suggestion[]; onAdd: (p: Product) => Promise<boolean>; onScan: (code: string) => void; close: (go: boolean) => void }) {
  const [added, setAdded] = useState<Record<string, boolean>>({});
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let buf = ''; let last = 0;
    const h = (e: KeyboardEvent) => {
      const o = document.querySelectorAll('.overlay');
      if (o[o.length - 1] !== box.current?.closest('.overlay')) return;
      const now = e.timeStamp || performance.now(); if (now - last > 80) buf = ''; last = now;
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (buf.length >= 4) onScan(buf); else close(true); // a scanned item goes into the invoice; Enter alone continues
        buf = ''; return;
      }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [close, onScan]);
  const n = Object.keys(added).length;
  return (
    <Modal title="اقترح على العميل" onClose={() => close(false)} footer={<button className="btn pay xl block" onClick={() => close(true)}>متابعة للدفع{n ? ` · أُضيف ${n}` : ''} ↵</button>}>
      <div ref={box}>
        <p className="sug-lead"><Lightbulb className="ic" aria-hidden />قبل الدفع، اعرض على العميل:</p>
        <div className="sug-list">
          {items.map(({ p, why }) => (
            <div key={p.id} className={'sug' + (added[p.id] ? ' added' : '')}>
              <div className="sug-txt">
                <b>{p.name}</b>
                <span className="num">{sar(p.price)}{p.unit === 'kg' ? ' / كغ' : ''}</span>
                <small>{why}</small>
              </div>
              <button className={'btn ' + (added[p.id] ? 'ghost' : 'primary')} disabled={!!added[p.id]} onClick={async () => { if (await onAdd(p)) setAdded((a) => ({ ...a, [p.id]: true })); }}>
                {added[p.id] ? '✓ أُضيف' : <><Plus className="ic" aria-hidden />إضافة</>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/** Sale done: change to give, receipt, print. Enter or the next scan starts a new sale. */
function DoneDlg({ sale, close }: { sale: Sale; close: (next?: string) => void }) {
  const s = useContext(StoreCtx); const st = s.settings;
  const box = useRef<HTMLDivElement>(null);
  const node = <SaleReceipt sale={sale} st={st} />;
  useEffect(() => {
    let buf = ''; let last = 0;
    const h = (e: KeyboardEvent) => {
      const overlays = document.querySelectorAll('.overlay');
      if (overlays[overlays.length - 1] !== box.current?.closest('.overlay')) return;
      const now = e.timeStamp || performance.now(); // when the key arrived, not when we got to it (busy moments must not split a scan) if (now - last > 80) buf = ''; last = now;
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); close(buf.length >= 4 ? buf : undefined); buf = ''; return; }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [close]);
  return (
    <Modal title={`تمت العملية — ${sale.no}`} onClose={() => close()} footer={<>
      <ReceiptActions node={node} name={`invoice-${sale.no}`} width={st.receiptWidth} secondary={getPref('auto') && printerConnected()} />
      <button className="btn primary" onClick={() => close()}>بيع جديد ↵</button></>}>
      <div ref={box}>
        {sale.change > 0 && <div className="change-banner">الباقي للعميل <b className="num">{sar(sale.change)}</b></div>}
        <p className="hint center">امسح صنف العميل التالي مباشرة لبدء فاتورة جديدة</p>
        <div className="receipt-wrap">{node}</div>
      </div>
    </Modal>
  );
}

// ---------- dialogs ----------
export function askWeight(p: Product): Promise<{ qty: number; amount?: number } | null> {
  return openDialog<{ qty: number; amount?: number } | null>((close) => <WeightDlg p={p} close={close} />);
}
function WeightDlg({ p, close }: { p: Product; close: (w: { qty: number; amount?: number } | null) => void }) {
  const [mode, setMode] = useState<'g' | 'sar'>('sar'); // most customers ask for an amount in riyals
  const [v, setV] = useState('');
  const n = Number(v || 0);
  const grams = mode === 'g' ? Math.round(n) : (p.price > 0 ? roundHalfUp((toH(v || '0') * 1000) / p.price) : 0);
  const ok = grams > 0 && grams < 1_000_000;
  const result = () => { if (ok) close(mode === 'sar' ? { qty: grams, amount: toH(v) } : { qty: grams }); };
  const shownAmount = mode === 'sar' ? toH(v || '0') : lineAmount(p.price, grams);
  const pick = (m: 'g' | 'sar') => { setMode(m); setV(''); };
  return (
    <Modal wide title={p.name} onClose={() => close(null)} footer={<button className="btn primary xl block" disabled={!ok} onClick={result}>{ok ? <>إضافة <span className="num">{fmtQty(grams, 'kg')} · {sar(shownAmount)}</span></> : 'أدخل الوزن أو المبلغ'}</button>}>
      <div className="numentry">
        <div className="ne-main">
          <div className="ne-head">
            <div className="seg"><button className={mode === 'sar' ? 'on' : ''} onClick={() => pick('sar')}>بالمبلغ (ريال)</button><button className={mode === 'g' ? 'on' : ''} onClick={() => pick('g')}>بالوزن (غرام)</button></div>
            <span className="muted">سعر الكيلو <b className="num">{sar(p.price)}</b></span>
          </div>
          <NumDisplay value={v} placeholder={mode === 'g' ? '0' : '0.00'} unit={mode === 'g' ? 'غرام' : 'ريال'} label="الكمية" />
          <div className="quick">{(mode === 'g' ? [100, 250, 500, 1000] : [10, 20, 50, 100]).map((x) => <button key={x} className={'btn ghost' + (v === String(x) ? ' on' : '')} onClick={() => setV(String(x))}>{mode === 'g' ? (x === 1000 ? '1 كغ' : x + ' غ') : x + ' ر.س'}</button>)}</div>
          {ok && mode === 'sar' && <p className="center ne-note">زِن تقريباً <b className="num">{fmtQty(grams, 'kg')}</b></p>}
        </div>
        <NumPad onChange={setV} decimal={mode === 'sar'} maxLen={mode === 'g' ? 6 : 7} onEnter={result} />
      </div>
    </Modal>
  );
}

function editLine(p: Product, l: CartLine): Promise<CartLine | null | undefined> {
  return openDialog<CartLine | null | undefined>((close) => <LineDlg p={p} l={l} close={close} />);
}
function LineDlg({ p, l, close }: { p: Product; l: CartLine; close: (v: CartLine | null | undefined) => void }) {
  const [qty, setQty] = useState(String(p.unit === 'kg' ? l.qty : l.qty / 1000));
  const [disc, setDisc] = useState(l.disc ? fmt(l.disc) : '');
  const [price, setPrice] = useState(l.price !== undefined ? fmt(l.price) : '');
  const q = Number(normDigits(qty));
  const qm = p.unit === 'kg' ? Math.round(q) : Math.round(q * 1000);
  const d = disc ? toH(disc) : 0; const pr = price ? toH(price) : undefined;
  const ok = qm > 0 && d >= 0 && !isNaN(d) && (pr === undefined || pr >= 0);
  return (
    <Modal title={p.name} onClose={() => close(undefined)} footer={<>
      <button className="btn danger" onClick={() => close(null)}>حذف الصنف</button>
      <button className="btn primary" disabled={!ok} onClick={() => close({ ...l, qty: qm, disc: d, price: pr, amount: qm === l.qty ? l.amount : undefined })}>حفظ</button></>}>
      <Field label={p.unit === 'kg' ? 'الوزن (غرام)' : 'الكمية'}><input className="num" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      <Field label="خصم على الصنف (ريال)"><input className="num" inputMode="decimal" value={disc} onChange={(e) => setDisc(e.target.value)} placeholder="0.00" /></Field>
      <Field label={`سعر خاص (الأصلي ${fmt(p.price)})`} hint="تغيير السعر يحتاج اعتماد مشرف"><input className="num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={fmt(p.price)} /></Field>
    </Modal>
  );
}

export function askAmount(title: string, current: number, max?: number): Promise<number | null> {
  return openDialog<number | null>((close) => <AmountDlg title={title} current={current} max={max} close={close} />);
}
function AmountDlg({ title, current, max, close }: { title: string; current: number; max?: number; close: (v: number | null) => void }) {
  const [v, setV] = useState(current ? fmt(current) : '');
  const [pct, setPct] = useState(false);
  const ref = useAutoFocus<HTMLInputElement>();
  const val = pct && max ? roundHalfUp((max * Number(normDigits(v) || 0)) / 100) : (v ? toH(v) : 0);
  const ok = !isNaN(val) && val >= 0 && (max === undefined || val <= max);
  return (
    <Modal title={title} onClose={() => close(null)} footer={<><button className="btn ghost" onClick={() => close(0)}>بدون خصم</button><button className="btn primary" disabled={!ok} onClick={() => close(val)}>تطبيق</button></>}>
      {max !== undefined && <div className="seg"><button className={!pct ? 'on' : ''} onClick={() => setPct(false)}>مبلغ</button><button className={pct ? 'on' : ''} onClick={() => setPct(true)}>نسبة %</button></div>}
      <input ref={ref} className="big-input num" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && ok) close(val); }} />
      {pct && ok && <p className="center">= <b className="num">{sar(val)}</b></p>}
    </Modal>
  );
}

/** card types offered at the till */
const PAY_CARD_METHODS: PayMethod[] = ['mada', 'visa'];

const SEG_BTN: { k: Seg; a: string; b: string }[] = [
  { k: 'sm', a: 'سعودي', b: 'ذكر' }, { k: 'sf', a: 'سعودية', b: 'أنثى' },
  { k: 'nm', a: 'غير سعودي', b: 'ذكر' }, { k: 'nf', a: 'غير سعودية', b: 'أنثى' },
];
/** cashier's quick estimate of the customer: one tap on a segment finishes; the age band is optional and is picked first */
function CustomerDlg({ close }: { close: (v: { seg?: Seg; age?: AgeBand } | null) => void }) {
  const [age, setAge] = useState<AgeBand | undefined>();
  return (
    <Modal title="من العميل؟" onClose={() => close(null)} footer={<button className="btn ghost block" onClick={() => close({ age })}>تخطي</button>}>
      <Field group label="الفئة العمرية (اختياري)">
        <div className="seg">{(['y', 'a', 's'] as AgeBand[]).map((k) => <button key={k} className={age === k ? 'on' : ''} onClick={() => setAge(age === k ? undefined : k)}>{AGE_LABEL[k]}</button>)}</div>
      </Field>
      <div className="seg-grid">
        {SEG_BTN.map((x) => <button key={x.k} className="seg-btn" onClick={() => close({ seg: x.k, age })}><b>{x.a}</b><span>{x.b}</span></button>)}
      </div>
    </Modal>
  );
}
function PayDlg({ total, close, onPay }: { total: number; close: (s: Sale | null) => void; onPay: (p: Payment[], tendered: number) => Promise<Sale> }) {
  const [cards, setCards] = useState<Payment[]>([]);
  const [cashOn, setCashOn] = useState(false); // the cashier must pick a payment method first
  const [cash, setCash] = useState('');
  const fresh = useRef(false); // amount filled in by the app: the first key typed replaces it
  const [busy, setBusy] = useState(false);
  const cardSum = cards.reduce((a, p) => a + p.amount, 0);
  const remaining = Math.max(0, total - cardSum);
  const tendered = cashOn && cash ? toH(cash) : 0;
  const cashApplied = Math.min(isNaN(tendered) ? 0 : tendered, remaining);
  const due = remaining - cashApplied;
  const change = (isNaN(tendered) ? 0 : tendered) - cashApplied;
  // change of 500 riyals or more means a wrong number (or a barcode scanned into the field), never real cash
  const tooMuch = change >= 50_000;
  const chosen = cashOn || cards.length > 0;
  const plain = (h: number) => fmt(h).replace(/,/g, '');

  const pickCash = () => {
    setCashOn(true);
    if (!cash) { setCash(plain(remaining)); fresh.current = true; } // exact cash: one more tap on «إتمام البيع»
  };
  const typeCash = (f: (v: string) => string) => { const wasFresh = fresh.current; fresh.current = false; setCash((v) => f(wasFresh ? '' : v)); };
  const addCard = async (m: PayMethod) => {
    // an amount the app filled in for cash is dropped when the customer pays by card instead
    const keepCash = cashOn && !fresh.current && cashApplied > 0 && cashApplied < remaining;
    const cashPart = keepCash ? cashApplied : 0;
    const p = await openDialog<Payment | null>((c) => <CardDlg method={m} def={remaining - cashPart} max={remaining} close={c} />);
    if (!p) return;
    if (!keepCash) { setCashOn(false); setCash(''); fresh.current = false; }
    const next = [...cards, p]; setCards(next);
    // the card pays the whole bill: nothing left to enter, finish straight away
    if (!keepCash && next.reduce((a, x) => a + x.amount, 0) === total) finish(next, 0, 0);
  };
  const finish = async (cs = cards, cashAmt = cashApplied, tend = tendered) => {
    if (busy) return;
    setBusy(true);
    const pays: Payment[] = [...cs]; if (cashAmt) pays.push({ method: 'cash', amount: cashAmt });
    const sale = await attempt(() => onPay(pays, tend));
    setBusy(false);
    if (sale) close(sale);
  };
  const canFinish = chosen && due === 0 && !busy && !tooMuch;
  return (
    <Modal wide title="الدفع" onClose={() => close(null)} footer={<button className="btn pay xl block" disabled={!canFinish} onClick={() => finish()}>{!chosen ? 'اختر طريقة الدفع' : due > 0 ? `المتبقي ${sar(due)}` : 'إتمام البيع ✓'}</button>}>
      <div className={'numentry' + (cashOn ? '' : ' no-pad')}>
        <div className="ne-main">
          <section className="pay-sec">
            <div className="pay-head"><h3><Banknote className="ic" aria-hidden />المبلغ المطلوب</h3><b className="num">{sar(total)}</b></div>
          </section>
          <section className="pay-sec">
            <h3><CreditCard className="ic" aria-hidden />طريقة الدفع</h3>
            <div className="pay-methods" role="group" aria-label="طريقة الدفع">
              <button className={'pm' + (cashOn ? ' on' : '')} aria-pressed={cashOn} disabled={remaining === 0 && !cashOn} onClick={pickCash}><Banknote aria-hidden />نقداً</button>
              {PAY_CARD_METHODS.map((m) => { const on = cards.some((c) => c.method === m); return <button key={m} className={'pm' + (on ? ' on' : '')} aria-pressed={on} disabled={remaining === 0} onClick={() => addCard(m)}><CreditCard aria-hidden />{METHOD_LABEL[m]}</button>; })}
            </div>
            {!chosen && <p className="hint center">اختر نقداً أو مدى أو فيزا لإتمام البيع</p>}
            {cashOn && <>
              <Field group label="المبلغ المستلم">
                <div className="ne-cash">
                  <NumDisplay value={cash} placeholder={remaining ? fmt(remaining) : '0.00'} unit="ريال" label="المبلغ المستلم" />
                  <button className="btn ghost" disabled={remaining === 0} onClick={() => { setCash(plain(remaining)); fresh.current = true; }}>المبلغ كاملاً</button>
                </div>
              </Field>
              {tooMuch ? <p className="err">المبلغ المستلم غير منطقي — تأكد من الرقم</p> : change > 0 && <div className="change-banner row-banner">الباقي للعميل <b className="num">{sar(change)}</b></div>}
            </>}
            {cards.map((c, i) => <div key={i} className="t-row"><span>{METHOD_LABEL[c.method]} · موافقة {c.approval}</span><span className="num">{fmt(c.amount)} <button className="link danger-t" onClick={() => setCards(cards.filter((_, j) => j !== i))}>حذف</button></span></div>)}
          </section>
        </div>
        {cashOn && <NumPad onChange={typeCash} onEnter={() => { if (canFinish) finish(); }} />}
      </div>
    </Modal>
  );
}
function CardDlg({ method, def, max, close }: { method: PayMethod; def: number; max: number; close: (p: Payment | null) => void }) {
  const [amt, setAmt] = useState(''); // empty = the amount still due
  const [appr, setAppr] = useState('');
  const [target, setTarget] = useState<'appr' | 'amt'>('appr');
  const a = amt ? toH(amt) : def;
  const ok = a > 0 && a <= max && appr.trim().length >= 4;
  const confirm = () => { if (ok) close({ method, amount: a, approval: appr.trim() }); };
  return (
    <Modal wide title={`دفع ${METHOD_LABEL[method]}`} onClose={() => close(null)} footer={<button className="btn primary xl block" disabled={!ok} onClick={confirm}>تأكيد الموافقة من الجهاز</button>}>
      <p className="muted">أدخل المبلغ في جهاز الدفع، وبعد ظهور «مقبولة» اكتب رقم الموافقة المطبوع على إيصال الجهاز.</p>
      <div className="numentry">
        <div className="ne-main">
          <Field group label="رقم الموافقة (Approval code)"><NumDisplay value={appr} placeholder="------" active={target === 'appr'} onClick={() => setTarget('appr')} label="رقم الموافقة" /></Field>
          <Field group label="المبلغ" hint={target === 'amt' ? '' : 'اضغط على المبلغ لتغييره (دفع جزئي)'}><NumDisplay value={amt} placeholder={fmt(def)} unit="ريال" active={target === 'amt'} onClick={() => setTarget('amt')} label="المبلغ" /></Field>
          {a > max && <p className="err">المبلغ أكبر من المتبقي ({fmt(max)})</p>}
        </div>
        <NumPad key={target} onChange={target === 'appr' ? setAppr : setAmt} decimal={target === 'amt'} maxLen={target === 'appr' ? 12 : 7} onEnter={confirm} />
      </div>
    </Modal>
  );
}
