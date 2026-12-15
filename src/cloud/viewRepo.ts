// The owner's phone or laptop: a live, read-only copy of the shop from the cloud.
// Day records (sales, refunds, …) are loaded for the last `days` days; stock comes from the shop's own count.
import { emptyData, type Repo, type SyncStatus } from '../core/repo';
import { COLLS, type Coll, type DataSet, type Product, type RemoteCmd } from '../core/types';
import { addDays, riyadhDate } from '../core/util';
import { CLOUD_COLLS, cloudError, isAppend, type Change, type CloudBackend } from './backend';
import { pad } from './sync';

export const READ_ONLY_MSG = 'هذا الجهاز للمتابعة فقط — التعديل يتم من جهاز المحل';
/** a change not acknowledged by then is kept and sent when the connection returns */
const SEND_WAIT = 8000;

export class CloudViewRepo implements Repo {
  kind = 'cloud' as const;
  readOnly = true;
  lazy: Coll[] = ['photos'];
  private docs = new Map<string, Map<string, any>>();
  private derived: DataSet = emptyData();
  private dirty = new Set<Coll>(COLLS);
  private offs: (() => void)[] = [];
  private epoch = 0;
  private lastSync: number | null = null;
  private err: string | undefined;
  private onRemote: () => void = () => {};
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private b: CloudBackend, public days = 35, private now: () => number = Date.now) {}

  start(onRemote: () => void): Promise<DataSet> {
    this.onRemote = onRemote;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(this.snapshot()); } };
      setTimeout(() => { if (!done) { this.err = 'تعذّر الوصول للسحابة — تظهر آخر بيانات محفوظة'; finish(); } }, 15_000);
      // the store's epoch decides which day records are current; it changes only when the shop erases everything
      this.offs.push(this.b.watch('meta', undefined, (ch) => {
        this.apply('meta', ch);
        const e = this.docs.get('meta')?.get('store')?.epoch || 1;
        if (e !== this.epoch) { this.epoch = e; this.subscribe(finish); } else this.changed();
      }, (e) => { this.err = String((e as any)?.message || e); finish(); }));
    });
  }
  /** (re)loads everything for the current epoch and day window */
  private subscribe(ready: () => void) {
    for (const off of this.offs.splice(1)) off();
    for (const c of COLLS) if (isAppend(c)) this.docs.delete(c);
    const since = addDays(riyadhDate(this.now()), -(this.days - 1));
    const want = COLLS.filter((c) => CLOUD_COLLS(c) && !this.lazy.includes(c));
    let waiting = want.length;
    // the owner's own changes of the last week, and whether the tablet has applied them
    this.offs.push(this.b.watch('cmd', { field: 'ts', gte: this.now() - 7 * 86400_000 }, (ch) => { this.apply('cmd', ch); this.dirty.add('products'); this.dirty.add('settings'); this.changed(); }, () => {}));
    for (const c of want) {
      const range = isAppend(c) ? { field: 'ed', gte: `${pad(this.epoch)}|${since}`, lt: `${pad(this.epoch)}|~` } : undefined;
      let first = true;
      this.offs.push(this.b.watch(c, range, (ch) => {
        this.apply(c, ch);
        if (first) { first = false; if (--waiting === 0) { this.lastSync = this.now(); ready(); } }
        else this.changed();
      }, (e) => { this.err = String((e as any)?.message || e); if (first) { first = false; if (--waiting === 0) ready(); } }));
    }
  }
  private apply(c: string, ch: Change[]) {
    let m = this.docs.get(c); if (!m) { m = new Map(); this.docs.set(c, m); }
    for (const x of ch) { if (x.data === null) m.delete(x.id); else m.set(x.id, x.data); }
    if ((COLLS as string[]).includes(c)) this.dirty.add(c as Coll);
    this.lastSync = this.now(); this.err = undefined;
  }
  /** several documents often change together: redraw once */
  private changed() {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => { this.notifyTimer = null; this.onRemote(); }, 50);
  }
  setDays(days: number) { this.days = days; this.subscribe(() => this.changed()); }

  /** changes still to show on top of what the tablet has sent: waiting, or applied but not yet back */
  private overlay(): RemoteCmd[] {
    const prods = this.docs.get('products');
    return [...(this.docs.get('cmd')?.values() || [])].filter((c: RemoteCmd) => c.st === 'new'
      || (c.st === 'done' && c.kind === 'product' && (prods?.get(c.pid!)?.updatedAt || 0) < (c.appliedAt || 0)))
      .sort((a, b) => a.ts - b.ts);
  }
  snapshot(): DataSet {
    if (!this.dirty.size) return this.derived;
    const d = { ...this.derived } as DataSet;
    for (const c of this.dirty) {
      const m = this.docs.get(c);
      if (!m) { (d as any)[c] = []; continue; }
      if (isAppend(c)) {
        // day documents → records; a record sent twice keeps its last version, deletions are markers
        const byId = new Map<string, any>();
        for (const id of [...m.keys()].sort()) for (const r of m.get(id).items || []) { if (r._del) byId.delete(r.id); else byId.set(r.id, r); }
        (d as any)[c] = [...byId.values()].sort((a, b) => (a.ts || 0) - (b.ts || 0));
      } else (d as any)[c] = [...m.entries()].map(([id, r]) => ({ id, ...r }));
    }
    if (this.dirty.has('products') || this.dirty.has('settings')) {
      const over = this.overlay();
      if (over.length) {
        const prods = new Map((d.products as Product[]).map((p) => [p.id, p]));
        let cats: string[] | null = null;
        for (const c of over) {
          if (c.kind === 'category' && c.name) { cats = cats || [...((d.settings[0] as any)?.categories || [])]; if (!cats.includes(c.name)) cats.push(c.name); continue; }
          const cur = prods.get(c.pid!);
          if (!cur && !c.isNew) continue;
          const patch = Object.fromEntries(Object.entries(c.patch || {}).map(([k, v]) => [k, v === null ? undefined : v]));
          prods.set(c.pid!, { ...(cur || {}), ...patch, id: c.pid! } as Product);
        }
        d.products = [...prods.values()];
        if (cats && d.settings[0]) d.settings = [{ ...d.settings[0], categories: cats }];
      }
    }
    this.dirty.clear();
    this.derived = d;
    return d;
  }
  stockLevels() {
    const s = this.docs.get('meta')?.get('stock');
    return s?.levels ? new Map(Object.entries(s.levels as Record<string, number>)) : undefined;
  }
  remoteDevices() {
    const m = this.docs.get('meta'); if (!m) return [];
    return [...m.entries()].filter(([k]) => k.startsWith('dev_')).map(([, v]) => ({ device: v.device, at: v.at, pending: v.pending || 0 }));
  }
  async get(c: Coll, id: string) { return this.b.get(`${c}/${id}`); }
  /** sends the owner's product changes; they show at once and the tablet applies them as soon as it is online */
  async remoteWrite(cmds: RemoteCmd[]) {
    const m = this.docs.get('cmd') || new Map(); this.docs.set('cmd', m);
    for (const c of cmds) m.set(c.id, c);
    this.dirty.add('products'); this.dirty.add('settings');
    const send = this.b.commit(cmds.map((c) => ({ t: 'set', path: `cmd/${c.id}`, data: c })));
    try {
      await Promise.race([send, new Promise((r) => setTimeout(r, SEND_WAIT))]);
    } catch (e) {
      for (const c of cmds) m.delete(c.id);
      this.dirty.add('products'); this.dirty.add('settings'); this.changed();
      throw new Error(cloudError(e));
    }
  }
  remoteCmds(): RemoteCmd[] { return [...(this.docs.get('cmd')?.values() || [])].sort((a, b) => b.ts - a.ts); }
  pendingIds() { return new Set([...(this.docs.get('cmd')?.values() || [])].filter((c: RemoteCmd) => c.st === 'new' && c.pid).map((c: RemoteCmd) => c.pid!)); }
  async putMany(): Promise<void> { throw new Error(READ_ONLY_MSG); }
  async remove(): Promise<void> { throw new Error(READ_ONLY_MSG); }
  async wipe(): Promise<void> { throw new Error(READ_ONLY_MSG); }
  status(): SyncStatus { return { online: typeof navigator === 'undefined' || navigator.onLine, pending: 0, lastSync: this.lastSync, error: this.err }; }
  stop() { for (const off of this.offs.splice(0)) off(); }
}

/** Everything in the cloud for the current epoch, all days: used to set up a replacement tablet. */
export async function downloadAll(b: CloudBackend): Promise<DataSet> {
  const store = await b.get('meta/store');
  const e = store?.epoch || 1;
  const data = emptyData();
  for (const c of COLLS) {
    if (!CLOUD_COLLS(c)) continue;
    const docs = await b.list(c, isAppend(c) ? { field: 'ed', gte: `${pad(e)}|`, lt: `${pad(e)}|~` } : undefined);
    if (isAppend(c)) {
      const byId = new Map<string, any>();
      for (const d of docs.sort((a, z) => (a.id < z.id ? -1 : 1))) for (const r of d.data.items || []) { if (r._del) byId.delete(r.id); else byId.set(r.id, r); }
      (data as any)[c] = [...byId.values()].sort((a, z) => (a.ts || 0) - (z.ts || 0));
    } else (data as any)[c] = docs.map((d) => ({ id: d.id, ...d.data }));
  }
  return data;
}
