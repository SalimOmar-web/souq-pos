// A stand-in for Firebase used by the tests: same behaviour as the real rules (own store only,
// day records can't be shortened or deleted), optional storage in localStorage shared between tabs.
import { APPEND, type Change, type CloudBackend, type CloudUser, type Range, type WriteOp } from './backend';
import type { Coll } from '../core/types';

type Docs = Record<string, any>; // full path → data
interface State { docs: Docs; users: Record<string, { uid: string; password: string }> }
const MAX_DOC = 1_000_000;

export class FakeBackend implements CloudBackend {
  online = true;
  writes = 0; reads = 0;
  private st: State = { docs: {}, users: {} };
  private me: CloudUser | null = null;
  private subs = new Set<{ coll: string; r?: Range; cb: (c: Change[]) => void; uid: string }>();
  private ch?: BroadcastChannel;
  /** browser tests: two separate devices share one cloud through the test runner */
  private bridge?: { init(): Promise<string>; push(json: string, paths: string[]): void };
  private loaded: Promise<void> = Promise.resolve();

  constructor(private persistKey?: string) {
    const w = typeof window !== 'undefined' ? (window as any) : null;
    if (w?.__souqFakeBridge) {
      this.bridge = w.__souqFakeBridge;
      this.loaded = this.bridge!.init().then((j) => { if (j) this.st = JSON.parse(j); });
      w.__souqFakeRecv = (j: string, paths: string[]) => { const before = this.st.docs; this.st = JSON.parse(j); this.notify(paths, before); };
      try { this.me = JSON.parse(localStorage.getItem(persistKey + ':me') || 'null'); } catch { /* none */ }
    } else if (persistKey) {
      this.load();
      try { const m = JSON.parse(localStorage.getItem(persistKey + ':me') || 'null'); this.me = m; } catch { /* none */ }
      try { this.ch = new BroadcastChannel(persistKey); this.ch.onmessage = (e) => { const before = this.st.docs; this.load(); this.notify(e.data as string[], before); }; } catch { /* old browser */ }
    }
  }
  private load() { if (this.persistKey) try { this.st = JSON.parse(localStorage.getItem(this.persistKey) || '') || this.st; } catch { /* first run */ } }
  private save(paths: string[]) {
    if (this.bridge) { this.bridge.push(JSON.stringify(this.st), paths); return; }
    if (!this.persistKey) return;
    localStorage.setItem(this.persistKey, JSON.stringify(this.st));
    this.ch?.postMessage(paths);
  }
  private net() { if (typeof window !== 'undefined' && (window as any).__souqFakeOffline) throw Object.assign(new Error('offline'), { code: 'unavailable' }); if (!this.online) throw Object.assign(new Error('offline'), { code: 'unavailable' }); }
  private root() { if (!this.me) throw Object.assign(new Error('سجّل الدخول أولاً'), { code: 'unauthenticated' }); return `stores/${this.me.uid}/`; }

  currentUser() { return this.me; }
  async ready() { await this.loaded; return this.me; }
  async signUp(email: string, password: string) {
    await this.loaded; this.net(); const e = email.trim().toLowerCase();
    if (this.st.users[e]) throw Object.assign(new Error('exists'), { code: 'auth/email-already-in-use' });
    if (password.length < 6) throw Object.assign(new Error('weak'), { code: 'auth/weak-password' });
    this.st.users[e] = { uid: 'u' + Math.random().toString(36).slice(2, 10), password };
    this.save([]);
    return this.signIn(email, password);
  }
  async signIn(email: string, password: string) {
    await this.loaded; this.net(); const e = email.trim().toLowerCase(); const u = this.st.users[e];
    if (!u || u.password !== password) throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
    this.me = { uid: u.uid, email: e };
    if (this.persistKey) localStorage.setItem(this.persistKey + ':me', JSON.stringify(this.me));
    return this.me;
  }
  async resetPassword() { this.net(); }
  async signOut() { this.me = null; if (this.persistKey) localStorage.removeItem(this.persistKey + ':me'); }

