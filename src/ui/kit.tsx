import React, { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import type { PosStore } from '../core/store';
import type { Role, User } from '../core/types';
import { normDigits } from '../core/util';

export const StoreCtx = createContext<PosStore>(null as any);
export function useStore() {
  const s = useContext(StoreCtx);
  useSyncExternalStore(s.subscribe, s.getVersion);
  return s;
}

// ---------- tiny global UI bus: toasts + promise dialogs ----------
type Dlg = { id: number; node: (close: (v: any) => void) => React.ReactNode; resolve: (v: any) => void };
let dlgs: Dlg[] = []; let toasts: { id: number; text: string; bad?: boolean }[] = [];
let seq = 0; const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export function toast(text: string, bad = false) {
  const id = ++seq; toasts = [...toasts, { id, text, bad }]; emit();
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); emit(); }, bad ? 4500 : 2500);
}
export function openDialog<T>(node: (close: (v: T) => void) => React.ReactNode): Promise<T> {
  return new Promise((resolve) => { dlgs = [...dlgs, { id: ++seq, node, resolve }]; emit(); });
}
export function UiHost() {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set((x) => x + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return (
    <>
      {dlgs.map((d) => (
        <React.Fragment key={d.id}>{d.node((v) => { dlgs = dlgs.filter((x) => x !== d); emit(); d.resolve(v); })}</React.Fragment>
      ))}
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={'toast' + (t.bad ? ' bad' : '')} role={t.bad ? 'alert' : 'status'}>{t.bad ? <CircleAlert className="ic" aria-hidden /> : <CircleCheck className="ic" aria-hidden />}{t.text}</div>)}</div>
    </>
  );
}
/** run an action, show its error as a toast. Resolves undefined only on failure (actions with no result resolve true). */
export async function attempt<T>(fn: () => Promise<T> | T, ok?: string): Promise<T | undefined> {
  try { const r = await fn(); if (ok) toast(ok); return r === undefined ? (true as unknown as T) : r; } catch (e: any) { toast(e?.message || String(e), true); return undefined; }
}

export function Modal({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; footer?: React.ReactNode }) {
  // the second tap of a quick double tap lands on the dimmed background; it must not close the window just opened
  const opened = useRef(performance.now());
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  useEffect(() => {
    // the tablet's on-screen keyboard shrinks the window to a few rows: keep the field being typed in visible
    const el = body.current; if (!el) return;
    let t: ReturnType<typeof setTimeout>;
    const show = (target: EventTarget | null) => {
      if (target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    const onFocus = (e: FocusEvent) => { clearTimeout(t); const x = e.target; t = setTimeout(() => show(x), 300); };
    const onResize = () => { clearTimeout(t); t = setTimeout(() => show(document.activeElement), 150); };
    el.addEventListener('focusin', onFocus); window.addEventListener('resize', onResize);
    return () => { clearTimeout(t); el.removeEventListener('focusin', onFocus); window.removeEventListener('resize', onResize); };
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && performance.now() - opened.current > 450) onClose(); }}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <header className="modal-h"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="إغلاق"><X className="ic" aria-hidden /></button></header>
        <div className="modal-b" ref={body}>{children}</div>
        {footer && <footer className="modal-f">{footer}</footer>}
      </div>
    </div>
  );
}

export function confirmDlg(text: string, okLabel = 'تأكيد', danger = false) {
  return openDialog<boolean>((close) => (
    <Modal title="تأكيد" onClose={() => close(false)} footer={<>
      <button className="btn ghost" onClick={() => close(false)}>إلغاء</button>
      <button className={'btn ' + (danger ? 'danger' : 'primary')} onClick={() => close(true)}>{okLabel}</button></>}>
      <p className="lead">{text}</p>
    </Modal>
  ));
}

/** Asks for one line of text; resolves to the text, or null when cancelled. */
export function askText(title: string, label: string, placeholder = '') {
  return openDialog<string | null>((close) => <AskTextDlg title={title} label={label} placeholder={placeholder} close={close} />);
}
function AskTextDlg({ title, label, placeholder, close }: { title: string; label: string; placeholder: string; close: (v: string | null) => void }) {
  const [v, setV] = useState('');
  const ref = useAutoFocus<HTMLInputElement>();
  const ok = () => { if (v.trim()) close(v.trim()); };
  return (
    <Modal title={title} onClose={() => close(null)} footer={<>
      <button className="btn ghost" onClick={() => close(null)}>إلغاء</button>
      <button className="btn primary" disabled={!v.trim()} onClick={ok}>إضافة</button></>}>
      <Field label={label}><input ref={ref} value={v} maxLength={30} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') ok(); }} /></Field>
    </Modal>
  );
}

