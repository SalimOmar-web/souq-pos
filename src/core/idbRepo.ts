import type { Repo, SyncStatus } from './repo';
import { emptyData } from './repo';
import type { Coll, DataSet } from './types';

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
  async start(): Promise<DataSet> {
    this.db = await this.open();
    try { await (navigator as any).storage?.persist?.(); } catch { /* optional */ }
    const data = emptyData();
    await new Promise<void>((res, rej) => {
      const tx = this.db.transaction('r', 'readonly');
      const cur = tx.objectStore('r').openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return;
        const key = String(c.key); const coll = key.slice(0, key.indexOf('|')) as Coll;
        if ((data as any)[coll]) (data[coll] as unknown[]).push(c.value);
        c.continue();
      };
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
    return data;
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
