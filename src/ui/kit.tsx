import React, { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import type { PosStore } from '../core/store';
import type { Role, User } from '../core/types';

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
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && performance.now() - opened.current > 450) onClose(); }}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <header className="modal-h"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="إغلاق"><X className="ic" aria-hidden /></button></header>
        <div className="modal-b">{children}</div>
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

export function approve(store: PosStore, min: Role, why: string): Promise<User | null> {
  return openDialog<User | null>((close) => <ApproveDlg store={store} min={min} why={why} close={close} />);
}
function ApproveDlg({ store, min, why, close }: { store: PosStore; min: Role; why: string; close: (u: User | null) => void }) {
  const [err, setErr] = useState('');
  return (
    <Modal title="اعتماد مشرف" onClose={() => close(null)}>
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