  async commit(ops: WriteOp[]) {
    await this.loaded; this.net(); const root = this.root();
    const next: Docs = { ...this.st.docs }; const touched: string[] = [];
    for (const o of ops) {
      const full = root + o.path; const coll = o.path.split('/')[0] as Coll; const isApp = APPEND.includes(coll);
      const old = next[full];
      if (o.t === 'del') {
        if (isApp && old) throw Object.assign(new Error('rules: day records cannot be deleted'), { code: 'permission-denied' });
        delete next[full];
      } else if (o.t === 'set') {
        if (isApp && old && (o.data.items?.length ?? 0) < (old.items?.length ?? 0)) throw Object.assign(new Error('rules: shortened'), { code: 'permission-denied' });
        next[full] = JSON.parse(JSON.stringify(o.data));
      } else {
        const items = [...(old?.items || [])];
        const seen = new Set(items.map((x: unknown) => JSON.stringify(x)));
        for (const it of JSON.parse(JSON.stringify(o.items))) { const k = JSON.stringify(it); if (!seen.has(k)) { seen.add(k); items.push(it); } }
        next[full] = { ...(old || {}), ...o.fields, items };
      }
      if (next[full] && JSON.stringify(next[full]).length > MAX_DOC) throw new Error('Document exceeds the maximum allowed size of 1,048,576 bytes.');
      touched.push(full);
    }
    const before = this.st.docs;
    this.st.docs = next; this.writes += ops.length;
    this.save(touched);
    this.notify(touched, before);
  }
  private match(path: string, uid: string, coll: string, r?: Range) {
    const pre = `stores/${uid}/${coll}/`;
    if (!path.startsWith(pre) || path.slice(pre.length).includes('/')) return false;
    if (!r) return true;
    const d = this.st.docs[path]; const v = d?.[r.field];
    if (d && v === undefined) return false;
    if (d && r.gte !== undefined && !(v >= r.gte)) return false;
    if (d && r.lt !== undefined && !(v < r.lt)) return false;
    return true;
  }
  private notify(paths: string[], before: Docs) {
    for (const s of this.subs) {
      const ch: Change[] = [];
      for (const p of paths) {
        if (!this.match(p, s.uid, s.coll)) continue;
        const now = this.st.docs[p]; const inNow = now && this.match(p, s.uid, s.coll, s.r);
        const was = before[p] !== undefined;
        if (inNow) ch.push({ id: p.split('/').pop()!, data: JSON.parse(JSON.stringify(now)) });
        else if (was) ch.push({ id: p.split('/').pop()!, data: null });
      }
      if (ch.length) { this.reads += ch.length; setTimeout(() => s.cb(ch), 0); }
    }
  }
  async list(coll: string, r?: Range) {
    await this.loaded; this.net(); const root = this.root(); const uid = this.me!.uid;
    const out = Object.keys(this.st.docs).filter((p) => p.startsWith(root) && this.match(p, uid, coll, r)).sort().map((p) => ({ id: p.split('/').pop()!, data: JSON.parse(JSON.stringify(this.st.docs[p])) }));
    this.reads += out.length || 1;
    return out;
  }
  async get(path: string) { await this.loaded; this.net(); this.reads++; const d = this.st.docs[this.root() + path]; return d ? JSON.parse(JSON.stringify(d)) : undefined; }
  watch(coll: string, r: Range | undefined, cb: (c: Change[]) => void, onError: (e: unknown) => void) {
    let sub: { coll: string; r?: Range; cb: (c: Change[]) => void; uid: string };
    try { this.root(); sub = { coll, r, cb, uid: this.me!.uid }; } catch (e) { setTimeout(() => onError(e), 0); return () => {}; }
    this.subs.add(sub);
    this.loaded.then(() => {
      const first = Object.keys(this.st.docs).filter((p) => this.match(p, sub.uid, coll, r)).sort().map((p) => ({ id: p.split('/').pop()!, data: JSON.parse(JSON.stringify(this.st.docs[p])) }));
      this.reads += first.length || 1;
      cb(first);
    });
    return () => { this.subs.delete(sub); };
  }
  /** test helper: everything stored for the signed-in account */
  dump() { const root = this.me ? `stores/${this.me.uid}/` : ''; return Object.fromEntries(Object.entries(this.st.docs).filter(([k]) => k.startsWith(root)).map(([k, v]) => [k.slice(root.length), v])); }
}