export function PinPad({ onDone, label, busy, keyboard = true }: { onDone: (pin: string) => void; label?: string; busy?: boolean; keyboard?: boolean }) {
  const [pin, setPin] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const press = (k: string) => {
    if (busy) return;
    if (k === '⌫') return setPin((p) => p.slice(0, -1));
    if (k === '✓') { if (pin.length >= 4) { onDone(pin); setPin(''); } return; }
    setPin((p) => (p.length < 8 ? p + k : p));
  };
  useEffect(() => {
    if (!keyboard) return;
    const h = (e: KeyboardEvent) => {
      // a dialog opened on top (e.g. attendance) owns the keyboard and the barcode scanner
      if (document.querySelector('.overlay') && !root.current?.closest('.overlay')) return;
      if (/^[0-9]$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('⌫'); else if (e.key === 'Enter') press('✓');
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  });
  return (
    <div className="pinpad" ref={root}>
      {label && <p className="muted center">{label}</p>}
      <div className="pin-dots" dir="ltr">{Array.from({ length: Math.max(4, pin.length) }).map((_, i) => <span key={i} className={i < pin.length ? 'on' : ''} />)}</div>
      <div className="keys" dir="ltr">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map((k) => (
          <button key={k} className={'key' + (k === '✓' ? ' ok' : '')} onClick={() => press(k)} disabled={k === '✓' && pin.length < 4}>{k}</button>
        ))}
      </div>
    </div>
  );
}

/**
 * Number pad inside a window, used instead of the tablet's on-screen keyboard (which covers half the screen).
 * A physical keyboard or the scanner still types into it while its window is the top one.
 */
export function NumPad({ onChange, decimal = true, maxLen = 9, onEnter }: { onChange: (f: (v: string) => string) => void; decimal?: boolean; maxLen?: number; onEnter?: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const opts = useRef({ decimal, maxLen, onEnter }); opts.current = { decimal, maxLen, onEnter };
  const press = (k: string) => onChange((v) => {
    const { decimal: dec, maxLen: max } = opts.current;
    if (k === '⌫') return v.slice(0, -1);
    if (k === '.') return !dec || v.includes('.') ? v : (v || '0') + '.';
    if (dec && v.includes('.') && v.split('.')[1].length >= 2) return v;
    if (v.replace('.', '').length >= max) return v;
    return v === '0' ? k : v + k;
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const overlays = document.querySelectorAll('.overlay');
      const mine = root.current?.closest('.overlay');
      if (!mine || overlays[overlays.length - 1] !== mine) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const d = normDigits(e.key);
      if (/^[0-9]$/.test(d)) { e.preventDefault(); press(d); }
      else if (e.key === '.' || e.key === ',' || e.key === '٫') { e.preventDefault(); press('.'); }
      else if (e.key === 'Backspace') { e.preventDefault(); press('⌫'); }
      else if (e.key === 'Enter') { e.preventDefault(); opts.current.onEnter?.(); }
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="numpad" dir="ltr" ref={root}>
      {['1', '2', '3', '4', '5', '6', '7', '8', '9', decimal ? '.' : '', '0', '⌫'].map((k, i) => k
        ? <button key={k} type="button" className={'key' + (k === '⌫' ? ' del' : '')} onClick={() => press(k)} aria-label={k === '⌫' ? 'مسح رقم' : k}>{k}</button>
        : <span key={'x' + i} />)}
    </div>
  );
}

/** The number being entered with the pad, shown large. Tapping it selects it when a window has two numbers. */
export function NumDisplay({ value, placeholder = '0', unit, active = true, onClick, label }: { value: string; placeholder?: string; unit?: string; active?: boolean; onClick?: () => void; label: string }) {
  return (
    <button type="button" className={'num-display' + (active ? ' on' : '')} onClick={onClick} aria-label={label} aria-pressed={active}>
      <span className="num" dir="ltr">{value || <span className="ph">{placeholder}</span>}</span>{unit && <small>{unit}</small>}
    </button>
  );
}

export function approve(store: PosStore, min: Role, why: string): Promise<User | null> {
  return openDialog<User | null>((close) => <ApproveDlg store={store} min={min} why={why} close={close} />);
}
function ApproveDlg({ store, min, why, close }: { store: PosStore; min: Role; why: string; close: (u: User | null) => void }) {
  const [err, setErr] = useState('');
  return (
    <Modal title={min === 'owner' ? 'اعتماد المالك' : 'اعتماد مشرف'} onClose={() => close(null)}>
      <p className="lead center">{why}</p>
      <PinPad label={min === 'owner' ? 'الرقم السري للمالك' : 'الرقم السري للمشرف أو المالك'} onDone={async (pin) => {
        const u = await store.approver(pin, min);
        if (u) close(u); else setErr('رقم سري غير صحيح أو صلاحية غير كافية');
      }} />
      {err && <p className="err center">{err}</p>}
    </Modal>
  );
}

export function Field({ label, children, hint, group }: { label: string; children: React.ReactNode; hint?: string; group?: boolean }) {
  // a row of choice buttons must not sit inside <label>: tapping the caption would press the first button
  if (group) return <div className="field" role="group" aria-label={label}><span className="lbl">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</div>;
  return <label className="field"><span className="lbl">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>;
}

export function useDebounced<T>(v: T, ms = 150) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export function useAutoFocus<T extends HTMLElement>() {
  const r = useRef<T>(null);
  useEffect(() => { const t = setTimeout(() => r.current?.focus(), 60); return () => clearTimeout(t); }, []);
  return r;
}

export const Empty = ({ children }: { children: React.ReactNode }) => <div className="empty">{children}</div>;

export function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'good' | 'bad' }) {
  return <div className={'stat' + (tone ? ' ' + tone : '')}><span className="lbl">{label}</span><b className="num">{value}</b>{sub && <span className="hint">{sub}</span>}</div>;
}
