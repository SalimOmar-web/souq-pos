import type { Repo, SyncStatus } from './repo';
import { emptyData } from './repo';
import { COLLS, type Coll, type DataSet } from './types';

/** On-device storage (Android Chrome / installed app). One IndexedDB transaction per business action. */
export class IdbRepo implements Repo {
  kind = 'local' as const;
  private db!: IDBDatabase;
  private lastWrite: number | null = null;
  constructor(private name = 'souq-pos') {}

  private open(): Promise<IDBDatabase> {
    return new Promise((res, rej) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('r'); };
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
  purgeOlder(c: Coll, cutoff: number): Promise<number> {
    return new Promise((res, rej) => {
      let n = 0;
      const tx = this.db.transaction('r', 'readwrite');
      const cur = tx.objectStore('r').openCursor(this.range(c));
      cur.onsuccess = () => { const k = cur.result; if (!k) return; if ((k.value?.ts ?? Infinity) < cutoff) { k.delete(); n++; } k.continue(); };
      tx.oncomplete = () => res(n); tx.onerror = () => rej(tx.error);
    });
  }
  putMany(items: [Coll, { id: string }][]): Promise<void> {
    return new Promise((res, rej) => {
      const tx = this.db.transaction('r', 'readwrite', { durability: 'strict' } as any);
      const st = tx.objectStore('r');
      for (const [c, r] of items) st.put(r, `${c}|${r.id}`);
      tx.oncomplete = () => { this.lastWrite = Date.now(); res(); };
      tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted'));
    });
  }
  remove(c: Coll, id: string): Promise<void> {
    return new Promise((res, rej) => {
      const tx = this.db.transaction('r', 'readwrite');
      tx.objectStore('r').delete(`${c}|${id}`);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
  }
  wipe(): Promise<void> {
    return new Promise((res, rej) => {
      const tx = this.db.transaction('r', 'readwrite');
      tx.objectStore('r').clear();
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
  }
  status(): SyncStatus { return { online: navigator.onLine, pending: 0, lastSync: this.lastWrite }; }
}
