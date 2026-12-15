import type { Repo, SyncStatus } from './repo';
import { emptyData } from './repo';
import { COLLS, type Coll, type DataSet } from './types';
import type { Outbox, QOp } from '../cloud/outbox';
import { CLOUD_COLLS } from '../cloud/backend';

/**
 * On-device storage (Android Chrome / installed app). One IndexedDB transaction per business action.
 * When the cloud is switched on (`syncOn`), each action also adds its upload tickets to the outbox
 * in that same transaction.
 */
export class IdbRepo implements Repo, Outbox {
  kind = 'local' as const;
  private db!: IDBDatabase;
  private lastWrite: number | null = null;
  syncOn = false;
  /** called after tickets were added (the cloud sync starts sending) */
  onQueued: () => void = () => {};
  constructor(private name = 'souq-pos') {}

  private open(): Promise<IDBDatabase> {
    return new Promise((res, rej) => {
      const r = indexedDB.open(this.name, 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('r')) d.createObjectStore('r');
        if (!d.objectStoreNames.contains('out')) d.createObjectStore('out', { autoIncrement: true });
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  /** attendance photos are large and only viewed on demand, so they stay on disk until asked for */
  lazy: Coll[] = ['photos'];
  private range = (c: Coll) => IDBKeyRange.bound(c + '|', c + '|\uffff');

  async start(): Promise<DataSet> {
    this.db = await this.open();
    try { (navigator as any).storage?.persist?.()?.catch?.(() => {}); } catch { /* optional */ }
    const data = emptyData();
    // one bulk read per collection is many times faster than walking a cursor record by record
    await new Promise<void>((res, rej) => {
      const tx = this.db.transaction('r', 'readonly'); const st = tx.objectStore('r');
      for (const c of COLLS) {
        if (this.lazy.includes(c)) continue;
        const rq = st.getAll(this.range(c));
        rq.onsuccess = () => { (data as any)[c] = rq.result; };
      }
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
    return data;
  }
  get(c: Coll, id: string): Promise<any> {
    return new Promise((res, rej) => {
      const rq = this.db.transaction('r', 'readonly').objectStore('r').get(`${c}|${id}`);
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  }
  /** every record of a collection, including lazy ones (used for the first upload to the cloud) */
  all(c: Coll): Promise<any[]> {
    return new Promise((res, rej) => {
      const rq = this.db.transaction('r', 'readonly').objectStore('r').getAll(this.range(c));
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  }
  /** one transaction over the records and, when the cloud is on, the outbox */
  private tx(work: (r: IDBObjectStore, queue: (ops: QOp[]) => void) => void, strict = false): Promise<void> {
    const stores = this.syncOn ? ['r', 'out'] : ['r'];
    return new Promise((res, rej) => {
      const tx = this.db.transaction(stores, 'readwrite', strict ? ({ durability: 'strict' } as any) : undefined);
      let queued = 0;
      const out = this.syncOn ? tx.objectStore('out') : null;
      work(tx.objectStore('r'), (ops) => { if (out) for (const o of ops) { out.add(o); queued++; } });
      tx.oncomplete = () => { this.lastWrite = Date.now(); res(); if (queued) this.onQueued(); };
      tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted'));
    });
  }
  purgeOlder(c: Coll, cutoff: number): Promise<number> {
    let n = 0;
    return this.tx((st, queue) => {
      const cur = st.openCursor(this.range(c));
      cur.onsuccess = () => { const k = cur.result; if (!k) return; if ((k.value?.ts ?? Infinity) < cutoff) { k.delete(); n++; } k.continue(); };
      if (CLOUD_COLLS(c)) queue([{ op: 'purge', c, cutoff }]);
    }).then(() => n);
  }
  putMany(items: [Coll, { id: string }][]): Promise<void> {
    return this.tx((st, queue) => {
      for (const [c, r] of items) st.put(r, `${c}|${r.id}`);
      queue(items.filter(([c]) => CLOUD_COLLS(c)).map(([c, r]) => ({ op: 'put', c, r })));
    }, true);
  }
  remove(c: Coll, id: string): Promise<void> {
    return this.tx((st, queue) => { st.delete(`${c}|${id}`); if (CLOUD_COLLS(c)) queue([{ op: 'del', c, id }]); });
  }
  wipe(): Promise<void> {
    return this.tx((st, queue) => { st.clear(); queue([{ op: 'wipe' }]); });
  }

  // ---------- outbox (upload queue) ----------
  private run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
    return new Promise((res, rej) => {
      const tx = this.db.transaction(store, mode); const rq = fn(tx.objectStore(store));
      tx.oncomplete = () => res(rq ? rq.result : (undefined as T)); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
    });
  }
  add(ops: QOp[]) { return this.run<void>('out', 'readwrite', (s) => { for (const o of ops) s.add(o); }).then(() => { if (ops.length) this.onQueued(); }); }
  peek(n: number): Promise<{ k: number; v: QOp }[]> {
    return new Promise((res, rej) => {
      const out: { k: number; v: QOp }[] = [];
      const tx = this.db.transaction('out', 'readonly'); const cur = tx.objectStore('out').openCursor();
      cur.onsuccess = () => { const c = cur.result; if (!c || out.length >= n) return; out.push({ k: c.key as number, v: c.value }); c.continue(); };
      tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
    });
  }
  drop(keys: number[]) { return this.run<void>('out', 'readwrite', (s) => { for (const k of keys) s.delete(k); }); }
  count() { return this.run<number>('out', 'readonly', (s) => s.count()); }
  getMeta<T>(k: string) { return this.run<T | undefined>('kv', 'readonly', (s) => s.get(k)); }
  setMeta(k: string, v: unknown) { return this.run<void>('kv', 'readwrite', (s) => { s.put(v, k); }); }
  clearOutbox() { return this.run<void>('out', 'readwrite', (s) => { s.clear(); }); }
  status(): SyncStatus { return { online: navigator.onLine, pending: 0, lastSync: this.lastWrite }; }
}
